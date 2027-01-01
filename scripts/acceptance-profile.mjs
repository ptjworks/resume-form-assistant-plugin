import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const SESSION_LOCK_FILENAME = ".acceptance-session.json";
export const SESSION_LOCK_SUFFIX = ".acceptance-lock.json";
export const PROFILE_MARKER_FILENAME = ".acceptance-profile.json";
export const SITES_FILENAME = "sites.json";
export const LOCAL_CONFIG_FILENAME = "local-config.json";
export const STARTER_HTML_FILENAME = "starter.html";
export const ALLOWED_AUTH_METHODS = Object.freeze([
  "gmail-otp",
  "phone-sms",
  "wechat-qr",
  "email-password",
]);

const FORBIDDEN_EDGE_EXEC_RE = /msedge|microsoft[\s_-]*edge|microsoft[\\/]edge/i;
const FORBIDDEN_SYSTEM_BROWSER_EXEC_PATTERNS = [
  FORBIDDEN_EDGE_EXEC_RE,
  /program files(?:\s*\(x86\))?[\\/](?:google[\\/]chrome|microsoft[\\/]edge|bravesoftware)/i,
  /(?:^|[\\/])applications[\\/](?:microsoft\s+edge|google\s+chrome|brave\s+browser|arc)\.app(?:[\\/]|$)/i,
  /(?:^|[\\/])(?:usr|opt)[\\/](?:local[\\/])?bin[\\/](?:google-chrome|microsoft-edge|brave-browser|chromium-browser)(?:-[a-z0-9._-]+)?$/i,
];
const FORBIDDEN_PROFILE_PATTERNS = [
  /microsoft[\s_-]*edge/i,
  /microsoft[\\/]edge/i,
  /msedge/i,
  /edge[\\/]user data/i,
  /google[\\/]chrome(?:[^\\/]*)[\\/]user data/i,
  /application support[\\/](?:microsoft[\s_-]*edge|google[\\/]chrome|bravesoftware|brave[\s_-]*browser|arc)(?:[\\/]|$)/i,
  /\.config[\\/](?:microsoft-edge|google-chrome|brave|bravesoftware|chromium)(?:[^\\/]*)(?:[\\/]|$)/i,
  /brave-?browser|bravesoftware/i,
];
const DRIVE_RELATIVE_RE = /^[a-zA-Z]:(?![\\/])/;

function isWindows(platform = process.platform) {
  return platform === "win32";
}

function normalizePath(targetPath, platform = process.platform) {
  const resolved = path.resolve(targetPath);
  const parsed = path.parse(resolved);
  let normalized = resolved;
  while (normalized.length > parsed.root.length && /[\\/]$/.test(normalized)) {
    normalized = normalized.slice(0, -1);
  }
  return isWindows(platform) ? normalized.toLowerCase() : normalized;
}

function isRootPath(targetPath, rawInput = "") {
  const trimmed = String(rawInput || "").trim();
  if (trimmed === "/" || trimmed === "\\" || /^[a-zA-Z]:[\\/]?$/.test(trimmed)) {
    return true;
  }
  const resolved = path.resolve(targetPath);
  const parsed = path.parse(resolved);
  return resolved === parsed.root || path.dirname(resolved) === resolved;
}

function isSubPathOrEqual(candidate, parent, platform = process.platform) {
  const normCandidate = normalizePath(candidate, platform);
  const normParent = normalizePath(parent, platform);
  if (normCandidate === normParent) return true;
  const sep = normParent.endsWith(path.sep) ? "" : path.sep;
  return normCandidate.startsWith(`${normParent}${sep}`);
}

function resolvePathFailClosed(targetPath, contextLabel = "Unsafe path") {
  const resolved = path.resolve(targetPath);
  const parsed = path.parse(resolved);
  const remainder = resolved.slice(parsed.root.length);
  const parts = remainder.split(/[\\/]+/).filter(Boolean);

  let cur = parsed.root;
  for (let i = 0; i < parts.length; i += 1) {
    const next = path.join(cur, parts[i]);
    let st;
    try {
      st = lstatSync(next);
    } catch (err) {
      if (err && (err.code === "ENOENT" || err.code === "ENOTDIR")) {
        return path.join(cur, ...parts.slice(i));
      }
      throw new Error(
        `${contextLabel}: failed to inspect path component "${next}" (${err?.code || err?.message || "unknown error"}).`
      );
    }

    if (st.isSymbolicLink()) {
      try {
        cur = realpathSync(next);
      } catch (err) {
        throw new Error(
          `${contextLabel}: dangling or unresolvable symlink at "${next}" (${err?.code || err?.message || "unresolvable"}).`
        );
      }
    } else {
      try {
        cur = realpathSync(next);
      } catch (err) {
        throw new Error(
          `${contextLabel}: cannot resolve existing path component "${next}" (${err?.code || err?.message || "unresolvable"}).`
        );
      }
    }
  }

  return cur;
}

function resolveBestEffortPath(targetPath) {
  try {
    return resolvePathFailClosed(targetPath);
  } catch {
    return path.resolve(targetPath);
  }
}

function pathSegments(targetPath) {
  return path.resolve(targetPath).split(/[\\/]+/).filter(Boolean);
}

function hasGitSegmentOrAncestor(targetPath, platform = process.platform) {
  const resolved = path.resolve(targetPath);
  const segs = pathSegments(resolved);
  const gitSeg = segs.some((seg) => (isWindows(platform) ? seg.toLowerCase() === ".git" : seg === ".git"));
  if (gitSeg) {
    return { insideGit: true, reason: "path contains a .git segment" };
  }
  let cur = resolved;
  while (true) {
    try {
      if (existsSync(path.join(cur, ".git"))) {
        return { insideGit: true, reason: `inside git working tree (${cur})` };
      }
    } catch {
      // Ignore permission errors on high-level directories.
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return { insideGit: false, reason: "" };
}

function matchesSystemBrowserProfile(targetPath) {
  const raw = String(targetPath || "");
  const posix = raw.replace(/\\/g, "/");
  for (const pattern of FORBIDDEN_PROFILE_PATTERNS) {
    if (pattern.test(raw) || pattern.test(posix)) {
      return true;
    }
  }
  return false;
}

/**
 * Resolves the main repository root (handling linked git worktrees via
 * `git rev-parse --git-common-dir`, falling back safely to `startDir`).
 */
export function resolveMainRepoRoot(startDir = DEFAULT_REPO_ROOT) {
  const resolvedStart = path.resolve(startDir || DEFAULT_REPO_ROOT);
  try {
    const rawCommon = execFileSync("git", ["rev-parse", "--git-common-dir"], {
      cwd: resolvedStart,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    }).trim();
    if (rawCommon) {
      const absCommon = path.resolve(resolvedStart, rawCommon);
      if (path.basename(absCommon).toLowerCase() === ".git") {
        return path.dirname(absCommon);
      }
    }
    const rawTop = execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd: resolvedStart,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    }).trim();
    if (rawTop) {
      return path.resolve(rawTop);
    }
  } catch {
    // Not a git repo or git unavailable; fall back cleanly.
  }
  return resolvedStart;
}

/**
 * Resolves the persistent isolated Chromium profile directory.
 * Precedence: cliDir -> envDir (or RESUME_PRO_TEST_PROFILE_DIR) ->
 * `<mainRepoRoot>/../.test-profiles/resume-pro-chromium`.
 */
export function resolveProfileDir({ cliDir, envDir, repoRoot } = {}) {
  if (typeof cliDir === "string" && cliDir.trim()) {
    return path.resolve(cliDir.trim());
  }
  const effectiveEnv = envDir === undefined ? process.env.RESUME_PRO_TEST_PROFILE_DIR : envDir;
  if (typeof effectiveEnv === "string" && effectiveEnv.trim()) {
    return path.resolve(effectiveEnv.trim());
  }
  const mainRepoRoot = resolveMainRepoRoot(repoRoot || DEFAULT_REPO_ROOT);
  return path.resolve(mainRepoRoot, "..", ".test-profiles", "resume-pro-chromium");
}

/**
 * Ensures a profile directory is safe: non-empty, not filesystem/home root,
 * outside all git working trees and `.git` directories, and never pointing at
 * Edge / Chrome / Brave system user-data profiles.
 */
export function assertSafeProfileDir(
  profileDir,
  { repoRoots = [], homeDir = os.homedir(), platform = process.platform } = {}
) {
  if (typeof profileDir !== "string" || !profileDir.trim()) {
    throw new Error("Unsafe profile directory: path must be a non-empty string.");
  }
  const trimmed = profileDir.trim();
  if (trimmed.includes("\0")) {
    throw new Error("Unsafe profile directory: path contains a null byte.");
  }
  if (DRIVE_RELATIVE_RE.test(trimmed)) {
    throw new Error(`Unsafe profile directory: drive-relative path is not allowed (${trimmed}).`);
  }

  const resolved = path.resolve(trimmed);
  const realResolved = resolvePathFailClosed(resolved, "Unsafe profile directory");

  if (isRootPath(resolved, trimmed) || isRootPath(realResolved)) {
    throw new Error(`Unsafe profile directory: filesystem root is not allowed (${resolved}).`);
  }

  if (typeof homeDir === "string" && homeDir.trim()) {
    const resolvedHome = path.resolve(homeDir.trim());
    const realHome = resolveBestEffortPath(resolvedHome);
    if (
      normalizePath(resolved, platform) === normalizePath(resolvedHome, platform) ||
      normalizePath(realResolved, platform) === normalizePath(realHome, platform)
    ) {
      throw new Error(`Unsafe profile directory: user home root is not allowed (${resolved}).`);
    }
  }

  if (matchesSystemBrowserProfile(trimmed) || matchesSystemBrowserProfile(resolved) || matchesSystemBrowserProfile(realResolved)) {
    throw new Error(
      `Unsafe profile directory: refuses to use a system browser profile (Edge/Chrome/Brave): ${resolved}`
    );
  }

  for (const rawRoot of Array.isArray(repoRoots) ? repoRoots : []) {
    if (typeof rawRoot !== "string" || !rawRoot.trim()) continue;
    const resolvedRoot = path.resolve(rawRoot.trim());
    const realRoot = resolveBestEffortPath(resolvedRoot);
    if (
      isSubPathOrEqual(resolved, resolvedRoot, platform) ||
      isSubPathOrEqual(realResolved, realRoot, platform)
    ) {
      throw new Error(
        `Unsafe profile directory: must be outside git repository (${resolvedRoot}), got ${resolved}`
      );
    }
    if (
      isSubPathOrEqual(resolvedRoot, resolved, platform) ||
      isSubPathOrEqual(realRoot, realResolved, platform)
    ) {
      throw new Error(
        `Unsafe profile directory: refuses directory containing a protected git repository (${resolvedRoot}): ${resolved}`
      );
    }
  }

  const gitCheck = hasGitSegmentOrAncestor(resolved, platform);
  if (gitCheck.insideGit) {
    throw new Error(`Unsafe profile directory: ${gitCheck.reason} (${resolved}).`);
  }
  const realGitCheck = hasGitSegmentOrAncestor(realResolved, platform);
  if (realGitCheck.insideGit) {
    throw new Error(`Unsafe profile directory: ${realGitCheck.reason} (${realResolved}).`);
  }

  return realResolved;
}

/**
 * Ensures screenshot / outline output paths stay outside git repositories unless
 * explicitly allowed (`allowInRepo === true`), and never enter `.git` or system browser profiles.
 */
export function assertSafeOutputPath(
  outputPath,
  { repoRoots = [], allowInRepo = false, platform = process.platform } = {}
) {
  if (typeof outputPath !== "string" || !outputPath.trim()) {
    throw new Error("Unsafe output path: path must be a non-empty string.");
  }
  const trimmed = outputPath.trim();
  if (trimmed.includes("\0")) {
    throw new Error("Unsafe output path: path contains a null byte.");
  }
  if (DRIVE_RELATIVE_RE.test(trimmed)) {
    throw new Error(`Unsafe output path: drive-relative path is not allowed (${trimmed}).`);
  }

  const resolved = path.resolve(trimmed);
  const realResolved = resolvePathFailClosed(resolved, "Unsafe output path");

  if (isRootPath(resolved, trimmed) || isRootPath(realResolved)) {
    throw new Error(`Unsafe output path: filesystem root is not allowed (${resolved}).`);
  }

  if (matchesSystemBrowserProfile(trimmed) || matchesSystemBrowserProfile(resolved) || matchesSystemBrowserProfile(realResolved)) {
    throw new Error(`Unsafe output path: refuses writing inside system browser profile (${resolved}).`);
  }

  const hasDotGit = [resolved, realResolved].some((p) =>
    pathSegments(p).some((seg) => (isWindows(platform) ? seg.toLowerCase() === ".git" : seg === ".git"))
  );
  if (hasDotGit) {
    throw new Error(`Unsafe output path: writing inside .git is forbidden (${resolved}).`);
  }

  if (!allowInRepo) {
    for (const rawRoot of Array.isArray(repoRoots) ? repoRoots : []) {
      if (typeof rawRoot !== "string" || !rawRoot.trim()) continue;
      const resolvedRoot = path.resolve(rawRoot.trim());
      const realRoot = resolveBestEffortPath(resolvedRoot);
      if (
        isSubPathOrEqual(resolved, resolvedRoot, platform) ||
        isSubPathOrEqual(realResolved, realRoot, platform)
      ) {
        throw new Error(
          `Unsafe output path: refuses writing real-site artifacts inside git repository (${resolvedRoot}): ${resolved}`
        );
      }
    }

    const gitCheck = hasGitSegmentOrAncestor(resolved, platform);
    if (gitCheck.insideGit) {
      throw new Error(
        `Unsafe output path: refuses writing real-site artifacts ${gitCheck.reason}: ${resolved}`
      );
    }
    const realGitCheck = hasGitSegmentOrAncestor(realResolved, platform);
    if (realGitCheck.insideGit) {
      throw new Error(
        `Unsafe output path: refuses writing real-site artifacts ${realGitCheck.reason}: ${realResolved}`
      );
    }
  }

  return resolved;
}

function matchesForbiddenBrowserExecutable(execPath) {
  const raw = String(execPath || "");
  const posix = raw.replace(/\\/g, "/");
  return FORBIDDEN_SYSTEM_BROWSER_EXEC_PATTERNS.some(
    (pattern) => pattern.test(raw) || pattern.test(posix)
  );
}

function assertAllowedBrowserExecutable(execPath, sourceLabel, { resolveReal = false } = {}) {
  if (matchesForbiddenBrowserExecutable(execPath)) {
    throw new Error(
      `Forbidden browser executable (${sourceLabel}): Microsoft Edge / system browsers are strictly prohibited. ` +
        `Use standalone Playwright Chromium only (${execPath}).`
    );
  }
  if (!resolveReal) return execPath;

  let st = null;
  try {
    st = lstatSync(execPath);
  } catch {
    return execPath;
  }

  let realTarget;
  try {
    realTarget = realpathSync(execPath);
  } catch (err) {
    throw new Error(
      `Invalid browser executable (${sourceLabel}): ${st.isSymbolicLink() ? "dangling or unresolvable symlink" : "unresolvable path"} at ${execPath} (${err?.code || err?.message}).`
    );
  }

  if (matchesForbiddenBrowserExecutable(realTarget)) {
    throw new Error(
      `Forbidden browser executable (${sourceLabel}): "${execPath}" resolves to prohibited system browser "${realTarget}". ` +
        `Use standalone Playwright Chromium only.`
    );
  }
  return realTarget;
}

function parseRevisionFromPath(execPath) {
  const match = /[\\/]chromium-(\d+)(?:[\\/]|$)/i.exec(String(execPath || ""));
  return match ? Number(match[1]) : null;
}

function chromiumBinaryCandidatesForPlatform(platform) {
  if (platform === "win32") {
    return [
      ["chrome-win64", "chrome.exe"],
      ["chrome-win", "chrome.exe"],
    ];
  }
  if (platform === "darwin") {
    return [
      ["chrome-mac-arm64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"],
      ["chrome-mac-x64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"],
      ["chrome-mac", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"],
      ["chrome-mac-arm64", "Chromium.app", "Contents", "MacOS", "Chromium"],
      ["chrome-mac-x64", "Chromium.app", "Contents", "MacOS", "Chromium"],
      ["chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium"],
    ];
  }
  return [
    ["chrome-linux64", "chrome"],
    ["chrome-linux", "chrome"],
  ];
}

function playwrightCacheDirs({ localAppData, homeDir, platform }) {
  const dirs = [];
  const customEnvOverride = localAppData !== undefined || homeDir !== undefined;
  if (!customEnvOverride) {
    const pwPath = process.env.PLAYWRIGHT_BROWSERS_PATH;
    if (pwPath && pwPath !== "0") {
      dirs.push(path.resolve(pwPath));
    }
  }

  if (platform === "win32") {
    if (typeof localAppData === "string" && localAppData.trim()) {
      dirs.push(path.join(localAppData.trim(), "ms-playwright"));
    } else if (typeof homeDir === "string" && homeDir.trim()) {
      dirs.push(path.join(homeDir.trim(), "AppData", "Local", "ms-playwright"));
    } else {
      const base = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
      dirs.push(path.join(base, "ms-playwright"));
    }
  } else if (platform === "darwin") {
    const h = typeof homeDir === "string" && homeDir.trim() ? homeDir.trim() : os.homedir();
    dirs.push(path.join(h, "Library", "Caches", "ms-playwright"));
  } else {
    if (!customEnvOverride && process.env.XDG_CACHE_HOME) {
      dirs.push(path.join(process.env.XDG_CACHE_HOME, "ms-playwright"));
    }
    const h = typeof homeDir === "string" && homeDir.trim() ? homeDir.trim() : os.homedir();
    dirs.push(path.join(h, ".cache", "ms-playwright"));
  }

  return [...new Set(dirs)];
}

/**
 * Locates standalone Playwright Chromium (never Edge/system browser).
 * Order: envPath -> playwrightExecutable -> highest revision `chromium-*` in Playwright cache.
 */
export function findPlaywrightChromium({
  envPath,
  playwrightExecutable,
  localAppData,
  homeDir,
  platform = process.platform,
  existsFn = existsSync,
  readdirFn = readdirSync,
} = {}) {
  const useRealFs = existsFn === existsSync;
  const effectiveEnv = envPath !== undefined ? envPath : process.env.RESUME_PRO_CHROMIUM_PATH;
  if (typeof effectiveEnv === "string" && effectiveEnv.trim()) {
    const trimmed = effectiveEnv.trim();
    assertAllowedBrowserExecutable(trimmed, "RESUME_PRO_CHROMIUM_PATH", { resolveReal: false });

    if (useRealFs) {
      // Fail closed if explicit env override is a dangling symlink or missing path (never silently fall back).
      let st = null;
      try {
        st = lstatSync(trimmed);
      } catch {
        throw new Error(
          `Configured RESUME_PRO_CHROMIUM_PATH does not exist: ${trimmed}`
        );
      }
      if (st.isSymbolicLink()) {
        const realPath = assertAllowedBrowserExecutable(trimmed, "RESUME_PRO_CHROMIUM_PATH", {
          resolveReal: true,
        });
        return {
          executablePath: realPath,
          source: "env",
          revision: parseRevisionFromPath(realPath) ?? parseRevisionFromPath(trimmed),
        };
      }
    }

    if (!existsFn(trimmed)) {
      throw new Error(
        `Configured RESUME_PRO_CHROMIUM_PATH does not exist: ${trimmed}`
      );
    }

    const finalPath = assertAllowedBrowserExecutable(trimmed, "RESUME_PRO_CHROMIUM_PATH", {
      resolveReal: useRealFs,
    });
    return {
      executablePath: finalPath,
      source: "env",
      revision: parseRevisionFromPath(finalPath) ?? parseRevisionFromPath(trimmed),
    };
  }

  if (typeof playwrightExecutable === "string" && playwrightExecutable.trim()) {
    const trimmed = playwrightExecutable.trim();
    assertAllowedBrowserExecutable(trimmed, "playwrightExecutable", { resolveReal: useRealFs });
    if (existsFn(trimmed)) {
      const finalPath = assertAllowedBrowserExecutable(trimmed, "playwrightExecutable", {
        resolveReal: useRealFs,
      });
      return {
        executablePath: finalPath,
        source: "playwright",
        revision: parseRevisionFromPath(finalPath) ?? parseRevisionFromPath(trimmed),
      };
    }
  }

  const cacheDirs = playwrightCacheDirs({ localAppData, homeDir, platform });
  const candidates = [];
  for (const cacheDir of cacheDirs) {
    let entries;
    try {
      entries = readdirFn(cacheDir);
    } catch {
      continue;
    }
    for (const rawEntry of entries) {
      const name = typeof rawEntry === "string" ? rawEntry : rawEntry?.name;
      if (!name) continue;
      const match = /^chromium-(\d+)$/.exec(name);
      if (!match) continue;
      candidates.push({
        revision: Number(match[1]),
        dirPath: path.join(cacheDir, name),
      });
    }
  }

  candidates.sort((a, b) => b.revision - a.revision);
  const relBinaries = chromiumBinaryCandidatesForPlatform(platform);

  for (const candidate of candidates) {
    for (const parts of relBinaries) {
      const fullPath = path.join(candidate.dirPath, ...parts);
      if (existsFn(fullPath)) {
        const finalPath = assertAllowedBrowserExecutable(fullPath, "playwright-cache", {
          resolveReal: useRealFs,
        });
        return {
          executablePath: finalPath,
          source: "playwright-cache",
          revision: candidate.revision,
        };
      }
    }
  }

  throw new Error(
    "Playwright Chromium binary not found. Install standalone Playwright Chromium with:\n" +
      "  npm run install:browsers --prefix tests/browser\n" +
      "Or point RESUME_PRO_CHROMIUM_PATH to a standalone Playwright Chromium executable (never Edge)."
  );
}

/** Checks whether a PID currently exists on the host OS. */
export function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if (err && err.code === "EPERM") return true;
    return false;
  }
}

export function getSessionLockPath(profileDir) {
  const canonicalDir = resolveBestEffortPath(profileDir);
  return path.join(path.dirname(canonicalDir), `${path.basename(canonicalDir)}${SESSION_LOCK_SUFFIX}`);
}

function normalizeLockRecord(parsed, fallbackProfileDir) {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  return {
    pid: Number.isInteger(parsed.pid) ? parsed.pid : null,
    browserPid: Number.isInteger(parsed.browserPid) ? parsed.browserPid : null,
    browserLaunchStarted: Boolean(parsed.browserLaunchStarted),
    nonce: typeof parsed.nonce === "string" ? parsed.nonce : "",
    startedAt: typeof parsed.startedAt === "string" ? parsed.startedAt : "",
    mode: typeof parsed.mode === "string" ? parsed.mode : "",
    profileDir: typeof parsed.profileDir === "string" ? parsed.profileDir : resolveBestEffortPath(fallbackProfileDir),
    executablePath: typeof parsed.executablePath === "string" ? parsed.executablePath : "",
  };
}

function readLockFileDetailed(lockPath, fallbackProfileDir) {
  let rawText;
  try {
    rawText = readFileSync(lockPath, "utf8");
  } catch (err) {
    if (err && err.code === "ENOENT") {
      return { exists: false, corrupted: false, lock: null };
    }
    return { exists: true, corrupted: true, lock: null };
  }
  try {
    const parsed = JSON.parse(rawText);
    const lock = normalizeLockRecord(parsed, fallbackProfileDir);
    if (!lock) {
      return { exists: true, corrupted: true, lock: null };
    }
    return { exists: true, corrupted: false, lock };
  } catch {
    return { exists: true, corrupted: true, lock: null };
  }
}

export function evaluateSessionLock(lock, { isAlive = isProcessAlive } = {}) {
  if (!lock) {
    return { status: "unlocked", blocking: false, reason: "none", detail: "" };
  }
  if (Number.isInteger(lock.pid) && isAlive(lock.pid)) {
    return {
      status: "active",
      blocking: true,
      reason: "cli-alive",
      detail: `active ${lock.mode || "acceptance"} session (PID ${lock.pid}, started ${lock.startedAt || "unknown"})`,
    };
  }
  if (Number.isInteger(lock.browserPid) && isAlive(lock.browserPid)) {
    return {
      status: "active",
      blocking: true,
      reason: "browser-alive",
      detail: `active browser process (browserPid ${lock.browserPid}, mode=${lock.mode || "acceptance"})`,
    };
  }
  if (lock.browserLaunchStarted === true && !Number.isInteger(lock.browserPid)) {
    return {
      status: "active",
      blocking: true,
      reason: "mid-launch-uncertain",
      detail: `session interrupted mid-browser-launch before browser PID was recorded (started ${lock.startedAt || "unknown"})`,
    };
  }
  return {
    status: "stale",
    blocking: false,
    reason: "dead-owner",
    detail: `stale lock from dead PID ${lock.pid ?? "unknown"}`,
  };
}

export function readSessionLock(profileDir) {
  const canonicalDir = resolveBestEffortPath(profileDir);
  const lockPath = getSessionLockPath(canonicalDir);
  const info = readLockFileDetailed(lockPath, canonicalDir);
  return info.lock;
}

export function inspectSessionLock(profileDir, { isAlive = isProcessAlive } = {}) {
  const canonicalDir = resolveBestEffortPath(profileDir);
  const lockPath = getSessionLockPath(canonicalDir);
  const info = readLockFileDetailed(lockPath, canonicalDir);
  if (!info.exists) {
    return { exists: false, corrupted: false, lockPath, lock: null, evaluation: evaluateSessionLock(null, { isAlive }) };
  }
  if (info.corrupted) {
    return {
      exists: true,
      corrupted: true,
      lockPath,
      lock: null,
      evaluation: {
        status: "corrupted",
        blocking: true,
        reason: "corrupted-lock",
        detail: `corrupted or unreadable lock file at "${lockPath}"`,
      },
    };
  }
  return {
    exists: true,
    corrupted: false,
    lockPath,
    lock: info.lock,
    evaluation: evaluateSessionLock(info.lock, { isAlive }),
  };
}

function writeExclusiveJsonFile(filePath, record) {
  const fd = openSync(filePath, "wx");
  try {
    writeFileSync(fd, `${JSON.stringify(record, null, 2)}\n`, "utf8");
  } finally {
    closeSync(fd);
  }
}

function safeUnlink(filePath) {
  try {
    unlinkSync(filePath);
  } catch (err) {
    if (err && err.code !== "ENOENT") throw err;
  }
}

function acquireRecoveryMutex(recoveryPath, pid, isAlive) {
  const nonce = crypto.randomBytes(6).toString("hex");
  const payload = { pid, nonce, startedAt: new Date().toISOString() };
  try {
    writeExclusiveJsonFile(recoveryPath, payload);
    return true;
  } catch (err) {
    if (!err || err.code !== "EEXIST") throw err;
  }

  // Inspect existing recovery mutex; fail closed if unreadable, brand-new, or holder is alive.
  let holderPid = null;
  let ageMs = 0;
  try {
    const st = statSync(recoveryPath);
    ageMs = Date.now() - st.mtimeMs;
    const parsed = JSON.parse(readFileSync(recoveryPath, "utf8"));
    if (!parsed || typeof parsed !== "object" || !Number.isInteger(parsed.pid)) {
      return false;
    }
    holderPid = parsed.pid;
  } catch {
    return false;
  }

  if (isAlive(holderPid) || ageMs < 2000) {
    return false;
  }

  // Atomically rename stale recovery mutex to a unique reclaim path instead of blind unlink.
  const reclaimedPath = `${recoveryPath}.reclaimed.${pid}.${nonce}`;
  try {
    renameSync(recoveryPath, reclaimedPath);
  } catch {
    return false;
  }
  try {
    const renamed = JSON.parse(readFileSync(reclaimedPath, "utf8"));
    if (Number.isInteger(renamed?.pid) && isAlive(renamed.pid)) {
      try {
        renameSync(reclaimedPath, recoveryPath);
      } catch {
        // Ignore restore failure if another holder took over.
      }
      return false;
    }
  } catch {
    // Reclaimed file was unreadable; clean up only the renamed copy.
  }
  safeUnlink(reclaimedPath);

  try {
    writeExclusiveJsonFile(recoveryPath, payload);
    return true;
  } catch (err) {
    if (err && err.code === "EEXIST") return false;
    throw err;
  }
}

export function acquireSessionLock(
  profileDir,
  {
    pid = process.pid,
    browserPid = null,
    browserLaunchStarted = false,
    mode = "login",
    executablePath = "",
    startedAt = new Date().toISOString(),
    isAlive = isProcessAlive,
  } = {}
) {
  const canonicalDir = resolveBestEffortPath(profileDir);
  const lockPath = getSessionLockPath(canonicalDir);
  const recoveryPath = `${lockPath}.recovering`;
  mkdirSync(path.dirname(lockPath), { recursive: true });

  const record = {
    pid,
    browserPid: Number.isInteger(browserPid) ? browserPid : null,
    browserLaunchStarted: Boolean(browserLaunchStarted),
    nonce: crypto.randomBytes(8).toString("hex"),
    startedAt,
    mode: String(mode || "login"),
    profileDir: canonicalDir,
    executablePath: String(executablePath || ""),
  };

  // Fast path: atomic exclusive creation (O_CREAT | O_EXCL).
  try {
    writeExclusiveJsonFile(lockPath, record);
    return record;
  } catch (err) {
    if (!err || err.code !== "EEXIST") throw err;
  }

  // Slow path: serialize stale-lock inspection & atomic reclamation.
  if (!acquireRecoveryMutex(recoveryPath, pid, isAlive)) {
    const current = readSessionLock(canonicalDir);
    throw new Error(
      `Profile lock is currently busy (concurrent lock acquisition or recovery in progress` +
        `${current?.pid ? `, holder PID ${current.pid}` : ""}) at ${canonicalDir}.`
    );
  }

  try {
    const info = readLockFileDetailed(lockPath, canonicalDir);
    if (!info.exists) {
      try {
        writeExclusiveJsonFile(lockPath, record);
        return record;
      } catch (err) {
        if (err && err.code === "EEXIST") {
          const racing = readSessionLock(canonicalDir);
          throw new Error(
            `Profile lock race detected: active session (PID ${racing?.pid ?? "unknown"}) holds ${canonicalDir}.`
          );
        }
        throw err;
      }
    }

    // Fail closed on corrupted/unreadable lock files (never blindly unlink).
    if (info.corrupted || !info.lock) {
      throw new Error(
        `Corrupted or unreadable session lock file at "${lockPath}". ` +
          `Verify no acceptance browser session is running, then remove "${lockPath}" manually.`
      );
    }

    const state = evaluateSessionLock(info.lock, { isAlive });
    if (state.blocking) {
      throw new Error(
        `Profile is already locked (${state.detail}) at ${canonicalDir}. ` +
          (state.reason === "mid-launch-uncertain"
            ? `Verify no orphaned Playwright Chromium process is running before manually removing "${lockPath}".`
            : `Close that session before launching another.`)
      );
    }

    // Atomically move the evaluated stale lock to a unique reclaim path before unlinking.
    const stalePath = `${lockPath}.stale.${pid}.${record.nonce}`;
    try {
      renameSync(lockPath, stalePath);
    } catch (err) {
      if (err && err.code === "ENOENT") {
        // Released concurrently; proceed to exclusive acquire below.
      } else {
        throw new Error(
          `Profile lock race detected while reclaiming stale lock at "${lockPath}": ${err?.message || err}`
        );
      }
    }

    if (existsSync(stalePath)) {
      const movedInfo = readLockFileDetailed(stalePath, canonicalDir);
      if (movedInfo.exists && !movedInfo.corrupted && movedInfo.lock) {
        const movedState = evaluateSessionLock(movedInfo.lock, { isAlive });
        if (movedState.blocking) {
          try {
            renameSync(stalePath, lockPath);
          } catch {
            // Ignore if another lock already exists.
          }
          throw new Error(
            `Profile is already locked (${movedState.detail}) at ${canonicalDir}.`
          );
        }
      }
      safeUnlink(stalePath);
    }

    try {
      writeExclusiveJsonFile(lockPath, record);
      return record;
    } catch (err) {
      if (err && err.code === "EEXIST") {
        const racing = readSessionLock(canonicalDir);
        throw new Error(
          `Profile lock race detected: active session (PID ${racing?.pid ?? "unknown"}) holds ${canonicalDir}.`
        );
      }
      throw err;
    }
  } finally {
    safeUnlink(recoveryPath);
  }
}

export function updateSessionLock(profileDir, patch = {}, { pid } = {}) {
  const canonicalDir = resolveBestEffortPath(profileDir);
  const lockPath = getSessionLockPath(canonicalDir);
  const existing = readSessionLock(canonicalDir);
  if (!existing) {
    throw new Error(`Cannot update missing session lock for ${canonicalDir}.`);
  }
  if (pid !== undefined && Number.isInteger(existing.pid) && existing.pid !== pid) {
    throw new Error(
      `Refusing to update session lock owned by PID ${existing.pid} from PID ${pid}.`
    );
  }

  const next = {
    ...existing,
    browserPid:
      patch.browserPid !== undefined
        ? (Number.isInteger(patch.browserPid) ? patch.browserPid : null)
        : existing.browserPid,
    browserLaunchStarted:
      patch.browserLaunchStarted !== undefined
        ? Boolean(patch.browserLaunchStarted)
        : existing.browserLaunchStarted,
    mode: patch.mode !== undefined ? String(patch.mode) : existing.mode,
    executablePath:
      patch.executablePath !== undefined ? String(patch.executablePath) : existing.executablePath,
  };

  const tmpPath = `${lockPath}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(tmpPath, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  try {
    renameSync(tmpPath, lockPath);
  } catch {
    // Fallback on Windows if AV briefly holds the destination file.
    safeUnlink(tmpPath);
    writeFileSync(lockPath, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  }
  return next;
}

export function releaseSessionLock(profileDir, { pid } = {}) {
  const canonicalDir = resolveBestEffortPath(profileDir);
  const lockPath = getSessionLockPath(canonicalDir);
  if (!existsSync(lockPath)) return false;

  if (pid !== undefined) {
    const existing = readSessionLock(canonicalDir);
    if (existing && Number.isInteger(existing.pid) && existing.pid !== pid) {
      return false;
    }
  }

  try {
    unlinkSync(lockPath);
    return true;
  } catch (err) {
    if (err && err.code === "ENOENT") return false;
    throw err;
  }
}

export function writeProfileMarker(profileDir) {
  const resolvedDir = path.resolve(profileDir);
  mkdirSync(resolvedDir, { recursive: true });
  const markerPath = path.join(resolvedDir, PROFILE_MARKER_FILENAME);
  if (existsSync(markerPath)) {
    try {
      const existing = JSON.parse(readFileSync(markerPath, "utf8"));
      if (existing && existing.marker === "resume-pro-acceptance-profile") {
        return existing;
      }
    } catch {
      // Rewrite corrupt marker cleanly.
    }
  }
  const record = {
    marker: "resume-pro-acceptance-profile",
    version: 1,
    createdAt: new Date().toISOString(),
  };
  writeFileSync(markerPath, `${JSON.stringify(record, null, 2)}\n`, "utf8");
  return record;
}

function isRegularFile(filePath) {
  try {
    return lstatSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function hasHarnessInitializationEvidence(profileDir) {
  const resolvedDir = path.resolve(profileDir);
  const markerPath = path.join(resolvedDir, PROFILE_MARKER_FILENAME);
  if (isRegularFile(markerPath)) {
    try {
      const parsed = JSON.parse(readFileSync(markerPath, "utf8"));
      if (parsed && parsed.marker === "resume-pro-acceptance-profile") {
        return true;
      }
    } catch {
      // Fall through to check other harness artifacts.
    }
  }
  return [SITES_FILENAME, STARTER_HTML_FILENAME, LOCAL_CONFIG_FILENAME].some((name) =>
    isRegularFile(path.join(resolvedDir, name))
  );
}

function sanitizeSiteRecord(raw) {
  if (!raw || typeof raw !== "object") return null;
  const host = String(raw.host || "").trim().toLowerCase();
  if (!host) return null;
  return {
    host,
    label: String(raw.label || host).trim(),
    authMethod: ALLOWED_AUTH_METHODS.includes(raw.authMethod) ? raw.authMethod : String(raw.authMethod || "").trim(),
    lastLoginAt: typeof raw.lastLoginAt === "string" ? raw.lastLoginAt : null,
    lastVerifiedAt: typeof raw.lastVerifiedAt === "string" ? raw.lastVerifiedAt : null,
    lastStatus: typeof raw.lastStatus === "string" ? raw.lastStatus : "",
    notes: typeof raw.notes === "string" ? raw.notes.trim() : "",
  };
}

export function readSitesRegistry(profileDir) {
  const sitesPath = path.join(path.resolve(profileDir), SITES_FILENAME);
  if (!existsSync(sitesPath)) {
    return { version: 1, sites: [] };
  }
  try {
    const parsed = JSON.parse(readFileSync(sitesPath, "utf8"));
    const rawSites = Array.isArray(parsed?.sites) ? parsed.sites : Array.isArray(parsed) ? parsed : [];
    const sites = rawSites.map(sanitizeSiteRecord).filter(Boolean);
    return { version: 1, sites };
  } catch {
    return { version: 1, sites: [] };
  }
}

export function recordSiteEvent(profileDir, event = {}) {
  const resolvedDir = path.resolve(profileDir);
  mkdirSync(resolvedDir, { recursive: true });

  let host = String(event.host || "").trim().toLowerCase();
  if (!host && event.url) {
    const parsedUrl = new URL(String(event.url));
    host = parsedUrl.hostname.toLowerCase();
  }
  if (!host) {
    throw new Error("recordSiteEvent requires a valid host or url.");
  }

  const registry = readSitesRegistry(resolvedDir);
  const timestamp = typeof event.timestamp === "string" && event.timestamp ? event.timestamp : new Date().toISOString();
  const existingIdx = registry.sites.findIndex((s) => s.host.toLowerCase() === host);
  const prior = existingIdx >= 0 ? registry.sites[existingIdx] : null;

  const next = sanitizeSiteRecord({
    host,
    label: event.label || prior?.label || host,
    authMethod: event.authMethod || prior?.authMethod || "",
    lastLoginAt: event.eventType === "login" ? timestamp : (event.lastLoginAt ?? prior?.lastLoginAt ?? null),
    lastVerifiedAt: event.eventType === "verify" ? timestamp : (event.lastVerifiedAt ?? prior?.lastVerifiedAt ?? null),
    lastStatus: event.status !== undefined ? String(event.status) : (event.lastStatus ?? prior?.lastStatus ?? ""),
    notes: event.notes !== undefined ? String(event.notes) : (prior?.notes ?? ""),
  });

  if (existingIdx >= 0) {
    registry.sites[existingIdx] = next;
  } else {
    registry.sites.push(next);
  }

  const sitesPath = path.join(resolvedDir, SITES_FILENAME);
  writeFileSync(sitesPath, `${JSON.stringify(registry, null, 2)}\n`, "utf8");
  return { site: next, registry };
}

const SAFE_EMAIL_LOCAL_RE = /^[A-Za-z0-9._+-]{1,64}$/;
const SAFE_EMAIL_DOMAIN_LABEL_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const SAFE_EMAIL_TLD_RE = /^[A-Za-z]{2,63}$/;

/**
 * Validates a synthetic/test email address strictly (ASCII, max 254 chars,
 * no whitespace, control chars, or shell/cmd metacharacters).
 */
export function isValidTestEmail(email) {
  if (typeof email !== "string") return false;
  const trimmed = email.trim();
  if (!trimmed || trimmed.length > 254) return false;
  if (/[\s\r\n\0&|<>"'%^!;`$\\]/.test(trimmed)) return false;
  const parts = trimmed.split("@");
  if (parts.length !== 2) return false;
  const [local, domain] = parts;
  if (!SAFE_EMAIL_LOCAL_RE.test(local)) return false;
  if (local.startsWith(".") || local.endsWith(".") || local.includes("..")) return false;
  if (!domain || domain.length > 253 || !domain.includes(".")) return false;
  const labels = domain.split(".");
  if (labels.length < 2) return false;
  if (!SAFE_EMAIL_TLD_RE.test(labels[labels.length - 1])) return false;
  return labels.every((label) => SAFE_EMAIL_DOMAIN_LABEL_RE.test(label));
}

export function readLocalConfig(profileDir) {
  const configPath = path.join(path.resolve(profileDir), LOCAL_CONFIG_FILENAME);
  if (!existsSync(configPath)) {
    return { testEmail: "", defaultSites: [] };
  }
  try {
    const parsed = JSON.parse(readFileSync(configPath, "utf8"));
    const rawEmail = typeof parsed?.testEmail === "string" ? parsed.testEmail.trim() : "";
    return {
      testEmail: isValidTestEmail(rawEmail) ? rawEmail : "",
      defaultSites: Array.isArray(parsed?.defaultSites)
        ? parsed.defaultSites
            .filter((item) => item && typeof item === "object" && typeof item.url === "string")
            .map((item) => ({
              label: String(item.label || "").trim(),
              url: String(item.url || "").trim(),
              authMethod: String(item.authMethod || "").trim(),
            }))
        : [],
    };
  } catch {
    return { testEmail: "", defaultSites: [] };
  }
}

export function writeLocalConfig(profileDir, patch = {}) {
  const resolvedDir = path.resolve(profileDir);
  mkdirSync(resolvedDir, { recursive: true });
  const current = readLocalConfig(resolvedDir);
  let nextEmail = current.testEmail;
  if (patch.testEmail !== undefined) {
    const candidate = String(patch.testEmail || "").trim();
    if (candidate && !isValidTestEmail(candidate)) {
      throw new Error("Invalid test email address format.");
    }
    nextEmail = candidate;
  }
  const next = {
    testEmail: nextEmail,
    defaultSites: Array.isArray(patch.defaultSites) ? patch.defaultSites : current.defaultSites,
  };
  const configPath = path.join(resolvedDir, LOCAL_CONFIG_FILENAME);
  writeFileSync(configPath, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  return next;
}

const SAFE_URL_PATH_SEG_RE = /^[a-z][a-z0-9-]{0,19}$/i;
const SENSITIVE_URL_SEG_RE =
  /(?:token|secret|session|ticket|nonce|password|passwd|email|phone|user|uid|cand|candidate|resume|applicant|id)/i;
const HEX_TOKEN_SEG_RE = /^(?=[0-9a-f]{8,}$)(?=[a-f]*\d)[0-9a-f]+$/i;

/**
 * Sanitizes a URL for structured logs/JSON output: preserves origin and generic route
 * segments, replaces token/ID/sensitive segments with `:param`, and strips query & hash.
 */
export function sanitizeUrlForLog(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || "").trim());
  } catch {
    return "";
  }
  const segments = parsed.pathname.split("/").filter(Boolean);
  if (segments.length === 0) {
    return `${parsed.origin}/`;
  }
  const safeSegments = segments.map((seg) => {
    if (
      SAFE_URL_PATH_SEG_RE.test(seg) &&
      !/\d{3,}/.test(seg) &&
      !SENSITIVE_URL_SEG_RE.test(seg) &&
      !HEX_TOKEN_SEG_RE.test(seg)
    ) {
      return seg;
    }
    return ":param";
  });
  return `${parsed.origin}/${safeSegments.join("/")}`;
}

/**
 * Masks an email address for safe status display (e.g. `student@example.test` -> `stu***@example.test`).
 */
export function maskEmail(email) {
  const trimmed = String(email || "").trim();
  if (!trimmed) return "";
  const atIndex = trimmed.lastIndexOf("@");
  if (atIndex <= 0 || atIndex === trimmed.length - 1) return "";
  const local = trimmed.slice(0, atIndex);
  const domain = trimmed.slice(atIndex + 1);
  if (local.length <= 1) return `***@${domain}`;
  if (local.length <= 3) return `${local.slice(0, 1)}***@${domain}`;
  return `${local.slice(0, 3)}***@${domain}`;
}

function findNestedGitRepo(dirPath, platform = process.platform) {
  const stack = [path.resolve(dirPath)];
  while (stack.length > 0) {
    const cur = stack.pop();
    let entries;
    try {
      entries = readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const isDotGit = isWindows(platform) ? entry.name.toLowerCase() === ".git" : entry.name === ".git";
      if (isDotGit) {
        return cur;
      }
      if (entry.isDirectory()) {
        stack.push(path.join(cur, entry.name));
      }
    }
  }
  return null;
}

/**
 * Guard for `reset --confirm`: refuses deletion unless confirmed, safe profile dir,
 * not an ancestor of any protected repo, no nested `.git` at any depth, located under
 * `.test-profiles` or named with `resume-pro`, initialized by the harness (if existing & non-empty),
 * and unlocked.
 */
export function assertSafeResetTarget(
  profileDir,
  {
    repoRoots = [],
    confirm = false,
    homeDir = os.homedir(),
    platform = process.platform,
    isAlive = isProcessAlive,
    checkLock = true,
  } = {}
) {
  if (confirm !== true) {
    throw new Error("Refusing to reset profile without explicit confirmation (--confirm).");
  }

  const resolvedLexical = path.resolve(String(profileDir || "").trim());
  const canonical = assertSafeProfileDir(profileDir, { repoRoots, homeDir, platform });
  const segs = pathSegments(canonical).map((s) => (isWindows(platform) ? s.toLowerCase() : s));
  const baseName = path.basename(canonical).toLowerCase();
  const parentSegs = segs.slice(0, -1);

  const hasTestProfilesParent = parentSegs.includes(".test-profiles");
  const hasResumeProBasename = baseName.includes("resume-pro");
  if (!hasTestProfilesParent && !hasResumeProBasename) {
    throw new Error(
      `Refusing to delete "${canonical}": reset targets must either reside inside a ".test-profiles" ` +
        `directory or have a folder name containing "resume-pro".`
    );
  }

  // Refuse deleting any directory that is an ancestor of a protected repository root.
  for (const rawRoot of Array.isArray(repoRoots) ? repoRoots : []) {
    if (typeof rawRoot !== "string" || !rawRoot.trim()) continue;
    const resolvedRoot = path.resolve(rawRoot.trim());
    const realRoot = resolveBestEffortPath(resolvedRoot);
    if (
      isSubPathOrEqual(resolvedRoot, resolvedLexical, platform) ||
      isSubPathOrEqual(resolvedRoot, canonical, platform) ||
      isSubPathOrEqual(realRoot, canonical, platform)
    ) {
      throw new Error(
        `Refusing to delete "${canonical}": directory is an ancestor of protected repository "${resolvedRoot}".`
      );
    }
  }

  let targetStat = null;
  try {
    targetStat = lstatSync(resolvedLexical);
  } catch (err) {
    if (!err || err.code !== "ENOENT") {
      throw new Error(`Refusing to reset "${canonical}": cannot inspect target (${err?.code || err?.message}).`);
    }
  }

  if (targetStat) {
    if (targetStat.isSymbolicLink() || !targetStat.isDirectory()) {
      throw new Error(`Refusing to reset "${canonical}": target must be a regular directory.`);
    }

    const nestedGit = findNestedGitRepo(canonical, platform);
    if (nestedGit) {
      throw new Error(
        `Refusing to delete "${canonical}": directory contains nested git working tree "${nestedGit}".`
      );
    }

    const entries = readdirSync(canonical);
    if (entries.length > 0 && !hasHarnessInitializationEvidence(canonical)) {
      throw new Error(
        `Refusing to delete "${canonical}": existing non-empty directory has no acceptance harness ` +
          `initialization evidence (${PROFILE_MARKER_FILENAME}, ${SITES_FILENAME}, ${STARTER_HTML_FILENAME}, or ${LOCAL_CONFIG_FILENAME}).`
      );
    }
  }

  if (checkLock) {
    const lockInfo = inspectSessionLock(canonical, { isAlive });
    if (lockInfo.evaluation.blocking) {
      throw new Error(
        `Refusing to reset active profile "${canonical}": ${lockInfo.evaluation.detail}.`
      );
    }
  }

  return canonical;
}

// ============================================================================
// OTP & Verification Link Extraction
// ============================================================================

const OTP_CUE_SOURCE =
  "(?:验证码|动态码|校验码|安全码|登录码|注册码|确认码|激活码|动态口令|一次性密码|短信码|" +
  "verification\\s+code|verify\\s+code|one[-\\s]?time\\s+(?:pass(?:word|code)|code)|" +
  "security\\s+code|passcode|login\\s+code|sign[-\\s]?in\\s+code|confirmation\\s+code|" +
  "auth(?:entication)?\\s+code|access\\s+code|\\botp\\b)";

const OTP_CUE_RE = new RegExp(OTP_CUE_SOURCE, "gi");
const HEADER_SKIP_LINE_RE =
  /^\s*(?:From|To|Cc|Bcc|Date|Message-ID|In-Reply-To|References|Received|MIME-Version|Content-Type|Content-Transfer-Encoding|Return-Path|Delivered-To|DKIM-Signature|ARC-[A-Za-z-]+|X-[A-Za-z0-9-]+):/i;
const URL_RE = /https?:\/\/[^\s<>"'`\u3000-\u303F\uFF00-\uFFEF]+/gi;
const HTTPS_URL_RE = /https:\/\/[^\s<>"'`\u3000-\u303F\uFF00-\uFFEF]+/gi;
const AUTH_LINK_INCLUDE_RE =
  /verify|confirm|activate|auth|magic|sign-?in|log-?in|register|invite|token=|code=/i;
const AUTH_LINK_EXCLUDE_RE =
  /unsubscribe|opt-?out|privacy|terms|legal|policy|cookie|help|support|faq|feedback|preferences|manage-subscription|tracking\/open|pixel/i;
const STATIC_ASSET_EXT_RE = /\.(?:png|jpe?g|gif|webp|svg|ico|bmp|woff2?|ttf|otf|eot|css|js|mp4|webm|pdf|zip)$/i;
const LINK_CONTEXT_CUE_RE =
  /点击|验证|激活|确认|登录|完成注册|verify|confirm|activate|sign[\s-]?in|log[\s-]?in|magic\s+link|complete\s+registration/i;

function isYearNumber(token) {
  if (!/^\d{4}$/.test(token)) return false;
  const num = Number(token);
  return num >= 1990 && num <= 2099;
}

function isValidOtpShape(token) {
  if (/^\d{4,8}$/.test(token)) {
    return true;
  }
  if (/^[A-Z0-9]{6}$/.test(token)) {
    // Require both at least one uppercase ASCII letter and at least one digit
    // so normal 6-letter English words (VERIFY, RESUME, SUBMIT) are never matched.
    return /[A-Z]/.test(token) && /\d/.test(token);
  }
  return false;
}

const YEAR_BEFORE_CONTEXT_RE =
  /(?:©|copyright|\(c\)|版权(?:所有)?|year|年度|since|in|on|from|until|through|est\.?|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s*[,，]?\s*$/i;
const YEAR_AFTER_CONTEXT_RE =
  /^\s*(?:年|届|年度|[-/.]\d{1,2}|(?:spring|summer|fall|autumn|winter|campus|graduate|recruiting|careers|all\s+rights|example|inc\.?|corp\.?|ltd\.?|llc|co\.?)\b)/i;

function isTokenFalsePositive(token, lineText, matchStart, matchEnd) {
  if (!isValidOtpShape(token)) return true;

  const before = lineText.slice(Math.max(0, matchStart - 28), matchStart);
  const after = lineText.slice(matchEnd, Math.min(lineText.length, matchEnd + 24));
  const prevChar = matchStart > 0 ? lineText[matchStart - 1] : "";
  const nextChar = matchEnd < lineText.length ? lineText[matchEnd] : "";

  // Part of a longer alphanumeric/digit sequence (10+ digit IDs, phone numbers, hashes)
  if (/[A-Za-z0-9_]/.test(prevChar) || /[A-Za-z0-9_]/.test(nextChar)) return true;

  // CSS hex color or 0x hex literal
  if (prevChar === "#" || /0x$/i.test(before) || /(?:color|background|border)\s*:\s*#?$/i.test(before)) {
    return true;
  }

  // UUID or hyphenated phone / date / order number: e.g. 400-800-1234, 2026-05-12, 550e8400-e29b-...
  if (
    (prevChar === "-" && /[A-Za-z0-9]$/.test(before.slice(0, -1))) ||
    (nextChar === "-" && /^[A-Za-z0-9]/.test(after.slice(1)))
  ) {
    return true;
  }
  if (/[/.]/.test(prevChar) && /\d$/.test(before.slice(0, -1))) return true;
  if (/[/.]/.test(nextChar) && /^\d/.test(after.slice(1))) return true;

  // Timezone offset (+0800 / -0500) or time (10:20:30)
  if ((prevChar === "+" || prevChar === "-") && /^\d{4}$/.test(token)) return true;
  if ((prevChar === ":" && /\d$/.test(before.slice(0, -1))) || (nextChar === ":" && /^\d/.test(after.slice(1)))) {
    return true;
  }

  // Port numbers (host:8080, port 8080, 端口 8080)
  if (prevChar === ":" && /[A-Za-z0-9.\]]$/.test(before.slice(0, -1))) return true;
  if (/(?:port|端口)\s*[:：=]?\s*$/i.test(before)) return true;

  // Copyright / date / duration / CSS units / currency / room / phone labels
  if (/(?:©|copyright|\(c\)|版权(?:所有)?)\s*$/i.test(before)) return true;
  if (/(?:电话|手机|客服|热线|座机|tel|phone|fax|order|订单|申请编号|编号|req|id)\s*[:：#=\s]*$/i.test(before)) {
    return true;
  }
  if (/^\s*(?:年|月|日|届|分钟|分|秒|小时|天|px|em|rem|%|ms|mins?|minutes?|seconds?|hours?|days?)\b/i.test(after)) {
    return true;
  }

  // Suppress 1990-2099 4-digit numbers when surrounded by date or copyright context.
  if (isYearNumber(token) && (YEAR_BEFORE_CONTEXT_RE.test(before) || YEAR_AFTER_CONTEXT_RE.test(after))) {
    return true;
  }

  return false;
}

function maskUrlsInLine(line) {
  return line.replace(URL_RE, (m) => " ".repeat(m.length));
}

function sanitizeContext(line) {
  return String(line || "").replace(/\s+/g, " ").trim().slice(0, 120);
}

function cleanUrlTrailingPunctuation(rawUrl) {
  let cleaned = rawUrl;
  while (cleaned.length > 0 && /[.,;:!?)】》」"'>\]]$/.test(cleaned)) {
    const last = cleaned[cleaned.length - 1];
    // Preserve balanced closing parenthesis if the URL actually opened one
    if (last === ")" && (cleaned.match(/\(/g) || []).length >= (cleaned.match(/\)/g) || []).length) {
      break;
    }
    cleaned = cleaned.slice(0, -1);
  }
  return cleaned;
}

/**
 * Extracts OTP / verification codes and HTTPS verification/activation/magic-login links
 * from plain-text email content, ranked by descending confidence.
 */
export function extractOtpAndLinks(text) {
  const input = String(text || "");
  if (!input.trim()) {
    return { codes: [], links: [] };
  }

  const lines = input.replace(/\r\n?/g, "\n").split("\n");
  const codeMap = new Map();
  const addCode = (code, confidence, reason, context) => {
    const existing = codeMap.get(code);
    if (!existing || confidence > existing.confidence) {
      codeMap.set(code, { code, confidence, reason, context: sanitizeContext(context) });
    }
  };

  // Preprocess lines, skipping email transport headers (keep Subject:).
  const bodyLines = lines.map((rawLine) => {
    if (HEADER_SKIP_LINE_RE.test(rawLine)) return "";
    return maskUrlsInLine(rawLine);
  });

  // Track which lines contain an OTP cue.
  const cueLineIndices = [];
  for (let idx = 0; idx < bodyLines.length; idx += 1) {
    const line = bodyLines[idx];
    if (!line) continue;
    OTP_CUE_RE.lastIndex = 0;
    if (OTP_CUE_RE.test(line)) {
      cueLineIndices.push(idx);
    }
  }

  const TOKEN_RE = /\b(\d{4,8}|[A-Z0-9]{6})\b/g;

  // 1. Scan lines that directly contain an OTP cue.
  for (const idx of cueLineIndices) {
    const line = bodyLines[idx];
    const cueMatches = [...line.matchAll(new RegExp(OTP_CUE_SOURCE, "gi"))];
    if (cueMatches.length === 0) continue;

    TOKEN_RE.lastIndex = 0;
    let m;
    while ((m = TOKEN_RE.exec(line)) !== null) {
      const token = m[1];
      const start = m.index;
      const end = start + token.length;
      if (isTokenFalsePositive(token, line, start, end)) continue;

      let bestConf = 0;
      let bestReason = "";
      const yearLike = isYearNumber(token);
      for (const cue of cueMatches) {
        const cueStart = cue.index ?? 0;
        const cueEnd = cueStart + cue[0].length;
        if (start >= cueEnd) {
          const between = line.slice(cueEnd, start);
          if (between.length <= 36 && !/[。！？;；]/.test(between)) {
            const directSep = /^[\s:：=\-—–是为您如下【\[(*`'"“‘)\]）】]*(?:is|are|:|：|为|是)?[\s:：=\-—–【\[(*`'"“‘]*$/i.test(
              between
            );
            // Year-like 4-digit codes (1990-2099) require a direct explicit OTP separator.
            if (yearLike && !directSep) continue;
            const conf = directSep ? 0.96 : 0.9;
            if (conf > bestConf) {
              bestConf = conf;
              bestReason = directSep ? "direct-after-cue" : "near-after-cue";
            }
          }
        } else if (end <= cueStart) {
          const between = line.slice(end, cueStart);
          if (between.length <= 36 && !/[。！？;；]/.test(between)) {
            const directBefore = /^[\s\]】)）"'`*]*(?:is\s+(?:your|the)\b|为|是)/i.test(between);
            if (yearLike && !directBefore) continue;
            const conf = 0.88;
            if (conf > bestConf) {
              bestConf = conf;
              bestReason = "before-cue";
            }
          }
        }
      }

      if (bestConf > 0) {
        // Slightly prefer 6-digit numeric codes when tie-breaking
        const lengthBonus = /^\d{6}$/.test(token) ? 0.02 : 0;
        addCode(token, Math.min(0.99, Number((bestConf + lengthBonus).toFixed(2))), bestReason, line);
      }
    }

    // 2. Look ahead up to 3 lines for standalone OTP lines after a cue line
    //    (e.g. "Your verification code is:\n\n482916").
    for (let offset = 1; offset <= 3 && idx + offset < bodyLines.length; offset += 1) {
      const nextLine = bodyLines[idx + offset];
      if (!nextLine || !nextLine.trim()) continue;
      // Stop looking ahead if we hit a sentence that looks like footer/copyright/another cue
      if (/(?:copyright|©|退订|unsubscribe)/i.test(nextLine)) break;

      const standaloneMatch = /^\s*[\[*【(（"'`]*(\d{4,8}|[A-Z0-9]{6})[\]*】)）"'`]*\s*$/.exec(nextLine);
      if (standaloneMatch) {
        const token = standaloneMatch[1];
        const tStart = nextLine.indexOf(token);
        if (!isTokenFalsePositive(token, nextLine, tStart, tStart + token.length)) {
          const conf = offset === 1 ? 0.93 : 0.87;
          addCode(token, conf, "standalone-after-cue", `${line.trim()} | ${nextLine.trim()}`);
          break;
        }
      } else {
        // Non-empty non-standalone line: allow only if it looks like a short intro line
        if (nextLine.trim().length > 60) break;
      }
    }
  }

  // 3. Extract HTTPS verification / activation / magic-login links.
  const linkMap = new Map();
  for (const rawLine of lines) {
    if (HEADER_SKIP_LINE_RE.test(rawLine)) continue;
    HTTPS_URL_RE.lastIndex = 0;
    let m;
    while ((m = HTTPS_URL_RE.exec(rawLine)) !== null) {
      const candidate = cleanUrlTrailingPunctuation(m[0]);
      let parsed;
      try {
        parsed = new URL(candidate);
      } catch {
        continue;
      }
      if (parsed.protocol !== "https:") continue;
      if (STATIC_ASSET_EXT_RE.test(parsed.pathname)) continue;

      const fullTarget = `${parsed.hostname}${parsed.pathname}${parsed.search}${parsed.hash}`;
      if (AUTH_LINK_EXCLUDE_RE.test(fullTarget)) continue;
      if (!AUTH_LINK_INCLUDE_RE.test(fullTarget)) continue;

      let confidence = 0.72;
      const reasons = ["auth-url"];
      if (/(?:^|[?&#])(?:token|code|ticket|sig|signature|key|nonce|oobcode|magic)=/i.test(`${parsed.search}${parsed.hash}`)) {
        confidence += 0.14;
        reasons.push("auth-param");
      }
      if (/\/(?:verify|confirm|activate|magic|email-verify|validate|auth|sign-?in|log-?in)/i.test(`${parsed.pathname}${parsed.hash}`)) {
        confidence += 0.08;
        reasons.push("auth-path");
      }
      const beforeContext = rawLine.slice(Math.max(0, m.index - 80), m.index);
      if (LINK_CONTEXT_CUE_RE.test(beforeContext)) {
        confidence += 0.04;
        reasons.push("cue-context");
      }
      confidence = Math.min(0.99, Number(confidence.toFixed(2)));

      const existing = linkMap.get(parsed.href);
      if (!existing || confidence > existing.confidence) {
        linkMap.set(parsed.href, {
          url: parsed.href,
          confidence,
          reason: reasons.join("+"),
        });
      }
    }
  }

  const codes = [...codeMap.values()].sort((a, b) => b.confidence - a.confidence);
  const links = [...linkMap.values()].sort((a, b) => b.confidence - a.confidence);

  return { codes, links };
}

/** Recursively calculates directory size and file count, tolerating transient locked files. */
export function getDirectoryDiskUsage(dirPath) {
  const resolved = path.resolve(dirPath);
  if (!existsSync(resolved)) {
    return { exists: false, bytes: 0, files: 0 };
  }
  let bytes = 0;
  let files = 0;
  const stack = [resolved];
  while (stack.length > 0) {
    const cur = stack.pop();
    let entries;
    try {
      entries = readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(cur, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        try {
          bytes += statSync(full).size;
          files += 1;
        } catch {
          // Ignore transient Chromium lock files.
        }
      }
    }
  }
  return { exists: true, bytes, files };
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeSiteHref(hostOrUrl) {
  const raw = String(hostOrUrl || "").trim();
  if (!raw) return "";
  try {
    const u = /^https?:\/\//i.test(raw) ? new URL(raw) : new URL(`https://${raw}`);
    if (u.protocol === "http:" || u.protocol === "https:") return u.href;
  } catch {
    return "";
  }
  return "";
}

/**
 * Generates a self-contained local `<profileDir>/starter.html` page with zero external
 * requests and zero user secrets.
 */
export function renderStarterHtml({ profileDir = "", sites = [], extensionDir = "" } = {}) {
  const safeSites = Array.isArray(sites) ? sites : [];
  const siteRows =
    safeSites.length === 0
      ? `<p class="empty">尚未登记站点。可使用 <code>npm run acceptance:login -- --url https://jobs.example.test --site 示例招聘 --auth wechat-qr</code> 打开目标招聘站并自动记录元数据。</p>`
      : `<table>
          <thead>
            <tr>
              <th>站点</th>
              <th>域名</th>
              <th>登录方式</th>
              <th>最近登录</th>
              <th>最近验证</th>
              <th>状态</th>
            </tr>
          </thead>
          <tbody>
            ${safeSites
              .map((site) => {
                const href = safeSiteHref(site.host);
                const label = escapeHtml(site.label || site.host);
                const hostCell = href
                  ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(site.host)}</a>`
                  : escapeHtml(site.host);
                return `<tr>
                  <td>${label}</td>
                  <td>${hostCell}</td>
                  <td><code>${escapeHtml(site.authMethod || "-")}</code></td>
                  <td>${escapeHtml(site.lastLoginAt || "-")}</td>
                  <td>${escapeHtml(site.lastVerifiedAt || "-")}</td>
                  <td>${escapeHtml(site.lastStatus || "-")}</td>
                </tr>`;
              })
              .join("\n")}
          </tbody>
        </table>`;

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>网申快填 · 隔离验收浏览器 Profile</title>
  <style>
    :root { color-scheme: light dark; }
    body {
      font-family: system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      max-width: 920px;
      margin: 32px auto;
      padding: 0 20px 48px;
      line-height: 1.6;
      color: #1f2937;
      background: #f8fafc;
    }
    .card {
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 12px;
      padding: 20px 24px;
      margin-bottom: 18px;
      box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04);
    }
    h1 { font-size: 22px; margin: 0 0 8px; }
    h2 { font-size: 16px; margin: 0 0 12px; }
    .badge {
      display: inline-block;
      font-size: 12px;
      font-weight: 600;
      padding: 2px 10px;
      border-radius: 999px;
      background: #dcfce7;
      color: #166534;
      margin-bottom: 10px;
    }
    .warn {
      background: #fffbeb;
      border-color: #fde68a;
      color: #92400e;
    }
    code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 13px;
      background: #f1f5f9;
      padding: 2px 6px;
      border-radius: 4px;
      word-break: break-all;
    }
    ol { margin: 0; padding-left: 20px; }
    li { margin-bottom: 6px; }
    table { width: 100%; border-collapse: collapse; font-size: 14px; }
    th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid #e2e8f0; }
    th { background: #f8fafc; font-weight: 600; }
    .meta { font-size: 13px; color: #475569; margin: 4px 0; }
    .empty { color: #64748b; margin: 0; }
    @media (prefers-color-scheme: dark) {
      body { background: #0f172a; color: #e2e8f0; }
      .card { background: #1e293b; border-color: #334155; }
      .warn { background: #422006; border-color: #854d0e; color: #fef3c7; }
      code { background: #0f172a; color: #e2e8f0; }
      th { background: #0f172a; }
      th, td { border-color: #334155; }
      .meta, .empty { color: #94a3b8; }
    }
  </style>
</head>
<body>
  <div class="card">
    <span class="badge">Isolated Playwright Chromium · 非主浏览器</span>
    <h1>网申快填 · 真站隔离验收环境</h1>
    <p class="meta">Profile 目录：<code>${escapeHtml(profileDir)}</code></p>
    <p class="meta">已加载扩展目录：<code>${escapeHtml(extensionDir || "(disabled)")}</code></p>
  </div>

  <div class="card">
    <h2>首次登录与验收步骤</h2>
    <ol>
      <li>确认右上角工具栏已加载 <strong>网申快填</strong> 扩展图标（可在 <code>chrome://extensions</code> 检查扩展 ID 是否为 <code>diagjmploldedipjdenmecmjokckelkl</code>）。</li>
      <li>在新标签页或下方站点列表中打开目标招聘站，手动完成一次登录（微信扫码、手机短信或测试邮箱 OTP）。</li>
      <li>如遇到滑块或人机验证码，请由操作人员手动完成——本验收工具不会自动绕过任何验证码。</li>
      <li>登录完成后直接关闭本浏览器窗口，登录态（Cookie / LocalStorage）会自动保留在此隔离目录内，供后续 <code>npm run acceptance:verify</code> 复用。</li>
    </ol>
  </div>

  <div class="card">
    <h2>已登记验收站点</h2>
    ${siteRows}
  </div>

  <div class="card warn">
    <h2>隐私与安全提示</h2>
    <ol>
      <li>本 Profile 位于 git 仓库之外，切勿将此目录或真实页面截图提交到仓库。</li>
      <li>仅使用虚构测试候选人资料（参见仓库 <code>tests/fixtures/real-site-persona.sample.json</code>），不要在此 Profile 中登录个人日常账号。</li>
      <li>本工具仅启动独立 Playwright Chromium，绝不触碰系统主浏览器。</li>
    </ol>
  </div>
</body>
</html>
`;
}

// ============================================================================
// Read-Only Gmail CLI Resolution & Safe Invocation Planning
// ============================================================================

export const UNSAFE_CMD_METACHARS_RE = /[&|<>"%^!\r\n;\0]/;
const WINDOWS_SHIM_EXTS = new Set([".cmd", ".bat"]);
const WINDOWS_EXEC_SEARCH_EXTS = Object.freeze([".exe", ".cmd", ".bat"]);

function defaultIsFile(candidate) {
  try {
    return statSync(candidate).isFile();
  } catch {
    return false;
  }
}

/**
 * Resolves a command name across PATH without spawning a shell.
 * On Windows, prefers `.exe` over `.cmd`/`.bat` within each PATH directory.
 */
export function resolveCommandOnPath(
  commandName,
  { platform = process.platform, pathEnv, existsFn } = {}
) {
  const raw = String(commandName || "").trim();
  if (!raw || /[\r\n\0]/.test(raw)) return null;

  const isWin = platform === "win32";
  const pathMod = isWin ? path.win32 : path.posix;
  const checkFile = typeof existsFn === "function" ? (p) => Boolean(existsFn(p)) : defaultIsFile;

  const hasPathSep = raw.includes("/") || raw.includes("\\");
  const rawExt = pathMod.extname(raw).toLowerCase();
  const extsToTry = isWin
    ? (rawExt && (rawExt === ".exe" || WINDOWS_SHIM_EXTS.has(rawExt)) ? [""] : WINDOWS_EXEC_SEARCH_EXTS)
    : [""];

  if (hasPathSep) {
    for (const ext of extsToTry) {
      const candidate = `${raw}${ext}`;
      if (checkFile(candidate)) return candidate;
    }
    return null;
  }

  const effectivePath = pathEnv !== undefined ? String(pathEnv || "") : String(process.env.PATH || "");
  const delimiter = isWin ? ";" : ":";
  const dirs = effectivePath
    .split(delimiter)
    .map((entry) => entry.trim().replace(/^"(.*)"$/, "$1"))
    .filter(Boolean);

  for (const dir of dirs) {
    for (const ext of extsToTry) {
      const candidate = pathMod.join(dir, `${raw}${ext}`);
      if (checkFile(candidate)) return candidate;
    }
  }

  return null;
}

/**
 * Builds a safe, shell-free `execFileSync` invocation plan for `gmail readonly read`.
 * - Places CLI options (`--max N`) before `--` and the search query after `--` to block flag injection.
 * - Executes `.exe` and POSIX binaries directly with zero shell involvement.
 * - On Windows `.cmd`/`.bat` shims, rejects unsafe `cmd.exe` metacharacters before invoking
 *   `cmd.exe /d /c call <shim> ...args` (preventing both CVE-2024-27980 EINVAL and quote-stripping bugs).
 */
export function buildGmailReadonlyInvocation({
  query,
  max = 5,
  executablePath,
  platform = process.platform,
  pathEnv,
  comSpec,
  existsFn,
} = {}) {
  const cleanQuery = String(query || "").trim();
  if (!cleanQuery || /[\r\n\0]/.test(cleanQuery)) {
    throw new Error("Invalid gmail query: must be a non-empty string without control characters.");
  }
  if (!Number.isInteger(max) || max < 1 || max > 20) {
    throw new Error("--max must be an integer between 1 and 20.");
  }

  // Flags strictly before `--`; user/search query strictly after `--`.
  const gmailArgs = ["readonly", "read", "--max", String(max), "--", cleanQuery];

  const resolvedBin =
    typeof executablePath === "string" && executablePath.trim()
      ? executablePath.trim()
      : resolveCommandOnPath("gmail", { platform, pathEnv, existsFn });

  if (!resolvedBin) {
    const err = new Error(
      "Read-only `gmail` CLI executable not found on PATH. Install/configure the read-only gmail helper, " +
        "or pipe email text with `--stdin`."
    );
    err.code = "ENOENT";
    throw err;
  }

  const isWin = platform === "win32";
  const pathMod = isWin ? path.win32 : path.posix;
  const ext = pathMod.extname(resolvedBin).toLowerCase();
  const isWinCmdShim = isWin && WINDOWS_SHIM_EXTS.has(ext);

  if (isWinCmdShim) {
    if (UNSAFE_CMD_METACHARS_RE.test(resolvedBin)) {
      throw new Error(
        `Refusing to invoke Windows batch shim with unsafe cmd.exe metacharacters in executable path: ${resolvedBin}`
      );
    }
    for (const arg of gmailArgs) {
      if (UNSAFE_CMD_METACHARS_RE.test(arg)) {
        throw new Error(
          `Refusing to invoke Windows batch shim (${pathMod.basename(resolvedBin)}) with unsafe cmd.exe metacharacters in argument: ${arg}`
        );
      }
    }
    const effectiveComSpec =
      typeof comSpec === "string" && comSpec.trim()
        ? comSpec.trim()
        : process.env.ComSpec || "cmd.exe";
    return {
      command: effectiveComSpec,
      args: ["/d", "/c", "call", resolvedBin, ...gmailArgs],
      viaCmdShim: true,
      resolvedExecutable: resolvedBin,
      gmailArgs,
    };
  }

  return {
    command: resolvedBin,
    args: gmailArgs,
    viaCmdShim: false,
    resolvedExecutable: resolvedBin,
    gmailArgs,
  };
}

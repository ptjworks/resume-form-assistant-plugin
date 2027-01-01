#!/usr/bin/env node
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  ALLOWED_AUTH_METHODS,
  DEFAULT_REPO_ROOT,
  SITES_FILENAME,
  STARTER_HTML_FILENAME,
  acquireSessionLock,
  assertSafeOutputPath,
  assertSafeProfileDir,
  assertSafeResetTarget,
  buildGmailReadonlyInvocation,
  extractOtpAndLinks,
  findPlaywrightChromium,
  getDirectoryDiskUsage,
  hasHarnessInitializationEvidence,
  inspectSessionLock,
  isProcessAlive,
  isValidTestEmail,
  maskEmail,
  readLocalConfig,
  readSitesRegistry,
  recordSiteEvent,
  releaseSessionLock,
  renderStarterHtml,
  resolveMainRepoRoot,
  resolveProfileDir,
  sanitizeUrlForLog,
  updateSessionLock,
  writeLocalConfig,
  writeProfileMarker,
} from "./acceptance-profile.mjs";

const EXTENSION_DIR = path.join(DEFAULT_REPO_ROOT, "extension");
const VALUE_FLAGS = new Set([
  "--profile-dir",
  "--test-email",
  "--url",
  "--site",
  "--auth",
  "--timeout",
  "--timeout-ms",
  "--screenshot",
  "--outline",
  "--account",
  "--from",
  "--query",
  "--newer-than",
  "--max",
]);
const BOOL_FLAGS = new Set([
  "--json",
  "--headed",
  "--no-extension",
  "--record",
  "--stdin",
  "--confirm",
  "--help",
  "-h",
]);

const NON_EMPTY_PATH_FLAGS = new Set([
  "--profile-dir",
  "--screenshot",
  "--outline",
  "--url",
]);

function getRepoRoots() {
  return [...new Set([DEFAULT_REPO_ROOT, resolveMainRepoRoot(DEFAULT_REPO_ROOT)])];
}

function resolveCliProfileDir(flags) {
  if (Object.prototype.hasOwnProperty.call(flags, "--profile-dir")) {
    const raw = String(flags["--profile-dir"] ?? "").trim();
    if (!raw) {
      throw new Error("Option --profile-dir must be a non-empty path.");
    }
    return resolveProfileDir({ cliDir: raw });
  }
  return resolveProfileDir();
}

export function parseCliArgs(argv) {
  const args = Array.isArray(argv) ? argv : [];
  const positionals = [];
  const flags = {};

  for (let i = 0; i < args.length; i += 1) {
    const raw = String(args[i] ?? "");
    if (!raw.startsWith("-")) {
      positionals.push(raw);
      continue;
    }

    const eqIdx = raw.indexOf("=");
    const flagName = eqIdx >= 0 ? raw.slice(0, eqIdx) : raw;
    const inlineValue = eqIdx >= 0 ? raw.slice(eqIdx + 1) : undefined;

    if (BOOL_FLAGS.has(flagName)) {
      if (inlineValue !== undefined) {
        flags[flagName] = inlineValue !== "false" && inlineValue !== "0";
      } else {
        flags[flagName] = true;
      }
      continue;
    }

    if (VALUE_FLAGS.has(flagName)) {
      let value;
      if (inlineValue !== undefined) {
        value = inlineValue;
      } else {
        const next = args[i + 1];
        if (next === undefined || next.startsWith("--")) {
          throw new Error(`Missing value for option ${flagName}.`);
        }
        value = next;
        i += 1;
      }
      if (NON_EMPTY_PATH_FLAGS.has(flagName) && !String(value).trim()) {
        throw new Error(`Option ${flagName} must be a non-empty value.`);
      }
      flags[flagName] = value;
      continue;
    }

    throw new Error(`Unknown option: ${flagName}. Run with --help to see supported options.`);
  }

  return {
    command: positionals[0] || "help",
    rest: positionals.slice(1),
    flags,
  };
}

function validateHttpUrl(rawUrl, optionName = "--url") {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || "").trim());
  } catch {
    throw new Error(`Invalid URL for ${optionName}: ${rawUrl}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`URL for ${optionName} must use http:// or https://, got: ${parsed.protocol}`);
  }
  return parsed.href;
}

function ensureProfileInitialized(profileDir, { extensionDir = EXTENSION_DIR } = {}) {
  mkdirSync(profileDir, { recursive: true });
  writeProfileMarker(profileDir);
  const sitesPath = path.join(profileDir, SITES_FILENAME);
  if (!existsSync(sitesPath)) {
    writeFileSync(sitesPath, `${JSON.stringify({ version: 1, sites: [] }, null, 2)}\n`, "utf8");
  }
  const registry = readSitesRegistry(profileDir);
  const starterPath = path.join(profileDir, STARTER_HTML_FILENAME);
  writeFileSync(
    starterPath,
    renderStarterHtml({
      profileDir,
      sites: registry.sites,
      extensionDir,
    }),
    "utf8"
  );
  return { starterPath, registry };
}

function loadPlaywrightCore() {
  const require = createRequire(import.meta.url);
  const candidates = [
    ...new Set([
      path.join(DEFAULT_REPO_ROOT, "tests", "browser", "node_modules", "playwright-core"),
      path.join(resolveMainRepoRoot(DEFAULT_REPO_ROOT), "tests", "browser", "node_modules", "playwright-core"),
    ]),
  ];
  for (const candidate of candidates) {
    try {
      const mod = require(candidate);
      if (mod?.chromium) return mod;
    } catch {
      // Try next repo-pinned location.
    }
  }
  throw new Error(
    "Repo-pinned playwright-core not found under tests/browser/node_modules. Install browser test dependencies with:\n" +
      "  npm ci --prefix tests/browser"
  );
}

function tryPlaywrightExecutablePath() {
  try {
    const pw = loadPlaywrightCore();
    const execPath = pw.chromium.executablePath();
    return typeof execPath === "string" ? execPath : "";
  } catch {
    return "";
  }
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

function terminateChildProcessTree(child) {
  if (!child || !Number.isInteger(child.pid) || child.pid <= 0) return;
  const pid = child.pid;
  if (child.exitCode !== null || child.signalCode !== null) {
    if (!isProcessAlive(pid)) return;
  }

  if (process.platform === "win32") {
    try {
      execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
        timeout: 8000,
      });
      return;
    } catch {
      // Fall through to child.kill if taskkill failed or process exited concurrently.
    }
  }

  try {
    child.kill("SIGTERM");
  } catch {
    // Ignore ESRCH if already exited.
  }
}

async function ensureChildProcessTerminated(child, graceMs = 1500) {
  if (!child || !Number.isInteger(child.pid) || child.pid <= 0) return;
  const pid = child.pid;
  if (!isProcessAlive(pid)) return;

  terminateChildProcessTree(child);
  if (process.platform === "win32") return;

  const deadline = Date.now() + graceMs;
  while (Date.now() < deadline && isProcessAlive(pid)) {
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
  }
  if (isProcessAlive(pid)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Ignore ESRCH if process exited concurrently.
    }
  }
}

function printHelp() {
  const lines = [
    "resume-pro Real-Site Isolated Playwright Chromium Acceptance Harness",
    "",
    "Usage: node scripts/acceptance-browser.mjs <command> [options]",
    "",
    "Commands:",
    "  status   [--profile-dir <dir>] [--json]",
    "           Inspect Chromium binary, profile safety, lock state, masked testEmail, and sites.",
    "  init     [--profile-dir <dir>] [--test-email <email>] [--json]",
    "           Initialize isolated profile directory outside git and generate starter.html.",
    "  login    [--url <url>] [--site <label>] [--auth <gmail-otp|phone-sms|wechat-qr|email-password>]",
    "           [--profile-dir <dir>] [--no-extension] [--timeout <sec>]",
    "           Launch headed standalone Playwright Chromium for manual login.",
    "  verify   --url <url> [--profile-dir <dir>] [--headed] [--no-extension] [--timeout-ms 25000]",
    "           [--screenshot <path>] [--outline <path>] [--record] [--json]",
    "           Verify persistent session, extension load, login/CAPTCHA walls, and sanitized DOM.",
    "  otp      [--account <email>] [--from <domain>] [--query <q>] [--newer-than 15m] [--max 5]",
    "           [--profile-dir <dir>] [--stdin] [--json]",
    "           Extract OTP codes and HTTPS verification links (via --stdin or read-only gmail CLI).",
    "  reset    --confirm [--profile-dir <dir>] [--json]",
    "           Safely delete an unlocked isolated test profile directory.",
  ];
  process.stdout.write(`${lines.join("\n")}\n`);
}

// ============================================================================
// Subcommand: status
// ============================================================================

async function runStatus(flags) {
  const repoRoots = getRepoRoots();
  let profileDir = resolveCliProfileDir(flags);

  let safe = true;
  let safetyError = "";
  try {
    profileDir = assertSafeProfileDir(profileDir, { repoRoots });
  } catch (err) {
    safe = false;
    safetyError = err instanceof Error ? err.message : String(err);
  }

  let chromiumInfo = { available: false, executablePath: null, source: null, revision: null, error: "" };
  try {
    const found = findPlaywrightChromium({
      playwrightExecutable: tryPlaywrightExecutablePath(),
    });
    chromiumInfo = {
      available: true,
      executablePath: found.executablePath,
      source: found.source,
      revision: found.revision,
      error: "",
    };
  } catch (err) {
    chromiumInfo.error = err instanceof Error ? err.message : String(err);
  }

  const disk = safe ? getDirectoryDiskUsage(profileDir) : { exists: false, bytes: 0, files: 0 };
  const initialized =
    safe &&
    disk.exists &&
    (hasHarnessInitializationEvidence(profileDir) ||
      existsSync(path.join(profileDir, "Default")));

  const lockInfo = safe ? inspectSessionLock(profileDir) : null;
  const rawLock = lockInfo?.lock || null;
  const lockStatus = lockInfo?.exists
    ? {
        present: true,
        corrupted: lockInfo.corrupted,
        active: lockInfo.evaluation.blocking,
        stale: !lockInfo.evaluation.blocking,
        reason: lockInfo.evaluation.reason,
        pid: rawLock?.pid ?? null,
        browserPid: rawLock?.browserPid ?? null,
        browserLaunchStarted: Boolean(rawLock?.browserLaunchStarted),
        mode: rawLock?.mode ?? "",
        startedAt: rawLock?.startedAt ?? "",
      }
    : {
        present: false,
        corrupted: false,
        active: false,
        stale: false,
        reason: "none",
        pid: null,
        browserPid: null,
        browserLaunchStarted: false,
        mode: "",
        startedAt: "",
      };

  const localConfig = safe && disk.exists ? readLocalConfig(profileDir) : { testEmail: "", defaultSites: [] };
  const maskedEmail = maskEmail(localConfig.testEmail);
  const registry = safe && disk.exists ? readSitesRegistry(profileDir) : { version: 1, sites: [] };

  const payload = {
    ok: safe && chromiumInfo.available,
    chromium: chromiumInfo,
    profile: {
      path: profileDir,
      safe,
      safetyError,
      exists: disk.exists,
      initialized,
      diskBytes: disk.bytes,
      fileCount: disk.files,
    },
    lock: lockStatus,
    localConfig: {
      testEmailConfigured: Boolean(localConfig.testEmail),
      maskedTestEmail: maskedEmail,
      defaultSitesCount: localConfig.defaultSites.length,
    },
    sites: registry.sites,
  };

  if (flags["--json"]) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  } else {
    const lines = [
      `Playwright Chromium: ${chromiumInfo.available ? `OK (${chromiumInfo.source}, rev ${chromiumInfo.revision ?? "unknown"})` : `MISSING`}`,
      chromiumInfo.available ? `  Executable: ${chromiumInfo.executablePath}` : `  Hint: ${chromiumInfo.error}`,
      `Profile Directory: ${profileDir}`,
      `  Outside-Repo Safety: ${safe ? "PASS" : `FAIL (${safetyError})`}`,
      `  Initialized: ${initialized ? "yes" : "no"} (${formatBytes(disk.bytes)}, ${disk.files} files)`,
      `  Session Lock: ${lockStatus.active ? `ACTIVE (PID ${lockStatus.pid}, mode=${lockStatus.mode})` : lockStatus.stale ? `STALE (PID ${lockStatus.pid})` : "unlocked"}`,
      `  Test Email: ${maskedEmail ? `configured (${maskedEmail})` : "not configured"}`,
      `Registered Sites (${registry.sites.length}):`,
    ];
    if (registry.sites.length === 0) {
      lines.push("  (none)");
    } else {
      for (const site of registry.sites) {
        lines.push(
          `  - ${site.label} (${site.host}) | auth=${site.authMethod || "-"} | login=${site.lastLoginAt || "-"} | verify=${site.lastVerifiedAt || "-"} | status=${site.lastStatus || "-"}`
        );
      }
    }
    process.stdout.write(`${lines.join("\n")}\n`);
  }

  if (!safe) {
    process.exitCode = 1;
  }
}

// ============================================================================
// Subcommand: init
// ============================================================================

async function runInit(flags) {
  const repoRoots = getRepoRoots();
  const profileDir = assertSafeProfileDir(resolveCliProfileDir(flags), {
    repoRoots,
  });

  let validatedEmail = null;
  if (flags["--test-email"] !== undefined) {
    const rawEmail = String(flags["--test-email"]).trim();
    if (!isValidTestEmail(rawEmail)) {
      throw new Error(
        "Invalid --test-email format. Provide a valid ASCII email address without whitespace or shell metacharacters."
      );
    }
    validatedEmail = rawEmail;
  }

  acquireSessionLock(profileDir, {
    pid: process.pid,
    browserPid: null,
    browserLaunchStarted: false,
    mode: "init",
  });

  let starterPath;
  let registry;
  let localConfig;
  try {
    if (validatedEmail !== null) {
      writeLocalConfig(profileDir, { testEmail: validatedEmail });
    }
    ({ starterPath, registry } = ensureProfileInitialized(profileDir));
    localConfig = readLocalConfig(profileDir);
  } finally {
    releaseSessionLock(profileDir, { pid: process.pid });
  }

  const masked = maskEmail(localConfig.testEmail);

  const payload = {
    ok: true,
    profileDir,
    starterHtml: starterPath,
    sitesCount: registry.sites.length,
    testEmailConfigured: Boolean(localConfig.testEmail),
    maskedTestEmail: masked,
  };

  if (flags["--json"]) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  } else {
    process.stdout.write(
      [
        `Initialized isolated acceptance profile:`,
        `  Profile Dir:  ${profileDir}`,
        `  Starter Page: ${starterPath}`,
        `  Test Email:   ${masked || "(not configured)"}`,
      ].join("\n") + "\n"
    );
  }
}

// ============================================================================
// Subcommand: login
// ============================================================================

export async function runLogin(flags, { spawnFn = spawn, chromiumInfoOverride = null } = {}) {
  const repoRoots = getRepoRoots();
  const profileDir = assertSafeProfileDir(resolveCliProfileDir(flags), {
    repoRoots,
  });

  const targetUrl = flags["--url"] ? validateHttpUrl(flags["--url"], "--url") : "";
  const siteLabel = flags["--site"] ? String(flags["--site"]).trim() : "";
  const authMethod = flags["--auth"] ? String(flags["--auth"]).trim() : "";
  if (authMethod && !ALLOWED_AUTH_METHODS.includes(authMethod)) {
    throw new Error(
      `Invalid --auth value "${authMethod}". Allowed: ${ALLOWED_AUTH_METHODS.join(", ")}`
    );
  }

  let timeoutSec = 0;
  if (flags["--timeout"] !== undefined) {
    timeoutSec = Number(flags["--timeout"]);
    if (!Number.isFinite(timeoutSec) || timeoutSec <= 0) {
      throw new Error("--timeout must be a positive number of seconds.");
    }
  }

  const noExtension = Boolean(flags["--no-extension"]);
  const chromium =
    chromiumInfoOverride ||
    findPlaywrightChromium({
      playwrightExecutable: tryPlaywrightExecutablePath(),
    });

  // Acquire external session lock BEFORE mutating the profile directory.
  acquireSessionLock(profileDir, {
    pid: process.pid,
    browserPid: null,
    browserLaunchStarted: false,
    mode: "login",
    executablePath: chromium.executablePath,
  });

  let child = null;
  let timer = null;
  let timedOut = false;
  let interrupted = false;

  const onSignal = (signal) => {
    interrupted = true;
    process.stderr.write(`\nReceived ${signal}, closing Playwright Chromium session...\n`);
    void ensureChildProcessTerminated(child);
  };

  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  try {
    const { starterPath } = ensureProfileInitialized(profileDir, {
      extensionDir: noExtension ? "" : EXTENSION_DIR,
    });

    const launchArgs = [
      `--user-data-dir=${profileDir}`,
      "--no-first-run",
      "--no-default-browser-check",
    ];
    if (!noExtension) {
      launchArgs.push(`--disable-extensions-except=${EXTENSION_DIR}`);
      launchArgs.push(`--load-extension=${EXTENSION_DIR}`);
    }
    const openUrl = targetUrl || pathToFileURL(starterPath).href;
    launchArgs.push(openUrl);

    updateSessionLock(profileDir, { browserLaunchStarted: true }, { pid: process.pid });

    child = spawnFn(chromium.executablePath, launchArgs, {
      stdio: "ignore",
      detached: false,
      windowsHide: false,
    });

    if (Number.isInteger(child?.pid) && child.pid > 0) {
      updateSessionLock(
        profileDir,
        { browserLaunchStarted: false, browserPid: child.pid },
        { pid: process.pid }
      );
    }

    process.stdout.write(
      [
        `Launched isolated Playwright Chromium (PID ${child?.pid ?? "unknown"})`,
        `  Profile Dir: ${profileDir}`,
        `  Extension:   ${noExtension ? "disabled" : EXTENSION_DIR}`,
        `  Start URL:   ${targetUrl ? sanitizeUrlForLog(targetUrl) : openUrl}`,
        `Close the browser window when login is complete.`,
      ].join("\n") + "\n"
    );

    if (timeoutSec > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        process.stderr.write(`\nLogin session timed out after ${timeoutSec}s; terminating child PID ${child?.pid ?? "unknown"}...\n`);
        void ensureChildProcessTerminated(child);
      }, Math.round(timeoutSec * 1000));
    }

    const exitResult = await new Promise((resolvePromise, rejectPromise) => {
      child.once("error", rejectPromise);
      child.once("close", (code, signal) => {
        resolvePromise({ code, signal });
      });
    });

    if (timedOut || interrupted) {
      if (targetUrl) {
        recordSiteEvent(profileDir, {
          url: targetUrl,
          label: siteLabel || undefined,
          authMethod: authMethod || undefined,
          eventType: "login",
          status: timedOut ? "login-timeout" : "login-interrupted",
        });
        ensureProfileInitialized(profileDir, {
          extensionDir: noExtension ? "" : EXTENSION_DIR,
        });
      }
      return;
    }

    if (exitResult.code !== 0 || exitResult.signal !== null) {
      throw new Error(
        `Playwright Chromium exited unexpectedly during login (code=${exitResult.code ?? "null"}, signal=${exitResult.signal ?? "none"}).`
      );
    }

    if (targetUrl) {
      recordSiteEvent(profileDir, {
        url: targetUrl,
        label: siteLabel || undefined,
        authMethod: authMethod || undefined,
        eventType: "login",
        status: "login-completed",
      });
      ensureProfileInitialized(profileDir, {
        extensionDir: noExtension ? "" : EXTENSION_DIR,
      });
    }
  } finally {
    if (timer) clearTimeout(timer);
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    await ensureChildProcessTerminated(child);
    const childStillAlive =
      Number.isInteger(child?.pid) && child.pid > 0 && isProcessAlive(child.pid);
    if (!childStillAlive) {
      releaseSessionLock(profileDir, { pid: process.pid });
    }
  }
}

// ============================================================================
// Subcommand: verify
// ============================================================================

const LOGIN_URL_RE =
  /(?:^|[\/._-])(?:login|signin|sign-in|passport|sso|oauth|auth\/login|account\/login|user\/login|cas\/login)(?:$|[\/?#._-])/i;
const LOGIN_HOST_RE = /^(?:login|signin|passport|sso|auth|account)\./i;

function detectRedirectToLogin(initialUrl, finalUrl) {
  try {
    const start = new URL(initialUrl);
    const end = new URL(finalUrl);
    const startTarget = `${start.pathname}${start.hash}`;
    const endTarget = `${end.pathname}${end.hash}`;
    const endLooksLikeLogin = LOGIN_URL_RE.test(endTarget) || LOGIN_HOST_RE.test(end.hostname);
    if (!endLooksLikeLogin) return false;
    const startLooksLikeLogin = LOGIN_URL_RE.test(startTarget) || LOGIN_HOST_RE.test(start.hostname);
    return !startLooksLikeLogin || start.hostname !== end.hostname;
  } catch {
    return false;
  }
}

async function detectLoadedExtension(context, waitMs) {
  const extractId = (url) => {
    try {
      const parsed = new URL(String(url || ""));
      if (parsed.protocol === "chrome-extension:" && parsed.hostname) {
        return parsed.hostname;
      }
    } catch {
      // Ignore malformed URL.
    }
    return null;
  };

  for (const sw of context.serviceWorkers()) {
    const id = extractId(sw.url());
    if (id) return { loaded: true, extensionId: id };
  }
  for (const bg of context.backgroundPages()) {
    const id = extractId(bg.url());
    if (id) return { loaded: true, extensionId: id };
  }

  try {
    const sw = await context.waitForEvent("serviceworker", { timeout: waitMs });
    const id = extractId(sw.url());
    if (id) return { loaded: true, extensionId: id };
  } catch {
    // No serviceworker event within wait window; recheck lists once.
  }

  for (const sw of context.serviceWorkers()) {
    const id = extractId(sw.url());
    if (id) return { loaded: true, extensionId: id };
  }
  for (const bg of context.backgroundPages()) {
    const id = extractId(bg.url());
    if (id) return { loaded: true, extensionId: id };
  }

  return { loaded: false, extensionId: null };
}

async function inspectPageDiagnostics(page) {
  return page.evaluate(() => {
    const isVisible = (el) => {
      if (!el || el.nodeType !== 1) return false;
      const style = window.getComputedStyle(el);
      if (!style || style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
        return false;
      }
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };

    const controlSelector = [
      'input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"]):not([type="image"])',
      "textarea",
      "select",
      '[role="combobox"]',
      '[role="listbox"]',
      '[role="radiogroup"]',
      '[role="checkbox"]',
      '[role="radio"]',
      '[contenteditable="true"]',
    ].join(",");

    const controls = [...document.querySelectorAll(controlSelector)].filter(isVisible);
    const visiblePasswordInputs = [...document.querySelectorAll('input[type="password"]')].filter(isVisible);

    const captchaSelectors = [
      'iframe[src*="recaptcha"]',
      'iframe[src*="hcaptcha"]',
      'iframe[src*="turnstile"]',
      'iframe[src*="captcha"]',
      'iframe[src*="geetest"]',
      'iframe[src*="yidun"]',
      ".g-recaptcha",
      ".h-captcha",
      ".cf-turnstile",
      '[class*="geetest"]',
      '[class*="nc_wrapper"]',
      '[class*="tcaptcha"]',
      '[id*="captcha"]',
      '[class*="captcha"]',
      '[class*="slider-verify"]',
    ];
    const hasCaptchaElement = captchaSelectors.some((sel) =>
      [...document.querySelectorAll(sel)].some(isVisible)
    );

    const bodyText = String(document.body?.innerText || "").slice(0, 12000);
    const captchaTextRe =
      /请完成安全验证|拖动滑块|向右滑动|滑块验证|点击完成人机验证|人机身份验证|verify you are human|complete the captcha|are you a robot|security verification/i;
    const captchaDetected = hasCaptchaElement || captchaTextRe.test(bodyText);

    const loginTextRe =
      /扫码登录|微信扫码登录|手机验证码登录|短信验证码登录|账号密码登录|请先登录|登录后继续|sign\s+in\s+to\s+continue|log\s+in\s+to\s+continue|please\s+sign\s+in|please\s+log\s+in/i;
    const hasLoginGateText = loginTextRe.test(bodyText);
    const loginWallFromDom =
      visiblePasswordInputs.length > 0 || (hasLoginGateText && controls.length <= 4);

    return {
      title: document.title || "",
      controlCount: controls.length,
      captchaDetected,
      loginWallFromDom,
    };
  });
}

async function captureSanitizedOutline(page) {
  const snapshot = await page.evaluate(() => {
    const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "SVG", "TEMPLATE", "IFRAME", "CANVAS", "VIDEO", "AUDIO"]);
    const SAFE_CLASS_RE = /^[A-Za-z][A-Za-z0-9_-]{0,47}$/;
    const LONG_DIGITS_RE = /\d{5,}/;
    const HEX_HASH_SEG_RE =
      /(?:^|[-_])(?:(?=[0-9a-f]{8,}(?:$|[-_]))(?=[a-f]*\d)[0-9a-f]{8,}|[0-9a-f]{12,})(?:$|[-_])/i;
    const PII_CLASS_RE =
      /(?:phone|mobile|tel|email|mail|user|uid|cand|candidate|resume|applicant|session|token|secret|passwd|password)[_-]*\d{3,}/i;
    const ALLOWED_ARIA_ROLES = new Set([
      "alert", "alertdialog", "application", "article", "banner", "button",
      "cell", "checkbox", "columnheader", "combobox", "complementary",
      "contentinfo", "definition", "dialog", "directory", "document", "feed",
      "figure", "form", "grid", "gridcell", "group", "heading", "img", "link",
      "list", "listbox", "listitem", "log", "main", "marquee", "math", "menu",
      "menubar", "menuitem", "menuitemcheckbox", "menuitemradio", "navigation",
      "none", "note", "option", "presentation", "progressbar", "radio",
      "radiogroup", "region", "row", "rowgroup", "rowheader", "scrollbar",
      "search", "searchbox", "separator", "slider", "spinbutton", "status",
      "switch", "tab", "table", "tablist", "tabpanel", "term", "textbox",
      "timer", "toolbar", "tooltip", "tree", "treegrid", "treeitem",
    ]);
    const ALLOWED_INPUT_TYPES = new Set([
      "button", "checkbox", "color", "date", "datetime-local", "email", "file",
      "hidden", "image", "month", "number", "password", "radio", "range",
      "reset", "search", "submit", "tel", "text", "time", "url", "week",
    ]);
    const ALLOWED_INPUT_MODES = new Set([
      "none", "text", "tel", "url", "email", "numeric", "decimal", "search",
    ]);
    const ALLOWED_ARIA_HASPOPUP = new Set([
      "true", "false", "menu", "listbox", "tree", "grid", "dialog",
    ]);

    const MAX_DEPTH = 16;
    const MAX_NODES = 2500;
    let nodeCount = 0;
    let truncated = false;

    const isSafeClassToken = (cls) =>
      SAFE_CLASS_RE.test(cls) &&
      !LONG_DIGITS_RE.test(cls) &&
      !HEX_HASH_SEG_RE.test(cls) &&
      !PII_CLASS_RE.test(cls);

    const isVisible = (el) => {
      const style = window.getComputedStyle(el);
      if (!style || style.display === "none" || style.visibility === "hidden") return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };

    const walk = (el, depth) => {
      if (!el || el.nodeType !== 1) return null;
      if (SKIP_TAGS.has(el.tagName)) return null;
      if (nodeCount >= MAX_NODES) {
        truncated = true;
        return null;
      }
      nodeCount += 1;

      const node = {
        tag: el.tagName.toLowerCase(),
      };

      const classes = [...el.classList]
        .filter(isSafeClassToken)
        .slice(0, 12);
      if (classes.length > 0) node.classes = classes;

      const rawRole = String(el.getAttribute("role") || "").trim().toLowerCase();
      if (rawRole && ALLOWED_ARIA_ROLES.has(rawRole)) node.role = rawRole;

      if (el.tagName === "INPUT" || el.tagName === "BUTTON") {
        const type = String(
          el.getAttribute("type") || (el.tagName === "INPUT" ? "text" : "button")
        ).trim().toLowerCase();
        if (ALLOWED_INPUT_TYPES.has(type)) node.type = type;
      }

      const inputMode = String(el.getAttribute("inputmode") || "").trim().toLowerCase();
      if (inputMode && ALLOWED_INPUT_MODES.has(inputMode)) node.inputMode = inputMode;

      if (el.readOnly === true || el.hasAttribute("readonly") || el.getAttribute("aria-readonly") === "true") {
        node.readonly = true;
      }
      if (el.disabled === true || el.hasAttribute("disabled") || el.getAttribute("aria-disabled") === "true") {
        node.disabled = true;
      }
      if (el.required === true || el.hasAttribute("required") || el.getAttribute("aria-required") === "true") {
        node.required = true;
      }
      if (el.multiple === true || el.hasAttribute("multiple") || el.getAttribute("aria-multiselectable") === "true") {
        node.multiple = true;
      }
      if (el.isContentEditable) {
        node.contentEditable = true;
      }

      const ariaHaspopup = String(el.getAttribute("aria-haspopup") || "").trim().toLowerCase();
      if (ariaHaspopup && ALLOWED_ARIA_HASPOPUP.has(ariaHaspopup)) {
        node.ariaHaspopup = ariaHaspopup;
      }
      const ariaExpanded = el.getAttribute("aria-expanded");
      if (ariaExpanded === "true" || ariaExpanded === "false") {
        node.ariaExpanded = ariaExpanded === "true";
      }

      node.visible = isVisible(el);

      if (depth < MAX_DEPTH && el.children.length > 0) {
        const children = [];
        for (const child of el.children) {
          const childNode = walk(child, depth + 1);
          if (childNode) children.push(childNode);
          if (nodeCount >= MAX_NODES) {
            truncated = true;
            break;
          }
        }
        if (children.length > 0) node.children = children;
      }

      return node;
    };

    const parsed = new URL(window.location.href);
    const tree = document.body ? walk(document.body, 0) : null;
    // Intentionally omit pathname/search/hash so session tokens or tenant/candidate URL slugs never leak.
    return {
      schemaVersion: 1,
      origin: parsed.origin,
      host: parsed.hostname.toLowerCase(),
      nodeCount,
      truncated,
      tree,
    };
  });

  return {
    ...snapshot,
    capturedAt: new Date().toISOString(),
  };
}

async function runVerify(flags) {
  if (!flags["--url"]) {
    throw new Error("verify requires --url <url>.");
  }
  const targetUrl = validateHttpUrl(flags["--url"], "--url");
  const repoRoots = getRepoRoots();
  const profileDir = assertSafeProfileDir(resolveCliProfileDir(flags), {
    repoRoots,
  });

  const screenshotPath = flags["--screenshot"]
    ? assertSafeOutputPath(flags["--screenshot"], { repoRoots })
    : null;
  const outlinePath = flags["--outline"]
    ? assertSafeOutputPath(flags["--outline"], { repoRoots })
    : null;

  const headed = Boolean(flags["--headed"]);
  const noExtension = Boolean(flags["--no-extension"]);
  const record = Boolean(flags["--record"]);
  const timeoutMs =
    flags["--timeout-ms"] !== undefined ? Number(flags["--timeout-ms"]) : 25000;
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1000) {
    throw new Error("--timeout-ms must be a number >= 1000.");
  }

  const pw = loadPlaywrightCore();
  const chromiumInfo = findPlaywrightChromium({
    playwrightExecutable: pw.chromium.executablePath(),
  });

  // Acquire external session lock BEFORE mutating the profile directory.
  acquireSessionLock(profileDir, {
    pid: process.pid,
    browserPid: null,
    browserLaunchStarted: false,
    mode: "verify",
    executablePath: chromiumInfo.executablePath,
  });

  const launchArgs = [
    "--no-first-run",
    "--no-default-browser-check",
  ];
  if (!headed) {
    // Modern Playwright Chromium supports MV3 extensions in --headless=new mode.
    launchArgs.push("--headless=new");
  }
  if (!noExtension) {
    launchArgs.push(`--disable-extensions-except=${EXTENSION_DIR}`);
    launchArgs.push(`--load-extension=${EXTENSION_DIR}`);
  }

  let context = null;
  let result = null;
  let contextClosed = false;
  try {
    ensureProfileInitialized(profileDir, {
      extensionDir: noExtension ? "" : EXTENSION_DIR,
    });

    updateSessionLock(profileDir, { browserLaunchStarted: true }, { pid: process.pid });
    context = await pw.chromium.launchPersistentContext(profileDir, {
      executablePath: chromiumInfo.executablePath,
      headless: !headed,
      viewport: { width: 1280, height: 900 },
      locale: "zh-CN",
      timezoneId: "Asia/Shanghai",
      ignoreDefaultArgs: noExtension ? [] : ["--disable-extensions"],
      args: launchArgs,
    });
    const browserPid = context.browser?.()?.process?.()?.pid ?? null;
    // Clear browserLaunchStarted once launchPersistentContext resolves cleanly so the
    // lock is not wedged in mid-launch-uncertain when Playwright returns browser() === null.
    updateSessionLock(
      profileDir,
      {
        browserLaunchStarted: false,
        browserPid: Number.isInteger(browserPid) && browserPid > 0 ? browserPid : null,
      },
      { pid: process.pid }
    );

    const page = context.pages()[0] || (await context.newPage());
    await page.goto(targetUrl, {
      waitUntil: "domcontentloaded",
      timeout: timeoutMs,
    });
    try {
      await page.waitForLoadState("load", { timeout: Math.min(5000, timeoutMs) });
    } catch {
      // SPAs may keep long-polling connections; continue once DOM is loaded.
    }

    const extStatus = noExtension
      ? { loaded: false, extensionId: null }
      : await detectLoadedExtension(context, Math.min(4000, timeoutMs));

    const diag = await inspectPageDiagnostics(page);
    const rawFinalUrl = page.url();
    const redirectedToLogin = detectRedirectToLogin(targetUrl, rawFinalUrl);
    const loginWallDetected = redirectedToLogin || diag.loginWallFromDom;

    if (screenshotPath) {
      mkdirSync(path.dirname(screenshotPath), { recursive: true });
      await page.screenshot({ path: screenshotPath, fullPage: true });
    }

    if (outlinePath) {
      mkdirSync(path.dirname(outlinePath), { recursive: true });
      const outline = await captureSanitizedOutline(page);
      writeFileSync(outlinePath, `${JSON.stringify(outline, null, 2)}\n`, "utf8");
    }

    const extensionOk = noExtension || extStatus.loaded;
    const ok = extensionOk && !loginWallDetected && !diag.captchaDetected;

    result = {
      ok,
      url: sanitizeUrlForLog(targetUrl),
      finalUrl: sanitizeUrlForLog(rawFinalUrl),
      redirectedToLogin,
      loginWallDetected,
      captchaDetected: diag.captchaDetected,
      extensionLoaded: extStatus.loaded,
      extensionId: extStatus.extensionId,
      controlCount: diag.controlCount,
      hasTitle: Boolean(diag.title),
      screenshotPath,
      outlinePath,
    };

    if (!extensionOk) {
      result.extensionLoadHint = headed
        ? "Extension service worker did not initialize within timeout."
        : "Extension did not initialize in --headless=new mode; retry with --headed.";
    }

    if (record) {
      const statusTag = !extensionOk
        ? "extension-not-loaded"
        : diag.captchaDetected
          ? "captcha-wall"
          : loginWallDetected
            ? "login-wall"
            : "verified-ok";
      recordSiteEvent(profileDir, {
        url: targetUrl,
        eventType: "verify",
        status: statusTag,
      });
      ensureProfileInitialized(profileDir, {
        extensionDir: noExtension ? "" : EXTENSION_DIR,
      });
    }
  } finally {
    if (context) {
      try {
        await context.close();
        contextClosed = true;
      } catch {
        // Leave lock fail-closed if browser teardown failed.
      }
    } else {
      contextClosed = true;
    }
    if (contextClosed) {
      releaseSessionLock(profileDir, { pid: process.pid });
    }
  }

  if (flags["--json"]) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    const lines = [
      `Verify Result: ${result.ok ? "OK" : "ATTENTION NEEDED"}`,
      `  URL:          ${result.url}`,
      `  Final URL:    ${result.finalUrl}`,
      `  Has Title:    ${result.hasTitle ? "yes" : "no"}`,
      `  Extension:    ${result.extensionLoaded ? `loaded (${result.extensionId})` : noExtension ? "disabled (--no-extension)" : "NOT LOADED"}`,
      `  Controls:     ${result.controlCount}`,
      `  Login Wall:   ${result.loginWallDetected ? `DETECTED (redirected=${result.redirectedToLogin})` : "none"}`,
      `  CAPTCHA Wall: ${result.captchaDetected ? "DETECTED (manual human step required)" : "none"}`,
    ];
    if (result.screenshotPath) lines.push(`  Screenshot:   ${result.screenshotPath}`);
    if (result.outlinePath) lines.push(`  Outline:      ${result.outlinePath}`);
    if (result.extensionLoadHint) lines.push(`  Hint:         ${result.extensionLoadHint}`);
    process.stdout.write(`${lines.join("\n")}\n`);
  }

  if (!result.ok) {
    process.exitCode = 1;
  }
}

// ============================================================================
// Subcommand: otp
// ============================================================================

function stripOtpContextForCli(codes) {
  return (Array.isArray(codes) ? codes : []).map(({ code, confidence, reason }) => ({
    code,
    confidence,
    reason,
  }));
}

async function runOtp(flags) {
  const asJson = Boolean(flags["--json"]);

  if (flags["--stdin"]) {
    const rawText = readFileSync(0, "utf8");
    const extracted = extractOtpAndLinks(rawText);
    const payload = {
      ok: true,
      source: "stdin",
      codes: stripOtpContextForCli(extracted.codes),
      links: extracted.links,
    };
    outputOtpResult(payload, asJson);
    return;
  }

  const repoRoots = getRepoRoots();
  const profileDir = assertSafeProfileDir(resolveCliProfileDir(flags), {
    repoRoots,
  });
  const localConfig = readLocalConfig(profileDir);
  const account = String(flags["--account"] || localConfig.testEmail || "").trim();
  if (!account) {
    throw new Error(
      "No Gmail test account specified. Pass --account <email> or save one in the untracked profile via:\n" +
        "  npm run acceptance:init -- --test-email <test-email>"
    );
  }
  if (!isValidTestEmail(account)) {
    throw new Error(
      "Invalid Gmail account address format. Provide a valid ASCII email address without whitespace or shell metacharacters."
    );
  }

  const newerThan = String(flags["--newer-than"] || "15m").trim();
  if (!/^[1-9]\d*[mhd]$/.test(newerThan)) {
    throw new Error(`Invalid --newer-than value "${newerThan}". Expected format like 15m, 1h, or 2d.`);
  }

  const max = flags["--max"] !== undefined ? Number(flags["--max"]) : 5;
  if (!Number.isInteger(max) || max < 1 || max > 20) {
    throw new Error("--max must be an integer between 1 and 20.");
  }

  const fromDomain = flags["--from"] ? String(flags["--from"]).trim() : "";
  if (fromDomain && !/^[A-Za-z0-9][A-Za-z0-9._@+-]{0,252}$/.test(fromDomain)) {
    throw new Error(`Invalid --from value "${fromDomain}". Expected a safe domain or email address.`);
  }

  const extraQuery = flags["--query"] ? String(flags["--query"]).trim() : "";
  if (extraQuery && /[\r\n\0]/.test(extraQuery)) {
    throw new Error("Invalid --query value: control characters are not allowed.");
  }

  const queryParts = [`newer_than:${newerThan}`];
  if (fromDomain) queryParts.push(`from:${fromDomain}`);
  if (extraQuery) queryParts.push(extraQuery);
  const gmailQuery = queryParts.join(" ");

  const invocation = buildGmailReadonlyInvocation({
    query: gmailQuery,
    max,
  });

  let stdout;
  try {
    stdout = execFileSync(invocation.command, invocation.args, {
      encoding: "utf8",
      env: { ...process.env, AGY_ACCOUNT: account },
      timeout: 25000,
      windowsHide: true,
    });
  } catch (err) {
    if (err && err.code === "ENOENT") {
      throw new Error(
        "Read-only `gmail` CLI executable not found on PATH. Install/configure the read-only gmail helper, " +
          "or pipe email text with `--stdin`."
      );
    }
    const detail = err?.stderr ? String(err.stderr).trim() : (err instanceof Error ? err.message : String(err));
    throw new Error(`Read-only gmail query failed: ${detail}`);
  }

  const extracted = extractOtpAndLinks(stdout);
  const payload = {
    ok: true,
    source: "gmail-readonly",
    account: maskEmail(account),
    query: gmailQuery,
    codes: stripOtpContextForCli(extracted.codes),
    links: extracted.links,
  };
  outputOtpResult(payload, asJson);
}

function outputOtpResult(payload, asJson) {
  if (asJson) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    return;
  }
  const lines = [
    `OTP Lookup (${payload.source}${payload.account ? `, account=${payload.account}` : ""})`,
  ];
  if (payload.query) lines.push(`  Query: ${payload.query}`);
  lines.push(`  Codes (${payload.codes.length}):`);
  if (payload.codes.length === 0) {
    lines.push("    (none)");
  } else {
    for (const item of payload.codes) {
      lines.push(`    - ${item.code} (confidence=${item.confidence}, ${item.reason})`);
    }
  }
  lines.push(`  Verification Links (${payload.links.length}):`);
  if (payload.links.length === 0) {
    lines.push("    (none)");
  } else {
    for (const item of payload.links) {
      lines.push(`    - ${item.url} (confidence=${item.confidence}, ${item.reason})`);
    }
  }
  process.stdout.write(`${lines.join("\n")}\n`);
}

// ============================================================================
// Subcommand: reset
// ============================================================================

async function runReset(flags) {
  const repoRoots = getRepoRoots();
  const profileDir = resolveCliProfileDir(flags);
  const target = assertSafeResetTarget(profileDir, {
    repoRoots,
    confirm: Boolean(flags["--confirm"]),
  });

  // Hold the external sibling lifecycle lock across final validation and rmSync deletion.
  acquireSessionLock(target, {
    pid: process.pid,
    browserPid: null,
    browserLaunchStarted: false,
    mode: "reset",
  });

  let existed = false;
  try {
    assertSafeResetTarget(target, {
      repoRoots,
      confirm: true,
      checkLock: false,
    });
    existed = existsSync(target);
    if (existed) {
      rmSync(target, { recursive: true, force: true });
    }
  } finally {
    releaseSessionLock(target, { pid: process.pid });
  }

  const payload = {
    ok: true,
    profileDir: target,
    existed,
    deleted: existed,
  };

  if (flags["--json"]) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  } else {
    process.stdout.write(
      existed
        ? `Deleted isolated acceptance profile: ${target}\n`
        : `Isolated acceptance profile already absent: ${target}\n`
    );
  }
}

// ============================================================================
// Entrypoint
// ============================================================================

export async function main(argv = process.argv.slice(2)) {
  const { command, flags } = parseCliArgs(argv);
  if (flags["--help"] || flags["-h"] || command === "help") {
    printHelp();
    return;
  }

  switch (command) {
    case "status":
      await runStatus(flags);
      return;
    case "init":
      await runInit(flags);
      return;
    case "login":
      await runLogin(flags);
      return;
    case "verify":
      await runVerify(flags);
      return;
    case "otp":
      await runOtp(flags);
      return;
    case "reset":
      await runReset(flags);
      return;
    default:
      throw new Error(`Unknown command "${command}". Run with --help to see available commands.`);
  }
}

function isDirectCliEntrypoint(metaUrl, argv1) {
  if (!argv1) return false;
  const resolveCanonical = (target) => {
    try {
      return realpathSync(target);
    } catch {
      return path.resolve(target);
    }
  };
  return resolveCanonical(fileURLToPath(metaUrl)) === resolveCanonical(path.resolve(argv1));
}

if (isDirectCliEntrypoint(import.meta.url, process.argv[1])) {
  try {
    await main(process.argv.slice(2));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`Error: ${msg}\n`);
    process.exitCode = 1;
  }
}

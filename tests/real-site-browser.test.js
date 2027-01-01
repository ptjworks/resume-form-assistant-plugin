"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const crypto = require("node:crypto");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const REPO_ROOT = path.resolve(__dirname, "..");
const REAL_TMPDIR = fs.realpathSync(os.tmpdir());
const CLI_PATH = path.join(REPO_ROOT, "scripts", "acceptance-browser.mjs");
const loadProfileLib = () => import("../scripts/acceptance-profile.mjs");
const loadBrowserCli = () => import("../scripts/acceptance-browser.mjs");

function makeTempDir(prefix) {
  return fs.realpathSync(fs.mkdtempSync(path.join(REAL_TMPDIR, prefix)));
}

function runCli(args, { input, env } = {}) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    input,
    env: env ? { ...process.env, ...env } : process.env,
    timeout: 60000,
    windowsHide: true,
  });
}

function runCliAsync(args, { env, timeoutMs = 60000 } = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [CLI_PATH, ...args], {
      cwd: REPO_ROOT,
      env: env ? { ...process.env, ...env } : process.env,
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill("SIGTERM"); } catch {}
      rejectPromise(new Error(`CLI timed out after ${timeoutMs}ms: ${args.join(" ")}\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`));
    }, timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.once("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rejectPromise(err);
    });
    child.once("close", (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise({ status: code, signal, stdout, stderr });
    });
  });
}

function detectPlaywrightChromiumAvailability() {
  try {
    const pwPath = path.join(REPO_ROOT, "tests", "browser", "node_modules", "playwright-core");
    const pw = require(pwPath);
    const execPath = pw?.chromium?.executablePath?.();
    if (execPath && fs.existsSync(execPath)) {
      return { available: true, executablePath: execPath };
    }
    return { available: false, reason: "Playwright Chromium binary is not installed." };
  } catch {
    return { available: false, reason: "tests/browser/node_modules/playwright-core is not installed." };
  }
}

// ============================================================================
// 1. Path Resolution & Safety Guards
// ============================================================================

test("resolveMainRepoRoot and resolveProfileDir honor precedence and place defaults outside repo", async (t) => {
  const { resolveMainRepoRoot, resolveProfileDir, assertSafeProfileDir } = await loadProfileLib();

  const nonGitDir = makeTempDir("rp-nongit-");
  t.after(() => fs.rmSync(nonGitDir, { recursive: true, force: true }));
  assert.equal(resolveMainRepoRoot(nonGitDir), path.resolve(nonGitDir));

  const mainRoot = resolveMainRepoRoot(REPO_ROOT);
  assert.ok(fs.existsSync(path.join(mainRoot, ".git")), `expected .git at ${mainRoot}`);

  const cliTarget = path.join(REAL_TMPDIR, ".test-profiles", "resume-pro-cli");
  const envTarget = path.join(REAL_TMPDIR, ".test-profiles", "resume-pro-env");
  assert.equal(resolveProfileDir({ cliDir: cliTarget, envDir: envTarget, repoRoot: REPO_ROOT }), path.resolve(cliTarget));
  assert.equal(resolveProfileDir({ cliDir: "", envDir: envTarget, repoRoot: REPO_ROOT }), path.resolve(envTarget));

  const defaultDir = resolveProfileDir({ cliDir: "", envDir: "", repoRoot: REPO_ROOT });
  assert.equal(defaultDir, path.resolve(mainRoot, "..", ".test-profiles", "resume-pro-chromium"));
  const expectedCanonicalDefault = path.join(
    fs.realpathSync(path.resolve(mainRoot, "..")),
    ".test-profiles",
    "resume-pro-chromium"
  );
  assert.equal(assertSafeProfileDir(defaultDir, { repoRoots: [REPO_ROOT, mainRoot] }), expectedCanonicalDefault);
});

test("assertSafeProfileDir blocks unsafe roots, git working trees, .git, and system browser profiles", async (t) => {
  const { assertSafeProfileDir } = await loadProfileLib();

  const fakeRepo = makeTempDir("rp-fake-git-");
  const fakeWorktree = makeTempDir("rp-fake-wt-");
  t.after(() => {
    fs.rmSync(fakeRepo, { recursive: true, force: true });
    fs.rmSync(fakeWorktree, { recursive: true, force: true });
  });
  fs.mkdirSync(path.join(fakeRepo, ".git"));
  fs.writeFileSync(path.join(fakeWorktree, ".git"), "gitdir: /nowhere\n", "utf8");

  const unsafeInputs = [
    "",
    "   ",
    null,
    "bad\0path",
    "/",
    "C:\\",
    "C:relative-drive-path",
    os.homedir(),
    REPO_ROOT,
    path.join(REPO_ROOT, "tmp-profile"),
    path.join(REPO_ROOT, ".git", "profile"),
    path.join(fakeRepo, "nested", "profile"),
    path.join(fakeWorktree, "nested", "profile"),
    "C:\\Demo\\AppData\\Local\\Microsoft\\Edge\\User Data",
    "C:\\Demo\\AppData\\Local\\Microsoft\\Edge\\User Data\\Default",
    "/demo/msedge/profile",
    "C:\\Demo\\AppData\\Local\\Google\\Chrome\\User Data",
    "/demo/Library/Application Support/Microsoft Edge/Default",
    "/demo/Library/Application Support/Google/Chrome/Default",
    "/demo/Library/Application Support/BraveSoftware/Brave-Browser/Default",
    "/demo/Library/Application Support/Arc/User Data",
    "/demo/.config/google-chrome/Default",
    "/demo/.config/microsoft-edge/Default",
    "/demo/.config/brave/Default",
    "/demo/Brave-Browser/User Data",
  ];

  for (const candidate of unsafeInputs) {
    assert.throws(
      () => assertSafeProfileDir(candidate, { repoRoots: [REPO_ROOT], homeDir: os.homedir() }),
      /Unsafe profile directory/,
      `expected unsafe profile dir to throw: ${String(candidate)}`
    );
  }

  const safeDir = path.join(REAL_TMPDIR, ".test-profiles", "resume-pro-safe-unit");
  assert.equal(assertSafeProfileDir(safeDir, { repoRoots: [REPO_ROOT] }), path.resolve(safeDir));
});

test("assertSafeOutputPath blocks in-repo artifacts by default and always blocks .git and browser profiles", async () => {
  const { assertSafeOutputPath } = await loadProfileLib();

  const inRepoShot = path.join(REPO_ROOT, "output", "real-site.png");
  assert.throws(
    () => assertSafeOutputPath(inRepoShot, { repoRoots: [REPO_ROOT] }),
    /Unsafe output path/
  );
  assert.equal(
    assertSafeOutputPath(inRepoShot, { repoRoots: [REPO_ROOT], allowInRepo: true }),
    path.resolve(inRepoShot)
  );

  // Even allowInRepo: true must never allow writing inside .git or Edge profiles.
  assert.throws(
    () => assertSafeOutputPath(path.join(REPO_ROOT, ".git", "leak.json"), { repoRoots: [REPO_ROOT], allowInRepo: true }),
    /\.git/
  );
  assert.throws(
    () => assertSafeOutputPath("C:\\Demo\\Microsoft\\Edge\\User Data\\leak.png", { allowInRepo: true }),
    /system browser/i
  );

  const outsidePath = path.join(REAL_TMPDIR, "resume-pro-artifacts", "outline.json");
  assert.equal(assertSafeOutputPath(outsidePath, { repoRoots: [REPO_ROOT] }), path.resolve(outsidePath));
});

// ============================================================================
// 2. Playwright Chromium Discovery & Anti-Edge Enforcement
// ============================================================================

test("findPlaywrightChromium picks highest chromium-* revision, obeys precedence, and hard-rejects Edge", async (t) => {
  const { findPlaywrightChromium } = await loadProfileLib();

  // Hard-reject Edge & system browser executables via envPath or playwrightExecutable even if path does not exist.
  for (const forbiddenExec of [
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "/opt/microsoft/msedge/msedge",
    "/usr/bin/microsoft-edge-stable",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/brave-browser",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ]) {
    assert.throws(
      () => findPlaywrightChromium({ envPath: forbiddenExec }),
      /prohibited|msedge|Edge|system browsers/i,
      `envPath forbidden browser should fail loudly: ${forbiddenExec}`
    );
    assert.throws(
      () => findPlaywrightChromium({ envPath: "", playwrightExecutable: forbiddenExec }),
      /prohibited|msedge|Edge|system browsers/i,
      `playwrightExecutable forbidden browser should fail loudly: ${forbiddenExec}`
    );
  }

  // Explicit RESUME_PRO_CHROMIUM_PATH that does not exist MUST fail closed (never fall back to cache).
  const missingEnvPath = path.join(REAL_TMPDIR, "nonexistent-playwright-chromium-bin-999999");
  assert.throws(
    () =>
      findPlaywrightChromium({
        envPath: missingEnvPath,
        playwrightExecutable: "",
        localAppData: REAL_TMPDIR,
        platform: "win32",
      }),
    /does not exist/i
  );

  // Symlink/junction pointing to a directory containing Microsoft Edge MUST be rejected via realpath resolution.
  const symExecRoot = makeTempDir("rp-edge-sym-");
  t.after(() => fs.rmSync(symExecRoot, { recursive: true, force: true }));
  const realEdgeDir = path.join(symExecRoot, "Microsoft Edge");
  fs.mkdirSync(realEdgeDir, { recursive: true });
  fs.writeFileSync(path.join(realEdgeDir, "chrome.exe"), "stub", "utf8");
  const innocentLinkDir = path.join(symExecRoot, "innocent-browser");
  fs.symlinkSync(realEdgeDir, innocentLinkDir, process.platform === "win32" ? "junction" : "dir");
  assert.throws(
    () => findPlaywrightChromium({ envPath: path.join(innocentLinkDir, "chrome.exe") }),
    /prohibited|resolves to prohibited system browser/i
  );

  // Create synthetic Windows Playwright cache with multiple revisions + headless_shell decoy.
  const fakeLocalAppData = makeTempDir("rp-pw-win-");
  const fakeLinuxHome = makeTempDir("rp-pw-linux-");
  const fakeMacHome = makeTempDir("rp-pw-mac-");
  t.after(() => {
    fs.rmSync(fakeLocalAppData, { recursive: true, force: true });
    fs.rmSync(fakeLinuxHome, { recursive: true, force: true });
    fs.rmSync(fakeMacHome, { recursive: true, force: true });
  });

  const touch = (filePath) => {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, "stub", "utf8");
  };

  const winRev999 = path.join(fakeLocalAppData, "ms-playwright", "chromium-999", "chrome-win", "chrome.exe");
  const winRev1180 = path.join(fakeLocalAppData, "ms-playwright", "chromium-1180", "chrome-win64", "chrome.exe");
  const winRev1223 = path.join(fakeLocalAppData, "ms-playwright", "chromium-1223", "chrome-win64", "chrome.exe");
  const winHeadlessDecoy = path.join(
    fakeLocalAppData,
    "ms-playwright",
    "chromium_headless_shell-9999",
    "chrome-win64",
    "headless_shell.exe"
  );
  touch(winRev999);
  touch(winRev1180);
  touch(winRev1223);
  touch(winHeadlessDecoy);

  const winFound = findPlaywrightChromium({
    envPath: "",
    playwrightExecutable: "",
    localAppData: fakeLocalAppData,
    platform: "win32",
  });
  assert.equal(winFound.executablePath, winRev1223);
  assert.equal(winFound.source, "playwright-cache");
  assert.equal(winFound.revision, 1223);

  // Precedence: envPath overrides playwrightExecutable and cache.
  const envFound = findPlaywrightChromium({
    envPath: winRev1180,
    playwrightExecutable: winRev999,
    localAppData: fakeLocalAppData,
    platform: "win32",
  });
  assert.equal(envFound.executablePath, winRev1180);
  assert.equal(envFound.source, "env");
  assert.equal(envFound.revision, 1180);

  const pwFound = findPlaywrightChromium({
    envPath: "",
    playwrightExecutable: winRev999,
    localAppData: fakeLocalAppData,
    platform: "win32",
  });
  assert.equal(pwFound.executablePath, winRev999);
  assert.equal(pwFound.source, "playwright");
  assert.equal(pwFound.revision, 999);

  // Linux cache discovery.
  const linuxBin = path.join(fakeLinuxHome, ".cache", "ms-playwright", "chromium-1250", "chrome-linux64", "chrome");
  touch(linuxBin);
  const linuxFound = findPlaywrightChromium({
    envPath: "",
    playwrightExecutable: "",
    homeDir: fakeLinuxHome,
    platform: "linux",
  });
  assert.equal(linuxFound.executablePath, linuxBin);
  assert.equal(linuxFound.revision, 1250);

  // macOS cache discovery.
  const macBin = path.join(
    fakeMacHome,
    "Library",
    "Caches",
    "ms-playwright",
    "chromium-1240",
    "chrome-mac-arm64",
    "Google Chrome for Testing.app",
    "Contents",
    "MacOS",
    "Google Chrome for Testing"
  );
  touch(macBin);
  const macFound = findPlaywrightChromium({
    envPath: "",
    playwrightExecutable: "",
    homeDir: fakeMacHome,
    platform: "darwin",
  });
  assert.equal(macFound.executablePath, macBin);
  assert.equal(macFound.revision, 1240);

  // Actionable error when absent.
  const emptyDir = makeTempDir("rp-pw-empty-");
  t.after(() => fs.rmSync(emptyDir, { recursive: true, force: true }));
  assert.throws(
    () => findPlaywrightChromium({ envPath: "", playwrightExecutable: "", localAppData: emptyDir, platform: "win32" }),
    /npm run install:browsers --prefix tests\/browser/
  );
});

// ============================================================================
// 3. OTP & Verification Link Extraction (12+ Positive + Negative Cases)
// ============================================================================

test("extractOtpAndLinks accurately parses Chinese and English recruitment OTP and verification emails", async () => {
  const { extractOtpAndLinks } = await loadProfileLib();

  const positiveCases = [
    {
      name: "CN inline colon 6-digit",
      text: "【示例招聘】您的邮箱验证码为：482916，10分钟内有效，请勿泄露给他人。",
      expectCode: "482916",
    },
    {
      name: "CN bracketed before cue",
      text: "【839201】为您本次登录示例校招系统的动态码，有效期 5 分钟。",
      expectCode: "839201",
    },
    {
      name: "CN multiline standalone",
      text: "尊敬的候选人：\n您的登录校验码如下：\n\n739104\n\n请在 15 分钟内完成验证。",
      expectCode: "739104",
    },
    {
      name: "CN compact without colon",
      text: "您的注册验证码651029将在5分钟后失效，感谢投递示例科技。",
      expectCode: "651029",
    },
    {
      name: "CN 4-digit non-year with parenthesized OTP",
      text: "本次动态口令(OTP)：6148（请在 5 分钟内输入）",
      expectCode: "6148",
    },
    {
      name: "EN inline verification code",
      text: "Your verification code is: 592841. This code expires in 10 minutes.",
      expectCode: "592841",
    },
    {
      name: "EN 6-char uppercase alphanumeric security code",
      text: "Use one-time security code AB39K2 to sign in to Example Careers.",
      expectCode: "AB39K2",
    },
    {
      name: "EN multiline passcode with copyright year noise",
      text: "Hi applicant,\nUse the following one-time passcode to complete registration:\n\nK7M4P9\n\nCopyright 2026 Example Recruiting Inc.",
      expectCode: "K7M4P9",
      forbidCodes: ["2026"],
    },
    {
      name: "EN 8-digit confirmation code",
      text: "Example Talent Portal\nEmail confirmation code: 84920173\nValid for 15 minutes.",
      expectCode: "84920173",
    },
    {
      name: "Subject header OTP ignoring transport headers",
      text: [
        "From: noreply@jobs.example.test",
        "To: test-candidate@example.test",
        "Date: Thu, 01 Jan 2027 10:20:30 +0800",
        "Message-ID: <998877@mail.example.test>",
        "Subject: [Example Careers] Verification code 318492",
        "",
        "Please enter the code from the subject line.",
      ].join("\n"),
      expectCode: "318492",
      forbidCodes: ["2027", "0800", "998877"],
    },
    {
      name: "EN login code before cue",
      text: "740192 is your login code for Example Jobs.",
      expectCode: "740192",
    },
    {
      name: "Year-like 4-digit OTP directly anchored by explicit verification code cue",
      text: "Your verification code is: 2027",
      expectCode: "2027",
    },
    {
      name: "CN year-like 4-digit OTP directly anchored by explicit cue",
      text: "您的登录验证码为：2026，请勿泄露。",
      expectCode: "2026",
    },
  ];

  for (const tc of positiveCases) {
    const res = extractOtpAndLinks(tc.text);
    assert.ok(
      res.codes.length > 0 && res.codes[0].code === tc.expectCode,
      `${tc.name}: expected top code ${tc.expectCode}, got ${JSON.stringify(res.codes)}`
    );
    for (const bad of tc.forbidCodes || []) {
      assert.ok(
        !res.codes.some((c) => c.code === bad),
        `${tc.name}: must NOT extract ${bad}, got ${JSON.stringify(res.codes)}`
      );
    }
  }

  // Link extraction + non-auth filtering + combined OTP & link.
  const combinedEmail = [
    "您好，请完成示例科技校招账号验证：",
    "邮箱验证码：904215",
    "或点击以下激活链接完成验证：https://careers.example.test/auth/verify?token=tok_abc123&lang=zh。",
    "备用登录链接：https://careers.example.test/magic/signin?code=xyz987",
    "非 HTTPS 链接应忽略：http://careers.example.test/verify?token=insecure",
    "退订链接：https://careers.example.test/unsubscribe?token=must-ignore",
    "隐私政策：https://careers.example.test/privacy?login=1",
    "服务条款：https://careers.example.test/terms/register",
    "帮助中心：https://help.example.test/login-faq",
    "图片资源：https://cdn.example.test/verify-banner.png",
    "联系邮箱：mailto:hr@example.test",
  ].join("\n");

  const combined = extractOtpAndLinks(combinedEmail);
  assert.equal(combined.codes[0]?.code, "904215");
  assert.equal(combined.links.length, 2, JSON.stringify(combined.links));
  assert.equal(
    combined.links[0].url,
    "https://careers.example.test/auth/verify?token=tok_abc123&lang=zh"
  );
  assert.equal(
    combined.links[1].url,
    "https://careers.example.test/magic/signin?code=xyz987"
  );
});

test("extractOtpAndLinks rejects false positives (years, hex colors, phones, ports, IDs, plain words)", async () => {
  const { extractOtpAndLinks } = await loadProfileLib();

  const negativeEmails = [
    [
      "From: hr@example.test",
      "Date: Wed, 15 May 2026 09:30:00 +0800",
      "Subject: 2026 届校园招聘面试通知",
      "",
      "您好！欢迎参加 2026 届校园招聘（Copyright 2026）。",
      "联系电话：13800138000 / 400-800-1234",
      "服务端口：https://portal.example.test:8443/help/faq",
      "品牌色：#ffffff / #123456 / #2027ab",
      "申请编号：20260515009912，职位编号 REQ-88412",
      "退订：https://portal.example.test/unsubscribe?code=999999",
      "隐私：https://portal.example.test/privacy?token=abc",
      "徽标：https://cdn.example.test/auth-logo.svg",
    ].join("\n"),
    // Noise even on a line that mentions an OTP cue
    "验证码说明（© 2026 版权所有）：主题色 #123456，测试端口 localhost:8080，热线 400-800-1234，工单 550e8400-e29b-41d4-a716-446655440000，有效期 2026-05-12。",
    // Pure uppercase 6-letter English words near OTP cue must not match
    "Please VERIFY your RESUME and SUBMIT your PASSWD via the ACTIVE portal.",
    // Year right after cue in copyright/date context
    "Verification code copyright 2027, valid for 10 minutes, port 8443, color #ab39k2.",
    // Standalone copyright year without OTP cue
    "© 2027 Example Corp",
    "Copyright 2026 Example Recruiting Inc. All rights reserved.",
  ];

  for (const text of negativeEmails) {
    const res = extractOtpAndLinks(text);
    assert.deepEqual(res.codes, [], `expected 0 codes for negative input:\n${text}\ngot: ${JSON.stringify(res.codes)}`);
    assert.deepEqual(res.links, [], `expected 0 links for negative input:\n${text}\ngot: ${JSON.stringify(res.links)}`);
  }
});

// ============================================================================
// 4. Session Locks, Site Registry, Local Config, Email Masking, Reset Guard, Starter HTML
// ============================================================================

test("external atomic session lock tracks browserPid, blocks mid-launch crashes, recovers stale PID, and releases cleanly", async (t) => {
  const {
    acquireSessionLock,
    evaluateSessionLock,
    getSessionLockPath,
    readSessionLock,
    releaseSessionLock,
    updateSessionLock,
  } = await loadProfileLib();

  const baseTmp = makeTempDir("rp-lock-");
  const dir = path.join(baseTmp, ".test-profiles", "resume-pro-lock-test");
  fs.mkdirSync(dir, { recursive: true });
  t.after(() => fs.rmSync(baseTmp, { recursive: true, force: true }));

  const lockPath = getSessionLockPath(dir);
  assert.equal(path.dirname(lockPath), path.dirname(dir), "lock file must sit outside profileDir");
  assert.equal(lockPath.startsWith(dir + path.sep), false, "lock file must not reside inside profileDir");

  const first = acquireSessionLock(dir, { pid: process.pid, mode: "login", executablePath: "/fake/chrome" });
  assert.equal(first.pid, process.pid);
  assert.equal(first.browserPid, null);
  assert.equal(first.browserLaunchStarted, false);
  assert.ok(fs.existsSync(lockPath));
  assert.equal(readSessionLock(dir)?.mode, "login");

  // Track browser launch transition and browserPid separately from CLI pid.
  const launched = updateSessionLock(dir, { browserLaunchStarted: true, browserPid: 424242 }, { pid: process.pid });
  assert.equal(launched.browserLaunchStarted, true);
  assert.equal(launched.browserPid, 424242);

  // Concurrent live PID must be rejected.
  assert.throws(
    () => acquireSessionLock(dir, { pid: process.pid, mode: "verify" }),
    /already locked/i
  );

  // Wrong PID cannot update or release someone else's lock.
  assert.throws(
    () => updateSessionLock(dir, { browserPid: 111 }, { pid: process.pid + 12345 }),
    /Refusing to update/i
  );
  assert.equal(releaseSessionLock(dir, { pid: process.pid + 12345 }), false);
  assert.ok(readSessionLock(dir));

  // Matching PID releases cleanly.
  assert.equal(releaseSessionLock(dir, { pid: process.pid }), true);
  assert.equal(readSessionLock(dir), null);

  // Dead CLI PID + LIVE browserPid MUST refuse stale-lock recovery!
  acquireSessionLock(dir, {
    pid: 999991,
    browserPid: 888881,
    browserLaunchStarted: true,
    mode: "login",
    isAlive: () => false,
  });
  assert.equal(
    evaluateSessionLock(readSessionLock(dir), { isAlive: (p) => p === 888881 }).reason,
    "browser-alive"
  );
  assert.throws(
    () =>
      acquireSessionLock(dir, {
        pid: process.pid,
        mode: "reset",
        isAlive: (p) => p === 888881 || p === process.pid,
      }),
    /browserPid 888881/i
  );
  assert.equal(releaseSessionLock(dir), true);

  // Dead CLI PID + browserLaunchStarted=true + browserPid=null MUST fail closed!
  acquireSessionLock(dir, {
    pid: 999992,
    browserPid: null,
    browserLaunchStarted: true,
    mode: "verify",
    isAlive: () => false,
  });
  assert.equal(
    evaluateSessionLock(readSessionLock(dir), { isAlive: () => false }).reason,
    "mid-launch-uncertain"
  );
  assert.throws(
    () =>
      acquireSessionLock(dir, {
        pid: process.pid,
        mode: "reset",
        isAlive: (p) => p === process.pid,
      }),
    /mid-browser-launch/i
  );
  assert.equal(releaseSessionLock(dir), true);

  // Genuine stale lock (dead CLI PID, dead browserPid) is cleanly recovered.
  acquireSessionLock(dir, {
    pid: 999999,
    browserPid: 999998,
    browserLaunchStarted: true,
    mode: "login",
    isAlive: () => false,
  });
  const recovered = acquireSessionLock(dir, {
    pid: process.pid,
    mode: "verify",
    isAlive: (p) => p === process.pid,
  });
  assert.equal(recovered.pid, process.pid);
  assert.equal(recovered.mode, "verify");
  assert.equal(recovered.browserPid, null);
  assert.equal(recovered.browserLaunchStarted, false);
  assert.equal(releaseSessionLock(dir, { pid: process.pid }), true);

  // Corrupted lock file MUST fail closed (never silently unlinked) for acquire, inspect, and reset.
  const { inspectSessionLock, assertSafeResetTarget, writeProfileMarker } = await loadProfileLib();
  writeProfileMarker(dir);
  fs.writeFileSync(lockPath, "{corrupted-json-not-closed", "utf8");
  const corruptedInspect = inspectSessionLock(dir);
  assert.equal(corruptedInspect.corrupted, true);
  assert.equal(corruptedInspect.evaluation.blocking, true);
  assert.equal(corruptedInspect.evaluation.reason, "corrupted-lock");
  assert.throws(
    () => acquireSessionLock(dir, { pid: process.pid, mode: "login" }),
    /Corrupted or unreadable session lock/i
  );
  assert.throws(
    () => assertSafeResetTarget(dir, { repoRoots: [REPO_ROOT], confirm: true }),
    /corrupted or unreadable lock/i
  );
  fs.unlinkSync(lockPath);

  // Symlink alias to the same profile directory MUST resolve to the exact same canonical path & lock file.
  const { assertSafeProfileDir } = await loadProfileLib();
  const aliasPath = path.join(baseTmp, ".test-profiles", "resume-pro-lock-alias");
  fs.symlinkSync(dir, aliasPath, process.platform === "win32" ? "junction" : "dir");
  assert.equal(assertSafeProfileDir(aliasPath, { repoRoots: [REPO_ROOT] }), fs.realpathSync(dir));
  assert.equal(getSessionLockPath(aliasPath), getSessionLockPath(dir));
  acquireSessionLock(aliasPath, { pid: process.pid, mode: "login" });
  assert.throws(
    () => acquireSessionLock(dir, { pid: process.pid, mode: "verify" }),
    /already locked/i
  );
  assert.equal(releaseSessionLock(dir, { pid: process.pid }), true);
});

test("assertSafeProfileDir and assertSafeOutputPath fail closed on dangling symlinks and reject repo ancestors", async (t) => {
  const {
    assertSafeProfileDir,
    assertSafeOutputPath,
    assertSafeResetTarget,
    writeProfileMarker,
  } = await loadProfileLib();

  const baseTmp = makeTempDir("rp-sym-");
  t.after(() => fs.rmSync(baseTmp, { recursive: true, force: true }));

  // 1. Dangling symlink/junction pointing to an unresolvable target (e.g. inside .git) MUST fail closed.
  const danglingLink = path.join(baseTmp, ".test-profiles", "resume-pro-dangling");
  fs.mkdirSync(path.dirname(danglingLink), { recursive: true });
  const missingTarget = path.join(REPO_ROOT, ".git", "nonexistent-subpath-target");
  fs.symlinkSync(missingTarget, danglingLink, process.platform === "win32" ? "junction" : "dir");

  assert.throws(
    () => assertSafeProfileDir(danglingLink, { repoRoots: [REPO_ROOT] }),
    /dangling or unresolvable symlink/i
  );
  assert.throws(
    () => assertSafeProfileDir(path.join(danglingLink, "nested"), { repoRoots: [REPO_ROOT] }),
    /dangling or unresolvable symlink/i
  );
  assert.throws(
    () => assertSafeOutputPath(path.join(danglingLink, "outline.json"), { repoRoots: [REPO_ROOT] }),
    /dangling or unresolvable symlink/i
  );

  // 2. Ancestor directory containing a protected repo checkout MUST be rejected even if named resume-pro*.
  const ancestorParent = path.join(baseTmp, "resume-pro-workspace");
  const childRepo = path.join(ancestorParent, "checkout");
  fs.mkdirSync(path.join(childRepo, ".git"), { recursive: true });
  writeProfileMarker(ancestorParent);

  assert.throws(
    () => assertSafeProfileDir(ancestorParent, { repoRoots: [childRepo] }),
    /containing a protected git repository/i
  );
  assert.throws(
    () => assertSafeResetTarget(ancestorParent, { repoRoots: [childRepo], confirm: true }),
    /containing a protected git repository|ancestor of protected repository/i
  );
  // Even without listing childRepo in repoRoots, direct AND deeply nested git checkouts block reset.
  assert.throws(
    () => assertSafeResetTarget(ancestorParent, { repoRoots: [REPO_ROOT], confirm: true }),
    /contains nested git working tree/i
  );
  const deepParent = path.join(baseTmp, ".test-profiles", "resume-pro-deep-git");
  fs.mkdirSync(path.join(deepParent, "sub", "nested", ".git"), { recursive: true });
  writeProfileMarker(deepParent);
  assert.throws(
    () => assertSafeResetTarget(deepParent, { repoRoots: [REPO_ROOT], confirm: true }),
    /contains nested git working tree/i
  );

  // 3. Existing non-empty directory without harness initialization evidence MUST refuse reset.
  const uninitializedDir = path.join(baseTmp, ".test-profiles", "resume-pro-uninitialized");
  fs.mkdirSync(uninitializedDir, { recursive: true });
  fs.writeFileSync(path.join(uninitializedDir, "important-user-notes.txt"), "do not delete", "utf8");

  assert.throws(
    () => assertSafeResetTarget(uninitializedDir, { repoRoots: [REPO_ROOT], confirm: true }),
    /initialization evidence/i
  );

  // Once initialized by harness marker, reset guard accepts it.
  writeProfileMarker(uninitializedDir);
  assert.equal(
    assertSafeResetTarget(uninitializedDir, { repoRoots: [REPO_ROOT], confirm: true }),
    path.resolve(uninitializedDir)
  );
});

test("sites registry, local config, maskEmail, starter HTML, and reset guards enforce safety", async (t) => {
  const {
    recordSiteEvent,
    readSitesRegistry,
    writeLocalConfig,
    readLocalConfig,
    maskEmail,
    renderStarterHtml,
    assertSafeResetTarget,
    acquireSessionLock,
    releaseSessionLock,
  } = await loadProfileLib();

  const baseTmp = makeTempDir("rp-meta-");
  const safeResetDir = path.join(baseTmp, ".test-profiles", "resume-pro-unit");
  const unrelatedDir = path.join(baseTmp, "random-user-folder");
  fs.mkdirSync(safeResetDir, { recursive: true });
  fs.mkdirSync(unrelatedDir, { recursive: true });
  t.after(() => {
    releaseSessionLock(safeResetDir);
    fs.rmSync(baseTmp, { recursive: true, force: true });
  });

  // Sites registry stores ONLY safe metadata (never secrets/cookies/tokens).
  const { site } = recordSiteEvent(safeResetDir, {
    url: "https://jobs.example.test/apply?token=secret_query_must_not_store",
    label: "示例校招",
    authMethod: "wechat-qr",
    eventType: "login",
    status: "login-completed",
    password: "must-not-be-saved",
    cookies: "session=must-not-be-saved",
  });
  assert.equal(site.host, "jobs.example.test");
  assert.equal("password" in site, false);
  assert.equal("cookies" in site, false);
  const rawSitesText = fs.readFileSync(path.join(safeResetDir, "sites.json"), "utf8");
  assert.doesNotMatch(rawSitesText, /secret_query_must_not_store|must-not-be-saved/);
  assert.equal(readSitesRegistry(safeResetDir).sites.length, 1);

  // Local config + strict isValidTestEmail + maskEmail + sanitizeUrlForLog.
  const { isValidTestEmail, sanitizeUrlForLog } = await loadProfileLib();
  assert.equal(isValidTestEmail("student@example.test"), true);
  assert.equal(isValidTestEmail("bad email@example.test"), false);
  assert.equal(isValidTestEmail("evil&cmd@example.test"), false);
  assert.equal(isValidTestEmail("no-tld@localhost"), false);
  assert.equal(isValidTestEmail(`${"a".repeat(250)}@example.test`), false);

  assert.throws(() => writeLocalConfig(safeResetDir, { testEmail: "bad&email@example.test" }), /Invalid test email/i);
  writeLocalConfig(safeResetDir, { testEmail: "student@example.test" });
  assert.equal(readLocalConfig(safeResetDir).testEmail, "student@example.test");

  // Tampered invalid email in local-config.json is sanitized to empty string on read.
  fs.writeFileSync(
    path.join(safeResetDir, "local-config.json"),
    JSON.stringify({ testEmail: "tampered;echo@example.test", defaultSites: [] }),
    "utf8"
  );
  assert.equal(readLocalConfig(safeResetDir).testEmail, "");
  writeLocalConfig(safeResetDir, { testEmail: "student@example.test" });

  assert.equal(
    sanitizeUrlForLog("https://jobs.example.test/verify/sample-session-token?token=secret#frag"),
    "https://jobs.example.test/verify/:param"
  );
  assert.equal(
    sanitizeUrlForLog("https://jobs.example.test/campus/apply/20269911?code=123"),
    "https://jobs.example.test/campus/apply/:param"
  );
  assert.equal(maskEmail("student@example.test"), "stu***@example.test");
  assert.equal(maskEmail("ab@example.test"), "a***@example.test");
  assert.equal(maskEmail("x@example.test"), "***@example.test");
  assert.equal(maskEmail(""), "");

  // Starter HTML escapes HTML and has zero external requests.
  const html = renderStarterHtml({
    profileDir: safeResetDir,
    sites: [{ host: "jobs.example.test", label: "<script>alert(1)</script>", authMethod: "gmail-otp" }],
    extensionDir: "/safe/extension",
  });
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<(?:script|link|img)[^>]+https?:\/\//i);

  // Reset guard checks.
  assert.throws(
    () => assertSafeResetTarget(safeResetDir, { repoRoots: [REPO_ROOT], confirm: false }),
    /--confirm/
  );
  assert.throws(
    () => assertSafeResetTarget(unrelatedDir, { repoRoots: [REPO_ROOT], confirm: true }),
    /\.test-profiles|resume-pro/
  );
  acquireSessionLock(safeResetDir, { pid: process.pid, mode: "login" });
  assert.throws(
    () => assertSafeResetTarget(safeResetDir, { repoRoots: [REPO_ROOT], confirm: true }),
    /active|live/i
  );
  releaseSessionLock(safeResetDir, { pid: process.pid });
  assert.equal(
    assertSafeResetTarget(safeResetDir, { repoRoots: [REPO_ROOT], confirm: true }),
    path.resolve(safeResetDir)
  );
});

test("synthetic real-site persona sample is valid and contains only fictional placeholders", () => {
  const personaPath = path.join(REPO_ROOT, "tests", "fixtures", "real-site-persona.sample.json");
  const persona = JSON.parse(fs.readFileSync(personaPath, "utf8"));
  assert.equal(persona.profile.values.name, "林测试");
  assert.equal(persona.profile.values.email, "test-candidate@example.test");
  assert.equal(persona.profile.values.phone, "13800138000");

  const templateFields = require("../extension/template-fields.js");
  const draft = templateFields.createDraft(persona.template);
  const validation = templateFields.validateDraft(draft);
  assert.equal(validation.ok, true, JSON.stringify(validation));
});

// ============================================================================
// 5. CLI Smoke Tests (init / status / otp --stdin / reset)
// ============================================================================

test("CLI supports otp --stdin --json, init/status masking, and reset safety", async (t) => {
  const baseTmp = makeTempDir("rp-cli-");
  const profileDir = path.join(baseTmp, ".test-profiles", "resume-pro-cli-smoke");
  t.after(() => fs.rmSync(baseTmp, { recursive: true, force: true }));

  // otp --stdin --json strips raw email line `context` to avoid leaking surrounding PII.
  const otpRun = runCli(["otp", "--stdin", "--json"], {
    input: "【示例招聘】候选人敏感姓名PII_NAME，您的登录验证码为：528194，激活链接：https://jobs.example.test/auth/verify?token=t123",
  });
  assert.equal(otpRun.status, 0, otpRun.stderr || otpRun.stdout);
  assert.equal(otpRun.stdout.includes("PII_NAME"), false, "otp CLI JSON must not leak raw email context");
  const otpJson = JSON.parse(otpRun.stdout);
  assert.equal(otpJson.ok, true);
  assert.equal(otpJson.source, "stdin");
  assert.equal(otpJson.codes[0]?.code, "528194");
  assert.equal("context" in otpJson.codes[0], false, "otp CLI JSON must strip raw context field");
  assert.equal(otpJson.links[0]?.url, "https://jobs.example.test/auth/verify?token=t123");

  // init masks test email in stdout and acquires external lock BEFORE writing profile files.
  const initRun = runCli(["init", "--profile-dir", profileDir, "--test-email", "student-demo@example.test", "--json"]);
  assert.equal(initRun.status, 0, initRun.stderr || initRun.stdout);
  assert.doesNotMatch(initRun.stdout, /student-demo@example\.test/);
  const initJson = JSON.parse(initRun.stdout);
  assert.equal(initJson.ok, true);
  assert.equal(initJson.maskedTestEmail, "stu***@example.test");
  assert.ok(fs.existsSync(path.join(profileDir, "starter.html")));

  // While profile is locked, `init` MUST refuse and NOT overwrite local-config.json!
  const { acquireSessionLock, releaseSessionLock, readLocalConfig } = await loadProfileLib();
  acquireSessionLock(profileDir, { pid: process.pid, mode: "login" });
  const lockedInit = runCli(["init", "--profile-dir", profileDir, "--test-email", "other@example.test", "--json"]);
  releaseSessionLock(profileDir, { pid: process.pid });
  assert.notEqual(lockedInit.status, 0);
  assert.match(lockedInit.stderr, /already locked/i);
  assert.equal(readLocalConfig(profileDir).testEmail, "student-demo@example.test");

  // status masks test email and confirms safety
  const statusRun = runCli(["status", "--profile-dir", profileDir, "--json"]);
  assert.equal(statusRun.status, 0, statusRun.stderr || statusRun.stdout);
  assert.doesNotMatch(statusRun.stdout, /student-demo@example\.test/);
  const statusJson = JSON.parse(statusRun.stdout);
  assert.equal(statusJson.profile.safe, true);
  assert.equal(statusJson.profile.initialized, true);
  assert.equal(statusJson.localConfig.maskedTestEmail, "stu***@example.test");

  // reset without --confirm fails
  const badReset = runCli(["reset", "--profile-dir", profileDir]);
  assert.notEqual(badReset.status, 0);
  assert.ok(fs.existsSync(profileDir));

  // Explicitly empty / whitespace-only --profile-dir MUST be rejected and NEVER fall back to env or default!
  for (const badArgs of [
    ["reset", "--confirm", "--profile-dir", ""],
    ["reset", "--confirm", "--profile-dir", "   "],
    ["reset", "--confirm", "--profile-dir="],
    ["status", "--profile-dir", "   "],
  ]) {
    const rejected = runCli(badArgs, { env: { RESUME_PRO_TEST_PROFILE_DIR: profileDir } });
    assert.notEqual(rejected.status, 0, `expected failure for ${JSON.stringify(badArgs)}`);
    assert.match(rejected.stderr, /--profile-dir must be a non-empty/i);
    assert.ok(fs.existsSync(profileDir), "env profile must remain untouched when --profile-dir is empty");
  }

  // init created harness marker file (.acceptance-profile.json)
  assert.ok(fs.existsSync(path.join(profileDir, ".acceptance-profile.json")));

  // reset with --confirm deletes profile
  const okReset = runCli(["reset", "--confirm", "--profile-dir", profileDir, "--json"]);
  assert.equal(okReset.status, 0, okReset.stderr || okReset.stdout);
  const resetJson = JSON.parse(okReset.stdout);
  assert.equal(resetJson.deleted, true);
  assert.equal(fs.existsSync(profileDir), false);
});

test("runLogin rejects unexpected nonzero exit code without recording login-completed, and records success on exit 0", async (t) => {
  const { runLogin } = await loadBrowserCli();
  const { readSessionLock, readSitesRegistry } = await loadProfileLib();

  const baseTmp = makeTempDir("rp-login-exit-");
  const profileDir = path.join(baseTmp, ".test-profiles", "resume-pro-login-unit");
  t.after(() => fs.rmSync(baseTmp, { recursive: true, force: true }));

  const makeFakeSpawn = (exitCode, exitSignal = null) => () => {
    const child = new EventEmitter();
    child.pid = 777777;
    child.exitCode = null;
    child.signalCode = null;
    child.kill = () => {};
    setImmediate(() => {
      child.exitCode = exitCode;
      child.signalCode = exitSignal;
      child.emit("close", exitCode, exitSignal);
    });
    return child;
  };

  // Nonzero exit code 7 must reject and NOT record login-completed.
  await assert.rejects(
    () =>
      runLogin(
        {
          "--profile-dir": profileDir,
          "--url": "https://jobs.example.test/campus",
          "--site": "示例校招",
          "--auth": "wechat-qr",
          "--no-extension": true,
        },
        {
          spawnFn: makeFakeSpawn(7, null),
          chromiumInfoOverride: { executablePath: "/fake/playwright-chromium", source: "stub", revision: 1223 },
        }
      ),
    /exited unexpectedly during login \(code=7/i
  );
  assert.equal(readSessionLock(profileDir), null, "lock must be released after failed login child exits");
  assert.deepEqual(
    readSitesRegistry(profileDir).sites,
    [],
    "failed login must NOT record login-completed in sites.json"
  );

  // Clean exit code 0 records login-completed and releases lock.
  await runLogin(
    {
      "--profile-dir": profileDir,
      "--url": "https://jobs.example.test/campus",
      "--site": "示例校招",
      "--auth": "wechat-qr",
      "--no-extension": true,
    },
    {
      spawnFn: makeFakeSpawn(0, null),
      chromiumInfoOverride: { executablePath: "/fake/playwright-chromium", source: "stub", revision: 1223 },
    }
  );
  assert.equal(readSessionLock(profileDir), null);
  const sites = readSitesRegistry(profileDir).sites;
  assert.equal(sites.length, 1);
  assert.equal(sites[0].lastStatus, "login-completed");
});

test("buildGmailReadonlyInvocation handles Windows .exe/.cmd shims, POSIX exec, flag-injection guard, and cmd metacharacters", async (t) => {
  const { resolveCommandOnPath, buildGmailReadonlyInvocation } = await loadProfileLib();

  // 1. Windows PATH resolution prefers .exe over .cmd in the same directory, and resolves quoted PATH entries.
  const fakeWinPath = '"C:\\Demo Tools\\bin";D:\\Fallback';
  assert.equal(
    resolveCommandOnPath("gmail", {
      platform: "win32",
      pathEnv: fakeWinPath,
      existsFn: (p) => p === "C:\\Demo Tools\\bin\\gmail.exe" || p === "C:\\Demo Tools\\bin\\gmail.cmd",
    }),
    "C:\\Demo Tools\\bin\\gmail.exe"
  );
  assert.equal(
    resolveCommandOnPath("gmail", {
      platform: "win32",
      pathEnv: fakeWinPath,
      existsFn: (p) => p === "D:\\Fallback\\gmail.cmd",
    }),
    "D:\\Fallback\\gmail.cmd"
  );

  // 2. Windows .exe -> direct execution without cmd.exe, flags before `--`, query after `--`.
  const winExePlan = buildGmailReadonlyInvocation({
    query: "-in:trash from:jobs.example.test",
    max: 7,
    platform: "win32",
    pathEnv: "C:\\Demo\\bin",
    existsFn: (p) => p === "C:\\Demo\\bin\\gmail.exe",
  });
  assert.equal(winExePlan.viaCmdShim, false);
  assert.equal(winExePlan.command, "C:\\Demo\\bin\\gmail.exe");
  assert.deepEqual(winExePlan.args, [
    "readonly",
    "read",
    "--max",
    "7",
    "--",
    "-in:trash from:jobs.example.test",
  ]);

  // 3. Windows .cmd / .bat -> cmd.exe /d /c call <shim> readonly read --max N -- <query>.
  for (const shimPath of ["C:\\Program Files\\Demo\\gmail.cmd", "C:\\Demo\\gmail.bat"]) {
    const winCmdPlan = buildGmailReadonlyInvocation({
      query: "newer_than:15m from:jobs.example.test -in:trash",
      max: 5,
      executablePath: shimPath,
      platform: "win32",
      comSpec: "C:\\Windows\\System32\\cmd.exe",
    });
    assert.equal(winCmdPlan.viaCmdShim, true);
    assert.equal(winCmdPlan.command, "C:\\Windows\\System32\\cmd.exe");
    assert.deepEqual(winCmdPlan.args, [
      "/d",
      "/c",
      "call",
      shimPath,
      "readonly",
      "read",
      "--max",
      "5",
      "--",
      "newer_than:15m from:jobs.example.test -in:trash",
    ]);
  }

  // 4. POSIX -> direct execution, flags before `--`, query after `--`.
  const posixPlan = buildGmailReadonlyInvocation({
    query: "-in:spam newer_than:10m",
    max: 3,
    platform: "linux",
    pathEnv: "/usr/local/bin:/usr/bin",
    existsFn: (p) => p === "/usr/local/bin/gmail",
  });
  assert.equal(posixPlan.viaCmdShim, false);
  assert.equal(posixPlan.command, "/usr/local/bin/gmail");
  assert.deepEqual(posixPlan.args, [
    "readonly",
    "read",
    "--max",
    "3",
    "--",
    "-in:spam newer_than:10m",
  ]);

  // 5. Rejects EVERY unsafe cmd.exe metacharacter when invoking a Windows .cmd/.bat shim.
  for (const badChar of ["&", "|", "<", ">", '"', "%", "^", "!", ";", "\r", "\n"]) {
    assert.throws(
      () =>
        buildGmailReadonlyInvocation({
          query: `newer_than:15m foo${badChar}bar`,
          max: 5,
          executablePath: "C:\\Demo\\gmail.cmd",
          platform: "win32",
        }),
      /unsafe cmd\.exe metacharacters|control characters/i,
      `expected .cmd shim invocation to reject ${JSON.stringify(badChar)}`
    );
  }
  assert.throws(
    () =>
      buildGmailReadonlyInvocation({
        query: "newer_than:15m",
        max: 5,
        executablePath: "C:\\Demo&Evil\\gmail.cmd",
        platform: "win32",
      }),
    /unsafe cmd\.exe metacharacters/i
  );

  // 6. Missing executable on PATH throws ENOENT with actionable guidance.
  assert.throws(
    () =>
      buildGmailReadonlyInvocation({
        query: "newer_than:15m",
        max: 5,
        platform: "linux",
        pathEnv: "/nonexistent",
        existsFn: () => false,
      }),
    (err) => err && err.code === "ENOENT" && /--stdin/.test(err.message)
  );

  // 7. End-to-end Windows .cmd shim test in a directory containing spaces.
  if (process.platform === "win32") {
    const shimDir = fs.realpathSync(fs.mkdtempSync(path.join(REAL_TMPDIR, "rp gmail shim ")));
    t.after(() => fs.rmSync(shimDir, { recursive: true, force: true }));

    const runnerJs = path.join(shimDir, "mock-gmail.mjs");
    const shimCmd = path.join(shimDir, "gmail.cmd");
    const markerFile = path.join(shimDir, "pwned.txt");
    fs.writeFileSync(
      runnerJs,
      [
        "const args = process.argv.slice(2);",
        'if (process.env.AGY_ACCOUNT !== "test-candidate@example.test") { process.exit(11); }',
        'const expected = ["readonly", "read", "--max", "3", "--", "newer_than:15m from:jobs.example.test -in:trash"];',
        "if (JSON.stringify(args) !== JSON.stringify(expected)) {",
        "  process.stderr.write(`BAD_ARGS=${JSON.stringify(args)}\\n`);",
        "  process.exit(12);",
        "}",
        'process.stdout.write("【示例招聘】您的邮箱验证码为：619482，10分钟内有效。\\n");',
      ].join("\n"),
      "utf8"
    );
    fs.writeFileSync(
      shimCmd,
      `@echo off\r\n"${process.execPath}" "${runnerJs}" %*\r\n`,
      "utf8"
    );

    const pathKey = Object.keys(process.env).find((k) => k.toLowerCase() === "path") || "PATH";
    const envWithShim = { [pathKey]: `${shimDir};${process.env[pathKey] || ""}` };

    const okOtp = runCli(
      [
        "otp",
        "--account",
        "test-candidate@example.test",
        "--from",
        "jobs.example.test",
        "--query",
        "-in:trash",
        "--max",
        "3",
        "--json",
      ],
      { env: envWithShim }
    );
    assert.equal(okOtp.status, 0, okOtp.stderr || okOtp.stdout);
    const parsed = JSON.parse(okOtp.stdout);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.source, "gmail-readonly");
    assert.equal(parsed.account, "tes***@example.test");
    assert.equal(parsed.codes[0]?.code, "619482");

    // Unsafe cmd.exe metacharacter in --query must be rejected BEFORE invoking shim.
    const blockedOtp = runCli(
      [
        "otp",
        "--account",
        "test-candidate@example.test",
        "--query",
        `foo&echo pwned>${markerFile}`,
        "--json",
      ],
      { env: envWithShim }
    );
    assert.notEqual(blockedOtp.status, 0);
    assert.match(blockedOtp.stderr, /unsafe cmd\.exe metacharacters/i);
    assert.equal(fs.existsSync(markerFile), false, "unsafe query must never execute cmd redirection");
  }
});

// ============================================================================
// 6. Real Playwright Chromium Persistence + Extension-Loading Integration Test
// ============================================================================

test("real Playwright Chromium persists cookie & localStorage across restarts, loads extension, and sanitizes outline", { timeout: 90000 }, async (t) => {
  const pwCheck = detectPlaywrightChromiumAvailability();
  if (!pwCheck.available) {
    t.skip(`Skipping real Playwright Chromium integration test: ${pwCheck.reason}`);
    return;
  }

  const rand = crypto.randomBytes(6).toString("hex");
  const profileDir = path.join(REAL_TMPDIR, ".test-profiles", `resume-pro-test-${rand}`);
  const artifactDir = path.join(REAL_TMPDIR, `resume-pro-artifacts-${rand}`);

  const observedCookies = [];
  const observedLocalStorage = [];

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || "/", "http://127.0.0.1");

    if (reqUrl.pathname === "/ls-probe.gif") {
      observedLocalStorage.push(reqUrl.searchParams.get("ls") || "");
      res.writeHead(200, { "Content-Type": "image/gif", "Cache-Control": "no-store" });
      res.end(Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64"));
      return;
    }

    if (reqUrl.pathname === "/verify/sample-session-token") {
      const cookieHeader = String(req.headers.cookie || "");
      const hasCookie = cookieHeader.includes("rp_session=persisted_token_v1");
      observedCookies.push(hasCookie);
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Set-Cookie": "rp_session=persisted_token_v1; Path=/; Max-Age=3600; SameSite=Lax",
      });
      res.end(`<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8" /><title>SECRET_PORTAL_CANDIDATE_TITLE</title></head>
<body>
  <main class="apply-shell">
    <h1>示例校招投递表</h1>
    <p>RAW_PARAGRAPH_SENSITIVE_TEXT</p>
    <form class="candidate-form">
      <input type="text" class="demo-name candidate-13800138000 css-1a2b3c4d" value="SECRET_VALUE_MUST_NOT_LEAK" required />
      <input type="email" class="demo-email" value="leak-check@example.test" readonly />
      <select class="demo-select"><option value="a">Secret Option Text</option></select>
      <textarea class="demo-bio" disabled>RAW_TEXTAREA_SECRET_BODY</textarea>
      <div role="combobox" aria-haspopup="listbox" aria-expanded="false" class="demo-combo">RAW_COMBO_TEXT</div>
      <div role="test-candidate-secret" aria-haspopup="secret-popup" class="demo-secret-role">IGNORED</div>
    </form>
  </main>
  <script>
    const prev = window.localStorage.getItem("rp_accept_visit");
    const lsState = prev === "persisted_ls_v1" ? "persisted" : "new";
    if (!prev) window.localStorage.setItem("rp_accept_visit", "persisted_ls_v1");
    const img = new Image();
    img.src = "/ls-probe.gif?ls=" + encodeURIComponent(lsState);
    document.body.appendChild(img);
  </script>
</body>
</html>`);
      return;
    }

    if (reqUrl.pathname === "/protected") {
      res.writeHead(302, { Location: "/login?ticket=secret_login_ticket" });
      res.end();
      return;
    }

    if (reqUrl.pathname === "/login") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><html><body><h2>账号登录</h2><form><input type="text" /><button>登录</button></form></body></html>`);
      return;
    }

    if (reqUrl.pathname === "/login-gate") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><html><body><h2>请先登录</h2><form><input type="text" /><input type="password" /></form></body></html>`);
      return;
    }

    if (reqUrl.pathname === "/captcha-gate") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><html><body><div class="g-recaptcha">请完成安全验证</div></body></html>`);
      return;
    }

    res.writeHead(404);
    res.end("Not Found");
  });

  await new Promise((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const { getSessionLockPath, readSessionLock, readSitesRegistry } = await loadProfileLib();

  t.after(async () => {
    await new Promise((resolvePromise) => server.close(resolvePromise));
    fs.rmSync(getSessionLockPath(profileDir), { force: true });
    fs.rmSync(profileDir, { recursive: true, force: true });
    fs.rmSync(artifactDir, { recursive: true, force: true });
  });

  // Session 1: fresh profile, verifies extension loads, page renders, URL/title sanitized.
  const run1 = await runCliAsync([
    "verify",
    "--url",
    `${baseUrl}/verify/sample-session-token?token=secret_query_token#frag`,
    "--profile-dir",
    profileDir,
    "--record",
    "--json",
  ]);
  assert.equal(run1.status, 0, `Session 1 failed:\nSTDOUT:\n${run1.stdout}\nSTDERR:\n${run1.stderr}`);
  assert.equal(run1.stdout.includes("secret_query_token"), false, "verify JSON must strip URL query tokens");
  assert.equal(run1.stdout.includes("sample-session-token"), false, "verify JSON must mask sensitive path segments");
  assert.equal(run1.stdout.includes("SECRET_PORTAL_CANDIDATE_TITLE"), false, "verify JSON must omit raw document.title");
  const res1 = JSON.parse(run1.stdout);
  assert.equal(res1.ok, true, JSON.stringify(res1));
  assert.equal(res1.url, `${baseUrl}/verify/:param`);
  assert.equal(res1.finalUrl, `${baseUrl}/verify/:param`);
  assert.equal("title" in res1, false);
  assert.equal(res1.hasTitle, true);
  assert.equal(res1.extensionLoaded, true, JSON.stringify(res1));
  assert.equal(res1.extensionId, "diagjmploldedipjdenmecmjokckelkl");
  assert.equal(res1.loginWallDetected, false);
  assert.equal(res1.captchaDetected, false);
  assert.ok(res1.controlCount >= 4, `expected >= 4 controls, got ${res1.controlCount}`);
  assert.equal(readSessionLock(profileDir), null, "Session 1 must release session lock");

  // Session 2: same profile after full browser exit -> cookie + localStorage MUST persist!
  const screenshotPath = path.join(artifactDir, "apply.png");
  const outlinePath = path.join(artifactDir, "outline.json");
  const run2 = await runCliAsync([
    "verify",
    "--url",
    `${baseUrl}/verify/sample-session-token?token=secret_query_token`,
    "--profile-dir",
    profileDir,
    "--screenshot",
    screenshotPath,
    "--outline",
    outlinePath,
    "--record",
    "--json",
  ]);
  assert.equal(run2.status, 0, `Session 2 failed:\nSTDOUT:\n${run2.stdout}\nSTDERR:\n${run2.stderr}`);
  const res2 = JSON.parse(run2.stdout);
  assert.equal(res2.ok, true, JSON.stringify(res2));
  assert.equal(res2.extensionLoaded, true, JSON.stringify(res2));
  assert.equal(res2.extensionId, "diagjmploldedipjdenmecmjokckelkl");
  assert.equal(res2.hasTitle, true);
  assert.equal(res2.screenshotPath, path.resolve(screenshotPath));
  assert.equal(res2.outlinePath, path.resolve(outlinePath));
  assert.equal(readSessionLock(profileDir), null, "Session 2 must release session lock");

  // Confirm server observed cookie AND localStorage persistence across complete browser restart!
  assert.deepEqual(observedCookies, [false, true], "Cookie must persist across restart");
  assert.deepEqual(observedLocalStorage, ["new", "persisted"], "localStorage must persist across restart");

  // Screenshot is a real PNG file.
  assert.ok(fs.existsSync(screenshotPath), "screenshot file must exist");
  const pngHeader = fs.readFileSync(screenshotPath).subarray(0, 4);
  assert.deepEqual([...pngHeader], [0x89, 0x50, 0x4e, 0x47], "screenshot must be a valid PNG");

  // Sanitized outline omits raw URL pathname, strips PII/hash class tokens & non-allowlisted roles, and leaks ZERO values/text.
  assert.ok(fs.existsSync(outlinePath), "outline file must exist");
  const rawOutline = fs.readFileSync(outlinePath, "utf8");
  for (const forbidden of [
    "SECRET_VALUE_MUST_NOT_LEAK",
    "leak-check@example.test",
    "Secret Option Text",
    "RAW_TEXTAREA_SECRET_BODY",
    "RAW_COMBO_TEXT",
    "RAW_PARAGRAPH_SENSITIVE_TEXT",
    "示例校招投递表",
    "sample-session-token",
    "candidate-13800138000",
    "css-1a2b3c4d",
    "test-candidate-secret",
    "secret-popup",
  ]) {
    assert.equal(rawOutline.includes(forbidden), false, `outline must NOT leak sensitive/non-allowlisted data: ${forbidden}`);
  }
  const outlineJson = JSON.parse(rawOutline);
  assert.equal(outlineJson.schemaVersion, 1);
  assert.equal(outlineJson.origin, baseUrl);
  assert.equal(outlineJson.host, "127.0.0.1");
  assert.equal("pathname" in outlineJson, false, "outline must omit raw pathname");
  assert.ok(outlineJson.nodeCount > 5);
  assert.equal(outlineJson.tree?.tag, "body");
  assert.match(rawOutline, /"demo-name"/);
  assert.match(rawOutline, /"readonly":\s*true/);
  assert.match(rawOutline, /"disabled":\s*true/);
  assert.match(rawOutline, /"role":\s*"combobox"/);

  // sites.json AND starter.html recorded verification metadata cleanly on --record.
  const registry = readSitesRegistry(profileDir);
  assert.ok(
    registry.sites.some((s) => s.host === "127.0.0.1" && s.lastStatus === "verified-ok" && s.lastVerifiedAt),
    JSON.stringify(registry)
  );
  const starterHtml = fs.readFileSync(path.join(profileDir, "starter.html"), "utf8");
  assert.match(starterHtml, /127\.0\.0\.1/);
  assert.match(starterHtml, /verified-ok/);

  // Redirect-to-login, login wall & CAPTCHA detection must return non-zero exit code (1) + structured JSON.
  const redirectRun = await runCliAsync([
    "verify",
    "--url",
    `${baseUrl}/protected`,
    "--profile-dir",
    profileDir,
    "--no-extension",
    "--json",
  ]);
  assert.equal(redirectRun.status, 1, redirectRun.stderr);
  assert.equal(redirectRun.stdout.includes("secret_login_ticket"), false, "redirect finalUrl must strip query");
  const redirectJson = JSON.parse(redirectRun.stdout);
  assert.equal(redirectJson.ok, false);
  assert.equal(redirectJson.redirectedToLogin, true);
  assert.equal(redirectJson.loginWallDetected, true);
  assert.equal(redirectJson.finalUrl, `${baseUrl}/login`);

  const loginWallRun = await runCliAsync([
    "verify",
    "--url",
    `${baseUrl}/login-gate`,
    "--profile-dir",
    profileDir,
    "--no-extension",
    "--json",
  ]);
  assert.equal(loginWallRun.status, 1, loginWallRun.stderr);
  const loginWallJson = JSON.parse(loginWallRun.stdout);
  assert.equal(loginWallJson.ok, false);
  assert.equal(loginWallJson.loginWallDetected, true);

  const captchaRun = await runCliAsync([
    "verify",
    "--url",
    `${baseUrl}/captcha-gate`,
    "--profile-dir",
    profileDir,
    "--no-extension",
    "--json",
  ]);
  assert.equal(captchaRun.status, 1, captchaRun.stderr);
  const captchaJson = JSON.parse(captchaRun.stdout);
  assert.equal(captchaJson.ok, false);
  assert.equal(captchaJson.captchaDetected, true);

  // Clean deletion via reset --confirm.
  const resetRun = await runCliAsync(["reset", "--confirm", "--profile-dir", profileDir, "--json"]);
  assert.equal(resetRun.status, 0, resetRun.stderr || resetRun.stdout);
  assert.equal(JSON.parse(resetRun.stdout).deleted, true);
  assert.equal(fs.existsSync(profileDir), false, "temp profile must be removed by reset --confirm");
  assert.equal(readSessionLock(profileDir), null);
});

// 用本机的 Playwright Chromium（%LOCALAPPDATA%\ms-playwright\chromium-*\chrome-win64\chrome.exe）把 HTML 打成 PDF、截图。
// 走 DevTools 协议（Node 自带的 WebSocket），不依赖 playwright 包。
//
// 规矩（仓库上一级 AGENTS.md）：
// - 不碰 Edge（msedge.exe），只用独立的 Chromium 测试内核；
// - 临时 --user-data-dir，加 --no-first-run --no-default-browser-check；
// - 收尾只结束自己 spawn 出来的那个 PID（连同它的子进程），不按映像名杀；临时目录删掉。
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 找 Playwright 装的 Chromium：CHROMIUM_PATH 优先，否则取 ms-playwright 下版本号最大的 chromium-*。 */
export function findChromium() {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  const base = join(process.env.LOCALAPPDATA || "", "ms-playwright");
  if (!existsSync(base)) throw new Error(`没找到 ${base}：先装 Playwright 的 Chromium，或用 CHROMIUM_PATH 指定 chrome.exe。`);
  const builds = readdirSync(base).filter((name) => /^chromium-\d+$/.test(name)).sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]));
  for (const build of builds) {
    const exe = join(base, build, "chrome-win64", "chrome.exe");
    if (existsSync(exe)) return exe;
  }
  throw new Error(`${base} 下没有 chromium-*\\chrome-win64\\chrome.exe。`);
}

async function waitFor(check, { timeoutMs = 20_000, what = "条件" } = {}) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > until) throw new Error(`等 ${what} 超时`);
    await sleep(50);
  }
}

/**
 * 起一个无头 Chromium。返回 { render(html, options), close() }；close 一定要调（放在 finally 里）。
 * render 每次开一个新标签页，用完就关。
 */
export async function launchChromium({ log = () => {} } = {}) {
  const exe = findChromium();
  const profile = mkdtempSync(join(tmpdir(), "resume-files-chromium-"));
  const pages = mkdtempSync(join(tmpdir(), "resume-files-html-"));
  const child = spawn(exe, [
    "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`,
    "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-gpu", "--mute-audio",
    "--disable-background-networking", "--disable-component-update", "--disable-sync", "--hide-scrollbars", "about:blank",
  ], { stdio: "ignore", windowsHide: true });
  const started = { pid: child.pid, at: new Date().toISOString(), exe };
  log(`Chromium 启动：PID ${child.pid}（${exe}）`);
  let exited = false;
  child.once("exit", () => { exited = true; });

  let socket = null;
  const cleanup = async () => {
    try { socket?.close(); } catch { /* 已经关了 */ }
    if (!exited) {
      // 先等它自己退（Browser.close 之后），再只按自己的 PID 结束整棵进程树。
      try { await waitFor(() => exited, { timeoutMs: 5_000, what: "Chromium 退出" }); } catch {
        if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
        else child.kill("SIGKILL");
        await waitFor(() => exited, { timeoutMs: 5_000, what: "Chromium 被结束" }).catch(() => {});
      }
    }
    for (const dir of [profile, pages]) {
      for (let attempt = 0; attempt < 10 && existsSync(dir); attempt++) {
        try { rmSync(dir, { recursive: true, force: true }); } catch { await sleep(300); }
      }
    }
    log(`Chromium 已退出：PID ${started.pid}${exited ? "" : "（没确认退出）"}；临时目录${existsSync(profile) ? "没删掉：" + profile : "已删"}`);
  };

  try {
    const portFile = join(profile, "DevToolsActivePort");
    const [port, path] = (await waitFor(() => existsSync(portFile) && readFileSync(portFile, "utf8").trim().includes("\n") && readFileSync(portFile, "utf8"),
      { what: "DevToolsActivePort" })).trim().split(/\r?\n/);
    socket = new WebSocket(`ws://127.0.0.1:${port}${path}`);
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error("连不上 Chromium 的调试端口")); });
  } catch (error) {
    await cleanup();
    throw error;
  }

  let nextId = 1;
  const waiting = new Map();
  const listeners = new Set();
  socket.onmessage = (event) => {
    const message = JSON.parse(String(event.data));
    if (message.id && waiting.has(message.id)) {
      const { resolve, reject } = waiting.get(message.id);
      waiting.delete(message.id);
      if (message.error) reject(new Error(`${message.error.message}${message.error.data ? `：${message.error.data}` : ""}`));
      else resolve(message.result);
    } else if (message.method) {
      for (const listener of listeners) listener(message);
    }
  };
  // Chromium 中途退出、连接断开：还在等的命令都报错（不然 render 一直等下去，清理也跑不到）；之后再发的也直接报错。
  let disconnected = null;
  const dropAll = (why) => {
    disconnected ||= new Error(why);
    for (const { reject } of waiting.values()) reject(disconnected);
    waiting.clear();
  };
  socket.onclose = () => dropAll("Chromium 的调试连接断了");
  child.once("exit", () => dropAll("Chromium 退出了"));
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    if (disconnected) { reject(disconnected); return; }
    const id = nextId++;
    waiting.set(id, { resolve, reject });
    try { socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); } catch (error) { waiting.delete(id); reject(error); }
  });
  const once = (method, sessionId, timeoutMs = 30_000) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => { listeners.delete(listener); reject(new Error(`等 ${method} 超时`)); }, timeoutMs);
    const listener = (message) => {
      if (message.method === method && message.sessionId === sessionId) { clearTimeout(timer); listeners.delete(listener); resolve(message.params); }
    };
    listeners.add(listener);
  });

  let pageNo = 0;
  /**
   * 打开一份 HTML，按 options 出 PDF 或截图：
   *   { pdf: { ...Page.printToPDF 的参数 } } → Buffer（PDF）
   *   { screenshot: { width, height, scale, quality } } → Buffer（JPEG，整页）
   */
  async function render(html, options) {
    const file = join(pages, `page-${++pageNo}.html`);
    writeFileSync(file, html, "utf8");
    const { targetId } = await send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    try {
      await send("Page.enable", {}, sessionId);
      if (options.screenshot) {
        const { width, height, scale = 2 } = options.screenshot;
        await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: scale, mobile: false }, sessionId);
      }
      const loaded = once("Page.loadEventFired", sessionId);
      await send("Page.navigate", { url: pathToFileURL(file).href }, sessionId);
      await loaded;
      await send("Runtime.evaluate", { expression: "document.fonts.ready.then(() => true)", awaitPromise: true }, sessionId);
      if (options.pdf) {
        const { data } = await send("Page.printToPDF", { printBackground: true, preferCSSPageSize: true, ...options.pdf }, sessionId);
        return Buffer.from(data, "base64");
      }
      if (options.screenshot) {
        const { quality = 70 } = options.screenshot;
        const { data } = await send("Page.captureScreenshot", { format: "jpeg", quality, captureBeyondViewport: false }, sessionId);
        return Buffer.from(data, "base64");
      }
      throw new Error("render 要 pdf 或 screenshot");
    } finally {
      await send("Target.closeTarget", { targetId }).catch(() => {});
    }
  }

  async function close() {
    try { await send("Browser.close").catch(() => {}); } finally { await cleanup(); }
  }

  return { render, close, pid: child.pid };
}

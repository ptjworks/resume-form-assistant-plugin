// #674 插件弹窗里的「没填全时接着深度分析」开关：存的是同一份同意（deepAnalysisConsent 版本 2），
// 由后台读写，只认插件自己的页面改；弹窗不自己写存储。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..", "extension");
const source = (file) => fs.readFileSync(path.join(root, file), "utf8");
const asClassicScript = (text) => text
  .replace(/^import \{ installDesktopLink \} from "\.\/link\/worker\.mjs";$/m, "const installDesktopLink = () => {};")
  .replace(/^import \{ installFeedback \} from "\.\/link\/feedback\.mjs";$/m, "const installFeedback = () => {};")
  .replace(/^import "\.\/[\w-]+\.js";$/gm, "");

test("#674 the service worker reads the consent as on / off / ask and only extension pages change it", async () => {
  const listeners = [];
  let stored = {};
  let failing = false;
  const context = vm.createContext({ chrome: {
    action: { onClicked: { addListener() {} } },
    sidePanel: { setPanelBehavior: async () => {} },
    runtime: { id: "test", getURL: (name) => `chrome-extension://test/${name}`, getContexts: async () => [], onMessage: { addListener(fn) { listeners.push(fn); } } },
    offscreen: { createDocument: async () => {} },
    storage: { local: {
      get: async (key) => { if (failing) throw new Error("storage"); return key in stored ? { [key]: stored[key] } : {}; },
      set: async (values) => { if (failing) throw new Error("storage"); Object.assign(stored, values); }
    } }
  } });
  vm.runInContext(asClassicScript(source("background.js")), context);
  // 没有监听者认领就马上回 unhandled，不让测试一直等。
  const dispatch = (message, sender) => new Promise((resolve) => {
    for (const listener of listeners) if (listener(message, sender, resolve) === true) return;
    resolve({ unhandled: true });
  }).then((reply) => JSON.parse(JSON.stringify(reply)));
  const popup = { id: "test", url: "chrome-extension://test/popup.html" };
  const tab = { id: "test", url: "https://jobs.example.test/apply", tab: { id: 1 } };
  assert.deepEqual(await dispatch({ type: "DEEP_AUTO_STATUS" }, popup), { ok: true, state: "ask" });
  stored.deepAnalysisConsent = { version: 1 };
  assert.deepEqual(await dispatch({ type: "DEEP_AUTO_STATUS" }, popup), { ok: true, state: "ask" }, "the old click-to-send consent is not an on");
  assert.deepEqual(await dispatch({ type: "DEEP_AUTO_SET", enabled: true }, tab), { ok: false, error: "forbidden" });
  assert.equal(JSON.stringify(stored.deepAnalysisConsent), JSON.stringify({ version: 1 }));
  assert.deepEqual(await dispatch({ type: "DEEP_AUTO_SET", enabled: true }, popup), { ok: true, state: "on" });
  assert.equal(JSON.stringify(stored.deepAnalysisConsent), JSON.stringify({ version: 2, auto: true }));
  assert.deepEqual(await dispatch({ type: "DEEP_AUTO_SET", enabled: "yes" }, popup), { ok: true, state: "off" });
  assert.equal(JSON.stringify(stored.deepAnalysisConsent), JSON.stringify({ version: 2, auto: false }));
  failing = true;
  assert.deepEqual(await dispatch({ type: "DEEP_AUTO_STATUS" }, popup), { ok: false, state: "ask" });
});

test("#674 the popup switch: off until read, shows ask as off with a note, saves through the service worker", async () => {
  const { JSDOM } = require("jsdom");
  const html = source("popup.html");
  const markup = html.slice(html.indexOf('<section class="card" id="deep-auto"'), html.indexOf('<section class="card" id="migration"'));
  assert.match(markup, /<input type="checkbox" id="deep-auto-toggle" disabled>/, "off and locked until the setting is read");
  assert.match(markup, /结构和字段名/);
  assert.match(markup, /强模型/);
  const open = async (state, failSave = false) => {
    const dom = new JSDOM(html.replace(/<script src="[^"]+"><\/script>/g, ""), { runScripts: "outside-only" });
    const sent = [];
    const changed = [];
    dom.window.chrome = {
      runtime: {
        getURL: (name) => `chrome-extension://test/${name}`, getManifest: () => ({ version: "0.0.0" }),
        sendMessage: async (message) => {
          sent.push(message);
          if (message.type === "DEEP_AUTO_STATUS") return state === "unreadable" ? null : { ok: true, state };
          if (message.type === "DEEP_AUTO_SET") {
            if (failSave) return { ok: false };
            state = message.enabled === true ? "on" : "off"; return { ok: true, state };
          }
          if (message.type === "AI_SEND_VALUES_STATUS") return { ok: true, enabled: false };
          return null;
        }
      },
      storage: { local: { get: async () => ({}) }, onChanged: { addListener(listener) { changed.push(listener); } } }
    };
    dom.window.eval(source("resume-data.js"));
    dom.window.eval(source("popup.js"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    const doc = dom.window.document;
    const reread = async (next) => {
      state = next;
      changed.forEach((listener) => listener({ deepAnalysisConsent: {} }, "local"));
      await new Promise((resolve) => setTimeout(resolve, 20));
    };
    return { dom, sent, reread, toggle: doc.getElementById("deep-auto-toggle"), result: doc.getElementById("deep-auto-result") };
  };
  const ask = await open("ask");
  assert.equal(ask.toggle.checked, false);
  assert.equal(ask.toggle.disabled, false);
  assert.match(ask.result.textContent, /还没选过/);
  ask.toggle.checked = true;
  ask.toggle.dispatchEvent(new ask.dom.window.Event("change"));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(ask.sent.filter((message) => message.type === "DEEP_AUTO_SET").map((message) => message.enabled), [true]);
  assert.equal(ask.toggle.checked, true);
  assert.match(ask.result.textContent, /已打开/);
  const on = await open("on");
  assert.equal(on.toggle.checked, true);
  on.toggle.checked = false;
  on.toggle.dispatchEvent(new on.dom.window.Event("change"));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(on.toggle.checked, false);
  assert.match(on.result.textContent, /已关闭/);

  // 读不到之后又读到了：旧的「没读到」「还没选过」不留着。
  for (const next of ["on", "off"]) {
    const failed = await open("unreadable");
    assert.equal(failed.toggle.disabled, true);
    assert.match(failed.result.textContent, /没读到/);
    await failed.reread(next);
    assert.equal(failed.toggle.disabled, false);
    assert.equal(failed.toggle.checked, next === "on");
    assert.equal(failed.result.textContent, "", next);
  }
  const asked = await open("ask");
  await asked.reread("off");
  assert.equal(asked.result.textContent, "");

  // 还没选过时保存失败：「没保存上」不被重新读取盖成「还没选过」。
  const failing = await open("ask", true);
  failing.toggle.checked = true;
  failing.toggle.dispatchEvent(new failing.dom.window.Event("change"));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(failing.toggle.checked, false, "the switch shows what is stored");
  assert.match(failing.result.textContent, /没保存上/);
});

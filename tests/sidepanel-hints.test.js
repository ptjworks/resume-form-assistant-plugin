const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const vm = require("node:vm");

const flush = () => new Promise((resolve) => setImmediate(resolve));

test("打开支持的网页邮箱时展示存邮件冒头轻气泡与 Tab 提示点，点击去存这封邮件并持久化关闭", async () => {
  const dom = new JSDOM(fs.readFileSync(path.join(__dirname, "..", "extension", "sidepanel.html"), "utf8"), {
    url: "chrome-extension://own/sidepanel.html",
    runScripts: "outside-only",
  });
  const stored = {};
  const handlers = {};
  let tab = { id: 1, url: "https://mail.qq.com/cgi-bin/frame_html?sid=test" };

  dom.window.chrome = {
    storage: {
      local: {
        get: async (key) => ({ [key]: stored[key] }),
        set: async (obj) => { Object.assign(stored, obj); },
      },
    },
    tabs: {
      query: async () => [tab],
      sendMessage: async () => ({ status: "current" }),
      onActivated: { addListener: (fn) => { handlers.activate = fn; } },
      onUpdated: { addListener: (fn) => { handlers.update = fn; } },
    },
    runtime: {
      sendMessage: async () => ({ status: "ok" }),
    },
  };

  for (const file of ["webmail.js", "sidepanel-mail.js"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "extension", file), "utf8"), dom.getInternalVMContext());
  }
  await flush();

  const pop = dom.window.document.getElementById("mail-hint-pop");
  const tabMail = dom.window.document.getElementById("tab-mail");
  const mailView = dom.window.document.getElementById("mail-view");
  assert.equal(pop.hidden, false);
  assert.equal(tabMail.dataset.hintDot, "true");

  let clickedTabMail = false;
  tabMail.addEventListener("click", () => {
    clickedTabMail = true;
    mailView.hidden = false;
  });

  dom.window.document.getElementById("mail-hint-go").click();
  await flush();

  assert.equal(clickedTabMail, true);
  assert.equal(pop.hidden, true);
  assert.equal(tabMail.dataset.hintDot, undefined);
  assert.equal(stored.sidepanelMailHintDismissed, true);

  // 切到新邮箱标签页也不应再弹出。
  mailView.hidden = true;
  tab = { id: 2, url: "https://mail.163.com/js6/main.jsp" };
  handlers.activate();
  await flush();
  assert.equal(pop.hidden, true);
  dom.window.close();
});

test("填表返回 deepOffer=prominent 时显示深度补填冒头轻气泡，点知道了关闭并持久化", async () => {
  const dom = new JSDOM(fs.readFileSync(path.join(__dirname, "..", "extension", "sidepanel.html"), "utf8"), {
    url: "https://own.invalid/sidepanel.html",
    runScripts: "outside-only",
  });
  let pollFn = null;
  let statusReply = {
    ready: true,
    busy: false,
    status: "已填入 8 项，另有 2 项未填。",
    statusKind: "ok",
    deepOffer: "prominent",
    deep: { phase: "idle" },
  };

  const ctx = dom.getInternalVMContext();
  ctx.chrome = {
    runtime: {
      id: "diagjmploldedipjdenmecmjokckelkl",
      getURL: (p) => `chrome-extension://own/${p}`,
      onMessage: { addListener() {} },
      sendMessage: async (msg) => {
        if (msg.type === "DESKTOP_RESUME_READ") {
          return {
            status: "ok",
            data: {
              templates: [{ id: "t1", name: "模板", fieldCount: 1 }],
              activeTemplate: { id: "t1", name: "模板", groups: [{ name: "基本信息", fields: [{ key: "姓名", value: "测试" }] }] },
              profile: { values: {}, family: [], custom: [] },
              profileRevision: 1,
            },
          };
        }
        return { status: "ok" };
      },
    },
    storage: {
      local: {
        get: async () => ({}),
      },
      onChanged: { addListener() {} },
    },
    tabs: {
      query: async () => [{ id: 1, url: "https://jobs.example.com/apply" }],
      sendMessage: async (_id, msg) => {
        if (msg.type === "RESUME_PANEL_STATUS") return statusReply;
        if (msg.type === "RESUME_PANEL_TARGET") return { ok: true, targetAvailable: false };
        return { ok: true };
      },
      create: async () => {},
      onActivated: { addListener() {} },
      onUpdated: { addListener() {} },
    },
  };
  ctx.setInterval = (fn) => { pollFn = fn; return 1; };
  ctx.clearInterval = () => {};

  for (const file of ["profile-fields.js", "resume-data.js", "sidepanel-compose.js", "sidepanel.js"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "extension", file), "utf8"), ctx);
  }
  await flush();
  await pollFn();
  await flush();

  const deepHint = dom.window.document.getElementById("deep-guide-hint");
  assert.equal(deepHint.hidden, false);

  dom.window.document.getElementById("deep-guide-dismiss").click();
  await flush();
  assert.equal(deepHint.hidden, true);
  assert.equal(dom.window.localStorage.getItem("resume_pro_sidepanel_deep_hint_dismissed"), "1");

  // 再次轮询也不再显示。
  await pollFn();
  await flush();
  assert.equal(deepHint.hidden, true);
  dom.window.close();
});

test("键盘按 End 切到存邮件 Tab 时同步关闭存邮件提示气泡与 Tab 提示点", async () => {
  const dom = new JSDOM(fs.readFileSync(path.join(__dirname, "..", "extension", "sidepanel.html"), "utf8"), {
    url: "https://own.invalid/sidepanel.html",
    runScripts: "outside-only",
  });
  const stored = {};
  const ctx = dom.getInternalVMContext();
  ctx.chrome = {
    runtime: {
      id: "diagjmploldedipjdenmecmjokckelkl",
      getURL: (p) => `chrome-extension://own/${p}`,
      onMessage: { addListener() {} },
      sendMessage: async () => ({ status: "ok" }),
    },
    storage: {
      local: {
        get: async (key) => (typeof key === "string" ? { [key]: stored[key] } : {}),
        set: async (obj) => { Object.assign(stored, obj); },
      },
      onChanged: { addListener() {} },
    },
    tabs: {
      query: async () => [{ id: 1, url: "https://mail.qq.com/cgi-bin/frame_html?sid=kbd" }],
      sendMessage: async () => ({ ready: false }),
      create: async () => {},
      onActivated: { addListener() {} },
      onUpdated: { addListener() {} },
    },
  };
  ctx.setInterval = () => 1;
  ctx.clearInterval = () => {};

  for (const file of ["webmail.js", "profile-fields.js", "resume-data.js", "sidepanel-compose.js", "sidepanel-mail.js", "sidepanel.js"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "extension", file), "utf8"), ctx);
  }
  await flush();

  const pop = dom.window.document.getElementById("mail-hint-pop");
  const tabMail = dom.window.document.getElementById("tab-mail");
  const tabFill = dom.window.document.getElementById("tab-fill");
  assert.equal(pop.hidden, false);
  assert.equal(tabMail.dataset.hintDot, "true");

  tabFill.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true }));
  await flush();

  assert.equal(dom.window.document.getElementById("mail-view").hidden, false);
  assert.equal(pop.hidden, true);
  assert.equal(tabMail.dataset.hintDot, undefined);
  assert.equal(stored.sidepanelMailHintDismissed, true);
  dom.window.close();
});

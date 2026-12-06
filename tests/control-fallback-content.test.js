// #675（#649 第 3 批 b）：ai-worker + ai-host + content.js 控件兜底端到端集成测试。
// 验证：仅深度填写（tier=strong）触发兜底、多控件两问合并一次发、预算计数与不足时不发、
// 选了〔不可选〕元素放弃、核对没过不写、第 2 批写入前核对照旧、成功后记进配方 v1 并可回放与退回。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { JSDOM } = require("jsdom");

const helpers = require("../extension/ai-helpers.js");
const deep = require("../extension/deep-analysis.js");
const outlineApi = require("../extension/page-outline.js");
const recipes = require("../extension/page-recipe.js");
const fallback = require("../extension/control-fallback.js");
const workerSource = fs.readFileSync(path.join(__dirname, "..", "extension", "ai-worker.js"), "utf8");
const hostSource = fs.readFileSync(path.join(__dirname, "..", "extension", "ai-host.js"), "utf8");

const TEMPLATE = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const URL = "https://jobs.example.test/apply/2024001";
const store = () => ({
  templates: [{ id: TEMPLATE, name: "模板", groups: [{ name: "基本信息", fields: [
    { key: "姓名", value: "测试用户" },
    { key: "最高学历", value: "硕士" },
    { key: "民族", value: "回族" }
  ] }] }],
  activeTemplateId: TEMPLATE
});

const fullAnswer = (fields = {}) => ({
  kind: "select", family: "generic", trigger: null, input: null, popup: null, option: null,
  confirm: null, display: null, dateMethod: null, giveUp: false, ...fields
});

function createWorker(respond) {
  const sent = [];
  let seq = 0;
  const context = vm.createContext({
    importScripts() {},
    ResumeProAIHelpers: helpers,
    ResumeProProfile: require("../extension/profile-fields.js"),
    ResumeProFormAgent: require("../extension/form-agent.js"),
    ResumeProDeepAnalysis: deep,
    ResumeProControlFallback: fallback,
    AbortController, TextEncoder, performance: { now: () => 0 },
    crypto: { randomUUID: () => `call-${++seq}` }
  });
  context.self = {
    ResumeProDeepAnalysis: deep,
    ResumeProControlFallback: fallback,
    postMessage(message) {
      sent.push(message);
      if (message.kind === "desktop-complete") {
        Promise.resolve(respond(message)).then((reply) => {
          context.self.onmessage({ data: { kind: "desktop-result", callId: message.callId, reply } });
        });
      }
    }
  };
  vm.runInContext(workerSource, context);
  let msgId = 0;
  const ask = (message) => new Promise((resolve) => {
    const id = ++msgId;
    context.self.onmessage({ data: { id, message, sender: { tab: { id: 3 }, frameId: 0, documentId: "doc" } } });
    const poll = () => {
      const hit = sent.find((item) => item.id === id && item.reply);
      if (hit) resolve(hit.reply); else setImmediate(poll);
    };
    poll();
  });
  return { context, sent, ask, desktop: () => sent.filter((item) => item.kind === "desktop-complete") };
}

test("ai-worker 处理 AI_CONTROL_FALLBACK：只发局部大纲不带填写值，校验单条和批量回答，不回传模型原文，支持取消", async () => {
  assert.match(hostSource, /"AI_CONTROL_FALLBACK"/, "ai-host 转发 AI_CONTROL_FALLBACK");
  assert.match(workerSource, /importScripts\([^)]*"control-fallback\.js"/, "ai-worker 加载 control-fallback.js");

  const env = createWorker((call) => {
    assert.equal(call.purpose, "fill");
    assert.equal(call.tier, "strong");
    if (call.user.includes("[控件 c1]")) {
      return { ok: true, tier: "strong", text: JSON.stringify({
        c1: fullAnswer({ kind: "select", trigger: "e1" }),
        c2: fullAnswer({ kind: "date", trigger: "e2" })
      }) };
    }
    return { ok: true, tier: "strong", text: JSON.stringify(fullAnswer({ kind: "select", trigger: "e1" })) };
  });

  // 单控件
  const single = await env.ask({
    type: "AI_CONTROL_FALLBACK", requestId: "fb-1", step: 1,
    items: [{ id: "c1", outline: "[点开前·控件附近]\ne1 div .c12345", refs: ["e1"], forbidden: [] }]
  });
  assert.equal(single.success, true);
  assert.equal(single.answers.c1.valid, true);
  assert.equal(single.answers.c1.trigger, "e1");
  assert.equal("text" in single, false, "不回传模型原文");
  assert.equal(env.desktop()[0].system, fallback.SYSTEM_PROMPT);

  // 多控件合并
  const batch = await env.ask({
    type: "AI_CONTROL_FALLBACK", requestId: "fb-2", step: 1,
    items: [
      { id: "c1", outline: "[点开前·控件附近]\ne1 div .c11111", refs: ["e1"], forbidden: [] },
      { id: "c2", outline: "[点开前·控件附近]\ne1 div .c22222\n  e2 input[text]", refs: ["e1", "e2"], forbidden: [] }
    ]
  });
  assert.equal(batch.success, true);
  assert.equal(batch.answers.c1.trigger, "e1");
  assert.equal(batch.answers.c2.trigger, "e2");
  assert.equal(env.desktop().length, 2);

  // 取消通道复用 CANCEL_AI_FILL
  let release;
  const cancellable = createWorker(() => new Promise((resolve) => { release = resolve; }));
  const pending = cancellable.ask({
    type: "AI_CONTROL_FALLBACK", requestId: "fb-cancel", step: 1,
    items: [{ id: "c1", outline: "e1 div", refs: ["e1"], forbidden: [] }]
  });
  await new Promise((resolve) => setImmediate(resolve));
  cancellable.context.self.onmessage({ data: { id: 99, message: { type: "CANCEL_AI_FILL", requestId: "fb-cancel" }, sender: { tab: { id: 3 }, frameId: 0, documentId: "doc" } } });
  const aborted = await pending;
  assert.equal(aborted.success, false);
  assert.equal(aborted.errorCode, "cancelled");
  assert.ok(cancellable.sent.some((item) => item.kind === "desktop-cancel"));
  release?.({ ok: true, text: "{}" });
});

// 用真实 jsdom + 真实 content.js + 真实 control-adapters / custom-controls / control-fallback / page-recipe / deep-analysis 跑端到端。
function buildRuntimePage({ html, analyze, fill, fallbackReply, failStorage = false, consent = { version: 2, auto: true }, url = URL, template = store().templates[0] }) {
  const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, { url, runScripts: "outside-only", pretendToBeVisual: true });
  const w = dom.window;
  const isShown = (el) => {
    for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
      if (node.hidden || node.getAttribute("data-vis") === "0" || node.getAttribute("aria-hidden") === "true") return false;
      const style = node.getAttribute("style") || "";
      if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test(style)) return false;
    }
    return true;
  };
  w.Element.prototype.getBoundingClientRect = function () {
    return isShown(this)
      ? { x: 10, y: 10, left: 10, top: 10, width: 160, height: 32, right: 170, bottom: 42, toJSON() { return this; } }
      : { x: 0, y: 0, left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0, toJSON() { return this; } };
  };
  w.Element.prototype.getClientRects = function () { return isShown(this) ? [this.getBoundingClientRect()] : []; };
  w.TextEncoder = TextEncoder;
  w.CSSStyleSheet = class { replaceSync() {} };
  w.fetch = async () => ({ ok: true, status: 200, text: async () => "" });
  w.confirm = () => true;

  const sent = [];
  const storageData = consent === true ? { deepAnalysisConsent: { version: 2, auto: true } }
    : consent && typeof consent === "object" ? { deepAnalysisConsent: consent } : {};
  const area = {
    get: async (keys) => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter((k) => k in storageData).map((k) => [k, JSON.parse(JSON.stringify(storageData[k]))])),
    set: async (values) => { if (failStorage) throw new Error("quota"); Object.assign(storageData, JSON.parse(JSON.stringify(values))); }
  };
  const bgStore = recipes.createStore(area);
  const listeners = [];
  const desktopData = {
    templates: [{ id: TEMPLATE, name: "模板", fieldCount: 3 }],
    activeTemplate: template,
    profile: { values: {}, family: [], custom: [] },
    profileRevision: 0
  };
  w.chrome = {
    runtime: {
      id: "test-ext",
      getURL: (p) => `chrome-extension://test-ext/${p}`,
      getManifest: () => ({ version: "0.5.2" }),
      onMessage: { addListener: (fn) => listeners.push(fn) },
      sendMessage: async (message) => {
        sent.push(JSON.parse(JSON.stringify(message)));
        if (message.type === "DESKTOP_RESUME_READ") return { status: "ok", data: desktopData };
        if (message.type === "STORE_REVIEW_FILL_COMPLETED") return { due: false };
        if (message.type === "AI_SEND_VALUES_STATUS") return { ok: true, enabled: false };
        if (message.type === "ENSURE_AI_HOST" || message.type === "AI_HOST_READY") return { ready: true };
        if (message.type?.startsWith("RECIPE_")) {
          const key = recipes.pageKey(URL);
          if (message.type === "RECIPE_SAVE") {
            const replaced = Boolean(recipes.findRecipe((await bgStore.read()).store, key));
            const saved = await bgStore.save(key.host, key.path, message.recipe);
            return { ok: saved.ok, error: saved.error, replaced };
          }
          const r = message.type === "RECIPE_DELETE" ? await bgStore.remove(key.host, key.path) : await bgStore.touch(key.host, key.path);
          return { ok: r.ok };
        }
        if (message.type === "AI_ANALYZE_PAGE") return analyze(message, w.document);
        if (message.type === "AI_FILL") return fill(message, w.document);
        if (message.type === "AI_CONTROL_FALLBACK") return fallbackReply(message, w.document);
        if (message.type === "CANCEL_AI_FILL") return { cancelled: true };
        return { status: "ok" };
      }
    },
    storage: {
      local: area,
      onChanged: { addListener() {} }
    }
  };
  w.__RESUME_PRO_TEST__ = true;

  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "extension", "manifest.json"), "utf8"));
  const scripts = manifest.content_scripts[0].js.filter((file) => file !== "webmail.js");
  const ctx = dom.getInternalVMContext();
  for (const file of scripts) {
    const src = fs.readFileSync(path.join(__dirname, "..", "extension", file), "utf8");
    new vm.Script(src, { filename: file }).runInContext(ctx);
  }
  w.ResumeProHighlightTest.setTextCommitWaitMs(0);

  const panel = (message) => new Promise((resolve) => {
    listeners[0](message, { id: "test-ext" }, (reply) => resolve(reply === undefined ? undefined : JSON.parse(JSON.stringify(reply))));
  });
  const wait = (ms = 15) => new Promise((resolve) => setTimeout(resolve, ms));
  const waitUntil = async (fn, limit = 15000) => {
    const end = Date.now() + limit;
    while (Date.now() < end) {
      if (await fn()) return;
      await wait(15);
    }
    throw new Error(`timeout; deep=${JSON.stringify((await panel({ type: "RESUME_PANEL_STATUS" })).deep)}`);
  };

  return {
    dom, w, doc: w.document, sent, storageData, panel, waitUntil,
    aiCalls: (type) => sent.filter((m) => m.type === type),
    cleanup: () => w.close()
  };
}

function wireCustomPickers(doc) {
  const configs = [
    { boxId: "edu-box", trigId: "edu-trig", inId: "edu-in", items: ["本科", "硕士", "博士"], confirm: false },
    { boxId: "nation-box", trigId: "nation-trig", inId: "nation-in", items: ["汉族", "回族", "满族"], confirm: true, okText: "确定" }
  ];
  let activePopup = null;
  for (const cfg of configs) {
    const trig = doc.getElementById(cfg.trigId);
    const input = doc.getElementById(cfg.inId);
    let committed = "";
    let pending = "";
    // 模拟受控只读选择器（React/Vue）：直接改 input.value 会被组件撤回；
    // 且只有点独立的触发元素（无语义类名、纯 div 选项，像 #301 的哈希变体）才展开，现有代码认不出。
    const revert = () => { if (input.value !== committed) input.value = committed; };
    input.addEventListener("input", revert);
    input.addEventListener("change", revert);
    trig.addEventListener("click", () => {
      if (activePopup) activePopup.remove();
      const pop = doc.createElement("div");
      pop.className = `c_pop_${cfg.boxId}`;
      pop.innerHTML = `<div class="c_list_wrap">${cfg.items.map((t) => `<div class="c_opt_cell">${t}</div>`).join("")}</div>`
        + (cfg.confirm ? `<div class="c_ft"><button type="button" class="c_ok">${cfg.okText}</button></div>` : "");
      pop.querySelectorAll(".c_opt_cell").forEach((cell) => {
        cell.addEventListener("click", () => {
          pending = cell.textContent.trim();
          if (!cfg.confirm) { committed = pending; input.value = committed; pop.remove(); activePopup = null; }
        });
      });
      if (cfg.confirm) {
        pop.querySelector(".c_ok").addEventListener("click", () => {
          if (pending) { committed = pending; input.value = committed; }
          pop.remove();
          activePopup = null;
        });
      }
      doc.body.appendChild(pop);
      activePopup = pop;
    });
    input._commit = (val) => { committed = val; input.value = val; };
    input._resetCommitted = () => { committed = ""; pending = ""; input.value = ""; };
  }
  doc.addEventListener("keydown", (e) => { if (e.key === "Escape" && activePopup) { activePopup.remove(); activePopup = null; } }, true);
}

const TWO_PICKERS_HTML = `<form>
  <h2>基本信息</h2>
  <div class="row"><label for="name-in">姓名</label><input id="name-in" name="name"></div>
  <div class="row"><label for="edu-in">最高学历</label><div id="edu-box" class="c_pick_a"><input id="edu-in" name="degree" readonly placeholder="请选择"><span id="edu-trig" class="c_trig_a">▼</span></div></div>
  <div class="row"><label for="nation-in">民族</label><div id="nation-box" class="c_pick_b"><input id="nation-in" name="nation" readonly placeholder="请选择"><span id="nation-trig" class="c_trig_b">▼</span></div></div>
</form>`;

// 从大纲文字里找出包含某个片段（类名或标签）的行编号，方便模拟模型按运行时发出的真实大纲作答。
const findRef = (outline, regex) => {
  for (const line of outline.split("\n")) {
    const m = /^\s*\+?(e\d+)\s+(.*)$/.exec(line);
    if (m && regex.test(m[2])) return m[1];
  }
  return null;
};

test("深度填写多控件失败：两问各合并发一次，计数算进 6 次预算，成功后把 op 记进配方 v1 并可在普通一键填写时回放", async (t) => {
  const page = buildRuntimePage({
    html: TWO_PICKERS_HTML,
    // 第一段先验证「未开启自动接着深度分析」时的常规填写不做兜底并建立基线；第二段再开启版本 2 同意跑手动深度分析。
    consent: { version: 2, auto: false },
    analyze: (msg) => {
      const refs = msg.outline.split("\n").map((line) => /^\s*(e\d+)\s+(.*)$/.exec(line)).filter(Boolean);
      const refOf = (word) => refs.find(([, , rest]) => rest.includes(word))?.[1];
      return {
        success: true, tierUsed: "strong",
        spec: {
          pageState: "editing",
          fields: [
            { ref: refOf("姓名"), label: "姓名", group: "基本信息", control: "text" },
            { ref: refOf("最高学历"), label: "最高学历", group: "基本信息", control: "custom-select" },
            { ref: refOf("民族"), label: "民族", group: "基本信息", control: "custom-select" }
          ]
        }
      };
    },
    fill: (msg) => {
      const val = { "姓名": "测试用户", "最高学历": "硕士", "民族": "回族" };
      return {
        success: true,
        matches: msg.formFields.map((f) => ({ fieldId: f.fieldId, value: val[f.label] || "" })),
        diagnostics: { ruleMatches: 0, aiMatches: 3, calls: 1, errorCode: "none", ...(msg.tier ? { tierRequested: msg.tier, tierUsed: msg.tier } : {}) }
      };
    },
    fallbackReply: (msg) => {
      const answers = {};
      for (const item of msg.items) {
        if (msg.step === 1) {
          const trigger = findRef(item.outline, /span \.c_trig_/);
          answers[item.id] = { valid: true, ...fullAnswer({ kind: "select", trigger }) };
        } else {
          const popup = findRef(item.outline, /div \.c_list_wrap/);
          const option = findRef(item.outline, /div \.c_opt_cell/);
          const confirm = findRef(item.outline, /button \.c_ok "(?:确定|确认)"/);
          const display = findRef(item.outline, /input\[text\]/);
          answers[item.id] = { valid: true, ...fullAnswer({ kind: "select", popup, option, confirm, display }) };
        }
      }
      return { success: true, answers, tierUsed: "strong" };
    }
  });
  t.after(() => page.cleanup());
  wireCustomPickers(page.doc);
  await new Promise((r) => setTimeout(r, 30));

  // 1. 先跑普通一键填写：不触发兜底，两个自定义控件写不上，只有姓名填上（作为配方基线 filled=1）。
  const plainStart = await page.panel({ type: "RESUME_PANEL_FILL" });
  assert.equal(plainStart.ok, true);
  await page.waitUntil(async () => !(await page.panel({ type: "RESUME_PANEL_STATUS" })).busy);
  assert.equal(page.aiCalls("AI_CONTROL_FALLBACK").length, 0, "常规填写不做兜底");
  assert.equal(page.doc.getElementById("name-in").value, "测试用户");
  assert.equal(page.doc.getElementById("edu-in").value, "");
  assert.equal(page.doc.getElementById("nation-in").value, "");

  // 清空后开启版本 2 同意并启动深度分析。
  page.storageData.deepAnalysisConsent = { version: 2, auto: true };
  page.doc.getElementById("name-in").value = "";
  const deepStart = await page.panel({ type: "RESUME_PANEL_DEEP", action: "start" });
  assert.equal(deepStart.ok, true);
  await page.waitUntil(async () => !deep.ACTIVE.includes((await page.panel({ type: "RESUME_PANEL_STATUS" })).deep.phase));
  const status = await page.panel({ type: "RESUME_PANEL_STATUS" });
  assert.equal(status.deep.phase, "completed", status.deep.message);

  // 两个失败控件合并发：第一问 1 次、第二问 1 次，共 2 次兜底请求。
  const fbCalls = page.aiCalls("AI_CONTROL_FALLBACK");
  assert.equal(fbCalls.length, 2, "第一问一起发一次，第二问一起发一次");
  assert.equal(fbCalls[0].step, 1);
  assert.equal(fbCalls[0].items.length, 2);
  assert.equal(fbCalls[1].step, 2);
  assert.equal(fbCalls[1].items.length, 2);
  // 发出去的大纲不带填写值。
  assert.ok(!JSON.stringify(fbCalls).includes("测试用户"));
  // 两个控件都兜底填上，且总预算算进 6 次（1 分析 + 1 匹配 + 2 兜底 = 4/6）。
  assert.equal(page.doc.getElementById("edu-in").value, "硕士");
  assert.equal(page.doc.getElementById("nation-in").value, "回族");
  assert.deepEqual(status.deep.budget, { used: 4, limit: 6 });

  // 2. 配方已保存为 v1，且带两个控件的 op。
  const stored = page.storageData[recipes.STORAGE_KEY];
  assert.ok(stored, "recipe saved");
  assert.equal(stored.v, 1);
  const savedRecipe = stored.sites["jobs.example.test"]["/apply/*"];
  assert.ok(savedRecipe);
  const withOp = savedRecipe.fields.filter((f) => Boolean(f.op));
  assert.equal(withOp.length, 2, "两个兜底成功并核对通过的控件记进了配方");
  assert.ok(!JSON.stringify(savedRecipe).includes("测试用户"));

  // 3. 清空页面，再点普通一键填写：命中本站配方并回放 op，不再调用页面分析或控件兜底！
  await page.panel({ type: "RESUME_PANEL_DEEP", action: "dismiss" });
  for (const id of ["name-in", "edu-in", "nation-in"]) {
    const el = page.doc.getElementById(id);
    if (el._resetCommitted) el._resetCommitted();
    else el.value = "";
  }
  const fbBefore = page.aiCalls("AI_CONTROL_FALLBACK").length;
  const anBefore = page.aiCalls("AI_ANALYZE_PAGE").length;
  await page.panel({ type: "RESUME_PANEL_FILL" });
  await page.waitUntil(async () => !(await page.panel({ type: "RESUME_PANEL_STATUS" })).busy);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal((await page.panel({ type: "RESUME_PANEL_STATUS" })).deep.phase, "idle", "全部填上后不触发自动接着深度分析");
  assert.equal(page.aiCalls("AI_CONTROL_FALLBACK").length, fbBefore, "回放不发兜底请求");
  assert.equal(page.aiCalls("AI_ANALYZE_PAGE").length, anBefore, "命中配方不发页面分析");
  assert.equal(page.doc.getElementById("edu-in").value, "硕士");
  assert.equal(page.doc.getElementById("nation-in").value, "回族");
});

test("剩余次数不够 2 次时不做兜底，结果里说明，不发出兜底请求", async (t) => {
  const page = buildRuntimePage({
    html: TWO_PICKERS_HTML,
    analyze: (msg) => {
      const refs = msg.outline.split("\n").map((line) => /^\s*(e\d+)\s+(.*)$/.exec(line)).filter(Boolean);
      const refOf = (word) => refs.find(([, , rest]) => rest.includes(word))?.[1];
      return {
        success: true, tierUsed: "strong",
        spec: {
          pageState: "editing",
          fields: [
            { ref: refOf("姓名"), label: "姓名", group: "基本信息", control: "text" },
            { ref: refOf("最高学历"), label: "最高学历", group: "基本信息", control: "custom-select" }
          ]
        }
      };
    },
    fill: (msg) => ({
      success: true,
      matches: msg.formFields.map((f) => ({ fieldId: f.fieldId, value: f.label === "姓名" ? "测试用户" : "硕士" })),
      // 模拟填写阶段已经用了 4 次（加上 1 次分析 = 5 次，只剩 1 次，不够兜底的两问）。
      diagnostics: { ruleMatches: 0, aiMatches: 2, calls: 4, errorCode: "none", tierRequested: "strong", tierUsed: "strong" }
    }),
    fallbackReply: () => { throw new Error("次数不够不应发送兜底请求"); }
  });
  t.after(() => page.cleanup());
  wireCustomPickers(page.doc);
  await new Promise((r) => setTimeout(r, 30));

  const deepStart = await page.panel({ type: "RESUME_PANEL_DEEP", action: "start" });
  assert.equal(deepStart.ok, true);
  await page.waitUntil(async () => !deep.ACTIVE.includes((await page.panel({ type: "RESUME_PANEL_STATUS" })).deep.phase));
  const status = await page.panel({ type: "RESUME_PANEL_STATUS" });
  assert.equal(page.aiCalls("AI_CONTROL_FALLBACK").length, 0);
  assert.deepEqual(status.deep.budget, { used: 5, limit: 6 });
  assert.ok(status.deep.notes.some((note) => /调用上限|次数/.test(note)), JSON.stringify(status.deep.notes));
});

test("模型选了〔不可选〕元素（提交按钮/离开链接）直接放弃不点；核对没过不记进配方也不再问第二次", async (t) => {
  let submitClicked = false;
  let leaveClicked = false;
  const html = `<form>
    <h2>基本信息</h2>
    <div class="row"><label for="name-in">姓名</label><input id="name-in" name="name"></div>
    <div class="row">
      <label for="edu-in">最高学历</label>
      <div id="edu-box" class="c_pick_a"><input id="edu-in" name="degree" readonly placeholder="请选择"></div>
      <button id="sub-btn">提交申请</button>
    </div>
    <div class="row">
      <label for="nation-in">民族</label>
      <div id="nation-box" class="c_pick_b"><input id="nation-in" name="nation" readonly placeholder="请选择"><span id="nation-trig" class="c_trig_b">▼</span></div>
      <a id="leave-link" href="/other-page">离开本页</a>
    </div>
  </form>`;
  const page = buildRuntimePage({
    html,
    analyze: (msg) => {
      const refs = msg.outline.split("\n").map((line) => /^\s*(e\d+)\s+(.*)$/.exec(line)).filter(Boolean);
      const refOf = (word) => refs.find(([, , rest]) => rest.includes(word))?.[1];
      return {
        success: true, tierUsed: "strong",
        spec: {
          pageState: "editing",
          fields: [
            { ref: refOf("姓名"), label: "姓名", group: "基本信息", control: "text" },
            { ref: refOf("最高学历"), label: "最高学历", group: "基本信息", control: "custom-select" },
            { ref: refOf("民族"), label: "民族", group: "基本信息", control: "custom-select" }
          ]
        }
      };
    },
    fill: (msg) => {
      const val = { "姓名": "测试用户", "最高学历": "硕士", "民族": "回族" };
      return {
        success: true,
        matches: msg.formFields.map((f) => ({ fieldId: f.fieldId, value: val[f.label] || "" })),
        diagnostics: { ruleMatches: 0, aiMatches: 3, calls: 1, errorCode: "none", tierRequested: "strong", tierUsed: "strong" }
      };
    },
    fallbackReply: (msg) => {
      const answers = {};
      for (const item of msg.items) {
        if (msg.step === 1) {
          // 第一个控件故意选提交按钮（〔不可选〕），第二个控件正常点开但在第二问故意不更新值（核对失败）。
          const submitRef = findRef(item.outline, /button\[submit\].*〔不可选〕/);
          if (submitRef) {
            answers[item.id] = { valid: true, ...fullAnswer({ kind: "select", trigger: submitRef }) };
          } else {
            answers[item.id] = { valid: true, ...fullAnswer({ kind: "select", trigger: findRef(item.outline, /span \.c_trig_b/) }) };
          }
        } else {
          // 第二个控件在第二问指到一个点完不会改值的选项（核对失败）。
          answers[item.id] = {
            valid: true,
            ...fullAnswer({
              kind: "select",
              popup: findRef(item.outline, /div \.c_broken/),
              option: findRef(item.outline, /div \.c_opt/),
              display: findRef(item.outline, /input\[text\]/)
            })
          };
        }
      }
      return { success: true, answers, tierUsed: "strong" };
    }
  });
  t.after(() => page.cleanup());
  page.doc.getElementById("sub-btn").addEventListener("click", () => { submitClicked = true; });
  page.doc.getElementById("leave-link").addEventListener("click", () => { leaveClicked = true; });
  // 两个控件都模拟受控只读；第二个点开后弹层里的选项点了不会改 input.value（核对必败）。
  for (const id of ["edu-in", "nation-in"]) {
    const inp = page.doc.getElementById(id);
    const keepEmpty = () => { if (inp.value) inp.value = ""; };
    inp.addEventListener("input", keepEmpty);
    inp.addEventListener("change", keepEmpty);
  }
  let brokenPop = null;
  page.doc.getElementById("nation-trig").addEventListener("click", () => {
    if (brokenPop) brokenPop.remove();
    brokenPop = page.doc.createElement("div");
    brokenPop.className = "c_broken_wrap";
    brokenPop.innerHTML = `<div class="c_broken"><div class="c_opt">汉族</div><div class="c_opt">回族</div></div>`;
    page.doc.body.appendChild(brokenPop);
  });
  page.doc.addEventListener("keydown", (e) => { if (e.key === "Escape" && brokenPop) { brokenPop.remove(); brokenPop = null; } }, true);
  await new Promise((r) => setTimeout(r, 30));

  const deepStart = await page.panel({ type: "RESUME_PANEL_DEEP", action: "start" });
  assert.equal(deepStart.ok, true);
  await page.waitUntil(async () => !deep.ACTIVE.includes((await page.panel({ type: "RESUME_PANEL_STATUS" })).deep.phase));

  assert.equal(submitClicked, false, "绝不点击提交按钮");
  assert.equal(leaveClicked, false, "绝不点击离开链接");
  assert.equal(page.doc.getElementById("edu-in").value, "");
  assert.equal(page.doc.getElementById("nation-in").value, "");
  // 第一问 1 次、第二问 1 次（仅对第二个控件），不会因失败再问第二次。
  const fbCalls = page.aiCalls("AI_CONTROL_FALLBACK");
  assert.equal(fbCalls.length, 2);
  assert.equal(fbCalls[1].items.length, 1, "选中〔不可选〕的第一个控件不进第二问");
  assert.equal(brokenPop?.isConnected ?? false, false, "核对失败后收起弹层");
  // 失败的控件绝不写入配方 op。
  const stored = page.storageData[recipes.STORAGE_KEY]?.sites?.["jobs.example.test"]?.["/apply/*"];
  assert.equal(stored?.fields?.some((f) => Boolean(f.op)) || false, false);
});

test("第 2 批写入前核对拦截的项（blocked）和值问题（no_option_match）不触发控件兜底", async (t) => {
  const html = `<form>
    <h2>基本信息</h2>
    <div class="row"><label for="name-in">姓名</label><input id="name-in" name="name"></div>
    <div class="row"><label for="edu-in">最高学历</label><div id="edu-box" class="c_pick_a"><input id="edu-in" name="degree" readonly placeholder="请选择"></div></div>
    <div class="row"><label for="city-in">期望城市</label><select id="city-in" name="city"><option value="">请选择</option><option value="bj">北京</option></select></div>
  </form>`;
  const page = buildRuntimePage({
    html,
    analyze: (msg) => {
      const refs = msg.outline.split("\n").map((line) => /^\s*(e\d+)\s+(.*)$/.exec(line)).filter(Boolean);
      const refOf = (word) => refs.find(([, , rest]) => rest.includes(word))?.[1];
      return {
        success: true, tierUsed: "strong",
        spec: {
          pageState: "editing",
          fields: [
            { ref: refOf("姓名"), label: "姓名", group: "基本信息", control: "text" },
            { ref: refOf("最高学历"), label: "最高学历", group: "基本信息", control: "custom-select" },
            { ref: refOf("期望城市"), label: "期望城市", group: "基本信息", control: "native-select" }
          ]
        }
      };
    },
    fill: (msg) => ({
      success: true,
      matches: msg.formFields.map((f) => {
        if (f.label === "姓名") return { fieldId: f.fieldId, value: "测试用户" };
        // 模拟第 2 批写入前核对拦截
        if (f.label === "最高学历") return { fieldId: f.fieldId, value: "硕士", blocked: "value_shape_mismatch" };
        // 值问题（no_option_match）
        return { fieldId: f.fieldId, value: "火星" };
      }),
      diagnostics: { ruleMatches: 0, aiMatches: 3, calls: 1, errorCode: "none", tierRequested: "strong", tierUsed: "strong" }
    }),
    fallbackReply: () => { throw new Error("拦截项和值问题不应触发控件兜底"); }
  });
  t.after(() => page.cleanup());
  await new Promise((r) => setTimeout(r, 30));

  const deepStart = await page.panel({ type: "RESUME_PANEL_DEEP", action: "start" });
  assert.equal(deepStart.ok, true);
  await page.waitUntil(async () => !deep.ACTIVE.includes((await page.panel({ type: "RESUME_PANEL_STATUS" })).deep.phase));
  const status = await page.panel({ type: "RESUME_PANEL_STATUS" });
  assert.equal(status.deep.phase, "completed", status.deep.message);
  assert.equal(page.aiCalls("AI_ANALYZE_PAGE").length, 1);
  assert.equal(page.aiCalls("AI_FILL").length, 1);
  assert.equal(page.doc.getElementById("name-in").value, "测试用户");
  assert.equal(page.aiCalls("AI_CONTROL_FALLBACK").length, 0);
  assert.equal(page.doc.getElementById("edu-in").value, "");
  assert.equal(page.doc.getElementById("city-in").value, "");
});

test("#677 评审 5：超过 12 个失败控件被裁掉时记录放弃原因并在状态和诊断里可见", async (t) => {
  const rows = Array.from({ length: 13 }, (_, i) => `<div class="row"><label for="p${i}">自定义项${i + 1}</label><div id="b${i}" class="c_pick"><input id="p${i}" name="f${i}" readonly placeholder="请选择"><span id="t${i}" class="c_trig">▼</span></div></div>`).join("\n");
  const html = `<form><h2>基本信息</h2>${rows}</form>`;
  const page = buildRuntimePage({
    html,
    analyze: (msg) => {
      const fields = [];
      for (const line of msg.outline.split("\n")) {
        const m = /^\s*(e\d+)\s+.*←\s*(自定义项\d+)$/.exec(line);
        if (m) fields.push({ ref: m[1], label: m[2], group: "基本信息", control: "custom-select" });
      }
      return { success: true, tierUsed: "strong", spec: { pageState: "editing", fields } };
    },
    fill: (msg) => ({
      success: true,
      matches: msg.formFields.map((f) => ({ fieldId: f.fieldId, value: "硕士" })),
      diagnostics: { ruleMatches: 0, aiMatches: msg.formFields.length, calls: 1, errorCode: "none", tierRequested: "strong", tierUsed: "strong" }
    }),
    fallbackReply: (msg) => {
      const answers = {};
      for (const item of msg.items) answers[item.id] = { valid: true, ...fullAnswer({ kind: "unknown", giveUp: true }) };
      return { success: true, answers, tierUsed: "strong" };
    }
  });
  t.after(() => page.cleanup());
  for (let i = 0; i < 13; i += 1) {
    const inp = page.doc.getElementById(`p${i}`);
    const keepEmpty = () => { if (inp.value) inp.value = ""; };
    inp.addEventListener("input", keepEmpty);
    inp.addEventListener("change", keepEmpty);
  }
  await new Promise((r) => setTimeout(r, 30));

  // 用 handleAiFillClick 直接跑以加速（不触发 13*2s 通用控件等待，用 unsupported_control 直接进兜底）。
  const deepFields = Array.from({ length: 13 }, (_, i) => ({
    fieldId: `deep-e${i + 1}`, controlKind: "custom-select", label: `自定义项${i + 1}`, group: "基本信息"
  }));
  const fieldMap = new Map();
  for (let i = 0; i < 13; i += 1) {
    const el = page.doc.getElementById(`p${i}`);
    fieldMap.set(`deep-e${i + 1}`, {
      kind: "element", element: el, root: page.doc.getElementById(`b${i}`), controlKind: "unsupported-custom", deepRef: `e${i + 1}`
    });
  }
  const btn = page.doc.createElement("button");
  const result = await page.w.ResumeProHighlightTest.handleAiFillClick(
    { currentTarget: btn }, null,
    { tier: "strong", maxCalls: 5, fields: deepFields, fieldMap, stopped: () => false, report: { analysisCalls: 1 } }
  );
  const fbCalls = page.aiCalls("AI_CONTROL_FALLBACK");
  assert.equal(fbCalls.length, 1);
  assert.equal(fbCalls[0].items.length, 12, "只发前 12 个");
  assert.equal(result.fallbackDropped, 1, "明确记录裁掉 1 个");
  assert.match(result.fallbackNote, /数量过多|太多/, "结果说明里能看到原因");
  const status = await page.panel({ type: "RESUME_PANEL_STATUS" });
  assert.match(status.diagnostics, /数量过多|太多/, "诊断里也能看到放弃原因");
});

test("#677 评审 7：保存配方 op 前再核一次，事后被页面改回的控件绝不把 op 存进配方", async (t) => {
  const html = `<form>
    <h2>基本信息</h2>
    <div class="row"><label for="name-in">姓名</label><input id="name-in" name="name"></div>
    <div class="row"><label for="edu-in">最高学历</label><div id="edu-box" class="c_pick_a"><input id="edu-in" name="degree" readonly placeholder="请选择"><span id="edu-trig" class="c_trig_a">▼</span></div></div>
    <div class="row"><label for="nation-in">民族</label><div id="nation-box" class="c_pick_b"><input id="nation-in" name="nation" readonly placeholder="请选择"><span id="nation-trig" class="c_trig_b">▼</span></div></div>
  </form>`;
  const page = buildRuntimePage({
    html,
    consent: { version: 2, auto: false },
    analyze: (msg) => {
      const refs = msg.outline.split("\n").map((line) => /^\s*(e\d+)\s+(.*)$/.exec(line)).filter(Boolean);
      const refOf = (word) => refs.find(([, , rest]) => rest.includes(word))?.[1];
      return {
        success: true, tierUsed: "strong",
        spec: {
          pageState: "editing",
          fields: [
            { ref: refOf("姓名"), label: "姓名", group: "基本信息", control: "text" },
            { ref: refOf("最高学历"), label: "最高学历", group: "基本信息", control: "custom-select" },
            { ref: refOf("民族"), label: "民族", group: "基本信息", control: "custom-select" }
          ]
        }
      };
    },
    fill: (msg) => {
      const val = { "姓名": "测试用户", "最高学历": "硕士", "民族": "回族" };
      return {
        success: true,
        matches: msg.formFields.map((f) => ({ fieldId: f.fieldId, value: val[f.label] || "" })),
        diagnostics: { ruleMatches: 0, aiMatches: 3, calls: 1, errorCode: "none", tierRequested: "strong", tierUsed: "strong" }
      };
    },
    fallbackReply: (msg) => {
      const answers = {};
      for (const item of msg.items) {
        if (msg.step === 1) {
          answers[item.id] = { valid: true, ...fullAnswer({ kind: "select", trigger: findRef(item.outline, /(?:span|div) \.c_trig_/) }) };
        } else {
          answers[item.id] = {
            valid: true,
            ...fullAnswer({
              kind: "select",
              popup: findRef(item.outline, /div \.c_list_wrap/),
              option: findRef(item.outline, /div \.c_opt_cell/),
              confirm: findRef(item.outline, /button \.c_ok "(?:确定|确认)"/),
              display: findRef(item.outline, /input\[text\]/)
            })
          };
        }
      }
      return { success: true, answers, tierUsed: "strong" };
    }
  });
  t.after(() => page.cleanup());
  wireCustomPickers(page.doc);
  // 模拟第二个控件点开时把第一个控件（edu-in）的值悄悄回滚为空：填完当时通过、保存配方前复核会发现被改回。
  page.doc.getElementById("nation-trig").addEventListener("click", () => {
    const edu = page.doc.getElementById("edu-in");
    if (edu.value) edu._resetCommitted();
  });
  await new Promise((r) => setTimeout(r, 30));

  // 先跑普通填写建立基线（filled=1）。
  await page.panel({ type: "RESUME_PANEL_FILL" });
  await page.waitUntil(async () => !(await page.panel({ type: "RESUME_PANEL_STATUS" })).busy);
  page.storageData.deepAnalysisConsent = { version: 2, auto: true };
  page.doc.getElementById("name-in").value = "";

  const deepStart = await page.panel({ type: "RESUME_PANEL_DEEP", action: "start" });
  assert.equal(deepStart.ok, true);
  await page.waitUntil(async () => !deep.ACTIVE.includes((await page.panel({ type: "RESUME_PANEL_STATUS" })).deep.phase));
  assert.equal(page.doc.getElementById("edu-in").value, "");
  assert.equal(page.doc.getElementById("nation-in").value, "回族");
  const savedRecipe = page.storageData[recipes.STORAGE_KEY]?.sites?.["jobs.example.test"]?.["/apply/*"];
  assert.ok(savedRecipe, "民族填上使总数高于基线，配方已保存");
  const eduField = savedRecipe.fields.find((f) => f.label === "最高学历");
  const nationField = savedRecipe.fields.find((f) => f.label === "民族");
  assert.equal(Boolean(eduField?.op), false, "事后被改回的最高学历绝不保存 op");
  assert.equal(Boolean(nationField?.op), true, "复核仍通过的民族正常保存 op");
});

test("#677 CodeRabbit 1：兜底探测前和写入前复查 recordFailure，依赖的公司记录变了就不写", async (t) => {
  const html = `<form>
    <section class="work-row" id="work-1">
      <div class="row"><label for="comp-in">公司名称</label><input id="comp-in" name="company" value="星辰科技"></div>
      <div class="row"><label for="title-in">职位名称</label><div id="title-box" class="c_pick"><input id="title-in" name="title" readonly placeholder="请选择"><span id="title-trig" class="c_trig">▼</span></div></div>
    </section>
  </form>`;
  let fallbackStep = 0;
  let trigClicked = false;
  let page;
  page = buildRuntimePage({
    html,
    fill: () => ({
      success: true,
      matches: [{ fieldId: "deep-title", value: "后端工程师", workTitleCompany: { fieldId: "deep-comp", value: "星辰科技" } }],
      diagnostics: { ruleMatches: 0, aiMatches: 1, calls: 1, errorCode: "none", tierRequested: "strong", tierUsed: "strong" }
    }),
    fallbackReply: (msg) => {
      fallbackStep = msg.step;
      // 第一问返回前，公司字段被页面改成另一家公司；兜底探测前必须发现 recordFailure 并放弃，不点开也不写入！
      if (msg.step === 1) page.doc.getElementById("comp-in").value = "另一家公司";
      const answers = {};
      for (const item of msg.items) {
        answers[item.id] = { valid: true, ...fullAnswer({ kind: "select", trigger: findRef(item.outline, /span \.c_trig/) }) };
      }
      return { success: true, answers, tierUsed: "strong" };
    }
  });
  t.after(() => page.cleanup());
  const row = page.doc.getElementById("work-1");
  const compEl = page.doc.getElementById("comp-in");
  const titleEl = page.doc.getElementById("title-in");
  const trig = page.doc.getElementById("title-trig");
  trig.addEventListener("click", () => { trigClicked = true; });
  await new Promise((r) => setTimeout(r, 30));

  const compItem = compEl.closest(".row");
  const titleItem = titleEl.closest(".row");
  const titleBox = page.doc.getElementById("title-box");
  const deepFields = [
    { fieldId: "deep-comp", controlKind: "text", label: "公司名称", group: "工作经历 1" },
    { fieldId: "deep-title", controlKind: "custom-select", label: "职位名称", group: "工作经历 1" }
  ];
  const fieldMap = new Map([
    ["deep-comp", {
      kind: "element", element: compEl, root: compEl, controlKind: "text",
      binding: { root: compEl, item: compItem, elements: [compEl], label: "公司名称", controlKind: "text", workTitleRow: row, workTitleRole: "company", section: "工作经历 1" }
    }],
    ["deep-title", {
      kind: "element", element: titleEl, root: titleBox, controlKind: "unsupported-custom", deepRef: "e2",
      binding: { root: titleBox, item: titleItem, elements: [titleEl], label: "职位名称", controlKind: "custom-select", workTitleRow: row, section: "工作经历 1" }
    }]
  ]);
  const btn = page.doc.createElement("button");
  const result = await page.w.ResumeProHighlightTest.handleAiFillClick(
    { currentTarget: btn }, null,
    { tier: "strong", maxCalls: 5, fields: deepFields, fieldMap, stopped: () => false, report: { analysisCalls: 1 } }
  );
  assert.equal(fallbackStep, 1);
  assert.equal(trigClicked, false, "公司记录变化后，探测前必须拦住，不能点开触发器");
  assert.equal(titleEl.value, "");
  assert.equal(result.filledCount, 0);
  assert.equal(page.aiCalls("AI_CONTROL_FALLBACK").length, 1, "被 recordFailure 拦住后不再发第二问");

  // 子场景 B：探测通过后、第二问返回前公司字段才变化 -> 最终写入前必须拦住并收起已点开的弹层，绝不点选项写入。
  let optClicked = false;
  let popB = null;
  let pageB;
  pageB = buildRuntimePage({
    html,
    fill: () => ({
      success: true,
      matches: [{ fieldId: "deep-title", value: "后端工程师", workTitleCompany: { fieldId: "deep-comp", value: "星辰科技" } }],
      diagnostics: { ruleMatches: 0, aiMatches: 1, calls: 1, errorCode: "none", tierRequested: "strong", tierUsed: "strong" }
    }),
    fallbackReply: (msg) => {
      if (msg.step === 2) pageB.doc.getElementById("comp-in").value = "另一家公司";
      const answers = {};
      for (const item of msg.items) {
        answers[item.id] = msg.step === 1
          ? { valid: true, ...fullAnswer({ kind: "select", trigger: findRef(item.outline, /span \.c_trig/) }) }
          : { valid: true, ...fullAnswer({ kind: "select", popup: findRef(item.outline, /ul \.c_tlist/), option: findRef(item.outline, /li \.c_topt/), display: findRef(item.outline, /input\[text\]/) }) };
      }
      return { success: true, answers, tierUsed: "strong" };
    }
  });
  t.after(() => pageB.cleanup());
  const rowB = pageB.doc.getElementById("work-1");
  const compB = pageB.doc.getElementById("comp-in");
  const titleB = pageB.doc.getElementById("title-in");
  const titleBoxB = pageB.doc.getElementById("title-box");
  pageB.doc.getElementById("title-trig").addEventListener("click", () => {
    if (popB) popB.remove();
    popB = pageB.doc.createElement("ul");
    popB.className = "c_tlist";
    popB.innerHTML = `<li class="c_topt">后端工程师</li>`;
    popB.firstChild.addEventListener("click", () => { optClicked = true; titleB.value = "后端工程师"; popB.remove(); });
    pageB.doc.body.appendChild(popB);
  });
  pageB.doc.addEventListener("keydown", (e) => { if (e.key === "Escape" && popB) { popB.remove(); popB = null; } }, true);
  await new Promise((r) => setTimeout(r, 30));
  const fieldMapB = new Map([
    ["deep-comp", {
      kind: "element", element: compB, root: compB, controlKind: "text",
      binding: { root: compB, item: compB.closest(".row"), elements: [compB], label: "公司名称", controlKind: "text", workTitleRow: rowB, workTitleRole: "company", section: "工作经历 1" }
    }],
    ["deep-title", {
      kind: "element", element: titleB, root: titleBoxB, controlKind: "unsupported-custom", deepRef: "e2",
      binding: { root: titleBoxB, item: titleB.closest(".row"), elements: [titleB], label: "职位名称", controlKind: "custom-select", workTitleRow: rowB, section: "工作经历 1" }
    }]
  ]);
  const resB = await pageB.w.ResumeProHighlightTest.handleAiFillClick(
    { currentTarget: pageB.doc.createElement("button") }, null,
    { tier: "strong", maxCalls: 5, fields: deepFields, fieldMap: fieldMapB, stopped: () => false, report: { analysisCalls: 1 } }
  );
  assert.equal(optClicked, false, "最终写入前公司变了，绝不点击选项");
  assert.equal(titleB.value, "");
  assert.equal(popB?.isConnected ?? false, false, "拦住后应把已打开的弹层收起");
  assert.equal(resB.filledCount, 0);
});

test("#677 CodeRabbit 2：兜底写入后页面仍标 aria-invalid 时不算填上、不记进配方 op", async (t) => {
  const page = buildRuntimePage({
    html: TWO_PICKERS_HTML,
    consent: { version: 2, auto: false },
    analyze: (msg) => {
      const refs = msg.outline.split("\n").map((line) => /^\s*(e\d+)\s+(.*)$/.exec(line)).filter(Boolean);
      const refOf = (word) => refs.find(([, , rest]) => rest.includes(word))?.[1];
      return {
        success: true, tierUsed: "strong",
        spec: {
          pageState: "editing",
          fields: [
            { ref: refOf("姓名"), label: "姓名", group: "基本信息", control: "text" },
            { ref: refOf("最高学历"), label: "最高学历", group: "基本信息", control: "custom-select" },
            { ref: refOf("民族"), label: "民族", group: "基本信息", control: "custom-select" }
          ]
        }
      };
    },
    fill: (msg) => {
      const val = { "姓名": "测试用户", "最高学历": "硕士", "民族": "回族" };
      return {
        success: true,
        matches: msg.formFields.map((f) => ({ fieldId: f.fieldId, value: val[f.label] || "" })),
        diagnostics: { ruleMatches: 0, aiMatches: 3, calls: 1, errorCode: "none", tierRequested: "strong", tierUsed: "strong" }
      };
    },
    fallbackReply: (msg) => {
      const answers = {};
      for (const item of msg.items) {
        if (msg.step === 1) {
          answers[item.id] = { valid: true, ...fullAnswer({ kind: "select", trigger: findRef(item.outline, /(?:span|div) \.c_trig_/) }) };
        } else {
          answers[item.id] = {
            valid: true,
            ...fullAnswer({
              kind: "select",
              popup: findRef(item.outline, /div \.c_list_wrap/),
              option: findRef(item.outline, /div \.c_opt_cell/),
              confirm: findRef(item.outline, /button \.c_ok "(?:确定|确认)"/),
              display: findRef(item.outline, /input\[text\]/)
            })
          };
        }
      }
      return { success: true, answers, tierUsed: "strong" };
    }
  });
  t.after(() => page.cleanup());
  wireCustomPickers(page.doc);
  // 最高学历一直带 aria-invalid="true"（页面校验不通过），民族正常通过。
  page.doc.getElementById("edu-in").setAttribute("aria-invalid", "true");
  await new Promise((r) => setTimeout(r, 30));

  await page.panel({ type: "RESUME_PANEL_FILL" });
  await page.waitUntil(async () => !(await page.panel({ type: "RESUME_PANEL_STATUS" })).busy);
  page.storageData.deepAnalysisConsent = { version: 2, auto: true };
  page.doc.getElementById("name-in").value = "";

  const deepStart = await page.panel({ type: "RESUME_PANEL_DEEP", action: "start" });
  assert.equal(deepStart.ok, true);
  await page.waitUntil(async () => !deep.ACTIVE.includes((await page.panel({ type: "RESUME_PANEL_STATUS" })).deep.phase));
  const savedRecipe = page.storageData[recipes.STORAGE_KEY]?.sites?.["jobs.example.test"]?.["/apply/*"];
  assert.ok(savedRecipe);
  const eduField = savedRecipe.fields.find((f) => f.label === "最高学历");
  const nationField = savedRecipe.fields.find((f) => f.label === "民族");
  assert.equal(Boolean(eduField?.op), false, "页面仍标 aria-invalid 的最高学历不记配方 op");
  assert.equal(Boolean(nationField?.op), true, "校验通过的民族正常记配方 op");
});

test("#677 A3/B6：兜底写入成功后控件节点被替换，填写结果照旧但配方里不记该 op", async (t) => {
  const page = buildRuntimePage({
    html: TWO_PICKERS_HTML,
    consent: { version: 2, auto: false },
    analyze: (msg) => {
      const refs = msg.outline.split("\n").map((line) => /^\s*(e\d+)\s+(.*)$/.exec(line)).filter(Boolean);
      const refOf = (word) => refs.find(([, , rest]) => rest.includes(word))?.[1];
      return {
        success: true, tierUsed: "strong",
        spec: {
          pageState: "editing",
          fields: [
            { ref: refOf("姓名"), label: "姓名", group: "基本信息", control: "text" },
            { ref: refOf("最高学历"), label: "最高学历", group: "基本信息", control: "custom-select" },
            { ref: refOf("民族"), label: "民族", group: "基本信息", control: "custom-select" }
          ]
        }
      };
    },
    fill: (msg) => {
      const val = { "姓名": "测试用户", "最高学历": "硕士", "民族": "回族" };
      return {
        success: true,
        matches: msg.formFields.map((f) => ({ fieldId: f.fieldId, value: val[f.label] || "" })),
        diagnostics: { ruleMatches: 0, aiMatches: 3, calls: 1, errorCode: "none", tierRequested: "strong", tierUsed: "strong" }
      };
    },
    fallbackReply: (msg) => {
      const answers = {};
      for (const item of msg.items) {
        if (msg.step === 1) {
          answers[item.id] = { valid: true, ...fullAnswer({ kind: "select", trigger: findRef(item.outline, /(?:span|div) \.c_trig_/) }) };
        } else {
          answers[item.id] = {
            valid: true,
            ...fullAnswer({
              kind: "select",
              popup: findRef(item.outline, /div \.c_list_wrap/),
              option: findRef(item.outline, /div \.c_opt_cell/),
              confirm: findRef(item.outline, /button \.c_ok "(?:确定|确认)"/),
              display: findRef(item.outline, /input\[text\]/)
            })
          };
        }
      }
      return { success: true, answers, tierUsed: "strong" };
    }
  });
  t.after(() => page.cleanup());
  wireCustomPickers(page.doc);
  // 模拟兜底写入并复核通过（filled=3）后、产出 fallbackOps 保存配方前，页面把 edu-in 替换成同值的新节点：
  // 填写结果照旧（filledCount 仍为 3），但该控件绑定已不是原来的节点，绝不能跳过 check() 把 op 收进配方。
  let replaced = false;
  const origGetManifest = page.w.chrome.runtime.getManifest;
  page.w.chrome.runtime.getManifest = () => {
    const oldEdu = page.doc.getElementById("edu-in");
    if (!replaced && oldEdu && oldEdu.value === "硕士") {
      replaced = true;
      const freshEdu = page.doc.createElement("input");
      freshEdu.id = "edu-in";
      freshEdu.name = "degree";
      freshEdu.readOnly = true;
      freshEdu.placeholder = "请选择";
      freshEdu.value = "硕士";
      oldEdu.replaceWith(freshEdu);
    }
    return origGetManifest();
  };
  await new Promise((r) => setTimeout(r, 30));

  // 先跑普通填写建立基线（filled=1）。
  await page.panel({ type: "RESUME_PANEL_FILL" });
  await page.waitUntil(async () => !(await page.panel({ type: "RESUME_PANEL_STATUS" })).busy);
  page.storageData.deepAnalysisConsent = { version: 2, auto: true };
  page.doc.getElementById("name-in").value = "";

  const deepStart = await page.panel({ type: "RESUME_PANEL_DEEP", action: "start" });
  assert.equal(deepStart.ok, true);
  await page.waitUntil(async () => !deep.ACTIVE.includes((await page.panel({ type: "RESUME_PANEL_STATUS" })).deep.phase));
  const status = await page.panel({ type: "RESUME_PANEL_STATUS" });
  assert.equal(status.deep.phase, "completed", status.deep.message);
  assert.equal(replaced, true, "确认测试已触发控件替换");
  assert.match(status.diagnostics, /成功填写：3/, "填写结果照旧记 3 项");
  assert.equal(page.doc.getElementById("edu-in").value, "硕士", "填写结果照旧保留");
  assert.equal(page.doc.getElementById("nation-in").value, "回族");
  const savedRecipe = page.storageData[recipes.STORAGE_KEY]?.sites?.["jobs.example.test"]?.["/apply/*"];
  assert.ok(savedRecipe, "配方已保存");
  const eduField = savedRecipe.fields.find((f) => f.label === "最高学历");
  const nationField = savedRecipe.fields.find((f) => f.label === "民族");
  assert.equal(Boolean(eduField?.op), false, "绑定已变化的最高学历不把 op 收进配方");
  assert.equal(Boolean(nationField?.op), true, "绑定未变且复核通过的民族正常收进配方");
});

test("#677 B5：ai-worker 传 new Set(...) 给 applyForbidden，模型选了〔不可选〕元素即判放弃并带 forbiddenPick", async () => {
  // 直接核对 applyForbidden 接受 Set
  const direct = fallback.applyForbidden({ valid: true, ...fullAnswer({ kind: "select", trigger: "e2" }) }, new Set(["e2"]));
  assert.equal(direct.giveUp, true);
  assert.equal(direct.forbiddenPick, "trigger");
  assert.equal(direct.trigger, null);

  // 走 ai-worker 真实路径（ai-worker.js 内部构造 new Set(item.forbidden) 传给 applyForbidden）
  const env = createWorker(() => ({
    ok: true, tier: "strong",
    text: JSON.stringify({
      c1: fullAnswer({ kind: "select", trigger: "e2" }),
      c2: fullAnswer({ kind: "select", trigger: "e1" })
    })
  }));
  const reply = await env.ask({
    type: "AI_CONTROL_FALLBACK", requestId: "fb-b5", step: 1,
    items: [
      { id: "c1", outline: "[点开前·控件附近]\ne1 div\n  e2 button[submit] \"提交\" 〔不可选〕", refs: ["e1", "e2"], forbidden: ["e2"] },
      { id: "c2", outline: "[点开前·控件附近]\ne1 div\n  e3 a(跨页) \"离开\" 〔不可选〕", refs: ["e1", "e3"], forbidden: ["e3"] }
    ]
  });
  assert.equal(reply.success, true);
  assert.equal(reply.answers.c1.valid, true);
  assert.equal(reply.answers.c1.giveUp, true, "选了〔不可选〕的 c1 判放弃");
  assert.equal(reply.answers.c1.forbiddenPick, "trigger", "带 forbiddenPick");
  assert.equal(reply.answers.c1.trigger, null, "禁止字段被清空");
  assert.equal(reply.answers.c2.valid, true);
  assert.equal(reply.answers.c2.giveUp, false, "合法项 c2 不受影响");
  assert.equal(reply.answers.c2.trigger, "e1");
});

test("#677 C6：两个控件同时进第二问，都能写入、核对通过且不抛异常", async (t) => {
  const page = buildRuntimePage({
    html: TWO_PICKERS_HTML,
    fill: (msg) => {
      const val = { "最高学历": "硕士", "民族": "回族" };
      return {
        success: true,
        matches: msg.formFields.map((f) => ({ fieldId: f.fieldId, value: val[f.label] || "" })),
        diagnostics: { ruleMatches: 0, aiMatches: 2, calls: 1, errorCode: "none", tierRequested: "strong", tierUsed: "strong" }
      };
    },
    fallbackReply: (msg) => {
      const answers = {};
      for (const item of msg.items) {
        if (msg.step === 1) {
          answers[item.id] = { valid: true, ...fullAnswer({ kind: "select", trigger: findRef(item.outline, /(?:span|div) \.c_trig_/) }) };
        } else {
          answers[item.id] = {
            valid: true,
            ...fullAnswer({
              kind: "select",
              popup: findRef(item.outline, /div \.c_list_wrap/),
              option: findRef(item.outline, /div \.c_opt_cell/),
              confirm: findRef(item.outline, /button \.c_ok "(?:确定|确认)"/),
              display: findRef(item.outline, /input\[text\]/)
            })
          };
        }
      }
      return { success: true, answers, tierUsed: "strong" };
    }
  });
  t.after(() => page.cleanup());
  wireCustomPickers(page.doc);
  await new Promise((r) => setTimeout(r, 30));

  const eduEl = page.doc.getElementById("edu-in");
  const nationEl = page.doc.getElementById("nation-in");
  const deepFields = [
    { fieldId: "deep-edu", controlKind: "custom-select", label: "最高学历", group: "基本信息" },
    { fieldId: "deep-nation", controlKind: "custom-select", label: "民族", group: "基本信息" }
  ];
  const fieldMap = new Map([
    ["deep-edu", { kind: "element", element: eduEl, root: page.doc.getElementById("edu-box"), controlKind: "unsupported-custom", deepRef: "e1" }],
    ["deep-nation", { kind: "element", element: nationEl, root: page.doc.getElementById("nation-box"), controlKind: "unsupported-custom", deepRef: "e2" }]
  ]);
  const result = await page.w.ResumeProHighlightTest.handleAiFillClick(
    { currentTarget: page.doc.createElement("button") }, null,
    { tier: "strong", maxCalls: 5, fields: deepFields, fieldMap, stopped: () => false, report: { analysisCalls: 1 } }
  );
  const fbCalls = page.aiCalls("AI_CONTROL_FALLBACK");
  assert.equal(fbCalls.length, 2);
  assert.equal(fbCalls[1].step, 2);
  assert.equal(fbCalls[1].items.length, 2, "两个控件同时进第二问");
  assert.equal(result.outcome, "success", JSON.stringify(result));
  assert.equal(result.filledCount, 2);
  assert.equal(result.error, "");
  assert.equal(eduEl.value, "硕士");
  assert.equal(nationEl.value, "回族");
  assert.equal(result.fallbackOps?.length, 2, "两个控件都核对通过并产出 op");
});

test("#674 + #675：一键填写没填全时自动接着深度分析，只对空着的失败控件做兜底并保存带 op 的配方", async (t) => {
  const page = buildRuntimePage({
    html: TWO_PICKERS_HTML,
    analyze: (msg) => {
      const refs = msg.outline.split("\n").map((line) => /^\s*(e\d+)\s+(.*)$/.exec(line)).filter(Boolean);
      const refOf = (word) => refs.find(([, , rest]) => rest.includes(word))?.[1];
      return {
        success: true, tierUsed: "strong",
        spec: {
          pageState: "editing",
          fields: [
            { ref: refOf("姓名"), label: "姓名", group: "基本信息", control: "text" },
            { ref: refOf("最高学历"), label: "最高学历", group: "基本信息", control: "custom-select" },
            { ref: refOf("民族"), label: "民族", group: "基本信息", control: "custom-select" }
          ]
        }
      };
    },
    fill: (msg) => {
      const val = { "姓名": "测试用户", "最高学历": "硕士", "民族": "回族" };
      const filled = new Set(msg.filledIds || []);
      // 模拟真实 worker：强档自动接着做时 filledIds 不交给模型，但本地规则仍可能返回匹配，插件必须跳过不写。
      return {
        success: true,
        matches: msg.formFields.map((f) => ({ fieldId: f.fieldId, value: filled.has(f.fieldId) ? "不应覆写" : (val[f.label] || "") })),
        diagnostics: { ruleMatches: filled.size, aiMatches: msg.formFields.length - filled.size, calls: 1, errorCode: "none",
          ...(msg.tier ? { tierRequested: msg.tier, tierUsed: msg.tier } : {}) }
      };
    },
    fallbackReply: (msg) => {
      const answers = {};
      for (const item of msg.items) {
        if (msg.step === 1) {
          answers[item.id] = { valid: true, ...fullAnswer({ kind: "select", trigger: findRef(item.outline, /(?:span|div) \.c_trig_/) }) };
        } else {
          answers[item.id] = {
            valid: true,
            ...fullAnswer({
              kind: "select",
              popup: findRef(item.outline, /div \.c_list_wrap/),
              option: findRef(item.outline, /div \.c_opt_cell/),
              confirm: findRef(item.outline, /button \.c_ok "(?:确定|确认)"/),
              display: findRef(item.outline, /input\[text\]/)
            })
          };
        }
      }
      return { success: true, answers, tierUsed: "strong" };
    }
  });
  t.after(() => page.cleanup());
  wireCustomPickers(page.doc);
  await new Promise((r) => setTimeout(r, 30));

  // 版本 2 自动同意下点一次一键填写：常规先填上姓名，两个自定义控件失败后自动接着深度分析并用兜底填上。
  const started = await page.panel({ type: "RESUME_PANEL_FILL" });
  assert.equal(started.ok, true);
  await page.waitUntil(async () => {
    const s = await page.panel({ type: "RESUME_PANEL_STATUS" });
    return !s.busy && s.deep.phase !== "idle" && !deep.ACTIVE.includes(s.deep.phase);
  });
  const status = await page.panel({ type: "RESUME_PANEL_STATUS" });
  assert.equal(status.deep.phase, "completed", status.deep.message);
  assert.equal(status.deep.auto, true);
  assert.match(status.deep.message, /^常规填写已填 1 项，接着深度分析又填了 2 项。/);
  assert.deepEqual(status.deep.budget, { used: 4, limit: 6 });

  const fillCalls = page.aiCalls("AI_FILL");
  assert.equal(fillCalls.length, 2);
  assert.equal("tier" in fillCalls[0], false, "第一遍是常规填写");
  assert.equal(fillCalls[1].tier, "strong", "第二遍是自动接着的强档深度填写");
  assert.equal(fillCalls[1].filledIds?.length, 1, "已填的姓名记进 filledIds");
  assert.equal(page.doc.getElementById("name-in").value, "测试用户", "已填的姓名不被覆写");
  assert.equal(page.doc.getElementById("edu-in").value, "硕士");
  assert.equal(page.doc.getElementById("nation-in").value, "回族");

  const fbCalls = page.aiCalls("AI_CONTROL_FALLBACK");
  assert.equal(fbCalls.length, 2);
  assert.equal(fbCalls[0].items.length, 2);
  assert.equal(fbCalls[1].items.length, 2);

  const savedRecipe = page.storageData[recipes.STORAGE_KEY]?.sites?.["jobs.example.test"]?.["/apply/*"];
  assert.ok(savedRecipe, "自动接着深度分析后保存本站配方");
  assert.equal(savedRecipe.fields.filter((f) => Boolean(f.op)).length, 2, "两个兜底控件的 op 都记进配方");

  // 清空后再点一键填写：命中配方并回放两个 op，不再触发自动深度分析或控件兜底。
  await page.panel({ type: "RESUME_PANEL_DEEP", action: "dismiss" });
  for (const id of ["name-in", "edu-in", "nation-in"]) {
    const el = page.doc.getElementById(id);
    if (el._resetCommitted) el._resetCommitted();
    else el.value = "";
  }
  await page.panel({ type: "RESUME_PANEL_FILL" });
  await page.waitUntil(async () => !(await page.panel({ type: "RESUME_PANEL_STATUS" })).busy);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal((await page.panel({ type: "RESUME_PANEL_STATUS" })).deep.phase, "idle");
  assert.equal(page.aiCalls("AI_ANALYZE_PAGE").length, 1, "命中配方且全部填上，不再分析页面");
  assert.equal(page.aiCalls("AI_CONTROL_FALLBACK").length, 2, "命中配方回放成功，不再发兜底");
  assert.equal(page.doc.getElementById("edu-in").value, "硕士");
  assert.equal(page.doc.getElementById("nation-in").value, "回族");
});

test("#674 + #675：本站配方部分 op 失效触发自动接着深度分析时，只救失效控件并保留原配方里仍有效的 op", async (t) => {
  const page = buildRuntimePage({
    html: TWO_PICKERS_HTML,
    analyze: (msg) => {
      const refs = msg.outline.split("\n").map((line) => /^\s*(e\d+)\s+(.*)$/.exec(line)).filter(Boolean);
      const refOf = (word) => refs.find(([, , rest]) => rest.includes(word))?.[1];
      return {
        success: true, tierUsed: "strong",
        spec: {
          pageState: "editing",
          fields: [
            { ref: refOf("姓名"), label: "姓名", group: "基本信息", control: "text" },
            { ref: refOf("最高学历"), label: "最高学历", group: "基本信息", control: "custom-select" },
            { ref: refOf("民族"), label: "民族", group: "基本信息", control: "custom-select" }
          ]
        }
      };
    },
    fill: (msg) => {
      const val = { "姓名": "测试用户", "最高学历": "硕士", "民族": "回族" };
      const filled = new Set(msg.filledIds || []);
      return {
        success: true,
        matches: msg.formFields.map((f) => ({ fieldId: f.fieldId, value: filled.has(f.fieldId) ? "" : (val[f.label] || "") })),
        diagnostics: { ruleMatches: 0, aiMatches: msg.formFields.length - filled.size, calls: 1, errorCode: "none",
          ...(msg.tier ? { tierRequested: msg.tier, tierUsed: msg.tier } : {}) }
      };
    },
    fallbackReply: (msg) => {
      const answers = {};
      for (const item of msg.items) {
        if (msg.step === 1) {
          answers[item.id] = { valid: true, ...fullAnswer({ kind: "select", trigger: findRef(item.outline, /(?:span|div) \.c_trig_/) }) };
        } else {
          answers[item.id] = {
            valid: true,
            ...fullAnswer({
              kind: "select",
              popup: findRef(item.outline, /div \.c_list_wrap/),
              option: findRef(item.outline, /div \.c_opt_cell/),
              confirm: findRef(item.outline, /button \.c_ok "(?:确定|确认)"/),
              display: findRef(item.outline, /input\[text\]/)
            })
          };
        }
      }
      return { success: true, answers, tierUsed: "strong" };
    }
  });
  t.after(() => page.cleanup());
  wireCustomPickers(page.doc);
  await new Promise((r) => setTimeout(r, 30));

  // 1. 首次一键填写自动接着深度分析，存下带两个 op 的配方。
  await page.panel({ type: "RESUME_PANEL_FILL" });
  await page.waitUntil(async () => {
    const s = await page.panel({ type: "RESUME_PANEL_STATUS" });
    return !s.busy && s.deep.phase !== "idle" && !deep.ACTIVE.includes(s.deep.phase);
  });
  assert.equal(page.storageData[recipes.STORAGE_KEY]?.sites?.["jobs.example.test"]?.["/apply/*"]?.fields.filter((f) => Boolean(f.op)).length, 2);

  // 2. 模拟网站把民族触发器从 span 换成不同标签和类名的 div（最高学历 op 仍可用，民族原 op 失效），清空后再次一键填写。
  await page.panel({ type: "RESUME_PANEL_DEEP", action: "dismiss" });
  for (const id of ["name-in", "edu-in", "nation-in"]) {
    const el = page.doc.getElementById(id);
    if (el._resetCommitted) el._resetCommitted();
    else el.value = "";
  }
  const oldNationTrig = page.doc.getElementById("nation-trig");
  const newNationTrig = page.doc.createElement("div");
  newNationTrig.id = "nation-trig";
  newNationTrig.className = "c_trig_v2";
  newNationTrig.textContent = "▼";
  oldNationTrig.replaceWith(newNationTrig);
  // 新触发器点开同样的民族弹层（复用已绑定的 nation-in，支持 Esc 收起）。
  let popV2 = null;
  newNationTrig.addEventListener("click", () => {
    if (popV2) popV2.remove();
    const nationIn = page.doc.getElementById("nation-in");
    let pending = "";
    const pop = page.doc.createElement("div");
    pop.className = "c_pop_nation-box";
    pop.innerHTML = `<div class="c_list_wrap"><div class="c_opt_cell">汉族</div><div class="c_opt_cell">回族</div><div class="c_opt_cell">满族</div></div>`
      + `<div class="c_ft"><button type="button" class="c_ok">确定</button></div>`;
    pop.querySelectorAll(".c_opt_cell").forEach((cell) => {
      cell.addEventListener("click", () => { pending = cell.textContent.trim(); });
    });
    pop.querySelector(".c_ok").addEventListener("click", () => {
      if (pending) nationIn._commit?.(pending);
      pop.remove();
      popV2 = null;
    });
    page.doc.body.appendChild(pop);
    popV2 = pop;
  });
  page.doc.addEventListener("keydown", (e) => { if (e.key === "Escape" && popV2) { popV2.remove(); popV2 = null; } }, true);
  const fbBefore = page.aiCalls("AI_CONTROL_FALLBACK").length;

  await page.panel({ type: "RESUME_PANEL_FILL" });
  await page.waitUntil(async () => {
    const s = await page.panel({ type: "RESUME_PANEL_STATUS" });
    return !s.busy && s.deep.phase !== "idle" && !deep.ACTIVE.includes(s.deep.phase);
  });
  const status = await page.panel({ type: "RESUME_PANEL_STATUS" });
  assert.equal(status.deep.phase, "completed", status.deep.message);
  assert.equal(status.deep.auto, true);
  assert.match(status.deep.message, /^常规填写已填 2 项，接着深度分析又填了 1 项。/);
  const fbRescue = page.aiCalls("AI_CONTROL_FALLBACK").slice(fbBefore);
  assert.equal(fbRescue.length, 2);
  assert.equal(fbRescue[0].items.length, 1, "只对失效的民族控件做兜底");
  assert.equal(fbRescue[1].items.length, 1);

  // 更新后的配方必须同时保留最高学历的原 op 和民族的新 op。
  const updated = page.storageData[recipes.STORAGE_KEY]?.sites?.["jobs.example.test"]?.["/apply/*"];
  const eduOp = updated.fields.find((f) => f.label === "最高学历")?.op;
  const nationOp = updated.fields.find((f) => f.label === "民族")?.op;
  assert.ok(eduOp, "原配方里刚回放成功的最高学历 op 必须保留");
  assert.ok(nationOp, "新救回来的民族 op 已写入配方");
  assert.ok(nationOp.trigger?.cls?.includes("c_trig_v2"), "民族 op 已更新为新触发器");

  // 3. 第三次一键填写：两个控件都凭配方 op 一次回放成功，不再拉锯触发深度分析或兜底。
  await page.panel({ type: "RESUME_PANEL_DEEP", action: "dismiss" });
  for (const id of ["name-in", "edu-in", "nation-in"]) {
    const el = page.doc.getElementById(id);
    if (el._resetCommitted) el._resetCommitted();
    else el.value = "";
  }
  const anBefore3 = page.aiCalls("AI_ANALYZE_PAGE").length;
  const fbBefore3 = page.aiCalls("AI_CONTROL_FALLBACK").length;
  await page.panel({ type: "RESUME_PANEL_FILL" });
  await page.waitUntil(async () => !(await page.panel({ type: "RESUME_PANEL_STATUS" })).busy);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal((await page.panel({ type: "RESUME_PANEL_STATUS" })).deep.phase, "idle");
  assert.equal(page.aiCalls("AI_ANALYZE_PAGE").length, anBefore3, "不再触发页面分析");
  assert.equal(page.aiCalls("AI_CONTROL_FALLBACK").length, fbBefore3, "不再触发兜底");
  assert.equal(page.doc.getElementById("edu-in").value, "硕士");
  assert.equal(page.doc.getElementById("nation-in").value, "回族");
});

test("#677 B8：两个联想框同页多控件兜底，探测打字后受控输入未完全还原不误判为用户改动，真实用户改动仍拦住", async (t) => {
  const AUTO_HTML = `<form>
    <h2>教育经历</h2>
    <div class="row">
      <label for="school-in">毕业院校</label>
      <div id="school-box" class="c_ac_a"><span id="school-chip" class="c_chip"></span><input id="school-in" name="school" aria-autocomplete="list" placeholder="请输入学校"></div>
    </div>
    <div class="row">
      <label for="major-in">所学专业</label>
      <div id="major-box" class="c_ac_b"><span id="major-chip" class="c_chip"></span><input id="major-in" name="major" aria-autocomplete="list" placeholder="请输入专业"></div>
    </div>
  </form>`;

  function wireAutocompletes(doc, { stickySchool = true } = {}) {
    const cfgs = [
      { id: "school", items: ["清华大学", "北京大学"], sticky: stickySchool },
      { id: "major", items: ["计算机科学", "软件工程"], sticky: false }
    ];
    let activePop = null;
    for (const cfg of cfgs) {
      const inp = doc.getElementById(`${cfg.id}-in`);
      const chip = doc.getElementById(`${cfg.id}-chip`);
      let lastQuery = "";
      inp.addEventListener("input", () => {
        const q = inp.value.trim();
        // 模拟受控联想框：sticky=true 时清空写回被组件拦截（保留探测打进去的搜索词），复现 B8 场景。
        if (!q && cfg.sticky && lastQuery) {
          inp.value = lastQuery;
          return;
        }
        if (q) lastQuery = q;
        if (activePop) { activePop.remove(); activePop = null; }
        if (!q) return;
        const hits = cfg.items.filter((x) => x.includes(q));
        if (!hits.length) return;
        const pop = doc.createElement("ul");
        pop.className = `c_sug_${cfg.id}`;
        pop.innerHTML = hits.map((x) => `<li class="c_sug_item">${x}</li>`).join("");
        pop.querySelectorAll(".c_sug_item").forEach((li) => {
          li.addEventListener("click", () => {
            const val = li.textContent.trim();
            inp.value = val;
            chip.textContent = val;
            pop.remove();
            activePop = null;
          });
        });
        doc.body.appendChild(pop);
        activePop = pop;
      });
      // 普通填写未点建议直接失焦时，非 sticky 的会清空；sticky 的也在未选中（chip 为空）时不认。
      inp.addEventListener("blur", () => {
        if (!chip.textContent && !cfg.sticky) inp.value = "";
      });
    }
    doc.addEventListener("keydown", (e) => { if (e.key === "Escape" && activePop) { activePop.remove(); activePop = null; } }, true);
  }

  // 场景 1：两个联想框同页进兜底，school-in 探测后 dismiss 无法清空（保留「清华大学」），不能误判为用户改动，两框均应成功选中。
  const page = buildRuntimePage({
    html: AUTO_HTML,
    fill: (msg) => ({
      success: true,
      matches: msg.formFields.map((f) => ({ fieldId: f.fieldId, value: f.label === "毕业院校" ? "清华大学" : "计算机科学" })),
      diagnostics: { ruleMatches: 0, aiMatches: 2, calls: 1, errorCode: "none", tierRequested: "strong", tierUsed: "strong" }
    }),
    fallbackReply: (msg) => {
      const answers = {};
      for (const item of msg.items) {
        if (msg.step === 1) {
          const inpRef = findRef(item.outline, /input\[text\]/);
          answers[item.id] = { valid: true, ...fullAnswer({ kind: "autocomplete", trigger: inpRef, input: inpRef }) };
        } else {
          answers[item.id] = {
            valid: true,
            ...fullAnswer({
              kind: "autocomplete",
              popup: findRef(item.outline, /ul \.c_sug_/),
              option: findRef(item.outline, /li \.c_sug_item/),
              display: findRef(item.outline, /span \.c_chip/)
            })
          };
        }
      }
      return { success: true, answers, tierUsed: "strong" };
    }
  });
  t.after(() => page.cleanup());
  wireAutocompletes(page.doc, { stickySchool: true });
  await new Promise((r) => setTimeout(r, 30));

  const schoolEl = page.doc.getElementById("school-in");
  const majorEl = page.doc.getElementById("major-in");
  const deepFields = [
    { fieldId: "deep-school", controlKind: "custom-select", label: "毕业院校", group: "教育经历" },
    { fieldId: "deep-major", controlKind: "custom-select", label: "所学专业", group: "教育经历" }
  ];
  const fieldMap = new Map([
    ["deep-school", { kind: "element", element: schoolEl, root: page.doc.getElementById("school-box"), controlKind: "unsupported-custom", deepRef: "e1" }],
    ["deep-major", { kind: "element", element: majorEl, root: page.doc.getElementById("major-box"), controlKind: "unsupported-custom", deepRef: "e2" }]
  ]);
  const res = await page.w.ResumeProHighlightTest.handleAiFillClick(
    { currentTarget: page.doc.createElement("button") }, null,
    { tier: "strong", maxCalls: 5, fields: deepFields, fieldMap, stopped: () => false, report: { analysisCalls: 1 } }
  );
  const fbCalls = page.aiCalls("AI_CONTROL_FALLBACK");
  assert.equal(fbCalls.length, 2);
  assert.equal(fbCalls[0].items.length, 2, "两个联想框合并发第一问");
  assert.equal(fbCalls[1].items.length, 2, "两个联想框合并发第二问");
  assert.equal(res.overwriteDeclined, false, "探测残留搜索词绝不能误判成用户改动");
  assert.equal(res.outcome, "success", JSON.stringify(res));
  assert.equal(res.filledCount, 2);
  assert.equal(page.doc.getElementById("school-chip").textContent, "清华大学");
  assert.equal(page.doc.getElementById("major-chip").textContent, "计算机科学");
  assert.equal(res.fallbackOps?.length, 2, "两个联想框都产出 op");

  // 场景 2：等待第二问期间用户真的把 school-in 改成「北京大学」：仍必须按 approvedAfterOpen 拦住，绝不覆盖用户输入。
  let page2;
  page2 = buildRuntimePage({
    html: AUTO_HTML,
    fill: (msg) => ({
      success: true,
      matches: msg.formFields.map((f) => ({ fieldId: f.fieldId, value: f.label === "毕业院校" ? "清华大学" : "计算机科学" })),
      diagnostics: { ruleMatches: 0, aiMatches: 2, calls: 1, errorCode: "none", tierRequested: "strong", tierUsed: "strong" }
    }),
    fallbackReply: (msg) => {
      if (msg.step === 2) page2.doc.getElementById("school-in").value = "北京大学";
      const answers = {};
      for (const item of msg.items) {
        if (msg.step === 1) {
          const inpRef = findRef(item.outline, /input\[text\]/);
          answers[item.id] = { valid: true, ...fullAnswer({ kind: "autocomplete", trigger: inpRef, input: inpRef }) };
        } else {
          answers[item.id] = {
            valid: true,
            ...fullAnswer({
              kind: "autocomplete",
              popup: findRef(item.outline, /ul \.c_sug_/),
              option: findRef(item.outline, /li \.c_sug_item/),
              display: findRef(item.outline, /span \.c_chip/)
            })
          };
        }
      }
      return { success: true, answers, tierUsed: "strong" };
    }
  });
  t.after(() => page2.cleanup());
  wireAutocompletes(page2.doc, { stickySchool: true });
  await new Promise((r) => setTimeout(r, 30));

  const schoolEl2 = page2.doc.getElementById("school-in");
  const majorEl2 = page2.doc.getElementById("major-in");
  const fieldMap2 = new Map([
    ["deep-school", { kind: "element", element: schoolEl2, root: page2.doc.getElementById("school-box"), controlKind: "unsupported-custom", deepRef: "e1" }],
    ["deep-major", { kind: "element", element: majorEl2, root: page2.doc.getElementById("major-box"), controlKind: "unsupported-custom", deepRef: "e2" }]
  ]);
  const res2 = await page2.w.ResumeProHighlightTest.handleAiFillClick(
    { currentTarget: page2.doc.createElement("button") }, null,
    { tier: "strong", maxCalls: 5, fields: deepFields, fieldMap: fieldMap2, stopped: () => false, report: { analysisCalls: 1 } }
  );
  assert.equal(res2.overwriteDeclined, true, "等待第二问期间用户的真实修改必须拦住");
  assert.equal(schoolEl2.value, "北京大学", "保留用户修改后的值");
  assert.equal(page2.doc.getElementById("school-chip").textContent, "");
  assert.equal(page2.doc.getElementById("major-chip").textContent, "", "检测到改动后后续控件也停下");
});

test("#677 C9：多控件兜底探测 dismiss 没还干净且第二问失败时，finally 再次还原或如实记 probe_restore_failed，且不覆写用户改动", async (t) => {
  const AUTO_HTML = `<form>
    <h2>教育经历</h2>
    <div class="row">
      <label for="school-in">毕业院校</label>
      <div id="school-box" class="c_ac_a"><span id="school-chip" class="c_chip"></span><input id="school-in" name="school" aria-autocomplete="list" placeholder="请输入学校"></div>
    </div>
    <div class="row">
      <label for="major-in">所学专业</label>
      <div id="major-box" class="c_ac_b"><span id="major-chip" class="c_chip"></span><input id="major-in" name="major" aria-autocomplete="list" placeholder="请输入专业"></div>
    </div>
  </form>`;

  const deepFields = [
    { fieldId: "deep-school", controlKind: "custom-select", label: "毕业院校", group: "教育经历" },
    { fieldId: "deep-major", controlKind: "custom-select", label: "所学专业", group: "教育经历" }
  ];

  function setupAutocompletes(doc, { stickyClearsToBlock = 1 } = {}) {
    const cfgs = [
      { id: "school", items: ["清华大学", "北京大学"], blockCount: stickyClearsToBlock },
      { id: "major", items: ["计算机科学", "软件工程"], blockCount: 0 }
    ];
    let activePop = null;
    for (const cfg of cfgs) {
      const inp = doc.getElementById(`${cfg.id}-in`);
      let lastQuery = "";
      let blocked = 0;
      inp.addEventListener("input", () => {
        const q = inp.value.trim();
        if (!q && lastQuery && blocked < cfg.blockCount) {
          blocked += 1;
          inp.value = lastQuery;
          return;
        }
        if (q) lastQuery = q;
        if (activePop) { activePop.remove(); activePop = null; }
        if (!q) return;
        const hits = cfg.items.filter((x) => x.includes(q));
        if (!hits.length) return;
        const pop = doc.createElement("ul");
        pop.className = `c_sug_${cfg.id}`;
        pop.innerHTML = hits.map((x) => `<li class="c_sug_item">${x}</li>`).join("");
        doc.body.appendChild(pop);
        activePop = pop;
      });
    }
    doc.addEventListener("keydown", (e) => { if (e.key === "Escape" && activePop) { activePop.remove(); activePop = null; } }, true);
  }

  const step1OnlyFailStep2 = (onStep2) => (msg) => {
    if (msg.step === 2) {
      onStep2?.();
      return { success: false, errorCode: "network" };
    }
    const answers = {};
    for (const item of msg.items) {
      const inpRef = findRef(item.outline, /input\[text\]/);
      answers[item.id] = { valid: true, ...fullAnswer({ kind: "autocomplete", trigger: inpRef, input: inpRef }) };
    }
    return { success: true, answers, tierUsed: "strong" };
  };

  // 子场景 A：探测后首次 dismiss 拦截清空（restored: false），第二问失败后 finally 再次尝试还原并成功清空。
  {
    const page = buildRuntimePage({
      html: AUTO_HTML,
      fill: (msg) => ({
        success: true,
        matches: msg.formFields.map((f) => ({ fieldId: f.fieldId, value: f.label === "毕业院校" ? "清华大学" : "计算机科学" })),
        diagnostics: { ruleMatches: 0, aiMatches: 2, calls: 1, errorCode: "none", tierRequested: "strong", tierUsed: "strong" }
      }),
      fallbackReply: step1OnlyFailStep2()
    });
    t.after(() => page.cleanup());
    // 只挡住探测后第一次 dismiss，finally 再试还原时放行。
    setupAutocompletes(page.doc, { stickyClearsToBlock: 1 });
    await new Promise((r) => setTimeout(r, 30));

    const schoolEl = page.doc.getElementById("school-in");
    const majorEl = page.doc.getElementById("major-in");
    const fieldMap = new Map([
      ["deep-school", { kind: "element", element: schoolEl, root: page.doc.getElementById("school-box"), controlKind: "unsupported-custom", deepRef: "e1" }],
      ["deep-major", { kind: "element", element: majorEl, root: page.doc.getElementById("major-box"), controlKind: "unsupported-custom", deepRef: "e2" }]
    ]);
    await page.w.ResumeProHighlightTest.handleAiFillClick(
      { currentTarget: page.doc.createElement("button") }, null,
      { tier: "strong", maxCalls: 5, fields: deepFields, fieldMap, stopped: () => false, report: { analysisCalls: 1 } }
    );
    assert.equal(schoolEl.value, "", "第二问失败时 finally 必须再次还原探测输入的简历字");
    assert.equal(majorEl.value, "");
    const status = await page.panel({ type: "RESUME_PANEL_STATUS" });
    assert.doesNotMatch(status.diagnosticsReport, /probe_restore_failed/, "还原成功后不应误报 probe_restore_failed");
  }

  // 子场景 B：探测后首次 dismiss 和 finally 重试都无法还原（一直受控锁死）-> 状态和诊断如实报 probe_restore_failed。
  {
    const page = buildRuntimePage({
      html: AUTO_HTML,
      fill: (msg) => ({
        success: true,
        matches: msg.formFields.map((f) => ({ fieldId: f.fieldId, value: f.label === "毕业院校" ? "清华大学" : "计算机科学" })),
        diagnostics: { ruleMatches: 0, aiMatches: 2, calls: 1, errorCode: "none", tierRequested: "strong", tierUsed: "strong" }
      }),
      fallbackReply: step1OnlyFailStep2()
    });
    t.after(() => page.cleanup());
    setupAutocompletes(page.doc, { stickyClearsToBlock: Infinity });
    await new Promise((r) => setTimeout(r, 30));

    const schoolEl = page.doc.getElementById("school-in");
    const majorEl = page.doc.getElementById("major-in");
    const fieldMap = new Map([
      ["deep-school", { kind: "element", element: schoolEl, root: page.doc.getElementById("school-box"), controlKind: "unsupported-custom", deepRef: "e1" }],
      ["deep-major", { kind: "element", element: majorEl, root: page.doc.getElementById("major-box"), controlKind: "unsupported-custom", deepRef: "e2" }]
    ]);
    await page.w.ResumeProHighlightTest.handleAiFillClick(
      { currentTarget: page.doc.createElement("button") }, null,
      { tier: "strong", maxCalls: 5, fields: deepFields, fieldMap, stopped: () => false, report: { analysisCalls: 1 } }
    );
    assert.equal(schoolEl.value, "清华大学");
    const status = await page.panel({ type: "RESUME_PANEL_STATUS" });
    assert.match(status.status, /没能撤回插件写进去的内容/, "状态提示应如实说明没能撤回写入内容");
    assert.match(status.diagnostics, /没能撤回插件写进去的内容/, "可读诊断应如实说明没能撤回写入内容");
    assert.match(status.diagnosticsReport, /probe_restore_failed/, "结构化诊断应记入 probe_restore_failed");
  }

  // 子场景 C：等待第二问期间用户手动改成了「北京大学」，第二问失败进入 finally 时绝不覆盖用户改动，也不误报 probe_restore_failed。
  {
    let pageC;
    pageC = buildRuntimePage({
      html: AUTO_HTML,
      fill: (msg) => ({
        success: true,
        matches: msg.formFields.map((f) => ({ fieldId: f.fieldId, value: f.label === "毕业院校" ? "清华大学" : "计算机科学" })),
        diagnostics: { ruleMatches: 0, aiMatches: 2, calls: 1, errorCode: "none", tierRequested: "strong", tierUsed: "strong" }
      }),
      fallbackReply: step1OnlyFailStep2(() => {
        const inp = pageC.doc.getElementById("school-in");
        inp.value = "北京大学";
        inp.dispatchEvent(new pageC.w.Event("input", { bubbles: true }));
      })
    });
    t.after(() => pageC.cleanup());
    setupAutocompletes(pageC.doc, { stickyClearsToBlock: 1 });
    await new Promise((r) => setTimeout(r, 30));

    const schoolEl = pageC.doc.getElementById("school-in");
    const majorEl = pageC.doc.getElementById("major-in");
    const fieldMap = new Map([
      ["deep-school", { kind: "element", element: schoolEl, root: pageC.doc.getElementById("school-box"), controlKind: "unsupported-custom", deepRef: "e1" }],
      ["deep-major", { kind: "element", element: majorEl, root: pageC.doc.getElementById("major-box"), controlKind: "unsupported-custom", deepRef: "e2" }]
    ]);
    await pageC.w.ResumeProHighlightTest.handleAiFillClick(
      { currentTarget: pageC.doc.createElement("button") }, null,
      { tier: "strong", maxCalls: 5, fields: deepFields, fieldMap, stopped: () => false, report: { analysisCalls: 1 } }
    );
    assert.equal(schoolEl.value, "北京大学", "finally 重试还原绝不能覆盖等待期间用户的手动改动");
    const status = await pageC.panel({ type: "RESUME_PANEL_STATUS" });
    assert.doesNotMatch(status.diagnosticsReport, /probe_restore_failed/, "保留用户改动时不应误报 probe_restore_failed");
  }
});

test("#677 A4：探测或收起期间字段被用户手动改动，approvedAfterOpen 不吞掉改动，立刻按用户改动拦截并保留用户输入", async (t) => {
  const AUTO_HTML = `<form>
    <h2>教育经历</h2>
    <div class="row">
      <label for="school-in">毕业院校</label>
      <div id="school-box" class="c_ac_a"><span id="school-chip" class="c_chip"></span><input id="school-in" name="school" aria-autocomplete="list" placeholder="请输入学校"></div>
    </div>
    <div class="row">
      <label for="major-in">所学专业</label>
      <div id="major-box" class="c_ac_b"><span id="major-chip" class="c_chip"></span><input id="major-in" name="major" aria-autocomplete="list" placeholder="请输入专业"></div>
    </div>
  </form>`;

  const deepFields = [
    { fieldId: "deep-school", controlKind: "custom-select", label: "毕业院校", group: "教育经历" },
    { fieldId: "deep-major", controlKind: "custom-select", label: "所学专业", group: "教育经历" }
  ];

  // 场景 1：探测等待弹层期间（openForStep2 异步等待中）用户把 school-in 改成「北京大学」-> 立即按用户改动拦住，不发第二问。
  {
    const page = buildRuntimePage({
      html: AUTO_HTML,
      fill: (msg) => ({
        success: true,
        matches: msg.formFields.map((f) => ({ fieldId: f.fieldId, value: f.label === "毕业院校" ? "清华大学" : "计算机科学" })),
        diagnostics: { ruleMatches: 0, aiMatches: 2, calls: 1, errorCode: "none", tierRequested: "strong", tierUsed: "strong" }
      }),
      fallbackReply: (msg) => {
        const answers = {};
        for (const item of msg.items) {
          const inpRef = findRef(item.outline, /input\[text\]/);
          answers[item.id] = { valid: true, ...fullAnswer({ kind: "autocomplete", trigger: inpRef, input: inpRef }) };
        }
        return { success: true, answers, tierUsed: "strong" };
      }
    });
    t.after(() => page.cleanup());
    const schoolEl = page.doc.getElementById("school-in");
    const majorEl = page.doc.getElementById("major-in");
    schoolEl.addEventListener("input", () => {
      if (schoolEl.value !== "清华大学") return;
      // 模拟探测打字后、等待弹层出现期间用户手动输入了「北京大学」。
      setTimeout(() => {
        schoolEl.value = "北京大学";
        schoolEl.dispatchEvent(new page.w.Event("input", { bubbles: true }));
        const pop = page.doc.createElement("ul");
        pop.className = "c_sug_school";
        pop.innerHTML = `<li class="c_sug_item">北京大学</li>`;
        page.doc.body.appendChild(pop);
      }, 20);
    });
    await new Promise((r) => setTimeout(r, 30));

    const fieldMap = new Map([
      ["deep-school", { kind: "element", element: schoolEl, root: page.doc.getElementById("school-box"), controlKind: "unsupported-custom", deepRef: "e1" }],
      ["deep-major", { kind: "element", element: majorEl, root: page.doc.getElementById("major-box"), controlKind: "unsupported-custom", deepRef: "e2" }]
    ]);
    const res = await page.w.ResumeProHighlightTest.handleAiFillClick(
      { currentTarget: page.doc.createElement("button") }, null,
      { tier: "strong", maxCalls: 5, fields: deepFields, fieldMap, stopped: () => false, report: { analysisCalls: 1 } }
    );
    assert.equal(res.overwriteDeclined, true, "探测期间用户改动不能被 approvedAfterOpen 吞掉");
    assert.equal(schoolEl.value, "北京大学", "必须保留用户输入的值");
    assert.equal(page.aiCalls("AI_CONTROL_FALLBACK").length, 1, "拦住后不再发第二问");
  }

  // 场景 2：多控件探测收起（dismiss）期间用户把 school-in 改成「北京大学」-> 立即按用户改动拦住，不发第二问，也不覆盖。
  {
    const page = buildRuntimePage({
      html: AUTO_HTML,
      fill: (msg) => ({
        success: true,
        matches: msg.formFields.map((f) => ({ fieldId: f.fieldId, value: f.label === "毕业院校" ? "清华大学" : "计算机科学" })),
        diagnostics: { ruleMatches: 0, aiMatches: 2, calls: 1, errorCode: "none", tierRequested: "strong", tierUsed: "strong" }
      }),
      fallbackReply: (msg) => {
        const answers = {};
        for (const item of msg.items) {
          const inpRef = findRef(item.outline, /input\[text\]/);
          answers[item.id] = { valid: true, ...fullAnswer({ kind: "autocomplete", trigger: inpRef, input: inpRef }) };
        }
        return { success: true, answers, tierUsed: "strong" };
      }
    });
    t.after(() => page.cleanup());
    const schoolEl = page.doc.getElementById("school-in");
    const majorEl = page.doc.getElementById("major-in");
    let pop = null;
    schoolEl.addEventListener("input", () => {
      if (schoolEl.value !== "清华大学") return;
      pop = page.doc.createElement("ul");
      pop.className = "c_sug_school";
      pop.innerHTML = `<li class="c_sug_item">清华大学</li>`;
      page.doc.body.appendChild(pop);
    });
    // 模拟多控件 dismiss 发 Escape 收起弹层的瞬间，用户在输入框里改成了「北京大学」。
    page.doc.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && pop) {
        pop.remove();
        pop = null;
        schoolEl.value = "北京大学";
        schoolEl.dispatchEvent(new page.w.Event("input", { bubbles: true }));
      }
    }, true);
    await new Promise((r) => setTimeout(r, 30));

    const fieldMap = new Map([
      ["deep-school", { kind: "element", element: schoolEl, root: page.doc.getElementById("school-box"), controlKind: "unsupported-custom", deepRef: "e1" }],
      ["deep-major", { kind: "element", element: majorEl, root: page.doc.getElementById("major-box"), controlKind: "unsupported-custom", deepRef: "e2" }]
    ]);
    const res = await page.w.ResumeProHighlightTest.handleAiFillClick(
      { currentTarget: page.doc.createElement("button") }, null,
      { tier: "strong", maxCalls: 5, fields: deepFields, fieldMap, stopped: () => false, report: { analysisCalls: 1 } }
    );
    assert.equal(res.overwriteDeclined, true, "收起期间用户改动必须触发用户改动拦截，不能被吞掉");
    assert.equal(schoolEl.value, "北京大学", "必须保留用户改动后的值，不能被 dismiss 还原");
    assert.equal(page.aiCalls("AI_CONTROL_FALLBACK").length, 1, "拦住后不再发第二问");
  }
});

test("#677 C12：兜底操作失败且 cleanup 撤不回（unrecoveredWrite / partialCommit）时如实记 probe_restore_failed，用户改过的不算", async (t) => {
  // 子场景 A：单控件联想框，兜底操作失败且受控输入挡住 cleanup 撤回（observed.unrecoveredWrite）-> 状态与诊断如实记 probe_restore_failed。
  {
    const html = `<form>
      <h2>教育经历</h2>
      <div class="row">
        <label for="school-in">毕业院校</label>
        <div id="school-box" class="c_ac_a"><span id="school-chip" class="c_chip"></span><input id="school-in" name="school" aria-autocomplete="list" placeholder="请输入学校"></div>
      </div>
    </form>`;
    const page = buildRuntimePage({
      html,
      fill: (msg) => ({
        success: true,
        matches: msg.formFields.map((f) => ({ fieldId: f.fieldId, value: "清华大学" })),
        diagnostics: { ruleMatches: 0, aiMatches: 1, calls: 1, errorCode: "none", tierRequested: "strong", tierUsed: "strong" }
      }),
      fallbackReply: (msg) => {
        const answers = {};
        for (const item of msg.items) {
          if (msg.step === 1) {
            const inpRef = findRef(item.outline, /input\[text\]/);
            answers[item.id] = { valid: true, ...fullAnswer({ kind: "autocomplete", trigger: inpRef, input: inpRef }) };
          } else {
            answers[item.id] = {
              valid: true,
              ...fullAnswer({
                kind: "autocomplete",
                popup: findRef(item.outline, /ul \.c_sug_school/),
                option: findRef(item.outline, /li \.c_sug_item/),
                display: findRef(item.outline, /span \.c_chip/)
              })
            };
          }
        }
        return { success: true, answers, tierUsed: "strong" };
      }
    });
    t.after(() => page.cleanup());
    const schoolEl = page.doc.getElementById("school-in");
    let lastQuery = "";
    let pop = null;
    schoolEl.addEventListener("input", () => {
      const q = schoolEl.value.trim();
      // 模拟受控输入挡住清空撤回，且点击建议项也不写入 chip（导致 operateFallback 失败且 cleanup 撤不回）。
      if (!q && lastQuery) { schoolEl.value = lastQuery; return; }
      if (q) lastQuery = q;
      if (pop) pop.remove();
      pop = page.doc.createElement("ul");
      pop.className = "c_sug_school";
      pop.innerHTML = `<li class="c_sug_item">清华大学</li>`;
      pop.firstChild.addEventListener("click", () => { pop.remove(); pop = null; });
      page.doc.body.appendChild(pop);
    });
    await new Promise((r) => setTimeout(r, 30));

    const deepFields = [{ fieldId: "deep-school", controlKind: "custom-select", label: "毕业院校", group: "教育经历" }];
    const fieldMap = new Map([
      ["deep-school", { kind: "element", element: schoolEl, root: page.doc.getElementById("school-box"), controlKind: "unsupported-custom", deepRef: "e1" }]
    ]);
    await page.w.ResumeProHighlightTest.handleAiFillClick(
      { currentTarget: page.doc.createElement("button") }, null,
      { tier: "strong", maxCalls: 5, fields: deepFields, fieldMap, stopped: () => false, report: { analysisCalls: 1 } }
    );
    assert.equal(schoolEl.value, "清华大学");
    const status = await page.panel({ type: "RESUME_PANEL_STATUS" });
    assert.match(status.status, /没能撤回插件写进去的内容/, "unrecoveredWrite 应在状态提示中如实说明");
    assert.match(status.diagnostics, /没能撤回插件写进去的内容/, "unrecoveredWrite 应在可读诊断中如实说明");
    assert.match(status.diagnosticsReport, /probe_restore_failed/, "unrecoveredWrite 应复用 probe_restore_failed");
  }

  // 子场景 B：多选控件已点了第 1 项（partialCommit），第 2 项缺失导致失败 -> 同样如实记 probe_restore_failed。
  {
    const html = `<form>
      <h2>技能</h2>
      <div class="row">
        <label for="lang-in">掌握语言</label>
        <div id="lang-box" class="c_ms_box"><input id="lang-in" name="lang" readonly placeholder="请选择"><span id="lang-trig" class="c_trig">▼</span></div>
      </div>
    </form>`;
    const page = buildRuntimePage({
      html,
      fill: (msg) => ({
        success: true,
        matches: msg.formFields.map((f) => ({ fieldId: f.fieldId, value: "英语、法语" })),
        diagnostics: { ruleMatches: 0, aiMatches: 1, calls: 1, errorCode: "none", tierRequested: "strong", tierUsed: "strong" }
      }),
      fallbackReply: (msg) => {
        const answers = {};
        for (const item of msg.items) {
          if (msg.step === 1) {
            answers[item.id] = { valid: true, ...fullAnswer({ kind: "multi-select", trigger: findRef(item.outline, /span \.c_trig/) }) };
          } else {
            answers[item.id] = {
              valid: true,
              ...fullAnswer({
                kind: "multi-select",
                popup: findRef(item.outline, /ul \.c_ms_pop/),
                option: findRef(item.outline, /li \.c_ms_opt/),
                display: findRef(item.outline, /input\[text\]/)
              })
            };
          }
        }
        return { success: true, answers, tierUsed: "strong" };
      }
    });
    t.after(() => page.cleanup());
    const langEl = page.doc.getElementById("lang-in");
    let pop = null;
    page.doc.getElementById("lang-trig").addEventListener("click", () => {
      if (pop) pop.remove();
      pop = page.doc.createElement("ul");
      pop.className = "c_ms_pop";
      // 初始两项都在以通过多选预检，点击第 1 项「英语」后提交部分值并卸载第 2 项，触发 partialCommit。
      pop.innerHTML = `<li class="c_ms_opt">英语</li><li class="c_ms_opt">法语</li>`;
      pop.firstChild.addEventListener("click", () => {
        langEl.value = "英语";
        pop.firstChild.setAttribute("aria-selected", "true");
        pop.children[1]?.remove();
      });
      page.doc.body.appendChild(pop);
    });
    page.doc.addEventListener("keydown", (e) => { if (e.key === "Escape" && pop) { pop.remove(); pop = null; } }, true);
    await new Promise((r) => setTimeout(r, 30));

    const deepFields = [{ fieldId: "deep-lang", controlKind: "custom-select", label: "掌握语言", group: "技能" }];
    const fieldMap = new Map([
      ["deep-lang", { kind: "element", element: langEl, root: page.doc.getElementById("lang-box"), controlKind: "unsupported-custom", deepRef: "e1" }]
    ]);
    await page.w.ResumeProHighlightTest.handleAiFillClick(
      { currentTarget: page.doc.createElement("button") }, null,
      { tier: "strong", maxCalls: 5, fields: deepFields, fieldMap, stopped: () => false, report: { analysisCalls: 1 } }
    );
    assert.equal(langEl.value, "英语", "第 1 项已提交未能撤回");
    const status = await page.panel({ type: "RESUME_PANEL_STATUS" });
    assert.match(status.status, /没能撤回插件写进去的内容/, "partialCommit 应在状态提示中如实说明");
    assert.match(status.diagnosticsReport, /probe_restore_failed/, "partialCommit 应复用 probe_restore_failed");
  }

  // 子场景 C：用户改过字段（value_changed / overwriteDeclined）不算 probe_restore_failed。
  {
    const html = `<form>
      <h2>教育经历</h2>
      <div class="row">
        <label for="school-in">毕业院校</label>
        <div id="school-box" class="c_ac_a"><span id="school-chip" class="c_chip"></span><input id="school-in" name="school" aria-autocomplete="list" placeholder="请输入学校"></div>
      </div>
    </form>`;
    let pageC;
    pageC = buildRuntimePage({
      html,
      fill: (msg) => ({
        success: true,
        matches: msg.formFields.map((f) => ({ fieldId: f.fieldId, value: "清华大学" })),
        diagnostics: { ruleMatches: 0, aiMatches: 1, calls: 1, errorCode: "none", tierRequested: "strong", tierUsed: "strong" }
      }),
      fallbackReply: (msg) => {
        if (msg.step === 2) {
          const inp = pageC.doc.getElementById("school-in");
          inp.value = "北京大学";
          inp.dispatchEvent(new pageC.w.Event("input", { bubbles: true }));
        }
        const answers = {};
        for (const item of msg.items) {
          if (msg.step === 1) {
            const inpRef = findRef(item.outline, /input\[text\]/);
            answers[item.id] = { valid: true, ...fullAnswer({ kind: "autocomplete", trigger: inpRef, input: inpRef }) };
          } else {
            answers[item.id] = {
              valid: true,
              ...fullAnswer({
                kind: "autocomplete",
                popup: findRef(item.outline, /ul \.c_sug_school/),
                option: findRef(item.outline, /li \.c_sug_item/),
                display: findRef(item.outline, /span \.c_chip/)
              })
            };
          }
        }
        return { success: true, answers, tierUsed: "strong" };
      }
    });
    t.after(() => pageC.cleanup());
    const schoolEl = pageC.doc.getElementById("school-in");
    let pop = null;
    schoolEl.addEventListener("input", () => {
      if (schoolEl.value !== "清华大学") return;
      if (pop) pop.remove();
      pop = pageC.doc.createElement("ul");
      pop.className = "c_sug_school";
      pop.innerHTML = `<li class="c_sug_item">清华大学</li>`;
      pageC.doc.body.appendChild(pop);
    });
    await new Promise((r) => setTimeout(r, 30));

    const deepFields = [{ fieldId: "deep-school", controlKind: "custom-select", label: "毕业院校", group: "教育经历" }];
    const fieldMap = new Map([
      ["deep-school", { kind: "element", element: schoolEl, root: pageC.doc.getElementById("school-box"), controlKind: "unsupported-custom", deepRef: "e1" }]
    ]);
    const res = await pageC.w.ResumeProHighlightTest.handleAiFillClick(
      { currentTarget: pageC.doc.createElement("button") }, null,
      { tier: "strong", maxCalls: 5, fields: deepFields, fieldMap, stopped: () => false, report: { analysisCalls: 1 } }
    );
    assert.equal(res.overwriteDeclined, true);
    assert.equal(schoolEl.value, "北京大学");
    const status = await pageC.panel({ type: "RESUME_PANEL_STATUS" });
    assert.doesNotMatch(status.diagnosticsReport, /probe_restore_failed/, "用户改过的字段绝不能记成 probe_restore_failed");
  }
});

test("#677 A5：新出现的字段经控件兜底填成后计入 supplemented，结束提示包含「其中新出现的字段补填 1 项」", async (t) => {
  const html = `<form class="ui-form">
    <div class="group-part-container">
      <div class="group-part-title">语言能力</div>
      <div class="group-part-item" id="cet-row">
        <div class="form-item">
          <div class="item-label"><span class="label-text">英语等级</span></div>
          <div class="ui-select" id="cet-level-root">
            <select id="cet-level"><option value="">请选择</option><option value="CET-6">大学英语六级</option></select>
            <div class="ui-select-selection"><span class="ui-select-selected-value" id="cet-level-shown"></span></div>
          </div>
        </div>
      </div>
    </div>
  </form>`;
  const cetTemplate = {
    id: TEMPLATE, name: "模板",
    groups: [{ name: "语言能力", fields: [
      { key: "英语等级", value: "CET-6" },
      { key: "英语六级成绩", value: "580" }
    ] }]
  };
  let page;
  page = buildRuntimePage({
    html,
    url: "https://xiaoyuan.zhipin.com/apply",
    template: cetTemplate,
    fill: (msg) => ({
      success: true,
      matches: msg.formFields.map((f) => ({ fieldId: f.fieldId, value: /等级/.test(f.label) ? "CET-6" : "580" })),
      diagnostics: { ruleMatches: 0, aiMatches: msg.formFields.length, calls: 1, errorCode: "none", tierRequested: "strong", tierUsed: "strong" }
    }),
    fallbackReply: (msg) => {
      const answers = {};
      for (const item of msg.items) {
        if (msg.step === 1) {
          answers[item.id] = { valid: true, ...fullAnswer({ kind: "select", trigger: findRef(item.outline, /span \.c_score_trig/) }) };
        } else {
          answers[item.id] = {
            valid: true,
            ...fullAnswer({
              kind: "select",
              popup: findRef(item.outline, /ul \.c_score_pop/),
              option: findRef(item.outline, /li \.c_score_opt/),
              display: findRef(item.outline, /input\[text\]/)
            })
          };
        }
      }
      return { success: true, answers, tierUsed: "strong" };
    }
  });
  t.after(() => page.cleanup());
  const cetRow = page.doc.getElementById("cet-row");
  const levelSel = page.doc.getElementById("cet-level");
  const levelShown = page.doc.getElementById("cet-level-shown");
  let scoreInput = null;
  levelSel.addEventListener("change", () => {
    levelShown.textContent = levelSel.value ? "大学英语六级" : "";
    if (!levelSel.value || scoreInput) return;
    const item = page.doc.createElement("div");
    item.className = "form-item";
    item.innerHTML = `<label class="item-label" for="cet-score-in"><span class="label-text">英语成绩</span></label>`
      + `<div id="score-box" class="c_score_box"><input id="cet-score-in" type="text" aria-controls="cet-score-pop" placeholder="请选择"><span id="score-trig" class="c_score_trig">▼</span></div>`;
    cetRow.appendChild(item);
    scoreInput = item.querySelector("#cet-score-in");
    let committed = "";
    const keep = () => { if (scoreInput.value !== committed) scoreInput.value = committed; };
    scoreInput.addEventListener("input", keep);
    scoreInput.addEventListener("change", keep);
    let pop = null;
    item.querySelector("#score-trig").addEventListener("click", () => {
      if (pop) pop.remove();
      pop = page.doc.createElement("ul");
      pop.className = "c_score_pop";
      pop.innerHTML = `<li class="c_score_opt">560</li><li class="c_score_opt">580</li>`;
      pop.querySelectorAll(".c_score_opt").forEach((li) => {
        li.addEventListener("click", () => { committed = li.textContent.trim(); scoreInput.value = committed; pop.remove(); pop = null; });
      });
      page.doc.body.appendChild(pop);
    });
  });
  await new Promise((r) => setTimeout(r, 30));

  const levelBinding = page.w.ResumeProFieldScan.scanPage(page.doc).controls.find((c) => c.element === levelSel);
  const deepFields = [
    { fieldId: "deep-cet-level", controlKind: "native-select", label: "英语等级", group: "语言能力", bossCet: { role: "level", row: "0", selected: "", otherSelected: false } }
  ];
  const fieldMap = new Map([
    ["deep-cet-level", {
      kind: "element", element: levelSel, root: page.doc.getElementById("cet-level-root"), controlKind: "native-select",
      binding: levelBinding
    }]
  ]);
  const res = await page.w.ResumeProHighlightTest.handleAiFillClick(
    { currentTarget: page.doc.createElement("button") }, null,
    { tier: "strong", maxCalls: 5, fields: deepFields, fieldMap, stopped: () => false, report: { analysisCalls: 1 } }
  );
  assert.ok(scoreInput, "选择英语等级后应动态出现英语成绩输入框");
  assert.equal(scoreInput.value, "580", "新出现的英语成绩框应由控件兜底填上");
  assert.equal(res.filledCount, 2);
  const status = await page.panel({ type: "RESUME_PANEL_STATUS" });
  assert.match(status.status, /其中新出现的字段补填 1 项/, `结束提示应计入兜底补填的新字段：${status.status}`);
});

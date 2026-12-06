// #224：原生侧栏里的「深度分析本页」。入口、首次说明、进度、停止和结果只在侧栏里；
// 侧栏自己不读写 storage，确认状态由页面上报，页面传来的状态按固定形状裁剪后才显示。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Compose = require("../extension/sidepanel-compose.js");

const root = path.join(__dirname, "..", "extension");
const tick = () => new Promise((resolve) => setImmediate(resolve));
const TEMPLATE = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

function element() {
  const listeners = {};
  const classes = new Set();
  return {
    listeners, classes, dataset: {}, hidden: false, disabled: false, value: "", textContent: "", innerHTML: "", children: [],
    classList: { toggle(name, on) { if (on) classes.add(name); else classes.delete(name); }, add(name) { classes.add(name); }, remove(name) { classes.delete(name); } },
    addEventListener(type, listener) { listeners[type] = listener; },
    replaceChildren(...children) { this.children = children; },
    querySelectorAll() { return []; },
    querySelector() { return { textContent: "" }; }
  };
}

async function sidePanel() {
  const elements = new Map();
  const get = (id) => {
    if (!elements.has(id)) elements.set(id, element());
    return elements.get(id);
  };
  const calls = [];
  const state = { tabId: 9, status: { ready: true, deep: { phase: "idle" }, deepOffer: "secondary", deepConsent: false }, deepReply: null };
  let poll;
  const chrome = {
    runtime: {
      id: "diagjmploldedipjdenmecmjokckelkl",
      onMessage: { addListener() {} },
      sendMessage: async (message) => {
        calls.push(message);
        return message.type === "DESKTOP_RESUME_READ" ? { status: "ok", data: {
          templates: [{ id: TEMPLATE, name: "桌面模板", fieldCount: 1 }],
          activeTemplate: { id: TEMPLATE, name: "桌面模板", groups: [{ name: "基本信息", fields: [{ key: "姓名", value: "测试用户" }] }] },
          profile: { values: {}, family: [], custom: [] }, profileRevision: 1
        } } : { status: "ok" };
      }
    },
    storage: { local: { get: async () => ({}) }, onChanged: { addListener() {} } },
    tabs: {
      query: async () => [{ id: state.tabId }],
      sendMessage: async (id, message) => {
        calls.push(JSON.parse(JSON.stringify({ tabId: id, ...message })));
        if (message.type === "RESUME_PANEL_STATUS") return state.status;
        if (message.type === "RESUME_PANEL_DEEP") return state.deepReply ? state.deepReply(message) : { ok: true, requestId: "deep-1" };
        if (message.type === "RESUME_PANEL_TARGET") return { ok: true, targetAvailable: false };
        return { ok: true };
      },
      create: async () => {},
      onActivated: { addListener() {} },
      onUpdated: { addListener() {} }
    }
  };
  const documentStub = {
    hidden: false, getElementById: get, querySelectorAll: () => [],
    querySelector: () => ({ click() {}, open: false }), addEventListener() {},
    createElement: (tagName) => {
      const listeners = {};
      return { tagName: tagName.toUpperCase(), textContent: "", listeners, addEventListener(type, listener) { listeners[type] = listener; } };
    }
  };
  const context = vm.createContext({
    document: documentStub, chrome,
    navigator: { clipboard: { writeText: async () => {} } },
    self: { ResumeProProfile: require("../extension/profile-fields.js"), ResumeProResumeData: require("../extension/resume-data.js"), ResumeProCompose: Compose },
    setTimeout: () => 1, clearTimeout() {}, setInterval: (listener) => { poll = listener; }
  });
  vm.runInContext(fs.readFileSync(path.join(root, "sidepanel.js"), "utf8"), context);
  await tick();
  await poll();
  await tick();
  const deepCalls = () => calls.filter((call) => call.type === "RESUME_PANEL_DEEP");
  const click = async (id) => { get(id).listeners.click(); await tick(); await tick(); await tick(); };
  return { get, calls, state, deepCalls, click, poll: async () => { await poll(); await tick(); } };
}

const view = (phase, extra = {}) => ({ phase, requestId: "deep-1", message: "", notes: [], progress: null, result: null, budget: null,
  canStop: ["outlining", "analyzing", "filling"].includes(phase), ...extra });

test("#674 one fill button: no separate deep entry or offer; the consent card says what is sent, to whom, and when", () => {
  const html = fs.readFileSync(path.join(root, "sidepanel.html"), "utf8");
  const fillView = html.slice(html.indexOf('id="fill-view"'), html.indexOf('id="fields-view"'));
  assert.ok(!/id="deep-button"|id="deep-offer"|深度分析本页/.test(fillView), "no 深度分析本页 button and no 常规填写效果不理想 offer");
  assert.match(fillView, /id="recipe-reanalyze"/, "重新识别 stays for a stale recipe");
  assert.match(fillView, /id="repeat-button"/, "辅助新增经历 stays");
  const consent = html.slice(html.indexOf('id="deep-consent"'), html.indexOf('id="deep-card"'));
  assert.match(consent, /常规填写没填全时/);
  assert.match(consent, /结构和字段名/);
  assert.match(consent, /强模型/);
  assert.match(consent, /不发送输入框里已有的内容/);
  assert.match(consent, /只填还空着的题/);
  assert.match(consent, /你确认后才点；不会提交、保存、删除或投递/);
  assert.match(consent, /最多调用 6 次模型/);
  assert.match(consent, /插件弹窗/);
  assert.match(consent, /id="deep-consent-confirm"[^>]*>同意<\/button>/);
  assert.match(consent, /id="deep-consent-cancel"[^>]*>不用了<\/button>/);
  const content = fs.readFileSync(path.join(root, "content.js"), "utf8");
  assert.ok(!/resume-pro-deep|深度分析本页<\/button>/.test(content), "the page's old overlay gets no deep-analysis entry");
});

test("#674 the page asks after a fill with gaps: the card shows and nothing is sent until the user answers", async () => {
  const ui = await sidePanel();
  ui.state.status = { ...ui.state.status, status: "已填写 2 个字段。", deepAsk: true, deepAskId: "ask-1" };
  await ui.poll();
  assert.equal(ui.get("deep-consent").hidden, false);
  assert.equal(ui.get("task-title").textContent, "接着深度分析？");
  assert.equal(ui.deepCalls().length, 0, "nothing goes to the page before the user answers");
  await ui.click("deep-consent-confirm");
  assert.deepEqual(ui.deepCalls().map(({ action, source }) => [action, source]), [["consent", "ask"]], "the page continues the fill it asked about");
});

test("#674 不用了 tells the page to remember the no; the card closes", async () => {
  const ui = await sidePanel();
  ui.state.status = { ...ui.state.status, deepAsk: true, deepAskId: "ask-1" };
  await ui.poll();
  ui.state.deepReply = () => { ui.state.status = { ...ui.state.status, deepAsk: false }; return { ok: true }; };
  await ui.click("deep-consent-cancel");
  assert.deepEqual(ui.deepCalls().map(({ action, source }) => [action, source]), [["decline", "ask"]]);
  assert.equal(ui.get("deep-consent").hidden, true);
});

test("#674 the 重新识别 card says what it is; its 不用了 only closes the card and remembers nothing", async () => {
  const ui = await sidePanel();
  ui.state.status = { ...ui.state.status, recipe: { saved: true, stale: true } };
  await ui.poll();
  await ui.click("recipe-reanalyze");
  assert.equal(ui.get("deep-consent").hidden, false);
  assert.match(ui.get("deep-consent-lead").textContent, /^重新识别/);
  assert.match(ui.get("deep-consent-choice").textContent, /「不用了」只关掉这张卡片/);
  assert.doesNotMatch(ui.get("deep-consent-fill").textContent, /只填还空着的题/, "a whole-page analysis asks before overwriting");
  await ui.click("deep-consent-cancel");
  assert.equal(ui.deepCalls().length, 0, "nothing is sent, so the follow-on setting is untouched");
  assert.equal(ui.get("deep-consent").hidden, true);
  ui.state.status = { ...ui.state.status, deepAsk: true, deepAskId: "ask-1" };
  await ui.poll();
  assert.match(ui.get("deep-consent-lead").textContent, /^常规填写没填全时/);
  assert.match(ui.get("deep-consent-choice").textContent, /不同意就只做常规填写/);
  assert.match(ui.get("deep-consent-fill").textContent, /只填还空着的题/);
});

test("#674 a follow-on run shows under its own title, with the normal fill as the step already done", async () => {
  const ui = await sidePanel();
  ui.state.status = { ...ui.state.status, busy: true, deep: view("analyzing", { auto: true, before: { filled: 3 }, message: "AI 正在分析页面结构…" }) };
  await ui.poll();
  assert.equal(ui.get("task-title").textContent, "接着深度分析");
  assert.match(ui.get("task-steps").innerHTML, /常规填写.*分析页面.*确认操作.*填写网页.*结束/);
  assert.doesNotMatch(ui.get("task-steps").innerHTML, /确认说明/);
  assert.equal(ui.get("deep-stop").hidden, false, "it can be stopped at any time");
  ui.state.status = { ...ui.state.status, busy: false, deep: view("completed", { auto: true, before: { filled: 3 },
    message: "常规填写已填 3 项，接着深度分析又填了 2 项。1 项没填上，请核对网页内容。", result: { fields: 4, filled: 2, unfilled: 1, unconfirmed: 0 }, budget: { used: 2, limit: 6 } }) };
  await ui.poll();
  assert.equal(ui.get("deep-message").textContent, "常规填写已填 3 项，接着深度分析又填了 2 项。1 项没填上，请核对网页内容。");
  assert.equal(ui.get("deep-meta").textContent, "深度分析调用模型 2 次。");
});

test("progress shows 停止 with the run's requestId; buttons lock while a run goes", async () => {
  const ui = await sidePanel();
  ui.state.status = { ...ui.state.status, busy: true, deep: view("analyzing", { message: "AI 正在分析页面结构…", progress: { part: 2, parts: 3 } }) };
  await ui.poll();
  assert.equal(ui.get("deep-card").hidden, false);
  assert.equal(ui.get("deep-message").textContent, "AI 正在分析页面结构…");
  assert.equal(ui.get("task-desc").textContent, "AI 正在分析页面结构（第 2/3 部分）");
  assert.equal(ui.get("deep-stop").hidden, false);
  assert.equal(ui.get("fill-button").disabled, true);
  assert.equal(ui.get("repeat-button").disabled, true);
  await ui.click("deep-stop");
  assert.deepEqual(ui.deepCalls().map(({ action, requestId }) => [action, requestId]), [["stop", "deep-1"]]);
});

test("finished runs show the result, notes and calls used, and can be dismissed or retried", async () => {
  const ui = await sidePanel();
  ui.state.status = { ...ui.state.status, deep: view("needs_action", { message: "需要先在网页上手动点击「编辑」", notes: ["页面太长"],
    budget: { used: 1, limit: 6 } }) };
  await ui.poll();
  assert.equal(ui.get("deep-stop").hidden, true);
  assert.equal(ui.get("deep-retry").hidden, false);
  assert.equal(ui.get("deep-dismiss").hidden, false);
  assert.equal(ui.get("deep-notes").hidden, false);
  assert.equal(ui.get("deep-meta").textContent, "本次共调用模型 1 次。");
  assert.equal(ui.get("deep-card").dataset.phase, "needs_action");
  await ui.click("deep-dismiss");
  assert.deepEqual(ui.deepCalls().map(({ action }) => action), ["dismiss"]);
  await ui.click("deep-retry");
  assert.deepEqual(ui.deepCalls().map(({ action }) => action), ["dismiss", "retry"], "重新分析 repeats the same kind of run in one step");
});

test("page data is cut to the fixed shape: unknown phases, long texts and stray keys never render", async () => {
  const ui = await sidePanel();
  ui.state.status = { ...ui.state.status, deep: { phase: "hacking", message: "x" } };
  await ui.poll();
  assert.equal(ui.get("deep-card").hidden, true);
  ui.state.status = { ...ui.state.status, deep: { ...view("failed"), message: "长".repeat(1000), notes: ["a", "b", "c", "d", 5],
    requestId: "<img src=x>", canStop: true, html: "<b>x</b>" } };
  await ui.poll();
  assert.equal(ui.get("deep-message").textContent.length, 300);
  assert.equal(ui.get("deep-notes").children.length, 3);
  assert.equal(ui.get("deep-stop").hidden, true, "a finished run cannot be stopped whatever the page says");
});

test("the panel reads and writes no storage for the consent", () => {
  const source = fs.readFileSync(path.join(root, "sidepanel.js"), "utf8");
  assert.doesNotMatch(source, /deepAnalysisConsent/);
});

// --- #225：预览与确认 -------------------------------------------------------------------------------

const preview = (extra = {}) => view("preview", { message: "确认后会依次点击下面的按钮", planId: "plan-7",
  plan: [{ text: "基本信息：编辑" }, { text: "教育经历：添加 ×1" }], canConfirm: true, canCancel: true, canStop: false, ...extra });

test("#225 the preview lists each step; 确认 carries the run and the plan it showed, 取消 the run", async () => {
  const ui = await sidePanel();
  ui.state.status = { ...ui.state.status, busy: true, deep: preview() };
  await ui.poll();
  assert.equal(ui.get("deep-plan").hidden, false);
  assert.deepEqual(ui.get("deep-plan").children.map((row) => row.textContent), ["基本信息：编辑", "教育经历：添加 ×1"]);
  assert.equal(ui.get("deep-confirm").hidden, false);
  assert.equal(ui.get("deep-confirm").textContent, "确认执行");
  assert.equal(ui.get("deep-cancel").hidden, false);
  assert.equal(ui.get("deep-stop").hidden, true);
  assert.equal(ui.get("task-exit").textContent, "取消");
  assert.equal(ui.get("fill-button").disabled, true, "the page is held while the plan waits");
  assert.match(ui.get("task-steps").innerHTML, /确认操作<\/li>/);
  await ui.click("deep-confirm");
  assert.deepEqual(ui.deepCalls().map(({ action, requestId, planId }) => [action, requestId, planId]), [["confirm", "deep-1", "plan-7"]]);
  await ui.click("deep-cancel");
  assert.deepEqual(ui.deepCalls().at(-1), { tabId: 9, type: "RESUME_PANEL_DEEP", action: "cancel", requestId: "deep-1" });
});

test("#225 hovering a step asks the page to outline it; leaving clears it; polling does not rebuild the list under the pointer", async () => {
  const ui = await sidePanel();
  ui.state.status = { ...ui.state.status, busy: true, deep: preview() };
  await ui.poll();
  const rows = ui.get("deep-plan").children;
  rows[1].listeners.mouseenter();
  rows[1].listeners.mouseleave();
  rows[0].listeners.focus();
  await tick();
  assert.deepEqual(ui.deepCalls().map(({ action, planId, index }) => [action, planId, index]),
    [["highlight", "plan-7", 1], ["highlight", "plan-7", -1], ["highlight", "plan-7", 0]]);
  await ui.poll();
  assert.equal(ui.get("deep-plan").children, rows, "the same rows stay while the same plan shows");
  ui.state.status = { ...ui.state.status, deep: preview({ planId: "plan-8" }) };
  await ui.poll();
  assert.notEqual(ui.get("deep-plan").children, rows, "a new plan gets new rows");
});

test("#225 only blocked adds: the button says 继续填写 and the notes explain why", async () => {
  const ui = await sidePanel();
  ui.state.status = { ...ui.state.status, busy: true, deep: preview({ plan: [], notes: ["教育经历需要新增 7 条，超过每次 5 条的上限"] }) };
  await ui.poll();
  assert.equal(ui.get("deep-plan").hidden, true);
  assert.equal(ui.get("deep-confirm").textContent, "继续填写");
  assert.equal(ui.get("deep-notes").hidden, false);
});

test("#225 acting shows the step and 停止; re-analysis says the actions are done", async () => {
  const ui = await sidePanel();
  ui.state.status = { ...ui.state.status, busy: true, deep: view("acting", { message: "正在执行 1/2：基本信息：编辑…", progress: { step: 1, steps: 2 }, canStop: true }) };
  await ui.poll();
  assert.equal(ui.get("task-desc").textContent, "正在执行第 1/2 步，每一步都核对网页变化");
  assert.equal(ui.get("deep-stop").hidden, false);
  assert.equal(ui.get("deep-confirm").hidden, true);
  ui.state.status = { ...ui.state.status, deep: view("analyzing", { progress: { part: 1, parts: 1, round: 2 } }) };
  await ui.poll();
  assert.equal(ui.get("task-desc").textContent, "操作已完成，AI 正在重新分析页面");
});

test("#225 a malformed plan never renders and cannot be confirmed", async () => {
  const ui = await sidePanel();
  ui.state.status = { ...ui.state.status, busy: true, deep: preview({ planId: "<b>", plan: [{ text: "x" }] }) };
  await ui.poll();
  assert.equal(ui.get("deep-confirm").hidden, true, "no valid plan id, no 确认");
  assert.equal(ui.get("deep-plan").hidden, true);
  ui.state.status = { ...ui.state.status, deep: preview({ plan: Array.from({ length: 12 }, () => ({ text: "编辑" })) }) };
  await ui.poll();
  assert.equal(ui.get("deep-plan").hidden, true, "more steps than a plan can hold");
  ui.state.status = { ...ui.state.status, deep: view("filling", { planId: "plan-7", plan: [{ text: "编辑" }], canConfirm: true }) };
  await ui.poll();
  assert.equal(ui.get("deep-confirm").hidden, true, "only a preview can be confirmed");
});

// --- #226 本站配方（侧栏说法：已记住本站填法）：侧栏只显示「有没有、是否过期」，删除和重新分析都交给页面；配方模式沿用同一张任务卡。
test("#226 the 已记住本站填法 row shows only when the page reports a saved recipe; stale is marked, stray data is ignored", async () => {
  const html = fs.readFileSync(path.join(root, "sidepanel.html"), "utf8");
  const fillView = html.slice(html.indexOf('id="fill-view"'), html.indexOf('id="fields-view"'));
  assert.match(fillView, /id="recipe-line"[^>]*hidden/);
  assert.match(fillView, /已记住本站填法<\/span><span id="recipe-state" class="chip chip--warn" hidden>可能已过期<\/span><button id="recipe-reanalyze"[^>]*>重新识别<\/button><button id="recipe-delete"[^>]*>忘掉<\/button>/);
  const ui = await sidePanel();
  assert.equal(ui.get("recipe-line").hidden, true);
  ui.state.status = { ...ui.state.status, recipe: { saved: true, stale: false, url: "https://jobs.example.test/x", fields: 9 } };
  await ui.poll();
  assert.equal(ui.get("recipe-line").hidden, false);
  assert.equal(ui.get("recipe-state").hidden, true, "没过期时只说「已记住本站填法」");
  ui.state.status = { ...ui.state.status, recipe: { saved: true, stale: true } };
  await ui.poll();
  assert.equal(ui.get("recipe-state").hidden, false);
  assert.equal(ui.get("recipe-state").textContent, "可能已过期");
  ui.state.status = { ...ui.state.status, recipe: { saved: "yes" } };
  await ui.poll();
  assert.equal(ui.get("recipe-line").hidden, true, "only an explicit saved: true shows the row");
  ui.state.status = { ...ui.state.status, recipe: { saved: true }, deep: view("analyzing") };
  await ui.poll();
  assert.equal(ui.get("recipe-line").hidden, true, "hidden while a deep run goes");
});

test("#226 删除 asks the page to delete this page's recipe; 重新识别 goes through the same consent (#674)", async () => {
  const ui = await sidePanel();
  ui.state.status = { ...ui.state.status, recipe: { saved: true, stale: false } };
  await ui.poll();
  await ui.click("recipe-delete");
  assert.deepEqual(ui.calls.filter((call) => call.type === "RESUME_PANEL_RECIPE").map(({ action }) => action), ["delete"]);
  await ui.click("recipe-reanalyze");
  assert.equal(ui.get("deep-consent").hidden, false, "without the consent it explains what is sent first");
  assert.equal(ui.get("task-title").textContent, "重新识别本页？");
  assert.equal(ui.deepCalls().length, 0);
  await ui.click("deep-consent-confirm");
  assert.deepEqual(ui.deepCalls().map(({ action, source }) => [action, source]), [["consent", undefined]], "重新识别 is a whole-page analysis, not the fill's follow-on");
  ui.state.status = { ...ui.state.status, deepConsent: true, recipe: { saved: true } };
  await ui.poll();
  await ui.click("recipe-reanalyze");
  assert.deepEqual(ui.deepCalls().map(({ action }) => action), ["consent", "start"]);
});

test("#226 recipe mode uses the same task card with its own title and steps, and says no page analysis was made", async () => {
  const ui = await sidePanel();
  ui.state.status = { ...ui.state.status, deep: view("preview", { mode: "recipe", planId: "plan-1", plan: [{ text: "基本信息：编辑" }], canConfirm: true, canCancel: true }) };
  await ui.poll();
  assert.equal(ui.get("task-title").textContent, "按本站填法填写");
  assert.match(ui.get("task-steps").innerHTML, /核对网页.*确认操作.*填写网页.*结束/);
  assert.doesNotMatch(ui.get("task-steps").innerHTML, /分析页面/);
  await ui.click("deep-confirm");
  assert.deepEqual(ui.deepCalls().map(({ action, planId }) => [action, planId]), [["confirm", "plan-1"]]);
  ui.state.status = { ...ui.state.status, deep: view("completed", { mode: "recipe", message: "按本站配方填写：已填写 2 项。", result: { fields: 2, filled: 2, unfilled: 0, unconfirmed: 0 },
    budget: { used: 1, limit: 6 } }) };
  await ui.poll();
  assert.equal(ui.get("deep-meta").textContent, "按本站填法填写，没有做页面分析；匹配简历调用模型 1 次。");
});

test("#674 the consent card stays up until the page saved the answer; a failed save leaves it there to answer again", async () => {
  for (const button of ["deep-consent-confirm", "deep-consent-cancel"]) {
    const ui = await sidePanel();
    ui.state.status = { ...ui.state.status, deepAsk: true, deepAskId: "ask-1" };
    await ui.poll();
    let answer;
    ui.state.deepReply = () => new Promise((resolve) => { answer = resolve; });
    ui.get(button).listeners.click();
    await tick();
    assert.equal(ui.get("deep-consent").hidden, false, `${button}: the card waits for the page`);
    assert.equal(ui.get(button).disabled, true, `${button}: no second answer while the first is on its way`);
    answer({ ok: false, error: "没能记住你的选择，请重试。", saveFailed: true });
    await tick(); await tick(); await tick();
    assert.equal(ui.get("deep-consent").hidden, false, `${button}: a failed save keeps the card`);
    assert.equal(ui.get(button).disabled, false);
    ui.state.deepReply = () => { ui.state.status = { ...ui.state.status, deepAsk: false }; return { ok: true }; };
    await ui.click(button);
    assert.equal(ui.get("deep-consent").hidden, true, `${button}: saved, so the card closes`);
  }

  const ui = await sidePanel();
  ui.state.status = { ...ui.state.status, recipe: { saved: true, stale: true } };
  await ui.poll();
  await ui.click("recipe-reanalyze");
  ui.state.deepReply = () => ({ ok: false, error: "没能记住你的选择，请重试。", saveFailed: true });
  await ui.click("deep-consent-confirm");
  assert.equal(ui.get("deep-consent").hidden, false, "the 重新识别 card does not come back by polling, so it must stay");
  ui.state.deepReply = () => ({ ok: true, requestId: "deep-2" });
  await ui.click("deep-consent-confirm");
  assert.equal(ui.get("deep-consent").hidden, true);
  assert.deepEqual(ui.deepCalls().map(({ action, source }) => [action, source]), [["consent", undefined], ["consent", undefined]]);
});

test("#674 重新分析 after the consent was turned off: the card says it continues the follow-on run, and agreeing retries that run", async () => {
  const ui = await sidePanel();
  ui.state.status = { ...ui.state.status, deep: view("failed", { auto: true, message: "常规填写已填 2 项。深度分析没有完成。" }) };
  await ui.poll();
  ui.state.deepReply = (message) => (message.action === "retry" ? { ok: false, error: "consent_required" } : { ok: true, requestId: "deep-2" });
  await ui.click("deep-retry");
  assert.equal(ui.get("deep-consent").hidden, false);
  assert.equal(ui.get("task-title").textContent, "重新分析？");
  assert.match(ui.get("deep-consent-fill").textContent, /只填还空着的题/, "the retried run still fills only empty questions");
  assert.match(ui.get("deep-consent-choice").textContent, /「不用了」只关掉这张卡片/);
  await ui.click("deep-consent-confirm");
  assert.deepEqual(ui.deepCalls().map(({ action, source }) => [action, source]), [["retry", undefined], ["consent", "retry"]]);

  const other = await sidePanel();
  other.state.status = { ...other.state.status, deep: view("failed", { auto: true }) };
  await other.poll();
  other.state.deepReply = () => ({ ok: false, error: "consent_required" });
  await other.click("deep-retry");
  await other.click("deep-consent-cancel");
  assert.deepEqual(other.deepCalls().map(({ action }) => action), ["retry"], "不用了 here only closes the card");
  assert.equal(other.get("deep-consent").hidden, true);
});

test("#674 the card answers only the entry that opened it: 重新识别 over an unanswered fill question is a whole-page analysis", async () => {
  const ui = await sidePanel();
  ui.state.status = { ...ui.state.status, deepAsk: true, deepAskId: "ask-1", recipe: { saved: true, stale: true } };
  await ui.poll();
  assert.equal(ui.get("task-title").textContent, "接着深度分析？");
  await ui.click("recipe-reanalyze");
  assert.equal(ui.get("task-title").textContent, "重新识别本页？");
  assert.match(ui.get("deep-consent-lead").textContent, /^重新识别/);
  assert.match(ui.get("deep-consent-choice").textContent, /「不用了」只关掉这张卡片/);
  await ui.poll();
  assert.equal(ui.get("task-title").textContent, "重新识别本页？", "polling does not turn it back into the fill's question");
  await ui.click("deep-consent-cancel");
  assert.equal(ui.deepCalls().length, 0, "不用了 only closes the card");
  assert.equal(ui.get("deep-consent").hidden, true);
  await ui.poll();
  assert.equal(ui.get("deep-consent").hidden, true, "the same unanswered question does not pop back after the user closed the card");

  await ui.click("recipe-reanalyze");
  await ui.click("deep-consent-confirm");
  assert.deepEqual(ui.deepCalls().map(({ action, source, askId }) => [action, source, askId]), [["consent", undefined, undefined]]);

  ui.state.status = { ...ui.state.status, deepAsk: true, deepAskId: "ask-2" };
  await ui.poll();
  assert.equal(ui.get("deep-consent").hidden, false, "a new fill's question shows again");
  assert.equal(ui.get("task-title").textContent, "接着深度分析？");
  ui.state.deepReply = () => ({ ok: true });
  await ui.click("deep-consent-confirm");
  assert.deepEqual(ui.deepCalls().at(-1).askId, "ask-2", "the answer names the question it answers");
  assert.equal(ui.deepCalls().at(-1).source, "ask");
});

test("#674 the card closes only when the page says ok; an expired question closes it with a note", async () => {
  for (const reply of [{ ok: false, error: "AI 正在填写，请稍候。" }, undefined, null]) {
    const ui = await sidePanel();
    ui.state.status = { ...ui.state.status, deepAsk: true, deepAskId: "ask-1" };
    await ui.poll();
    ui.state.deepReply = () => reply;
    await ui.click("deep-consent-confirm");
    assert.equal(ui.get("deep-consent").hidden, false, JSON.stringify(reply));
    assert.equal(ui.get("panel-toast").hidden, false, "the user is told it did not go through");
  }
  const ui = await sidePanel();
  ui.state.status = { ...ui.state.status, deepAsk: true, deepAskId: "ask-1" };
  await ui.poll();
  ui.state.deepReply = () => { ui.state.status = { ...ui.state.status, deepAsk: false, deepAskId: "" };
    return { ok: true, expired: true, message: "这次询问已失效：选择已记住，这次不接着分析。" }; };
  await ui.click("deep-consent-confirm");
  assert.equal(ui.get("deep-consent").hidden, true);
  assert.equal(ui.get("panel-toast").textContent, "这次询问已失效：选择已记住，这次不接着分析。");

  const page = await sidePanel();
  page.state.status = { ...page.state.status, recipe: { saved: true, stale: true } };
  await page.poll();
  await page.click("recipe-reanalyze");
  page.state.deepReply = () => undefined;
  await page.click("deep-consent-confirm");
  assert.equal(page.get("deep-consent").hidden, false, "no reply keeps the 重新识别 card too");
});

test("#674 重新分析 of a manual run has its own text, not the 重新识别 text", async () => {
  const ui = await sidePanel();
  ui.state.status = { ...ui.state.status, deep: view("failed", { auto: false, message: "深度分析没有完成。" }) };
  await ui.poll();
  ui.state.deepReply = () => ({ ok: false, error: "consent_required" });
  await ui.click("deep-retry");
  assert.equal(ui.get("task-title").textContent, "重新分析？");
  assert.match(ui.get("deep-consent-lead").textContent, /^重新分析/);
  assert.match(ui.get("deep-consent-fill").textContent, /会先问你/, "a manual run still asks before overwriting");
  assert.match(ui.get("deep-consent-choice").textContent, /「不用了」只关掉这张卡片/);
});

test("#674 closing the 重新识别 card skips only the question that was open when it opened", async () => {
  const ui = await sidePanel();
  ui.state.status = { ...ui.state.status, deepAsk: true, deepAskId: "ask-1", recipe: { saved: true, stale: true } };
  await ui.poll();
  await ui.click("recipe-reanalyze");
  ui.state.status = { ...ui.state.status, deepAsk: true, deepAskId: "ask-2" };
  await ui.poll();
  assert.equal(ui.get("task-title").textContent, "重新识别本页？");
  await ui.click("deep-consent-cancel");
  await ui.poll();
  assert.equal(ui.get("deep-consent").hidden, false, "a question that came up while the card was open still shows");
  assert.equal(ui.get("task-title").textContent, "接着深度分析？");
});

test("#674 an agreement the page saved but could not start keeps the card's source", async () => {
  const ui = await sidePanel();
  ui.state.status = { ...ui.state.status, deepAsk: true, deepAskId: "ask-1" };
  await ui.poll();
  ui.state.deepReply = () => ({ ok: false, error: "consent_required" });
  await ui.click("deep-consent-confirm");
  assert.equal(ui.get("deep-consent").hidden, false);
  assert.equal(ui.get("task-title").textContent, "接着深度分析？", "not turned into 重新识别");
  assert.equal(ui.get("panel-toast").hidden, false);
  ui.state.deepReply = () => ({ ok: true });
  await ui.click("deep-consent-confirm");
  assert.deepEqual(ui.deepCalls().map(({ action, source, askId }) => [action, source, askId]), [["consent", "ask", "ask-1"], ["consent", "ask", "ask-1"]]);

  const retry = await sidePanel();
  retry.state.status = { ...retry.state.status, deep: view("failed", { auto: true }) };
  await retry.poll();
  retry.state.deepReply = () => ({ ok: false, error: "consent_required" });
  await retry.click("deep-retry");
  await retry.click("deep-consent-confirm");
  assert.equal(retry.get("task-title").textContent, "重新分析？");
  assert.deepEqual(retry.deepCalls().map(({ action, source }) => [action, source]), [["retry", undefined], ["consent", "retry"]]);
});

test("#674 a completed run also offers 重新分析 (deferred adds are reached through it)", async () => {
  const ui = await sidePanel();
  ui.state.status = { ...ui.state.status, deep: view("completed", { message: "深度填写：AI 找到 2 个字段，已填写 2 项。", notes: ["网页上的经历条目比简历少（教育经历），这一次不再自动新增；填写完成后可以在侧栏点「重新分析」来新增。"] }) };
  await ui.poll();
  assert.equal(ui.get("deep-retry").hidden, false);
  await ui.click("deep-retry");
  assert.deepEqual(ui.deepCalls().map(({ action }) => action), ["retry"]);
});

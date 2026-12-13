// #710 自研日期文本框慢提交（AngularJS 自研组件的普通 text 日期框）：
// - 组件 A（hc-datetime-picker）：input 后带防抖才写入内部 model，失焦时按 model 提交，
//   防抖还没过就失焦会被清空。
// - 组件 B（hc-input-datetime）：input 只更新内部变量，失焦时只收纯数字日期（YYYY-MM-DD / YYYY/M/D / YYYYMMDD / YYYY-MM），
//   汉字、字母或点号分隔会被判格式不对并清空。
// 在 jsdom 里用事件和计时器模拟两种组件，不注入网页主世界，等待时间通过 deps 注入缩短。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { JSDOM } = require("jsdom");

const ROOT = path.join(__dirname, "..", "extension");
const SCRIPTS = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8")).content_scripts[0].js;

function layout(w) {
  const rectOf = (el) => {
    for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
      const css = w.getComputedStyle(node);
      if (node.hidden || css.display === "none" || css.visibility === "hidden") return null;
    }
    return { top: 10, left: 10, width: 300, height: 30, right: 310, bottom: 40, x: 10, y: 10, toJSON() { return this; } };
  };
  const empty = { top: 0, left: 0, width: 0, height: 0, right: 0, bottom: 0, x: 0, y: 0, toJSON() { return this; } };
  w.Element.prototype.getBoundingClientRect = function () { return rectOf(this) || empty; };
  w.Element.prototype.getClientRects = function () { const rect = rectOf(this); return rect ? [rect] : []; };
  w.Element.prototype.scrollIntoView = function () {};
  for (const side of ["Width", "Height"]) {
    Object.defineProperty(w.HTMLElement.prototype, `offset${side}`, {
      configurable: true,
      get() { return rectOf(this) ? (side === "Width" ? 300 : 30) : 0; }
    });
  }
}

function page(t, body, resume = [], { dateDebounceMs = 60, textCommitWaitMs = 10 } = {}) {
  const dom = new JSDOM(`<!doctype html><html><body><form>${body}</form></body></html>`,
    { runScripts: "outside-only", pretendToBeVisual: true, url: "https://forms.example.test/apply" });
  const w = dom.window;
  t.after(() => w.close());
  layout(w);
  Object.defineProperty(w.document, "readyState", { get: () => "loading", configurable: true });
  const listen = w.document.addEventListener.bind(w.document);
  w.document.addEventListener = (type, ...rest) => (type === "DOMContentLoaded" ? undefined : listen(type, ...rest));
  w.__RESUME_PRO_TEST__ = true;
  w.confirm = () => true;
  const answers = Object.fromEntries(resume);
  const template = { id: "t", name: "虚构模板", groups: [{ name: "教育经历", fields: resume.map(([key, value]) => ({ key, value })) }] };
  const data = {
    templates: [{ id: "t", name: "虚构模板", fieldCount: resume.length }],
    activeTemplate: template,
    profile: { values: {}, family: [], custom: [] },
    profileRevision: 0
  };
  const reports = [];
  w.chrome = {
    runtime: {
      id: "test-extension",
      getURL: (file) => `chrome-extension://test-extension/${file}`,
      getManifest: () => ({ version: "0.5.3" }),
      onMessage: { addListener() {} },
      sendMessage: async (message) => {
        if (message.type === "FEEDBACK_AUTO") { reports.push(message.report.diagnostics); return null; }
        if (message.type === "DESKTOP_RESUME_READ") return { status: "ok", data };
        if (["ENSURE_AI_HOST", "AI_HOST_READY"].includes(message.type)) return { ready: true };
        if (message.type === "AI_FILL") {
          const matches = message.formFields
            .filter((field) => answers[field.label] !== undefined)
            .map((field) => ({ fieldId: field.fieldId, value: answers[field.label] }));
          return {
            success: true,
            matches,
            diagnostics: { ruleMatches: 0, aiFields: message.formFields.length, aiMatches: matches.length, promptBytes: 100, errorCode: "none" }
          };
        }
        return {};
      }
    },
    storage: {
      local: { get: async () => ({}), set: async () => {} },
      session: { get: async () => ({}), set: async () => {} },
      onChanged: { addListener() {} }
    }
  };
  for (const file of SCRIPTS) w.eval(fs.readFileSync(path.join(ROOT, file), "utf8"));
  const helpers = w.ResumeProHighlightTest;
  helpers.setTextCommitWaitMs(textCommitWaitMs);
  helpers.setDateDebounceWaitMs(dateDebounceMs);
  helpers.setOverlayWindowMs?.(50);
  const ui = {
    status: { textContent: "", className: "" },
    diag: { value: "" },
    cancel: { hidden: true, disabled: false, onclick: null },
    fill: { disabled: false, textContent: "" }
  };
  const parts = {
    "#resume-pro-status": ui.status,
    "#resume-pro-diagnostics": { hidden: true, open: false },
    "#resume-pro-diagnostics-text": ui.diag,
    "#resume-pro-cancel-fill": ui.cancel,
    "#resume-pro-ai-fill": ui.fill
  };
  helpers.setShadowRoot({ querySelectorAll: () => [], querySelector: (selector) => parts[selector] || null });
  const input = (id) => w.document.getElementById(id);
  return {
    w, doc: w.document, ui, reports, helpers, input,
    set: (id, value, options = { fill: true }) => helpers.setElementValue({ kind: "element", element: input(id), controlKind: "text" }, value,
      undefined, undefined, undefined, options),
    operate: (id, value, options = {}) => helpers.operateControl({ kind: "element", element: input(id), controlKind: "text" }, value, options),
    reason: (id) => helpers.textFillFailureReason(input(id)),
    run: () => helpers.handleAiFillClick({ currentTarget: ui.fill })
  };
}

// 规范纯数字日期：只认 YYYY-MM-DD、YYYY/M/D、YYYYMMDD、YYYY-MM；格式配成 yyyy-MM / yyyyMM 时按对应格式输出。
function normalizeNumericDate(raw, format = "yyyy-MM-dd") {
  const s = String(raw ?? "").trim();
  let hit = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s)
    || /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(s)
    || /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  let y, m, d;
  if (hit) {
    [, y, m, d] = hit;
  } else {
    hit = /^(\d{4})-(\d{1,2})$/.exec(s) || /^(\d{4})(\d{2})$/.exec(s);
    if (!hit) return "";
    [, y, m] = hit;
    d = "01";
  }
  const yi = Number(y), mi = Number(m), di = Number(d);
  const real = new Date(Date.UTC(yi, mi - 1, di));
  if (yi < 1900 || yi > 2100 || real.getUTCFullYear() !== yi || real.getUTCMonth() !== mi - 1 || real.getUTCDate() !== di) return "";
  const mm = String(mi).padStart(2, "0");
  const dd = String(di).padStart(2, "0");
  return format === "yyyy-MM" ? `${y}-${mm}`
    : format === "yyyyMM" ? `${y}${mm}`
    : format === "yyyyMMdd" ? `${y}${mm}${dd}`
    : `${y}-${mm}-${dd}`;
}

// 假组件 A：模拟 hc-datetime-picker（ng-model-options debounce + blur 调 autoFillDate，顺便记录 change 与是否收到 Enter）。
function mountDebouncedDate(t, input, { debounceMs = 35, format = "yyyy-MM-dd", asyncBlur = false, debounceOnChange = false } = {}) {
  let model = input.value;
  let timer = null;
  const log = [];
  t.after(() => clearTimeout(timer));
  const schedule = (typed) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      model = typed;
      log.push(`debounce:${model}`);
    }, debounceMs);
  };
  const autoFillDate = (trigger) => {
    clearTimeout(timer);
    timer = null;
    log.push(`${trigger}:${model}`);
    if (!model) {
      input.value = "";
      return;
    }
    const normalized = normalizeNumericDate(model, format);
    model = normalized;
    input.value = normalized;
  };
  input.addEventListener("input", () => {
    const typed = input.value;
    log.push(`input:${typed}`);
    schedule(typed);
  });
  input.addEventListener("change", () => {
    const typed = input.value;
    log.push(`change:${typed}`);
    if (debounceOnChange) schedule(typed);
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.keyCode === 13) log.push(`keydown:${event.key}:${event.keyCode}:${event.which}`);
  });
  input.addEventListener("keyup", (event) => {
    if (event.keyCode === 13) {
      log.push(`keyup:${event.key}:${event.keyCode}:${event.which}`);
      autoFillDate("enter");
    }
  });
  input.addEventListener("blur", () => {
    if (asyncBlur) setTimeout(() => autoFillDate("blur"), 0);
    else autoFillDate("blur");
  });
  return { get model() { return model; }, log };
}

// 假组件 B：模拟 hc-input-datetime（input 只记内部变量，blur 时校验纯数字日期并规范写回，否则清空；顺便记录是否收到 Enter）。
function mountStrictDate(input, { format = "yyyy-MM-dd", asyncBlur = false } = {}) {
  let draft = input.value;
  let committed = input.value;
  const log = [];
  const commit = (trigger) => {
    const normalized = normalizeNumericDate(draft, format);
    log.push(`${trigger}:${draft}->${normalized}`);
    committed = normalized;
    draft = normalized;
    input.value = normalized;
  };
  input.addEventListener("input", () => {
    draft = input.value;
    log.push(`input:${draft}`);
  });
  input.addEventListener("keyup", (event) => {
    if (event.keyCode === 13) commit("enter");
  });
  input.addEventListener("blur", () => {
    if (asyncBlur) setTimeout(() => commit("blur"), 0);
    else commit("blur");
  });
  return { get committed() { return committed; }, log };
}

// 用 control-adapters（不传 retryDateText）模拟改动前的普通文本框写入，确认两种组件改动前都写不进。
function createBaselineOperator(w, { dateDebounceMs = 60, retryDateText = null, timeoutMs = 120, withSuggest = true, waitTextCommit = null } = {}) {
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  if (!withSuggest) w.ResumeProCustomControls = null;
  return w.ResumeProControls.create({
    helpers: w.ResumeProAIHelpers,
    timeoutMs,
    settleMs: 20,
    dateDebounceMs,
    isVisible: (el) => !el.closest("[hidden]"),
    normalizeText: (el, value) => String(value ?? ""),
    sameTextValue: (el, current, expected) => w.ResumeProHighlightTest.sameTextValue(el, current, expected),
    runTextLifecycle: async (el, value, sequential, guard, didWrite, opts = {}) => {
      el.focus();
      await tick();
      if (!guard()) return false;
      const setter = Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, "value").set;
      didWrite();
      setter.call(el, value);
      el.dispatchEvent(new w.Event("input", { bubbles: true }));
      if (opts?.deferChange) {
        await tick();
        if (!guard()) return false;
      }
      el.dispatchEvent(new w.Event("change", { bubbles: true }));
      await tick();
      if (!guard()) return false;
      el.blur();
      return true;
    },
    waitTextCommit: waitTextCommit || (() => new Promise((resolve) => setTimeout(resolve, 10))),
    inspectText: (el, expected, committed) => (
      (el.value === expected || w.ResumeProHighlightTest.sameTextValue(el, el.value, expected))
        ? { ok: true, reason: "" }
        : { ok: false, reason: committed ? "value_reverted" : "value_not_committed" }
    ),
    replayFocusBlur: async () => {},
    prefersSequential: () => false,
    dispatchTextInput: (el, data) => el.dispatchEvent(new w.InputEvent("input", { bubbles: true, inputType: "insertText", data: String(data ?? "") })),
    ...(retryDateText ? { retryDateText } : {})
  });
}

test("#710 component A (debounced hc-datetime-picker): fails before retry, succeeds after waiting debounce + blur", async (t) => {
  const html = `<div class="form-item field-begin_date"><label for="start">开始日期</label>
    <div class="hc-datetime-picker"><input id="start" class="ui-input-inner" placeholder="请输入开始日期"></div></div>`;

  // 改动前：没有日期慢提交重试时，写完马上 blur，防抖没过、model 为空，框被清空。
  const before = page(t, html, [], { dateDebounceMs: 60 });
  const beforeComp = mountDebouncedDate(t, before.input("start"), { debounceMs: 35 });
  const baseline = createBaselineOperator(before.w, { withSuggest: false });
  const oldResult = await baseline.operate({ kind: "element", element: before.input("start"), controlKind: "text" }, "2020-09-01");
  assert.equal(oldResult.ok, false);
  assert.equal(oldResult.reason, "value_not_committed");
  assert.equal(before.input("start").value, "");
  assert.equal(beforeComp.model, "");

  // 即使保留 suggest，资料为「2019.09」时改动前仍因未换数字写法而写不进。
  const beforeWithSuggest = page(t, html, [], { dateDebounceMs: 60 });
  const beforeSuggestComp = mountDebouncedDate(t, beforeWithSuggest.input("start"), { debounceMs: 35 });
  const baselineSuggest = createBaselineOperator(beforeWithSuggest.w, { timeoutMs: 80 });
  const oldDotResult = await baselineSuggest.operate({ kind: "element", element: beforeWithSuggest.input("start"), controlKind: "text" }, "2019.09");
  assert.equal(oldDotResult.ok, false);
  assert.equal(oldDotResult.reason, "value_not_committed");
  assert.equal(beforeWithSuggest.input("start").value, "");
  assert.equal(beforeSuggestComp.model, "");

  // 改动后：聚焦 -> 原生 setter 写值 -> input -> 等过防抖 -> change -> blur，不派发键盘按键，成功提交。
  // 即使组件在 change 上也会重新开启防抖计时器，因 change 发生在防抖落地之后，model 已有值，失焦仍正常提交。
  const started = Date.now();
  const after = page(t, html, [], { dateDebounceMs: 65 });
  const afterComp = mountDebouncedDate(t, after.input("start"), { debounceMs: 35, debounceOnChange: true });
  assert.equal(await after.set("start", "2020-09-01"), true, after.reason("start"));
  assert.equal(after.input("start").value, "2020-09-01");
  assert.equal(afterComp.model, "2020-09-01");
  assert.equal(after.reason("start"), "");
  assert.ok(Date.now() - started < 800, "debounce wait was shortened via deps");

  // 验证事件顺序：第二次 input -> 防抖落地 -> change -> blur，全程无 keydown/keyup Enter。
  const debounceAt = afterComp.log.lastIndexOf("debounce:2020-09-01");
  const lastChangeAt = afterComp.log.lastIndexOf("change:2020-09-01");
  const lastBlurAt = afterComp.log.lastIndexOf("blur:2020-09-01");
  assert.ok(debounceAt >= 0, afterComp.log.join(", "));
  assert.ok(lastChangeAt > debounceAt, afterComp.log.join(", "));
  assert.ok(lastBlurAt > lastChangeAt, afterComp.log.join(", "));
  assert.equal(afterComp.log.some((entry) => entry.startsWith("keydown:") || entry.startsWith("keyup:") || entry.startsWith("enter:")), false,
    afterComp.log.join(", "));
});

test("#710 component B (hc-input-datetime): rejects Chinese/English/dotted text before retry, commits numeric rewrite after retry", async (t) => {
  const html = `<div class="form-item"><label for="d1">开始日期</label><input id="d1" class="ui-input-inner" placeholder="请输入开始日期"></div>
    <div class="form-item"><label for="d2">毕业时间</label><input id="d2" class="ui-input-inner" placeholder="请输入毕业时间"></div>
    <div class="form-item"><label for="d3">开始时间</label><input id="d3" class="ui-input-inner" placeholder="请输入开始时间"></div>
    <div class="form-item"><label for="d4">结束时间</label><input id="d4" class="ui-input-inner" placeholder="请输入结束时间"></div>`;

  // 改动前：带汉字、字母或点号的写法被判格式不对并清空。
  const before = page(t, html, [], { dateDebounceMs: 30 });
  const b1 = mountStrictDate(before.input("d1"));
  const b2 = mountStrictDate(before.input("d2"));
  const baseline = createBaselineOperator(before.w);
  for (const [id, raw, comp] of [["d1", "2019年9月", b1], ["d2", "Sep 2020", b2]]) {
    const res = await baseline.operate({ kind: "element", element: before.input(id), controlKind: "text" }, raw);
    assert.equal(res.ok, false, raw);
    assert.equal(res.reason, "value_not_committed", raw);
    assert.equal(before.input(id).value, "", raw);
    assert.equal(comp.committed, "", raw);
  }

  // 改动后：四种写法（2019.09、2019年9月、2020年9月1日、Sep 2020）都重写成数字横线写法并成功提交。
  const after = page(t, html, [], { dateDebounceMs: 25 });
  const c1 = mountStrictDate(after.input("d1"));
  const c2 = mountStrictDate(after.input("d2"));
  const c3 = mountStrictDate(after.input("d3"));
  const c4 = mountStrictDate(after.input("d4"));
  const cases = [
    ["d1", "2019.09", "2019-09-01", c1],
    ["d2", "2019年9月", "2019-09-01", c2],
    ["d3", "2020年9月1日", "2020-09-01", c3],
    ["d4", "Sep 2020", "2020-09-01", c4]
  ];
  for (const [id, raw, expected, comp] of cases) {
    assert.equal(await after.set(id, raw), true, `${raw}: ${after.reason(id)}`);
    assert.equal(after.input(id).value, expected, raw);
    assert.equal(comp.committed, expected, raw);
  }
});

test("#710 retry dispatches change before blur so change-only date components commit (and aborts on change overlay/cancel)", async (t) => {
  // 假组件 C：input 过滤汉字与字母，仅在 change 时存入内部 model，blur 时将框恢复成 model（空则清空）。
  const mountChangeCommitDate = (input, { listenChange = true } = {}) => {
    let model = input.value;
    let changeBubbled = false;
    input.addEventListener("input", () => {
      input.value = input.value.replace(/[\u4e00-\u9fa5a-z]/gi, "");
    });
    if (listenChange) {
      input.addEventListener("change", (event) => {
        if (event.bubbles) changeBubbled = true;
        if (/^\d{4}-\d{2}-\d{2}$/.test(input.value)) model = input.value;
      });
    }
    input.addEventListener("blur", () => {
      input.value = model;
    });
    return { get model() { return model; }, get changeBubbled() { return changeBubbled; } };
  };

  const html = `<div class="form-item"><label for="with-ch">毕业时间</label><input id="with-ch" placeholder="请输入毕业时间"></div>
    <div class="form-item"><label for="no-ch">开始日期</label><input id="no-ch" placeholder="请输入开始日期"></div>`;
  const p = page(t, html, [], { dateDebounceMs: 25 });
  const withCh = mountChangeCommitDate(p.input("with-ch"), { listenChange: true });
  const noCh = mountChangeCommitDate(p.input("no-ch"), { listenChange: false });

  // 首次写入「2019年9月」被过滤成 20199 失败；重试写 2019-09-01 后补发 change（bubbles: true），model 存入并判写上。
  assert.equal(await p.set("with-ch", "2019年9月"), true, p.reason("with-ch"));
  assert.equal(withCh.model, "2019-09-01");
  assert.equal(withCh.changeBubbled, true);
  assert.equal(p.input("with-ch").value, "2019-09-01");

  // 对照：拿掉 change 监听时 model 保持为空，失焦清空后不会判成写上。
  assert.equal(await p.set("no-ch", "2019年9月"), false);
  assert.equal(noCh.model, "");
  assert.equal(p.input("no-ch").value, "");
  assert.equal(p.reason("no-ch"), "value_not_committed");

  // 派发 change 时冒出新弹层：失焦后判失败、恢复首次判定且不走 #528。
  const pChOverlay = page(t, `<div class="form-item"><label for="d">毕业时间</label><input id="d"></div>`, [], { dateDebounceMs: 25 });
  const ovEl = pChOverlay.input("d");
  let ovModel = "";
  let ovAcc = "";
  let ovBlurs = 0;
  const ovChanges = [];
  ovEl.addEventListener("input", () => {
    const v = ovEl.value;
    ovModel = "";
    pChOverlay.w.setTimeout(() => { ovModel = v; }, 0);
  });
  ovEl.addEventListener("change", () => {
    ovChanges.push(ovModel);
    if (ovChanges.length === 2) {
      const listbox = pChOverlay.doc.createElement("div");
      listbox.setAttribute("role", "listbox");
      listbox.innerHTML = `<div role="option">2019-10-01</div>`;
      pChOverlay.doc.body.append(listbox);
    } else {
      ovAcc = ovModel;
    }
  });
  ovEl.addEventListener("blur", () => {
    ovBlurs += 1;
    if (ovBlurs === 1) pChOverlay.w.setTimeout(() => { ovEl.value = ovAcc; }, 0);
  });
  const ovRes = await pChOverlay.operate("d", "2019.09", { fill: true, prepare: true });
  assert.equal(ovRes.ok, false);
  assert.equal(ovRes.reason, "value_reverted");
  assert.equal(ovRes.observed.after, "empty");
  assert.equal(ovBlurs, 2);
  assert.deepEqual(ovChanges, ["", "2019-09-01"]);

  // 派发 change 时用户取消：立刻返回 cancelled，不再执行重试失焦。
  const pCancel = page(t, `<div class="form-item"><label for="d">毕业时间</label><input id="d"></div>`, [], { dateDebounceMs: 20 });
  const cEl = pCancel.input("d");
  let active = true;
  let cChanges = 0;
  let cBlurs = 0;
  cEl.addEventListener("change", () => {
    cChanges += 1;
    if (cChanges === 2) active = false;
  });
  cEl.addEventListener("blur", () => {
    cBlurs += 1;
    if (cBlurs === 1) cEl.value = "";
  });
  const cOp = createBaselineOperator(pCancel.w, {
    dateDebounceMs: 20,
    withSuggest: false,
    retryDateText: () => ({ value: "2020-09-01" })
  });
  const cRes = await cOp.operate({ kind: "element", element: cEl, controlKind: "text" }, "2020-09-01", {
    prepare: true,
    isCurrent: () => active
  });
  assert.equal(cRes.ok, false);
  assert.equal(cRes.reason, "cancelled");
  assert.equal(cChanges, 2);
  assert.equal(cBlurs, 1);
});

test("#710 dayDefaulted follows formatDateText semantics and stays off when component truncates to yyyy-MM", async (t) => {
  const html = `<div class="form-item"><label for="start">开始日期</label><input id="start" class="ui-input-inner" placeholder="请输入开始日期"></div>
    <div class="form-item"><label for="end">毕业时间</label><input id="end" class="ui-input-inner" placeholder="请输入毕业时间"></div>`;

  // yyyy-MM-dd：两项年月资料都按 1 日补齐，状态栏说明 2 项按 1 日填写。
  const pDay = page(t, html, [["开始日期", "2019.09"], ["毕业时间", "2023年6月"]], { dateDebounceMs: 55 });
  mountDebouncedDate(t, pDay.input("start"), { debounceMs: 25, format: "yyyy-MM-dd" });
  mountStrictDate(pDay.input("end"), { format: "yyyy-MM-dd" });
  const rDay = await pDay.run();
  assert.equal(rDay.filledCount, 2);
  assert.equal(pDay.input("start").value, "2019-09-01");
  assert.equal(pDay.input("end").value, "2023-06-01");
  assert.equal(pDay.ui.status.textContent, "已填写 2 个字段（2 项日期资料里只有年月，已按 1 日填写）。");

  // yyyy-MM：页面截去日只留 2019-09 / 2023-06，按日期比对仍算写上，且不误报「已按 1 日填写」。
  const pMonth = page(t, html, [["开始日期", "2019.09"], ["毕业时间", "2023年6月15日"]], { dateDebounceMs: 55 });
  mountDebouncedDate(t, pMonth.input("start"), { debounceMs: 25, format: "yyyy-MM" });
  mountStrictDate(pMonth.input("end"), { format: "yyyy-MM" });
  const rMonth = await pMonth.run();
  assert.equal(rMonth.filledCount, 2);
  assert.equal(pMonth.input("start").value, "2019-09");
  assert.equal(pMonth.input("end").value, "2023-06");
  assert.equal(pMonth.ui.status.textContent, "已填写 2 个字段。");
});

test("#710 placeholder format is respected during retry (and Chinese placeholder switches to dashes)", async (t) => {
  const html = `<div class="form-item"><label for="ym">开始日期</label><input id="ym" placeholder="YYYY-MM"></div>
    <div class="form-item"><label for="slash">毕业时间</label><input id="slash" placeholder="YYYY/MM/DD"></div>
    <div class="form-item"><label for="zh">出生年月</label><input id="zh" placeholder="YYYY年MM月"></div>`;
  const p = page(t, html, [], { dateDebounceMs: 55 });
  const cYm = mountDebouncedDate(t, p.input("ym"), { debounceMs: 25, format: "yyyy-MM" });
  const cSlash = mountStrictDate(p.input("slash"), { format: "yyyy-MM-dd" });
  const cZh = mountStrictDate(p.input("zh"), { format: "yyyy-MM" });

  assert.equal(await p.set("ym", "2019.09"), true, p.reason("ym"));
  assert.equal(p.input("ym").value, "2019-09");
  assert.ok(cYm.log.includes("input:2019-09"));

  assert.equal(await p.set("slash", "2023年6月1日"), true, p.reason("slash"));
  assert.equal(p.input("slash").value, "2023-06-01");
  // 重写时按占位写的是 2023/06/01，组件规范回 2023-06-01，按日期核对通过。
  assert.ok(cSlash.log.includes("input:2023/06/01"), cSlash.log.join(", "));

  assert.equal(await p.set("zh", "1998-06"), true, p.reason("zh"));
  assert.equal(p.input("zh").value, "1998-06");
  // 占位是中文年月，第一次写 1998年06月被拒，重试改写横线 1998-06 并成功提交。
  assert.ok(cZh.log.includes("input:1998-06"), cZh.log.join(", "));
});

test("#710 date class shape within 4 single-input ancestors triggers retry without altering first write or shared sameTextValue", async (t) => {
  const html = `<div class="field-begin_date"><div class="wrap-1"><div class="wrap-2"><div class="wrap-3">
      <input id="by-class" class="ui-input-inner" placeholder="请输入"></div></div></div></div>
    <div class="hc-datetime-picker"><label for="keep-day">备注</label><input id="keep-day" placeholder="如 2020.09"></div>
    <div class="field-begin_date"><div class="w1"><div class="w2"><div class="w3"><div class="w4">
      <input id="too-deep" class="ui-input-inner" placeholder="请输入"></div></div></div></div></div>
    <div class="field-begin_date"><input id="sibling-a" placeholder="请输入"><input id="sibling-b" placeholder="请输入"></div>
    <div class="candidate-field"><input id="cand" placeholder="请输入"></div>`;
  const p = page(t, html, [], { dateDebounceMs: 55 });
  mountDebouncedDate(t, p.input("by-class"), { debounceMs: 25, format: "yyyy-MM" });
  const deep = mountDebouncedDate(t, p.input("too-deep"), { debounceMs: 25 });
  const sib = mountDebouncedDate(t, p.input("sibling-a"), { debounceMs: 25 });
  const cand = mountDebouncedDate(t, p.input("cand"), { debounceMs: 25 });

  // 4 层以内且只装着它一个输入框：识别为日期框，重试成功（含页面截成 yyyy-MM 的按日期核对），且结束复核通过。
  assert.equal(await p.set("by-class", "2019年9月"), true, p.reason("by-class"));
  assert.equal(p.input("by-class").value, "2019-09");
  // 共用 sameTextValue 仍只看 isDateLikeText，不因祖先类名改变常规比对。
  assert.equal(p.helpers.sameTextValue(p.input("by-class"), "2019-09", "2019-09-01"), false);

  // 一键填写全流程里仅靠祖先类名识别并截成 yyyy-MM 的框，结束前 recheckVerifiedControls 也通过。
  const pRun = page(t, `<div class="field-begin_date"><label for="start-only">开始</label>
    <div class="hc-datetime-picker"><input id="start-only" class="ui-input-inner" placeholder="请输入"></div></div>`,
    [["开始", "2019年9月"]], { dateDebounceMs: 55 });
  mountDebouncedDate(t, pRun.input("start-only"), { debounceMs: 25, format: "yyyy-MM" });
  const runRes = await pRun.run();
  assert.equal(runRes.filledCount, 1);
  assert.equal(pRun.input("start-only").value, "2019-09");

  // 祖先是 hc-datetime-picker、占位「如 2020.09」、标签不带日期词：不改变首次写入，原样写 2024-06-15 不丢日。
  assert.equal(await p.set("keep-day", "2024-06-15"), true, p.reason("keep-day"));
  assert.equal(p.input("keep-day").value, "2024-06-15");

  // 超过 4 层、多输入框祖先、类名只有 candidate 的，都不触发日期重试。
  for (const [id, comp] of [["too-deep", deep], ["sibling-a", sib], ["cand", cand]]) {
    assert.equal(await p.set(id, "2019年9月"), false, id);
    assert.equal(comp.log.includes("input:2019-09-01"), false, `${id} should not trigger date retry: ${comp.log.join(", ")}`);
  }
});

test("#710 followUpDate keeps DATE_TEXT_HINT behavior, and compact digits like 200012 or impossible dates never trigger date retry", async (t) => {
  const html = `<div class="form-item"><label for="follow">下次跟进</label><input id="follow" name="followUpDate"></div>
    <div class="form-item"><label for="salary">兼职年薪</label><input id="salary" name="partTimeSalary"></div>
    <div class="form-item"><label for="bad">开始日期</label><input id="bad"></div>`;
  const p = page(t, html, [], { dateDebounceMs: 40 });
  // followUpDate：页面把 2020.09 改成 2020-09，沿用原有 DATE_TEXT_HINT 判为写上。
  p.input("follow").addEventListener("blur", () => {
    if (p.input("follow").value === "2020.09") p.input("follow").value = "2020-09";
  });
  assert.equal(await p.set("follow", "2020.09"), true, p.reason("follow"));
  assert.equal(p.input("follow").value, "2020-09");

  // 兼职年薪（name 含 time）：2000.12 和 200012 都不看 name/id，均不触发日期重试。
  const salaryWrites = [];
  p.input("salary").addEventListener("input", () => {
    salaryWrites.push(p.input("salary").value);
    const cleaned = p.input("salary").value.replace(/[^\d.]/g, "");
    const [whole, frac] = cleaned.split(".");
    p.input("salary").value = whole
      ? `${Number(whole).toLocaleString("en-US")}${frac !== undefined ? `.${frac}` : ""}`
      : "";
  });
  assert.equal(await p.set("salary", "2000.12"), false);
  assert.equal(p.input("salary").value, "2,000.12");
  p.input("salary").value = "";
  assert.equal(await p.set("salary", "200012"), false);
  assert.deepEqual(salaryWrites, ["2000.12", "200012"]);
  assert.equal(p.input("salary").value, "200,012");

  // 非法日历日（2021-02-31）：不触发日期重试（仅有首次直接写入，无第二次直接写入）。
  let badDirectInputs = 0;
  let badSawKeydown = false;
  p.input("bad").addEventListener("keydown", () => { badSawKeydown = true; });
  p.input("bad").addEventListener("input", () => {
    if (!badSawKeydown) badDirectInputs += 1;
    badSawKeydown = false;
  });
  p.input("bad").addEventListener("blur", () => {
    p.input("bad").value = "";
  });
  assert.equal(await p.set("bad", "2021-02-31"), false);
  assert.equal(badDirectInputs, 1);

  // 对比：仅靠占位「请输入毕业时间」或仅靠题目「毕业时间」（无 name/id）仍正常触发日期重试。
  const pHint = page(t, `<div class="form-item"><input id="ph-only" placeholder="请输入毕业时间"></div>
    <div class="form-item"><label for="lbl-only">毕业时间</label><input id="lbl-only"></div>`, [], { dateDebounceMs: 55 });
  mountDebouncedDate(t, pHint.input("ph-only"), { debounceMs: 25 });
  mountStrictDate(pHint.input("lbl-only"));
  assert.equal(await pHint.set("ph-only", "2019年9月"), true, pHint.reason("ph-only"));
  assert.equal(pHint.input("ph-only").value, "2019-09-01");
  assert.equal(await pHint.set("lbl-only", "2019.09"), true, pHint.reason("lbl-only"));
  assert.equal(pHint.input("lbl-only").value, "2019-09-01");
});

test("#710 salary/amount fields (Part-time salary, Overtime pay, full-time variants, and example placeholders) never enter date retry", async (t) => {
  const html = `<div class="form-item"><label for="pt-sal">Part-time salary</label><input id="pt-sal"></div>
    <div class="form-item"><label for="ft-pay">Full time pay</label><input id="ft-pay"></div>
    <div class="form-item"><label for="pt-joined">parttime bonus</label><input id="pt-joined"></div>
    <div class="form-item"><label for="ot-pay">Overtime pay</label><input id="ot-pay"></div>
    <div class="form-item"><label for="ot-ex">Overtime pay</label><input id="ot-ex" placeholder="如：2000.12"></div>
    <div class="form-item"><label for="pts-ex">兼职年薪</label><input id="pts-ex" name="partTimeSalary" placeholder="如：2000.12"></div>
    <div class="form-item"><label for="fmt-only">备注</label><input id="fmt-only" placeholder="YYYY-MM-DD"></div>
    <div class="form-item"><label for="pt-date">Part-time start date</label><input id="pt-date"></div>
    <div class="form-item"><label for="dob">Date of birth</label><input id="dob"></div>
    <div class="form-item"><label for="bday">Birthday</label><input id="bday"></div>`;
  const p = page(t, html, [], { dateDebounceMs: 45 });

  // Part-time salary、Full time pay、parttime bonus、Overtime pay（含带示例占位）、
  // 以及仅靠 name=partTimeSalary + 示例占位「如：2000.12」：首次被拒时均不触发日期重试，也不写入 2000-12-01。
  for (const id of ["pt-sal", "ft-pay", "pt-joined", "ot-pay", "ot-ex", "pts-ex"]) {
    const el = p.input(id);
    const writes = [];
    let sawKeydown = false;
    let directInputs = 0;
    el.addEventListener("keydown", () => { sawKeydown = true; });
    el.addEventListener("input", () => {
      writes.push(el.value);
      if (!sawKeydown) directInputs += 1;
      sawKeydown = false;
    });
    el.addEventListener("blur", () => {
      el.value = "";
    });
    assert.equal(await p.set(id, "2000.12"), false, id);
    assert.equal(directInputs, 1, `${id} should not enter date retry`);
    assert.equal(writes.includes("2000-12-01"), false, `${id} writes: ${writes.join(", ")}`);
  }

  // 对比：明确写出格式的占位（YYYY-MM-DD）和带独立英文日期词的 Part-time start date / Date of birth / Birthday 照旧放行重试。
  mountDebouncedDate(t, p.input("fmt-only"), { debounceMs: 20 });
  mountStrictDate(p.input("pt-date"));
  mountStrictDate(p.input("dob"));
  mountStrictDate(p.input("bday"));
  assert.equal(await p.set("fmt-only", "2020年9月"), true, p.reason("fmt-only"));
  assert.equal(p.input("fmt-only").value, "2020-09-01");
  assert.equal(await p.set("pt-date", "2020.09"), true, p.reason("pt-date"));
  assert.equal(p.input("pt-date").value, "2020-09-01");
  assert.equal(await p.set("dob", "1998.06"), true, p.reason("dob"));
  assert.equal(p.input("dob").value, "1998-06-01");
  assert.equal(await p.set("bday", "1998年6月15日"), true, p.reason("bday"));
  assert.equal(p.input("bday").value, "1998-06-15");
});

test("#710 date retry dispatches zero Enter events (including capturing listeners on form and document) while components commit on blur", async (t) => {
  const html = `<div class="form-item"><label for="start">开始日期</label>
      <div class="hc-datetime-picker"><input id="start" class="ui-input-inner" placeholder="请输入开始日期"></div></div>
    <div class="form-item"><label for="end">毕业时间</label>
      <input id="end" class="ui-input-inner" placeholder="请输入毕业时间"></div>`;
  const p = page(t, html, [], { dateDebounceMs: 55 });
  const form = p.doc.querySelector("form");
  const enterEvents = [];
  let submits = 0;
  form.requestSubmit = () => { submits += 1; };
  const recordEnter = (target, phase) => (event) => {
    if (event.key === "Enter" || event.keyCode === 13 || event.which === 13 || event.charCode === 13) {
      enterEvents.push(`${target}:${phase}:${event.type}`);
      if (target === "form" && event.type === "keydown") form.requestSubmit();
    }
  };
  p.doc.addEventListener("keydown", recordEnter("document", "capture"), true);
  p.doc.addEventListener("keypress", recordEnter("document", "capture"), true);
  p.doc.addEventListener("keyup", recordEnter("document", "capture"), true);
  form.addEventListener("keydown", recordEnter("form", "capture"), true);
  form.addEventListener("keypress", recordEnter("form", "capture"), true);
  form.addEventListener("keyup", recordEnter("form", "capture"), true);
  form.addEventListener("keydown", recordEnter("form", "bubble"), false);
  form.addEventListener("keypress", recordEnter("form", "bubble"), false);
  form.addEventListener("keyup", recordEnter("form", "bubble"), false);

  const compA = mountDebouncedDate(t, p.input("start"), { debounceMs: 25 });
  const compB = mountStrictDate(p.input("end"));
  assert.equal(await p.set("start", "2019年9月"), true, p.reason("start"));
  assert.equal(p.input("start").value, "2019-09-01");
  assert.equal(compA.model, "2019-09-01");

  assert.equal(await p.set("end", "2020年9月1日"), true, p.reason("end"));
  assert.equal(p.input("end").value, "2020-09-01");
  assert.equal(compB.committed, "2020-09-01");
  assert.ok(compB.log.some((entry) => entry.startsWith("blur:2020-09-01->2020-09-01")), compB.log.join(", "));
  assert.equal(compB.log.some((entry) => entry.startsWith("enter:")), false, compB.log.join(", "));
  assert.deepEqual(enterEvents, []);
  assert.equal(submits, 0);
});

test("#710 retry verifies against the original resume date (not the rewritten month-only string) both immediately and on recheck", async (t) => {
  // 占位「YYYY年MM月」、资料 2024-06-15 -> 重写成 2024-06，但组件擅自补成 2024-06-01：日与资料 15 不符，即时核对必须判失败。
  const pWrongDay = page(t, `<div class="form-item"><label for="d">开始日期</label><input id="d" placeholder="YYYY年MM月"></div>`,
    [], { dateDebounceMs: 25 });
  const wrongComp = mountStrictDate(pWrongDay.input("d"), { format: "yyyy-MM-dd" });
  assert.equal(await pWrongDay.set("d", "2024-06-15"), false);
  assert.equal(pWrongDay.reason("d"), "value_not_committed");
  assert.ok(wrongComp.log.some((entry) => entry.includes("2024-06->2024-06-01")), wrongComp.log.join(", "));

  // 同一场景若组件提交 2024-06，随后在复核前页面改回正确的 2024-06-15：延后复核（checks）判通过。
  const pFixDay = page(t, `<div class="form-item"><label for="d">开始日期</label><input id="d" placeholder="YYYY年MM月"></div>
    <div class="form-item"><label for="note">补充说明</label><input id="note"></div>`,
    [["开始日期", "2024-06-15"], ["补充说明", "无"]], { dateDebounceMs: 25 });
  mountStrictDate(pFixDay.input("d"), { format: "yyyy-MM" });
  let sawFixedMonth = false;
  pFixDay.input("note").addEventListener("focus", () => {
    if (pFixDay.input("d").value === "2024-06") {
      sawFixedMonth = true;
      pFixDay.input("d").value = "2024-06-15";
    }
  });
  const rFix = await pFixDay.run();
  assert.equal(sawFixedMonth, true);
  assert.equal(rFix.filledCount, 2);
  assert.equal(pFixDay.input("d").value, "2024-06-15");

  // 相反，随后页面把 2024-06 改成错误的 2024-06-01：延后复核（checks）必须判失败（value_reverted）。
  const pBreakDay = page(t, `<div class="form-item"><label for="d">开始日期</label><input id="d" placeholder="YYYY年MM月"></div>
    <div class="form-item"><label for="note">补充说明</label><input id="note"></div>`,
    [["开始日期", "2024-06-15"], ["补充说明", "无"]], { dateDebounceMs: 25 });
  mountStrictDate(pBreakDay.input("d"), { format: "yyyy-MM" });
  let sawBrokenMonth = false;
  pBreakDay.input("note").addEventListener("focus", () => {
    if (pBreakDay.input("d").value === "2024-06") {
      sawBrokenMonth = true;
      pBreakDay.input("d").value = "2024-06-01";
    }
  });
  const rBreak = await pBreakDay.run();
  assert.equal(sawBrokenMonth, true);
  assert.equal(rBreak.filledCount, 1);
  assert.equal(pBreakDay.reason("d"), "value_reverted");

  // 资料缺日（2019.09）、页面显示 2019-09-01：按 01 补齐口径判写上。
  const pDefaultDay = page(t, `<div class="form-item"><label for="d">开始日期</label><input id="d" placeholder="请输入开始日期"></div>`,
    [], { dateDebounceMs: 25 });
  mountStrictDate(pDefaultDay.input("d"), { format: "yyyy-MM-dd" });
  assert.equal(await pDefaultDay.set("d", "2019.09"), true, pDefaultDay.reason("d"));
  assert.equal(pDefaultDay.input("d").value, "2019-09-01");
});

test("#710 #528 deferChange after failed date retry: backfills cleanly, skips on retry overlay/lock, skips on other leftover value", async (t) => {
  // 1. 能补写：无弹层、未锁定时，重试失败后仍走 #528 补写（含重试失败但框里仍留着重写串的情况）。
  await t.test("backfills when failed retry has no overlay (both cleared and self-leftover)", async (t) => {
    // 1a. 端到端 #528 组件（只收点号格式）：首次失焦清空，日期重试的横线写法被拒也清空，随后 #528 延迟 change 补写原值。
    const html = `<div class="form-item"><label for="d">开始日期</label><input id="d" placeholder="请输入开始日期"></div>`;
    const p = page(t, html, [["开始日期", "2019.09"]], { dateDebounceMs: 30 });
    const input = p.input("d");
    let model = "";
    let accepted = "";
    const changes = [];
    input.addEventListener("input", () => {
      const value = input.value;
      model = "";
      p.w.setTimeout(() => { model = value; }, 0);
    });
    input.addEventListener("change", () => {
      changes.push(model);
      if (/^\d{4}\.\d{2}$/.test(model)) accepted = model;
    });
    input.addEventListener("blur", () => {
      p.w.setTimeout(() => { input.value = accepted; }, 0);
    });
    const res = await p.run();
    assert.equal(res.filledCount, 1);
    assert.equal(input.value, "2019.09");
    assert.deepEqual(changes, ["", "2019-09-01", "2019.09"]);

    // 1b. 重试失败但框里正好留着重试自己写的字（2019-09-01）：left 和 after 按重试前的空值算，#528 仍能补写。
    const pSelf = page(t, html, [], { dateDebounceMs: 25 });
    const el = pSelf.input("d");
    let m2 = "";
    let acc2 = "";
    let blurs = 0;
    const ch2 = [];
    el.addEventListener("input", () => {
      const v = el.value;
      m2 = "";
      pSelf.w.setTimeout(() => { m2 = v; }, 0);
    });
    el.addEventListener("change", () => {
      ch2.push(m2);
      acc2 = m2;
    });
    el.addEventListener("blur", () => {
      blurs += 1;
      // 首次失焦清空触发 value_reverted；重试失焦故意保留重写串 2019-09-01；#528 失焦写回已提交值。
      if (blurs !== 2) pSelf.w.setTimeout(() => { el.value = acc2; }, 0);
    });
    let inspectCalls = 0;
    // 用带自定义 inspectText 的 operator 模拟重试失败且框里留着重写串（无弹层、未锁定）。
    const opSelf = pSelf.w.ResumeProControls.create({
      helpers: pSelf.w.ResumeProAIHelpers,
      timeoutMs: 120,
      settleMs: 20,
      dateDebounceMs: 25,
      isVisible: () => true,
      normalizeText: (_, v) => String(v ?? ""),
      sameTextValue: (node, cur, exp) => cur === exp,
      runTextLifecycle: async (node, v, seq, guard, didWrite, opts = {}) => {
        node.focus();
        await new Promise((r) => setTimeout(r, 0));
        if (!guard()) return false;
        didWrite();
        Object.getOwnPropertyDescriptor(pSelf.w.HTMLInputElement.prototype, "value").set.call(node, v);
        node.dispatchEvent(new pSelf.w.Event("input", { bubbles: true }));
        if (opts.deferChange) {
          await new Promise((r) => setTimeout(r, 0));
          if (!guard()) return false;
        }
        node.dispatchEvent(new pSelf.w.Event("change", { bubbles: true }));
        await new Promise((r) => setTimeout(r, 0));
        if (!guard()) return false;
        node.blur();
        return true;
      },
      waitTextCommit: () => new Promise((r) => setTimeout(r, 10)),
      inspectText: (node, expected, committed) => {
        inspectCalls += 1;
        // 第 2 次核对（日期重试核对）模拟失败且非 validation/framework，框里留着 2019-09-01。
        if (inspectCalls === 2) return { ok: false, reason: "value_not_committed" };
        return node.value === expected
          ? { ok: true, reason: "" }
          : { ok: false, reason: committed ? "value_reverted" : "value_not_committed" };
      },
      replayFocusBlur: async () => {},
      prefersSequential: () => false,
      dispatchTextInput: (node, data) => node.dispatchEvent(new pSelf.w.InputEvent("input", { bubbles: true, inputType: "insertText", data: String(data ?? "") })),
      retryDateText: () => ({ value: "2019-09-01" })
    });
    const rSelf = await opSelf.operate({ kind: "element", element: el, controlKind: "text" }, "2019.09", { prepare: true });
    assert.equal(rSelf.ok, true, JSON.stringify(rSelf));
    assert.equal(el.value, "2019.09");
    assert.deepEqual(ch2, ["", "2019-09-01", "2019.09"]);
  });

  // 2. 冒出过弹层不补写：重试过程中冒出新弹层，即使框里留着重写串也不走 #528，且 after 仍记 empty。
  await t.test("skips #528 backfill when an overlay opens during retry", async (t) => {
    const html = `<div class="form-item"><label for="d">开始日期</label><input id="d" placeholder="请输入开始日期"></div>`;
    const p = page(t, html, [["开始日期", "2019.09"]], { dateDebounceMs: 40 });
    const input = p.input("d");
    let model = "";
    let accepted = "";
    let popup = null;
    let blurs = 0;
    const changes = [];
    const close = () => { popup?.remove(); popup = null; };
    input.addEventListener("input", () => {
      const value = input.value;
      model = "";
      p.w.setTimeout(() => { model = value; }, 0);
      if (value === "2019-09-01") {
        close();
        popup = p.doc.createElement("div");
        popup.className = "option-suggest";
        popup.innerHTML = "<div>2019-10-01</div>";
        p.doc.body.append(popup);
      }
    });
    input.addEventListener("change", () => {
      changes.push(model);
      accepted = model;
    });
    input.addEventListener("blur", () => {
      blurs += 1;
      close();
      // 首次失焦清空，重试失焦故意把重写串留着以验证 after 不会变成 other 且不走 #528。
      if (blurs === 1) p.w.setTimeout(() => { input.value = accepted; }, 0);
    });

    const opRes = await p.operate("d", "2019.09", { fill: true, prepare: true });
    assert.equal(opRes.ok, false);
    assert.equal(opRes.reason, "value_reverted");
    assert.equal(opRes.observed.after, "empty");
    assert.deepEqual(changes, [""]);

    // 同一组件在重试等待期间变 readOnly（locked）：也不走 #528，且 after 仍记 empty。
    const pLock = page(t, html, [], { dateDebounceMs: 40 });
    const lockInput = pLock.input("d");
    let lockModel = "";
    let lockAcc = "";
    let lockInputs = 0;
    let lockBlurs = 0;
    const lockChanges = [];
    lockInput.addEventListener("input", () => {
      lockInputs += 1;
      const v = lockInput.value;
      lockModel = "";
      pLock.w.setTimeout(() => { lockModel = v; }, 0);
      if (lockInputs === 2) setTimeout(() => { lockInput.readOnly = true; }, 10);
    });
    lockInput.addEventListener("change", () => { lockChanges.push(lockModel); lockAcc = lockModel; });
    lockInput.addEventListener("blur", () => {
      lockBlurs += 1;
      if (lockBlurs === 1) pLock.w.setTimeout(() => { lockInput.value = lockAcc; }, 0);
    });
    const lockRes = await pLock.operate("d", "2019.09", { fill: true, prepare: true });
    assert.equal(lockRes.ok, false);
    assert.equal(lockRes.reason, "value_reverted");
    assert.equal(lockRes.observed.after, "empty");
    assert.deepEqual(lockChanges, [""]);
  });

  // 3. 框里是别的值（不是重试写的）时不补写，after 记 other。
  await t.test("skips #528 backfill when box holds another value after failed retry", async (t) => {
    const html = `<div class="form-item"><label for="d">开始日期</label><input id="d" placeholder="请输入开始日期"></div>`;
    const p = page(t, html, [], { dateDebounceMs: 30 });
    const input = p.input("d");
    let model = "";
    let accepted = "";
    let blurs = 0;
    const changes = [];
    input.addEventListener("input", () => {
      const value = input.value;
      model = "";
      p.w.setTimeout(() => { model = value; }, 0);
    });
    input.addEventListener("change", () => {
      changes.push(model);
      accepted = model;
    });
    input.addEventListener("blur", () => {
      blurs += 1;
      if (blurs === 1) {
        p.w.setTimeout(() => { input.value = accepted; }, 0);
      } else if (blurs === 2) {
        // 页面把值改成别的日期（既不是空也不是重写串 2019-09-01）：保持现状，不补写。
        p.w.setTimeout(() => { input.value = "2019-10-01"; }, 0);
      }
    });

    const opRes = await p.operate("d", "2019.09", { fill: true, prepare: true });
    assert.equal(opRes.ok, false);
    assert.equal(opRes.reason, "value_reverted");
    assert.equal(opRes.observed.after, "other");
    assert.equal(input.value, "2019-10-01");
    assert.deepEqual(changes, ["", "2019-09-01"]);
  });

  // 4. 重试失败且重试中没有弹层，随后 suggest 弹出联想列表又回滚：按当时的 sawOverlay 判断，#528 不补写。
  await t.test("skips #528 backfill when suggest opens a listbox and rolls back after a clean failed retry", async (t) => {
    const html = `<div class="form-item"><label for="d">毕业时间</label><input id="d" placeholder="请输入毕业时间"></div>`;
    const p = page(t, html, [], { dateDebounceMs: 25 });
    const input = p.input("d");
    let model = "";
    let accepted = "";
    let sawRetryWrite = false;
    let suggestTyped = false;
    let dropdown = null;
    let pickedSuggestion = false;
    const changes = [];
    const close = () => { dropdown?.remove(); dropdown = null; };
    input.addEventListener("keydown", () => { suggestTyped = true; });
    input.addEventListener("input", () => {
      const value = input.value;
      if (value === "2019-09-01") sawRetryWrite = true;
      model = "";
      p.w.setTimeout(() => { model = value; }, 0);
      if (!suggestTyped) return;
      setTimeout(() => {
        close();
        if (!input.value || p.doc.activeElement !== input) return;
        dropdown = p.doc.createElement("div");
        dropdown.className = "option-suggest";
        dropdown.setAttribute("role", "listbox");
        const row = p.doc.createElement("div");
        row.setAttribute("role", "option");
        row.textContent = "2019.09";
        row.addEventListener("click", () => {
          pickedSuggestion = true;
          input.value = "2019.09";
          close();
        });
        dropdown.append(row);
        p.doc.body.append(dropdown);
      }, 15);
    });
    input.addEventListener("change", () => {
      changes.push(model);
      if (/^\d{4}\.\d{2}$/.test(model)) accepted = model;
    });
    input.addEventListener("blur", () => {
      close();
      if (pickedSuggestion) {
        // suggest 点选后失焦异步回滚成空，形成 value_reverted 且 sawOverlay 已为真。
        pickedSuggestion = false;
        p.w.setTimeout(() => { input.value = ""; }, 0);
      } else {
        // 首次写入和日期重试都在失焦时同步清空（无弹层），使首次得 value_not_committed 并进入重试与 suggest。
        input.value = accepted;
      }
    });

    assert.equal(await p.set("d", "2019.09", { fill: true }), false);
    assert.equal(p.reason("d"), "value_reverted");
    assert.equal(sawRetryWrite, true);
    assert.equal(suggestTyped, true);
    assert.equal(input.value, "");
    // 若错误沿用重试前的无弹层状态，#528 会再派发一次延迟 change 并把 2019.09 写进 accepted。
    assert.deepEqual(changes, ["", "2019-09-01"]);
  });
});

test("#710 visible role=listbox opened on retry blur fails retry, restores initial reason, and blocks #528 (post-blur readOnly lock still succeeds)", async (t) => {
  // 失焦时组件弹出看得见的 role="listbox"，框里仍留着重试的值 2019-09-01：重试判失败、恢复首次原因、不走 #528。
  const html = `<div class="form-item"><label for="d">毕业时间</label><input id="d" placeholder="请输入毕业时间"></div>`;
  const p = page(t, html, [], { dateDebounceMs: 30 });
  const input = p.input("d");
  let model = "";
  let accepted = "";
  let blurs = 0;
  const changes = [];
  input.addEventListener("input", () => {
    const value = input.value;
    model = "";
    p.w.setTimeout(() => { model = value; }, 0);
  });
  input.addEventListener("change", () => {
    changes.push(model);
    accepted = model;
  });
  input.addEventListener("blur", () => {
    blurs += 1;
    if (blurs === 1) {
      p.w.setTimeout(() => { input.value = accepted; }, 0);
    } else if (blurs === 2) {
      // 重试失焦时弹出看得见的 listbox，同时框里保留重试写进去的 2019-09-01。
      const listbox = p.doc.createElement("div");
      listbox.setAttribute("role", "listbox");
      listbox.innerHTML = `<div role="option">2019-10-01</div>`;
      p.doc.body.append(listbox);
    }
  });

  const opRes = await p.operate("d", "2019.09", { fill: true, prepare: true });
  assert.equal(opRes.ok, false);
  assert.equal(opRes.reason, "value_reverted");
  assert.equal(opRes.observed.after, "empty");
  assert.equal(input.value, "2019-09-01");
  assert.deepEqual(changes, ["", "2019-09-01"]);

  // 对照：失焦提交后组件把输入框设为 readOnly（无新弹层）、值对上，照旧算成功。
  const pLockAfter = page(t, html, [], { dateDebounceMs: 55 });
  const el = pLockAfter.input("d");
  let lockBlurs = 0;
  mountDebouncedDate(t, el, { debounceMs: 25 });
  el.addEventListener("blur", () => {
    lockBlurs += 1;
    if (lockBlurs === 2 && el.value === "2019-09-01") el.readOnly = true;
  });
  assert.equal(await pLockAfter.set("d", "2019.09"), true, pLockAfter.reason("d"));
  assert.equal(el.value, "2019-09-01");
  assert.equal(el.readOnly, true);
});

test("#710 late role=listbox appearing near end of first waitTextCommit refreshes overlay state and skips date retry", async (t) => {
  const html = `<div class="form-item"><label for="d">毕业时间</label><input id="d" placeholder="请输入毕业时间"></div>`;
  // textCommitWaitMs=20，首次失焦后 8ms 弹出可见 role="listbox"（此时距 watchOverlays 的 30ms 防抖到期还有约 18ms）：
  // 若判断 dateRetry 前不调 beforeDismiss 刷新，sawOverlay() 仍为 false 会误进重试。
  const p = page(t, html, [], { dateDebounceMs: 40, textCommitWaitMs: 20 });
  const input = p.input("d");
  const writes = [];
  let timer = null;
  t.after(() => clearTimeout(timer));
  input.addEventListener("input", () => { writes.push(input.value); });
  input.addEventListener("blur", () => {
    p.w.setTimeout(() => { input.value = ""; }, 0);
    timer = setTimeout(() => {
      const listbox = p.doc.createElement("div");
      listbox.setAttribute("role", "listbox");
      listbox.innerHTML = `<div role="option">2019-10-01</div>`;
      p.doc.body.append(listbox);
    }, 8);
  });

  assert.equal(await p.set("d", "2019.09"), false);
  assert.equal(p.reason("d"), "value_reverted");
  assert.deepEqual(writes, ["2019.09"]);
  assert.equal(writes.includes("2019-09-01"), false, writes.join(", "));
});

test("#710 redrawing ordinary ul/ol lists elsewhere in the form does not abort date retry", async (t) => {
  const html = `<div class="form-item"><label for="start">开始日期</label>
      <div class="hc-datetime-picker"><input id="start" class="ui-input-inner" placeholder="请输入开始日期"></div></div>
    <div id="notes"></div>`;
  const p = page(t, html, [], { dateDebounceMs: 60 });
  const comp = mountDebouncedDate(t, p.input("start"), { debounceMs: 25 });
  let inputs = 0;
  p.input("start").addEventListener("input", () => {
    inputs += 1;
    if (inputs === 2) {
      setTimeout(() => {
        p.doc.getElementById("notes").innerHTML = "<ul><li>步骤一</li></ul><ol><li>提示</li></ol>";
      }, 10);
    }
  });
  assert.equal(await p.set("start", "2020-09-01"), true, p.reason("start"));
  assert.equal(p.input("start").value, "2020-09-01");
  assert.equal(comp.model, "2020-09-01");
  assert.ok(comp.log.includes("debounce:2020-09-01"), comp.log.join(", "));
  assert.ok(comp.log.includes("blur:2020-09-01"), comp.log.join(", "));
  assert.equal(comp.log.some((entry) => entry.startsWith("keydown:") || entry.startsWith("keyup:")), false, comp.log.join(", "));
});

test("#710 date autocomplete with overlay on first write or during retry skips date commit and lets suggest pick the 2nd exact item", async (t) => {
  for (const asyncOpen of [false, true]) {
    await t.test(asyncOpen ? "overlay opens asynchronously during retry wait" : "overlay opens on first write", async (t) => {
      const html = `<div class="form-item"><label for="grad">毕业时间</label><input id="grad" placeholder="请输入毕业时间"></div>`;
      const p = page(t, html, [], { dateDebounceMs: 55 });
      const input = p.input("grad");
      let model = "";
      let dropdown = null;
      let timer = null;
      let enters = 0;
      let sawKeydown = false;
      let directInputs = 0;
      const trace = [];
      const picks = [];
      t.after(() => clearTimeout(timer));
      const close = () => { clearTimeout(timer); dropdown?.remove(); dropdown = null; };
      const openList = () => {
        close();
        if (!input.value || p.doc.activeElement !== input) return;
        trace.push("open-list");
        dropdown = p.doc.createElement("ul");
        dropdown.className = "option-suggest";
        dropdown.setAttribute("role", "listbox");
        for (const text of ["2020-10-01", "2020-09-01"]) {
          const li = p.doc.createElement("li");
          li.setAttribute("role", "option");
          li.textContent = text;
          li.addEventListener("click", () => {
            picks.push(text);
            model = text;
            input.value = text;
            close();
          });
          dropdown.append(li);
        }
        p.doc.body.append(dropdown);
      };
      input.addEventListener("input", () => {
        if (!sawKeydown) {
          directInputs += 1;
          trace.push(directInputs === 1 ? "first-input" : "retry-input");
        } else {
          trace.push("suggest-input");
        }
        sawKeydown = false;
        if (asyncOpen) {
          clearTimeout(timer);
          timer = setTimeout(openList, 20);
        } else {
          openList();
        }
      });
      // 如果插件在弹层开着时误发按键，组件会选中首项 2020-10-01。
      const onEnter = (event) => {
        if (event.type === "keydown") {
          sawKeydown = true;
          trace.push("suggest-type");
        }
        if (event.key !== "Enter" && event.keyCode !== 13) return;
        enters += 1;
        if (dropdown) {
          model = "2020-10-01";
          input.value = "2020-10-01";
          close();
        }
      };
      input.addEventListener("keydown", onEnter);
      input.addEventListener("keyup", onEnter);
      input.addEventListener("blur", () => {
        close();
        input.value = model;
      });

      assert.equal(await p.set("grad", "2020-09-01"), true, p.reason("grad"));
      assert.equal(input.value, "2020-09-01");
      assert.equal(model, "2020-09-01");
      assert.deepEqual(picks, ["2020-09-01"]);
      assert.equal(enters, 0, "must not press Enter when an overlay is open");
      if (asyncOpen) {
        // 断言列表确实是在重试写入的 input 之后、suggest 打字之前弹出的。
        const retryInputAt = trace.indexOf("retry-input");
        const firstOpenAt = trace.indexOf("open-list");
        const suggestTypeAt = trace.indexOf("suggest-type");
        assert.ok(retryInputAt >= 0, `expected retry-input in trace: ${trace.join(", ")}`);
        assert.ok(firstOpenAt > retryInputAt, `expected open-list after retry-input: ${trace.join(", ")}`);
        assert.ok(suggestTypeAt > firstOpenAt, `expected open-list before suggest-type: ${trace.join(", ")}`);
      } else {
        assert.equal(directInputs, 1, `first-write overlay should skip date retry: ${trace.join(", ")}`);
      }
    });
  }
});

test("#710 matched retry preserves validation_not_cleared / framework_state_unsynced and passes deferred check after invalid clears; mismatched retry still restores suggest", async (t) => {
  await t.test("validation_not_cleared keeps retried date and passes deferred recheck once invalid clears", async (t) => {
    // 仅靠外层 hc-datetime-picker 识别且组件截成 yyyy-MM，重试值对上但先带 aria-invalid="true"（如等待结束日期填入）。
    const html = `<div class="form-item"><label for="start">开始</label>
        <div class="hc-datetime-picker"><input id="start" placeholder="请输入"></div></div>
      <div class="form-item"><label for="end">毕业时间</label>
        <input id="end" placeholder="请输入毕业时间"></div>`;
    const pSingle = page(t, html, [], { dateDebounceMs: 55 });
    const startSingle = pSingle.input("start");
    let singleBlurs = 0;
    let suggestTyped = false;
    startSingle.addEventListener("keydown", () => { suggestTyped = true; });
    mountDebouncedDate(t, startSingle, { debounceMs: 25, format: "yyyy-MM" });
    startSingle.addEventListener("blur", () => {
      singleBlurs += 1;
      if (singleBlurs === 2) startSingle.setAttribute("aria-invalid", "true");
    });

    // 校验未清时不能报成功，保留 validation_not_cleared，不退回 suggest。
    const res = await pSingle.operate("start", "2019.09", { fill: true, prepare: true });
    assert.equal(res.ok, false);
    assert.equal(res.reason, "validation_not_cleared");
    assert.equal(startSingle.value, "2019-09");
    assert.equal(suggestTyped, false);

    // 完整一键填写：结束日期填完后清掉开始日期的 aria-invalid，结束前延后复核（checks）按日期核对通过。
    const pRun = page(t, html, [["开始", "2019.09"], ["毕业时间", "2023-06-01"]], { dateDebounceMs: 55 });
    const start = pRun.input("start");
    const end = pRun.input("end");
    let runBlurs = 0;
    mountDebouncedDate(t, start, { debounceMs: 25, format: "yyyy-MM" });
    start.addEventListener("blur", () => {
      runBlurs += 1;
      if (runBlurs === 2 && !end.value) start.setAttribute("aria-invalid", "true");
    });
    end.addEventListener("blur", () => {
      if (end.value) start.removeAttribute("aria-invalid");
    });
    const runRes = await pRun.run();
    assert.equal(runRes.filledCount, 2);
    assert.equal(start.value, "2019-09");
    assert.equal(end.value, "2023-06-01");
    assert.equal(pRun.reason("start"), "");
    assert.equal(pRun.ui.status.textContent, "已填写 2 个字段。");
  });

  await t.test("framework_state_unsynced with matching retried date is preserved without falling back to suggest", async (t) => {
    const html = `<div class="form-item"><label for="d">开始日期</label><input id="d"></div>`;
    const p = page(t, html, [], { dateDebounceMs: 55 });
    const input = p.input("d");
    const item = input.closest(".form-item");
    let blurCount = 0;
    let suggestTyped = false;
    input.addEventListener("keydown", () => { suggestTyped = true; });
    mountDebouncedDate(t, input, { debounceMs: 25 });
    input.addEventListener("blur", () => {
      blurCount += 1;
      if (blurCount === 2) item.classList.add("has-error");
    });
    assert.equal(await p.set("d", "2020-09-01"), false);
    assert.equal(p.reason("d"), "framework_state_unsynced");
    assert.equal(input.value, "2020-09-01");
    assert.equal(suggestTyped, false);
  });

  await t.test("mismatched retry restores saved verdict and suggest eligibility even when invalid is marked", async (t) => {
    const html = `<div class="form-item"><label for="d">开始日期</label><input id="d"></div>`;
    const p = page(t, html, [], { dateDebounceMs: 25 });
    const input = p.input("d");
    let blurCount = 0;
    let model = "";
    let dropdown = null;
    let suggestTyped = false;
    const close = () => { dropdown?.remove(); dropdown = null; };
    input.addEventListener("keydown", () => { suggestTyped = true; });
    input.addEventListener("input", () => {
      if (!suggestTyped) return;
      setTimeout(() => {
        close();
        if (!input.value || p.doc.activeElement !== input) return;
        dropdown = p.doc.createElement("div");
        dropdown.className = "option-suggest";
        const row = p.doc.createElement("div");
        row.textContent = "2020-09-01";
        row.addEventListener("click", () => {
          model = "2020-09-01";
          input.value = "2020-09-01";
          input.removeAttribute("aria-invalid");
          close();
        });
        dropdown.append(row);
        p.doc.body.append(dropdown);
      }, 15);
    });
    input.addEventListener("blur", () => {
      blurCount += 1;
      close();
      if (blurCount === 1) {
        input.value = "";
      } else if (blurCount === 2) {
        // 重试写完但框被清空并标无效（值未对上）：恢复首次判定并交给 suggest。
        input.value = "";
        input.setAttribute("aria-invalid", "true");
      } else {
        input.value = model;
      }
    });

    assert.equal(await p.set("d", "2020-09-01"), true, p.reason("d"));
    assert.equal(input.value, "2020-09-01");
    assert.equal(suggestTyped, true);
  });
});

test("#710 textLimit (native maxLength and ant-input-show-count) and runtime readOnly/disabled checks prevent overflowing or locked retries", async (t) => {
  const html = `<div class="form-item"><label for="m7">开始日期</label><input id="m7" maxlength="7" placeholder="请输入开始日期"></div>
    <div class="form-item"><label for="ant-m7">入职时间</label>
      <span class="ant-input-affix-wrapper ant-input-show-count" data-count="0 / 7">
        <input id="ant-m7" class="ant-input" placeholder="请输入入职时间">
        <span class="ant-input-suffix"><span class="ant-input-show-count-suffix">0 / 7</span></span>
      </span></div>
    <div class="form-item"><label for="ro-blur">毕业时间</label><input id="ro-blur" placeholder="请输入毕业时间"></div>
    <div class="form-item"><label for="ro-focus">开始时间</label><input id="ro-focus" placeholder="请输入开始时间"></div>
    <div class="form-item"><label for="ro-wait">结束时间</label><input id="ro-wait" placeholder="请输入结束时间"></div>`;
  const p = page(t, html, [], { dateDebounceMs: 55 });

  // maxlength=7：不会把 10 个字的 2019-09-01 写进去。
  const m7 = p.input("m7");
  const m7Writes = [];
  m7.addEventListener("input", () => m7Writes.push(m7.value));
  m7.addEventListener("blur", () => { m7.value = ""; });
  assert.equal(await p.set("m7", "2019.09"), false);
  assert.equal(m7Writes.includes("2019-09-01"), false, m7Writes.join(", "));

  // antd ant-input-show-count 上限 7（无原生 maxlength）：也不会写进 10 个字的 2024-06-01。
  const antM7 = p.input("ant-m7");
  const antM7Writes = [];
  antM7.addEventListener("input", () => antM7Writes.push(antM7.value));
  antM7.addEventListener("blur", () => { antM7.value = ""; });
  assert.equal(await p.set("ant-m7", "2024.06"), false);
  assert.equal(antM7Writes.includes("2024-06-01"), false, antM7Writes.join(", "));

  // 第一次失焦时被设成 readOnly：不再重试写值。
  const roBlur = p.input("ro-blur");
  const roBlurWrites = [];
  roBlur.addEventListener("input", () => roBlurWrites.push(roBlur.value));
  roBlur.addEventListener("blur", () => { roBlur.value = ""; roBlur.readOnly = true; });
  assert.equal(await p.set("ro-blur", "2020-09-01"), false);
  assert.equal(roBlurWrites.length, 1, roBlurWrites.join(", "));

  // 重试聚焦时变 readOnly：写值前重读并放弃写入。
  const roFocus = p.input("ro-focus");
  const roFocusWrites = [];
  let roFocusFocuses = 0;
  roFocus.addEventListener("focus", () => {
    roFocusFocuses += 1;
    if (roFocusFocuses === 2) roFocus.readOnly = true;
  });
  roFocus.addEventListener("input", () => roFocusWrites.push(roFocus.value));
  roFocus.addEventListener("blur", () => { roFocus.value = ""; });
  assert.equal(await p.set("ro-focus", "2020-09-01"), false);
  assert.equal(roFocusWrites.length, 1, roFocusWrites.join(", "));

  // 等待防抖期间变 readOnly：只做失焦、不再核对接受（即使框里还留着字也判失败）。
  const roWait = p.input("ro-wait");
  let roWaitInputs = 0;
  let roWaitBlurs = 0;
  roWait.addEventListener("input", () => {
    roWaitInputs += 1;
    if (roWaitInputs === 2) setTimeout(() => { roWait.readOnly = true; }, 15);
  });
  roWait.addEventListener("blur", () => {
    roWaitBlurs += 1;
    if (roWaitBlurs === 1) roWait.value = "";
  });
  assert.equal(await p.set("ro-wait", "2020-09-01"), false);
  assert.equal(roWaitBlurs, 2);
});

test("#710 dayDefaulted clears stale first-write flag for 2019-09/201909 and keeps it for YYYYMMDD (20240601)", async (t) => {
  // 占位是 YYYY-MM-DD（首次写入会标 dayDefaulted: true），但防抖组件实际按 yyyy-MM 截断成 2019-09：应清掉 dayDefaulted。
  const pMonth = page(t, `<div class="form-item"><label for="a">开始日期</label><input id="a" placeholder="YYYY-MM-DD"></div>`,
    [["开始日期", "2019.09"]], { dateDebounceMs: 55 });
  mountDebouncedDate(t, pMonth.input("a"), { debounceMs: 25, format: "yyyy-MM" });
  const rMonth = await pMonth.run();
  assert.equal(rMonth.filledCount, 1);
  assert.equal(pMonth.input("a").value, "2019-09");
  assert.equal(pMonth.ui.status.textContent, "已填写 1 个字段。");

  // 占位是 YYYYMM、防抖组件最终显示 201909：也不报「已按 1 日填写」。
  const pCompact = page(t, `<div class="form-item"><label for="b">毕业时间</label><input id="b" placeholder="YYYYMM"></div>`,
    [["毕业时间", "2019.09"]], { dateDebounceMs: 55 });
  mountDebouncedDate(t, pCompact.input("b"), { debounceMs: 25, format: "yyyyMM" });
  const rCompact = await pCompact.run();
  assert.equal(rCompact.filledCount, 1);
  assert.equal(pCompact.input("b").value, "201909");
  assert.equal(pCompact.ui.status.textContent, "已填写 1 个字段。");

  // 占位是 YYYYMMDD、资料 2024.06、防抖组件最终提交 20240601（与重写串相同）：保留 dayDefaulted: true。
  const pYmd = page(t, `<div class="form-item"><label for="c">入职时间</label><input id="c" placeholder="YYYYMMDD"></div>`,
    [["入职时间", "2024.06"]], { dateDebounceMs: 55 });
  mountDebouncedDate(t, pYmd.input("c"), { debounceMs: 25, format: "yyyyMMdd" });
  const rYmd = await pYmd.run();
  assert.equal(rYmd.filledCount, 1);
  assert.equal(pYmd.input("c").value, "20240601");
  assert.equal(pYmd.ui.status.textContent, "已填写 1 个字段（1 项日期资料里只有年月，已按 1 日填写）。");
});

test("#710 value_reverted triggers date retry only when box is empty or restored to previous value", async (t) => {
  const html = `<div class="form-item"><label for="a">开始日期</label><input id="a" placeholder="请输入开始日期"></div>
    <div class="form-item"><label for="b">毕业时间</label><input id="b" value="2018-01-01" placeholder="请输入毕业时间"></div>
    <div class="form-item"><label for="c">出生日期</label><input id="c" placeholder="请输入出生日期"></div>`;
  const p = page(t, html, [], { dateDebounceMs: 55 });
  // a：异步失焦清空（value_reverted + empty）-> 触发重试并成功。
  mountDebouncedDate(t, p.input("a"), { debounceMs: 25, asyncBlur: true });
  // b：异步失焦退回原值 2018-01-01（value_reverted + previous）-> 触发重试并成功。
  mountDebouncedDate(t, p.input("b"), { debounceMs: 25, asyncBlur: true });
  // c：异步失焦改成另一个日期 1998-07-01（value_reverted + other）-> 不触发日期重试。
  const otherInputs = [];
  p.input("c").addEventListener("input", () => otherInputs.push(p.input("c").value));
  p.input("c").addEventListener("blur", () => setTimeout(() => { p.input("c").value = "1998-07-01"; }, 0));

  assert.equal(await p.set("a", "2020-09-01"), true, p.reason("a"));
  assert.equal(p.input("a").value, "2020-09-01");
  assert.equal(await p.set("b", "2024-06-01"), true, p.reason("b"));
  assert.equal(p.input("b").value, "2024-06-01");
  assert.equal(await p.set("c", "1998-06-01"), false);
  assert.equal(p.reason("c"), "value_reverted");
  assert.deepEqual(otherInputs, ["1998-06-01"]);
});

test("#710 non-date box refusing input, non-date value, readonly, and sequential inputs never trigger date retry", async (t) => {
  const html = `<div class="form-item"><label for="plain">工号</label><input id="plain"></div>
    <div class="form-item"><label for="grad">毕业时间</label><input id="grad"></div>
    <div class="form-item"><label for="ro">开始日期</label><input id="ro" readonly></div>
    <div class="form-item"><label for="phone">注册时间</label><input id="phone" name="phone"></div>`;
  const p = page(t, html, [], { dateDebounceMs: 60 });
  const directInputs = { plain: 0, grad: 0, ro: 0 };
  for (const id of Object.keys(directInputs)) {
    const el = p.input(id);
    let sawKeydown = false;
    el.addEventListener("keydown", () => { sawKeydown = true; });
    el.addEventListener("input", () => {
      if (!sawKeydown) directInputs[id] += 1;
      sawKeydown = false;
    });
    el.addEventListener("blur", () => { el.value = ""; });
  }
  const phoneWrites = [];
  p.input("phone").addEventListener("input", () => phoneWrites.push(p.input("phone").value));
  p.input("phone").addEventListener("blur", () => { p.input("phone").value = ""; });

  assert.equal(await p.set("plain", "2020-09-01"), false);
  assert.equal(p.reason("plain"), "value_not_committed");
  assert.equal(await p.set("grad", "至今"), false);
  assert.equal(p.reason("grad"), "value_not_committed");
  assert.equal(await p.set("ro", "2020-09-01"), false);
  assert.equal(p.reason("ro"), "readonly_picker");
  assert.equal(await p.set("phone", "2020年9月1日"), false);
  assert.equal(p.reason("phone"), "value_not_committed");

  assert.deepEqual(directInputs, { plain: 1, grad: 1, ro: 1 });
  assert.equal(phoneWrites.includes("2020-09-01"), false, phoneWrites.join(", "));
});

test("#710 date retry runs at most once, runs before suggest, and falls back to existing logic when it fails", async (t) => {
  const html = `<div class="form-item"><label for="dead">开始日期</label><input id="dead"></div>
    <div class="form-item"><label for="sugg">毕业时间</label><input id="sugg"></div>`;
  const p = page(t, html, [], { dateDebounceMs: 25 });

  // 永远清空的日期框：只重试一次（只写 1 次 2020-09-01），保留原有 value_not_committed 诊断。
  const dead = p.input("dead");
  let deadRetries = 0;
  let deadSawKeydown = false;
  dead.addEventListener("keydown", () => { deadSawKeydown = true; });
  dead.addEventListener("input", () => {
    if (!deadSawKeydown && dead.value === "2020-09-01") deadRetries += 1;
    deadSawKeydown = false;
  });
  dead.addEventListener("blur", () => { dead.value = ""; });
  assert.equal(await p.set("dead", "2020年9月1日"), false);
  assert.equal(p.reason("dead"), "value_not_committed");
  assert.equal(deadRetries, 1);

  // 既是日期文案又是联想框：先走日期重试（1 次写值+change+失焦），没成再退回 suggest 点选建议。
  const sugg = p.input("sugg");
  let model = "";
  let dropdown = null;
  let suggSawKeydown = false;
  let suggDirectInputs = 0;
  const order = [];
  const close = () => { dropdown?.remove(); dropdown = null; };
  sugg.addEventListener("keydown", () => {
    suggSawKeydown = true;
    order.push("suggest-type");
  });
  sugg.addEventListener("input", () => {
    if (!suggSawKeydown) {
      suggDirectInputs += 1;
      if (suggDirectInputs === 2) order.push("date-retry-input");
    }
    suggSawKeydown = false;
    const q = sugg.value;
    setTimeout(() => {
      close();
      if (!q || p.doc.activeElement !== sugg || order.indexOf("suggest-type") < 0) return;
      dropdown = p.doc.createElement("div");
      dropdown.className = "option-suggest";
      const row = p.doc.createElement("div");
      row.textContent = "2023-06-01";
      row.addEventListener("click", () => {
        order.push("suggest-pick");
        model = "2023-06-01";
        sugg.value = "2023-06-01";
        close();
      });
      dropdown.append(row);
      p.doc.body.append(dropdown);
    }, 15);
  });
  sugg.addEventListener("blur", () => {
    if (suggDirectInputs === 2 && !order.includes("date-retry-blur")) order.push("date-retry-blur");
    close();
    sugg.value = model;
  });
  assert.equal(await p.set("sugg", "2023-06-01"), true, p.reason("sugg"));
  assert.equal(sugg.value, "2023-06-01");
  assert.equal(order.filter((item) => item === "date-retry-input").length, 1);
  assert.equal(order.filter((item) => item === "date-retry-blur").length, 1);
  assert.ok(order.indexOf("date-retry-blur") < order.indexOf("suggest-type"), order.join(", "));
  assert.ok(order.includes("suggest-pick"), order.join(", "));
});

test("#710 default debounce constant is 1000ms, injectable via deps, and stops promptly on cancel or disconnect", async (t) => {
  const html = `<div class="form-item"><label for="d">开始日期</label><input id="d" type="search"></div>`;
  const p = page(t, html, [], { dateDebounceMs: 500 });
  assert.equal(p.w.ResumeProControls.DATE_DEBOUNCE_WAIT_MS, 1000);

  // 通过 control-adapters 的 deps.dateDebounceMs 直接注入缩短等待（也覆盖 type=search 输入框）。
  const el = p.input("d");
  const comp = mountDebouncedDate(t, el, { debounceMs: 25 });
  const customOp = createBaselineOperator(p.w, {
    dateDebounceMs: 55,
    retryDateText: () => ({ value: "2020-09-01" })
  });
  const t0 = Date.now();
  const ok = await customOp.operate({ kind: "element", element: el, controlKind: "text" }, "2020年9月1日", { prepare: true });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.equal(el.value, "2020-09-01");
  assert.equal(comp.model, "2020-09-01");
  assert.ok(Date.now() - t0 < 500, `expected shortened wait, took ${Date.now() - t0}ms`);

  // 等待防抖期间用户取消：立即停下，不执行重试失焦。
  el.value = "";
  let blursDuringCancel = 0;
  const countCancelBlur = () => { blursDuringCancel += 1; };
  el.addEventListener("blur", countCancelBlur);
  let active = true;
  const slowOp = createBaselineOperator(p.w, {
    dateDebounceMs: 1000,
    retryDateText: () => ({ value: "2021-09-01" })
  });
  let inputs = 0;
  el.addEventListener("input", () => {
    inputs += 1;
    if (inputs === 2) setTimeout(() => { active = false; }, 30);
  });
  const cancelStart = Date.now();
  const cancelled = await slowOp.operate({ kind: "element", element: el, controlKind: "text" }, "2021-09-01", {
    prepare: true,
    isCurrent: () => active
  });
  el.removeEventListener("blur", countCancelBlur);
  assert.equal(cancelled.ok, false);
  assert.equal(cancelled.reason, "cancelled");
  assert.equal(blursDuringCancel, 1, "must stop during debounce wait before retry blur");
  assert.ok(Date.now() - cancelStart < 500, `cancel hung for ${Date.now() - cancelStart}ms`);

  // 等待防抖期间页面移除节点：立即停下并报 element_disconnected，不执行重试失焦。
  el.value = "";
  active = true;
  inputs = 0;
  let blursDuringRemove = 0;
  el.addEventListener("blur", () => { blursDuringRemove += 1; });
  const removeOnSecondInput = () => {
    if (inputs === 2) setTimeout(() => { el.remove(); }, 30);
  };
  el.addEventListener("input", removeOnSecondInput);
  const removeStart = Date.now();
  const detached = await slowOp.operate({ kind: "element", element: el, controlKind: "text" }, "2022-09-01", { prepare: true });
  assert.equal(detached.ok, false);
  assert.equal(detached.reason, "element_disconnected");
  assert.equal(blursDuringRemove, 1, "must stop on disconnect before retry blur");
  assert.ok(Date.now() - removeStart < 500, `disconnect hung for ${Date.now() - removeStart}ms`);
});

test("#710 cancellation inside retry blur returns cancelled immediately without waiting for waitTextCommit", async (t) => {
  const html = `<div class="form-item"><label for="d">开始日期</label><input id="d"></div>`;
  const p = page(t, html, [], { dateDebounceMs: 20 });
  const el = p.input("d");
  let blurs = 0;
  let active = true;
  let waitCalls = 0;
  el.addEventListener("blur", () => {
    blurs += 1;
    if (blurs === 1) {
      el.value = "";
    } else if (blurs === 2) {
      active = false;
    }
  });
  const op = createBaselineOperator(p.w, {
    dateDebounceMs: 20,
    withSuggest: false,
    retryDateText: () => ({ value: "2020-09-01" }),
    waitTextCommit: () => {
      waitCalls += 1;
      return new Promise((resolve) => setTimeout(resolve, waitCalls === 1 ? 5 : 1000));
    }
  });
  const started = Date.now();
  const res = await op.operate({ kind: "element", element: el, controlKind: "text" }, "2020-09-01", {
    prepare: true,
    isCurrent: () => active
  });
  assert.equal(res.ok, false);
  assert.equal(res.reason, "cancelled");
  assert.equal(waitCalls, 1, "waitTextCommit must not run after blur already cancelled");
  assert.ok(Date.now() - started < 500, `took ${Date.now() - started}ms`);
});

test("#710 manual writes without prepare never trigger date retry and preserve original failure reason", async (t) => {
  const html = `<div class="form-item"><label for="strict">毕业时间</label><input id="strict" placeholder="请输入毕业时间"></div>
    <div class="form-item"><label for="debounced">开始日期</label>
      <div class="hc-datetime-picker"><input id="debounced" class="ui-input-inner" placeholder="请输入开始日期"></div></div>`;
  const p = page(t, html, [], { dateDebounceMs: 55 });
  const strictComp = mountStrictDate(p.input("strict"));
  const debouncedComp = mountDebouncedDate(t, p.input("debounced"), { debounceMs: 25 });

  // 手动写入（fill: false -> 不带 prepare）：不走日期重试，框里不会出现 2019-09-01，诊断原因照旧。
  assert.equal(await p.set("strict", "2019.09", { fill: false }), false);
  assert.equal(p.reason("strict"), "value_not_committed");
  assert.equal(p.input("strict").value, "");
  assert.equal(strictComp.committed, "");
  assert.equal(strictComp.log.some((entry) => entry.includes("2019-09-01")), false, strictComp.log.join(", "));

  const manualOp = await p.operate("debounced", "2019.09", {});
  assert.equal(manualOp.ok, false);
  assert.equal(manualOp.reason, "value_not_committed");
  assert.equal(p.input("debounced").value, "");
  assert.equal(debouncedComp.model, "");
  assert.equal(debouncedComp.log.some((entry) => entry.includes("2019-09-01")), false, debouncedComp.log.join(", "));

  // 对照：同一输入框在一键填写（fill: true -> prepare: true）时照常重试并写成 2019-09-01。
  assert.equal(await p.set("strict", "2019.09", { fill: true }), true, p.reason("strict"));
  assert.equal(p.input("strict").value, "2019-09-01");
  assert.equal(await p.set("debounced", "2019.09", { fill: true }), true, p.reason("debounced"));
  assert.equal(p.input("debounced").value, "2019-09-01");
});

test("#710 parseDateText validates calendar days independently of local timezone (including leap years and TZ=Pacific/Apia)", (t) => {
  const p = page(t, `<input id="d">`);
  assert.equal(p.helpers.parseDateText("2021-02-31"), null);
  assert.equal(p.helpers.parseDateText("2023-02-29"), null);
  assert.equal(p.helpers.parseDateText("1900-02-29"), null);
  assert.deepEqual({ ...p.helpers.parseDateText("2024-02-29") }, { y: "2024", m: "02", d: "29" });
  assert.deepEqual({ ...p.helpers.parseDateText("2000-02-29") }, { y: "2000", m: "02", d: "29" });

  // 在 TZ=Pacific/Apia（跳过了本地 2011-12-30）的子进程里跑 parseDateText("2011-12-30")，确认不受本地时区影响。
  const repoRoot = path.join(__dirname, "..");
  const jsdomPath = require.resolve("jsdom");
  const script = `
    const fs = require("node:fs");
    const path = require("node:path");
    const { JSDOM } = require(${JSON.stringify(jsdomPath)});
    const root = ${JSON.stringify(ROOT)};
    const scripts = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8")).content_scripts[0].js;
    const dom = new JSDOM("<!doctype html><html><body></body></html>", { runScripts: "outside-only", url: "https://forms.example.test/apply" });
    const w = dom.window;
    w.__RESUME_PRO_TEST__ = true;
    w.chrome = {
      runtime: { id: "t", getURL: (f) => f, getManifest: () => ({ version: "0.5.3" }), onMessage: { addListener() {} }, sendMessage: async () => ({}) },
      storage: { local: { get: async () => ({}), set: async () => {} }, session: { get: async () => ({}), set: async () => {} }, onChanged: { addListener() {} } }
    };
    for (const file of scripts) w.eval(fs.readFileSync(path.join(root, file), "utf8"));
    const localProbe = new Date(2011, 11, 30);
    const out = {
      tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
      localSkipped: localProbe.getDate() !== 30,
      apia: w.ResumeProHighlightTest.parseDateText("2011-12-30"),
      feb31: w.ResumeProHighlightTest.parseDateText("2021-02-31"),
      feb29NonLeap: w.ResumeProHighlightTest.parseDateText("2023-02-29"),
      feb29Leap: w.ResumeProHighlightTest.parseDateText("2024-02-29")
    };
    w.close();
    process.stdout.write(JSON.stringify(out));
  `;
  const stdout = execFileSync(process.execPath, ["-e", script], {
    cwd: repoRoot,
    env: { ...process.env, TZ: "Pacific/Apia" },
    encoding: "utf8",
    timeout: 10000
  });
  const out = JSON.parse(stdout);
  assert.equal(out.tz, "Pacific/Apia");
  assert.equal(out.localSkipped, true, "child process should actually observe Pacific/Apia skipping local 2011-12-30");
  assert.deepEqual(out.apia, { y: "2011", m: "12", d: "30" });
  assert.equal(out.feb31, null);
  assert.equal(out.feb29NonLeap, null);
  assert.deepEqual(out.feb29Leap, { y: "2024", m: "02", d: "29" });
});

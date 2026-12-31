// #301 结束时间为「至今」且日历不支持时，自动勾选同组唯一相邻「至今」复选框：
// 覆盖只读日历、可编辑单日期框、custom-select 日历、已有值/覆盖保护、已勾选不反选、
// 日历自带至今优先、开始时间/出生日期/多复选框/跨容器边界拒绝，以及 content.js 整轮填表协作。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const scanner = require("../extension/field-scan.js");

const ROOT = path.join(__dirname, "..", "extension");
const SCRIPTS = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8")).content_scripts[0].js;

const visible = (el) => {
  if (!el || el.hidden) return false;
  for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
    if (node.hidden || node.getAttribute("aria-hidden") === "true") return false;
    const style = node.getAttribute("style") || "";
    if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test(style)) return false;
  }
  return true;
};

function loadAdapter(t, html, options = {}) {
  const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, { runScripts: "outside-only" });
  const w = dom.window;
  t.after(() => w.close());
  for (const file of ["ai-helpers.js", "boss-campus.js", "custom-controls.js", "control-adapters.js"]) {
    w.eval(fs.readFileSync(path.join(ROOT, file), "utf8"));
  }
  const api = w.ResumeProControls.create({ timeoutMs: 300, settleMs: 35, isVisible: visible, ...options });
  return { w, doc: w.document, api };
}

function scanTarget(doc, label) {
  const control = scanner.scanPage(doc, { isVisible: visible }).controls.find((item) => item.label === label);
  assert.ok(control, `expected scanned control: ${label}`);
  const controlKind = control.controlKind === "date-picker" ? "date" : control.controlKind;
  return {
    kind: control.kind,
    element: control.element,
    elements: control.elements,
    root: control.root,
    controlKind,
    pickerType: control.pickerType || "",
    binding: control,
    hints: {}
  };
}

function wireCalendar(doc, trigger, { builtInPresent = false, onPresentClick = null } = {}) {
  let layer = null;
  const open = () => {
    if (layer?.isConnected) return;
    layer = doc.createElement("div");
    layer.className = "custom-calendar";
    layer.innerHTML = `<div class="cal-head"><span>2026年</span><span>10月</span></div>
      <table><tbody><tr><td>1</td><td>2</td><td>3</td></tr></tbody></table>
      ${builtInPresent ? `<button type="button" class="cal-present">至今</button>` : ""}`;
    if (builtInPresent) {
      layer.querySelector(".cal-present").addEventListener("click", () => {
        onPresentClick?.();
        layer.remove();
      });
    }
    doc.body.append(layer);
  };
  trigger.addEventListener("click", open);
  trigger.addEventListener("keydown", (event) => {
    if (event.key === "Escape") layer?.remove();
  });
  return { isOpen: () => Boolean(layer?.isConnected) };
}

function layout(w) {
  const rectOf = (el) => {
    for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
      const css = w.getComputedStyle(node);
      if (node.hidden || node.getAttribute("aria-hidden") === "true" || css.display === "none" || css.visibility === "hidden") return null;
    }
    const spec = el.closest("[data-rect]")?.getAttribute("data-rect");
    const [top, left, width, height] = spec ? spec.split(",").map(Number) : [10, 10, 300, 30];
    return { top, left, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON() { return this; } };
  };
  const empty = { top: 0, left: 0, width: 0, height: 0, right: 0, bottom: 0, x: 0, y: 0, toJSON() { return this; } };
  w.Element.prototype.getBoundingClientRect = function () { return rectOf(this) || empty; };
  w.Element.prototype.getClientRects = function () { const rect = rectOf(this); return rect ? [rect] : []; };
  w.Element.prototype.scrollIntoView = function () {};
  for (const side of ["Width", "Height"]) {
    Object.defineProperty(w.HTMLElement.prototype, `offset${side}`, {
      configurable: true,
      get() { return rectOf(this)?.[side.toLowerCase()] || 0; }
    });
  }
}

function loadPage(t, body, { resume = [], answerFn = null, confirm = true } = {}) {
  const dom = new JSDOM(`<!doctype html><html><body>${body}</body></html>`, {
    runScripts: "outside-only",
    pretendToBeVisual: true,
    url: "https://demo.form.example/apply"
  });
  const w = dom.window;
  t.after(() => w.close());
  layout(w);
  Object.defineProperty(w.document, "readyState", { get: () => "loading", configurable: true });
  const listen = w.document.addEventListener.bind(w.document);
  w.document.addEventListener = (type, ...rest) => (type === "DOMContentLoaded" ? undefined : listen(type, ...rest));
  w.__RESUME_PRO_TEST__ = true;
  let confirmCalls = 0;
  w.confirm = () => {
    confirmCalls += 1;
    return confirm;
  };
  const answers = Object.fromEntries(resume);
  const template = {
    id: "t",
    name: "测试模板",
    groups: [{ name: "工作经历", fields: resume.map(([key, value]) => ({ key, value })) }]
  };
  const data = {
    templates: [{ id: "t", name: "测试模板", fieldCount: resume.length }],
    activeTemplate: template,
    profile: { values: {}, family: [], custom: [] },
    profileRevision: 0
  };
  const fill = (message) => {
    if (answerFn) return answerFn(message);
    const matches = [];
    const unansweredIds = [];
    for (const field of message.formFields) {
      if (answers[field.label] !== undefined) matches.push({ fieldId: field.fieldId, value: answers[field.label] });
      else unansweredIds.push(field.fieldId);
    }
    return {
      success: true,
      matches,
      diagnostics: {
        ruleMatches: 0,
        aiFields: message.formFields.length,
        aiMatches: matches.length,
        unansweredIds,
        errorCode: "none"
      }
    };
  };
  w.chrome = {
    runtime: {
      id: "test-extension",
      getURL: (file) => `chrome-extension://test-extension/${file}`,
      getManifest: () => ({ version: "0.5.3" }),
      onMessage: { addListener() {} },
      sendMessage: async (message) => (message.type === "DESKTOP_RESUME_READ" ? { status: "ok", data }
        : ["ENSURE_AI_HOST", "AI_HOST_READY"].includes(message.type) ? { ready: true }
          : message.type === "AI_FILL" ? fill(message) : {})
    },
    storage: {
      local: { get: async () => ({}), set: async () => {} },
      session: { get: async () => ({}), set: async () => {} },
      onChanged: { addListener() {} }
    }
  };
  for (const file of SCRIPTS) w.eval(fs.readFileSync(path.join(ROOT, file), "utf8"));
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
  const helpers = w.ResumeProHighlightTest;
  helpers.setShadowRoot({ querySelectorAll: () => [], querySelector: (selector) => parts[selector] || null });
  return {
    w,
    doc: w.document,
    ui,
    confirmCalls: () => confirmCalls,
    run: () => helpers.handleAiFillClick({ currentTarget: ui.fill })
  };
}

test("readonly generic calendar without built-in present checks adjacent checkbox and survives disabled/cleared end box", async (t) => {
  const h = loadAdapter(t, `<form>
    <div class="date-group">
      <label>结束时间<span class="custom-date-picker"><input id="end" readonly value="2023-06" placeholder="请选择日期"></span></label>
      <label class="present-toggle"><input id="now" type="checkbox">至今</label>
    </div>
  </form>`);
  const end = h.doc.getElementById("end");
  const now = h.doc.getElementById("now");
  const cal = wireCalendar(h.doc, end);
  now.addEventListener("change", () => {
    if (now.checked) {
      end.value = "";
      end.disabled = true;
      end.readOnly = true;
    }
  });
  const target = scanTarget(h.doc, "结束时间");
  const res = await h.api.operate(target, "至今");
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.observed.presentCheckbox, true);
  assert.equal(now.checked, true);
  assert.equal(end.value, "");
  assert.equal(end.disabled, true);
  assert.equal(cal.isOpen(), false);
  // 最终只读复核：以复选框保持勾选为准，不因结束框置空/禁用误判。
  const finalCheck = h.api.check(target);
  assert.equal(finalCheck.ok, true, JSON.stringify(finalCheck));
  // 若后续被反选，最终复核如实报 value_reverted。
  now.checked = false;
  assert.equal(h.api.check(target).reason, "value_reverted");
});

test("editable single end-date picker checks adjacent present checkbox without opening calendar", async (t) => {
  const h = loadAdapter(t, `<form>
    <div class="date-row">
      <div class="el-form-item">
        <label class="el-form-item__label">结束时间</label>
        <div class="el-date-editor"><input id="end" type="text" placeholder="请选择日期"></div>
        <span class="checkbox-wrap"><input id="now" type="checkbox"><span>至今在职</span></span>
      </div>
    </div>
  </form>`);
  const end = h.doc.getElementById("end");
  const now = h.doc.getElementById("now");
  let clickedInput = 0;
  end.addEventListener("click", () => { clickedInput += 1; });
  const target = scanTarget(h.doc, "结束时间");
  const res = await h.api.operate(target, "2022.09 - 至今", { prepare: true });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(now.checked, true);
  assert.equal(clickedInput, 0);
  assert.equal(h.api.check(target).ok, true);
});

test("already checked present checkbox is treated as satisfied and never clicked to uncheck", async (t) => {
  const h = loadAdapter(t, `<form>
    <div class="date-group">
      <label>毕业时间<span class="custom-date-picker"><input id="end" readonly placeholder="请选择"></span></label>
      <label><input id="now" type="checkbox" checked>至今在读</label>
    </div>
  </form>`);
  const end = h.doc.getElementById("end");
  const now = h.doc.getElementById("now");
  wireCalendar(h.doc, end);
  let checkboxClicks = 0;
  now.addEventListener("click", () => { checkboxClicks += 1; });
  const target = scanTarget(h.doc, "毕业时间");
  const res = await h.api.operate(target, "至今");
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(now.checked, true);
  assert.equal(checkboxClicks, 0);
  assert.equal(h.api.check(target).ok, true);
});

test("calendar with built-in present option succeeds via pickPresent and does not touch external checkbox", async (t) => {
  const h = loadAdapter(t, `<form>
    <div class="date-group">
      <label>结束时间<span class="custom-date-picker"><input id="end" readonly placeholder="请选择"></span></label>
      <label><input id="now" type="checkbox">至今</label>
    </div>
  </form>`);
  const end = h.doc.getElementById("end");
  const now = h.doc.getElementById("now");
  let builtInClicks = 0;
  wireCalendar(h.doc, end, {
    builtInPresent: true,
    onPresentClick: () => {
      builtInClicks += 1;
      end.value = "至今";
    }
  });
  let externalClicks = 0;
  now.addEventListener("click", () => { externalClicks += 1; });
  const target = scanTarget(h.doc, "结束时间");
  const res = await h.api.operate(target, "至今");
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(builtInClicks, 1);
  assert.equal(end.value, "至今");
  assert.equal(now.checked, false);
  assert.equal(externalClicks, 0);
  assert.equal(res.observed.presentCheckbox, undefined);
});

test("custom-select calendar without built-in present checks adjacent native checkbox without cancelling toggle", async (t) => {
  const h = loadAdapter(t, `<form>
    <div class="date-row">
      <div class="form-item">
        <div class="form-item__title"><label for="end-input">结束时间</label></div>
        <div class="form-item__control">
          <div class="phoenix-select" id="end-select">
            <div class="phoenix-select__selected">2023/06</div>
            <input id="end-input" readonly>
          </div>
        </div>
      </div>
      <label class="phoenix-checkbox"><input id="now" type="checkbox">至今</label>
    </div>
  </form>`);
  const root = h.doc.getElementById("end-select");
  const shown = root.querySelector(".phoenix-select__selected");
  const now = h.doc.getElementById("now");
  wireCalendar(h.doc, root);
  now.addEventListener("change", () => {
    if (now.checked) {
      shown.textContent = "";
      root.classList.add("is-disabled");
      root.setAttribute("aria-disabled", "true");
    }
  });
  const target = scanTarget(h.doc, "结束时间");
  assert.equal(target.controlKind, "custom-select");
  const res = await h.api.operate(target, "至今");
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.observed.presentCheckbox, true);
  assert.equal(now.checked, true);
  assert.equal(shown.textContent, "");
  assert.equal(h.api.check(target).ok, true);
});

test("range end box checks adjacent present checkbox while range start box never does", async (t) => {
  const h = loadAdapter(t, `<form>
    <div class="date-row">
      <div class="el-date-editor el-date-editor--daterange" id="range-root">
        <input id="start" placeholder="开始日期">
        <input id="end" placeholder="结束日期">
      </div>
      <input id="present-cb" type="checkbox"><label for="present-cb">Present</label>
    </div>
  </form>`);
  const controls = scanner.scanPage(h.doc, { isVisible: visible }).controls;
  const startCtrl = controls.find((c) => c.element.id === "start");
  const endCtrl = controls.find((c) => c.element.id === "end");
  assert.equal(startCtrl.rangePart, "开始");
  assert.equal(endCtrl.rangePart, "结束");
  const toEntry = (c) => ({
    kind: "element",
    element: c.element,
    elements: c.elements,
    root: c.root,
    controlKind: "date",
    pickerType: c.pickerType,
    binding: c,
    hints: {}
  });
  const cb = h.doc.getElementById("present-cb");
  const startRes = await h.api.operate(toEntry(startCtrl), "至今");
  assert.equal(startRes.ok, false);
  assert.equal(startRes.reason, "no_option_match");
  assert.equal(cb.checked, false);

  const endRes = await h.api.operate(toEntry(endCtrl), "2021.09-至今");
  assert.equal(endRes.ok, true, JSON.stringify(endRes));
  assert.equal(cb.checked, true);
  assert.equal(h.api.check(toEntry(endCtrl)).ok, true);
});

test("refused beforeWrite guard prevents clicking adjacent present checkbox", async (t) => {
  const h = loadAdapter(t, `<form>
    <div class="date-group">
      <label>结束时间<span class="custom-date-picker"><input id="end" readonly value="2023-06"></span></label>
      <label><input id="now" type="checkbox">至今</label>
    </div>
  </form>`);
  const end = h.doc.getElementById("end");
  const now = h.doc.getElementById("now");
  wireCalendar(h.doc, end);
  const res = await h.api.operate(scanTarget(h.doc, "结束时间"), "至今", { beforeWrite: () => false });
  assert.equal(res.ok, false);
  assert.equal(res.reason, "value_changed");
  assert.equal(end.value, "2023-06");
  assert.equal(now.checked, false);
});

test("start date, birth date, missing/multiple/disabled checkboxes, foreign control and form boundary still return no_option_match", async (t) => {
  // 1. 开始时间绝不误勾
  {
    const h = loadAdapter(t, `<form>
      <div class="date-group">
        <label>开始时间<span class="custom-date-picker"><input id="start" readonly></span></label>
        <label>结束时间<span class="custom-date-picker"><input id="end" readonly></span></label>
        <label><input id="now" type="checkbox">至今</label>
      </div>
    </form>`);
    wireCalendar(h.doc, h.doc.getElementById("start"));
    const target = scanTarget(h.doc, "开始时间");
    const res = await h.api.operate(target, "至今");
    assert.equal(res.ok, false);
    assert.equal(res.reason, "no_option_match");
    assert.equal(h.doc.getElementById("now").checked, false);
  }

  // 2. 出生日期绝不误勾
  {
    const h = loadAdapter(t, `<form>
      <div class="date-group">
        <label>出生日期<span class="custom-date-picker"><input id="birth" readonly></span></label>
        <label><input id="now" type="checkbox">至今</label>
      </div>
    </form>`);
    wireCalendar(h.doc, h.doc.getElementById("birth"));
    const target = scanTarget(h.doc, "出生日期");
    const res = await h.api.operate(target, "至今");
    assert.equal(res.reason, "no_option_match");
    assert.equal(h.doc.getElementById("now").checked, false);
  }

  // 3. 无相邻至今复选框
  {
    const h = loadAdapter(t, `<form>
      <div class="date-group">
        <label>结束时间<span class="custom-date-picker"><input id="end" readonly></span></label>
        <label><input id="other" type="checkbox">全职</label>
      </div>
    </form>`);
    wireCalendar(h.doc, h.doc.getElementById("end"));
    const res = await h.api.operate(scanTarget(h.doc, "结束时间"), "至今");
    assert.equal(res.reason, "no_option_match");
    assert.equal(h.doc.getElementById("other").checked, false);
  }

  // 4. 多个可见且未禁用的至今复选框
  {
    const h = loadAdapter(t, `<form>
      <div class="date-group">
        <label>结束时间<span class="custom-date-picker"><input id="end" readonly></span></label>
        <label><input id="cb1" type="checkbox">至今</label>
        <label><input id="cb2" type="checkbox">Present</label>
      </div>
    </form>`);
    wireCalendar(h.doc, h.doc.getElementById("end"));
    const res = await h.api.operate(scanTarget(h.doc, "结束时间"), "至今");
    assert.equal(res.reason, "no_option_match");
    assert.equal(h.doc.getElementById("cb1").checked, false);
    assert.equal(h.doc.getElementById("cb2").checked, false);
  }

  // 5. 唯一至今复选框处于禁用状态
  {
    const h = loadAdapter(t, `<form>
      <div class="date-group">
        <label>结束时间<span class="custom-date-picker"><input id="end" readonly></span></label>
        <label><input id="cb" type="checkbox" disabled>至今</label>
      </div>
    </form>`);
    wireCalendar(h.doc, h.doc.getElementById("end"));
    const res = await h.api.operate(scanTarget(h.doc, "结束时间"), "至今");
    assert.equal(res.reason, "no_option_match");
    assert.equal(h.doc.getElementById("cb").checked, false);
  }

  // 6. 公共容器内混有非日期控件
  {
    const h = loadAdapter(t, `<form>
      <div class="card">
        <label>公司名称<input id="company" type="text"></label>
        <label>结束时间<span class="custom-date-picker"><input id="end" readonly></span></label>
        <label><input id="cb" type="checkbox">至今</label>
      </div>
    </form>`);
    wireCalendar(h.doc, h.doc.getElementById("end"));
    const res = await h.api.operate(scanTarget(h.doc, "结束时间"), "至今");
    assert.equal(res.reason, "no_option_match");
    assert.equal(h.doc.getElementById("cb").checked, false);
  }

  // 7. 不越过 form 边界
  {
    const h = loadAdapter(t, `<div>
      <form><div class="date-group"><label>结束时间<span class="custom-date-picker"><input id="end" readonly></span></label></div></form>
      <label><input id="outside" type="checkbox">至今</label>
    </div>`);
    wireCalendar(h.doc, h.doc.getElementById("end"));
    const res = await h.api.operate(scanTarget(h.doc, "结束时间"), "至今");
    assert.equal(res.reason, "no_option_match");
    assert.equal(h.doc.getElementById("outside").checked, false);
  }
});

test("full fill: readonly end-date + adjacent checkbox disables/clears end box and skips duplicate click on standalone 至今 field", async (t) => {
  const p = loadPage(t, `<form>
    <div class="form-item" data-rect="40,20,600,40">
      <label for="company">公司名称</label>
      <input id="company" type="text">
    </div>
    <div class="date-row" data-rect="100,20,600,50">
      <div class="form-item">
        <label for="end">结束时间</label>
        <span class="custom-date-picker"><input id="end" readonly placeholder="请选择日期"></span>
      </div>
      <label class="present-box"><input id="now" type="checkbox">至今</label>
    </div>
  </form>`, {
    resume: [["公司名称", "示例科技"], ["结束时间", "至今"]],
    answerFn: (message) => {
      // 模拟 AI 同时给了结束时间="至今" 和独立扫出的至今 checkbox="true"（同轮待填列表含两者）。
      const matches = [];
      for (const field of message.formFields) {
        if (field.label === "公司名称") matches.push({ fieldId: field.fieldId, value: "示例科技" });
        else if (field.label === "结束时间") matches.push({ fieldId: field.fieldId, value: "至今" });
        else if (field.label === "至今") matches.push({ fieldId: field.fieldId, value: "true" });
      }
      return {
        success: true,
        matches,
        diagnostics: { ruleMatches: 0, aiFields: message.formFields.length, aiMatches: matches.length, unansweredIds: [], errorCode: "none" }
      };
    }
  });
  const end = p.doc.getElementById("end");
  const now = p.doc.getElementById("now");
  wireCalendar(p.doc, end);
  let checkboxClicks = 0;
  now.addEventListener("click", () => { checkboxClicks += 1; });
  now.addEventListener("change", () => {
    if (now.checked) {
      end.value = "";
      end.disabled = true;
      end.readOnly = true;
    }
  });

  const result = await p.run();
  assert.equal(result.outcome, "success", `${p.ui.status.textContent}\n${p.ui.diag.value}`);
  assert.equal(result.filledCount, 2, p.ui.diag.value);
  assert.equal(result.unfilledCount, 0, p.ui.diag.value);
  assert.equal(p.doc.getElementById("company").value, "示例科技");
  assert.equal(now.checked, true);
  assert.equal(checkboxClicks, 1);
  assert.equal(end.value, "");
  assert.equal(end.disabled, true);
});

test("full fill: standalone 至今 checkbox in unansweredIds is reconciled and not counted as unfilled or missed", async (t) => {
  const p = loadPage(t, `<form>
    <div class="date-row" data-rect="100,20,600,50">
      <div class="form-item">
        <label for="end">结束时间</label>
        <span class="custom-date-picker"><input id="end" readonly placeholder="请选择日期"></span>
      </div>
      <label class="present-box"><input id="now" type="checkbox">至今</label>
    </div>
  </form>`, {
    resume: [["结束时间", "至今"]]
  });
  const end = p.doc.getElementById("end");
  const now = p.doc.getElementById("now");
  wireCalendar(p.doc, end);
  now.addEventListener("change", () => {
    if (now.checked) {
      end.value = "";
      end.style.display = "none";
    }
  });

  const result = await p.run();
  assert.equal(result.outcome, "success", `${p.ui.status.textContent}\n${p.ui.diag.value}`);
  assert.equal(result.filledCount, 1);
  assert.equal(result.unfilledCount, 0);
  assert.equal(now.checked, true);
  assert.doesNotMatch(p.ui.diag.value, /没有匹配的选项|字段已被页面替换|值被页面退回/);
});

test("full fill: standalone 至今 checkbox matched with false or invalid value is skipped after end-date linkage", async (t) => {
  const p = loadPage(t, `<form>
    <div class="date-row" data-rect="100,20,600,50">
      <div class="form-item">
        <label for="end">结束时间</label>
        <span class="custom-date-picker"><input id="end" readonly placeholder="请选择日期"></span>
      </div>
      <label class="present-box"><input id="now" type="checkbox">至今</label>
    </div>
  </form>`, {
    resume: [["结束时间", "至今"]],
    answerFn: (message) => {
      const matches = [];
      for (const field of message.formFields) {
        if (field.label === "结束时间") matches.push({ fieldId: field.fieldId, value: "至今" });
        else if (field.label === "至今") matches.push({ fieldId: field.fieldId, value: "false" });
      }
      return {
        success: true,
        matches,
        diagnostics: { ruleMatches: 0, aiFields: message.formFields.length, aiMatches: matches.length, unansweredIds: [], errorCode: "none" }
      };
    }
  });
  const end = p.doc.getElementById("end");
  const now = p.doc.getElementById("now");
  wireCalendar(p.doc, end);
  let clicks = 0;
  now.addEventListener("click", () => { clicks += 1; });

  const result = await p.run();
  assert.equal(result.outcome, "success", `${p.ui.status.textContent}\n${p.ui.diag.value}`);
  assert.equal(result.filledCount, 1);
  assert.equal(result.unfilledCount, 0);
  assert.equal(now.checked, true);
  assert.equal(clicks, 1);
});

test("full fill: declining overwrite on non-empty end date prevents checking adjacent 至今 checkbox", async (t) => {
  const p = loadPage(t, `<form>
    <div class="date-row" data-rect="100,20,600,50">
      <div class="form-item">
        <label for="end">结束时间</label>
        <span class="custom-date-picker"><input id="end" readonly value="2023-06" placeholder="请选择日期"></span>
      </div>
      <label class="present-box"><input id="now" type="checkbox">至今</label>
    </div>
  </form>`, {
    resume: [["结束时间", "至今"]],
    confirm: false
  });
  const end = p.doc.getElementById("end");
  const now = p.doc.getElementById("now");
  wireCalendar(p.doc, end);

  const result = await p.run();
  assert.equal(result.overwriteDeclined, true);
  assert.equal(p.confirmCalls(), 1);
  assert.equal(end.value, "2023-06");
  assert.equal(now.checked, false);
});

test("B1: antd single end-date picker with range string 2021.09-至今 checks adjacent 至今 checkbox without opening popup", async (t) => {
  const h = loadAdapter(t, `<form>
    <div class="date-row">
      <div class="ant-form-item">
        <label for="end">工作时间</label>
        <div class="ant-picker"><div class="ant-picker-input"><input id="end" readonly placeholder="请选择"></div></div>
      </div>
      <label><input id="now" type="checkbox">至今</label>
    </div>
  </form>`);
  const end = h.doc.getElementById("end");
  const now = h.doc.getElementById("now");
  let pickerClicks = 0;
  end.addEventListener("click", () => { pickerClicks += 1; });
  const target = {
    kind: "element",
    element: end,
    elements: [end],
    root: end.closest(".ant-picker"),
    controlKind: "date",
    pickerType: "antd",
    binding: { label: "工作时间", rangePart: "结束" },
    hints: {}
  };
  const res = await h.api.operate(target, "2021.09-至今");
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.observed.presentCheckbox, true);
  assert.equal(now.checked, true);
  assert.equal(pickerClicks, 0);
  assert.equal(h.api.check(target).ok, true);
});

test("A1: stops at nearest valid scope with present checkbox and does not climb into outer container", async (t) => {
  // (a) 外层容器含两个日期行，但内层结束行自带唯一 至今 复选框：应直接选中内层复选框，不因外层另一复选框被覆盖为 null。
  {
    const h = loadAdapter(t, `<form>
      <div class="outer-dates">
        <div class="start-row">
          <label>开始时间<span class="custom-date-picker"><input id="start" readonly></span></label>
          <label><input id="other-cb" type="checkbox">至今</label>
        </div>
        <div class="end-row">
          <label>结束时间<span class="custom-date-picker"><input id="end" readonly></span></label>
          <label><input id="inner-cb" type="checkbox">至今</label>
        </div>
      </div>
    </form>`);
    wireCalendar(h.doc, h.doc.getElementById("end"));
    const res = await h.api.operate(scanTarget(h.doc, "结束时间"), "至今");
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(h.doc.getElementById("inner-cb").checked, true);
    assert.equal(h.doc.getElementById("other-cb").checked, false);
  }

  // (b) 最近容器的 至今 复选框处于禁用状态，外层另有未禁用的 至今 复选框：绝不越级抓取外层复选框，返回 no_option_match。
  {
    const h = loadAdapter(t, `<form>
      <div class="outer-dates">
        <div class="end-row">
          <label>结束时间<span class="custom-date-picker"><input id="end" readonly></span></label>
          <label><input id="disabled-cb" type="checkbox" disabled>至今</label>
        </div>
        <label><input id="outer-cb" type="checkbox">至今</label>
      </div>
    </form>`);
    wireCalendar(h.doc, h.doc.getElementById("end"));
    const res = await h.api.operate(scanTarget(h.doc, "结束时间"), "至今");
    assert.equal(res.ok, false);
    assert.equal(res.reason, "no_option_match");
    assert.equal(h.doc.getElementById("disabled-cb").checked, false);
    assert.equal(h.doc.getElementById("outer-cb").checked, false);
  }
});

test("A3/C3: already-checked present checkbox respects beforeWrite, disabled state, and conflicting non-present end value", async (t) => {
  // (a) 已勾选但 beforeWrite 在日历返回后变为 false：必须报 value_changed，不能跳过守卫。
  {
    const h = loadAdapter(t, `<form>
      <div class="date-group">
        <label>结束时间<span class="custom-date-picker"><input id="end" readonly></span></label>
        <label><input id="now" type="checkbox" checked>至今</label>
      </div>
    </form>`);
    wireCalendar(h.doc, h.doc.getElementById("end"));
    let allow = true;
    h.doc.getElementById("end").addEventListener("click", () => { allow = false; });
    const res = await h.api.operate(scanTarget(h.doc, "结束时间"), "至今", { beforeWrite: () => allow });
    assert.equal(res.ok, false);
    assert.equal(res.reason, "value_changed");
  }

  // (b) 已勾选但复选框被禁用：不得报成功。
  {
    const h = loadAdapter(t, `<form>
      <div class="date-group">
        <label>结束时间<span class="custom-date-picker"><input id="end" readonly></span></label>
        <label><input id="now" type="checkbox" checked disabled>至今</label>
      </div>
    </form>`);
    wireCalendar(h.doc, h.doc.getElementById("end"));
    const res = await h.api.operate(scanTarget(h.doc, "结束时间"), "至今");
    assert.equal(res.ok, false);
    assert.equal(res.reason, "no_option_match");
  }

  // (c) 复选框已勾选但结束日期框仍有非空具体日期：不得误判为已满足 至今。
  {
    const h = loadAdapter(t, `<form>
      <div class="date-group">
        <label>结束时间<span class="custom-date-picker"><input id="end" readonly value="2023-06"></span></label>
        <label><input id="now" type="checkbox" checked>至今</label>
      </div>
    </form>`);
    wireCalendar(h.doc, h.doc.getElementById("end"));
    const res = await h.api.operate(scanTarget(h.doc, "结束时间"), "至今");
    assert.equal(res.ok, false);
    assert.equal(res.reason, "no_option_match");
  }
});

test("C4: blurs both enabled end-date input and linked present checkbox during verification", async (t) => {
  const blurred = [];
  const h = loadAdapter(t, `<form>
    <div class="date-group">
      <label>结束时间<span class="custom-date-picker"><input id="end" readonly></span></label>
      <label><input id="now" type="checkbox">至今</label>
    </div>
  </form>`, {
    blur: (el) => {
      blurred.push(el.id);
      el.blur?.();
    }
  });
  const end = h.doc.getElementById("end");
  wireCalendar(h.doc, end);
  const res = await h.api.operate(scanTarget(h.doc, "结束时间"), "至今");
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.ok(blurred.includes("end"), `expected end input blur, got ${JSON.stringify(blurred)}`);
  assert.ok(blurred.includes("now"), `expected checkbox blur, got ${JSON.stringify(blurred)}`);
  assert.ok(blurred.lastIndexOf("end") < blurred.lastIndexOf("now"), `expected end blurred before now: ${JSON.stringify(blurred)}`);
});

test("A5: full fill reconciles standalone 至今 checkbox preceding end-date field without double-count or stale recheck failure", async (t) => {
  for (const standaloneValue of ["true", "false"]) {
    const p = loadPage(t, `<form>
      <div class="date-row" data-rect="100,20,600,50">
        <label class="present-box"><input id="now" type="checkbox">至今</label>
        <div class="form-item">
          <label for="end">结束时间</label>
          <span class="custom-date-picker"><input id="end" readonly placeholder="请选择日期"></span>
        </div>
      </div>
    </form>`, {
      resume: [["结束时间", "至今"]],
      answerFn: (message) => {
        const matches = [];
        for (const field of message.formFields) {
          if (field.label === "至今") matches.push({ fieldId: field.fieldId, value: standaloneValue });
          else if (field.label === "结束时间") matches.push({ fieldId: field.fieldId, value: "至今" });
        }
        return {
          success: true,
          matches,
          diagnostics: { ruleMatches: 0, aiFields: message.formFields.length, aiMatches: matches.length, unansweredIds: [], errorCode: "none" }
        };
      }
    });
    const end = p.doc.getElementById("end");
    const now = p.doc.getElementById("now");
    wireCalendar(p.doc, end);
    let clicks = 0;
    now.addEventListener("click", () => { clicks += 1; });

    const result = await p.run();
    assert.equal(result.outcome, "success", `standalone=${standaloneValue}: ${p.ui.status.textContent}\n${p.ui.diag.value}`);
    assert.equal(result.filledCount, 1, `standalone=${standaloneValue}: expected no double-count`);
    assert.equal(result.unfilledCount, 0, `standalone=${standaloneValue}: expected zero unfilled`);
    assert.equal(now.checked, true, `standalone=${standaloneValue}`);
    assert.equal(clicks, 1, `standalone=${standaloneValue}: expected single click`);
  }
});

test("A2: full fill final recheck rebinds replaced presentCheckbox when page re-renders after fill", async (t) => {
  const p = loadPage(t, `<form>
    <div class="date-row" data-rect="100,20,600,50">
      <div class="form-item">
        <label for="end">结束时间</label>
        <span class="custom-date-picker"><input id="end" readonly placeholder="请选择日期"></span>
      </div>
      <div id="cb-host"><label class="present-box"><input id="now" type="checkbox">至今</label></div>
    </div>
    <div class="form-item" data-rect="180,20,600,40">
      <label for="company">公司名称</label>
      <input id="company" type="text">
    </div>
  </form>`, {
    resume: [["结束时间", "至今"], ["公司名称", "示例科技"]]
  });
  const end = p.doc.getElementById("end");
  const company = p.doc.getElementById("company");
  wireCalendar(p.doc, end);
  // 模拟后续字段触发页面重渲染，将原复选框 DOM 节点替换为保持 checked=true 的新节点。
  company.addEventListener("blur", () => {
    const host = p.doc.getElementById("cb-host");
    const oldCb = p.doc.getElementById("now");
    if (oldCb && oldCb.checked) {
      host.innerHTML = `<label class="present-box"><input id="now" type="checkbox" checked>至今</label>`;
    }
  });

  const result = await p.run();
  assert.equal(result.outcome, "success", `${p.ui.status.textContent}\n${p.ui.diag.value}`);
  assert.equal(result.filledCount, 2, p.ui.diag.value);
  assert.equal(result.unfilledCount, 0, p.ui.diag.value);
  assert.equal(p.doc.getElementById("now").checked, true);
});

test("full fill keeps the present toggle off for a calendar end date and leaves declarations alone", async t => {
  const sent = [];
  const p = loadPage(t, `<form><div class="date-row">
    <label>结束时间<input id="end" type="month"></label>
    <label><input type="checkbox" id="now">至今</label></div>
    <label><input type="checkbox" id="terms">本人承诺信息准确并同意向邮箱发送通知</label></form>`, {
    resume: [["结束时间", "2024-06"]],
    answerFn({ formFields }) {
      sent.push(...formFields.map(field => field.label));
      return { success: true, matches: formFields.map(field => ({ fieldId: field.fieldId, value: "2024-06" })) };
    }
  });
  const result = await p.run();
  assert.deepEqual(sent, ["结束时间", "至今"]);
  assert.equal(p.doc.getElementById("end").value, "2024-06");
  assert.equal(p.doc.getElementById("now").checked, false);
  assert.equal(p.doc.getElementById("terms").checked, false);
  assert.equal(result.unfilledCount, 0, p.ui.diag.value);
});

test("full fill checks an independent present toggle from an ongoing period", async t => {
  const p = loadPage(t, '<form><label><input type="checkbox" id="now">至今</label></form>', { resume: [["至今", "至今"]] });
  const result = await p.run();
  assert.equal(p.doc.getElementById("now").checked, true, p.ui.diag.value);
  assert.equal(result.filledCount, 1);
});

test("Beisen start date is rechecked after the linked present checkbox clears the date order error", async t => {
  const { textItem, wireForm } = require("./helpers/beisen-form.js");
  const p = loadPage(t, `<form>${textItem("start", "开始时间", 50)}
    <div class="date-row" data-rect="100,20,600,50">
      <div class="form-item" id="end"><label for="until">结束时间</label>
        <div class="form-item__control"><span class="custom-date-picker">
          <input id="until" readonly value="2021/06" placeholder="请选择日期"></span></div></div>
      <label><input id="now" type="checkbox">至今</label>
    </div></form>`, { resume: [["开始时间", "2022/09"], ["结束时间", "至今"], ["至今", "至今"]] });
  const form = wireForm(p.doc, { start: { required: true }, end: {} }, { linkage: [["start", "end"]] });
  const end = form.input("end");
  wireCalendar(p.doc, end);
  const now = p.doc.getElementById("now");
  let changed = 0;
  now.addEventListener("change", () => {
    changed += 1;
    end.value = "";
    end.dispatchEvent(new p.w.Event("blur"));
    end.disabled = true;
  });
  const result = await p.run();
  assert.ok(form.shown.includes("start:开始时间必须早于结束时间"), JSON.stringify(form.shown));
  assert.equal(changed, 1);
  assert.equal(now.checked, true, p.ui.diag.value);
  assert.equal(form.errorOf("start"), "");
  assert.equal(result.filledCount, 2, p.ui.diag.value);
  assert.equal(result.unfilledCount, 0, p.ui.diag.value);
});

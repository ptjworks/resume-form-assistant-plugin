// #301 #399 #405 文本框写入后的核对和写入被拒时的诊断。
// - 简道云的「出生年月」不是认得出的日期组件，按文本框填；组件失焦后按自己的格式改写（1998-06 → 1998-06-01）或清空，
//   原来逐字比较报「值被页面退回」。像日期的文本框改为按年月日比较，占位提示写明格式时先按它换写法。
//   简道云那样失焦后日历还开着、要点日子才交给表单的，照旧算没写上。
// - 钉钉表单的数字框收到带单位的字被拒：type=number 先取出能放心写的数字，取不出的报 format_mismatch；
//   inputmode=numeric 只是键盘提示，先照原样写，页面没收下再这样处理。
// - 写入被拒时诊断多带固定词：框里剩下的（after）、1 秒内有没有冒出弹层（overlay）、输入框的 inputmode。
//   整页都写不上时只为前 3 个框多等，按停止马上停。
// - 这些整理只用在一键填写上，侧栏和字段卡片的手动写入照原样写。
// 按 manifest 的顺序在 jsdom 里加载全部 content script，页面组件的行为用事件处理函数模拟。夹具里只有虚构的值。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const core = require("../extension/feedback-core.js");

const ROOT = path.join(__dirname, "..", "extension");
const SCRIPTS = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8")).content_scripts[0].js;

// jsdom 不排版：隐藏的元素没有框，其余给一个默认的框。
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
    Object.defineProperty(w.HTMLElement.prototype, `offset${side}`, { configurable: true,
      get() { return rectOf(this) ? (side === "Width" ? 300 : 30) : 0; } });
  }
}

// 一道题：<label for> 加输入框。attrs 原样写进 input。
const item = (id, label, attrs = "") => `<div class="form-item"><label for="${id}">${label}</label><input id="${id}" ${attrs}></div>`;

// resume：[[题目, 值]]，模板和 AI 替身的回答都按它来。测试结束时关掉窗口，停下页面上的定时器。
function page(t, body, resume = [], options = {}) {
  const dom = new JSDOM(`<!doctype html><html><body><form>${body}</form></body></html>`,
    { runScripts: "outside-only", pretendToBeVisual: true, url: "https://forms.example.test/f/demo" });
  const w = dom.window;
  t.after(() => w.close());
  layout(w);
  // 不自动插入侧栏：只测填写流程。
  Object.defineProperty(w.document, "readyState", { get: () => "loading", configurable: true });
  const listen = w.document.addEventListener.bind(w.document);
  w.document.addEventListener = (type, ...rest) => (type === "DOMContentLoaded" ? undefined : listen(type, ...rest));
  w.__RESUME_PRO_TEST__ = true;
  w.confirm = () => true;
  const answers = Object.fromEntries(resume);
  const template = { id: "t", name: "虚构模板", groups: [{ name: "基本信息", fields: resume.map(([key, value]) => ({ key, value })) }] };
  const data = { templates: [{ id: "t", name: "虚构模板", fieldCount: resume.length }], activeTemplate: template,
    profile: { values: {}, family: [], custom: [] }, profileRevision: 0 };
  const reports = [];
  const fill = (message) => {
    options.onMatch?.(w);
    const matches = message.formFields.filter((field) => answers[field.label] !== undefined)
      .map((field) => ({ fieldId: field.fieldId, value: answers[field.label] }));
    return { success: true, matches, diagnostics: { ruleMatches: 0, aiFields: message.formFields.length, aiMatches: matches.length, promptBytes: 100, errorCode: "none" } };
  };
  w.chrome = {
    runtime: { id: "test-extension", getURL: (file) => `chrome-extension://test-extension/${file}`, getManifest: () => ({ version: "0.4.4" }),
      onMessage: { addListener() {} },
      sendMessage: async (message) => {
        if (message.type === "FEEDBACK_AUTO") { reports.push(message.report.diagnostics); return null; }
        return message.type === "DESKTOP_RESUME_READ" ? { status: "ok", data }
          : ["ENSURE_AI_HOST", "AI_HOST_READY"].includes(message.type) ? { ready: true }
          : message.type === "AI_FILL" ? fill(message) : {};
      } },
    storage: { local: { get: async () => ({}), set: async () => {} }, session: { get: async () => ({}), set: async () => {} },
      onChanged: { addListener() {} } }
  };
  for (const file of SCRIPTS) w.eval(fs.readFileSync(path.join(ROOT, file), "utf8"));
  const helpers = w.ResumeProHighlightTest;
  // 页面自己的处理在 0 毫秒的定时器里，等 10 毫秒足够；弹层看 80 毫秒，日期重试防抖等 20 毫秒，测试不用等满 1 秒。
  helpers.setTextCommitWaitMs(10);
  helpers.setDateDebounceWaitMs?.(20);
  helpers.setOverlayWindowMs?.(80);
  // 日历收起动画按 200 毫秒等。
  helpers.setCalendarCloseMs?.(200);
  const ui = { status: { textContent: "", className: "" }, diag: { value: "" }, cancel: { hidden: true, disabled: false, onclick: null },
    fill: { disabled: false, textContent: "" } };
  const parts = { "#resume-pro-status": ui.status, "#resume-pro-diagnostics": { hidden: true, open: false },
    "#resume-pro-diagnostics-text": ui.diag, "#resume-pro-cancel-fill": ui.cancel, "#resume-pro-ai-fill": ui.fill };
  helpers.setShadowRoot({ querySelectorAll: () => [], querySelector: (selector) => parts[selector] || null });
  const input = (id) => w.document.getElementById(id);
  return {
    w, doc: w.document, ui, reports, input,
    // 按一键填写的方式单独填一个框：返回是否填上，原因码看 reason()。
    set: (id, value) => helpers.setElementValue({ kind: "element", element: input(id), controlKind: "text" }, value,
      undefined, undefined, undefined, { fill: true }),
    reason: (id) => helpers.textFillFailureReason(input(id)),
    run: () => helpers.handleAiFillClick({ currentTarget: ui.fill }),
    unfilledLine: () => (reports.at(-1) || "").split("\n").filter((line) => line.startsWith("- "))
  };
}

const later = (fn) => setTimeout(fn, 0);

test("#479 a stable unique field id survives a redraw that adds a same-titled field", async (t) => {
  let changed = false;
  const p = page(t, item("project", "项目名称") + item("note", "备注"), [["项目名称", "虚构项目"]], {
    onMatch(w) {
      if (changed) return;
      changed = true;
      const input = w.document.getElementById("project");
      input.replaceWith(input.cloneNode());
      w.document.querySelector("form").insertAdjacentHTML("beforeend", item("extra", "项目名称"));
    }
  });
  await p.run();
  assert.equal(p.input("project").value, "虚构项目");
});

for (const changed of [false, true]) {
  test(`a dropdown redrawn while opening is retried only with the approved value (changed=${changed})`, async (t) => {
    const p = page(t, `<div class="form-item">
      <label id="preference-label">期望城市</label>
      <button type="button" id="preference" role="combobox" aria-labelledby="preference-label"
        aria-expanded="false" aria-controls="preference-list">请选择</button>
      </div><div id="preference-list" role="listbox" hidden><div role="option">杭州市</div></div>`, [["期望城市", "杭州市"]]);
    const original = p.input("preference");
    const list = p.input("preference-list");
    let replacements = 0;
    let opened = 0;
    original.onclick = () => {
      replacements += 1;
      const fresh = original.cloneNode(true);
      if (changed) fresh.textContent = "北京市";
      original.replaceWith(fresh);
      fresh.onclick = () => {
        opened += 1;
        fresh.setAttribute("aria-expanded", "true");
        list.hidden = false;
      };
      list.firstElementChild.onclick = () => {
        fresh.textContent = "杭州市";
        fresh.setAttribute("aria-expanded", "false");
        list.hidden = true;
      };
    };
    await p.run();
    assert.equal(replacements, 1);
    assert.equal(opened, changed ? 0 : 1);
    assert.equal(p.input("preference").textContent, changed ? "北京市" : "杭州市");
  });
}

for (const invalid of ["duplicate-id", "changed-title", "changed-value", "changed-name"]) {
  test(`#479 redraw never rebinds through ${invalid}`, async (t) => {
    let changed = false;
    const p = page(t, item("project", "项目名称") + item("note", "备注"), [["项目名称", "虚构项目"]], {
      onMatch(w) {
        if (changed) return;
        changed = true;
        const input = w.document.getElementById("project");
        const fresh = input.cloneNode();
        input.replaceWith(fresh);
        // Force the old repeat-index/count locator to become unusable.
        w.document.querySelector("form").insertAdjacentHTML("beforeend", item(invalid === "duplicate-id" ? "project" : "extra", "项目名称"));
        if (invalid === "changed-title") fresh.previousElementSibling.textContent = "其他题目";
        if (invalid === "changed-value") fresh.value = "用户刚刚输入";
        if (invalid === "changed-name") fresh.name = "another-field";
      }
    });
    await p.run();
    assert.notEqual(p.input("project").value, "虚构项目");
    if (invalid === "changed-value") assert.equal(p.input("project").value, "用户刚刚输入");
  });
}

// 页面本来就有重复 id 时，id 说明不了是哪一题：仍按同名题目的序号和总数找回，和加锚点之前一样。
test("#479 ids already duplicated before the redraw fall back to the repeat locator", async (t) => {
  let changed = false;
  const p = page(t, item("project", "项目名称") + item("project", "项目名称") + item("note", "备注"), [["项目名称", "虚构项目"]], {
    onMatch(w) {
      if (changed) return;
      changed = true;
      const input = w.document.querySelectorAll("input[id='project']")[0];
      input.replaceWith(input.cloneNode());
    }
  });
  await p.run();
  assert.deepEqual(Array.from(p.doc.querySelectorAll("input[id='project']"), (input) => input.value), ["虚构项目", "虚构项目"]);
  assert.deepEqual(p.unfilledLine(), []);
});

test("#479 a duplicated id never moves a removed field onto the remaining one", async (t) => {
  let changed = false;
  const p = page(t, item("project", "项目名称") + item("project", "项目名称") + item("note", "备注"), [["项目名称", "虚构项目"]], {
    onMatch(w) {
      if (changed) return;
      changed = true;
      w.document.querySelectorAll("input[id='project']")[0].closest(".form-item").remove();
    }
  });
  await p.run();
  assert.equal(p.doc.querySelectorAll("input[id='project']").length, 1);
  assert.equal(p.unfilledLine().length, 1);
});

test("#478 text state receives focus and blur once when the page has no native focus events", async (t) => {
  const p = page(t, item("name", "姓名", 'value="待完善"'));
  const input = p.input("name");
  p.doc.hasFocus = () => false;
  input.focus = () => {};
  input.blur = () => {};
  let focused = false;
  const events = [];
  for (const event of ["focus", "focusin", "blur", "focusout"]) input.addEventListener(event, () => events.push(event));
  input.addEventListener("focusin", () => { focused = true; });
  input.addEventListener("input", () => { if (!focused) input.value = "待完善"; });
  assert.equal(await p.set("name", "虚构姓名"), true, p.reason("name"));
  assert.equal(input.value, "虚构姓名");
  assert.deepEqual(events, ["focus", "focusin", "blur", "focusout"]);
});

for (const partial of [false, true]) {
  test(`#478 focus fallback does not duplicate native events (partial=${partial})`, async (t) => {
    const p = page(t, item("name", "姓名"));
    const input = p.input("name");
    p.doc.hasFocus = () => false;
    if (partial) {
      input.focus = () => input.dispatchEvent(new p.w.FocusEvent("focus"));
      input.blur = () => input.dispatchEvent(new p.w.FocusEvent("blur"));
    }
    const counts = {};
    for (const event of ["focus", "focusin", "blur", "focusout"]) input.addEventListener(event, () => { counts[event] = (counts[event] || 0) + 1; });
    assert.equal(await p.set("name", "虚构姓名"), true);
    assert.deepEqual(counts, { focus: 1, focusin: 1, blur: 1, focusout: 1 });
  });
}

test("#478 focusing an already focused foreground input does not invent another focus transition", async (t) => {
  const p = page(t, item("name", "姓名"));
  const input = p.input("name");
  input.focus();
  p.doc.hasFocus = () => true;
  const events = [];
  for (const type of ["focus", "focusin", "blur", "focusout"]) input.addEventListener(type, () => events.push(type));
  assert.equal(await p.set("name", "虚构姓名"), true);
  assert.deepEqual(events, ["blur", "focusout"]);
});

test("#478 an unavailable fallback FocusEvent does not bypass the commit check or interrupt the fill", async (t) => {
  const p = page(t, item("name", "姓名"));
  const input = p.input("name");
  p.doc.hasFocus = () => false;
  input.focus = () => {}; input.blur = () => {};
  p.w.FocusEvent = class { constructor() { throw new Error("unavailable"); } };
  input.addEventListener("input", () => { input.value = ""; });
  assert.equal(await p.set("name", "虚构姓名"), false);
  assert.equal(p.reason("name"), "value_not_committed");
});
// 受控组件的写法：框里的字以组件状态为准，状态变了就重画。
function controlled(el, { onInput = (value) => value, onBlur = (value) => value, async = false } = {}) {
  let state = el.value;
  const render = () => { el.value = state; };
  el.addEventListener("input", () => { state = onInput(el.value); render(); });
  el.addEventListener("blur", () => {
    const apply = () => { state = onBlur(state); render(); };
    if (async) later(apply); else apply();
  });
  return { get state() { return state; } };
}
const toIsoDay = (value) => {
  const hit = /^(\d{4})[-/.年](\d{1,2})月?$/.exec(value);
  return hit ? `${hit[1]}-${hit[2].padStart(2, "0")}-01` : value;
};

// ---- #399 日期样式的文本框 ----

test("#399 出生年月: the page rewrites 1998-06 to 1998-06-01 on blur, and that counts as written", async (t) => {
  const p = page(t, item("birth", "出生年月"));
  controlled(p.input("birth"), { onBlur: toIsoDay });
  assert.equal(await p.set("birth", "1998-06"), true, p.reason("birth"));
  assert.equal(p.input("birth").value, "1998-06-01");
});

test("#399 出生年月: a rewrite a moment after blur (1998.06 → 1998-06-01) also counts as written", async (t) => {
  const p = page(t, item("birth", "出生年月"));
  controlled(p.input("birth"), { onBlur: toIsoDay, async: true });
  assert.equal(await p.set("birth", "1998.06"), true, p.reason("birth"));
  assert.equal(p.input("birth").value, "1998-06-01");
});

test("#399 equal dates only: another month or day, or a box that is not about a date, is still a rejected write", async (t) => {
  const p = page(t, item("birth", "出生年月") + item("start", "毕业时间") + item("note", "备注") + item("day", "出生日期"));
  controlled(p.input("birth"), { onBlur: () => "1998-07-01", async: true });
  controlled(p.input("start"), { onBlur: () => "2016-09-02" });
  controlled(p.input("note"), { onBlur: toIsoDay });
  controlled(p.input("day"), { onBlur: () => "1998-06-15" });
  assert.equal(await p.set("birth", "1998-06"), false);
  assert.equal(p.reason("birth"), "value_reverted");
  assert.equal(await p.set("start", "2016-09"), false, "the page picked day 2, not the 1st");
  assert.equal(p.reason("start"), "value_not_committed");
  assert.equal(await p.set("note", "1998-06"), false, "备注 is not a date box");
  assert.equal(await p.set("day", "1998-06"), false, "a day the resume never had");
});

test("#399 a box that only keeps the month (1998-06-15 → 1998-06) counts as written", async (t) => {
  const p = page(t, item("birth", "出生年月"));
  controlled(p.input("birth"), { onBlur: (value) => value.slice(0, 7) });
  assert.equal(await p.set("birth", "1998-06-15"), true, p.reason("birth"));
  assert.equal(p.input("birth").value, "1998-06");
});

test("#399 the placeholder's date format is used before writing; a day the resume lacks becomes the 1st", async (t) => {
  const cases = [
    ['placeholder="YYYY-MM-DD"', "1998-06", "1998-06-01"],
    ['placeholder="请输入，格式 yyyy/mm/dd"', "1998年6月15日", "1998/06/15"],
    ['placeholder="YYYY年MM月"', "1998-06-15", "1998年06月"],
    ['placeholder="YYYY.MM"', "1998年6月", "1998.06"],
    ['placeholder="YYYYMM"', "1998-06", "199806"],
    ['placeholder="例：2020.9"', "1998-06", "1998.6"],
    ['placeholder="如 2020-09"', "1998年6月", "1998-06"],
    // 认不出格式，或资料不是一个日期的，照原样写。
    ['placeholder="MM/DD/YYYY"', "1998-06", "1998-06"],
    ['placeholder="yyyy-mm-dd hh:mm"', "1998-06", "1998-06"],
    ['placeholder="2019.09-2023.06"', "1998-06", "1998-06"],
    ['placeholder="YYYY-MM"', "至今", "至今"],
    ['placeholder="YYYY-MM"', "Sept. 1998", "1998-09"],
    ['placeholder="YYYY-MM-DD"', "Jun 15, 1998", "1998-06-15"],
    ['placeholder="YYYY-MM"', "1998.06-2002.07", "1998.06-2002.07"]
  ];
  const p = page(t, cases.map(([attrs], index) => item(`f${index}`, "毕业时间", attrs)).join(""));
  for (const [index, [attrs, value, written]] of cases.entries()) {
    assert.equal(await p.set(`f${index}`, value), true, `${attrs}: ${p.reason(`f${index}`)}`);
    assert.equal(p.input(`f${index}`).value, written, attrs);
  }
});

test("#399 a component that clears a date not in its YYYY-MM-DD format keeps the converted date; the status says the day was set to the 1st", async (t) => {
  const p = page(t, item("birth", "出生年月", 'placeholder="YYYY-MM-DD"'), [["出生年月", "1998-06"]]);
  controlled(p.input("birth"), { onBlur: (value) => (/^\d{4}-\d{2}-\d{2}$/.test(value) ? value : ""), async: true });
  const result = await p.run();
  assert.equal(p.input("birth").value, "1998-06-01");
  assert.equal(result.filledCount, 1, p.ui.diag.value);
  assert.equal(p.ui.status.textContent, "已填写 1 个字段（1 项日期资料里只有年月，已按 1 日填写）。");
});

test("#399 a later field's focus resetting an earlier date box is caught by the final check, with what the box held", async (t) => {
  const p = page(t, item("birth", "出生年月") + item("name", "姓名"), [["出生年月", "1998-06"], ["姓名", "张三"]]);
  controlled(p.input("birth"), { onBlur: toIsoDay });
  p.input("name").addEventListener("focus", () => { p.input("birth").value = ""; });
  const result = await p.run();
  assert.equal(result.filledCount, 1);
  assert.deepEqual(p.unfilledLine(), ["- 出生日期: input[text] after=empty form=text reason=value_reverted"]);
});

test("#399 an amount example in the placeholder is not a date format: 2010.5 stays 2010.5", async (t) => {
  const p = page(t, item("pay", "期望月薪", 'placeholder="如：2000.50"') + item("pay2", "期望月薪", 'placeholder="如：2010.5"'));
  assert.equal(await p.set("pay", "2010.5"), true, p.reason("pay"));
  assert.equal(p.input("pay").value, "2010.5");
  assert.equal(await p.set("pay2", "2010.5"), true, p.reason("pay2"));
  assert.equal(p.input("pay2").value, "2010.5");
});

// 简道云式日期框：聚焦弹出日历，失焦后把框里的字改写成 YYYY-MM-DD，日历不收起；表单的值要点日子或在别处按下鼠标才有。
// closeAfterMs：失焦后过一会儿才收起（收起动画）；不给就一直开着。classes：日历外层和里面一层的类名。
function calendarBox(p, id, { closeAfterMs = null, classes = ["x-popup x-datetime-content", "x-datepicker"] } = {}) {
  const el = p.input(id);
  let popup = null;
  el.addEventListener("focus", () => {
    if (popup) return;
    popup = p.doc.createElement("div");
    popup.className = classes[0];
    popup.innerHTML = `<div class='${classes[1]}'></div>`;
    p.doc.body.append(popup);
  });
  el.addEventListener("blur", () => {
    el.value = toIsoDay(el.value);
    if (closeAfterMs !== null) setTimeout(() => { popup?.remove(); popup = null; }, closeAfterMs);
  });
}

test("#399 a date box whose calendar stays open after blur is still a rejected write when only the same date is shown", async (t) => {
  const p = page(t, item("birth", "出生年月") + item("start", "毕业时间") + item("leave", "离校时间"));
  calendarBox(p, "birth");
  calendarBox(p, "start", { closeAfterMs: 0 });
  calendarBox(p, "leave", { closeAfterMs: 80 });
  // 日历还开着：框里显示 1998-06-01，可表单没收下，和原来一样报没写上。
  assert.equal(await p.set("birth", "1998-06"), false);
  assert.equal(p.reason("birth"), "value_reverted");
  assert.equal(p.input("birth").value, "1998-06-01");
  // 日历随失焦收起的，或收起动画放完就关上的，改写成同一天算写上。
  assert.equal(await p.set("start", "2016-09"), true, p.reason("start"));
  assert.equal(p.input("start").value, "2016-09-01");
  assert.equal(await p.set("leave", "2020-06"), true, p.reason("leave"));
  assert.equal(p.input("leave").value, "2020-06-01");
});

test("#399 a calendar known only by datepicker or Calendar in its class names, with no role, is also seen as kept open", async (t) => {
  const p = page(t, item("birth", "出生年月") + item("start", "毕业时间"));
  calendarBox(p, "birth", { classes: ["x-datetime-content", "x-datepicker"] });
  calendarBox(p, "start", { classes: ["Calendar_panel__k3x", "Calendar_days__p2"] });
  assert.equal(await p.set("birth", "1998-06"), false);
  assert.equal(p.reason("birth"), "value_reverted");
  assert.equal(await p.set("start", "2016-09"), false);
  assert.equal(p.reason("start"), "value_reverted");
});

test("#399 a popup with date only inside another word (candidate, update, validate) is not taken for a calendar", async (t) => {
  // 开始时间：日历随失焦收起，同时冒出几个一直开着的建议框、提示层，类名里的 date 只是别的词的一部分。
  const p = page(t, item("start", "开始时间") + item("leave", "离校时间") + item("grad", "毕业时间"));
  calendarBox(p, "start", { closeAfterMs: 0 });
  p.input("start").addEventListener("blur", () => {
    for (const name of ["candidate-suggest", "update-tooltip", "validate-popup", "isUpdateModal"]) {
      const node = p.doc.createElement("div");
      node.className = name;
      p.doc.body.append(node);
    }
  });
  assert.equal(await p.set("start", "2016-09"), true, p.reason("start"));
  assert.equal(p.input("start").value, "2016-09-01");
  // date、datetime 单独成词的，laydate 这类，还算日历：外层只叫 x-popup x-datetime-content、里面没有日历字样的也一样。
  calendarBox(p, "leave", { classes: ["x-popup x-datetime-content", "x-panel"] });
  calendarBox(p, "grad", { classes: ["layui-laydate", "layui-laydate-main"] });
  assert.equal(await p.set("leave", "2020-06"), false);
  assert.equal(p.reason("leave"), "value_reverted");
  assert.equal(await p.set("grad", "2020-06"), false);
  assert.equal(p.reason("grad"), "value_reverted");
});

test("a suggestion list with date inside a word of its class name is reported as a list", async (t) => {
  const p = page(t, item("city", "当前城市", 'value="北京"'), [["当前城市", "上海"]]);
  controlled(p.input("city"), { onBlur: () => "北京" });
  p.input("city").addEventListener("input", () => {
    if (p.doc.querySelector(".candidate-suggest")) return;
    const list = p.doc.createElement("ul");
    list.className = "candidate-suggest";
    list.innerHTML = "<li>上海</li>";
    p.doc.body.append(list);
  });
  await p.run();
  assert.deepEqual(p.unfilledLine(), ["- 现居住地: input[text] after=previous overlay=list form=text reason=value_not_committed"]);
});

test("#399 the report for such a date box says the text was changed and a calendar came up", async (t) => {
  const p = page(t, item("birth", "出生年月"), [["出生年月", "1998-06"]]);
  calendarBox(p, "birth");
  const result = await p.run();
  assert.equal(result.filledCount, 0);
  assert.deepEqual(p.unfilledLine(), ["- 出生日期: input[text] after=other overlay=other form=text reason=value_reverted"]);
});

// ---- #405 数字框 ----

test("#405 type=number: 175cm is written as 175; nothing safe to take out is not written at all", async (t) => {
  const p = page(t, item("height", "身高", 'type="number"') + item("salary", "期望薪资", 'type="number"'));
  assert.equal(await p.set("height", "175cm"), true, p.reason("height"));
  assert.equal(p.input("height").value, "175");
  let focused = false;
  p.input("salary").addEventListener("focus", () => { focused = true; });
  assert.equal(await p.set("salary", "10k-15k"), false);
  assert.equal(p.reason("salary"), "format_mismatch");
  assert.equal(p.input("salary").value, "");
  assert.equal(focused, false, "the box is left alone");
});

test("#405 inputmode=numeric box that drops non-digits: 175cm goes in as 175, 10k-15k is not turned into 1015", async (t) => {
  const p = page(t, item("height", "身高", 'inputmode="numeric"') + item("salary", "期望薪资", 'inputmode="numeric"'));
  for (const id of ["height", "salary"]) controlled(p.input(id), { onInput: (value) => value.replace(/\D/g, "") });
  assert.equal(await p.set("height", "175cm"), true, p.reason("height"));
  assert.equal(p.input("height").value, "175");
  assert.equal(await p.set("salary", "10k-15k"), false);
  assert.equal(p.reason("salary"), "format_mismatch");
  assert.equal(p.input("salary").value, "");
});

test("#405 what counts as a number safe to take out", async (t) => {
  // inputmode 的框照原样写，页面把数字以外的字滤掉了才取数字：这里的 inputmode 框都按这样的受控组件做。
  const cases = [
    // [题目, 属性, 资料, 写进去的；null 表示不写]
    ["身高", 'type="number"', "175 cm", "175"],
    ["体重", 'type="number"', "65.5公斤", "65.5"],
    ["身高（cm）", 'type="number"', "175厘米", "175"],
    ["期望月薪（元/月）", 'inputmode="decimal"', "8000元/月", "8000"],
    ["期望月薪", 'type="number"', "¥8,000", "8000"],
    ["工作年限", 'inputmode="numeric"', "3年", "3"],
    ["年龄", 'type="number"', "２５岁", "25"],
    ["身高", 'type="number"', "175", "175"],
    // 题目写明了别的单位：取出的数字意思变了。
    ["身高（m）", 'type="number"', "175cm", null],
    ["期望月薪（千元）", 'type="number"', "8000元", null],
    ["实习时长（周）", 'inputmode="numeric"', "6个月", null],
    // 括号里除了单位还有别的话。
    ["身高（m，必填）", 'type="number"', "175cm", null],
    ["期望月薪（千元、税前）", 'type="number"', "8000元", null],
    ["身高（cm，选填）", 'type="number"', "175cm", "175"],
    // 范围、倍数、几个数、文字。
    ["期望月薪", 'type="number"', "20万", null],
    ["期望月薪", 'type="number"', "8000-10000", null],
    ["工作年限", 'inputmode="numeric"', "3年以上", null],
    // #717 #718 绩点框收到「绩点/满分」拆出绩点写入；排名等多数字写法仍不拆。
    ["GPA", 'inputmode="decimal"', "3.8/4.0", "3.8"],
    ["专业排名", 'inputmode="decimal"', "3/120", null],
    ["期望月薪", 'inputmode="numeric"', "面议", null],
    ["专业排名", 'type="number"', "前10%", null]
  ];
  const p = page(t, cases.map(([label, attrs], index) => item(`f${index}`, label, attrs)).join(""));
  for (const [index, [, attrs]] of cases.entries()) {
    if (attrs.startsWith("inputmode")) controlled(p.input(`f${index}`), { onInput: (value) => value.replace(/[^\d.]/g, "") });
  }
  for (const [index, [label, attrs, value, written]] of cases.entries()) {
    const ok = await p.set(`f${index}`, value);
    assert.equal(ok, written !== null, `${label} ${value}: ${p.reason(`f${index}`)}`);
    if (written === null) {
      assert.equal(p.reason(`f${index}`), "format_mismatch", `${label} ${value}`);
      assert.equal(p.input(`f${index}`).value, "", `${label} ${value}`);
    } else assert.equal(p.input(`f${index}`).value, written, `${label} ${value}`);
  }
});

test("#405 a pay period or a unit the question names that the resume does not match is not taken out", async (t) => {
  const cases = [
    // [题目, 属性, 资料, 写进去的；null 表示不写]
    // 资料是按年的，题目要按月（或反过来）。
    ["期望月薪", 'type="number"', "8000元/年", null],
    ["期望年薪", 'type="number"', "8000元/月", null],
    ["期望薪资（元/月）", 'type="number"', "96000元/年", null],
    ["期望月薪", 'inputmode="numeric"', "8000/年", null],
    // 题目写的是规则表外的单位。
    ["期望月薪（美元）", 'type="number"', "8000元", null],
    ["期望月薪（单位：港币）", 'type="number"', "¥8,000", null],
    ["身高（英寸）", 'type="number"', "175cm", null],
    ["体重（lb）", 'inputmode="decimal"', "65kg", null],
    // 对得上的，题目没写周期、括号里不是单位的，照取。
    ["期望月薪", 'type="number"', "8000元/月", "8000"],
    ["期望年薪（元/年）", 'type="number"', "96000元/年", "96000"],
    ["期望薪资", 'type="number"', "8000元/月", "8000"],
    ["期望月薪（税前）", 'type="number"', "8000元", "8000"],
    ["身高（选填）", 'type="number"', "175cm", "175"]
  ];
  const p = page(t, cases.map(([label, attrs], index) => item(`f${index}`, label, attrs)).join(""));
  for (const [index, [, attrs]] of cases.entries()) {
    if (attrs.startsWith("inputmode")) controlled(p.input(`f${index}`), { onInput: (value) => value.replace(/[^\d.]/g, "") });
  }
  for (const [index, [label, attrs, value, written]] of cases.entries()) {
    const ok = await p.set(`f${index}`, value);
    assert.equal(ok, written !== null, `${label} ${value}: ${p.reason(`f${index}`)}`);
    if (written === null) {
      assert.equal(p.reason(`f${index}`), "format_mismatch", `${label} ${value}`);
      assert.equal(p.input(`f${index}`).value, "", `${label} ${value}`);
    } else assert.equal(p.input(`f${index}`).value, written, `${label} ${value}`);
  }
});

test("#405 an inputmode=numeric box that turns the number away too gets back what it held before", async (t) => {
  // 身高：页面滤掉数字以外的字，失焦后又清空。175cm 照原样写、再写 175，都没收下：框里恢复成原来的 180，不留空。
  const p = page(t, item("height", "身高", 'inputmode="numeric" value="180"'));
  controlled(p.input("height"), { onInput: (value) => value.replace(/\D/g, ""), onBlur: () => "" });
  assert.equal(await p.set("height", "175cm"), false);
  assert.equal(p.reason("height"), "value_not_committed");
  assert.equal(p.input("height").value, "180");
});

test("#405 inputmode only hints the keyboard: a date or an ID number in such a box is written as before; a phone loses its spacing", async (t) => {
  const p = page(t, item("birth", "出生年月", 'inputmode="numeric"') + item("id", "证件号码", 'inputmode="numeric"')
    + item("phone", "手机号", 'type="number"'));
  assert.equal(await p.set("birth", "1998-06"), true, p.reason("birth"));
  assert.equal(p.input("birth").value, "1998-06");
  assert.equal(await p.set("id", "11010519491231002X"), true, p.reason("id"));
  assert.equal(p.input("id").value, "11010519491231002X");
  assert.equal(await p.set("phone", "+86 138-0013-8000"), true, p.reason("phone"));
  assert.equal(p.input("phone").value, "13800138000");
});

test("#481 one-click fill uses one CET certificate for the separate level and score fields", async (t) => {
  const p = page(t, '<div class="form-item"><label for="level">英语等级</label>'
    + '<select id="level"><option value="">请选择</option><option value="cet4">四级</option>'
    + '<option value="cet6">六级</option></select></div>'
    + item("score", "英语等级成绩") + item("other", "计算机等级成绩"), [
    ["证书1", "CET-6（587 分）"]
  ]);
  await p.run();
  assert.equal(p.input("level").value, "cet6");
  assert.equal(p.input("score").value, "587");
  assert.equal(p.input("other").value, "");
});

test("#481 one-click fill removes phone spacing when the field declares an 11-digit pattern", async (t) => {
  for (const pattern of ["\\d{11}", "^1\\d{10}$"]) {
    const p = page(t, item("phone", "手机号", 'pattern="' + pattern + '"') + item("intl", "国际联系电话"), [
      ["手机号", "138 0000 0000"], ["国际联系电话", "+44 7700 900123"]
    ]);
    const writes = [];
    p.input("phone").addEventListener("input", () => writes.push(p.input("phone").value));
    await p.run();
    assert.equal(p.input("phone").value, "13800000000", pattern);
    assert.ok(writes.length > 0 && writes.every(value => value === "13800000000"));
    assert.equal(p.input("intl").value, "+44 7700 900123");
  }
});

test("#481 an explicit 11-digit phone error triggers one correction through the text lifecycle", async (t) => {
  const p = page(t, item("phone", "手机号", 'aria-describedby="phone-error"')
    + '<p id="phone-error" role="alert" hidden>请输入11位手机号</p>'
    + item("other", "联系手机", 'aria-describedby="other-error"')
    + '<p id="other-error" role="alert" hidden>此号码已被使用</p>');
  const phone = p.input("phone");
  const writes = [];
  phone.addEventListener("input", () => {
    writes.push(phone.value);
    p.input("phone-error").hidden = /^\d{11}$/.test(phone.value);
  });
  p.input("other").addEventListener("input", () => { p.input("other-error").hidden = false; });
  assert.equal(await p.set("phone", "138 0000 0000"), true, p.reason("phone"));
  assert.deepEqual(writes, ["138 0000 0000", "13800000000"]);
  assert.equal(await p.set("other", "139 0000 0000"), false);
  assert.equal(p.reason("other"), "validation_not_cleared");
  assert.equal(p.input("other").value, "139 0000 0000");
});

test("#405 inputmode boxes that take any text keep what main wrote: phone with dashes, letters, ranges, spaces", async (t) => {
  const cases = [["联系方式", "138-0013-8000"], ["联系电话", "+86 13800138000"], ["学号", "2016A0123"], ["在校时间", "2016.09-2020.06"],
    ["邮政编码", "100 080"], ["身高", "175cm"]];
  const p = page(t, cases.map(([label], index) => item(`f${index}`, label, 'inputmode="numeric"')).join(""));
  for (const [index, [label, value]] of cases.entries()) {
    assert.equal(await p.set(`f${index}`, value), true, `${label}: ${p.reason(`f${index}`)}`);
    assert.equal(p.input(`f${index}`).value, value, label);
  }
});

test("#405 an inputmode=numeric box that turns the text away without dropping letters keeps its text and the reason it gave", async (t) => {
  // 证件号码：页面按 6-8-4 分段显示。离校时间：只收 8 位纯数字（YYYYMMDD），别的失焦后清空。都不是滤掉数字以外的字。
  const p = page(t, item("cert", "证件号码", 'inputmode="numeric"') + item("leave", "离校时间", 'inputmode="numeric"'));
  controlled(p.input("cert"), { onInput: (value) => value.replace(/\s/g, "").replace(/^(\d{6})(\d{8})(\w{4})$/, "$1 $2 $3") });
  controlled(p.input("leave"), { onBlur: (value) => (/^\d{8}$/.test(value) ? value : ""), async: true });
  assert.equal(await p.set("cert", "11010519491231002X"), false);
  assert.equal(p.reason("cert"), "value_not_committed");
  assert.equal(p.input("cert").value, "110105 19491231 002X");
  assert.equal(await p.set("leave", "2020-06"), false);
  assert.equal(p.reason("leave"), "value_reverted");
});

test("#710 an inputmode=numeric date box that only accepts YYYY-MM-DD is retried as 2020-06-01", async (t) => {
  const p = page(t, item("leave", "离校时间", 'inputmode="numeric"'));
  controlled(p.input("leave"), { onBlur: (value) => (/^\d{4}-\d{2}-\d{2}$/.test(value) ? value : ""), async: true });
  assert.equal(await p.set("leave", "2020-06"), true, p.reason("leave"));
  assert.equal(p.input("leave").value, "2020-06-01");
});

test("#405 联系方式 in a box that keeps only digits counts as the same phone number", async (t) => {
  // id、name 里没有 phone、tel 这类词，只靠题目认出是电话。
  const p = page(t, item("contact", "联系方式", 'inputmode="numeric"'));
  controlled(p.input("contact"), { onInput: (value) => value.replace(/\D/g, "") });
  assert.equal(await p.set("contact", "138-0013-8000"), true, p.reason("contact"));
  assert.equal(p.input("contact").value, "13800138000");
});

test("#405 the status names a number box it did not write", async (t) => {
  const p = page(t, item("salary", "期望薪资", 'inputmode="numeric"'), [["期望薪资", "10k-15k"]]);
  controlled(p.input("salary"), { onInput: (value) => value.replace(/\D/g, "") });
  const result = await p.run();
  assert.equal(result.unfilledCount, 1);
  assert.equal(p.ui.status.textContent, "已填写 0 个字段。1 项没填上：期望薪资（只能填数字），请手动补上。");
  assert.deepEqual(p.unfilledLine(), ["- 薪资: input[text] inputmode=numeric form=number reason=format_mismatch"]);
});

// ---- 写入被拒时的诊断 ----

test("a rejected write says what the box was left with and whether a popup came up, never the text itself", async (t) => {
  const p = page(t, item("birth", "出生年月") + item("city", "当前城市", 'value="北京"') + item("school", "学校"),
    [["出生年月", "1998-06"], ["当前城市", "上海"], ["学校", "示例大学"]]);
  // 出生年月：失焦后被清空，什么也没弹出。
  controlled(p.input("birth"), { onBlur: () => "", async: true });
  // 当前城市：打字时冒出建议列表，失焦后退回原来的「北京」。
  const city = controlled(p.input("city"), { onBlur: () => "北京" });
  p.input("city").addEventListener("input", () => {
    if (p.doc.querySelector(".city-suggest")) return;
    const list = p.doc.createElement("ul");
    list.className = "city-suggest";
    list.setAttribute("role", "listbox");
    list.innerHTML = "<li role='option'>上海</li>";
    p.doc.body.append(list);
  });
  // 学校：失焦后换成别的字，同时弹出一个对话框。
  controlled(p.input("school"), { onBlur: () => "（请从列表选择）" });
  p.input("school").addEventListener("blur", () => {
    const dialog = p.doc.createElement("div");
    dialog.className = "notice-modal";
    dialog.setAttribute("role", "dialog");
    dialog.textContent = "请从列表选择";
    p.doc.body.append(dialog);
  });
  const result = await p.run();
  assert.equal(result.filledCount, 0);
  assert.equal(city.state, "北京");
  const lines = p.unfilledLine();
  assert.deepEqual(lines, [
    "- 出生日期: input[text] after=empty overlay=none form=text reason=value_reverted",
    "- 现居住地: input[text] after=previous overlay=list form=text reason=value_not_committed",
    "- 学校: input[text] after=other overlay=other form=text reason=value_not_committed"
  ]);
  for (const words of ["1998", "北京", "上海", "示例大学", "请从列表选择"]) assert.ok(!p.reports.at(-1).includes(words), words);
  assert.equal(core.diagnostics(p.reports.at(-1)), p.reports.at(-1));
});

test("popup class words are matched whatever their case", async (t) => {
  const p = page(t, item("city", "当前城市", 'value="北京"'), [["当前城市", "上海"]]);
  controlled(p.input("city"), { onBlur: () => "北京" });
  p.input("city").addEventListener("input", () => {
    if (p.doc.querySelector(".CitySuggest_list__q1")) return;
    const list = p.doc.createElement("ul");
    list.className = "CitySuggest_list__q1";
    list.innerHTML = "<li>上海</li>";
    p.doc.body.append(list);
  });
  await p.run();
  assert.deepEqual(p.unfilledLine(), ["- 现居住地: input[text] after=previous overlay=list form=text reason=value_not_committed"]);
});

test("#577 rollback retries a plain text autocomplete and commits the exact new option", async (t) => {
  const p = page(t, item("school", "学校", 'name="schoolPhoneLookup"'), [["学校", "示例大学"]]);
  const input = p.input("school");
  let selected = false;
  let clicked = 0;
  input.addEventListener("input", () => {
    if (!input.value || p.doc.querySelector(".lookup-popup")) return;
    const layer = p.doc.createElement("div");
    layer.className = "lookup-popup";
    layer.style.position = "absolute";
    layer.innerHTML = "<div>示例大学分校</div><div>示例大学</div>";
    layer.firstElementChild.onclick = () => assert.fail("a partial match must not be clicked");
    layer.lastElementChild.onclick = () => { clicked++; selected = true; layer.remove(); };
    p.doc.body.append(layer);
  });
  input.addEventListener("blur", () => {
    p.doc.querySelector(".lookup-popup")?.remove();
    if (!selected) p.w.setTimeout(() => { input.value = ""; }, 0);
  });
  assert.equal((await p.run()).filledCount, 1);
  assert.equal(input.value, "示例大学");
  assert.equal(clicked, 1);
});

test("#577 rollback also commits a single exact suggestion in a filtered autocomplete popup", async (t) => {
  const p = page(t, item("school", "学校"), [["学校", "示例大学"]]);
  const input = p.input("school");
  let selected = false;
  let clicked = 0;
  input.addEventListener("input", () => {
    if (!input.value || p.doc.querySelector(".lookup-popup")) return;
    const layer = p.doc.createElement("div");
    layer.className = "lookup-popup";
    layer.style.position = "absolute";
    layer.innerHTML = "<div>示例大学</div>";
    layer.firstElementChild.onclick = () => { clicked++; selected = true; layer.remove(); };
    p.doc.body.append(layer);
  });
  input.addEventListener("blur", () => {
    p.doc.querySelector(".lookup-popup")?.remove();
    if (!selected) p.w.setTimeout(() => { input.value = ""; }, 0);
  });
  assert.equal((await p.run()).filledCount, 1);
  assert.equal(input.value, "示例大学");
  assert.equal(clicked, 1);
});

test("#577 a rollback never clicks matching text in a page dialog or an ambiguous list", async (t) => {
  for (const dialog of [true, false]) {
    await t.test(dialog ? "dialog" : "ambiguous options", async (t) => {
      const p = page(t, item("school", "学校"), [["学校", "示例大学"]]);
      const input = p.input("school");
      let clicked = 0;
      input.addEventListener("input", () => {
        if (!input.value || p.doc.querySelector(".lookup-popup")) return;
        const layer = p.doc.createElement("div");
        layer.className = "lookup-popup";
        if (dialog) layer.setAttribute("role", "dialog");
        layer.innerHTML = `<ul><li>示例大学</li><li>${dialog ? "其他院校" : "示例大学"}</li></ul>`;
        layer.onclick = () => { clicked++; };
        p.doc.body.append(layer);
      });
      input.addEventListener("blur", () => {
        p.doc.querySelector(".lookup-popup")?.remove();
        p.w.setTimeout(() => { input.value = ""; }, 0);
      });
      assert.equal((await p.run()).filledCount, 0);
      assert.equal(input.value, "");
      assert.equal(clicked, 0);
    });
  }
});

test("#528 a text field that receives input asynchronously gets one later change before blur", async (t) => {
  const p = page(t, item("award", "获奖名称"), [["获奖名称", "虚构表彰"]]);
  const input = p.input("award");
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
    accepted = model;
  });
  input.addEventListener("blur", () => {
    p.w.setTimeout(() => { input.value = accepted; }, 0);
  });
  assert.equal((await p.run()).filledCount, 1);
  assert.equal(input.value, "虚构表彰");
  assert.deepEqual(changes, ["", "虚构表彰"]);
});

test("a popup seen in an earlier fill is not reported for the same box when this fill did not watch it", async (t) => {
  // 第一次按文本框填：打字冒出建议列表，失焦后被清空。第二次页面把它包成了日期组件，按日期框填，又被退回。
  const p = page(t, '<div class="form-item"><label for="birth">出生日期</label><span id="wrap"><input id="birth"></span></div>',
    [["出生日期", "1998-06-15"]]);
  controlled(p.input("birth"), { onBlur: () => "", async: true });
  p.input("birth").addEventListener("input", () => {
    if (p.doc.querySelector(".birth-suggest")) return;
    const list = p.doc.createElement("ul");
    list.className = "birth-suggest";
    list.setAttribute("role", "listbox");
    p.doc.body.append(list);
  });
  const lines = () => p.unfilledLine().map((line) => line.replace(/^- [^:]+: /, ""));
  await p.run();
  assert.deepEqual(lines(), ["input[text] after=empty overlay=list form=text reason=value_reverted"]);
  p.doc.getElementById("wrap").className = "my-datepicker";
  await p.run();
  assert.deepEqual(lines(), ["input[text] picker=generic form=date reason=value_reverted"]);
});

test("a popup the next field opens is not put down to the box rejected before it", async (t) => {
  const p = page(t, item("birth", "出生年月") + item("school", "学校"), [["出生年月", "1998-06"], ["学校", "示例大学"]]);
  controlled(p.input("birth"), { onBlur: () => "", async: true });
  p.input("school").addEventListener("focus", () => {
    const list = p.doc.createElement("div");
    list.className = "school-dropdown";
    list.textContent = "示例大学";
    p.doc.body.append(list);
  });
  await p.run();
  assert.deepEqual(p.unfilledLine(), ["- 出生日期: input[text] after=empty overlay=none form=text reason=value_reverted"]);
});

test("a page that refuses every text only holds up the first 3 boxes to watch for popups", async (t) => {
  const labels = ["问题一", "问题二", "问题三", "问题四", "问题五", "问题六"];
  const p = page(t, labels.map((label, index) => item(`f${index}`, label)).join(""), labels.map((label) => [label, "示例答案"]));
  for (const index of labels.keys()) controlled(p.input(`f${index}`), { onBlur: () => "", async: true });
  p.reports.length = 0;
  await p.run();
  // 前 3 个看满了窗口，没有弹层报 none；后面的到下一个字段开始就停，没看到弹层不报 overlay。
  assert.deepEqual(p.unfilledLine().map((line) => line.replace(/^- [^:]+: /, "")), [
    "input[text] after=empty overlay=none form=text reason=value_reverted",
    "input[text] after=empty overlay=none form=text reason=value_reverted",
    "input[text] after=empty overlay=none form=text reason=value_reverted",
    "input[text] after=empty form=text reason=value_reverted",
    "input[text] after=empty form=text reason=value_reverted",
    "input[text] after=empty form=text reason=value_reverted"
  ]);
});

test("pressing stop while a rejected box is being watched ends the fill at once", async (t) => {
  // #402 空字段的本地匹配在等 AI 时先填，那时的取消只取消 AI 等待。两项先有内容，留到 AI 回来后填，停止才是停下填写。
  const p = page(t, item("birth", "出生年月", 'value="1990-01"') + item("name", "姓名", 'value="李四"'), [["出生年月", "1998-06"], ["姓名", "张三"]]);
  p.w.ResumeProHighlightTest.setOverlayWindowMs(5000);
  controlled(p.input("birth"), { onBlur: () => "", async: true });
  let stoppedAt = 0;
  p.input("birth").addEventListener("blur", () => setTimeout(() => { stoppedAt = Date.now(); p.ui.cancel.onclick?.(); }, 50));
  await p.run();
  assert.ok(stoppedAt > 0, "stop was pressed");
  assert.ok(Date.now() - stoppedAt < 1500, `stopped after ${Date.now() - stoppedAt}ms`);
  assert.equal(p.input("name").value, "李四", "nothing written after stop");
});

// ---- #417 只读框配网页自己的选择框 ----
// 智联（Element UI 2）的城市、学校、专业一类：只读的 el-input，值单向绑定，点开是网页自己的对话框、el-popover 或浮层。
// 照样先写（v-model 绑定的只读框写得上）；写不上的报 readonly_picker，聚焦时网页打开的对话框、浮层收起来。
function pickerDialog(p) {
  const wrapper = p.doc.createElement("div");
  wrapper.className = "el-dialog__wrapper";
  wrapper.style.display = "none";
  wrapper.innerHTML = '<div role="dialog" aria-modal="true" class="el-dialog"><div class="el-dialog__body"><span>计算机科学与技术</span><span>软件工程</span></div></div>';
  p.doc.body.append(wrapper);
  const counts = { opened: 0, escapes: 0 };
  // Element 的对话框在 window 上听 Esc，只关最上面一层。
  p.w.addEventListener("keydown", (event) => { if (event.key === "Escape") { counts.escapes += 1; wrapper.style.display = "none"; } });
  return { wrapper, counts, open: () => { counts.opened += 1; wrapper.style.display = ""; } };
}

test("a readonly box that opens the page's own picker says so, and the picker it opened is closed again", async (t) => {
  const p = page(t, item("major", "专业", 'readonly placeholder="请选择专业"') + item("name", "姓名"), [["专业", "计算机科学与技术"], ["姓名", "张三"]]);
  const dialog = pickerDialog(p);
  p.input("major").addEventListener("focus", dialog.open);
  // 单向绑定：组件按自己的状态重画，框里还是空的。
  controlled(p.input("major"), { onInput: () => "" });
  p.reports.length = 0;
  await p.run();
  assert.equal(p.reason("major"), "readonly_picker");
  assert.equal(p.input("major").value, "");
  assert.equal(p.input("name").value, "张三");
  assert.equal(dialog.counts.opened, 1);
  assert.equal(dialog.wrapper.style.display, "none", "聚焦时打开的对话框收起来了");
  assert.deepEqual(p.unfilledLine(), ["- 专业: input[text] readonly after=empty overlay=other form=text reason=readonly_picker"]);
  assert.match(p.ui.status.textContent, /专业（网页自己的选择框）/);
});

test("a readonly box bound both ways still takes the text", async (t) => {
  const p = page(t, item("major", "专业", "readonly"), [["专业", "计算机科学与技术"]]);
  const dialog = pickerDialog(p);
  await p.run();
  assert.equal(p.input("major").value, "计算机科学与技术");
  assert.equal(p.reason("major"), "");
  assert.equal(dialog.counts.escapes, 0);
});

test("a readonly box that the page empties without any picker is reported the same way and nothing is pressed", async (t) => {
  const p = page(t, item("city", "所在城市", "readonly"), [["所在城市", "上海"]]);
  const dialog = pickerDialog(p);
  controlled(p.input("city"), { onInput: () => "" });
  let presses = 0;
  p.doc.addEventListener("mousedown", () => { presses += 1; });
  assert.equal(await p.set("city", "上海"), false);
  assert.equal(p.reason("city"), "readonly_picker");
  assert.deepEqual([dialog.counts.escapes, presses], [0, 0]);
});

// 页面上本来就开着另一个对话框（不装着这个框）：Esc 可能把它关掉，不按 Esc、也不在页面上按，聚焦时打开的那一块留着。
test("a readonly box outside a dialog that was already open sends no Esc and presses nothing", async (t) => {
  const p = page(t, item("major", "专业", "readonly"), [["专业", "计算机科学与技术"]]);
  const other = p.doc.createElement("div");
  other.setAttribute("role", "dialog");
  other.className = "notice-dialog";
  other.innerHTML = "<span>请先阅读报名须知</span>";
  p.doc.body.append(other);
  const dialog = pickerDialog(p);
  p.input("major").addEventListener("focus", dialog.open);
  controlled(p.input("major"), { onInput: () => "" });
  let presses = 0;
  p.doc.addEventListener("mousedown", () => { presses += 1; });
  assert.equal(await p.set("major", "计算机科学与技术"), false);
  assert.equal(p.reason("major"), "readonly_picker");
  assert.deepEqual([dialog.counts.escapes, presses], [0, 0]);
  assert.equal(other.isConnected, true);
});

test("a readonly box inside a dialog never presses Esc: a press beside it closes the layer it opened", async (t) => {
  // 表单本身在对话框里：Esc 会把这层对话框也关掉，里面没保存的内容就没了。
  // 浮层挂在 body 下（el-popover 一类），或者就画在框旁边、和框同在一个组件里（自制选择器），都是在组件外面按下就收。
  for (const inline of [false, true]) {
    const box = `<div class="city-picker"><input id="city" readonly>${inline ? '<div class="city-popup" style="display:none"><span>北京市</span><span>上海市</span></div>' : ""}</div>`;
    const p = page(t, `<div role="dialog" class="el-dialog" id="outer"><div class="form-item"><label for="city">所在城市</label>${box}</div></div>`, [["所在城市", "上海"]]);
    let layer = p.doc.querySelector(".city-popup");
    if (!layer) {
      layer = p.doc.createElement("div");
      layer.className = "el-popover el-popper";
      layer.style.display = "none";
      layer.innerHTML = "<span>北京市</span><span>上海市</span>";
      p.doc.body.append(layer);
    }
    const component = inline ? p.doc.querySelector(".city-picker") : layer;
    let escapes = 0;
    p.w.addEventListener("keydown", (event) => { if (event.key === "Escape") escapes += 1; });
    p.doc.addEventListener("mousedown", (event) => { if (!component.contains(event.target)) layer.style.display = "none"; });
    p.input("city").addEventListener("focus", () => { layer.style.display = ""; });
    controlled(p.input("city"), { onInput: () => "" });
    assert.equal(await p.set("city", "上海"), false);
    assert.equal(p.reason("city"), "readonly_picker");
    assert.equal(escapes, 0, `inline=${inline}`);
    assert.equal(layer.style.display, "none", `inline=${inline}`);
    assert.equal(p.doc.getElementById("outer").isConnected, true);
  }
});

test("when focus brings up two layers at once, neither is touched", async (t) => {
  const p = page(t, item("city", "所在城市", "readonly"), [["所在城市", "上海"]]);
  const dialog = pickerDialog(p);
  const layer = p.doc.createElement("div");
  layer.className = "el-popover el-popper";
  layer.style.display = "none";
  p.doc.body.append(layer);
  let presses = 0;
  p.doc.addEventListener("mousedown", () => { presses += 1; });
  p.input("city").addEventListener("focus", () => { dialog.open(); layer.style.display = ""; });
  controlled(p.input("city"), { onInput: () => "" });
  assert.equal(await p.set("city", "上海"), false);
  assert.equal(p.reason("city"), "readonly_picker");
  assert.deepEqual([dialog.counts.escapes, presses, dialog.wrapper.style.display, layer.style.display], [0, 0, "", ""]);
});

// ---- 手动写入不整理 ----

test("adding then removing a date chip by hand leaves the box empty, not -01", async (t) => {
  const p = page(t, item("grad", "毕业时间", 'placeholder="YYYY-MM-DD"'));
  const helpers = p.w.ResumeProHighlightTest;
  const box = p.input("grad");
  assert.equal(await helpers.applyChipValue(box, "2020-06", "add", { start: 0, end: 0 }), true);
  assert.equal(box.value, "2020-06");
  assert.equal(await helpers.applyChipValue(box, "2020-06", "remove", { start: 7, end: 7 }), true);
  assert.equal(box.value, "");
});

test("a value put in by hand goes into a number-keyboard box as it is", async (t) => {
  const p = page(t, item("phone", "联系电话", 'inputmode="numeric"') + item("height", "身高", 'type="number"'));
  const helpers = p.w.ResumeProHighlightTest;
  assert.equal(await helpers.setElementValue(p.input("phone"), "+86 13800138000"), true);
  assert.equal(p.input("phone").value, "+86 13800138000");
  // type=number 自己清掉写不进的字：手动写入不替用户取数字，照旧报没写上。
  assert.equal(await helpers.setElementValue(p.input("height"), "175cm"), false);
  assert.equal(helpers.textFillFailureReason(p.input("height")), "value_not_committed");
});

test("the allowlist keeps the new words and drops anything else a page could put there", () => {
  const report = core.fillReport({ fieldCount: 2, unfilledControls: [
    { label: "出生年月", reasonCode: "value_reverted", observed: { after: "previous", overlay: "list" }, control: { tag: "input", type: "text", inputMode: "decimal" } },
    { label: "手机", reasonCode: "value_not_committed", observed: { after: "1998-06", overlay: "calendar" }, control: { tag: "input", type: "number", inputMode: "13800138000" } }
  ] });
  assert.match(report, /^- 出生日期: input\[text\] inputmode=decimal after=previous overlay=list reason=value_reverted$/m);
  assert.match(report, /^- 手机: input\[number\] reason=value_not_committed$/m);
  const forged = ["[未填字段]",
    "- 出生日期: input[text] inputmode=numeric after=empty overlay=other reason=format_mismatch",
    "- 学校: input[text] after=示例大学 overlay=张三 inputmode=13800138000 after=https://evil.example overlay=listbox inputmode=Numeric reason=value_reverted"
  ].join("\n");
  assert.equal(core.diagnostics(forged), ["[未填字段]",
    "- 出生日期: input[text] inputmode=numeric after=empty overlay=other reason=format_mismatch",
    "- 学校: input[text] reason=value_reverted"].join("\n"));
});

test("#301 a phone box that silently refuses a spaced number is written again as 11 digits", async (t) => {
  // 飞书招聘的手机号框：onChange 里只收数字，带空格的整段不收，也没有任何提示。
  const p = page(t, item("phone", "手机号码") + item("note", "备注"));
  const writes = [];
  controlled(p.input("phone"), { onInput: (value) => { writes.push(value); return /^\d*$/.test(value) ? value : ""; } });
  controlled(p.input("note"), { onInput: (value) => (/^\d*$/.test(value) ? value : "") });
  assert.equal(await p.set("phone", "138 5188 2340"), true, p.reason("phone"));
  assert.equal(p.input("phone").value, "13851882340");
  assert.ok(writes.includes("13851882340"));
  // 不是手机号框的不改写。
  assert.equal(await p.set("note", "138 5188 2340"), false);
  assert.equal(p.input("note").value, "");
});

test("#301 a phone box with maxlength 11 gets the spaced number as 11 digits instead of being skipped as too long", async (t) => {
  const p = page(t, item("phone", "手机号码", 'maxlength="11"'));
  assert.equal(await p.set("phone", "138 5188 2340"), true, p.reason("phone"));
  assert.equal(p.input("phone").value, "13851882340");
});

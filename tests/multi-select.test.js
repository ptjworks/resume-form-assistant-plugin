// #429 多选下拉。替身按 2026-10-31 在 Chromium 里跑真 antd 5.21.6、ant-design-vue 1.7.8、Element UI 2.15.14、
// Element Plus 2.8.8 看到的结构写（antd 3 / ant-design-vue 1.x 的替身在 antd-select.test.js）：
// antd 5：已选的是 overflow 里的 .ant-select-selection-item（带 -remove），弹层选项选中后带 -selected，再点一次取消；
//   能搜索，选上以后清掉搜索词，弹层开着，输入框失焦才收起。
// Element UI 2：已选的是 .el-select__tags 里的 .el-tag（文字在 .el-select__tags-text，删除是 .el-tag__close），
//   filterable 时在 .el-select__input 里搜；弹层 .el-select-dropdown.is-multiple 挂在 body 下，失焦不收，Esc 或点外面才收。
// Element Plus：.el-select__selection 里一项一个 .el-select__selected-item > .el-tag；没选东西时组件上看不出是多选。
// antd 6：条目外层换成 .ant-select-content-item，替身见 helpers/antd6-select.js。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { JSDOM } = require("jsdom");
const scanner = require("../extension/field-scan.js");
const helpers = require("../extension/ai-helpers.js");
const antd6 = require("./helpers/antd6-select.js");

const visible = (el) => !el.closest("[hidden]");
function load(label, control, { wrap = (html) => html } = {}) {
  const dom = new JSDOM(`<form>${wrap(`<div class="form-item"><label>${label}</label><div class="form-item-control">${control}</div></div>`)}</form>`, { runScripts: "outside-only" });
  const w = dom.window;
  for (const file of ["ai-helpers.js", "boss-campus.js", "custom-controls.js", "control-adapters.js"]) w.eval(fs.readFileSync(`extension/${file}`, "utf8"));
  const api = w.ResumeProControls.create({ timeoutMs: 200, settleMs: 35, isVisible: visible });
  const found = scanner.scanPage(w.document, { isVisible: visible }).controls.find((item) => item.label === label);
  assert.ok(found, `scanned ${label}`);
  const target = { kind: "element", element: found.element, elements: found.elements, root: found.root, controlKind: found.controlKind, hints: {} };
  return { w, doc: w.document, api, target };
}

function antd5(choices, { selected = [], search = true, noRemove = false, maxTags = Infinity } = {}) {
  const h = load("外语语种", `<div class="ant-select ant-select-multiple${search ? " ant-select-show-search" : ""}"><div class="ant-select-selector">
    <div class="ant-select-selection-overflow"><div class="ant-select-selection-overflow-item ant-select-selection-overflow-item-suffix">
    <div class="ant-select-selection-search"><input type="search" autocomplete="off" class="ant-select-selection-search-input" role="combobox"
      aria-expanded="false" aria-haspopup="listbox" aria-owns="rc_select_0_list" aria-autocomplete="list" aria-controls="rc_select_0_list" readonly></div></div></div>
    <span class="ant-select-selection-placeholder">请选择</span></div></div>`);
  const { doc } = h;
  const root = doc.querySelector(".ant-select"), input = root.querySelector("input");
  const state = { values: [...selected], clicks: [], removed: [], open: false, escapes: 0 };
  let dropdown = null;
  const renderTags = () => {
    root.querySelectorAll(".ant-select-selection-overflow-item:not(.ant-select-selection-overflow-item-suffix)").forEach((node) => node.remove());
    const suffix = root.querySelector(".ant-select-selection-overflow-item-suffix");
    // maxTagCount：多出来的折成一格「+ N ...」。
    for (const text of state.values.slice(0, maxTags)) {
      const item = doc.createElement("div"); item.className = "ant-select-selection-overflow-item";
      item.innerHTML = `<span title="${text}" class="ant-select-selection-item"><span class="ant-select-selection-item-content">${text}</span>${noRemove ? "" : '<span class="ant-select-selection-item-remove"><i></i></span>'}</span>`;
      item.querySelector(".ant-select-selection-item-remove")?.addEventListener("click", () => { state.removed.push(text); state.values = state.values.filter((v) => v !== text); renderTags(); renderList(); });
      suffix.before(item);
    }
    root.querySelector(".ant-select-selection-placeholder").hidden = state.values.length > 0;
    root.querySelector(".ant-select-selection-overflow-item-rest")?.remove();
    if (state.values.length > maxTags) {
      const rest = doc.createElement("div"); rest.className = "ant-select-selection-overflow-item ant-select-selection-overflow-item-rest";
      rest.innerHTML = `<span class="ant-select-selection-item">+ ${state.values.length - maxTags} ...</span>`;
      suffix.before(rest);
    }
  };
  const renderList = () => {
    if (!dropdown) return;
    const inner = dropdown.querySelector(".rc-virtual-list-holder-inner");
    inner.innerHTML = "";
    const items = choices.filter((t) => t.includes(input.value));
    // 超过一屏时在虚拟滚动，多出滚动条（见 virtual-list.test.js）。
    dropdown.querySelector(".rc-virtual-list-scrollbar")?.remove();
    if (items.length > 10) dropdown.querySelector(".rc-virtual-list").insertAdjacentHTML("beforeend", '<div class="rc-virtual-list-scrollbar rc-virtual-list-scrollbar-vertical"></div>');
    for (const text of items.slice(0, 10)) {
      const on = state.values.includes(text);
      const item = doc.createElement("div");
      item.className = `ant-select-item ant-select-item-option${on ? " ant-select-item-option-selected" : ""}`; item.title = text; item.setAttribute("aria-selected", String(on));
      item.innerHTML = `<div class="ant-select-item-option-content">${text}</div>`;
      // 再点一次已选的会取消。
      item.addEventListener("click", () => {
        state.clicks.push(text);
        state.values = state.values.includes(text) ? state.values.filter((v) => v !== text) : [...state.values, text];
        input.value = ""; renderTags(); renderList();
      });
      inner.append(item);
    }
  };
  const open = () => {
    if (state.open) return;
    state.open = true; input.readOnly = !search; input.setAttribute("aria-expanded", "true");
    if (!dropdown) {
      dropdown = doc.createElement("div"); dropdown.className = "ant-select-dropdown";
      dropdown.innerHTML = '<div><div role="listbox" id="rc_select_0_list"></div><div class="rc-virtual-list"><div class="rc-virtual-list-holder"><div><div class="rc-virtual-list-holder-inner"></div></div></div></div></div>';
      doc.body.append(dropdown);
    }
    dropdown.hidden = false; renderList();
  };
  const close = () => { state.open = false; input.readOnly = true; input.value = ""; input.setAttribute("aria-expanded", "false"); if (dropdown) dropdown.hidden = true; };
  root.querySelector(".ant-select-selector").addEventListener("click", open);
  input.addEventListener("input", () => setTimeout(renderList, 10));
  input.addEventListener("blur", close);
  input.addEventListener("keydown", (event) => { if (event.key === "Escape") { state.escapes += 1; close(); } });
  renderTags();
  return { ...h, root, input, state, isOpen: () => state.open };
}

function elementUi(choices, { selected = [], filterable = true, dialog = false } = {}) {
  const h = load("掌握语言", `<div class="el-select"><div class="el-select__tags"><span></span>${filterable ? '<input type="text" autocomplete="off" class="el-select__input">' : ""}</div>
    <div class="el-input el-input--suffix"><input type="text" readonly autocomplete="off" placeholder="请选择" class="el-input__inner"></div></div>`,
  { wrap: dialog ? (html) => `<div class="el-dialog" role="dialog" aria-modal="true">${html}</div>` : undefined });
  const { doc } = h;
  const root = doc.querySelector(".el-select"), search = root.querySelector(".el-select__input");
  const state = { values: [...selected], clicks: [], removed: [], open: false, escapes: 0, presses: 0 };
  let dropdown = null;
  const renderTags = () => {
    const holder = root.querySelector(".el-select__tags > span");
    holder.innerHTML = "";
    for (const text of state.values) {
      const tag = doc.createElement("span"); tag.className = "el-tag el-tag--info el-tag--small";
      tag.innerHTML = `<span class="el-select__tags-text">${text}</span><i class="el-tag__close el-icon-close"></i>`;
      tag.querySelector(".el-tag__close").addEventListener("click", (event) => { event.stopPropagation(); state.removed.push(text); state.values = state.values.filter((v) => v !== text); renderTags(); renderList(); });
      holder.append(tag);
    }
    root.querySelector(".el-input__inner").placeholder = state.values.length ? "" : "请选择";
  };
  const renderList = () => {
    if (!dropdown) return;
    const list = dropdown.querySelector("ul");
    list.innerHTML = "";
    for (const text of choices) {
      const li = doc.createElement("li");
      li.className = `el-select-dropdown__item${state.values.includes(text) ? " selected" : ""}`;
      li.innerHTML = `<span>${text}</span>`;
      if (search && search.value && !text.includes(search.value)) li.hidden = true;
      li.addEventListener("click", () => {
        state.clicks.push(text);
        state.values = state.values.includes(text) ? state.values.filter((v) => v !== text) : [...state.values, text];
        if (search) search.value = "";
        renderTags(); renderList();
      });
      list.append(li);
    }
  };
  const open = () => {
    state.open = true;
    if (!dropdown) {
      dropdown = doc.createElement("div"); dropdown.className = "el-select-dropdown el-popper is-multiple";
      dropdown.innerHTML = '<div class="el-scrollbar"><div class="el-select-dropdown__wrap"><ul class="el-scrollbar__view el-select-dropdown__list"></ul></div></div>';
      doc.body.append(dropdown);
    }
    dropdown.hidden = false; renderList();
  };
  const close = () => { state.open = false; if (dropdown) dropdown.hidden = true; };
  root.addEventListener("click", () => (state.open ? close() : open()));
  search?.addEventListener("input", () => setTimeout(renderList, 10));
  for (const input of root.querySelectorAll("input")) input.addEventListener("keydown", (event) => { if (event.key === "Escape") { state.escapes += 1; close(); } });
  // 点外面才收（clickoutside 看 mousedown、mouseup）。
  doc.addEventListener("mouseup", (event) => { if (!root.contains(event.target) && !dropdown?.contains(event.target)) { state.presses += 1; close(); } });
  renderTags();
  return { ...h, root, state, isOpen: () => state.open };
}

function elementPlus(choices, { selected = [] } = {}) {
  const h = load("会的语言", `<div class="el-select"><div class="el-select__wrapper is-filterable"><div class="el-select__selection">
    <div class="el-select__selected-item el-select__input-wrapper"><input type="text" class="el-select__input" autocomplete="off" role="combobox"
      aria-controls="el-id-1" aria-expanded="false" aria-autocomplete="none" aria-haspopup="listbox"></div></div></div></div>`);
  const { doc } = h;
  const root = doc.querySelector(".el-select"), input = root.querySelector("input");
  const state = { values: [...selected], clicks: [], open: false, escapes: 0 };
  let popper = null;
  const renderTags = () => {
    root.querySelectorAll(".el-select__selected-item:not(.el-select__input-wrapper)").forEach((node) => node.remove());
    for (const text of state.values) {
      const item = doc.createElement("div"); item.className = "el-select__selected-item";
      item.innerHTML = `<span class="el-tag is-closable el-tag--info"><span class="el-tag__content"><span class="el-select__tags-text">${text}</span></span><i class="el-icon el-tag__close"></i></span>`;
      root.querySelector(".el-select__input-wrapper").before(item);
    }
  };
  const renderList = () => {
    const list = popper.querySelector("ul");
    list.innerHTML = "";
    for (const text of choices.filter((t) => t.includes(input.value))) {
      const on = state.values.includes(text);
      const li = doc.createElement("li");
      li.className = `el-select-dropdown__item${on ? " is-selected" : ""}`; li.setAttribute("role", "option"); li.setAttribute("aria-selected", String(on));
      li.innerHTML = `<span>${text}</span>`;
      li.addEventListener("click", () => { state.clicks.push(text); state.values = on ? state.values.filter((v) => v !== text) : [...state.values, text]; input.value = ""; renderTags(); renderList(); });
      list.append(li);
    }
  };
  root.querySelector(".el-select__wrapper").addEventListener("click", () => {
    state.open = true; input.setAttribute("aria-expanded", "true");
    if (!popper) {
      popper = doc.createElement("div"); popper.className = "el-select__popper el-popper";
      popper.innerHTML = '<div class="el-select-dropdown is-multiple"><div class="el-scrollbar"><ul id="el-id-1" class="el-select-dropdown__list" role="listbox"></ul></div></div>';
      doc.body.append(popper);
    }
    popper.hidden = false; renderList();
  });
  input.addEventListener("input", () => setTimeout(renderList, 10));
  input.addEventListener("keydown", (event) => { if (event.key === "Escape") { state.escapes += 1; state.open = false; popper.hidden = true; } });
  renderTags();
  return { ...h, root, state, isOpen: () => state.open };
}

const LANGS = ["英语", "日语", "韩语", "法语", "德语", "俄语", "西班牙语"];

test("splitMultipleValues: list separators split, slashes and spaces do not, repeats are dropped", () => {
  assert.deepEqual(helpers.splitMultipleValues("英语、日语，韩语;法语；德语|俄语｜英语"), ["英语", "日语", "韩语", "法语", "德语", "俄语"]);
  assert.deepEqual(helpers.splitMultipleValues("C/C++\nJava EE"), ["C/C++", "Java EE"]);
  assert.deepEqual(helpers.splitMultipleValues(" 、 "), []);
});

test("AI answers for a multiple select are checked part by part against its options", () => {
  const field = { fieldId: "lang", label: "外语语种", inputType: "select", multiple: true, options: ["请选择", ...LANGS] };
  assert.deepEqual(helpers.filterValidMatches([field], [{ fieldId: "lang", value: "英语、日语" }]), [{ fieldId: "lang", value: "英语、日语" }]);
  assert.deepEqual(helpers.filterValidMatches([field], [{ fieldId: "lang", value: "英语、拉丁语" }]), []);
  // 单选照旧整段比。
  assert.deepEqual(helpers.filterValidMatches([{ ...field, multiple: undefined }], [{ fieldId: "lang", value: "英语、日语" }]), []);
});

test("antd 5 multiple select: each value is picked, the dropdown is closed and the tags are checked", async () => {
  const h = antd5(LANGS);
  assert.equal(h.target.controlKind, "custom-select");
  const result = await h.api.operate(h.target, "英语、日语");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.state.values, ["英语", "日语"]);
  assert.deepEqual(h.state.clicks, ["英语", "日语"]);
  assert.equal(h.isOpen(), false, "closed after picking");
  assert.equal(h.api.check(h.target).ok, true);
  h.state.values = ["英语"]; h.root.querySelectorAll(".ant-select-selection-overflow-item:not(.ant-select-selection-overflow-item-suffix)")[1].remove();
  assert.equal(h.api.check(h.target).ok, false, "a tag that went away is noticed");
});

test("antd 5 multiple select: a value off the first screen is searched for, an already picked one is not clicked again, synonyms count", async () => {
  const cities = Array.from({ length: 40 }, (_, i) => `城市${String(i + 1).padStart(2, "0")}`);
  const h = antd5(cities);
  const result = await h.api.operate(h.target, "城市03、城市37");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.state.values, ["城市03", "城市37"]);
  // 已经选着的同名项不再点（antd 再点一次会取消）。
  const picked = antd5(LANGS, { selected: ["英语"] });
  const again = await picked.api.operate(picked.target, "英语、日语");
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.deepEqual(picked.state.clicks, ["日语"]);
  assert.deepEqual(picked.state.values, ["英语", "日语"]);
  // 外语等级按同义写法选（选项里有几种外语等级）。
  const levels = antd5(["四级", "六级", "专四", "专八"]);
  const synonym = await levels.api.operate(levels.target, "CET-6、专业英语八级");
  assert.equal(synonym.ok, true, JSON.stringify(synonym));
  assert.deepEqual(levels.state.values, ["六级", "专八"]);
});

test("antd 5 multiple select: tags that are not wanted are removed, wanted ones are kept", async () => {
  const h = antd5(LANGS, { selected: ["韩语", "英语"] });
  const result = await h.api.operate(h.target, "英语、日语");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.state.removed, ["韩语"]);
  assert.deepEqual(h.state.values, ["英语", "日语"]);
});

test("antd 5 multiple select already showing exactly the wanted values is left alone", async () => {
  const h = antd5(LANGS, { selected: ["日语", "英语"] });
  const result = await h.api.operate(h.target, "英语、日语");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.state.clicks, []);
  assert.deepEqual(h.state.removed, []);
});

test("antd 5 multiple select: a value with no option stops there, a tag without a remove button is not touched", async () => {
  const h = antd5(LANGS);
  const result = await h.api.operate(h.target, "英语、拉丁语、日语");
  assert.equal(result.reason, "no_option_match", JSON.stringify(result));
  assert.deepEqual(h.state.clicks, ["英语"], "nothing after the missing value is clicked");
  assert.equal(h.isOpen(), false, "the dropdown is closed after the failure");
  const fixed = antd5(LANGS, { selected: ["韩语"], noRemove: true });
  const refused = await fixed.api.operate(fixed.target, "英语");
  assert.equal(refused.reason, "unsupported_control");
  assert.deepEqual(fixed.state.clicks, []);
  assert.deepEqual(fixed.state.values, ["韩语"]);
});

test("antd 5 multiple select: when a wanted value is missing, the tags picked before are kept", async () => {
  const h = antd5(LANGS, { selected: ["韩语"] });
  const result = await h.api.operate(h.target, "英语、拉丁语");
  assert.equal(result.reason, "no_option_match", JSON.stringify(result));
  assert.deepEqual(h.state.removed, [], "韩语 is only removed once everything wanted is picked");
  assert.deepEqual(h.state.values, ["韩语", "英语"]);
});

test("antd 5 multiple select: an option whose text holds a list separator is one value, and more than ten values are picked", async () => {
  const h = antd5(["Java、C++", "Go", "Rust"]);
  const result = await h.api.operate(h.target, "Java、C++");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.state.values, ["Java、C++"]);
  const cities = Array.from({ length: 40 }, (_, i) => `城市${String(i + 1).padStart(2, "0")}`);
  const many = antd5(cities);
  const wanted = cities.slice(0, 12);
  const all = await many.api.operate(many.target, wanted.join("、"));
  assert.equal(all.ok, true, JSON.stringify(all));
  assert.deepEqual(many.state.values, wanted);
});

test("antd 5 multiple select: a hidden + N slot left by rc-overflow is not taken for collapsed tags", async () => {
  const h = antd5(LANGS, { selected: ["英语"] });
  const rest = h.doc.createElement("div"); rest.className = "ant-select-selection-overflow-item ant-select-selection-overflow-item-rest"; rest.style.opacity = "0";
  rest.innerHTML = '<span class="ant-select-selection-item">+ 0 ...</span>';
  h.root.querySelector(".ant-select-selection-overflow-item-suffix").before(rest);
  const result = await h.api.operate(h.target, "英语、日语");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.state.values, ["英语", "日语"]);
});

test("Element UI 2 multiple select: a value that cannot be found leaves no search text behind and the dropdown closed", async () => {
  const h = elementUi(LANGS);
  const search = h.root.querySelector(".el-select__input");
  const result = await h.api.operate(h.target, "日语、拉丁语");
  assert.equal(result.reason, "no_option_match", JSON.stringify(result));
  assert.deepEqual(h.state.values, ["日语"]);
  assert.equal(search.value, "", "the query typed for 拉丁语 is cleared");
  assert.equal(h.isOpen(), false);
});

test("antd 5 multiple select whose tags fold into + N while picking stops as unsupported, with the dropdown closed", async () => {
  const h = antd5(LANGS, { maxTags: 2 });
  const result = await h.api.operate(h.target, "英语、日语、韩语、法语");
  assert.equal(result.reason, "unsupported_control", JSON.stringify(result));
  assert.deepEqual(h.state.values, ["英语", "日语", "韩语"], "stops once the tags can no longer be read");
  assert.equal(h.isOpen(), false);
});

test("antd 5 multiple select: a value holding a separator that is one option off the first screen is searched as a whole, not split", async () => {
  const fillers = Array.from({ length: 30 }, (_, i) => `技能${String(i + 1).padStart(2, "0")}`);
  const h = antd5([...fillers, "Java", "C++", "Java、C++"]);
  const result = await h.api.operate(h.target, "Java、C++");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.state.values, ["Java、C++"]);
  // 整段不是一项时照旧拆开选。
  const split = antd5([...fillers, "Java", "C++"]);
  const both = await split.api.operate(split.target, "Java、C++");
  assert.equal(both.ok, true, JSON.stringify(both));
  assert.deepEqual(split.state.values, ["Java", "C++"]);
});

test("a real option called +86 is a tag like any other, while a + 2 tag without a close button is a folded one", async () => {
  const h = elementUi(["+86", "+852", "+1"], { selected: ["+86"] });
  assert.deepEqual(Array.from(h.w.ResumeProCustomControls.readSelection(h.target).texts), ["+86"]);
  const result = await h.api.operate(h.target, "+86、+852");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.state.values, ["+86", "+852"]);
  // Element 的 collapse-tags：「+ 1」这一格没有删除按钮。
  const folded = elementUi(LANGS, { selected: ["英语"] });
  folded.root.querySelector(".el-select__tags > span").insertAdjacentHTML("beforeend", '<span class="el-tag el-tag--info"><span class="el-select__tags-text">+ 1</span></span>');
  assert.equal(folded.w.ResumeProCustomControls.readSelection(folded.target), null);
});

test("Element tags outside the select's own tag area are not read as its selection", async () => {
  const h = elementUi(LANGS, { selected: ["俄语"] });
  h.root.querySelector(".el-input").insertAdjacentHTML("beforeend", '<span class="el-tag">说明</span>');
  assert.deepEqual(Array.from(h.w.ResumeProCustomControls.readSelection(h.target).texts), ["俄语"]);
});

test("antd multiple select with collapsed tags (+ N) is not guessed", async () => {
  const h = antd5(LANGS, { selected: ["英语"] });
  const rest = h.doc.createElement("div"); rest.className = "ant-select-selection-overflow-item ant-select-selection-overflow-item-rest";
  rest.innerHTML = '<span class="ant-select-selection-item">+ 2 ...</span>';
  h.root.querySelector(".ant-select-selection-overflow-item-suffix").before(rest);
  const result = await h.api.operate(h.target, "英语、日语");
  assert.equal(result.reason, "unsupported_control");
  assert.deepEqual(h.state.clicks, []);
});

// #429 antd 6（@rc-component/select 1.x）：标签在 .ant-select-content-item 里，折起来的一格是 .ant-select-content-item-rest。
function antd6Multi(choices, { selected = [], maxTags = Infinity } = {}) {
  const h = load("外语语种", antd6.selectHtml("ant", { multiple: true }));
  const root = h.doc.querySelector(".ant-select");
  const state = antd6.wire(h.doc, root, choices, { multiple: true, values: selected, maxTags });
  return { ...h, root, state };
}

test("antd 6 multiple select: each value is picked, tags not wanted are removed and the dropdown is closed", async () => {
  const h = antd6Multi(LANGS, { selected: ["韩语", "英语"] });
  assert.deepEqual(Array.from(h.w.ResumeProCustomControls.readSelection(h.target).texts), ["韩语", "英语"]);
  const result = await h.api.operate(h.target, "英语、日语");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.state.clicks, ["日语"], "英语 is already picked");
  assert.deepEqual(h.state.removed, ["韩语"]);
  assert.deepEqual(h.state.values, ["英语", "日语"]);
  assert.equal(h.state.open, false, "closed after picking");
  assert.equal(h.api.check(h.target).ok, true);
});

test("antd 6 multiple select with tags folded into + N is not guessed", async () => {
  const h = antd6Multi(LANGS, { selected: ["英语", "法语", "德语"], maxTags: 1 });
  assert.equal(h.w.ResumeProCustomControls.readSelection(h.target), null);
  const result = await h.api.operate(h.target, "英语、日语");
  assert.equal(result.reason, "unsupported_control");
  assert.deepEqual(h.state.clicks, []);
});

test("Element UI 2 multiple select: values are searched and picked, removed tags go, the dropdown is closed with Escape", async () => {
  const h = elementUi(LANGS, { selected: ["俄语"] });
  const result = await h.api.operate(h.target, "日语、德语");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.state.removed, ["俄语"]);
  assert.deepEqual(h.state.values, ["日语", "德语"]);
  assert.equal(h.isOpen(), false);
  assert.equal(h.state.escapes, 1);
  assert.equal(h.api.check(h.target).ok, true);
});

test("Element UI 2 multiple select in a dialog is closed without Escape", async () => {
  const h = elementUi(LANGS, { dialog: true });
  let escapes = 0;
  h.doc.addEventListener("keydown", (event) => { if (event.key === "Escape") escapes += 1; });
  const result = await h.api.operate(h.target, "英语");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(escapes, 0, "no Escape inside a dialog (#409)");
  assert.equal(h.isOpen(), false);
});

test("Element Plus multiple select: an empty one is recognised once open, one with tags from the start", async () => {
  const empty = elementPlus(LANGS);
  const first = await empty.api.operate(empty.target, "英语、法语");
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.deepEqual(empty.state.values, ["英语", "法语"]);
  assert.equal(empty.isOpen(), false);
  const shown = elementPlus(LANGS, { selected: ["法语"] });
  assert.equal(shown.w.ResumeProCustomControls.hasExistingValue(shown.target), true);
  assert.deepEqual(Array.from(shown.w.ResumeProCustomControls.readSelection(shown.target).texts), ["法语"]);
  const second = await shown.api.operate(shown.target, "法语、西班牙语");
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.deepEqual(shown.state.clicks, ["西班牙语"]);
});

test("native multiple select: every part chooses one option, any unmatched part leaves it untouched", async () => {
  const dom = new JSDOM(`<form><label for="lang">外语语种</label><select id="lang" multiple><option value="">请选择</option>${LANGS.map((t, i) => `<option value="${i}">${t}</option>`).join("")}</select></form>`, { runScripts: "outside-only" });
  const w = dom.window;
  for (const file of ["ai-helpers.js", "boss-campus.js", "custom-controls.js", "control-adapters.js"]) w.eval(fs.readFileSync(`extension/${file}`, "utf8"));
  const api = w.ResumeProControls.create({ timeoutMs: 200, settleMs: 35, isVisible: visible });
  const select = w.document.getElementById("lang");
  const target = { kind: "element", element: select, elements: [select], root: select, controlKind: "select" };
  const chosen = () => Array.from(select.selectedOptions, (option) => option.text);
  const result = await api.operate(target, "日语、英语");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(chosen(), ["英语", "日语"]);
  const missing = await api.operate(target, "法语、拉丁语");
  assert.equal(missing.reason, "no_option_match");
  assert.deepEqual(chosen(), ["英语", "日语"], "unchanged");
  // 重新填写时只留这次要的。
  const replaced = await api.operate(target, "法语");
  assert.equal(replaced.ok, true, JSON.stringify(replaced));
  assert.deepEqual(chosen(), ["法语"]);
  // 选项文字里本来就带顿号：整段是一项。
  select.insertAdjacentHTML("beforeend", '<option value="x">Java、C++</option>');
  const whole = await api.operate(target, "Java、C++");
  assert.equal(whole.ok, true, JSON.stringify(whole));
  assert.deepEqual(chosen(), ["Java、C++"]);
  assert.deepEqual(helpers.filterValidMatches([{ fieldId: "skill", label: "技能", inputType: "select", multiple: true, options: ["Java、C++", "Go"] }],
    [{ fieldId: "skill", value: "Java、C++" }]), [{ fieldId: "skill", value: "Java、C++" }]);
});

// #785 Fusion (@alifd/next) mode="multiple" & mode="tag" selects.
function fusionMulti(choices, { mode = "multiple", selected = [], maxTagCount = Infinity, compact = false, dialog = false } = {}) {
  const modeClass = mode === "tag" ? "next-select-tag" : "next-select-multiple";
  const h = load("技能标签", `<span class="next-select next-select-trigger ${modeClass} next-medium next-has-search" aria-haspopup="true" aria-expanded="false">
    <span class="next-input next-medium next-select-inner">
      <span class="next-select-values next-input-text-field">
        <span class="next-select-trigger-search"><input role="combobox" autocomplete="off" value="" placeholder="请选择"></span>
      </span>
    </span>
    <span class="next-sr-only" aria-live="polite"></span>
  </span>`, { wrap: dialog ? (html) => `<div class="next-dialog" role="dialog" aria-modal="true">${html}</div>` : undefined });
  const { doc } = h;
  const root = doc.querySelector(".next-select");
  const input = root.querySelector("input");
  const valuesBox = root.querySelector(".next-select-values");
  const searchWrap = root.querySelector(".next-select-trigger-search");
  const state = { values: [...selected], clicks: [], removed: [], open: false, escapes: 0 };
  let overlay = null;

  const renderTags = () => {
    valuesBox.querySelectorAll(".next-tag, .next-select-tag-compact").forEach((n) => n.remove());
    if (compact && state.values.length) {
      const sum = doc.createElement("div");
      sum.className = "next-select-tag-compact";
      sum.textContent = `已选择 ${state.values.length}/${Math.max(choices.length, state.values.length)} 项`;
      searchWrap.before(sum);
      return;
    }
    const visibleVals = state.values.slice(0, maxTagCount);
    for (const text of visibleVals) {
      const tag = doc.createElement("div");
      tag.className = "next-tag next-tag-closable next-tag-normal next-medium";
      tag.innerHTML = `<span class="next-tag-body">${text}</span><span class="next-tag-close-btn" role="button" aria-label="删除"><i class="next-icon next-icon-close"></i></span>`;
      tag.querySelector(".next-tag-close-btn").addEventListener("click", (event) => {
        event.stopPropagation();
        state.removed.push(text);
        state.values = state.values.filter((v) => v !== text);
        renderTags();
        renderList();
      });
      searchWrap.before(tag);
    }
    if (state.values.length > maxTagCount) {
      const collapsed = doc.createElement("div");
      collapsed.className = "next-tag next-tag-normal next-medium";
      collapsed.innerHTML = `<span class="next-tag-body">已选择 ${state.values.length}/${Math.max(choices.length, state.values.length)} 项</span>`;
      searchWrap.before(collapsed);
    }
  };
  const renderList = () => {
    if (!overlay) return;
    const ul = overlay.querySelector("ul[role='listbox']");
    ul.innerHTML = "";
    const q = input.value.trim();
    const list = choices.filter((t) => !q || t.includes(q));
    if (mode === "tag" && q && !list.includes(q)) list.unshift(q);
    for (const text of list) {
      const on = state.values.includes(text);
      const li = doc.createElement("li");
      li.setAttribute("role", "option");
      li.setAttribute("aria-selected", String(on));
      li.className = `next-menu-item next-select-menu-item${on ? " next-selected" : ""}`;
      li.innerHTML = `<div class="next-menu-item-inner"><span class="next-menu-item-text">${text}</span></div>`;
      li.addEventListener("click", () => {
        state.clicks.push(text);
        state.values = state.values.includes(text) ? state.values.filter((v) => v !== text) : [...state.values, text];
        input.value = "";
        renderTags();
        renderList();
      });
      ul.append(li);
    }
  };
  const open = () => {
    if (state.open) return;
    state.open = true;
    root.setAttribute("aria-expanded", "true");
    if (!overlay) {
      overlay = doc.createElement("div");
      overlay.className = "next-overlay-wrapper opened";
      overlay.innerHTML = `<div class="next-overlay-inner next-select-popup-wrap">
        <div class="next-select-menu-wrapper"><ul role="listbox" aria-multiselectable="true" class="next-menu next-select-menu"></ul></div></div>`;
      doc.body.append(overlay);
    }
    overlay.hidden = false;
    renderList();
  };
  const close = () => { state.open = false; root.setAttribute("aria-expanded", "false"); if (overlay) overlay.hidden = true; };
  root.querySelector(".next-select-inner").addEventListener("click", open);
  input.addEventListener("input", () => setTimeout(renderList, 10));
  doc.addEventListener("keydown", (event) => { if (event.key === "Escape" && state.open) { state.escapes += 1; close(); } });
  doc.addEventListener("mouseup", (event) => { if (state.open && !root.contains(event.target) && !overlay?.contains(event.target)) close(); });
  renderTags();
  return { ...h, root, input, state, isOpen: () => state.open };
}

test("#785 Fusion multiple select picks values, removes unwanted tags and closes with Escape", async () => {
  const h = fusionMulti(LANGS, { mode: "multiple", selected: ["俄语", "英语"] });
  assert.equal(h.w.ResumeProCustomControls.describe(h.target).library, "fusion");
  assert.equal(h.w.ResumeProCustomControls.describe(h.target).multiple, true);
  const result = await h.api.operate(h.target, "英语、日语");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.state.clicks, ["日语"]);
  assert.deepEqual(h.state.removed, ["俄语"]);
  assert.deepEqual(h.state.values, ["英语", "日语"]);
  assert.equal(h.isOpen(), false);
  assert.equal(h.state.escapes, 1);
  assert.equal(h.api.check(h.target).ok, true);
});

test("#785 Fusion tag mode select searches on an empty listbox to create and pick tags", async () => {
  const h = fusionMulti([], { mode: "tag" });
  const result = await h.api.operate(h.target, "Python、Rust");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.state.values, ["Python", "Rust"]);
  assert.equal(h.isOpen(), false);
  assert.equal(h.api.check(h.target).ok, true);
});

test("#785 Fusion multiple select in a dialog closes without Escape", async () => {
  const h = fusionMulti(LANGS, { mode: "multiple", dialog: true });
  let escapes = 0;
  h.doc.addEventListener("keydown", (event) => { if (event.key === "Escape") escapes += 1; });
  const result = await h.api.operate(h.target, "英语");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(escapes, 0);
  assert.equal(h.isOpen(), false);
});

test("#785 Fusion collapsed summary tags fail closed with unsupported_control", async () => {
  for (const opts of [{ maxTagCount: 1, selected: ["英语", "日语", "法语"] }, { compact: true, selected: ["英语", "日语"] }]) {
    const h = fusionMulti(LANGS, opts);
    assert.equal(h.w.ResumeProCustomControls.readSelection(h.target), null);
    const result = await h.api.operate(h.target, "英语、德语");
    assert.equal(result.reason, "unsupported_control");
    assert.deepEqual(h.state.clicks, []);
  }
});

// #783 AntD 3 TreeSelect（rc-tree-select 2.x）：支持 ant- 默认前缀和 atsx- 自定义前缀；
// 父分组默认折叠、通过搜索展开叶子，点击 checkbox / content-wrapper 提交标签，Esc 收起（忽略单独 blur）。
function antd3TreeSelect({ prefix = "ant", label = "期望工作地点", tree, selected = [], checkable = true, disabledParents = [], ariaDisabledParents = [], hiddenLeafCheckboxes = [], defaultExpanded = false } = {}) {
  const dom = new JSDOM(`<form><div class="${prefix}-form-item"><div class="${prefix}-form-item-label"><label>${label}</label></div>
    <div class="${prefix}-form-item-control"><span class="${prefix}-select ${prefix}-select-enabled">
      <span class="${prefix}-select-selection ${prefix}-select-selection--multiple" role="combobox" aria-autocomplete="list" aria-haspopup="true" aria-expanded="false" tabindex="0">
        <ul class="${prefix}-select-selection__rendered">
          <li class="${prefix}-select-search ${prefix}-select-search--inline">
            <span class="${prefix}-select-search__field__wrap">
              <input type="text" class="${prefix}-select-search__field" aria-label="filter select" aria-autocomplete="list" value="">
            </span>
          </li>
        </ul>
      </span>
    </span></div></div></form>`, { runScripts: "outside-only" });
  const w = dom.window;
  for (const file of ["antd-prefix.js", "region-data.js", "ai-helpers.js", "boss-campus.js", "custom-controls.js", "control-adapters.js", "field-scan.js"]) {
    w.eval(fs.readFileSync(`extension/${file}`, "utf8"));
  }
  const doc = w.document;
  const api = w.ResumeProControls.create({ timeoutMs: 200, settleMs: 35, isVisible: visible });
  const found = w.ResumeProFieldScan.scanPage(doc, { isVisible: visible }).controls.find((item) => item.label === label);
  assert.ok(found, `scanned ${label} (${prefix})`);
  const target = { kind: "element", element: found.element, elements: found.elements, root: found.root, controlKind: found.controlKind, binding: found, hints: {} };
  const root = doc.querySelector(`.${prefix}-select`);
  const selection = root.querySelector(`.${prefix}-select-selection`);
  const searchLi = root.querySelector(`.${prefix}-select-search`);
  const input = root.querySelector(`.${prefix}-select-search__field`);
  const state = { values: [...selected], clicks: [], clickTargets: [], searches: [], escapes: 0, blurs: 0, open: false };
  let dropdown = null;
  const renderTags = () => {
    root.querySelectorAll(`.${prefix}-select-selection__choice`).forEach((node) => node.remove());
    for (const text of state.values) {
      const li = doc.createElement("li");
      li.className = `${prefix}-select-selection__choice`;
      li.title = text;
      li.innerHTML = `<div class="${prefix}-select-selection__choice__content">${text}</div><span class="${prefix}-select-selection__choice__remove"><i></i></span>`;
      li.querySelector(`.${prefix}-select-selection__choice__remove`).addEventListener("click", (event) => {
        event.stopPropagation();
        state.values = state.values.filter((v) => v !== text);
        renderTags();
        renderTree();
      });
      searchLi.before(li);
    }
  };
  const renderTree = () => {
    if (!dropdown) return;
    const query = input.value.trim();
    const ul = dropdown.querySelector(`ul.${prefix}-select-tree`);
    ul.innerHTML = "";
    let rendered = 0;
    for (const group of tree) {
      const matches = query ? group.children.filter((child) => child.name.includes(query)) : (defaultExpanded ? group.children : []);
      if (query && !matches.length) continue;
      rendered += 1;
      const parentDisabled = disabledParents.includes(group.name);
      const li = doc.createElement("li");
      li.setAttribute("role", "treeitem");
      if (ariaDisabledParents.includes(group.name)) li.setAttribute("aria-disabled", "true");
      li.className = `${prefix}-select-tree-treenode-switcher-${matches.length ? "open" : "close"}${parentDisabled ? ` ${prefix}-select-tree-treenode-disabled` : ""}`;
      li.innerHTML = `<span class="${prefix}-select-tree-switcher ${prefix}-select-tree-switcher_${matches.length ? "open" : "close"}"></span>`
        + `<span title="${group.name}" class="${prefix}-select-tree-node-content-wrapper"><span class="${prefix}-select-tree-title">${group.name}</span></span>`;
      if (matches.length) {
        const childUl = doc.createElement("ul");
        childUl.className = `${prefix}-select-tree-child-tree ${prefix}-select-tree-child-tree-open`;
        for (const child of matches) {
          const on = state.values.includes(child.name);
          const childLi = doc.createElement("li");
          childLi.setAttribute("role", "treeitem");
          const disabledClass = child.disabled ? ` ${prefix}-select-tree-treenode-disabled` : "";
          const checkedClass = on ? (checkable ? ` ${prefix}-select-tree-treenode-checkbox-checked` : ` ${prefix}-select-tree-treenode-selected`) : "";
          childLi.className = `${prefix}-select-tree-treenode-switcher-noop${disabledClass}${checkedClass}`;
          if (child.disabled) childLi.setAttribute("aria-disabled", "true");
          const boxHidden = hiddenLeafCheckboxes.includes(child.name);
          const boxHtml = checkable
            ? `<span class="${prefix}-select-tree-checkbox${on ? ` ${prefix}-select-tree-checkbox-checked` : ""}${child.disabled ? ` ${prefix}-select-tree-checkbox-disabled` : ""}" aria-checked="${on}"${boxHidden ? " hidden" : ""}><span class="${prefix}-select-tree-checkbox-inner"></span></span>`
            : "";
          childLi.innerHTML = `<span class="${prefix}-select-tree-switcher ${prefix}-select-tree-switcher-noop"></span>${boxHtml}`
            + `<span title="${child.name}" class="${prefix}-select-tree-node-content-wrapper${(!checkable || boxHidden) && on ? ` ${prefix}-select-tree-node-selected` : ""}"><span class="${prefix}-select-tree-title">${child.name}</span></span>`;
          // 模拟真实 rc-tree-select：只有点击可见 checkbox（treeCheckable）或 content-wrapper 才触发选中，点外层 li 不生效。
          const hitEl = checkable && !boxHidden ? childLi.querySelector(`.${prefix}-select-tree-checkbox`) : childLi.querySelector(`.${prefix}-select-tree-node-content-wrapper`);
          hitEl.addEventListener("click", (event) => {
            event.stopPropagation();
            if (child.disabled) return;
            state.clicks.push(child.name);
            state.clickTargets.push(event.currentTarget.className);
            state.values = state.values.includes(child.name) ? state.values.filter((v) => v !== child.name) : [...state.values, child.name];
            renderTags();
            renderTree();
          });
          childUl.append(childLi);
        }
        li.append(childUl);
      }
      ul.append(li);
    }
    dropdown.classList.toggle(`${prefix}-select-dropdown--empty`, rendered === 0);
  };
  const open = () => {
    if (state.open) return;
    state.open = true;
    selection.setAttribute("aria-expanded", "true");
    if (!dropdown) {
      dropdown = doc.createElement("div");
      dropdown.className = `${prefix}-select-dropdown ${prefix}-select-tree-dropdown ${prefix}-select-dropdown--multiple`;
      dropdown.innerHTML = `<ul role="tree" class="${prefix}-select-tree"></ul>`;
      doc.body.append(dropdown);
    }
    dropdown.hidden = false;
    renderTree();
  };
  const close = () => {
    state.open = false;
    selection.setAttribute("aria-expanded", "false");
    if (dropdown) dropdown.hidden = true;
  };
  selection.addEventListener("click", open);
  input.addEventListener("input", () => {
    state.searches.push(input.value);
    setTimeout(renderTree, 10);
  });
  // rc-tree-select 忽略单独 blur，靠 Escape 收起。
  input.addEventListener("blur", () => { state.blurs += 1; });
  selection.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { state.escapes += 1; close(); }
  });
  renderTags();
  return { w, doc, api, target, root, input, state, isOpen: () => state.open };
}

const CITY_TREE = [
  { name: "华东", children: [{ name: "上海" }, { name: "杭州" }, { name: "南京", disabled: true }] },
  { name: "华北", children: [{ name: "北京" }, { name: "天津" }] }
];

for (const prefix of ["ant", "atsx"]) {
  test(`#783 AntD 3 TreeSelect (${prefix}-): searches collapsed leaves with city shortName, clicks checkbox, closes with Escape, and records diagnostics`, async (t) => {
    const h = antd3TreeSelect({ prefix, tree: CITY_TREE, checkable: true, disabledParents: ["华东"] });
    t.after(() => h.w.close());
    assert.equal(h.w.ResumeProCustomControls.describe(h.target).library, "antd");
    assert.equal(h.w.ResumeProCustomControls.describe(h.target).multiple, true);
    const result = await h.api.operate(h.target, "上海市、杭州市");
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(h.state.values, ["上海", "杭州"]);
    assert.deepEqual(h.state.clicks, ["上海", "杭州"]);
    assert.ok(h.state.clickTargets.every((cls) => cls.includes(`${prefix}-select-tree-checkbox`)), JSON.stringify(h.state.clickTargets));
    assert.equal(h.isOpen(), false, "closed after picking");
    assert.equal(h.state.escapes, 1, "closed via Escape instead of hanging on blur");
    assert.equal(h.api.check(h.target).ok, true);
    // 诊断信息：记录 openMs、searchable 和首屏 hasOptions。
    assert.equal(Number.isInteger(result.observed.shape.openMs), true);
    assert.equal(result.observed.shape.search, true);
    assert.equal(result.observed.hasOptions, true);
  });
}

test("#783 AntD 3 TreeSelect (atsx-, non-checkable): clicks node-content-wrapper and respects disabled leaf & already-selected state", async (t) => {
  const h = antd3TreeSelect({ prefix: "atsx", tree: CITY_TREE, checkable: false, selected: ["北京"] });
  t.after(() => h.w.close());
  const result = await h.api.operate(h.target, "北京、杭州");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.state.values, ["北京", "杭州"]);
  assert.deepEqual(h.state.clicks, ["杭州"], "already selected leaf is not toggled off");
  assert.ok(h.state.clickTargets[0].includes("atsx-select-tree-node-content-wrapper"));
  // 禁用的叶子节点不会被选中。
  const disabledHit = antd3TreeSelect({ prefix: "atsx", tree: CITY_TREE, checkable: true });
  t.after(() => disabledHit.w.close());
  const denied = await disabledHit.api.operate(disabledHit.target, "南京");
  assert.equal(denied.ok, false);
  assert.equal(denied.reason, "no_option_match");
  assert.deepEqual(disabledHit.state.clicks, []);
});

// #781 Universe Design 多选下拉（.ud__select__selector-multiple）
function udMultiSelect(choices, { selected = [], collapseAt = Infinity, closeOnPick = false } = {}) {
  const h = load("期望工作地点", `<div class="ud__select"><div class="ud__select__selector ud__select__selector-lg ud__select__selector-border-normal ud__select__selector-multiple">
    <div class="ud__select__selector__content"><div class="ud__select__selector__placeholder"></div>
      <div class="ud__overflow ud__select__selector__search"><div class="ud__select__selector__search__suffix ud__overflow__suffix">
        <span class="ud__select__selector__search__input_container"><input class="ud__select__selector__search__input ud__native-input" role="combobox" autocomplete="off" type="search"></span>
      </div></div>
    </div><div class="ud__select__selector__arrow"></div></div></div>`);
  const { doc } = h;
  const root = doc.querySelector(".ud__select");
  const selector = root.querySelector(".ud__select__selector");
  const content = root.querySelector(".ud__select__selector__content");
  const searchWrap = root.querySelector(".ud__select__selector__search");
  const input = root.querySelector("input");
  const state = { values: [...selected], clicks: [], removed: [], opens: 0, open: false };
  let dropdown = null;
  const renderTags = () => {
    content.querySelectorAll(".ud__tag").forEach((node) => node.remove());
    for (const text of state.values.slice(0, collapseAt)) {
      const tag = doc.createElement("span");
      tag.className = "ud__tag";
      tag.innerHTML = `<span class="ud__tag__content">${text}</span><span class="ud__tag__close">×</span>`;
      tag.querySelector(".ud__tag__close").addEventListener("click", (event) => {
        event.stopPropagation();
        state.removed.push(text);
        state.values = state.values.filter((v) => v !== text);
        renderTags();
        renderList();
      });
      searchWrap.before(tag);
    }
    if (state.values.length > collapseAt) {
      const rest = doc.createElement("span");
      rest.className = "ud__tag";
      rest.textContent = `+${state.values.length - collapseAt}`;
      searchWrap.before(rest);
    }
  };
  const close = () => {
    state.open = false;
    dropdown?.remove();
    dropdown = null;
  };
  const renderList = () => {
    if (!dropdown) return;
    const holder = dropdown.querySelector(".rc-virtual-list-holder > div");
    holder.innerHTML = "";
    const filtered = choices.filter((text) => !input.value || text.includes(input.value));
    for (const text of filtered) {
      const on = state.values.includes(text);
      const item = doc.createElement("div");
      item.className = `ud__select__list__item${on ? " ud__select__list__item-selected" : ""}`;
      item.innerHTML = `<div class="ud__textOverflow">${text}</div>`;
      item.addEventListener("click", () => {
        state.clicks.push(text);
        state.values = on ? state.values.filter((v) => v !== text) : [...state.values, text];
        input.value = "";
        renderTags();
        if (closeOnPick) close();
        else renderList();
      });
      holder.append(item);
    }
  };
  const open = () => {
    if (state.open) return;
    state.open = true;
    state.opens += 1;
    dropdown = doc.createElement("div");
    dropdown.className = "ud__select__dropdown";
    dropdown.innerHTML = '<div class="rc-virtual-list"><div class="rc-virtual-list-holder"><div></div></div></div>';
    doc.body.append(dropdown);
    renderList();
  };
  selector.addEventListener("click", open);
  input.addEventListener("input", () => setTimeout(renderList, 10));
  input.addEventListener("keydown", (event) => { if (event.key === "Escape") close(); });
  renderTags();
  return { ...h, root, input, state, isOpen: () => state.open };
}

test("#781 Universe Design multiple select: picks items, removes unwanted tags, and handles popup closing between picks", async (t) => {
  const h = udMultiSelect(["北京", "上海", "深圳", "杭州"], { selected: ["深圳"] });
  t.after(() => h.w.close());
  assert.equal(h.target.root, h.root);
  assert.equal(h.w.ResumeProCustomControls.describe(h.target).library, "generic");
  assert.equal(h.w.ResumeProCustomControls.describe(h.target).multiple, true);
  assert.deepEqual(Array.from(h.w.ResumeProCustomControls.readSelection(h.target).texts), ["深圳"]);
  const result = await h.api.operate(h.target, "北京、上海");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.state.values, ["北京", "上海"]);
  assert.deepEqual(h.state.removed, ["深圳"]);
  assert.equal(h.isOpen(), false);
  assert.equal(h.api.check(h.target).ok, true);

  // 每次点选后弹层若被卸载，也能自动重新打开选下一项而不卡死。
  const reopen = udMultiSelect(["北京", "上海", "杭州"], { closeOnPick: true });
  t.after(() => reopen.w.close());
  const second = await reopen.api.operate(reopen.target, "北京、杭州");
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.deepEqual(reopen.state.values, ["北京", "杭州"]);
  assert.equal(reopen.state.opens, 2);

  // 折叠的 +N 标签读不全时返回 null 且拒绝猜测。
  const folded = udMultiSelect(["北京", "上海", "深圳"], { selected: ["北京", "上海", "深圳"], collapseAt: 1 });
  t.after(() => folded.w.close());
  assert.equal(folded.w.ResumeProCustomControls.readSelection(folded.target), null);
  const refused = await folded.api.operate(folded.target, "北京、上海");
  assert.equal(refused.reason, "unsupported_control");
  assert.deepEqual(folded.state.clicks, []);
});

test("#793 TreeSelect: enabled leaf under aria-disabled parent clicks cleanly, and hidden leaf checkbox falls back to wrapper while uncheckable branch stays skipped", async (t) => {
  // 父节点带 aria-disabled="true"，启用叶子点击时不应跨过叶子本身命中父节点。
  const underAriaDisabled = antd3TreeSelect({ prefix: "atsx", tree: CITY_TREE, checkable: true, ariaDisabledParents: ["华东"] });
  t.after(() => underAriaDisabled.w.close());
  const ok = await underAriaDisabled.api.operate(underAriaDisabled.target, "上海");
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.deepEqual(underAriaDisabled.state.values, ["上海"]);
  assert.deepEqual(underAriaDisabled.state.clicks, ["上海"]);

  // treeCheckable 下叶子复选框隐藏时仍可点 wrapper，同时无复选框的分组父节点仍被跳过。
  const hiddenLeaf = antd3TreeSelect({ prefix: "atsx", tree: CITY_TREE, checkable: true, hiddenLeafCheckboxes: ["杭州"], defaultExpanded: true });
  t.after(() => hiddenLeaf.w.close());
  const picked = await hiddenLeaf.api.operate(hiddenLeaf.target, "上海、杭州");
  assert.equal(picked.ok, true, JSON.stringify(picked));
  assert.deepEqual(picked.observed.shape.search, true);
  assert.deepEqual(hiddenLeaf.state.values, ["上海", "杭州"]);
  assert.ok(hiddenLeaf.state.clickTargets[0].includes("atsx-select-tree-checkbox"));
  assert.ok(hiddenLeaf.state.clickTargets[1].includes("atsx-select-tree-node-content-wrapper"));
  const branchDenied = await hiddenLeaf.api.operate(hiddenLeaf.target, "上海、华东");
  assert.equal(branchDenied.ok, false);
  assert.equal(branchDenied.reason, "no_option_match");
  assert.deepEqual(hiddenLeaf.state.clicks, ["上海", "杭州"], "uncheckable branch header must not be clicked");
});

test("#793 pickMultiple: preserves non-timeout failure reasons during initial option wait without falling through to search", async (t) => {
  // 模拟多值等待首屏选项期间被取消或控件断开：应原样保留失败原因且不继续在搜索框打字。
  for (const kind of ["cancelled", "element_disconnected"]) {
    const dom = new JSDOM(`<form><div class="form-item"><label>期望工作地点</label><div class="form-item-control">
      <div class="ant-select ant-select-multiple ant-select-show-search"><div class="ant-select-selector">
        <div class="ant-select-selection-overflow"><div class="ant-select-selection-overflow-item ant-select-selection-overflow-item-suffix">
          <div class="ant-select-selection-search"><input type="search" class="ant-select-selection-search-input" role="combobox" aria-expanded="false" aria-haspopup="listbox" aria-controls="empty_list"></div>
        </div></div></div></div></div></div></form>`, { runScripts: "outside-only" });
    t.after(() => dom.window.close());
    const w = dom.window;
    for (const file of ["ai-helpers.js", "boss-campus.js", "custom-controls.js", "control-adapters.js"]) w.eval(fs.readFileSync(`extension/${file}`, "utf8"));
    const api = w.ResumeProControls.create({ timeoutMs: 300, settleMs: 35, isVisible: visible });
    const found = scanner.scanPage(w.document, { isVisible: visible }).controls.find((item) => item.label === "期望工作地点");
    const target = { kind: "element", element: found.element, elements: found.elements, root: found.root, controlKind: found.controlKind, hints: {} };
    const input = w.document.querySelector("input");
    const typed = [];
    let current = true;
    input.addEventListener("input", () => typed.push(input.value));
    w.document.querySelector(".ant-select-selector").addEventListener("click", () => {
      const dd = w.document.createElement("div");
      dd.className = "ant-select-dropdown";
      dd.innerHTML = '<div role="listbox" id="empty_list"></div>';
      w.document.body.append(dd);
      setTimeout(() => {
        if (kind === "cancelled") current = false;
        else found.root.remove();
      }, 30);
    });
    const res = await api.operate(target, "北京、上海", { isCurrent: () => current });
    assert.equal(res.ok, false, kind);
    assert.equal(res.reason, kind, JSON.stringify(res));
    assert.deepEqual(typed, [], `${kind} must not keep typing after abort/disconnect`);
  }
});

test("#793 Universe Design multi-select: consecutive search queries replace without concatenating and popup reopen updates searchable", async (t) => {
  const dom = new JSDOM(`<form><div class="form-item"><label>期望工作地点</label><div class="form-item-control">
    <div class="ud__select"><div class="ud__select__selector ud__select__selector-multiple">
      <div class="ud__select__selector__content">
        <div class="ud__overflow ud__select__selector__search"><div class="ud__select__selector__search__suffix ud__overflow__suffix">
          <span class="ud__select__selector__search__input_container"><input class="ud__select__selector__search__input ud__native-input" role="combobox" autocomplete="off" type="search" readonly></span>
        </div></div>
      </div></div></div></div></div></form>`, { runScripts: "outside-only" });
  t.after(() => dom.window.close());
  const w = dom.window;
  for (const file of ["region-data.js", "ai-helpers.js", "boss-campus.js", "custom-controls.js", "control-adapters.js"]) w.eval(fs.readFileSync(`extension/${file}`, "utf8"));
  const doc = w.document;
  const api = w.ResumeProControls.create({ timeoutMs: 200, settleMs: 35, isVisible: visible });
  const found = scanner.scanPage(doc, { isVisible: visible }).controls.find((item) => item.label === "期望工作地点");
  const target = { kind: "element", element: found.element, elements: found.elements, root: found.root, controlKind: found.controlKind, hints: {} };
  const root = doc.querySelector(".ud__select");
  const selector = root.querySelector(".ud__select__selector");
  const searchWrap = root.querySelector(".ud__select__selector__search");
  const input = root.querySelector("input");
  const values = [];
  const queries = [];
  let opens = 0;
  let dropdown = null;
  const renderTags = () => {
    root.querySelectorAll(".ud__tag").forEach((node) => node.remove());
    for (const text of values) {
      const tag = doc.createElement("span");
      tag.className = "ud__tag";
      tag.innerHTML = `<span class="ud__tag__content">${text}</span><span class="ud__tag__close">×</span>`;
      searchWrap.before(tag);
    }
  };
  const renderList = (items) => {
    if (!dropdown) return;
    const list = dropdown.querySelector(".list");
    list.innerHTML = "";
    for (const text of items) {
      const item = doc.createElement("div");
      item.className = "ud__select__list__item";
      item.innerHTML = `<div class="ud__textOverflow">${text}</div>`;
      item.addEventListener("click", () => {
        values.push(text);
        input.value = "";
        renderTags();
        dropdown.remove();
        dropdown = null;
      });
      list.append(item);
    }
  };
  selector.addEventListener("click", () => {
    if (dropdown) return;
    opens += 1;
    // 第一次打开时输入框只读（首项直接可选），第二次重开才挂载弹层搜索框，验证 reopen 时同步更新 state.searchable。
    dropdown = doc.createElement("div");
    dropdown.className = "ud__select__dropdown";
    dropdown.innerHTML = `${opens >= 2 ? '<input type="search" class="ud-popup-search">' : ""}<div class="list"></div>`;
    doc.body.append(dropdown);
    const popInput = dropdown.querySelector(".ud-popup-search");
    if (popInput) {
      popInput.addEventListener("input", () => {
        const q = popInput.value;
        queries.push(q);
        setTimeout(() => renderList(["北京", "上海"].filter((city) => q && city.includes(q))), 10);
      });
      renderList(["深圳"]);
    } else {
      renderList(["北京", "深圳"]);
    }
  });
  const res = await api.operate(target, "北京、上海市");
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.deepEqual(values, ["北京", "上海"]);
  assert.deepEqual(queries, ["上海市", "上海"], "consecutive queries must replace instead of concatenating");
  assert.equal(res.observed.shape.search, true);
});

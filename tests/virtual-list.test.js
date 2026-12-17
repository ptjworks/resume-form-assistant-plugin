// #301 虚拟列表只画出看得见的十来项：「唯一包含」只在画出来的几项里唯一，同名的一项可能还在屏外。
// 替身按 2026-10-31 在 Chromium 里跑真 antd 4.24.16 / 5.21.6、Element Plus 2.8.8 看到的结构写：
// antd 不管长短都套着 rc-virtual-list，超过一屏（8 项）才在虚拟滚动，这时多出 .rc-virtual-list-scrollbar；
// el-select-v2 的列表在 .el-vl__wrapper > .el-vl__window 里，选项绝对定位。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { JSDOM } = require("jsdom");

const visible = (el) => !el.closest("[hidden]");
function load(control) {
  const dom = new JSDOM(`<form><div class="form-item"><label>毕业院校</label>${control}</div></form>`, { runScripts: "outside-only" });
  const w = dom.window;
  for (const file of ["ai-helpers.js", "boss-campus.js", "custom-controls.js", "control-adapters.js"]) w.eval(fs.readFileSync(`extension/${file}`, "utf8"));
  const api = w.ResumeProControls.create({ timeoutMs: 200, settleMs: 35, isVisible: visible });
  return { w, doc: w.document, api };
}
// 一百所学校：要的「北京大学」排在第 61 项，第一屏里只有「北京大学医学部」。
const SCHOOLS = Array.from({ length: 100 }, (_, i) => i === 0 ? "北京大学医学部" : i === 60 ? "北京大学" : `示例大学${String(i).padStart(3, "0")}`);

// AntD 4/5 Select：showSearch 时输入框能打字，按选项文字筛选（antd 默认的 filterOption）。一屏画 10 项。
// layout：按真 antd 量到的排版补上高度（每项 32px；holder 高 256、overflow-y:hidden，内容高是全部选项；里面的占位层和全部选项一样高）。
// 不给排版时走的是没有排版时看类名的兜底。
function antd(choices, { search = false, layout = false } = {}) {
  const h = load(`<div class="ant-select ant-select-single${search ? " ant-select-show-search" : ""}"><div class="ant-select-selector">
    <span class="ant-select-selection-search"><input type="search" autocomplete="off" class="ant-select-selection-search-input" role="combobox"
      aria-haspopup="listbox" aria-owns="rc_select_0_list" aria-autocomplete="list" aria-controls="rc_select_0_list" aria-expanded="false"${search ? "" : " readonly"}></span>
    <span class="ant-select-selection-placeholder">请选择</span></div></div>`);
  const { doc } = h;
  const root = doc.querySelector(".ant-select"), input = root.querySelector("input");
  const picked = [], searches = [];
  let dropdown = null;
  const choose = (text) => {
    picked.push(text);
    root.querySelector(".ant-select-selection-placeholder")?.remove();
    const item = doc.createElement("span"); item.className = "ant-select-selection-item"; item.title = text; item.textContent = text;
    root.querySelector(".ant-select-selector").append(item);
    input.value = ""; dropdown.hidden = true; input.setAttribute("aria-expanded", "false");
  };
  const render = () => {
    const items = choices.filter((text) => text.includes(input.value));
    if (!dropdown) {
      dropdown = doc.createElement("div"); dropdown.className = "ant-select-dropdown ant-select-dropdown-placement-bottomLeft";
      doc.body.append(dropdown);
    }
    dropdown.hidden = false; input.setAttribute("aria-expanded", "true");
    const virtual = items.length > 8;
    dropdown.innerHTML = `<div><div role="listbox" id="rc_select_0_list" style="height: 0px; width: 0px; overflow: hidden;">${items.slice(0, 2)
      .map((text, index) => `<div aria-label="${text}" role="option" id="rc_select_0_list_${index}">${text}</div>`).join("")}</div>
      <div class="rc-virtual-list" style="position: relative;"><div class="rc-virtual-list-holder" style="max-height: 256px; overflow-y: hidden;">
      <div${virtual ? ` style="height: ${items.length * 32}px; position: relative; overflow: hidden;"` : ""}><div class="rc-virtual-list-holder-inner"></div></div></div>
      ${virtual ? '<div class="rc-virtual-list-scrollbar rc-virtual-list-scrollbar-vertical"><div class="rc-virtual-list-scrollbar-thumb"></div></div>' : ""}</div></div>`;
    const inner = dropdown.querySelector(".rc-virtual-list-holder-inner");
    for (const text of items.slice(0, 10)) {
      const item = doc.createElement("div"); item.className = "ant-select-item ant-select-item-option"; item.title = text;
      item.innerHTML = `<div class="ant-select-item-option-content">${text}</div>`;
      item.addEventListener("click", () => choose(text));
      inner.append(item);
    }
  };
  root.querySelector(".ant-select-selector").addEventListener("click", () => render());
  input.addEventListener("input", () => { searches.push(input.value); setTimeout(render, 10); });
  if (layout) stubLayout(h.w, (el) => {
    const item = el.closest?.(".ant-select-item-option");
    if (item) return { top: Array.from(item.parentElement.children).indexOf(item) * 32, height: 32 };
    const holder = el.closest?.(".rc-virtual-list-holder");
    if (!holder) return null;
    const drawn = holder.querySelectorAll(".ant-select-item-option").length * 32;
    const total = parseFloat(holder.firstElementChild.style.height) || drawn;
    if (el === holder) return { top: 0, height: Math.min(total, 256), scrollHeight: total, clientHeight: Math.min(total, 256) };
    return { top: 0, height: el.matches(".rc-virtual-list-holder-inner") ? drawn : total };
  });
  const target = { kind: "element", element: input, elements: [input], root, controlKind: "custom-select", hints: {} };
  return { ...h, target, picked, searches };
}

test("AntD 4/5 virtual list: a longer name on the first screen is not taken for the wanted one off screen", async () => {
  const h = antd(SCHOOLS);
  const result = await h.api.operate(h.target, "北京大学");
  assert.equal(result.reason, "no_option_match", JSON.stringify(result));
  assert.deepEqual(h.picked, [], "北京大学医学部 is not chosen");
});

test("AntD 4/5 virtual list with search: the wanted name is searched for and the same name is chosen", async () => {
  const h = antd(SCHOOLS, { search: true });
  const result = await h.api.operate(h.target, "北京大学");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.picked, ["北京大学"]);
  assert.deepEqual(h.searches, ["北京大学"]);
});

test("AntD 4/5 virtual list with search: two longer names on the first screen lead to a search, not ambiguous_option", async () => {
  const schools = ["北京大学医学部", "北京大学深圳研究生院", ...SCHOOLS.slice(2)];
  const h = antd(schools, { search: true });
  const result = await h.api.operate(h.target, "北京大学");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.picked, ["北京大学"]);
});

test("AntD 4/5 virtual list: the same name on the first screen is chosen as before, without searching", async () => {
  const h = antd(SCHOOLS, { search: true });
  const result = await h.api.operate(h.target, "示例大学003");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.picked, ["示例大学003"]);
  assert.deepEqual(h.searches, []);
});

test("AntD 4/5 short list (no virtual scrolling): a unique partial match is still chosen", async () => {
  const h = antd(["大专", "本科", "硕士研究生", "博士研究生", "其他"]);
  const result = await h.api.operate(h.target, "大学本科");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.picked, ["本科"]);
});

// 下面几个按排版判断（真浏览器里走的就是这条路）。
test("AntD 4/5 virtual list measured by layout: a longer name on the first screen is not taken", async () => {
  const h = antd(SCHOOLS, { layout: true });
  const result = await h.api.operate(h.target, "北京大学");
  assert.equal(result.reason, "no_option_match", JSON.stringify(result));
  assert.deepEqual(h.picked, []);
});

test("AntD 4/5 virtual list measured by layout, with search: the same name is chosen after searching", async () => {
  const h = antd(SCHOOLS, { search: true, layout: true });
  const result = await h.api.operate(h.target, "北京大学");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.picked, ["北京大学"]);
  assert.deepEqual(h.searches, ["北京大学"]);
});

test("AntD 4/5 short list measured by layout: a unique partial match is still chosen", async () => {
  const h = antd(["大专", "本科", "硕士研究生", "博士研究生", "其他"], { layout: true });
  const result = await h.api.operate(h.target, "大学本科");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.picked, ["本科"]);
});

// Element Plus el-select-v2：根和 el-select 一样是 .el-select，选中的文字在 .el-select__placeholder 里。一屏画 11 项。
// layout：每项 34px，.el-vl__window 高 274、自己滚动，里面一层和全部选项一样高。
function selectV2(choices, { layout = false } = {}) {
  const h = load(`<div class="el-select"><div class="el-select__wrapper"><div class="el-select__selection">
    <div class="el-select__selected-item el-select__input-wrapper is-hidden"><input aria-autocomplete="list" aria-haspopup="listbox" aria-expanded="false"
      class="el-select__input" role="combobox" readonly type="text"></div>
    <div class="el-select__selected-item el-select__placeholder is-transparent"><span>请选择</span></div></div></div></div>`);
  const { doc } = h;
  const root = doc.querySelector(".el-select"), input = root.querySelector("input");
  const picked = [];
  let popper = null;
  root.querySelector(".el-select__wrapper").addEventListener("click", () => {
    if (!popper) {
      popper = doc.createElement("div"); popper.className = "el-popper is-pure is-light el-select__popper";
      popper.innerHTML = `<div class="el-select-dropdown"><div class="el-vl__wrapper"><div class="el-vl__window el-select-dropdown__list" style="position: relative; overflow-y: scroll; height: 274px;">
        <div style="height: ${choices.length * 34}px; width: 100%;">${choices.slice(0, 11).map((text, i) => `<li class="el-select-dropdown__item" style="position: absolute; top: ${i * 34}px; height: 34px;"><span>${text}</span></li>`).join("")}</div></div>
        <div role="presentation" class="el-virtual-scrollbar"><div class="el-scrollbar__thumb"></div></div></div></div>`;
      popper.querySelectorAll("li").forEach((li) => li.addEventListener("click", () => {
        picked.push(li.textContent);
        const shown = root.querySelector(".el-select__placeholder");
        shown.classList.remove("is-transparent"); shown.innerHTML = `<span>${li.textContent}</span>`;
        popper.hidden = true; input.setAttribute("aria-expanded", "false");
      }));
      doc.body.append(popper);
    }
    popper.hidden = false; input.setAttribute("aria-expanded", "true");
  });
  const total = choices.length * 34;
  if (layout) stubLayout(h.w, (el) => {
    const item = el.closest?.(".el-select-dropdown__item");
    if (item) return { top: Array.from(item.parentElement.children).indexOf(item) * 34, height: 34 };
    if (el.matches?.(".el-vl__window")) return { top: 0, height: Math.min(total, 274), scrollHeight: total, clientHeight: Math.min(total, 274) };
    if (el.parentElement?.matches(".el-vl__window")) return { top: 0, height: total };
    return null;
  });
  const target = { kind: "element", element: input, elements: [input], root, controlKind: "custom-select", hints: {} };
  return { ...h, target, picked };
}

test("Element Plus el-select-v2 measured by layout: a longer name on the first screen is not taken", async () => {
  const h = selectV2(SCHOOLS, { layout: true });
  const result = await h.api.operate(h.target, "北京大学");
  assert.equal(result.reason, "no_option_match", JSON.stringify(result));
  assert.deepEqual(h.picked, []);
});

test("Element Plus el-select-v2 short list measured by layout: a unique partial match is still chosen", async () => {
  const h = selectV2(["大专", "本科", "硕士研究生", "博士研究生", "其他"], { layout: true });
  const result = await h.api.operate(h.target, "大学本科");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.picked, ["本科"]);
});

test("Element Plus el-select-v2: a longer name on the first screen is not taken for the wanted one off screen", async () => {
  const h = selectV2(SCHOOLS);
  const result = await h.api.operate(h.target, "北京大学");
  assert.equal(result.reason, "no_option_match", JSON.stringify(result));
  assert.deepEqual(h.picked, []);
});

test("Element Plus el-select-v2: the same name on the first screen is chosen", async () => {
  const h = selectV2(SCHOOLS);
  const result = await h.api.operate(h.target, "示例大学005");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.picked, ["示例大学005"]);
});

// jsdom 没有排版：box(el) 给出元素的排版位置和高度（滚动层另给内容高度），没给的都是 0。
// 看到的大小（getBoundingClientRect）一律是 0，和弹层打开动画从 scale(0) 起的那一刻一样。
function stubLayout(w, box) {
  Object.defineProperty(w.HTMLElement.prototype, "offsetHeight", { configurable: true, get() { return box(this)?.height ?? 0; } });
  Object.defineProperty(w.HTMLElement.prototype, "offsetTop", { configurable: true, get() { return box(this)?.top ?? 0; } });
  Object.defineProperty(w.Element.prototype, "scrollHeight", { configurable: true, get() { return box(this)?.scrollHeight ?? box(this)?.height ?? 0; } });
  Object.defineProperty(w.Element.prototype, "clientHeight", { configurable: true, get() { return box(this)?.clientHeight ?? box(this)?.height ?? 0; } });
}

test("AntD 4/5 nine options (virtual scrolling, but all drawn): a unique partial match is still chosen while the popup opens from scale(0)", async () => {
  // 真 antd：9 项超过一屏（256px）就有虚拟滚动条，但 9 项全画出来了；刚画出时弹层是 scale(0)、看到的大小为 0。
  const h = antd(["选项一", "选项二", "选项三", "选项四", "选项五", "选项六", "选项七", "选项八", "本科"]);
  stubLayout(h.w, (el) => {
    const item = el.closest?.(".ant-select-item-option");
    if (item) return { top: Array.from(item.parentElement.children).indexOf(item) * 32, height: 32 };
    if (el.matches?.(".rc-virtual-list-holder")) return { top: 0, height: 256, scrollHeight: 288, clientHeight: 256 };
    return null;
  });
  const result = await h.api.operate(h.target, "大学本科");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.picked, ["本科"]);
});

// 没有虚拟列表类名时按排版判断（真浏览器里都按这个）：给 Element UI 2 结构的下拉补上高度。
// 选项每项 34px，滚动层高 274px，列表上下各 6px 内边距。rendered 是画出来的项数（自己做的虚拟列表只画前 10 项）。
// scrollbar：系统滚动条的宽度（Windows Chrome 15px）。el-scrollbar 用负外边距把原生滚动条推出外层 overflow:hidden 的
// .el-scrollbar，短列表时滚动层自己不滚，外层却多出一条滚动条宽（真 Chromium 里量到 scrollHeight 197、clientHeight 182）。
function elementUi(choices, rendered, { scrollbar = 0 } = {}) {
  const h = load(`<div class="el-select"><div class="el-input el-input--suffix"><input type="text" readonly autocomplete="off" placeholder="请选择" class="el-input__inner"></div></div>`);
  const { w, doc } = h;
  const root = doc.querySelector(".el-select"), input = root.querySelector("input");
  const picked = [];
  let dropdown = null;
  root.querySelector(".el-input").addEventListener("click", () => {
    if (!dropdown) {
      dropdown = doc.createElement("div"); dropdown.className = "el-select-dropdown el-popper";
      dropdown.innerHTML = `<div class="el-scrollbar" style="overflow-y: hidden;"><div class="el-select-dropdown__wrap el-scrollbar__wrap" style="overflow-y: scroll;"><ul class="el-select-dropdown__list">${choices.slice(0, rendered)
        .map((text) => `<li class="el-select-dropdown__item"><span>${text}</span></li>`).join("")}</ul></div></div>`;
      dropdown.querySelectorAll("li").forEach((li) => li.addEventListener("click", () => { picked.push(li.textContent); input.value = li.textContent; dropdown.hidden = true; }));
      doc.body.append(dropdown);
    }
    dropdown.hidden = false;
  });
  // 排版：滚动层从 100px 起；第 i 项在 106 + 34i。滚动内容高 = 全部选项 + 上下内边距。
  const content = choices.length * 34 + 12, short = content <= 274;
  const box = (el) => {
    const item = el.closest?.(".el-select-dropdown__item");
    if (item) { const top = 106 + Array.from(item.parentElement.children).indexOf(item) * 34; return { top, height: 34 }; }
    if (el.matches?.(".el-select-dropdown__wrap")) return short ? { top: 100, height: content + scrollbar, scrollHeight: content, clientHeight: content }
      : { top: 100, height: 274, scrollHeight: content, clientHeight: 274 };
    if (el.matches?.(".el-scrollbar") && short) return { top: 100, height: content, scrollHeight: content + scrollbar, clientHeight: content };
    return null;
  };
  stubLayout(w, box);
  const target = { kind: "element", element: input, elements: [input], root, controlKind: "custom-select", hints: {} };
  return { ...h, target, picked };
}

const splitChina = ["中国大陆", "中国香港", "中国澳门", "中国台湾", "其他"];
for (const [label, mainlandChina, choices, picked, reason] of [
  ["国家/地区", false, splitChina, [], "ambiguous_option"],
  ["国籍", false, splitChina, [], "ambiguous_option"],
  ["国籍", false, ["中国大陆", "其他"], [], "no_option_match"],
  ["国家/地区", true, splitChina, ["中国大陆"]],
  ["国籍", false, [...splitChina, "中国"], ["中国"]]
]) {
  test(`Element UI country: ${label} ${reason || picked[0]}`, async (t) => {
    const h = fakeClock(elementUi(choices, choices.length));
    t.after(() => h.w.close());
    const result = await h.api.operate({ ...h.target, binding: { label, mainlandChina } }, "中国");
    assert.deepEqual(h.picked, picked);
    assert.equal(result.ok, !reason);
    if (reason) assert.equal(result.reason, reason);
  });
}

test("Element UI country: a partial list cannot establish ambiguity", async (t) => {
  const h = fakeClock(elementUi([...splitChina, ...SCHOOLS], 10));
  t.after(() => h.w.close());
  const result = await h.api.operate({ ...h.target, binding: { label: "国籍", mainlandChina: false } }, "中国");
  assert.deepEqual(h.picked, []);
  assert.equal(result.reason, "no_option_match");
});

test("a list taller than what it drew is not complete even without a virtual-list class name", async () => {
  const h = elementUi(SCHOOLS, 10);
  const result = await h.api.operate(h.target, "北京大学");
  assert.equal(result.reason, "no_option_match", JSON.stringify(result));
  assert.deepEqual(h.picked, []);
});

test("a long list that drew every option still takes a unique partial match", async () => {
  const choices = SCHOOLS.map((text, i) => i === 60 ? "本科" : text);
  const h = elementUi(choices, choices.length);
  const result = await h.api.operate(h.target, "大学本科");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.picked, ["本科"]);
});

test("Element UI 2 short el-select with a 15px system scrollbar: a unique partial match is still chosen", async () => {
  for (const [value, wanted] of [["大学本科", "本科"], ["硕士", "硕士研究生"]]) {
    const degrees = ["大专", "本科", "硕士研究生", "博士研究生", "其他"];
    const h = elementUi(degrees, degrees.length, { scrollbar: 15 });
    const result = await h.api.operate(h.target, value);
    assert.equal(result.ok, true, `${value}: ${JSON.stringify(result)}`);
    assert.deepEqual(h.picked, [wanted]);
  }
});

// 自研下拉（北森式结构），选项全画出来，放在自己带上下内边距、能滚动的一层里。foot 是列表底部一个没有文字的空白元素。
function paddedGeneric(choices, { padding, foot = 0 }) {
  const h = load(`<div class="form-item__content"><div class="phoenix-select"><ul class="phoenix-select__content"><li class="phoenix-select__selected"></li>
    <li class="phoenix-select__inputWrapper"><input class="phoenix-select__input"></li></ul></div></div>`);
  const { w, doc } = h;
  const root = doc.querySelector(".phoenix-select"), input = root.querySelector("input");
  const picked = [];
  let layer = null;
  root.addEventListener("click", () => {
    if (layer) return;
    layer = doc.createElement("div");
    layer.className = "common-unmodeled-layer";
    layer.innerHTML = `<div class="list" style="max-height: 220px; overflow-y: auto; padding-top: ${padding}px; padding-bottom: ${padding}px;">${choices
      .map((text) => `<div class="list-item-container"><span class="item-text-label">${text}</span></div>`).join("")}${foot ? '<div class="list-foot"></div>' : ""}</div>`;
    layer.querySelectorAll(".item-text-label").forEach((item) => item.addEventListener("click", () => {
      picked.push(item.textContent); root.querySelector(".phoenix-select__selected").textContent = item.textContent; layer.remove(); layer = null;
    }));
    doc.body.append(layer);
  });
  stubLayout(w, (el) => {
    const item = el.closest?.(".list-item-container");
    if (item) return { top: padding + Array.from(item.parentElement.children).indexOf(item) * 32, height: 32 };
    if (el.matches?.(".list-foot")) return { top: padding + choices.length * 32, height: foot };
    if (el.matches?.(".list")) return { top: 0, height: 220, scrollHeight: choices.length * 32 + foot + padding * 2, clientHeight: 220 };
    return null;
  });
  const target = { kind: "element", element: input, elements: [input], root, controlKind: "custom-select", hints: {} };
  return { ...h, target, picked };
}

test("a generic list that drew every option is complete despite its own padding or an empty foot", async () => {
  const choices = ["大专", "硕士", "本科", ...Array.from({ length: 27 }, (_, i) => `示例${String(i).padStart(2, "0")}`)];
  for (const shape of [{ padding: 12 }, { padding: 4, foot: 24 }]) {
    const h = paddedGeneric(choices, shape);
    const result = await h.api.operate(h.target, "大学本科");
    assert.equal(result.ok, true, `${JSON.stringify(shape)}: ${JSON.stringify(result)}`);
    assert.deepEqual(h.picked, ["本科"]);
  }
});

test("a generic list drawing only its first screen is still not complete", async () => {
  // 同样的结构，只画了前 10 项，滚动内容按全部 100 项留了位置：屏外可能有同名的一项。
  const h = paddedGeneric(SCHOOLS.slice(0, 10), { padding: 12 });
  const list = () => h.doc.querySelector(".list");
  stubLayout(h.w, (el) => {
    const item = el.closest?.(".list-item-container");
    if (item) return { top: 12 + Array.from(item.parentElement.children).indexOf(item) * 32, height: 32 };
    if (el === list()) return { top: 0, height: 220, scrollHeight: 100 * 32 + 24, clientHeight: 220 };
    return null;
  });
  const result = await h.api.operate(h.target, "北京大学");
  assert.notEqual(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.picked, []);
});

// 自研下拉的虚拟列表，按 TanStack Virtual 文档的写法：每项 position:absolute; top:0，靠 transform: translateY 排开，
// 每项的排版位置（offsetTop）都是 0。一屏 224px（7 项），多画 1 项（TanStack 默认 overscan）。
// jsdom 不算样式，transform 直接写成 Chromium 算出来的 matrix(...)。
function transformed(choices, drawn) {
  const h = load(`<div class="form-item__content"><div class="phoenix-select"><ul class="phoenix-select__content"><li class="phoenix-select__selected"></li>
    <li class="phoenix-select__inputWrapper"><input class="phoenix-select__input"></li></ul></div></div>`);
  const { w, doc } = h;
  const root = doc.querySelector(".phoenix-select"), input = root.querySelector("input");
  const picked = [];
  let layer = null;
  root.addEventListener("click", () => {
    if (layer) return;
    layer = doc.createElement("div");
    layer.className = "common-unmodeled-layer";
    layer.innerHTML = `<div class="list" style="height: 224px; overflow-y: auto;"><div class="list-spacer" style="position: relative; height: ${choices.length * 32}px;">${choices
      .slice(0, drawn).map((text, i) => `<div class="list-item-container" style="position: absolute; top: 0; transform: matrix(1, 0, 0, 1, 0, ${i * 32});"><span class="item-text-label">${text}</span></div>`)
      .join("")}</div></div>`;
    layer.querySelectorAll(".item-text-label").forEach((item) => item.addEventListener("click", () => {
      picked.push(item.textContent); root.querySelector(".phoenix-select__selected").textContent = item.textContent; layer.remove(); layer = null;
    }));
    doc.body.append(layer);
  });
  stubLayout(w, (el) => {
    if (el.closest?.(".list-item-container")) return { top: 0, height: 32 };
    if (el.matches?.(".list-spacer")) return { top: 0, height: choices.length * 32 };
    if (el.matches?.(".list")) return { top: 0, height: 224, scrollHeight: choices.length * 32, clientHeight: 224 };
    return null;
  });
  const target = { kind: "element", element: input, elements: [input], root, controlKind: "custom-select", hints: {} };
  return { ...h, target, picked };
}

test("a list placed by transforms that drew every option still takes a unique partial match", async () => {
  // 8 项全画出来了，滚动层比一屏高一项：按 offsetTop 量，8 项都在 0，会被当成只画了一行。
  const choices = ["大专", "硕士研究生", "本科", "示例00", "示例01", "示例02", "示例03", "示例04"];
  const h = transformed(choices, choices.length);
  const result = await h.api.operate(h.target, "大学本科");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.picked, ["本科"]);
});

test("a list placed by transforms that drew only its first screen is still not complete", async () => {
  const h = transformed(SCHOOLS, 8);
  const result = await h.api.operate(h.target, "北京大学");
  assert.notEqual(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.picked, []);
});

// #429 民族、政治面貌的长下拉写法和资料不一样：只画出第一屏时，同一个意思的另一种写法也算同名；不在第一屏就搜各种写法共有的一段。
const ETHNIC = ("汉 蒙古 回 藏 维吾尔 苗 彝 壮 布依 朝鲜 满 侗 瑶 白 土家 哈尼 哈萨克 傣 黎 傈僳 佤 畲 高山 拉祜 水 东乡 纳西 景颇 柯尔克孜 土 "
  + "达斡尔 仫佬 羌 布朗 撒拉 毛南 仡佬 锡伯 阿昌 普米 塔吉克 怒 乌孜别克 俄罗斯 鄂温克 德昂 保安 裕固 京 塔塔尔 独龙 鄂伦春 赫哲 门巴 珞巴 基诺").split(" ");
const PARTY = ["中国共产党党员", "中国共产党预备党员", "中国共产主义青年团团员", "中国国民党革命委员会会员", "中国民主同盟盟员", "中国民主建国会会员",
  "中国民主促进会会员", "中国农工民主党党员", "中国致公党党员", "九三学社社员", "台湾民主自治同盟盟员", "无党派民主人士", "群众"];

test("virtual list: another way of writing the wanted value on the first screen is chosen without searching", async () => {
  for (const [choices, value, wanted] of [[ETHNIC, "汉族", "汉"], [PARTY, "共青团员", "中国共产主义青年团团员"], [PARTY, "中共党员", "中国共产党党员"]]) {
    for (const layout of [false, true]) {
      const h = antd(choices, { search: true, layout });
      const result = await h.api.operate(h.target, value);
      assert.equal(result.ok, true, `${value} layout=${layout}: ${JSON.stringify(result)}`);
      assert.deepEqual(h.picked, [wanted]);
      assert.deepEqual(h.searches, []);
    }
  }
});

test("virtual list with search: a value written another way off screen is found by the part every way shares", async () => {
  const h = antd(ETHNIC, { search: true, layout: true });
  const result = await h.api.operate(h.target, "土家族");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.searches, ["土家"]);
  assert.deepEqual(h.picked, ["土家"]);
});

// 这个替身滚了也不重画（scrollTop 变了，画出来的还是第一屏）：滚着找（#429，见下面）看不全整张列表，照旧不猜。
test("virtual list without search that does not redraw on scrolling: a value written another way off screen is still not guessed", async () => {
  const h = antd(ETHNIC, { layout: true });
  const result = await h.api.operate(h.target, "土家族");
  assert.equal(result.reason, "no_option_match", JSON.stringify(result));
  assert.deepEqual(h.picked, []);
});

// #429 跟着滚动重画的虚拟列表：真 rc-virtual-list、el-select-v2 在滚动层设了 scrollTop 以后，下一帧按新位置重画
// （2026-11-03 在 antd 4.24.16、5.21.6、6.6.8 和 Element Plus 2.8.8 上看到）。jsdom 不派发 scroll，设 scrollTop 时补一个
// （用页面窗口的 setTimeout，换成假时钟时一起走，见 fakeClock）。
function followScroll(scroller, total, view, redraw) {
  let top = 0;
  const w = scroller.ownerDocument.defaultView;
  Object.defineProperty(scroller, "scrollTop", { configurable: true, get: () => top,
    set: (value) => { top = Math.max(0, Math.min(Number(value) || 0, total() - view)); w.setTimeout(() => scroller.dispatchEvent(new w.Event("scroll")), 0); } });
  scroller.addEventListener("scroll", redraw);
}

// antd 4/5 结构，不能搜索：一屏 256px、每项 32px，画 10 项，整屏用 translateY 挪到位置上。
// multiple：多选，点一项切换、弹层开着，标签放在 overflow 里，输入框失焦才收起。
// grow：越滚越长的懒加载。true 是每次滚到最后一屏都马上再接 20 项（一直到不了底）；
// { delay, more } 是滚到最后一屏后过 delay 毫秒接上 more 里的下一页，接完为止。
// laidOutAfter：打开以后过这么多毫秒，选项才量得出高度（刚画出来、还没排好）。
function scrollingAntd(choices, { multiple = false, grow = false, laidOutAfter = 0 } = {}) {
  const field = '<input type="search" autocomplete="off" class="ant-select-selection-search-input" role="combobox" aria-haspopup="listbox" aria-owns="rc_select_0_list"'
    + ' aria-autocomplete="list" aria-controls="rc_select_0_list" aria-expanded="false" readonly>';
  const h = load(`<div class="ant-select ${multiple ? "ant-select-multiple" : "ant-select-single"}"><div class="ant-select-selector">${multiple
    ? `<div class="ant-select-selection-overflow"><div class="ant-select-selection-overflow-item ant-select-selection-overflow-item-suffix"><div class="ant-select-selection-search">${field}</div></div></div>`
    : `<span class="ant-select-selection-search">${field}</span>`}<span class="ant-select-selection-placeholder">请选择</span></div></div>`);
  const { doc } = h;
  const root = doc.querySelector(".ant-select"), input = root.querySelector("input");
  const picked = [], values = [], scrolls = [];
  let dropdown = null, holder = null, start = 0, loading = false, openedAt = 0;
  const pages = grow && grow !== true ? [...grow.more] : [];
  const append = (items) => { choices.push(...items); dropdown.querySelector(".filler").style.height = `${total()}px`; };
  choices = [...choices];
  const total = () => choices.length * 32;
  const redraw = () => {
    scrolls.push(holder.scrollTop);
    if (grow && holder.scrollTop + 256 >= total() - 32) {
      if (grow === true) append(Array.from({ length: 20 }, (_, i) => `加载${String(choices.length + i).padStart(4, "0")}`));
      else if (pages.length && !loading) { loading = true; h.w.setTimeout(() => { loading = false; append(pages.shift()); redraw(); }, grow.delay); }
    }
    start = Math.floor(holder.scrollTop / 32);
    const inner = dropdown.querySelector(".rc-virtual-list-holder-inner");
    inner.style.transform = `matrix(1, 0, 0, 1, 0, ${start * 32})`;
    inner.innerHTML = choices.slice(start, start + 10).map((text, i) => `<div class="ant-select-item ant-select-item-option${values.includes(text) ? " ant-select-item-option-selected" : ""}"`
      + ` aria-selected="${values.includes(text)}" title="${text}" data-index="${start + i}"><div class="ant-select-item-option-content">${text}</div></div>`).join("");
    inner.querySelectorAll(".ant-select-item-option").forEach((node) => node.addEventListener("click", () => choose(node.title)));
  };
  const choose = (text) => {
    picked.push(text);
    root.querySelector(".ant-select-selection-placeholder")?.remove();
    if (multiple) {
      if (values.includes(text)) values.splice(values.indexOf(text), 1); else values.push(text);
      root.querySelectorAll(".ant-select-selection-overflow-item:not(.ant-select-selection-overflow-item-suffix)").forEach((node) => node.remove());
      for (const value of values) {
        root.querySelector(".ant-select-selection-overflow-item-suffix").insertAdjacentHTML("beforebegin", `<div class="ant-select-selection-overflow-item"><span class="ant-select-selection-item" title="${value}">`
          + `<span class="ant-select-selection-item-content">${value}</span><span class="ant-select-selection-item-remove"></span></span></div>`);
      }
      redraw();
      return;
    }
    const item = doc.createElement("span"); item.className = "ant-select-selection-item"; item.title = text; item.textContent = text;
    root.querySelector(".ant-select-selector").append(item);
    dropdown.hidden = true; input.setAttribute("aria-expanded", "false");
  };
  root.querySelector(".ant-select-selector").addEventListener("click", () => {
    if (!dropdown) {
      dropdown = doc.createElement("div"); dropdown.className = "ant-select-dropdown ant-select-dropdown-placement-bottomLeft";
      dropdown.innerHTML = `<div><div role="listbox" id="rc_select_0_list" style="height: 0px; width: 0px; overflow: hidden;"></div>
        <div class="rc-virtual-list" style="position: relative;"><div class="rc-virtual-list-holder" style="max-height: 256px; overflow-y: hidden;">
        <div class="filler" style="height: ${total()}px; position: relative; overflow: hidden;"><div class="rc-virtual-list-holder-inner"></div></div></div>
        <div class="rc-virtual-list-scrollbar rc-virtual-list-scrollbar-vertical"><div class="rc-virtual-list-scrollbar-thumb"></div></div></div></div>`;
      doc.body.append(dropdown);
      holder = dropdown.querySelector(".rc-virtual-list-holder");
      followScroll(holder, total, 256, redraw);
      openedAt = Date.now();
    }
    dropdown.hidden = false; input.setAttribute("aria-expanded", "true");
    redraw();
  });
  input.addEventListener("blur", () => { if (dropdown) dropdown.hidden = true; input.setAttribute("aria-expanded", "false"); });
  stubLayout(h.w, (el) => {
    const item = el.closest?.(".ant-select-item-option");
    if (item) return { top: (Number(item.dataset.index) - start) * 32, height: Date.now() - openedAt >= laidOutAfter ? 32 : 0 };
    if (el === holder) return { top: 0, height: 256, scrollHeight: total(), clientHeight: 256 };
    if (el.matches?.(".filler")) return { top: 0, height: total() };
    if (el.matches?.(".rc-virtual-list-holder-inner")) return { top: 0, height: el.children.length * 32 };
    return null;
  });
  const target = { kind: "element", element: input, elements: [input], root, controlKind: "custom-select", hints: {} };
  return { ...h, target, picked, values, scrolls, holder: () => holder };
}

// Element Plus el-select-v2，不能搜索：.el-vl__window 高 274、自己滚动，每项 34px 绝对定位，画 11 项。
function scrollingSelectV2(choices) {
  const h = load(`<div class="el-select"><div class="el-select__wrapper"><div class="el-select__selection">
    <div class="el-select__selected-item el-select__input-wrapper is-hidden"><input aria-autocomplete="list" aria-haspopup="listbox" aria-expanded="false"
      class="el-select__input" role="combobox" readonly type="text"></div>
    <div class="el-select__selected-item el-select__placeholder is-transparent"><span>请选择</span></div></div></div></div>`);
  const { doc } = h;
  const root = doc.querySelector(".el-select"), input = root.querySelector("input");
  const picked = [];
  let popper = null, list = null;
  const total = choices.length * 34;
  const redraw = () => {
    const start = Math.floor(list.scrollTop / 34);
    list.firstElementChild.innerHTML = choices.slice(start, start + 11).map((text, i) => `<li class="el-select-dropdown__item" data-index="${start + i}"`
      + ` style="position: absolute; top: ${(start + i) * 34}px; height: 34px;"><span>${text}</span></li>`).join("");
    list.querySelectorAll("li").forEach((li) => li.addEventListener("click", () => {
      picked.push(li.textContent);
      const shown = root.querySelector(".el-select__placeholder");
      shown.classList.remove("is-transparent"); shown.innerHTML = `<span>${li.textContent}</span>`;
      popper.hidden = true; input.setAttribute("aria-expanded", "false");
    }));
  };
  root.querySelector(".el-select__wrapper").addEventListener("click", () => {
    if (!popper) {
      popper = doc.createElement("div"); popper.className = "el-popper is-pure is-light el-select__popper";
      popper.innerHTML = `<div class="el-select-dropdown"><div class="el-vl__wrapper"><div class="el-vl__window el-select-dropdown__list" style="position: relative; overflow-y: scroll; height: 274px;">
        <div style="height: ${total}px; width: 100%;"></div></div><div role="presentation" class="el-virtual-scrollbar"><div class="el-scrollbar__thumb"></div></div></div></div>`;
      doc.body.append(popper);
      list = popper.querySelector(".el-vl__window");
      followScroll(list, () => total, 274, redraw);
    }
    popper.hidden = false; input.setAttribute("aria-expanded", "true");
    redraw();
  });
  stubLayout(h.w, (el) => {
    const item = el.closest?.(".el-select-dropdown__item");
    if (item) return { top: Number(item.dataset.index) * 34, height: 34 };
    if (el === list) return { top: 0, height: 274, scrollHeight: total, clientHeight: 274 };
    if (el.parentElement && el.parentElement === list) return { top: 0, height: total };
    return null;
  });
  const target = { kind: "element", element: input, elements: [input], root, controlKind: "custom-select", hints: {} };
  return { ...h, target, picked };
}

test("virtual list without search: an option off the first screen is found by scrolling through the list", async () => {
  const h = scrollingAntd(SCHOOLS);
  const result = await h.api.operate(h.target, "北京大学");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.picked, ["北京大学"], "北京大学医学部 on the first screen is not chosen");
  assert.ok(Math.max(...h.scrolls) >= 100 * 32 - 256, "scrolled to the bottom before deciding");
  // 同一个意思的另一种写法也认。
  const other = scrollingAntd(ETHNIC);
  const found = await other.api.operate(other.target, "土家族");
  assert.equal(found.ok, true, JSON.stringify(found));
  assert.deepEqual(other.picked, ["土家"]);
});

// 滚完了也说不准看全了没有（懒加载的下一页可能还没到）：屏外只有包含它的一项、两项、一项都没有，都不猜，滚回原处。
test("virtual list without search: off-screen options that merely hold the value, or none, are not guessed and the list scrolls back", async () => {
  const campuses = SCHOOLS.map((text, i) => i === 40 ? "南山校区" : i === 70 ? "人工智能与大数据" : i === 80 ? "南山分校" : text);
  for (const value of ["人工智能", "南山", "火星大学"]) {
    const h = scrollingAntd(campuses);
    const result = await h.api.operate(h.target, value);
    assert.equal(result.reason, "no_option_match", `${value}: ${JSON.stringify(result)}`);
    assert.deepEqual(h.picked, []);
    assert.equal(h.holder().scrollTop, 0, "scrolled back to where it was");
  }
});

// 越滚越长、一直到不了底的列表：滚满上限就停下，按没有匹配报，滚回原处，不按看到的一部分去猜。
test("virtual list without search that keeps loading more at the bottom stops scrolling, is not guessed and scrolls back", async () => {
  const h = scrollingAntd(SCHOOLS.map((text, i) => i === 60 ? "北京大学（本部）" : text), { grow: true });
  const result = await h.api.operate(h.target, "北京大学");
  assert.equal(result.reason, "no_option_match", JSON.stringify(result));
  assert.deepEqual(h.picked, []);
  assert.equal(h.holder().scrollTop, 0);
});

// 假时钟：页面窗口里的 setTimeout、Date.now、performance.now 不跟墙钟走。计时器按到点先后一个一个跑，
// 跑完一个、页面上的 Promise 和 MutationObserver 都处理完了，再把时钟拨到下一个。
// 懒加载的几条要比的是下一页什么时候到、扫描在等什么：用墙钟时，下一页从滚到倒数第二屏算起 200ms 才到，
// 扫描在这期间要等两屏各停住 80ms，两边只差几毫秒。下一页偶尔落在最后一屏还没停住的时候，这一屏要从头再等 80ms，
// 超过了这里给的 200ms 上限（load 的 timeoutMs），按没有匹配报（#474 的一次 Windows CI）。按假时钟就只看时间先后，不看机器快慢。
function fakeClock(h) {
  const { w } = h, timers = [], wall = w.Date.now(), perf = w.performance.now();
  let now = 0, seq = 0, waking = false;
  const next = () => {
    waking = false;
    if (!timers.length) return;
    timers.sort((a, b) => a.at - b.at || a.id - b.id);
    const timer = timers.shift();
    now = Math.max(now, timer.at);
    timer.run();
    wake();
  };
  // 用 setImmediate 跑下一个：轮到它之前，前一个引出的 Promise 和 MutationObserver 回调都跑完了。
  const wake = () => { if (!waking) { waking = true; setImmediate(next); } };
  w.setTimeout = (fn, ms, ...args) => { const id = ++seq; timers.push({ id, at: now + Math.max(0, Number(ms) || 0), run: () => fn(...args) }); wake(); return id; };
  w.clearTimeout = (id) => { const at = timers.findIndex((timer) => timer.id === id); if (at >= 0) timers.splice(at, 1); };
  w.Date.now = () => wall + now;
  Object.defineProperty(w.performance, "now", { configurable: true, value: () => perf + now });
  return h;
}

test("country fallback: a complete virtual list can confirm a bilingual label or expose two mainland choices", async (t) => {
  for (const [first, last, expected] of [["中国 China", "日本 Japan", "中国 China"], ["大陆地区", "内地地区", ""]]) {
    const h = fakeClock(scrollingAntd([first, ...Array.from({ length: 20 }, (_, i) => "其他 " + i), last]));
    t.after(() => h.w.close());
    const result = await h.api.operate({ ...h.target, binding: { label: "国籍", mainlandChina: true } }, "中国");
    assert.equal(result.ok, Boolean(expected), result.reason);
    if (!expected) assert.equal(result.reason, "ambiguous_option");
    assert.deepEqual(h.picked, expected ? [expected] : []);
  }
});

test("#481 a CET synonym on the first screen is only chosen after checking for options off screen", async (t) => {
  const choices = ["四级", "六级", ...Array.from({ length: 20 }, (_, i) => "其他等级 " + i)];
  for (const [last, expected, multiple] of [
    ["专业英语四级", ["四级"], false],
    ["大学英语四级", [], false],
    ["CET-4", ["CET-4"], false],
    ["大学英语四级", [], true]
  ]) {
    const h = fakeClock(scrollingAntd([...choices, last], { multiple }));
    t.after(() => h.w.close());
    const result = await h.api.operate({ ...h.target, binding: { label: "英语等级" } }, "CET-4");
    assert.equal(result.ok, expected.length > 0, JSON.stringify({ last, multiple, result }));
    if (!expected.length) assert.equal(result.reason, "ambiguous_option");
    assert.deepEqual(h.picked, expected);
    assert.ok(Math.max(...h.scrolls) >= (choices.length + 1) * 32 - 256);
  }
});

test("#481 searching a partial CET list can reveal a second synonym before selection", async (t) => {
  const h = antd(["四级", "六级", ...Array.from({ length: 20 }, (_, i) => "其他等级 " + i), "大学英语四级"],
    { search: true, layout: true });
  t.after(() => h.w.close());
  const result = await h.api.operate({ ...h.target, binding: { label: "英语等级" } }, "CET-4");
  assert.equal(result.reason, "ambiguous_option");
  assert.deepEqual(h.searches.slice(0, 2), ["CET-4", "四级"]);
  assert.deepEqual(h.picked, []);
});

// #429 懒加载的列表：滚到最后一屏以后过 200ms 才接上下一页。比等列表停住的 80ms 晚：扫描等最后两屏停住以后，
// 是在到底以后再等的 500ms 里看到列表变长的。这几条按假时钟跑（见 fakeClock）。
const LAZY = Array.from({ length: 30 }, (_, i) => i === 20 ? "北京大学医学部" : i === 25 ? "人工智能与大数据" : `示例大学${String(i).padStart(3, "0")}`);
const PAGE = Array.from({ length: 20 }, (_, i) => `补充大学${String(i).padStart(2, "0")}`);

test("a lazily loaded list whose next page comes late is scanned to its real end: the same name there is chosen, not a longer one seen first", async () => {
  const h = fakeClock(scrollingAntd(LAZY, { grow: { delay: 200, more: [[...PAGE.slice(0, 10), "北京大学", ...PAGE.slice(10)]] } }));
  const result = await h.api.operate(h.target, "北京大学");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.picked, ["北京大学"]);
});

test("a list that grew while being scanned only takes an option written the same; one that merely holds the value is not guessed", async () => {
  const h = fakeClock(scrollingAntd(LAZY, { grow: { delay: 200, more: [PAGE] } }));
  const result = await h.api.operate(h.target, "人工智能");
  assert.equal(result.reason, "no_option_match", JSON.stringify(result));
  assert.deepEqual(h.picked, []);
  assert.equal(h.holder().scrollTop, 0);
  // 写法相同的照样选上。
  const same = fakeClock(scrollingAntd(LAZY, { grow: { delay: 200, more: [PAGE] } }));
  const found = await same.api.operate(same.target, "补充大学15");
  assert.equal(found.ok, true, JSON.stringify(found));
  assert.deepEqual(same.picked, ["补充大学15"]);
});

// 下一页 1 秒后才到（比到底以后等的 500ms 还晚）：滚完时列表没变长过，也不当作看全了，已经看到的「人工智能与大数据」不选。
test("a lazily loaded list whose next page comes after a second is not taken as complete: a longer option holding the value is not chosen", async () => {
  const h = fakeClock(scrollingAntd(LAZY, { grow: { delay: 1000, more: [PAGE] } }));
  const result = await h.api.operate(h.target, "人工智能");
  assert.equal(result.reason, "no_option_match", JSON.stringify(result));
  assert.deepEqual(h.picked, []);
  assert.equal(h.holder().scrollTop, 0);
});

// #429 扫描的 8 秒上限。custom-controls.js 用 w.eval 跑在 jsdom 的窗口里，它读的 Date 是 h.w.Date（不是 Node 的 Date），
// 所以拨 h.w.Date.now 就拨到了它的时钟。替身在列表滚到某一屏、画出来以后把这个时钟拨快 8 秒。
function skipClock(h, from) {
  const clock = h.w.Date.now.bind(h.w.Date);
  h.w.Date.now = () => clock() + (h.scrolls.some((top) => top >= from) ? 8000 : 0);
}

// 滚到最后一屏时 8 秒已经用完：滚回去和点之前再认一次有自己的等待，不占已经用完的时间，照样选上。
test("an option matched just as the scan runs out of time is still scrolled back to and chosen", async () => {
  const h = scrollingAntd(SCHOOLS);
  const end = 100 * 32 - 256;
  skipClock(h, end);
  const result = await h.api.operate(h.target, "北京大学");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.picked, ["北京大学"]);
  assert.ok(h.scrolls.slice(h.scrolls.indexOf(end) + 1).some((top) => top > 0 && top < end), "scrolled back to 北京大学 after the time ran out");
});

// 滚到一半 8 秒就用完了：不再往下滚，按没有匹配的选项报，滚回原处（「北京大学」在后面，没看到）。
test("a scan that runs out of time halfway stops there, is not guessed and scrolls back", async () => {
  const h = scrollingAntd(SCHOOLS);
  skipClock(h, 1000);
  const result = await h.api.operate(h.target, "北京大学");
  assert.equal(result.reason, "no_option_match", JSON.stringify(result));
  assert.deepEqual(h.picked, []);
  assert.ok(Math.max(...h.scrolls) < 60 * 32 - 256, "stopped before the screen with 北京大学");
  assert.equal(h.holder().scrollTop, 0);
});

// 滚到一半弹层收起了：不再滚，按选项没画出来报。
test("virtual list without search whose popup closes halfway through the scan stops and reports the options as not rendered", async () => {
  const h = scrollingAntd(SCHOOLS);
  h.doc.addEventListener("scroll", ({ target }) => { if (target.scrollTop >= 1000) target.closest(".ant-select-dropdown").hidden = true; }, true);
  const result = await h.api.operate(h.target, "北京大学");
  assert.equal(result.reason, "options_not_rendered", JSON.stringify(result));
  assert.deepEqual(h.picked, []);
});

// 刚打开时画出来的选项还量不出高度：先等列表停住再量，照样滚着找到。
test("virtual list without search whose options have no height right after opening waits for them and finds the option off screen", async () => {
  const h = scrollingAntd(SCHOOLS, { laidOutAfter: 60 });
  const result = await h.api.operate(h.target, "北京大学");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.picked, ["北京大学"]);
});

test("virtual list without search: a multiple select picks values off the first screen by scrolling", async () => {
  const cities = Array.from({ length: 60 }, (_, i) => `城市${String(i + 1).padStart(2, "0")}`);
  const h = scrollingAntd(cities, { multiple: true });
  const result = await h.api.operate(h.target, "城市05、城市52");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.values, ["城市05", "城市52"]);
});

test("Element Plus el-select-v2 without filtering: an option off the first screen is found by scrolling", async () => {
  const h = scrollingSelectV2(SCHOOLS);
  const result = await h.api.operate(h.target, "北京大学");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.picked, ["北京大学"]);
});

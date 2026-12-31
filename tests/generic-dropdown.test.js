// #269 通用下拉路径：不是已适配的组件库、组件上也没有任何 ARIA 标记的下拉（北森 phoenix、Moka sd 这类自研组件），
// 普通一键填写和深度分析都走这一条：只认点开后新出现、贴着控件的弹层，按原文唯一匹配条目，点选后读回组件显示的文字核验。
// 合成组件按 2026-10-11 真机看到的结构写：弹层挂在 body 下，条目是只含一段文字的 div/span，Moka 选项「男/Male」中英双语。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { JSDOM } = require("jsdom");
const scanner = require("../extension/field-scan.js");
const { ETHNIC, selectItem, wireSelect } = require("./helpers/beisen-form.js");

function load(html, timeoutMs = 200) {
  const dom = new JSDOM(`<form>${html}</form>`, { runScripts: "outside-only" });
  const w = dom.window;
  for (const file of ["ai-helpers.js", "region-data.js", "boss-campus.js", "custom-controls.js", "control-adapters.js"]) w.eval(fs.readFileSync(`extension/${file}`, "utf8"));
  const api = w.ResumeProControls.create({ timeoutMs, settleMs: 35, isVisible: (el) => !el.closest("[hidden]") });
  return { w, doc: w.document, api };
}

// 普通扫描得到的控件，和一键填写拿到的一样。
function scanned(doc, label) {
  const control = scanner.scanPage(doc, { isVisible: () => true }).controls.find((item) => item.label === label);
  assert.ok(control, `scanned ${label}`);
  return { kind: "element", element: control.element, elements: control.elements, root: control.root, controlKind: control.controlKind, binding: control, hints: {} };
}

function moka({ choices = ["男/Male", "女/Female"], onPick, searchable = false, twoPopups = false, keepOpen = false, filters = false } = {}) {
  const h = load(`<div class="item"><label class="title">性别</label>
    <label class="sd-Input-container-3Fx sd-Select-container-9Qa select"><input class="sd-Input-input-7Kd" placeholder="请选择 / Please select"></label></div>
    <div class="err" hidden></div>`);
  const { doc } = h;
  const input = doc.querySelector("input");
  const clicks = [];
  const open = (list) => {
    const popup = doc.createElement("div");
    popup.className = "sd-Dropdown-dropdown-2Lm";
    for (const text of list) {
      const item = doc.createElement("div");
      item.className = "sd-Menu-content-item-5Rt";
      item.innerHTML = `<div class="option-label-8Hn">${text}</div>`;
      item.addEventListener("click", () => {
        clicks.push(text); (onPick || ((t) => { input.value = t; }))(text);
        if (!keepOpen) popup.remove();
      });
      popup.append(item);
    }
    doc.body.append(popup);
    return popup;
  };
  if (searchable) {
    input.addEventListener("input", () => { if (input.value) open(choices.filter((text) => text.includes(input.value))); });
  } else {
    input.addEventListener("click", () => {
      open(choices);
      if (twoPopups) open(choices);
      // 页面自己的校验提示也会在点开时出现：不能被当成弹层。
      const error = doc.querySelector(".err"); error.hidden = false; error.textContent = "请选择性别";
    });
    // 在框里打字时按字筛选已经打开的列表（Moka 可搜索的下拉）。
    if (filters) input.addEventListener("input", () => doc.querySelectorAll(".sd-Menu-content-item-5Rt").forEach((item) => { item.hidden = !item.textContent.includes(input.value); }));
  }
  return { ...h, input, clicks, target: scanned(doc, "性别") };
}

// 北森新版 phoenix-select：弹层挂在 body 下，自带搜索框，选项文字在 span.item-text-label 里；选中的文字显示在组件里，输入框保持空。
function beisen(choices = ["汉族", "回族", "满族"], firstScreen = 3, searchMs = 0) {
  const h = load(`<div class="form-item"><label class="form-item__text">民族</label><div class="form-item__content">
    <div class="phoenix-select phoenix-select--editable phoenix-select--large"><ul class="phoenix-select__content">
      <li class="phoenix-select__selected"></li>
      <li class="phoenix-select__inputWrapper"><input class="phoenix-select__input phoenix-select__input--large phoenix-select__input--unText"></li>
    </ul></div></div></div>`);
  const { doc } = h;
  const root = doc.querySelector(".phoenix-select");
  const clicks = [];
  root.addEventListener("click", () => {
    const layer = doc.createElement("div");
    layer.innerHTML = `<div><div class="common-unmodeled-layer common-unmodeled-layer-placement-bottomLeft"><div class="common-unmodeled-layer__layerContent">
      <div class="constant-main-selector-container"><div class="phoenix-input"><input class="phoenix-input__input"></div>
      <div class="constant-main-layer-container"><div class="list"></div></div></div></div></div></div>`;
    const list = layer.querySelector(".list");
    const search = layer.querySelector("input");
    const render = () => {
      list.innerHTML = "";
      const shown = search.value ? choices.filter((choice) => choice.includes(search.value)) : choices.slice(0, firstScreen);
      for (const text of shown) {
        const item = doc.createElement("div");
        item.className = "list-item-container";
        // 真机（2026-10-21 金发）：点击处理挂在里层的 span.item-text-label 上，外层的行不响应。
        const row = doc.createElement("div");
        item.innerHTML = `<span class="item-text-label no-hover"><span><span>${text}</span></span></span>`;
        item.querySelector(".item-text-label").addEventListener("click", () => { clicks.push(text); root.querySelector(".phoenix-select__selected").textContent = text; layer.remove(); });
        row.append(item);
        list.append(row);
      }
    };
    search.addEventListener("input", () => {
      if (!searchMs) { render(); return; }
      list.innerHTML = '<div class="dictionary-loading"></div>';
      h.w.setTimeout(render, searchMs);
    });
    render();
    doc.body.append(layer);
    // Esc 不管用，点页面空白处才关（同真机）。
    const outside = (event) => { if (!layer.contains(event.target) && !root.contains(event.target)) { layer.remove(); doc.removeEventListener("mousedown", outside, true); } };
    doc.addEventListener("mousedown", outside, true);
  });
  return { ...h, root, clicks, target: scanned(doc, "民族") };
}

test("the ordinary scan reads Beisen phoenix-select and Moka sd-Select as one dropdown each", () => {
  const b = beisen();
  assert.equal(b.target.controlKind, "custom-select");
  assert.ok(b.target.root.classList.contains("phoenix-select"));
  const m = moka();
  assert.equal(m.target.controlKind, "custom-select");
  assert.ok(m.target.root.classList.contains("select"));
  assert.equal(m.w.ResumeProCustomControls.describe(m.target).library, "generic");
});

test("class words that do not mean a select box keep a text field a text field", () => {
  const { doc } = load(`<div class="item"><label>城市</label><div class="select-none"><input></div></div>
    <div class="item"><label>学校</label><div class="school-autocomplete"><input></div></div>`);
  const kinds = Object.fromEntries(scanner.scanPage(doc, { isVisible: () => true }).controls.map((item) => [item.label, item.controlKind]));
  assert.deepEqual(kinds, { 城市: "text", 学校: "text" });
});

test("Beisen: the new layer next to the component is used and the shown text confirms the choice", async () => {
  const h = beisen();
  const result = await h.api.operate(h.target, "回族");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.clicks, ["回族"]);
  assert.equal(h.api.check(h.target).ok, true);
  h.root.querySelector(".phoenix-select__selected").textContent = "";
  assert.equal(h.api.check(h.target).reason, "value_reverted");
});

test("Beisen: an option outside the first screen is found through the layer's own search box", async () => {
  const h = beisen(["汉族", "回族", "满族", "蒙古族"], 3);
  const typedInto = [];
  h.doc.addEventListener("input", (event) => typedInto.push(event.target.className), true);
  const result = await h.api.operate(h.target, "蒙古族");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.clicks, ["蒙古族"]);
  assert.deepEqual(typedInto.filter((name) => name.includes("phoenix-select__input")), [], "the component's own input is left alone");
  assert.ok(typedInto.some((name) => name.includes("phoenix-input__input")), "the layer's search box was used");
});

test("Beisen: a search that is visibly loading can finish after the usual wait", async (t) => {
  const h = beisen(["汉族", "回族", "满族", "蒙古族"], 3, 380);
  t.after(() => h.w.close());
  const outcome = await h.api.operate(h.target, "蒙古族");
  assert.equal(outcome.ok, true, outcome.reason);
  assert.deepEqual(h.clicks, ["蒙古族"]);
  assert.equal(outcome.observed.shape.remote, true);
});

test("Moka: the bilingual option is chosen by its Chinese part", async () => {
  const h = moka();
  const result = await h.api.operate(h.target, "男");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.clicks, ["男/Male"]);
  assert.equal(h.input.value, "男/Male");
  assert.equal(h.api.check(h.target).ok, true);
});

// PR #645 审查：英文月份名的值点开的是列表时按原文匹配，组件上已经显示的也不再点开（和认英文日期之前一样）。
test("a list option written as an English month-name date is still chosen by its text", async () => {
  const h = moka({ choices: ["Aug 2023", "Sep 2023"] });
  const result = await h.api.operate(h.target, "Sep 2023");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.clicks, ["Sep 2023"]);
  assert.equal(h.input.value, "Sep 2023");
});

test("a dropdown already showing the English month-name date is accepted without being opened", async () => {
  const h = moka({ choices: ["Aug 2023", "Sep 2023"] });
  h.input.value = "Sep 2023";
  const result = await h.api.operate(h.target, "Sep 2023");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.clicks, []);
  assert.equal(h.doc.querySelector(".sd-Dropdown-dropdown-2Lm"), null, "the list is not opened");
});

test("Moka: a recognized menu can open with just one exact option", async (t) => {
  const h = moka({ choices: ["英语/English"] });
  t.after(() => h.w.close());
  h.input.readOnly = true;
  const result = await h.api.operate(h.target, "英语");
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(h.clicks, ["英语/English"]);
});

test("Moka: an education level maps before its single-option menu is matched", async (t) => {
  const h = moka({ choices: ["本科"] });
  t.after(() => h.w.close());
  h.input.readOnly = true;
  const target = { ...h.target, binding: { label: "学历" } };
  assert.equal((await h.api.operate(target, "工学学士")).ok, true);
  assert.deepEqual(h.clicks, ["本科"]);
});

test("Moka: a previously visible menu stays stale when its single option is redrawn", async (t) => {
  const h = moka({ choices: [] });
  t.after(() => h.w.close());
  h.input.readOnly = true;
  const oldMenu = h.doc.createElement("div");
  oldMenu.className = "sd-Dropdown-dropdown-2Lm";
  oldMenu.style.position = "fixed";
  const markup = '<div class="sd-Select-menu-36GjT"><div class="sd-Menu-content-item-5Rt"><span>英语</span></div></div>';
  oldMenu.innerHTML = markup;
  h.doc.body.append(oldMenu);
  let staleClicks = 0;
  oldMenu.onclick = () => { staleClicks += 1; };
  h.input.addEventListener("click", () => { oldMenu.innerHTML = markup; });
  const result = await h.api.operate(h.target, "英语");
  assert.equal(staleClicks, 0);
  assert.equal(result.reason, "options_not_rendered");
});

test("Moka: a recognized single-item menu does not pick a longer option", async (t) => {
  const h = moka({ choices: ["北京大学医学部"] });
  t.after(() => h.w.close());
  h.input.readOnly = true;
  const result = await h.api.operate(h.target, "北京大学");
  assert.equal(result.reason, "no_option_match");
  assert.deepEqual(h.clicks, []);
});

function schoolTypeahead(t, timeoutMs) {
  const h = load(`<div class="item"><label>学校</label><div class="ud__select"><input role="combobox" aria-autocomplete="list"></div></div>`, timeoutMs);
  t.after(() => h.w.close());
  const input = h.doc.querySelector("input");
  const clicks = [];
  let popup;
  const show = (...schools) => {
    if (!popup) {
      popup = h.doc.createElement("div");
      popup.className = "school-suggestions";
      h.doc.body.append(popup);
    }
    popup.replaceChildren(...schools.map(school => {
      const option = h.doc.createElement("div");
      option.textContent = school;
      option.onclick = () => { clicks.push(school); input.value = school; popup.remove(); };
      return option;
    }));
  };
  input.addEventListener("blur", () => popup?.remove());
  return { ...h, input, clicks, show, target: scanned(h.doc, "学校") };
}

test("a generic editable school dropdown can launch keyboard-driven suggestions after click finds no popup", async (t) => {
  const h = schoolTypeahead(t);
  h.input.onkeyup = () => h.show("北京大学", "北京交通大学");
  let changedBeforeChoice = false;
  h.input.onchange = () => { if (!h.clicks.length) changedBeforeChoice = true; };
  const outcome = await h.api.operate(h.target, "北京大学");
  assert.equal(outcome.ok, true, outcome.reason);
  assert.deepEqual(h.clicks, ["北京大学"]);
  assert.equal(changedBeforeChoice, false);
});

test("a generic search popup opened by typing cannot select a longer school name", async (t) => {
  const h = schoolTypeahead(t);
  h.input.oninput = () => { if (h.input.value) h.show("北京大学医学部", "北京交通大学"); };
  const outcome = await h.api.operate(h.target, "北京大学");
  assert.equal(outcome.reason, "no_option_match");
  assert.deepEqual(h.clicks, []);
  assert.equal(h.input.value, "");
});

test("an early nonmatching school list cannot mask a later exact result", async (t) => {
  const h = schoolTypeahead(t, 950);
  h.input.oninput = () => {
    if (!h.input.value) return;
    h.show("北京大学医学部", "北京交通大学");
    h.w.setTimeout(() => h.show("北京大学", "清华大学"), 500);
  };
  const outcome = await h.api.operate(h.target, "北京大学");
  assert.equal(outcome.ok, true, outcome.reason);
  assert.deepEqual(h.clicks, ["北京大学"]);
});

test("a generic search records the typed attempt even when no popup appears", async (t) => {
  const h = schoolTypeahead(t);
  const outcome = await h.api.operate(h.target, "北京大学");
  assert.equal(outcome.reason, "options_not_rendered");
  assert.deepEqual(h.clicks, []);
  assert.equal(h.input.value, "");
  assert.equal(outcome.observed.shape.search, true);
});

test("Moka: a lone nearby validation hint is not a menu option", async (t) => {
  const h = moka({ choices: [] });
  t.after(() => h.w.close());
  const hint = h.doc.querySelector(".err");
  hint.setAttribute("role", "alert");
  let clicks = 0;
  hint.addEventListener("click", () => { clicks += 1; });
  h.input.addEventListener("click", () => { hint.textContent = "英语"; });
  const result = await h.api.operate(h.target, "英语");
  assert.equal(result.ok, false);
  assert.equal(clicks, 0);
  assert.deepEqual(h.clicks, []);
});

test("a component that shows only the Chinese part after selecting is accepted too", async () => {
  const h = moka({ onPick: (text) => { h.input.value = text.split("/")[0]; } });
  assert.equal((await h.api.operate(h.target, "女")).ok, true);
  assert.equal(h.input.value, "女");
});

test("no matching option fails without clicking anything, and a tried search is put back", async () => {
  const h = moka({ choices: ["汉族", "回族"], filters: true });
  const result = await h.api.operate(h.target, "苗族");
  assert.equal(result.ok, false);
  // #301：搜完列表空了是没有这一项，不是等选项超时。
  assert.equal(result.reason, "no_option_match");
  assert.deepEqual(h.clicks, []);
  assert.equal(h.input.value, "");
});

test("a search the list never reacts to, with no empty-state text, still times out", async () => {
  // 列表没变、也没写「暂无数据」：分不清是没有这一项还是网站搜得慢，照旧报等待选项更新超时。
  const h = moka({ choices: ["汉族", "回族"] });
  const result = await h.api.operate(h.target, "苗族");
  assert.equal(result.reason, "options_timeout");
  assert.deepEqual(h.clicks, []);
  assert.equal(h.input.value, "");
});

test("a search that ends on an empty-state text is no_option_match after the usual wait", async () => {
  // #301 北森：弹层搜索框里搜不到时列表只剩「暂无数据」，原来报「等待选项更新超时」。等待时长不变。
  const h = beisen(["汉族", "回族"]);
  h.root.addEventListener("click", () => {
    const search = h.doc.querySelector(".phoenix-input__input"), list = h.doc.querySelector(".list");
    search.addEventListener("input", () => { if (!list.children.length) list.innerHTML = `<div class="empty"><span>暂无数据</span></div>`; });
  });
  const start = Date.now();
  const result = await h.api.operate(h.target, "苗族");
  assert.equal(result.reason, "no_option_match");
  assert.ok(Date.now() - start >= 200, "the search still waits the full time");
  assert.deepEqual(h.clicks, []);
  assert.equal(h.doc.querySelector(".common-unmodeled-layer"), null);
});

test("two popups appearing at once is ambiguous: nothing is chosen", async () => {
  const h = moka({ twoPopups: true });
  const result = await h.api.operate(h.target, "男");
  assert.equal(result.reason, "ambiguous_popup");
  assert.deepEqual(h.clicks, []);
});

test("a component that rolls back the choice is not counted as filled", async () => {
  const h = moka({ onPick: () => { h.input.value = ""; } });
  const result = await h.api.operate(h.target, "男");
  assert.equal(result.ok, false);
  assert.equal(result.reason, "selection_not_committed");
});

test("a type-to-search dropdown (school, major) gets the value typed, then the matching suggestion is picked", async () => {
  const h = moka({ searchable: true, choices: ["示例理工大学", "示例师范大学"] });
  const result = await h.api.operate(h.target, "示例理工大学");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.clicks, ["示例理工大学"]);
});

test("typed text that only looks right is not a selection while the suggestions stay open", async () => {
  // 点了建议但组件没收起弹层、框里还是我们打的字：分不清是搜索词还是选中值，不算成功。
  const h = moka({ searchable: true, keepOpen: true, choices: ["示例理工大学"], onPick: () => {} });
  const result = await h.api.operate(h.target, "示例理工大学");
  assert.equal(result.ok, false);
  assert.equal(result.reason, "selection_not_committed");
});

test("a type-to-search dropdown with no matching suggestion restores what was in the box", async () => {
  const h = moka({ searchable: true, choices: ["示例师范大学"] });
  const result = await h.api.operate(h.target, "示例理工大学");
  assert.equal(result.ok, false);
  assert.equal(h.input.value, "", "the typed query is put back");
  assert.deepEqual(h.clicks, []);
});

test("a dropdown that only opens once the value is typed says nothing about its options: the list is the typed value's matches", async () => {
  // #301 诊断：这时列表由插件输入的值决定，会带出简历内容。
  const h = moka({ searchable: true, choices: ["示例大学附属医院", "示例大学出版社", "其他学院"] });
  const result = await h.api.operate(h.target, "示例大学");
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.equal(result.observed.popupRole, "component", "the popup did open");
  assert.equal("hasOptions" in result.observed || "optionCount" in result.observed, false, JSON.stringify(result.observed));
  assert.deepEqual(h.clicks, []);
});

test("dates are not picked from a generic popup: calendar cells cannot be told apart", async () => {
  const h = moka({ choices: ["2001", "2002", "5", "1"] });
  const result = await h.api.operate(h.target, "2001-05-01");
  assert.equal(result.reason, "unsupported_control");
  assert.deepEqual(h.clicks, []);
});

test("cascaders stay unsupported on the generic path: no guessing which column is which", async () => {
  // 地区以外的级联照旧不做。地区（#429，见 region-cascade.test.js）按区划一级一级找，这里第一列里没有广东省，什么都不点。
  const h = moka();
  const result = await h.api.operate({ ...h.target, controlKind: "cascader" }, "技术 / 后端开发");
  assert.equal(result.reason, "unsupported_control");
  assert.deepEqual(h.clicks, []);
  const other = moka();
  const region = await other.api.operate({ ...other.target, controlKind: "cascader" }, "广东省 / 深圳市");
  assert.equal(region.reason, "no_option_match");
  assert.deepEqual(other.clicks, []);
});

test("an ARIA combobox keeps the ARIA rules: an unmarked popup it does not point to is never used", async () => {
  const h = moka();
  h.input.setAttribute("role", "combobox");
  h.input.setAttribute("aria-controls", "missing-list");
  assert.equal(h.w.ResumeProCustomControls.describe(h.target).library, "aria");
  const result = await h.api.operate(h.target, "男");
  assert.equal(result.ok, false);
  assert.deepEqual(h.clicks, [], "the ARIA path does not pick from an unassociated popup");
});

test("Beisen: a failed choice closes the layer it opened, so the next field starts clean", async () => {
  const h = beisen(["汉族", "回族"]);
  const result = await h.api.operate(h.target, "苗族");
  assert.equal(result.ok, false);
  assert.deepEqual(h.clicks, []);
  assert.equal(h.doc.querySelector(".common-unmodeled-layer"), null, "the layer is closed after the failure");
});

// 两个相邻的北森式下拉（#301）。关闭弹层时可以带退场动画：先改 class 淡出，leaveMs 后才移除。点页面空白处才关。
// 退场的改 class 和新弹层的绘制都在动画帧上做（约 30ms 一帧），同一帧里的变化一起出现在页面上。
function beisenPair({ leaveMs = 0 } = {}) {
  const h = load(["民族", "政治面貌"].map((label) => `<div class="form-item"><label class="form-item__text">${label}</label><div class="form-item__content">
    <div class="phoenix-select"><ul class="phoenix-select__content"><li class="phoenix-select__selected"></li>
    <li class="phoenix-select__inputWrapper"><input class="phoenix-select__input"></li></ul></div></div></div>`).join(""));
  const { doc } = h;
  const clicks = [];
  const queued = [];
  let ticking = false;
  const frame = (job) => {
    queued.push(job);
    if (ticking) return;
    ticking = true;
    setTimeout(function tick() { queued.splice(0).forEach((run) => run()); if (queued.length) setTimeout(tick, 30); else ticking = false; }, 30);
  };
  const [first, second] = Array.from(doc.querySelectorAll(".phoenix-select")).map((root, index) => {
    const choices = index === 0 ? ["汉族", "回族", "满族"] : ["中共党员", "共青团员", "群众"];
    let layer = null;
    const close = () => {
      const leaving = layer; layer = null;
      if (!leaving) return;
      if (!leaveMs) { leaving.remove(); return; }
      const start = Date.now();
      let step = 0;
      const tick = () => {
        if (Date.now() - start >= leaveMs) leaving.remove();
        else { leaving.className = `common-unmodeled-layer fade-leave-${step++}`; frame(tick); }
      };
      frame(tick);
    };
    const open = () => {
      layer = doc.createElement("div");
      layer.className = "common-unmodeled-layer";
      layer.innerHTML = `<div class="list">${choices.map((text) => `<div class="list-item-container"><span class="item-text-label">${text}</span></div>`).join("")}</div>`;
      layer.querySelectorAll(".item-text-label").forEach((item) => item.addEventListener("click", () => {
        clicks.push(item.textContent); root.querySelector(".phoenix-select__selected").textContent = item.textContent; close();
      }));
      doc.body.append(layer);
    };
    root.addEventListener("click", () => { if (!layer) frame(open); });
    doc.addEventListener("mousedown", (event) => { if (layer && !layer.contains(event.target) && !root.contains(event.target)) close(); }, true);
    return { root, target: scanned(doc, index === 0 ? "民族" : "政治面貌") };
  });
  return { ...h, clicks, first, second };
}

test("a failed dropdown waits for its closing layer, so the neighbour finds its own popup", async () => {
  // #301 北森：失败后插件收起弹层，弹层 300ms 退场动画期间不停改 class，紧接着点开的下一个下拉原来报「无法确定控件弹层」。
  const h = beisenPair({ leaveMs: 300 });
  const failed = await h.api.operate(h.first.target, "苗族");
  assert.equal(failed.ok, false);
  const next = await h.api.operate(h.second.target, "共青团员");
  assert.equal(next.ok, true, JSON.stringify(next));
  assert.deepEqual(h.clicks, ["共青团员"]);
});

test("back to back as in deep fill: a chosen option's 400 ms closing layer does not block the next dropdown", async () => {
  // #301：深度填写两个下拉之间不等页面安静。上一个选中后弹层退场 400ms，下一个原来报「无法确定控件弹层」。
  const h = beisenPair({ leaveMs: 400 });
  assert.equal((await h.api.operate(h.first.target, "回族")).ok, true);
  const next = await h.api.operate(h.second.target, "共青团员");
  assert.equal(next.ok, true, JSON.stringify(next));
  assert.deepEqual(h.clicks, ["回族", "共青团员"]);
});

// 省 → 市两级选择（#301）：点了省以后弹层还开着，换成或多出城市一列。
function cityPicker({ columns = true } = {}) {
  const h = load(`<div class="form-item"><label class="form-item__text">所在城市</label><div class="form-item__content">
    <div class="phoenix-select"><ul class="phoenix-select__content"><li class="phoenix-select__selected"></li>
    <li class="phoenix-select__inputWrapper"><input class="phoenix-select__input"></li></ul></div></div></div>`);
  const { doc } = h;
  const root = doc.querySelector(".phoenix-select");
  const clicks = [];
  const cities = { 广东省: ["广州市", "深圳市"], 浙江省: ["杭州市", "宁波市"] };
  root.addEventListener("click", () => {
    if (doc.querySelector(".city-layer")) return;
    const layer = doc.createElement("div");
    layer.className = "city-layer";
    layer.innerHTML = `<div class="col prov"></div><div class="col city"></div>`;
    const prov = layer.querySelector(".prov"), city = layer.querySelector(".city");
    for (const name of Object.keys(cities)) {
      const row = doc.createElement("div"); row.innerHTML = `<span>${name}</span>`;
      row.addEventListener("click", () => {
        clicks.push(name);
        if (!columns) prov.innerHTML = "";
        city.innerHTML = "";
        for (const town of cities[name]) {
          const item = doc.createElement("div"); item.innerHTML = `<span>${town}</span>`;
          item.addEventListener("click", () => { clicks.push(town); root.querySelector(".phoenix-select__selected").textContent = `${name}/${town}`; layer.remove(); });
          city.append(item);
        }
      });
      prov.append(row);
    }
    doc.body.append(layer);
    doc.addEventListener("mousedown", (event) => { if (!layer.contains(event.target) && !root.contains(event.target)) layer.remove(); }, true);
  });
  return { ...h, clicks, target: scanned(doc, "所在城市") };
}

test("a province click that opens a city column stops there when the value is not a known place: cascade_unsupported, and the layer is closed", async () => {
  // 认得出的地区（「广东省深圳市」）按区划逐级点（#429，见 region-cascade.test.js）；认不出的照旧点一下就停。
  const h = cityPicker();
  const result = await h.api.operate(h.target, "广东省示例市");
  assert.equal(result.reason, "cascade_unsupported");
  assert.deepEqual(h.clicks, ["广东省"], "no city is clicked");
  assert.equal(h.doc.querySelector(".city-layer"), null, "the layer the plugin opened is closed");
});

test("a province click that opens a city column goes on to the city when the value is a known place (#429)", async () => {
  const h = cityPicker();
  const result = await h.api.operate(h.target, "广东省深圳市");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.clicks, ["广东省", "深圳市"]);
  assert.equal(h.doc.querySelector(".phoenix-select__selected").textContent, "广东省/深圳市");
});

// 北森：搜出「蒙古族」点选后，弹层的搜索框清空、列表回到第一屏（或一次画出整张列表），稍后才收起并显示所选。
// 列表里有之前见过的选项，没见过的和它们同在一个列表里，不算两级选择。
for (const whole of [false, true]) {
  test(`a search box that goes back to ${whole ? "the whole list" : "the first screen"} after the click is not a second level`, async () => {
    const h = load(`<div class="form-item"><label class="form-item__text">民族</label><div class="form-item__content">
      <div class="phoenix-select"><ul class="phoenix-select__content"><li class="phoenix-select__selected"></li>
      <li class="phoenix-select__inputWrapper"><input class="phoenix-select__input"></li></ul></div></div></div>`);
    const root = h.doc.querySelector(".phoenix-select");
    const choices = ["汉族", "回族", "满族", "蒙古族", "藏族", "壮族"];
    const clicks = [];
    root.addEventListener("click", () => {
      const layer = h.doc.createElement("div");
      layer.innerHTML = `<div class="phoenix-input"><input class="phoenix-input__input"></div><div class="list"></div>`;
      const search = layer.querySelector("input"), list = layer.querySelector(".list");
      const render = () => {
        list.innerHTML = "";
        const shown = search.value ? choices.filter((choice) => choice.includes(search.value)) : whole && clicks.length ? choices : choices.slice(0, 3);
        for (const text of shown) {
          const row = h.doc.createElement("div");
          row.innerHTML = `<span class="item-text-label">${text}</span>`;
          row.addEventListener("click", () => {
            clicks.push(text); search.value = ""; render();
            setTimeout(() => { root.querySelector(".phoenix-select__selected").textContent = text; layer.remove(); }, 80);
          });
          list.append(row);
        }
      };
      search.addEventListener("input", render);
      render();
      h.doc.body.append(layer);
    });
    const result = await h.api.operate(scanned(h.doc, "民族"), "蒙古族");
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(clicks, ["蒙古族"]);
  });
}

test("a closing dropdown that shows other suggestions for a moment is not a second level", async () => {
  // 点选后搜索词清空，收起前的 150ms 里列表换成了别的学校，随后显示所选：下一级选项要一直在才算。
  const h = moka({ searchable: true, keepOpen: true, choices: ["示例理工大学", "示例师范大学"], onPick: (text) => {
    h.input.value = text;
    const popup = h.doc.querySelector(".sd-Dropdown-dropdown-2Lm");
    popup.innerHTML = ["示例农业大学", "示例海洋大学"].map((other) => `<div class="sd-Menu-content-item-5Rt"><div class="option-label-8Hn">${other}</div></div>`).join("");
    setTimeout(() => popup.remove(), 150);
  } });
  const result = await h.api.operate(h.target, "示例理工大学");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.clicks, ["示例理工大学"]);
});

test("a list replaced by the next level after the click is also a two-level choice", async () => {
  const h = cityPicker({ columns: false });
  const result = await h.api.operate(h.target, "广东");
  assert.equal(result.reason, "cascade_unsupported");
  assert.deepEqual(h.clicks, ["广东省"]);
  assert.equal(h.doc.querySelector(".city-layer"), null);
});

test("a calendar opened from a select-like box is refused without clicking a cell", async () => {
  const h = load(`<div class="form-item"><label class="form-item__text">发布时间</label><div class="form-item__content">
    <div class="phoenix-select phoenix-select--editable"><ul class="phoenix-select__content"><li class="phoenix-select__inputWrapper"><input class="phoenix-select__input"></li></ul></div></div></div>`);
  const clicks = [];
  const root = h.doc.querySelector(".phoenix-select");
  root.addEventListener("click", () => {
    const layer = h.doc.createElement("div");
    layer.className = "common-unmodeled-layer";
    layer.innerHTML = `<div class="phoenix-date-picker"><div>2026年</div><div>10月</div>${Array.from({ length: 31 }, (_, i) => `<div class="cell">${i + 1}</div>`).join("")}<div class="cell">2023</div></div>`;
    layer.addEventListener("click", (event) => clicks.push(event.target.textContent));
    h.doc.body.append(layer);
  });
  const result = await h.api.operate(scanned(h.doc, "发布时间"), "2023");
  assert.equal(result.reason, "unsupported_control");
  assert.deepEqual(clicks, []);
});

test("Element UI: an input whose readonly flag flips while open keeps the same guard snapshot and reads its label", async () => {
  // 2026-10-21 智联真机：Element UI 下拉点开时输入框变成只读、收起后又可编辑。快照不能因此变化，
  // 否则写入前复查会当成用户改了字段，整次填写停下。
  const h = load(`<div class="el-form-item"><label>学历</label><div class="el-select"><div class="el-input"><input class="el-input__inner" placeholder="请选择您的学历"></div></div></div>`);
  const input = h.doc.querySelector("input");
  const target = scanned(h.doc, "学历");
  const controls = h.w.ResumeProCustomControls;
  const before = controls.snapshot(target);
  input.readOnly = true;
  assert.equal(controls.snapshot(target), before, "opening the dropdown is not a user edit");
  input.readOnly = false;
  input.value = "本科";
  assert.equal(JSON.stringify(controls.readSelection(target).texts), JSON.stringify(["本科"]), "the label shown in the editable input is the selection");
});

test("Element UI filterable select: opening it moves the label into the placeholder, and the guard snapshot stays the same", () => {
  // 2026-10-21 智联真机：已有「学士」的下拉一展开，输入框清空、变成可编辑，「学士」挪到占位提示里。
  const h = load(`<div class="el-form-item"><label>学位</label><div class="el-select"><div class="el-input"><input class="el-input__inner" readonly placeholder="请选择您的学位" value="学士"></div></div></div>`);
  const input = h.doc.querySelector("input");
  const target = scanned(h.doc, "学位");
  const controls = h.w.ResumeProCustomControls;
  const closed = controls.snapshot(target);
  input.readOnly = false; input.value = ""; input.placeholder = "学士";
  assert.equal(controls.snapshot(target), closed, "the open state shows the same selection");
  input.readOnly = true; input.value = "学士"; input.placeholder = "请选择您的学位";
  assert.equal(controls.snapshot(target), closed);
  // 没选过的下拉展开时占位提示不变：仍然是空的选择。
  input.value = ""; const empty = controls.snapshot(target);
  input.readOnly = false;
  assert.equal(controls.snapshot(target), empty);
});

test("Beisen radio-and-confirm picker: the radio icon is clicked, then the layer's single 确定 commits", async () => {
  // 2026-10-21 金发真机（民族、政治面貌）：选项前面是 SVG 单选圈，只有点圈才算勾上（「已选 1/1」），
  // 点文字不算；勾上后要点底部「确定」，组件里才显示所选文字。SVG 没有 click()。
  const h = load(`<div class="form-item"><label class="form-item__text">民族</label><div class="form-item__content">
    <div class="phoenix-select phoenix-select--editable"><ul class="phoenix-select__content"><li class="phoenix-select__selected"></li>
    <li class="phoenix-select__inputWrapper"><input class="phoenix-select__input"></li></ul></div></div></div>`);
  const root = h.doc.querySelector(".phoenix-select");
  const events = [];
  root.addEventListener("click", () => {
    let picked = "";
    const layer = h.doc.createElement("div");
    layer.className = "common-unmodeled-layer";
    layer.innerHTML = `<div class="phoenix-input"><input class="phoenix-input__input"></div><div class="list">${["汉族", "回族", "满族"].map((text) => `<div><div class="list-item-container"><span class="icon-container"><svg class="RadioUnchecked"><path d="M0 0"></path></svg></span><span class="item-text-label"><span><span>${text}</span></span></span></div></div>`).join("")}</div>
      <div class="selected">已选 0/1</div><div class="footer"><div class="phoenix-button"><div class="phoenix-button__content">取消</div></div><div class="phoenix-button"><div class="phoenix-button__content">确定</div></div></div>`;
    layer.querySelectorAll(".list-item-container").forEach((row) => {
      row.querySelector("svg").addEventListener("click", () => { picked = row.textContent.trim(); events.push(`radio:${picked}`); layer.querySelector(".selected").textContent = "已选 1/1"; });
      row.querySelector(".item-text-label").addEventListener("click", () => events.push("text"));
    });
    const [cancel, ok] = layer.querySelectorAll(".phoenix-button__content");
    cancel.addEventListener("click", () => { events.push("cancel"); layer.remove(); });
    ok.addEventListener("click", () => { events.push("ok"); if (picked) root.querySelector(".phoenix-select__selected").textContent = picked; layer.remove(); });
    h.doc.body.append(layer);
  });
  const target = scanned(h.doc, "民族");
  const result = await h.api.operate(target, "回族");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(events, ["radio:回族", "ok"]);
  assert.equal(h.api.check(target).ok, true);
});

test("a radio-and-confirm picker whose selected pane lists the choice with a remove link still gets its 确定", async () => {
  // 勾上后右侧「已选择」栏把所选再列一遍、带「删除」：和所选同在一栏，不是下一级选项。
  const h = load(`<div class="form-item"><label class="form-item__text">民族</label><div class="form-item__content">
    <div class="phoenix-select phoenix-select--editable"><ul class="phoenix-select__content"><li class="phoenix-select__selected"></li>
    <li class="phoenix-select__inputWrapper"><input class="phoenix-select__input"></li></ul></div></div></div>`);
  const root = h.doc.querySelector(".phoenix-select");
  const events = [];
  root.addEventListener("click", () => {
    let picked = "";
    const layer = h.doc.createElement("div");
    layer.className = "common-unmodeled-layer";
    layer.innerHTML = `<div class="list">${["汉族", "回族", "满族"].map((text) => `<div><div class="list-item-container"><span class="icon-container"><svg class="RadioUnchecked"><path d="M0 0"></path></svg></span><span class="item-text-label">${text}</span></div></div>`).join("")}</div>
      <div class="pane">暂未选择</div><div class="footer"><div class="phoenix-button">取消</div><div class="phoenix-button">确定</div></div>`;
    layer.querySelectorAll(".list-item-container").forEach((row) => {
      row.querySelector("svg").addEventListener("click", () => {
        picked = row.textContent.trim(); events.push(`radio:${picked}`);
        layer.querySelector(".pane").innerHTML = `<div class="pane-head">已选择</div><div class="pane-item"><span>${picked}</span><span class="pane-del">删除</span></div>`;
      });
    });
    const [cancel, ok] = layer.querySelectorAll(".phoenix-button");
    cancel.addEventListener("click", () => { events.push("cancel"); layer.remove(); });
    ok.addEventListener("click", () => { events.push("ok"); if (picked) root.querySelector(".phoenix-select__selected").textContent = picked; layer.remove(); });
    h.doc.body.append(layer);
  });
  const result = await h.api.operate(scanned(h.doc, "民族"), "回族");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(events, ["radio:回族", "ok"]);
});

// 文本框的写入流程替身：照真实流程写值、派发事件，核对时比较框里的字。
function textDeps(w) {
  return {
    normalizeText: (el, value) => String(value ?? ""),
    runTextLifecycle: async (el, value, sequential, guard, didWrite) => {
      if (!guard()) return false;
      didWrite(); el.value = value;
      el.dispatchEvent(new w.Event("input", { bubbles: true })); el.dispatchEvent(new w.Event("change", { bubbles: true }));
      return true;
    },
    waitTextCommit: async () => {},
    inspectText: (el, expected) => ({ ok: el.value === expected, reason: el.value === expected ? "" : "value_not_committed" }),
    replayFocusBlur: async () => {}, prefersSequential: () => false, dispatchTextInput: () => {}
  };
}

test("Element autocomplete (school name): with no matching suggestion the name is typed in like a text box", async () => {
  // 2026-10-21 智联真机：学校名称是 el-autocomplete，允许直接输入；建议里没有时原来报「没有发现选项」。
  const h = load(`<div class="el-form-item"><label>学校名称</label><div class="el-autocomplete" role="combobox" aria-haspopup="listbox" aria-owns="sugg">
    <div class="el-input"><input class="el-input__inner" role="textbox" aria-autocomplete="list" aria-controls="sugg" placeholder="请填写学校全称"></div></div></div>
    <div id="sugg" role="listbox" hidden></div>`);
  const api = h.w.ResumeProControls.create({ timeoutMs: 200, settleMs: 35, isVisible: (el) => !el.closest("[hidden]"), ...textDeps(h.w) });
  const result = await api.operate(scanned(h.doc, "学校名称"), "示例理工大学");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(h.doc.querySelector("input").value, "示例理工大学");
});

// Element UI 2.x el-autocomplete（#299 51job），按 element-ui 2.15 的行为写：聚焦或打字后防抖取建议，有建议才显示建议框；
// 点建议只把文字写进输入框（没有 aria-valuetext，也没有隐藏值），随后收起；失焦不关，点页面别处才关。
// commits：组件另外用 aria-valuetext 标出选中项。
// plus：Element Plus 2.8 的结构（2.8.8 真机）：建议框是外层 .el-popper 里装着列表，组件根用 aria-controls 指外层、aria-owns 指列表。
function elAutocomplete({ forEmpty = [], suggestions = forEmpty, commits = false, plus = false } = {}) {
  const refs = plus ? `aria-owns="sugg-list" aria-controls="sugg"` : `aria-owns="sugg"`;
  const box = plus ? `<div id="sugg" role="listbox" class="el-popper is-pure is-light el-autocomplete__popper" hidden><div class="el-autocomplete-suggestion" role="region">
      <div class="el-scrollbar"><div class="el-autocomplete-suggestion__wrap el-scrollbar__wrap"><ul id="sugg-list" role="listbox" class="el-scrollbar__view el-autocomplete-suggestion__list"></ul></div></div></div></div>`
    : `<div id="sugg" role="region" class="el-autocomplete-suggestion el-popper" hidden><ul class="el-autocomplete-suggestion__list"></ul></div>`;
  const h = load(`<div class="el-form-item"><label class="el-form-item__label">现居住城市</label><div class="el-form-item__content">
    <div class="el-autocomplete" role="combobox" aria-haspopup="listbox" aria-expanded="false" ${refs}>
      <div class="el-input"><input class="el-input__inner" type="text" autocomplete="off" role="textbox" aria-autocomplete="list" aria-controls="id"></div></div></div></div>
    ${box}`);
  const { doc } = h;
  const root = doc.querySelector(".el-autocomplete"), input = doc.querySelector("input"), popper = doc.getElementById("sugg");
  const state = { shown: [], activated: false, picks: [] };
  const render = () => {
    const visible = state.shown.length > 0 && state.activated;
    root.setAttribute("aria-expanded", String(visible));
    popper.hidden = !visible;
    const list = popper.querySelector("ul");
    list.innerHTML = "";
    for (const text of state.shown) {
      const item = doc.createElement("li"); item.setAttribute("role", "option"); item.textContent = text;
      item.addEventListener("click", () => {
        state.picks.push(text); input.value = text;
        if (commits) root.setAttribute("aria-valuetext", text);
        Promise.resolve().then(() => { state.shown = []; render(); });
      });
      list.append(item);
    }
  };
  let timer = null;
  const fetch = () => { clearTimeout(timer); timer = setTimeout(() => { state.shown = input.value ? suggestions.filter((text) => text.includes(input.value)) : forEmpty.slice(); render(); }, 20); };
  input.addEventListener("focus", () => { state.activated = true; fetch(); });
  input.addEventListener("input", fetch);
  let down = null;
  const inside = (node) => root.contains(node) || popper.contains(node);
  doc.addEventListener("mousedown", (event) => { down = event.target; }, true);
  doc.addEventListener("mouseup", (event) => { if (down && !inside(down) && !inside(event.target)) { state.activated = false; render(); } }, true);
  // Element UI 2 binds @keydown.native.tab="close"; Element Plus closes on Tab too.
  input.addEventListener("keydown", (event) => { if (event.key === "Tab") { state.activated = false; render(); } });
  const api = h.w.ResumeProControls.create({ timeoutMs: 200, settleMs: 35, isVisible: (el) => !el.closest("[hidden]"), ...textDeps(h.w) });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 80));
  return { ...h, api, input, popper, state, settle, target: scanned(doc, "现居住城市") };
}

test("Element autocomplete: a clicked suggestion that leaves the wanted text in the box is filled, and the suggestions are closed", async () => {
  // #299：点了建议，框里已是「广州市」，组件不标选中状态，原来报「选项选择未提交」。
  const h = elAutocomplete({ forEmpty: ["广州市", "广元市", "深圳市"] });
  const result = await h.api.operate(h.target, "广州市");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.state.picks, ["广州市"]);
  assert.equal(h.input.value, "广州市");
  await h.settle();
  assert.equal(h.popper.hidden, true, "the suggestion box is closed");
  assert.equal(h.api.check(h.target).ok, true);
});

test("Element autocomplete: a shorter suggestion is not picked; the full value is typed instead", async () => {
  // #299 复刻 S10：要填「广州市天河区」，建议只有「广州市」，原来选成了「广州市」。
  const h = elAutocomplete({ forEmpty: ["广州市", "广元市", "深圳市"] });
  const result = await h.api.operate(h.target, "广州市天河区");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.state.picks, []);
  assert.equal(h.input.value, "广州市天河区");
  await h.settle();
  assert.equal(h.popper.hidden, true);
});

test("Element autocomplete: closing the suggestions sends no mouse event to the page", async () => {
  const h = elAutocomplete({ forEmpty: ["广州市", "广元市", "深圳市"] });
  let bodyClicks = 0;
  const body = h.input.ownerDocument.body;
  for (const type of ["click", "mousedown", "mouseup"]) body.addEventListener(type, (event) => { if (event.target === body) bodyClicks += 1; });
  const result = await h.api.operate(h.target, "广州市天河区");
  assert.equal(result.ok, true, JSON.stringify(result));
  await h.settle();
  assert.equal(h.popper.hidden, true, "the suggestions are closed");
  assert.equal(bodyClicks, 0, "a page that saves on an outside press sees none");
});

test("Element autocomplete: a value the page refuses is not followed by a click on the page", async () => {
  const h = elAutocomplete({ forEmpty: ["广州市", "广元市", "深圳市"] });
  h.input.addEventListener("change", () => { h.input.value = ""; });
  let bodyClicks = 0;
  const body = h.input.ownerDocument.body;
  body.addEventListener("click", (event) => { if (event.target === body) bodyClicks += 1; });
  const result = await h.api.operate(h.target, "广州市天河区");
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.equal(bodyClicks, 0, "a failed fill does not click the page");
});

test("Element autocomplete: a value the page marks invalid once the suggestions close keeps its final read", async () => {
  // #301：和文本框一样，页面后来清掉提示的，结束前的复核算填上。
  const h = elAutocomplete({ forEmpty: ["广州市", "广元市", "深圳市"] });
  let invalid = false;
  h.input.addEventListener("keydown", (event) => { if (event.key === "Tab") invalid = true; });
  const api = h.w.ResumeProControls.create({ timeoutMs: 200, settleMs: 35, isVisible: (el) => !el.closest("[hidden]"), ...textDeps(h.w),
    inspectText: (el, expected) => el.value !== expected ? { ok: false, reason: "value_not_committed" }
      : invalid ? { ok: false, reason: "validation_not_cleared" } : { ok: true, reason: "" } });
  const result = await api.operate(h.target, "广州市天河区");
  assert.equal(result.reason, "validation_not_cleared", JSON.stringify(result));
  assert.equal(api.check(h.target)?.reason, "validation_not_cleared");
  invalid = false;
  assert.equal(api.check(h.target)?.ok, true);
});

test("Element autocomplete: suggestions that pop up after the typed value are closed too", async () => {
  // #299 复刻 S08b/S12：聚焦时没有建议，改为打字；打完字建议才弹出来，原来一直开着挡住后面的字段。
  const h = elAutocomplete({ forEmpty: [], suggestions: ["广州市", "广元市"] });
  const result = await h.api.operate(h.target, "广州市");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(h.input.value, "广州市");
  await h.settle();
  assert.equal(h.popper.hidden, true, "the late suggestions stay closed");
});

test("Element autocomplete: a suggestion that only contains the wanted text is not picked; the wanted text is typed", async () => {
  // #301：联想框只选同名的建议，包含要填的字的也不选（「北京大学」不能选成「北京大学医学部」）。
  const h = elAutocomplete({ forEmpty: ["广州市", "深圳市"], commits: true });
  const result = await h.api.operate(h.target, "广州");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.state.picks, []);
  assert.equal(h.input.value, "广州");
});

test("Element autocomplete: with a shorter and a longer suggestion neither is put in the box; the full value is typed", async () => {
  // 「广州市天河区体育西路」是另一个值，不点；和建议里没有时一样按文本框写。
  const h = elAutocomplete({ forEmpty: ["广州市", "广州市天河区体育西路"] });
  const result = await h.api.operate(h.target, "广州市天河区");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.state.picks, []);
  assert.equal(h.input.value, "广州市天河区");
});

test("Element Plus autocomplete: the box and the list inside it are one popup, so a suggestion shown on focus is picked", async () => {
  // 2026-10-29 Element Plus 2.8.8 真机：一聚焦就弹出建议时，建议框外层和里面的列表被当成两个弹层，报「无法确定控件弹层」。
  const h = elAutocomplete({ forEmpty: ["广州市", "广元市", "深圳市"], plus: true });
  const root = h.doc.querySelector(".el-autocomplete");
  let outside = 0;
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
    h.doc.addEventListener(type, (event) => { if (!root.contains(event.target) && !h.popper.contains(event.target)) outside += 1; }, true);
  }
  const result = await h.api.operate(h.target, "广州市");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.state.picks, ["广州市"]);
  assert.equal(h.input.value, "广州市");
  await h.settle();
  assert.equal(h.popper.hidden, true, "the suggestion box is closed");
  assert.equal(outside, 0, "nothing on the page outside the field is pressed");
});

test("Element Plus autocomplete: with no matching suggestion the value is typed in like a text box", async () => {
  const h = elAutocomplete({ forEmpty: ["广州市", "广元市", "深圳市"], plus: true });
  const result = await h.api.operate(h.target, "广州市天河区");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.state.picks, []);
  assert.equal(h.input.value, "广州市天河区");
  await h.settle();
  assert.equal(h.popper.hidden, true);
});

test("a searchable ARIA combobox that is not an autocomplete never gets free text", async () => {
  const h = load(`<div class="item"><label>学历</label><input role="combobox" aria-controls="opts" aria-autocomplete="list"></div><div id="opts" role="listbox" hidden></div>`);
  const api = h.w.ResumeProControls.create({ timeoutMs: 200, settleMs: 35, isVisible: (el) => !el.closest("[hidden]"), ...textDeps(h.w) });
  const result = await api.operate(scanned(h.doc, "学历"), "本科");
  assert.equal(result.ok, false);
  assert.equal(h.doc.querySelector("input").value, "");
});

function phoenixRadios() {
  // 2026-10-22 金发真机：性别是 div 拼的单选组，没有 input；点 div.phoenix-radio 选中，选中后带 --checked。
  const h = load(`<div class="form-item"><label class="form-item__text">性别</label><div class="form-item__control"><div class="phoenix-radio-group">
    ${["男", "女"].map((text) => `<div class="phoenix-radio-group__radioItem"><div class="phoenix-radio phoenix-radio--withLabel"><div class="phoenix-radio__wrapper">
      <div class="phoenix-radio__circle-wrapper"><div class="phoenix-radio__circle"></div><div class="phoenix-radio__dot"></div></div>
      <span class="phoenix-radio__radio-text">${text}</span></div></div></div>`).join("")}</div></div></div>
    <div class="form-item"><label class="form-item__text">姓名</label><div class="form-item__control"><input class="phoenix-input__input"></div></div>`);
  const clicks = [];
  h.doc.querySelectorAll(".phoenix-radio").forEach((radio) => radio.addEventListener("click", () => {
    clicks.push(radio.textContent.trim());
    h.doc.querySelectorAll(".phoenix-radio").forEach((other) => other.classList.toggle("phoenix-radio--checked", other === radio));
  }));
  return { ...h, clicks };
}

test("Beisen div radio group: scanned as one radio question whose options are the two divs", () => {
  const h = phoenixRadios();
  const controls = scanner.scanPage(h.doc, { isVisible: () => true }).controls;
  const radio = controls.find((control) => control.label === "性别");
  assert.equal(radio.kind, "radio");
  assert.equal(radio.custom, true);
  assert.deepEqual(radio.elements.map((el) => el.textContent.trim()), ["男", "女"]);
  assert.equal(controls.find((control) => control.controlKind === "text").label, "姓名", "the next question keeps its own title");
});

test("Beisen div radio group: the option is clicked and only its own --checked state counts", async () => {
  const h = phoenixRadios();
  const control = scanner.scanPage(h.doc, { isVisible: () => true }).controls.find((item) => item.label === "性别");
  const target = { kind: "radio", elements: control.elements, root: control.root, controlKind: "radio" };
  const result = await h.api.operate(target, "女");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.clicks, ["女"]);
  assert.equal(h.api.check(target).ok, true);
  assert.equal((await h.api.operate(target, "未知")).reason, "no_option_match");
});

test("Beisen div radio group: a component that ignores the click is not counted", async () => {
  const h = phoenixRadios();
  h.doc.querySelectorAll(".phoenix-radio").forEach((radio) => radio.replaceWith(radio.cloneNode(true)));
  const control = scanner.scanPage(h.doc, { isVisible: () => true }).controls.find((item) => item.label === "性别");
  const result = await h.api.operate({ kind: "radio", elements: control.elements, root: control.root, controlKind: "radio" }, "男");
  assert.equal(result.ok, false);
});

// #269 日历：北森 phoenix（选到日、带输入框；或只选到月）和 Element（只读框，按 年 → 月 → 日 逐级点）。
// 合成日历按 2026-10-22 真机看到的结构写，今天固定为 2026-10-22。
function calendarHost({ kind = "phoenix-day", typing = true, futureDisabled = false, disabledAttr = false, revertOnBlur = false } = {}) {
  const standalone = kind === "element" || revertOnBlur;
  const dateInput = kind === "element" ? "el-date-editor el-input" : "phoenix-date-picker";
  const inputClass = kind === "element" ? ' class="el-input__inner"' : "";
  const h = load(`<div class="form-item"><label class="form-item__text">日期</label><div class="form-item__control">
    ${standalone ? `<div class="${dateInput}"><input${inputClass} readonly placeholder="请选择日期"></div>`
      : `<div class="phoenix-select phoenix-select--editable"><ul class="phoenix-select__content"><li class="phoenix-select__selected"></li><li class="phoenix-select__inputWrapper"><input class="phoenix-select__input"></li></ul></div>`}
    </div></div>`);
  const { doc } = h;
  const input = doc.querySelector("input");
  let provisional = false;
  const commit = (text, typed = false) => {
    provisional = typed && revertOnBlur;
    if (standalone) input.value = text;
    else doc.querySelector(".phoenix-select__selected").textContent = text;
    layer?.remove(); layer = null;
  };
  let layer = null, year = 2026, month = 10, panel = kind === "phoenix-month" ? "month" : "date";
  const clicks = [];
  const render = () => {
    const dayCells = () => {
      const first = new Date(year, month - 1, 1).getDay() || 7, days = new Date(year, month, 0).getDate();
      const cells = [];
      for (let i = 1; i < first; i++) cells.push(`<td class="prev-month"><span>${28 + i}</span></td>`);
      for (let d = 1; d <= days; d++) {
        const future = futureDisabled && (year > 2026 || (year === 2026 && (month > 10 || (month === 10 && d > 22))));
        cells.push(disabledAttr ? `<td class="available" data-day="${d}" ${future ? "disabled" : ""}><span>${d}</span></td>`
          : `<td class="${future ? "disabled" : "available"}" data-day="${d}"><span>${d}</span></td>`);
      }
      return `<table><tbody><tr>${cells.join("")}</tr></tbody></table>`;
    };
    const head = kind === "element"
      ? `<button class="el-date-picker__prev-btn el-icon-d-arrow-left"></button><button class="el-date-picker__prev-btn el-icon-arrow-left"></button><span class="el-date-picker__header-label year">${year} 年</span><span class="el-date-picker__header-label month">${month} 月</span><button class="el-date-picker__next-btn el-icon-arrow-right"></button><button class="el-date-picker__next-btn el-icon-d-arrow-right"></button>`
      : `<a class="phoenix-calendar-prev-year-btn"></a><span class="phoenix-calendar-year-select">${year}${panel === "month" ? "" : "年"}</span>${panel === "date" ? `<span class="phoenix-calendar-month-select">${month}月</span>` : ""}<a class="phoenix-calendar-next-year-btn"></a>`;
    const body = panel === "date" ? dayCells()
      : panel === "month" ? `<table><tbody><tr>${Array.from({ length: 12 }, (_, i) => `<td data-month="${i + 1}"><a>${kind === "element" ? ["一", "二", "三", "四", "五", "六", "七", "八", "九", "十", "十一", "十二"][i] : i + 1}月</a></td>`).join("")}</tr></tbody></table>`
      : `<table><tbody><tr>${Array.from({ length: 10 }, (_, i) => `<td data-year="${2020 + i - (2020 - Math.floor(year / 10) * 10)}"><a>${Math.floor(year / 10) * 10 + i}</a></td>`).join("")}</tr></tbody></table>`;
    const input = kind === "phoenix-day" && typing ? `<input class="phoenix-calendar-input" value="${year}-${String(month).padStart(2, "0")}-01">` : "";
    layer.innerHTML = `<div class="${kind === "element" ? "el-picker-panel el-date-picker" : "phoenix-date-picker"}">${input}<div class="header">${head}</div>${body}</div>`;
  };
  const open = () => {
    if (layer) return;
    layer = doc.createElement("div"); layer.className = "common-unmodeled-layer";
    layer.addEventListener("click", (event) => {
      const el = event.target, cls = String(el.className || "");
      clicks.push(el.textContent.trim() || cls);
      if (/prev-btn el-icon-d-arrow|prev-year/.test(cls)) year -= panel === "year" ? 10 : 1;
      else if (/next-btn el-icon-d-arrow|next-year/.test(cls)) year += panel === "year" ? 10 : 1;
      else if (/prev-btn el-icon-arrow-left/.test(cls)) { month -= 1; if (!month) { month = 12; year -= 1; } }
      else if (/next-btn el-icon-arrow-right/.test(cls)) { month += 1; if (month > 12) { month = 1; year += 1; } }
      else if (/year/.test(cls) && /header-label|year-select/.test(cls)) panel = "year";
      else if (/month-select/.test(cls)) panel = "month";
      else if (el.closest("td[data-year]")) { year = Number(el.closest("td").dataset.year || el.textContent); panel = kind === "phoenix-month" || kind === "element" || kind === "phoenix-day" ? "month" : "date"; }
      else if (el.closest("td[data-month]")) { month = Number(el.closest("td").dataset.month); if (kind === "phoenix-month") return commit(`${year}-${String(month).padStart(2, "0")}`); panel = "date"; }
      else if (el.closest("td.available")) return commit(`${year}-${String(month).padStart(2, "0")}-${String(el.closest("td").dataset.day).padStart(2, "0")}`);
      else return;
      render();
    });
    layer.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      const value = layer.querySelector("input").value;
      if (/^\d{4}-\d{2}-\d{2}$/.test(value)) { clicks.push(`typed:${value}`); commit(value, true); }
    });
    doc.body.append(layer); render();
  };
  const trigger = standalone ? input : doc.querySelector(".phoenix-select");
  trigger.addEventListener(kind === "element" ? "focus" : "click", open);
  if (revertOnBlur) input.addEventListener("blur", () => { if (provisional) input.value = ""; });
  const control = scanner.scanPage(doc, { isVisible: () => true }).controls[0];
  const target = standalone
    ? { kind: "element", element: control.element, root: control.root, controlKind: "date", pickerType: control.pickerType, hints: {} }
    : { kind: "element", element: control.element, elements: control.elements, root: control.root, controlKind: control.controlKind, hints: {} };
  const shown = () => standalone ? input.value : doc.querySelector(".phoenix-select__selected").textContent;
  return { ...h, target, clicks, shown };
}

test("Beisen day calendar with its own date box: the date is typed and confirmed with Enter", async () => {
  const h = calendarHost({ kind: "phoenix-day" });
  const result = await h.api.operate(h.target, "2001-05-01");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(h.shown(), "2001-05-01");
  assert.deepEqual(h.clicks, ["typed:2001-05-01"]);
});

test("Beisen day calendar without a date box: year, month and day are clicked in turn", async () => {
  const h = calendarHost({ kind: "phoenix-day", typing: false });
  const result = await h.api.operate(h.target, "2019-07-15");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(h.shown(), "2019-07-15");
});

test("Beisen read-only date: when Enter only previews a value, retry on the actual date cell", async (t) => {
  const h = calendarHost({ revertOnBlur: true });
  t.after(() => h.w.close());
  const result = await h.api.operate(h.target, "2026-10-15");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.clicks, ["typed:2026-10-15", "15"]);
  assert.equal(h.shown(), "2026-10-15");
  assert.equal(h.api.check(h.target).ok, true);
});

test("Beisen month calendar: the year arrows reach the year, then the month is clicked", async () => {
  const h = calendarHost({ kind: "phoenix-month" });
  const result = await h.api.operate(h.target, "2023-07");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(h.shown(), "2023-07");
  assert.equal(result.observed.dayDefaulted, undefined);
});

test("Element date picker (read-only box): only year and month known, so the 1st is chosen and reported", async () => {
  const h = calendarHost({ kind: "element", futureDisabled: true });
  const result = await h.api.operate(h.target, "2023-07");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(h.shown(), "2023-07-01");
  assert.equal(result.observed.dayDefaulted, true);
});

test("a day the calendar does not allow (future) is not chosen", async () => {
  const h = calendarHost({ kind: "element", futureDisabled: true });
  const result = await h.api.operate(h.target, "2026-10-28");
  assert.equal(result.ok, false);
  assert.equal(h.shown(), "");
});

test("a Beisen date the page still marks invalid keeps its final check, so a later field can clear the error", async () => {
  // #301 开始 / 结束时间成对校验：选上的开始时间晚于页面上原有的结束时间，页面在这一项上标错，
  // 结束时间填完后才清掉。控件层留着这一项的核对，填完再看一次（content.js 结束前的复核）。
  const h = calendarHost({ kind: "phoenix-day" });
  const control = h.doc.querySelector(".form-item__control");
  new h.w.MutationObserver(() => {
    if (h.shown() && !control.querySelector(".form-item__error")) control.insertAdjacentHTML("beforeend", `<span class="form-item__error">开始时间必须早于结束时间</span>`);
  }).observe(h.doc.querySelector(".phoenix-select__selected"), { childList: true, characterData: true, subtree: true });
  const api = h.w.ResumeProControls.create({ timeoutMs: 200, settleMs: 35, isVisible: (el) => !el.closest("[hidden]"),
    inspectText: (el) => el.closest(".form-item").querySelector(".form-item__error") ? { ok: false, reason: "validation_not_cleared" } : { ok: true, reason: "" } });
  const result = await api.operate(h.target, "2019-09-01");
  assert.equal(result.reason, "validation_not_cleared", JSON.stringify(result));
  assert.equal(h.shown(), "2019-09-01");
  assert.equal(api.check(h.target)?.reason, "validation_not_cleared");
  control.querySelector(".form-item__error").remove();
  assert.equal(api.check(h.target)?.ok, true);
  h.doc.querySelector(".phoenix-select__selected").textContent = "";
  assert.equal(api.check(h.target)?.reason, "value_reverted");
});

test("a field container marked with an error class keeps its title", () => {
  // 2026-10-22 金发真机：校验后给整行加 first-error-field，原来连题目一起被当成错误提示跳过。
  const { doc } = load(`<div class="fields-col first-error-field"><div class="form-item"><label class="form-item__text">出生日期</label>
    <div class="phoenix-select"><ul class="phoenix-select__content"><li class="phoenix-select__inputWrapper"><input class="phoenix-select__input"></li></ul></div>
    <span class="form-item__error">必填</span></div></div>`);
  assert.deepEqual(scanner.scanPage(doc, { isVisible: () => true }).controls.map((control) => control.label), ["出生日期"]);
});

test("a read-only display box stacked on a date picker is not a separate field, so the title stays with the picker", () => {
  // 2026-10-22 智联真机「离职时间」：只读显示框和真正的日期框叠在同一位置，上面盖着遮罩。
  const { w, doc } = load(`<div class="el-form-item"><label class="el-form-item__label">离职时间</label><div class="el-form-item__content">
    <div class="apply-form-date-now"><div class="apply-form-date-now__inner"><div class="apply-form-date-now__mask"></div>
      <div class="el-input apply-form-date-now__ipt"><input class="el-input__inner overlay" readonly placeholder="请选择离职时间"></div></div>
      <div class="el-date-editor el-input"><input class="el-input__inner real" readonly placeholder="请选择离职时间"></div></div></div></div>`);
  const rect = { left: 28, top: 453, width: 308, height: 30, right: 336, bottom: 483, x: 28, y: 453 };
  w.HTMLElement.prototype.getBoundingClientRect = function () { return this.tagName === "INPUT" ? rect : { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 }; };
  const controls = scanner.scanPage(doc, { isVisible: () => true }).controls;
  assert.equal(controls.length, 1);
  assert.equal(controls[0].label, "离职时间");
  assert.equal(controls[0].controlKind, "date-picker");
  assert.ok(controls[0].element.classList.contains("real"));
});

test("Element: picking the month that the hidden day table already shows still moves on to the day", async () => {
  // 2026-10-22 智联真机：Element 的日/年/月三张表都在页面里，只切换显示。日历停在 2023 年 9 月、要填 2022-09：
  // 选完 2022 后隐藏的日期表已经换成 2022 年 9 月，再点「九月」只是切回日期表、整块文字不变。
  const h = load(`<div class="el-form-item"><label>入学时间</label><div class="el-date-editor el-input"><input class="el-input__inner" readonly></div></div>`);
  const { doc } = h;
  const input = doc.querySelector("input");
  let year = 2023, month = 9, view = "date", panel = null;
  const months = ["一", "二", "三", "四", "五", "六", "七", "八", "九", "十", "十一", "十二"];
  const draw = () => {
    const days = new Date(year, month, 0).getDate();
    panel.innerHTML = `<div class="el-date-picker__header"><span class="el-date-picker__header-label year">${view === "year" ? "2020 年 - 2029 年" : `${year} 年`}</span>
      <span class="el-date-picker__header-label month" ${view === "date" ? "" : "hidden"}>${month} 月</span></div>
      <table class="el-date-table" ${view === "date" ? "" : "hidden"}><tr>${Array.from({ length: days }, (_, i) => `<td class="available"><span>${i + 1}</span></td>`).join("")}</tr></table>
      <table class="el-year-table" ${view === "year" ? "" : "hidden"}><tr>${Array.from({ length: 10 }, (_, i) => `<td><a class="cell">${2020 + i}</a></td>`).join("")}</tr></table>
      <table class="el-month-table" ${view === "month" ? "" : "hidden"}><tr>${months.map((m) => `<td><a class="cell">${m}月</a></td>`).join("")}</tr></table>`;
  };
  input.addEventListener("focus", () => {
    if (panel) return;
    panel = doc.createElement("div"); panel.className = "el-picker-panel el-date-picker el-popper";
    panel.addEventListener("click", (event) => {
      const el = event.target;
      if (el.matches(".year")) view = "year";
      else if (el.closest(".el-year-table")) { year = Number(el.textContent); view = "month"; }
      else if (el.closest(".el-month-table")) { month = months.indexOf(el.textContent.replace("月", "")) + 1; view = "date"; }
      else if (el.closest(".el-date-table")) { input.value = `${year}-${String(month).padStart(2, "0")}-${String(el.textContent).padStart(2, "0")}`; panel.remove(); panel = null; return; }
      else return;
      // 只改显示：先把标题和日期表换成新年月，表都留在页面里。
      draw();
    });
    doc.body.append(panel); draw();
  });
  const control = scanner.scanPage(doc, { isVisible: () => true }).controls[0];
  const result = await h.api.operate({ kind: "element", element: control.element, root: control.root, controlKind: "date", pickerType: "element", hints: {} }, "2022-09");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(input.value, "2022-09-01");
});

test("same year, other month, and no month arrows: the month title opens the month table", async () => {
  // CodeRabbit（PR #329）：北森日历只有年份箭头，同年换月原来找不到「下一月」就失败。
  const h = calendarHost({ kind: "phoenix-day", typing: false });
  const result = await h.api.operate(h.target, "2026-03-05");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(h.shown(), "2026-03-05");
});

test("a day marked unavailable only by a disabled attribute is not clicked", async () => {
  const h = calendarHost({ kind: "element", futureDisabled: true, disabledAttr: true });
  const result = await h.api.operate(h.target, "2026-10-28");
  assert.equal(result.ok, false);
  assert.equal(h.shown(), "");
});

test("buttons and counters in a picker layer are not options: a value spelled like a button is not matched to it", async () => {
  const h = load(`<div class="form-item"><label class="form-item__text">结果</label><div class="phoenix-select"><ul class="phoenix-select__content"><li class="phoenix-select__inputWrapper"><input class="phoenix-select__input"></li></ul></div></div>`);
  const root = h.doc.querySelector(".phoenix-select");
  const events = [];
  root.addEventListener("click", () => {
    const layer = h.doc.createElement("div");
    layer.innerHTML = `<div class="list"><div><span class="item-text-label">待定</span></div><div><span class="item-text-label">通过</span></div></div>
      <div class="selected">已选 0/1</div><div class="phoenix-button"><div class="phoenix-button__content">确定</div></div>`;
    layer.addEventListener("click", (event) => events.push(event.target.textContent.trim()));
    h.doc.body.append(layer);
  });
  const result = await h.api.operate(scanned(h.doc, "结果"), "确定");
  assert.equal(result.ok, false);
  assert.ok(!events.includes("确定"), JSON.stringify(events));
});

test("a box seen as a dropdown that never opens anything is reported, not typed into and counted", async () => {
  // 审查 B5/A7（第二轮）：没弹出列表就按文本框打字，组件没选中、框里却留着字，会被当成填上（假成功）。现在如实报没填上。
  const h = load(`<div class="item"><label>备注</label><div class="form-select-wrap"><input class="plain"></div></div>`);
  const api = h.w.ResumeProControls.create({ timeoutMs: 150, settleMs: 35, isVisible: (el) => !el.closest("[hidden]"), ...textDeps(h.w) });
  const target = scanned(h.doc, "备注");
  assert.equal(target.controlKind, "custom-select");
  const result = await api.operate(target, "按时到岗");
  assert.equal(result.ok, false);
  assert.equal(h.doc.querySelector("input").value, "", "the trial text is put back");
});

// 北森 2022 版常量选择器（见 helpers/beisen-form.js），控件层按正式的等待时长；timing 可以把等待调短。
function constantSelector(label, options, timing = {}) {
  const h = load(selectItem("f1", label, 100));
  const select = wireSelect(h.doc, "f1", options);
  const api = h.w.ResumeProControls.create({ settleMs: 35, ...timing, isVisible: (el) => !el.closest("[hidden]") });
  return { ...h, ...select, api, target: scanned(h.doc, label) };
}

// 北森学校名称：两级字典（省 → 学校），只有学校能选。
const SCHOOLS = { 北京市: ["北京示例学院", "首都示例大学"], 湖北省: ["示例大学", "江汉示例学院"], 广东省: ["岭南示例大学"] };

test("Beisen school search answered by the server: 搜索结果0个 shown before the results arrive is waited out", async () => {
  // #301 kotei.zhiye.com：学校名称的搜索交给后台（防抖 400ms 后请求），结果回来之前左侧先显示「搜索结果0个」「这里什么都没有...」。
  // 原来把这两行当成选项，打字后约 80ms 就报没有匹配的选项。
  const h = constantSelector("学校名称", { tree: SCHOOLS, searchMs: 300 });
  const result = await h.api.operate(h.target, "示例大学");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.searches, ["示例大学"]);
  assert.deepEqual(h.events, ["radio:示例大学", "ok"]);
  assert.equal(h.shown(), "示例大学");
});

test("Beisen two-level search results with the parent name under each row: the row's radio is clicked, not the text", async () => {
  // 搜索结果每行名字后面多一行上级名称（item-text-fullname），条目只取到名字那层，单选圈在旁边。
  // 原来点了文字，北森叶子项点文字不响应，报选项选择未提交。
  const h = constantSelector("学校名称", { tree: SCHOOLS });
  const result = await h.api.operate(h.target, "示例大学");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.events, ["radio:示例大学", "ok"]);
  assert.equal(h.shown(), "示例大学");
});

test("a school the server does not have is still reported as no matching option once the wait is over", async () => {
  const h = constantSelector("学校名称", { tree: SCHOOLS, searchMs: 100 });
  const result = await h.api.operate(h.target, "不存在示例学院");
  assert.equal(result.ok, false);
  assert.equal(result.reason, "no_option_match", JSON.stringify(result));
  assert.deepEqual(h.events, []);
  assert.equal(h.shown(), "");
});

// 点开时把 html 挂到 body 下的下拉：记下点到的单选圈（radio:名字）或文字，点单选圈就选上；在外面按下就收起。
function rowsLayer(label, html) {
  const h = load(selectItem("f1", label, 100));
  const root = h.doc.querySelector(".phoenix-select");
  const shown = root.querySelector(".phoenix-select__selected");
  const clicks = [];
  root.addEventListener("click", () => {
    if (h.doc.querySelector(".rows-layer")) return;
    const layer = h.doc.createElement("div");
    layer.className = "rows-layer";
    layer.innerHTML = html;
    layer.addEventListener("click", (event) => {
      const name = event.target.getAttribute("data-name");
      clicks.push(name ? `radio:${name}` : event.target.textContent);
      if (name) shown.textContent = name;
    });
    const outside = (event) => { if (!layer.contains(event.target) && !root.contains(event.target)) { layer.remove(); h.doc.removeEventListener("mousedown", outside, true); } };
    h.doc.addEventListener("mousedown", outside, true);
    h.doc.body.append(layer);
  });
  return { ...h, clicks, shown: () => shown.textContent, target: scanned(h.doc, label) };
}

test("a radio beside the row is clicked only for the row's own name, never for the parent line or a neighbour", async () => {
  // 上级名称那一行正好是要填的值：这一行的单选圈是学校的，不点它，只点文字；选不上按没选上报，不写别的值。
  const school = (name, parent) => `<div class="row"><div class="cell"><span class="icon"><svg class="RadioUnchecked" data-name="${name}"></svg></span>`
    + `<span class="label">${name}</span><div class="fullname">${parent}</div></div></div>`;
  // 一行里的分类没有单选圈、旁边的条目有：分类不借旁边那一项的圈。
  const mixed = `<div class="row"><div class="cell"><span class="label">其他类别</span><svg class="arrow"></svg></div>`
    + `<div class="cell"><span class="icon"><svg class="RadioUnchecked" data-name="示例类别"></svg></span><span class="label">示例类别</span></div></div>`
    + `<div class="row"><div class="cell"><span class="label">第三类别</span></div></div>`;
  // 圈在条目后面、后面紧跟着另一个条目：圈是后面那一项的，前面没有圈的条目不借。
  const flat = `<div class="row"><span class="label">其他类别</span><svg class="RadioUnchecked" data-name="示例类别"></svg><span class="label">示例类别</span></div>`
    + `<div class="row"><span class="label">第三类别</span></div>`;
  for (const [html, wanted] of [[school("江汉示例学院", "湖北省") + school("北京示例学院", "北京市"), "湖北省"], [mixed, "其他类别"], [flat, "其他类别"]]) {
    const h = rowsLayer("学校名称", `<div class="list">${html}</div>`);
    const result = await h.api.operate(h.target, wanted);
    assert.equal(result.ok, false);
    assert.deepEqual(h.clicks, [wanted]);
    assert.equal(h.shown(), "");
  }
});

test("a Beisen dictionary still loading after the usual wait is waited for longer, without typing into its search box", async () => {
  // #301 kotei：字典超过约 4 秒才回来时，原来第一轮等到点就去搜索，搜索后再等一轮，报等待选项更新超时。
  // 弹层里还显示着加载图标时接着等，最多等到平常的 4 倍（正式 8 秒），加载中不去搜索。这里把等待调到 300ms。
  const h = constantSelector("民族", { choices: ETHNIC, loadMs: 700 }, { timeoutMs: 300 });
  const result = await h.api.operate(h.target, "回族");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.events, ["radio:回族", "ok"]);
  assert.deepEqual(h.searches, []);
});

// 弹层里一直留着一个不带字的加载图标（列表底部的懒加载标记），列表已经在了：不延长等待，照常从列表里选。
test("a list already shown next to a loading mark that never goes away is still picked from", async () => {
  const h = constantSelector("民族", { choices: ETHNIC, extra: `<div class="list-bottom-loading"></div>` }, { timeoutMs: 300 });
  const started = Date.now();
  const result = await h.api.operate(h.target, "回族");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.events, ["radio:回族", "ok"]);
  assert.ok(Date.now() - started < 1100, `waited ${Date.now() - started}ms`);
});

test("a Beisen dictionary that never finishes loading times out without typing into its search box", async () => {
  const h = constantSelector("民族", { choices: ETHNIC, loadMs: Infinity }, { timeoutMs: 300 });
  const started = Date.now();
  const result = await h.api.operate(h.target, "回族");
  assert.equal(result.ok, false);
  assert.equal(result.reason, "options_timeout", JSON.stringify(result));
  assert.deepEqual(h.searches, []);
  assert.ok(Date.now() - started >= 1100, `waited ${Date.now() - started}ms`);
});

test("options that load a moment after opening are waited for instead of jumping to the search box", async () => {
  // 2026-10-22 金发真机：页面刚打开时第一次点开「民族」，选项还在加载，原来立刻改去搜索框输入，等不到就失败。
  // 金发 /form 的公开代码：字典这时才从后台拉，左侧只有不带文字的加载图标，右侧「已选 0/1」「请在左侧选择内容」已经画出来。
  // 原来把已选栏当成了选项列表，搜索后一直盯着它等，报「等待选项更新超时」。
  const h = constantSelector("民族", { choices: ETHNIC, loadMs: 600 });
  const result = await h.api.operate(h.target, "回族");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.events, ["radio:回族", "ok"]);
  assert.deepEqual(h.searches, [], "the search box is not used while the list is still loading");
});

test("the words around a 勾选 + 确定 list are not read as its options", async () => {
  // 北森弹层里的「全部」面包屑、拆成几段的「已选 0/1」计数和「请在左侧选择内容」不是选项：
  // 字典是空的时报没有选项；和它们同名的真选项照常选上，不算歧义。
  // 字典点开后才加载时也一样。空列表要等满才算完，这里把等待调短。
  for (const loadMs of [0, 300]) {
    const empty = constantSelector("民族", { choices: [], loadMs });
    const api = empty.w.ResumeProControls.create({ timeoutMs: 800, settleMs: 35, isVisible: (el) => !el.closest("[hidden]") });
    const none = await api.operate(empty.target, "回族");
    assert.equal(none.ok, false);
    assert.equal(none.observed.hasOptions, false, `${loadMs}: ${JSON.stringify(none.observed)}`);
  }
  for (const [label, choices, wanted] of [["兄弟姐妹人数", ["0", "1", "2", "3"], "1"], ["适用范围", ["全部", "部分"], "全部"]]) {
    const h = constantSelector(label, { choices });
    const result = await h.api.operate(h.target, wanted);
    assert.equal(result.ok, true, `${wanted}: ${JSON.stringify(result)}`);
    assert.deepEqual(h.events, [`radio:${wanted}`, "ok"]);
  }
});

test("a list whose active option only carries a highlight class is still read option by option", async () => {
  // 只有 <mark> 才把一段文字拼成一项：键盘停着的那一项带 is-highlighted、select2-results__option--highlighted 类名时，
  // 列表照旧一项一项读，不读成「男女」一项。
  for (const [choices, wanted, active] of [[["男", "女"], "女", "is-highlighted"],
    [["汉族", "回族", "满族"], "回族", "select2-results__option--highlighted"]]) {
    const h = load(selectItem("f1", "选项", 100));
    const root = h.doc.querySelector(".phoenix-select");
    const clicks = [];
    root.addEventListener("click", () => {
      if (h.doc.querySelector(".my-dropdown")) return;
      const layer = h.doc.createElement("div");
      layer.className = "my-dropdown";
      layer.innerHTML = `<ul class="my-dropdown__list">${choices.map((text, index) => `<li class="my-dropdown__item${index ? "" : ` ${active}`}">${text}</li>`).join("")}</ul>`;
      layer.querySelectorAll("li").forEach((li) => li.addEventListener("click", () => {
        clicks.push(li.textContent); root.querySelector(".phoenix-select__selected").textContent = li.textContent; layer.remove();
      }));
      h.doc.body.append(layer);
    });
    const result = await h.api.operate(scanned(h.doc, "选项"), wanted);
    assert.equal(result.ok, true, `${active}: ${JSON.stringify(result)}`);
    assert.deepEqual(clicks, [wanted]);
  }
});

test("a dropdown already showing the wanted value is not opened again", async () => {
  // 2026-10-22 金发真机：民族已是「汉族」时再填「汉族」，「勾选 + 确定」式弹层右侧「已选」栏又列出一个「汉族」，
  // 原来点开后分不清两个同名选项，报「选项存在歧义」。显示的就是要填的值时不用点开。
  const h = beisen();
  h.root.querySelector(".phoenix-select__selected").textContent = "回族";
  const result = await h.api.operate(h.target, "回族");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.clicks, []);
  assert.equal(h.doc.querySelector(".common-unmodeled-layer"), null, "nothing was opened");
});

test("a covering element with words on it is never clicked; the box itself is clicked instead", async () => {
  // 审查 B6：盖在输入框上的若是写着「提交」之类的元素，不点它。
  const h = moka();
  const cover = h.doc.createElement("div"); cover.textContent = "提交";
  let coverClicks = 0; cover.addEventListener("click", () => coverClicks++);
  h.input.parentElement.append(cover);
  h.input.getBoundingClientRect = () => ({ left: 10, top: 10, width: 200, height: 30, right: 210, bottom: 40 });
  h.doc.elementFromPoint = () => cover;
  const result = await h.api.operate(h.target, "男");
  assert.equal(coverClicks, 0);
  assert.equal(result.ok, true, JSON.stringify(result));
});

test("a dropdown root that also holds the title and the placeholder reads as empty", () => {
  // 审查 B7：外层类名带 select 的整行被当成组件根，里面的题目「学历」和「请选择」不是已选值。
  const h = load(`<div class="form-select-row"><label class="row-label">学历</label><div class="row-placeholder">请选择</div><input class="row-input"></div>`);
  const input = h.doc.querySelector("input");
  const target = { kind: "element", element: input, root: h.doc.querySelector(".form-select-row"), controlKind: "custom-select" };
  assert.equal(h.w.ResumeProCustomControls.hasExistingValue(target), false);
  assert.equal(JSON.stringify(h.w.ResumeProCustomControls.readSelection(target).texts), "[]");
});

test("a list of 1-30 without a year/month title is a dropdown, not a calendar", async () => {
  // 审查 A10：「班级排名」这类数字下拉原来会被当成日历而报不支持。
  const h = moka({ choices: Array.from({ length: 30 }, (_, i) => String(i + 1)) });
  const result = await h.api.operate(h.target, "5");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.clicks, ["5"]);
});

test("a div radio group whose options are long sentences is still one question", () => {
  // 审查 A11：选项超过 20 字时原来整组都不认。
  const long = "是，我已经仔细阅读并同意以上全部条款、隐私说明与背景调查授权";
  assert.ok(long.length > 20 && long.length <= 40);
  const { doc } = load(`<div class="form-item"><label class="form-item__text">声明</label><div class="phoenix-radio-group">
    ${[long, "否，暂不同意"].map((text) => `<div class="phoenix-radio-group__radioItem"><div class="phoenix-radio"><span class="phoenix-radio__circle"></span><span class="phoenix-radio__radio-text">${text}</span></div></div>`).join("")}</div></div>`);
  const control = scanner.scanPage(doc, { isVisible: () => true }).controls.find((item) => item.label === "声明");
  assert.equal(control?.kind, "radio");
  assert.equal(control.elements.length, 2);
});

test("Element: typing into an open filterable select changes the guard snapshot, so the write-before check sees it", () => {
  // 审查 A8/B10：展开时打字原来被认为看不出来。实际已选值从「学士」变成打的字，快照不同，写入前复查会停下。
  const h = load(`<div class="el-form-item"><label>学位</label><div class="el-select"><div class="el-input"><input class="el-input__inner" readonly placeholder="请选择您的学位" value="学士"></div></div></div>`);
  const input = h.doc.querySelector("input");
  const target = scanned(h.doc, "学位");
  const controls = h.w.ResumeProCustomControls;
  const closed = controls.snapshot(target);
  input.readOnly = false; input.value = ""; input.placeholder = "学士";
  assert.equal(controls.snapshot(target), closed, "opening by the plugin is not an edit");
  input.value = "硕";
  assert.notEqual(controls.snapshot(target), closed, "the user's typing is an edit");
});

test("a neighbouring yes/no question whose style changes when the dropdown opens is never taken as its popup", async () => {
  // 审查 B11（第三轮）：点开下拉时，紧挨着的另一道「是/否」单选题因为校验样式变化被记下，原来可能被当成弹层、点到别的题。
  const h = load(`<div class="item"><label class="title">是否党员</label>
    <label class="sd-Select-container-9Qa select"><input class="sd-Input-input-7Kd"></label></div>
    <div class="item adjust"><label class="title">是否接受调剂</label><div class="phoenix-radio-group">
      <div class="phoenix-radio-group__radioItem"><div class="phoenix-radio yes"><span class="phoenix-radio__circle"></span><span>是</span></div></div>
      <div class="phoenix-radio-group__radioItem"><div class="phoenix-radio"><span class="phoenix-radio__circle"></span><span>否</span></div></div></div></div>`);
  const input = h.doc.querySelector(".sd-Input-input-7Kd");
  const neighbour = h.doc.querySelector(".adjust");
  let neighbourClicks = 0;
  neighbour.addEventListener("click", () => neighbourClicks++);
  input.addEventListener("click", () => {
    neighbour.classList.add("is-active");
    setTimeout(() => {
      const popup = h.doc.createElement("div");
      popup.className = "sd-Dropdown-dropdown-2Lm";
      popup.innerHTML = `<div class="opt">是</div><div class="opt">否</div>`;
      popup.querySelectorAll(".opt").forEach((opt) => opt.addEventListener("click", () => { input.value = opt.textContent; popup.remove(); }));
      h.doc.body.append(popup);
    }, 60);
  });
  const result = await h.api.operate(scanned(h.doc, "是否党员"), "是");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(input.value, "是");
  assert.equal(neighbourClicks, 0, "the neighbouring question is untouched");
});

test("a dropdown that shows its choice in its own select-named label keeps that label inside its root", () => {
  // #301 题目旁的 title / label 挡住组件根往上找；组件自己的「z-select__label」不算题目。
  const h = load(`<div class="item"><label class="title">民族</label>
    <div class="z-select"><div class="z-select__wrap"><input class="z-select__input" readonly></div><span class="z-select__label">汉族</span></div></div>`);
  const target = scanned(h.doc, "民族");
  assert.ok(target.root.classList.contains("z-select"), target.root.className);
  assert.equal(h.w.ResumeProCustomControls.hasExistingValue(target), true);
});

test("a chosen value that floats inside the dropdown root is still its shown value and keeps the overwrite check", () => {
  // #301 弹层画在组件根里时（Moka）不算已选值；别的组件浮在根里的已选文字照旧算，覆盖确认不丢。
  const h = load(`<div class="item"><label class="title">民族</label><div class="x-select" style="position: relative">
      <div class="x-select-value" style="position: absolute"><span>汉族</span><span>Han</span></div><input class="x-select-input"></div></div>
    <div class="item"><label class="title">籍贯</label><div class="y-select" style="position: relative">
      <label class="y-select-frame"><span class="y-select-shown" style="position: absolute"><span>广东</span><span>Guangdong</span></span><input class="y-select-input"></label></div></div>`);
  for (const label of ["民族", "籍贯"]) {
    const target = scanned(h.doc, label);
    const binding = scanner.scanPage(h.doc, { isVisible: () => true }).controls.find((item) => item.label === label);
    assert.equal(h.w.ResumeProCustomControls.hasExistingValue(target), true, label);
    assert.equal(JSON.stringify(h.w.ResumeProCustomControls.readSelection(target).texts).includes(label === "民族" ? "汉族" : "广东"), true, label);
    assert.equal(scanner.hasDisplayedValue(binding, { isVisible: () => true }), true, label);
  }
});

test("a chosen value floating beside the dropdown's own label frame is still its shown value", () => {
  // #301 根里只有 fixed 定位的一块算弹层（Moka）；absolute 浮在外框旁边的已选值照旧读，覆盖确认不丢。
  const h = load(`<div class="item"><div class="title">籍贯</div><div class="y-select" style="position: relative">
      <label class="y-select-frame"><input class="y-select-input" readonly></label><span class="y-select-shown" style="position: absolute; left: 0">广东</span></div></div>
    <div class="item"><div class="title">民族</div><div class="w-select" style="position: relative">
      <label class="w-select-frame"><input class="w-select-input" readonly></label><span class="w-select-shown" style="position: absolute; left: 0"><span>汉族</span><span>Han</span></span></div></div>`);
  for (const [label, shown] of [["籍贯", ["广东"]], ["民族", ["汉族", "Han"]]]) {
    const target = scanned(h.doc, label);
    const binding = scanner.scanPage(h.doc, { isVisible: () => true }).controls.find((item) => item.label === label);
    assert.equal(h.w.ResumeProCustomControls.hasExistingValue(target), true, label);
    assert.deepEqual(Array.from(h.w.ResumeProCustomControls.readSelection(target).texts), [shown.join(" ")]);
    assert.deepEqual(scanner.displayedStateForGuard(binding, { isVisible: () => true }), shown);
  }
});

test("a dropdown whose own value label follows its trigger keeps that label inside its root", () => {
  // #301 根往上找时只在排在输入框前面、有字的题目处停；排在后面的 value-label 是组件显示的已选值。
  const h = load(`<div class="item"><div class="form-label">城市</div><div class="city-select">
    <div class="city-select-trigger"><input readonly placeholder="请选择"></div><span class="value-label">北京</span></div></div>`);
  const target = scanned(h.doc, "城市");
  assert.ok(target.root.classList.contains("city-select"), target.root.className);
  assert.equal(h.w.ResumeProCustomControls.hasExistingValue(target), true);
});

test("a select-named label that is itself the dropdown root still gives its title", () => {
  // #301 跳过的只是组件根里面的外框（Moka）；label 自己就是组件根时，里面写的是题目。
  const h = load(`<div class="item"><label class="form-select">学历 <input readonly placeholder="请选择"></label></div>
    <div class="item"><label class="select-label-wrap"><span>政治面貌</span><div class="my-select"><input readonly placeholder="请选择"></div></label></div>`);
  for (const label of ["学历", "政治面貌"]) assert.equal(scanned(h.doc, label).controlKind, "custom-select", label);
});

// #301 飞书招聘（字节校招）的 Universe Design 下拉：输入框只有 role=combobox，没有 aria-controls、aria-expanded；
// 弹层 .ud__select__dropdown 挂在 body 下，条目 .ud__select__list__item 没有 role=option，放在虚拟列表里。
function universeSelect(choices = ["博士", "硕士", "本科", "大专"]) {
  const h = load(`<div class="ud-formily-item"><div class="ud-formily-item-label"><label>学历</label></div><div class="ud-formily-item-control">
    <div class="ud__select"><div class="ud__select__selector"><div class="ud__select__selector__content">
      <div class="ud__select__selector__placeholder"></div>
      <div class="ud__select__selector__search"><input class="ud__select__selector__search__input ud__native-input" role="combobox" autocomplete="off" type="search" readonly></div>
    </div></div></div></div></div>`);
  const { doc } = h;
  const root = doc.querySelector(".ud__select");
  const content = doc.querySelector(".ud__select__selector__content");
  const clicks = [];
  root.querySelector(".ud__select__selector").addEventListener("click", () => {
    if (doc.querySelector(".ud__select__dropdown")) return;
    const layer = doc.createElement("div");
    layer.className = "ud__select__dropdown";
    layer.innerHTML = `<div class="rc-virtual-list"><div class="rc-virtual-list-holder"><div>${choices.map((text) => `<div class="ud__select__list__item"><div class="ud__textOverflow">${text}</div></div>`).join("")}</div></div></div>`;
    layer.querySelectorAll(".ud__select__list__item").forEach((item) => item.addEventListener("click", () => {
      clicks.push(item.textContent);
      const shown = doc.createElement("div");
      shown.className = "ud__select__selector__selectItem";
      shown.textContent = item.textContent;
      content.prepend(shown);
      layer.remove();
    }));
    doc.body.append(layer);
  });
  return { ...h, root, clicks, target: scanned(doc, "学历") };
}

test("#301 Universe Design select: a combobox with no ARIA wiring takes the generic path and picks the option", async () => {
  const h = universeSelect();
  assert.equal(h.target.controlKind, "custom-select");
  assert.equal(h.w.ResumeProCustomControls.describe(h.target).library, "generic");
  const result = await h.api.operate(h.target, "硕士");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.clicks, ["硕士"]);
  assert.equal(h.api.check(h.target).ok, true);
});

// PR #539 审查（A10/B6）担心：没有接线的 role=combobox 一律改走通用路径，会让原来靠 role=option / listbox 的站点回退。
// 下面把能想到的几种弹层写法都试过：通用路径都选得上，所以不加「失败再按 ARIA 重试」的退路。以后遇到真站失败再按那个案例加。
function bareCombobox({ attrs = "", popup }) {
  const h = load(`<div class="item"><label for="c">城市</label><div class="box"><input id="c" role="combobox" ${attrs} readonly></div></div>`);
  const { doc } = h;
  const input = doc.getElementById("c");
  const clicks = [];
  const build = () => {
    const layer = doc.createElement("ul");
    layer.setAttribute("role", "listbox");
    layer.innerHTML = ["北京", "上海"].map((text) => `<li${popup.options ? ' role="option"' : ""}>${text}</li>`).join("");
    layer.querySelectorAll("li").forEach((li) => li.addEventListener("click", () => {
      clicks.push(li.textContent); input.value = li.textContent; if (popup.keep) layer.hidden = true; else layer.remove();
    }));
    return layer;
  };
  if (popup.keep) {
    const layer = build(); layer.hidden = true; doc.body.append(layer);
    input.addEventListener("click", () => { layer.hidden = false; });
  } else {
    input.addEventListener("click", () => (popup.inside ? doc.querySelector(".box") : doc.body).append(build()));
  }
  return { ...h, clicks, target: scanned(doc, "城市") };
}

for (const [name, config] of Object.entries({
  "a body-level listbox with role=option items": { popup: { options: true } },
  "a body-level listbox whose items carry no role": { popup: { options: false } },
  "a listbox that is rendered once and only shown on click": { popup: { options: true, keep: true } },
  "a listbox appended inside the combobox's own container": { popup: { options: true, inside: true } },
  "a combobox with only aria-autocomplete": { attrs: 'aria-autocomplete="list"', popup: { options: true } }
})) {
  test(`#539 an unwired combobox on the generic path still picks from ${name}`, async () => {
    const h = bareCombobox(config);
    assert.equal(h.w.ResumeProCustomControls.describe(h.target).library, "generic");
    const result = await h.api.operate(h.target, "上海");
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(h.clicks, ["上海"]);
  });
}

test("#301 a combobox with real ARIA wiring still takes the ARIA path", () => {
  const { w, doc } = load(`<div class="item"><label for="c">城市</label><div class="box"><input id="c" role="combobox" aria-expanded="false" aria-controls="list-c"></div></div>`);
  const control = scanner.scanPage(doc, { isVisible: () => true }).controls.find((item) => item.label === "城市");
  const target = { kind: "element", element: control.element, elements: control.elements, root: control.root, controlKind: control.controlKind, hints: {} };
  assert.equal(w.ResumeProCustomControls.describe(target).library, "aria");
});

test("enabled rows with hidden decorative radio/checked marks still commit by clicking the row", async () => {
  // 回归 2：行里藏着的装饰单选圈、选中勾（visibility:hidden / display:none / hidden）不是禁用，点击行文字正常提交。
  for (const [label, choices, value, markHtml, withConfirm] of [
    ["性别", ["男", "女"], "女", '<i class="radio" style="visibility:hidden"></i>', false],
    ["民族", ["汉族", "回族", "满族"], "回族", '<i class="checked" style="display:none"></i>', true],
    ["民族", ["汉族", "回族", "满族"], "回族", '<i class="checked" hidden></i>', true]
  ]) {
    const h = load(`<div class="item"><label class="title">${label}</label>
      <div class="plain-select"><input type="text" readonly placeholder="请选择"></div></div>`);
    const { doc } = h;
    const input = doc.querySelector("input");
    const clicks = [];
    input.addEventListener("click", () => {
      if (doc.querySelector(".dec-popup")) return;
      let picked = "";
      const popup = doc.createElement("div");
      popup.className = "dec-popup";
      popup.innerHTML = `<ul>${choices.map((name) => `<li class="opt">${markHtml}<span>${name}</span></li>`).join("")}</ul>`
        + (withConfirm ? '<div class="foot"><button type="button" class="ok">确定</button></div>' : "");
      popup.querySelectorAll("li.opt").forEach((li) => li.addEventListener("click", () => {
        const name = li.querySelector("span").textContent;
        clicks.push(name);
        if (withConfirm) {
          picked = name;
          popup.querySelectorAll("li.opt i").forEach((icon) => { icon.style.display = "none"; icon.hidden = true; });
          const icon = li.querySelector("i");
          icon.style.display = "inline"; icon.hidden = false;
        } else {
          input.value = name;
          popup.remove();
        }
      }));
      popup.querySelector(".ok")?.addEventListener("click", () => {
        clicks.push("ok");
        input.value = picked;
        popup.remove();
      });
      doc.body.append(popup);
    });
    const result = await h.api.operate(scanned(doc, label), value);
    assert.equal(result.ok, true, `${label}:${value} ${JSON.stringify(result)}`);
    assert.equal(input.value, value, `${label}:${value}`);
    assert.deepEqual(clicks, withConfirm ? [value, "ok"] : [value], `${label}:${value}`);
  }
});

test("native radio inside an explicitly disabled wrapper is still rejected without clicking", async () => {
  // 审查 A1：原生 radio 本身没设 disabled，但外层 label/包装带 disabled 类或 aria-disabled="true" 时，不能选。
  // 审查 A9：禁用写成单独的类名（class="custom-radio disabled"）时也算。
  for (const wrapper of ['<label class="custom-radio-disabled"><input type="radio" name="g"></label>', '<label aria-disabled="true"><input type="radio" name="g"></label>',
    '<label class="custom-radio disabled"><input type="radio" name="g"></label>', '<label class="disabled custom-radio"><input type="radio" name="g"></label>']) {
    const h = load(`<div class="item"><label class="title">性别</label>
      <div class="plain-select"><input type="text" readonly placeholder="请选择"></div></div>`);
    const { doc } = h;
    const input = doc.querySelector("input");
    const clicks = [];
    input.addEventListener("click", () => {
      if (doc.querySelector(".wrap-dis-popup")) return;
      const popup = doc.createElement("div");
      popup.className = "wrap-dis-popup";
      popup.style.position = "absolute";
      popup.innerHTML = `<ul><li class="opt" role="option"><label class="custom-radio"><input type="radio" name="g"></label><span>男</span></li>`
        + `<li class="opt" role="option">${wrapper}<span>女</span></li></ul>`;
      popup.addEventListener("click", (event) => {
        const li = event.target.closest("li.opt");
        if (li) clicks.push(li.querySelector("span").textContent);
      });
      doc.body.append(popup);
    });
    const result = await h.api.operate(scanned(doc, "性别"), "女");
    assert.equal(result.ok, false, wrapper);
    assert.equal(result.reason, "no_option_match", wrapper);
    assert.deepEqual(clicks, [], wrapper);
  }
});

test("#781 Universe Design select: pins root to .ud__select, finds .ud__select__dropdown inside root or body, and accepts a single .ud__select__list__item", async () => {
  for (const mount of ["body", "inside"]) {
    const h = load(`<div class="ud-formily-item"><div class="ud-formily-item-label"><label>学历</label></div><div class="ud-formily-item-control">
      <div class="ud__select"><div class="ud__select__selector"><div class="ud__select__selector__content">
        <div class="ud__select__selector__placeholder"></div>
        <div class="ud__select__selector__search"><input class="ud__select__selector__search__input ud__native-input" role="combobox" autocomplete="off" type="search" readonly></div>
      </div></div></div></div></div>`);
    const { doc } = h;
    const root = doc.querySelector(".ud__select");
    const selector = root.querySelector(".ud__select__selector");
    const content = root.querySelector(".ud__select__selector__content");
    const clicks = [];
    selector.addEventListener("click", () => {
      if (doc.querySelector(".ud__select__dropdown")) return;
      const layer = doc.createElement("div");
      layer.className = "ud__select__dropdown";
      layer.innerHTML = `<div class="rc-virtual-list"><div class="rc-virtual-list-holder"><div><div class="ud__select__list__item"><div class="ud__textOverflow">硕士</div></div></div></div></div>`;
      layer.querySelector(".ud__select__list__item").addEventListener("click", () => {
        clicks.push("硕士");
        const shown = doc.createElement("div");
        shown.className = "ud__select__selector__selectItem";
        shown.textContent = "硕士";
        content.prepend(shown);
        layer.remove();
      });
      (mount === "inside" ? root : doc.body).append(layer);
    });
    const target = scanned(doc, "学历");
    assert.equal(target.root, root, mount);
    // 即使调用方只传了内层 selector 作为 root，describe 仍归一到 .ud__select。
    assert.equal(h.w.ResumeProCustomControls.describe({ ...target, root: selector }).root, root, mount);
    const result = await h.api.operate(target, "硕士");
    assert.equal(result.ok, true, `${mount}: ${JSON.stringify(result)}`);
    assert.deepEqual(clicks, ["硕士"], mount);
    assert.equal(h.api.check(target).ok, true, mount);
  }
});

test("#781 Universe Design select: dropdown mounted inside .ud__select does not leak options into selectedTexts", () => {
  const h = load(`<div class="ud-formily-item"><div class="ud-formily-item-label"><label>学历</label></div><div class="ud-formily-item-control">
    <div class="ud__select"><div class="ud__select__selector"><div class="ud__select__selector__content">
      <div class="ud__select__selector__placeholder">请选择</div>
      <div class="ud__select__selector__search"><input class="ud__select__selector__search__input ud__native-input" role="combobox" readonly></div>
    </div></div><div class="ud__select__dropdown"><div class="ud__select__list__item"><div class="ud__textOverflow">本科</div></div></div></div></div></div>`);
  const target = scanned(h.doc, "学历");
  assert.equal(h.w.ResumeProCustomControls.hasExistingValue(target), false);
  assert.deepEqual(Array.from(h.w.ResumeProCustomControls.readSelection(target).texts), []);
});

test("#781 offscreen custom-select scrolls into view before clicking trigger", async () => {
  const h = universeSelect(["本科", "硕士"]);
  const input = h.root.querySelector("input");
  let scrolled = false;
  let scrollArgs = null;
  const offscreenRect = () => ({ left: 20, right: 220, top: 1400, bottom: 1440, width: 200, height: 40 });
  const onscreenRect = () => ({ left: 20, right: 220, top: 300, bottom: 340, width: 200, height: 40 });
  h.root.getBoundingClientRect = input.getBoundingClientRect = () => (scrolled ? onscreenRect() : offscreenRect());
  input.scrollIntoView = (opts) => { scrolled = true; scrollArgs = opts; };
  // 弹层紧贴滚动后的控件显示。
  const origAppend = h.doc.body.append.bind(h.doc.body);
  h.doc.body.append = (...nodes) => {
    for (const node of nodes) {
      if (node.classList?.contains("ud__select__dropdown")) {
        node.getBoundingClientRect = () => (scrolled ? { left: 20, right: 220, top: 344, bottom: 444, width: 200, height: 100 } : { left: 20, right: 220, top: 20, bottom: 120, width: 200, height: 100 });
      }
    }
    return origAppend(...nodes);
  };
  const result = await h.api.operate(h.target, "硕士");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(scrolled, true);
  assert.deepEqual(JSON.parse(JSON.stringify(scrollArgs)), { block: "center", inline: "nearest", behavior: "instant" });
  assert.deepEqual(h.clicks, ["硕士"]);
});

test("#781 Universe Design editable .ud__select > .ud__input: picks suggestion when dropdown opens, and falls back to free text when no dropdown renders", async () => {
  const build = ({ suggestions = null, revertOnBlur = false } = {}) => {
    const h = load(`<div class="ud-formily-item"><div class="ud-formily-item-label"><label>学校名称</label></div><div class="ud-formily-item-control">
      <div class="ud__select"><div><div class="ud__input ud__input--size-lg"><label class="ud__input-input-wrap">
        <div class="ud__input-input__placeholder__wrapper"><input class="ud__native-input" type="text"></div>
      </label></div></div></div></div></div>`);
    const { doc } = h;
    const api = h.w.ResumeProControls.create({
      timeoutMs: 200, settleMs: 35, isVisible: (el) => !el.closest("[hidden]"),
      ...textDeps(h.w),
      runTextLifecycle: async (el, value, sequential, guard, didWrite) => {
        if (!guard()) return false;
        didWrite(); el.value = value;
        el.dispatchEvent(new h.w.Event("input", { bubbles: true }));
        el.dispatchEvent(new h.w.Event("change", { bubbles: true }));
        el.dispatchEvent(new h.w.FocusEvent("blur"));
        return true;
      },
      inspectText: (el, expected, acceptedOnce) => ({
        ok: el.value === expected,
        reason: el.value === expected ? "" : (acceptedOnce ? "value_reverted" : "value_not_committed")
      })
    });
    const root = doc.querySelector(".ud__select");
    const input = root.querySelector("input");
    const picked = [];
    if (suggestions) {
      input.addEventListener("input", () => {
        setTimeout(() => {
          doc.querySelector(".ud__select__dropdown")?.remove();
          const matched = suggestions.filter((name) => input.value && name.includes(input.value));
          if (!matched.length) return;
          const layer = doc.createElement("div");
          layer.className = "ud__select__dropdown";
          layer.innerHTML = matched.map((name) => `<div class="ud__select__list__item"><div class="ud__textOverflow">${name}</div></div>`).join("");
          layer.querySelectorAll(".ud__select__list__item").forEach((item) => item.addEventListener("click", () => {
            picked.push(item.textContent);
            input.value = item.textContent;
            layer.remove();
          }));
          doc.body.append(layer);
        }, 10);
      });
    }
    if (revertOnBlur) {
      input.addEventListener("blur", () => { if (!picked.length) setTimeout(() => { input.value = ""; }, 0); });
    }
    return { ...h, api, root, input, picked, target: scanned(doc, "学校名称") };
  };

  // 有建议弹层（即使仅 1 条）时，点选建议项。
  const withSuggest = build({ suggestions: ["示例理工大学"] });
  assert.equal(withSuggest.target.root, withSuggest.root);
  assert.equal(withSuggest.w.ResumeProCustomControls.acceptsFreeText({ kind: "custom-select", el: withSuggest.input, entry: withSuggest.target }), true);
  const res1 = await withSuggest.api.operate(withSuggest.target, "示例理工大学");
  assert.equal(res1.ok, true, JSON.stringify(res1));
  assert.deepEqual(withSuggest.picked, ["示例理工大学"]);
  assert.equal(withSuggest.input.value, "示例理工大学");

  // 无建议弹层且页面接受自由输入时，退回文本框填写并核对通过。
  const free = build({ suggestions: null });
  const res2 = await free.api.operate(free.target, "海外示例学院");
  assert.equal(res2.ok, true, JSON.stringify(res2));
  assert.equal(free.input.value, "海外示例学院");

  // 无建议弹层且页面失焦清空时，如实报回滚不误判成功。
  const strict = build({ suggestions: null, revertOnBlur: true });
  const res3 = await strict.api.operate(strict.target, "海外示例学院");
  assert.equal(res3.ok, false);
  assert.ok(["value_reverted", "value_not_committed"].includes(res3.reason), JSON.stringify(res3));
});

test("#793 Universe Design select: preserves ASCII slash options like C/C++, N/A, Java/Go while keeping bilingual CJK/English matching", async () => {
  for (const [choices, wanted, expected] of [
    [["C/C++", "Java/Go", "N/A"], "C/C++", "C/C++"],
    [["C/C++", "Java/Go", "N/A"], "N/A", "N/A"],
    [["C/C++", "Java/Go", "N/A"], "Java/Go", "Java/Go"],
    [["博士 / Doctor", "硕士 / Master", "本科 / Bachelor"], "硕士", "硕士 / Master"]
  ]) {
    const h = universeSelect(choices);
    const result = await h.api.operate(h.target, wanted);
    assert.equal(result.ok, true, `${wanted}: ${JSON.stringify(result)}`);
    assert.deepEqual(h.clicks, [expected], wanted);
  }
});

test("#793 Universe Design select: normalizes udRoot when target.root is an ancestor wrapper, and accepts a sole fresh body dropdown outside 60px proximity", async () => {
  const h = universeSelect(["本科", "硕士"]);
  const wrapper = h.doc.querySelector(".ud-formily-item-control");
  const described = h.w.ResumeProCustomControls.describe({ ...h.target, root: wrapper });
  assert.equal(described.root, h.root, "ancestor wrapper normalizes to .ud__select");
  // 模拟多选传入外层包装时也能正确识别 multiple=true。
  h.root.querySelector(".ud__select__selector").classList.add("ud__select__selector-multiple");
  assert.equal(h.w.ResumeProCustomControls.describe({ ...h.target, root: wrapper }).multiple, true);
  h.root.querySelector(".ud__select__selector").classList.remove("ud__select__selector-multiple");

  // 唯一的新挂到 body 的非陈旧 .ud__select__dropdown 即使因 portal/fixed 坐标偏离超过 60px 也能被认出。
  h.root.getBoundingClientRect = () => ({ left: 20, right: 220, top: 100, bottom: 140, width: 200, height: 40 });
  const origAppend = h.doc.body.append.bind(h.doc.body);
  h.doc.body.append = (...nodes) => {
    for (const node of nodes) {
      if (node.classList?.contains("ud__select__dropdown")) {
        node.getBoundingClientRect = () => ({ left: 20, right: 220, top: 450, bottom: 550, width: 200, height: 100 });
      }
    }
    return origAppend(...nodes);
  };
  const result = await h.api.operate({ ...h.target, root: wrapper }, "硕士");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.clicks, ["硕士"]);
});

test("#793 Universe Design single select: consecutive multi-query search replaces previous query without concatenating", async () => {
  const h = load(`<div class="ud-formily-item"><div class="ud-formily-item-label"><label>国籍</label></div><div class="ud-formily-item-control">
    <div class="ud__select"><div class="ud__select__selector"><div class="ud__select__selector__content">
      <div class="ud__select__selector__search"><input class="ud__select__selector__search__input ud__native-input" role="combobox" autocomplete="off" type="search"></div>
    </div></div></div></div></div>`);
  const { doc } = h;
  const root = doc.querySelector(".ud__select");
  const content = root.querySelector(".ud__select__selector__content");
  const input = root.querySelector("input");
  const queries = [];
  const clicks = [];
  let dropdown = null;
  const render = (list) => {
    const holder = dropdown.querySelector(".list");
    holder.innerHTML = "";
    for (const text of list) {
      const item = doc.createElement("div");
      item.className = "ud__select__list__item";
      item.innerHTML = `<div class="ud__textOverflow">${text}</div>`;
      item.addEventListener("click", () => {
        clicks.push(text);
        const shown = doc.createElement("div");
        shown.className = "ud__select__selector__selectItem";
        shown.textContent = text;
        content.prepend(shown);
        input.value = "";
        dropdown.remove();
        dropdown = null;
      });
      holder.append(item);
    }
  };
  root.querySelector(".ud__select__selector").addEventListener("click", () => {
    if (dropdown) return;
    dropdown = doc.createElement("div");
    dropdown.className = "ud__select__dropdown";
    dropdown.innerHTML = '<div class="list"></div>';
    doc.body.append(dropdown);
    render(["United States", "Japan"]);
  });
  input.addEventListener("input", () => {
    const q = input.value;
    queries.push(q);
    setTimeout(() => {
      if (!dropdown) return;
      render(["Mainland China", "United States", "Japan"].filter((text) => q && text.toLowerCase().includes(q.toLowerCase())));
    }, 10);
  });
  const control = scanner.scanPage(doc, { isVisible: () => true }).controls.find((item) => item.label === "国籍");
  const target = { kind: "element", element: control.element, elements: control.elements, root: control.root, controlKind: control.controlKind, binding: { ...control, mainlandChina: true }, hints: {} };
  const result = await h.api.operate(target, "中国");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(queries, ["中国", "China"]);
  assert.deepEqual(clicks, ["Mainland China"]);
});

test("generic calendar popup reports opened=calendar and relative_date for relative arrival values, keeping unsupported_control elsewhere", async () => {
  const calendarPage = (section, label) => {
    const h = load(`<section class="form-section"><h3>${section}</h3><div class="item"><label class="title">备注</label><input type="text"></div>`
      + `<div class="item"><label class="title">${label}</label><div class="plain-select"><input type="text" readonly placeholder="请选择日期"></div></div></section>`);
    const { doc } = h;
    const target = scanned(doc, label);
    assert.equal(target.binding.section, section);
    const input = target.element;
    input.addEventListener("click", () => {
      if (doc.querySelector(".custom-calendar-popup")) return;
      const popup = doc.createElement("div");
      popup.className = "custom-calendar-popup";
      popup.innerHTML = `<div class="calendar-header"><span>2026年</span><span>7月</span></div>`
        + `<div class="calendar-grid">${Array.from({ length: 31 }, (_, i) => `<div class="cell">${i + 1}</div>`).join("")}</div>`;
      doc.body.append(popup);
    });
    input.addEventListener("keydown", (event) => {
      if (event.key === "Escape") doc.querySelector(".custom-calendar-popup")?.remove();
    });
    return { ...h, target };
  };

  const arrival = calendarPage("基本信息", "可以实习入职时间");
  const arrivalResult = await arrival.api.operate(arrival.target, "随时");
  assert.equal(arrivalResult.ok, false);
  assert.equal(arrivalResult.reason, "relative_date");
  assert.equal(arrivalResult.observed.popupRole, "calendar");
  assert.equal(arrival.doc.querySelector(".custom-calendar-popup"), null, "calendar popup is dismissed after failure");

  const arrivalWeek = calendarPage("求职意向", "最早到岗时间");
  const weekResult = await arrivalWeek.api.operate(arrivalWeek.target, "一周内");
  assert.equal(weekResult.ok, false);
  assert.equal(weekResult.reason, "relative_date");
  assert.equal(weekResult.observed.popupRole, "calendar");

  // 工作经历的入职时间和无关日期字段仍报 unsupported_control，同时如实记录 opened=calendar。
  const workStart = calendarPage("工作经历", "入职时间");
  const workResult = await workStart.api.operate(workStart.target, "随时");
  assert.equal(workResult.ok, false);
  assert.equal(workResult.reason, "unsupported_control");
  assert.equal(workResult.observed.popupRole, "calendar");

  const birth = calendarPage("基本信息", "出生日期");
  const birthResult = await birth.api.operate(birth.target, "随时");
  assert.equal(birthResult.ok, false);
  assert.equal(birthResult.reason, "unsupported_control");
  assert.equal(birthResult.observed.popupRole, "calendar");

  // 真正的选项列表下拉提供「随时」「一周内」选项时照常选中。
  const h = load(`<section><h3>求职意向</h3><div class="item"><label class="title">可到岗时间</label>
    <div class="plain-select"><input type="text" readonly placeholder="请选择"></div></div></section>`);
  const input = h.doc.querySelector("input");
  input.addEventListener("click", () => {
    if (h.doc.querySelector(".arrival-list")) return;
    const popup = h.doc.createElement("div");
    popup.className = "arrival-list";
    popup.innerHTML = `<ul>${["随时", "一周内", "一个月内"].map((text) => `<li class="opt"><span>${text}</span></li>`).join("")}</ul>`;
    popup.querySelectorAll("li.opt").forEach((li) => li.addEventListener("click", () => {
      input.value = li.textContent.trim();
      popup.remove();
    }));
    h.doc.body.append(popup);
  });
  const listResult = await h.api.operate(scanned(h.doc, "可到岗时间"), "一周内");
  assert.equal(listResult.ok, true);
  assert.equal(input.value, "一周内");

  // #791 审查：通用标签「日期」+ DOM name="available_date" 以及未嵌套 binding 的 operate() 调用也能识别为 relative_date。
  const byName = load(`<section class="form-section"><h3>基本信息</h3><div class="item"><label class="title">备注</label><input type="text"></div>`
    + `<div class="item"><label class="title">日期</label><div class="plain-select"><input type="text" name="available_date" readonly placeholder="请选择"></div></div></section>`);
  const byNameTarget = scanned(byName.doc, "日期");
  byNameTarget.element.addEventListener("click", () => {
    if (byName.doc.querySelector(".custom-calendar-popup")) return;
    const popup = byName.doc.createElement("div");
    popup.className = "custom-calendar-popup";
    popup.innerHTML = `<div class="calendar-header"><span>2026年</span><span>7月</span></div>`
      + `<div class="calendar-grid">${Array.from({ length: 31 }, (_, i) => `<div class="cell">${i + 1}</div>`).join("")}</div>`;
    byName.doc.body.append(popup);
  });
  byNameTarget.element.addEventListener("keydown", (event) => {
    if (event.key === "Escape") byName.doc.querySelector(".custom-calendar-popup")?.remove();
  });
  const byNameResult = await byName.api.operate(byNameTarget, "随时");
  assert.equal(byNameResult.ok, false);
  assert.equal(byNameResult.reason, "relative_date");
  assert.equal(byNameResult.observed.popupRole, "calendar");

  // 不带嵌套 binding 的直接调用（从 entry 与元素 DOM 属性合并线索）
  const directEntry = { kind: "element", element: byNameTarget.element, elements: [byNameTarget.element], root: byNameTarget.root, controlKind: "custom-select", label: "日期", hints: {} };
  const directResult = await byName.api.operate(directEntry, "两周内");
  assert.equal(directResult.ok, false);
  assert.equal(directResult.reason, "relative_date");
  assert.equal(directResult.observed.popupRole, "calendar");
});

test("#793 polish: clipped 1px input falls back to visible root rect for offscreen scroll, ARIA-wired UD multiple sets multiple=true, and 2 distant UD popups return ambiguous_popup", async () => {
  // B4: 1px 隐藏输入在视口 (0,0) 时，优先按可见根容器的屏外位置滚动。
  const h1 = universeSelect(["本科", "硕士"]);
  const input1 = h1.root.querySelector("input");
  let rootScrolled = false;
  let inputScrolled = false;
  input1.getBoundingClientRect = () => ({ left: 0, right: 1, top: 0, bottom: 1, width: 1, height: 1 });
  h1.root.getBoundingClientRect = () => (rootScrolled
    ? { left: 20, right: 220, top: 300, bottom: 340, width: 200, height: 40 }
    : { left: 20, right: 220, top: 1500, bottom: 1540, width: 200, height: 40 });
  input1.scrollIntoView = () => { inputScrolled = true; };
  h1.root.scrollIntoView = () => { rootScrolled = true; };
  const res1 = await h1.api.operate(h1.target, "硕士");
  assert.equal(res1.ok, true, JSON.stringify(res1));
  assert.equal(rootScrolled, true);
  assert.equal(inputScrolled, false);

  // B5: 带 ARIA 接线的 .ud__select__selector-multiple 同样识别为 multiple=true。
  const h2 = load(`<div class="ud-formily-item"><div class="ud-formily-item-label"><label>期望城市</label></div><div class="ud-formily-item-control">
    <div class="ud__select"><div class="ud__select__selector ud__select__selector-multiple">
      <input class="ud__select__selector__search__input ud__native-input" role="combobox" aria-haspopup="listbox" aria-expanded="false" type="search">
    </div></div></div></div>`);
  const t2 = scanned(h2.doc, "期望城市");
  const desc2 = h2.w.ResumeProCustomControls.describe(t2);
  assert.equal(desc2.library, "aria");
  assert.equal(desc2.multiple, true);

  // A7: 同时冒出 2 个偏离 60px 的新 body 级 .ud__select__dropdown 时直接报 ambiguous_popup 而非超时。
  const h3 = load(`<div class="ud-formily-item"><div class="ud-formily-item-label"><label>学历</label></div><div class="ud-formily-item-control">
    <div class="ud__select"><div class="ud__select__selector"><div class="ud__select__selector__content">
      <div class="ud__select__selector__search"><input class="ud__select__selector__search__input ud__native-input" role="combobox" type="search" readonly></div>
    </div></div></div></div></div>`);
  const root3 = h3.doc.querySelector(".ud__select");
  root3.getBoundingClientRect = () => ({ left: 20, right: 220, top: 100, bottom: 140, width: 200, height: 40 });
  root3.querySelector(".ud__select__selector").addEventListener("click", () => {
    for (const top of [450, 620]) {
      const dd = h3.doc.createElement("div");
      dd.className = "ud__select__dropdown";
      dd.innerHTML = '<div class="ud__select__list__item"><div class="ud__textOverflow">硕士</div></div>';
      dd.getBoundingClientRect = () => ({ left: 20, right: 220, top, bottom: top + 100, width: 200, height: 100 });
      h3.doc.body.append(dd);
    }
  });
  const res3 = await h3.api.operate(scanned(h3.doc, "学历"), "硕士");
  assert.equal(res3.ok, false);
  assert.equal(res3.reason, "ambiguous_popup");
});

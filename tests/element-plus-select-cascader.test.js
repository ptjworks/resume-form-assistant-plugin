const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { JSDOM } = require("jsdom");

function load(t, html) {
  const { window: w } = new JSDOM(`<form>${html}</form>`, { runScripts: "outside-only" });
  t.after(() => w.close());
  for (const file of ["ai-helpers.js", "region-data.js", "boss-campus.js", "custom-controls.js", "control-adapters.js"]) {
    w.eval(fs.readFileSync(`extension/${file}`, "utf8"));
  }
  const api = w.ResumeProControls.create({
    timeoutMs: 200, settleMs: 35, isVisible: el => !el.closest("[hidden]"),
    normalizeText: (el, value) => String(value),
    runTextLifecycle: async (el, value, sequential, guard, didWrite) => {
      if (!guard()) return false;
      didWrite();
      el.value = value;
      el.dispatchEvent(new w.Event("input", { bubbles: true }));
      el.blur();
      return true;
    },
    waitTextCommit: async () => {},
    inspectText: (el, expected) => ({ ok: el.value === expected })
  });
  const input = w.document.querySelector("input");
  const target = { kind: "element", element: input, root: input, controlKind: "custom-select" };
  return { w, api, input, target };
}

// Element Plus 2.3/2.4 在根上记下鼠标移入，点里面的 el-input 才能展开。
function select(t, multiple) {
  const h = load(t, `<div class="el-select">${multiple ? '<div class="el-select__tags"></div>' : ""}
    <div class="el-input"><div class="el-input__wrapper"><input readonly role="combobox" aria-controls="choices"></div></div>
    </div><div id="choices" class="el-select__popper" hidden>
    <ul class="el-select-dropdown${multiple ? " is-multiple" : ""}"><li class="el-select-dropdown__item">英语</li></ul></div>`);
  const root = h.input.closest(".el-select");
  h.target.root = root;
  const popup = h.w.document.getElementById("choices");
  const events = [];
  for (const type of ["mouseenter", "mouseover", "click"]) {
    root.addEventListener(type, event => events.push([event.target.className, type, event.bubbles]), true);
  }
  const expand = open => {
    popup.hidden = !open;
    h.input.setAttribute("aria-expanded", String(open));
  };
  let entered = false;
  root.onmouseenter = () => { entered = true; };
  root.onclick = () => { if (entered) expand(popup.hidden); };
  h.input.onkeydown = event => { if (event.key === "Escape") expand(false); };
  popup.querySelector("li").onclick = () => {
    if (multiple) root.querySelector(".el-select__tags").innerHTML = '<span class="el-tag">英语</span>';
    else { h.input.value = "英语"; expand(false); }
  };
  return { ...h, events, expand, popup };
}

for (const multiple of [false, true]) {
  const kind = multiple ? "multiple" : "single";
  test(`Element Plus 2.3 ${kind} select enters the root and trigger before clicking`, async (t) => {
    const h = select(t, multiple);
    const result = await h.api.operate(h.target, "英语");
    assert.equal(result.ok, true, result.reason);
    assert.deepEqual(h.events, [
      ["el-select", "mouseenter", false], ["el-select", "mouseover", true],
      ["el-input", "mouseenter", false], ["el-input", "mouseover", true], ["el-input", "click", true]
    ]);
    assert.equal(h.popup.hidden, true);
    assert.equal(h.api.check(h.target).ok, true);
  });

  test(`Element Plus ${kind} select already open on focus is neither hovered nor clicked`, async (t) => {
    const h = select(t, multiple);
    h.input.onfocus = () => {
      h.expand(true);
      if (multiple) h.input.removeAttribute("aria-expanded");
    };
    const result = await h.api.operate(h.target, "英语");
    assert.equal(result.ok, true, result.reason);
    assert.deepEqual(h.events, []);
  });

  test(`Element Plus ${kind} select opened by hover is not clicked shut`, async (t) => {
    const h = select(t, multiple);
    h.target.root.addEventListener("mouseenter", () => h.expand(true));
    const result = await h.api.operate(h.target, "英语");
    assert.equal(result.ok, true, result.reason);
    assert.equal(h.events.some(([, type]) => type === "click"), false);
  });

  test(`Element Plus ${kind} select ignores a dropdown appearing inside a previous popup`, async (t) => {
    const h = select(t, multiple);
    h.input.removeAttribute("aria-controls");
    const old = h.w.document.createElement("div");
    old.className = "el-popper";
    h.w.document.body.append(old);
    h.input.onfocus = () => { old.innerHTML = '<div class="el-select__popper"></div>'; };
    const result = await h.api.operate(h.target, "英语");
    assert.equal(result.ok, true, result.reason);
    assert.equal(h.events.at(-1)[1], "click");
  });
}

test("Element select still clicks the trigger when MouseEvent is unavailable", async (t) => {
  const h = select(t, false);
  h.w.MouseEvent = undefined;
  h.target.root.onclick = () => h.expand(true);
  const result = await h.api.operate(h.target, "英语");
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(h.events, [["el-input", "click", true]]);
});

test("Element Plus select using its root as the trigger gets one pair of mouse events", async (t) => {
  const h = select(t, false);
  h.target.root.querySelector(".el-input").classList.remove("el-input");
  const result = await h.api.operate(h.target, "英语");
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(h.events, [
    ["el-select", "mouseenter", false], ["el-select", "mouseover", true], ["el-select", "click", true]
  ]);
});

test("an ARIA combobox opens without Element select mouse events", async (t) => {
  const h = load(t, `<input readonly role="combobox" aria-controls="choices">
    <ul id="choices" role="listbox" hidden><li role="option">英语</li></ul>`);
  const popup = h.w.document.getElementById("choices");
  const events = [];
  for (const type of ["mouseenter", "mouseover", "click"]) h.input.addEventListener(type, () => events.push(type));
  h.input.onclick = () => { popup.hidden = false; };
  popup.firstElementChild.onclick = () => { h.input.value = "英语"; popup.hidden = true; };
  const result = await h.api.operate(h.target, "英语");
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(events, ["click"]);
});

test("cancellation during mouseenter stops further events and the click", async (t) => {
  const h = select(t, false);
  const result = await h.api.operate(h.target, "英语", { isCurrent: () => !h.events.length });
  assert.equal(result.reason, "cancelled");
  assert.deepEqual(h.events, [["el-select", "mouseenter", false]]);
});

const autocomplete = `<div class="el-autocomplete"><div class="el-input"><div class="el-input__wrapper">
  <input class="el-input__inner" role="combobox" aria-label="学校名称" aria-autocomplete="list" aria-controls="schools">
  </div></div></div>`;

test("Element Plus autocomplete falls back to text through three wrappers when no suggestions appear", async (t) => {
  const h = load(t, autocomplete);
  const result = await h.api.operate(h.target, "示例大学");
  assert.equal(result.ok, true, result.reason);
  assert.equal(h.input.value, "示例大学");
  assert.equal(h.api.check(h.target).ok, true);
});

test("a companion hidden input does not disable autocomplete text fallback", async (t) => {
  const h = load(t, autocomplete);
  h.input.closest(".el-autocomplete").insertAdjacentHTML("beforeend", '<input type="hidden">');
  const result = await h.api.operate(h.target, "示例大学");
  assert.equal(result.ok, true, result.reason);
  assert.equal(h.input.value, "示例大学");
  assert.equal(h.api.check(h.target).ok, true);
});

test("a shared autocomplete ancestor cannot enable free text for separate inputs", (t) => {
  const h = load(t, autocomplete);
  h.input.closest(".el-autocomplete").append(h.w.document.createElement("input"));
  const ctx = { el: h.input, entry: h.target, kind: h.target.controlKind };
  assert.equal(h.w.ResumeProCustomControls.acceptsFreeText(ctx), false);
});

function cascader(t, strict) {
  const radio = '<label class="el-radio"><span class="el-radio__input"><input type="radio" class="el-radio__original"></span></label>';
  const column = (name, branch) => `<ul class="el-cascader-menu"${branch ? "" : " hidden"}>
    <li class="el-cascader-node${strict ? " is-selectable" : ""}" aria-haspopup="${branch}">
      ${strict ? radio : ""}<span class="el-cascader-node__label">${name}</span>
    </li></ul>`;
  const h = load(t, `<div class="el-cascader"><div class="el-input"><div class="el-input__wrapper">
    <input readonly class="el-input__inner" aria-label="籍贯" aria-controls="regions">
    </div></div></div><div id="regions" class="el-cascader__dropdown" hidden>
    ${column("山东省", true)}${column("青岛市", false)}</div>`);
  h.target.root = h.input.closest(".el-cascader");
  h.target.controlKind = "cascader";
  const popup = h.w.document.getElementById("regions");
  const [province, city] = popup.querySelectorAll("li");
  const expand = open => {
    popup.hidden = !open;
    h.input.setAttribute("aria-expanded", String(open));
  };
  h.target.root.onclick = () => expand(true);
  h.input.onkeydown = event => { if (["Tab", "Escape"].includes(event.key)) expand(false); };
  province.onclick = () => { city.parentElement.hidden = false; };
  return { ...h, popup, province, city, expand };
}

// 严格模式更新表单时重画整列，Tab 收起后新节点仍留在原弹层里。
for (const checked of [true, false]) {
  test(`Element Plus strict cascader verifies a remounted ${checked ? "checked" : "unchecked"} radio`, async (t) => {
    const h = cascader(t, true);
    h.city.querySelector("input").onchange = () => {
      h.input.value = "山东省 / 青岛市";
      h.province.replaceWith(h.province.cloneNode(true));
      const replacement = h.city.cloneNode(true);
      replacement.classList.add("is-active", "in-active-path");
      replacement.querySelector("input").checked = checked;
      replacement.querySelector(".el-radio").classList.toggle("is-checked", checked);
      h.city.replaceWith(replacement);
    };
    const result = await h.api.operate(h.target, "青岛");
    assert.equal(h.province.isConnected, false);
    assert.equal(h.city.isConnected, false);
    assert.equal(h.input.value, "山东省 / 青岛市");
    if (!checked) {
      assert.equal(result.reason, "selection_not_committed");
      return;
    }
    assert.equal(result.ok, true, result.reason);
    assert.equal(h.popup.hidden, true);
    assert.equal(h.api.check(h.target).ok, true);
    const selected = h.popup.querySelector(".is-active");
    selected.replaceWith(selected.cloneNode(true));
    assert.equal(h.api.check(h.target).ok, true);
    h.popup.querySelector(".is-active").remove();
    assert.equal(h.api.check(h.target).reason, "value_reverted");
  });
}

test("Element Plus rechecks require one exact replacement label in the original column", async (t) => {
  const h = cascader(t, true);
  h.city.querySelector("input").onchange = () => { h.input.value = "山东省 / 青岛市"; };
  const result = await h.api.operate(h.target, "青岛");
  assert.equal(result.ok, true, result.reason);
  const checked = h.city.cloneNode(true), duplicate = h.city.cloneNode(true);
  duplicate.querySelector("input").checked = false;
  h.city.replaceWith(checked, duplicate);
  assert.equal(h.api.check(h.target).reason, "value_reverted");
  h.province.parentElement.append(checked);
  duplicate.querySelector("input").checked = true;
  duplicate.querySelector(".el-cascader-node__label").textContent = "青岛市区";
  assert.equal(h.api.check(h.target).reason, "value_reverted");
  duplicate.querySelector(".el-cascader-node__label").textContent = " 青岛市 ";
  assert.equal(h.api.check(h.target).ok, true);
});

test("Element Plus leaf-only display accepts an SVG prefix but rejects loading icons", async (t) => {
  const h = cascader(t, false);
  h.city.onclick = () => {
    h.input.value = "青岛市";
    const replacement = h.city.cloneNode(true);
    replacement.classList.add("is-active");
    replacement.insertAdjacentHTML("afterbegin", '<svg class="el-cascader-node__prefix"></svg>');
    h.city.replaceWith(replacement);
    h.expand(false);
  };
  const result = await h.api.operate(h.target, "青岛");
  assert.equal(result.ok, true, result.reason);
  const prefix = h.popup.querySelector(".el-cascader-node__prefix");
  prefix.classList.add("is-loading");
  assert.equal(h.api.check(h.target).reason, "value_reverted");
  prefix.outerHTML = '<i class="el-icon el-cascader-node__prefix"><svg class="is-loading"></svg></i>';
  assert.equal(h.api.check(h.target).reason, "value_reverted");
});

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { JSDOM } = require("jsdom");

function load(t, html) {
  const { window: w } = new JSDOM(`<form>${html}</form>`, { runScripts: "outside-only" });
  t.after(() => w.close());
  for (const file of ["ai-helpers.js", "boss-campus.js", "custom-controls.js", "control-adapters.js"]) {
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
}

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

test("a shared autocomplete ancestor cannot enable free text for separate inputs", (t) => {
  const h = load(t, autocomplete);
  h.input.closest(".el-autocomplete").append(h.w.document.createElement("input"));
  const ctx = { el: h.input, entry: h.target, kind: h.target.controlKind };
  assert.equal(h.w.ResumeProCustomControls.acceptsFreeText(ctx), false);
});

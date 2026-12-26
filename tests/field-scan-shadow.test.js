const test = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");
const scanner = require("../extension/field-scan.js");

test("#756 a shadow form's combobox wrapper keeps a searchable dialing code separate from the phone input", (t) => {
  const { window } = new JSDOM("<div></div>");
  t.after(() => window.close());
  const root = window.document.querySelector("div").attachShadow({ mode: "open" });
  root.innerHTML = `<div><label>手机号</label><div role="combobox">
    <div class="next-select"><input role="combobox" aria-autocomplete="list" placeholder="+86"></div>
    <input type="tel">
  </div></div>`;
  const controls = scanner.outlineControls(root);
  assert.deepEqual(controls.map(({ controlKind, label, labelSource }) => [controlKind, label, labelSource]),
    [["custom-select", "", "affix"], ["text", "手机号", "item"]]);
  assert.equal(controls[0].root, root.querySelector(".next-select"));
  assert.equal(controls[1].root, root.querySelector("input[type=tel]"));
});

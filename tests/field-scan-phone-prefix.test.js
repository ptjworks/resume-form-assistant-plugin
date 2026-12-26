const test = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");
const scanner = require("../extension/field-scan.js");

function form(t, html) {
  const { window } = new JSDOM(`<form>${html}</form>`);
  t.after(() => window.close());
  return window.document;
}

const item = (title, fields, group = "group") =>
  `<div class="row"><label>${title}</label><div class="${group}">${fields}</div></div>`;
const prefix = '<div class="next-select"><input role="combobox" placeholder="+86"></div>';
const rows = (doc) => scanner.scanPage(doc).controls.map(({ label, controlKind }) => [label, controlKind]);

test("#756 the dialing code is an affix and the number picker holds the phone number", (t) => {
  const doc = form(t, item("手机", prefix + '<div class="next-number-picker"><input type="number"></div>', "phone-select-group"));
  const { controls, skipped } = scanner.scanPage(doc);
  assert.deepEqual(controls.map(({ label, controlKind }) => [label, controlKind]), [["手机", "text"]]);
  assert.equal(controls[0].element, doc.querySelector("input[type=number]"));
  assert.equal(skipped.merged, 1);
  assert.equal(skipped.noLabel, 0);
  assert.ok(scanner.isBindingCurrent(controls[0], doc));
  const [code, phone] = scanner.outlineControls(doc);
  assert.equal(code.root, doc.querySelector(".next-select"));
  assert.equal(code.labelSource, "affix");
  assert.equal(phone.root, controls[0].element);
});

test("#756 number picker classes do not turn a read-only display into a dropdown or affect date pickers", (t) => {
  const doc = form(t, item("数量", "<input readonly>", "next-number-picker")
    + item("金额", "<input readonly>", "numberpicker")
    + item("日期", "<input readonly>", "date-picker"));
  assert.deepEqual(rows(doc), [["数量", "text"], ["金额", "text"], ["日期", "date-picker"]]);
});

test("#756 a shared select or picker container cannot lend a sibling's dropdown signals to a text input", (t) => {
  for (const [group, code] of [
    ["input-select", '<input role="combobox" placeholder="+86">'],
    ["select-row", '<input readonly placeholder="+86">'],
    ["phone-picker", '<div class="code-select"><input readonly placeholder="+86"></div>'],
    ["select-group", '<div role="combobox"><input placeholder="+86"></div>'],
    ["picker-group", '<input aria-haspopup="listbox" placeholder="+86">']
  ]) {
    const doc = form(t, item("手机号", code + '<span class="phone-panel"><input id="phone"></span>', group));
    const [area, phone] = scanner.outlineControls(doc);
    assert.equal(area.labelSource, "affix", group);
    assert.equal(phone.controlKind, "text", group);
    assert.equal(phone.root, doc.getElementById("phone"), group);
    assert.equal(scanner.labelForElement(phone.element), "手机号", group);
    assert.deepEqual(rows(doc), [["手机号", "text"]], group);
  }
});

test("#756 an ID type beside its number and an independently labelled dialing code remain questions", (t) => {
  const doc = form(t, item("证件号码", '<div class="next-select"><input role="combobox" placeholder="证件类型"></div><input>', "select-group")
    + item("区号", prefix) + item("手机", '<input type="tel">'));
  assert.deepEqual(rows(doc), [["证件号码 - 证件类型", "custom-select"], ["证件号码", "text"], ["区号", "custom-select"], ["手机", "text"]]);
});

test("#756 single selects and a dropdown with an inline search box keep their component roots", (t) => {
  for (const name of ["phoenix-select", "sd-Select", "ant-select", "el-select", "next-select"]) {
    const doc = form(t, item("性别", `<div class="${name}"><input></div>`));
    const [control] = scanner.scanPage(doc).controls;
    assert.equal(control.controlKind, "custom-select", name);
    assert.equal(control.root.className, name);
  }
  for (const group of ["city-picker", "city-select"]) {
    const trigger = group === "city-picker" ? "<input readonly>" : "<input>";
    const doc = form(t, item("城市", trigger + '<input type="search">', group));
    const { controls } = scanner.scanPage(doc);
    assert.equal(controls.length, 1, group);
    assert.equal(controls[0].controlKind, "custom-select", group);
    assert.equal(controls[0].elements.length, 2, group);
  }
});

test("#756 disabled Element selects and cascaders are skipped even when their inputs are enabled", (t) => {
  const doc = form(t, item("性别", '<div class="el-select el-select--disabled"><input readonly></div>')
    + item("城市", '<div class="el-select"><div class="el-select__wrapper is-disabled"><input role="combobox"></div></div>')
    + item("地区", '<div class="el-cascader is-disabled"><input readonly></div>')
    + item("区号", '<div class="el-select"><div class="el-select__wrapper"><input role="combobox"></div></div>'));
  assert.deepEqual(rows(doc), [["区号", "custom-select"]]);
  assert.deepEqual(scanner.outlineControls(doc).map(({ disabled }) => disabled), [true, true, true, false]);
});

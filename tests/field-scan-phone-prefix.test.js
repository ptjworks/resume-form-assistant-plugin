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

test("#756 a shared popup trigger keeps the dialing code and editable phone input separate", (t) => {
  const doc = form(t, item("手机", `<div aria-haspopup="listbox">${prefix}<div class="form-panel"><input id="phone"></div></div>`));
  const [code, phone] = scanner.outlineControls(doc);
  assert.equal(code.root, doc.querySelector(".next-select"));
  assert.equal(code.labelSource, "affix");
  assert.equal(phone.root, doc.getElementById("phone"));
  assert.deepEqual(rows(doc), [["手机", "text"]]);
});

test("#756 a picker uses a popup trigger around its input but ignores a sibling trigger", (t) => {
  const doc = form(t, item("城市", '<div aria-haspopup="listbox"><input type="text"></div>', "custom-picker")
    + item("手机", '<div aria-haspopup="listbox"></div><input type="text">', "phone-picker"));
  assert.deepEqual(rows(doc), [["城市", "custom-select"], ["手机", "text"]]);
  assert.equal(scanner.scanPage(doc).controls[0].root, doc.querySelector(".custom-picker"));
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

test("#756 a readonly trigger and an inline ARIA search input form one custom select", (t) => {
  for (const search of [
    '<input role="combobox" aria-autocomplete="list" placeholder="搜索">',
    '<input role="combobox" aria-autocomplete="both">',
    '<input role="combobox" placeholder="搜索">',
    '<div class="filter"><input role="combobox" aria-haspopup="listbox"></div>'
  ]) {
    const doc = form(t, item("城市", `<div class="city-select-trigger"><input readonly></div>${search}`, "city-select"));
    const { controls } = scanner.scanPage(doc);
    assert.equal(controls.length, 1, search);
    assert.equal(controls[0].controlKind, "custom-select", search);
    assert.equal(controls[0].root, doc.querySelector(".city-select"), search);
    assert.equal(controls[0].elements.length, 2, search);
  }
});

test("#756 a search combobox can share a readonly display without merging two searchable selects", (t) => {
  const search = '<input role="combobox" aria-autocomplete="list">';
  const doc = form(t, item("城市", `<input readonly role="combobox">${search}`, "city-select")
    + `<div class="select-group">${item("省", search, "region-select")}${item("市", search, "region-select")}</div>`);
  const { controls } = scanner.scanPage(doc);
  assert.deepEqual(controls.map(({ label, elements }) => [label, elements.length]), [["城市", 2], ["省", 1], ["市", 1]]);
});

test("#756 a dropdown panel can contain an inline filter without a search placeholder", (t) => {
  for (const panel of ["dropdown-panel", "select-panel", "option-panel", "list_panel"]) {
    const doc = form(t, item("城市", `<input readonly><div class="${panel}"><input></div>`, "city-select"));
    const { controls } = scanner.scanPage(doc);
    assert.equal(controls.length, 1, panel);
    assert.equal(controls[0].root, doc.querySelector(".city-select"), panel);
    assert.equal(controls[0].elements.length, 2, panel);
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

test("#785 Fusion Form.Item label-for on prefix select hands the title to the number-picker input", (t) => {
  const doc = form(t, `
    <div class="next-form-item next-left next-medium">
      <div class="next-form-item-label"><label for="mobile-code" required>手机</label></div>
      <div class="next-form-item-control">
        <span class="next-select next-select-trigger next-select-single next-medium" aria-haspopup="true" aria-expanded="false">
          <span class="next-input next-medium next-select-inner">
            <span class="next-select-values"><em>+86</em><span class="next-select-trigger-search"><input id="mobile-code" role="combobox" readonly value=""></span></span>
          </span>
          <span class="next-sr-only" aria-live="polite">当前选中：+86</span>
        </span>
        <span class="next-number-picker next-number-picker-normal next-medium">
          <span class="next-input next-medium"><input role="spinbutton" aria-label="number picker" placeholder="请输入手机号"></span>
        </span>
      </div>
    </div>
    <div class="next-form-item">
      <div class="next-form-item-label"><label for="age">年龄</label></div>
      <div class="next-form-item-control">
        <span class="next-number-picker"><span class="next-input"><input id="age" role="spinbutton" aria-label="number picker"></span></span>
      </div>
    </div>
    <div class="next-form-item">
      <div class="next-form-item-label"><label for="gender">性别</label></div>
      <div class="next-form-item-control">
        <span class="next-select next-select-single"><span class="next-input"><span class="next-select-values"><span class="next-select-placeholder">请选择</span><span class="next-select-trigger-search"><input id="gender" role="combobox" readonly value=""></span></span></span></span>
      </div>
    </div>
    <div class="next-form-item">
      <div class="next-form-item-label"><label for="id-type">证件号码</label></div>
      <div class="next-form-item-control">
        <span class="next-select next-select-single"><span class="next-input"><span class="next-select-values"><span class="next-select-trigger-search"><input id="id-type" role="combobox" readonly placeholder="证件类型"></span></span></span></span>
        <span class="next-input"><input placeholder="请输入证件号码"></span>
      </div>
    </div>
    <div class="next-form-item">
      <div class="next-form-item-label"><label>禁用下拉</label></div>
      <div class="next-form-item-control">
        <span class="next-select next-select-single next-disabled"><span class="next-input"><input role="combobox" readonly></span></span>
      </div>
    </div>
  `);
  const { controls, skipped } = scanner.scanPage(doc);
  assert.deepEqual(controls.map(({ label, controlKind }) => [label, controlKind]), [
    ["手机", "text"],
    ["年龄", "text"],
    ["性别", "custom-select"],
    ["证件号码 - 证件类型", "custom-select"],
    ["证件号码", "text"]
  ]);
  assert.equal(controls[0].element, doc.querySelector('input[placeholder="请输入手机号"]'));
  assert.equal(skipped.merged, 1);
  assert.equal(skipped.noLabel, 0);
  assert.ok(scanner.isBindingCurrent(controls[0], doc));
  assert.equal(scanner.labelForElement(controls[0].element), "手机");
  assert.equal(scanner.labelForElement(doc.getElementById("mobile-code")), "");
  // Empty Fusion select with only placeholder + sr-only has no displayed value for write guard.
  assert.equal(scanner.hasDisplayedValue(controls[2]), false);
});

test("#785 Fusion date, month, year and range pickers scan as date-picker with pickerType fusion", (t) => {
  const doc = form(t, `
    <div class="next-form-item"><div class="next-form-item-label"><label>在校时间</label></div>
      <div class="next-form-item-control"><div class="next-range-picker next-medium"><div class="next-range-picker-trigger">
        <span class="next-input next-range-picker-trigger-input"><input placeholder="开始日期"></span>
        <span class="next-range-picker-trigger-separator">-</span>
        <span class="next-input next-range-picker-trigger-input"><input placeholder="结束日期"></span>
      </div></div></div>
    </div>
    <div class="next-form-item"><div class="next-form-item-label"><label>出生日期</label></div>
      <div class="next-form-item-control"><div class="next-date-picker"><span class="next-input"><input placeholder="请选择日期"></span></div></div>
    </div>
    <div class="next-form-item"><div class="next-form-item-label"><label>毕业年月</label></div>
      <div class="next-form-item-control"><div class="next-month-picker"><span class="next-input"><input placeholder="请选择月份"></span></div></div>
    </div>
    <div class="next-form-item"><div class="next-form-item-label"><label>入学年份</label></div>
      <div class="next-form-item-control"><div class="next-year-picker"><span class="next-input"><input placeholder="请选择年份"></span></div></div>
    </div>
  `);
  const { controls } = scanner.scanPage(doc);
  assert.deepEqual(controls.map(({ label, controlKind, pickerType, rangePart }) => [label, controlKind, pickerType, rangePart]), [
    ["在校时间（开始）", "date-picker", "fusion", "开始"],
    ["在校时间（结束）", "date-picker", "fusion", "结束"],
    ["出生日期", "date-picker", "fusion", ""],
    ["毕业年月", "date-picker", "fusion", ""],
    ["入学年份", "date-picker", "fusion", ""]
  ]);
  assert.equal(controls[0].root, doc.querySelector(".next-range-picker"));
  assert.equal(controls[1].root, doc.querySelector(".next-range-picker"));
});

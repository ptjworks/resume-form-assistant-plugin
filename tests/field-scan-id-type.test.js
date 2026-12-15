// #718 「证件号码」一题里放着证件种类下拉和号码框：下拉问的是另一件事，不能像区号、单位那样当成前缀跳过。
// 夹具 tests/fixtures/field-scan/element-plus-id-type.html 是 element-plus 2.8.4 渲染的结构，不含输入值或个人资料。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const scanner = require("../extension/field-scan.js");
const helpers = require("../extension/ai-helpers.js");

const isVisible = (el) => !el.closest("[hidden], [style*='display: none'], [style*='display:none']");
const ELEMENT_PLUS = fs.readFileSync(path.join(__dirname, "fixtures", "field-scan", "element-plus-id-type.html"), "utf8");

function load(t, html) {
  const doc = new JSDOM(html, { runScripts: "outside-only" }).window.document;
  t.after(() => doc.defaultView.close());
  return doc;
}

const form = (t, html) => load(t, `<!doctype html><html><body><form>${html}</form></body></html>`);
const scan = (doc) => scanner.scanPage(doc, { isVisible });
const rows = (result) => result.controls.map((control) => [control.label, control.controlKind]);
const item = (title, content) => `<div class="el-form-item"><div class="el-form-item__label">${title}</div><div class="el-form-item__content">${content}</div></div>`;
// Element Plus 的下拉：没选时提示字、选好后已选的值都画在 .el-select__placeholder 里，input 上没有 placeholder。
const plusSelect = (text, chosen = false) => `<div class="el-select"><div class="el-select__wrapper"><div class="el-select__selection">`
  + `<div class="el-select__selected-item el-select__input-wrapper is-hidden"><input type="text" class="el-select__input" role="combobox" readonly aria-autocomplete="none" aria-haspopup="listbox"></div>`
  + `<div class="el-select__selected-item el-select__placeholder${chosen ? "" : " is-transparent"}"><span>${text}</span></div></div></div></div>`;
const numberBox = `<div class="el-input"><input class="el-input__inner" placeholder="请输入"></div>`;

test("ID numbers G: separate Element Plus and antd items use the drawn type prompt and stay bound after selection", async (t) => {
  const antd = `<div class="ant-select ant-select-single"><div class="ant-select-selector"><span class="ant-select-selection-search">`
    + `<input role="combobox" aria-haspopup="listbox" type="search" class="ant-select-selection-search-input"></span>`
    + `<span class="ant-select-selection-placeholder">请选择证件种类</span></div></div>`;
  for (const select of [plusSelect("请选择证件类型"), antd]) {
    const doc = form(t, item("证件号码", select) + item("证件号码", numberBox));
    const { controls } = scan(doc);
    const fields = controls.map(({ label, controlKind, placeholder }, index) => ({
      fieldId: String(index), label, placeholder, inputType: controlKind === "custom-select" ? "select" : "text", options: []
    }));
    assert.deepEqual(fields.map(helpers.inferFieldSemantic), ["id_type", "id_number"]);
    const resume = [{ group: "基本信息", key: "证件类型", value: "护照" }, { group: "基本信息", key: "证件号码", value: "E12345678" }];
    const matches = helpers.localRuleMatches(fields, resume, require("../extension/profile-fields.js"));
    assert.deepEqual(matches, [{ fieldId: "0", value: "护照" }, { fieldId: "1", value: "E12345678" }]);
    const [type, number] = controls;
    assert.ok(scanner.isBindingCurrent(type, doc, { isVisible }));
    const shown = type.root.querySelector(".el-select__placeholder, .ant-select-selection-placeholder");
    const w = doc.defaultView;
    for (const file of ["ai-helpers.js", "boss-campus.js", "custom-controls.js", "control-adapters.js"]) {
      w.eval(fs.readFileSync(path.join(__dirname, "..", "extension", file), "utf8"));
    }
    const ant = select === antd;
    const popup = doc.createElement("div");
    popup.className = ant ? "ant-select-dropdown" : "el-select__popper";
    popup.innerHTML = ["居民身份证", "护照"].map(name => ant
      ? `<div class="ant-select-item ant-select-item-option"><div class="ant-select-item-option-content">${name}</div></div>`
      : `<li class="el-select-dropdown__item"><span>${name}</span></li>`).join("");
    type.root.querySelector(".el-select__wrapper, .ant-select-selector").onclick = () => doc.body.append(popup);
    for (const option of popup.children) option.onclick = () => {
      if (ant) shown.className = "ant-select-selection-item";
      else shown.classList.remove("is-transparent");
      shown.textContent = option.textContent;
      popup.remove();
    };
    const api = w.ResumeProControls.create({ timeoutMs: 350, settleMs: 35, isVisible });
    const result = await api.operate({ ...type, binding: type, hints: {} }, matches[0].value);
    assert.equal(result.ok, true, result.reason);
    assert.equal(shown.textContent, "护照");
    assert.ok(scanner.isBindingCurrent(type, doc, { isVisible }));
    assert.ok(scanner.isBindingCurrent(number, doc, { isVisible }));
    doc.querySelector(".el-form-item__label").textContent = "监护人证件号码";
    assert.equal(scanner.isBindingCurrent(type, doc, { isVisible }), false);
  }
});

test("ID numbers G: selected values, unrelated prompts and hidden text never become placeholders", (t) => {
  const html = item("证件号码", plusSelect("居民身份证", true)) + item("证件号码", plusSelect("请选择签发国家"))
    + item("学历", plusSelect("请选择学历")) + item("城市", plusSelect("某市", true).replace("<input ", '<input placeholder="选城市" '))
    + item("证件号码", plusSelect("请选择").replace("</span>", "</span><span hidden>证件种类</span>"));
  const { controls } = scan(form(t, html));
  assert.deepEqual(controls.map(({ label, placeholder }) => [label, placeholder]),
    [["证件号码", ""], ["证件号码", ""], ["学历", ""], ["城市", "选城市"], ["证件号码", ""]]);
  const fields = controls.map(({ label, placeholder, controlKind }, fieldId) => ({ fieldId, label, placeholder, controlKind, inputType: "select", options: [] }));
  fields.push({ fieldId: "no", label: "证件号码", inputType: "text" });
  assert.deepEqual(helpers.buildRuleBasedMatches(fields, [{ group: "基本信息", key: "证件号码", value: "E12345678" }]),
    [{ fieldId: "no", value: "E12345678" }]);
});

test("document follow-up 5: only a neutral prompt on a separate ID select supplies a type hint", (t) => {
  const ui = '<div class="el-select"><div class="el-input"><input class="el-input__inner" readonly value="居民身份证" placeholder="请选择"></div></div>';
  const html = item("证件号码", plusSelect("请选择…")) + item("证件号码", plusSelect("请选择签发国家"))
    + item("证件号码", plusSelect("居民身份证", true)) + item("证件号码", ui) + item("学历", plusSelect("请选择"))
    + item("证件号码", '<select><option value="">请选择</option><option>甲</option><option>乙</option></select>');
  const { controls } = scan(form(t, html));
  assert.deepEqual(controls.map(control => control.inferredPlaceholder || ""), ["证件类型", "", "", "", "", ""]);
});

test("#718 Element Plus: an ID type select beside the ID number box is its own field, while area code and unit selects stay merged", (t) => {
  const doc = load(t, ELEMENT_PLUS);
  const result = scan(doc);
  assert.deepEqual(rows(result), [["证件号码 - 证件类型", "custom-select"], ["证件号码", "text"], ["手机号码", "text"], ["期望薪资", "text"]]);
  assert.equal(result.skipped.merged, 2, "the area code and the unit select");
  assert.equal(result.skipped.noLabel, 0);
  const [type, number] = result.controls;
  assert.ok(result.controls.every((control) => control.labelSource === "item" && control.group === "基本信息" && !control.repeatIndex));
  assert.equal(helpers.inferFieldSemantic({ label: type.label, inputType: "select", options: [] }), "id_type");
  assert.equal(helpers.inferFieldSemantic({ label: number.label, inputType: "text", options: [] }), "id_number");
});

test("#718 the ID type field keeps its identity after a value replaces the prompt, and loses it when the question changes", (t) => {
  const doc = load(t, ELEMENT_PLUS);
  const [type, number] = scan(doc).controls;
  const shown = type.root.querySelector(".el-select__placeholder");
  shown.classList.remove("is-transparent");
  shown.textContent = "其他";
  assert.equal(scanner.isBindingCurrent(type, doc, { isVisible }), true);
  assert.equal(scanner.isBindingCurrent(number, doc, { isVisible }), true);
  doc.querySelector(".el-form-item__label").textContent = "监护人证件号码";
  assert.equal(scanner.isBindingCurrent(type, doc, { isVisible }), false);
});

test("#718 the new field is filled by the ID number's own type, and the number only goes to the number box", (t) => {
  const result = scan(load(t, ELEMENT_PLUS));
  const fields = result.controls.map((control, index) => ({ fieldId: String(index), label: control.label, group: control.group,
    placeholder: control.placeholder, inputType: control.controlKind === "custom-select" ? "select" : "text", options: [] }));
  // 虚构的号码（校验码正确）。
  const matches = helpers.buildRuleBasedMatches(fields, [{ group: "基本信息", key: "证件号码", value: "11010519491231002X" }]);
  assert.deepEqual(matches.map(({ fieldId, value }) => [fieldId, value]), [["0", "居民身份证"], ["1", "11010519491231002X"]]);
});

test("#718 ID type selects are recognised by what the dropdown itself says, in any of the places a page may write it", (t) => {
  const antd = `<span class="ant-input-group ant-input-group-compact"><div class="ant-select ant-select-single"><div class="ant-select-selector"><span class="ant-select-selection-search">`
    + `<input role="combobox" aria-haspopup="listbox" type="search" class="ant-select-selection-search-input"></span><span class="ant-select-selection-placeholder">证件类型</span></div></div><input class="ant-input"></span>`;
  const cases = {
    "prompt text drawn by the component": plusSelect("请选择证件种类") + numberBox,
    "prompt text drawn directly in a combobox element": `<div class="picker" role="combobox" aria-haspopup="listbox" tabindex="0"><span>证件类型</span><i>▼</i></div><input>`,
    "prompt beside a closed option list inside the component": plusSelect("证件类型").replace(/<\/div>$/, `<ul style="display:none"><li>身份证</li><li>护照</li></ul></div>`) + numberBox,
    "select in the input's prepend slot": `<div class="el-input el-input-group"><div class="el-input-group__prepend">${plusSelect("证件种类")}</div><div class="el-input__wrapper"><input class="el-input__inner"></div></div>`,
    "antd compact group": antd,
    "native select with a telling empty option": `<select><option value="">请选择证件类型</option><option value="1">甲</option></select><input>`,
    "native select listing document names": `<select><option value="1">身份证</option><option value="2">护照</option></select><input>`,
    "native select named idType": `<select name="idType"><option value="">请选择</option><option value="1">甲</option></select><input>`
  };
  for (const [name, content] of Object.entries(cases)) {
    const result = scan(form(t, item("证件号码", content)));
    assert.deepEqual(result.controls.map((control) => control.label), ["证件号码 - 证件类型", "证件号码"], name);
    assert.equal(result.skipped.merged, 0, name);
  }
});

test("#718 real prefix and suffix selects beside a text box are still skipped", (t) => {
  const cases = {
    "area code, chosen": ["手机号码", plusSelect("+86", true) + numberBox],
    "area code, not chosen yet": ["手机号码", plusSelect("请选择") + numberBox],
    "native area code": ["手机号码", `<select><option value="86">+86</option><option value="852">+852</option></select><input>`],
    "unit": ["期望薪资", numberBox + plusSelect("单位")],
    "unit, chosen": ["期望薪资", numberBox + plusSelect("万/年", true)],
    "issuing country of the ID": ["证件号码", plusSelect("请选择签发国家") + numberBox],
    "a select that says nothing": ["证件号码", plusSelect("请选择") + numberBox],
    "an ID type already chosen": ["证件号码", plusSelect("居民身份证", true) + numberBox],
    "an ID type already chosen, question naming it": ["证件类型及号码", plusSelect("护照", true) + numberBox]
  };
  for (const [name, [title, content]] of Object.entries(cases)) {
    const result = scan(form(t, item(title, content)));
    assert.deepEqual(rows(result), [[title, "text"]], name);
    assert.equal(result.skipped.merged, 1, name);
  }
});

test("#718 a question that names the ID type itself points at its only select, not at every select beside the box", (t) => {
  const one = scan(form(t, item("证件类型及号码", plusSelect("请选择") + numberBox)));
  assert.deepEqual(rows(one), [["证件类型及号码 - 证件类型", "custom-select"], ["证件类型及号码", "text"]]);
  const two = scan(form(t, item("证件类型及号码", plusSelect("请选择") + plusSelect("请选择证件类型") + numberBox)));
  assert.deepEqual(rows(two), [["证件类型及号码 - 证件类型", "custom-select"], ["证件类型及号码", "text"]]);
  assert.equal(two.skipped.merged, 1);
});

test("#718 without any question text the ID type select is still filled, but not offered to the profile", (t) => {
  const doc = form(t, `<div class="row">${plusSelect("请选择证件类型")}<input placeholder="请输入证件号码"></div>`);
  const result = scan(doc);
  assert.deepEqual(result.controls.map(({ label, labelSource, offerable }) => [label, labelSource, offerable]),
    [["证件类型", "placeholder", false], ["", "placeholder", false]]);
  assert.ok(result.controls.every((control) => scanner.isBindingCurrent(control, doc, { isVisible })));
});

test("#718 Element UI 2 writes the prompt in the input's placeholder, and is read as before", (t) => {
  const select = `<div class="el-select"><div class="el-input el-input--suffix"><input type="text" readonly placeholder="选择证件类型" class="el-input__inner"></div></div>`;
  const result = scan(form(t, item("证件号码", select + `<div class="el-input"><input class="el-input__inner" placeholder="请输入证件号码"></div>`)));
  assert.deepEqual(result.controls.map(({ label, placeholder, controlKind }) => [label, placeholder, controlKind]),
    [["", "选择证件类型", "custom-select"], ["证件号码 - 证件号码", "请输入证件号码", "text"]]);
  assert.equal(result.skipped.merged, 0);
});

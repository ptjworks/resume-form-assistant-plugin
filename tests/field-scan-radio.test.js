// #698 腾讯校招（Element）：el-radio 单独用、不包 el-radio-group 时，选项 input 没有 name、外面也没有组容器，
// 原来每个选项自成一题、题目也丢了。夹具 tests/fixtures/field-scan/element-lone-radio.html 只有页面结构，不含输入值或个人资料。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const scanner = require("../extension/field-scan.js");

const isVisible = (el) => !el.closest("[hidden], [style*='display: none'], [style*='display:none']");

function page(name) {
  return new JSDOM(fs.readFileSync(path.join(__dirname, "fixtures", "field-scan", `${name}.html`), "utf8")).window.document;
}

function load(html) {
  return new JSDOM(`<!doctype html><html><body>${html}</body></html>`).window.document;
}

function scan(doc) {
  return scanner.scanPage(doc, { isVisible });
}

const radios = (result) => result.controls.filter((control) => control.kind === "radio");
const optionTexts = (control) => control.elements.map((el) => el.closest("label").textContent.trim());
const elRadio = (value, text) => `<label role="radio" tabindex="0" class="el-radio"><span class="el-radio__input"><span class="el-radio__inner"></span>`
  + `<input type="radio" aria-hidden="true" tabindex="-1" autocomplete="off" class="el-radio__original" value="${value}"></span><span class="el-radio__label">${text}</span></label>`;

test("#698 Element radios without a name or group in one form item are one question titled by the form item", (t) => {
  const doc = page("element-lone-radio");
  t.after(() => doc.defaultView.close());
  const result = scan(doc);
  assert.equal(result.skipped.noLabel, 0);
  assert.deepEqual(radios(result).map((control) => [control.label, optionTexts(control), control.group]), [
    ["性别", ["男", "女"], "基本信息"],
    ["除上述选择外，是否还接受其他城市分配", ["是", "否"], "求职意向"],
    ["是否服从调剂", ["是", "否"], "求职意向"]
  ]);
  assert.ok(result.controls.every((control) => scanner.isBindingCurrent(control, doc, { isVisible })));
});

test("#698 lone radios in different form items are not merged", (t) => {
  const doc = load(`<form class="el-form"><h3>声明</h3>
    <div class="el-form-item"><label class="el-form-item__label">本人承诺所填信息属实</label><div class="el-form-item__content">${elRadio("1", "同意")}</div></div>
    <div class="el-form-item"><label class="el-form-item__label">接受背景调查</label><div class="el-form-item__content">${elRadio("1", "同意")}</div></div>
    </form>`);
  t.after(() => doc.defaultView.close());
  const found = radios(scan(doc));
  assert.deepEqual(found.map((control) => [control.label, control.elements.length]), [["本人承诺所填信息属实", 1], ["接受背景调查", 1]]);
});

test("#698 lone radios with another control or another question between them are not merged", (t) => {
  const doc = load(`<form class="el-form"><h3>求职意向</h3>
    <div class="el-form-item"><label class="el-form-item__label">意向岗位</label><div class="el-form-item__content">
      <div class="part"><span class="part-title">是否接受调剂</span>${elRadio("1", "是")}</div>
      <div class="part"><span class="part-title">是否接受外派</span>${elRadio("1", "是")}</div>
      ${elRadio("a", "其他")}<input class="other-text">${elRadio("b", "不限")}
    </div></div>
    <div class="el-form-item"><label class="el-form-item__label">值班安排</label><div class="el-form-item__content">
      ${elRadio("1", "同意")}<span class="note">是否接受夜班</span>${elRadio("1", "是")}
    </div></div>
    </form>`);
  t.after(() => doc.defaultView.close());
  // 大纲连读不到题目的控件也列出来，数得清每个选项各成一组。
  const found = scanner.outlineControls(doc, { isVisible }).filter((control) => control.kind === "radio");
  assert.deepEqual(found.map(optionTexts), [["是"], ["是"], ["其他"], ["不限"], ["同意"], ["是"]]);
});

test("#698 lone radios outside any form item stay one question per option, as before", (t) => {
  const doc = load(`<form><h3>基本信息</h3>
    <div class="row"><span class="title">性别</span>${elRadio("1", "男")}${elRadio("2", "女")}</div>
    </form>`);
  t.after(() => doc.defaultView.close());
  const found = scanner.outlineControls(doc, { isVisible }).filter((control) => control.kind === "radio");
  assert.deepEqual(found.map(optionTexts), [["男"], ["女"]]);
});

test("#698 radios that share a name keep grouping by name", (t) => {
  const doc = load(`<form class="el-form"><h3>基本信息</h3>
    <div class="el-form-item"><label class="el-form-item__label">性别</label><div class="el-form-item__content">
      <label class="el-radio"><input type="radio" name="sex" value="1">男</label><label class="el-radio"><input type="radio" name="sex" value="2">女</label>
    </div></div>
    </form>`);
  t.after(() => doc.defaultView.close());
  assert.deepEqual(radios(scan(doc)).map((control) => [control.label, control.elements.length]), [["性别", 2]]);
});

test("#698 PR #701 review: a form item label pointing at the first option by id does not stop the options joining", (t) => {
  const withId = elRadio("1", "男").replace('class="el-radio__original"', 'class="el-radio__original" id="sex"');
  const doc = load(`<form class="el-form"><h3>基本信息</h3>
    <div class="el-form-item"><label class="el-form-item__label">姓名</label><div class="el-form-item__content"><input></div></div>
    <div class="el-form-item"><label for="sex" class="el-form-item__label">性别</label><div class="el-form-item__content">${withId}${elRadio("2", "女")}</div></div>
    </form>`);
  t.after(() => doc.defaultView.close());
  const found = scanner.outlineControls(doc, { isVisible }).filter((control) => control.kind === "radio");
  assert.deepEqual(found.map(optionTexts), [["男", "女"]]);
});

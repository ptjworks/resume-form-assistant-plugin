const test = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");
const scanner = require("../extension/field-scan.js");

const options = { isVisible: (el) => !el.closest("[hidden]") };

function page(t, html) {
  const { window } = new JSDOM(`<form>${html}</form>`);
  t.after(() => window.close());
  return window.document;
}

const progress = `<div class="resumeDone"><div>简历完成度：</div>
  <div><div style="width: 0%"></div></div><div>0%</div></div>`;

test("JD section titles keep text and date fields in their own experience section", (t) => {
  const section = (id, title, field, subtitle = "") => `<div id="${id}" class="gridContainer">
    <div class="titleContainer___module"><span>${title}</span>${subtitle}</div>
    <div class="contentItem">
      <label>${field}<input></label>
      <div><label>起止时间</label><div class="ant-picker"><input readonly placeholder="请选择日期"></div>
        <span>至</span><div class="ant-picker"><input readonly placeholder="请选择日期"></div></div>
    </div></div>`;
  const doc = page(t, `<div class="wrapper">${progress}<div>
    ${section("edu", "教育经历", "学校名称")}
    ${section("experience", "实习经历", "公司名称", "<div>据说这部分信息超级重要，请认真填写实习内容。</div>")}
    ${section("program", "项目经历", "项目名称", '<span class="muted">请从最近的项目开始填写</span>')}
    </div></div>`);
  const { controls, skipped } = scanner.scanPage(doc, options);
  assert.equal(skipped.noLabel, 0);
  assert.equal(controls.length, 9);
  for (const [id, title] of [["edu", "教育经历"], ["experience", "实习经历"], ["program", "项目经历"]]) {
    const fields = controls.filter(c => doc.getElementById(id).contains(c.root));
    assert.deepEqual(fields.map(c => c.section), [title, title, title]);
    assert.deepEqual(fields.map(c => c.rangePart), ["", "开始", "结束"]);
  }
  assert.ok(controls.every(c => !c.section.includes("完成度")));
});

test("a camelCase header wins over earlier headings and keeps inline title parts", (t) => {
  const doc = page(t, `<h2>个人资料</h2><div class="sectionHeader"><span>工作</span><span>经历</span>
    <div>请填写相关经历及职责</div></div><label>单位<input></label><label>岗位<input></label>`);
  assert.deepEqual(scanner.scanPage(doc, options).controls.map(c => c.section), ["工作经历", "工作经历"]);
});

test("markers before a block title do not turn the title into a subtitle", (t) => {
  for (const [heading, expected] of [
    ['<div class="titleContainer"><span>*</span><div>教育经历</div></div>', "教育经历"],
    ["<h2>一、<div>项目经历</div></h2>", "项目经历"],
    ['<div class="headerTitle"><span>01</span><div>教育经历</div></div>', "教育经历"],
    ['<h2>（十二）<div>实习经历</div><div>请如实填写</div></h2>', "实习经历"],
    ['<div class="titleContainer">教育经历<div class="subTitle">请填写最近的教育经历</div></div>', "教育经历"]
  ]) {
    const doc = page(t, `${heading}<label>名称<input></label><label>地点<input></label>`);
    assert.deepEqual(scanner.scanPage(doc, options).controls.map(c => c.section), [expected, expected], heading);
  }
});

test("completion widgets cannot supply explicit or fallback sections", (t) => {
  for (const widget of [progress, "<h3>完成度：0%</h3>", "<div class='title'>简历完成度</div>"]) {
    const doc = page(t, `${widget}<div><label>姓名<input></label><label>邮箱<input></label></div>`);
    assert.deepEqual(scanner.scanPage(doc, options).controls.map(c => c.section), ["", ""]);
  }
});

const calendar = (mode = "month") => `<span class="ant-calendar-picker" mode="${mode}"><div>
  <input readonly placeholder="请选择日期" class="ant-calendar-picker-input ant-input">
  <i aria-label="图标: calendar" class="anticon anticon-calendar ant-calendar-picker-icon"></i>
  </div></span>`;

function dateRow(title, second = calendar()) {
  return `<div class="bili-form-flex ant-row ant-form-item">
    <div class="ant-col ant-form-item-label ant-form-item-label-left">
      <label title="${title}" class="ant-form-item-required ant-form-item-no-colon">${title}</label>
    </div>
    <div class="ant-col ant-form-item-control-wrapper"><div class="ant-form-item-control">
      <span class="ant-form-item-children"><div class="bili-date">
        ${calendar()}<span class="to">至</span>${second}
        <label class="tonow ant-checkbox-wrapper">
          <span class="ant-checkbox"><input type="checkbox" class="ant-checkbox-input" value=""><span class="ant-checkbox-inner"></span></span>
          <span>至今</span>
        </label>
      </div></span>
    </div></div>
  </div>`;
}

test("Bilibili month pairs keep the shared question and both bindings after filling the start", (t) => {
  const card = (field, title) => `<div class="card"><label>${field}<input></label>${dateRow(title)}</div>`;
  const doc = page(t, `<section><h3>教育经历</h3>${card("学校", "起止时间")}${card("学校", "起止时间")}</section>
    <section><h3>工作经历</h3>${card("公司", "在职时间")}</section>
    <section><h3>项目经历</h3>${card("项目", "起止时间")}</section>`);
  const { controls, skipped } = scanner.scanPage(doc, options);
  assert.equal(skipped.noLabel, 0);
  assert.deepEqual(controls.filter(c => c.controlKind === "checkbox").map(c => c.label), Array(4).fill("至今"));
  const dates = controls.filter(c => c.element.matches(".ant-calendar-picker-input"));
  assert.equal(dates.length, 8);
  for (const [i, title] of ["起止时间", "起止时间", "在职时间", "起止时间"].entries()) {
    const pair = dates.slice(2 * i, 2 * i + 2);
    const section = ["教育经历", "教育经历", "工作经历", "项目经历"][i];
    assert.deepEqual(pair.map(c => [c.section, c.label, c.rangePart, c.labelSource, c.controlKind]),
      ["开始", "结束"].map(side => [section, `${title}（${side}）`, side, "date-range", "custom-select"]));
    pair[0].element.value = "2023-09";
    pair[0].element.removeAttribute("placeholder");
    assert.ok(pair.every(c => scanner.isBindingCurrent(c, doc, options)));
  }
  doc.querySelector(".ant-form-item-label label").textContent = "到岗日期";
  assert.ok(dates.slice(0, 2).every(c => !scanner.isBindingCurrent(c, doc, options)));
});

test("adjacent date-only cards keep their own questions and sections", (t) => {
  const doc = page(t, `<section><h3>教育经历</h3>${dateRow("起止时间")}</section>
    <section><h3>工作经历</h3>${dateRow("在职时间")}</section>`);
  const dates = scanner.scanPage(doc, options).controls.filter(c => c.element.matches(".ant-calendar-picker-input"));
  assert.deepEqual(dates.map(c => [c.section, c.label]), [
    ["教育经历", "起止时间（开始）"], ["教育经历", "起止时间（结束）"],
    ["工作经历", "在职时间（开始）"], ["工作经历", "在职时间（结束）"]
  ]);
});

test("different calendar modes and ordinary dropdowns cannot complete a month pair", (t) => {
  for (const other of [calendar("date"), '<div class="ant-select"><input readonly placeholder="请选择日期"></div>']) {
    const doc = page(t, dateRow("起止时间", other));
    assert.ok(!scanner.scanPage(doc, options).controls.some(c => c.rangePart));
  }
});

test("adjacent date-only rows respect non-label form headings and case-insensitive modes", (t) => {
  const row = label => `<div>${label}${calendar("Month")}<span>至</span>${calendar()}</div>`;
  const doc = page(t, row('<div class="ant-form-item-label">起止时间</div>')
    + row('<span class="el-form-item__label">在职时间</span>')
    + row('<div class="arco-form-item-label">项目时间</div>')
    + `<dl><dt>实习时<span>间</span></dt><dd>${calendar()}至${calendar()}</dd></dl>
       <table><tr><th>在校时间</th><td>${calendar()}至${calendar()}</td></tr></table>`);
  const { controls } = scanner.scanPage(doc, options);
  assert.deepEqual(controls.map(c => c.label), ["起止时间", "在职时间", "项目时间", "实习时间", "在校时间"]
    .flatMap(title => [`${title}（开始）`, `${title}（结束）`]));
  assert.ok(controls.every(c => c.labelSource === "date-range" && scanner.isBindingCurrent(c, doc, options)));
});

test("a separate question between side-specific pickers keeps both dates independent", (t) => {
  for (const second of ["<label>毕业时间</label>", "<span>毕业时间</span>"]) {
    const doc = page(t, `<div><label>入学时间</label><input type="date" placeholder="开始日期">
      ${second}<input type="date" placeholder="结束日期"></div>`);
    const { controls } = scanner.scanPage(doc, options);
    assert.deepEqual(controls.map(c => [c.label, c.rangePart]), [["入学时间", ""], ["毕业时间", ""]]);
    assert.ok(controls.every(c => scanner.isBindingCurrent(c, doc, options)));
  }
});

test("date labels matching the placeholders still name two separate fields", (t) => {
  const doc = page(t, `<div><label>开始日期</label><input type="date" placeholder="开始日期">
    <span>至</span><label>结束日期</label><input type="date" placeholder="结束日期"></div>`);
  const { controls } = scanner.scanPage(doc, options);
  assert.deepEqual(controls.map(c => [c.label, c.rangePart]), [["开始日期", ""], ["结束日期", ""]]);
  assert.ok(controls.every(c => scanner.isBindingCurrent(c, doc, options)));
});

test("side-specific pickers allow range separators but reject a new intervening label", (t) => {
  for (const separator of ["至", "-", "~", "到", "to"]) {
    const doc = page(t, `<div><label>起止时间</label><input type="date" placeholder="开始日期">
      <span>${separator}</span><span hidden>无关说明</span><input type="date" placeholder="结束日期"></div>`);
    const { controls } = scanner.scanPage(doc, options);
    assert.deepEqual(controls.map(c => c.rangePart), ["开始", "结束"], separator);
    controls[1].root.insertAdjacentHTML("beforebegin", "<label>毕业时间</label>");
    assert.ok(controls.every(c => !scanner.isBindingCurrent(c, doc, options)));
  }
});

test("JD single-field section repeats its label only once, ignoring required markers", (t) => {
  const doc = page(t, `<div class="gridContainer" id="source">
    <div class="titleContainer___module"><span>招聘信息来源<span class="redTitle">*</span></span></div>
    <div class="contentItem"><div class="formGroupItem"><div class="fieldItem___module">
      <div class="filedName"><span class="requiredStar">*</span>招聘信息来源:</div>
      <div class="filedValue"><div class="ant-row ant-form-item">
        <div class="ant-col ant-form-item-control-wrapper"><div class="ant-form-item-control">
          <span class="ant-form-item-children"><div id="resumeSource" class="ant-select ant-select-enabled">
            <div class="ant-select-selection ant-select-selection--single" role="combobox">
              <div class="ant-select-selection__rendered"><div class="ant-select-selection__placeholder">请选择招聘信息来源</div></div>
            </div></div></span>
        </div></div>
      </div></div>
    </div></div></div></div>`);
  const { controls } = scanner.scanPage(doc, options);
  assert.equal(controls.length, 1);
  assert.equal(controls[0].root.id, "resumeSource");
  assert.equal(controls[0].label, "招聘信息来源");
  assert.ok(scanner.isBindingCurrent(controls[0], doc, options));
});

test("distinct parts of loose and explicitly marked labels remain intact", (t) => {
  const doc = page(t, `<div><span>招聘信息</span><span>来源：</span><input></div>
    <div><span>工作地点</span><span>（含异地工作地点）:</span><input></div>
    <label><span>最高学历</span><span>（含在读）</span><input></label>`);
  assert.deepEqual(scanner.scanPage(doc, options).controls.map(c => c.label),
    ["招聘信息来源", "工作地点（含异地工作地点）", "最高学历（含在读）"]);
});

test("a split title and a repeated field name produce one label", (t) => {
  const doc = page(t, `<div><span>招聘信息</span><span>来源</span><label>招聘信息来源</label><input></div>
    <div><span>招聘信息</span><span>来源</span><div>招聘信息来源：</div><input></div>
    <div><span>招聘信息</span><span>来源</span><div>（请注明渠道）</div><input></div>`);
  const { controls } = scanner.scanPage(doc, options);
  assert.deepEqual(controls.map(c => c.label), ["招聘信息来源", "招聘信息来源", "招聘信息来源（请注明渠道）"]);
  assert.deepEqual(controls.map(c => c.labelSource), ["item", "item-text", "item-text"]);
});

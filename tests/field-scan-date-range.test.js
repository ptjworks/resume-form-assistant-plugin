// #301 用户反馈里「AI 漏配」最多的一类：起止时间这类日期控件的题目或分组读错了。
// 五种页面结构各一页（tests/fixtures/field-scan/），只有页面结构，不含输入值或个人资料。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const scanner = require("../extension/field-scan.js");
const helpers = require("../extension/ai-helpers.js");

const isVisible = (el) => !el.closest("[hidden], [style*='display: none'], [style*='display:none']");

function page(name) {
  return new JSDOM(fs.readFileSync(path.join(__dirname, "fixtures", "field-scan", `${name}.html`), "utf8")).window.document;
}

function scan(doc) {
  return scanner.scanPage(doc, { isVisible });
}

const row = (control) => [control.label, control.group];
const labels = (result) => result.controls.map((control) => control.label);

// 填写时按题目取一段起止的哪一头、日期的哪一部分（ai-helpers.js 的 datePart，AI 回 part 时也走它）。
function partOf(label, part) {
  return helpers.datePart("2019.09-2023.06", part, { label, placeholder: part === "year" ? "年" : "月" });
}

test("#301 structure 1: Element year and month dropdowns take the start or end text beside them, grouped by their record", (t) => {
  const doc = page("element-year-month-split");
  t.after(() => doc.defaultView.close());
  const result = scan(doc);
  assert.equal(result.skipped.noLabel, 0);
  const dates = (group) => result.controls.filter((control) => control.group === group && control.controlKind === "custom-select").map((control) => control.label);
  const range = ["开始时间 - 年份", "开始时间 - 月份", "结束时间 - 年份", "结束时间 - 月份"];
  assert.deepEqual(dates("教育经历"), range);
  assert.deepEqual(dates("工作经历 1"), range);
  assert.deepEqual(dates("工作经历 2"), range);
  assert.deepEqual(result.controls.filter((control) => control.label === "公司名称").map(row), [["公司名称", "工作经历 1"], ["公司名称", "工作经历 2"]]);
  assert.deepEqual(range.map((label) => partOf(label, /年份/.test(label) ? "year" : "month")), ["2019", "09", "2023", "06"]);
  assert.ok(result.controls.every((control) => scanner.isBindingCurrent(control, doc, { isVisible })));
});

test("#301 structure 1: a year dropdown whose placeholder disappears after picking still matches its scan", (t) => {
  const doc = page("element-year-month-split");
  t.after(() => doc.defaultView.close());
  const result = scan(doc);
  const years = result.controls.filter((control) => /年份$/.test(control.label));
  assert.equal(years.length, 6);
  // 有的下拉选好值以后占位文字就没了（#301 Moka 年 / 月）：已经填了的这一格不能让同一组别的格认不出来。
  years.forEach((control) => control.element.removeAttribute("placeholder"));
  assert.ok(result.controls.every((control) => scanner.isBindingCurrent(control, doc, { isVisible })));
  // 题目文字换了还是要认出来。
  doc.querySelector(".time-text").textContent = "入学时间";
  assert.equal(scanner.isBindingCurrent(result.controls.find((control) => control.label === "开始时间 - 年份"), doc, { isVisible }), false);
});

test("#301 structure 2: four year/month dropdowns under a block heading become the start and end of that question", (t) => {
  const doc = page("month-range-heading");
  t.after(() => doc.defaultView.close());
  const result = scan(doc);
  assert.equal(result.skipped.noLabel, 0);
  const dates = result.controls.filter((control) => control.controlKind === "custom-select");
  assert.deepEqual(dates.map(row), [
    ["就读时间（开始） - 年份", "教育经历"], ["就读时间（开始） - 月份", "教育经历"],
    ["就读时间（结束） - 年份", "教育经历"], ["就读时间（结束） - 月份", "教育经历"],
    ["起止时间（开始） - 年份", "工作经历"], ["起止时间（开始） - 月份", "工作经历"],
    ["起止时间（结束） - 年份", "工作经历"], ["起止时间（结束） - 月份", "工作经历"]
  ]);
  // 「至」只是两头中间的连接字，不是题目。
  assert.ok(!result.controls.some((control) => control.label === "至"));
  // 「至今」勾选跟着所在经历，不把「起止时间」当区块。
  assert.deepEqual(result.controls.filter((control) => control.controlKind === "checkbox").map(row), [["至今", "教育经历"], ["至今", "工作经历"]]);
  assert.deepEqual(dates.slice(0, 4).map((control) => partOf(control.label, /年份/.test(control.label) ? "year" : "month")), ["2019", "09", "2023", "06"]);
  assert.ok(result.controls.every((control) => scanner.isBindingCurrent(control, doc, { isVisible })));
});

test("#301 structure 3: separate start and end date pickers take the question before them and stay in their record", (t) => {
  const doc = page("date-pair-placeholder");
  t.after(() => doc.defaultView.close());
  const result = scan(doc);
  const pickers = result.controls.filter((control) => control.controlKind === "date-picker");
  assert.deepEqual(pickers.map((control) => [control.label, control.rangePart, control.group]), [
    ["项目时间（开始）", "开始", "添加项目经历"], ["项目时间（结束）", "结束", "添加项目经历"],
    ["起止时间（开始）", "开始", "实习经历"], ["起止时间（结束）", "结束", "实习经历"]
  ]);
  // 别的题分组照旧。
  assert.deepEqual(result.controls.filter((control) => control.controlKind !== "date-picker").map(row), [
    ["项目名称", "添加项目经历"], ["项目职务", "添加项目经历"], ["项目描述", "添加项目经历"],
    ["公司名称", "实习经历"], ["职位名称", "实习经历"]
  ]);
  assert.deepEqual(pickers.map((control) => helpers.rangeDateValue("2019.09-2023.06", control.label)), ["2019.09", "2023.06", "2019.09", "2023.06"]);
  assert.ok(result.controls.every((control) => scanner.isBindingCurrent(control, doc, { isVisible })));
});

test("#301 structure 4: a Moka range title is the dates' question, not the section of the fields after it", (t) => {
  const doc = page("moka-range-title");
  t.after(() => doc.defaultView.close());
  const result = scan(doc);
  assert.ok(!result.controls.some((control) => control.section === "起止时间"));
  assert.deepEqual(result.controls.filter((control) => control.section === "工作经历").map(row), [
    ["起止时间（开始）", "工作经历 1"], ["起止时间（结束）", "工作经历 1"], ["公司名称", "工作经历 1"], ["职位名称", "工作经历 1"],
    ["起止时间（开始）", "工作经历 2"], ["起止时间（结束）", "工作经历 2"], ["公司名称", "工作经历 2"], ["职位名称", "工作经历 2"]
  ]);
  assert.ok(result.controls.every((control) => scanner.isBindingCurrent(control, doc, { isVisible })));
});

test("#301 structure 5: a table with one field per row numbers each education record as a whole", (t) => {
  const doc = page("table-row-per-field");
  t.after(() => doc.defaultView.close());
  const result = scan(doc);
  const education = result.controls.filter((control) => control.section.startsWith("教育背景"));
  assert.equal(education.length, 20);
  assert.deepEqual(education.map((control) => control.recordIndex), [1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 3, 3, 3, 3, 3, 4, 4, 4, 4, 4]);
  assert.ok(education.every((control) => control.group === `${control.section} ${control.recordIndex}`));
  assert.ok(result.controls.filter((control) => control.section === "基本信息").every((control) => !control.recordIndex));
});

test("#301 PR #685 review: a shared question that names only one end does not label the other group", (t) => {
  const select = (unit) => `<div class="el-select"><div class="el-input"><input readonly placeholder="${unit}" class="el-input__inner"></div></div>`;
  const doc = new JSDOM(`<!doctype html><body><form><h3>工作经历</h3>
    <div class="el-form-item"><label class="el-form-item__label">公司名称</label><div class="el-form-item__content"><input></div></div>
    <div class="range"><div class="text">开始时间</div>${select("年")}${select("月")}<span>至</span>${select("年")}${select("月")}</div>
    </form></body>`).window.document;
  t.after(() => doc.defaultView.close());
  // 「开始时间（结束）」两头都说了，取不出哪一头：宁可不认。
  assert.ok(!scan(doc).controls.some((control) => /开始时间（结束）/.test(control.label)));
});

test("#301 PR #685 review: start and end pickers named only by their placeholders still match after the placeholders go", (t) => {
  const picker = (part) => `<div class="ant-picker"><div class="ant-picker-input"><input readonly placeholder="${part}"></div></div>`;
  const doc = new JSDOM(`<!doctype html><body><form><h3>项目经历</h3>
    <div class="ant-form-item"><div class="ant-form-item-label"><label>项目名称</label></div><div class="ant-form-item-control"><input></div></div>
    <div class="ant-form-item"><div class="ant-form-item-control"><div class="pair">${picker("开始时间")}<span>-</span>${picker("结束时间")}</div></div></div>
    </form></body>`).window.document;
  t.after(() => doc.defaultView.close());
  const result = scan(doc);
  const pickers = result.controls.filter((control) => control.controlKind === "date-picker");
  assert.deepEqual(pickers.map((control) => [control.label, control.rangePart, control.group]), [["开始时间", "开始", "项目经历"], ["结束时间", "结束", "项目经历"]]);
  for (const input of doc.querySelectorAll(".ant-picker input")) input.removeAttribute("placeholder");
  assert.ok(pickers.every((control) => scanner.isBindingCurrent(control, doc, { isVisible })));
});

test("#301 PR #685 review: a question naming both ends is shared by the two groups; one naming one end leaves pickers to their placeholders", (t) => {
  const select = (unit) => `<div class="el-select"><div class="el-input"><input readonly placeholder="${unit}" class="el-input__inner"></div></div>`;
  const picker = (part) => `<div class="ant-picker"><div class="ant-picker-input"><input readonly placeholder="${part}"></div></div>`;
  const doc = new JSDOM(`<!doctype html><body><form><h3>工作经历</h3>
    <div class="el-form-item"><label class="el-form-item__label">公司名称</label><div class="el-form-item__content"><input></div></div>
    <div class="range"><div class="text">开始和结束时间</div>${select("年")}${select("月")}<span>至</span>${select("年")}${select("月")}</div>
    <div class="el-form-item"><label class="el-form-item__label">项目名称</label><div class="el-form-item__content"><input></div></div>
    <div class="pair"><div class="text">开始时间</div>${picker("开始时间")}<span>-</span>${picker("结束时间")}</div>
    </form></body>`).window.document;
  t.after(() => doc.defaultView.close());
  const result = scan(doc);
  const selects = result.controls.filter((control) => control.controlKind === "custom-select");
  // 两头都说了的题目照样认领给这两组（不当区块），但每组叫「开始时间」「结束时间」：填写时要取得出是哪一头。
  assert.deepEqual(selects.map((control) => [control.label, control.group]), [
    ["开始时间 - 年份", "工作经历"], ["开始时间 - 月份", "工作经历"], ["结束时间 - 年份", "工作经历"], ["结束时间 - 月份", "工作经历"]]);
  assert.deepEqual(selects.map((control) => helpers.datePart("2019.09-2023.06", /年份/.test(control.label) ? "year" : "month", control)),
    ["2019", "09", "2023", "06"]);
  const pickers = result.controls.filter((control) => control.controlKind === "date-picker");
  assert.deepEqual(pickers.map((control) => [control.label, control.rangePart]), [["开始时间", "开始"], ["结束时间", "结束"]]);
  assert.deepEqual(pickers.map((control) => helpers.rangeDateValue("2019.09-2023.06", control.label)), ["2019.09", "2023.06"]);
});

test("#301 PR #685 review round 3: a shared question naming both ends still lets the fill take the right end", (t) => {
  const select = (unit) => `<div class="el-select"><div class="el-input"><input readonly placeholder="${unit}" class="el-input__inner"></div></div>`;
  const picker = (part) => `<div class="ant-picker"><div class="ant-picker-input"><input readonly placeholder="${part}"></div></div>`;
  const doc = new JSDOM(`<!doctype html><body><form><h3>教育经历</h3>
    <div class="el-form-item"><label class="el-form-item__label">学校名称</label><div class="el-form-item__content"><input></div></div>
    <div class="range"><label class="title">入学至毕业时间</label>${select("年")}${select("月")}<span>至</span>${select("年")}${select("月")}</div>
    <div class="el-form-item"><label class="el-form-item__label">专业</label><div class="el-form-item__content"><input></div></div>
    <div class="pair"><label class="title">开始和结束时间</label>${picker("开始时间")}<span>-</span>${picker("结束时间")}</div>
    </form></body>`).window.document;
  t.after(() => doc.defaultView.close());
  const result = scan(doc);
  const selects = result.controls.filter((control) => control.controlKind === "custom-select");
  assert.deepEqual(selects.map((control) => helpers.datePart("2019.09-2023.06", /年份/.test(control.label) ? "year" : "month", control)),
    ["2019", "09", "2023", "06"], JSON.stringify(selects.map((control) => control.label)));
  const pickers = result.controls.filter((control) => control.controlKind === "date-picker");
  assert.deepEqual(pickers.map((control) => helpers.rangeDateValue("2019.09-2023.06", control.label)), ["2019.09", "2023.06"],
    JSON.stringify(pickers.map((control) => control.label)));
  // 题目元素认领给日期控件，不当后面字段的区块标题。
  assert.ok(result.controls.every((control) => control.section === "教育经历"), JSON.stringify(result.controls.map(row)));
});

test("#301 PR #685 review round 3: another question between two year/month groups keeps them apart", (t) => {
  const doc = new JSDOM(`<!doctype html><body><form><h3>实习意向</h3>
    <div class="el-form-item"><label class="el-form-item__label">意向城市</label><div class="el-form-item__content"><input></div></div>
    <div class="row"><span>到岗时间</span><select><option value="">年</option></select><select><option value="">月</option></select>
      <span>实习时长</span><select><option value="">年</option></select><select><option value="">月</option></select></div>
    </form></body>`).window.document;
  t.after(() => doc.defaultView.close());
  const found = labels(scan(doc));
  assert.ok(!found.some((label) => /到岗时间（(?:开始|结束)）/.test(label)), JSON.stringify(found));
});

test("#301 PR #685 review round 3: a unit and a connector in one piece of text still join the year and month of one date", (t) => {
  const doc = new JSDOM(`<!doctype html><body><form><h3>基本信息</h3>
    <div class="row"><span>出生日期</span><select><option value="">年</option></select><span>年 /</span><select><option value="">月</option></select></div>
    </form></body>`).window.document;
  t.after(() => doc.defaultView.close());
  const result = scan(doc);
  assert.deepEqual(labels(result), ["出生日期 - 年份", "出生日期 - 月份"]);
  assert.ok(result.controls.every((control) => scanner.isBindingCurrent(control, doc, { isVisible })));
});

test("#301 PR #685 review round 3: a recorded year/month group no longer matches once its dropdowns name other units", (t) => {
  const doc = page("element-year-month-split");
  t.after(() => doc.defaultView.close());
  const dates = scan(doc).controls.filter((control) => control.group === "教育经历" && /年份|月份/.test(control.label));
  assert.ok(dates.every((control) => scanner.isBindingCurrent(control, doc, { isVisible })));
  // 同一批下拉，年、月的占位对调了：记下的「哪个是年、哪个是月」已经不对，不能照旧放行。
  const [year, month] = dates.slice(0, 2).map((control) => control.elements[0]);
  year.setAttribute("placeholder", "月");
  month.setAttribute("placeholder", "年");
  assert.equal(scanner.isBindingCurrent(dates[0], doc, { isVisible }), false);
  assert.equal(scanner.isBindingCurrent(dates[1], doc, { isVisible }), false);
});

test("#301 PR #685 review round 4: a Moka range title naming both ends stays the dates' question, not the section", (t) => {
  const doc = page("moka-range-title");
  t.after(() => doc.defaultView.close());
  for (const title of doc.querySelectorAll(".group-item-T8k2LmQ9 > .title-IWWQ0Xa4L7 span")) title.textContent = "开始和结束时间";
  const result = scan(doc);
  assert.ok(!result.controls.some((control) => control.section === "开始和结束时间"));
  assert.deepEqual(result.controls.filter((control) => control.section === "工作经历").map(row), [
    ["开始时间", "工作经历 1"], ["结束时间", "工作经历 1"], ["公司名称", "工作经历 1"], ["职位名称", "工作经历 1"],
    ["开始时间", "工作经历 2"], ["结束时间", "工作经历 2"], ["公司名称", "工作经历 2"], ["职位名称", "工作经历 2"]
  ]);
  const pickers = result.controls.filter((control) => control.rangePart);
  assert.deepEqual(pickers.slice(0, 2).map((control) => helpers.rangeDateValue("2019.09-2023.06", control.label)), ["2019.09", "2023.06"]);
  assert.ok(result.controls.every((control) => scanner.isBindingCurrent(control, doc, { isVisible })));
});

test("#301 PR #685 review round 4: start and end pickers whose placeholders are bare end words take their end under a both-ends question", (t) => {
  const picker = (part) => `<div class="ant-picker"><div class="ant-picker-input"><input readonly placeholder="${part}"></div></div>`;
  const doc = new JSDOM(`<!doctype html><body><form><h3>项目经历</h3>
    <div class="ant-form-item"><div class="ant-form-item-label"><label>项目名称</label></div><div class="ant-form-item-control"><input></div></div>
    <div class="pair"><div class="text">开始和结束时间</div>${picker("开始")}<span>-</span>${picker("结束")}</div>
    </form></body>`).window.document;
  t.after(() => doc.defaultView.close());
  const pickers = scan(doc).controls.filter((control) => control.controlKind === "date-picker");
  assert.deepEqual(pickers.map((control) => [control.label, control.rangePart, control.group]), [["开始时间", "开始", "项目经历"], ["结束时间", "结束", "项目经历"]]);
  assert.ok(pickers.every((control) => scanner.isBindingCurrent(control, doc, { isVisible })));
});

test("#301 PR #685 review round 4: a changed shared question no longer matches even though the end labels stay the same", (t) => {
  const select = (unit) => `<div class="el-select"><div class="el-input"><input readonly placeholder="${unit}" class="el-input__inner"></div></div>`;
  const picker = (part) => `<div class="ant-picker"><div class="ant-picker-input"><input readonly placeholder="${part}"></div></div>`;
  const doc = new JSDOM(`<!doctype html><body><form><h3>工作经历</h3>
    <div class="el-form-item"><label class="el-form-item__label">公司名称</label><div class="el-form-item__content"><input></div></div>
    <div class="range"><div class="text" id="q1">合同开始和结束时间</div>${select("年")}${select("月")}<span>至</span>${select("年")}${select("月")}</div>
    <div class="el-form-item"><label class="el-form-item__label">项目名称</label><div class="el-form-item__content"><input></div></div>
    <div class="pair"><div class="text" id="q2">合同开始和结束时间</div>${picker("开始时间")}<span>-</span>${picker("结束时间")}</div>
    </form></body>`).window.document;
  t.after(() => doc.defaultView.close());
  const dates = scan(doc).controls.filter((control) => control.controlKind === "custom-select" || control.controlKind === "date-picker");
  assert.equal(dates.length, 6);
  assert.ok(dates.every((control) => scanner.isBindingCurrent(control, doc, { isVisible })));
  doc.getElementById("q1").textContent = "培训开始和结束时间";
  doc.getElementById("q2").textContent = "培训开始和结束时间";
  assert.ok(dates.every((control) => !scanner.isBindingCurrent(control, doc, { isVisible })), JSON.stringify(dates.map((control) => control.label)));
});

test("#301 bindingQuestion exposes the recorded date question only for local checks", (t) => {
  const select = (unit) => `<div class="el-select"><div class="el-input"><input readonly placeholder="${unit}" class="el-input__inner"></div></div>`;
  const picker = (part) => `<div class="ant-picker"><div class="ant-picker-input"><input readonly placeholder="${part}"></div></div>`;
  const doc = new JSDOM(`<!doctype html><body><form><h3>工作经历</h3>
    <div class="el-form-item"><label class="el-form-item__label">公司名称</label><div class="el-form-item__content"><input></div></div>
    <div class="range"><div class="text">合同开始和结束时间</div>${select("年")}${select("月")}<span>至</span>${select("年")}${select("月")}</div>
    <div class="el-form-item"><label class="el-form-item__label">项目名称</label><div class="el-form-item__content"><input></div></div>
    <div class="pair"><div class="text">合同开始和结束时间</div>${picker("开始时间")}<span>-</span>${picker("结束时间")}</div>
    </form></body>`).window.document;
  t.after(() => doc.defaultView.close());
  const controls = scan(doc).controls;
  const dates = controls.filter((control) => control.controlKind === "custom-select" || control.controlKind === "date-picker");
  const normals = controls.filter((control) => control.controlKind === "text");
  assert.equal(dates.length, 6);
  assert.equal(normals.length, 2);
  assert.ok(dates.every((control) => scanner.bindingQuestion(control) === "合同开始和结束时间"));
  assert.ok(dates.every((control) => !("questionText" in control) && !("bindingQuestion" in control)));
  assert.ok(normals.every((control) => scanner.bindingQuestion(control) === ""));
  assert.equal(scanner.bindingQuestion(null), "");
  assert.equal(scanner.bindingQuestion(undefined), "");
  assert.equal(scanner.bindingQuestion({}), "");
});

test("#301 PR #685 review round 5: one year/month group followed by a present toggle is the start", (t) => {
  const doc = new JSDOM(`<!doctype html><body><form><h3>工作经历</h3>
    <div class="el-form-item"><label class="el-form-item__label">公司名称</label><div class="el-form-item__content"><input></div></div>
    <div class="row"><span>起止时间</span><select><option value="">年</option></select><select><option value="">月</option></select><span>至</span><label><input type="checkbox"> 至今</label></div>
    </form></body>`).window.document;
  t.after(() => doc.defaultView.close());
  const result = scan(doc);
  const dates = result.controls.filter((control) => control.controlKind === "select");
  assert.deepEqual(dates.map((control) => control.label), ["起止时间（开始） - 年份", "起止时间（开始） - 月份"]);
  assert.deepEqual(dates.map((control) => partOf(control.label, /年份/.test(control.label) ? "year" : "month")), ["2019", "09"]);
  assert.ok(result.controls.every((control) => scanner.isBindingCurrent(control, doc, { isVisible })));
});

test("#301 PR #685 review round 6: a question the fill reads as one end is not marked as the start", (t) => {
  const doc = new JSDOM(`<!doctype html><body><form><h3>Education</h3>
    <div class="row"><span>Graduation date</span><select><option value="">Year</option></select><select><option value="">Month</option></select><label><input type="checkbox"> 在读</label></div>
    </form></body>`).window.document;
  t.after(() => doc.defaultView.close());
  const dates = scan(doc).controls.filter((control) => control.controlKind === "select");
  assert.deepEqual(dates.map((control) => control.label), ["Graduation date - 年份", "Graduation date - 月份"]);
  assert.deepEqual(dates.map((control) => partOf(control.label, /年份/.test(control.label) ? "year" : "month")), ["2023", "06"]);
});

test("#301 PR #685 review round 6: a section heading whose note mentions time is not taken as the dates' question", (t) => {
  const doc = new JSDOM(`<!doctype html><body><form><div class="part"><h3>教育背景(按时间倒序,从最高学历填至高中)</h3>
    <div class="dates"><select><option value="">年</option></select><select><option value="">月</option></select><span>至</span>
      <select><option value="">年</option></select><select><option value="">月</option></select></div>
    <div class="el-form-item"><label class="el-form-item__label">毕业院校</label><div class="el-form-item__content"><input></div></div>
    </div></form></body>`).window.document;
  t.after(() => doc.defaultView.close());
  const result = scan(doc);
  assert.ok(!result.controls.some((control) => /教育背景/.test(control.label)), JSON.stringify(labels(result)));
  assert.match(result.controls.find((control) => control.label === "毕业院校").section, /^教育背景/);
});

test("#301 PR #685 review round 5: a present toggle named only by its aria-label still lets the year/month dropdowns group", (t) => {
  const doc = new JSDOM(`<!doctype html><body><form><h3>工作经历</h3>
    <div class="el-form-item"><label class="el-form-item__label">公司名称</label><div class="el-form-item__content"><input></div></div>
    <div class="row"><span>起止时间</span><select><option value="">年</option></select><select><option value="">月</option></select><span>至</span>
      <select><option value="">年</option></select><select><option value="">月</option></select><input type="checkbox" aria-label="至今"></div>
    </form></body>`).window.document;
  t.after(() => doc.defaultView.close());
  const dates = scan(doc).controls.filter((control) => control.controlKind === "select");
  assert.deepEqual(dates.map((control) => control.label),
    ["起止时间（开始） - 年份", "起止时间（开始） - 月份", "起止时间（结束） - 年份", "起止时间（结束） - 月份"]);
});

test("#301 PR #685 review round 3: neither scanned controls nor outline entries carry the recorded group as their own property", (t) => {
  const doc = page("element-year-month-split");
  t.after(() => doc.defaultView.close());
  const scanned = scan(doc).controls.filter((control) => /年份|月份/.test(control.label));
  const outlined = scanner.outlineControls(doc, { isVisible }).filter((control) => /年份|月份/.test(control.label));
  assert.equal(scanned.length, 12);
  assert.equal(outlined.length, 12);
  assert.ok([...scanned, ...outlined].every((control) => !Object.prototype.hasOwnProperty.call(control, "dateGroup")));
  // 核对照样能用扫描时认出的那一组。
  assert.ok(scanned.every((control) => scanner.isBindingCurrent(control, doc, { isVisible })));
});

test("#301 PR #685 review: year and month dropdowns under a labelled date question stay in the form region", (t) => {
  // 三个有题目的框在一块里，旁边一块是带 label 的「出生日期」和年、月下拉：表单区域按可靠题目算，下拉不能被当成表单外。
  const doc = new JSDOM(`<!doctype html><body><form>
    <div class="basic"><label>姓名<input></label><label>手机<input></label><label>邮箱<input></label></div>
    <div class="birth"><label class="title">出生日期</label><select><option value="">年</option></select><select><option value="">月</option></select></div>
    </form></body>`).window.document;
  t.after(() => doc.defaultView.close());
  const result = scan(doc);
  assert.deepEqual(labels(result), ["姓名", "手机", "邮箱", "出生日期 - 年份", "出生日期 - 月份"]);
  assert.equal(result.skipped.outsideForm, 0);
});

test("#301 PR #685 review round 2: the recorded year/month group is not a property of the scanned control", (t) => {
  const doc = page("month-range-heading");
  t.after(() => doc.defaultView.close());
  const dates = scan(doc).controls.filter((control) => control.controlKind === "custom-select");
  assert.equal(dates.length, 8);
  assert.ok(dates.every((control) => !("dateGroup" in control)));
  // 扫描时认出的那一组照样留给填写前核对：占位文字没了也认得出。
  for (const input of doc.querySelectorAll(".select-input")) input.removeAttribute("placeholder");
  assert.ok(dates.every((control) => scanner.isBindingCurrent(control, doc, { isVisible })));
});

test("#301 PR #685 review round 2: a year box and a month box with another question between them are not one date", (t) => {
  const doc = new JSDOM(`<!doctype html><body><form><h3>实习意向</h3>
    <div class="el-form-item"><label class="el-form-item__label">意向城市</label><div class="el-form-item__content"><input></div></div>
    <div class="row"><span>到岗时间</span><input readonly placeholder="年"><span>实习时长</span><input readonly placeholder="月"></div>
    <div class="row"><span>出生日期</span><select><option value="">年</option></select>年<select><option value="">月</option></select>月</div>
    </form></body>`).window.document;
  t.after(() => doc.defaultView.close());
  const found = labels(scan(doc));
  assert.ok(!found.some((label) => /到岗时间 - (?:年份|月份)/.test(label)), JSON.stringify(found));
  // 下拉后面跟着单位字「年」「月」的照样是一道日期题。
  assert.ok(found.includes("出生日期 - 年份") && found.includes("出生日期 - 月份"), JSON.stringify(found));
});

test("#301 PR #685 review round 2: start and end text written before each picker gives each picker its own end", (t) => {
  const picker = (part) => `<div class="ant-picker"><div class="ant-picker-input"><input readonly placeholder="${part}"></div></div>`;
  const doc = new JSDOM(`<!doctype html><body><form><h3>项目经历</h3>
    <div class="ant-form-item"><div class="ant-form-item-label"><label>项目名称</label></div><div class="ant-form-item-control"><input></div></div>
    <div class="pair"><span>开始时间</span>${picker("开始时间")}<span>至</span><span>结束时间</span>${picker("结束时间")}</div>
    </form></body>`).window.document;
  t.after(() => doc.defaultView.close());
  const pickers = scan(doc).controls.filter((control) => control.controlKind === "date-picker");
  assert.deepEqual(pickers.map((control) => [control.label, control.rangePart, control.group]), [["开始时间", "开始", "项目经历"], ["结束时间", "结束", "项目经历"]]);
});

test("#301 a run of fields only becomes records when every run repeats the same questions", (t) => {
  const doc = new JSDOM(`<!doctype html><body><form><h3>教育经历</h3><table>
    <tr><td>学校</td><td><input></td></tr><tr><td>专业</td><td><input></td></tr>
    <tr><td>学校</td><td><input></td></tr><tr><td>学位</td><td><input></td></tr>
    </table></form></body>`).window.document;
  t.after(() => doc.defaultView.close());
  assert.ok(scan(doc).controls.every((control) => !control.recordIndex));
  // 只有一轮（题目不重复）：第一题没有再出现，不算条目。
  const single = new JSDOM(`<!doctype html><body><form><h3>教育经历</h3><table>
    <tr><td>学历</td><td><input></td></tr><tr><td>毕业院校</td><td><input></td></tr><tr><td>所学专业</td><td><input></td></tr>
    </table></form></body>`).window.document;
  t.after(() => single.defaultView.close());
  assert.ok(scan(single).controls.every((control) => !control.recordIndex));
});

// #698 两个 Element 单日期框，占位都是「选择日期」，不说哪一头：前面是「起止时间」这类问一段时间、又不说哪一头的题目时，
// 按位置认第一个是开始、第二个是结束，和占位写着开始 / 结束的（结构 3）一样叫「起止时间（开始）」、记 rangePart、跟着所在经历分组。
test("#698 two pickers that only say pick a date take start and end by position under a range question", (t) => {
  const doc = page("date-pair-unsided");
  t.after(() => doc.defaultView.close());
  const result = scan(doc);
  assert.equal(result.skipped.noLabel, 0);
  const pickers = result.controls.filter((control) => control.controlKind === "date-picker");
  assert.deepEqual(pickers.map((control) => [control.label, control.rangePart, control.group]), [
    ["起止时间（开始）", "开始", "教育经历"], ["起止时间（结束）", "结束", "教育经历"],
    ["起止时间（开始）", "开始", "实习经历-1"], ["起止时间（结束）", "结束", "实习经历-1"],
    ["起止时间（开始）", "开始", "项目经历-1"], ["起止时间（结束）", "结束", "项目经历-1"]
  ]);
  // 别的题分组照旧，「起止时间」不当后面字段的区块。
  assert.deepEqual(result.controls.filter((control) => control.controlKind !== "date-picker").map(row), [
    ["学校名称", "教育经历"], ["专业", "教育经历"],
    ["公司", "实习经历-1"], ["职位", "实习经历-1"], ["描述", "实习经历-1"],
    ["项目名称", "项目经历-1"], ["描述", "项目经历-1"]
  ]);
  assert.deepEqual(pickers.map((control) => helpers.rangeDateValue("2019.09-2023.06", control.label)),
    ["2019.09", "2023.06", "2019.09", "2023.06", "2019.09", "2023.06"]);
  assert.ok(result.controls.every((control) => scanner.isBindingCurrent(control, doc, { isVisible })));
});

test("#698 a range question changed into a one-day question no longer matches the pickers paired by position", (t) => {
  const doc = page("date-pair-unsided");
  t.after(() => doc.defaultView.close());
  const pickers = scan(doc).controls.filter((control) => control.controlKind === "date-picker");
  const title = doc.querySelector(".time-field-title");
  title.lastChild.textContent = "出生日期";
  assert.deepEqual(pickers.slice(4).map((control) => scanner.isBindingCurrent(control, doc, { isVisible })), [false, false]);
  assert.ok(pickers.slice(0, 4).every((control) => scanner.isBindingCurrent(control, doc, { isVisible })));
});

const pickDate = `<div class="el-date-editor el-input el-input--prefix el-date-editor--date"><input type="text" autocomplete="off" placeholder="选择日期" class="el-input__inner"></div>`;

test("#698 two one-day questions side by side are not paired as a start and an end", (t) => {
  const doc = new JSDOM(`<!doctype html><body><form><h3>基本信息</h3>
    <div class="el-form-item"><label class="el-form-item__label">姓名</label><div class="el-form-item__content"><input></div></div>
    <div class="row"><span class="title">出生日期</span>${pickDate}<span class="title">入学日期</span>${pickDate}</div>
    <div class="row"><span class="title">实习时间</span>${pickDate}<span class="title">到岗日期</span>${pickDate}</div>
    </form></body>`).window.document;
  t.after(() => doc.defaultView.close());
  const found = labels(scan(doc));
  assert.ok(!found.some((label) => /（(?:开始|结束)）/.test(label)), JSON.stringify(found));
});

test("#698 two pickers under a question that asks for a day, not a span, are not paired by position", (t) => {
  const doc = new JSDOM(`<!doctype html><body><form><h3>求职意向</h3>
    <div class="el-form-item"><label class="el-form-item__label">意向城市</label><div class="el-form-item__content"><input></div></div>
    <div class="el-form-item"><label class="el-form-item__label">可面试日期</label><div class="el-form-item__content">${pickDate}<span>-</span>${pickDate}</div></div>
    </form></body>`).window.document;
  t.after(() => doc.defaultView.close());
  const found = labels(scan(doc));
  assert.ok(!found.some((label) => /（(?:开始|结束)）/.test(label)), JSON.stringify(found));
});

test("#698 a question naming one end keeps the existing rule for two pickers that only say pick a date", (t) => {
  const doc = new JSDOM(`<!doctype html><body><form><h3>工作经历</h3>
    <div class="el-form-item"><label class="el-form-item__label">公司名称</label><div class="el-form-item__content"><input></div></div>
    <div class="el-form-item"><label class="el-form-item__label">入职时间</label><div class="el-form-item__content">${pickDate}<span>-</span>${pickDate}</div></div>
    </form></body>`).window.document;
  t.after(() => doc.defaultView.close());
  const found = labels(scan(doc));
  assert.ok(!found.some((label) => /入职时间（(?:开始|结束)）/.test(label)), JSON.stringify(found));
});

test("#698 other span questions pair their two pickers by position too", (t) => {
  const block = (title) => `<div class="el-form-item"><label class="el-form-item__label">${title}</label><div class="el-form-item__content">${pickDate}<span>至</span>${pickDate}</div></div>`;
  const doc = new JSDOM(`<!doctype html><body><form>
    <h3>教育经历</h3><div class="el-form-item"><label class="el-form-item__label">学校</label><div class="el-form-item__content"><input></div></div>${block("在校时间")}
    <h3>实习经历</h3><div class="el-form-item"><label class="el-form-item__label">公司</label><div class="el-form-item__content"><input></div></div>${block("实习时间")}
    <h3>项目经历</h3><div class="el-form-item"><label class="el-form-item__label">项目</label><div class="el-form-item__content"><input></div></div>${block("项目时间")}
    </form></body>`).window.document;
  t.after(() => doc.defaultView.close());
  const pickers = scan(doc).controls.filter((control) => control.controlKind === "date-picker");
  assert.deepEqual(pickers.map((control) => [control.label, control.group]), [
    ["在校时间（开始）", "教育经历"], ["在校时间（结束）", "教育经历"],
    ["实习时间（开始）", "实习经历"], ["实习时间（结束）", "实习经历"],
    ["项目时间（开始）", "项目经历"], ["项目时间（结束）", "项目经历"]
  ]);
});

test("#698 a date picker and a time picker under one span question are not taken as its start and end", (t) => {
  const pickTime = `<div class="el-date-editor el-input el-input--prefix el-date-editor--time"><input type="text" autocomplete="off" placeholder="选择时间" class="el-input__inner"></div>`;
  const doc = new JSDOM(`<!doctype html><body><form><h3>社团经历</h3>
    <div class="el-form-item"><label class="el-form-item__label">社团名称</label><div class="el-form-item__content"><input></div></div>
    <div class="el-form-item"><label class="el-form-item__label">活动时间</label><div class="el-form-item__content">${pickDate}<span>-</span>${pickTime}</div></div>
    <div class="row"><span class="title">在校时间</span><input type="date"><span>-</span><input type="time"></div>
    </form></body>`).window.document;
  t.after(() => doc.defaultView.close());
  const found = labels(scan(doc));
  assert.ok(!found.some((label) => /（(?:开始|结束)）/.test(label)), JSON.stringify(found));
});

test("#698 PR #701 review: a date editor and a time editor sharing one placeholder are not taken as a start and an end", (t) => {
  const editor = (mode) => `<div class="el-date-editor el-input el-input--prefix el-date-editor--${mode}"><input type="text" autocomplete="off" placeholder="选择日期" class="el-input__inner"></div>`;
  const doc = new JSDOM(`<!doctype html><body><form><h3>社团经历</h3>
    <div class="el-form-item"><label class="el-form-item__label">社团名称</label><div class="el-form-item__content"><input></div></div>
    <div class="el-form-item"><label class="el-form-item__label">活动时间</label><div class="el-form-item__content">${editor("date")}<span>-</span>${editor("time")}</div></div>
    </form></body>`).window.document;
  t.after(() => doc.defaultView.close());
  const found = labels(scan(doc));
  assert.ok(!found.some((label) => /（(?:开始|结束)）/.test(label)), JSON.stringify(found));
});

test("#698 PR #701 review: a pair matched by position no longer matches once another question appears between the two pickers", (t) => {
  const doc = page("date-pair-unsided");
  t.after(() => doc.defaultView.close());
  const pickers = scan(doc).controls.filter((control) => control.controlKind === "date-picker");
  const internship = pickers.filter((control) => control.group === "实习经历-1");
  assert.equal(internship.length, 2);
  const title = doc.createElement("span");
  title.className = "title";
  title.textContent = "到岗日期";
  internship[1].root.before(title);
  assert.deepEqual(internship.map((control) => scanner.isBindingCurrent(control, doc, { isVisible })), [false, false]);
  assert.ok(pickers.filter((control) => control.group !== "实习经历-1").every((control) => scanner.isBindingCurrent(control, doc, { isVisible })));
});

test("#698 PR #701 review: a pair matched by position still matches after one picker's placeholder goes away", (t) => {
  const doc = page("date-pair-unsided");
  t.after(() => doc.defaultView.close());
  const pickers = scan(doc).controls.filter((control) => control.controlKind === "date-picker");
  // 有的日期框选好值以后占位文字就没了：只剩一个框有占位，照样是原来那一对。
  pickers[0].element.removeAttribute("placeholder");
  assert.ok(pickers.every((control) => scanner.isBindingCurrent(control, doc, { isVisible })));
});

test("#698 PR #701 review round 2: two pickers whose placeholders name one end are not paired by position", (t) => {
  const named = (text) => `<div class="el-date-editor el-input el-input--prefix el-date-editor--date"><input type="text" autocomplete="off" placeholder="${text}" class="el-input__inner"></div>`;
  const doc = new JSDOM(`<!doctype html><body><form><h3>教育经历</h3>
    <div class="el-form-item"><label class="el-form-item__label">学校</label><div class="el-form-item__content"><input></div></div>
    <div class="el-form-item"><label class="el-form-item__label">起止时间</label><div class="el-form-item__content">${named("入学日期")}<span>-</span>${named("入学日期")}</div></div>
    </form></body>`).window.document;
  t.after(() => doc.defaultView.close());
  const pickers = scan(doc).controls.filter((control) => control.controlKind === "date-picker");
  // 填写时题目和占位一起读（ai-helpers.js 的 questionHint）：「起止时间（结束） 入学日期」两头都有，取不出值。宁可不配。
  assert.ok(!pickers.some((control) => /（结束）/.test(control.label)), JSON.stringify(pickers.map((control) => control.label)));
  assert.ok(pickers.every((control) => helpers.rangeDateValue("2019.09-2023.06", [control.label, control.placeholder].join(" ")) !== "2019.09-2023.06"),
    JSON.stringify(pickers.map((control) => control.label)));
});

test("#698 PR #701 review round 2: a control inserted between a pair matched by position also ends the pair", (t) => {
  for (const extra of ["<input>", `<div class="el-date-editor el-input el-date-editor--month"><input type="text" aria-label="到岗日期" class="el-input__inner"></div>`]) {
    const doc = page("date-pair-unsided");
    t.after(() => doc.defaultView.close());
    const internship = scan(doc).controls.filter((control) => control.controlKind === "date-picker" && control.group === "实习经历-1");
    assert.equal(internship.length, 2);
    // 中间没有字、只多了一个控件：这一层装进了别的控件（dateScope），不再是原来那一对。
    internship[1].root.insertAdjacentHTML("beforebegin", extra);
    assert.deepEqual(internship.map((control) => scanner.isBindingCurrent(control, doc, { isVisible })), [false, false], extra);
  }
});

// #709 中信：工作经历弹窗里第一题只写「时间」，两个 Element 月份框中间没有连接字。
function citicDialog(t, section = "工作经历") {
  const month = `<div class="el-date-editor el-input el-input--small el-input--prefix el-input--suffix el-date-editor--month">
    <input type="text" autocomplete="off" name="" placeholder="请选择年月" class="el-input__inner">
    <span class="el-input__prefix"><i class="el-input__icon el-icon-date"></i></span><span class="el-input__suffix"></span></div>`;
  const item = (label, content) => `<div class="el-form-item"><label class="el-form-item__label">${label}</label>
    <div class="el-form-item__content">${content}</div></div>`;
  const doc = new JSDOM(`<!doctype html><body><div class="el-dialog__wrapper">
    <div role="dialog" aria-modal="true" aria-label="${section}" class="el-dialog">
      <div class="el-dialog__header"><span class="el-dialog__title">${section}</span>
        <button type="button" aria-label="Close" class="el-dialog__headerbtn"><i class="el-dialog__close el-icon el-icon-close"></i></button></div>
      <div class="el-dialog__body"><form class="el-form"><div class="createFormSection-right">
        <div class="el-form-item"><div class="el-form-item__content">
          ${item("时间", `<div class="block">${month}${month}</div>`)}
          ${["单位", "部门", "岗位"].map((label) => item(label, '<div class="el-input"><input type="text" class="el-input__inner"></div>')).join("")}
          ${item("职责概述", '<div class="el-textarea"><textarea class="el-textarea__inner"></textarea></div>')}
          <button disabled type="button" class="el-button el-button--text is-disabled"><span>请填写下一条</span></button>
        </div></div>
      </div></form></div>
      <div class="el-dialog__footer"><button>取消</button><button>确定</button></div>
    </div></div></body>`).window.document;
  t.after(() => doc.defaultView.close());
  return doc;
}

test("#709 month pickers under 时间 in the CITIC work dialog take opposite ends and share the other fields' group", (t) => {
  const doc = citicDialog(t);
  const { controls } = scan(doc);
  const pickers = controls.filter((control) => control.controlKind === "date-picker");
  assert.deepEqual(pickers.map((control) => [control.label, control.rangePart, control.group]), [
    ["时间（开始）", "开始", "工作经历"], ["时间（结束）", "结束", "工作经历"]
  ]);
  assert.deepEqual(controls.filter((control) => control.controlKind !== "date-picker").map(row), [
    ["单位", "工作经历"], ["部门", "工作经历"], ["岗位", "工作经历"], ["职责概述", "工作经历"]
  ]);
  assert.deepEqual(pickers.map((control) => helpers.rangeDateValue("2019.09-2023.06", control.label)), ["2019.09", "2023.06"]);
});

test("#709 a generic 时间 question outside an experience section does not pair its pickers", (t) => {
  for (const section of ["基本信息", "实习意向"]) {
    const doc = citicDialog(t, section);
    const pickers = scan(doc).controls.filter((control) => control.controlKind === "date-picker");
    assert.deepEqual(pickers.map((control) => control.rangePart), ["", ""], section);
  }
});

test("#709 both bindings expire when the shared 时间 question changes to 出生日期", (t) => {
  const doc = citicDialog(t);
  const pickers = scan(doc).controls.filter((control) => control.controlKind === "date-picker");
  const current = () => pickers.map((control) => scanner.isBindingCurrent(control, doc, { isVisible }));
  assert.deepEqual(current(), [true, true]);
  doc.querySelector(".el-form-item__label").textContent = "出生日期";
  assert.deepEqual(current(), [false, false]);
});

test("#709 only a previously paired picker may lose its placeholder", (t) => {
  const doc = citicDialog(t);
  const pickers = scan(doc).controls.filter((control) => control.controlKind === "date-picker");
  doc.querySelector(".el-date-editor input").removeAttribute("placeholder");
  assert.deepEqual(pickers.map((control) => scanner.isBindingCurrent(control, doc, { isVisible })), [true, true]);
  assert.ok(!scan(doc).controls.some((control) => control.rangePart));
});

test("#709 日期 and 年月 also pair matching inputs without placeholders in experience sections", (t) => {
  for (const [section, question] of [["教育背景", "年月"], ["社会实践", "日期"]]) {
    const doc = new JSDOM(`<!doctype html><body><form><h3>${section}</h3>
      <label>${question}</label><input type="month"><span>至</span><input type="month">
      </form></body>`).window.document;
    t.after(() => doc.defaultView.close());
    const { controls } = scan(doc);
    assert.deepEqual(controls.map(row), [[`${question}（开始）`, section], [`${question}（结束）`, section]]);
    doc.querySelector("h3").textContent = "基本信息";
    assert.deepEqual(controls.map((control) => scanner.isBindingCurrent(control, doc, { isVisible })), [false, false]);
  }
});

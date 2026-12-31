// #228 网页字段扫描：用 jsdom 跑真实 DOM。北森夹具和各类布局都不含任何输入值或个人资料。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const scanner = require("../extension/field-scan.js");
const helpers = require("../extension/ai-helpers.js");
const profileApi = require("../extension/profile-fields.js");

// jsdom 不排版：没有尺寸，也不算样式。这里只把 hidden 和行内 display:none 当成看不见。
const isVisible = (el) => !el.closest("[hidden], [style*='display: none'], [style*='display:none']");

function load(html) {
  return new JSDOM(`<!doctype html><html><body>${html}</body></html>`).window.document;
}

function scan(doc) {
  return scanner.scanPage(doc, { isVisible });
}

function labels(result) {
  return result.controls.map((control) => control.label);
}

const BEISEN = fs.readFileSync(path.join(__dirname, "fixtures", "field-scan", "beisen-application.html"), "utf8");

test("#477 an explicit question is retained when its wording equals the input placeholder", (t) => {
  const doc = load(`<form>
    <div><label for="a">姓名</label><input id="a" placeholder="姓名"></div>
    <div><input aria-label="学校" placeholder="学校"></div>
    <div><span id="q">专业</span><input aria-labelledby="q" placeholder="专业"></div>
    <div><input placeholder="请输入"></div>
    <div><label for="generic">请输入</label><input id="generic" placeholder="请输入"></div>
    <div><input aria-label="请选择" placeholder="请选择"></div>
    <div><span id="prompt">Please select</span><input aria-labelledby="prompt" placeholder="Please select"></div>
    </form>`);
  t.after(() => doc.defaultView.close());
  const result = scan(doc);
  assert.deepEqual(labels(result), ["姓名", "学校", "专业"]);
  assert.ok(result.controls.every(control => scanner.isBindingCurrent(control, doc, { isVisible })));
});

test("#570 a structured form question still counts when its input repeats it as a placeholder", (t) => {
  const doc = load(`<form>
    <div class="apply-field-Q2iJ7AtQGX string_info-UOJxKN5mtC">
      <div class="title-IWWQ0Xa4L7"><span><span>姓名</span></span></div>
      <div class="ctrl-CICMG4Fr4_"><label class="sd-Input-container-2S_vM string_info"><input placeholder="姓名"></label></div>
    </div>
    <div><div class="title">手机号：</div><input placeholder="手机号："></div>
    <div><span>手机号码</span><input placeholder="手机号码"></div>
    <div><div class="title-IWWQ0Xa4L7">请选择</div><input placeholder="请选择"></div>
  </form>`);
  t.after(() => doc.defaultView.close());
  const result = scan(doc);
  assert.deepEqual(result.controls.map(({ label, labelSource, offerable }) => [label, labelSource, offerable]), [
    ["姓名", "item", true],
    ["手机号", "item", true],
    ["", "placeholder", false]
  ]);
  assert.equal(result.skipped.noLabel, 1);
  assert.ok(result.controls.every(control => scanner.isBindingCurrent(control, doc, { isVisible })));
});

test("a repeated placeholder hint cannot replace or join the marked question", (t) => {
  const doc = load(`<form>
    <div><div class="title">专业</div><div class="label-wrap"><span>请选择学校</span></div><input placeholder="请选择学校"></div>
    <div><div class="label-wrap"><span>请选择学校</span></div><input placeholder="请选择学校"></div>
    <div><div class="title">教育背景<span>请填写学校</span></div><input placeholder="请填写学校"></div>
    <div><div class="form-label"><label>毕业时间</label><span>毕业时间未知时填写预计日期</span></div><input placeholder="毕业时间"></div>
  </form>`);
  t.after(() => doc.defaultView.close());
  assert.deepEqual(scan(doc).controls.map(({ label, labelSource }) => [label, labelSource]), [
    ["专业", "item"],
    ["", "placeholder"],
    ["教育背景", "item"],
    ["毕业时间", "item"]
  ]);
});

test("a marked placeholder example stays a hint even when the same text is shown twice", (t) => {
  const doc = load(`<form>
    <div><div class="title">YYYY-MM-DD</div><input placeholder="YYYY-MM-DD"></div>
    <div><div class="title">example@example.test</div><input placeholder="example@example.test"></div>
    <div><div class="title">男／女</div><input placeholder="男／女"></div>
    <div><div class="title">示例：北京大学</div><input placeholder="示例：北京大学"></div>
    <div><div class="title">搜索学校</div><input placeholder="搜索学校"></div>
  </form>`);
  t.after(() => doc.defaultView.close());
  const result = scan(doc);
  assert.deepEqual(result.controls.map(({ labelSource, offerable }) => [labelSource, offerable]), [
    ["placeholder", false], ["placeholder", false], ["placeholder", false], ["placeholder", false]
  ]);
  assert.equal(result.skipped.siteSearch, 1);
});

test("#479 only an id that is unique in its document becomes a redraw anchor", (t) => {
  const doc = load(`<form>
    <div><label for="name">姓名</label><input id="name" name="name"></div>
    <div><label for="school">学校</label><input id="school"></div>
    <div><label for="school">学校</label><input id="school"></div>
    </form>`);
  t.after(() => doc.defaultView.close());
  const anchors = Object.fromEntries(scan(doc).controls.map((control) => [`${control.label}${control.repeatIndex || ""}`, control.anchorId]));
  assert.deepEqual(anchors, { 姓名: "name", 学校1: "", 学校2: "" });
});

test("Beisen form: header search is not taken for 面试站点, and each dropdown is one field with its own title", () => {
  const doc = new JSDOM(BEISEN).window.document;
  const result = scan(doc);
  const search = doc.querySelector(".search-input");

  assert.equal(result.controls.some((control) => control.elements.includes(search)), false, "页头搜索不进字段");
  assert.equal(result.skipped.pageChrome, 1);
  assert.deepEqual(result.controls.filter((control) => control.label === "面试站点").map((control) => control.controlKind), ["custom-select"]);
  assert.deepEqual(result.controls.filter((control) => control.label === "意向工作地点").map((control) => control.controlKind), ["custom-select"]);
  // 下拉弹层里的搜索框属于面试站点那个下拉，不另算字段。
  const filter = doc.querySelector(".bs-select-filter");
  assert.equal(result.controls.some((control) => control.elements.includes(filter)), false);
});

test("Beisen form: every scanned field's binding holds right after the scan", () => {
  const doc = new JSDOM(BEISEN).window.document;
  const result = scan(doc);
  assert.ok(result.controls.length > 0);
  for (const control of result.controls) {
    assert.equal(scanner.isBindingCurrent(control, doc, { isVisible }), true, control.label);
  }
});

test("Beisen form: description boxes keep their real questions instead of 0/2000 and 0/4000", () => {
  const result = scan(new JSDOM(BEISEN).window.document);
  const textareas = result.controls.filter((control) => control.controlKind === "textarea");

  assert.deepEqual(textareas.map((control) => control.label), [
    "获奖/专利描述",
    "实践描述",
    "在校期间是否有补考、重修情况？如有，请列出具体科目、次数以及当时的原因说明",
    "请简要描述你的个人优缺点"
  ]);
  for (const control of result.controls) {
    assert.doesNotMatch(control.label, /^\d+\/\d+$|^请选择$|^请输入$|必填/, `不是字段名：${control.label}`);
  }
  // 两个附加问题不会因为同名被合并成一条。
  const offers = result.controls.map((control) => control.offerLabel);
  assert.equal(new Set(offers).size, offers.length);
});

test("Beisen form: section titles with generated class names are found, so repeated 名称 / 获得时间 are told apart", () => {
  const result = scan(new JSDOM(BEISEN).window.document);
  const byLabel = (label) => result.controls.filter((control) => control.label === label);

  assert.deepEqual(byLabel("名称").map((control) => control.offerLabel), ["论文/专著-名称", "学生工作经历-名称"]);
  assert.deepEqual(byLabel("获得时间").map((control) => control.offerLabel), ["获奖/专利-获得时间", "证书-获得时间"]);
  assert.deepEqual(byLabel("开始时间").map((control) => control.group), ["教育经历", "学生工作经历"]);
  // 结束时间外面多包了两层、旁边还有「至今」：仍归学生工作经历。
  assert.deepEqual(byLabel("结束时间").map((control) => control.group), ["教育经历", "学生工作经历"]);
  // 没有 input 的「是否为海外留学经历」只是一行文字，不能被当成后面字段的区块标题。
  assert.equal(result.controls.some((control) => control.group === "是否为海外留学经历"), false);
  const long = result.controls.find((control) => control.label.startsWith("在校期间"));
  assert.equal(long.offerLabel, long.label);
  assert.ok(long.label.length > 30);
});

test("Beisen form: 加到我的信息 offers only single-value questions, never fields inside experience sections", () => {
  const result = scan(new JSDOM(BEISEN).window.document);
  const stats = {};
  const candidates = result.controls.filter((control) => control.offerable).map((control) => ({
    label: control.offerLabel, title: control.label, section: control.section, sectionRepeatable: control.sectionRepeatable,
    inputType: control.controlKind === "checkbox" ? "checkbox" : "text"
  }));
  assert.deepEqual(profileApi.pickUnansweredLabels(candidates, profileApi.knownFieldKeys({}, []), undefined, stats), [
    "面试站点",
    "意向工作地点",
    "班级排名",
    "在校期间是否有补考、重修情况？如有，请列出具体科目、次数以及当时的原因说明",
    "请简要描述你的个人优缺点"
  ]);
  assert.equal(stats.entry, 18);
});

test("an unclassed section title is the top line before a group of fields, not the description under it", () => {
  const doc = load(`
    <div class="a1"><div class="x9">项目经历</div><div class="y7">最多填写三段</div>
      <div class="z3"><div class="row"><span class="t">项目名称</span><input></div><div class="row"><span class="t">项目描述</span><textarea></textarea></div></div></div>
    <div class="a1"><div class="x9">其他信息</div>
      <div class="z3"><div class="row"><span class="t">项目名称</span><input></div><div class="row"><span class="t">期望薪资</span><input></div></div></div>`);
  const result = scan(doc);
  assert.deepEqual(result.controls.map((control) => control.group), ["项目经历", "项目经历", "其他信息", "其他信息"]);
  assert.deepEqual(result.controls.map((control) => control.offerLabel), ["项目经历-项目名称", "项目描述", "其他信息-项目名称", "期望薪资"]);
});

test("a section with an 添加 button, or the same title twice, is a repeatable list", () => {
  const doc = load(`
    <div class="sec"><div class="x9">学术活动</div>
      <div class="body"><div class="row"><span class="t">活动名称</span><input></div><div class="row"><span class="t">举办单位</span><input></div></div>
      <span class="add">+ 添加</span></div>
    <div class="sec"><div class="x9">志愿服务</div>
      <div class="body"><div class="entry"><div class="row"><span class="t">服务内容</span><input></div><div class="row"><span class="t">时长</span><input></div></div>
        <div class="entry"><div class="row"><span class="t">服务内容</span><input></div><div class="row"><span class="t">时长</span><input></div></div></div></div>
    <div class="sec"><div class="x9">补充信息</div>
      <div class="body"><div class="row"><span class="t">期望薪资</span><input></div><div class="row"><span class="t">到岗时间</span><input></div></div></div>`);
  const result = scan(doc);
  assert.deepEqual(result.controls.map((control) => [control.group.replace(/ \d$/, ""), control.sectionRepeatable]), [
    ["学术活动", true], ["学术活动", true],
    ["志愿服务", true], ["志愿服务", true], ["志愿服务", true], ["志愿服务", true],
    ["补充信息", false], ["补充信息", false]
  ]);
});

test("a header search without recognisable page-chrome markup is still left out", () => {
  const doc = load(`
    <div class="top"><div class="box"><input type="text" placeholder="搜索职位"><span>搜索</span></div></div>
    <div class="form">
      <div class="row"><label>姓名</label><input type="text"></div>
      <div class="row"><label>邮箱</label><input type="text"></div>
      <div class="row"><label>毕业院校</label><input type="text"></div>
    </div>`);
  const result = scan(doc);
  assert.deepEqual(labels(result), ["姓名", "邮箱", "毕业院校"]);
  assert.equal(result.skipped.siteSearch + result.skipped.outsideForm, 1);
});

test("a search-styled input that is part of a dropdown is kept as that dropdown, not dropped as site search", () => {
  const doc = load(`
    <div class="item"><div class="item-label">毕业院校</div>
      <div class="ant-select"><div class="ant-select-selector">
        <span class="ant-select-selection-search"><input type="search" role="combobox" aria-haspopup="listbox" aria-controls="list-1"></span>
        <span class="ant-select-selection-placeholder">请选择</span></div></div></div>
    <div class="item"><div class="item-label">专业</div><input type="text"></div>
    <div class="ant-select-dropdown" id="list-1"><input type="text" placeholder="搜索"><div role="option">示例选项</div></div>`);
  const result = scan(doc);
  assert.deepEqual(result.controls.map((control) => [control.label, control.controlKind]), [["毕业院校", "custom-select"], ["专业", "text"]]);
  assert.equal(result.skipped.popup, 1);
});

test("a dropdown's inline filter input merges into the dropdown even without popup markup", () => {
  const doc = load(`
    <div class="field"><span class="field-title">意向城市</span>
      <div class="city-select"><input type="text" readonly placeholder="请选择"><div class="panel"><input type="text" placeholder="输入城市名"></div></div></div>
    <div class="field"><span class="field-title">期望薪资</span><input type="text"></div>`);
  const result = scan(doc);
  assert.deepEqual(labels(result), ["意向城市", "期望薪资"]);
  assert.equal(result.controls[0].elements.length, 2);
  assert.equal(result.skipped.merged, 1);
});

test("same-titled fields whose section cannot be found are not offered with a bare number", () => {
  const doc = load(`
    <div class="blk"><div class="blk-hd">x</div>
      <div class="row"><div class="label">名称</div><input></div>
      <div class="row"><div class="label">开始时间</div><input></div></div>
    <div class="blk">
      <div class="row"><div class="label">名称</div><input></div>
      <div class="row"><div class="label">开始时间</div><input></div>
      <div class="row"><div class="label">证书种类</div><input></div></div>`);
  const result = scan(doc);
  assert.deepEqual(result.controls.map((control) => [control.label, control.offerable, control.offerLabel]), [
    ["名称", false, ""], ["开始时间", false, ""], ["名称", false, ""], ["开始时间", false, ""], ["证书种类", true, "证书种类"]
  ]);
  assert.equal(result.skipped.ambiguous, 4);
  // 仍可一键填写：只是不进「加到我的信息」。
  assert.equal(result.controls.length, 5);
});

test("explicit associations win: label[for], wrapping label, aria-labelledby and aria-label", () => {
  const doc = load(`
    <div><label for="a">手机号码</label><span>0/11</span><input id="a"></div>
    <div><label>电子邮箱 <input id="b"></label></div>
    <div><span id="t">家庭住址</span><span class="hint">请填写详细地址</span><input aria-labelledby="t"></div>
    <div><span>无关前文</span><input aria-label="紧急联系人"></div>
    <div><span>籍贯</span><input aria-label="请选择"></div>`);
  const result = scan(doc);
  assert.deepEqual(result.controls.map((control) => [control.label, control.labelSource]), [
    ["手机号码", "explicit"], ["电子邮箱", "explicit"], ["家庭住址", "explicit"], ["紧急联系人", "explicit"], ["籍贯", "item-text"]
  ]);
});

test("table layouts: the cell before the control, or the column header for repeated rows", () => {
  const doc = load(`
    <table><tr><th>姓名</th><td><input></td><th>性别</th><td><select><option>男</option><option>女</option></select></td></tr></table>
    <h3>家庭成员</h3>
    <table>
      <thead><tr><th>称谓</th><th>工作单位</th></tr></thead>
      <tbody><tr><td><input></td><td><input></td></tr><tr><td><input></td><td><input></td></tr></tbody>
    </table>`);
  const result = scan(doc);
  assert.deepEqual(labels(result), ["姓名", "性别", "称谓", "工作单位", "称谓", "工作单位"]);
  assert.deepEqual(result.controls.slice(2).map((control) => control.offerLabel),
    ["家庭成员-称谓", "家庭成员-工作单位", "家庭成员-称谓", "家庭成员-工作单位"]);
  assert.deepEqual(result.controls.slice(2).map((control) => control.group), ["家庭成员 1", "家庭成员 1", "家庭成员 2", "家庭成员 2"]);
});

test("inline sibling text only labels the next control and never crosses another control", () => {
  const doc = load(`<div>姓名：<input> <span>0/20</span> 性别：<select><option>男</option></select><input></div>`);
  const result = scan(doc);
  // 第三个框前面紧挨着的是另一个控件：没有自己的题目，跳过。
  assert.deepEqual(labels(result), ["姓名", "性别"]);
  assert.equal(result.skipped.noLabel, 1);
});

test("controls without a reliable title are skipped; a descriptive placeholder can be filled but is never offered", () => {
  const doc = load(`
    <div class="grid"><input placeholder="请选择"><input placeholder="请输入手机号码"></div>
    <div class="grid"><div class="title">兴趣爱好</div><input></div>`);
  const result = scan(doc);
  assert.deepEqual(result.controls.map((control) => [control.label, control.labelSource, control.offerable]), [
    ["", "placeholder", false], ["兴趣爱好", "item", true]
  ]);
  assert.equal(result.skipped.noLabel, 1);
});

test("help text, counters and validation errors are never field names", () => {
  const doc = load(`
    <div class="q"><div class="q-title">自我评价</div><div class="q-desc">不超过 500 字</div>
      <textarea placeholder="请输入"></textarea><span>还可输入500字</span><div class="el-form-item__error">自我评价不能为空</div></div>
    <div class="q"><textarea></textarea><span class="word-count">0/500</span><div role="alert">请填写此项</div></div>`);
  const result = scan(doc);
  assert.deepEqual(labels(result), ["自我评价"]);
});

test("disabled controls bound their own row but are not filled, and editable text is never read as a title", () => {
  const doc = load(`
    <div class="row"><div class="label">证件类型</div><select disabled><option>身份证</option></select></div>
    <div class="row"><div contenteditable="true">用户自己写的一段话</div><input></div>
    <div class="row"><div class="label">备注</div><input></div>`);
  const result = scan(doc);
  assert.deepEqual(labels(result), ["备注"]);
});

test("radio groups take the question, not an option, and same-named groups in repeated entries stay apart", () => {
  const doc = load(`
    <fieldset><legend>政治面貌</legend><label><input type="radio" name="p" value="1">党员</label><label><input type="radio" name="p" value="2">群众</label></fieldset>
    <div class="entry"><div class="label">是否在读</div><label><input type="radio" name="s" value="y">是</label><label><input type="radio" name="s" value="n">否</label><input placeholder="学校名称"></div>
    <div class="entry"><div class="label">是否在读</div><label><input type="radio" name="s" value="y">是</label><label><input type="radio" name="s" value="n">否</label><input placeholder="学校名称"></div>`);
  const result = scan(doc);
  const radios = result.controls.filter((control) => control.kind === "radio");
  assert.deepEqual(radios.map((control) => [control.label, control.elements.length]), [["政治面貌", 2], ["是否在读", 2], ["是否在读", 2]]);
  assert.ok(radios.every((control) => scanner.isBindingCurrent(control, doc, { isVisible })), "刚扫描完的对应关系应当成立");
});

// #301 #418 南航（ant-design-vue 1.7.8）的是/否题：Radio.Group 不传 name 时每个 input 的 name 都是空的，组上也没有 role。
// antd 3.26 / 4.24 / 5.21（React）一样。结构照 2026-10-31 在 Chromium 里跑真组件看到的写。
test("antd radio groups without a name are one question each, titled by their form item", () => {
  const radio = (value, text, cls = "ant-radio") => `<label class="${cls}-wrapper"><span class="${cls}"><input type="radio" class="${cls}-input" value="${value}"><span class="${cls}-inner"></span></span><span> ${text} </span></label>`;
  const vue1 = (id, title) => `<div class="ant-row ant-form-item"><div class="ant-col ant-form-item-label"><label for="${id}" title="${title}" class="ant-form-item-required">${title}</label></div>`
    + `<div class="ant-col ant-form-item-control-wrapper"><div class="ant-form-item-control"><span class="ant-form-item-children">`
    + `<div class="ant-radio-group ant-radio-group-outline ant-radio-group-default" id="${id}">${radio("Y", "是")}${radio("N", "否")}</div></span><!----></div></div></div>`;
  const antd5 = (id, title, group, cls) => `<div class="ant-form-item"><div class="ant-row ant-form-item-row"><div class="ant-col ant-form-item-label"><label for="${id}" title="${title}">${title}</label></div>`
    + `<div class="ant-col ant-form-item-control"><div class="ant-form-item-control-input"><div class="ant-form-item-control-input-content">`
    + `<div class="ant-radio-group ${group}" id="${id}">${radio("Y", "是", cls)}${radio("N", "否", cls)}</div></div></div></div></div></div>`;
  const doc = load(`<form class="ant-form ant-form-vertical">${vue1("basicForm_infection", "是否患有传染性疾病")}${vue1("basicForm_colorBlindness", "是否色盲色弱")}`
    + `${antd5("basic_party", "是否党员", "ant-radio-group-solid", "ant-radio-button")}${antd5("basic_relative", "是否有亲属在本公司", "ant-radio-group-outline", "ant-radio")}</form>`);
  const result = scan(doc);
  const radios = result.controls.filter((control) => control.kind === "radio");
  assert.deepEqual(radios.map((control) => [control.label, control.elements.length]),
    [["是否患有传染性疾病", 2], ["是否色盲色弱", 2], ["是否党员", 2], ["是否有亲属在本公司", 2]]);
  assert.equal(result.skipped.noLabel, 0);
  assert.ok(radios.every((control) => new Set(control.elements.map((el) => el.closest(".ant-radio-group"))).size === 1), "每组只装自己组里的选项");
  assert.ok(radios.every((control) => scanner.isBindingCurrent(control, doc, { isVisible })), "刚扫描完的对应关系应当成立");
});

test("a range date picker yields a start and an end field under one title", () => {
  const doc = load(`
    <div class="row"><label class="row-label">在校时间</label>
      <div class="el-date-editor el-range-editor"><input placeholder="开始日期"><span>至</span><input placeholder="结束日期"></div></div>`);
  const result = scan(doc);
  assert.deepEqual(result.controls.map((control) => [control.label, control.controlKind, control.pickerType]), [
    ["在校时间（开始）", "date-picker", "element"], ["在校时间（结束）", "date-picker", "element"]
  ]);
});

test("a binding goes stale when the page re-renders, moves the control, adds a control or changes the title", () => {
  const doc = load(`
    <div class="row" id="r1"><div class="label">期望薪资</div><input id="i1"></div>
    <div class="row" id="r2"><div class="label">到岗时间</div><input id="i2"></div>
    <div class="row" id="r3"><div class="label">职业规划</div><textarea id="i3"></textarea></div>
    <div class="row" id="r4"><div class="label">兴趣爱好</div><input id="i4"></div>`);
  const [salary, start, plan, hobby] = scan(doc).controls;
  assert.ok([salary, start, plan, hobby].every((control) => scanner.isBindingCurrent(control, doc, { isVisible })));
  const current = (control) => scanner.isBindingCurrent(control, doc, { isVisible });
  assert.equal(current(salary), true);

  doc.getElementById("r1").replaceWith(doc.getElementById("r1").cloneNode(true));
  assert.equal(current(salary), false, "重渲染后的新节点不是原来那个控件");

  doc.getElementById("r4").appendChild(doc.getElementById("i2"));
  assert.equal(current(start), false, "控件被挪到了别的题目下");
  assert.equal(current(hobby), false, "原来的表单项混进了别的控件");

  doc.querySelector("#r3 .label").textContent = "实习经历";
  assert.equal(current(plan), false, "题目变了");
});

test("a dynamically expanded entry is picked up by a fresh scan and labelled on its own", () => {
  const doc = load(`
    <div class="module"><div class="module-title">实习经历</div>
      <div class="entry"><div class="label">公司名称</div><input></div>
      <div class="entry" hidden><div class="label">公司名称</div><input></div></div>`);
  assert.deepEqual(scan(doc).controls.map((control) => control.offerLabel), ["公司名称"]);
  doc.querySelector("[hidden]").removeAttribute("hidden");
  assert.deepEqual(scan(doc).controls.map((control) => control.offerLabel), ["实习经历-公司名称", "实习经历-公司名称"]);
});

test("a selected custom dropdown reports that it has a value without exposing it", () => {
  const doc = load(`
    <div class="row"><div class="label">面试站点</div><div class="bs-select"><span class="bs-select-placeholder">请选择</span><input readonly></div></div>
    <div class="row"><div class="label">意向城市</div><div class="bs-select"><span class="bs-select-value">示例城市</span><input readonly></div></div>`);
  const [empty, chosen] = scan(doc).controls;
  assert.equal(scanner.hasDisplayedValue(empty, { isVisible }), false);
  assert.equal(scanner.hasDisplayedValue(chosen, { isVisible }), true);
});

test("labelForElement gives a single control its title for sensitive-field checks", () => {
  const doc = load(`<div class="row"><div class="label">短信验证码</div><input id="otp"><span>0/6</span></div><div class="row"><input id="bare"></div>`);
  assert.equal(scanner.labelForElement(doc.getElementById("otp")), "短信验证码");
  assert.equal(scanner.labelForElement(doc.getElementById("bare")), "");
});

test("a section title does not turn 地址 or QQ into a phone field for local rules", () => {
  const formFields = [
    { fieldId: "a", label: "家庭住址", group: "联系方式", inputType: "text", options: [] },
    { fieldId: "b", label: "QQ", group: "联系方式", inputType: "text", options: [] },
    { fieldId: "c", label: "手机号码", group: "联系方式", inputType: "text", options: [] }
  ];
  const matches = helpers.buildRuleBasedMatches(formFields, [{ group: "基本信息", key: "手机", value: "13800000000" }]);
  assert.deepEqual(matches.map((match) => match.fieldId), ["c"]);
});

test("#528 a sub-table with header cells does not drop the rest of the page's plain rows as outsideForm", () => {
  const basicRows = ["姓名", "性别", "出生日期", "民族", "籍贯", "政治面貌", "手机号码", "电子邮箱"]
    .map((label) => `<div class="row"><span class="t">${label}</span><input type="text"></div>`).join("");
  const tableRows = Array.from({ length: 4 }, () => "<tr><td><input></td><td><input></td></tr>").join("");
  const doc = load(`
    <div class="top"><div class="box"><input type="text" placeholder="搜索职位"><span>搜索</span></div></div>
    <div class="page">
      <h3>基本信息</h3>${basicRows}
      <h3>工作经历</h3>
      <table><thead><tr><th>公司</th><th>职位</th></tr></thead><tbody>${tableRows}</tbody></table>
    </div>`);
  const result = scan(doc);
  assert.equal(result.controls.length, 16);
  assert.equal(result.skipped.outsideForm, 0);
  assert.equal(result.skipped.siteSearch, 1);
  assert.deepEqual(labels(result).slice(0, 8), ["姓名", "性别", "出生日期", "民族", "籍贯", "政治面貌", "手机号码", "电子邮箱"]);

  // 区域外若是无标签（仅占位符）的零散输入框，即使有 3 个也照旧按 outsideForm 丢弃，不把区域扩出去。
  const strayDoc = load(`
    <div class="sidebar">
      <input type="text" placeholder="请输入邀请码">
      <input type="text" placeholder="请输入编号">
      <input type="text" placeholder="请输入备注">
    </div>
    <form class="main-form">
      <div><label for="f1">姓名</label><input id="f1" type="text"></div>
      <div><label for="f2">邮箱</label><input id="f2" type="text"></div>
      <div><label for="f3">毕业院校</label><input id="f3" type="text"></div>
    </form>`);
  const strayResult = scan(strayDoc);
  assert.deepEqual(labels(strayResult), ["姓名", "邮箱", "毕业院校"]);
  assert.equal(strayResult.skipped.outsideForm, 3);
});

test("the content script loads the scanner before content.js", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "extension", "manifest.json"), "utf8"));
  const scripts = manifest.content_scripts[0].js;
  assert.ok(scripts.includes("field-scan.js"));
  assert.ok(scripts.indexOf("field-scan.js") < scripts.indexOf("content.js"));
});

// #301 飞书招聘（字节校招投递页）：一格里拼着几个控件时，题目属于里面的文字框，前缀下拉不单独填。
const FEISHU = fs.readFileSync(path.join(__dirname, "fixtures", "field-scan", "feishu-campus-apply.html"), "utf8");

test("#301 Feishu form: a prefix select plus number box shares one question, and the prefix select is not filled", (t) => {
  const doc = new JSDOM(FEISHU).window.document;
  t.after(() => doc.defaultView.close());
  const result = scan(doc);
  assert.deepEqual(labels(result), ["手机号码", "个人证件", "期望工作地点", "起止时间（开始）", "起止时间（结束）", "学历", "学校名称"]);
  const phone = result.controls.find((control) => control.label === "手机号码");
  assert.equal(phone.controlKind, "text");
  assert.equal(phone.element.getAttribute("data-form-field-id"), "mobile", "the number box, not the +86 select");
  assert.equal(result.skipped.noLabel, 0);
  assert.equal(result.skipped.merged, 2, "the two prefix selects are counted as merged, not as unlabelled");
  assert.ok(result.controls.every((control) => !control.elements.some((el) => el.closest(".ud__input-group > .ud__select"))));
  // #781 深层嵌套的 .ud__select 多选（期望工作地点）与可编辑学校框（学校名称）根元素都精确归一到 .ud__select。
  const city = result.controls.find((control) => control.label === "期望工作地点");
  const school = result.controls.find((control) => control.label === "学校名称");
  assert.equal(city.controlKind, "custom-select");
  assert.equal(city.root.classList.contains("ud__select"), true, city.root.className);
  assert.equal(school.controlKind, "custom-select");
  assert.equal(school.root.classList.contains("ud__select"), true, school.root.className);
});

test("#781 deep .ud__select nesting beyond 5 levels still pins root to .ud__select", (t) => {
  const doc = load(`<form><div class="ud-formily-item"><div class="ud-formily-item-label"><label>毕业院校</label></div>
    <div class="ud-formily-item-control"><div class="ud__select"><div class="wrap-1"><div class="wrap-2"><div class="ud__input">
      <label class="ud__input-input-wrap"><div class="ud__input-input__placeholder__wrapper"><input class="ud__native-input"></div></label>
    </div></div></div></div></div></div></form>`);
  t.after(() => doc.defaultView.close());
  const [school] = scan(doc).controls;
  assert.equal(school.label, "毕业院校");
  assert.equal(school.controlKind, "custom-select");
  assert.equal(school.root.classList.contains("ud__select"), true, school.root.className);
});

test("#301 Feishu form: the range date picker is two boxes, and the field description is not taken as the question", (t) => {
  const doc = new JSDOM(FEISHU).window.document;
  t.after(() => doc.defaultView.close());
  const result = scan(doc);
  const parts = result.controls.filter((control) => control.controlKind === "date-picker");
  assert.deepEqual(parts.map((control) => [control.label, control.rangePart]), [["起止时间（开始）", "开始"], ["起止时间（结束）", "结束"]]);
  assert.equal(parts[0].root, parts[1].root);
});

test("#301 a number box with a unit select after it is one question, and a number plus verification-code box is left to the part rule", (t) => {
  const doc = load(`<form>
    <div class="row"><label class="title">期望薪资</label><div class="group"><input class="num"><div class="unit-select"><input role="combobox" readonly><span>万/年</span></div></div></div>
    <div class="row"><div class="group"><input class="a"><input class="b"></div></div>
    </form>`);
  t.after(() => doc.defaultView.close());
  const result = scan(doc);
  const salary = result.controls.filter((control) => control.label === "期望薪资");
  assert.equal(salary.length, 1);
  assert.equal(salary[0].element.className, "num");
  assert.equal(result.skipped.merged, 1);
  assert.equal(result.skipped.noLabel, 2, "two unlabelled boxes with no question text stay unlabelled");
});

test("#301 中铁 生源地: three side-by-side selects under one question are named by their own placeholder option", (t) => {
  const doc = load(`<form><div class="basic_table"><h3>用户基本信息</h3><ul class="basic_per">
    <li><p><span></span>姓&nbsp;&nbsp;名：</p><input type="text" name="name"></li>
    <li><p><span></span>生&nbsp;源&nbsp;地：</p><ul class="originOfStudent">
      <li><select name="province"><option value="">省级</option><option value="北京市">北京市</option></select></li>
      <li><select name="city"><option value="">市级</option></select></li>
      <li><select name="county"><option value="">县级</option></select></li></ul></li>
    <li><p><span></span>手&nbsp;机&nbsp;号&nbsp;码：</p><input type="text" name="phone" maxlength="11"></li></ul></div></form>`);
  t.after(() => doc.defaultView.close());
  const result = scan(doc);
  assert.deepEqual(labels(result), ["姓 名", "生 源 地 - 省", "生 源 地 - 市", "生 源 地 - 区县", "手 机 号 码"]);
  assert.equal(result.skipped.noLabel, 0);
  assert.ok(result.controls.every((control) => !control.repeatIndex), "the three parts are not taken as repeated records");
  // 选了省以后网站重新生成市的选项，提示项变成「请选择」：题目不变，填市之前的核对照样通过。
  const city = result.controls.find((control) => control.label === "生 源 地 - 市");
  doc.querySelector("select[name=city]").innerHTML = `<option value="">请选择</option><option value="南通市">南通市</option>`;
  assert.equal(scanner.isBindingCurrent(city, doc, { isVisible }), true);
});

test("#301 side-by-side selects without region names fall back to their placeholder option", (t) => {
  const doc = load(`<form><ul><li><p>出生日期：</p><ul><li><select name="y"><option value="">年</option></select></li>
    <li><select name="m"><option value="">月</option></select></li></ul></li><li><p>姓名：</p><input></li></ul></form>`);
  t.after(() => doc.defaultView.close());
  assert.deepEqual(labels(scan(doc)), ["出生日期 - 年份", "出生日期 - 月份", "姓名"]);
});

// PR #540 审查（B1/C1/A6）：name、id 认不出省市县时，名字取自提示项，选了省以后市的提示项会换。认出的名字记在控件上，核对时不重读。
test("#540 side-by-side selects named by their placeholder keep their name after the site regenerates the options", (t) => {
  const doc = load(`<form><ul><li><p>生源地：</p><ul>
    <li><select name="sel1"><option value="">省级</option><option value="江苏省">江苏省</option></select></li>
    <li><select name="sel2"><option value="">市级</option></select></li>
    <li><select name="sel3"><option value="">县级</option></select></li></ul></li></ul></form>`);
  t.after(() => doc.defaultView.close());
  const result = scan(doc);
  assert.deepEqual(labels(result), ["生源地 - 省级", "生源地 - 市级", "生源地 - 县级"]);
  const [province, city, county] = result.controls;
  // 市的提示项换成「请选择」（名字读不出来），县的换成另一种说法（「请选择县」会读成「县」）：都还是原来的题目。
  doc.querySelector("select[name=sel2]").innerHTML = `<option value="">请选择</option><option value="南通市">南通市</option>`;
  doc.querySelector("select[name=sel3]").innerHTML = `<option value="">请选择县</option>`;
  assert.equal(scanner.isBindingCurrent(city, doc, { isVisible }), true);
  assert.equal(scanner.isBindingCurrent(county, doc, { isVisible }), true);
  assert.equal(scanner.isBindingCurrent(province, doc, { isVisible }), true);
  // 题目本身变了仍然要认出来。
  doc.querySelector("p").textContent = "出生地：";
  assert.equal(scanner.isBindingCurrent(city, doc, { isVisible }), false);
});

test("#540 region names are matched as whole words: approver, capacity and textarea are not 省, 市 or 区县", (t) => {
  const doc = load(`<form><ul><li><p>出生日期：</p><ul>
    <li><select name="approver"><option value="">年</option></select></li>
    <li><select name="capacity"><option value="">月</option></select></li>
    <li><select id="textarea"><option value="">日</option></select></li></ul></li></ul></form>`);
  t.after(() => doc.defaultView.close());
  assert.deepEqual(labels(scan(doc)), ["出生日期 - 年份", "出生日期 - 月份", "出生日期 - 日"]);
});

test("#540 province, cityId and area_code are still recognised as 省, 市 and 区县", (t) => {
  const doc = load(`<form><ul><li><p>现居地：</p><ul>
    <li><select name="province"><option value="">请选择</option></select></li>
    <li><select name="cityId"><option value="">请选择</option></select></li>
    <li><select name="area_code"><option value="">请选择</option></select></li></ul></li></ul></form>`);
  t.after(() => doc.defaultView.close());
  assert.deepEqual(labels(scan(doc)), ["现居地 - 省", "现居地 - 市", "现居地 - 区县"]);
});

test("#301 side-by-side selects without telling placeholders stay unlabelled", (t) => {
  const doc = load(`<form><ul><li><p>地址：</p><ul><li><select><option value="">请选择</option></select></li>
    <li><select><option value="">请选择</option></select></li></ul></li><li><p>姓名：</p><input></li></ul></form>`);
  t.after(() => doc.defaultView.close());
  assert.equal(scan(doc).skipped.noLabel, 2);
});

test("#301 小米: a component's own English aria-label is not the question, and a note beside the <label> is not part of it", (t) => {
  const doc = load(`<form>
    <div class="atsx-form-item"><div class="atsx-form-item-label"><label>期望工作地点</label></div>
      <div class="atsx-form-item-control"><div class="atsx-select"><input class="atsx-select-search__field" aria-label="filter select" aria-autocomplete="list"></div></div></div>
    <div class="atsx-form-item"><div class="atsx-col atsx-form-item-label"><label for="p"><div class="customResumeForm-fieldName">专业</div><div class="customResumeForm-fieldName-desc"></div></label>
      <div style="color: gray">请填写主修专业的全称</div></div><div class="atsx-form-item-control"><input id="x"></div></div>
    </form>`);
  t.after(() => doc.defaultView.close());
  assert.deepEqual(labels(scan(doc)), ["期望工作地点", "专业"]);
});

// 替身用 ant- 前缀：小米真站是换了前缀的 atsx-，由 antd-prefix.js 按页面展开（见 antd-prefix.test.js）。
test("#301 小米: the year-month period picker with one hidden input becomes a start and an end field", (t) => {
  const label = `<div class="ant-date-picker-period-month-label"><span>YYYY</span><span>-</span><span>MM</span></div>`;
  const doc = load(`<form><div class="ant-form-item"><div class="ant-form-item-label"><label>起止时间</label></div>
    <div class="ant-form-item-control"><div class="ant-date-picker ant-date-picker-period-month">${label}<div class="ant-date-picker-period-line"></div>${label}
    <input class="ant-date-picker-period-hidden-input"></div></div></div>
    <div class="ant-form-item"><div class="ant-form-item-label"><label for="n">姓名</label></div><input id="n" class="ant-input"></div></form>`);
  t.after(() => doc.defaultView.close());
  const result = scan(doc);
  const parts = result.controls.filter((control) => control.controlKind === "date-picker");
  assert.deepEqual(parts.map((control) => [control.label, control.pickerType, control.rangePart]), [["起止时间（开始）", "period", "开始"], ["起止时间（结束）", "period", "结束"]]);
});

test("#301 小米: the period picker counts as visible by its labels even though its value input is 0×0", (t) => {
  const label = `<div class="ant-date-picker-period-month-label"><span>YYYY</span><span>-</span><span>MM</span></div>`;
  const doc = load(`<form><div class="ant-form-item"><div class="ant-form-item-label"><label>起止时间</label></div>
    <div class="ant-form-item-control"><div class="ant-date-picker ant-date-picker-period-month">${label}${label}<input class="ant-date-picker-period-hidden-input"></div></div></div>
    <div class="ant-form-item"><div class="ant-form-item-label"><label for="n">姓名</label></div><input id="n"><input class="zero"></div></form>`);
  t.after(() => doc.defaultView.close());
  // 真站上这个输入框宽高都是 0：插件填写时的可见判断会把它当成看不见。别的 0×0 输入框照旧看不见。
  const zeroSize = (el) => el.matches(".ant-date-picker-period-hidden-input, .zero");
  const result = scanner.scanPage(doc, { isVisible: (el) => isVisible(el) && !zeroSize(el) });
  assert.deepEqual(result.controls.filter((control) => control.pickerType === "period").map((control) => control.label), ["起止时间（开始）", "起止时间（结束）"]);
  assert.ok(!result.controls.some((control) => control.element.classList.contains("zero")));
});

test("combined internship and work sections keep an omitted job title on the correct card", t => {
  for (const section of ["实习/工作经历", "工作/实习经历", "实习及工作经历", "工作及实习经历", "工作与实习经历", "实习与工作经历"]) {
    const doc = load(`<form><section><h2>${section}</h2>
      <div class="record"><label>工作单位<input></label><label>入职时间<input></label></div>
      <div class="record"><label>工作单位<input></label><label>职务<input></label></div>
      </section></form>`);
    t.after(() => doc.defaultView.close());
    assert.deepEqual(scan(doc).controls.map(field => field.recordIndex), [1, 1, 2, 2], section);
  }
});

// #798 合成简历与网页。只有一张可编辑的卡片，其余记录是展示文字。
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { JSDOM } = require("jsdom");
const scanner = require("../extension/field-scan.js");
const helpers = require("../extension/ai-helpers.js");
const profile = require("../extension/profile-fields.js");
const outline = require("../extension/page-outline.js");
const { getScriptSource } = require("./helpers/load-extension.js");
const { openFramedPage } = require("./helpers/frame-page.js");

const marker = "本机展示专用标记";
const privateText = /本机展示专用标记|隐藏表单专用标记|viewCardContext|beforeEditCard|priorCount/;
const isVisible = el => !el.closest('[hidden],[style*="display:none"]');
const records = (group, rows) => rows.flatMap((row, i) => Object.entries(row).map(([name, value]) =>
  ({ group, key: group + (i + 1) + "-" + name, value })));
const education = records("教育经历", [
  { 学校: "清河大学", 学历: "本科", 专业: "通信工程", 时间: "2019.09-2023.06", 专业描述: "光纤通信" },
  { 学校: "白沙大学", 学历: "硕士", 专业: "应用数学", 时间: "2023.09-2026.06", 专业描述: "计算方法" }
]);
const sameSchool = education.map(field => field.value === "白沙大学" ? { ...field, value: "清河大学" } : field);
const item = (label, html = "<input>") => `<div class="el-form-item"><label class="el-form-item__label">${label}</label>
  <div class="el-form-item__content"><div class="el-input">${html}</div></div></div>`;
const edit = (school = "", degree = "") => `<div class="edit-card"><div class="el-form">
  ${item("学校名称", `<input class="el-input__inner" id="school" value="${school}">`)}
  ${item("学历", `<select id="degree"><option value="">请选择</option>
    <option value="1" ${degree === "本科" ? "selected" : ""}>本科</option>
    <option value="2" ${degree === "硕士" ? "selected" : ""}>硕士</option></select>`)}
  ${item("专业")}${item("开始日期")}${item("结束日期")}${item("专业描述", "<textarea></textarea>")}
  </div></div>`;
const picker = (className, value = "") => `<div class="${className}"><div class="el-input">
  <input class="el-input__inner" readonly value="${value}"></div></div>`;
const editing = `<div class="el-form">${item("学校名称", picker("el-select", "清河大学"))}
  ${item("学历", picker("el-select", "本科"))}${item("专业")}
  ${item("开始日期", picker("el-date-editor el-date-editor--month"))}
  ${item("结束日期", picker("el-date-editor el-date-editor--month"))}${item("专业描述", "<textarea></textarea>")}</div>`;
const view = text => `<div class="record"><div class="summary"><h3>${text}</h3><button>编辑</button></div>
  <div style="display:none"><label>隐藏表单专用标记</label>${edit("旧值")}<input></div></div>`;
const section = (html, heading = "教育经历") => `<section><h2>${heading}</h2>${html}<button>新增${heading}</button></section>`;
const saved = view(`清河大学 | 本科 | 2019.09-2023.06 | ${marker}`);

function scan(t, html) {
  const { window } = new JSDOM(html);
  t.after(() => window.close());
  const doc = window.document;
  const result = scanner.scanPage(doc, { isVisible });
  return { doc, ...result, context: result.viewCards.get(doc.querySelector("section")) };
}

function resolve(context, resumeFields = education, currentValues = [], pageSections = []) {
  return helpers.resolveSingleCardRecordIndex({ ...context, currentValues, resumeFields, pageSections });
}

// 只模拟桌面模型返回的引用，保留 worker 的本地匹配、分批、提示词和回包校验。
async function runWorker(message) {
  const calls = [];
  const worker = vm.createContext({ importScripts() {}, ResumeProAIHelpers: helpers, ResumeProProfile: profile,
    AbortController, TextEncoder, performance, crypto });
  worker.self = { postMessage(call) {
    if (call.kind !== "desktop-complete") return;
    calls.push(call);
    const fields = JSON.parse(call.user.split("\n")[1]);
    const answers = fields.map(field => ({ fieldId: field.fieldId, ref: "r10" }));
    queueMicrotask(() => worker.self.onmessage({ data: { kind: "desktop-result", callId: call.callId,
      reply: { ok: true, text: JSON.stringify(answers) } } }));
  } };
  vm.runInContext(getScriptSource("ai-worker.js"), worker);
  const result = await worker.handleAiFill(message);
  return { calls, result };
}

async function editor(t, html, resumeFields = education) {
  const page = await openFramedPage({ top: section(html), values: {} });
  t.after(() => page.win.close());
  const runtime = page.win.chrome.runtime;
  const send = runtime.sendMessage;
  runtime.sendMessage = async message => {
    const reply = await send(message);
    if (message.type === "DESKTOP_RESUME_READ") reply.data.activeTemplate.groups = [{ name: "教育经历", fields: resumeFields }];
    return reply;
  };
  return page;
}

test("#798 one saved record with a hidden form advances all six fields and keeps the card local", async t => {
  const page = await editor(t, saved + edit());
  const result = await page.fill();
  const request = page.aiRequests[0];
  assert.ok(request, JSON.stringify(result));
  assert.equal(request.formFields.length, 6);
  assert.ok(request.formFields.every(f => f.group === "教育经历" && f.recordIndex === 2));
  assert.doesNotMatch(JSON.stringify([request, page.reports]), privateText);
  const values = matches => Array.from(request.formFields, f => matches.find(m => m.fieldId === f.fieldId)?.value);
  const local = helpers.localRuleMatches(request.formFields, request.resumeFields, profile);
  const expected = ["白沙大学", "硕士", "应用数学", "2023-09", "2026-06"];
  assert.deepEqual(values(local).slice(0, 5), expected);
  const inputs = page.win.document.querySelectorAll("section > .edit-card input, section > .edit-card select");
  assert.deepEqual(Array.from(inputs, el => el.selectedOptions?.[0]?.text || el.value), expected);
  for (const sendValues of [false, true]) {
    const { calls, result } = await runWorker({ ...request, sendValues });
    assert.equal(calls.length, 1);
    assert.match(calls[0].system, /若带 recordIndex/);
    const fields = JSON.parse(calls[0].user.split("\n")[1]);
    assert.deepEqual(fields.map(f => [f.label, f.recordIndex]), [["专业描述", 2]]);
    assert.deepEqual(values(result.matches), [...expected, "计算方法"]);
    assert.doesNotMatch(JSON.stringify([calls, result.diagnostics]), privateText);
  }
});

test("a card heading cannot become a field group, deep outline title or private diagnostic clue", t => {
  const { controls, context, doc } = scan(t, section(`<div>${saved}${edit()}</div>`));
  assert.equal(controls.length, 6);
  assert.equal(context.cards.length, 1);
  assert.match(context.cards[0].text, new RegExp(marker));
  assert.doesNotMatch(context.cards[0].text, /隐藏表单/);
  assert.ok(controls.every(c => c.group === "教育经历" && !c.recordIndex));
  const options = { isVisible, fieldScan: scanner, modelOutline: true };
  const built = outline.build(doc, options);
  const excerpt = outline.excerpt(doc, [controls[0].element], options);
  assert.match(excerpt, /学校名称/);
  assert.equal(built.stats.controls, 6);
  assert.doesNotMatch(JSON.stringify([built.parts, excerpt]), privateText);
});

for (const [mode, html, expected, resume] of [
  ["deep", saved + edit(), 2],
  ["auto_deep", saved + edit(), 2],
  ["auto_deep editing", view("其他学校 | 2018.09-2022.07") + editing, 1, sameSchool]
]) {
  test(`${mode} keeps the full card binding when only the empty major is requested`, async t => {
    const page = await editor(t, html, resume);
    const { win, hooks } = page;
    const built = win.ResumeProPageOutline.build(win.document, { isVisible, fieldScan: win.ResumeProFieldScan });
    const [ref] = [...built.nodes].find(([, item]) => item.control?.label === "专业");
    const input = win.ResumeProDeepAnalysis.toFillInput([{ ref, label: "专业", group: "教育经历", groupIndex: 1, control: "text" }], built.nodes);
    const deep = { ...hooks.withScanBindings(input), onlyEmpty: mode !== "deep", tier: "strong", maxCalls: 2 };
    await hooks.handleAiFillClick({ currentTarget: { disabled: false } }, null, deep);
    const request = page.aiRequests[0];
    assert.deepEqual(Array.from(request.formFields, f => [f.label, f.group, f.recordIndex]), [["专业", "教育经历", expected]]);
    assert.doesNotMatch(JSON.stringify(request), privateText);
  });
}

test("the worker also strips stray local context before serializing a single numbered field", async () => {
  const field = { fieldId: "f", group: "教育经历", label: "专业描述", inputType: "textarea", recordIndex: 2,
    viewCardContext: { cards: [{ text: marker, beforeEditCard: true }], priorCount: 1 } };
  const { calls } = await runWorker({ formFields: [field], resumeFields: education });
  assert.equal(calls.length, 1);
  assert.equal(JSON.parse(calls[0].user.split("\n")[1])[0].recordIndex, 2);
  assert.doesNotMatch(calls[0].user, privateText);
});

test("saved records are recognized by content in either order and on either side of the editor", t => {
  const master = view("白沙大学 | 硕士 | 2023.09-2026.06");
  for (const [html, prior] of [[master + edit(), 1], [edit() + master, 0]]) {
    const { context } = scan(t, section(html));
    assert.equal(context.priorCount, prior);
    assert.equal(context.cards[0].beforeEditCard, Boolean(prior));
    assert.equal(resolve(context), 1);
  }
  const { context } = scan(t, section(`<div>${master}${saved}</div>${edit()}`));
  assert.equal(context.priorCount, 2);
  assert.equal(resolve(context), 0);
  const third = [...education, { group: "教育经历", key: "教育经历3-学校", value: "第三大学" }];
  assert.equal(resolve(context, third), 3);
});

test("same-school records use degree, major or distinct years and never claim both on an ambiguous match", t => {
  for (const clue of ["硕士 | 2023.09-2026.06", "硕士", "应用数学", "2023.09-2026.06", ""]) {
    const { context } = scan(t, section(view("清河大学" + clue) + edit()));
    assert.equal(resolve(context, sameSchool), clue ? 1 : 0, clue);
    if (!clue) assert.equal(resolve(context, sameSchool, ["已有内容"]), 0);
  }
});

test("an ambiguous saved card blocks every plausible record but leaves unrelated records available", t => {
  const fields = records("教育经历", [
    { 学校: "清河大学", 学历: "本科" }, { 学校: "白沙大学", 学历: "硕士" }, { 学校: "白沙大学", 学历: "博士" }
  ]);
  const ambiguous = view("白沙大学");
  const both = scan(t, section(saved + ambiguous + edit())).context;
  assert.equal(both.cards.length, 2);
  assert.equal(resolve(both, fields), 0);
  assert.equal(resolve(scan(t, section(ambiguous + edit())).context, fields), 1);
  assert.equal(resolve(scan(t, section(saved + view("白沙大学 硕士") + edit())).context, fields), 3);
});

test("editing an existing record takes precedence over occupancy and position", async t => {
  const page = await editor(t, view("清河大学 | 硕士 | 2023.09-2026.06") + edit("清河大学", "本科"), sameSchool);
  await page.fill();
  assert.ok(page.aiRequests[0].formFields.every(field => field.recordIndex === 1));
  const context = { section: "教育背景", cards: [{ text: "清河大学 本科" }], priorCount: 1 };
  assert.equal(resolve(context, education, ["清河大学"]), 1);
  assert.equal(resolve(context, sameSchool, ["清河大学", "学士"]), 1);
  assert.equal(resolve(context, sameSchool, ["清河大学", "硕士"]), 2);
});

test("#797 no saved entries, unrelated headings, add buttons and hidden actions leave the first card alone", t => {
  const { context, controls } = scan(t, section(`<p>请按顺序添加教育经历<span hidden>编辑</span></p>${edit()}`));
  assert.equal(context, undefined);
  assert.ok(controls.every(c => !c.recordIndex));
  assert.equal(resolve({ section: "教育经历", cards: [], priorCount: 1 }), 0);
  assert.equal(resolve({ section: "教育经历", cards: [{ text: "清河大学" }] }, education.slice(0, 5)), 0);
  const ordinary = scan(t, section(edit(), "2026 年个人信息"));
  assert.equal(ordinary.viewCards.size, 0);
  assert.ok(ordinary.controls.every(c => c.group === "2026 年个人信息"));
});

test("numbered entry headers with edit or delete actions are never saved cards", t => {
  for (const title of ["教育经历 1", "工作经历2", "Education 1"]) {
    const header = `<div class="sc-entry-head"><span>${title}</span><span>删除</span><button>编辑</button></div>`;
    assert.equal(scan(t, section(edit() + header)).viewCards.size, 0, title);
  }
});

test("instructions and standalone years before the first editor do not advance it", t => {
  for (const hint of ["请填写 2019 年之后的学习情况", "本栏仅填写 2019 年之后的学习情况",
    "请按 2019-2023 的格式填写", "Note: 2019–2023", "例如：2019.09 至今", "毕业年月示例 2023-06", "最早入学年份为<span>2019</span>"]) {
    const { controls, context } = scan(t, section(`<p>${hint}</p>${edit()}`));
    assert.equal(controls.length, 6);
    assert.ok(controls.every(c => !c.recordIndex), hint);
    assert.equal(context, undefined, hint);
  }
});

test("an empty editor can use preceding cards with actions, structured dates or adjacent hidden forms", t => {
  for (const block of ["<div>某校本科毕业<a>修改</a></div>", "<div>某校本科 2023</div>",
    "<div>某校 2019.09–2023.06</div>", "<div>某校 2023年9月至今</div>",
    "<div><span>某学院</span><span>2023</span></div>",
    "<div>某校本科毕业</div><div hidden><input></div>", "<div>某校本科毕业<div hidden><textarea></textarea></div></div>"]) {
    const { context } = scan(t, section(block + edit()));
    assert.equal(context.priorCount, 1);
    assert.equal(resolve(context), 2);
    assert.equal(resolve(context, education, ["用户已输入"]), 0);
    assert.equal(resolve({ ...context, priorCount: 2 }), 0);
    assert.equal(resolve({ ...context, priorCount: 0 }), 0);
  }
});

test("several visible cards, repeated questions and family sections do not acquire single-card context", t => {
  const repeated = scan(t, section(saved + edit() + edit()));
  assert.deepEqual(repeated.controls.map(c => c.recordIndex), [...Array(6).fill(1), ...Array(6).fill(2)]);
  assert.equal(repeated.viewCards.size, 0);
  assert.equal(scan(t, section(saved + `<div>${item("学校")}${item("学校")}</div>`)).viewCards.size, 0);
  assert.equal(scan(t, section(saved + edit(), "家庭成员")).viewCards.size, 0);
});

test("work, internships and projects share the same guard, deduplication and separate-section rules", t => {
  const work = records("工作经历", [{ 公司: "星河科技", 职位: "助理" }, { 公司: "星河科技", 职位: "主管" }]);
  const internships = records("实习经历", [{ 公司: "蓝海集团" }, { 公司: "绿洲科技" }]);
  const projects = records("项目经历", [{ 项目名称: "星图计划", 项目角色: "开发" }, { 项目名称: "星图计划", 项目角色: "设计" }]);
  for (const [heading, fields, text] of [["任职经历", work, "星河科技 主管"],
    ["实习经历", internships, "绿洲科技 实习"], ["项目经历", projects, "星图计划 设计"]]) {
    const html = view(text) + `<div>${item("名称")}${item("角色")}</div>`;
    const { context } = scan(t, section(html, heading));
    assert.equal(resolve(context, fields), 1);
    assert.equal(resolve(context, fields, [text]), 2);
  }
  const combined = [...work.slice(0, 2), ...internships.slice(0, 1)];
  const context = { section: "工作经历", cards: [{ text: "星河科技 助理" }], priorCount: 1 };
  assert.equal(resolve(context, combined), 2);
  assert.equal(resolve(context, combined, [], new Set(["internship"])), 0);
  assert.equal(resolve({ ...context, section: "实习经历" }, combined), 0);
});

test("omitted work and internship records cannot shift either numbered or named catalog entries", () => {
  for (const section of ["工作经历", "实习经历"]) {
    const context = { section, cards: [{ text: "星河科技 助理" }], priorCount: 1 };
    for (const named of [false, true]) {
      const fields = ["初创公司", "星河科技", "绿洲集团"].flatMap((company, i) => {
        const prefix = named ? company + section + "-" : section.slice(0, 2) + (i + 1);
        const parts = i ? { 公司: company, 职位: i === 1 ? "助理" : "主管" } : { 收获: "沟通技巧" };
        return Object.entries(parts).map(([key, value]) => ({ group: section, key: prefix + key, value }));
      });
      const catalog = helpers.resumeRecords(fields);
      assert.equal(catalog.counts.get(section), 3);
      assert.equal(catalog.records.get(fields[1]).index, 2);
      assert.equal(resolve(context, fields), 0);
      if (named) assert.equal(resolve(context, fields.slice(1)), 2);
    }
  }
});

test("year-only dates and role clues distinguish records without depending on their display order", () => {
  for (const [section, group, key] of [["education", "教育经历", "学校"], ["work", "工作经历", "公司"],
    ["internship", "实习经历", "单位"], ["projects", "项目经历", "项目名称"]]) {
    const fields = records(group, [{ [key]: "浩瀚星空", 开始日期: "2019" }, { [key]: "浩瀚星空", 开始日期: "2024" }]);
    const context = { section, cards: [{ text: "浩瀚星空 2024" }], priorCount: 1 };
    assert.equal(resolve(context, fields.reverse()), 1, section);
    assert.equal(resolve(context, fields, ["浩瀚星空", "2024"]), 2, section);
  }
  const fields = records("工作经历", [{ 公司: "蓝海集团", 角色: "设计师" }, { 公司: "蓝海集团", 角色: "架构师" }]);
  assert.equal(resolve({ section: "工作经历", cards: [{ text: "蓝海集团 架构师" }], priorCount: 1 }, fields), 1);
});

test("named resume keys with duplicate school suffixes use the same numbering as local matches", () => {
  const fields = sameSchool.map(({ key, value, group }) =>
    ({ group, value, key: "清河大学教育经历-" + key.split("-")[1] + (key.startsWith("教育经历2") ? " (2)" : "") }));
  const context = { section: "教育经历", cards: [{ text: "清河大学 学士" }], priorCount: 0 };
  const recordIndex = resolve(context, fields);
  assert.equal(recordIndex, 2);
  const major = { fieldId: "f", label: "专业", group: "教育经历", recordIndex, inputType: "text" };
  assert.equal(helpers.localRuleMatches([major], fields, profile)[0].value, "应用数学");
});

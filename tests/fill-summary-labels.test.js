// 结果提示里同名的题带上分组：教育经历、学生工作各有一对开始 / 结束时间，4 个都没填上时，
// 原来写「4 项没填上：开始时间、结束时间」（同名去重后只剩 2 个名字，也看不出是哪一组，#650 验收时看到）。
// 控件层用替身，每道题都写不上；分组、记录序号由扫描替身按 data-group / data-record 给。
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadHighlightHelpers, fakeFieldScan } = require("./helpers/content-harness");

// questions：[分组, 题目, 记录序号, 输入框提示]。题目为空时只有输入框提示。每道题 AI 都给了值，控件层都报「值没有写上」。
async function fillAllFailing(questions) {
  const formElements = [];
  const controls = { create: () => ({
    operate: async () => ({ ok: false, reason: "value_not_committed", observed: {} }),
    check: () => ({ ok: true, reason: "" })
  }) };
  const fieldScan = fakeFieldScan();
  const scanPage = fieldScan.scanPage;
  fieldScan.scanPage = (doc, options) => {
    const scan = scanPage(doc, options);
    scan.controls.forEach((control) => Object.assign(control, {
      group: control.element.getAttribute("data-group") || "",
      recordIndex: Number(control.element.getAttribute("data-record")) || 0
    }));
    return scan;
  };
  const env = loadHighlightHelpers({ formElements, fieldScan, controls,
    sendMessage: async (message) => message.type !== "AI_FILL" ? {} : { success: true,
      matches: message.formFields.map((field) => ({ fieldId: field.fieldId, value: "示例" })) } });
  for (const [group, label, record, placeholder] of questions) {
    const input = new env.HTMLInputElement();
    if (label) input.setAttribute("data-label", label);
    if (placeholder) input.setAttribute("placeholder", placeholder);
    input.setAttribute("data-group", group);
    if (record) input.setAttribute("data-record", String(record));
    formElements.push(input);
  }
  const status = { textContent: "", className: "" };
  env.helpers.setShadowRoot({ querySelector: (selector) => selector === "#resume-pro-status" ? status : null, querySelectorAll: () => [] });
  const groups = [...new Set(questions.map(([group]) => group))].map((name) => ({ name,
    fields: questions.filter(([group]) => group === name).map(([, key, , placeholder]) => ({ key: key || placeholder, value: "示例" })) }));
  env.helpers.setCurrentStore({ templates: [{ id: "one", groups }], activeTemplateId: "one" });
  const result = await env.helpers.handleAiFillClick({ currentTarget: { disabled: false } });
  return { result, status: status.textContent };
}

test("same-named questions in different groups are listed with their group, so the list matches the count", async () => {
  const { result, status } = await fillAllFailing([
    ["基本信息", "姓名"],
    ["教育经历", "开始时间"], ["教育经历", "结束时间"],
    ["学生工作", "开始时间"], ["学生工作", "结束时间"]
  ]);
  assert.equal(result.unfilledCount, 5, status);
  assert.equal(status, "已填写 0 个字段。5 项没填上：姓名（值没有写上）、"
    + "教育经历·开始时间（值没有写上）、教育经历·结束时间（值没有写上）、"
    + "学生工作·开始时间（值没有写上）、学生工作·结束时间（值没有写上），请手动补上。");
});

test("same-named questions in records of one group are told apart by the record number", async () => {
  const { result, status } = await fillAllFailing([
    ["教育经历", "学校名称", 1], ["教育经历", "学校名称", 2]
  ]);
  assert.equal(result.unfilledCount, 2, status);
  assert.equal(status, "已填写 0 个字段。2 项没填上：教育经历 1·学校名称（值没有写上）、教育经历 2·学校名称（值没有写上），请手动补上。");
});

test("same-named questions in one group without record numbers are numbered in page order", async () => {
  const { result, status } = await fillAllFailing([
    ["基本信息", "联系电话"], ["基本信息", "联系电话"]
  ]);
  assert.equal(result.unfilledCount, 2, status);
  assert.equal(status, "已填写 0 个字段。2 项没填上：基本信息 1·联系电话（值没有写上）、基本信息 2·联系电话（值没有写上），请手动补上。");
});

test("questions named only by their placeholder are told apart by group too", async () => {
  const { result, status } = await fillAllFailing([
    ["教育经历", "", 0, "请选择开始时间"], ["学生工作", "", 0, "请选择开始时间"]
  ]);
  assert.equal(result.unfilledCount, 2, status);
  assert.equal(status, "已填写 0 个字段。2 项没填上：教育经历·请选择开始时间（值没有写上）、学生工作·请选择开始时间（值没有写上），请手动补上。");
});

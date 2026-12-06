import { test } from "node:test";
import assert from "node:assert/strict";
import { fieldsToGroups, parseModelReply, parseRawModelReply, templateNameFor } from "./parse-resume.ts";

test("去掉 ```json 围栏后解析，并按插件规则整理", () => {
  const fields = parseModelReply('```json\n[{"group":"基本信息","key":"姓名","value":"张三"}]\n```');
  assert.deepEqual(fields, [{ group: "基本信息", key: "姓名", value: "张三" }]);
});

test("parseRawModelReply 保留原始带序号字段名，错误提示与 parseModelReply 一致", () => {
  const raw = parseRawModelReply('```json\n[{"group":"实习经历","key":"实习1公司","value":"示例科技"}]\n```');
  assert.deepEqual(raw, [{ group: "实习经历", key: "实习1公司", value: "示例科技" }]);
  assert.throws(() => parseRawModelReply("抱歉"), /AI 返回格式异常，无法解析/);
  assert.throws(() => parseRawModelReply("[]"), /AI 未能提取到有效信息/);
});

test("parseRawModelReply 全部字段值为空时按空回复报错，只要有任一非空字段就保留全部字段", () => {
  assert.throws(
    () => parseRawModelReply('[{"group":"基本信息","key":"姓名","value":""},{"group":"基本信息","key":"邮箱","value":"   "}]'),
    /AI 未能提取到有效信息/,
  );
  const mixed = parseRawModelReply('[{"group":"基本信息","key":"姓名","value":"张三"},{"group":"基本信息","key":"邮箱","value":""}]');
  assert.deepEqual(mixed, [
    { group: "基本信息", key: "姓名", value: "张三" },
    { group: "基本信息", key: "邮箱", value: "" },
  ]);
});

test("返回不是 JSON 数组时给出插件同款提示", () => {
  assert.throws(() => parseModelReply("抱歉，我无法处理"), /AI 返回格式异常，无法解析/);
  assert.throws(() => parseModelReply("[]"), /AI 未能提取到有效信息/);
});

test("按分组首次出现的顺序合并", () => {
  const groups = fieldsToGroups([
    { group: "基本信息", key: "姓名", value: "张三" },
    { group: "教育背景", key: "学校", value: "某大学" },
    { group: "基本信息", key: "邮箱", value: "a@b.c" },
  ]);
  assert.deepEqual(groups.map((g) => [g.name, g.fields.map((f) => f.key)]), [
    ["基本信息", ["姓名", "邮箱"]],
    ["教育背景", ["学校"]],
  ]);
});

test("模板名取文件名并注明 AI 解析", () => {
  assert.equal(templateNameFor("张三-简历.pdf"), "张三-简历（AI 解析）");
  assert.equal(templateNameFor(".pdf"), "简历（AI 解析）");
});

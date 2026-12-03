import { test } from "node:test";
import assert from "node:assert/strict";

// 桌面的类型化入口直接导入插件文件，验证共享 API 可以正常调用。
test("类型化入口拿得到字段定义与规范化", async () => {
  const { profileApi } = await import("./profile.ts");
  assert.ok(profileApi.PROFILE_SCHEMA.some((group) => group.name === "基本信息"));
  assert.deepEqual(profileApi.normalizeProfile(null), { values: {}, family: [], custom: [] });
});

test("解析辅助的类型化入口可用", async () => {
  const { parseHelpers } = await import("./parse-helpers.ts");
  const fields = parseHelpers.normalizeParsedFields([{ group: "基本信息", key: "姓名", value: "张三" }, { group: "", key: "x", value: "y" }]);
  assert.deepEqual(fields.map((f) => f.key), ["姓名"]);
  assert.equal(typeof parseHelpers.extractPdfText, "function");
});

test("模板字段编辑的类型化入口可用，内容摘要与存储层同一向量", async () => {
  const { templateFields } = await import("./template-fields.ts");
  const draft = templateFields.createDraft({ id: "t", name: "模板", groups: [{ name: "基本信息", fields: [{ key: "姓名", value: "张三" }] }] });
  assert.equal(templateFields.isDirty(draft), false);
  const groups = [
    { name: "基本信息", fields: [{ key: "姓名", value: "张三" }, { key: "自我评价", value: '第一行\n第二行 "引号" \\ 斜杠' }] },
    { name: "教育经历", fields: [{ key: "学校", value: "示例大学" }] },
  ];
  assert.equal(await templateFields.contentSha256(groups), "d2d71fabd5d084928e23d31a3e0e429705266391b0737b35cb12cb06d5c7a34d");
});

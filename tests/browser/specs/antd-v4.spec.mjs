import { test, expect } from "../harness/fixture-test.mjs";

const VARIANTS = [
  { name: "en-US default format", search: "" },
  { name: "zh-CN locale", search: "?locale=zh-cn" },
  { name: "zh-CN localized display format", search: "?locale=zh-cn&display=zh" },
  { name: "zh-CN slow scale(0) motion with localized display", search: "?locale=zh-cn&motion=slow&display=zh" },
];

for (const variant of VARIANTS) {
  test(`antd-v4.html (${variant.name}): controlled month/date/year pickers and rejected radio/checkbox`, async ({ offlineHarness }) => {
    await offlineHarness.openFixture("/tests/fixtures/control-adapters/antd-v4.html", variant.search);
    const result = await offlineHarness.page.evaluate(() => window.runCases());

    for (const [id, expectedModel] of [
      ["antd-month", "1998-06"],
      ["antd-date", "1998-06-17"],
      ["antd-year", "1998"],
    ]) {
      expect(result[id].ok, `${id}: ${JSON.stringify(result[id])}`).toBe(true);
      expect(result[id].retainedAfterFocusChange, `${id} focus retention`).toBe(true);
      expect(result[id].finalCheck?.ok, `${id} finalCheck`).toBe(true);
      expect(result[id].modelValue, `${id} React state`).toBe(expectedModel);
    }

    for (const id of ["rejected-radio", "rejected-checkbox"]) {
      expect(result[id].ok, `${id} must fail`).toBe(false);
      expect(result[id].reason, `${id} reason`).toBe("value_not_committed");
      expect(result[id].remainsUnchecked, `${id} stays unchecked`).toBe(true);
    }
  });
}

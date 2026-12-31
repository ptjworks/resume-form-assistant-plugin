import { test, expect } from "../harness/fixture-test.mjs";

test("custom-element.html: real Element Plus 2.14.6 Select, Cascader, rejection, and empty multi-select", async ({ offlineHarness }) => {
  await offlineHarness.openFixture("/tests/fixtures/control-adapters/custom-element.html");
  const result = await offlineHarness.page.evaluate(() => window.runCases());

  expect(result.degree.ok, JSON.stringify(result.degree)).toBe(true);
  expect(result.degree.final?.ok).toBe(true);
  expect(result.model.degree).toBe("master");

  expect(result.region.ok, JSON.stringify(result.region)).toBe(true);
  expect(result.region.final?.ok).toBe(true);
  expect(result.model.place).toEqual(["gd", "sz", "ns"]);

  expect(result.reject.ok).toBe(false);
  expect(result.reject.final).toBeNull();

  expect(result.scan).toEqual([
    { label: "学历", kind: "custom-select" },
    { label: "籍贯", kind: "cascader" },
    { label: "拒绝选择", kind: "custom-select" },
  ]);

  // Calibrated against current multi-select product behavior (#429 / tests/multi-select.test.js):
  // an empty Element Plus multiple select is recognized once opened, picks all requested tags,
  // commits to Vue v-model, closes the popper, and passes final read-only check.
  const multi = await offlineHarness.page.evaluate(() => window.runMultiCase());
  expect(multi.operation.ok, JSON.stringify(multi)).toBe(true);
  expect(multi.final?.ok, JSON.stringify(multi.final)).toBe(true);
  expect(multi.modelValue).toEqual(["en", "ja"]);
  expect(multi.tags).toEqual(["英语", "日语"]);
});

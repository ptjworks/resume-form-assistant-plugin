import { test, expect } from "../harness/fixture-test.mjs";

test("custom-arco.html: real Arco React 2.66.16 Select, Cascader, and controlled rejection", async ({ offlineHarness }) => {
  await offlineHarness.openFixture("/tests/fixtures/control-adapters/custom-arco.html");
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
});

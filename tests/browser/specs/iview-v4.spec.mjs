import { test, expect } from "../harness/fixture-test.mjs";

test("iview-v4.html: real view-design 4.7.0 (Vue 2.7.16) transferred DatePicker pagination, MonthPicker, Select, and rejection", async ({ offlineHarness }) => {
  await offlineHarness.openFixture("/tests/browser/fixtures/iview-v4.html");
  const result = await offlineHarness.page.evaluate(() => window.runCases());

  expect(result.gradDate.ok, JSON.stringify(result.gradDate)).toBe(true);
  expect(result.gradDate.finalCheck?.ok).toBe(true);
  expect(result.gradDate.inputValue).toBe("2014-06-23");
  expect(result.gradDate.modelValue).toBe("2014-06-23");

  expect(result.availDate.ok, JSON.stringify(result.availDate)).toBe(true);
  expect(result.availDate.finalCheck?.ok).toBe(true);
  expect(result.availDate.inputValue).toBe("2026-08-15");
  expect(result.availDate.modelValue).toBe("2026-08-15");

  expect(result.enrollMonth.ok, JSON.stringify(result.enrollMonth)).toBe(true);
  expect(result.enrollMonth.finalCheck?.ok).toBe(true);
  expect(result.enrollMonth.inputValue).toBe("2019-09");
  expect(result.enrollMonth.modelValue).toBe("2019-09");

  expect(result.degree.ok, JSON.stringify(result.degree)).toBe(true);
  expect(result.degree.finalCheck?.ok).toBe(true);
  expect(result.degree.modelValue).toBe("master");

  expect(result.city.ok, JSON.stringify(result.city)).toBe(true);
  expect(result.city.finalCheck?.ok).toBe(true);
  expect(result.city.modelValue).toBe("sh");

  expect(result.reject.ok).toBe(false);
  expect(result.reject.finalCheck).toBeNull();
});

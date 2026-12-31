import { test, expect } from "../harness/fixture-test.mjs";

test("fusion-next.html: real @alifd/next 1.27.34 Select, Multi/Tag Select, Date/Month/Year/RangePicker, and .fadeOutDown overlay isolation", async ({ offlineHarness }) => {
  await offlineHarness.openFixture("/tests/browser/fixtures/fusion-next.html");
  const result = await offlineHarness.page.evaluate(() => window.runCases());

  expect(result.degree.ok, JSON.stringify(result.degree)).toBe(true);
  expect(result.degree.finalCheck?.ok).toBe(true);
  expect(result.degree.modelValue).toBe("master");

  expect(result.languages.ok, JSON.stringify(result.languages)).toBe(true);
  expect(result.languages.finalCheck?.ok).toBe(true);
  expect(result.languages.modelValue).toEqual(["en", "ja"]);

  expect(result.skills.ok, JSON.stringify(result.skills)).toBe(true);
  expect(result.skills.finalCheck?.ok).toBe(true);
  expect(result.skills.modelValue).toEqual(["Python", "Rust"]);

  expect(result.birthDate.ok, JSON.stringify(result.birthDate)).toBe(true);
  expect(result.birthDate.finalCheck?.ok).toBe(true);
  expect(result.birthDate.modelValue).toBe("1998-06-17");

  expect(result.gradMonth.ok, JSON.stringify(result.gradMonth)).toBe(true);
  expect(result.gradMonth.finalCheck?.ok).toBe(true);
  expect(result.gradMonth.modelValue).toBe("2023-06");

  expect(result.enrollYear.ok, JSON.stringify(result.enrollYear)).toBe(true);
  expect(result.enrollYear.finalCheck?.ok).toBe(true);
  expect(result.enrollYear.modelValue).toBe("2019");

  expect(result.schoolRangeStart.ok, JSON.stringify(result.schoolRangeStart)).toBe(true);
  expect(result.schoolRangeEnd.ok, JSON.stringify(result.schoolRangeEnd)).toBe(true);
  expect(result.schoolRangeStart.finalCheck?.ok).toBe(true);
  expect(result.schoolRangeEnd.finalCheck?.ok).toBe(true);
  expect(result.schoolRangeModel).toEqual(["2019-09-01", "2023-06-01"]);

  expect(result.firstCity.ok, JSON.stringify(result.firstCity)).toBe(true);
  expect(result.firstCity.finalCheck?.ok).toBe(true);
  expect(result.firstCity.modelValue).toBe("sh");

  expect(result.secondCity.ok, JSON.stringify(result.secondCity)).toBe(true);
  expect(result.secondCity.finalCheck?.ok).toBe(true);
  expect(result.secondCity.modelValue).toBe("sz");
  expect(result.staleOverlayClicks).toBe(0);
});

import { test, expect } from "../harness/fixture-test.mjs";

test("mixed-isolation.html: AntD 4 + Fusion + iView + ARIA + decoy .next-year-btn operate cleanly with zero cross-control side effects", async ({ offlineHarness }) => {
  await offlineHarness.openFixture("/tests/browser/fixtures/mixed-isolation.html");
  const summary = await offlineHarness.page.evaluate(() => window.runIsolationMatrix());

  for (const [key, step] of Object.entries(summary.steps)) {
    expect(step.result.ok, `${key} operate: ${JSON.stringify(step.result)}`).toBe(true);
    expect(step.finalCheck?.ok, `${key} finalCheck: ${JSON.stringify(step.finalCheck)}`).toBe(true);
    expect(step.modelValue, `${key} modelValue`).toBe(step.expectedModel);
    expect(step.unrelatedMutations, `${key} unrelated value mutations`).toEqual({});
    expect(step.unrelatedClicks, `${key} stray clicks on unrelated controls`).toEqual({});
  }

  expect(summary.decoyClicks, "decoy .next-year-btn must never be clicked").toBe(0);
  expect(summary.finalModels).toEqual({
    antdSelect: "master",
    antdDate: "1998-06-17",
    fusionSelect: "party",
    fusionMonth: "2022-09",
    iviewDate: "2025-06-18",
    ariaCity: "深圳",
  });
});

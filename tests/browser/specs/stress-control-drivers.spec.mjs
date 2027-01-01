import { test, expect } from "../harness/fixture-test.mjs";

for (const [id, name] of [["multi", "AntD clamped title"], ["ud", "UD virtual tree"]]) {
  test(`${name} commits one city and verifies its tag`, async ({ offlineHarness }) => {
    await offlineHarness.openFixture("/tests/browser/fixtures/stress-control-drivers.html");
    const result = await offlineHarness.page.evaluate(async (id) => {
      const api = window.ResumeProControls.create({ timeoutMs: 1000 });
      const target = window.treeTarget(id);
      const op = await api.operate(target, "深圳");
      return { op, check: api.check(target), ...window.treeEvents };
    }, id);
    expect(result.op.ok, JSON.stringify(result.op)).toBe(true);
    expect(result.check.ok).toBe(true);
    expect(result.queries).toEqual(["深圳"]);
    expect(result.clicks).toEqual(["深圳"]);
    expect(result.expands).toBe(0);
    await expect(offlineHarness.page.locator(`#${id}`)).toContainText("深圳");
  });
}

test("AntD keeps an empty filter open through debounce, then clears it before timeout", async ({ offlineHarness }) => {
  const { page } = offlineHarness;
  const start = Date.now();
  await page.clock.install({ time: start });
  await page.clock.pauseAt(start + 10000);
  await offlineHarness.openFixture("/tests/browser/fixtures/stress-control-drivers.html");
  await page.evaluate(() => {
    const target = window.treeTarget("single");
    window.ResumeProControls.create().operate(target, "深圳").then((op) => {
      window.emptyResult = { reason: op.reason, query: target.element.value, searches: window.treeEvents.queries };
    });
  });
  await page.clock.runFor(350);
  expect(await page.locator("#single input").inputValue()).toBe("深圳");
  expect(await page.evaluate(() => window.emptyResult)).toBeUndefined();
  await page.clock.runFor(250);
  expect(await page.evaluate(() => window.emptyResult)).toEqual({ reason: "no_option_match", query: "", searches: ["深圳"] });
});

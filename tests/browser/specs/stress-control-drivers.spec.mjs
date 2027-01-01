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

test("AntD empty filter returns before the next timer and clears the search", async ({ offlineHarness }) => {
  await offlineHarness.openFixture("/tests/browser/fixtures/stress-control-drivers.html");
  const result = await offlineHarness.page.evaluate(async () => {
    const target = window.treeTarget("single");
    let pending = false;
    target.element.addEventListener("input", () => {
      if (target.element.value) setTimeout(() => { pending = Boolean(target.element.value); }, 0);
    });
    const op = await window.ResumeProControls.create().operate(target, "深圳");
    return { reason: op.reason, pending, query: target.element.value, searches: window.treeEvents.queries };
  });
  expect(result).toEqual({ reason: "no_option_match", pending: false, query: "", searches: ["深圳"] });
});

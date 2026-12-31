import { test, expect } from "../harness/fixture-test.mjs";

test("custom-aria.html: delayed portal, searchable options, nested ARIA tree, rejection, and blur rollback", async ({ offlineHarness }) => {
  await offlineHarness.openFixture("/tests/fixtures/control-adapters/custom-aria.html");
  const result = await offlineHarness.page.evaluate(() => window.runCases());

  expect(result.portal.ok, JSON.stringify(result.portal)).toBe(true);
  expect(result.portal.final?.ok).toBe(true);

  expect(result.search.ok, JSON.stringify(result.search)).toBe(true);
  expect(result.search.final?.ok).toBe(true);

  expect(result.tree.ok, JSON.stringify(result.tree)).toBe(true);
  expect(result.tree.final?.ok).toBe(true);

  expect(result.reject.ok).toBe(false);
  expect(result.reject.final).toBeNull();

  expect(result.rollback.ok).toBe(false);
  expect(result.rollback.reason).toBe("value_reverted");
});

test("custom-aria.html: real user keyboard input aborts pending operation and preserves user edit", async ({ offlineHarness }) => {
  await offlineHarness.openFixture("/tests/fixtures/control-adapters/custom-aria.html");
  const { page } = offlineHarness;

  await page.evaluate(() => window.startUserEdit());
  await page.waitForTimeout(150);
  await page.locator("#user-edit").click();
  await page.keyboard.type("清华大学");

  const outcome = await page.evaluate(async () => {
    const result = await window.userOperation;
    const input = document.getElementById("user-edit");
    return {
      result,
      trustedEdit: window.trustedEdit,
      value: input.value,
      focused: document.activeElement === input,
    };
  });

  expect(outcome.result.ok).toBe(false);
  expect(outcome.result.reason).toBe("value_changed");
  expect(outcome.trustedEdit).toBe(true);
  expect(outcome.value).toBe("清华大学");
  expect(outcome.focused).toBe(true);
});

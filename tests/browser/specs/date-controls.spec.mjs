import { test, expect } from "../harness/fixture-test.mjs";

test("date-controls.html: native date acceptance, blur rollback, node replacement, readonly rejection, and native controls", async ({ offlineHarness }) => {
  await offlineHarness.openFixture("/tests/fixtures/control-adapters/date-controls.html");
  const result = await offlineHarness.page.evaluate(() => window.runCases());

  expect(result.accepted.ok, JSON.stringify(result.accepted)).toBe(true);
  expect(result.acceptedAfterFocusChange).toBe(true);
  expect(result.values.accepted).toBe("1998-06");
  expect(result.finalChecks.accepted.ok).toBe(true);

  expect(result.reverted.ok).toBe(false);
  expect(result.reverted.reason).toBe("value_reverted");
  expect(result.values.reverted).toBe("");

  expect(result.removed.ok).toBe(false);
  expect(result.removed.reason).toBe("element_disconnected");

  expect(result.readonly.ok).toBe(false);
  // With custom-controls.js loaded in manifest order (#744 generic calendar popups),
  // a readonly generic-date-picker opens no calendar and fails closed with options_not_rendered.
  expect(result.readonly.reason).toBe("options_not_rendered");
  expect(result.values.readonly).toBe("");

  expect(result.select.ok, JSON.stringify(result.select)).toBe(true);
  expect(result.values.select).toBe("A");
  expect(result.finalChecks.select.ok).toBe(true);

  expect(result.radio.ok, JSON.stringify(result.radio)).toBe(true);
  expect(result.values.radioB).toBe(true);
  expect(result.finalChecks.radio.ok).toBe(true);

  expect(result.checkbox.ok, JSON.stringify(result.checkbox)).toBe(true);
  expect(result.values.checkbox).toBe(true);
  expect(result.finalChecks.checkbox.ok).toBe(true);
});

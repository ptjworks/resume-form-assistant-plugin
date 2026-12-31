import { test, expect } from "../harness/fixture-test.mjs";

test("offline-router: blocks and records any unexpected external HTTP request immediately", async ({ offlineHarness }) => {
  await offlineHarness.openFixture("/tests/fixtures/control-adapters/date-controls.html");

  const blocked = await offlineHarness.page.evaluate(async () => {
    try {
      await fetch("https://unexpected-external.example/leak-check");
      return false;
    } catch {
      return true;
    }
  });

  expect(blocked).toBe(true);
  expect(offlineHarness.routerState.unexpectedRequests).toHaveLength(1);
  expect(offlineHarness.routerState.unexpectedRequests[0].url).toBe(
    "https://unexpected-external.example/leak-check"
  );

  // Clear the intentionally triggered test probe so teardown clean-network assertion succeeds.
  offlineHarness.routerState.unexpectedRequests.length = 0;
});

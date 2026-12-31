import { test, expect } from "../harness/fixture-test.mjs";

test("offline-router: records malformed assets and blocks external requests including non-font CDN traffic", async ({ offlineHarness }) => {
  await offlineHarness.openFixture("/tests/fixtures/control-adapters/date-controls.html");

  const { page, routerState } = offlineHarness;
  const status = await page.evaluate(async () => (await fetch("/extension/%ZZ.js")).status);
  expect(status).toBe(404);
  expect(routerState.missingAssets).toMatchObject([{ pathname: "/extension/%ZZ.js", resolved: null }]);
  routerState.missingAssets.length = 0;

  for (const url of ["https://unexpected-external.example/leak-check", "https://i.alicdn.com/script.js"]) {
    const blocked = await page.evaluate(async (url) => {
      try {
        await fetch(url);
        return false;
      } catch {
        return true;
      }
    }, url);
    expect(blocked).toBe(true);
    expect(routerState.unexpectedRequests).toHaveLength(1);
    expect(routerState.unexpectedRequests[0].url).toBe(url);
    routerState.unexpectedRequests.length = 0;
  }
});

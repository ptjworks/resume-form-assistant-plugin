import { test as base, expect } from "@playwright/test";
import { installOfflineRouter, fixtureUrl } from "./offline-router.mjs";

export { expect, fixtureUrl };

export const test = base.extend({
  offlineHarness: [
    async ({ context, page }, use) => {
      const routerState = await installOfflineRouter(context);
      const pageErrors = [];
      const consoleErrors = [];

      page.on("pageerror", (error) => {
        pageErrors.push(String(error?.stack || error?.message || error));
      });
      page.on("console", (message) => {
        if (message.type() === "error") {
          consoleErrors.push(message.text());
        }
      });

      const harness = {
        page,
        routerState,
        pageErrors,
        consoleErrors,
        async openFixture(repoRelativePath, search = "") {
          const url = fixtureUrl(repoRelativePath, search);
          const response = await page.goto(url, { waitUntil: "load" });
          expect(response?.status(), `HTTP status for ${url}`).toBe(200);
          return url;
        },
        assertClean() {
          expect(routerState.unexpectedRequests, "unexpected external HTTP requests").toEqual([]);
          expect(routerState.missingAssets, "missing local fixture/vendor assets").toEqual([]);
          expect(pageErrors, "uncaught page errors").toEqual([]);
        },
      };

      await use(harness);

      // Fail immediately on any unexpected external network request, missing local asset, or uncaught page error.
      harness.assertClean();
    },
    { auto: false },
  ],
});

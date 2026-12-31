# Browser Regression Suite (Playwright Chromium)

Isolated, offline-deterministic real-browser regression tests for `extension/` control adapters, custom controls, and field scanning against real UI component libraries.

## Coverage Matrix

Revived legacy real-component fixtures (`tests/fixtures/control-adapters/`):
- `date-controls.html`: native `input[type=month]`, blur rollback, node replacement, readonly rejection, native `select`/`radio`/`checkbox`
- `antd-v4.html`: real `antd@4.24.16` + `react@17.0.2` + `moment@2.30.1` controlled Month/Date/Year pickers across `en_US`, `zh-cn`, localized display formats, slow `scale(0)` motion, and controlled rejected radio/checkbox
- `custom-antd.html`: real `antd@4.24.16` Select, Cascader, and controlled rejection
- `custom-element.html`: real `element-plus@2.14.6` + `vue@3.5.43` Select, Cascader, rejection, and empty multi-select
- `custom-arco.html`: real `@arco-design/web-react@2.66.16` Select, Cascader, and controlled rejection
- `custom-aria.html`: delayed portal, searchable options, nested ARIA tree, rejection, blur rollback, and real user keyboard edit protection

New multi-library fixtures (`tests/browser/fixtures/`):
- `fusion-next.html`: real `@alifd/next@1.27.34` controlled Select, Multi-Select, Tag-Mode Select, DatePicker, MonthPicker (no footer confirm), YearPicker, RangePicker (async active-input switch), and `.fadeOutDown` stale overlay isolation
- `iview-v4.html`: real `view-design@4.7.0` + `vue@2.7.16` (via `vue2` alias) transferred DatePicker forward/backward pagination, MonthPicker, Select, and controlled rejection
- `mixed-isolation.html`: cross-library anti-overfitting page mounting real AntD 4, Fusion, iView, ARIA combobox, and a decoy `.next-year-btn` on the same page, asserting zero cross-control mutations and zero stray clicks

## Offline Determinism

All pages are served via Playwright `context.route()` on the virtual host `https://fixtures.invalid/`:
- `/extension/*`, `/tests/fixtures/*`, `/tests/browser/fixtures/*`, and `/vendor/*` resolve strictly to local workspace / `tests/browser/node_modules` files.
- Fusion CSS external `@font-face` rules (`i.alicdn.com` / `at.alicdn.com`) are stripped when served locally, and iView's local icon fonts (`view-design/dist/styles/fonts/*`) are served from `node_modules`.
- Any unexpected external HTTP request is immediately aborted and fails the test.

## Run Locally

```bash
cd tests/browser
npm ci
npx playwright install chromium   # skip if Playwright Chromium is already installed
npm test
```

> **Note:** This subproject is completely isolated from the root `package.json` and never enters the browser extension release zip (`node desktop/scripts/check-plugin-release-allowlist.js`).

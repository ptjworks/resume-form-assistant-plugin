// #619：反馈服务的域名写在插件、桌面、维护脚本和服务端配置五个地方，各处的测试只断言自己那份。
// 这里核对它们一致，换域名时漏改一处会在这里失败。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");

function pick(rel, pattern) {
  const match = fs.readFileSync(path.join(ROOT, rel), "utf8").match(pattern);
  assert.ok(match, `${rel} 里没找到反馈服务地址；改了声明写法的话，同步改这条测试`);
  return match[1];
}

const urls = {
  "extension/link/feedback.mjs": pick("extension/link/feedback.mjs", /export const ENDPOINT = '([^']+)'/),
  "desktop/src-tauri/src/feedback.rs": pick("desktop/src-tauri/src/feedback.rs", /const ENDPOINT: &str = "([^"]+)"/),
  "desktop/src-tauri/src/update_check.rs": pick("desktop/src-tauri/src/update_check.rs", /const RELAY_RELEASES_URL: &str = "([^"]+)"/),
  "scripts/feedback-private.mjs": pick("scripts/feedback-private.mjs", /const DEFAULT_ENDPOINT = "([^"]+)"/),
};

test("插件、桌面和维护脚本用的都是服务端绑定的反馈域名", () => {
  const host = pick(
    "services/feedback-relay/wrangler.jsonc",
    /\{\s*"pattern":\s*"([^"]+)"[^}]*"custom_domain":\s*true/,
  );
  for (const [rel, url] of Object.entries(urls)) {
    assert.equal(new URL(url).origin, `https://${host}`, `${rel}: ${url}`);
  }
});

test("插件和桌面把反馈发到同一个地址", () => {
  assert.equal(urls["extension/link/feedback.mjs"], urls["desktop/src-tauri/src/feedback.rs"]);
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const html = readFileSync(join(root, "index.html"), "utf8");

test("index.html 全界面零 Emoji，图标只用内联 SVG（#545 第 2.1 节）", () => {
  const found = [...html.matchAll(/\p{Extended_Pictographic}/gu)].map((m) => `${m[0]} @${m.index}`);
  assert.deepEqual(found, []);
});

test("index.html 与样式表不引入远程脚本、字体或样式（#545 第 2.2 节）", () => {
  const css = ["styles.css", "settings.css"].map((name) => readFileSync(join(root, "src", name), "utf8")).join("\n");
  assert.doesNotMatch(html, /(?:src|href)="https?:\/\//);
  assert.doesNotMatch(css, /@import|url\(\s*["']?https?:/);
});

test("开发版社区复用顶栏的心得位置，正式版默认显示心得", () => {
  const nav = html.slice(html.indexOf('<nav class="nav"'), html.indexOf("</nav>"));
  const routes = [...nav.matchAll(/data-route="([a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual(routes, ["applications", "discovery", "todos", "inbox", "resume", "notes", "community"]);
  assert.match(nav, /data-route="community" data-platform="community-remote" data-platform-off>社区</);
  assert.equal((html.match(/data-route="community"/g) ?? []).length, 1);
  assert.ok(nav.indexOf('class="nav-sep"') < nav.indexOf('data-route="notes"'));
  assert.ok(nav.indexOf('class="nav-sep"') > nav.indexOf('data-route="resume"'));
});

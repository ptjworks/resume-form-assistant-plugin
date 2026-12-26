import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import worker, { OFF_DOCUMENT, SWITCH_PATH, documentFrom, parseSwitch } from "../src/index.mjs";

const here = (path) => new URL(path, import.meta.url);
const cases = JSON.parse(readFileSync(here("../fixtures/cases.json"), "utf8"));
const body = (text) => text.replace("@@PAD1024@@", "x".repeat(1024));
const get = (env, path = SWITCH_PATH, init) =>
  worker.fetch(new Request(`https://switch.example.test${path}`, init), env);

test("parseSwitch follows the shared fixtures for both channels", () => {
  for (const item of cases) {
    assert.deepEqual(parseSwitch(body(item.body), "stable"), item.stable, `${item.name} (stable)`);
    assert.deepEqual(parseSwitch(body(item.body), "beta"), item.beta, `${item.name} (beta)`);
  }
});

test("a configured document is served as the whitelisted values only", async () => {
  const env = {
    PLATFORM_SWITCH: JSON.stringify({
      v: 1, url: "https://evil.example", account: { stable: true, beta: true, x: 1 },
      community: { stable: false, beta: true },
    }),
  };
  const response = await get(env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    v: 1, account: { stable: true, beta: true }, community: { stable: false, beta: true },
  });
});

test("beta values that are left out follow stable in the served document", async () => {
  const env = { PLATFORM_SWITCH: '{"v":1,"account":{"stable":true},"community":{"stable":true}}' };
  assert.deepEqual(await (await get(env)).json(), {
    v: 1, account: { stable: true, beta: true }, community: { stable: true, beta: true },
  });
});

test("a variable set as a JSON object works like a string", async () => {
  const env = { PLATFORM_SWITCH: { v: 1, account: { stable: true }, community: { stable: false } } };
  const served = await (await get(env)).json();
  assert.deepEqual(served.account, { stable: true, beta: true });
  assert.deepEqual(served.community, { stable: false, beta: false });
});

test("a missing or broken variable serves everything off", async () => {
  for (const env of [
    {}, undefined, { PLATFORM_SWITCH: "" }, { PLATFORM_SWITCH: "not json" }, { PLATFORM_SWITCH: 7 },
    { PLATFORM_SWITCH: '{"v":2,"account":{"stable":true},"community":{"stable":true}}' },
    { PLATFORM_SWITCH: '{"v":1,"account":{"stable":true,"beta":"yes"},"community":{"stable":true}}' },
    { PLATFORM_SWITCH: JSON.stringify({ v: 1, account: { stable: true }, community: { stable: true }, pad: "x".repeat(2000) }) },
  ]) {
    const response = await get(env);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), OFF_DOCUMENT);
  }
});

test("every fixture that parses for both channels is served; the others turn into all-off", () => {
  for (const item of cases) {
    const served = documentFrom(body(item.body));
    if (item.stable && item.beta) {
      assert.deepEqual(parseSwitch(JSON.stringify(served), "stable"), item.stable, item.name);
      assert.deepEqual(parseSwitch(JSON.stringify(served), "beta"), item.beta, item.name);
    } else {
      assert.deepEqual(served, OFF_DOCUMENT, item.name);
    }
  }
});

test("the served document always fits the client's size limit", async () => {
  const text = await (await get({})).text();
  assert.ok(new TextEncoder().encode(text).length <= 1024);
});

test("responses are uncached, cookie-free JSON", async () => {
  const response = await get({});
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.match(response.headers.get("content-type"), /^application\/json/);
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("set-cookie"), null);
  assert.equal(response.headers.get("access-control-allow-origin"), null);
});

test("cookies and query strings in the request change nothing", async () => {
  const env = { PLATFORM_SWITCH: '{"v":1,"account":{"stable":true},"community":{"stable":true}}' };
  const plain = await (await get(env)).text();
  const noisy = await (await get(env, `${SWITCH_PATH}?version=0.5.3&id=1`, { headers: { cookie: "a=b", "user-agent": "x" } })).text();
  assert.equal(noisy, plain);
});

test("only GET and HEAD on the one path", async () => {
  assert.equal((await get({}, "/")).status, 404);
  assert.equal((await get({}, "/v1/other")).status, 404);
  const post = await get({}, SWITCH_PATH, { method: "POST", body: "{}" });
  assert.equal(post.status, 405);
  assert.equal(post.headers.get("allow"), "GET, HEAD");
  const head = await get({}, SWITCH_PATH, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");
});

// wrangler.jsonc 只有整行 // 注释。
const config = JSON.parse(
  readFileSync(here("../wrangler.jsonc"), "utf8").split("\n").filter((line) => !line.trim().startsWith("//")).join("\n"),
);

test("wrangler config: no workers.dev, no previews, no request logging", () => {
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
  assert.deepEqual(config.observability, { enabled: false });
  assert.equal(config.routes.length, 1);
  assert.equal(config.routes[0].custom_domain, true);
  assert.equal(config.kv_namespaces, undefined);
  assert.equal(config.d1_databases, undefined);
});

test("wrangler config: the committed switch document is valid for both channels", () => {
  const text = config.vars.PLATFORM_SWITCH;
  assert.equal(typeof text, "string");
  assert.ok(parseSwitch(text, "stable"));
  assert.ok(parseSwitch(text, "beta"));
  assert.deepEqual(documentFrom(text), JSON.parse(text));
});

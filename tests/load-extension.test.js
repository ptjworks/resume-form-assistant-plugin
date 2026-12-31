const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { JSDOM } = require("jsdom");
const {
  CONTROL_STACK_SCRIPTS,
  CONTROL_ADAPTER_SCRIPTS,
  getContentScripts,
  getScriptSource,
  loadExtensionScripts,
  loadControlStack,
  loadControlAdapters
} = require("./helpers/load-extension.js");

test("getContentScripts reads manifest order and honors exclude without mutating cache", () => {
  const all = getContentScripts();
  assert.ok(all.includes("content.js"));
  assert.ok(all.includes("webmail.js"));
  assert.ok(all.indexOf("boss-campus.js") < all.indexOf("controls-bundle.js"));
  assert.ok(all.indexOf("controls-bundle.js") < all.indexOf("content.js"));

  all.push("mutated.js");
  assert.ok(!getContentScripts().includes("mutated.js"));

  const withoutWebmail = getContentScripts({ exclude: ["webmail.js"] });
  assert.equal(withoutWebmail.length, getContentScripts().length - 1);
  assert.ok(!withoutWebmail.includes("webmail.js"));

  const withoutSingle = getContentScripts({ exclude: "webmail.js" });
  assert.deepEqual(withoutSingle, withoutWebmail);
});

test("loadControlStack loads the canonical control scripts into a jsdom window in manifest order", (t) => {
  const dom = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only" });
  t.after(() => dom.window.close());

  const loaded = loadControlStack(dom.window);
  assert.deepEqual(loaded, [...CONTROL_STACK_SCRIPTS]);
  assert.equal(typeof dom.window.ResumeProIsBossCampus, "function");
  assert.equal(typeof dom.window.ResumeProAIHelpers, "object");
  assert.equal(typeof dom.window.ResumeProAntdPrefix, "object");
  assert.equal(typeof dom.window.ResumeProRegions, "object");
  assert.equal(typeof dom.window.ResumeProCustomControls, "object");
  assert.equal(typeof dom.window.ResumeProControls?.create, "function");
});

test("loadControlStack orders extra scripts by manifest order", (t) => {
  const dom = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only" });
  t.after(() => dom.window.close());

  const loaded = loadControlStack(dom.window, { extra: ["control-fallback.js", "field-scan.js", "page-outline.js"] });
  const manifest = getContentScripts();
  for (let i = 1; i < loaded.length; i += 1) {
    assert.ok(manifest.indexOf(loaded[i - 1]) < manifest.indexOf(loaded[i]), `${loaded[i - 1]} before ${loaded[i]}`);
  }
  assert.equal(typeof dom.window.ResumeProFieldScan?.scanPage, "function");
  assert.equal(typeof dom.window.ResumeProPageOutline?.build, "function");
  assert.equal(typeof dom.window.ResumeProControlFallback?.parseAnswer, "function");
});

test("loadControlAdapters loads minimal control adapters into a plain VM context", () => {
  const scope = {};
  const context = {
    self: scope,
    console,
    setTimeout,
    clearTimeout,
    performance
  };
  const loaded = loadControlAdapters(context);
  assert.deepEqual(loaded, [...CONTROL_ADAPTER_SCRIPTS]);
  assert.equal(typeof scope.ResumeProIsBossCampus, "function");
  assert.equal(typeof scope.ResumeProControls?.create, "function");
  assert.equal(scope.ResumeProCustomControls, undefined);
  assert.equal(context.ResumeProCustomControls, undefined);
});

test("the bundle exposes both facades with or without a separate VM self", () => {
  for (const context of [{}, { self: {} }]) {
    loadExtensionScripts(context, { scripts: ["boss-campus.js", "controls-bundle.js"] });
    assert.equal(typeof context.ResumeProCustomControls.describe, "function");
    assert.equal(typeof context.ResumeProControls.create, "function");
    if (context.self) {
      assert.equal(context.ResumeProCustomControls, context.self.ResumeProCustomControls);
      assert.equal(context.ResumeProControls, context.self.ResumeProControls);
    }
  }
});

test("loadControlAdapters preserves an injected custom controls stub", () => {
  const stub = { describe() {} };
  const context = { self: { ResumeProCustomControls: stub } };
  loadControlAdapters(context);
  assert.equal(context.self.ResumeProCustomControls, stub);
  assert.equal(context.ResumeProCustomControls, stub);
});

test("loadExtensionScripts supports JSDOM instances, VM contexts, prefixOrigin, and onError", (t) => {
  const dom = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only" });
  t.after(() => dom.window.close());

  const loaded = loadExtensionScripts(dom, {
    scripts: ["boss-campus.js", "antd-prefix.js"],
    prefixOrigin: "chrome-extension://test-ext/"
  });
  assert.deepEqual(loaded, ["boss-campus.js", "antd-prefix.js"]);
  assert.equal(typeof dom.window.ResumeProAntdPrefix?.prefixes, "function");

  const ctx = vm.createContext({ self: {} });
  const errors = [];
  loadExtensionScripts(ctx, {
    scripts: ["boss-campus.js"],
    onError: (file, err) => errors.push([file, err])
  });
  assert.deepEqual(errors, []);
  assert.equal(typeof ctx.self.ResumeProIsBossCampus, "function");
  assert.ok(getScriptSource("boss-campus.js").includes("isBossCampus"));
});

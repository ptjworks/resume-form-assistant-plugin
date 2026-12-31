const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const { loadControlStack, loadExtensionScripts } = require("./helpers/load-extension.js");
const {
  createReadOnlySpy,
  runDriverContract,
  runNxNDetectMatrix
} = require("./helpers/driver-contract.js");

const bundle = require("../extension/controls-bundle.js");
const { registry: api } = bundle;
const {
  EVIDENCE_TIERS,
  EVIDENCE_TIER_ORDER,
  CONTROL_KINDS,
  FAILURE_REASONS,
  isDisabledControl,
  isForbiddenControl,
  validateDriver,
  validateDetection,
  createRegistry,
  createDefaultRegistry,
  defaultRegistry
} = api;

function makeDom(t, html) {
  const dom = new JSDOM(`<!doctype html><body>${html}</body>`, {
    url: "https://jobs.example.test/apply",
    runScripts: "outside-only",
    pretendToBeVisual: true
  });
  t.after(() => dom.window.close());
  return dom;
}

function makeSimpleDriver({ id, kinds = ["custom-select"], tier = EVIDENCE_TIERS.OWNED, selector, kind = kinds[0], disabledSelector = ".is-disabled", multipleSelector = ".is-multiple" }) {
  return {
    id,
    kinds,
    tier,
    detect(node) {
      if (!node || typeof node.closest !== "function") return null;
      const root = node.closest(selector);
      if (!root) return null;
      return {
        root,
        kind,
        evidence: `${tier}:${selector}`,
        disabled: Boolean(
          isDisabledControl(root) ||
          isDisabledControl(node) ||
          (disabledSelector && root.matches(disabledSelector))
        ),
        multiple: Boolean(multipleSelector && root.matches(multipleSelector))
      };
    }
  };
}

// ---------------------------------------------------------------------------
// 1. Architecture hygiene & bundle exposure
// ---------------------------------------------------------------------------

test("src/controls/core contains zero UI-library-specific CSS prefixes", () => {
  const coreDir = path.join(__dirname, "..", "src", "controls", "core");
  const files = fs.readdirSync(coreDir).filter((file) => file.endsWith(".js"));
  assert.ok(files.length >= 2, "expected driver.js and registry.js under src/controls/core/");
  const forbiddenPrefixes = /\b(?:ant|el|next|ivu|arco|layui|atsx)-|\bud__|\bui-(?:select|picker|cascader)|\bsd-Dropdown\b/i;
  for (const file of files) {
    const source = fs.readFileSync(path.join(coreDir, file), "utf8");
    const match = source.match(forbiddenPrefixes);
    assert.equal(match, null, `src/controls/core/${file} must not reference library prefix "${match?.[0]}"`);
  }
});

test("ResumeProControlRegistry is exposed in Node CJS and browser/VM environments", (t) => {
  assert.equal(typeof bundle.controls?.create, "function");
  assert.equal(typeof bundle.customControls?.describe, "function");
  assert.equal(typeof api, "object");
  assert.equal(api, globalThis.ResumeProControlRegistry);
  assert.equal(typeof createRegistry, "function");
  assert.equal(typeof createDefaultRegistry, "function");
  assert.equal(typeof validateDriver, "function");
  assert.equal(typeof validateDetection, "function");
  assert.equal(typeof isForbiddenControl, "function");
  assert.deepEqual(EVIDENCE_TIERS, {
    OWNED: "owned-structure",
    WIRED_ARIA: "wired-aria",
    GENERIC: "generic"
  });
  assert.deepEqual(EVIDENCE_TIER_ORDER, ["owned-structure", "wired-aria", "generic"]);
  assert.ok(CONTROL_KINDS.includes("custom-select"));
  assert.ok(CONTROL_KINDS.includes("date"));
  assert.ok(CONTROL_KINDS.includes("cascader"));
  assert.equal(FAILURE_REASONS.AMBIGUOUS_CONTROL, "ambiguous_control");
  assert.equal(FAILURE_REASONS.UNSUPPORTED_CONTROL, "unsupported_control");
  assert.equal(FAILURE_REASONS.DISABLED_CONTROL, "disabled_control");
  assert.deepEqual(createDefaultRegistry().list(), [], "createDefaultRegistry() starts empty");
  const EXPECTED_DRIVER_IDS = ["fusion", "iview", "antd", "element", "arco", "layui", "boss", "ud", "aria", "generic"];
  assert.deepEqual(defaultRegistry.list().map((d) => d.id), EXPECTED_DRIVER_IDS, "defaultRegistry registers all 10 isolated drivers");

  // Browser VM (loadControlStack into jsdom)
  const dom = makeDom(t, "<form></form>");
  loadControlStack(dom.window);
  assert.equal(typeof dom.window.ResumeProControlRegistry?.createRegistry, "function");
  assert.equal(dom.window.globalThis.ResumeProControlRegistry, dom.window.self.ResumeProControlRegistry);
  assert.deepEqual(
    Array.from(dom.window.ResumeProControlRegistry.defaultRegistry.list(), (d) => d.id),
    EXPECTED_DRIVER_IDS
  );

  // Plain VM contexts with and without separate `self`
  for (const context of [{}, { self: {} }]) {
    loadExtensionScripts(context, { scripts: ["boss-campus.js", "controls-bundle.js"] });
    assert.equal(typeof context.ResumeProControlRegistry?.createRegistry, "function");
    if (context.self) {
      assert.equal(context.ResumeProControlRegistry, context.self.ResumeProControlRegistry);
    }
  }
});

// ---------------------------------------------------------------------------
// 2. validateDriver & validateDetection
// ---------------------------------------------------------------------------

test("validateDriver accepts valid minimal and full drivers and rejects malformed ones", () => {
  const minimal = {
    id: "sample-min",
    kinds: ["custom-select"],
    tier: EVIDENCE_TIERS.OWNED,
    detect: () => null
  };
  assert.equal(validateDriver(minimal), minimal);

  const full = {
    ...minimal,
    id: "sample-full",
    kinds: ["custom-select", "date"],
    describe: () => ({}),
    read: () => "",
    operate: async () => ({ ok: true }),
    cleanup: async () => {},
    matchesPopup: () => false,
    parseCalendarView: () => null
  };
  assert.equal(validateDriver(full), full);

  const invalidCases = [
    ["null", null],
    ["array", []],
    ["missing id", { kinds: ["custom-select"], tier: EVIDENCE_TIERS.OWNED, detect: () => null }],
    ["blank id", { id: "  ", kinds: ["custom-select"], tier: EVIDENCE_TIERS.OWNED, detect: () => null }],
    ["empty kinds", { id: "x", kinds: [], tier: EVIDENCE_TIERS.OWNED, detect: () => null }],
    ["duplicate kinds", { id: "x", kinds: ["date", "date"], tier: EVIDENCE_TIERS.OWNED, detect: () => null }],
    ["non-string kind", { id: "x", kinds: [123], tier: EVIDENCE_TIERS.OWNED, detect: () => null }],
    ["unknown kind", { id: "x", kinds: ["unknown-widget"], tier: EVIDENCE_TIERS.OWNED, detect: () => null }],
    ["untrimmed kind", { id: "x", kinds: [" date "], tier: EVIDENCE_TIERS.OWNED, detect: () => null }],
    ["invalid tier", { id: "x", kinds: ["date"], tier: "custom-tier", detect: () => null }],
    ["missing detect", { id: "x", kinds: ["date"], tier: EVIDENCE_TIERS.OWNED }],
    ["non-function optional operate", { id: "x", kinds: ["date"], tier: EVIDENCE_TIERS.OWNED, detect: () => null, operate: "nope" }],
    ["non-function optional parseCalendarView", { id: "x", kinds: ["date"], tier: EVIDENCE_TIERS.OWNED, detect: () => null, parseCalendarView: 42 }]
  ];

  for (const [label, candidate] of invalidCases) {
    assert.throws(() => validateDriver(candidate), TypeError, `should reject: ${label}`);
  }
});

test("validateDetection enforces { root, kind, evidence, disabled, multiple }", (t) => {
  const dom = makeDom(t, '<div class="box"></div>');
  const root = dom.window.document.querySelector(".box");
  const driver = { id: "demo", kinds: ["custom-select"], tier: EVIDENCE_TIERS.OWNED, detect: () => null };

  const valid = { root, kind: "custom-select", evidence: ["root:.box"], disabled: false, multiple: false };
  assert.equal(validateDetection(valid, driver), valid);

  assert.throws(() => validateDetection({ ...valid, root: null }, driver), TypeError);
  assert.throws(() => validateDetection({ ...valid, kind: "date" }, driver), TypeError);
  assert.throws(() => validateDetection({ ...valid, evidence: "" }, driver), TypeError);
  assert.throws(() => validateDetection({ ...valid, evidence: [] }, driver), TypeError);
  assert.throws(() => validateDetection({ ...valid, disabled: "false" }, driver), TypeError);
  assert.throws(() => validateDetection({ ...valid, multiple: 0 }, driver), TypeError);
});

// ---------------------------------------------------------------------------
// 3. isForbiddenControl & isDisabledControl
// ---------------------------------------------------------------------------

test("isForbiddenControl deterministically refuses forbidden inputs/buttons while allowing popup buttons", (t) => {
  const dom = makeDom(t, `
    <form>
      <input id="pwd" type="password">
      <input id="file" type="file">
      <input id="hidden" type="hidden">
      <input id="submit-in" type="submit">
      <input id="reset-in" type="reset">
      <input id="img-in" type="image" alt="go">
      <input id="btn-plain" type="button" value="Click">
      <input id="btn-popup" type="button" aria-haspopup="listbox" value="Choose">
      <button id="b-submit" type="submit">Submit</button>
      <button id="b-submit-popup" type="submit" aria-haspopup="listbox">Submit Popup</button>
      <button id="b-implicit-popup" aria-haspopup="listbox">Implicit Submit Popup</button>
      <button id="b-invalid-type-popup" type="foo" aria-haspopup="listbox">Invalid Type Popup</button>
      <button id="b-reset" type="reset">Reset</button>
      <button id="b-plain" type="button">Cancel</button>
      <button id="b-combobox" type="button" role="combobox">Select</button>
      <button id="b-listbox" type="button" aria-haspopup="listbox">Select</button>
      <input id="text-ok" type="text">
      <input id="text-disabled" type="text" disabled>
      <div id="aria-disabled" aria-disabled="true"><input id="nested-in-aria-disabled" type="text"></div>
      <div id="aria-disabled-upper" aria-disabled="TRUE"><input id="nested-in-aria-disabled-upper" type="text"></div>
    </form>
  `);
  const byId = (id) => dom.window.document.getElementById(id);

  for (const id of [
    "pwd",
    "file",
    "hidden",
    "submit-in",
    "reset-in",
    "img-in",
    "btn-plain",
    "b-submit",
    "b-submit-popup",
    "b-implicit-popup",
    "b-invalid-type-popup",
    "b-reset",
    "b-plain"
  ]) {
    assert.equal(isForbiddenControl(byId(id)), true, `${id} must be forbidden`);
    assert.equal(isForbiddenControl(byId(id), { includeDisabled: false }), true, `${id} must be forbidden even ignoring disabled`);
  }

  for (const id of ["btn-popup", "b-combobox", "b-listbox", "text-ok"]) {
    assert.equal(isForbiddenControl(byId(id)), false, `${id} must be allowed`);
  }

  assert.equal(isForbiddenControl(byId("text-disabled")), true);
  assert.equal(isForbiddenControl(byId("text-disabled"), { includeDisabled: false }), false);
  assert.equal(isForbiddenControl(byId("aria-disabled")), true);
  assert.equal(isForbiddenControl(byId("nested-in-aria-disabled")), true);
  assert.equal(isDisabledControl(byId("aria-disabled-upper")), true);
  assert.equal(isDisabledControl(byId("nested-in-aria-disabled-upper")), true);
  assert.equal(isForbiddenControl(byId("nested-in-aria-disabled-upper")), true);
  assert.equal(isForbiddenControl(null), true);
  assert.equal(isForbiddenControl(dom.window.document.createTextNode("hi")), true);
});

test("isDisabledControl and registry.detect enforce HTML <fieldset disabled> and first <legend> rules", (t) => {
  const dom = makeDom(t, `
    <form>
      <fieldset id="fs-plain" disabled>
        <div id="custom-in-fs" class="alpha-select" role="combobox" aria-haspopup="listbox">
          <input id="input-in-fs" type="text" readonly>
        </div>
      </fieldset>

      <fieldset id="fs-legends" disabled>
        <legend id="first-legend">
          <div id="custom-in-first-legend" class="alpha-select" role="combobox" aria-haspopup="listbox">
            <input id="input-in-first-legend" type="text" readonly>
          </div>
        </legend>
        <legend id="second-legend">
          <div id="custom-in-second-legend" class="alpha-select" role="combobox" aria-haspopup="listbox">
            <input id="input-in-second-legend" type="text" readonly>
          </div>
        </legend>
      </fieldset>

      <fieldset id="fs-indirect-legend" disabled>
        <div>
          <legend>
            <div id="custom-in-indirect-legend" class="alpha-select">
              <input id="input-in-indirect-legend" type="text" readonly>
            </div>
          </legend>
        </div>
      </fieldset>

      <fieldset id="fs-outer" disabled>
        <legend>Outer Legend</legend>
        <fieldset id="fs-inner">
          <legend id="inner-first-legend">
            <div id="custom-in-nested-fs-legend" class="alpha-select">
              <input id="input-in-nested-fs-legend" type="text" readonly>
            </div>
          </legend>
        </fieldset>
      </fieldset>
    </form>
  `);
  const byId = (id) => dom.window.document.getElementById(id);
  const reg = createRegistry([makeSimpleDriver({ id: "alpha", selector: ".alpha-select" })]);

  // 1. Custom control <div> and <input> inside <fieldset disabled> -> disabled & rejected by detect()
  for (const id of ["custom-in-fs", "input-in-fs"]) {
    const el = byId(id);
    assert.equal(isDisabledControl(el), true, `${id} must be disabled inside <fieldset disabled>`);
    assert.equal(isForbiddenControl(el), true, `${id} must be forbidden by default`);
    const writable = reg.detect(el);
    assert.equal(writable.status, "forbidden");
    assert.equal(writable.reason, FAILURE_REASONS.DISABLED_CONTROL);
    const inspected = reg.detect(el, { includeDisabled: true });
    assert.equal(inspected.status, "matched");
    assert.equal(inspected.detection.disabled, true);
  }

  // 2. Control inside the FIRST <legend> direct child of <fieldset disabled> -> NOT disabled
  for (const id of ["custom-in-first-legend", "input-in-first-legend"]) {
    const el = byId(id);
    assert.equal(isDisabledControl(el), false, `${id} inside first direct <legend> must NOT be disabled`);
    assert.equal(isForbiddenControl(el), false, `${id} inside first direct <legend> must be allowed`);
    const res = reg.detect(el);
    assert.equal(res.status, "matched");
    assert.equal(res.driver.id, "alpha");
    assert.equal(res.detection.disabled, false);
  }

  // 3. Control inside a SECOND <legend> direct child (or non-direct <legend>) -> disabled
  for (const id of [
    "custom-in-second-legend",
    "input-in-second-legend",
    "custom-in-indirect-legend",
    "input-in-indirect-legend"
  ]) {
    const el = byId(id);
    assert.equal(isDisabledControl(el), true, `${id} must be disabled`);
    const writable = reg.detect(el);
    assert.equal(writable.status, "forbidden");
    assert.equal(writable.reason, FAILURE_REASONS.DISABLED_CONTROL);
    const inspected = reg.detect(el, { includeDisabled: true });
    assert.equal(inspected.status, "matched");
    assert.equal(inspected.detection.disabled, true);
  }

  // 4. Nested <fieldset disabled> wrapping an inner <fieldset> whose first <legend> contains the control -> disabled
  for (const id of ["custom-in-nested-fs-legend", "input-in-nested-fs-legend"]) {
    const el = byId(id);
    assert.equal(isDisabledControl(el), true, `${id} must be disabled by outer <fieldset disabled>`);
    const writable = reg.detect(el);
    assert.equal(writable.status, "forbidden");
    assert.equal(writable.reason, FAILURE_REASONS.DISABLED_CONTROL);
    const inspected = reg.detect(el, { includeDisabled: true });
    assert.equal(inspected.status, "matched");
    assert.equal(inspected.detection.disabled, true);
  }
});

// ---------------------------------------------------------------------------
// 4. ControlRegistry: registration, tier precedence, fail-closed conflicts, detectAll
// ---------------------------------------------------------------------------

test("createRegistry supports registration APIs, freezes snapshots, and rejects duplicate driver IDs", () => {
  const mutableKinds = ["custom-select"];
  const d1 = makeSimpleDriver({ id: "lib-a", kinds: mutableKinds, selector: ".lib-a" });
  const d2 = makeSimpleDriver({ id: "lib-b", selector: ".lib-b" });
  const reg = createRegistry([d1]);

  assert.equal(reg.has("lib-a"), true);
  assert.equal(reg.has("lib-b"), false);
  assert.equal(reg.get("lib-a").id, "lib-a");
  assert.equal(Object.isFrozen(reg.get("lib-a")), true);
  assert.equal(Object.isFrozen(reg.get("lib-a").kinds), true);
  assert.equal(reg.get("lib-b"), undefined);
  assert.equal(reg.register(d2), reg);
  assert.deepEqual(reg.list().map((d) => d.id), ["lib-a", "lib-b"]);

  // Mutating caller's driver object or kinds array after register() must not affect the registry
  d1.id = "corrupted";
  d1.tier = "invalid-tier";
  d1.detect = () => { throw new Error("corrupted"); };
  mutableKinds.push("date");
  assert.equal(reg.has("lib-a"), true);
  assert.equal(reg.get("lib-a").id, "lib-a");
  assert.equal(reg.get("lib-a").tier, EVIDENCE_TIERS.OWNED);
  assert.deepEqual(reg.get("lib-a").kinds, ["custom-select"]);

  // list() returns a copy, not internal state
  const copy = reg.list();
  copy.pop();
  assert.equal(reg.list().length, 2);

  assert.throws(() => reg.register(makeSimpleDriver({ id: "lib-a", selector: ".other" })), /already registered/);
});

test("registry.detect rejects non-elements, forbidden inputs, and disabled controls before invoking drivers", (t) => {
  const dom = makeDom(t, `
    <input id="pwd" type="password">
    <input id="dis" type="text" disabled>
    <div id="custom-dis" class="alpha-select is-disabled"><input readonly></div>
  `);
  let calls = 0;
  const driver = {
    id: "alpha",
    kinds: ["custom-select"],
    tier: EVIDENCE_TIERS.OWNED,
    detect(node, env) {
      calls += 1;
      assert.equal(env.readOnly, true, "registry must always pass env.readOnly = true");
      const root = node.closest(".alpha-select");
      if (!root) return null;
      return {
        root,
        kind: "custom-select",
        evidence: "owned:.alpha-select",
        disabled: root.classList.contains("is-disabled"),
        multiple: false
      };
    }
  };
  const reg = createRegistry([driver]);

  assert.deepEqual(reg.detect(null), {
    status: "forbidden",
    reason: FAILURE_REASONS.UNSUPPORTED_CONTROL,
    driver: null,
    detection: null
  });
  assert.deepEqual(reg.detect(dom.window.document.createTextNode("text")), {
    status: "forbidden",
    reason: FAILURE_REASONS.UNSUPPORTED_CONTROL,
    driver: null,
    detection: null
  });
  assert.deepEqual(reg.detect(dom.window.document.getElementById("pwd")), {
    status: "forbidden",
    reason: FAILURE_REASONS.UNSUPPORTED_CONTROL,
    driver: null,
    detection: null
  });
  assert.deepEqual(reg.detect(dom.window.document.getElementById("dis")), {
    status: "forbidden",
    reason: FAILURE_REASONS.DISABLED_CONTROL,
    driver: null,
    detection: null
  });
  assert.equal(calls, 0, "drivers must not be invoked on forbidden or native-disabled elements");

  // Library-level disabled class (detected as disabled: true)
  const customDis = dom.window.document.getElementById("custom-dis");
  const blocked = reg.detect(customDis);
  assert.equal(blocked.status, "forbidden");
  assert.equal(blocked.reason, FAILURE_REASONS.DISABLED_CONTROL);
  assert.equal(blocked.driver.id, "alpha");
  assert.equal(blocked.detection.disabled, true);

  // Opt-in includeDisabled returns matched with disabled: true
  const callerEnv = { includeDisabled: true };
  const allowed = reg.detect(customDis, callerEnv);
  assert.equal(allowed.status, "matched");
  assert.equal(allowed.detection.disabled, true);
  assert.equal(callerEnv.readOnly, undefined, "registry must not mutate caller env");
});

test("registry.detect fails closed with ambiguous_control on equal-priority collisions regardless of registration order", (t) => {
  const dom = makeDom(t, `
    <div id="same" class="lib-one lib-two"><input readonly></div>
    <div id="outer" class="lib-one"><div id="inner" class="lib-two"><input readonly></div></div>
    <div id="outer-conflict" class="lib-one"><div id="inner-conflict" class="lib-two lib-three"><input readonly></div></div>
    <div id="disjoint-wrap"><div id="sib-a" class="sib-a"></div><div id="sib-b" class="sib-b"></div><input id="disjoint-in"></div>
  `);
  const d1 = makeSimpleDriver({ id: "lib-one", selector: ".lib-one" });
  const d2 = makeSimpleDriver({ id: "lib-two", selector: ".lib-two" });
  const d3 = makeSimpleDriver({ id: "lib-three", selector: ".lib-three" });
  const dFallback = makeSimpleDriver({ id: "generic-fallback", tier: EVIDENCE_TIERS.GENERIC, selector: "div" });

  // 1. Same root claimed by two owned-structure drivers -> ambiguous_control (never falls through to generic)
  const regForward = createRegistry([d1, d2, dFallback]);
  const regReverse = createRegistry([dFallback, d2, d1]);
  const sameInput = dom.window.document.querySelector("#same input");

  for (const reg of [regForward, regReverse]) {
    const res = reg.detect(sameInput);
    assert.equal(res.status, "ambiguous");
    assert.equal(res.reason, FAILURE_REASONS.AMBIGUOUS_CONTROL);
    assert.equal(res.driver, null);
    assert.equal(res.detection, null);
    assert.deepEqual(
      res.candidates.map((c) => c.driverId),
      ["lib-one", "lib-two"],
      "candidates must be deterministically sorted by driverId"
    );
  }

  // 2. Strictly nested sub-root: inner strictly enclosed by outer -> inner wins in both registration orders
  const nestedInput = dom.window.document.querySelector("#inner input");
  for (const reg of [regForward, regReverse]) {
    const res = reg.detect(nestedInput);
    assert.equal(res.status, "matched");
    assert.equal(res.driver.id, "lib-two");
    assert.equal(res.detection.root, dom.window.document.getElementById("inner"));
  }

  // 3. Outer encloses TWO competing drivers on the same inner root -> still ambiguous!
  const regThreeForward = createRegistry([d1, d2, d3]);
  const regThreeReverse = createRegistry([d3, d2, d1]);
  const innerConflictInput = dom.window.document.querySelector("#inner-conflict input");
  for (const reg of [regThreeForward, regThreeReverse]) {
    const res = reg.detect(innerConflictInput);
    assert.equal(res.status, "ambiguous");
    assert.equal(res.reason, FAILURE_REASONS.AMBIGUOUS_CONTROL);
    assert.deepEqual(res.candidates.map((c) => c.driverId), ["lib-one", "lib-three", "lib-two"]);
  }

  // 4. Unrelated roots that do NOT contain `node` are rejected on both single and multi-driver registries
  const dUnrelatedA = {
    id: "unrelated-a",
    kinds: ["custom-select"],
    tier: EVIDENCE_TIERS.OWNED,
    detect(node) {
      if (node.id !== "disjoint-in") return null;
      return { root: node.ownerDocument.getElementById("sib-a"), kind: "custom-select", evidence: "sib-a", disabled: false, multiple: false };
    }
  };
  const dUnrelatedB = {
    id: "unrelated-b",
    kinds: ["custom-select"],
    tier: EVIDENCE_TIERS.OWNED,
    detect(node) {
      if (node.id !== "disjoint-in") return null;
      return { root: node.ownerDocument.getElementById("sib-b"), kind: "custom-select", evidence: "sib-b", disabled: false, multiple: false };
    }
  };
  const disjointNode = dom.window.document.getElementById("disjoint-in");
  const singleUnrelatedRes = createRegistry([dUnrelatedA]).detect(disjointNode);
  assert.equal(singleUnrelatedRes.status, "unmatched", "single driver returning unrelated root must never return matched");
  assert.equal(singleUnrelatedRes.driver, null);
  const multiUnrelatedRes = createRegistry([dUnrelatedA, dUnrelatedB]).detect(disjointNode);
  assert.equal(multiUnrelatedRes.status, "unmatched", "unrelated roots must be rejected rather than matched");
});

test("registry refuses forbidden winner.detection.root and isolates throwing/malformed drivers", (t) => {
  const dom = makeDom(t, `
    <form>
      <button id="submit-btn" type="submit" class="claimed-btn"><span id="inner-span">提交</span></button>
      <div id="good" class="alpha-select"><input readonly></div>
      <div id="upper-dis" aria-disabled="TRUE"><div id="upper-dis-select" class="alpha-select"><input readonly></div></div>
    </form>
  `);

  // 1. Driver matching inner <span> inside <button type="submit"> returns forbidden(unsupported_control)
  const btnDriver = makeSimpleDriver({ id: "btn-claimer", selector: ".claimed-btn" });
  const btnReg = createRegistry([btnDriver]);
  const spanRes = btnReg.detect(dom.window.document.getElementById("inner-span"));
  assert.equal(spanRes.status, "forbidden");
  assert.equal(spanRes.reason, FAILURE_REASONS.UNSUPPORTED_CONTROL);
  assert.equal(spanRes.driver.id, "btn-claimer");
  assert.equal(spanRes.detection.root, dom.window.document.getElementById("submit-btn"));

  // 2. Ancestor aria-disabled="TRUE" is rejected as disabled_control
  const alphaOnlyReg = createRegistry([makeSimpleDriver({ id: "alpha", selector: ".alpha-select" })]);
  const upperDisRes = alphaOnlyReg.detect(dom.window.document.querySelector("#upper-dis-select input"));
  assert.equal(upperDisRes.status, "forbidden");
  assert.equal(upperDisRes.reason, FAILURE_REASONS.DISABLED_CONTROL);

  // 3. Throwing and malformed drivers never crash detect() or detectAll() for healthy drivers
  const throwingDriver = {
    id: "boom-driver",
    kinds: ["custom-select"],
    tier: EVIDENCE_TIERS.OWNED,
    detect() {
      throw new Error("boom inside detect");
    }
  };
  const malformedDriver = {
    id: "malformed-driver",
    kinds: ["custom-select"],
    tier: EVIDENCE_TIERS.OWNED,
    detect() {
      return { root: null, kind: "custom-select", evidence: "bad", disabled: false, multiple: false };
    }
  };
  const healthyDriver = makeSimpleDriver({ id: "alpha", selector: ".alpha-select" });
  const isolatedReg = createRegistry([throwingDriver, malformedDriver, healthyDriver]);

  const goodRes = isolatedReg.detect(dom.window.document.querySelector("#good input"));
  assert.equal(goodRes.status, "matched");
  assert.equal(goodRes.driver.id, "alpha");

  const all = isolatedReg.detectAll(dom.window.document);
  assert.equal(all.length, 1);
  assert.equal(all[0].driver.id, "alpha");
  assert.equal(all[0].detection.root.id, "good");
});

test("registry enforces strict tier precedence: owned-structure > wired-aria > generic", (t) => {
  const dom = makeDom(t, `
    <div id="owned" class="owned-box" role="combobox" aria-haspopup="listbox"><input readonly></div>
    <div id="aria-only" class="plain-box" role="combobox" aria-haspopup="listbox"><input readonly></div>
    <div id="aria-conflict" class="plain-box" role="combobox" aria-haspopup="listbox" data-alt-aria="1"><input readonly></div>
    <div id="generic-only" class="plain-box"><input readonly></div>
    <span id="nothing">plain text</span>
  `);

  const invoked = [];
  const ownedDriver = {
    id: "owned-lib",
    kinds: ["custom-select"],
    tier: EVIDENCE_TIERS.OWNED,
    detect(node) {
      invoked.push("owned-lib");
      const root = node.closest(".owned-box");
      return root ? { root, kind: "custom-select", evidence: "owned:.owned-box", disabled: false, multiple: false } : null;
    }
  };
  const ariaDriver = {
    id: "wired-aria-main",
    kinds: ["custom-select"],
    tier: EVIDENCE_TIERS.WIRED_ARIA,
    detect(node) {
      invoked.push("wired-aria-main");
      const root = node.closest('[role="combobox"]');
      return root ? { root, kind: "custom-select", evidence: "aria:combobox", disabled: false, multiple: false } : null;
    }
  };
  const altAriaDriver = {
    id: "wired-aria-alt",
    kinds: ["custom-select"],
    tier: EVIDENCE_TIERS.WIRED_ARIA,
    detect(node) {
      invoked.push("wired-aria-alt");
      const root = node.closest('[data-alt-aria="1"]');
      return root ? { root, kind: "custom-select", evidence: "aria:alt", disabled: false, multiple: false } : null;
    }
  };
  const genericDriver = {
    id: "generic-select",
    kinds: ["custom-select"],
    tier: EVIDENCE_TIERS.GENERIC,
    detect(node) {
      invoked.push("generic-select");
      const root = node.closest(".plain-box");
      return root ? { root, kind: "custom-select", evidence: "generic:.plain-box", disabled: false, multiple: false } : null;
    }
  };

  // Register deliberately in reverse tier order to confirm tier authority beats registration order.
  const reg = createRegistry([genericDriver, altAriaDriver, ariaDriver, ownedDriver]);

  invoked.length = 0;
  const ownedRes = reg.detect(dom.window.document.querySelector("#owned input"));
  assert.equal(ownedRes.status, "matched");
  assert.equal(ownedRes.driver.id, "owned-lib");
  assert.deepEqual(invoked, ["owned-lib"], "lower tiers must not run when owned-structure matches");

  invoked.length = 0;
  const ariaRes = reg.detect(dom.window.document.querySelector("#aria-only input"));
  assert.equal(ariaRes.status, "matched");
  assert.equal(ariaRes.driver.id, "wired-aria-main");
  assert.ok(!invoked.includes("generic-select"), "generic tier must not run when wired-aria matches");

  invoked.length = 0;
  const ariaAmbiguous = reg.detect(dom.window.document.querySelector("#aria-conflict input"));
  assert.equal(ariaAmbiguous.status, "ambiguous");
  assert.equal(ariaAmbiguous.reason, FAILURE_REASONS.AMBIGUOUS_CONTROL);
  assert.ok(!invoked.includes("generic-select"), "generic tier must not run when wired-aria is ambiguous");

  const genericRes = reg.detect(dom.window.document.querySelector("#generic-only input"));
  assert.equal(genericRes.status, "matched");
  assert.equal(genericRes.driver.id, "generic-select");

  const unmatchedRes = reg.detect(dom.window.document.getElementById("nothing"));
  assert.deepEqual(unmatchedRes, {
    status: "unmatched",
    reason: "",
    driver: null,
    detection: null
  });
});

test("registry.detectAll deduplicates per control root and reports both matched and ambiguous controls", (t) => {
  const dom = makeDom(t, `
    <form>
      <input type="password" name="pwd">
      <div id="a1" class="alpha-select"><div class="inner"><input readonly></div></div>
      <div id="b1" class="beta-picker"><input readonly></div>
      <div id="conflict" class="alpha-select beta-picker"><input readonly></div>
    </form>
  `);
  const reg = createRegistry([
    makeSimpleDriver({ id: "alpha", kinds: ["custom-select"], selector: ".alpha-select" }),
    makeSimpleDriver({ id: "beta", kinds: ["date"], selector: ".beta-picker" })
  ]);

  const spy = createReadOnlySpy(dom);
  try {
    const found = reg.detectAll(dom.window.document);
    spy.assertClean("registry.detectAll");
    assert.equal(found.length, 3);
    assert.equal(found[0].status, "matched");
    assert.equal(found[0].driver.id, "alpha");
    assert.equal(found[0].detection.root.id, "a1");
    assert.equal(found[1].status, "matched");
    assert.equal(found[1].driver.id, "beta");
    assert.equal(found[1].detection.root.id, "b1");
    assert.equal(found[2].status, "ambiguous");
    assert.equal(found[2].reason, FAILURE_REASONS.AMBIGUOUS_CONTROL);
  } finally {
    spy.dispose();
  }
});

// ---------------------------------------------------------------------------
// 5. Read-only spy catches misbehaving drivers
// ---------------------------------------------------------------------------

test("createReadOnlySpy catches DOM mutations and dispatched click/input/change events", (t) => {
  // 5a: DOM attribute mutation inside detect()
  {
    const dom = makeDom(t, '<div class="alpha-select"><input readonly></div>');
    const spy = createReadOnlySpy(dom);
    try {
      const node = dom.window.document.querySelector(".alpha-select");
      node.setAttribute("data-touched", "1");
      assert.throws(() => spy.assertClean("mutating driver"), /expected 0 DOM mutations/);
    } finally {
      spy.dispose();
    }
  }

  // 5b: Dispatched non-bubbling input event inside detect()
  {
    const dom = makeDom(t, '<div class="alpha-select"><input></div>');
    const spy = createReadOnlySpy(dom);
    try {
      const input = dom.window.document.querySelector("input");
      input.dispatchEvent(new dom.window.Event("input", { bubbles: false }));
      assert.throws(() => spy.assertClean("event-dispatching driver"), /expected 0 DOM events.*"input"/);
    } finally {
      spy.dispose();
    }
  }

  // 5c: Calling .click() inside detect()
  {
    const dom = makeDom(t, '<div class="alpha-select"><input></div>');
    const spy = createReadOnlySpy(dom);
    try {
      dom.window.document.querySelector(".alpha-select").click();
      assert.throws(() => spy.assertClean("clicking driver"), /expected 0 DOM events.*"click"/);
    } finally {
      spy.dispose();
    }
  }

  // 5d: Direct form-control property writes (value, checked, selectedIndex) invisible to MutationObserver
  {
    const dom = makeDom(
      t,
      '<form><input id="txt" value="orig"><input id="chk" type="checkbox"><select id="sel"><option>A</option><option>B</option></select></form>'
    );
    const spy = createReadOnlySpy(dom);
    try {
      dom.window.document.getElementById("txt").value = "hack";
      assert.throws(
        () => spy.assertClean("value-mutating driver"),
        /expected 0 form-control property mutations.*"hack"/
      );
    } finally {
      spy.dispose();
    }
  }
  {
    const dom = makeDom(t, '<form><input id="chk" type="checkbox"></form>');
    const spy = createReadOnlySpy(dom);
    try {
      dom.window.document.getElementById("chk").checked = true;
      assert.throws(
        () => spy.assertClean("checkbox-mutating driver"),
        /expected 0 form-control property mutations.*"checked"/
      );
    } finally {
      spy.dispose();
    }
  }
  {
    const dom = makeDom(t, '<form><select id="sel"><option>A</option><option>B</option></select></form>');
    const spy = createReadOnlySpy(dom);
    try {
      dom.window.document.getElementById("sel").selectedIndex = 1;
      assert.throws(
        () => spy.assertClean("select-mutating driver"),
        /expected 0 form-control property mutations.*"selectedIndex"/
      );
    } finally {
      spy.dispose();
    }
  }
});

// ---------------------------------------------------------------------------
// 6. Self-contained test drivers exercising runDriverContract & runNxNDetectMatrix
// ---------------------------------------------------------------------------

const alphaSelectDriver = {
  id: "alpha-select",
  kinds: ["custom-select"],
  tier: EVIDENCE_TIERS.OWNED,
  detect(node) {
    if (!node || typeof node.closest !== "function") return null;
    if (isForbiddenControl(node, { includeDisabled: false })) return null;
    const root = node.closest(".alpha-select");
    if (!root) return null;
    return {
      root,
      kind: "custom-select",
      evidence: ["owned:.alpha-select"],
      disabled: isDisabledControl(root) || isDisabledControl(node) || root.classList.contains("alpha-select-disabled"),
      multiple: root.classList.contains("alpha-select-multiple")
    };
  },
  describe(detection) {
    return { library: "alpha-select", kind: detection.kind, multiple: detection.multiple };
  },
  read(detection) {
    const input = detection.root.querySelector("input");
    return input ? input.value : detection.root.textContent.trim();
  },
  async operate(detection, value, env = {}) {
    if (env.isCurrent && !env.isCurrent()) {
      return { ok: false, reason: FAILURE_REASONS.CANCELLED };
    }
    if (env.readOnly) {
      return { ok: false, reason: FAILURE_REASONS.UNSUPPORTED_CONTROL };
    }
    if (detection.disabled || isDisabledControl(detection.root)) {
      return { ok: false, reason: FAILURE_REASONS.DISABLED_CONTROL };
    }
    if (env.beforeWrite && !env.beforeWrite()) {
      return { ok: false, reason: FAILURE_REASONS.VALUE_CHANGED };
    }
    const input = detection.root.querySelector("input");
    if (!input) return { ok: false, reason: FAILURE_REASONS.ELEMENT_DISCONNECTED };
    input.value = String(value);
    detection.root.setAttribute("data-open", "true");
    return { ok: true, reason: "", value: input.value };
  },
  async cleanup(detection) {
    detection.root.removeAttribute("data-open");
  }
};

const betaDateDriver = makeSimpleDriver({
  id: "beta-date",
  kinds: ["date"],
  tier: EVIDENCE_TIERS.OWNED,
  selector: ".beta-date-picker",
  disabledSelector: ".beta-date-disabled"
});

const gammaCascaderDriver = makeSimpleDriver({
  id: "gamma-cascader",
  kinds: ["cascader"],
  tier: EVIDENCE_TIERS.OWNED,
  selector: ".gamma-cascader",
  disabledSelector: ".gamma-cascader-disabled"
});

runDriverContract(test, alphaSelectDriver, {
  positive: [
    {
      name: "single select",
      html: '<form><div class="alpha-select"><input readonly value="本科"></div></form>',
      selector: ".alpha-select input",
      expectedKind: "custom-select",
      expectedDisabled: false,
      expectedMultiple: false,
      expectedRootSelector: ".alpha-select"
    },
    {
      name: "multiple select",
      html: '<form><div class="alpha-select alpha-select-multiple"><input readonly></div></form>',
      selector: ".alpha-select",
      expectedKind: "custom-select",
      expectedDisabled: false,
      expectedMultiple: true
    }
  ],
  foreign: [
    {
      name: "beta date picker",
      library: "beta-date",
      html: '<form><div class="beta-date-picker"><input readonly></div></form>',
      selector: ".beta-date-picker input"
    },
    {
      name: "gamma cascader",
      library: "gamma-cascader",
      html: '<form><div class="gamma-cascader"><input readonly></div></form>',
      selector: ".gamma-cascader input"
    }
  ],
  disabled: [
    {
      name: "alpha library-disabled select",
      html: '<form><div class="alpha-select alpha-select-disabled"><input readonly></div></form>',
      selector: ".alpha-select"
    }
  ],
  operate: {
    fixture: {
      name: "editable alpha select",
      html: '<form><div class="alpha-select"><input readonly value=""></div></form>',
      selector: ".alpha-select input"
    },
    value: "硕士",
    disabledFixture: {
      name: "disabled alpha select",
      html: '<form><div class="alpha-select alpha-select-disabled"><input readonly></div></form>',
      selector: ".alpha-select"
    },
    readonlyFixture: {
      name: "readonly operate check",
      html: '<form><div class="alpha-select"><input readonly value=""></div></form>',
      selector: ".alpha-select input"
    },
    verify({ detection }, result) {
      assert.equal(result.value, "硕士");
      assert.equal(alphaSelectDriver.read(detection), "硕士");
      assert.equal(detection.root.getAttribute("data-open"), "true");
    }
  }
});

const matrixRegistry = createRegistry([
  alphaSelectDriver,
  betaDateDriver,
  gammaCascaderDriver
]);

runNxNDetectMatrix(
  test,
  matrixRegistry,
  {
    "alpha-select": [
      {
        name: "single dropdown",
        html: '<form><div class="alpha-select"><input readonly></div></form>',
        selector: ".alpha-select input",
        expectedKind: "custom-select"
      },
      {
        name: "multi dropdown",
        html: '<form><div class="alpha-select alpha-select-multiple"><input readonly></div></form>',
        selector: ".alpha-select",
        expectedKind: "custom-select"
      }
    ],
    "beta-date": [
      {
        name: "month picker",
        html: '<form><div class="beta-date-picker"><input readonly></div></form>',
        selector: ".beta-date-picker input",
        expectedKind: "date"
      }
    ],
    "gamma-cascader": [
      {
        name: "city cascader",
        html: '<form><div class="gamma-cascader"><input readonly></div></form>',
        selector: ".gamma-cascader input",
        expectedKind: "cascader"
      }
    ]
  },
  { name: "self-contained-3x3" }
);

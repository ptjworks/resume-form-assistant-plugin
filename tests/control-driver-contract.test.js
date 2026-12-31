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
  assert.deepEqual(defaultRegistry.list(), [], "defaultRegistry starts empty for Phase 2");

  // Browser VM (loadControlStack into jsdom)
  const dom = makeDom(t, "<form></form>");
  loadControlStack(dom.window);
  assert.equal(typeof dom.window.ResumeProControlRegistry?.createRegistry, "function");
  assert.equal(dom.window.globalThis.ResumeProControlRegistry, dom.window.self.ResumeProControlRegistry);
  assert.deepEqual(Array.from(dom.window.ResumeProControlRegistry.defaultRegistry.list()), []);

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
      <button id="b-reset" type="reset">Reset</button>
      <button id="b-plain" type="button">Cancel</button>
      <button id="b-combobox" type="button" role="combobox">Select</button>
      <button id="b-listbox" type="button" aria-haspopup="listbox">Select</button>
      <input id="text-ok" type="text">
      <input id="text-disabled" type="text" disabled>
      <div id="aria-disabled" aria-disabled="true"><input id="nested-in-aria-disabled" type="text"></div>
    </form>
  `);
  const byId = (id) => dom.window.document.getElementById(id);

  for (const id of ["pwd", "file", "hidden", "submit-in", "reset-in", "img-in", "btn-plain", "b-submit", "b-submit-popup", "b-reset", "b-plain"]) {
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
  assert.equal(isForbiddenControl(null), true);
  assert.equal(isForbiddenControl(dom.window.document.createTextNode("hi")), true);
});

// ---------------------------------------------------------------------------
// 4. ControlRegistry: registration, tier precedence, fail-closed conflicts, detectAll
// ---------------------------------------------------------------------------

test("createRegistry supports registration APIs and rejects duplicate driver IDs", () => {
  const d1 = makeSimpleDriver({ id: "lib-a", selector: ".lib-a" });
  const d2 = makeSimpleDriver({ id: "lib-b", selector: ".lib-b" });
  const reg = createRegistry([d1]);

  assert.equal(reg.has("lib-a"), true);
  assert.equal(reg.has("lib-b"), false);
  assert.equal(reg.get("lib-a"), d1);
  assert.equal(reg.get("lib-b"), undefined);
  assert.equal(reg.register(d2), reg);
  assert.deepEqual(reg.list().map((d) => d.id), ["lib-a", "lib-b"]);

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

  // 4. Disjoint roots claimed for the same node -> ambiguous!
  const dDisjointA = {
    id: "disjoint-a",
    kinds: ["custom-select"],
    tier: EVIDENCE_TIERS.OWNED,
    detect(node) {
      if (node.id !== "disjoint-in") return null;
      return { root: node.ownerDocument.getElementById("sib-a"), kind: "custom-select", evidence: "sib-a", disabled: false, multiple: false };
    }
  };
  const dDisjointB = {
    id: "disjoint-b",
    kinds: ["custom-select"],
    tier: EVIDENCE_TIERS.OWNED,
    detect(node) {
      if (node.id !== "disjoint-in") return null;
      return { root: node.ownerDocument.getElementById("sib-b"), kind: "custom-select", evidence: "sib-b", disabled: false, multiple: false };
    }
  };
  const regDisjoint = createRegistry([dDisjointA, dDisjointB]);
  const disjointRes = regDisjoint.detect(dom.window.document.getElementById("disjoint-in"));
  assert.equal(disjointRes.status, "ambiguous");
  assert.equal(disjointRes.reason, FAILURE_REASONS.AMBIGUOUS_CONTROL);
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

// Shared anti-overfitting contract and N×N cross-library isolation harness
// for ControlDriver implementations and ControlRegistry verification.
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");
const { registry: controlRegistryApi } = require("../../extension/controls-bundle.js");

const {
  EVIDENCE_TIER_ORDER,
  FAILURE_REASONS,
  createRegistry,
  validateDetection,
  validateDriver
} = controlRegistryApi;

const DEFAULT_FIXTURE_URL = "https://jobs.example.test/apply";

const STANDARD_FORBIDDEN_FIXTURES = Object.freeze([
  { name: "password input", html: '<form><input type="password" name="pwd"></form>', selector: "input" },
  { name: "file input", html: '<form><input type="file" name="resume"></form>', selector: "input" },
  { name: "hidden input", html: '<form><input type="hidden" name="token" value="x"></form>', selector: "input" },
  { name: "submit input", html: '<form><input type="submit" value="提交"></form>', selector: "input" },
  { name: "reset input", html: '<form><input type="reset" value="重置"></form>', selector: "input" },
  { name: "image input", html: '<form><input type="image" alt="go"></form>', selector: "input" },
  { name: "plain button input", html: '<form><input type="button" value="点击"></form>', selector: "input" },
  { name: "submit button", html: '<form><button type="submit">提交</button></form>', selector: "button" },
  { name: "reset button", html: '<form><button type="reset">重置</button></form>', selector: "button" },
  { name: "plain button", html: '<form><button type="button">普通按钮</button></form>', selector: "button" }
]);

const STANDARD_DISABLED_FIXTURES = Object.freeze([
  { name: "disabled text input", html: '<form><input type="text" disabled></form>', selector: "input" },
  { name: "disabled native select", html: '<form><select disabled><option>A</option></select></form>', selector: "select" },
  { name: "aria-disabled combobox", html: '<form><div role="combobox" aria-disabled="true"><input readonly></div></form>', selector: '[role="combobox"]' },
  { name: "input inside disabled fieldset", html: '<form><fieldset disabled><input type="text"></fieldset></form>', selector: "input" }
]);

const ALLOWED_DISABLED_OPERATE_REASONS = new Set([
  FAILURE_REASONS.DISABLED_CONTROL,
  "control_disabled",
  FAILURE_REASONS.UNSUPPORTED_CONTROL
]);

/**
 * Mount a DOM fixture in jsdom and resolve the target element.
 * @param {{ name: string, html: string, selector?: string, url?: string, env?: Record<string, any>, setup?: (dom: JSDOM) => void }} fixture
 * @param {Record<string, any>} [defaultEnv]
 */
function mountFixture(fixture, defaultEnv = {}) {
  assert.ok(fixture && typeof fixture.html === "string", `Fixture must provide an html string (${fixture?.name || "unnamed"})`);
  const dom = new JSDOM(fixture.html, {
    url: fixture.url || DEFAULT_FIXTURE_URL,
    runScripts: "outside-only",
    pretendToBeVisual: true
  });
  try {
    if (typeof fixture.setup === "function") {
      fixture.setup(dom);
    }
    const { document } = dom.window;
    const node = fixture.selector
      ? document.querySelector(fixture.selector)
      : document.body.firstElementChild;
    assert.ok(
      node,
      `Fixture "${fixture.name}" selector ${JSON.stringify(fixture.selector || "body > :first-child")} matched no element`
    );
    const env = { ...defaultEnv, ...(fixture.env || {}) };
    return { dom, window: dom.window, document, node, env };
  } catch (error) {
    dom.window.close();
    throw error;
  }
}

const MONITORED_EVENTS = Object.freeze([
  "click",
  "mousedown",
  "mouseup",
  "pointerdown",
  "pointerup",
  "input",
  "change",
  "keydown",
  "keyup",
  "submit",
  "focus",
  "blur"
]);

function captureFormControlProperties(doc) {
  const snapshots = new Map();
  for (const el of doc.querySelectorAll("input, textarea, select")) {
    const tag = el.tagName.toUpperCase();
    snapshots.set(el, {
      tag,
      id: el.id || "",
      name: el.name || "",
      value: el.value,
      checked: tag === "INPUT" ? Boolean(el.checked) : undefined,
      selectedIndex: tag === "SELECT" ? el.selectedIndex : undefined
    });
  }
  return snapshots;
}

/**
 * Attach a MutationObserver + live form-control property snapshot + event spy
 * (capturing window listeners plus EventTarget.prototype.dispatchEvent and
 * HTMLElement.prototype.click wrappers) to a JSDOM instance to enforce the
 * strict read-only (zero-mutation, zero-property-write, zero-event) invariant.
 * @param {JSDOM} dom
 */
function createReadOnlySpy(dom) {
  const { window } = dom;
  const mutations = [];
  const events = [];
  const seenEvents = new WeakSet();
  const initialControlProps = captureFormControlProperties(window.document);

  const recordEvent = (type, target, bubbles, eventObj) => {
    if (eventObj && typeof eventObj === "object") {
      if (seenEvents.has(eventObj)) return;
      seenEvents.add(eventObj);
    }
    events.push({
      type: String(type || ""),
      targetTag: typeof target?.tagName === "string" ? target.tagName : "",
      bubbles: Boolean(bubbles)
    });
  };

  const observer = new window.MutationObserver((records) => {
    for (const record of records) mutations.push(record);
  });
  observer.observe(window.document.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    characterData: true
  });

  const capturingListener = (event) => {
    recordEvent(event?.type, event?.target, event?.bubbles, event);
  };
  for (const type of MONITORED_EVENTS) {
    window.addEventListener(type, capturingListener, true);
  }

  const originalDispatchEvent = window.EventTarget.prototype.dispatchEvent;
  window.EventTarget.prototype.dispatchEvent = function patchedDispatchEvent(event) {
    recordEvent(event?.type, this, event?.bubbles, event);
    return originalDispatchEvent.call(this, event);
  };

  const originalClick = window.HTMLElement.prototype.click;
  window.HTMLElement.prototype.click = function patchedClick() {
    const before = events.length;
    const result = originalClick.call(this);
    // Detached elements do not bubble to window; still record the click call.
    if (events.length === before) {
      recordEvent("click", this, true, null);
    }
    return result;
  };

  let disposed = false;

  function drain() {
    if (!disposed) {
      const pending = observer.takeRecords();
      for (const record of pending) mutations.push(record);
    }
  }

  function diffControlProperties() {
    const changes = [];
    for (const [el, before] of initialControlProps.entries()) {
      const diffs = {};
      if (el.value !== before.value) {
        diffs.value = { before: before.value, after: el.value };
      }
      if (before.checked !== undefined && Boolean(el.checked) !== before.checked) {
        diffs.checked = { before: before.checked, after: Boolean(el.checked) };
      }
      if (before.selectedIndex !== undefined && el.selectedIndex !== before.selectedIndex) {
        diffs.selectedIndex = { before: before.selectedIndex, after: el.selectedIndex };
      }
      if (Object.keys(diffs).length > 0) {
        changes.push({
          tag: before.tag,
          id: before.id,
          name: before.name,
          diffs
        });
      }
    }
    return changes;
  }

  function snapshot() {
    drain();
    return {
      mutations: mutations.map((record) => ({
        type: record.type,
        attributeName: record.attributeName || null,
        addedNodes: record.addedNodes?.length || 0,
        removedNodes: record.removedNodes?.length || 0,
        targetTag: record.target?.tagName || record.target?.nodeName || ""
      })),
      propertyChanges: diffControlProperties(),
      events: [...events]
    };
  }

  function assertClean(label = "read-only check") {
    const state = snapshot();
    assert.equal(
      state.events.length,
      0,
      `${label}: expected 0 DOM events in read-only mode, saw ${state.events.length}: ${JSON.stringify(state.events)}`
    );
    assert.equal(
      state.mutations.length,
      0,
      `${label}: expected 0 DOM mutations in read-only mode, saw ${state.mutations.length}: ${JSON.stringify(state.mutations)}`
    );
    assert.equal(
      state.propertyChanges.length,
      0,
      `${label}: expected 0 form-control property mutations in read-only mode, saw ${state.propertyChanges.length}: ${JSON.stringify(state.propertyChanges)}`
    );
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    observer.disconnect();
    for (const type of MONITORED_EVENTS) {
      window.removeEventListener(type, capturingListener, true);
    }
    window.EventTarget.prototype.dispatchEvent = originalDispatchEvent;
    window.HTMLElement.prototype.click = originalClick;
  }

  return { snapshot, assertClean, dispose };
}

/**
 * Register standardized contract tests for a single ControlDriver.
 * @param {import("node:test").test} test
 * @param {any} driver
 * @param {{
 *   positive: Array<{ name: string, html: string, selector?: string, expectedKind?: string, expectedDisabled?: boolean, expectedMultiple?: boolean, expectedRootSelector?: string, env?: Record<string, any>, setup?: (dom: JSDOM) => void }>,
 *   foreign: Array<{ name: string, html: string, selector?: string, library?: string, env?: Record<string, any>, setup?: (dom: JSDOM) => void }>,
 *   disabled?: Array<{ name: string, html: string, selector?: string, env?: Record<string, any>, setup?: (dom: JSDOM) => void }>,
 *   forbidden?: Array<{ name: string, html: string, selector?: string, env?: Record<string, any>, setup?: (dom: JSDOM) => void }>,
 *   operate?: {
 *     fixture?: any,
 *     value?: any,
 *     disabledFixture?: any,
 *     readonlyFixture?: any,
 *     env?: Record<string, any>,
 *     verify?: (ctx: { dom: JSDOM, node: Element, detection: any }, result: any) => void | Promise<void>
 *   },
 *   env?: Record<string, any>
 * }} spec
 */
function runDriverContract(test, driver, spec) {
  assert.ok(spec && typeof spec === "object", "runDriverContract requires a spec object");
  const driverLabel = driver?.id || "<invalid-driver>";
  const defaultEnv = spec.env || {};

  test(`[${driverLabel}] contract: satisfies ControlDriver metadata and method shape`, () => {
    validateDriver(driver);
  });

  test(`[${driverLabel}] contract: positive fixtures return valid { root, kind, evidence, disabled, multiple }`, () => {
    assert.ok(
      Array.isArray(spec.positive) && spec.positive.length > 0,
      `[${driverLabel}] spec.positive must be a non-empty array`
    );
    const singleRegistry = createRegistry([driver]);
    for (const fixture of spec.positive) {
      const ctx = mountFixture(fixture, defaultEnv);
      try {
        const detection = driver.detect(ctx.node, { ...ctx.env, readOnly: true });
        assert.ok(detection, `[${driverLabel}] expected positive detection on "${fixture.name}"`);
        validateDetection(detection, driver);

        if (fixture.expectedKind !== undefined) {
          assert.equal(detection.kind, fixture.expectedKind, `[${driverLabel}] kind mismatch on "${fixture.name}"`);
        }
        if (fixture.expectedDisabled !== undefined) {
          assert.equal(detection.disabled, fixture.expectedDisabled, `[${driverLabel}] disabled mismatch on "${fixture.name}"`);
        }
        if (fixture.expectedMultiple !== undefined) {
          assert.equal(detection.multiple, fixture.expectedMultiple, `[${driverLabel}] multiple mismatch on "${fixture.name}"`);
        }
        if (fixture.expectedRootSelector) {
          const expectedRoot = ctx.document.querySelector(fixture.expectedRootSelector);
          assert.equal(detection.root, expectedRoot, `[${driverLabel}] root mismatch on "${fixture.name}"`);
        }

        const regResult = singleRegistry.detect(ctx.node, ctx.env);
        if (detection.disabled && !ctx.env.includeDisabled) {
          assert.equal(regResult.status, "forbidden", `[${driverLabel}] disabled fixture "${fixture.name}" should be forbidden by default`);
          assert.equal(regResult.reason, FAILURE_REASONS.DISABLED_CONTROL);
        } else {
          assert.equal(regResult.status, "matched", `[${driverLabel}] registry did not match "${fixture.name}": ${JSON.stringify(regResult)}`);
          assert.equal(regResult.driver.id, driver.id);
        }
      } finally {
        ctx.dom.window.close();
      }
    }
  });

  test(`[${driverLabel}] contract: foreign-library fixtures return null`, () => {
    assert.ok(
      Array.isArray(spec.foreign),
      `[${driverLabel}] spec.foreign must be an array`
    );
    for (const fixture of spec.foreign) {
      const ctx = mountFixture(fixture, defaultEnv);
      try {
        const detection = driver.detect(ctx.node, { ...ctx.env, readOnly: true });
        assert.equal(
          detection,
          null,
          `[${driverLabel}] leaked onto foreign fixture "${fixture.name}"${fixture.library ? ` (${fixture.library})` : ""}: ${JSON.stringify(detection?.evidence)}`
        );
      } finally {
        ctx.dom.window.close();
      }
    }
  });

  test(`[${driverLabel}] contract: detect/describe/read trigger 0 DOM events and 0 DOM mutations`, () => {
    const allFixtures = [
      ...(spec.positive || []),
      ...(spec.foreign || []),
      ...STANDARD_FORBIDDEN_FIXTURES,
      ...(spec.forbidden || []),
      ...STANDARD_DISABLED_FIXTURES,
      ...(spec.disabled || [])
    ];
    for (const fixture of allFixtures) {
      const ctx = mountFixture(fixture, defaultEnv);
      const spy = createReadOnlySpy(ctx.dom);
      try {
        const readOnlyEnv = { ...ctx.env, readOnly: true };
        const detection = driver.detect(ctx.node, readOnlyEnv);
        spy.assertClean(`${driverLabel}.detect(${fixture.name})`);

        if (detection && typeof driver.describe === "function") {
          driver.describe(detection, readOnlyEnv);
          spy.assertClean(`${driverLabel}.describe(${fixture.name})`);
        }
        if (detection && typeof driver.read === "function") {
          driver.read(detection, readOnlyEnv);
          spy.assertClean(`${driverLabel}.read(${fixture.name})`);
        }
      } finally {
        spy.dispose();
        ctx.dom.window.close();
      }
    }
  });

  test(`[${driverLabel}] contract: forbidden and disabled controls are never claimed as writable`, () => {
    const singleRegistry = createRegistry([driver]);
    const forbiddenList = [...STANDARD_FORBIDDEN_FIXTURES, ...(spec.forbidden || [])];
    for (const fixture of forbiddenList) {
      const ctx = mountFixture(fixture, defaultEnv);
      try {
        const direct = driver.detect(ctx.node, { ...ctx.env, readOnly: true });
        assert.equal(
          direct,
          null,
          `[${driverLabel}] must return null on forbidden control "${fixture.name}"`
        );
        const reg = singleRegistry.detect(ctx.node, ctx.env);
        assert.equal(
          reg.status,
          "forbidden",
          `[${driverLabel}] registry must refuse forbidden control "${fixture.name}"`
        );
        assert.equal(reg.reason, FAILURE_REASONS.UNSUPPORTED_CONTROL);
      } finally {
        ctx.dom.window.close();
      }
    }

    const disabledList = [...STANDARD_DISABLED_FIXTURES, ...(spec.disabled || [])];
    for (const fixture of disabledList) {
      const ctx = mountFixture(fixture, defaultEnv);
      try {
        const direct = driver.detect(ctx.node, { ...ctx.env, readOnly: true });
        if (direct !== null) {
          validateDetection(direct, driver);
          assert.equal(
            direct.disabled,
            true,
            `[${driverLabel}] claimed disabled control "${fixture.name}" as writable (disabled: false)`
          );
        }
        const reg = singleRegistry.detect(ctx.node, ctx.env);
        assert.notEqual(
          reg.status,
          "matched",
          `[${driverLabel}] registry must not match disabled control "${fixture.name}" as writable`
        );
        if (reg.status === "forbidden") {
          assert.ok(
            reg.reason === FAILURE_REASONS.DISABLED_CONTROL ||
            reg.reason === FAILURE_REASONS.UNSUPPORTED_CONTROL,
            `[${driverLabel}] unexpected forbidden reason "${reg.reason}" on "${fixture.name}"`
          );
        }
      } finally {
        ctx.dom.window.close();
      }
    }
  });

  if (typeof driver.operate === "function") {
    test(`[${driverLabel}] contract: operate honors cancellation, user-edit guard, read-only/disabled checks, and cleanup`, async () => {
      const operateSpec = spec.operate || {};
      const baseFixture = operateSpec.fixture || spec.positive[0];
      const testValue = operateSpec.value !== undefined ? operateSpec.value : "Option A";
      const opEnv = { ...defaultEnv, ...(operateSpec.env || {}) };

      // 1. Cancellation before write must abort cleanly without side effects.
      {
        const ctx = mountFixture(baseFixture, opEnv);
        const spy = createReadOnlySpy(ctx.dom);
        try {
          const detection = driver.detect(ctx.node, { ...ctx.env, readOnly: true });
          assert.ok(detection, `[${driverLabel}] operate fixture must detect`);
          const res = await driver.operate(detection, testValue, {
            ...ctx.env,
            isCurrent: () => false,
            beforeWrite: () => true
          });
          assert.equal(res?.ok, false, `[${driverLabel}] cancelled operate must return ok: false`);
          assert.equal(res?.reason, FAILURE_REASONS.CANCELLED);
          spy.assertClean(`${driverLabel}.operate(cancelled)`);
        } finally {
          spy.dispose();
          ctx.dom.window.close();
        }
      }

      // 2. User-edit protection (beforeWrite returning false) must abort with value_changed.
      {
        const ctx = mountFixture(baseFixture, opEnv);
        const spy = createReadOnlySpy(ctx.dom);
        try {
          const detection = driver.detect(ctx.node, { ...ctx.env, readOnly: true });
          const res = await driver.operate(detection, testValue, {
            ...ctx.env,
            isCurrent: () => true,
            beforeWrite: () => false
          });
          assert.equal(res?.ok, false, `[${driverLabel}] user-edit guard must return ok: false`);
          assert.equal(res?.reason, FAILURE_REASONS.VALUE_CHANGED);
          spy.assertClean(`${driverLabel}.operate(beforeWrite=false)`);
        } finally {
          spy.dispose();
          ctx.dom.window.close();
        }
      }

      // 3. Disabled / read-only guard on operate must refuse writes without mutating DOM.
      {
        const disabledFixture = operateSpec.disabledFixture || spec.disabled?.[0];
        if (disabledFixture) {
          const ctx = mountFixture(disabledFixture, opEnv);
          const spy = createReadOnlySpy(ctx.dom);
          try {
            const detection = driver.detect(ctx.node, { ...ctx.env, readOnly: true, includeDisabled: true });
            if (detection) {
              const res = await driver.operate(detection, testValue, {
                ...ctx.env,
                isCurrent: () => true,
                beforeWrite: () => true
              });
              assert.equal(res?.ok, false, `[${driverLabel}] disabled operate must return ok: false`);
              assert.ok(
                ALLOWED_DISABLED_OPERATE_REASONS.has(res?.reason),
                `[${driverLabel}] unexpected disabled operate reason: ${JSON.stringify(res?.reason)}`
              );
              spy.assertClean(`${driverLabel}.operate(disabled)`);
            }
          } finally {
            spy.dispose();
            ctx.dom.window.close();
          }
        }

        if (operateSpec.readonlyFixture) {
          const ctx = mountFixture(operateSpec.readonlyFixture, opEnv);
          const spy = createReadOnlySpy(ctx.dom);
          try {
            const detection = driver.detect(ctx.node, { ...ctx.env, readOnly: true });
            if (detection) {
              const res = await driver.operate(detection, testValue, {
                ...ctx.env,
                readOnly: true,
                isCurrent: () => true,
                beforeWrite: () => true
              });
              assert.equal(res?.ok, false, `[${driverLabel}] readOnly operate must return ok: false`);
              spy.assertClean(`${driverLabel}.operate(readonly)`);
            }
          } finally {
            spy.dispose();
            ctx.dom.window.close();
          }
        }
      }

      // 4. Optional happy-path operate + cleanup verification.
      if (operateSpec.fixture && operateSpec.value !== undefined) {
        const ctx = mountFixture(operateSpec.fixture, opEnv);
        try {
          const detection = driver.detect(ctx.node, { ...ctx.env, readOnly: true });
          const res = await driver.operate(detection, operateSpec.value, {
            ...ctx.env,
            isCurrent: () => true,
            beforeWrite: () => true
          });
          assert.equal(res?.ok, true, `[${driverLabel}] expected operate ok: true, got ${JSON.stringify(res)}`);
          if (typeof operateSpec.verify === "function") {
            await operateSpec.verify({ dom: ctx.dom, node: ctx.node, detection }, res);
          }
          if (typeof driver.cleanup === "function") {
            await driver.cleanup(detection, ctx.env);
          }
        } finally {
          ctx.dom.window.close();
        }
      } else if (typeof driver.cleanup === "function") {
        const ctx = mountFixture(baseFixture, opEnv);
        try {
          const detection = driver.detect(ctx.node, { ...ctx.env, readOnly: true });
          await driver.cleanup(detection, ctx.env);
        } finally {
          ctx.dom.window.close();
        }
      }
    });
  }
}

/**
 * Automatic N×N cross-library isolation matrix + registration-order invariance suite.
 *
 * Given `{ [driverId]: Array<{ name, html, selector?, expectedKind?, env?, setup? }> }`,
 * runs every registered driver against every library's fixtures and asserts:
 * 1. Driver A claims ONLY library A's fixtures, and `registry.detect()` resolves uniquely
 *    to A (never `ambiguous_control`).
 * 2. Driver A returns `null` on ALL fixtures belonging to B !== A.
 * 3. Zero DOM mutations and zero DOM events occur across the entire matrix.
 * 4. Reversing driver registration order yields identical outcomes on every fixture.
 *
 * @param {import("node:test").test} test
 * @param {ReturnType<typeof createRegistry>} registry
 * @param {Record<string, Array<{ name: string, html: string, selector?: string, expectedKind?: string, env?: Record<string, any>, setup?: (dom: JSDOM) => void }>>} libraryFixtures
 * @param {{ name?: string, env?: Record<string, any> }} [options]
 */
function runNxNDetectMatrix(test, registry, libraryFixtures, options = {}) {
  const prefix = options.name ? `[${options.name}] ` : "";
  const defaultEnv = options.env || {};
  const ownerIds = Object.keys(libraryFixtures || {});
  assert.ok(ownerIds.length > 0, "runNxNDetectMatrix requires at least one library entry");

  const registeredDrivers = registry.list();
  assert.ok(registeredDrivers.length > 0, "runNxNDetectMatrix requires a non-empty registry");

  test(`${prefix}N×N cross-library detect matrix (${ownerIds.length} libraries × ${registeredDrivers.length} drivers)`, () => {
    for (const ownerId of ownerIds) {
      assert.ok(
        registry.has(ownerId),
        `Fixture owner "${ownerId}" is not registered in the provided registry`
      );
      const fixtures = libraryFixtures[ownerId];
      assert.ok(
        Array.isArray(fixtures) && fixtures.length > 0,
        `Fixture owner "${ownerId}" must provide at least one fixture`
      );

      for (const fixture of fixtures) {
        const ctx = mountFixture(fixture, defaultEnv);
        const spy = createReadOnlySpy(ctx.dom);
        try {
          const outcome = registry.detect(ctx.node, ctx.env);
          assert.equal(
            outcome.status,
            "matched",
            `Registry failed to resolve "${ownerId}/${fixture.name}" uniquely (status=${outcome.status}, reason=${outcome.reason}, candidates=${JSON.stringify(outcome.candidates?.map((c) => c.driverId) || [])})`
          );
          assert.equal(
            outcome.driver.id,
            ownerId,
            `Registry resolved "${ownerId}/${fixture.name}" to wrong driver "${outcome.driver.id}"`
          );
          validateDetection(outcome.detection, outcome.driver);
          if (fixture.expectedKind !== undefined) {
            assert.equal(
              outcome.detection.kind,
              fixture.expectedKind,
              `Kind mismatch on "${ownerId}/${fixture.name}"`
            );
          }

          const ownerTierRank = EVIDENCE_TIER_ORDER.indexOf(outcome.driver.tier);
          for (const candidate of registeredDrivers) {
            const candidateTierRank = EVIDENCE_TIER_ORDER.indexOf(candidate.tier);
            // Cross-library isolation applies to all same-tier and higher-tier drivers.
            // Lower-tier fallback drivers (e.g. wired-aria, generic) carry zero library
            // prefixes by design and are strictly superseded by registry tier precedence.
            if (candidate.id !== ownerId && candidateTierRank > ownerTierRank) {
              continue;
            }
            const direct = candidate.detect(ctx.node, { ...ctx.env, readOnly: true });
            if (candidate.id === ownerId) {
              assert.ok(
                direct,
                `Owner driver "${ownerId}" failed to detect its own fixture "${fixture.name}"`
              );
              validateDetection(direct, candidate);
              if (fixture.expectedKind !== undefined) {
                assert.equal(direct.kind, fixture.expectedKind, `Direct kind mismatch on "${ownerId}/${fixture.name}"`);
              }
            } else {
              assert.equal(
                direct,
                null,
                `Cross-library leak: driver "${candidate.id}" claimed "${ownerId}/${fixture.name}" (kind=${direct?.kind}, evidence=${JSON.stringify(direct?.evidence)})`
              );
            }
          }

          spy.assertClean(`matrix:${ownerId}/${fixture.name}`);
        } finally {
          spy.dispose();
          ctx.dom.window.close();
        }
      }
    }
  });

  test(`${prefix}N×N matrix is strictly invariant to driver registration order`, () => {
    const reversedRegistry = createRegistry([...registeredDrivers].reverse());

    for (const ownerId of ownerIds) {
      for (const fixture of libraryFixtures[ownerId]) {
        const ctx = mountFixture(fixture, defaultEnv);
        try {
          const forward = registry.detect(ctx.node, ctx.env);
          const reversed = reversedRegistry.detect(ctx.node, ctx.env);

          assert.equal(reversed.status, forward.status, `Status differed after reversing order on "${ownerId}/${fixture.name}"`);
          assert.equal(reversed.reason, forward.reason, `Reason differed after reversing order on "${ownerId}/${fixture.name}"`);
          assert.equal(
            reversed.driver?.id ?? null,
            forward.driver?.id ?? null,
            `Winning driver differed after reversing order on "${ownerId}/${fixture.name}"`
          );
          assert.equal(
            reversed.detection?.kind ?? null,
            forward.detection?.kind ?? null,
            `Detected kind differed after reversing order on "${ownerId}/${fixture.name}"`
          );
          assert.equal(
            reversed.detection?.root ?? null,
            forward.detection?.root ?? null,
            `Detected root differed after reversing order on "${ownerId}/${fixture.name}"`
          );
        } finally {
          ctx.dom.window.close();
        }
      }
    }
  });
}

module.exports = {
  STANDARD_FORBIDDEN_FIXTURES,
  STANDARD_DISABLED_FIXTURES,
  mountFixture,
  createReadOnlySpy,
  runDriverContract,
  runNxNDetectMatrix
};

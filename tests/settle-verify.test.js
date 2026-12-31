const test = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");
const { loadControlAdapters } = require("./helpers/load-extension.js");
const { createReadOnlySpy } = require("./helpers/driver-contract.js");
const {
  settleVerify, settleWithCommitWindow, rebindBeforeRetry, runSettleVerifyPipeline
} = require("../src/controls/core/settle-verify.js");

const result = (ok, reason = "") => ({ ok, reason });
const connected = () => ({ isConnected: true });
const disconnected = () => ({ isConnected: false });

// Sample deterministically, including the exact deadline and the last stability tick.
function clock(accept, inspect) {
  let time = 0;
  return {
    result, settleMs: 3, timeoutMs: 20, commitMs: 5, now: () => time,
    accepted: () => accept(time), inspect: inspect && (() => inspect(time)),
    waitUntil(ctx, anchor, read, ready, limit) {
      assert.equal(anchor, ctx.el);
      for (; time <= limit; time++) {
        const value = read();
        if (ready(value)) return { value };
      }
      return { reason: "verification_timeout" };
    }
  };
}

test("standard settle restarts on a validation change and preserves rejection reasons", async () => {
  const ctx = { el: connected() };
  const failed = result(false, "validation_not_cleared");
  const opts = clock(t => t >= 1, t => t < 3 ? failed : result(true));
  assert.deepEqual(await settleVerify(ctx, opts), result(true));
  assert.equal(opts.now(), 6);
  assert.deepEqual(await settleVerify(ctx, clock(() => true, () => failed)), failed);
  assert.deepEqual(await settleVerify(ctx, clock(() => false)), result(false, "value_not_committed"));
  ctx.acceptedOnce = true;
  assert.deepEqual(await settleVerify(ctx, clock(() => false)), result(false, "value_reverted"));
  assert.deepEqual(await settleVerify(ctx, clock(t => t % 2 === 0)), result(false, "verification_timeout"));
});

test("commit window permits a late commit to settle and distinguishes a transient commit from timeout", async () => {
  const ctx = { el: connected() };
  for (const [accept, reason, elapsed] of [
    [t => t >= 4, "", 7],
    [t => t === 2, "value_reverted", 5],
    [() => false, "value_not_committed", 5]
  ]) {
    const opts = { ...clock(accept), anchor: ctx.el };
    assert.deepEqual(await settleWithCommitWindow(ctx, opts), result(!reason, reason));
    assert.equal(opts.now(), elapsed);
  }
});

test("pipeline commits before blur, consumes each retry once and registers only final evidence", async () => {
  const ctx = { el: connected() };
  const log = [];
  const retries = ["first", "second"].map(label => ({
    when: () => true,
    run() {
      log.push(label);
      retries.push({ when: () => true, run: assert.fail });
    }
  }));
  const hooks = {
    result, retries, accepted: () => true,
    beforeBlur() { log.push("commit"); },
    blur() { log.push("blur"); },
    settle() {
      log.push("settle");
      return result(false, log.includes("second") ? "validation_not_cleared" : "value_reverted");
    },
    registerCheck(answer) { log.push(answer.reason); }
  };
  const answer = await runSettleVerifyPipeline(ctx, hooks);
  assert.equal(answer.reason, "validation_not_cleared");
  const pass = ["commit", "blur", "settle"];
  assert.deepEqual(log, [...pass, "first", ...pass, "second", ...pass, "validation_not_cleared"]);
  log.length = 0;
  await runSettleVerifyPipeline(ctx, { ...hooks, direct: true, retries: [] });
  assert.deepEqual(log, ["commit", "settle"]);
});

test("every retry re-anchors independently and runs with the new listener and entry", async () => {
  const ctx = { el: disconnected() };
  const watched = [];
  let attempts = 0;
  const retry = {
    when: () => true,
    run(current) {
      assert.equal(current.el, watched[attempts]);
      assert.equal(current.entry.element, current.el);
      assert.deepEqual(current.nodes, [current.el]);
      if (++attempts === 1) current.el.isConnected = false;
    }
  };
  const answer = await runSettleVerifyPipeline(ctx, {
    result, accepted: () => false, retries: [retry, retry],
    settle: () => ctx.el.isConnected ? result(true) : result(false, "element_disconnected"),
    stop(current, writing) {
      assert.equal(writing, true);
      return current.el.isConnected ? "" : "element_disconnected";
    },
    rebindEntry: () => ({ element: connected() }),
    onRebound(element, entry) { assert.equal(entry.element, element); watched.push(element); }
  });
  assert.deepEqual(answer, result(true));
  assert.equal(attempts, 2);
  assert.equal(watched.length, 2);
  assert.deepEqual(rebindBeforeRetry(ctx, { rebindEntry: assert.fail }), { ok: true, rebound: false });
});

test("missing, throwing, detached, disabled and mismatched replacements fail closed", async () => {
  const dom = new JSDOM('<fieldset disabled><input></fieldset>');
  const input = dom.window.document.querySelector("input");
  try {
    for (const rebindEntry of [undefined, () => null, () => { throw Error("private"); },
      () => ({ element: disconnected() }), () => ({ element: { ...connected(), disabled: true } }),
      () => ({ element: input }), () => ({ element: { ...connected(), mismatch: true, ownerDocument: input.ownerDocument } })]) {
      const original = { ...disconnected(), ownerDocument: input.ownerDocument };
      const ctx = { el: original };
      const answer = await runSettleVerifyPipeline(ctx, {
        result, rebindEntry, accepted: () => false, onRebound: assert.fail,
        validateEntry: el => !el.mismatch, settle: () => result(false, "value_reverted"),
        retries: [{ when: () => true, run: assert.fail }], registerCheck: assert.fail
      });
      assert.deepEqual(answer, result(false, "element_disconnected"));
      assert.equal(ctx.el, original);
    }
  } finally { dom.window.close(); }
});

test("an edit or cancellation before or during rebind prevents any retry", async () => {
  for (const reason of ["user_edited", "cancelled"]) {
    for (const before of [true, false]) {
      let interrupted = before;
      let scans = 0;
      const ctx = { el: disconnected() };
      const answer = await runSettleVerifyPipeline(ctx, {
        result, accepted: () => false, settle: () => result(false, "value_reverted"),
        stop: () => interrupted && reason === "cancelled" ? reason : "",
        hasUserEdited: () => interrupted && reason === "user_edited",
        rebindEntry() { scans++; interrupted = true; return { element: connected() }; },
        onRebound: assert.fail, retries: [{ when: () => true, run: assert.fail }]
      });
      assert.deepEqual(answer, result(false, reason));
      assert.equal(scans, before ? 0 : 1);
    }
  }
});

function page(t, html, deps = {}) {
  const dom = new JSDOM(html, { runScripts: "outside-only", pretendToBeVisual: true });
  t.after(() => dom.window.close());
  const { window } = dom;
  loadControlAdapters(window, { extra: ["ai-helpers.js", "antd-prefix.js"] });
  const api = window.ResumeProControls.create({ settleMs: 0, antdRadioWaitMs: 0, ...deps });
  return { dom, window, doc: window.document, api };
}

function checkReadOnly(dom, api, target, revert) {
  function check() {
    const spy = createReadOnlySpy(dom);
    try {
      const answer = api.check(target);
      spy.assertClean();
      return answer;
    } finally { spy.dispose(); }
  }
  assert.equal(check().ok, true);
  revert();
  assert.equal(check().reason, "value_reverted");
}

const pickerEntry = element => ({ kind: "element", element, controlKind: "date", pickerType: "element" });

test("#717 remounted picker commits the alternate format on the fresh input and check() only reads", async t => {
  let scans = 0;
  const { dom, doc, api } = page(t, "<input>", {
    rebindFieldEntry(entry) { scans++; return entry === original ? fresh : null; },
    retryDateText: assert.fail
  });
  const original = pickerEntry(doc.querySelector("input"));
  const fresh = pickerEntry(doc.createElement("input"));
  const log = [];
  for (const { element } of [original, fresh]) {
    element.addEventListener("input", () => log.push(element.value));
    element.addEventListener("keydown", e => log.push(e.key));
  }
  original.element.addEventListener("blur", () => original.element.replaceWith(fresh.element));
  const answer = await api.operate(original, "2022-04", { prepare: true });
  assert.equal(answer.ok, true, JSON.stringify(answer));
  assert.equal(answer.observed.connected, true);
  assert.equal(answer.observed.dayDefaulted, true);
  assert.equal(scans, 1);
  assert.deepEqual(log, ["2022-04", "Tab", "2022-04-01", "Tab"]);
  assert.equal(api.check(original), null);
  checkReadOnly(dom, api, fresh, () => { fresh.element.value = ""; });
});

test("#717 a trusted edit on the rebound picker prevents typing and all listeners are removed", async t => {
  const { doc, api } = page(t, "<input>");
  const original = pickerEntry(doc.querySelector("input"));
  const fresh = pickerEntry(doc.createElement("input"));
  const el = fresh.element;
  original.element.addEventListener("change", () => original.element.replaceWith(el));
  const listeners = new Map();
  const add = el.addEventListener.bind(el), remove = el.removeEventListener.bind(el);
  el.addEventListener = (type, fn, capture) => {
    if (capture) listeners.set(type, fn);
    add(type, fn, capture);
  };
  el.removeEventListener = (type, fn, capture) => {
    if (capture && listeners.get(type) === fn) listeners.delete(type);
    remove(type, fn, capture);
  };
  el.onfocus = () => {
    el.value = "my date";
    listeners.get("input")({ isTrusted: true });
  };
  const answer = await api.operate(original, "2022-04", { prepare: true, rebind: () => fresh });
  assert.equal(answer.reason, "value_changed");
  assert.equal(el.value, "my date");
  assert.equal(listeners.size, 0);
});

test("#786 radio fallback uses only the rebound label and preserves defaultPrevented", async t => {
  const markup = '<div class="ant-radio-group"><label class="ant-radio-wrapper">' +
    '<input type="radio" name="choice" value="A"><span>A</span></label></div>';
  const { dom, doc, api } = page(t, markup, { retryDateText: assert.fail });
  const entry = () => ({ kind: "radio", elements: [...doc.querySelectorAll("input")] });
  const original = entry();
  let fresh, clicks = 0;
  original.elements[0].onclick = e => {
    e.preventDefault();
    doc.body.innerHTML = markup;
    fresh = entry();
    doc.querySelector("span").onclick = () => clicks++;
  };
  const answer = await api.operate(original, "A", { rebind: () => fresh });
  assert.equal(answer.ok, true, JSON.stringify(answer));
  assert.equal(answer.observed.defaultPrevented, true);
  assert.equal(clicks, 1);
  checkReadOnly(dom, api, fresh, () => { fresh.elements[0].checked = false; });
});

test("#366 calendar preview rollback retries once without typing, using the final acceptance check", async t => {
  const { doc, window, api } = page(t, "<input readonly>", { retryDateText: assert.fail });
  const el = doc.querySelector("input");
  const passes = [];
  window.ResumeProCustomControls = {
    run(ctx) {
      passes.push(Boolean(ctx.noCalendarTyping));
      ctx.observed = { popupRole: "calendar" };
      el.value = ctx.noCalendarTyping ? "committed" : "preview";
      const expected = el.value;
      return { typedDate: true, accepted: () => el.value === expected, dayDefaulted: ctx.noCalendarTyping };
    }
  };
  el.onblur = () => { if (el.value === "preview") el.value = ""; };
  const target = pickerEntry(el);
  const answer = await api.operate(target, "2022-04", { prepare: true });
  assert.equal(answer.ok, true, JSON.stringify(answer));
  assert.equal(api.check(target).observed.dayDefaulted, true);
  assert.deepEqual(passes, [false, true]);
});

test("#710 plain date text keeps its separate debounce and never invokes picker retries", async t => {
  const { doc, api } = page(t, "<input>", {
    normalizeText: (_, text) => text, waitTextCommit() {}, dateDebounceMs: 0,
    runTextLifecycle(el, text, _, guard, mark) { mark(); el.value = ""; return true; },
    inspectText: (el, expected) => el.value === expected ? result(true) : result(false, "value_not_committed"),
    retryDateText: () => ({ value: "2022-04-01", dayDefaulted: true }),
    rebindFieldEntry: assert.fail
  });
  const input = doc.querySelector("input");
  const events = [];
  for (const type of ["input", "change", "keydown"]) input.addEventListener(type, () => events.push(type));
  const answer = await api.operate(input, "2022年4月", { prepare: true });
  assert.equal(answer.ok, true, JSON.stringify(answer));
  assert.deepEqual(events, ["input", "change"]);
  assert.equal(api.check(input).ok, true);
});

test("content script rescans a remounted date field and counts the final verified control", async t => {
  const { openFramedPage } = require("./helpers/frame-page.js");
  const p = await openFramedPage({
    top: '<form><div class="el-form-item"><label for="record">登记日期</label>' +
      '<div class="el-date-editor el-input"><input id="record" class="el-input__inner"></div></div></form>',
    values: { 登记日期: "2022-04" }
  });
  t.after(() => p.win.close());
  const original = p.find("record");
  const fresh = original.cloneNode();
  original.onblur = () => original.replaceWith(fresh);
  await p.fill();
  assert.equal(p.find("record"), fresh);
  assert.equal(fresh.value, "2022-04-01");
  const { status } = await p.status();
  assert.match(status, /已填写 1 个字段/);
  assert.match(status, /1 项日期资料里只有年月/);
});

test("a refused rebind or a replacement containing another value never receives input", async t => {
  for (const [refused, reason] of [[true, "element_disconnected"], [false, "user_edited"]]) {
    const { doc, api } = page(t, "<input>");
    const original = pickerEntry(doc.querySelector("input"));
    const fresh = pickerEntry(doc.createElement("input"));
    fresh.element.value = "2023-06-27";
    original.element.onblur = () => original.element.replaceWith(fresh.element);
    const events = [];
    for (const type of ["focus", "input", "change", "keydown"]) fresh.element.addEventListener(type, () => events.push(type));
    const answer = await api.operate(original, "2022-04", { prepare: true, rebind: () => refused ? null : fresh });
    assert.equal(answer.reason, reason);
    assert.equal(fresh.element.value, "2023-06-27");
    assert.deepEqual(events, []);
  }
});

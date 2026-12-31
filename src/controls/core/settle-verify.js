import { isDisabledControl } from "./driver.js";

/** Wait for both the value and its validation verdict to stop changing.
 * waitUntil owns observation, polling, cancellation and the hard timeout.
 */
export async function settleVerify(ctx, {
  waitUntil, accepted, inspect, anchor = ctx.presentCheckbox || ctx.el,
  settleMs, timeoutMs, now, result
}) {
  let stableStart, previous;
  const answer = await waitUntil(ctx, anchor.parentElement || anchor, () => {
    const same = accepted();
    const verdict = same && inspect ? inspect() : null;
    const signature = `${same}:${verdict?.reason || ""}`;
    if (signature !== previous) {
      stableStart = now();
      previous = signature;
    }
    return { same, verdict };
  }, () => now() - stableStart >= settleMs, Math.max(timeoutMs, settleMs + 100));
  if (answer.reason) return result(false, answer.reason, ctx);
  const { same, verdict } = answer.value;
  if (!same) return result(false, ctx.acceptedOnce ? "value_reverted" : "value_not_committed", ctx);
  if (verdict && !verdict.ok) return result(false, verdict.reason, ctx);
  return result(true, "", ctx);
}

/** Allow a delayed commit, then require uninterrupted acceptance. A commit
 * near the deadline still gets its full stability window.
 */
export async function settleWithCommitWindow(ctx, {
  waitUntil, accepted, anchor, commitMs, settleMs, now, result
}) {
  const duration = Math.max(0, Number(commitMs) || 0);
  const deadline = now() + duration;
  let sawAccepted = Boolean(accepted());
  let acceptedSince = null;
  const answer = await waitUntil(ctx, anchor, () => {
    const same = accepted();
    const time = now();
    if (!same) {
      acceptedSince = null;
      return { gaveUp: time >= deadline };
    }
    sawAccepted = true;
    acceptedSince ??= time;
    return { settled: time - acceptedSince >= settleMs };
  }, state => state.settled || state.gaveUp, duration + settleMs + 100);
  if (answer.reason) return result(false, answer.reason, ctx);
  if (answer.value.settled) return result(true, "", ctx);
  return result(false, sawAccepted ? "value_reverted" : "value_not_committed", ctx);
}

function retryStop(ctx, { stop, hasUserEdited }) {
  const reason = stop?.(ctx, true);
  return ctx.userEdited || hasUserEdited?.(ctx) ? "user_edited" : reason;
}

/** Synchronous by design. The first node remains the snapshot key, while
 * selectElement identifies the node that will receive the retry. validateEntry
 * may return prepared binding data for onRebound. Only publishRebound may
 * update the host's original entry, after listener setup and final checks.
 */
export function rebindBeforeRetry(ctx, opts) {
  const { rebindEntry, selectElement, validateEntry, onRebound, publishRebound } = opts;
  const disconnected = { ok: false, reason: "element_disconnected" };
  let prev;
  try {
    const reason = retryStop(ctx, opts);
    if (reason && reason !== disconnected.reason) return { ok: false, reason };
    if (ctx.el?.isConnected && !ctx.nodes?.some(node => !node.isConnected)) {
      return reason ? disconnected : { ok: true, rebound: false };
    }
    const entry = rebindEntry?.(ctx);
    const nodes = entry?.elements ?? [entry?.element];
    const element = nodes[0];
    if (!element || (!selectElement && entry.element && entry.element !== element)) return disconnected;
    const target = selectElement ? selectElement(entry) : element;
    const doc = ctx.el?.ownerDocument;
    const usable = () => target && nodes.includes(target) && !target.disabled && !isDisabledControl(target)
      && nodes.every(node => node?.isConnected && node.ownerDocument === doc);
    if (!usable()) return disconnected;
    const prepared = validateEntry ? validateEntry(element, entry) : true;
    if (!prepared) return disconnected;

    const candidate = { ...ctx, el: element, entry, nodes };
    const blocked = retryStop(candidate, opts);
    if (blocked) return { ok: false, reason: blocked };
    prev = { el: ctx.el, entry: ctx.entry, nodes: ctx.nodes };
    Object.assign(ctx, { el: element, entry, nodes });
    onRebound?.(element, entry, prepared);
    if (!usable()) return disconnected;
    const interrupted = retryStop(ctx, opts);
    if (interrupted) return { ok: false, reason: interrupted };
    publishRebound?.(element, entry);
    prev = null;
    return { ok: true, rebound: true, element, entry };
  } catch {
    return disconnected;
  } finally {
    if (prev) Object.assign(ctx, prev);
  }
}

/** Run the post-write stages. Each eligible { when, run } hook is consumed
 * once, in order. Returning a result from run ends the attempt immediately.
 * Otherwise repeat commit and settle, using the current binding throughout.
 */
export async function runSettleVerifyPipeline(ctx, hooks) {
  const { accepted, inspect, beforeBlur, direct, blur, settle, retries = [], registerCheck, result } = hooks;
  const verify = (retry = false) => {
    // 1. Capture evidence before committing and losing focus.
    ctx.acceptedOnce = Boolean(accepted());
    const reason = beforeBlur?.(ctx);
    if (reason) return result(false, reason, ctx);
    if (!direct && blur) {
      const targets = hooks.blurTargets?.(ctx) ?? [ctx.el];
      for (const target of new Set(targets)) {
        if (target?.isConnected) blur(target);
      }
    }
    // 2. The caller selects a stability wait or a delayed commit window.
    return settle(ctx, retry);
  };
  let verified = await verify();
  // 3. Bound work by the original list even if a hook adds another retry.
  for (const retry of retries.slice()) {
    if (verified.ok) break;
    if (!retry.when(verified)) continue;
    const binding = rebindBeforeRetry(ctx, hooks);
    if (!binding.ok) return result(false, binding.reason, ctx);
    if (binding.rebound && accepted()) {
      // Remounted text may only be a preview until commit and blur.
      verified = await verify(true);
      if (verified.ok) break;
      // The slot was already selected. Only retry a rejected value, never
      // write through an interruption or a pending validation verdict.
      if (verified.reason !== "value_reverted" && verified.reason !== "value_not_committed") break;
      const stopped = retryStop(ctx, hooks);
      if (stopped) return result(false, stopped, ctx);
    }
    const terminal = await retry.run(ctx, verified);
    if (terminal) return terminal;
    verified = await verify(true);
  }
  // 4. Save read-only evidence even when page validation may clear later.
  if (verified.ok || verified.reason === "validation_not_cleared") {
    const extra = hooks.observations?.(ctx);
    if (extra) {
      ctx.observed = { ...ctx.observed, ...extra };
      Object.assign(verified.observed, extra);
    }
    registerCheck?.(verified, { ctx, accepted, inspect });
  }
  return verified;
}

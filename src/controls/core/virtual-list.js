// Library-agnostic virtualized list detection and incremental scroll scanning.
//
// Architectural invariant: strictly library-agnostic; zero UI-framework CSS
// class prefixes and zero driver/legacy imports.

import { safeMatches, trim } from "./dom.js";
import { countryOption, matchOption } from "./options.js";

export const BASE_VIRTUAL_MARKS =
  '[class*="virtual" i]:not(.rc-virtual-list):not(.rc-virtual-list-holder):not(.rc-virtual-list-holder-inner), [class*="recycle-scroller" i]';

export const SCAN_SCREENS = 50;
export const SCAN_STEADY_MS = 80;
export const SCAN_MS = 8000;
export const SCAN_TAIL_MS = 500;
export const SCAN_SETTLE_MS = 400;

export function listScroller(nodes, limit) {
  const View = limit.ownerDocument.defaultView;
  let box = nodes[0].parentElement;
  while (box && box !== limit && !nodes.every((node) => box.contains(node))) box = box.parentElement;
  for (let node = limit.contains(box) ? box : null; node; node = node === limit ? null : node.parentElement) {
    const overflow = View.getComputedStyle(node).overflowY;
    if (!overflow || overflow === "visible") continue;
    if (node.scrollHeight > node.clientHeight + 1) return node;
    if (/^(?:auto|scroll|overlay)$/.test(overflow)) return null;
  }
  return null;
}

export function layoutTops(scroller) {
  const View = scroller.ownerDocument.defaultView;
  const shifts = new Map();
  const shift = (node) => {
    if (!node || node === scroller) return 0;
    if (!shifts.has(node)) {
      const matrix = /^matrix(3d)?\(([^)]*)\)/.exec(View.getComputedStyle(node).transform || "");
      const values = matrix ? matrix[2].split(",").map(Number) : [];
      shifts.set(node, (values[matrix?.[1] ? 13 : 5] || 0) + shift(node.parentElement));
    }
    return shifts.get(node);
  };
  return (el) => {
    let y = shift(el);
    for (let node = el; node; node = node.offsetParent) y += node.offsetTop || 0;
    return y;
  };
}

export function partialList(list, popup, layer, { virtualMarks = BASE_VIRTUAL_MARKS, listLimit = null } = {}) {
  const nodes = list.map((option) => option.node).filter((node) => node?.isConnected);
  if (!nodes.length || !popup?.isConnected) return false;
  const marked = [popup, layer].some(
    (node) => node?.isConnected && (safeMatches(node, virtualMarks) || Boolean(node.querySelector(virtualMarks)))
  );
  const rows = nodes.map((node) => node.offsetHeight).filter((height) => height > 0).sort((a, b) => a - b);
  if (!rows.length) return marked;
  const limit = typeof listLimit === "function"
    ? listLimit(popup, layer)
    : layer?.isConnected && layer.contains(popup) ? layer : popup;
  const scroller = listScroller(nodes, limit);
  if (!scroller) return false;
  const parts = [
    ...nodes,
    ...Array.from(scroller.querySelectorAll("*")).filter(
      (el) =>
        safeMatches(el, "input, textarea, select")
        || (trim(el.textContent) && !Array.from(el.children).some((child) => trim(child.textContent)))
    )
  ];
  const layoutTop = layoutTops(scroller);
  let top = Infinity;
  let bottom = -Infinity;
  for (const el of parts) {
    if (!(el.offsetHeight > 0)) continue;
    const y = layoutTop(el);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y + el.offsetHeight);
  }
  if (!(bottom > top)) return marked;
  const css = scroller.ownerDocument.defaultView.getComputedStyle(scroller);
  const padding = (parseFloat(css.paddingTop) || 0) + (parseFloat(css.paddingBottom) || 0);
  return scroller.scrollHeight - padding - (bottom - top) > Math.max(rows[Math.floor(rows.length / 2)] * 0.8, 20);
}

export async function scanList(ctx, h, read, popup, layer, value, englishLevel, { listLimit = null } = {}) {
  if (!popup?.isConnected) return { reason: "no_option_match" };
  const started = Date.now();
  const left = () => SCAN_MS - (Date.now() - started);
  const keyOf = (option) => `${option.value}\u0000${option.text}`;
  const settle = (limit) => {
    let last = null;
    let since = Date.now();
    return h.waitUntil(
      ctx,
      popup.ownerDocument.documentElement,
      () => {
        const list = read();
        const key = list.map(keyOf).join("\n");
        if (key !== last) {
          last = key;
          since = Date.now();
        }
        return list;
      },
      () => Date.now() - since >= SCAN_STEADY_MS,
      Math.max(0, limit)
    );
  };
  const limit = typeof listLimit === "function"
    ? listLimit(popup, layer)
    : layer?.isConnected && layer.contains(popup) ? layer : popup;
  const measure = (list) => {
    const nodes = list.map((option) => option.node).filter((node) => node?.isConnected);
    const heights = nodes.map((node) => node.offsetHeight).filter((height) => height > 0).sort((a, b) => a - b);
    return {
      scroller: nodes.length ? listScroller(nodes, limit) : null,
      row: heights[Math.floor(heights.length / 2)] || 0
    };
  };
  let { scroller, row } = measure(read());
  if (!scroller || !row) {
    const settled = await settle(SCAN_SETTLE_MS);
    if (settled.reason && settled.reason !== "verification_timeout") return { reason: settled.reason };
    ({ scroller, row } = measure(read()));
    if (!scroller || !row) return { reason: "no_option_match" };
  }
  const home = scroller.scrollTop;
  const placed = (list) => {
    const top = layoutTops(scroller);
    const base = top(scroller);
    return list
      .filter((option) => option.node?.isConnected && scroller.contains(option.node))
      .map((option) => ({ option, at: top(option.node) - base }));
  };
  let found = null;
  try {
    const seen = [];
    let previous = -1;
    for (let screen = 0, target = 0; ; screen++) {
      if (screen >= SCAN_SCREENS || left() < SCAN_STEADY_MS) return { reason: "no_option_match" };
      scroller.scrollTop = target;
      const settled = await settle(Math.min(h.timeoutMs ?? 2000, left()));
      if (settled.reason) {
        return { reason: settled.reason === "verification_timeout" ? "no_option_match" : settled.reason };
      }
      const shown = placed(settled.value);
      if (!shown.length) return { reason: "options_not_rendered" };
      const view = scroller.scrollTop;
      const bottom = Math.min(view + scroller.clientHeight, scroller.scrollHeight);
      if (view <= previous) return { reason: "no_option_match" };
      previous = view;
      if (
        Math.min(...shown.map((item) => item.at)) > view + row
        || Math.max(...shown.map((item) => item.at + (item.option.node.offsetHeight || row))) < bottom - row
      ) {
        return { reason: "no_option_match" };
      }
      for (const { option, at } of shown) {
        if (!seen.some((entry) => entry.key === keyOf(option) && Math.abs(entry.at - at) < row / 2)) {
          seen.push({
            key: keyOf(option),
            at,
            text: option.text,
            value: option.value,
            full: option.full,
            disabled: option.disabled
          });
        }
      }
      target = view + Math.max(scroller.clientHeight - row, row);
      if (bottom < scroller.scrollHeight - 1) continue;
      const height = scroller.scrollHeight;
      const tail = await h.waitUntil(
        ctx,
        scroller.ownerDocument.documentElement,
        () => scroller.scrollHeight,
        (now) => now > height,
        Math.max(0, Math.min(SCAN_TAIL_MS, left()))
      );
      if (tail.reason && tail.reason !== "verification_timeout") return { reason: tail.reason };
      if (tail.value > height) continue;
      break;
    }
    const list = seen.sort((a, b) => a.at - b.at);
    const matched =
      ctx.entry?.binding?.mainlandChina !== undefined
        ? countryOption(list, value, ctx.entry.binding, h.helpers)
        : matchOption(list, value, h.helpers, true, englishLevel, true);
    if (!matched.option) return { reason: matched.reason };
    const wanted = matched.option;
    const locate = (listNow) =>
      placed(listNow).find(({ option, at }) => keyOf(option) === wanted.key && Math.abs(at - wanted.at) < row / 2)
        ?.option || null;
    const settledHit = async () => {
      const settled = await settle(SCAN_SETTLE_MS);
      if (settled.reason && settled.reason !== "verification_timeout") return { reason: settled.reason };
      const hit = locate(settled.value || read());
      return hit ? { option: hit } : { reason: "options_not_rendered" };
    };
    scroller.scrollTop = Math.max(0, wanted.at - (scroller.clientHeight - row) / 2);
    const shown = await settledHit();
    if (!shown.option) return shown;
    found = {
      option: shown.option,
      again: async () => {
        const now = locate(read());
        const checked = now ? { option: now } : await settledHit();
        if (!checked.option) scroller.scrollTop = home;
        return checked;
      }
    };
    return found;
  } finally {
    if (!found) scroller.scrollTop = home;
  }
}

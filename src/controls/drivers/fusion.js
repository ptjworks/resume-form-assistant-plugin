// Isolated Alibaba Fusion (@alifd/next) ControlDriver.
//
// Architectural invariant: ONLY Fusion (`next-`) CSS prefixes live here.
// Zero foreign UI-library prefixes and zero cross-driver imports.

import {
  EVIDENCE_TIERS,
  FAILURE_REASONS,
  isDisabledControl,
  isElementNode,
  isForbiddenControl
} from "../core/driver.js";
import {
  dateHint,
  dateTarget,
  isPresentDate,
  pad2,
  parseCalendarView,
  shownDate,
  trimText
} from "../core/calendar.js";

export const FUSION_SELECT_ROOT = ".next-select, .next-cascader-select, .next-select-auto-complete, .next-select-tag";
export const FUSION_CASCADER_ROOT = ".next-cascader-select";
export const FUSION_DATE_PICKER_SELECTOR =
  ".next-date-picker, .next-month-picker, .next-year-picker, .next-range-picker, .next-range-picker-trigger, .next-date-picker2, .next-range-picker2, .next-range-picker2-trigger";
export const FUSION_POPUP_SHELL = ".next-select-popup-wrap";
export const FUSION_DATE_PANELS =
  ".next-date-picker-body, .next-month-picker-body, .next-year-picker-body, .next-range-picker-body, " +
  ".next-date-picker-panel, .next-month-picker-panel, .next-year-picker-panel, .next-range-picker-panel, " +
  ".next-date-picker2-wrapper, .next-date-picker2-panel, .next-date-picker2-body, " +
  ".next-range-picker2-wrapper, .next-range-picker2-panel, .next-range-picker2-body";
export const FUSION_FLOATING_LAYERS = `${FUSION_POPUP_SHELL}, ${FUSION_DATE_PANELS}`;
export const FUSION_OPTION_SELECTOR = ".next-select-menu-item, .next-menu-item[role=\"option\"]";
export const FUSION_OPTION_LABEL_SELECTOR = ".next-menu-item-text";
export const FUSION_DISABLED_CLASS = ".next-disabled";
export const FUSION_COLLAPSED_TAG = /^(?:已选(?:择)?\s*\d+\s*\/\s*\d+\s*项?|\d+\s*\/\s*\d+\s*项?)$/;
export const FUSION_FADE_OUT = /(?:^|\s)(?:fadeOut|zoomOut|slideOut)/;

const FUSION_POPUP_CONTAINER = `${FUSION_POPUP_SHELL}, ${FUSION_DATE_PANELS}`;
const FUSION_CALENDAR_DISABLED_CELL = ".disabled, .next-disabled, .next-calendar-cell-disabled, .next-calendar2-cell-disabled";
const FUSION_PREFIX_STRIP = /(?:^|\s)next-(?=(?:calendar2?|date(?:-picker2?)?|month-picker|year-picker|range-picker2?|overlay|btn|icon|input|panel)\b)/g;
const INTERACTIVE_OUTSIDE = 'input, textarea, select, button, a[href], label, summary, [role="button"], [role="link"], [contenteditable="true"]';
const DEFAULT_CONFIRM_TEXT = /^(?:确定|确认|完成|ok|confirm|done)$/i;

function safeMatches(node, selector) {
  if (!node || typeof node.matches !== "function" || !selector) return false;
  try {
    return Boolean(node.matches(selector));
  } catch {
    return false;
  }
}

function safeClosest(node, selector) {
  if (!node || typeof node.closest !== "function" || !selector) return null;
  try {
    return node.closest(selector);
  } catch {
    return null;
  }
}

export function isFusionSrOnly(node) {
  return Boolean(node?.classList?.contains("next-sr-only"));
}

function defaultShown(node) {
  for (let current = node; current; current = current.parentElement) {
    if (current.hidden || current.getAttribute?.("aria-hidden") === "true" || isFusionSrOnly(current)) return false;
    const css = current.ownerDocument?.defaultView?.getComputedStyle?.(current);
    if (css && (css.display === "none" || css.visibility === "hidden")) return false;
  }
  return true;
}

export function fusionOverlayClosing(node) {
  if (!node) return false;
  const wrapper = safeClosest(node, ".next-overlay-wrapper");
  if (wrapper && !wrapper.classList.contains("opened")) return true;
  const inner = safeMatches(node, ".next-overlay-inner") ? node : safeClosest(node, ".next-overlay-inner");
  return Boolean(inner && FUSION_FADE_OUT.test(String(inner.getAttribute("class") || "")));
}

export function fusionLayerClosed(layer, h) {
  const visible = typeof h?.visible === "function" ? h.visible : defaultShown;
  return !layer?.isConnected || !visible(layer) || fusionOverlayClosing(layer);
}

export function fusionAutoComplete(info) {
  return info?.library === "fusion" && !info.cascade && safeMatches(info.root, ".next-select-auto-complete");
}

export function fusionIsTagMode(info) {
  return info?.library === "fusion" && safeMatches(info.root, ".next-select-tag");
}

export function fusionTrigger(info) {
  return info?.root?.querySelector?.(".next-select-inner, .next-input") || info?.root;
}

export function fusionListLimit(base) {
  return safeClosest(base, ".next-select-menu-wrapper") || base;
}

export function fusionIsSearchable(info, searchInput) {
  return Boolean(
    info?.library === "fusion" &&
    searchInput &&
    info.root?.contains?.(searchInput) &&
    (safeMatches(info.root, ".next-has-search, .next-select-auto-complete, .next-select-tag")
      || !safeMatches(info.root, ".next-no-search"))
  );
}

export function fusionTagText(node, shown = defaultShown) {
  const body = node.querySelector(".next-tag-body");
  if (body) return trimText(body.textContent);
  const parts = [];
  const walker = node.ownerDocument.createTreeWalker(node, 4);
  for (let textNode = walker.nextNode(); textNode; textNode = walker.nextNode()) {
    const parent = textNode.parentElement;
    if (parent && !parent.closest(".next-tag-close-btn, .next-sr-only, .next-icon") && shown(parent)) {
      const chunk = trimText(textNode.data);
      if (chunk) parts.push(chunk);
    }
  }
  return trimText(parts.join(" "));
}

export function fusionSingleValues(root, el, helpers) {
  const box = root.querySelector(".next-select-values");
  if (!box) {
    const value = el?.tagName === "INPUT" && el.readOnly ? trimText(el.value) : "";
    return value && !helpers?.isPlaceholderOption?.(value) ? [value] : [];
  }
  // Outer sections may be temporarily collapsed; read visible selected values inside the root.
  const locallyShown = (node) => {
    for (let current = node; current && current !== root.parentElement; current = current.parentElement) {
      if (current.hidden || current.getAttribute?.("aria-hidden") === "true" || isFusionSrOnly(current)) return false;
      const css = current.ownerDocument?.defaultView?.getComputedStyle?.(current);
      if (css && (css.display === "none" || css.visibility === "hidden")) return false;
    }
    return true;
  };
  if (!locallyShown(box)) return [];
  const skip = ".next-sr-only, .next-select-placeholder, .next-select-trigger-search, input";
  const ems = Array.from(box.querySelectorAll(":scope > em"))
    .filter((node) => locallyShown(node) && !node.closest(skip))
    .map((node) => trimText(node.textContent))
    .filter(Boolean);
  if (ems.length) return ems;
  const parts = [];
  for (const child of Array.from(box.childNodes)) {
    if (child.nodeType === 3) {
      const chunk = trimText(child.data);
      if (chunk) parts.push(chunk);
    } else if (child.nodeType === 1 && !child.matches(`${skip}, .next-icon`) && locallyShown(child)) {
      const walker = box.ownerDocument.createTreeWalker(child, 4);
      for (let textNode = walker.nextNode(); textNode; textNode = walker.nextNode()) {
        const parent = textNode.parentElement;
        if (parent && !parent.closest(`${skip}, .next-icon`) && locallyShown(parent)) {
          const chunk = trimText(textNode.data);
          if (chunk) parts.push(chunk);
        }
      }
    }
  }
  const text = trimText(parts.join(" "));
  return text && !helpers?.isPlaceholderOption?.(text) ? [text] : [];
}

export function fusionMultiTags(root, shown = defaultShown, isCollapsedTag = null) {
  const collapsed = isCollapsedTag || ((tag) => !tag.remove && (FUSION_COLLAPSED_TAG.test(tag.text) || /^\+\s*\d+\s*(?:\.\.\.|…)?$/.test(tag.text)));
  const compact = root.querySelector(".next-select-tag-compact");
  const css = compact?.ownerDocument?.defaultView?.getComputedStyle?.(compact);
  if (compact && !compact.hidden && css?.display !== "none" && css?.visibility !== "hidden"
    && parseFloat(css?.opacity ?? "1") !== 0 && trimText(compact.textContent)) return null;
  const tags = Array.from(root.querySelectorAll(".next-select-values .next-tag"))
    .filter((node) => shown(node) && !node.closest(".next-sr-only"))
    .map((node) => ({ node, text: fusionTagText(node, shown), remove: node.querySelector(".next-tag-close-btn") }))
    .filter((tag) => tag.text);
  if (tags.some(collapsed)) return null;
  if (!tags.length) {
    const summary = Array.from(root.querySelectorAll(".next-select-values > em"))
      .filter((node) => shown(node) && !node.closest(".next-sr-only"))
      .map((node) => trimText(node.textContent));
    if (summary.some((text) => FUSION_COLLAPSED_TAG.test(text) || /^\+\s*\d+\s*(?:\.\.\.|…)?$/.test(text))) return null;
  }
  return tags;
}

export function parseFusionCalendarNav(el, inferredCells = []) {
  const cls = String(el.getAttribute("class") || "")
    .toLowerCase()
    .replace(FUSION_PREFIX_STRIP, " ");
  const dir = /prev|last|left/.test(cls) ? -1 : /next|right/.test(cls) ? 1 : 0;
  const level = /year|decade|super|d-arrow|double/.test(cls) ? "year" : /month|arrow/.test(cls) ? "month" : "";
  if (!dir || !level || inferredCells.some((cell) => el.contains(cell))) return null;
  return { el, dir, level };
}

export function parseFusionCalendarView(layer, h) {
  return parseCalendarView(layer, h, {
    disabledCellSelector: FUSION_CALENDAR_DISABLED_CELL,
    parseNavButton: parseFusionCalendarNav
  });
}

export function fusionDatePanel(info, h, staleLayer = () => false) {
  const doc = info.el.ownerDocument;
  const layers = Array.from(doc.querySelectorAll(FUSION_DATE_PANELS))
    .filter((node) => h.visible(node) && !fusionOverlayClosing(node) && !staleLayer(node, info));
  const outer = layers.filter((node) => !layers.some((other) => other !== node && other.contains(node)));
  if (outer.length === 1) return outer[0];
  if (outer.length > 1) return null;
  const overlays = Array.from(doc.querySelectorAll(".next-overlay-inner, .next-overlay-wrapper")).filter(
    (node) => h.visible(node) && !fusionOverlayClosing(node) && !staleLayer(node, info) && !node.contains(info.root)
      && Boolean(node.querySelector(
        ".next-calendar, .next-calendar2, .next-date-picker-panel-input, .next-month-picker-panel-input, " +
        ".next-year-picker-panel-input, .next-range-picker-panel-input, .next-date-picker2-panel-input, .next-range-picker2-panel-input"
      ))
  );
  const outerOverlays = overlays.filter((node) => !overlays.some((other) => other !== node && other.contains(node)));
  return outerOverlays.length === 1 ? outerOverlays[0] : null;
}

export function fusionConfirmButton(layer, h, confirmText = DEFAULT_CONFIRM_TEXT) {
  const footer = layer.querySelector(
    ".next-date-picker-panel-footer, .next-range-picker-panel-footer, .next-date-picker2-footer, .next-range-picker2-footer"
  );
  if (!footer || !h.visible(footer)) return null;
  const buttons = Array.from(footer.querySelectorAll('button, [role="button"]')).filter(
    (btn) => h.visible(btn) && !btn.disabled && btn.getAttribute("aria-disabled") !== "true"
      && confirmText.test(trimText(btn.textContent).replace(/\s/g, ""))
  );
  return buttons.length === 1 ? buttons[0] : null;
}

export function fusionDateMode(root, layer, placeholder = "", hintMode = "", shown = defaultShown) {
  const ph = String(placeholder || "").trim();
  if (/^y{4}\s*[-/.]\s*m{1,2}\s*[-/.]\s*d{1,2}$/i.test(ph)) return "date";
  if (/^y{4}\s*[-/.]\s*m{1,2}$/i.test(ph)) return "month";
  if (/^y{4}$/i.test(ph)) return "year";
  const hasShown = (selector) => Boolean(layer && Array.from(layer.querySelectorAll(selector)).some(shown));
  if (hintMode === "year"
    || safeMatches(root, ".next-year-picker, .next-date-picker2-year")
    || safeMatches(layer, ".next-year-picker-body, .next-year-picker-panel")
    || hasShown(".next-calendar2-panel-year")) return "year";
  if (hintMode === "month"
    || safeMatches(root, ".next-month-picker, .next-date-picker2-month")
    || safeMatches(layer, ".next-month-picker-body, .next-month-picker-panel")
    || hasShown(".next-calendar2-panel-month")) return "month";
  if (/选择?年(?:份)?$|^\s*year\s*$/i.test(ph)) return "year";
  if (/选择?月(?:份)?$|年月|^\s*month\s*$/i.test(ph)) return "month";
  return "date";
}

export function formatFusionDate(date, mode, placeholder = "") {
  const ph = String(placeholder || "");
  const sep = ph.includes("/") ? "/" : ph.includes(".") ? "." : "-";
  if (mode === "year") return String(date.y);
  if (mode === "month") return `${date.y}${sep}${pad2(date.m)}`;
  return `${date.y}${sep}${pad2(date.m)}${sep}${pad2(date.d || 1)}`;
}

function pressEnter(input) {
  const View = input?.ownerDocument?.defaultView;
  if (!View?.KeyboardEvent) return;
  for (const type of ["keydown", "keypress", "keyup"]) {
    input.dispatchEvent(new View.KeyboardEvent(type, {
      key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true
    }));
  }
}

function ensureFocus(el, h) {
  let entered = false;
  const seen = () => { entered = true; };
  el.addEventListener("focusin", seen, true);
  try { h.focus(el); } finally { el.removeEventListener("focusin", seen, true); }
  const View = el.ownerDocument?.defaultView;
  if (!entered && View?.FocusEvent) {
    el.dispatchEvent(new View.FocusEvent("focus"));
    el.dispatchEvent(new View.FocusEvent("focusin", { bubbles: true }));
  }
}

function ensureBlur(el, h) {
  let left = false;
  const seen = () => { left = true; };
  el.addEventListener("focusout", seen, true);
  try { h.blur(el); } finally { el.removeEventListener("focusout", seen, true); }
  const View = el.ownerDocument?.defaultView;
  if (!left && View?.FocusEvent) {
    el.dispatchEvent(new View.FocusEvent("blur"));
    el.dispatchEvent(new View.FocusEvent("focusout", { bubbles: true }));
  }
}

const fusionYield = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

function isInertOutsideTarget(node) {
  return Boolean(node && isElementNode(node) && !safeMatches(node, INTERACTIVE_OUTSIDE));
}

function dispatchInertClick(target) {
  const View = target?.ownerDocument?.defaultView;
  if (!View || !isInertOutsideTarget(target)) return;
  for (const [type, EventCtor] of [
    ["pointerdown", View.PointerEvent],
    ["mousedown", View.MouseEvent],
    ["pointerup", View.PointerEvent],
    ["mouseup", View.MouseEvent],
    ["click", View.MouseEvent]
  ]) {
    if (EventCtor) target.dispatchEvent(new EventCtor(type, { bubbles: true, cancelable: true }));
  }
}

function dispatchEscape(target) {
  const View = target?.ownerDocument?.defaultView;
  if (!View?.KeyboardEvent || !target?.isConnected) return;
  target.dispatchEvent(new View.KeyboardEvent("keydown", {
    key: "Escape", code: "Escape", keyCode: 27, which: 27, bubbles: true
  }));
}

/**
 * Fusion-scoped overlay dismissal handling Overlay v1's ~300ms enter CSS
 * animation window (`manager.isCurrentOverlay` stays false until `onEntered`,
 * ignoring Escape during enter) and Overlay v1's `document` `click` listener
 * (`handleDocumentClick`).
 *
 * Strictly respects `dialogOf(root)` — never presses Escape or clicks outside
 * an enclosing modal dialog, and never clicks interactive buttons/links/inputs.
 */
export async function dismissFusionLayer(ctx, el, root, layer, h, deps = {}) {
  const gone = () => fusionLayerClosed(layer, h);
  if (gone()) return;
  const doc = el?.ownerDocument || root?.ownerDocument;
  if (!doc) return;
  const escLeaveMs = deps.escLeaveMs ?? 600;
  const popupLeaveMs = deps.popupLeaveMs ?? 1000;
  const dialog = typeof deps.dialogOf === "function"
    ? deps.dialogOf(root)
    : safeClosest(root, 'dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]');

  if (dialog) {
    const pickSpot = () => {
      const candidate = typeof deps.pressSpot === "function" ? deps.pressSpot(root, dialog) : null;
      if (candidate && candidate !== dialog && (!layer || !layer.contains(candidate)) && isInertOutsideTarget(candidate)) {
        return candidate;
      }
      return null;
    };
    const spot = pickSpot();
    if (spot) {
      dispatchInertClick(spot);
      const left = await h.waitUntil(ctx, doc.documentElement, gone, Boolean, Math.min(350, popupLeaveMs));
      if (left.reason === "verification_timeout" && !gone() && !h.stop(ctx)) {
        const retrySpot = pickSpot();
        if (retrySpot) dispatchInertClick(retrySpot);
      }
    }
    if (!h.stop(ctx) && !gone()) {
      await h.waitUntil(ctx, doc.documentElement, gone, Boolean, popupLeaveMs);
    }
    return;
  }

  // 1. Try Escape first (closes already-entered Fusion overlays & mock fixtures immediately).
  const escTarget = el?.isConnected ? el : root;
  dispatchEscape(escTarget);
  const firstWait = await h.waitUntil(ctx, doc.documentElement, gone, Boolean, Math.min(180, escLeaveMs));
  if (!firstWait.reason || gone() || h.stop(ctx)) return;

  // 2. During Overlay v1's ~300ms enter animation, Escape is ignored because
  //    manager.isCurrentOverlay is false until onEntered, while document click
  //    triggers handleDocumentClick immediately. Dispatch an inert click directly
  //    on document.body (never targeting buttons/links/inputs).
  if (doc.body && (!layer || !layer.contains(doc.body))) {
    dispatchInertClick(doc.body);
    const afterClick = await h.waitUntil(ctx, doc.documentElement, gone, Boolean, Math.min(350, popupLeaveMs));
    if (!afterClick.reason || gone() || h.stop(ctx)) return;
  }

  // 3. Final Escape retry after the ~300ms enter animation window has elapsed.
  if (!gone() && !h.stop(ctx)) {
    dispatchEscape(escTarget?.isConnected ? escTarget : doc.body);
    await h.waitUntil(ctx, doc.documentElement, gone, Boolean, popupLeaveMs);
  }
}

export async function typeFusionPanelInput(ctx, input, formatted, h, { clickFirst = true, blurAfter = true } = {}) {
  const stopped = h.stop(ctx, true);
  if (stopped) return stopped;
  if (clickFirst) {
    const clicked = h.click(input, ctx);
    if (clicked) return clicked;
  }
  if (!input.isConnected) return "element_disconnected";
  // @alifd/next RangePicker switches state.inputing (startDate / endDate) on focus/click;
  // yield briefly so React flushes state before writing value & dispatching Enter/blur.
  ensureFocus(input, h);
  await fusionYield(30);
  const afterFocus = h.stop(ctx, true);
  if (afterFocus) return afterFocus;
  if (!input.isConnected) return "element_disconnected";
  h.write(input, formatted, ctx);
  h.input(input);
  await fusionYield(30);
  const afterWrite = h.stop(ctx, true);
  if (afterWrite) return afterWrite;
  if (input.isConnected && !fusionOverlayClosing(input) && trimText(input.value) !== trimText(formatted)) {
    ensureFocus(input, h);
    await fusionYield(30);
    const afterRetryFocus = h.stop(ctx, true);
    if (afterRetryFocus) return afterRetryFocus;
    if (!input.isConnected) return "element_disconnected";
    h.write(input, formatted, ctx);
    h.input(input);
    await fusionYield(30);
    const afterRetryWrite = h.stop(ctx, true);
    if (afterRetryWrite) return afterRetryWrite;
  }
  if (input.isConnected && !fusionOverlayClosing(input)) {
    pressEnter(input);
    await fusionYield(30);
  }
  const afterEnter = h.stop(ctx, true);
  if (afterEnter) return afterEnter;
  if (blurAfter && input.isConnected && h.visible(input) && !fusionOverlayClosing(input)) {
    const active = input.ownerDocument.activeElement;
    const movedToSibling = active && active !== input && Boolean(active.closest?.(".next-range-picker-panel-input"));
    if (!movedToSibling) {
      ensureBlur(input, h);
      await fusionYield(30);
    }
  }
  return h.stop(ctx, true);
}

export async function pickFusionDate(ctx, raw, h, deps) {
  const el = ctx.el;
  const doc = el.ownerDocument;
  const root = ctx.entry.root;
  raw = h.helpers.rangeDateValue?.(raw, dateHint(ctx)) ?? raw;
  if (isPresentDate(raw, h.helpers)) return { reason: "no_option_match" };
  const target = dateTarget(raw, h.helpers);
  if (!target || target.y < 1900 || target.y > 2100) return { reason: "invalid_date" };
  const info = { el, root, library: "fusion", before: ctx.popupsBeforeFocus || deps.shownLayers(doc, h.visible) };
  let layer = fusionDatePanel(info, h, deps.staleLayer);
  if (!layer) {
    const reason = h.click(el, ctx);
    if (reason) return { reason };
    const opened = await h.waitUntil(ctx, doc.documentElement, () => fusionDatePanel(info, h, deps.staleLayer), Boolean, 1500);
    if (opened.reason) return { reason: opened.reason === "verification_timeout" ? "options_not_rendered" : opened.reason };
    layer = opened.value;
  }
  ctx.observed = { ...ctx.observed, library: "fusion", popupRole: "calendar" };
  ctx.popup = layer;
  info.popup = layer;
  const closed = () => fusionLayerClosed(layer, h);
  const cleanup = async (outcome) => {
    if (outcome.reason && !h.stop(ctx) && !closed()) {
      await dismissFusionLayer(ctx, el, root, layer, h, deps);
    }
    return outcome;
  };
  if (Array.from(layer.querySelectorAll(".next-time-picker-panel, .next-date-picker-panel-input-time")).some(h.visible)) {
    return cleanup({ reason: "unsupported_control" });
  }
  const panelInput = Array.from(
    layer.querySelectorAll(".next-date-picker-panel-input input, .next-month-picker-panel-input input, .next-year-picker-panel-input input")
  ).find((node) => h.visible(node) && !node.readOnly && !node.disabled);
  if (panelInput) {
    const ph = panelInput.getAttribute("placeholder") || "";
    const mode = fusionDateMode(root, layer, ph, ctx.entry.pickerInputType, deps.shown);
    if (mode !== "year" && !target.m) return cleanup({ reason: "invalid_date" });
    const formatted = formatFusionDate(target, mode, ph);
    const expected = mode === "year" ? String(target.y) : mode === "month" ? `${target.y}-${pad2(target.m)}` : `${target.y}-${pad2(target.m)}-${pad2(target.d || 1)}`;
    const dayDefaulted = mode === "date" && !target.d;
    const err = await typeFusionPanelInput(ctx, panelInput, formatted, h);
    if (err) return cleanup({ reason: err });
    const read = (text) => shownDate(h.helpers.numericDateText?.(text) ?? text, mode);
    const ready = await h.waitUntil(
      ctx,
      doc.documentElement,
      () => closed() || fusionConfirmButton(layer, h) || read(el.value) === expected,
      Boolean,
      300
    );
    if (ready.reason && ready.reason !== "verification_timeout") return cleanup({ reason: ready.reason });
    if (!closed()) {
      const confirm = fusionConfirmButton(layer, h);
      if (confirm) {
        const why = h.click(confirm, ctx, true);
        if (why) return cleanup({ reason: why });
      } else if (read(el.value) === expected) {
        await dismissFusionLayer(ctx, panelInput.isConnected ? panelInput : el, root, layer, h, deps);
      }
    }
    const done = await h.waitUntil(ctx, doc.documentElement, () => read(el.value) === expected && closed(), Boolean);
    if (done.reason) return cleanup({ reason: done.reason === "verification_timeout" ? "selection_not_committed" : done.reason });
    return { accepted: () => read(el.value) === expected, expected, mode, dayDefaulted };
  }
  const outcome = await deps.pickDate(ctx, raw, h, layer, info);
  return cleanup(outcome);
}

export async function pickFusionRange(ctx, want, boxes, h, deps) {
  const doc = ctx.el.ownerDocument;
  const root = ctx.entry.root;
  const info = { el: boxes[0], root, library: "fusion", before: ctx.popupsBeforeFocus || deps.shownLayers(doc, h.visible) };
  let layer = fusionDatePanel(info, h, deps.staleLayer);
  if (!layer) {
    const reason = h.click(boxes[0], ctx);
    if (reason) return { reason };
    const opened = await h.waitUntil(ctx, doc.documentElement, () => fusionDatePanel(info, h, deps.staleLayer), Boolean, 1500);
    if (opened.reason) return { reason: opened.reason === "verification_timeout" ? "options_not_rendered" : opened.reason };
    layer = opened.value;
  }
  ctx.observed = { ...ctx.observed, library: "fusion", popupRole: "calendar" };
  ctx.popup = layer;
  info.popup = layer;
  const closed = () => fusionLayerClosed(layer, h);
  const cleanup = async (outcome) => {
    if (outcome.reason && !h.stop(ctx) && !closed()) {
      await dismissFusionLayer(ctx, boxes[0], root, layer, h, deps);
    }
    return outcome;
  };
  if (Array.from(layer.querySelectorAll(".next-time-picker-panel, .next-range-picker-panel-input-start-time, .next-range-picker-panel-input-end-time")).some(h.visible)) {
    return cleanup({ reason: "unsupported_control" });
  }
  const rangePanelInput = (index) => {
    const specific = layer.querySelector(
      index === 0 ? ".next-range-picker-panel-input-start-date input" : ".next-range-picker-panel-input-end-date input"
    );
    if (specific && h.visible(specific) && !specific.readOnly && !specific.disabled) return specific;
    const inputs = Array.from(layer.querySelectorAll(".next-range-picker-panel-input input"))
      .filter((node) => h.visible(node) && !node.readOnly && !node.disabled);
    return inputs.length === 2 ? inputs[index] : null;
  };
  if (rangePanelInput(0) && rangePanelInput(1)) {
    const modes = ["date", "date"];
    for (let i = 0; i < 2; i += 1) {
      const panelInput = rangePanelInput(i);
      if (!panelInput) return cleanup({ reason: "element_disconnected" });
      const ph = panelInput.getAttribute("placeholder") || "";
      const mode = fusionDateMode(root, layer, ph, ctx.entry.pickerInputType, deps.shown);
      modes[i] = mode;
      const formatted = formatFusionDate(want[i], mode, ph);
      const err = await typeFusionPanelInput(ctx, panelInput, formatted, h);
      if (err) return cleanup({ reason: err });
    }
    const matchesEnd = (index) => {
      const mode = modes[index];
      const date = want[index];
      const expected = mode === "year" ? String(date.y) : mode === "month" ? `${date.y}-${pad2(date.m)}` : `${date.y}-${pad2(date.m)}-${pad2(date.d || 1)}`;
      return shownDate(h.helpers.numericDateText?.(boxes[index].value) ?? boxes[index].value, mode) === expected;
    };
    const ready = await h.waitUntil(ctx, doc.documentElement, () => closed() || fusionConfirmButton(layer, h), Boolean, 400);
    if (ready.reason && ready.reason !== "verification_timeout") return cleanup({ reason: ready.reason });
    if (!closed()) {
      const confirm = fusionConfirmButton(layer, h);
      if (confirm) {
        const why = h.click(confirm, ctx, true);
        if (why) return cleanup({ reason: why });
      } else if (matchesEnd(0) && matchesEnd(1)) {
        await dismissFusionLayer(ctx, boxes[0], root, layer, h, deps);
      }
    }
    const done = await h.waitUntil(ctx, doc.documentElement, closed, Boolean);
    if (done.reason) return cleanup({ reason: done.reason === "verification_timeout" ? "selection_not_committed" : done.reason });
    if (!matchesEnd(0) || !matchesEnd(1)) {
      const settled = await h.waitUntil(ctx, doc.documentElement, () => matchesEnd(0) && matchesEnd(1), Boolean, 100);
      if (settled.reason) return cleanup({ reason: settled.reason === "verification_timeout" ? "selection_not_committed" : settled.reason });
    }
    return {};
  }
  let outcome;
  try {
    outcome = await deps.clickRange(ctx, want, h, layer, {
      confirmOf: fusionConfirmButton,
      parseView: parseFusionCalendarView
    });
  } catch {
    outcome = { reason: "operation_failed" };
  }
  return cleanup(outcome);
}

function outermostMatching(node, selector, maxDepth = 6) {
  let best = null;
  let current = node;
  const body = node?.ownerDocument?.body;
  for (let depth = 0; current && current !== body && depth < maxDepth; depth += 1, current = current.parentElement) {
    if (safeMatches(current, selector)) best = current;
  }
  return best;
}

function isFusionDisabled(root, node) {
  if (isDisabledControl(root) || isDisabledControl(node)) return true;
  if (safeMatches(root, ".next-disabled") || Boolean(safeClosest(node, ".next-disabled"))) return true;
  const inputs = Array.from(root.querySelectorAll('input:not([type="hidden"])'));
  return inputs.length > 0 && inputs.every((input) => input.disabled || Boolean(safeClosest(input, ".next-disabled")));
}

/**
 * Isolated ControlDriver for Alibaba Fusion (`@alifd/next`).
 */
export const fusionDriver = Object.freeze({
  id: "fusion",
  kinds: Object.freeze(["custom-select", "cascader", "date"]),
  tier: EVIDENCE_TIERS.OWNED,

  detect(node, env = {}) {
    if (!isElementNode(node)) return null;
    if (isForbiddenControl(node, { includeDisabled: false })) return null;
    if (safeClosest(node, FUSION_POPUP_CONTAINER)) return null;

    const hasCustomDateSel = Boolean(env && Object.prototype.hasOwnProperty.call(env, "fusionDateSelector"));
    const dateSelector = hasCustomDateSel ? env.fusionDateSelector : FUSION_DATE_PICKER_SELECTOR;
    const dateRoot = dateSelector ? outermostMatching(node, dateSelector) : null;
    const selectRoot = safeClosest(node, FUSION_SELECT_ROOT);

    // If both exist (nested controls), pick the strictly narrower container.
    if (dateRoot && (!selectRoot || dateRoot.contains(selectRoot) === false)) {
      if (!selectRoot || selectRoot.contains(dateRoot)) {
        return {
          root: dateRoot,
          kind: "date",
          evidence: "owned-structure",
          disabled: isFusionDisabled(dateRoot, node),
          multiple: false,
          pickerType: "fusion"
        };
      }
    }

    if (selectRoot) {
      const isCascader = safeMatches(selectRoot, FUSION_CASCADER_ROOT);
      const combo = safeMatches(selectRoot, '[role="combobox"]')
        ? selectRoot
        : selectRoot.querySelector('[role="combobox"]');
      const multiple = Boolean(
        !isCascader && (
          combo?.getAttribute?.("aria-multiselectable") === "true" ||
          safeMatches(selectRoot, ".next-select-multiple, .next-select-tag") ||
          Boolean(selectRoot.querySelector(".next-select-values .next-tag"))
        )
      );
      return {
        root: selectRoot,
        kind: isCascader ? "cascader" : "custom-select",
        evidence: "owned-structure",
        disabled: isFusionDisabled(selectRoot, node),
        multiple
      };
    }

    return null;
  },

  describe(detection) {
    const root = detection.root;
    const isDate = detection.kind === "date";
    return {
      library: "fusion",
      root,
      kind: detection.kind,
      cascade: detection.kind === "cascader",
      multiple: detection.multiple,
      pickerType: isDate ? "fusion" : ""
    };
  },

  read(detection, env = {}) {
    const root = detection.root;
    if (!root?.isConnected) return null;
    if (detection.kind === "date") {
      const inputs = Array.from(root.querySelectorAll('input:not([type="hidden"])'));
      return inputs.map((input) => trimText(input.value)).filter(Boolean);
    }
    if (detection.multiple && detection.kind !== "cascader") {
      const tags = fusionMultiTags(root, env.shown || defaultShown);
      return tags ? tags.map((tag) => tag.text) : null;
    }
    const input = root.querySelector('input:not([type="hidden"])');
    if (safeMatches(root, ".next-select-auto-complete")) {
      const text = trimText(input?.value);
      return text ? [text] : [];
    }
    return fusionSingleValues(root, input, env.helpers);
  },

  matchesPopup(popup) {
    if (!isElementNode(popup) || fusionOverlayClosing(popup)) return false;
    if (safeMatches(popup, FUSION_FLOATING_LAYERS)) return true;
    return safeMatches(popup, ".next-overlay-inner, .next-overlay-wrapper")
      && Boolean(popup.querySelector(".next-select-popup-wrap, .next-menu, .next-calendar, .next-calendar2"));
  },

  parseCalendarView(popup, _detection, env = {}) {
    return parseFusionCalendarView(popup, env);
  },

  async operate(detection, value, env = {}) {
    if (env.isCurrent && !env.isCurrent()) return { ok: false, reason: FAILURE_REASONS.CANCELLED };
    if (env.readOnly) return { ok: false, reason: FAILURE_REASONS.UNSUPPORTED_CONTROL };
    if (detection.disabled || isFusionDisabled(detection.root, detection.root)) {
      return { ok: false, reason: FAILURE_REASONS.DISABLED_CONTROL };
    }
    if (env.beforeWrite && !env.beforeWrite()) return { ok: false, reason: FAILURE_REASONS.VALUE_CHANGED };
    if (typeof env.operate === "function") return env.operate(detection, value, env);
    return { ok: false, reason: FAILURE_REASONS.UNSUPPORTED_CONTROL };
  },

  async cleanup(detection, env = {}) {
    if (env.ctx && env.layer && env.h) {
      await dismissFusionLayer(env.ctx, env.el || detection.root, detection.root, env.layer, env.h, env.deps || {});
    }
  }
});

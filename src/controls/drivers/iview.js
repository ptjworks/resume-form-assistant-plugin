// Isolated iView / View Design (view-design) ControlDriver.
//
// Architectural invariant: ONLY iView (`ivu-`) CSS prefixes live here.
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
  pad2,
  parseCalendarView,
  shownDate,
  trimText
} from "../core/calendar.js";

export const IVIEW_DATE_PICKER = ".ivu-date-picker";
export const IVIEW_DATE_TRANSFER = '.ivu-date-picker-transfer[data-transfer="true"]';
export const IVIEW_SELECT_ROOT = ".ivu-select";
export const IVIEW_CASCADER_ROOT = ".ivu-cascader";
export const IVIEW_SELECT_STRUCTURED = ".ivu-select:has(> .ivu-select-selection)";
export const IVIEW_SELECT_DROPDOWN = ".ivu-select-dropdown";
export const IVIEW_SELECT_TRANSFER = '.ivu-select-dropdown-transfer[data-transfer="true"], .ivu-select-dropdown[data-transfer="true"]';
export const IVIEW_OPTION_SELECTOR = ".ivu-select-dropdown-list .ivu-select-item";
export const IVIEW_CALENDAR_CELL = ".ivu-date-picker-cells-cell:not(.ivu-date-picker-cells-cell-week-label)";
export const IVIEW_CALENDAR_DISABLED_CELL = ".disabled, .ivu-date-picker-cells-cell-disabled";
export const IVIEW_DIALOG_SELECTORS = ".ivu-modal-wrap, .ivu-drawer-wrap";
export const IVIEW_FLOATING_LAYERS = `${IVIEW_DATE_TRANSFER}, .ivu-select-dropdown-transfer[data-transfer="true"]`;

const IVIEW_POPUP_CONTAINER = ".ivu-select-dropdown, .ivu-date-picker-transfer";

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

function defaultShown(node) {
  for (let current = node; current; current = current.parentElement) {
    if (current.hidden || current.getAttribute?.("aria-hidden") === "true") return false;
    const css = current.ownerDocument?.defaultView?.getComputedStyle?.(current);
    if (css && (css.display === "none" || css.visibility === "hidden")) return false;
  }
  return true;
}

export function iviewSelection(root) {
  if (!root || typeof root.querySelectorAll !== "function") return null;
  const selections = root.querySelectorAll(":scope > .ivu-select-selection");
  return selections.length === 1 ? selections[0] : null;
}

export function iviewHiddenInput(root) {
  return iviewSelection(root)?.querySelector(':scope > input[type="hidden"]') || null;
}

export function iviewFilterInput(root, shown = defaultShown) {
  const selection = iviewSelection(root);
  if (!selection) return null;
  return Array.from(selection.querySelectorAll("input.ivu-select-input"))
    .find((input) => shown(input)) || null;
}

export function iviewSelectOpen(root) {
  return Boolean(root?.classList?.contains("ivu-select-visible"));
}

export function iviewSelectTrigger(info) {
  if (info.cascade) return info.el;
  const selection = iviewSelection(info.root);
  if (!selection) return info.combo || info.root;
  const input = Array.from(selection.querySelectorAll("input.ivu-select-input"))
    .find((el) => !el.disabled && defaultShown(el));
  return input || selection;
}

export function iviewSelectedTexts(root, el, shown = defaultShown) {
  if (!root?.isConnected) return null;
  if (safeMatches(root, IVIEW_DATE_PICKER)) {
    const input = el?.tagName === "INPUT" ? el : root.querySelector('input:not([type="hidden"])');
    const text = trimText(input?.value);
    return text ? [text] : [];
  }
  if (safeMatches(root, IVIEW_CASCADER_ROOT)) {
    const input = el?.tagName === "INPUT" ? el : root.querySelector('input:not([type="hidden"])');
    return trimText(input?.value).split(/\s*[/／>→]\s*/).filter(Boolean);
  }
  const selection = iviewSelection(root);
  if (!selection) return [];
  if (root.classList.contains("ivu-select-multiple")) {
    const maxTag = selection.querySelector(".ivu-select-max-tag");
    if (maxTag && shown(maxTag) && trimText(maxTag.textContent)) return null;
    return Array.from(selection.querySelectorAll(".ivu-tag .ivu-tag-text"))
      .filter((node) => shown(node) && !node.classList.contains("ivu-select-max-tag"))
      .map((node) => trimText(node.textContent))
      .filter(Boolean);
  }
  const labels = Array.from(selection.querySelectorAll(".ivu-select-selected-value"))
    .filter(shown)
    .map((node) => trimText(node.textContent))
    .filter(Boolean);
  if (labels.length) return labels;
  const input = selection.querySelector("input.ivu-select-input");
  if (input && trimText(input.value)) {
    const hidden = iviewHiddenInput(root);
    if (hidden) return hidden.value ? [trimText(input.value)] : [];
    if (input.readOnly || !iviewSelectOpen(root)) return [trimText(input.value)];
  }
  return [];
}

export function iviewSelectPopup(info, h, staleLayer = () => false) {
  const local = Array.from(info.root.querySelectorAll(IVIEW_SELECT_DROPDOWN)).filter(
    (node) => safeClosest(node, IVIEW_SELECT_ROOT) === info.root
      && !node.querySelector(".ivu-picker-panel-body-wrapper")
      && h.visible(node)
  );
  if (local.length) {
    return local.length > 1 ? { reason: "ambiguous_popup" } : { popup: local[0] };
  }
  if (!iviewSelectOpen(info.root)) return null;
  const anchor = info.combo || info.root;
  const a = anchor.getBoundingClientRect();
  const nearby = (node) => {
    const b = node.getBoundingClientRect();
    if (a.width === 0 && b.width === 0) return true;
    return a.width > 0 && b.width > 0
      && a.left < b.right + 16 && a.right > b.left - 16
      && Math.min(Math.abs(a.bottom - b.top), Math.abs(a.top - b.bottom)) <= 48;
  };
  const transferred = Array.from(info.el.ownerDocument.querySelectorAll(IVIEW_SELECT_TRANSFER)).filter(
    (node) => !safeClosest(node, `${IVIEW_SELECT_ROOT}, ${IVIEW_DATE_PICKER}`)
      && !node.classList.contains("ivu-date-picker-transfer")
      && !node.querySelector(".ivu-picker-panel-body-wrapper")
      && h.visible(node)
      && !staleLayer(node, info)
      && nearby(node)
  );
  return transferred.length > 1 ? { reason: "ambiguous_popup" } : transferred.length === 1 ? { popup: transferred[0] } : null;
}

export function iviewSelectOptionNodes(popup) {
  return Array.from(popup.querySelectorAll(IVIEW_OPTION_SELECTOR));
}

export function iviewSelectOptionDisabled(node) {
  return Boolean(
    node.classList?.contains("ivu-select-item-disabled") ||
    node.getAttribute?.("aria-disabled") === "true" ||
    node.disabled
  );
}

export function iviewSelectLoading(popup, h) {
  return Array.from(popup.querySelectorAll(".ivu-select-loading")).some(h.visible);
}

export function iviewCalendarNear(info, h, staleLayer = () => false) {
  const doc = info.el.ownerDocument;
  const c = info.root.getBoundingClientRect();
  const near = (r) => r.right > c.left - 16 && r.left < c.right + 16 && r.top <= c.bottom + 60 && r.bottom >= c.top - 60;
  const shownPanel = (node) => h.visible(node) && Boolean(node.querySelector(".ivu-picker-panel-body-wrapper .ivu-date-picker-header"));
  const local = Array.from(info.root.querySelectorAll(IVIEW_SELECT_DROPDOWN)).filter(
    (node) => safeClosest(node, IVIEW_DATE_PICKER) === info.root && shownPanel(node)
  );
  if (local.length) return local.length === 1 ? local[0] : null;
  const transferred = Array.from(doc.querySelectorAll(IVIEW_DATE_TRANSFER)).filter((node) => {
    if (safeClosest(node, IVIEW_DATE_PICKER) || !shownPanel(node) || staleLayer(node, info)) return false;
    const rect = node.getBoundingClientRect();
    return c.width > 0 && rect.width > 0 && near(rect);
  });
  return transferred.length === 1 ? transferred[0] : null;
}

export function parseIviewCalendarNav(el, inferredCells = []) {
  const tokens = String(el.getAttribute("class") || "").toLowerCase().split(/\s+/).filter(Boolean);
  let dir = 0;
  let level = "";
  for (const token of tokens) {
    const parts = token.split("-");
    if (parts[0] !== "ivu") continue;
    if (!parts.includes("btn") && !parts.includes("arrow")) continue;
    if (parts.includes("prev")) dir = -1;
    else if (parts.includes("next") && dir === 0) dir = 1;
    if (parts.includes("double")) level = "year";
    else if (!level && parts.includes("arrow")) level = "month";
  }
  if (!dir || !level || inferredCells.some((cell) => el.contains(cell))) return null;
  return { el, dir, level };
}

export function parseIviewCalendarView(layer, h) {
  return parseCalendarView(layer, h, {
    cellSelector: IVIEW_CALENDAR_CELL,
    disabledCellSelector: IVIEW_CALENDAR_DISABLED_CELL,
    parseNavButton: parseIviewCalendarNav
  });
}

export function iviewRangePanels(popup, h) {
  const range = popup.querySelector(".ivu-picker-panel-body-wrapper.ivu-date-picker-with-range");
  const panels = Array.from(range?.querySelectorAll(".ivu-picker-panel-content-left, .ivu-picker-panel-content-right") || [])
    .filter(h.visible);
  return panels.length === 2
    && panels[0].matches(".ivu-picker-panel-content-left")
    && panels[1].matches(".ivu-picker-panel-content-right")
    ? panels
    : null;
}

export async function pickIviewRange(ctx, raw, h, layer, info, deps) {
  const parts = h.helpers.rangeDateParts(raw);
  if (!parts) return { reason: "unsupported_control" };
  const want = parts.map((part) => dateTarget(part, h.helpers));
  if (want.some((part) => !part?.m || part.y < 1900 || part.y > 2100
    || new Date(part.y, part.m - 1, part.d ?? 1).getMonth() !== part.m - 1)) return { reason: "invalid_date" };
  const expected = want.map(({ y, m, d }) => `${y}-${pad2(m)}-${pad2(d || 1)}`);
  if (expected[0] > expected[1]) return { reason: "invalid_date" };
  const chosen = await deps.clickRange(ctx, want, h, layer, {
    panelsOf: iviewRangePanels,
    dateOnly: true,
    parseView: parseIviewCalendarView
  });
  if (chosen.reason) return chosen;
  const accepted = () => {
    const displayed = h.helpers.rangeDateParts(info.el.value);
    return displayed?.every((value, index) => shownDate(value, "date") === expected[index])
      && !iviewCalendarNear(info, h, deps.staleLayer);
  };
  const done = await h.waitUntil(ctx, info.el.ownerDocument.documentElement, accepted, Boolean);
  return done.reason
    ? { reason: done.reason === "verification_timeout" ? "selection_not_committed" : done.reason }
    : { accepted, dayDefaulted: want.some((date) => !date.d) };
}

export async function pickIviewDate(ctx, raw, h, info, state, deps) {
  const doc = info.el.ownerDocument;
  info.before = ctx.popupsBeforeFocus || deps.shownLayers(doc, h.visible);
  ctx.observed = { ...ctx.observed, library: "iview" };
  const started = Date.now();
  const alreadyOpen = iviewCalendarNear(info, h, deps.staleLayer);
  if (!alreadyOpen) {
    const reason = h.click(info.el, ctx);
    if (reason) return { reason };
  }
  const opened = await h.waitUntil(ctx, doc.documentElement, () => iviewCalendarNear(info, h, deps.staleLayer), Boolean);
  if (opened.reason) return { reason: opened.reason === "verification_timeout" ? "options_not_rendered" : opened.reason };
  const layer = opened.value;
  state.openMs = alreadyOpen ? 0 : Date.now() - started;
  ctx.observed.popupRole = "calendar";
  const range = layer.querySelector(".ivu-date-picker-with-range");
  // An already-open range panel may be awaiting the user's second click; never disturb it.
  if (range && info.before.has(layer)) return { reason: "ambiguous_popup" };
  ctx.popup = layer;
  info.popup = layer;
  // Date-time or confirm-button pickers are not auto-committed as plain dates.
  if (layer.querySelector(".ivu-picker-confirm, .ivu-picker-panel-body-time")) return { reason: "unsupported_control" };
  if (!range) {
    const date = h.helpers.rangeDateValue(raw, dateHint(ctx));
    if (h.helpers.rangeDateParts(date)) return { reason: "unsupported_control" };
    return await deps.pickDate(ctx, date, h, layer, info);
  }
  const outcome = await pickIviewRange(ctx, raw, h, layer, info, deps);
  // iView resets a half-selected range only on blur after the panel closes.
  if (outcome.reason && !h.stop(ctx)) await deps.leaveCalendar(ctx, info.el, info.root, layer, h);
  return outcome;
}

function isIviewDisabled(root, node, kind) {
  if (isDisabledControl(root) || isDisabledControl(node)) return true;
  if (kind === "date") {
    if (root.classList.contains("ivu-date-picker-disabled")) return true;
    const input = root.querySelector('input:not([type="hidden"])');
    return Boolean(input && (input.disabled || input.classList.contains("ivu-input-disabled")));
  }
  if (kind === "cascader") {
    if (root.classList.contains("ivu-cascader-disabled")) return true;
    const input = root.querySelector('input:not([type="hidden"])');
    return Boolean(input && (input.disabled || input.classList.contains("ivu-input-disabled")));
  }
  if (root.classList.contains("ivu-select-disabled")) return true;
  const input = iviewSelection(root)?.querySelector("input.ivu-select-input");
  return Boolean(input && input.disabled);
}

/**
 * Isolated ControlDriver for iView / View Design (`view-design`).
 */
export const iviewDriver = Object.freeze({
  id: "iview",
  kinds: Object.freeze(["custom-select", "cascader", "date"]),
  tier: EVIDENCE_TIERS.OWNED,

  detect(node) {
    if (!isElementNode(node)) return null;
    if (isForbiddenControl(node, { includeDisabled: false })) return null;
    if (safeClosest(node, IVIEW_POPUP_CONTAINER)) return null;

    const dateRoot = safeClosest(node, IVIEW_DATE_PICKER);
    if (dateRoot) {
      const hasInput = node.tagName === "INPUT" || Boolean(dateRoot.querySelector('input:not([type="hidden"])'));
      if (!hasInput) return null;
      return {
        root: dateRoot,
        kind: "date",
        evidence: "owned-structure",
        disabled: isIviewDisabled(dateRoot, node, "date"),
        multiple: false,
        pickerType: "iview"
      };
    }

    const cascaderRoot = safeClosest(node, IVIEW_CASCADER_ROOT);
    if (cascaderRoot) {
      return {
        root: cascaderRoot,
        kind: "cascader",
        evidence: "owned-structure",
        disabled: isIviewDisabled(cascaderRoot, node, "cascader"),
        multiple: false
      };
    }

    const selectRoot = safeClosest(node, IVIEW_SELECT_ROOT);
    if (selectRoot) {
      const selection = iviewSelection(selectRoot);
      if (!selection) return null;
      return {
        root: selectRoot,
        kind: "custom-select",
        evidence: "owned-structure",
        disabled: isIviewDisabled(selectRoot, node, "custom-select"),
        multiple: selectRoot.classList.contains("ivu-select-multiple")
      };
    }

    return null;
  },

  describe(detection) {
    const root = detection.root;
    const isDate = detection.kind === "date";
    return {
      library: "iview",
      root,
      kind: detection.kind,
      cascade: detection.kind === "cascader",
      multiple: detection.multiple,
      pickerType: isDate ? "iview" : ""
    };
  },

  read(detection, env = {}) {
    const root = detection.root;
    if (!root?.isConnected) return null;
    const el = root.querySelector('input.ivu-select-input, input:not([type="hidden"])') || root;
    return iviewSelectedTexts(root, el, env.shown || defaultShown);
  },

  matchesPopup(popup) {
    if (!isElementNode(popup)) return false;
    return safeMatches(popup, `${IVIEW_SELECT_DROPDOWN}, ${IVIEW_DATE_TRANSFER}`);
  },

  parseCalendarView(popup, _detection, env = {}) {
    return parseIviewCalendarView(popup, env);
  },

  async operate(detection, value, env = {}) {
    if (env.isCurrent && !env.isCurrent()) return { ok: false, reason: FAILURE_REASONS.CANCELLED };
    if (env.readOnly) return { ok: false, reason: FAILURE_REASONS.UNSUPPORTED_CONTROL };
    if (detection.disabled || isIviewDisabled(detection.root, detection.root, detection.kind)) {
      return { ok: false, reason: FAILURE_REASONS.DISABLED_CONTROL };
    }
    if (env.beforeWrite && !env.beforeWrite()) return { ok: false, reason: FAILURE_REASONS.VALUE_CHANGED };
    if (typeof env.operate === "function") return env.operate(detection, value, env);
    return { ok: false, reason: FAILURE_REASONS.UNSUPPORTED_CONTROL };
  },

  async cleanup(detection, env = {}) {
    if (env.leaveCalendar && env.ctx && env.layer && env.h) {
      await env.leaveCalendar(env.ctx, env.el || detection.root, detection.root, env.layer, env.h);
    }
  }
});

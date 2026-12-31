// Isolated Arco Design (React & Vue) ControlDriver.
//
// Architectural invariant: ONLY Arco (`arco-`) CSS prefixes live here.
// Zero foreign UI-library prefixes, zero cross-driver imports, and zero
// legacy/extension imports.

import {
  EVIDENCE_TIERS,
  FAILURE_REASONS,
  isDisabledControl,
  isElementNode,
  isForbiddenControl
} from "../core/driver.js";
import {
  parseCalendarView,
  trimText
} from "../core/calendar.js";

export const ARCO_SELECT_ROOT = ".arco-select";
export const ARCO_SELECT_VIEW = ".arco-select-view, .arco-select-view-single, .arco-select-view-multiple";
export const ARCO_CASCADER_ROOT = ".arco-cascader";
export const ARCO_ROOTS = `${ARCO_SELECT_ROOT}, ${ARCO_CASCADER_ROOT}`;
export const ARCO_DATE_PICKER_SELECTOR = ".arco-picker, .arco-picker-range";
export const ARCO_POPUP_SHELLS = ".arco-select-popup, .arco-cascader-popup, .arco-trigger-popup";
export const ARCO_POPUPS = `${ARCO_POPUP_SHELLS}, .arco-select-dropdown, .arco-cascader-panel`;
export const ARCO_DATE_POPUPS = ".arco-picker-container, .arco-picker-dropdown";
export const ARCO_OPTION_SELECTOR = ".arco-select-option";
export const ARCO_CASCADER_MENU_SELECTOR = ".arco-cascader-list";
export const ARCO_CASCADER_NODE_SELECTOR = ".arco-cascader-list-item";
export const ARCO_CASCADER_LABEL_SELECTOR = ".arco-cascader-list-item-label";
export const ARCO_DISABLED_ROOT_SELECTOR =
  ".arco-select-disabled, .arco-select-view-disabled, .arco-cascader-disabled";
export const ARCO_DISABLED_OPTION_SELECTOR =
  ".arco-select-option-disabled, .arco-cascader-list-item-disabled";
export const ARCO_DIALOG_SELECTORS =
  ".arco-modal-wrapper, .arco-modal, .arco-drawer-wrapper, .arco-drawer";
export const ARCO_CALENDAR_DISABLED_CELL = ".disabled, .arco-picker-cell-disabled";

const ARCO_POPUP_CONTAINERS = `${ARCO_POPUPS}, ${ARCO_DATE_POPUPS}`;
const ARCO_VALUE_SELECTOR = ".arco-select-view-value, .arco-select-view-tag, .arco-cascader-view-value";
const DEFAULT_COLLAPSED_TAG = /^\+\s*\d+\s*(?:\.\.\.|…)?$/;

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

export function isArcoDateDisabled(root, node) {
  if (isDisabledControl(root) || isDisabledControl(node)) return true;
  if (safeMatches(root, ".arco-picker-disabled") || Boolean(safeClosest(node, ".arco-picker-disabled"))) {
    return true;
  }
  const inputs = Array.from(root.querySelectorAll('input:not([type="hidden"])'));
  return inputs.length > 0 && inputs.every((input) => input.disabled);
}

export function isArcoSelectDisabled(root, node) {
  if (isDisabledControl(root) || isDisabledControl(node)) return true;
  if (safeMatches(root, ARCO_DISABLED_ROOT_SELECTOR) || Boolean(safeClosest(node, ARCO_DISABLED_ROOT_SELECTOR))) {
    return true;
  }
  if (root.querySelector?.(":scope > .arco-select-view-disabled, :scope > .arco-cascader-view-disabled")) {
    return true;
  }
  const inputs = Array.from(root.querySelectorAll('input:not([type="hidden"])'));
  return inputs.length > 0 && inputs.every((input) => input.disabled);
}

function isArcoControlDisabled(detection) {
  if (!detection?.root) return false;
  return detection.kind === "date"
    ? isArcoDateDisabled(detection.root, detection.root)
    : isArcoSelectDisabled(detection.root, detection.root);
}

export function arcoSelectTrigger(info) {
  if (info?.cascade) return info.el;
  return info?.root?.querySelector?.(".arco-select-view") || info?.root;
}

export function arcoCascaderActivation(node) {
  return node?.querySelector?.(ARCO_CASCADER_LABEL_SELECTOR) || node;
}

export function arcoCascaderActive(node) {
  return safeMatches(node, ".arco-cascader-list-item-active");
}

export function arcoMultiTags(root, shown = defaultShown, isCollapsedTag = null) {
  if (!root?.isConnected) return null;
  const collapsed = isCollapsedTag || ((tag) => !tag.remove && DEFAULT_COLLAPSED_TAG.test(tag.text));
  const tags = Array.from(root.querySelectorAll(".arco-select-view-tag"))
    .filter(shown)
    .map((node) => ({
      node,
      text: trimText((node.querySelector(".arco-tag-content") || node).textContent),
      remove: node.querySelector(".arco-tag-close-btn")
    }))
    .filter((tag) => tag.text);
  return tags.some(collapsed) ? null : tags;
}

export function arcoSelectedValues(root, { cascade = false, shown = defaultShown } = {}) {
  if (!root?.isConnected) return null;
  const values = Array.from(root.querySelectorAll(ARCO_VALUE_SELECTOR))
    .filter(shown)
    .map((node) => trimText(node.textContent))
    .filter(Boolean);
  if (!values.length) return [];
  return cascade ? values.join(" / ").split(/\s*(?:\/|>|→)\s*/).filter(Boolean) : values;
}

export function parseArcoCalendarView(layer, h) {
  return parseCalendarView(layer, h, {
    disabledCellSelector: ARCO_CALENDAR_DISABLED_CELL
  });
}

function pickNarrowestCandidate(candidates) {
  if (candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0];
  const narrowest = candidates.find((candidate) =>
    candidates.every((other) => other === candidate || (other.root !== candidate.root && other.root.contains(candidate.root)))
  );
  return narrowest || candidates[0];
}

/**
 * Isolated ControlDriver for Arco Design (React & Vue).
 */
export const arcoDriver = Object.freeze({
  id: "arco",
  kinds: Object.freeze(["custom-select", "cascader", "date"]),
  tier: EVIDENCE_TIERS.OWNED,

  detect(node) {
    if (!isElementNode(node)) return null;
    if (isForbiddenControl(node, { includeDisabled: false })) return null;
    if (safeClosest(node, ARCO_POPUP_CONTAINERS)) return null;

    const candidates = [];

    const dateRoot = safeClosest(node, ARCO_DATE_PICKER_SELECTOR);
    if (dateRoot) {
      candidates.push({
        root: dateRoot,
        kind: "date",
        evidence: "owned-structure",
        disabled: isArcoDateDisabled(dateRoot, node),
        multiple: false,
        pickerType: "arco"
      });
    }

    const selectRoot = safeClosest(node, ARCO_ROOTS) || safeClosest(node, ARCO_SELECT_VIEW);
    if (selectRoot) {
      const isCascader = safeMatches(selectRoot, ARCO_CASCADER_ROOT);
      const combo = safeMatches(selectRoot, '[role="combobox"]')
        ? selectRoot
        : selectRoot.querySelector('[role="combobox"]');
      const multiple = Boolean(
        !isCascader && (
          combo?.getAttribute?.("aria-multiselectable") === "true"
          || safeMatches(selectRoot, ".arco-select-multiple, .arco-select-view-multiple")
          || Boolean(selectRoot.querySelector(".arco-select-view-multiple, .arco-select-view-tag"))
        )
      );
      candidates.push({
        root: selectRoot,
        kind: isCascader ? "cascader" : "custom-select",
        evidence: "owned-structure",
        disabled: isArcoSelectDisabled(selectRoot, node),
        multiple
      });
    }

    return pickNarrowestCandidate(candidates);
  },

  describe(detection) {
    const root = detection.root;
    const isDate = detection.kind === "date";
    return {
      library: "arco",
      root,
      kind: detection.kind,
      cascade: detection.kind === "cascader",
      multiple: detection.multiple,
      pickerType: isDate ? "arco" : ""
    };
  },

  read(detection, env = {}) {
    const root = detection?.root;
    if (!root?.isConnected) return null;
    if (detection.kind === "date") {
      const inputs = Array.from(root.querySelectorAll('input:not([type="hidden"])'));
      return inputs.map((input) => trimText(input.value)).filter(Boolean);
    }
    return arcoSelectedValues(root, {
      cascade: detection.kind === "cascader",
      shown: env.shown || defaultShown
    });
  },

  matchesPopup(popup) {
    if (!isElementNode(popup)) return false;
    return safeMatches(popup, ARCO_POPUP_CONTAINERS);
  },

  parseCalendarView(popup, _detection, env = {}) {
    return parseArcoCalendarView(popup, env);
  },

  async operate(detection, value, env = {}) {
    if (env.isCurrent && !env.isCurrent()) return { ok: false, reason: FAILURE_REASONS.CANCELLED };
    if (env.readOnly) return { ok: false, reason: FAILURE_REASONS.UNSUPPORTED_CONTROL };
    if (detection.disabled || isArcoControlDisabled(detection)) {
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

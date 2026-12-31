// Isolated Layui (layui-form-select) ControlDriver.
//
// Architectural invariant: ONLY Layui (`layui-`) CSS prefixes live here.
// Zero foreign UI-library prefixes, zero cross-driver imports, and zero
// legacy/extension imports.

import {
  EVIDENCE_TIERS,
  FAILURE_REASONS,
  isDisabledControl,
  isElementNode,
  isForbiddenControl
} from "../core/driver.js";
import { safeClosest, safeMatches, trim } from "../core/dom.js";

export const LAYUI_SELECT_ROOT = ".layui-form-select";
export const LAYUI_OPTION_SELECTOR = "dd:not(.layui-select-tips)";
export const LAYUI_DISABLED_ROOT_SELECTOR = ".layui-select-disabled";
export const LAYUI_DISABLED_OPTION_SELECTOR = ".layui-disabled";
export const LAYUI_DIALOG_SELECTORS = ".layui-layer";
export const LAYUI_POPUP_SELECTOR = ".layui-form-select > dl";

export function isLayuiDisabled(root, node) {
  if (isDisabledControl(root) || isDisabledControl(node)) return true;
  if (
    safeMatches(root, `${LAYUI_DISABLED_ROOT_SELECTOR}, ${LAYUI_DISABLED_OPTION_SELECTOR}`)
    || Boolean(safeClosest(node, `${LAYUI_DISABLED_ROOT_SELECTOR}, ${LAYUI_DISABLED_OPTION_SELECTOR}`))
  ) {
    return true;
  }
  const inputs = Array.from(root.querySelectorAll('input:not([type="hidden"])'));
  return inputs.length > 0 && inputs.every((input) => input.disabled || input.classList.contains("layui-disabled"));
}

export function layuiPopup(root, visible) {
  const list = root?.querySelector?.(":scope > dl") || null;
  if (!list) return null;
  return typeof visible === "function" ? (visible(list) ? list : null) : list;
}

export function layuiOptionNodes(popup) {
  if (!popup?.querySelectorAll) return [];
  return Array.from(popup.querySelectorAll(LAYUI_OPTION_SELECTOR));
}

export function isLayuiOptionDisabled(node) {
  return Boolean(
    node?.classList?.contains("layui-disabled")
    || node?.getAttribute?.("aria-disabled") === "true"
    || node?.disabled
  );
}

export function layuiSelectedTexts(root, el, helpers = null) {
  if (!root?.isConnected) return null;
  const input =
    el?.tagName === "INPUT"
      ? el
      : root.querySelector('.layui-select-title input:not([type="hidden"]), input:not([type="hidden"])');
  const value = input ? trim(input.value) : "";
  if (!value || helpers?.isPlaceholderOption?.(value)) return [];
  return [value];
}

/**
 * Isolated ControlDriver for Layui (`layui-form-select`).
 */
export const layuiDriver = Object.freeze({
  id: "layui",
  kinds: Object.freeze(["custom-select"]),
  tier: EVIDENCE_TIERS.OWNED,

  detect(node) {
    if (!isElementNode(node)) return null;
    if (isForbiddenControl(node, { includeDisabled: false })) return null;
    if (safeClosest(node, LAYUI_POPUP_SELECTOR)) return null;

    const root = safeClosest(node, LAYUI_SELECT_ROOT);
    if (!root) return null;

    return {
      root,
      kind: "custom-select",
      evidence: "owned-structure",
      disabled: isLayuiDisabled(root, node),
      multiple: false
    };
  },

  describe(detection) {
    return {
      library: "layui",
      root: detection.root,
      kind: detection.kind,
      cascade: false,
      multiple: false
    };
  },

  read(detection, env = {}) {
    if (!detection?.root?.isConnected) return null;
    return layuiSelectedTexts(detection.root, null, env.helpers || null);
  },

  matchesPopup(popup) {
    if (!isElementNode(popup)) return false;
    return safeMatches(popup, LAYUI_POPUP_SELECTOR);
  },

  async operate(detection, value, env = {}) {
    if (env.isCurrent && !env.isCurrent()) return { ok: false, reason: FAILURE_REASONS.CANCELLED };
    if (env.readOnly) return { ok: false, reason: FAILURE_REASONS.UNSUPPORTED_CONTROL };
    if (detection.disabled || isLayuiDisabled(detection.root, detection.root)) {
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

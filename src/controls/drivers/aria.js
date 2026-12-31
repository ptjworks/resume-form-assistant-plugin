// Isolated Wired-ARIA ControlDriver (tier: "wired-aria").
//
// Architectural invariant: ZERO UI-library CSS class prefixes anywhere in this
// module (not even in comments), zero cross-driver imports, and zero
// legacy/extension imports.

import {
  EVIDENCE_TIERS,
  FAILURE_REASONS,
  isDisabledControl,
  isElementNode,
  isForbiddenControl
} from "../core/driver.js";
import {
  ARIA_POPUP_CONTENT,
  defaultShown,
  safeClosest,
  safeMatches,
  shownText,
  trim
} from "../core/dom.js";

export const ARIA_SIGNALS =
  '[role="combobox"], [aria-haspopup]:not([aria-haspopup="false"]), [aria-controls], [aria-owns], [aria-autocomplete]';
export const ARIA_WIRING =
  '[aria-haspopup]:not([aria-haspopup="false"]), [aria-controls], [aria-owns], [aria-expanded]';
export const ARIA_POPUP_ROLES = '[role="listbox"], [role="tree"]';
export const ARIA_QUERY_INPUT_SELECTOR =
  'input[aria-autocomplete="list"], input[aria-autocomplete="both"], input[role="searchbox"], input[type="search"]';

const WIRED_HASPOPUP_VALUES = new Set(["listbox", "tree", "menu", "true"]);
const NATIVE_REFUSED_TAGS = new Set(["SELECT", "TEXTAREA", "A"]);
const NATIVE_REFUSED_INPUT_TYPES = new Set(["radio", "checkbox"]);

function hasNonEmptyAttr(node, name) {
  return Boolean(trim(node?.getAttribute?.(name)));
}

function hasSupportedPopupAttr(node) {
  const value = trim(node?.getAttribute?.("aria-haspopup")).toLowerCase();
  return WIRED_HASPOPUP_VALUES.has(value);
}

function hasExpandedAttr(node) {
  const value = trim(node?.getAttribute?.("aria-expanded")).toLowerCase();
  return value === "true" || value === "false";
}

function hasDirectWiring(node) {
  if (!isElementNode(node)) return false;
  return (
    hasSupportedPopupAttr(node)
    || hasNonEmptyAttr(node, "aria-controls")
    || hasNonEmptyAttr(node, "aria-owns")
    || hasExpandedAttr(node)
  );
}

function isAriaTriggerCandidate(node, target) {
  if (!isElementNode(node)) return false;
  const role = trim(node.getAttribute?.("role")).toLowerCase();
  if (role === "combobox") return true;
  if (hasSupportedPopupAttr(node)) return true;
  if (node === target) {
    const ac = trim(node.getAttribute?.("aria-autocomplete")).toLowerCase();
    if (ac === "list" || ac === "both") return true;
  }
  return false;
}

export function hasAriaSignals(root, el) {
  return Boolean(
    safeMatches(root, ARIA_SIGNALS)
    || safeMatches(el, ARIA_SIGNALS)
    || root?.querySelector?.(ARIA_SIGNALS)
  );
}

export function hasAriaWiring(root, el) {
  return Boolean(
    safeMatches(root, ARIA_WIRING)
    || safeMatches(el, ARIA_WIRING)
    || root?.querySelector?.(ARIA_WIRING)
  );
}

export function isAriaDisabled(root, combo, node) {
  if (isDisabledControl(root) || isDisabledControl(combo) || isDisabledControl(node)) return true;
  const inputs = Array.from(root.querySelectorAll('input:not([type="hidden"])'));
  return inputs.length > 0 && inputs.every((input) => input.disabled);
}

export function ariaOwnedPopup(info, visible, outerPopup = (node) => node) {
  const sources = [info.combo, info.el, info.root, ...info.root.querySelectorAll("[aria-controls], [aria-owns]")];
  const ids = new Set(
    sources.flatMap((node) =>
      `${node?.getAttribute?.("aria-controls") || ""} ${node?.getAttribute?.("aria-owns") || ""}`
        .split(/\s+/)
        .filter(Boolean)
    )
  );
  // Escape id values for attribute selectors without relying on CSS.escape.
  const escaped = (id) =>
    id.replace(/[\u0000-\u001f\u007f"\\]/g, (character) => `\\${character.codePointAt(0).toString(16)} `);
  const referenced = Array.from(ids).flatMap((id) =>
    Array.from(info.el.ownerDocument.querySelectorAll(`[id="${escaped(id)}"]`))
  );
  const layers = Array.from(new Set(referenced.map(outerPopup).filter(visible)));
  const owned = layers.filter(
    (node) => !layers.some((other) => other !== node && other.contains(node) && !other.contains(info.root))
  );
  return { hasIds: ids.size > 0, popup: owned.length === 1 ? owned[0] : null, ambiguous: owned.length > 1 };
}

export function ariaTreeOptionNodes(popup, info, level) {
  const parent = level === 0 ? popup : info.pathNodes?.[level - 1];
  if (!parent?.isConnected) return [];
  return Array.from(parent.querySelectorAll('[role="treeitem"]')).filter((node) => {
    const ancestor = node.parentElement?.closest?.('[role="treeitem"]');
    return level === 0 ? !ancestor : ancestor === parent;
  });
}

export function ariaQueryInput(info, shown = defaultShown, extraSelector = "") {
  if (info?.el?.tagName === "INPUT") return info.el;
  if (info?.library !== "aria" || !info.root) return null;
  const selector = extraSelector ? `${ARIA_QUERY_INPUT_SELECTOR}, ${extraSelector}` : ARIA_QUERY_INPUT_SELECTOR;
  const inputs = Array.from(info.root.querySelectorAll(selector)).filter(
    (input) => !input.readOnly && !input.disabled && shown(input)
  );
  return inputs.length === 1 ? inputs[0] : null;
}

export function ariaTypeAheadInput(info, initiallyOwned, queryInputFn) {
  const ariaInput = info?.library === "aria" && !info.cascade && initiallyOwned?.hasIds ? queryInputFn(info) : null;
  return ariaInput && [info.combo, ariaInput].some((node) => ["list", "both"].includes(node?.getAttribute?.("aria-autocomplete")))
    ? ariaInput
    : null;
}

export function ariaSelectedTexts(info, { shown = defaultShown, helpers = null, extraSkipSelector = "" } = {}) {
  const { root, el, combo, cascade = false } = info || {};
  if (!root?.isConnected) return null;
  const explicit = trim(combo?.getAttribute?.("aria-valuetext"));
  if (explicit) return [explicit];
  if (el?.tagName === "INPUT" && (!el.readOnly || info.requireCommitSignal)) {
    const hidden = root.querySelectorAll('input[type="hidden"]');
    if (hidden.length === 1) return hidden[0].value ? [String(hidden[0].value)] : [];
    return el.value ? null : [];
  }
  const value =
    el?.tagName === "INPUT"
      ? trim(el.value)
      : el?.getAttribute?.("role") === "combobox"
        ? shownText(el, el, { ariaSelection: true, shown, extraSkipSelector })
        : "";
  if (!value || helpers?.isPlaceholderOption?.(value)) return [];
  return cascade ? value.split(/\s*(?:\/|>|→)\s*/).filter(Boolean) : [value];
}

function findWiredCombo(node) {
  const body = node.ownerDocument?.body;
  let current = node;
  for (let depth = 0; current && current !== body && depth < 4; depth += 1, current = current.parentElement) {
    if (current.tagName === "FORM" || current.tagName === "HTML") break;
    if (isAriaTriggerCandidate(current, node)) {
      if (isForbiddenControl(current, { includeDisabled: false })) return null;
      if (NATIVE_REFUSED_TAGS.has(current.tagName) || safeClosest(current, "a[href], area[href]")) return null;
      const wired = hasDirectWiring(current) || (current !== node && hasDirectWiring(node));
      if (!wired) return null;
      return current;
    }
  }
  return null;
}

/**
 * Isolated ControlDriver for genuinely wired ARIA combobox / popup triggers.
 * Strictly requires explicit ARIA wiring (`aria-controls`, `aria-owns`,
 * `aria-expanded`, or supported `aria-haspopup`). Bare `role="combobox"`
 * without wiring returns `null`.
 */
export const ariaDriver = Object.freeze({
  id: "aria",
  kinds: Object.freeze(["custom-select", "cascader"]),
  tier: EVIDENCE_TIERS.WIRED_ARIA,

  detect(node, env = {}) {
    if (!isElementNode(node)) return null;
    if (isForbiddenControl(node, { includeDisabled: false })) return null;
    if (NATIVE_REFUSED_TAGS.has(node.tagName) || safeClosest(node, "a[href], area[href]")) return null;
    if (node.tagName === "INPUT") {
      const type = String(node.getAttribute?.("type") ?? node.type ?? "text").trim().toLowerCase();
      if (NATIVE_REFUSED_INPUT_TYPES.has(type)) return null;
    }
    if (safeClosest(node, ARIA_POPUP_CONTENT)) return null;

    const combo = findWiredCombo(node);
    if (!combo) return null;

    const root = isElementNode(env?.root) && env.root.contains(combo) ? env.root : combo;
    const hasPopup = trim(combo.getAttribute?.("aria-haspopup") || node.getAttribute?.("aria-haspopup")).toLowerCase();
    const isCascader = hasPopup === "tree";
    const multiple = Boolean(
      !isCascader
      && (combo.getAttribute?.("aria-multiselectable") === "true"
        || root.getAttribute?.("aria-multiselectable") === "true")
    );

    return {
      root,
      kind: isCascader ? "cascader" : "custom-select",
      evidence: "wired-aria",
      disabled: isAriaDisabled(root, combo, node),
      multiple
    };
  },

  describe(detection) {
    return {
      library: "aria",
      root: detection.root,
      kind: detection.kind,
      cascade: detection.kind === "cascader",
      multiple: detection.multiple
    };
  },

  read(detection, env = {}) {
    const root = detection?.root;
    if (!root?.isConnected) return null;
    const combo = safeMatches(root, '[role="combobox"]') ? root : root.querySelector('[role="combobox"]') || root;
    const el = root.querySelector('input:not([type="hidden"])') || combo;
    return ariaSelectedTexts(
      { root, el, combo, cascade: detection.kind === "cascader", multiple: detection.multiple },
      { shown: env.shown || defaultShown, helpers: env.helpers || null }
    );
  },

  matchesPopup(popup) {
    if (!isElementNode(popup)) return false;
    return safeMatches(popup, ARIA_POPUP_ROLES);
  },

  async operate(detection, value, env = {}) {
    if (env.isCurrent && !env.isCurrent()) return { ok: false, reason: FAILURE_REASONS.CANCELLED };
    if (env.readOnly) return { ok: false, reason: FAILURE_REASONS.UNSUPPORTED_CONTROL };
    if (detection.disabled || isAriaDisabled(detection.root, detection.root, detection.root)) {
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

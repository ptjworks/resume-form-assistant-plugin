// Core ControlDriver contract, evidence tiers, canonical failure reasons,
// and deterministic forbidden/disabled control guards.
//
// Architectural invariant: this module is strictly library-agnostic and must
// never reference any specific UI framework's CSS class prefixes.

/**
 * Evidence tiers ordered from highest to lowest authority.
 * Higher tiers strictly supersede lower tiers during registry detection.
 * @readonly
 * @enum {string}
 */
export const EVIDENCE_TIERS = Object.freeze({
  OWNED: "owned-structure",
  WIRED_ARIA: "wired-aria",
  GENERIC: "generic"
});

/**
 * Deterministic evaluation order for evidence tiers.
 * @type {readonly string[]}
 */
export const EVIDENCE_TIER_ORDER = Object.freeze([
  EVIDENCE_TIERS.OWNED,
  EVIDENCE_TIERS.WIRED_ARIA,
  EVIDENCE_TIERS.GENERIC
]);

const VALID_TIERS = new Set(EVIDENCE_TIER_ORDER);

/**
 * Canonical control kinds shared across drivers and adapters.
 * @type {readonly string[]}
 */
export const CONTROL_KINDS = Object.freeze([
  "text",
  "textarea",
  "native-select",
  "radio",
  "checkbox",
  "date",
  "custom-select",
  "cascader",
  "contenteditable"
]);

const VALID_KINDS = new Set(CONTROL_KINDS);

/**
 * Canonical failure reasons returned by drivers and the registry.
 * @readonly
 * @enum {string}
 */
export const FAILURE_REASONS = Object.freeze({
  AMBIGUOUS_CONTROL: "ambiguous_control",
  UNSUPPORTED_CONTROL: "unsupported_control",
  DISABLED_CONTROL: "disabled_control",
  NO_OPTION_MATCH: "no_option_match",
  OPTIONS_NOT_RENDERED: "options_not_rendered",
  SELECTION_NOT_COMMITTED: "selection_not_committed",
  VALUE_REVERTED: "value_reverted",
  VALUE_NOT_COMMITTED: "value_not_committed",
  VALUE_CHANGED: "value_changed",
  ELEMENT_DISCONNECTED: "element_disconnected",
  CANCELLED: "cancelled",
  POPUP_NOT_OPENED: "popup_not_opened",
  TIMEOUT: "timeout"
});

/**
 * Optional method names recognized on a ControlDriver.
 * @type {readonly string[]}
 */
export const OPTIONAL_DRIVER_METHODS = Object.freeze([
  "describe",
  "read",
  "operate",
  "cleanup",
  "matchesPopup",
  "parseCalendarView"
]);

const DRIVER_ID_PATTERN = /^[a-z0-9][a-z0-9._-]*$/i;
const ALWAYS_FORBIDDEN_INPUT_TYPES = new Set([
  "password",
  "file",
  "hidden",
  "submit",
  "reset",
  "image"
]);
const POPUP_HASPOPUP_VALUES = new Set([
  "true",
  "listbox",
  "tree",
  "grid",
  "dialog",
  "menu"
]);

/**
 * @typedef {object} ControlDetection
 * @property {Element} root - Canonical owning root element for the control.
 * @property {string} kind - Canonical control kind (e.g., "custom-select", "date", "cascader").
 * @property {string | readonly string[]} evidence - Non-empty structural or ARIA evidence summary.
 * @property {boolean} disabled - Whether the detected control is disabled.
 * @property {boolean} multiple - Whether the detected control accepts multiple values.
 */

/**
 * @typedef {object} ControlDriver
 * @property {string} id - Unique driver identifier.
 * @property {readonly string[]} kinds - Non-empty list of control kinds this driver handles.
 * @property {"owned-structure" | "wired-aria" | "generic"} tier - Evidence tier.
 * @property {(node: Element, env?: Record<string, any>) => ControlDetection | null} detect
 * @property {(detection: ControlDetection, env?: Record<string, any>) => any} [describe]
 * @property {(detection: ControlDetection, env?: Record<string, any>) => any} [read]
 * @property {(detection: ControlDetection, value: any, env?: Record<string, any>) => Promise<any> | any} [operate]
 * @property {(detection: ControlDetection, env?: Record<string, any>) => Promise<void> | void} [cleanup]
 * @property {(popup: Element, detection: ControlDetection, env?: Record<string, any>) => boolean} [matchesPopup]
 * @property {(popup: Element, detection: ControlDetection, env?: Record<string, any>) => any} [parseCalendarView]
 */

/**
 * Cross-realm safe check for a DOM Element node (nodeType === 1).
 * @param {any} node
 * @returns {node is Element}
 */
export function isElementNode(node) {
  return Boolean(
    node &&
    typeof node === "object" &&
    node.nodeType === 1 &&
    typeof node.tagName === "string"
  );
}

function safeMatches(node, selector) {
  if (typeof node.matches !== "function") return false;
  try {
    return Boolean(node.matches(selector));
  } catch {
    return false;
  }
}

function hasExplicitPopupTrigger(node) {
  const role = String(node.getAttribute?.("role") || "").trim().toLowerCase();
  if (role === "combobox") return true;
  const hasPopup = String(node.getAttribute?.("aria-haspopup") || "").trim().toLowerCase();
  return POPUP_HASPOPUP_VALUES.has(hasPopup);
}

function isDisabledFieldset(node) {
  if (!isElementNode(node) || node.tagName.toUpperCase() !== "FIELDSET") return false;
  return Boolean(
    node.disabled ||
    (typeof node.hasAttribute === "function" && node.hasAttribute("disabled")) ||
    safeMatches(node, "fieldset[disabled]")
  );
}

function getFirstDirectLegend(fieldset) {
  const children = fieldset.children;
  if (!children || typeof children.length !== "number") return null;
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    if (isElementNode(child) && child.tagName.toUpperCase() === "LEGEND") {
      return child;
    }
  }
  return null;
}

/**
 * Returns true if an Element is disabled via native disabled state,
 * `:disabled` matching, an ancestor `<fieldset disabled>` (excluding
 * descendants inside that fieldset's first direct `<legend>` child per the
 * HTML spec, which also covers custom-control `<div>` wrappers not matched
 * by CSS `:disabled`), or case-insensitive `aria-disabled="true"` on the
 * element or any ancestor.
 * @param {any} node
 * @returns {boolean}
 */
export function isDisabledControl(node) {
  if (!isElementNode(node)) return false;
  if (Boolean(node.disabled)) return true;
  if (typeof node.hasAttribute === "function" && node.hasAttribute("disabled")) return true;
  if (safeMatches(node, ":disabled")) return true;
  for (let cur = node; isElementNode(cur); cur = cur.parentElement) {
    if (String(cur.getAttribute?.("aria-disabled") || "").trim().toLowerCase() === "true") {
      return true;
    }
    if (cur !== node && isDisabledFieldset(cur)) {
      const firstLegend = getFirstDirectLegend(cur);
      const inFirstLegend = Boolean(
        firstLegend &&
        (firstLegend === node || (typeof firstLegend.contains === "function" && firstLegend.contains(node)))
      );
      if (!inFirstLegend) return true;
    }
  }
  return false;
}

/**
 * Deterministic refusal predicate for controls that must never be treated as
 * fillable form targets:
 * - password, file, hidden, submit, reset, and image inputs (always refused);
 * - button inputs (`<input type="button">`) and `<button>` elements unless
 *   effective button type is explicitly `"button"` AND wired as a combobox or
 *   popup trigger (`role="combobox"` or supported `aria-haspopup`);
 * - disabled controls (when `options.includeDisabled !== false`).
 *
 * @param {any} node
 * @param {{ includeDisabled?: boolean }} [options]
 * @returns {boolean}
 */
export function isForbiddenControl(node, { includeDisabled = true } = {}) {
  if (!isElementNode(node)) return true;

  const tag = node.tagName.toUpperCase();
  if (tag === "INPUT") {
    const rawType = node.getAttribute?.("type") ?? node.type ?? "text";
    const type = String(rawType).trim().toLowerCase();
    if (ALWAYS_FORBIDDEN_INPUT_TYPES.has(type)) return true;
    if (type === "button" && !hasExplicitPopupTrigger(node)) return true;
  } else if (tag === "BUTTON") {
    const rawAttr = node.getAttribute?.("type");
    const attrType = rawAttr == null ? "" : String(rawAttr).trim().toLowerCase();
    const propType = typeof node.type === "string" ? node.type.trim().toLowerCase() : "";
    const effectiveType =
      propType ||
      (attrType === "button" || attrType === "submit" || attrType === "reset" ? attrType : "submit");
    if (effectiveType !== "button") return true;
    if (!hasExplicitPopupTrigger(node)) return true;
  }

  if (includeDisabled && isDisabledControl(node)) return true;
  return false;
}

/**
 * Validate a ControlDriver definition and throw a descriptive TypeError if
 * any required metadata/method is missing or invalid, or any optional method
 * has a non-function value.
 * @param {any} driver
 * @returns {ControlDriver}
 */
export function validateDriver(driver) {
  if (!driver || typeof driver !== "object" || Array.isArray(driver)) {
    throw new TypeError("ControlDriver must be a non-null plain object");
  }

  if (typeof driver.id !== "string" || !DRIVER_ID_PATTERN.test(driver.id)) {
    throw new TypeError(
      `ControlDriver "id" must be a non-empty identifier matching ${DRIVER_ID_PATTERN}; got ${JSON.stringify(driver.id)}`
    );
  }

  if (!Array.isArray(driver.kinds) || driver.kinds.length === 0) {
    throw new TypeError(`ControlDriver "${driver.id}" must declare a non-empty "kinds" array`);
  }

  const seenKinds = new Set();
  for (const kind of driver.kinds) {
    if (typeof kind !== "string" || !VALID_KINDS.has(kind)) {
      throw new TypeError(
        `ControlDriver "${driver.id}" contains an invalid kind entry ${JSON.stringify(kind)}; expected one of: ${CONTROL_KINDS.join(", ")}`
      );
    }
    if (seenKinds.has(kind)) {
      throw new TypeError(`ControlDriver "${driver.id}" declares duplicate kind "${kind}"`);
    }
    seenKinds.add(kind);
  }

  if (typeof driver.tier !== "string" || !VALID_TIERS.has(driver.tier)) {
    throw new TypeError(
      `ControlDriver "${driver.id}" has invalid tier ${JSON.stringify(driver.tier)}; expected one of: ${EVIDENCE_TIER_ORDER.join(", ")}`
    );
  }

  if (typeof driver.detect !== "function") {
    throw new TypeError(`ControlDriver "${driver.id}" must implement a detect(node, env) function`);
  }

  for (const method of OPTIONAL_DRIVER_METHODS) {
    if (driver[method] !== undefined && typeof driver[method] !== "function") {
      throw new TypeError(
        `ControlDriver "${driver.id}" optional member "${method}" must be a function when provided`
      );
    }
  }

  return driver;
}

/**
 * Validate a non-null detection object returned by `driver.detect(node, env)`.
 * Required contract fields: `{ root, kind, evidence, disabled, multiple }`.
 * @param {any} detection
 * @param {ControlDriver} [driver]
 * @returns {ControlDetection}
 */
export function validateDetection(detection, driver) {
  const prefix = driver?.id ? `ControlDriver "${driver.id}" detection` : "Control detection";
  if (!detection || typeof detection !== "object" || Array.isArray(detection)) {
    throw new TypeError(`${prefix} must be a non-null object or null`);
  }
  if (!isElementNode(detection.root)) {
    throw new TypeError(`${prefix} must provide a DOM Element "root"`);
  }
  if (typeof detection.kind !== "string" || detection.kind.trim().length === 0) {
    throw new TypeError(`${prefix} must provide a non-empty string "kind"`);
  }
  if (driver && Array.isArray(driver.kinds) && !driver.kinds.includes(detection.kind)) {
    throw new TypeError(
      `${prefix} returned undeclared kind "${detection.kind}" (declared: ${driver.kinds.join(", ")})`
    );
  }

  const validEvidence =
    (typeof detection.evidence === "string" && detection.evidence.trim().length > 0) ||
    (Array.isArray(detection.evidence) &&
      detection.evidence.length > 0 &&
      detection.evidence.every((item) => typeof item === "string" && item.trim().length > 0));
  if (!validEvidence) {
    throw new TypeError(
      `${prefix} must provide non-empty string or string[] "evidence"`
    );
  }

  if (typeof detection.disabled !== "boolean") {
    throw new TypeError(`${prefix} must provide boolean "disabled"`);
  }
  if (typeof detection.multiple !== "boolean") {
    throw new TypeError(`${prefix} must provide boolean "multiple"`);
  }

  return detection;
}

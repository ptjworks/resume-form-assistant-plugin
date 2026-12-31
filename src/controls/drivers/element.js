// Isolated Element UI (Vue 2) / Element Plus (Vue 3) ControlDriver.
//
// Architectural invariant: ONLY Element (`el-`) CSS prefixes live here.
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

export const ELEMENT_SELECT_ROOT = ".el-select, .el-select-v2";
export const ELEMENT_SELECT_WRAPPER = ".el-select__wrapper";
export const ELEMENT_CASCADER_ROOT = ".el-cascader";
export const ELEMENT_ROOTS = `${ELEMENT_SELECT_ROOT}, ${ELEMENT_CASCADER_ROOT}`;
export const ELEMENT_DATE_PICKER_SELECTOR = ".el-date-editor";
export const ELEMENT_POPUP_SHELLS = ".el-select__popper, .el-select-dropdown, .el-cascader__dropdown";
export const ELEMENT_DATE_PANEL = ".el-picker-panel";
export const ELEMENT_FLOATING_LAYERS = `.el-popper, ${ELEMENT_DATE_PANEL}, .el-autocomplete-suggestion`;
export const ELEMENT_OPTION_SELECTOR = ".el-select-dropdown__item";
export const ELEMENT_CASCADER_MENU_SELECTOR = ".el-cascader-menu";
export const ELEMENT_CASCADER_NODE_SELECTOR = ".el-cascader-node";
export const ELEMENT_CASCADER_LABEL_SELECTOR = ".el-cascader-node__label";
export const ELEMENT_VIRTUAL_LIST_SELECTOR = ".el-vl__wrapper";
export const ELEMENT_DIALOG_SELECTORS =
  ".el-dialog__wrapper, .el-dialog, .el-overlay, .el-drawer__wrapper, .el-drawer, .el-message-box__wrapper";
export const ELEMENT_MODAL_SELECTORS = ".el-dialog__wrapper, .el-overlay-dialog, .el-message-box__wrapper";
export const ELEMENT_DIALOG_CLOSE_SELECTOR = ".el-dialog__headerbtn";
export const ELEMENT_AUTOCOMPLETE_ROOT = ".el-autocomplete";
export const ELEMENT_STRICT_RADIO_SELECTOR =
  '.el-cascader-node.is-selectable > .el-radio input.el-radio__original[type="radio"]';
export const ELEMENT_CALENDAR_DISABLED_CELL = ".disabled, .is-disabled";

const ELEMENT_POPUP_CONTAINERS = `${ELEMENT_POPUP_SHELLS}, ${ELEMENT_DATE_PANEL}, .el-popper, .el-autocomplete-suggestion`;
const ELEMENT_DISABLED_SELECT_ANCESTOR =
  ".el-select--disabled, .el-select__wrapper.is-disabled, .el-cascader.is-disabled, .el-input.is-disabled";
const DEFAULT_COLLAPSED_TAG = /^\+\s*\d+\s*(?:\.\.\.|…)?$/;
const ELEMENT_LOADING_TEXT =
  /^(?:(?:正在|努力)?(?:加载|搜索|查询|获取|检索)中?(?:[，,、\s]*请稍[候后])?|(?:loading|searching|fetching)(?:\s+(?:data|options|results))?)\s*(?:\.{0,3}|…)?$/i;
const ELEMENT_EMPTY_TEXT =
  /^(?:无匹配数据|无数据|暂无数据|没有数据|暂无搜索结果|暂无匹配(?:数据|结果)?|no\s+matching\s+data|no\s+data|no\s+results?)$/i;
const ELEMENT_EMPTY_SELECTOR = ".el-select-dropdown__empty";
const ELEMENT_LOADING_SELECTOR = ".is-loading, .el-icon-loading, .el-select-dropdown__loading";
const ELEMENT_LIST_SELECTOR = ".el-select-dropdown__list";
const ELEMENT_CUSTOM_ITEM_SELECTOR = ':scope > li, :scope > [class*="item" i]';
const ELEMENT_SKIP_CUSTOM_ITEM =
  '.el-select-dropdown__empty, .el-select-group__title, .el-select-group__wrap, .is-disabled, [aria-disabled="true"], '
  + '[role="heading" i], [role="presentation" i], [role="none" i], [role="separator" i], [role="group" i], '
  + '[role="status" i], [role="alert" i], [role="progressbar" i]';
const ELEMENT_STRUCTURAL_CLASS = /(?:^|[-_])(?:header|footer|title|heading|divider|separator|empty|loading)(?:$|[-_])/i;

// Element UI (Vue 2) filterable selects clear the input value while open and move
// the committed label into the input placeholder. Remember the closed placeholder
// per input so open-state reading can distinguish committed labels from hints.
const closedPlaceholder = new WeakMap();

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

export function isElementDateEditor(node) {
  return Boolean(safeClosest(node, ELEMENT_DATE_PICKER_SELECTOR));
}

export function isElementDateDisabled(root, node) {
  if (isDisabledControl(root) || isDisabledControl(node)) return true;
  if (safeMatches(root, ".is-disabled") || Boolean(safeClosest(node, ".el-date-editor.is-disabled, .el-input.is-disabled, .el-range-editor.is-disabled"))) {
    return true;
  }
  if (root.querySelector?.(":scope > .el-input.is-disabled")) return true;
  const inputs = Array.from(root.querySelectorAll('input:not([type="hidden"])'));
  return inputs.length > 0 && inputs.every((input) => input.disabled);
}

export function isElementSelectDisabled(root, node) {
  if (isDisabledControl(root) || isDisabledControl(node)) return true;
  if (safeMatches(root, `${ELEMENT_DISABLED_SELECT_ANCESTOR}, .is-disabled`) || Boolean(safeClosest(node, ELEMENT_DISABLED_SELECT_ANCESTOR))) {
    return true;
  }
  if (root.querySelector?.(":scope > .el-select__wrapper.is-disabled, :scope > .el-input.is-disabled")) {
    return true;
  }
  const inputs = Array.from(root.querySelectorAll('input:not([type="hidden"])'));
  return inputs.length > 0 && inputs.every((input) => input.disabled);
}

function isElementControlDisabled(detection) {
  if (!detection?.root) return false;
  return detection.kind === "date"
    ? isElementDateDisabled(detection.root, detection.root)
    : isElementSelectDisabled(detection.root, detection.root);
}

export function elementMultiTags(root, isCollapsedTag = null) {
  if (!root?.isConnected) return null;
  const collapsed = isCollapsedTag || ((tag) => !tag.remove && DEFAULT_COLLAPSED_TAG.test(tag.text));
  // Inspect only the select's own tag host (Element UI 2 `.el-select__tags`
  // or Element Plus `.el-select__selection`).
  const tags = Array.from(
    root.querySelectorAll(".el-select__tags .el-tag, .el-select__selection .el-tag"),
    (node) => ({
      node,
      text: trimText((node.querySelector(".el-select__tags-text") || node).textContent),
      remove: node.querySelector(".el-tag__close")
    })
  ).filter((tag) => tag.text);
  return tags.some(collapsed) ? null : tags;
}

export function elementCascadeChecked(info) {
  // Element Plus may re-render menu columns when updating form state; match the
  // single identically-labelled node in the original column if the prior node detached.
  if (!info.lastChoice?.isConnected) {
    if (!info.popup?.isConnected || !info.lastChoiceLabel) return false;
    const column = info.popup.querySelectorAll(ELEMENT_CASCADER_MENU_SELECTOR)[info.lastChoiceLevel];
    if (!column) return false;
    const matches = Array.from(column.querySelectorAll(ELEMENT_CASCADER_NODE_SELECTOR)).filter(
      (node) => trimText((node.querySelector(`:scope > ${ELEMENT_CASCADER_LABEL_SELECTOR}`) || node).textContent) === info.lastChoiceLabel
    );
    if (matches.length !== 1) return false;
    info.lastChoice = matches[0];
  }
  const leaf = info.lastChoice;
  if (leaf.getAttribute("aria-checked") === "true" || leaf.classList.contains("is-checked")
    || leaf.querySelector('input[type="radio"]:checked, .el-radio.is-checked')) {
    return true;
  }
  // Selected leaves show a check prefix: Element UI 2 uses `.el-icon-check`,
  // Element Plus uses an SVG icon. Loading spinners and empty placeholders do not count.
  if (!leaf.classList.contains("is-active")) return false;
  const prefix = leaf.querySelector(":scope > .el-cascader-node__prefix");
  if (!prefix || prefix.classList.contains("is-loading") || prefix.querySelector(".is-loading")) return false;
  return prefix.classList.contains("el-icon-check") || prefix.matches("svg") || Boolean(prefix.querySelector("svg"));
}

export function elementSelectedValues(info, { shown = defaultShown, ownedPopup = null, collapsedTag = null, shownText = null, helpers = null } = {}) {
  const { root, el, cascade = false, multiple = false } = info || {};
  if (!root?.isConnected) return null;
  if (multiple && !cascade) {
    const tags = elementMultiTags(root, collapsedTag);
    return tags ? tags.map((tag) => tag.text) : null;
  }
  if (!cascade && el?.tagName === "INPUT" && !root.querySelector(ELEMENT_SELECT_WRAPPER)) {
    if (el.readOnly) closedPlaceholder.set(el, el.placeholder);
    else if (!el.value && closedPlaceholder.has(el) && trimText(el.placeholder) && el.placeholder !== closedPlaceholder.get(el)) {
      return [trimText(el.placeholder)];
    }
  }
  if (cascade && (info.requireCascadeSignal || !el?.readOnly) && !elementCascadeChecked(info)) {
    return [];
  }
  const values = Array.from(
    root.querySelectorAll(".el-select__selected-item:not(.el-select__input-wrapper):not(.is-transparent), .el-select__tags-text")
  ).filter(shown).map((node) => trimText(node.textContent)).filter(Boolean);
  // Element Plus adds `.is-transparent` to the committed label while expanded.
  // Confirm against the single selected option in the owned dropdown.
  if (!cascade && !values.length && info.combo?.getAttribute?.("aria-expanded") === "true") {
    const label = root.querySelector(".el-select__selected-item.el-select__placeholder.is-transparent");
    const text = label && shown(label) && trimText(label.textContent);
    const selected = text && typeof ownedPopup === "function"
      ? ownedPopup(info, shown)?.popup?.querySelectorAll('.el-select-dropdown__item.is-selected[aria-selected="true"]')
      : null;
    if (selected?.length === 1 && trimText(selected[0].textContent) === text) values.push(text);
  }
  if (values.length) {
    return cascade ? values.join(" / ").split(/\s*(?:\/|>|→)\s*/).filter(Boolean) : values;
  }
  // Element Plus (wrapper markup) stores committed selection in `.el-select__selected-item`,
  // not in the input value. Element UI 2 and cascaders store committed labels in the input.
  if (!cascade && root.querySelector(ELEMENT_SELECT_WRAPPER)) return [];
  const value = el?.tagName === "INPUT"
    ? trimText(el.value)
    : el?.getAttribute?.("role") === "combobox" && typeof shownText === "function"
      ? shownText(el, el, true)
      : "";
  if (!value || helpers?.isPlaceholderOption?.(value)) return [];
  return cascade ? value.split(/\s*(?:\/|>|→)\s*/).filter(Boolean) : [value];
}

export function elementSelectTrigger(info) {
  if (info?.cascade) return info.el;
  return info?.root?.querySelector?.(`${ELEMENT_SELECT_WRAPPER}, .el-input`) || info?.root;
}

export function hasOpenElementPopup(ctx, info, h, { popups, staleLayer } = {}) {
  if (info?.library !== "element" || !ctx?.popupsBeforeFocus || typeof popups !== "function") return false;
  const added = popups(info.el.ownerDocument, h.visible).filter(
    (node) => !ctx.popupsBeforeFocus.has(node) && (!staleLayer || !staleLayer(node, info))
  );
  return added.length === 1 && safeMatches(added[0], ELEMENT_POPUP_SHELLS);
}

/**
 * Element Plus 2.3/2.4 `.el-select` only expands on click after receiving
 * mouseenter/mouseover on the root/trigger. Returns:
 * - `""` if hovering already opened the popup (caller must NOT click)
 * - non-empty failure reason if cancelled/stopped
 * - `null` when the caller should proceed to click `trigger`.
 */
export function hoverElementTrigger(ctx, info, trigger, h, isAlreadyOpen) {
  if (info?.library !== "element" || info.cascade) return null;
  const MouseEventCtor = info.el?.ownerDocument?.defaultView?.MouseEvent;
  if (typeof MouseEventCtor !== "function") return null;
  for (const node of new Set([info.root, trigger])) {
    for (const type of ["mouseenter", "mouseover"]) {
      const reason = h.stop(ctx, true);
      if (reason) return reason;
      node.dispatchEvent(new MouseEventCtor(type, { bubbles: type === "mouseover" }));
    }
  }
  if (typeof isAlreadyOpen === "function" && isAlreadyOpen()) return "";
  return null;
}

export function isElementMultiplePopup(popup) {
  return Boolean(
    popup && (
      safeMatches(popup, ".el-select-dropdown.is-multiple")
      || popup.querySelector?.(".el-select-dropdown.is-multiple")
    )
  );
}

export function elementIsSearchable(info, searchInput) {
  return Boolean(
    info?.library === "element" && searchInput && (
      info.root?.contains?.(searchInput)
      || Boolean(info.root?.querySelector?.(".el-select__wrapper.is-filterable"))
    )
  );
}

function hasStructuralClass(node) {
  return String(node.getAttribute?.("class") || "")
    .split(/\s+/)
    .some((token) => ELEMENT_STRUCTURAL_CLASS.test(token));
}

function elementCustomListItems(popup, visible) {
  const lists = safeMatches(popup, ELEMENT_LIST_SELECTOR)
    ? (visible(popup) ? [popup] : [])
    : Array.from(popup.querySelectorAll(ELEMENT_LIST_SELECTOR)).filter(visible);
  const items = [];
  for (const list of lists) {
    for (const node of list.querySelectorAll(ELEMENT_CUSTOM_ITEM_SELECTOR)) {
      if (!visible(node) || safeMatches(node, ELEMENT_SKIP_CUSTOM_ITEM) || hasStructuralClass(node) || node.querySelector?.(ELEMENT_EMPTY_SELECTOR)) {
        continue;
      }
      const text = trimText(node.textContent);
      if (!text || ELEMENT_LOADING_TEXT.test(text) || ELEMENT_EMPTY_TEXT.test(text)) continue;
      items.push(node);
    }
  }
  return items;
}

export function elementSelectLoading(popup, h) {
  if (!popup?.isConnected) return false;
  const visible = typeof h?.visible === "function" ? h.visible : defaultShown;
  if (Array.from(popup.querySelectorAll(ELEMENT_LOADING_SELECTOR)).some(visible)) return true;
  return Array.from(popup.querySelectorAll(ELEMENT_EMPTY_SELECTOR)).some(
    (node) => visible(node) && ELEMENT_LOADING_TEXT.test(trimText(node.textContent))
  );
}

export function elementSelectEmpty(popup, h) {
  if (!popup?.isConnected || elementSelectLoading(popup, h)) return false;
  const visible = typeof h?.visible === "function" ? h.visible : defaultShown;
  const empties = Array.from(popup.querySelectorAll(ELEMENT_EMPTY_SELECTOR)).filter(visible);
  if (!empties.length) return false;
  const hasStandard = Array.from(popup.querySelectorAll(`${ELEMENT_OPTION_SELECTOR}, [role="option"]`)).some(
    (node) => !safeMatches(node, ELEMENT_EMPTY_SELECTOR) && visible(node)
  );
  if (hasStandard) return false;
  const texts = empties.map((node) => trimText(node.textContent)).filter(Boolean);
  return texts.some((text) => ELEMENT_EMPTY_TEXT.test(text));
}

export function elementSelectOptionNodes(popup, h) {
  if (!popup?.isConnected) return [];
  const visible = typeof h?.visible === "function" ? h.visible : defaultShown;
  const standard = Array.from(popup.querySelectorAll(ELEMENT_OPTION_SELECTOR)).filter(visible);
  if (standard.length) return standard;
  const aria = Array.from(popup.querySelectorAll('[role="option"]')).filter(visible);
  if (aria.length) return aria;
  if (elementSelectEmpty(popup, h) || elementSelectLoading(popup, h)) return [];
  return elementCustomListItems(popup, visible);
}

export function elementCascaderActive(node) {
  return safeMatches(node, ".el-cascader-node.is-active");
}

export function isElementCascaderBranch(node) {
  return Boolean(
    node && (
      node.getAttribute?.("aria-haspopup") === "true"
      || Boolean(node.querySelector?.(":scope > .el-cascader-node__postfix"))
    )
  );
}

export function elementCascaderStrictRadio(node) {
  if (!node?.classList?.contains?.("is-selectable")) return null;
  return node.querySelector?.(':scope > .el-radio input.el-radio__original[type="radio"]') || null;
}

export function isElementCascaderStrictRadioInput(el) {
  return safeMatches(el, ELEMENT_STRICT_RADIO_SELECTOR);
}

export function hasElementCascaderHoverZone(activation) {
  return Boolean(
    activation?.isConnected
    && activation.parentElement?.querySelector?.(":scope > .el-cascader-menu__hover-zone")
  );
}

export function elementLibraryVersion(root) {
  if (!root || typeof root.matches !== "function") return "";
  const has = (selector) => {
    try {
      return root.matches(selector) || Boolean(root.querySelector(selector));
    } catch {
      return false;
    }
  };
  return has(".el-select__wrapper, .el-input__wrapper") ? "element-plus" : "element-ui";
}

export function parseElementCalendarView(layer, h) {
  return parseCalendarView(layer, h, {
    disabledCellSelector: ELEMENT_CALENDAR_DISABLED_CELL
  });
}

/**
 * Element UI 2 single date editors commit typed input and close their picker
 * panel on Tab; blur alone can leave uncommitted text in the input (#717).
 */
export function pressElementTabCommit(el) {
  const View = el?.ownerDocument?.defaultView;
  if (!View?.KeyboardEvent) return;
  for (const type of ["keydown", "keyup"]) {
    el.dispatchEvent(new View.KeyboardEvent(type, {
      key: "Tab", code: "Tab", keyCode: 9, which: 9, bubbles: true, cancelable: true
    }));
  }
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
 * Isolated ControlDriver for Element UI (Vue 2) & Element Plus (Vue 3).
 */
export const elementDriver = Object.freeze({
  id: "element",
  kinds: Object.freeze(["custom-select", "cascader", "date"]),
  tier: EVIDENCE_TIERS.OWNED,

  detect(node) {
    if (!isElementNode(node)) return null;
    if (isForbiddenControl(node, { includeDisabled: false })) return null;
    if (safeClosest(node, ELEMENT_POPUP_CONTAINERS)) return null;

    const candidates = [];

    const dateRoot = safeClosest(node, ELEMENT_DATE_PICKER_SELECTOR);
    if (dateRoot) {
      candidates.push({
        root: dateRoot,
        kind: "date",
        evidence: "owned-structure",
        disabled: isElementDateDisabled(dateRoot, node),
        multiple: false,
        pickerType: "element"
      });
    }

    const selectRoot = safeClosest(node, ELEMENT_ROOTS) || safeClosest(node, ELEMENT_SELECT_WRAPPER);
    if (selectRoot) {
      const isCascader = safeMatches(selectRoot, ELEMENT_CASCADER_ROOT);
      const combo = safeMatches(selectRoot, '[role="combobox"]')
        ? selectRoot
        : selectRoot.querySelector('[role="combobox"]');
      const multiple = Boolean(
        !isCascader && (
          combo?.getAttribute?.("aria-multiselectable") === "true"
          || safeMatches(selectRoot, ".el-select--multiple")
          || Boolean(selectRoot.querySelector(".el-select__tags, .el-select__selection .el-tag"))
        )
      );
      candidates.push({
        root: selectRoot,
        kind: isCascader ? "cascader" : "custom-select",
        evidence: "owned-structure",
        disabled: isElementSelectDisabled(selectRoot, node),
        multiple
      });
    }

    return pickNarrowestCandidate(candidates);
  },

  describe(detection) {
    const root = detection.root;
    const isDate = detection.kind === "date";
    return {
      library: "element",
      root,
      kind: detection.kind,
      cascade: detection.kind === "cascader",
      multiple: detection.multiple,
      pickerType: isDate ? "element" : "",
      version: isDate ? "" : elementLibraryVersion(root)
    };
  },

  read(detection, env = {}) {
    const root = detection?.root;
    if (!root?.isConnected) return null;
    if (detection.kind === "date") {
      const inputs = Array.from(root.querySelectorAll('input:not([type="hidden"])'));
      return inputs.map((input) => trimText(input.value)).filter(Boolean);
    }
    const input = root.querySelector('input:not([type="hidden"])');
    const combo = safeMatches(root, '[role="combobox"]') ? root : root.querySelector('[role="combobox"]') || input || root;
    return elementSelectedValues(
      {
        root,
        el: input || root,
        combo,
        cascade: detection.kind === "cascader",
        multiple: detection.multiple
      },
      {
        shown: env.shown || defaultShown,
        ownedPopup: env.ownedPopup || null,
        helpers: env.helpers || null
      }
    );
  },

  matchesPopup(popup) {
    if (!isElementNode(popup)) return false;
    return safeMatches(popup, `${ELEMENT_POPUP_SHELLS}, ${ELEMENT_DATE_PANEL}, .el-popper`);
  },

  parseCalendarView(popup, _detection, env = {}) {
    return parseElementCalendarView(popup, env);
  },

  async operate(detection, value, env = {}) {
    if (env.isCurrent && !env.isCurrent()) return { ok: false, reason: FAILURE_REASONS.CANCELLED };
    if (env.readOnly) return { ok: false, reason: FAILURE_REASONS.UNSUPPORTED_CONTROL };
    if (detection.disabled || isElementControlDisabled(detection)) {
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

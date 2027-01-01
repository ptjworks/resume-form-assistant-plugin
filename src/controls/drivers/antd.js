// Isolated Ant Design (v3 / v4 / v5 / v6 & custom prefix) ControlDriver.
//
// Architectural invariant: ONLY AntD (`ant-`) CSS prefixes (expanded dynamically
// via `ResumeProAntdPrefix`) live here. Zero foreign UI-library prefixes, zero
// cross-driver imports (imports `./antd-date.js` which shares library owner
// `antd`), and zero legacy/extension imports.

import {
  EVIDENCE_TIERS,
  FAILURE_REASONS,
  isDisabledControl,
  isElementNode,
  isForbiddenControl
} from "../core/driver.js";
import { defaultShown } from "../core/dom.js";
import {
  parseCalendarView,
  trimText
} from "../core/calendar.js";
import {
  ANTD_CALENDAR_CONTAINER,
  ANTD_CALENDAR_PICKER,
  ANTD_CALENDAR_RANGE_INPUT,
  ANTD_DATE_FLOATING_LAYERS,
  ANTD_DATE_POPUP_CONTAINERS,
  ANTD_DATE_PRESENT_EXTRA,
  ANTD_PERIOD_DROPDOWN,
  ANTD_PERIOD_LABEL,
  ANTD_PERIOD_PICKER,
  ANTD_PICKER_DROPDOWN,
  ANTD_PICKER_DROPDOWN_HIDDEN,
  ANTD_PICKER_RANGE_SELECTOR,
  ANTD_PICKER_SELECTOR,
  antDate,
  antDatePick,
  antRange,
  antdCss,
  antdHas,
  antdPeriodLabels,
  antdPeriodRoot,
  antdPeriodShown,
  antdRefresh,
  detectAntdDate,
  isAntdCalendarFollowsTyping,
  isAntdDateDisabled,
  isAntdDatePopup,
  isAntdPeriodRoot,
  leaveAntdPicker,
  pickAntdPeriod,
  readAntdDate,
  resolveAntdPrefixApi,
  safeClosest,
  safeMatches
} from "./antd-date.js";

export {
  ANTD_CALENDAR_CONTAINER,
  ANTD_CALENDAR_PICKER,
  ANTD_CALENDAR_RANGE_INPUT,
  ANTD_DATE_FLOATING_LAYERS,
  ANTD_DATE_POPUP_CONTAINERS,
  ANTD_DATE_PRESENT_EXTRA,
  ANTD_PERIOD_DROPDOWN,
  ANTD_PERIOD_LABEL,
  ANTD_PERIOD_PICKER,
  ANTD_PICKER_DROPDOWN,
  ANTD_PICKER_DROPDOWN_HIDDEN,
  ANTD_PICKER_RANGE_SELECTOR,
  ANTD_PICKER_SELECTOR,
  antDate,
  antDatePick,
  antRange,
  antdCss,
  antdHas,
  antdPeriodLabels,
  antdPeriodRoot,
  antdPeriodShown,
  antdRefresh,
  detectAntdDate,
  isAntdCalendarFollowsTyping,
  isAntdDateDisabled,
  isAntdDatePopup,
  isAntdPeriodRoot,
  leaveAntdPicker,
  pickAntdPeriod,
  readAntdDate,
  resolveAntdPrefixApi
};

export const ANTD_CASCADERS = ".ant-cascader, .ant-cascader-picker";
export const ANTD_SELECT_ROOT = ".ant-select, .ant-tree-select";
export const ANTD_ROOTS = `${ANTD_SELECT_ROOT}, ${ANTD_CASCADERS}`;
export const ANTD_POPUP_SHELLS = ".ant-select-dropdown, .ant-select-tree-dropdown, .ant-cascader-dropdown";
export const ANTD_POPUPS = `${ANTD_POPUP_SHELLS}, .ant-cascader-menus`;
export const ANTD_FLOATING_LAYERS = `${ANTD_DATE_FLOATING_LAYERS}, .ant-cascader-menus`;
export const ANTD_OPTION_SELECTOR = ".ant-select-item-option";
export const ANTD_OPTION_LABEL_SELECTOR = ".ant-select-item-option-content";
export const ANTD_DISABLED_ROOT_SELECTOR = ".ant-select-disabled, .ant-cascader-disabled";
export const ANTD_DISABLED_OPTION_SELECTOR =
  ".ant-select-item-option-disabled, .ant-cascader-menu-item-disabled, .ant-select-tree-checkbox-disabled";
export const ANTD_RADIO_WRAPPER_SELECTOR = "label.ant-radio-wrapper, label.ant-radio-button-wrapper";
export const ANTD_RADIO_GROUP_SELECTOR = ".ant-radio-group";
export const ANTD_RADIO_WAIT_MS = 800;
export const ANTD_DIALOG_SELECTORS = ".ant-modal-wrap, .ant-modal, .ant-drawer";
export const ANTD_MODAL_SELECTORS = ".ant-modal-wrap, .ant-modal, .ant-modal-confirm, .ant-drawer-open";
export const ANTD_MODAL_TITLE_SELECTOR = ".ant-modal-title";
export const ANTD_DIALOG_CLOSE_SELECTOR = ".ant-modal-close";
export const ANTD_TABS_TAB_SELECTOR = ".ant-tabs-tab";
export const ANTD_TABS_ACTIVE_DISABLED_SELECTOR = ".ant-tabs-tab-active, .ant-tabs-tab-disabled";
export const ANTD_SPIN_SELECTOR = ".ant-spin-spinning";
export const ANTD_EMPTY_SELECTOR = ".ant-empty";
export const ANTD_MULTIPLE_ROOT_SELECTOR = ".ant-select-multiple";
export const ANTD_MULTIPLE_OVERFLOW_SELECTOR = ".ant-select-selection-overflow, .ant-select-selection--multiple";
export const ANTD_CASCADER_MENU_SELECTOR = ".ant-cascader-menu";
export const ANTD_CASCADER_ITEM_SELECTOR = ".ant-cascader-menu-item";

const ANTD_ALL_POPUPS = `${ANTD_POPUPS}, ${ANTD_DATE_POPUP_CONTAINERS}`;
const ANTD_CALENDAR_DISABLED_CELL = ".disabled, .ant-picker-cell-disabled, .ant-calendar-disabled-cell";
const CSSINJS_TOKEN = /^css-(?:dev-only-do-not-override-|var-)?[a-z0-9]{3,}$/i;
const DEFAULT_COLLAPSED_TAG = /^\+\s*\d+\s*(?:\.\.\.|…)?$/;

// Generic shownText excludes *-title nodes and inserts spaces between highlights.
// A tree title is itself the label. Keep adjacent text together and omit hidden clamp copies.
function antdLabelText(label, shown = defaultShown, skip = "") {
  const walker = label.ownerDocument.createTreeWalker(label, 4);
  let text = "";
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (skip && safeClosest(parent, skip)) continue;
    if (shown(parent) && (shown === defaultShown || defaultShown(parent))) text += node.data;
  }
  return trimText(text);
}

function isRadioInput(node) {
  return isElementNode(node)
    && node.tagName.toUpperCase() === "INPUT"
    && String(node.type || "").toLowerCase() === "radio";
}

export function antdAutoComplete(info, env) {
  return Boolean(
    info?.library === "antd"
    && !info.cascade
    && safeMatches(info.root, antdCss(info.root, ".ant-select-auto-complete, .ant-select-combobox", env))
  );
}

export function isAntdTreePopup(popup, info, env) {
  if (!popup || info?.library !== "antd") return false;
  const selector = antdCss(popup, ".ant-select-tree-dropdown, .ant-select-tree", env);
  return safeMatches(popup, selector) || Boolean(popup.querySelector?.(selector));
}

export function antdSelectTrigger(info, env) {
  if (info?.cascade) return info.el;
  return info?.root?.querySelector?.(
    antdCss(info.root, ".ant-select-selector, .ant-select-content, .ant-select-selection", env)
  ) || info?.root;
}

export function antdIsSearchableRoot(root, env) {
  return safeMatches(root, antdCss(root, ".ant-select-show-search", env));
}

export function antdIsEmptyPopup(popup, env) {
  return safeMatches(popup, antdCss(popup, ".ant-select-dropdown--empty", env));
}

export function antdCascaderActive(node, env) {
  return safeMatches(node, antdCss(node, ".ant-cascader-menu-item-active", env));
}

export function antdMultiTags(root, isCollapsedTag = null, env, shown = defaultShown) {
  if (!root?.isConnected) return null;
  const collapsed = isCollapsedTag || ((tag) => !tag.remove && DEFAULT_COLLAPSED_TAG.test(tag.text));
  const rest = root.querySelector(antdCss(root, ".ant-select-selection-overflow-item-rest, .ant-select-content-item-rest", env));
  const css = rest?.ownerDocument?.defaultView?.getComputedStyle?.(rest);
  if (rest && !rest.hidden && css?.display !== "none" && css?.visibility !== "hidden"
    && parseFloat(css?.opacity ?? "1") !== 0 && /^\+\s*\d/.test(trimText(rest.textContent))) {
    return null;
  }
  const tagSelector = antdCss(
    root,
    ".ant-select-selection-overflow-item:not(.ant-select-selection-overflow-item-suffix):not(.ant-select-selection-overflow-item-rest) .ant-select-selection-item, "
    + ".ant-select-content-item:not(.ant-select-content-item-suffix):not(.ant-select-content-item-rest) .ant-select-selection-item, "
    + ".ant-select-selection__choice",
    env
  );
  const tags = Array.from(root.querySelectorAll(tagSelector), (node) => ({
    node,
    text: antdLabelText(node.querySelector(antdCss(node, ".ant-select-selection-item-content, .ant-select-selection__choice__content", env)) || node, shown),
    remove: node.querySelector(antdCss(node, ".ant-select-selection-item-remove, .ant-select-selection__choice__remove", env))
  })).filter((tag) => tag.text);
  return tags.some(collapsed) ? null : tags;
}

export function antdSelectedValues(root, el, { cascade = false, multiple = false, shown = defaultShown, collapsedTag = null } = {}, env) {
  if (!root?.isConnected) return null;
  if (multiple && !cascade) {
    const tags = antdMultiTags(root, collapsedTag, env, shown);
    return tags ? tags.map((tag) => tag.text) : null;
  }
  if (!cascade && safeMatches(root, antdCss(root, ".ant-select-auto-complete, .ant-select-combobox", env))) {
    const text = trimText(el?.tagName === "INPUT" ? el.value : "");
    return text ? [text] : [];
  }
  const selector = antdCss(
    root,
    `.ant-select-selection-item, .ant-select-selection-selected-value${cascade ? ", .ant-cascader-picker-label" : ""}`,
    env
  );
  const values = Array.from(root.querySelectorAll(selector))
    .filter(shown)
    .map((node) => antdLabelText(node, shown))
    .filter(Boolean);
  if (!multiple && !values.length) {
    const content = root.querySelector(antdCss(root, ":scope > .ant-select-content", env));
    const contentText = content && shown(content)
      ? antdLabelText(content, shown, antdCss(content, "input, .ant-select-placeholder", env))
      : "";
    if (contentText) values.push(contentText);
  }
  if (values.length) {
    return cascade ? values.join(" / ").split(/\s*(?:\/|>|→)\s*/).filter(Boolean) : values;
  }
  return [];
}

export function antdSelectLoading(popup, env) {
  const selector = antdCss(popup, ANTD_SPIN_SELECTOR, env);
  return popup.getAttribute("aria-busy") === "true" || safeMatches(popup, selector)
    || Array.from(popup.querySelectorAll(selector)).some(defaultShown);
}

export function antdEmptyMarker(popup, env) {
  const selector = antdCss(popup, ".ant-select-tree-empty, .ant-empty", env);
  // Disabled option placeholders can be present while the initial list is loading.
  return Array.from(popup.querySelectorAll(selector)).find((node) =>
    !safeClosest(node, '[role="option"]') && defaultShown(node)
  );
}

export function antdNotFound(popup, nodes, genericEmpty, env) {
  if (!nodes.length) {
    return !antdSelectLoading(popup, env) && Boolean(antdIsEmptyPopup(popup, env) || antdEmptyMarker(popup, env));
  }
  if (antdIsEmptyPopup(popup, env)) return true;
  const only = nodes.length === 1 ? nodes[0] : null;
  const text = trimText(only?.textContent);
  return Boolean(
    only
    && safeMatches(only, antdCss(only, '[aria-disabled="true"], .ant-select-dropdown-menu-item-disabled', env))
    && (only.querySelector(antdCss(only, ".ant-empty, .ant-spin", env)) || !text || Boolean(genericEmpty?.test?.(text)))
  );
}

export function antdTreeOptionNodes(popup, env) {
  return Array.from(popup.querySelectorAll(antdCss(popup, 'li[role="treeitem"], .ant-select-tree-treenode', env)));
}

export function antdTreeOptions(popup, nodes, h, env) {
  const visible = typeof h?.visible === "function" ? h.visible : defaultShown;
  const treeItemSel = antdCss(popup, 'li[role="treeitem"], .ant-select-tree-treenode', env);
  const ownPart = (node, sel) => Array.from(node.querySelectorAll(antdCss(node, sel, env)))
    .find((el) => safeClosest(el, treeItemSel) === node) || null;
  const hasCheckboxes = Boolean(popup.querySelector(antdCss(popup, ".ant-select-tree-checkbox", env)));
  const mapped = [];
  for (const node of nodes) {
    const title = ownPart(node, ".ant-select-tree-title");
    const wrapper = ownPart(node, ".ant-select-tree-node-content-wrapper");
    const labelEl = title || wrapper;
    if (!labelEl || !visible(labelEl)) continue;
    const text = antdLabelText(labelEl, visible);
    if (!text) continue;
    const checkbox = ownPart(node, ".ant-select-tree-checkbox");
    const switcher = ownPart(node, ".ant-select-tree-switcher");
    const childTree = ownPart(node, '.ant-select-tree-child-tree, [role="group"]');
    const isBranch = Boolean(
      childTree || (switcher
        && !antdHas(switcher, "ant-select-tree-switcher-noop", env)
        && !antdHas(node, "ant-select-tree-treenode-switcher-noop", env))
    );
    const checkboxVisible = Boolean(checkbox && visible(checkbox));
    const checkboxDisabled = Boolean(
      checkbox && (checkbox.getAttribute("aria-disabled") === "true"
        || antdHas(checkbox, "ant-select-tree-checkbox-disabled", env))
    );
    const nodeDisabled = node.getAttribute("aria-disabled") === "true"
      || antdHas(node, "ant-select-tree-treenode-disabled", env)
      || antdHas(node, "ant-select-tree-treenode-checkbox-disabled", env)
      || Boolean(wrapper && (wrapper.getAttribute("aria-disabled") === "true"
        || antdHas(wrapper, "ant-select-tree-node-content-wrapper-disabled", env)))
      || Boolean(node.disabled);
    const disabled = nodeDisabled || checkboxDisabled
      || (isBranch && ((hasCheckboxes && !checkboxVisible) || (!wrapper && !checkboxVisible)));
    const target = checkboxVisible && !checkboxDisabled ? checkbox : (wrapper || title || node);
    mapped.push({
      node,
      target,
      checkbox: checkbox || null,
      wrapper,
      text,
      value: node.getAttribute("data-value") ?? node.getAttribute("value") ?? text,
      disabled,
      leaf: !isBranch,
      tree: true
    });
  }
  const leafTexts = new Set(mapped.filter((item) => item.leaf && !item.disabled).map((item) => trimText(item.text)));
  return mapped.map((item) => (!item.leaf && !item.disabled && leafTexts.has(trimText(item.text))
    ? { ...item, disabled: true }
    : item));
}

export function antdTreeOptionMarked(option, env) {
  const node = option?.node;
  if (!node) return false;
  if (antdHas(node, "ant-select-tree-treenode-checkbox-checked", env)
    || antdHas(node, "ant-select-tree-treenode-selected", env)) return true;
  if (option.checkbox && (option.checkbox.getAttribute("aria-checked") === "true"
    || antdHas(option.checkbox, "ant-select-tree-checkbox-checked", env))) return true;
  if (option.wrapper && (option.wrapper.getAttribute("aria-selected") === "true"
    || antdHas(option.wrapper, "ant-select-tree-node-selected", env))) return true;
  return false;
}

export function antdLibraryVersion(root, env) {
  if (!root || typeof root.matches !== "function") return "";
  const has = (selector) => {
    try {
      return root.matches(selector) || Boolean(root.querySelector(selector));
    } catch {
      return false;
    }
  };
  if (has(antdCss(root, ".ant-select-content", env))) return "antd6";
  if (has(antdCss(root, ".ant-select-selector", env))) {
    const tokens = [root, ...root.querySelectorAll("[class]")]
      .slice(0, 20)
      .flatMap((node) => String(node.getAttribute("class") || "").split(/\s+/));
    return tokens.some((token) => CSSINJS_TOKEN.test(token)) ? "antd5" : "antd4";
  }
  return has(antdCss(root, ".ant-select-selection, .ant-cascader-picker-label", env))
    || safeMatches(root, antdCss(root, ".ant-cascader-picker", env))
    ? "antd3"
    : "";
}

/**
 * AntD tree-node-aware disabled check for option click targets.
 * Returns `{ treeNode, disabled }` so callers can apply tree-scoped aria-disabled
 * checks without letting a disabled ancestor outside the tree item mis-classify.
 */
export function antdClickTargetState(el, env) {
  const treeNode = safeClosest(el, antdCss(el, 'li[role="treeitem"], .ant-select-tree-treenode', env));
  let ariaDisabled = false;
  if (!treeNode) {
    ariaDisabled = Boolean(safeClosest(el, '[aria-disabled="true"]'));
  } else {
    for (let current = el; current; current = current.parentElement) {
      if (current.getAttribute?.("aria-disabled") === "true") {
        ariaDisabled = true;
        break;
      }
      if (current === treeNode) break;
    }
  }
  const disabled = ariaDisabled
    || Boolean(safeClosest(el, antdCss(el, ANTD_DISABLED_OPTION_SELECTOR, env)))
    || Boolean(treeNode && antdHas(treeNode, "ant-select-tree-treenode-disabled", env));
  return { treeNode, disabled };
}

// ---------------------------------------------------------------------------
// AntD Radio Wrapper Helpers (#786 controlled radio commit & fallback)
// ---------------------------------------------------------------------------

export function antdRadioPrefix(wrapper) {
  const classes = String(wrapper?.getAttribute?.("class") || "").split(/\s+/);
  const token = classes.find((cls) => /^[A-Za-z][\w-]*-radio(?:-button)?-wrapper$/.test(cls));
  return token ? token.slice(0, token.indexOf("-radio")) : "";
}

export function antdRadioWrapper(node, env) {
  if (!isRadioInput(node) || typeof node.closest !== "function") return null;
  const matched = safeClosest(node, antdCss(node, ANTD_RADIO_WRAPPER_SELECTOR, env));
  if (matched) return matched;
  const label = safeClosest(node, "label");
  const prefix = antdRadioPrefix(label);
  if (!label || !prefix) return null;
  const hasInputMarker = node.classList?.contains(`${prefix}-radio-input`)
    || node.classList?.contains(`${prefix}-radio-button-input`)
    || Boolean(safeClosest(node, `.${prefix}-radio, .${prefix}-radio-button`));
  return hasInputMarker ? label : null;
}

export function isAntdRadioWrapperChecked(wrapper, env) {
  if (!wrapper) return false;
  if (antdHas(wrapper, "ant-radio-wrapper-checked", env)
    || antdHas(wrapper, "ant-radio-button-wrapper-checked", env)) return true;
  return String(wrapper.getAttribute?.("class") || "").split(/\s+/)
    .some((cls) => /^[A-Za-z][\w-]*-radio(?:-button)?-wrapper-checked$/.test(cls));
}

export function isAntdRadioWrapperDisabled(wrapper, env) {
  if (!wrapper) return false;
  if (antdHas(wrapper, "ant-radio-wrapper-disabled", env)
    || antdHas(wrapper, "ant-radio-button-wrapper-disabled", env)) return true;
  return String(wrapper.getAttribute?.("class") || "").split(/\s+/)
    .some((cls) => /^[A-Za-z][\w-]*-radio(?:-button)?-wrapper-disabled$/.test(cls));
}

export function findAntdRadioFallbackTarget(wrapper, chosen, env) {
  if (!wrapper || wrapper.tagName !== "LABEL" || !wrapper.isConnected || !wrapper.contains(chosen)) return null;
  if (wrapper.control !== chosen) return null;
  const inputs = Array.from(wrapper.querySelectorAll("input"));
  if (inputs.length !== 1 || inputs[0] !== chosen) return null;
  const candidates = Array.from(wrapper.children).filter((child) =>
    child.tagName === "SPAN"
    && !child.contains(chosen)
    && !antdHas(child, "ant-radio", env)
    && !antdHas(child, "ant-radio-button", env)
    && !String(child.getAttribute?.("class") || "").split(/\s+/).some((cls) => /^[A-Za-z][\w-]*-radio(?:-button)?$/.test(cls))
    && !child.querySelector("input, select, textarea, button, a[href]")
    && trimText(child.textContent).length > 0
  );
  if (candidates.length === 1) {
    let target = candidates[0];
    while (target.children.length === 1
      && target.firstElementChild?.tagName === "SPAN"
      && !Array.from(target.childNodes).some((node) => node.nodeType === 3 && trimText(node.data))
      && trimText(target.firstElementChild.textContent).length > 0) {
      target = target.firstElementChild;
    }
    return target;
  }
  if (!wrapper.querySelector("select, textarea, button, a[href]")
    && Array.from(wrapper.childNodes).some((node) => node.nodeType === 3 && trimText(node.data).length > 0)) {
    return wrapper;
  }
  return null;
}

function isAntdSelectDisabled(root, node, env) {
  if (isDisabledControl(root) || isDisabledControl(node)) return true;
  const disabledSel = antdCss(root, ANTD_DISABLED_ROOT_SELECTOR, env);
  if (safeMatches(root, disabledSel) || Boolean(safeClosest(node, disabledSel))) return true;
  const inputs = Array.from(root.querySelectorAll('input:not([type="hidden"])'));
  return inputs.length > 0 && inputs.every((input) => input.disabled);
}

function isAntdRadioDisabled(wrapper, node, env) {
  if (isDisabledControl(wrapper) || isDisabledControl(node) || isAntdRadioWrapperDisabled(wrapper, env)) return true;
  const radio = wrapper.querySelector('input[type="radio"]');
  return Boolean(radio && radio.disabled);
}

function isAntdControlDisabled(detection, env) {
  if (!detection?.root) return false;
  if (detection.kind === "date") return isAntdDateDisabled(detection.root, detection.root, env);
  if (detection.kind === "radio") return isAntdRadioDisabled(detection.root, detection.root, env);
  return isAntdSelectDisabled(detection.root, detection.root, env);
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
 * Isolated ControlDriver for Ant Design (v3 / v4 / v5 / v6 & custom prefixes).
 */
export const antdDriver = Object.freeze({
  id: "antd",
  kinds: Object.freeze(["custom-select", "cascader", "date", "radio"]),
  tier: EVIDENCE_TIERS.OWNED,

  detect(node, env = {}) {
    if (!isElementNode(node)) return null;
    if (isForbiddenControl(node, { includeDisabled: false })) return null;
    if (safeClosest(node, antdCss(node, ANTD_ALL_POPUPS, env))) return null;

    const candidates = [];

    const dateDetection = detectAntdDate(node, env);
    if (dateDetection) candidates.push(dateDetection);

    const selectRoot = safeClosest(node, antdCss(node, ANTD_ROOTS, env));
    if (selectRoot) {
      const isCascader = safeMatches(selectRoot, antdCss(selectRoot, ANTD_CASCADERS, env));
      const combo = safeMatches(selectRoot, '[role="combobox"]')
        ? selectRoot
        : selectRoot.querySelector('[role="combobox"]');
      const multiple = Boolean(
        combo?.getAttribute?.("aria-multiselectable") === "true"
        || safeMatches(selectRoot, antdCss(selectRoot, ".ant-select-multiple, .ant-select-tags", env))
        || Boolean(selectRoot.querySelector(antdCss(selectRoot, ".ant-select-selection-overflow, .ant-select-selection--multiple", env)))
      );
      candidates.push({
        root: selectRoot,
        kind: isCascader ? "cascader" : "custom-select",
        evidence: "owned-structure",
        disabled: isAntdSelectDisabled(selectRoot, node, env),
        multiple
      });
    }

    // Strict AntD radio wrapper detection: only matches `ant-` or an active
    // `ResumeProAntdPrefix` custom prefix so foreign `*-radio-wrapper` controls
    // are never claimed.
    const radioWrapper = safeClosest(node, antdCss(node, ANTD_RADIO_WRAPPER_SELECTOR, env));
    if (radioWrapper && radioWrapper.querySelector('input[type="radio"]')) {
      candidates.push({
        root: radioWrapper,
        kind: "radio",
        evidence: "owned-structure",
        disabled: isAntdRadioDisabled(radioWrapper, node, env),
        multiple: false
      });
    }

    return pickNarrowestCandidate(candidates);
  },

  describe(detection, env = {}) {
    const root = detection.root;
    const isDate = detection.kind === "date";
    return {
      library: "antd",
      root,
      kind: detection.kind,
      cascade: detection.kind === "cascader",
      multiple: detection.multiple,
      pickerType: isDate ? (detection.pickerType || "antd") : "",
      version: isDate || detection.kind === "radio" ? "" : antdLibraryVersion(root, env)
    };
  },

  read(detection, env = {}) {
    const root = detection?.root;
    if (!root?.isConnected) return null;
    if (detection.kind === "date") return readAntdDate(detection, env);
    if (detection.kind === "radio") {
      const radio = root.querySelector('input[type="radio"]');
      const checked = Boolean(radio?.checked) || isAntdRadioWrapperChecked(root, env);
      if (!checked) return [];
      const label = trimText(root.textContent);
      return label ? [label] : radio?.value ? [String(radio.value)] : [];
    }
    const input = root.querySelector('input:not([type="hidden"])');
    return antdSelectedValues(
      root,
      input,
      {
        cascade: detection.kind === "cascader",
        multiple: detection.multiple,
        shown: env.shown || defaultShown
      },
      env
    );
  },

  matchesPopup(popup, _detection, env = {}) {
    if (!isElementNode(popup)) return false;
    if (antdHas(popup, ANTD_PICKER_DROPDOWN_HIDDEN, env) || antdHas(popup, "ant-select-dropdown-hidden", env)) {
      return false;
    }
    return isAntdDatePopup(popup, env) || safeMatches(popup, antdCss(popup, ANTD_POPUPS, env));
  },

  parseCalendarView(popup, _detection, env = {}) {
    return parseCalendarView(popup, env, {
      disabledCellSelector: antdCss(popup, ANTD_CALENDAR_DISABLED_CELL, env)
    });
  },

  async operate(detection, value, env = {}) {
    if (env.isCurrent && !env.isCurrent()) return { ok: false, reason: FAILURE_REASONS.CANCELLED };
    if (env.readOnly) return { ok: false, reason: FAILURE_REASONS.UNSUPPORTED_CONTROL };
    if (detection.disabled || isAntdControlDisabled(detection, env)) {
      return { ok: false, reason: FAILURE_REASONS.DISABLED_CONTROL };
    }
    if (env.beforeWrite && !env.beforeWrite()) return { ok: false, reason: FAILURE_REASONS.VALUE_CHANGED };
    if (typeof env.operate === "function") return env.operate(detection, value, env);
    return { ok: false, reason: FAILURE_REASONS.UNSUPPORTED_CONTROL };
  },

  async cleanup(detection, env = {}) {
    if (detection.kind === "date" && env.el) {
      leaveAntdPicker(env.el, env.h?.blur || env.blur);
      return;
    }
    if (env.leaveCalendar && env.ctx && env.layer && env.h) {
      await env.leaveCalendar(env.ctx, env.el || detection.root, detection.root, env.layer, env.h);
    }
  }
});

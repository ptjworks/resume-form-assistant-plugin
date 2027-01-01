// Isolated Feishu Universe Design (`ud__`) ControlDriver.
//
// Architectural invariant: ONLY Universe Design (`ud__`) CSS prefixes live here.
// Zero foreign UI-library prefixes, zero cross-driver imports, and zero
// legacy/extension imports.

import {
  EVIDENCE_TIERS,
  FAILURE_REASONS,
  isDisabledControl,
  isElementNode,
  isForbiddenControl
} from "../core/driver.js";
import { defaultShown, safeClosest, safeMatches, shownText, trim, visibleLabelText } from "../core/dom.js";
import {
  DISABLED_CLASS,
  clickTarget,
  disabledMark,
  splitBilingualSlashLabel
} from "../core/options.js";

export const UD_ROOT = ".ud__select";
export const UD_DROPDOWN = ".ud__select__dropdown";
const UD_LIST_ITEM = ".ud__select__list__item";
export const UD_TREE_NODE = `${UD_DROPDOWN} .ud__tree__node`;
export const UD_ITEM = `${UD_LIST_ITEM}, ${UD_TREE_NODE}`;
export const UD_DISABLED_ROOT_SELECTOR = ".ud__select-disabled";
export const UD_DISABLED_SELECTOR_CHILD = ":scope > .ud__select__selector-disabled";

const DEFAULT_COLLAPSED_TAG = /^\+\s*\d+\s*(?:\.\.\.|…)?$/;
const DEFAULT_EMPTY = /^(?:暂无数据|无匹配数据|没有数据|无数据|这里什么都没有|暂无搜索结果|加载中|搜索中|no data|no results?|loading)/i;
const DEFAULT_ACTION = /^(?:确定|确认|完成|取消|关闭|清空|清空已选|重置|全选|已选\s*\d+\s*\/\s*\d+|ok|cancel|confirm|done|clear|reset)$/i;

export function isUdSelect(info) {
  return Boolean(safeMatches(info?.root, UD_ROOT) || safeClosest(info?.el, UD_ROOT));
}

export function isUdMultiple(root) {
  return Boolean(
    safeMatches(root, UD_ROOT)
    && (safeMatches(root, ".ud__select-multiple") || Boolean(root.querySelector(".ud__select__selector-multiple")))
  );
}

export function isUdDisabled(root, node) {
  if (isDisabledControl(root) || isDisabledControl(node)) return true;
  if (
    safeMatches(root, UD_DISABLED_ROOT_SELECTOR)
    || Boolean(safeClosest(node, `${UD_DISABLED_ROOT_SELECTOR}, .ud__select__selector-disabled`))
    || Boolean(root.querySelector?.(UD_DISABLED_SELECTOR_CHILD))
  ) {
    return true;
  }
  const inputs = Array.from(root.querySelectorAll('input:not([type="hidden"])'));
  return inputs.length > 0 && inputs.every((input) => input.disabled);
}

export function isUdFreeText(info, el) {
  return Boolean(
    isUdSelect(info)
    && !info.multiple
    && !info.cascade
    && safeClosest(el, ".ud__input")
    && !info.root?.querySelector?.(".ud__select__selector")
    && (info.root?.querySelectorAll?.('input:not([type="hidden"])').length ?? 0) <= 1
  );
}

export function udMultiTags(root, shown = defaultShown, isCollapsedTag = null) {
  if (!root?.isConnected) return null;
  const collapsed = isCollapsedTag || ((tag) => !tag.remove && DEFAULT_COLLAPSED_TAG.test(tag.text));
  const holder = root.querySelector(".ud__select__selector") || root;
  const rest = holder.querySelector(".ud__overflow__rest, .ud__select__selector__rest");
  if (
    rest
    && shown(rest)
    && parseFloat(rest.ownerDocument?.defaultView?.getComputedStyle?.(rest)?.opacity ?? "1") !== 0
    && /^\+\s*\d/.test(trim(rest.textContent))
  ) {
    return null;
  }
  const found = Array.from(
    holder.querySelectorAll(".ud__tag, .ud__select__selector__tag, .ud__select__selector__selectItem")
  ).filter((node) => !safeClosest(node, UD_DROPDOWN) && shown(node));
  const outer = found.filter((node) => !found.some((other) => other !== node && other.contains(node)));
  const tags = outer
    .map((node) => {
      const remove = node.querySelector(
        '.ud__tag__close, .ud__select__selector__tag__close, .ud__tag__close-icon, [class*="close" i]'
      );
      const textEl = node.querySelector(
        ".ud__tag__content, .ud__tag__text, .ud__select__selector__tag__content, .ud__textOverflow"
      );
      const text = trim(
        textEl
          ? textEl.textContent
          : Array.from(node.childNodes)
              .filter((child) => !remove || (child !== remove && !child.contains?.(remove)))
              .map((child) => child.textContent)
              .join("")
      );
      return { node, text, remove };
    })
    .filter((tag) => tag.text);
  return tags.some(collapsed) ? null : tags;
}

function treePart(node, selector) {
  const part = node.querySelector(selector);
  return safeClosest(part, UD_TREE_NODE) === node ? part : null;
}

function treeLabel(node, h) {
  const label = treePart(node, ".ud__tree__node__label");
  const full = label && h.visible(label) ? visibleLabelText(label, h.visible) : "";
  return { label, full };
}

export function isUdOption(info, option, h) {
  if (!isUdSelect(info)) return false;
  const row = safeClosest(option.node, UD_ITEM) || option.node?.querySelector?.(UD_ITEM);
  if (!safeClosest(row, UD_DROPDOWN) || !h.visible(row)) return false;
  const text = safeMatches(row, UD_TREE_NODE) ? treeLabel(row, h).full : trim(row.textContent);
  return Boolean(text && text === option.full);
}

export function udPopup(info, h, staleLayer = () => false) {
  if (!isUdSelect(info)) return null;
  const doc = info.el.ownerDocument;
  const local = Array.from(info.root.querySelectorAll(UD_DROPDOWN)).filter(
    (node) => safeClosest(node, UD_ROOT) === info.root && h.visible(node) && !staleLayer(node, info)
  );
  if (local.length) {
    const outer = local.filter((node) => !local.some((other) => other !== node && other.contains(node)));
    return outer.length > 1
      ? { reason: "ambiguous_popup" }
      : outer.length === 1
        ? { popup: outer[0], layer: outer[0] }
        : null;
  }
  const c = info.root.getBoundingClientRect();
  const near = (node) => {
    const r = node.getBoundingClientRect();
    return r.right > c.left - 16 && r.left < c.right + 16 && r.top <= c.bottom + 60 && r.bottom >= c.top - 60;
  };
  const fresh = Array.from(doc.querySelectorAll(UD_DROPDOWN)).filter(
    (node) => !safeClosest(node, UD_ROOT) && h.visible(node) && !info.before?.has(node) && !staleLayer(node, info)
  );
  const outer = fresh.filter((node) => !fresh.some((other) => other !== node && other.contains(node)));
  if (!outer.length) return null;
  const nearby = outer.filter(near);
  const picked = nearby.length ? nearby : outer;
  return picked.length > 1
    ? { reason: "ambiguous_popup" }
    : picked.length === 1
      ? { popup: picked[0], layer: picked[0] }
      : null;
}

function udTreeOptions(rows, h, emptyPattern, actionPattern) {
  const options = [];
  // Virtual trees flatten the rows. A deeper next visible row belongs to this parent.
  const depths = rows.map((node) => node.querySelectorAll(":scope > .ud__tree__node__indent").length);
  for (const [index, node] of rows.entries()) {
    const { label, full } = treeLabel(node, h);
    if (!full || emptyPattern.test(full) || actionPattern.test(full)) continue;
    const mark = treePart(node, 'input.ud__checkbox__input, input[type="checkbox"]')
      || treePart(node, ".ud__tree__node__checkbox");
    const target = mark || label;
    const icon = treePart(node, ".ud__tree__node__expandIcon[aria-expanded]");
    const branch = node.hasAttribute("aria-expanded")
      || safeMatches(node.parentElement, '[role="treeitem"][aria-expanded]')
      || (icon && !disabledMark(icon, node) && !safeMatches(icon, ".ud__tree__node__expandIcon-leaf"))
      || depths[index + 1] > depths[index];
    options.push({
      node, mark, target, full,
      ...splitBilingualSlashLabel(full),
      value: node.getAttribute("data-value") ?? full,
      disabled: disabledMark(target, node.parentElement) || Boolean(treePart(node, ".ud__checkbox-disabled")),
      leaf: !branch,
      tree: true
    });
  }
  const leaves = new Set(options.filter((option) => option.leaf && !option.disabled).map((option) => option.full));
  return options.map((option) => !option.leaf && leaves.has(option.full) ? { ...option, disabled: true } : option);
}

export function udOptions(popup, h, { emptyPattern = DEFAULT_EMPTY, actionPattern = DEFAULT_ACTION } = {}) {
  const rows = Array.from(popup.querySelectorAll(UD_TREE_NODE)).filter(h.visible);
  if (rows.length) return udTreeOptions(rows, h, emptyPattern, actionPattern);
  const items = Array.from(popup.querySelectorAll(UD_LIST_ITEM)).filter(
    (node) => h.visible(node) && trim(node.textContent)
  );
  return items
    .map((node) => {
      const full = trim(node.textContent);
      const disabled =
        node.getAttribute("aria-disabled") === "true"
        || DISABLED_CLASS.test(String(node.getAttribute("class") || ""))
        || Boolean(node.querySelector("input[disabled]"));
      const label = node.querySelector(".ud__textOverflow") || node;
      return {
        node,
        target: clickTarget(label, (el) => Boolean(trim(el.textContent))),
        mark: null,
        ...splitBilingualSlashLabel(full),
        value: node.getAttribute("data-value") ?? full,
        full,
        disabled
      };
    })
    .filter((option) => !emptyPattern.test(option.full) && !actionPattern.test(option.full));
}

export function udSelectedValues(
  root,
  el,
  { multiple = false, shown = defaultShown, collapsedTag = null, helpers = null } = {}
) {
  if (!root?.isConnected) return null;
  if (multiple) {
    const tags = udMultiTags(root, shown, collapsedTag);
    return tags ? tags.map((tag) => tag.text) : null;
  }
  const input = el?.tagName === "INPUT" ? el : root.querySelector('input:not([type="hidden"])');
  const text = trim(input?.value) || shownText(root, input || root, { shown, extraSkipSelector: UD_DROPDOWN });
  if (!text || helpers?.isPlaceholderOption?.(text) || text === trim(input?.getAttribute?.("placeholder"))) {
    return [];
  }
  return [text];
}

/**
 * Isolated ControlDriver for Feishu Universe Design (`ud__select`).
 */
export const udDriver = Object.freeze({
  id: "ud",
  kinds: Object.freeze(["custom-select"]),
  tier: EVIDENCE_TIERS.OWNED,

  detect(node) {
    if (!isElementNode(node)) return null;
    if (isForbiddenControl(node, { includeDisabled: false })) return null;
    if (safeClosest(node, UD_DROPDOWN)) return null;

    const root = safeClosest(node, UD_ROOT);
    if (!root) return null;

    return {
      root,
      kind: "custom-select",
      evidence: "owned-structure",
      disabled: isUdDisabled(root, node),
      multiple: isUdMultiple(root)
    };
  },

  describe(detection) {
    return {
      library: "ud",
      root: detection.root,
      kind: detection.kind,
      cascade: false,
      multiple: detection.multiple
    };
  },

  read(detection, env = {}) {
    if (!detection?.root?.isConnected) return null;
    return udSelectedValues(detection.root, null, {
      multiple: detection.multiple,
      shown: env.shown || defaultShown,
      helpers: env.helpers || null
    });
  },

  matchesPopup(popup) {
    if (!isElementNode(popup)) return false;
    return safeMatches(popup, UD_DROPDOWN);
  },

  async operate(detection, value, env = {}) {
    if (env.isCurrent && !env.isCurrent()) return { ok: false, reason: FAILURE_REASONS.CANCELLED };
    if (env.readOnly) return { ok: false, reason: FAILURE_REASONS.UNSUPPORTED_CONTROL };
    if (detection.disabled || isUdDisabled(detection.root, detection.root)) {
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

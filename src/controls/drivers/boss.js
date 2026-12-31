// Isolated BOSS Campus (`ui-select`, `ui-date-editor`, `ui-cascader2`) ControlDriver.
//
// Architectural invariant: ONLY BOSS (`ui-select`, `ui-date-editor`, `ui-cascader2`,
// `ui-picker-panel`) CSS prefixes live here. Zero foreign UI-library prefixes,
// zero cross-driver imports, and zero legacy/extension imports.

import {
  EVIDENCE_TIERS,
  FAILURE_REASONS,
  isDisabledControl,
  isElementNode,
  isForbiddenControl
} from "../core/driver.js";
import { parseCalendarView } from "../core/calendar.js";
import { defaultShown, safeClosest, safeMatches, trim } from "../core/dom.js";
import { sameOption } from "../core/options.js";

export const BOSS_SELECT_ROOT = ".ui-select";
export const BOSS_SELECT_STRUCTURED = ".ui-select:has(> .ui-select-selection)";
export const BOSS_CASCADER_ROOT = ".ui-cascader2";
export const BOSS_CASCADER_SCOPED_ROOT = "form.ui-form .form-item .ui-cascader2";
export const BOSS_DATE_PICKER_SELECTOR = ".ui-date-editor-date, .ui-date-editor-month";
export const BOSS_POPUP = ".ui-select-dropdown";
export const BOSS_POPUP_TRANSFER = '.ui-select-dropdown-transfer[data-transfer="true"]';
export const BOSS_CALENDAR = ".ui-picker-panel.ui-date-picker.ui-popper";
export const BOSS_CASCADE_POPUP = ".ui-cascader2__dropdown";
export const BOSS_FLOATING_LAYERS = `${BOSS_POPUP}, ${BOSS_CALENDAR}, ${BOSS_CASCADE_POPUP}`;
export const BOSS_OPTION_SELECTOR = ".ui-dropdown-list .ui-select-item";
export const BOSS_CASCADER_MENU_SELECTOR = ".ui-cascader2-menu__list";
export const BOSS_CASCADER_NODE_SELECTOR = ".ui-cascader2-node";
export const BOSS_CASCADER_LABEL_SELECTOR = ".ui-cascader2-node__label";
export const BOSS_SEARCH_INPUT_SELECTOR = "input.ui-select-input, .select-dropdown-search input";
export const BOSS_SELECTION_INPUT_SELECTOR = ".ui-select-selection input.ui-select-input";
export const BOSS_DISABLED_ROOT_SELECTOR = ".ui-select-disabled";
export const BOSS_DISABLED_OPTION_SELECTOR = ".ui-select-item-disabled";
export const BOSS_LOCKED_ITEM_SELECTOR = "form.ui-form .form-item.lock";

const BOSS_POPUP_CONTAINERS = `${BOSS_POPUP}, ${BOSS_CALENDAR}, ${BOSS_CASCADE_POPUP}`;
const BOSS_CAMPUS_HOST = "xiaoyuan.zhipin.com";

export function isBossCampusHost(nodeOrHostname, env = {}) {
  if (typeof env?.bossCampus === "boolean") return env.bossCampus;
  const hostname =
    typeof nodeOrHostname === "string"
      ? nodeOrHostname
      : nodeOrHostname?.ownerDocument?.location?.hostname || "";
  if (typeof env?.isBossCampus === "function") return Boolean(env.isBossCampus(hostname));
  if (typeof globalThis !== "undefined" && typeof globalThis.ResumeProIsBossCampus === "function") {
    return Boolean(globalThis.ResumeProIsBossCampus(hostname));
  }
  return hostname === BOSS_CAMPUS_HOST;
}

export function isBossLockedFormItem(node, env = {}) {
  return Boolean(isBossCampusHost(node, env) && safeClosest(node, BOSS_LOCKED_ITEM_SELECTOR));
}

export function bossSelection(root) {
  if (!root || typeof root.querySelectorAll !== "function") return null;
  const selections = root.querySelectorAll(":scope > .ui-select-selection");
  return selections.length === 1 ? selections[0] : null;
}

export function bossValueInput(info) {
  return info?.combo?.querySelector?.(':scope > input[type="hidden"]') || null;
}

export function bossSchoolRegion(info) {
  if (!safeMatches(info?.root, ".combo-input-container > .content > .ui-select")) return null;
  return trim(
    info.root.parentElement?.parentElement?.querySelector?.(":scope > .ui-dropmenu > .ui-dropmenu-label")?.textContent
  );
}

export function isBossSelectOpen(root) {
  return Boolean(root?.classList?.contains("ui-select-visible"));
}

export function isBossSelectDisabled(root, node, env = {}) {
  if (isDisabledControl(root) || isDisabledControl(node)) return true;
  if (isBossLockedFormItem(node || root, env)) return true;
  if (root.classList.contains("ui-select-disabled") || Boolean(safeClosest(node, BOSS_DISABLED_ROOT_SELECTOR))) {
    return true;
  }
  const input = bossSelection(root)?.querySelector("input.ui-select-input");
  return Boolean(input && input.disabled);
}

export function isBossCascaderDisabled(root, node, env = {}) {
  if (isDisabledControl(root) || isDisabledControl(node)) return true;
  if (isBossLockedFormItem(node || root, env)) return true;
  if (safeMatches(root, ".is-disabled")) return true;
  const inputs = Array.from(root.querySelectorAll('input:not([type="hidden"])'));
  return inputs.length > 0 && inputs.every((input) => input.disabled);
}

export function isBossDateDisabled(root, node, env = {}) {
  if (isDisabledControl(root) || isDisabledControl(node)) return true;
  if (isBossLockedFormItem(node || root, env)) return true;
  if (safeMatches(root, ".is-disabled")) return true;
  const inputs = Array.from(root.querySelectorAll('input:not([type="hidden"])'));
  return inputs.length > 0 && inputs.every((input) => input.disabled);
}

function isBossControlDisabled(detection, env = {}) {
  if (!detection?.root) return false;
  if (detection.kind === "date") return isBossDateDisabled(detection.root, detection.root, env);
  if (detection.kind === "cascader") return isBossCascaderDisabled(detection.root, detection.root, env);
  return isBossSelectDisabled(detection.root, detection.root, env);
}

export function bossSelectedTexts(info, shown = defaultShown) {
  if (!info?.root?.isConnected) return null;
  if (info.cascade) {
    const input = info.el?.tagName === "INPUT" ? info.el : info.root.querySelector('input:not([type="hidden"])');
    return trim(input?.value).split(/\s*[/／>→]\s*/).filter(Boolean);
  }
  const combo = info.combo || bossSelection(info.root);
  if (!combo) return [];
  const labels = Array.from(combo.querySelectorAll(".ui-select-selected-value"))
    .filter(shown)
    .map((node) => trim(node.textContent))
    .filter(Boolean);
  if (labels.length) return labels;
  const input = combo.querySelector("input.ui-select-input");
  const hidden = combo.querySelector(':scope > input[type="hidden"]');
  return input && trim(input.value) && hidden?.value ? [trim(input.value)] : [];
}

export function bossPopup(info, h, staleLayer = () => false) {
  if (info.cascade ? info.combo.getAttribute("aria-expanded") !== "true" : !isBossSelectOpen(info.root)) {
    return null;
  }
  const selector = info.cascade ? BOSS_CASCADE_POPUP : BOSS_POPUP;
  const owner = info.cascade ? BOSS_CASCADER_ROOT : BOSS_SELECT_ROOT;
  const local = Array.from(info.root.querySelectorAll(selector)).filter(
    (node) => safeClosest(node, owner) === info.root && h.visible(node)
  );
  const nearby = (node) => {
    const a = info.combo.getBoundingClientRect();
    const b = node.getBoundingClientRect();
    return (
      a.width > 0
      && b.width > 0
      && a.left < b.right
      && a.right > b.left
      && Math.min(Math.abs(a.bottom - b.top), Math.abs(a.top - b.bottom)) <= 24
    );
  };
  const transferred = info.cascade ? selector : BOSS_POPUP_TRANSFER;
  const layers = local.length
    ? local
    : Array.from(info.el.ownerDocument.querySelectorAll(transferred)).filter(
        (node) => !safeClosest(node, owner) && h.visible(node) && !staleLayer(node, info) && nearby(node)
      );
  return layers.length > 1 ? { reason: "ambiguous_popup" } : layers.length === 1 ? { popup: layers[0] } : null;
}

export function bossOptionNodes(popup, info, level) {
  if (info.cascade) {
    const column = Array.from(popup.querySelectorAll(BOSS_CASCADER_MENU_SELECTOR))[level];
    return column ? Array.from(column.querySelectorAll(BOSS_CASCADER_NODE_SELECTOR)) : [];
  }
  return Array.from(popup.querySelectorAll(BOSS_OPTION_SELECTOR));
}

export function isBossOptionDisabled(node) {
  return Boolean(node?.classList?.contains("ui-select-item-disabled"));
}

export function bossSelectLoading(popup, h) {
  return Array.from(popup.querySelectorAll(".ui-dropdown-loading")).some(h.visible);
}

export function bossOption(list, value, label, helpers) {
  const exact = sameOption(list, value, helpers);
  if (exact.reason !== "no_option_match") return exact;
  const education = list.filter(
    (option) => !option.disabled && helpers.bossEducationOptionMatches(option.text, value, label)
  );
  if (education.length) return education.length === 1 ? { option: education[0] } : { reason: "ambiguous_option" };
  if (/^英语(?:能力)?等级$/.test(label)) {
    const level = helpers.cetLevel(trim(value).replace(/\s*[（(]\s*\d+(?:\.\d+)?\s*分?\s*[）)]$/, ""));
    if (level) {
      const hits = list.filter((option) => !option.disabled && helpers.cetLevel(option.text) === level);
      if (hits.length) return hits.length === 1 ? { option: hits[0] } : { reason: "ambiguous_option" };
    }
  }
  return exact;
}

export function bossCalendar(info, h, staleLayer = () => false) {
  const local = Array.from(info.root.querySelectorAll(BOSS_CALENDAR)).filter(h.visible);
  if (local.length) return local.length === 1 ? local[0] : null;
  const a = info.el.getBoundingClientRect();
  const near = Array.from(info.el.ownerDocument.querySelectorAll(BOSS_CALENDAR)).filter((node) => {
    if (!h.visible(node) || staleLayer(node, info) || safeClosest(node, ".ui-date-editor")) return false;
    const b = node.getBoundingClientRect();
    if (a.width <= 0 || b.width <= 0) return false;
    const alignedX = a.left < b.right && a.right > b.left;
    const alignedY = a.top < b.bottom && a.bottom > b.top;
    return (
      (alignedX && Math.min(Math.abs(a.bottom - b.top), Math.abs(a.top - b.bottom)) <= 24)
      || (alignedY && Math.min(Math.abs(a.right - b.left), Math.abs(a.left - b.right)) <= 24)
    );
  });
  return near.length === 1 ? near[0] : null;
}

export async function pickBossDate(ctx, raw, h, deps = {}) {
  const el = ctx.el;
  const root = isBossCampusHost(el, deps) ? safeClosest(el, BOSS_DATE_PICKER_SELECTOR) : null;
  if (!root) return { reason: "unsupported_control" };
  const info = {
    el,
    root,
    library: "boss-date",
    before: ctx.popupsBeforeFocus || deps.shownLayers(el.ownerDocument, h.visible, true)
  };
  if (!bossCalendar(info, h, deps.staleLayer)) {
    const reason = h.click(el, ctx);
    if (reason) return { reason };
    const stopped = h.stop(ctx, true);
    if (stopped) return { reason: stopped };
    h.focus(el);
  }
  const opened = await h.waitUntil(
    ctx,
    el.ownerDocument.documentElement,
    () => bossCalendar(info, h, deps.staleLayer),
    Boolean,
    1500
  );
  if (opened.reason) return { reason: opened.reason === "verification_timeout" ? "options_not_rendered" : opened.reason };
  const layer = opened.value;
  const outcome = await deps.pickDate(ctx, raw, h, layer, info);
  if (outcome.reason && !h.stop(ctx)) await deps.leaveCalendar(ctx, el, root, layer, h);
  return outcome;
}

function pickNarrowestCandidate(candidates) {
  if (candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0];
  const narrowest = candidates.find((candidate) =>
    candidates.every(
      (other) => other === candidate || (other.root !== candidate.root && other.root.contains(candidate.root))
    )
  );
  return narrowest || candidates[0];
}

/**
 * Isolated ControlDriver for BOSS Campus (`ui-select`, `ui-date-editor`, `ui-cascader2`).
 */
export const bossDriver = Object.freeze({
  id: "boss",
  kinds: Object.freeze(["custom-select", "cascader", "date"]),
  tier: EVIDENCE_TIERS.OWNED,

  detect(node, env = {}) {
    if (!isElementNode(node)) return null;
    if (isForbiddenControl(node, { includeDisabled: false })) return null;
    if (safeClosest(node, BOSS_POPUP_CONTAINERS)) return null;

    const candidates = [];
    const onBossCampus = isBossCampusHost(node, env);

    if (onBossCampus) {
      const dateRoot = safeClosest(node, BOSS_DATE_PICKER_SELECTOR);
      if (dateRoot) {
        candidates.push({
          root: dateRoot,
          kind: "date",
          evidence: "owned-structure",
          disabled: isBossDateDisabled(dateRoot, node, env),
          multiple: false,
          pickerType: "boss"
        });
      }

      const cascadeRoot = safeClosest(node, BOSS_CASCADER_SCOPED_ROOT);
      if (cascadeRoot) {
        candidates.push({
          root: cascadeRoot,
          kind: "cascader",
          evidence: "owned-structure",
          disabled: isBossCascaderDisabled(cascadeRoot, node, env),
          multiple: Boolean(cascadeRoot.querySelector(".ui-cascader2__tags"))
        });
      }
    }

    const selectRoot = safeClosest(node, BOSS_SELECT_ROOT);
    if (selectRoot && bossSelection(selectRoot)) {
      candidates.push({
        root: selectRoot,
        kind: "custom-select",
        evidence: "owned-structure",
        disabled: isBossSelectDisabled(selectRoot, node, env),
        multiple: selectRoot.classList.contains("ui-select-multiple")
      });
    }

    return pickNarrowestCandidate(candidates);
  },

  describe(detection) {
    const isDate = detection.kind === "date";
    return {
      library: "boss",
      root: detection.root,
      kind: detection.kind,
      cascade: detection.kind === "cascader",
      multiple: detection.multiple,
      pickerType: isDate ? "boss" : ""
    };
  },

  read(detection, env = {}) {
    const root = detection?.root;
    if (!root?.isConnected) return null;
    if (detection.kind === "date") {
      const inputs = Array.from(root.querySelectorAll('input:not([type="hidden"])'));
      return inputs.map((input) => trim(input.value)).filter(Boolean);
    }
    const el = root.querySelector('input:not([type="hidden"])') || root;
    const combo = detection.kind === "cascader" ? el : bossSelection(root) || el;
    return bossSelectedTexts(
      { root, el, combo, cascade: detection.kind === "cascader", multiple: detection.multiple },
      env.shown || defaultShown
    );
  },

  matchesPopup(popup) {
    if (!isElementNode(popup)) return false;
    return safeMatches(popup, BOSS_POPUP_CONTAINERS);
  },

  parseCalendarView(popup, _detection, env = {}) {
    return parseCalendarView(popup, env);
  },

  async operate(detection, value, env = {}) {
    if (env.isCurrent && !env.isCurrent()) return { ok: false, reason: FAILURE_REASONS.CANCELLED };
    if (env.readOnly) return { ok: false, reason: FAILURE_REASONS.UNSUPPORTED_CONTROL };
    if (detection.disabled || isBossControlDisabled(detection, env)) {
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

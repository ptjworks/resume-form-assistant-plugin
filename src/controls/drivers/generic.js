// Isolated Generic Fallback ControlDriver (tier: "generic").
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
import { CALENDAR_CLASS, parseCalendarView } from "../core/calendar.js";
import {
  ARIA_POPUP_CONTENT,
  defaultShown,
  innerPopup,
  safeClosest,
  safeMatches,
  shownText,
  trim
} from "../core/dom.js";
import {
  CONFIRM_TEXT,
  DISABLED_CLASS,
  MARK_INPUTS,
  clickTarget,
  highlightedText,
  optionMark,
  sameOption,
  splitBilingualSlashLabel
} from "../core/options.js";

export const GENERIC_EMPTY =
  /^(?:暂无数据|无匹配数据|没有数据|无数据|这里什么都没有|暂无搜索结果|加载中|搜索中|no data|no results?|loading)/i;
export const GENERIC_LOADING = /^(?:加载中|搜索中|loading)/i;
export const GENERIC_ACTION =
  /^(?:确定|确认|完成|取消|关闭|清空|清空已选|重置|全选|已选\s*\d+\s*\/\s*\d+|ok|cancel|confirm|done|clear|reset)$/i;
export const GENERIC_NOISE = /(?:^|[-_])(?:error|message|tip|tips|tooltip|help|hint|feedback)(?:$|[-_])/i;
export const GENERIC_COUNTER = /^已选[\u4e00-\u9fff]{0,4}\s*\d+\s*\/\s*\d+$/;
export const GENERIC_PROMPT = /^请(?:在|从)左(?:侧|边)选择/;
export const GENERIC_RESULT_COUNT = /^搜索结果\s*\d+\s*个$/;
export const BREADCRUMB_CLASS = /breadcrumb|(?:^|[\s_-])(?:label[-_]path|path[-_]item)(?:$|[\s_-])/i;
export const LOADING_TOKEN = /(?:^|[-_])loading$/i;
export const DATE_VALUE = /^\s*\d{4}\s*[-./年]\s*\d{1,2}/;
export const EXPAND_CLASS =
  /(?:^|[-_\s])(?:arrow|caret)|(?:^|[-_\s])(?:expand|expandable|has-?children|submenu|postfix)(?:$|[-_\s])/i;
export const EXPAND_CAMEL = /[a-z](?:Arrow|Caret|Expand)/;
export const AUTOCOMPLETE_TOKEN = /(?:^|[-_])auto-?complete$/i;
export const CHOICE_SELECTOR =
  'input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"], [role="radiogroup"], [class*="radio-group" i], [class*="radiogroup" i], [class*="checkbox-group" i]';
export const HINT_ROLES = new Set(["alert", "alertdialog", "tooltip", "status", "log"]);
export const HINT_TOKEN =
  /(?:^|[-_])(?:explain|error|errors|invalid|validate|validation|warning|tooltip|tip|tips|message|help|hint|feedback)(?:$|[-_])/i;
export const FLOATING_WORDS = [
  "popper",
  "popover",
  "popup",
  "dropdown",
  "picker-panel",
  "suggest",
  "calendar",
  "datepicker",
  "date-picker"
]
  .map((word) => `[class*="${word}" i]`)
  .join(", ");
export const HC_INNER = ":scope > .component-container > .component-input-inner";

const GENERIC_DATE_TOKEN = /(?:^|[-_])(?:date-?picker|calendar-?picker|month-?picker|year-?picker)(?:$|[-_])/i;
const GENERIC_CASCADER_TOKEN = /(?:^|[-_])cascader(?:$|[-_])/i;
const GENERIC_SELECT_TOKEN = /(?:^|[-_])(?:select|selector|dropdown|treeselect|multiselect|combobox)(?:$|[-_])/i;
const NOT_GENERIC_SELECT_TOKEN = /^(?:user-)?select-(?:none|text|all|auto)$|(?:^|[-_])number-?picker(?:$|[-_])/i;
const GENERIC_REFUSED_TAGS = new Set(["SELECT", "TEXTAREA", "A"]);
const GENERIC_REFUSED_INPUT_TYPES = new Set([
  "radio",
  "checkbox",
  "date",
  "month",
  "datetime-local",
  "time",
  "week",
  "number",
  "email",
  "tel",
  "url",
  "range",
  "color"
]);
const POPUP_LEAVE_MS = 1000;

export function yuiBox(el, tag = el?.tagName) {
  if (tag !== "INPUT" || !el?.classList?.contains("yui-ac-input")) return null;
  const boxes = safeClosest(el, ".yui-ac")?.querySelectorAll(".yui-ac-container") || [];
  return boxes.length === 1 ? boxes[0] : null;
}

export function hcSelectorBlockReason(el) {
  if (
    safeClosest(el, "hc-form-component.read-only")
    || safeMatches(el, "[disabled], [aria-disabled='true']")
    || Boolean(el?.querySelector?.(":scope > .component-container > .input-icon.ng-hide"))
  ) {
    return "control_disabled";
  }
  const opts = String(el?.getAttribute?.("options") || "");
  if (safeMatches(el, "[multiple], [multi]:not([multi='false'])") || /(?:^|[{,])\s*["']?multi["']?\s*:\s*true\b/.test(opts)) {
    return "unsupported_control";
  }
  return "";
}

export function hcValue(root) {
  return root?.querySelector?.(`${HC_INNER}:not(.placeholder)`)?.textContent?.trim() || "";
}

export function hcAlreadySelected(el, wanted) {
  return el?.tagName === "HC-SUPER-SELECTOR" && dialogValueMatches(hcValue(el), wanted);
}

export function hcDialogVisible(dialog, visible) {
  return Boolean(
    dialog?.isConnected
    && !dialog.classList.contains("ng-hide")
    && visible(dialog.querySelector(".hc-dialog-window") || dialog)
  );
}

export function hcDialogs(doc, visible) {
  if (!doc?.querySelectorAll) return [];
  return Array.from(doc.querySelectorAll('hc-dialog[name="hc-super-selector"]')).filter((dialog) =>
    hcDialogVisible(dialog, visible)
  );
}

export function genericOptions(popup, h) {
  const hasText = (node) => Boolean(trim(node.textContent));
  const marked = Array.from(popup.querySelectorAll('[role="option"]')).filter((node) => h.visible(node) && hasText(node));
  const leaves = marked.length
    ? []
    : Array.from(popup.querySelectorAll("*")).filter(
        (node) =>
          h.visible(node)
          && hasText(node)
          && (!Array.from(node.children).some(hasText) || highlightedText(node))
          && !(node.parentElement && highlightedText(node.parentElement))
          && trim(node.textContent).length <= 40
          && !safeClosest(node, 'input, textarea, select, button[type="submit"]')
      );
  const items = marked.slice();
  const beside = Boolean(popup.querySelector(`${MARK_INPUTS}, [class*="radio" i], [class*="check" i]`)) ? items : null;
  for (const leaf of leaves) {
    let item = leaf;
    while (
      item.parentElement
      && item.parentElement !== popup
      && leaves.filter((other) => item.parentElement.contains(other)).length === 1
    ) {
      item = item.parentElement;
    }
    if (!items.includes(item) && !item.querySelector("input, textarea, select")) items.push(item);
  }
  return items
    .map((node) => {
      const full = trim(node.textContent);
      const disabled =
        node.getAttribute("aria-disabled") === "true" || DISABLED_CLASS.test(String(node.getAttribute("class") || ""));
      const mark = optionMark(node, hasText, beside, popup);
      return {
        node,
        target: mark || clickTarget(node, hasText),
        mark,
        ...splitBilingualSlashLabel(full),
        value: full,
        full,
        disabled
      };
    })
    .filter(
      (option) =>
        !GENERIC_EMPTY.test(option.full)
        && !GENERIC_ACTION.test(option.full)
        && !safeClosest(option.node, 'button, [role="button"], [class*="footer" i]')
    );
}

export function looksCalendar(layer, popup, h, parseView = parseCalendarView) {
  const nodes = [popup, layer, ...layer.querySelectorAll("[class]")];
  if (nodes.some((node) => CALENDAR_CLASS.test(String(node.className || "")))) return true;
  const list = genericOptions(popup, h);
  if (!(list.length >= 20 && list.filter((option) => /^\d{1,2}$/.test(option.full)).length >= list.length * 0.6)) {
    return false;
  }
  const view = parseView(layer, h);
  return Boolean(view.headYear || view.headMonth);
}

export function neighbourQuestion(node, h) {
  if (
    !Array.from(node.querySelectorAll(CHOICE_SELECTOR)).some(
      (el) => h.visible(el) || Boolean(safeClosest(el, 'label, [class*="radio" i], [class*="checkbox" i]'))
    )
  ) {
    return false;
  }
  for (let current = node; current && current.nodeType === 1; current = current.parentElement) {
    const position = current.ownerDocument?.defaultView?.getComputedStyle?.(current)?.position;
    if (position === "absolute" || position === "fixed") return false;
  }
  return true;
}

export function genericPopupFrom(node, info, h, minOptions = 2, isStructuredSingleOption = null) {
  if (
    !node?.isConnected
    || node.nodeType !== 1
    || !h.visible(node)
    || node.contains(info.root)
    || (info.root.contains(node) && !innerPopup(node, info.root, info.el))
  ) {
    return null;
  }
  if (node.getAttribute("role") === "alert" || GENERIC_NOISE.test(String(node.className || ""))) return null;
  if (neighbourQuestion(node, h)) return null;
  const list = genericOptions(node, h);
  if (
    list.length < minOptions
    && !(list.length === 1 && typeof isStructuredSingleOption === "function" && isStructuredSingleOption(info, list[0], h))
  ) {
    return null;
  }
  let box = list[0].node.parentElement;
  while (box && box !== node && !list.every((option) => box.contains(option.node))) box = box.parentElement;
  box = box || node;
  const c = info.root.getBoundingClientRect();
  const near = (el) => {
    const r = el.getBoundingClientRect();
    return r.right > c.left - 16 && r.left < c.right + 16 && r.top <= c.bottom + 60 && r.bottom >= c.top - 60;
  };
  return near(box) || near(node) ? box : null;
}

export function layerWord(option, popup) {
  if (GENERIC_PROMPT.test(option.full) || GENERIC_RESULT_COUNT.test(option.full) || /^[/／>＞→]+$/.test(option.full)) {
    return true;
  }
  const crumb = Array.from(option.node.querySelectorAll("[class]")).find((node) =>
    BREADCRUMB_CLASS.test(node.getAttribute("class") || "")
  );
  if (crumb && trim(crumb.textContent) === option.full) return true;
  for (let node = option.mark ? option.node : option.target; node && node !== popup; node = node.parentElement) {
    if (BREADCRUMB_CLASS.test(node.getAttribute("class") || "") || GENERIC_COUNTER.test(trim(node.textContent))) {
      return true;
    }
  }
  return false;
}

export function hintLayer(node, el) {
  if (node.querySelector('[role="alert"], [role="tooltip"]')) return true;
  for (let current = node; current && current.nodeType === 1 && !current.contains(el); current = current.parentElement) {
    if (HINT_ROLES.has(current.getAttribute("role")) || current.hasAttribute("aria-live")) return true;
    if (String(current.getAttribute("class") || "").split(/\s+/).some((token) => HINT_TOKEN.test(token))) return true;
  }
  return false;
}

export function coverOf(trigger, info) {
  const doc = trigger.ownerDocument;
  if (typeof doc.elementFromPoint !== "function") return null;
  const r = trigger.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return null;
  const top = doc.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  if (!top || top === trigger || trigger.contains(top) || top.contains(trigger)) return null;
  let scope = info.root;
  for (let depth = 0; depth < 3 && scope.parentElement; depth += 1) scope = scope.parentElement;
  if (!scope.contains(top) || safeClosest(top, 'input, textarea, select, button, a[href], [role="button"]') || trim(top.textContent)) {
    return null;
  }
  return top;
}

export function dialogTrigger(el, excludeSelector = '[role="combobox"], [aria-autocomplete]') {
  return Boolean(
    el?.tagName === "INPUT"
    && el.type === "text"
    && !el.readOnly
    && !el.disabled
    && (el.getAttribute?.("aria-haspopup") === "dialog" || /选择|选取|\b(?:choose|select|pick)\b/i.test(el.placeholder))
    && !safeClosest(el, excludeSelector)
  );
}

export function dialogButton(dialog, action, h, closeSelector = "") {
  const buttons = Array.from(dialog.querySelectorAll('button, [role="button"]')).filter((node) => {
    const label = (trim(node.textContent) || node.getAttribute("aria-label") || "").replace(/\s/g, "");
    if (action === "close") {
      return ((closeSelector && safeMatches(node, closeSelector)) || /^(?:关闭|close|×)$/i.test(label)) && h.visible(node);
    }
    return (action === "ok" ? CONFIRM_TEXT : /^(?:取消|cancel)$/i).test(label) && h.visible(node);
  });
  return buttons.length === 1 ? buttons[0] : null;
}

export async function dismissPickerDialog(dialog, ctx, h, closeSelector = "") {
  const gone = () => !dialog.isConnected || !h.visible(dialog);
  for (const action of ["cancel", "close"]) {
    if (gone() || h.stop(ctx)) break;
    const dismiss = dialogButton(dialog, action, h, closeSelector);
    if (dismiss && !h.click(dismiss, ctx)) {
      await h.waitUntil(ctx, dialog.ownerDocument.documentElement, gone, Boolean, POPUP_LEAVE_MS);
    }
  }
}

export function dialogOptions(dialog, h) {
  const rows = dialog.querySelectorAll(
    '[role="option"], .school-list > .school-item, ul > li, ol > li, .search-results > .item, .result-list > .item'
  );
  return Array.from(rows)
    .filter((node) => h.visible(node) && !safeClosest(node, 'a[href], button, [role="button"]'))
    .map((node) => ({ node, text: node.textContent.trim() }))
    .filter((item) => item.text && !GENERIC_EMPTY.test(item.text));
}

export function dialogValueMatches(text, wanted) {
  const name = String(wanted ?? "").trim();
  const shown = String(text ?? "").trim();
  if (!name || !shown.startsWith(name)) return false;
  if (shown === name) return true;
  const suffix = shown.slice(name.length).trim();
  return Boolean(suffix.slice(1, -1).trim()) && /^(?:\([^()（）]+\)|（[^()（）]+）)$/.test(suffix);
}

export function dialogMatch(rows, wanted) {
  const exact = rows.filter((row) => row.text === wanted);
  const matches = exact.length ? exact : rows.filter((row) => dialogValueMatches(row.text, wanted));
  return matches.length === 1 ? matches[0] : { reason: matches.length ? "ambiguous_option" : "no_option_match" };
}

export async function openPickerDialog(ctx, h, trigger, opened) {
  const page = trigger.ownerDocument.documentElement;
  const cleanup = { el: page, nodes: [page], options: {} };
  const reason = h.click(trigger, ctx);
  const opening = await h.waitUntil(cleanup, page, opened, (list) => list.length || reason, POPUP_LEAVE_MS);
  const until = (read, limit, failure = "options_not_rendered") =>
    h
      .waitUntil(ctx, opening.value[0], read, Boolean, limit)
      .then((answer) => (answer.reason === "verification_timeout" ? { reason: failure } : answer));
  return { cleanup, reason, opening, until };
}

export async function pickHcSelector(ctx, wanted, h, info, state) {
  const { root, combo } = info;
  const doc = root.ownerDocument;
  if (!combo) return { reason: "unsupported_control" };
  const previous = hcValue(root);
  if (dialogValueMatches(previous, wanted)) return { accepted: () => hcValue(root) === previous };
  const opened = () => hcDialogs(doc, h.visible).filter((dialog) => !ctx.popupsBeforeFocus.has(dialog));
  const { cleanup, reason, opening, until } = await openPickerDialog(ctx, h, combo, opened);
  if (opening.reason) return { reason: opening.reason === "verification_timeout" ? "options_not_rendered" : opening.reason };
  const gone = (layer) => !hcDialogVisible(layer, h.visible);
  try {
    if (reason) return { reason };
    if (opening.value.length !== 1) return { reason: "ambiguous_popup" };
    const dialog = opening.value[0];
    ctx.popup = dialog;
    ctx.observed = { library: info.library, popupRole: "component" };
    const hasFooter = () => dialog.querySelector(".hc-dialog-window > footer");
    const ready = await until(() => {
      const panel = dialog.querySelector(".selector-panel:not(.ng-hide):not(#child-list)");
      if (!panel?.querySelector(".selector-list") || !h.visible(panel) || panel.querySelector(".wait")) return null;
      return (hasFooter() || dialog.querySelector(".hc-dialog-content.no-footer")) && panel;
    }, POPUP_LEAVE_MS);
    if (ready.reason) return ready;
    if (hasFooter()) return { reason: "unsupported_control" };
    const panel = ready.value;
    const rows = () =>
      Array.from(panel.querySelectorAll(".selector-list > .selector-item:not(.is_disabled)"))
        .filter(h.visible)
        .map((node) => ({ node, text: node.querySelector("span.ellipsis-text")?.textContent.trim() }))
        .filter((row) => row.text);
    const inputs = Array.from(panel.querySelectorAll('.selector-search:not(.ng-hide) input[type="search"]')).filter(
      h.visible
    );
    if (inputs.length > 1) return { reason: "ambiguous_popup" };
    const search = inputs[0];
    let options = rows();
    if (search) {
      if (!state.safeSearch(search)) return { reason: "control_disabled" };
      state.searchable = true;
      h.focus(search);
      const stopped = h.stop(ctx, true);
      if (stopped) return { reason: stopped };
      h.type(search, wanted);
      const typedAt = Date.now();
      const results = await until(() => {
        if (Date.now() - typedAt < 500 || search.value !== wanted || panel.querySelector(".wait")) return null;
        const current = rows();
        const changed =
          current.length !== options.length
          || current.some(({ node, text }, i) => node !== options[i].node || text !== options[i].text);
        return changed ? current : null;
      }, 2000);
      if (results.reason) return results;
      options = results.value;
    }
    if (hasFooter()) return { reason: "unsupported_control" };
    const match = dialogMatch(options, wanted);
    if (match.reason) return match;
    if (hcValue(root) !== previous) return { reason: "value_changed" };
    const pick = h.click(match.node, ctx, true, () => {
      const current = dialogMatch(rows(), wanted);
      return !gone(dialog) && hcValue(root) === previous && current.node === match.node && current.text === match.text;
    });
    if (pick) return { reason: pick };
    const accepted = () => gone(dialog) && hcValue(root) === match.text;
    const saved = await until(accepted, POPUP_LEAVE_MS, "selection_not_committed");
    return saved.reason ? saved : { accepted };
  } finally {
    for (const layer of opening.value) {
      if (gone(layer)) continue;
      const mask = layer.querySelector(".hc-dialog-mask.mask_close");
      if (mask && !h.click(mask, cleanup)) {
        await h.waitUntil(cleanup, doc.documentElement, () => gone(layer), Boolean, POPUP_LEAVE_MS);
      }
    }
  }
}

export async function pickYui(ctx, wanted, h, info, state) {
  const el = info.el;
  const doc = el.ownerDocument;
  const View = doc.defaultView;
  const content = yuiBox(el).querySelector(".yui-ac-content") || yuiBox(el);
  const items = () =>
    content.isConnected && h.visible(content)
      ? Array.from(content.querySelectorAll("li")).filter((li) => h.visible(li) && trim(li.textContent))
      : [];
  const collapsed = () => el.getAttribute("aria-expanded") !== "true" && !items().length;
  if (!doc.hasFocus?.()) el.dispatchEvent(new View.FocusEvent("focus"));
  const lookup = async (text) => {
    const reason = h.stop(ctx, true);
    if (reason) return { reason };
    const same = (li) => h.helpers.normalizeText(li.textContent) === h.helpers.normalizeText(text);
    const texts = (list) => list.map((li) => trim(li.textContent)).join("\n");
    const stale = texts(items());
    h.type(el, text, ctx);
    let lastSeen = "";
    let steadySince = Date.now();
    const read = () => {
      const list = items();
      const seen = texts(list);
      if (seen !== lastSeen) {
        lastSeen = seen;
        steadySince = Date.now();
      }
      return list;
    };
    const shown = await h.waitUntil(
      ctx,
      doc.documentElement,
      read,
      (list) => list.length > 0 && lastSeen !== stale && (list.some(same) || Date.now() - steadySince >= 200)
    );
    if (shown.reason && !(shown.reason === "verification_timeout" && lastSeen)) {
      return { reason: shown.reason === "verification_timeout" ? "options_not_rendered" : shown.reason };
    }
    const list = content.querySelector("ul");
    ctx.observed = { library: "yui", popupRole: list?.getAttribute("role") === "listbox" ? "listbox" : "component" };
    return sameOption(
      items().map((li) => ({ node: li, text: trim(li.textContent), value: trim(li.textContent), disabled: false })),
      text,
      h.helpers
    );
  };
  const choose = async (option) => {
    const clicked = h.click(option.node, ctx, true);
    if (clicked) return { reason: clicked };
    const accepted = () => h.helpers.normalizeText(el.value) === h.helpers.normalizeText(option.text) && collapsed();
    const done = await h.waitUntil(ctx, doc.documentElement, accepted, Boolean);
    return done.reason ? { reason: done.reason === "verification_timeout" ? "selection_not_committed" : done.reason } : { accepted };
  };
  const reason = h.stop(ctx, true);
  if (reason) return { reason };
  const before = String(el.value ?? "");
  state.searchInput = el;
  state.searchBefore = before;
  state.query = wanted;
  ctx.popup = content;
  const found = await lookup(wanted);
  if (found.option) {
    state.activated = true;
    return await choose(found.option);
  }
  if (trim(before) && trim(before) !== trim(wanted) && !h.stop(ctx)) {
    const back = await lookup(before);
    if (back.option) await choose(back.option);
  }
  return { reason: found.reason };
}

export async function pickDialog(ctx, raw, h, deps = {}) {
  const el = ctx.el;
  const doc = el.ownerDocument;
  const previous = el.value;
  const wanted = raw.trim();
  const baseSelector = deps.dialogSelector || 'dialog[open], [role="dialog"], [aria-modal="true"], .modal';
  const closeSelector = deps.closeSelector || "";
  const busySelector = deps.busySelector || '[aria-busy="true"]';
  const emptySelector = deps.emptySelector || '.empty, [role="status"]';
  const isKnownEmpty = deps.isKnownEmpty || (() => false);
  const dialogs = () => Array.from(doc.querySelectorAll(baseSelector)).filter(h.visible);
  const before = new Set(dialogs());
  const opened = () => {
    const fresh = dialogs().filter((node) => !before.has(node) && !node.contains(el));
    return fresh.filter((node) => !fresh.some((other) => other !== node && other.contains(node)));
  };
  const { cleanup, reason, opening, until } = await openPickerDialog(ctx, h, el, opened);
  if (reason && !opening.value?.length) return { reason };
  if (opening.reason) return opening.reason === "verification_timeout" ? null : opening;
  const dialog = opening.value[0];
  const gone = (layer = dialog) => !layer.isConnected || !h.visible(layer);
  const button = (action) => dialogButton(dialog, action, h, closeSelector);
  try {
    if (opening.value.length !== 1) return { reason: "ambiguous_popup" };
    if (reason) return { reason };
    const ready = await until(
      () => {
        const inputs = Array.from(dialog.querySelectorAll("input")).filter(
          (input) => ["text", "search"].includes(input.type) && !input.readOnly && !input.disabled && h.visible(input)
        );
        const search = inputs[0];
        if (
          inputs.length !== 1
          || !(
            safeMatches(search, 'input[type="search"], [role="searchbox"]')
            || safeClosest(search, ".search-bar, [role='search'], .school-wrap")
            || /搜索|查询|search/i.test(search.placeholder)
          )
        ) {
          return null;
        }
        return button("ok") && (button("cancel") || button("close")) && search;
      },
      POPUP_LEAVE_MS,
      "options_not_rendered"
    );
    if (ready.reason) return ready;
    const search = ready.value;
    const initial = new Map(dialogOptions(dialog, h).map((row) => [row.node, row.text]));
    const lists = () =>
      Array.from(dialog.querySelectorAll('.school-list, [role="listbox"], .search-results, .result-list, ul, ol')).filter(
        h.visible
      );
    const beforeSearch = new Set(lists());
    h.focus(search);
    const stopped = h.stop(ctx);
    if (stopped || el.value !== previous) return { reason: stopped || "value_changed" };
    h.type(search, wanted, ctx);
    let emptyList = false;
    const results = await until(
      () => {
        emptyList = false;
        if (gone() || search.value !== wanted || Array.from(dialog.querySelectorAll(busySelector)).some(h.visible)) {
          return null;
        }
        const rows = dialogOptions(dialog, h);
        if (rows.some((row) => initial.get(row.node) !== row.text)) return rows;
        emptyList = !rows.length && lists().some((node) => !beforeSearch.has(node));
        if (
          emptyList
          && Array.from(dialog.querySelectorAll(emptySelector)).some(
            (node) => h.visible(node) && (isKnownEmpty(node) || GENERIC_EMPTY.test(trim(node.textContent)))
          )
        ) {
          return [];
        }
        return null;
      },
      3000,
      "options_not_rendered"
    );
    if (results.reason === "options_not_rendered" && emptyList) return { reason: "no_option_match" };
    if (results.reason) return results;
    const match = dialogMatch(results.value, wanted);
    if (match.reason) return match;
    const marked = (node) =>
      safeMatches(node, '[aria-selected="true"], [aria-checked="true"]')
      || (!node.hasAttribute("aria-selected")
        && !node.hasAttribute("aria-checked")
        && safeMatches(node, ".active, .selected, .is-selected"));
    if (marked(match.node)) return { reason: "selection_not_committed" };
    const pick = h.click(match.node, ctx);
    if (pick) return { reason: pick };
    const selected = () => {
      const rows = dialogOptions(dialog, h);
      const active = rows.filter((row) => marked(row.node));
      return !gone() && active.length === 1 && active[0].text === match.text && dialogMatch(rows, wanted) === active[0];
    };
    const checked = await until(selected, POPUP_LEAVE_MS, "selection_not_committed");
    if (checked.reason) return checked;
    const ok = button("ok");
    if (!ok || el.value !== previous) return { reason: ok ? "value_changed" : "selection_not_committed" };
    ctx.options.beforeDismiss?.();
    const commit = h.click(ok, ctx, true, () => el.value === previous && selected());
    if (commit) return { reason: commit };
    const saved = await until(() => gone() && el.value === match.text, POPUP_LEAVE_MS, "selection_not_committed");
    return saved.reason ? saved : { text: match.text };
  } finally {
    if (opening.value.some((layer) => !gone(layer))) ctx.options.beforeDismiss?.();
    for (const layer of opening.value) await dismissPickerDialog(layer, cleanup, h, closeSelector);
  }
}

function classTokens(node) {
  return String(node?.getAttribute?.("class") || "").split(/\s+/).filter(Boolean);
}

function nonHiddenInputs(container) {
  return Array.from(container.querySelectorAll('input:not([type="hidden"])'));
}

function isSingleControlScope(container, maxInputs = 2) {
  if (container.querySelector('select, textarea, input[type="radio"], input[type="checkbox"], input[type="file"]')) {
    return false;
  }
  const inputs = nonHiddenInputs(container);
  return inputs.length <= maxInputs;
}

export function isGenericDisabled(root, node) {
  if (isDisabledControl(root) || isDisabledControl(node)) return true;
  if (safeMatches(root, ".is-disabled, .disabled") || Boolean(safeClosest(node, ".is-disabled"))) return true;
  const inputs = nonHiddenInputs(root);
  return inputs.length > 0 && inputs.every((input) => input.disabled);
}

function isGenericMultiple(root) {
  return Boolean(
    root.getAttribute?.("aria-multiselectable") === "true"
    || classTokens(root).some((token) => /(?:^|[-_])(?:multiple|multiselect)(?:$|[-_])/i.test(token))
  );
}

/**
 * Isolated ControlDriver for generic fallback custom selects, cascaders,
 * date pickers, and custom selector elements (tier: "generic").
 *
 * Strictly refuses forbidden controls, plain native inputs/textareas/selects/
 * buttons/links, and popup interior nodes.
 */
export const genericDriver = Object.freeze({
  id: "generic",
  kinds: Object.freeze(["custom-select", "cascader", "date"]),
  tier: EVIDENCE_TIERS.GENERIC,

  detect(node) {
    if (!isElementNode(node)) return null;
    if (isForbiddenControl(node, { includeDisabled: false })) return null;
    if (GENERIC_REFUSED_TAGS.has(node.tagName) || safeClosest(node, "a[href], area[href]")) return null;
    if (node.tagName === "INPUT") {
      const type = String(node.getAttribute?.("type") ?? node.type ?? "text").trim().toLowerCase();
      if (GENERIC_REFUSED_INPUT_TYPES.has(type)) return null;
    }
    if (safeClosest(node, `${ARIA_POPUP_CONTENT}, hc-dialog[name="hc-super-selector"]`)) return null;

    // 1. Custom <hc-super-selector> element.
    const hcRoot = safeClosest(node, "hc-super-selector");
    if (hcRoot && hcRoot.querySelector(":scope > .component-container")) {
      const block = hcSelectorBlockReason(hcRoot);
      return {
        root: hcRoot,
        kind: "custom-select",
        evidence: "generic:custom-selector-element",
        disabled: block === "control_disabled" || isDisabledControl(hcRoot) || isDisabledControl(node),
        multiple: block === "unsupported_control"
      };
    }

    const body = node.ownerDocument?.body;
    // 2. Walk up to 4 levels for generic date-picker, unwired combobox, or select/cascader containers.
    let current = node;
    for (let depth = 0; current && current !== body && depth < 4; depth += 1, current = current.parentElement) {
      if (current.tagName === "FORM" || current.tagName === "HTML") break;
      const tokens = classTokens(current);

      if (
        tokens.some((token) => GENERIC_DATE_TOKEN.test(token) && !NOT_GENERIC_SELECT_TOKEN.test(token))
        && isSingleControlScope(current, 2)
      ) {
        const inputs = nonHiddenInputs(current);
        if (inputs.length > 0) {
          return {
            root: current,
            kind: "date",
            evidence: "generic:date-picker-container",
            disabled: isGenericDisabled(current, node),
            multiple: false
          };
        }
      }

      if (trim(current.getAttribute?.("role")).toLowerCase() === "combobox" && isSingleControlScope(current, 2)) {
        return {
          root: current,
          kind: "custom-select",
          evidence: "generic:unwired-combobox",
          disabled: isGenericDisabled(current, node),
          multiple: isGenericMultiple(current)
        };
      }

      const isCascader = tokens.some((token) => GENERIC_CASCADER_TOKEN.test(token));
      const isAutoComplete = tokens.some((token) => AUTOCOMPLETE_TOKEN.test(token));
      const isSelect = tokens.some(
        (token) => GENERIC_SELECT_TOKEN.test(token) && !NOT_GENERIC_SELECT_TOKEN.test(token)
      );

      if ((isCascader || isAutoComplete || isSelect) && isSingleControlScope(current, 2)) {
        const inputs = nonHiddenInputs(current);
        // Never steal a plain editable text input inside an incidental wrapper.
        const hasCustomTriggerCue =
          isAutoComplete
          || (inputs.length > 0 && inputs.some((input) => input.readOnly || input.type === "search"))
          || (inputs.length === 0 && (current.hasAttribute("tabindex") || Boolean(current.getAttribute("role"))));
        if (hasCustomTriggerCue) {
          return {
            root: current,
            kind: isCascader ? "cascader" : "custom-select",
            evidence: isCascader ? "generic:cascader-container" : "generic:select-container",
            disabled: isGenericDisabled(current, node),
            multiple: !isCascader && isGenericMultiple(current)
          };
        }
      }
    }

    return null;
  },

  describe(detection) {
    return {
      library: detection.root?.tagName === "HC-SUPER-SELECTOR" ? "hc" : "generic",
      root: detection.root,
      kind: detection.kind,
      cascade: detection.kind === "cascader",
      multiple: detection.multiple
    };
  },

  read(detection, env = {}) {
    const root = detection?.root;
    if (!root?.isConnected) return null;
    if (root.tagName === "HC-SUPER-SELECTOR") {
      return [hcValue(root)].filter(Boolean);
    }
    if (detection.kind === "date") {
      return nonHiddenInputs(root)
        .map((input) => trim(input.value))
        .filter(Boolean);
    }
    const input = root.querySelector('input:not([type="hidden"])');
    const text = trim(input?.value) || shownText(root, input || root, { shown: env.shown || defaultShown });
    if (!text || env.helpers?.isPlaceholderOption?.(text) || text === trim(input?.getAttribute?.("placeholder"))) {
      return [];
    }
    return [text];
  },

  matchesPopup(popup) {
    if (!isElementNode(popup)) return false;
    return safeMatches(popup, `${FLOATING_WORDS}, hc-dialog[name="hc-super-selector"]`);
  },

  parseCalendarView(popup, _detection, env = {}) {
    return parseCalendarView(popup, env);
  },

  async operate(detection, value, env = {}) {
    if (env.isCurrent && !env.isCurrent()) return { ok: false, reason: FAILURE_REASONS.CANCELLED };
    if (env.readOnly) return { ok: false, reason: FAILURE_REASONS.UNSUPPORTED_CONTROL };
    if (detection.disabled || isGenericDisabled(detection.root, detection.root)) {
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

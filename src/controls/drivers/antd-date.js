// Isolated Ant Design (v3 / v4 / v5 / v6 & custom prefix) date, range, and
// period-month picker driver helpers.
//
// Architectural invariant: ONLY AntD (`ant-`) CSS prefixes (expanded dynamically
// via `ResumeProAntdPrefix`) live here. Zero foreign UI-library prefixes, zero
// cross-driver imports, and zero legacy/extension imports.

import {
  isDisabledControl,
  isElementNode,
  isForbiddenControl
} from "../core/driver.js";
import {
  isPresentDate,
  pad2,
  trimText
} from "../core/calendar.js";

export const ANTD_PICKER_SELECTOR = ".ant-picker";
export const ANTD_PICKER_RANGE_SELECTOR = ".ant-picker-range";
export const ANTD_PICKER_DROPDOWN = ".ant-picker-dropdown";
export const ANTD_PICKER_DROPDOWN_HIDDEN = "ant-picker-dropdown-hidden";
export const ANTD_CALENDAR_PICKER = ".ant-calendar-picker";
export const ANTD_CALENDAR_RANGE_INPUT = ".ant-calendar-range-picker-input";
export const ANTD_CALENDAR_CONTAINER = ".ant-calendar-picker-container";
export const ANTD_PERIOD_PICKER = ".ant-date-picker-period-month";
export const ANTD_PERIOD_LABEL = ".ant-date-picker-period-month-label";
export const ANTD_PERIOD_DROPDOWN = ".ant-date-picker-dropdown";
export const ANTD_DATE_FLOATING_LAYERS = `${ANTD_CALENDAR_CONTAINER}, ${ANTD_PICKER_DROPDOWN}`;
export const ANTD_DATE_PRESENT_EXTRA = `${ANTD_CALENDAR_PICKER}, ${ANTD_PERIOD_PICKER}`;
export const ANTD_DATE_POPUP_CONTAINERS = `${ANTD_PICKER_DROPDOWN}, ${ANTD_CALENDAR_CONTAINER}, ${ANTD_PERIOD_DROPDOWN}`;

const nowMs = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

export function safeMatches(node, selector) {
  if (!node || typeof node.matches !== "function" || !selector) return false;
  try {
    return Boolean(node.matches(selector));
  } catch {
    return false;
  }
}

export function safeClosest(node, selector) {
  if (!node || typeof node.closest !== "function" || !selector) return null;
  try {
    return node.closest(selector);
  } catch {
    return null;
  }
}

/**
 * Resolve the active `ResumeProAntdPrefix` API across browser, VM, and Node
 * test realms without importing `extension/*`.
 * @param {any} node
 * @param {Record<string, any>} [env]
 */
export function resolveAntdPrefixApi(node, env) {
  if (env?.antdPrefix && typeof env.antdPrefix.css === "function") return env.antdPrefix;
  const view = node?.ownerDocument?.defaultView;
  if (view?.ResumeProAntdPrefix && typeof view.ResumeProAntdPrefix.css === "function") {
    return view.ResumeProAntdPrefix;
  }
  if (typeof self !== "undefined" && self?.ResumeProAntdPrefix && typeof self.ResumeProAntdPrefix.css === "function") {
    return self.ResumeProAntdPrefix;
  }
  if (typeof globalThis !== "undefined" && globalThis?.ResumeProAntdPrefix && typeof globalThis.ResumeProAntdPrefix.css === "function") {
    return globalThis.ResumeProAntdPrefix;
  }
  return null;
}

export function antdCss(node, selector, env) {
  return resolveAntdPrefixApi(node, env)?.css?.(node, selector) ?? selector;
}

export function antdHas(el, name, env) {
  const api = resolveAntdPrefixApi(el, env);
  if (api && typeof api.has === "function") return Boolean(api.has(el, name));
  return Boolean(el?.classList?.contains?.(name));
}

export function antdRefresh(node, env) {
  resolveAntdPrefixApi(node, env)?.prefixes?.(node, { fresh: true });
}

export function antdPeriodLabels(root, env) {
  if (!root || typeof root.querySelectorAll !== "function") return [];
  return Array.from(root.querySelectorAll(antdCss(root, ANTD_PERIOD_LABEL, env)))
    .filter((label) => label.parentElement === root);
}

export function isAntdPeriodRoot(root, env) {
  return Boolean(
    root
    && safeMatches(root, antdCss(root, ANTD_PERIOD_PICKER, env))
    && antdPeriodLabels(root, env).length === 2
  );
}

function periodText(label) {
  const text = trimText(label?.textContent).replace(/\s+/g, "");
  return /^\d{4}-\d{2}$/.test(text) ? text : "";
}

export function antdPeriodRoot(entry, env) {
  const root = entry?.root;
  return isAntdPeriodRoot(root, env) ? root : null;
}

export function antdPeriodShown(entry, env) {
  const root = antdPeriodRoot(entry, env);
  if (!root) return "";
  const index = (entry?.binding?.rangePart || entry?.rangePart) === "结束" ? 1 : 0;
  return periodText(antdPeriodLabels(root, env)[index]);
}

export function isAntdDateDisabled(root, node, env) {
  if (isDisabledControl(root) || isDisabledControl(node)) return true;
  const disabledSel = antdCss(root, ".ant-picker-disabled, .ant-calendar-picker-disabled, .ant-date-picker-disabled", env);
  if (safeMatches(root, disabledSel) || Boolean(safeClosest(node, disabledSel))) return true;
  const inputs = Array.from(root.querySelectorAll('input:not([type="hidden"])'));
  return inputs.length > 0 && inputs.every((input) => input.disabled || antdHas(input, "ant-input-disabled", env));
}

export function isAntdDatePopup(popup, env) {
  if (!isElementNode(popup)) return false;
  if (antdHas(popup, ANTD_PICKER_DROPDOWN_HIDDEN, env)) return false;
  return safeMatches(popup, antdCss(popup, ANTD_DATE_POPUP_CONTAINERS, env));
}

/**
 * AntD 3 / ant-design-vue 1.x calendars mirror typed dates from `.ant-calendar-input`
 * (or custom-prefixed `.<prefix>-calendar-input` inside `.<prefix>-calendar`)
 * into the calendar grid asynchronously before Enter commits.
 * @param {Element} input
 */
export function isAntdCalendarFollowsTyping(input) {
  if (!input?.classList) return false;
  return Array.from(input.classList).some((token) => {
    const prefix = /^([A-Za-z][\w-]*)-calendar-input$/.exec(token)?.[1];
    return Boolean(prefix && safeClosest(input, `.${prefix}-calendar`));
  });
}

/**
 * Strictly read-only detection of AntD date, range, and period-month pickers:
 * - `.ant-date-picker-period-month` (with 2 `:scope > .ant-date-picker-period-month-label` children)
 * - `.ant-picker` (AntD 4/5/6 single & `.ant-picker-range`)
 * - `.ant-calendar-picker` (AntD 3 / ant-design-vue 1.x single & `.ant-calendar-range-picker-input` range)
 *
 * @param {Element} node
 * @param {Record<string, any>} [env]
 */
export function detectAntdDate(node, env = {}) {
  if (!isElementNode(node)) return null;
  if (isForbiddenControl(node, { includeDisabled: false })) return null;
  if (safeClosest(node, antdCss(node, ANTD_DATE_POPUP_CONTAINERS, env))) return null;

  const periodCandidate = safeClosest(node, antdCss(node, ANTD_PERIOD_PICKER, env));
  if (periodCandidate && isAntdPeriodRoot(periodCandidate, env)) {
    return {
      root: periodCandidate,
      kind: "date",
      evidence: "owned-structure",
      disabled: isAntdDateDisabled(periodCandidate, node, env),
      multiple: false,
      pickerType: "period",
      calendarVariant: "period"
    };
  }

  const pickerRoot = safeClosest(node, antdCss(node, ANTD_PICKER_SELECTOR, env));
  if (pickerRoot) {
    return {
      root: pickerRoot,
      kind: "date",
      evidence: "owned-structure",
      disabled: isAntdDateDisabled(pickerRoot, node, env),
      multiple: false,
      pickerType: "antd",
      calendarVariant: "picker"
    };
  }

  const calendarRoot = safeClosest(node, antdCss(node, ANTD_CALENDAR_PICKER, env));
  if (calendarRoot) {
    const rangeInputSel = antdCss(calendarRoot, ANTD_CALENDAR_RANGE_INPUT, env);
    const isRange = safeMatches(node, rangeInputSel) || Boolean(calendarRoot.querySelector(rangeInputSel));
    return {
      root: calendarRoot,
      kind: "date",
      evidence: "owned-structure",
      disabled: isAntdDateDisabled(calendarRoot, node, env),
      multiple: false,
      pickerType: "generic",
      calendarVariant: isRange ? "calendar-range" : "calendar-single"
    };
  }

  return null;
}

export function readAntdDate(detection, env = {}) {
  const root = detection?.root;
  if (!root?.isConnected) return null;
  if (detection.pickerType === "period" || isAntdPeriodRoot(root, env)) {
    return antdPeriodLabels(root, env).map(periodText).filter(Boolean);
  }
  const inputs = Array.from(root.querySelectorAll('input:not([type="hidden"])'));
  return inputs.map((input) => trimText(input.value)).filter(Boolean);
}

/**
 * Close an rc-picker dropdown by blurring its input (never Esc, which bubbles
 * to enclosing AntD Modals). Dispatches synthetic `focusout` when the page lacks
 * window focus so React's onBlur fires.
 */
export function leaveAntdPicker(el, blurFn) {
  if (!el) return;
  let left = false;
  const seen = () => { left = true; };
  el.addEventListener("focusout", seen, true);
  try {
    if (typeof blurFn === "function") blurFn(el);
    else el.blur?.();
  } finally {
    el.removeEventListener("focusout", seen, true);
  }
  const View = el.ownerDocument?.defaultView;
  if (!left && View?.FocusEvent && el.ownerDocument.activeElement !== el) {
    el.dispatchEvent(new View.FocusEvent("focusout", { bubbles: true }));
  }
}

export async function antDatePick(ctx, raw, popup, h, range = false, env) {
  const find = (node, selector) => node.querySelector(antdCss(node, selector, env));
  const helpers = h.helpers;
  const timeoutMs = h.timeoutMs ?? 2000;
  if (popup.querySelectorAll(antdCss(popup, ".ant-picker-panel", env)).length !== (range ? 2 : 1)) {
    return { reason: "unsupported_control" };
  }
  const mode = find(popup, ".ant-picker-month-panel")
    ? "month"
    : find(popup, ".ant-picker-year-panel")
      ? "year"
      : "date";
  const expected = mode === "year"
    ? String(helpers?.numericDateText?.(raw) ?? raw).match(/^\s*(\d{4})(?:年|\b)/)?.[1]
    : helpers?.normalizeDateValue?.(raw, mode);
  if (!expected || !(mode === "year" ? /^\d{4}$/ : mode === "month" ? /^\d{4}-\d{2}$/ : /^\d{4}-\d{2}-\d{2}$/).test(expected)) {
    return { reason: "invalid_date" };
  }
  const year = Number(expected.slice(0, 4));
  if (year < 1900 || year > 2100) return { reason: "invalid_date" };
  const take = async (node, committing = false) => {
    if (!node || node.disabled || safeClosest(node, antdCss(node, ".ant-picker-cell-disabled", env))) {
      return "no_option_match";
    }
    return h.click(node.querySelector?.(antdCss(node, ".ant-picker-cell-inner", env)) || node, ctx, committing);
  };
  if (mode !== "year") {
    const why = await take(find(popup, ".ant-picker-year-btn"));
    if (why) return { reason: why };
    const panel = await h.waitUntil(ctx, popup, () => find(popup, ".ant-picker-year-panel"), Boolean);
    if (panel.reason) return { reason: panel.reason };
  }
  let selected = false;
  const started = nowMs();
  for (let step = 0; step < 24 && nowMs() - started < timeoutMs; step += 1) {
    const panel = find(popup, ".ant-picker-year-panel");
    if (!panel) return { reason: "selection_not_committed" };
    const cell = panel.querySelector(`td[title="${year}"]`);
    if (cell) {
      const why = await take(cell, mode === "year");
      if (why) return { reason: why };
      selected = true;
      break;
    }
    const years = Array.from(panel.querySelectorAll("td[title]")).map((node) => Number(node.title)).filter(Number.isFinite);
    if (!years.length) return { reason: "selection_not_committed" };
    const previous = panel.textContent;
    const navSel = year < Math.min(...years)
      ? ".ant-picker-header-super-prev-btn"
      : ".ant-picker-header-super-next-btn";
    const why = await take(find(panel, navSel));
    if (why) return { reason: why };
    const changed = await h.waitUntil(ctx, popup, () => panel.textContent, (text) => text !== previous);
    if (changed.reason) return { reason: changed.reason };
  }
  if (!selected) return { reason: "verification_timeout" };
  if (mode === "year") return { expected, mode };
  const leftYear = await h.waitUntil(ctx, popup, () => find(popup, ".ant-picker-year-panel"), (panel) => !panel);
  if (leftYear.reason) return { reason: leftYear.reason };
  if (mode === "date" && !find(popup, ".ant-picker-month-panel")) {
    const why = await take(find(popup, ".ant-picker-month-btn"));
    if (why) return { reason: why };
    const month = await h.waitUntil(ctx, popup, () => find(popup, ".ant-picker-month-panel"), Boolean);
    if (month.reason) return { reason: month.reason };
  }
  const monthCell = find(popup, `.ant-picker-month-panel td[title="${expected.slice(0, 7)}"]`);
  const monthWhy = await take(monthCell, mode === "month");
  if (monthWhy) return { reason: monthWhy };
  if (mode === "date") {
    const day = await h.waitUntil(
      ctx,
      popup,
      () => find(popup, `.ant-picker-date-panel td.ant-picker-cell-in-view[title="${expected}"]`)
        || find(popup, `.ant-picker-date-panel td[title="${expected}"]`),
      Boolean
    );
    if (day.reason) return { reason: day.reason };
    const why = await take(day.value, true);
    if (why) return { reason: why };
  }
  return { expected, mode };
}

export async function antDate(ctx, raw, h, env) {
  const doc = ctx.el.ownerDocument;
  if (!doc?.querySelectorAll) return { reason: "unsupported_control" };
  const dropdownSel = antdCss(doc, ANTD_PICKER_DROPDOWN, env);
  const before = ctx.popupsBefore || new Set(Array.from(doc.querySelectorAll(dropdownSel)).filter(h.visible));
  const reason = h.click(ctx.el, ctx);
  if (reason) return { reason };
  const opened = await h.waitUntil(ctx, doc.documentElement, () => {
    const all = Array.from(doc.querySelectorAll(antdCss(doc, ANTD_PICKER_DROPDOWN, env))).filter(h.visible);
    const added = all.filter((node) => !before.has(node));
    return added.length === 1 ? added[0] : ctx.alreadyOpen && all.length === 1 ? all[0] : null;
  }, (popup) => Boolean(popup));
  if (opened.reason) return { reason: opened.reason };
  const popup = opened.value;
  ctx.observed = { library: "antd", popupRole: "calendar" };
  const timed = Boolean(popup.querySelector(antdCss(popup, ".ant-picker-time-panel", env)));
  const range = Boolean(safeClosest(ctx.el, antdCss(ctx.el, ANTD_PICKER_RANGE_SELECTOR, env)));
  const picked = timed
    ? { reason: "unsupported_control", typeText: !range }
    : await antDatePick(ctx, raw, popup, h, false, env).catch(() => ({ reason: "operation_failed" }));
  if (picked.reason && !before.has(popup) && !h.stop(ctx) && popup.isConnected && h.visible(popup)) {
    const gone = () => !popup.isConnected || !h.visible(popup);
    leaveAntdPicker(ctx.el, h.blur);
    const leaving = await h.waitUntil(
      ctx,
      doc.documentElement,
      () => gone() || Array.from(popup.classList).some((token) => /-leave$/.test(token)),
      Boolean,
      100
    );
    if (leaving.reason === "verification_timeout" && !h.stop(ctx)) leaveAntdPicker(ctx.el, h.blur);
    await h.waitUntil(ctx, doc.documentElement, gone, Boolean, 600);
  }
  if (picked.typeText && (h.stop(ctx) || ctx.el.readOnly)) return { reason: h.stop(ctx) || picked.reason };
  return picked;
}

export async function antRange(ctx, want, boxes, h, deps = {}, env) {
  const doc = ctx.el.ownerDocument;
  const dropdowns = () => Array.from(doc.querySelectorAll(antdCss(doc, ANTD_PICKER_DROPDOWN, env))).filter(h.visible);
  const before = ctx.popupsBefore || new Set(dropdowns());
  const active = (box) => doc.activeElement === box || antdHas(box.parentElement, "ant-picker-input-active", env);
  const showsDate = typeof deps.showsDate === "function" ? deps.showsDate : () => false;
  let popup = null;
  const picked = await (async () => {
    for (const index of [0, 1]) {
      if (!want[index]) continue;
      if (index && popup && !h.visible(popup) && showsDate(boxes[index], want[index])) continue;
      if (!popup || !h.visible(popup) || !active(boxes[index])) {
        h.focus(boxes[index]);
        const reason = h.click(boxes[index], ctx);
        if (reason) return { reason };
        const opened = await h.waitUntil(ctx, doc.documentElement, () => {
          const all = dropdowns();
          const added = all.filter((node) => !before.has(node));
          const shown = popup && h.visible(popup)
            ? popup
            : added.length === 1
              ? added[0]
              : ctx.alreadyOpen && all.length === 1
                ? all[0]
                : null;
          return shown && active(boxes[index]) ? shown : null;
        }, Boolean);
        if (opened.reason) return { reason: opened.reason };
        popup = opened.value;
        ctx.observed = { library: "antd", popupRole: "calendar" };
      }
      if (popup.querySelector(antdCss(popup, ".ant-picker-time-panel", env))) return { reason: "unsupported_control" };
      const one = await antDatePick(ctx, `${want[index].y}-${pad2(want[index].m)}-${pad2(want[index].d || 1)}`, popup, h, true, env);
      if (one.reason) return one;
      if (index === 0 && want[1]) {
        const turned = await h.waitUntil(ctx, doc.documentElement, () => !h.visible(popup) || active(boxes[1]), Boolean);
        if (turned.reason) return { reason: turned.reason === "verification_timeout" ? "selection_not_committed" : turned.reason };
      }
    }
    if (!(want[0] && want[1]) && h.visible(popup)) {
      await h.waitUntil(
        ctx,
        doc.documentElement,
        () => !h.visible(popup) || boxes.some((box) => box !== ctx.el && active(box)),
        Boolean,
        300
      );
      return { leave: true };
    }
    const closed = await h.waitUntil(ctx, doc.documentElement, () => !popup.isConnected || !h.visible(popup), Boolean);
    return closed.reason ? { reason: closed.reason === "verification_timeout" ? "selection_not_committed" : closed.reason } : {};
  })().catch(() => ({ reason: "operation_failed" }));

  if ((picked.reason || picked.leave) && popup && !before.has(popup) && !h.stop(ctx) && popup.isConnected && h.visible(popup)) {
    let focused = boxes.find((box) => doc.activeElement === box) || ctx.el;
    const gone = () => !popup.isConnected || !h.visible(popup);
    leaveAntdPicker(focused, h.blur);
    const leaving = await h.waitUntil(
      ctx,
      doc.documentElement,
      () => gone() || Array.from(popup.classList).some((token) => /-leave$/.test(token)),
      Boolean,
      100
    );
    if (leaving.reason === "verification_timeout" && !h.stop(ctx)) {
      focused = boxes.find((box) => doc.activeElement === box) || focused;
      leaveAntdPicker(focused, h.blur);
    }
    await h.waitUntil(ctx, doc.documentElement, gone, Boolean, 600);
  }
  return picked.reason ? picked : { open: Boolean(popup?.isConnected && h.visible(popup)) };
}

export async function pickAntdPeriod(ctx, raw, h, deps = {}, env) {
  const root = antdPeriodRoot(ctx.entry, env);
  if (!root) return { reason: "unsupported_control" };
  const doc = root.ownerDocument;
  const leaveCalendar = deps.leaveCalendar;
  const label = (index) => antdPeriodLabels(antdPeriodRoot(ctx.entry, env) || root, env)[index];
  const own = (ctx.entry.binding?.rangePart || ctx.entry.rangePart) === "结束" ? 1 : 0;
  const other = 1 - own;
  const part = (index) => (index ? "结束" : "开始");
  const month = (text, index) => {
    const one = h.helpers.rangeDateValue?.(String(text ?? ""), part(index)) ?? text;
    const value = h.helpers.normalizeDateValue?.(String(one ?? "").trim(), "month") ?? "";
    return /^\d{4}-\d{2}$/.test(value) ? value : "";
  };
  const want = [];
  want[own] = month(raw, own);
  if (!want[own]) {
    const rawSide = h.helpers.rangeDateValue?.(String(raw ?? ""), part(own)) ?? raw;
    return { reason: isPresentDate(rawSide, h.helpers) ? "no_option_match" : "invalid_date" };
  }
  const partner = ctx.options.range?.entry?.root === root ? ctx.options.range : null;
  want[other] = partner?.value != null ? month(partner.value, other) : month(raw, other) !== want[own] ? month(raw, other) : "";
  if (want[0] && want[1] && want[0] > want[1]) return { reason: "invalid_date" };
  const panels = () => Array.from(doc.querySelectorAll(antdCss(doc, ANTD_PERIOD_DROPDOWN, env)))
    .filter((layer) => h.visible(layer) && layer.querySelector(antdCss(layer, ".ant-date-picker-period-month-panel", env)));
  const lists = (layer) => Array.from(layer.querySelectorAll(antdCss(layer, ".ant-date-picker-period-month-panel-list", env)));
  const itemIn = (list, text) => Array.from(list?.querySelectorAll(antdCss(list, ".ant-date-picker-period-month-panel-list-item", env)) || [])
    .filter((item) => trimText(item.textContent) === text);
  ctx.observed = { ...ctx.observed, popupRole: "calendar" };
  const failWith = async (reason) => {
    if (!h.stop(ctx) && typeof leaveCalendar === "function") {
      for (const layer of panels()) await leaveCalendar(ctx, ctx.el, root, layer, h);
    }
    return { reason };
  };
  let autoOpened = null;
  let pickedStart = false;
  for (const index of [0, 1]) {
    if (!want[index] || periodText(label(index)) === want[index]) {
      autoOpened = null;
      continue;
    }
    let layer = autoOpened && autoOpened.isConnected && h.visible(autoOpened) ? autoOpened : null;
    if (!layer && index === 1 && pickedStart && panels().length === 1) layer = panels()[0];
    if (!layer) {
      const before = new Set(panels());
      const reason = h.click(label(index), ctx);
      if (reason) return { reason };
      const opened = await h.waitUntil(
        ctx,
        doc.documentElement,
        () => {
          const fresh = panels().filter((item) => !before.has(item));
          return fresh.length === 1 ? fresh[0] : null;
        },
        Boolean,
        1500
      );
      if (opened.reason) return await failWith(opened.reason === "verification_timeout" ? "options_not_rendered" : opened.reason);
      layer = opened.value;
    }
    ctx.popup = layer;
    const [year, mm] = want[index].split("-");
    const years = itemIn(lists(layer)[0], year);
    if (years.length !== 1) {
      if (typeof leaveCalendar === "function") await leaveCalendar(ctx, ctx.el, root, layer, h);
      return { reason: "no_option_match" };
    }
    years[0].scrollIntoView?.({ block: "nearest" });
    let reason = h.click(years[0], ctx, true);
    if (reason) return await failWith(reason);
    const months = await h.waitUntil(
      ctx,
      doc.documentElement,
      () => {
        const found = itemIn(lists(layer)[1], mm);
        return found.length === 1 ? found[0] : null;
      },
      Boolean,
      1500
    );
    if (months.reason) {
      if (typeof leaveCalendar === "function") await leaveCalendar(ctx, ctx.el, root, layer, h);
      return { reason: months.reason === "verification_timeout" ? "no_option_match" : months.reason };
    }
    months.value.scrollIntoView?.({ block: "nearest" });
    reason = h.click(months.value, ctx, true);
    if (reason) return await failWith(reason);
    const shown = await h.waitUntil(ctx, doc.documentElement, () => periodText(label(index)) === want[index], Boolean, 1500);
    if (shown.reason) return await failWith(shown.reason === "verification_timeout" ? "selection_not_committed" : shown.reason);
    if (index === 0) pickedStart = true;
    const pickedAt = Date.now();
    const next = index === 0
      ? await h.waitUntil(
        ctx,
        doc.documentElement,
        () => {
          const open = panels();
          return Date.now() - pickedAt >= 200 && open.length === 1 ? open[0] : null;
        },
        Boolean,
        600
      )
      : { reason: "none" };
    autoOpened = next.reason ? null : next.value;
  }
  if (typeof leaveCalendar === "function") {
    for (const layer of panels()) await leaveCalendar(ctx, ctx.el, root, layer, h);
  }
  return { accepted: () => periodText(label(own)) === want[own] };
}

// Generated from src/controls/index.js by npm run build:controls. Do not edit.
(function (scope, nodeRequire) {
"use strict";
(() => {
  var __defProp = Object.defineProperty;
  var __export = (target, all) => {
    for (var name in all)
      __defProp(target, name, { get: all[name], enumerable: true });
  };

  // src/controls/core/calendar.js
  var CN_MONTHS = Object.freeze([
    "一",
    "二",
    "三",
    "四",
    "五",
    "六",
    "七",
    "八",
    "九",
    "十",
    "十一",
    "十二"
  ]);
  var YEAR_RANGE = /^\d{4}(?:\s*年)?\s*[-–~至]\s*\d{4}(?:\s*年)?$/;
  var OTHER_MONTH_CLASS = /(?:prev|last|next|other|pre)[-_]?month|disabled|outside|out-of/i;
  var DEFAULT_CALENDAR_CELL = 'td, [role="gridcell"]';
  var DEFAULT_DISABLED_CELL = ".disabled";
  var TIME_COLUMN_TOKEN = /(?:^|[\s_-])(?:time|hour|minute|second)(?:$|[\s_-])/i;
  var DATE_TOKEN = /(?:^|[\s_-])(?:date|calendar|day)(?:$|[\s_-])/i;
  var SELECTED_TOKEN = /(?:^|[-_])selected(?:$|[-_])/i;
  var CALENDAR_CLASS = /(?:^|[-_])(?:date|calendar|datepicker|daterange)(?:$|[-_])|date-?picker/i;
  var COMPONENT_NOUN_STEM = /^(?:calendar\d*|date|picker\d*|panel|overlay|modal|dialog|popup|dropdown|input|range|form|menu|select|wrapper|body|header|footer|table|cell|row|col|content|container|btn|icon)$/;
  function trimText(value) {
    return String(value ?? "").replace(/\s+/g, " ").trim();
  }
  function pad2(value) {
    return String(value).padStart(2, "0");
  }
  function yearOf(text) {
    const hit = /^(\d{4})\s*年?$/.exec(trimText(text));
    return hit ? Number(hit[1]) : 0;
  }
  function monthOf(text) {
    const value = trimText(text);
    const number = /^(\d{1,2})\s*月$/.exec(value);
    const chinese = /^(十一|十二|[一二三四五六七八九十])月$/.exec(value);
    return number ? Number(number[1]) : chinese ? CN_MONTHS.indexOf(chinese[1]) + 1 : 0;
  }
  function yearMonthOf(text) {
    const hit = /^(\d{4})\s*年\s*(\d{1,2})\s*月$/.exec(trimText(text));
    return hit && Number(hit[2]) >= 1 && Number(hit[2]) <= 12 ? { y: Number(hit[1]), m: Number(hit[2]) } : null;
  }
  function shownDate(text, mode) {
    const hit = /(\d{4})\s*(?:[-/.年]\s*(\d{1,2})\s*(?:[-/.月]\s*(\d{1,2}))?)?/.exec(String(text || ""));
    if (!hit) return "";
    if (mode === "year") return hit[1];
    if (!hit[2]) return "";
    if (mode === "month") return `${hit[1]}-${pad2(hit[2])}`;
    return hit[3] ? `${hit[1]}-${pad2(hit[2])}-${pad2(hit[3])}` : "";
  }
  function dateTarget(raw, helpers) {
    const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(helpers.normalizeDateValue(raw, "date"));
    if (day) return { y: Number(day[1]), m: Number(day[2]), d: Number(day[3]) };
    const month = /^(\d{4})-(\d{2})$/.exec(helpers.normalizeDateValue(raw, "month"));
    if (month) return { y: Number(month[1]), m: Number(month[2]), d: null };
    const year = yearOf(raw);
    return year ? { y: year, m: null, d: null } : null;
  }
  function isPresentDate(text, helpers) {
    const value = trimText(text);
    return helpers?.isPresentDate?.(value) ?? /^(?:至今|至今在读|今|现在|present|now|till now|to date)$/i.test(value);
  }
  function dateHint(ctx) {
    return [
      ctx?.entry?.binding?.label,
      ctx?.el?.getAttribute?.("placeholder"),
      ctx?.el?.getAttribute?.("aria-label")
    ].filter(Boolean).join(" ");
  }
  function calendarGrid(nodes, infer = false) {
    const days = nodes.filter((el) => /^(?:0?[1-9]|[12]\d|3[01])$/.test(trimText(el.textContent)));
    const months = nodes.filter((el) => monthOf(el.textContent));
    let years = nodes.filter((el) => yearOf(el.textContent));
    if (infer && years.length >= 6) {
      const numbers = years.filter((el) => !trimText(el.textContent).endsWith("年"));
      if (numbers.length === years.length - 1) years = numbers;
      else if (years.length > 6) {
        const parent = years[1].parentElement;
        const group = parent.childElementCount === 1 ? parent.parentElement : parent;
        const cells = years.filter((el) => group.contains(el));
        const edge = [years[0], years.at(-1)].find((el) => !group.contains(el));
        if (edge && cells.length === years.length - 1) {
          const year = yearOf(edge.textContent);
          if (cells.some((el) => yearOf(el.textContent) === year)) years = cells;
        }
      }
    }
    const mode = days.length >= 28 ? "date" : months.length >= 12 ? "month" : years.length >= 6 ? "year" : "";
    if (!infer) return { days, months, years, mode };
    if (mode === "date" && days.length >= nodes.length * 0.6 && new Set(days.map((el) => Number(el.textContent))).size >= 28 && (years.length === 1 && months.length === 1 || nodes.some((el) => yearMonthOf(el.textContent)))) {
      return { days, months: [], years: [], mode };
    }
    if (mode === "month" && new Set(months.map((el) => monthOf(el.textContent))).size === 12) {
      return { days: [], months, years: [], mode };
    }
    if (mode === "year" && years.length >= nodes.length * 0.6 && new Set(years.map((el) => yearOf(el.textContent))).size >= 6 && years.every((el) => /^(?:19|20|21)/.test(trimText(el.textContent)))) {
      return { days: [], months: [], years, mode };
    }
    return null;
  }
  function normalizeNavClassString(rawClass) {
    const tokens = String(rawClass || "").trim().split(/\s+/).filter(Boolean);
    const normalized = tokens.map((token) => {
      const dashed = token.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
      const parts = dashed.split(/[-_]+/).filter(Boolean);
      if (parts.length >= 2) {
        const second = parts[1];
        const third = parts[2] || "";
        const isPickerComponent = (second === "month" || second === "year") && /^picker\d*$/.test(third);
        if (COMPONENT_NOUN_STEM.test(second) || isPickerComponent) {
          return parts.slice(1).join("-");
        }
      }
      return dashed;
    });
    return normalized.join(" ");
  }
  function parseGenericCalendarNav(el, inferredCells = []) {
    const cls = normalizeNavClassString(el.getAttribute("class"));
    const dir = /prev|last|left/.test(cls) ? -1 : /next|right/.test(cls) ? 1 : 0;
    const level = /year|decade|super|d-arrow|double/.test(cls) ? "year" : /month|arrow/.test(cls) ? "month" : "";
    if (!dir || !level || inferredCells.some((cell) => el.contains(cell))) return null;
    return { el, dir, level };
  }
  function parseCalendarView(layer, h, hooks = {}) {
    const cellSelector = hooks.cellSelector || DEFAULT_CALENDAR_CELL;
    const disabledSelector = hooks.disabledCellSelector || DEFAULT_DISABLED_CELL;
    const parseNav = typeof hooks.parseNavButton === "function" ? hooks.parseNavButton : parseGenericCalendarNav;
    const visible = typeof h?.visible === "function" ? h.visible : () => true;
    const hasText = (el) => Boolean(trimText(el.textContent));
    const leaves = Array.from(layer.querySelectorAll("*")).filter(
      (el) => visible(el) && hasText(el) && !Array.from(el.children).some(hasText)
    );
    const inCell = (el) => {
      const cell = el.closest(cellSelector);
      return Boolean(cell && cell !== layer && layer.contains(cell));
    };
    const inTimeColumn = (el) => {
      for (let node = el; node && node !== layer; node = node.parentElement) {
        const cls = node.getAttribute("class") || "";
        if (TIME_COLUMN_TOKEN.test(cls) && !DATE_TOKEN.test(cls)) return true;
      }
      return false;
    };
    const otherMonth = (el) => {
      for (let node = el; node && node !== layer; node = node.parentElement) {
        if (OTHER_MONTH_CLASS.test(String(node.getAttribute?.("class") || ""))) return true;
        if (node.matches?.(cellSelector)) return false;
      }
      return false;
    };
    const inside = [];
    const outside = [];
    for (const el of leaves) (inCell(el) ? inside : outside).push(el);
    const marked = calendarGrid(inside);
    const candidates = marked.mode ? outside : outside.filter((el) => !inTimeColumn(el));
    const inferred = !marked.mode && calendarGrid(candidates, true);
    const inferredCells = inferred ? [...inferred.days, ...inferred.months, ...inferred.years] : [];
    const headings = candidates.filter((el) => !inferredCells.includes(el));
    const headYear = headings.find((el) => yearOf(el.textContent));
    const headMonth = headings.find((el) => monthOf(el.textContent));
    const headBoth = headYear || headMonth ? null : yearMonthOf(headings.find((el) => yearMonthOf(el.textContent))?.textContent);
    const disabledCell = (el) => {
      for (let node = el; node && node !== layer; node = node.parentElement) {
        if (node.getAttribute?.("aria-disabled") === "true" || node.hasAttribute?.("disabled") || disabledSelector && node.matches?.(disabledSelector)) return true;
        if (node.matches?.(cellSelector)) return false;
      }
      return false;
    };
    const cells = (nodes, read) => nodes.map((el) => ({ value: read(el.textContent), node: el, disabled: disabledCell(el) }));
    const pickedCell = (el) => {
      for (let node = el; node && node !== layer; node = node.parentElement) {
        if (node.getAttribute?.("aria-selected") === "true" || String(node.getAttribute?.("class") || "").split(/\s+/).some((token) => SELECTED_TOKEN.test(token))) return true;
        if (node.matches?.(cellSelector)) return false;
      }
      return false;
    };
    const buttons = Array.from(layer.querySelectorAll("[class]")).filter((el) => visible(el) && !inCell(el)).map((el) => parseNav(el, inferredCells)).filter(Boolean);
    const noYear = !headYear && !headBoth?.y && !buttons.some((button) => button.level === "year");
    const hasYearRange = headings.some((el) => YEAR_RANGE.test(trimText(el.textContent)));
    const plainMonths = inferred?.mode === "month" && noYear;
    const plainYears = inferred?.mode === "year" && noYear && !hasYearRange;
    const grid = inferred && !plainMonths && !plainYears ? inferred : marked;
    const input = Array.from(layer.querySelectorAll("input")).find(
      (el) => visible(el) && !el.readOnly && !el.disabled && (/(^|[-_])(?:calendar|date)[-_]?input/i.test(String(el.className || "")) || /^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}$/.test(trimText(el.value)))
    );
    const days = cells(grid.days.filter((el) => !otherMonth(el)), Number);
    return {
      mode: grid.mode,
      years: cells(grid.years, yearOf),
      months: cells(grid.months, monthOf),
      dayCells: grid.days.length,
      days: days.filter((cell) => !cell.disabled),
      picked: days.filter((cell) => pickedCell(cell.node)).map((cell) => cell.value),
      headYear: headYear ? yearOf(headYear.textContent) : headBoth?.y || 0,
      headYearNode: headYear || null,
      hasYearRange,
      headMonth: headMonth ? monthOf(headMonth.textContent) : headBoth?.m || 0,
      headMonthNode: headMonth || null,
      head: headings.map((el) => trimText(el.textContent)).join("|"),
      button: (level, dir) => buttons.find((button) => button.level === level && button.dir === dir)?.el || null,
      input
    };
  }
  function rangePanels(layer, h) {
    const visible = typeof h?.visible === "function" ? h.visible : () => true;
    const tables = Array.from(layer.querySelectorAll("table")).filter((table) => visible(table));
    if (tables.length !== 2) return null;
    const panelOf = (table, other) => {
      let node = table;
      while (node.parentElement && node.parentElement !== layer && !node.parentElement.contains(other)) {
        node = node.parentElement;
      }
      return node;
    };
    return [panelOf(tables[0], tables[1]), panelOf(tables[1], tables[0])];
  }

  // src/controls/core/dom.js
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
  function trim(value) {
    return String(value ?? "").replace(/\s+/g, " ").trim();
  }
  function defaultShown(node, isExtraHidden = null) {
    for (let current = node; current; current = current.parentElement) {
      if (current.hidden || current.getAttribute?.("aria-hidden") === "true" || typeof isExtraHidden === "function" && isExtraHidden(current)) {
        return false;
      }
      const css = current.ownerDocument?.defaultView?.getComputedStyle?.(current);
      if (css && (css.display === "none" || css.visibility === "hidden")) return false;
    }
    return true;
  }
  function visibleLabelText(label, shown = defaultShown, skip = "") {
    const walker = label.ownerDocument.createTreeWalker(label, 4);
    let text = "";
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (skip && safeClosest(parent, skip)) continue;
      if (shown(parent) && (shown === defaultShown || defaultShown(parent))) text += node.data;
    }
    return trim(text);
  }
  var NOT_VALUE_TOKEN = /(?:^|[-_])(?:title|placeholder)$/i;
  var ARIA_POPUP_CONTENT = '[role="listbox"], [role="tree"], [role="menu"], [role="option"], [role="treeitem"], [role="menuitem"]';
  function innerPopup(node, root, el) {
    const frame = el?.closest?.("label");
    if (!frame || !root.contains(frame) || node === root || !root.contains(node) || node.contains(frame) || frame.contains(node)) {
      return false;
    }
    for (let current = node; current && current !== root; current = current.parentElement) {
      if (current.ownerDocument?.defaultView?.getComputedStyle?.(current)?.position === "fixed") return true;
    }
    return false;
  }
  function shownText(root, el, { ariaSelection = false, shown = defaultShown, extraSkipSelector = "" } = {}) {
    if (!root?.ownerDocument) return "";
    const parts = [];
    const notValue = (node) => {
      for (let current = node; current && current !== root.parentElement; current = current.parentElement) {
        if (!ariaSelection && current.tagName === "LABEL" && !(el && current.contains(el))) return true;
        if (ariaSelection && safeMatches(current, ARIA_POPUP_CONTENT)) return true;
        if (String(current.getAttribute?.("class") || "").split(/\s+/).some((token) => NOT_VALUE_TOKEN.test(token))) {
          return true;
        }
        if (extraSkipSelector && safeMatches(current, extraSkipSelector)) return true;
        if (innerPopup(current, root, el)) return true;
      }
      return false;
    };
    const walker = root.ownerDocument.createTreeWalker(root, 4);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (parent && !["SCRIPT", "STYLE", "TEMPLATE"].includes(parent.tagName) && trim(node.data) && shown(parent) && !notValue(parent)) {
        parts.push(trim(node.data));
      }
    }
    return trim(parts.join(" "));
  }
  var DIALOG_WORD = /^(?:modal|dialog|drawer)$/i;
  var PREFIXED_DIALOG = /^[A-Z][a-z]*(?:Modal|Dialog|Drawer)$/;
  var DIALOG_PART = /^(?:wrap|wrapper|container|root|mask|content|body|box|panel|paper|inner|main|layer|popup)$/i;
  var HASH_PART = /^(?=.*\d|.[^A-Z]*[A-Z])(?![A-Za-z][a-z]+(?:[A-Z][a-z]+)+$)[A-Za-z0-9]{1,10}$/;
  function dialogWord(token) {
    const parts = token.split(/[-_]+/).filter(Boolean);
    const at = parts.findIndex((part) => DIALOG_WORD.test(part) || PREFIXED_DIALOG.test(part));
    const next = parts[at + 1];
    return at >= 0 && (next === void 0 || DIALOG_PART.test(next) || HASH_PART.test(next)) ? parts[at] : "";
  }
  function dialogOf(node, { dialogSelector = "", expandSelector = null } = {}) {
    const body = node?.ownerDocument?.body;
    const View = node?.ownerDocument?.defaultView;
    const floating = (el) => {
      for (let current = el; current && current !== body; current = current.parentElement) {
        if (View?.getComputedStyle?.(current)?.position === "fixed") return true;
      }
      return false;
    };
    for (let current = node?.parentElement; current && current !== body; current = current.parentElement) {
      const sel = dialogSelector ? typeof expandSelector === "function" ? expandSelector(current, dialogSelector) : dialogSelector : "";
      if (sel && safeMatches(current, sel)) return current;
      const words = String(current.getAttribute?.("class") || "").split(/\s+/).map(dialogWord).filter(Boolean);
      if (words.some((word) => !/drawer$/i.test(word)) || words.length && floating(current)) return current;
    }
    return null;
  }
  function visibleDialogs(info, h, { dialogSelector = "", expandSelector = null } = {}) {
    const doc = info.el.ownerDocument;
    const selector = dialogSelector ? typeof expandSelector === "function" ? expandSelector(doc, dialogSelector) : dialogSelector : 'dialog, [role="dialog"], [role="alertdialog"], [aria-modal="true"], .modal';
    const candidates = doc.querySelectorAll(
      `${selector}, [class*="modal" i], [class*="dialog" i], [class*="drawer" i]`
    );
    return Array.from(candidates).filter(
      (node) => !node.contains(info.root) && (safeMatches(node, selector) || node.firstElementChild && doc.defaultView?.getComputedStyle?.(node)?.position === "fixed" && dialogOf(node.firstElementChild, { dialogSelector, expandSelector }) === node) && h.visible(node)
    );
  }
  function pressSpot(root, dialog) {
    for (let current = root.parentElement; current && dialog.contains(current); current = current.parentElement) {
      if (!safeMatches(
        current,
        'input, textarea, select, button, a[href], label, summary, [role="button"], [role="link"], [contenteditable="true"]'
      )) {
        return current;
      }
    }
    return null;
  }
  function press(target) {
    const View = target?.ownerDocument?.defaultView;
    if (!View) return;
    for (const [type, EventCtor] of [
      ["pointerdown", View.PointerEvent],
      ["mousedown", View.MouseEvent],
      ["pointerup", View.PointerEvent],
      ["mouseup", View.MouseEvent]
    ]) {
      if (EventCtor) target.dispatchEvent(new EventCtor(type, { bubbles: true }));
    }
  }
  var PATH_SEPARATORS = /[\s\u3000/／>＞→\-－—·•,，、|｜]+/g;
  var COUNTRY_NAMES = /^(?:中国|中国大陆|中华人民共和国)$/;
  function domesticGroup(text) {
    return text === "国内" || COUNTRY_NAMES.test(text);
  }
  function dialogRegionMatches(values, chosen, reached, regions) {
    const parts = values.join("/").split(PATH_SEPARATORS).filter(Boolean);
    if (domesticGroup(parts[0])) parts.shift();
    const named = reached.filter((part) => !part.placeholder);
    if (!parts.length || !named.length) return false;
    const labels = chosen.join("/").split(PATH_SEPARATORS).filter(Boolean);
    if (domesticGroup(labels[0])) labels.shift();
    if (labels.length >= named.length && parts.length === labels.length && parts.every((part, index) => part === labels[index])) {
      return true;
    }
    const matches = (path) => parts.length === path.length && parts.every((part, index) => regions.matches(part, path[index]));
    return matches(reached) || matches(named);
  }

  // src/controls/core/options.js
  var INLINE_TAGS = /* @__PURE__ */ new Set(["MARK", "SPAN", "B", "EM", "STRONG", "I"]);
  var MARK_CLASS = /radio|checkbox|check-?box|checked|unchecked/i;
  var MARK_INPUTS = 'input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"]';
  var DISABLED_CLASS = /(?:^|[\s_-])disabled(?:$|[\s_-])/i;
  var CHECKED_TOKEN = /(?:^|[-_])checked$/i;
  var CONFIRM_TEXT = /^(?:确定|确认|完成|ok|confirm|done)$/i;
  function highlightedText(node) {
    const children = Array.from(node.children);
    return children.some((child) => child.tagName === "MARK") && children.every((child) => INLINE_TAGS.has(child.tagName) && !child.children.length);
  }
  function splitBilingualSlashLabel(full) {
    if (!full.includes("/")) return { text: full };
    if (/^[\x20-\x7e]+$/.test(full)) return { text: full, asciiSlash: true };
    const [first, ...rest] = full.split(/\s*\/\s*/);
    const translation = rest.join("/");
    return /[^\x00-\x7f]/.test(first) && /^[\x20-\x7e]+$/.test(translation) ? { text: first, translation } : { text: full };
  }
  function bilingualAlternatives(option) {
    return option.translation ? [option.full, option.translation] : [];
  }
  function clickTarget(node, hasText) {
    let target = node;
    for (let inner = target.firstElementChild; inner; inner = target.firstElementChild) {
      const texty = Array.from(target.children).filter(hasText);
      if (texty.length !== 1 || Array.from(target.childNodes).some((child) => child.nodeType === 3 && trim(child.data))) {
        break;
      }
      target = texty[0];
    }
    return target;
  }
  function markBeside(node, hasText, items, popup) {
    const follows = (a, b) => Boolean(a.compareDocumentPosition(b) & 4);
    for (let up = node.parentElement, depth = 0; up && up !== popup && depth < 2; up = up.parentElement, depth += 1) {
      const others = items.filter((other) => other !== node && up.contains(other));
      if (others.some((other) => follows(other, node))) return null;
      const marks = Array.from(up.children).filter((child) => !child.contains(node) && !hasText(child)).flatMap((child) => [child, ...child.querySelectorAll("*")]).filter((el) => safeMatches(el, MARK_INPUTS) || MARK_CLASS.test(String(el.getAttribute?.("class") || ""))).filter((el) => !(follows(node, el) && others.some((other) => follows(el, other))));
      const outer = marks.filter((el) => !marks.some((other) => other !== el && other.contains(el)));
      if (outer.length) return outer.length === 1 ? outer[0] : null;
    }
    return null;
  }
  function optionMark(node, hasText, items, popup) {
    const marks = Array.from(
      node.querySelectorAll('input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"], [class]')
    ).filter(
      (el) => safeMatches(el, 'input, [role="radio"], [role="checkbox"]') || !hasText(el) && MARK_CLASS.test(String(el.getAttribute?.("class") || ""))
    );
    const outer = marks.filter((el) => !marks.some((other) => other !== el && other.contains(el)));
    const picked = outer.length === 1 ? outer[0] : !outer.length && items ? markBeside(node, hasText, items, popup) : null;
    if (!picked || safeMatches(picked, "input")) return picked;
    const inputs = picked.querySelectorAll('input[type="radio"], input[type="checkbox"]');
    return inputs.length === 1 ? inputs[0] : picked;
  }
  function disabledMark(mark, limit) {
    if (!mark) return false;
    for (let current = mark; current && current !== limit; current = current.parentElement) {
      if (current.disabled || current.getAttribute?.("aria-disabled") === "true" || DISABLED_CLASS.test(String(current.getAttribute?.("class") || ""))) {
        return true;
      }
    }
    return false;
  }
  function hiddenMark(mark, limit) {
    if (!mark || safeMatches(mark, "input")) return false;
    for (let current = mark; current && current !== limit; current = current.parentElement) {
      if (current.hidden) return true;
      const css = current.ownerDocument?.defaultView?.getComputedStyle?.(current);
      if (css && (css.display === "none" || css.visibility === "hidden")) return true;
    }
    return false;
  }
  function markLimit(option, popup) {
    return option?.node && option.mark && option.node.contains(option.mark) ? option.node.parentElement : popup;
  }
  function activeMark(option, popup) {
    return option?.mark && !hiddenMark(option.mark, markLimit(option, popup)) ? option.mark : null;
  }
  function activationTarget(option, popup) {
    const mark = activeMark(option, popup);
    if (mark) return mark;
    return option.mark ? clickTarget(option.node, (el) => Boolean(trim(el.textContent))) : option.target || option.node;
  }
  function confirmText(el) {
    return trim(el.textContent).replace(/([\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])/g, "$1");
  }
  function confirmButton(layer, h) {
    const found = Array.from(layer.querySelectorAll("*")).filter(
      (el) => h.visible(el) && CONFIRM_TEXT.test(confirmText(el)) && !Array.from(el.children).some((child) => CONFIRM_TEXT.test(confirmText(child)))
    );
    return found.length === 1 ? found[0] : null;
  }
  function optionTarget(node) {
    const hasText = (el) => Boolean(trim(el.textContent));
    return optionMark(node, hasText) || clickTarget(node, hasText);
  }
  function isChecked(node) {
    const InputCtor = node?.ownerDocument?.defaultView?.HTMLInputElement;
    if (InputCtor && node instanceof InputCtor) return node.checked;
    return [node, ...node.querySelectorAll("[aria-checked], [class]")].some(
      (el) => el.getAttribute("aria-checked") === "true" || String(el.getAttribute("class") || "").split(/\s+/).some((token) => CHECKED_TOKEN.test(token))
    );
  }
  function unmatchedOptionReason(list, value, helpers, partial) {
    if (partial) return "no_option_match";
    const target = helpers.normalizeText(value);
    const possible = list.filter((option) => {
      if (helpers.isPlaceholderOption(option)) return false;
      const text = helpers.normalizeText(option.text);
      return text.includes(target) || target.includes(text);
    });
    return possible.length > 1 ? "ambiguous_option" : "no_option_match";
  }
  function countryOption(list, value, binding, helpers, partial = false) {
    const wanted = helpers.controlChoiceValue(binding, list, value);
    if (wanted === null || partial && !helpers.isSameOptionText(wanted, value)) return { reason: "no_option_match" };
    if (wanted === "") return { reason: "ambiguous_option" };
    const hits = list.filter((option) => !helpers.isPlaceholderOption(option) && helpers.isSameOptionText(option.text, wanted));
    if (!hits.length) return { reason: unmatchedOptionReason(list, wanted, helpers, partial) };
    return hits.length === 1 ? { option: hits[0] } : { reason: "ambiguous_option" };
  }
  function matchOption(list, value, helpers, partial = false, englishLevel = false, scanned = false) {
    const original = list;
    if (list.some((option) => option.translation)) {
      const target = trim(value).toLowerCase();
      list = list.map(
        (option) => option.translation?.toLowerCase() === target ? { ...option, text: option.translation } : option
      );
    }
    const allowEnglishSynonyms = englishLevel && (!partial || scanned);
    const same = (option) => [option.value, option.text].some(
      (text) => trim(text) === trim(value) || (helpers.isSameOptionText ? helpers.isSameOptionText(text, value, allowEnglishSynonyms) : helpers.normalizeText(text) === helpers.normalizeText(value))
    );
    const index = helpers.findSelectOptionIndex(list, value, englishLevel);
    if (index >= 0 && (partial || list[index].asciiSlash) && !same(list[index])) return { reason: "no_option_match" };
    if (index < 0) {
      if (allowEnglishSynonyms && list.filter((option) => !helpers.isPlaceholderOption(option) && same(option)).length > 1) {
        return { reason: "ambiguous_option" };
      }
      return { reason: unmatchedOptionReason(list, value, helpers, partial) };
    }
    const remaining = list.map((option, at) => at === index ? { ...option, disabled: true } : option);
    const another = helpers.findSelectOptionIndex(remaining, value, englishLevel);
    if (another >= 0) {
      const exact = (option) => [trim(option.value), trim(option.text)].includes(trim(value));
      const normalized = (option) => [option.value, option.text].some((text) => helpers.normalizeText(text) === helpers.normalizeText(value));
      if (exact(list[index]) && exact(list[another]) || !exact(list[index]) && normalized(list[index]) && normalized(list[another])) {
        return { reason: "ambiguous_option" };
      }
    }
    return { option: original[index] };
  }
  function sameOption(list, value, helpers) {
    const usable = list.filter((option) => !option.disabled);
    const texts = (option) => [option.text, option.value, option.full, option.translation].filter((text) => text != null).map(String);
    const exact = usable.filter((option) => texts(option).some((text) => trim(text) === trim(value)));
    const pool = exact.length ? exact : usable.filter((option) => texts(option).some((text) => helpers.normalizeText(text) === helpers.normalizeText(value)));
    return pool.length === 1 ? { option: pool[0] } : { reason: pool.length > 1 ? "ambiguous_option" : "no_option_match" };
  }
  function hasUsableSearchBase(base) {
    const cjk = (base.match(/[\u4e00-\u9fff]/g) || []).length;
    if (cjk >= 2) return true;
    const ascii = (base.match(/[A-Za-z]/g) || []).length;
    return ascii >= 4;
  }
  function searchBaseTerm(value) {
    const raw = trim(value);
    if (!raw) return "";
    let base = raw;
    for (; ; ) {
      const next = trim(base.replace(/\s*[（(][^()（）]+[）)]\s*$/, ""));
      if (next === base) break;
      base = next;
    }
    const dashSplit = /^(.*?[\u4e00-\u9fff])\s*[-–—－]\s*\S.*$/.exec(base) || /^(.+?)\s*[-–—－]\s*[\u4e00-\u9fff].*$/.exec(base) || /^(.+?)\s+[-–—－]\s+\S.*$/.exec(base);
    if (dashSplit) {
      base = trim(dashSplit[1]);
      for (; ; ) {
        const next = trim(base.replace(/\s*[（(][^()（）]+[）)]\s*$/, ""));
        if (next === base) break;
        base = next;
      }
    }
    if (!base || base === raw || !hasUsableSearchBase(base)) return "";
    return base;
  }
  function optionSearchPlan(helpers, value, label, englishLevel) {
    const terms = label && helpers.educationSearchTerms?.(label, value);
    const education = Boolean(terms) || Boolean(label && helpers.isEducationLevelLabel?.(label));
    if (terms) {
      const text = String(value).trim();
      const original = helpers.normalizeText(text.normalize("NFKC")) !== helpers.normalizeText(terms[0]) ? text : void 0;
      return { queries: original ? [original, ...terms] : terms, original, education };
    }
    const first = helpers.optionSearchText?.(value) ?? value;
    const alternate = englishLevel ? helpers.englishLevelSearchAlternative?.(value) : !education ? searchBaseTerm(first) : "";
    const queries = [first].filter(Boolean);
    if (alternate) {
      const isDuplicate = englishLevel ? trim(alternate) === trim(first) : typeof helpers?.normalizeText === "function" ? helpers.normalizeText(alternate) === helpers.normalizeText(first) : trim(alternate).toLowerCase() === trim(first).toLowerCase();
      if (!isDuplicate) queries.push(alternate);
    }
    return { queries, education };
  }
  function hasGenericEmptyText(layers, { visible, emptyRe, loadingRe }) {
    return layers.some(
      (layer) => layer?.isConnected && Array.from(layer.querySelectorAll("*")).some((node) => {
        const text = trim(node.textContent);
        return emptyRe.test(text) && !loadingRe.test(text) && !Array.from(node.children).some((child) => trim(child.textContent)) && visible(node);
      })
    );
  }
  function isCheckedNode(el) {
    return Boolean(el) && (el.getAttribute("aria-checked") === "true" || el.getAttribute("aria-selected") === "true" || el.checked === true || String(el.getAttribute("class") || "").split(/\s+/).some((token) => /(?:checked|selected)$/i.test(token) && !/un-?(?:checked|selected)$/i.test(token)));
  }
  function isExpandableOption(node, { expandClass, expandCamel }) {
    return [node, ...node.querySelectorAll("[class], [aria-expanded], [aria-haspopup]")].some(
      (el) => el.hasAttribute("aria-expanded") || el.hasAttribute("aria-haspopup") && el.getAttribute("aria-haspopup") !== "false" || expandClass.test(String(el.getAttribute("class") || "")) || expandCamel.test(String(el.getAttribute("class") || ""))
    );
  }
  function createEmptyStateTracker({ timeoutMs = 2e3, now = () => Date.now() } = {}) {
    const budget = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 2e3;
    const fastMs = Math.min(80, Math.floor(budget / 4));
    let emptySince = 0;
    let sawLoading = false;
    return {
      noteLoading(isLoading) {
        if (isLoading) {
          sawLoading = true;
          emptySince = 0;
        }
        return Boolean(isLoading);
      },
      settledAfterLoading(isEmpty, hasItems = false) {
        if (!sawLoading || !isEmpty || hasItems) {
          emptySince = 0;
          return false;
        }
        const current = now();
        if (!emptySince) emptySince = current;
        return current - emptySince >= fastMs;
      },
      sawLoading: () => sawLoading
    };
  }

  // src/controls/core/virtual-list.js
  var BASE_VIRTUAL_MARKS = '[class*="virtual" i]:not(.rc-virtual-list):not(.rc-virtual-list-holder):not(.rc-virtual-list-holder-inner), [class*="recycle-scroller" i]';
  var SCAN_SCREENS = 50;
  var SCAN_STEADY_MS = 80;
  var SCAN_MS = 8e3;
  var SCAN_TAIL_MS = 500;
  var SCAN_SETTLE_MS = 400;
  function listScroller(nodes, limit) {
    const View = limit.ownerDocument.defaultView;
    let box = nodes[0].parentElement;
    while (box && box !== limit && !nodes.every((node) => box.contains(node))) box = box.parentElement;
    for (let node = limit.contains(box) ? box : null; node; node = node === limit ? null : node.parentElement) {
      const overflow = View.getComputedStyle(node).overflowY;
      if (!overflow || overflow === "visible") continue;
      if (node.scrollHeight > node.clientHeight + 1) return node;
      if (/^(?:auto|scroll|overlay)$/.test(overflow)) return null;
    }
    return null;
  }
  function layoutTops(scroller) {
    const View = scroller.ownerDocument.defaultView;
    const shifts = /* @__PURE__ */ new Map();
    const shift = (node) => {
      if (!node || node === scroller) return 0;
      if (!shifts.has(node)) {
        const matrix = /^matrix(3d)?\(([^)]*)\)/.exec(View.getComputedStyle(node).transform || "");
        const values = matrix ? matrix[2].split(",").map(Number) : [];
        shifts.set(node, (values[matrix?.[1] ? 13 : 5] || 0) + shift(node.parentElement));
      }
      return shifts.get(node);
    };
    return (el) => {
      let y = shift(el);
      for (let node = el; node; node = node.offsetParent) y += node.offsetTop || 0;
      return y;
    };
  }
  function partialList(list, popup, layer, { virtualMarks = BASE_VIRTUAL_MARKS, listLimit = null } = {}) {
    const nodes = list.map((option) => option.node).filter((node) => node?.isConnected);
    if (!nodes.length || !popup?.isConnected) return false;
    const marked = [popup, layer].some(
      (node) => node?.isConnected && (safeMatches(node, virtualMarks) || Boolean(node.querySelector(virtualMarks)))
    );
    const rows = nodes.map((node) => node.offsetHeight).filter((height) => height > 0).sort((a, b) => a - b);
    if (!rows.length) return marked;
    const limit = typeof listLimit === "function" ? listLimit(popup, layer) : layer?.isConnected && layer.contains(popup) ? layer : popup;
    const scroller = listScroller(nodes, limit);
    if (!scroller) return false;
    const parts = [
      ...nodes,
      ...Array.from(scroller.querySelectorAll("*")).filter(
        (el) => safeMatches(el, "input, textarea, select") || trim(el.textContent) && !Array.from(el.children).some((child) => trim(child.textContent))
      )
    ];
    const layoutTop = layoutTops(scroller);
    let top = Infinity;
    let bottom = -Infinity;
    for (const el of parts) {
      if (!(el.offsetHeight > 0)) continue;
      const y = layoutTop(el);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y + el.offsetHeight);
    }
    if (!(bottom > top)) return marked;
    const css = scroller.ownerDocument.defaultView.getComputedStyle(scroller);
    const padding = (parseFloat(css.paddingTop) || 0) + (parseFloat(css.paddingBottom) || 0);
    return scroller.scrollHeight - padding - (bottom - top) > Math.max(rows[Math.floor(rows.length / 2)] * 0.8, 20);
  }
  async function scanList(ctx, h, read, popup, layer, value, englishLevel, { listLimit = null } = {}) {
    if (!popup?.isConnected) return { reason: "no_option_match" };
    const started = Date.now();
    const left = () => SCAN_MS - (Date.now() - started);
    const keyOf = (option) => `${option.value}\0${option.text}`;
    const settle = (limit2) => {
      let last = null;
      let since = Date.now();
      return h.waitUntil(
        ctx,
        popup.ownerDocument.documentElement,
        () => {
          const list = read();
          const key = list.map(keyOf).join("\n");
          if (key !== last) {
            last = key;
            since = Date.now();
          }
          return list;
        },
        () => Date.now() - since >= SCAN_STEADY_MS,
        Math.max(0, limit2)
      );
    };
    const limit = typeof listLimit === "function" ? listLimit(popup, layer) : layer?.isConnected && layer.contains(popup) ? layer : popup;
    const measure = (list) => {
      const nodes = list.map((option) => option.node).filter((node) => node?.isConnected);
      const heights = nodes.map((node) => node.offsetHeight).filter((height) => height > 0).sort((a, b) => a - b);
      return {
        scroller: nodes.length ? listScroller(nodes, limit) : null,
        row: heights[Math.floor(heights.length / 2)] || 0
      };
    };
    let { scroller, row } = measure(read());
    if (!scroller || !row) {
      const settled = await settle(SCAN_SETTLE_MS);
      if (settled.reason && settled.reason !== "verification_timeout") return { reason: settled.reason };
      ({ scroller, row } = measure(read()));
      if (!scroller || !row) return { reason: "no_option_match" };
    }
    const home = scroller.scrollTop;
    const placed = (list) => {
      const top = layoutTops(scroller);
      const base = top(scroller);
      return list.filter((option) => option.node?.isConnected && scroller.contains(option.node)).map((option) => ({ option, at: top(option.node) - base }));
    };
    let found = null;
    try {
      const seen = [];
      let previous = -1;
      for (let screen = 0, target = 0; ; screen++) {
        if (screen >= SCAN_SCREENS || left() < SCAN_STEADY_MS) return { reason: "no_option_match" };
        scroller.scrollTop = target;
        const settled = await settle(Math.min(h.timeoutMs ?? 2e3, left()));
        if (settled.reason) {
          return { reason: settled.reason === "verification_timeout" ? "no_option_match" : settled.reason };
        }
        const shown2 = placed(settled.value);
        if (!shown2.length) return { reason: "options_not_rendered" };
        const view = scroller.scrollTop;
        const bottom = Math.min(view + scroller.clientHeight, scroller.scrollHeight);
        if (view <= previous) return { reason: "no_option_match" };
        previous = view;
        if (Math.min(...shown2.map((item) => item.at)) > view + row || Math.max(...shown2.map((item) => item.at + (item.option.node.offsetHeight || row))) < bottom - row) {
          return { reason: "no_option_match" };
        }
        for (const { option, at } of shown2) {
          if (!seen.some((entry) => entry.key === keyOf(option) && Math.abs(entry.at - at) < row / 2)) {
            seen.push({
              key: keyOf(option),
              at,
              text: option.text,
              value: option.value,
              full: option.full,
              disabled: option.disabled
            });
          }
        }
        target = view + Math.max(scroller.clientHeight - row, row);
        if (bottom < scroller.scrollHeight - 1) continue;
        const height = scroller.scrollHeight;
        const tail = await h.waitUntil(
          ctx,
          scroller.ownerDocument.documentElement,
          () => scroller.scrollHeight,
          (now) => now > height,
          Math.max(0, Math.min(SCAN_TAIL_MS, left()))
        );
        if (tail.reason && tail.reason !== "verification_timeout") return { reason: tail.reason };
        if (tail.value > height) continue;
        break;
      }
      const list = seen.sort((a, b) => a.at - b.at);
      const matched = ctx.entry?.binding?.mainlandChina !== void 0 ? countryOption(list, value, ctx.entry.binding, h.helpers) : matchOption(list, value, h.helpers, true, englishLevel, true);
      if (!matched.option) return { reason: matched.reason };
      const wanted = matched.option;
      const locate = (listNow) => placed(listNow).find(({ option, at }) => keyOf(option) === wanted.key && Math.abs(at - wanted.at) < row / 2)?.option || null;
      const settledHit = async () => {
        const settled = await settle(SCAN_SETTLE_MS);
        if (settled.reason && settled.reason !== "verification_timeout") return { reason: settled.reason };
        const hit = locate(settled.value || read());
        return hit ? { option: hit } : { reason: "options_not_rendered" };
      };
      scroller.scrollTop = Math.max(0, wanted.at - (scroller.clientHeight - row) / 2);
      const shown = await settledHit();
      if (!shown.option) return shown;
      found = {
        option: shown.option,
        again: async () => {
          const now = locate(read());
          const checked = now ? { option: now } : await settledHit();
          if (!checked.option) scroller.scrollTop = home;
          return checked;
        }
      };
      return found;
    } finally {
      if (!found) scroller.scrollTop = home;
    }
  }

  // src/controls/core/dom-skeleton.js
  var dom_skeleton_exports = {};
  __export(dom_skeleton_exports, {
    SAFE_ROLES: () => SAFE_ROLES,
    captureControlSkeleton: () => captureControlSkeleton,
    isSafeClassToken: () => isSafeClassToken,
    redactSkeleton: () => redactSkeleton,
    serializeDomSkeleton: () => serializeDomSkeleton
  });
  var DEFAULT_MAX_DEPTH = 5;
  var DEFAULT_MAX_NODES = 40;
  var DEFAULT_MAX_BYTES = 700;
  var DEFAULT_MAX_CLASSES = 4;
  var MAX_CHILDREN_INSPECT = 80;
  var SKIP_SUBTREE_TAGS = /* @__PURE__ */ new Set([
    "script",
    "style",
    "template",
    "noscript",
    "iframe",
    "frame",
    "object",
    "embed",
    "canvas",
    "video",
    "audio"
  ]);
  var LEAF_ONLY_TAGS = /* @__PURE__ */ new Set(["svg", "textarea"]);
  var TAG_RE = /^[a-z][a-z0-9-]{0,23}$/;
  var CLASS_TOKEN_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/;
  var FIVE_DIGITS_RE = /\d{5,}/;
  var HEX_HASH_SEG_RE = /^(?=.*\d)[0-9a-f]{8,}$/i;
  var LONG_ALNUM_HASH_SEG_RE = /^(?=.*\d)(?=.*[a-zA-Z])[a-zA-Z0-9]{12,}$/;
  var ALT_HASH_SEG_RE = /(?:[a-zA-Z]\d|\d[a-zA-Z]){3,}/;
  var CREDENTIAL_TOKEN_RE = /^(?:eyJ|gh[pousr]_|github_pat_|xox[baprs]-|(?:sk|oc_sk|key|token|secret|passwd|password|auth|cookie|jwt)[-_])/i;
  var SAFE_TYPES = /* @__PURE__ */ new Set([
    "text",
    "search",
    "tel",
    "email",
    "number",
    "date",
    "month",
    "week",
    "time",
    "datetime-local",
    "url",
    "radio",
    "checkbox",
    "button",
    "submit",
    "reset"
  ]);
  var SAFE_ROLES = Object.freeze([
    "combobox",
    "listbox",
    "option",
    "button",
    "dialog",
    "alertdialog",
    "textbox",
    "searchbox",
    "spinbutton",
    "checkbox",
    "radio",
    "radiogroup",
    "switch",
    "tab",
    "tablist",
    "tabpanel",
    "menu",
    "menubar",
    "menuitem",
    "menuitemradio",
    "menuitemcheckbox",
    "tree",
    "treeitem",
    "treegrid",
    "grid",
    "gridcell",
    "row",
    "rowgroup",
    "columnheader",
    "rowheader",
    "cell",
    "list",
    "listitem",
    "group",
    "region",
    "form",
    "main",
    "navigation",
    "presentation",
    "none",
    "alert",
    "status",
    "progressbar",
    "heading",
    "separator",
    "tooltip",
    "link"
  ]);
  var SAFE_ROLE_SET = new Set(SAFE_ROLES);
  var ITEM_TAGS = /* @__PURE__ */ new Set(["li", "option", "tr", "dd"]);
  var ITEM_ROLES = /* @__PURE__ */ new Set([
    "option",
    "listitem",
    "menuitem",
    "menuitemradio",
    "menuitemcheckbox",
    "treeitem",
    "row",
    "gridcell",
    "tab"
  ]);
  var BOOLEAN_ATTRS = ["readonly", "disabled", "multiple", "hidden"];
  var ARIA_TRI_ATTRS = [
    "aria-expanded",
    "aria-busy",
    "aria-multiselectable",
    "aria-disabled",
    "aria-hidden",
    "aria-modal",
    "aria-selected",
    "aria-checked",
    "aria-readonly",
    "aria-required",
    "aria-invalid"
  ];
  var ARIA_TRI_VALUES = /* @__PURE__ */ new Set(["true", "false", "mixed"]);
  var ARIA_ENUM_ATTRS = [
    ["aria-haspopup", /* @__PURE__ */ new Set(["true", "false", "menu", "listbox", "tree", "grid", "dialog"])],
    ["aria-autocomplete", /* @__PURE__ */ new Set(["none", "inline", "list", "both"])],
    ["aria-live", /* @__PURE__ */ new Set(["off", "polite", "assertive"])]
  ];
  var SENSITIVE_INPUT_TYPES = /* @__PURE__ */ new Set(["password", "hidden"]);
  var SENSITIVE_AUTOCOMPLETE_RE = /one-time-code|cc-|current-password/i;
  var SENSITIVE_INPUT_META_RE = /密码|口令|验证码|校验码|授权码|密钥|私钥|令牌|password|passwd|captcha|vcode|verify[-_]?code|sms[-_]?code|otp|token|secret/i;
  var CAPTCHA_CONTAINER_RE = /(?:^|[-_\s])(?:captcha|recaptcha|hcaptcha|turnstile|vcode|verify[-_]?code|sms[-_]?code)(?:$|[-_\s])|验证码|校验码/i;
  var EMPTY_TEXT_RE = /^(?:无匹配数据|无数据|暂无数据|暂无匹配|没有数据|暂无结果|暂无搜索结果|无结果|这里什么都没有|no data|no matching data|no match|no results?|empty)(?:[.。!！]|…|\.{2,3})?$/i;
  var LOADING_TEXT_RE = /^(?:加载中|正在加载|搜索中|请求中|拼命加载中|loading|searching)(?:[.。!！]|…|\.{1,3})?$/i;
  function utf8Bytes(text) {
    let size = 0;
    for (const ch of String(text)) {
      const code = ch.codePointAt(0);
      size += code < 128 ? 1 : code < 2048 ? 2 : code < 65536 ? 3 : 4;
    }
    return size;
  }
  function safeAttr(el, name) {
    try {
      const value = el.getAttribute?.(name);
      return typeof value === "string" ? value : "";
    } catch {
      return "";
    }
  }
  function isEditableElement(el) {
    const ce = safeAttr(el, "contenteditable").trim().toLowerCase();
    return el.hasAttribute?.("contenteditable") && ce !== "false";
  }
  function isSensitiveElement(el, tag) {
    const id = safeAttr(el, "id");
    const cls = safeAttr(el, "class");
    const ariaLabel = safeAttr(el, "aria-label");
    if (CAPTCHA_CONTAINER_RE.test(`${id} ${cls} ${ariaLabel}`)) return true;
    const role = safeAttr(el, "role").trim().toLowerCase();
    const isFormInput = tag === "input" || tag === "textarea" || role === "textbox" || isEditableElement(el);
    if (!isFormInput) return false;
    if (tag === "input") {
      const type = safeAttr(el, "type").trim().toLowerCase();
      if (SENSITIVE_INPUT_TYPES.has(type)) return true;
    }
    const autocomplete = safeAttr(el, "autocomplete");
    if (autocomplete && SENSITIVE_AUTOCOMPLETE_RE.test(autocomplete)) return true;
    const meta = `${safeAttr(el, "name")} ${id} ${safeAttr(el, "placeholder")} ${ariaLabel} ${safeAttr(el, "title")} ${cls}`;
    return SENSITIVE_INPUT_META_RE.test(meta);
  }
  function isSafeClassToken(token) {
    if (typeof token !== "string" || !CLASS_TOKEN_RE.test(token)) return false;
    if (FIVE_DIGITS_RE.test(token)) return false;
    let digitCount = 0;
    for (let i = 0; i < token.length; i += 1) {
      const code = token.charCodeAt(i);
      if (code >= 48 && code <= 57) {
        digitCount += 1;
        if (digitCount >= 5) return false;
      }
    }
    if (CREDENTIAL_TOKEN_RE.test(token)) return false;
    const segments = token.split(/[-_]+/);
    for (const seg of segments) {
      if (!seg) continue;
      if (HEX_HASH_SEG_RE.test(seg) || LONG_ALNUM_HASH_SEG_RE.test(seg) || ALT_HASH_SEG_RE.test(seg)) {
        return false;
      }
    }
    return true;
  }
  function sanitizeClasses(el, cap) {
    if (cap <= 0) return [];
    const raw = safeAttr(el, "class");
    if (!raw) return [];
    const out = [];
    const seen = /* @__PURE__ */ new Set();
    for (const token of raw.split(/\s+/)) {
      if (!token || seen.has(token) || !isSafeClassToken(token)) continue;
      seen.add(token);
      out.push(token);
      if (out.length >= cap) break;
    }
    return out;
  }
  function directTextState(el) {
    const children = el.childNodes;
    if (!children || !children.length) return "";
    let raw = "";
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i];
      if (child && child.nodeType === 3 && typeof child.nodeValue === "string" && child.nodeValue) {
        raw += raw ? ` ${child.nodeValue}` : child.nodeValue;
      }
    }
    if (!raw) return "";
    const normalized = raw.normalize("NFKC").replace(/\s+/g, " ").trim();
    if (!normalized) return "";
    if (EMPTY_TEXT_RE.test(normalized)) return "[state:empty]";
    if (LOADING_TEXT_RE.test(normalized)) return "[state:loading]";
    return "[text]";
  }
  function extractNodeParts(el, tag, maxClasses, leafOnly) {
    const classes = sanitizeClasses(el, maxClasses > 0 ? Math.max(maxClasses, 12) : 0);
    const attrs = [];
    let type = "";
    if (tag === "input" || tag === "button") {
      const rawType = safeAttr(el, "type").trim().toLowerCase();
      if (SAFE_TYPES.has(rawType)) {
        type = rawType;
        attrs.push(`[type=${type}]`);
      }
    }
    let role = "";
    const rawRole = safeAttr(el, "role").trim().toLowerCase();
    if (SAFE_ROLE_SET.has(rawRole)) {
      role = rawRole;
      attrs.push(`[role=${role}]`);
    }
    for (const attr of BOOLEAN_ATTRS) {
      try {
        if (el.hasAttribute?.(attr)) attrs.push(`[${attr}]`);
      } catch {
      }
    }
    for (const attr of ARIA_TRI_ATTRS) {
      const val = safeAttr(el, attr).trim().toLowerCase();
      if (ARIA_TRI_VALUES.has(val)) attrs.push(`[${attr}=${val}]`);
    }
    for (const [attr, allowed] of ARIA_ENUM_ATTRS) {
      const val = safeAttr(el, attr).trim().toLowerCase();
      if (allowed.has(val)) attrs.push(`[${attr}=${val}]`);
    }
    const textState = leafOnly ? "" : directTextState(el);
    return { tag, classes, attrs, role, type, textState };
  }
  function finalizeNode(node, maxClasses) {
    const shownClasses = maxClasses > 0 ? node.classes.slice(0, maxClasses) : [];
    let header = node.tag;
    if (shownClasses.length) header += `.${shownClasses.join(".")}`;
    if (node.attrs.length) header += node.attrs.join("");
    if (node.textState) header += ` ${node.textState}`;
    const childShape = node.children.map((c) => c.shapeSig).join(",") + (node.depthCut ? ",…" : "");
    const shapeSig = `${node.tag}:${node.role}:${node.type}:${node.textState}(${childShape})`;
    const childSigs = node.children.map((c) => c.repeated ? `${c.sig}*` : c.sig).join("");
    const sig = `${header}${childSigs}${node.depthCut ? "\0d" : ""}${node.childCut ? "\0…" : ""}`;
    return { ...node, header, childShape, shapeSig, sig };
  }
  function intersectLists(listA, listB) {
    if (!listA.length || !listB.length) return [];
    const setB = new Set(listB);
    return listA.filter((item) => setB.has(item));
  }
  function mergeNodes(a, b, maxClasses, markRepeated = true) {
    const classes = intersectLists(a.classes, b.classes);
    const attrs = intersectLists(a.attrs, b.attrs);
    const role = a.role && a.role === b.role ? a.role : "";
    const type = a.type && a.type === b.type ? a.type : "";
    const textState = a.textState === b.textState ? a.textState : a.textState || b.textState ? "[text]" : "";
    const depthCut = a.depthCut || b.depthCut;
    const childCut = a.childCut || b.childCut;
    let children;
    if (a.children.length === b.children.length && a.children.every((c, i) => c.tag === b.children[i].tag)) {
      children = a.children.map((c, i) => mergeNodes(c, b.children[i], maxClasses, false));
    } else {
      children = [];
      let j = 0;
      for (let i = 0; i < a.children.length && j < b.children.length; i += 1) {
        const matchIdx = b.children.findIndex((bc, idx) => idx >= j && bc.tag === a.children[i].tag);
        if (matchIdx >= 0) {
          children.push(mergeNodes(a.children[i], b.children[matchIdx], maxClasses, false));
          j = matchIdx + 1;
        }
      }
    }
    return finalizeNode(
      {
        tag: a.tag,
        classes,
        attrs,
        role,
        type,
        textState,
        children,
        repeated: markRepeated || a.repeated || b.repeated,
        depthCut,
        childCut
      },
      maxClasses
    );
  }
  function foldGroupKey(node) {
    if (node.textState === "[state:empty]" || node.textState === "[state:loading]") {
      return `notice:${node.tag}:${node.role}:${node.textState}:${node.childShape}`;
    }
    if (ITEM_TAGS.has(node.tag) && (!node.role || ITEM_ROLES.has(node.role))) {
      return `item-tag:${node.tag}`;
    }
    if (ITEM_ROLES.has(node.role)) {
      return `item-role:${node.tag}:${node.role}`;
    }
    return `shape:${node.tag}:${node.role}:${node.type}:${node.textState}:${node.childShape}`;
  }
  function shouldSkip(el, exclude) {
    if (!el || el.nodeType !== 1 || el.isConnected === false) return true;
    if (typeof exclude === "function") {
      try {
        if (exclude(el)) return true;
      } catch {
        return true;
      }
    }
    const tag = typeof el.tagName === "string" ? el.tagName.toLowerCase() : "";
    if (!TAG_RE.test(tag) || SKIP_SUBTREE_TAGS.has(tag)) return true;
    if (isSensitiveElement(el, tag)) return true;
    return false;
  }
  function hasAnyKeptChild(el, exclude) {
    const children = el.children;
    if (!children || !children.length) return false;
    const limit = Math.min(children.length, 12);
    for (let i = 0; i < limit; i += 1) {
      if (!shouldSkip(children[i], exclude)) return true;
    }
    return false;
  }
  function buildTree(el, depth, opts, budget) {
    if (budget.visited >= budget.maxVisited) {
      budget.truncated = true;
      return null;
    }
    if (shouldSkip(el, opts.exclude)) return null;
    budget.visited += 1;
    const tag = el.tagName.toLowerCase();
    const leafOnly = LEAF_ONLY_TAGS.has(tag) || isEditableElement(el);
    const parts = extractNodeParts(el, tag, opts.maxClasses, leafOnly);
    if (leafOnly) {
      return finalizeNode(
        { ...parts, children: [], repeated: false, depthCut: false, childCut: false },
        opts.maxClasses
      );
    }
    if (depth >= opts.maxDepth) {
      const depthCut = hasAnyKeptChild(el, opts.exclude);
      return finalizeNode(
        { ...parts, children: [], repeated: false, depthCut, childCut: false },
        opts.maxClasses
      );
    }
    const kept = [];
    const bySig = /* @__PURE__ */ new Map();
    const byGroup = /* @__PURE__ */ new Map();
    let childCut = false;
    const rawChildren = el.children;
    if (rawChildren && rawChildren.length) {
      const limit = Math.min(rawChildren.length, MAX_CHILDREN_INSPECT);
      for (let i = 0; i < limit; i += 1) {
        if (budget.visited >= budget.maxVisited) {
          budget.truncated = true;
          childCut = true;
          break;
        }
        const childNode = buildTree(rawChildren[i], depth + 1, opts, budget);
        if (!childNode) continue;
        const exactIdx = bySig.get(childNode.sig);
        if (exactIdx !== void 0) {
          kept[exactIdx].repeated = true;
          continue;
        }
        const groupKey = foldGroupKey(childNode);
        const groupIdx = byGroup.get(groupKey);
        if (groupIdx !== void 0) {
          kept[groupIdx] = mergeNodes(kept[groupIdx], childNode, opts.maxClasses, true);
          bySig.set(kept[groupIdx].sig, groupIdx);
          continue;
        }
        const idx = kept.length;
        kept.push(childNode);
        bySig.set(childNode.sig, idx);
        byGroup.set(groupKey, idx);
      }
      if (rawChildren.length > limit) {
        childCut = true;
        budget.truncated = true;
      }
    }
    return finalizeNode(
      { ...parts, children: kept, repeated: false, depthCut: false, childCut },
      opts.maxClasses
    );
  }
  function flattenTree(node, depth, lines) {
    const indent = "  ".repeat(depth);
    let line = `${indent}${node.header}`;
    if (node.repeated) line += " (×many)";
    if (node.depthCut) line += " …";
    lines.push(line);
    for (const child of node.children) {
      flattenTree(child, depth + 1, lines);
    }
    if (node.childCut) {
      lines.push(`${"  ".repeat(depth + 1)}…`);
    }
  }
  function serializeDomSkeleton(root, options = {}) {
    if (!root || root.nodeType !== 1 || root.isConnected === false) return "";
    const maxDepth = Number.isInteger(options.maxDepth) && options.maxDepth >= 0 ? options.maxDepth : DEFAULT_MAX_DEPTH;
    const maxNodes = Number.isInteger(options.maxNodes) && options.maxNodes >= 1 ? options.maxNodes : DEFAULT_MAX_NODES;
    const maxBytes = Number.isInteger(options.maxBytes) && options.maxBytes >= 3 ? options.maxBytes : DEFAULT_MAX_BYTES;
    const maxClasses = Number.isInteger(options.maxClasses) && options.maxClasses >= 0 ? options.maxClasses : DEFAULT_MAX_CLASSES;
    const exclude = typeof options.exclude === "function" ? options.exclude : null;
    const budget = {
      visited: 0,
      maxVisited: Math.max(maxNodes * 12, 480),
      truncated: false
    };
    const tree = buildTree(root, 0, { maxDepth, maxClasses, exclude }, budget);
    if (!tree) return "";
    const allLines = [];
    flattenTree(tree, 0, allLines);
    if (!allLines.length) return "";
    let nodeCount = 0;
    for (const line of allLines) {
      if (!/^\s*…$/.test(line)) nodeCount += 1;
    }
    const fullText = allLines.join("\n");
    if (nodeCount <= maxNodes && !budget.truncated && utf8Bytes(fullText) <= maxBytes) {
      return fullText;
    }
    const out = [];
    let usedBytes = 0;
    let emittedNodes = 0;
    let omitted = false;
    for (const line of allLines) {
      const isEllipsis = /^\s*…$/.test(line);
      if (!isEllipsis && emittedNodes >= maxNodes) {
        omitted = true;
        break;
      }
      const sepBytes = out.length ? 1 : 0;
      const lineBytes = utf8Bytes(line);
      const reserve = 4;
      if (usedBytes + sepBytes + lineBytes + reserve > maxBytes) {
        omitted = true;
        break;
      }
      out.push(line);
      usedBytes += sepBytes + lineBytes;
      if (!isEllipsis) emittedNodes += 1;
    }
    if (!out.length) return "…";
    const lastIsEllipsis = /^\s*…$/.test(out[out.length - 1]);
    if ((omitted || budget.truncated) && !lastIsEllipsis) {
      const sepBytes = out.length ? 1 : 0;
      if (usedBytes + sepBytes + 3 <= maxBytes) {
        out.push("…");
      }
    }
    return out.join("\n");
  }
  function captureControlSkeleton(controlRoot, popupRoot = null, options = {}) {
    const opts = { maxBytes: 600, ...options };
    let control = "";
    let popup = "";
    try {
      if (controlRoot?.isConnected) control = serializeDomSkeleton(controlRoot, opts);
    } catch {
      control = "";
    }
    try {
      if (popupRoot?.isConnected && popupRoot !== controlRoot) {
        popup = serializeDomSkeleton(popupRoot, opts);
      }
    } catch {
      popup = "";
    }
    if (!control && !popup) return null;
    return {
      ...control ? { control } : {},
      ...popup ? { popup } : {}
    };
  }
  var SKELETON_CLASS_HEAD_RE = /^( {0,16}[a-z][a-z0-9-]{0,23})((?:\.[A-Za-z][A-Za-z0-9_-]{0,39})+)(.*)$/;
  function normalizeResumeToken(text) {
    return String(text ?? "").normalize("NFKC").replace(/\s+/g, "").toLowerCase();
  }
  function redactSkeleton(skeleton, values = []) {
    if (typeof skeleton !== "string" || !skeleton) return "";
    if (!Array.isArray(values) || !values.length) return skeleton;
    const needles = [];
    const seen = /* @__PURE__ */ new Set();
    for (const raw of values) {
      const norm = normalizeResumeToken(raw);
      if (norm.length >= 2 && !seen.has(norm)) {
        seen.add(norm);
        needles.push(norm);
      }
      const compact = norm.replace(/[-_]+/g, "");
      if (compact.length >= 4 && compact !== norm && !seen.has(compact)) {
        seen.add(compact);
        needles.push(compact);
      }
    }
    if (!needles.length) return skeleton;
    return skeleton.split("\n").map((line) => {
      const match = SKELETON_CLASS_HEAD_RE.exec(line);
      if (!match) return line;
      const kept = match[2].slice(1).split(".").filter((cls) => {
        const lower = cls.normalize("NFKC").toLowerCase();
        const compact = lower.replace(/[-_]+/g, "");
        return !needles.some((needle) => lower.includes(needle) || compact.includes(needle));
      });
      return `${match[1]}${kept.length ? `.${kept.join(".")}` : ""}${match[3]}`;
    }).join("\n");
  }

  // src/controls/legacy/custom-controls.js
  function initCustomControls(scope2, { drivers: drivers2 = {} } = {}) {
    const F = {
      FUSION_COLLAPSED_TAG: /(?!)/,
      FUSION_FLOATING_LAYERS: "",
      FUSION_OPTION_LABEL_SELECTOR: "",
      FUSION_OPTION_SELECTOR: "",
      FUSION_POPUP_SHELL: "",
      FUSION_DISABLED_CLASS: "",
      dismissFusionLayer: async () => {
      },
      fusionAutoComplete: () => false,
      fusionConfirmButton: () => null,
      fusionDatePanel: () => null,
      fusionDriver: null,
      fusionIsSearchable: () => false,
      fusionIsTagMode: () => false,
      fusionLayerClosed: (layer, h) => !layer?.isConnected || !h.visible(layer),
      fusionListLimit: (base) => base,
      fusionMultiTags: () => null,
      fusionOverlayClosing: () => false,
      fusionSingleValues: () => [],
      fusionTrigger: (info) => info.root,
      isFusionSrOnly: () => false,
      parseFusionCalendarView: parseCalendarView,
      pickFusionDate: async () => ({ reason: "unsupported_control" }),
      pickFusionRange: async () => ({ reason: "unsupported_control" }),
      ...drivers2.fusion || {}
    };
    const I = {
      IVIEW_CALENDAR_CELL: "",
      IVIEW_DATE_PICKER: "",
      IVIEW_DIALOG_SELECTORS: "",
      IVIEW_FLOATING_LAYERS: "",
      iviewCalendarNear: () => null,
      iviewDriver: null,
      iviewFilterInput: () => null,
      iviewHiddenInput: () => null,
      iviewSelectLoading: () => false,
      iviewSelectOpen: () => false,
      iviewSelectOptionDisabled: () => false,
      iviewSelectOptionNodes: () => [],
      iviewSelectPopup: () => null,
      iviewSelectTrigger: (info) => info.combo || info.root,
      iviewSelectedTexts: () => [],
      iviewSelection: () => null,
      parseIviewCalendarView: parseCalendarView,
      pickIviewDate: async () => ({ reason: "unsupported_control" }),
      ...drivers2.iview || {}
    };
    const A = {
      ANTD_CASCADER_ITEM_SELECTOR: "",
      ANTD_CASCADER_MENU_SELECTOR: "",
      ANTD_CASCADERS: "",
      ANTD_DIALOG_CLOSE_SELECTOR: "",
      ANTD_DIALOG_SELECTORS: "",
      ANTD_DISABLED_OPTION_SELECTOR: "",
      ANTD_EMPTY_SELECTOR: "",
      ANTD_FLOATING_LAYERS: "",
      ANTD_MODAL_TITLE_SELECTOR: "",
      ANTD_OPTION_LABEL_SELECTOR: "",
      ANTD_OPTION_SELECTOR: "",
      ANTD_POPUPS: "",
      ANTD_POPUP_SHELLS: "",
      ANTD_ROOTS: "",
      ANTD_SPIN_SELECTOR: "",
      ANTD_TABS_ACTIVE_DISABLED_SELECTOR: "",
      ANTD_TABS_TAB_SELECTOR: "",
      antdAutoComplete: () => false,
      antdCascaderActive: () => false,
      antdCss: (node, selector) => scope2.ResumeProAntdPrefix?.css(node, selector) ?? selector,
      antdDriver: null,
      antdEmptyMarker: () => null,
      createAntdEmptyWait: (tracker) => tracker.settledAfterLoading,
      antdIsEmptyPopup: () => false,
      antdSelectLoading: () => false,
      antdIsSearchableRoot: () => false,
      antdLibraryVersion: () => "",
      antdMultiTags: () => null,
      antdNotFound: () => false,
      antdPeriodShown: () => "",
      antdSelectTrigger: (info) => info.combo || info.root,
      antdSelectedValues: () => [],
      antdTreeOptionMarked: () => false,
      antdTreeOptionNodes: () => [],
      antdTreeOptions: () => [],
      isAntdCalendarFollowsTyping: () => false,
      isAntdTreePopup: () => false,
      pickAntdPeriod: async () => ({ reason: "unsupported_control" }),
      ...drivers2.antd || {}
    };
    const E = {
      ELEMENT_AUTOCOMPLETE_ROOT: "",
      ELEMENT_CASCADER_LABEL_SELECTOR: "",
      ELEMENT_CASCADER_MENU_SELECTOR: "",
      ELEMENT_CASCADER_NODE_SELECTOR: "",
      ELEMENT_CASCADER_ROOT: "",
      ELEMENT_DIALOG_CLOSE_SELECTOR: "",
      ELEMENT_DIALOG_SELECTORS: "",
      ELEMENT_FLOATING_LAYERS: "",
      ELEMENT_POPUP_SHELLS: "",
      ELEMENT_ROOTS: "",
      ELEMENT_VIRTUAL_LIST_SELECTOR: "",
      elementCascadeChecked: () => false,
      elementCascaderActive: () => false,
      elementCascaderStrictRadio: () => null,
      elementDriver: null,
      elementIsSearchable: () => false,
      elementLibraryVersion: () => "",
      elementMultiTags: () => null,
      elementSelectEmpty: () => false,
      elementSelectLoading: () => false,
      elementSelectOptionNodes: (popup) => Array.from(popup.querySelectorAll('[role="option"]')),
      elementSelectTrigger: (info) => info.combo || info.root,
      elementSelectedValues: () => [],
      hasElementCascaderHoverZone: () => false,
      hasOpenElementPopup: () => false,
      hoverElementTrigger: () => null,
      isElementCascaderBranch: () => false,
      isElementMultiplePopup: () => false,
      ...drivers2.element || {}
    };
    const R = {
      ARCO_CASCADER_LABEL_SELECTOR: "",
      ARCO_CASCADER_MENU_SELECTOR: "",
      ARCO_CASCADER_NODE_SELECTOR: "",
      ARCO_CASCADER_ROOT: "",
      ARCO_DIALOG_SELECTORS: "",
      ARCO_DISABLED_OPTION_SELECTOR: "",
      ARCO_OPTION_SELECTOR: "",
      ARCO_POPUP_SHELLS: "",
      ARCO_ROOTS: "",
      arcoCascaderActivation: (node) => node,
      arcoCascaderActive: () => false,
      arcoDriver: null,
      arcoSelectTrigger: (info) => info.combo || info.root,
      arcoSelectedValues: () => [],
      ...drivers2.arco || {}
    };
    const L = {
      LAYUI_DIALOG_SELECTORS: "",
      LAYUI_DISABLED_OPTION_SELECTOR: "",
      LAYUI_SELECT_ROOT: "",
      layuiDriver: null,
      layuiOptionNodes: () => [],
      layuiPopup: () => null,
      layuiSelectedTexts: () => [],
      ...drivers2.layui || {}
    };
    const B = {
      BOSS_CASCADER_LABEL_SELECTOR: "",
      BOSS_FLOATING_LAYERS: "",
      BOSS_SEARCH_INPUT_SELECTOR: "",
      BOSS_SELECT_ROOT: "",
      BOSS_SELECTION_INPUT_SELECTOR: "",
      bossCalendar: () => null,
      bossDriver: null,
      bossOption: (list, value, _label, helpers) => sameOption(list, value, helpers),
      bossOptionNodes: () => [],
      bossPopup: () => null,
      bossSchoolRegion: () => null,
      bossSelectLoading: () => false,
      bossSelectedTexts: () => [],
      bossSelection: () => null,
      bossValueInput: () => null,
      isBossOptionDisabled: () => false,
      isBossSelectOpen: () => false,
      pickBossDate: async () => ({ reason: "unsupported_control" }),
      ...drivers2.boss || {}
    };
    const U = {
      UD_DROPDOWN: "",
      UD_ITEM: "",
      UD_TREE_NODE: "",
      isUdFreeText: () => false,
      isUdMultiple: () => false,
      isUdOption: () => false,
      isUdSelect: () => false,
      udDriver: null,
      udMultiTags: () => null,
      udOptions: () => [],
      udPopup: () => null,
      ...drivers2.ud || {}
    };
    const AR = {
      ARIA_POPUP_ROLES: '[role="listbox"], [role="tree"]',
      ARIA_WIRING: '[aria-haspopup]:not([aria-haspopup="false"]), [aria-controls], [aria-owns], [aria-expanded]',
      ariaOwnedPopup: () => ({ hasIds: false, popup: null, ambiguous: false }),
      ariaQueryInput: (info) => info?.el?.tagName === "INPUT" ? info.el : null,
      ariaSelectedTexts: () => [],
      ariaTreeOptionNodes: () => [],
      ariaTypeAheadInput: () => null,
      hasAriaSignals: () => false,
      hasAriaWiring: () => false,
      ...drivers2.aria || {}
    };
    const G = {
      AUTOCOMPLETE_TOKEN: /(?:^|[-_])auto-?complete$/i,
      BREADCRUMB_CLASS: /breadcrumb|(?:^|[\s_-])(?:label[-_]path|path[-_]item)(?:$|[\s_-])/i,
      DATE_VALUE: /^\s*\d{4}\s*[-./年]\s*\d{1,2}/,
      EXPAND_CAMEL: /[a-z](?:Arrow|Caret|Expand)/,
      EXPAND_CLASS: /(?:^|[-_\s])(?:arrow|caret)|(?:^|[-_\s])(?:expand|expandable|has-?children|submenu|postfix)(?:$|[-_\s])/i,
      FLOATING_WORDS: "",
      GENERIC_EMPTY: /^(?:暂无数据|无匹配数据|没有数据|无数据|这里什么都没有|暂无搜索结果|加载中|搜索中|no data|no results?|loading)/i,
      GENERIC_LOADING: /^(?:加载中|搜索中|loading)/i,
      HC_INNER: ":scope > .component-container > .component-input-inner",
      LOADING_TOKEN: /(?:^|[-_])loading$/i,
      coverOf: () => null,
      dialogTrigger: () => false,
      dialogValueMatches: () => false,
      dismissPickerDialog: async () => {
      },
      genericOptions: () => [],
      genericPopupFrom: () => null,
      hcAlreadySelected: () => false,
      hcDialogs: () => [],
      hcValue: () => "",
      hintLayer: () => false,
      layerWord: () => false,
      looksCalendar: () => false,
      pickDialog: async () => null,
      pickHcSelector: async () => ({ reason: "unsupported_control" }),
      pickYui: async () => ({ reason: "unsupported_control" }),
      yuiBox: () => null,
      ...drivers2.generic || {}
    };
    const joinSelectors = (...parts) => parts.filter(Boolean).join(", ");
    const isBossCampus = typeof nodeRequire === "function" ? nodeRequire("./boss-campus.js").isBossCampus : scope2.ResumeProIsBossCampus;
    const ROOTS = joinSelectors(A.ANTD_ROOTS, E.ELEMENT_ROOTS, R.ARCO_ROOTS, L.LAYUI_SELECT_ROOT);
    const SHELLS = joinSelectors(A.ANTD_POPUP_SHELLS, E.ELEMENT_POPUP_SHELLS, R.ARCO_POPUP_SHELLS, F.FUSION_POPUP_SHELL);
    const POPUPS = joinSelectors(SHELLS, A.ANTD_POPUPS, AR.ARIA_POPUP_ROLES);
    const MOKA_MENU = '.sd-Dropdown-dropdown, [class*="sd-Dropdown-dropdown-"]';
    const MOKA_TRIGGER = '.sd-Select-container, [class*="sd-Select-container-"]';
    const MOKA_ITEM = '.sd-Menu-content-item, [class*="sd-Menu-content-item-"]';
    const CALENDAR_CELL = joinSelectors(DEFAULT_CALENDAR_CELL, I.IVIEW_CALENDAR_CELL);
    const DIALOGS = joinSelectors(
      'dialog, [role="dialog"], [role="alertdialog"], [aria-modal="true"]',
      A.ANTD_DIALOG_SELECTORS,
      E.ELEMENT_DIALOG_SELECTORS,
      R.ARCO_DIALOG_SELECTORS,
      L.LAYUI_DIALOG_SELECTORS,
      I.IVIEW_DIALOG_SELECTORS,
      ".modal"
    );
    const REGION_TABS = joinSelectors('[role="tab"]', A.ANTD_TABS_TAB_SELECTOR);
    const VIRTUAL_MARKS = joinSelectors(BASE_VIRTUAL_MARKS, E.ELEMENT_VIRTUAL_LIST_SELECTOR);
    const FLOATING = joinSelectors(
      E.ELEMENT_FLOATING_LAYERS,
      A.ANTD_FLOATING_LAYERS,
      I.IVIEW_FLOATING_LAYERS,
      MOKA_MENU,
      U.UD_DROPDOWN,
      F.FUSION_FLOATING_LAYERS
    );
    const LAYERS = joinSelectors(
      DIALOGS,
      POPUPS,
      '[class*="popover" i], [class*="popper" i], [class*="popup" i], [class*="dropdown" i], [class*="picker-panel" i]'
    );
    const DIALOG_SETTLE_MS = 150;
    const POPUP_LEAVE_MS2 = 1e3;
    const GENERIC_LOADING_WAITS = 4;
    const ESC_LEAVE_MS = 600;
    const NEXT_LEVEL_MS = 300;
    const DRILL_STEADY_MS = 120;
    const FREE_TEXT_OPEN_MS = 600;
    const FREE_TEXT_STEADY_MS = 500;
    const FREE_TEXT_SETTLE_MS = 1e3;
    const FREE_TEXT_TYPED_MS = 1500;
    const SUGGEST_MS = 2e3;
    const TYPED_DATE_MS = 300;
    const LAYER_NODES_MAX = 5e3;
    const COLLAPSED_TAG = /^\+\s*\d+\s*(?:\.\.\.|…)?$/;
    const SPINNER_TOKEN = /(?:^|[-_])(?:loading|spin|spinner|spinning)$/i;
    const antdEnv = () => ({ antdPrefix: scope2.ResumeProAntdPrefix });
    const antd = (node, selector) => selector ? A.antdCss(node, selector, antdEnv()) : "";
    const isUdSelect2 = (info) => U.isUdSelect(info);
    const isAntdTreePopup2 = (popup, info) => A.isAntdTreePopup(popup, info, antdEnv());
    const antdAutoComplete2 = (info) => A.antdAutoComplete(info, antdEnv());
    const shown = (node) => defaultShown(node, F.isFusionSrOnly);
    const shownText2 = (root, el, ariaSelection = false) => shownText(root, el, { ariaSelection, shown, extraSkipSelector: U.UD_DROPDOWN });
    const dialogOf2 = (node) => dialogOf(node, { dialogSelector: DIALOGS, expandSelector: antd });
    const visibleDialogs2 = (info, h) => visibleDialogs(info, h, { dialogSelector: DIALOGS, expandSelector: antd });
    const isPresentDate2 = (text) => isPresentDate(text, scope2.ResumeProAIHelpers);
    const collapsedTag = (tag) => !tag.remove && (COLLAPSED_TAG.test(tag.text) || F.FUSION_COLLAPSED_TAG.test(tag.text));
    const outerPopup = (node) => SHELLS && node?.closest?.(antd(node, SHELLS)) || node;
    const ownedPopup = (info, visible) => AR.ariaOwnedPopup(info, visible, outerPopup);
    const queryInput = (info) => AR.ariaQueryInput(info, shown, B.BOSS_SELECTION_INPUT_SELECTOR);
    const listLimit = (popup, layer) => F.fusionListLimit(layer?.isConnected && layer.contains(popup) ? layer : popup);
    const partialList2 = (list, popup, layer) => partialList(list, popup, layer, { virtualMarks: VIRTUAL_MARKS, listLimit });
    const scanList2 = (ctx, h, read, popup, layer, value, englishLevel) => scanList(ctx, h, read, popup, layer, value, englishLevel, { listLimit });
    function isMokaOption(info, option, h) {
      if (!info.el.closest(MOKA_TRIGGER)) return false;
      const row = option.node.closest(MOKA_ITEM) || option.node.querySelector(MOKA_ITEM);
      return Boolean(row?.closest(MOKA_MENU) && h.visible(row) && trim(row.textContent) === option.full);
    }
    const isStructuredSingleOption = (info, option, h) => isMokaOption(info, option, h) || U.isUdOption(info, option, h);
    const genericPopupFrom2 = (node, info, h, minOptions = 2) => G.genericPopupFrom(node, info, h, minOptions, isStructuredSingleOption);
    function describe(target) {
      const el = target?.element || target;
      const tag = el?.tagName;
      if (tag === "HC-SUPER-SELECTOR") {
        return { el, root: el, combo: el.querySelector(G.HC_INNER), library: "hc", cascade: false, multiple: false };
      }
      if (G.yuiBox(el, tag)) {
        return { el, root: target?.root || el, combo: el, library: "yui", cascade: false, multiple: false };
      }
      const bossEnv = { includeDisabled: true, isBossCampus };
      const bossDet = el ? B.bossDriver?.detect?.(el, bossEnv) : null;
      if (bossDet && bossDet.kind === "cascader") {
        return { el, root: bossDet.root, combo: el, library: "boss", cascade: true, multiple: bossDet.multiple };
      }
      const bossNode = target?.root ? B.BOSS_SELECT_ROOT && target.root.matches?.(B.BOSS_SELECT_ROOT) ? target.root : null : el;
      const bossSelectDet = bossNode ? B.bossDriver?.detect?.(bossNode, bossEnv) : null;
      if (bossSelectDet && bossSelectDet.kind === "custom-select" && bossSelectDet.root.contains(el)) {
        return {
          el,
          root: bossSelectDet.root,
          combo: B.bossSelection(bossSelectDet.root) || el,
          library: "boss",
          cascade: false,
          multiple: bossSelectDet.multiple
        };
      }
      const iviewDet = el ? I.iviewDriver?.detect?.(el, { includeDisabled: true }) : null;
      if (iviewDet && iviewDet.kind !== "date") {
        return {
          el,
          root: iviewDet.root,
          combo: I.iviewSelection(iviewDet.root) || el,
          library: "iview",
          cascade: iviewDet.kind === "cascader" || target?.controlKind === "cascader",
          multiple: iviewDet.multiple
        };
      }
      const ownedSelectDrivers = [F.fusionDriver, A.antdDriver, E.elementDriver, R.arcoDriver, L.layuiDriver].filter(Boolean);
      const detectEnv = { includeDisabled: true, fusionDateSelector: "", antdPrefix: scope2.ResumeProAntdPrefix };
      for (const driver of el ? ownedSelectDrivers : []) {
        const det = driver.detect?.(el, detectEnv);
        if (det && (det.kind === "custom-select" || det.kind === "cascader")) {
          const dRoot = det.root;
          const dCombo = dRoot.matches('[role="combobox"]') ? dRoot : dRoot.querySelector('[role="combobox"]') || el;
          return {
            el,
            root: dRoot,
            combo: dCombo,
            library: driver.id,
            cascade: det.kind === "cascader" || target?.controlKind === "cascader",
            multiple: det.multiple
          };
        }
      }
      const udDet = el ? U.udDriver?.detect?.(el, { includeDisabled: true }) : null;
      const udRoot = udDet?.root || null;
      const outerGuardSel = joinSelectors(ROOTS, AR.ARIA_WIRING);
      const root = (udRoot && (!target?.root || target.root === udRoot || udRoot.contains(target.root) || target.root.contains(udRoot) && !(outerGuardSel && target.root.matches?.(antd(target.root, outerGuardSel)))) ? udRoot : target?.root) || el;
      let library = "aria";
      if (root && (!AR.hasAriaSignals(root, el) || !AR.hasAriaWiring(root, el))) library = "generic";
      const udMultiple = Boolean(udRoot && U.isUdMultiple(root));
      if (library === "generic") {
        return { el, root, combo: el, library, cascade: target?.controlKind === "cascader", multiple: udMultiple };
      }
      const cascade = target?.controlKind === "cascader";
      const combo = root?.matches?.('[role="combobox"]') ? root : root?.querySelector?.('[role="combobox"]') || el;
      const multiple = udMultiple || combo?.getAttribute?.("aria-multiselectable") === "true";
      return { el, root, combo, library, cascade: Boolean(cascade), multiple: Boolean(multiple) };
    }
    function acceptsFreeText(ctx) {
      const el = ctx.el;
      const info = describe(ctx.entry);
      if (ctx.kind !== "custom-select" || el?.tagName !== "INPUT" || el.readOnly || el.disabled) return false;
      if (!["text", "search"].includes(el.type)) return false;
      if (antdAutoComplete2(info) || F.fusionAutoComplete(info)) return true;
      if (!["aria", "generic"].includes(info.library)) return false;
      if (U.isUdFreeText(info, el)) return true;
      const autocomplete = (node2) => String(node2?.className || "").split(/\s+/).some((token) => G.AUTOCOMPLETE_TOKEN.test(token)) && node2.querySelectorAll('input:not([type="hidden"])').length <= 1;
      if (autocomplete(info.root)) return true;
      let node = el.parentElement;
      for (let depth = 0; node && depth < 4; depth += 1, node = node.parentElement) {
        if (autocomplete(node)) return true;
      }
      return false;
    }
    function multiTags(info) {
      const { root, library } = info;
      if (!root?.isConnected) return null;
      if (library === "antd") return A.antdMultiTags(root, collapsedTag, antdEnv());
      if (library === "element") return E.elementMultiTags(root, collapsedTag);
      if (library === "fusion") return F.fusionMultiTags(root, shown, collapsedTag);
      if (isUdSelect2(info)) return U.udMultiTags(root, shown, collapsedTag);
      return null;
    }
    function selectedTexts(info) {
      const { root, el, library, cascade } = info;
      if (!root?.isConnected) return null;
      if (library === "hc") return [G.hcValue(root)].filter(Boolean);
      if (library === "iview") return I.iviewSelectedTexts(root, el, shown);
      if (library === "element") {
        return E.elementSelectedValues(info, { shown, ownedPopup, collapsedTag, shownText: shownText2, helpers: scope2.ResumeProAIHelpers });
      }
      if (library === "arco") return R.arcoSelectedValues(root, { cascade, shown });
      if (library === "boss") return B.bossSelectedTexts(info, shown);
      if (library === "layui") return L.layuiSelectedTexts(root, el, scope2.ResumeProAIHelpers);
      if (info.multiple && !cascade && (["antd", "fusion"].includes(library) || isUdSelect2(info))) {
        const tags = multiTags(info);
        return tags ? tags.map((tag) => tag.text) : null;
      }
      if (library === "antd") return A.antdSelectedValues(root, el, { cascade, multiple: info.multiple, shown, collapsedTag }, antdEnv());
      if (F.fusionAutoComplete(info)) {
        const text = trim(el.tagName === "INPUT" ? el.value : "");
        return text ? [text] : [];
      }
      if (library === "fusion" && !cascade) return F.fusionSingleValues(root, el, scope2.ResumeProAIHelpers);
      if (library === "generic") {
        const text = trim(el.tagName === "INPUT" ? el.value : "") || shownText2(root, el);
        if (!text || scope2.ResumeProAIHelpers?.isPlaceholderOption(text) || text === trim(el.getAttribute?.("placeholder"))) return [];
        return [text];
      }
      if (library === "aria") {
        return AR.ariaSelectedTexts(info, { shown, helpers: scope2.ResumeProAIHelpers, extraSkipSelector: U.UD_DROPDOWN });
      }
      const value = el.tagName === "INPUT" ? trim(el.value) : el.getAttribute("role") === "combobox" ? shownText2(el, el, true) : "";
      if (!value || scope2.ResumeProAIHelpers?.isPlaceholderOption(value)) return [];
      return cascade ? value.split(/\s*(?:\/|>|→)\s*/).filter(Boolean) : [value];
    }
    function snapshot(target) {
      const info = describe(target);
      if (!info.root?.isConnected || !info.el?.isConnected) return null;
      return JSON.stringify({
        selection: selectedTexts(info),
        ...info.library === "boss" && !info.cascade ? { committed: B.bossValueInput(info)?.value ?? null, region: B.bossSchoolRegion(info) } : {},
        ...info.library === "iview" && !info.cascade ? { committed: I.iviewHiddenInput(info.root)?.value ?? null } : {},
        query: info.library !== "element" ? queryInput(info)?.value ?? null : null
      });
    }
    function hasExistingValue(target) {
      const info = describe(target);
      const values = selectedTexts(info);
      const query = queryInput(info);
      return values === null || values.length > 0 || Boolean(query && !query.readOnly && query.value);
    }
    function readSelection(target) {
      const info = describe(target);
      const texts = selectedTexts(info);
      return texts === null ? null : { texts, cascade: info.cascade };
    }
    function popups(doc, visible) {
      if (!POPUPS) return [];
      const all = Array.from(new Set(Array.from(doc.querySelectorAll(antd(doc, POPUPS)), outerPopup))).filter(
        (node) => visible(node) && !F.fusionOverlayClosing(node)
      );
      return all.filter((node) => !all.some((other) => other !== node && other.contains(node)));
    }
    const layerNodes = /* @__PURE__ */ new WeakMap();
    function shownLayers(doc, visible, structuredSelect = false) {
      const View = doc.defaultView;
      const floating = (node) => ["absolute", "fixed"].includes(View?.getComputedStyle(node).position);
      const shells = /* @__PURE__ */ new Set([
        ...popups(doc, visible),
        ...FLOATING ? Array.from(doc.querySelectorAll(antd(doc, FLOATING))).filter(visible) : []
      ]);
      if ((structuredSelect || isBossCampus?.(doc?.location?.hostname)) && B.BOSS_FLOATING_LAYERS) {
        doc.querySelectorAll(B.BOSS_FLOATING_LAYERS).forEach((node) => {
          if (visible(node)) shells.add(node);
        });
      }
      const worded = G.FLOATING_WORDS ? Array.from(doc.querySelectorAll(G.FLOATING_WORDS)).filter(
        (node) => !shells.has(node) && trim(node.textContent) && visible(node) && floating(node)
      ) : [];
      for (const layer of worded) {
        const nodes = layer.querySelectorAll("*");
        if (nodes.length <= LAYER_NODES_MAX) layerNodes.set(layer, new WeakSet(nodes));
      }
      return /* @__PURE__ */ new Set([...shells, ...worded]);
    }
    function staleLayer(node, info) {
      return Array.from(info.before || []).some((old) => {
        if (!old.isConnected || old.contains(info.root)) return false;
        if (node === old || node.contains(old)) return true;
        if (!old.contains(node)) return false;
        const known = layerNodes.get(old);
        return !known || known.has(node);
      });
    }
    const CASCADE_MENU_SELECTOR = joinSelectors(
      A.ANTD_CASCADER_MENU_SELECTOR,
      E.ELEMENT_CASCADER_MENU_SELECTOR,
      R.ARCO_CASCADER_MENU_SELECTOR,
      '[role="group"]'
    );
    const CASCADE_ITEM_SELECTOR = joinSelectors(
      A.ANTD_CASCADER_ITEM_SELECTOR,
      E.ELEMENT_CASCADER_NODE_SELECTOR,
      R.ARCO_CASCADER_NODE_SELECTOR,
      '[role="treeitem"]',
      '[role="option"]'
    );
    const OPTION_LABEL_SELECTOR = joinSelectors(
      A.ANTD_OPTION_LABEL_SELECTOR,
      E.ELEMENT_CASCADER_LABEL_SELECTOR,
      R.ARCO_CASCADER_LABEL_SELECTOR,
      B.BOSS_CASCADER_LABEL_SELECTOR,
      F.FUSION_OPTION_LABEL_SELECTOR
    );
    const DISABLED_OPTION_SELECTOR = joinSelectors(
      A.ANTD_DISABLED_OPTION_SELECTOR,
      ".is-disabled",
      R.ARCO_DISABLED_OPTION_SELECTOR,
      L.LAYUI_DISABLED_OPTION_SELECTOR,
      F.FUSION_DISABLED_CLASS
    );
    function optionNodes(popup, info, level, h) {
      if (info.cascade) {
        if (info.library === "boss") return B.bossOptionNodes(popup, info, level);
        if (info.library === "aria" && popup.getAttribute("role") === "tree") return AR.ariaTreeOptionNodes(popup, info, level);
        const columns = popup.querySelectorAll(antd(popup, CASCADE_MENU_SELECTOR));
        const column = columns[level];
        return column ? Array.from(column.querySelectorAll(antd(popup, CASCADE_ITEM_SELECTOR))) : [];
      }
      if (info.library === "antd" && isAntdTreePopup2(popup, info)) return A.antdTreeOptionNodes(popup, antdEnv());
      if (info.library === "element") return E.elementSelectOptionNodes(popup, h);
      if (info.library === "iview") return I.iviewSelectOptionNodes(popup);
      if (info.library === "layui") return L.layuiOptionNodes(popup);
      if (info.library === "boss") return B.bossOptionNodes(popup, info, level);
      const realSelector = info.library === "antd" ? antd(popup, A.ANTD_OPTION_SELECTOR) : info.library === "arco" ? R.ARCO_OPTION_SELECTOR : info.library === "fusion" ? F.FUSION_OPTION_SELECTOR : "";
      const real = realSelector ? Array.from(popup.querySelectorAll(realSelector)) : [];
      return real.length ? real : Array.from(popup.querySelectorAll('[role="option"]'));
    }
    function options(popup, info, level, h) {
      if ((info.library === "generic" || info.library === "aria" && !info.cascade && !popup.querySelector?.('[role="option"]')) && isUdSelect2(info) && (U.UD_DROPDOWN && popup.matches?.(U.UD_DROPDOWN) || U.UD_ITEM && popup.querySelector?.(U.UD_ITEM))) {
        const ud = U.udOptions(popup, h);
        if (ud.length || U.UD_TREE_NODE && Array.from(popup.querySelectorAll(U.UD_TREE_NODE)).some(h.visible)) return ud;
      }
      if (info.library === "generic") return G.genericOptions(popup, h).filter((option) => !G.layerWord(option, popup));
      const nodes = optionNodes(popup, info, level, h).filter(h.visible);
      if (info.library === "antd" && !info.cascade && A.antdNotFound(popup, nodes, G.GENERIC_EMPTY, antdEnv())) return [];
      if (info.library === "antd" && !info.cascade && isAntdTreePopup2(popup, info)) {
        return A.antdTreeOptions(popup, nodes, h, antdEnv());
      }
      return nodes.map((node) => {
        const label = OPTION_LABEL_SELECTOR && node.querySelector(antd(node, OPTION_LABEL_SELECTOR)) || node;
        const text = info.library === "aria" && info.cascade ? trim(
          node.getAttribute("aria-label") || Array.from(node.childNodes).filter((child) => child.nodeType !== 1 || !child.matches('[role="group"]')).map((child) => child.textContent).join(" ")
        ) : trim(label.textContent);
        return {
          node,
          text,
          value: node.getAttribute("data-value") ?? node.getAttribute("value") ?? text,
          disabled: node.getAttribute("aria-disabled") === "true" || Boolean(DISABLED_OPTION_SELECTOR && node.matches(antd(node, DISABLED_OPTION_SELECTOR))) || info.library === "boss" && B.isBossOptionDisabled(node) || info.library === "iview" && I.iviewSelectOptionDisabled(node) || Boolean(node.disabled)
        };
      });
    }
    function calendarView(layer, h, info = null) {
      if (info?.library === "fusion") return F.parseFusionCalendarView(layer, h);
      if (info?.library === "iview") return I.parseIviewCalendarView(layer, h);
      return parseCalendarView(layer, h);
    }
    function calendarNear(info, h) {
      if (info.library === "iview") return I.iviewCalendarNear(info, h, staleLayer);
      const doc = info.el.ownerDocument;
      const c = info.root.getBoundingClientRect();
      const near = (r) => r.right > c.left - 16 && r.left < c.right + 16 && r.top <= c.bottom + 60 && r.bottom >= c.top - 60;
      const found = Array.from(doc.querySelectorAll("[class]")).filter(
        (el) => CALENDAR_CLASS.test(String(el.getAttribute("class"))) && h.visible(el) && !el.contains(info.root) && (!info.root.contains(el) || innerPopup(el, info.root, info.el)) && !staleLayer(el, info)
      );
      const outermost = (panels) => panels.filter((el) => !panels.some((other) => other !== el && other.contains(el)));
      const isNear = (el) => near(el.getBoundingClientRect());
      const marked = [];
      const unmarked = [];
      for (const el of found) (el.querySelector(CALENDAR_CELL) ? marked : unmarked).push(el);
      const known = outermost(marked).filter(isNear);
      const nearby = known.length ? known : outermost(unmarked.filter((el) => isNear(el) && calendarView(el, h, info).mode));
      return nearby.length === 1 ? nearby[0] : null;
    }
    const driverDeps = () => ({
      shown,
      shownLayers,
      staleLayer,
      pickDate,
      clickRange,
      leaveCalendar,
      dialogOf: dialogOf2,
      pressSpot,
      press,
      isBossCampus,
      escLeaveMs: ESC_LEAVE_MS,
      popupLeaveMs: POPUP_LEAVE_MS2
    });
    const pickIviewDate2 = (ctx, raw, h, info, state) => I.pickIviewDate(ctx, raw, h, info, state, driverDeps());
    const pickBossDate2 = (ctx, raw, h) => B.pickBossDate(ctx, raw, h, driverDeps());
    const pickFusionDate2 = (ctx, raw, h) => F.pickFusionDate(ctx, raw, h, driverDeps());
    const pickFusionRange2 = (ctx, want, boxes, h) => F.pickFusionRange(ctx, want, boxes, h, driverDeps());
    const periodShown = (entry) => A.antdPeriodShown(entry, antdEnv());
    const pickPeriod = (ctx, raw, h) => A.pickAntdPeriod(ctx, raw, h, { leaveCalendar }, antdEnv());
    async function pickPresent(ctx, h, layer, info) {
      const marks = Array.from(layer.querySelectorAll("*")).filter(
        (el) => h.visible(el) && isPresentDate2(el.textContent) && !Array.from(el.children).some((child) => isPresentDate2(child.textContent))
      );
      if (marks.length !== 1) return { reason: "no_option_match" };
      const target = marks[0].closest("label") || marks[0];
      const reason = h.click(optionTarget(target), ctx, true);
      if (reason) return { reason };
      const accepted = () => info.library === "boss-date" ? isPresentDate2(info.el.value) && (!layer.isConnected || !h.visible(layer)) : (selectedTexts(info) || []).some(isPresentDate2) || isChecked(target);
      const done = await h.waitUntil(ctx, info.el.ownerDocument.documentElement, accepted, Boolean);
      return done.reason ? { reason: done.reason === "verification_timeout" ? "selection_not_committed" : done.reason } : { accepted };
    }
    async function pickDate(ctx, raw, h, layer, info) {
      const doc = info.el.ownerDocument;
      ctx.observed = { ...ctx.observed, popupRole: "calendar" };
      info.popup = layer;
      ctx.popup = layer;
      const current = () => {
        if (info.library !== "boss-date" && layer.isConnected && h.visible(layer)) return layer;
        const again = info.library === "boss-date" ? B.bossCalendar(info, h, staleLayer) : info.library === "fusion" ? F.fusionDatePanel(info, h, staleLayer) : calendarNear(info, h);
        if (again) {
          layer = again;
          info.popup = again;
          ctx.popup = again;
        }
        return again;
      };
      raw = h.helpers.rangeDateValue?.(raw, dateHint(ctx)) ?? raw;
      if (isPresentDate2(raw)) return pickPresent(ctx, h, layer, info);
      const target = dateTarget(raw, h.helpers);
      if (!target || target.y < 1900 || target.y > 2100) return { reason: "invalid_date" };
      let emptySince;
      let sawContent = false;
      const ready = (view2) => {
        if (view2?.mode) return true;
        if (info.library !== "generic" || sawContent) return false;
        if (!view2) {
          emptySince = void 0;
          return false;
        }
        if (view2.headYear || view2.headMonth || view2.hasYearRange || view2.dayCells || view2.months.length || view2.years.length) {
          sawContent = true;
          return false;
        }
        emptySince ??= Date.now();
        return Date.now() - emptySince >= 500;
      };
      const shownView = await h.waitUntil(ctx, doc.documentElement, () => current() && calendarView(layer, h, info), ready, 1500);
      if (shownView.reason) return { reason: shownView.reason === "verification_timeout" ? "unsupported_control" : shownView.reason };
      let view = shownView.value;
      const mode = view.mode;
      if (!mode) return { reason: "unsupported_control" };
      if (mode !== "year" && !target.m) return { reason: "invalid_date" };
      const dayDefaulted = mode === "date" && !target.d;
      const want = { ...target, d: target.d || 1 };
      const expected = mode === "date" ? `${want.y}-${pad2(want.m)}-${pad2(want.d)}` : mode === "month" ? `${want.y}-${pad2(want.m)}` : String(want.y);
      const preciseCells = info.library === "boss-date" || info.library === "iview";
      const numeric = (text) => h.helpers.numericDateText?.(text) ?? text;
      const read = (text) => shownDate(numeric(text), mode);
      const accepted = () => info.library === "boss-date" ? read(info.el.value) === expected && (!layer.isConnected || !h.visible(layer)) : info.library === "iview" ? read(info.el.value) === expected && !current() : info.library === "fusion" ? read(info.el.value) === expected && F.fusionLayerClosed(layer, h) : (selectedTexts(info) || []).some((text) => read(text) === expected) || info.el.tagName === "INPUT" && read(info.el.value) === expected;
      ctx.observed = { ...ctx.observed, calendarMode: mode };
      const shownNow = () => info.library === "boss-date" ? info.el.value : [...selectedTexts(info) || [], info.el.tagName === "INPUT" ? info.el.value : ""].map(numeric).join(" ");
      const original = read(shownNow());
      const missed = () => {
        const now = read(shownNow());
        if (now && now !== expected && now !== original) ctx.observed = { ...ctx.observed, after: "other" };
        return { reason: "selection_not_committed" };
      };
      if (mode === "date" && view.input && !ctx.noCalendarTyping) {
        const input = view.input;
        const sep = input.value.includes("/") ? "/" : "-";
        const reason = h.stop(ctx, true);
        if (reason) return { reason };
        const face = (seen) => `${seen.head}|${seen.picked.join(",")}`;
        const untyped = face(view);
        h.write(input, [want.y, pad2(want.m), pad2(want.d)].join(sep), ctx);
        h.input(input);
        await new Promise((resolve) => setTimeout(resolve, 0));
        const caughtUp = (seen) => {
          if (!seen) return false;
          if (seen.headYear && seen.headYear !== want.y || seen.headMonth && seen.headMonth !== want.m) return false;
          if (seen.picked.length && seen.headYear && seen.headMonth) return seen.picked.includes(want.d);
          return face(seen) !== untyped && (!seen.picked.length || seen.picked.includes(want.d));
        };
        const followsTyping = A.isAntdCalendarFollowsTyping(input);
        const caught = followsTyping ? await h.waitUntil(ctx, doc.documentElement, () => current() && calendarView(layer, h, info), caughtUp, TYPED_DATE_MS) : {};
        if (caught.reason && caught.reason !== "verification_timeout") return { reason: caught.reason };
        const stopped = h.stop(ctx, true);
        if (stopped) return { reason: stopped };
        const still = caught.reason ? current() && calendarView(layer, h, info) : null;
        if (!caught.reason || !(still && (still.headYear && still.headMonth || still.picked.length))) {
          const View = doc.defaultView;
          if (input.isConnected) {
            for (const type of ["keydown", "keypress", "keyup"]) {
              input.dispatchEvent(new View.KeyboardEvent(type, { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true }));
            }
          }
          const typed = await h.waitUntil(ctx, doc.documentElement, () => accepted() && !current(), Boolean, 600);
          if (!typed.reason) return { accepted, dayDefaulted, typedDate: true };
          if (typed.reason !== "verification_timeout") return { reason: typed.reason };
        }
        if (!current()) return missed();
      }
      for (let step = 0; step < 40; step += 1) {
        if (!current()) return missed();
        view = calendarView(layer, h, info);
        let node = null;
        let last = false;
        if (view.mode === "date") {
          if (view.headYear === want.y && view.headMonth === want.m) {
            const hits = view.days.filter((cell) => cell.value === want.d);
            node = hits.length === 1 ? hits[0].node : null;
            last = true;
          } else if (view.headYearNode && view.headYear !== want.y) {
            node = view.headYearNode;
          } else {
            node = view.button("month", want.y * 12 + want.m < view.headYear * 12 + view.headMonth ? -1 : 1) || view.headMonthNode || view.headYearNode;
          }
        } else if (view.mode === "month") {
          if (!view.headYear || view.headYear === want.y) {
            const hits = view.months.filter((cell) => cell.value === want.m && (!preciseCells || !cell.disabled));
            node = hits.length === 1 ? hits[0].node : null;
            last = mode === "month";
          } else {
            node = view.button("year", want.y < view.headYear ? -1 : 1) || view.headYearNode;
          }
        } else if (view.mode === "year") {
          const hits = view.years.filter((cell) => cell.value === want.y);
          if (hits.length === 1 && (!preciseCells || !hits[0].disabled)) {
            node = hits[0].node;
            last = mode === "year";
          } else if (!hits.length) {
            node = view.button("year", want.y < Math.min(...view.years.map((cell) => cell.value)) ? -1 : 1);
          }
        }
        if (!node) return { reason: "no_option_match" };
        const looks = () => {
          if (!current()) return null;
          const seen = calendarView(layer, h, info);
          return [
            seen.dayCells,
            seen.months.length,
            seen.years.length,
            seen.headYear,
            seen.headMonth,
            seen.days.map((cell) => cell.value).join(","),
            seen.years.map((cell) => cell.value).join(",")
          ].join("|");
        };
        const before = looks();
        const reason = h.click(node, ctx, last);
        if (reason) return { reason };
        if (last) break;
        const moved = await h.waitUntil(ctx, doc.documentElement, looks, (seen) => seen !== null && seen !== before, 1e3);
        if (moved.reason) return moved.reason === "verification_timeout" ? missed() : { reason: moved.reason };
      }
      if (info.library === "fusion" && !F.fusionLayerClosed(layer, h)) {
        const readyConfirm = await h.waitUntil(ctx, doc.documentElement, () => accepted() || F.fusionConfirmButton(layer, h), Boolean, 200);
        if (readyConfirm.reason && readyConfirm.reason !== "verification_timeout") return { reason: readyConfirm.reason };
        const confirm = !accepted() && !F.fusionLayerClosed(layer, h) ? F.fusionConfirmButton(layer, h) : null;
        if (confirm) {
          const why = h.click(confirm, ctx, true);
          if (why) return { reason: why };
        }
      }
      const done = await h.waitUntil(ctx, doc.documentElement, accepted, Boolean);
      if (done.reason) return done.reason === "verification_timeout" ? missed() : { reason: done.reason };
      return { accepted, dayDefaulted };
    }
    async function pickRange(ctx, want, boxes, h) {
      const doc = ctx.el.ownerDocument;
      const info = { el: boxes[0], root: ctx.entry.root, before: ctx.popupsBeforeFocus || shownLayers(doc, h.visible) };
      const reason = h.click(boxes[0], ctx);
      if (reason) return { reason };
      const opened = await h.waitUntil(ctx, doc.documentElement, () => calendarNear(info, h), Boolean, 1500);
      if (opened.reason) return { reason: opened.reason === "verification_timeout" ? "options_not_rendered" : opened.reason };
      const layer = opened.value;
      ctx.observed = { ...ctx.observed, library: "generic", popupRole: "calendar" };
      let outcome;
      try {
        outcome = await clickRange(ctx, want, h, layer);
      } catch {
        outcome = { reason: "operation_failed" };
      }
      if (outcome.reason && !h.stop(ctx)) await leaveCalendar(ctx, boxes[0], ctx.entry.root, layer, h);
      return outcome;
    }
    async function clickRange(ctx, want, h, layer, { panelsOf = rangePanels, dateOnly = false, confirmOf = null, parseView = calendarView } = {}) {
      const doc = ctx.el.ownerDocument;
      const panels = () => layer.isConnected && h.visible(layer) ? panelsOf(layer, h) : null;
      const views = () => panels()?.map((panel) => ({ panel, view: parseView(panel, h) })) || null;
      if (Array.from(layer.querySelectorAll('[class*="time-picker" i], [class*="time-header" i]')).some(h.visible)) {
        return { reason: "unsupported_control" };
      }
      const ready = (seen) => Boolean(seen && (dateOnly ? seen.every(({ view }) => view.dayCells >= 28) : seen[0].view.dayCells >= 28 || seen[0].view.months.length >= 12));
      const shownRange = await h.waitUntil(ctx, doc.documentElement, views, ready, 1500);
      if (shownRange.reason) return { reason: shownRange.reason === "verification_timeout" ? "unsupported_control" : shownRange.reason };
      const mode = shownRange.value[0].view.dayCells >= 28 ? "date" : "month";
      const at = (view) => view?.headYear && (mode === "month" || view.headMonth) ? view.headYear * 12 + (mode === "month" ? 0 : view.headMonth) : 0;
      const signature = () => (views() || []).map(({ view }) => at(view)).join("|");
      for (const date of want) {
        const goal = date.y * 12 + (mode === "month" ? 0 : date.m);
        let target = null;
        for (let step = 0; !target; step += 1) {
          const seen = views();
          if (!seen || seen.some(({ view }) => !at(view))) return { reason: "unsupported_control" };
          target = seen.find(({ view }) => at(view) === goal) || null;
          if (target) break;
          if (step >= 60) return { reason: "no_option_match" };
          const [left, right] = seen;
          const dir = goal < at(left.view) ? -1 : 1;
          const moving = dir < 0 || goal < at(right.view) ? left : right;
          const diff = Math.abs(goal - at(moving.view));
          const levels = mode === "month" ? ["year"] : diff >= 12 ? ["year", "month"] : ["month"];
          const pick = (view) => levels.map((level) => view.button(level, dir)).find(Boolean);
          const button = pick(moving.view) || pick(parseView(layer, h));
          if (!button) return { reason: "no_option_match" };
          const before = signature();
          const reason2 = h.click(button, ctx);
          if (reason2) return { reason: reason2 };
          const moved = await h.waitUntil(ctx, doc.documentElement, signature, (now) => Boolean(now) && now !== before, 1e3);
          if (moved.reason) return { reason: moved.reason === "verification_timeout" ? "selection_not_committed" : moved.reason };
        }
        const hits = mode === "date" ? target.view.days.filter((cell) => cell.value === (date.d || 1)) : target.view.months.filter((cell) => cell.value === date.m);
        if (hits.length !== 1) return { reason: "no_option_match" };
        const reason = h.click(hits[0].node, ctx, true);
        if (reason) return { reason };
      }
      if (confirmOf && !F.fusionLayerClosed(layer, h)) {
        const readyConfirm = await h.waitUntil(ctx, doc.documentElement, () => F.fusionLayerClosed(layer, h) || confirmOf(layer, h), Boolean, 200);
        if (readyConfirm.reason && readyConfirm.reason !== "verification_timeout") return { reason: readyConfirm.reason };
        const confirm = !F.fusionLayerClosed(layer, h) ? confirmOf(layer, h) : null;
        if (confirm) {
          const why = h.click(confirm, ctx, true);
          if (why) return { reason: why };
        }
      }
      const closed = await h.waitUntil(ctx, doc.documentElement, () => F.fusionLayerClosed(layer, h), Boolean);
      return closed.reason ? { reason: closed.reason === "verification_timeout" ? "selection_not_committed" : closed.reason } : {};
    }
    async function leaveRange(ctx, boxes, h, before = /* @__PURE__ */ new Set()) {
      const layer = calendarNear({ el: boxes[0], root: ctx.entry.root, before }, h);
      if (layer && !h.stop(ctx)) await leaveCalendar(ctx, boxes[1], ctx.entry.root, layer, h);
      return Boolean(layer?.isConnected && h.visible(layer));
    }
    async function leaveCalendar(ctx, el, root, layer, h) {
      if (F.fusionDriver?.matchesPopup?.(layer) || F.fusionDriver?.detect?.(root, { includeDisabled: true })) {
        return await F.dismissFusionLayer(ctx, el, root, layer, h, driverDeps());
      }
      const doc = el.ownerDocument;
      const gone = () => F.fusionLayerClosed(layer, h);
      if (gone()) return;
      const dialog = dialogOf2(root);
      if (dialog) {
        const spot = pressSpot(root, dialog);
        if (spot) press(spot);
      } else {
        el.dispatchEvent(new doc.defaultView.KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, which: 27, bubbles: true }));
        const left = await h.waitUntil(ctx, doc.documentElement, gone, Boolean, ESC_LEAVE_MS);
        if (left.reason === "verification_timeout" && !gone() && !h.stop(ctx)) press(doc.body);
      }
      if (!h.stop(ctx)) await h.waitUntil(ctx, doc.documentElement, gone, Boolean, POPUP_LEAVE_MS2);
    }
    function hasOpenPopup(ctx, info, h, owned = ownedPopup(info, h.visible)) {
      if (info.combo.getAttribute("aria-expanded") === "true" && (owned.popup || info.library === "boss")) return true;
      return E.hasOpenElementPopup(ctx, info, h, { popups, staleLayer });
    }
    function clickTrigger(ctx, info, h) {
      const trigger = info.cascade ? info.el : info.library === "antd" ? A.antdSelectTrigger(info, antdEnv()) : info.library === "element" ? E.elementSelectTrigger(info) : info.library === "fusion" ? F.fusionTrigger(info) : info.library === "iview" ? I.iviewSelectTrigger(info) : info.library === "arco" ? R.arcoSelectTrigger(info) : info.combo;
      const hovered = E.hoverElementTrigger(ctx, info, trigger, h, () => hasOpenPopup(ctx, info, h));
      if (hovered !== null) return hovered;
      return h.click(info.library === "generic" ? G.coverOf(trigger, info) || trigger : trigger, ctx);
    }
    async function perform(ctx, raw, h, state) {
      const info = describe(ctx.entry);
      state.info = info;
      const iviewPicker = ctx.kind === "date" && I.IVIEW_DATE_PICKER && info.el?.closest(I.IVIEW_DATE_PICKER);
      if (iviewPicker) {
        info.root = iviewPicker;
        info.library = "iview";
        return await pickIviewDate2(ctx, raw, h, info, state);
      }
      info.requireCommitSignal = info.library === "aria" && ctx.startedEditable;
      info.requireCascadeSignal = info.library === "element" && info.cascade && ctx.startedEditable;
      info.freeText = acceptsFreeText(ctx);
      if (!info.root) return { reason: "unsupported_control" };
      const englishLevel = !info.cascade && !info.freeText && h.helpers.isEnglishLevelLabel?.(ctx.entry?.binding?.label);
      if (englishLevel && h.helpers.controlChoiceValue) raw = h.helpers.controlChoiceValue(ctx.entry.binding, [], raw);
      if (info.multiple || ctx.hints.multiple === true) {
        return info.multiple && !info.cascade && (["antd", "element", "fusion"].includes(info.library) || isUdSelect2(info)) ? await pickMultiple(ctx, raw, h, info, state) : { reason: "unsupported_control" };
      }
      const regions = scope2.ResumeProRegions;
      const wholeValue = Array.isArray(raw) ? raw.map(trim).join("/") : trim(raw);
      let region = (info.cascade || info.library === "generic") && regions?.resolve ? regions.resolve(wholeValue) : null;
      const namedParts = region ? region.path.filter((part) => !part.placeholder) : [];
      const municipalityOnly = !info.cascade && namedParts.length === 1 && namedParts[0].level === 0 && Boolean(regions.resolve(`${namedParts[0].name}/市辖区`)) ? namedParts[0] : null;
      if (region && !info.cascade && !municipalityOnly && namedParts.length < 2) region = null;
      const elementRegion = region && info.cascade && info.library === "element";
      if (info.library === "generic" && info.cascade && !region) return { reason: "unsupported_control" };
      const desired = info.cascade ? Array.isArray(raw) ? raw.map(trim) : trim(raw).split(/\s*(?:\/|>|→)\s*/) : [trim(raw)];
      const searchLabel = !info.cascade && !info.freeText ? ctx.entry?.binding?.label : void 0;
      const mainland = !info.cascade && !info.freeText ? ctx.entry?.binding?.mainlandChina : void 0;
      const searchPlan = (text) => {
        if (info.freeText) return { queries: [text] };
        if (mainland) return { queries: [.../* @__PURE__ */ new Set([text, "China", "中国", "大陆", "内地", "Mainland"])] };
        return optionSearchPlan(h.helpers, text, searchLabel, englishLevel);
      };
      const sameText = (text, value) => h.helpers.isSameOptionText ? h.helpers.isSameOptionText(text, value, englishLevel) : h.helpers.normalizeText(text) === h.helpers.normalizeText(value);
      const wantedIn = (list, level) => info.cascade || !h.helpers.controlChoiceValue ? desired[level] : h.helpers.controlChoiceValue(ctx.entry?.binding, list, desired[level]);
      if (!desired.length || desired.length > 8 || desired.some((value) => !value)) return { reason: "no_option_match" };
      const safeSearch = (input) => input?.tagName === "INPUT" && !input.readOnly && !input.disabled && ["text", "search", "email", "tel", "url"].includes(input.type);
      state.safeSearch = safeSearch;
      if (info.library === "hc") return G.pickHcSelector(ctx, desired[0], h, info, state);
      if (info.library === "yui") return await G.pickYui(ctx, desired[0], h, info, state);
      const dateWanted = info.library === "generic" && !info.cascade && (ctx.kind === "date" || G.DATE_VALUE.test(desired[0]) || isPresentDate2(desired[0]));
      const firstDate = h.helpers.rangeDateParts?.(desired[0])?.[0] ?? desired[0];
      const calendarWanted = dateWanted || info.library === "generic" && !info.cascade && G.DATE_VALUE.test(h.helpers.numericDateText?.(firstDate) ?? firstDate);
      const bossLabel = String(ctx.entry?.binding?.label || "").trim();
      if (info.library === "boss" && !info.cascade && !B.isBossSelectOpen(info.root)) {
        const accepted2 = () => {
          const selected = selectedTexts(info);
          return !B.isBossSelectOpen(info.root) && selected?.length === 1 && Boolean(B.bossOption([{ text: selected[0] }], desired[0], bossLabel, h.helpers).option);
        };
        if (accepted2()) return { accepted: accepted2 };
      }
      if (info.library === "generic" && !dateWanted) {
        const sameAsWanted = (text) => {
          const full = trim(text);
          const [first, ...rest] = full.split(/\s*\/\s*/);
          const primary = rest.length && /^[\x20-\x7e]+$/.test(rest.join("/")) ? first : full;
          const shownRegion = region && regions.resolve(full);
          const names = (path) => path.filter((part) => !part.placeholder).map((part) => part.name).join("/");
          return [full, primary].some((value) => sameText(value, wholeValue)) || Boolean(shownRegion && names(shownRegion.path) === names(region.path));
        };
        const shownNow = selectedTexts(info);
        if (shownNow?.length === 1 && sameAsWanted(shownNow[0])) {
          return { accepted: () => (selectedTexts(info) || []).length === 1 && sameAsWanted(selectedTexts(info)[0]) };
        }
      }
      const doc = info.el.ownerDocument;
      const before = ctx.popupsBeforeFocus || shownLayers(doc, h.visible, info.library === "boss");
      info.before = before;
      const touched = /* @__PURE__ */ new Set();
      const View = doc.defaultView || (typeof window !== "undefined" ? window : null);
      if (info.library === "generic" && View?.MutationObserver) {
        state.watch = new View.MutationObserver((records) => {
          for (const record of records) {
            if (record.type === "attributes") touched.add(record.target);
            else record.addedNodes.forEach((node) => {
              if (node.nodeType === 1) touched.add(node);
            });
          }
        });
        state.watch.observe(doc.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ["class", "style", "hidden"] });
      }
      const genericOpened = (minOptions = 2) => {
        const layers = /* @__PURE__ */ new Map();
        for (const node of touched) {
          const box = genericPopupFrom2(node, info, h, minOptions);
          if (box && !staleLayer(box, info) && (!layers.has(box) || node.contains(layers.get(box)))) layers.set(box, node);
        }
        const found = Array.from(layers.keys());
        const outer = found.filter((node) => !found.some((other) => other !== node && other.contains(node)));
        if (outer.length !== 1) return outer.length > 1 ? { reason: "ambiguous_popup" } : null;
        const layer = layers.get(outer[0]);
        const inputs = Array.from(layer.querySelectorAll("input")).filter((input) => state.safeSearch(input) && h.visible(input));
        return { popup: outer[0], layer: inputs.length <= 1 ? layer : outer[0] };
      };
      const layuiList = () => info.library === "layui" ? L.layuiPopup(info.root, h.visible) : null;
      const initiallyOwned = ownedPopup(info, h.visible);
      const ariaTypeAhead = AR.ariaTypeAheadInput(info, initiallyOwned, queryInput);
      const alreadyOpen = hasOpenPopup(ctx, info, h, initiallyOwned) || layuiList() || info.library === "boss" && B.isBossSelectOpen(info.root) || info.library === "iview" && I.iviewSelectOpen(info.root);
      const beforeDialogs = !alreadyOpen && !calendarWanted && !info.freeText ? new Set(visibleDialogs2(info, h)) : null;
      state.clickedAt = Date.now();
      if (!alreadyOpen) {
        const reason = clickTrigger(ctx, info, h);
        if (reason) return { reason };
      }
      const findOpened = () => {
        if (info.library === "boss") return B.bossPopup(info, h, staleLayer);
        if (info.library === "iview") return I.iviewSelectPopup(info, h, staleLayer);
        if (info.library === "generic") {
          if (isUdSelect2(info)) {
            const ud = U.udPopup(info, h, staleLayer);
            if (ud) return ud;
          }
          const marked = popups(doc, h.visible).filter(
            (node) => !before.has(node) && !node.contains(info.root) && node.querySelector('[role="option"]')
          );
          return marked.length > 1 ? { reason: "ambiguous_popup" } : marked.length === 1 ? { popup: marked[0] } : genericOpened();
        }
        if (info.library === "layui") {
          const list = layuiList();
          return list ? { popup: list } : null;
        }
        const owned = ownedPopup(info, h.visible);
        if (owned.ambiguous) return { reason: "ambiguous_popup" };
        if (owned.popup) return { popup: owned.popup };
        if (owned.hasIds && info.library === "aria") return null;
        const added = popups(doc, h.visible).filter(
          (node) => !before.has(node) && (!["element", "fusion", "aria"].includes(info.library) || !staleLayer(node, info))
        );
        return added.length > 1 ? { reason: "ambiguous_popup" } : added.length === 1 ? { popup: added[0] } : null;
      };
      let pendingDialog = null;
      let dialogSince = 0;
      const findLayer = () => {
        const opened2 = findOpened();
        if (!beforeDialogs || opened2?.reason || opened2 && !opened2.layer && !opened2.popup.matches(antd(doc, DIALOGS))) return opened2;
        const added = visibleDialogs2(info, h).filter((node) => !beforeDialogs.has(node));
        if (opened2 && !added.some((node) => node.contains(opened2.popup))) return opened2;
        const outer = added.filter((node) => !added.some((other) => other !== node && other.contains(node)));
        const candidate = outer.length > 1 ? { reason: "ambiguous_popup" } : outer.length ? { popup: outer[0], dialog: true } : null;
        if (candidate?.popup !== pendingDialog?.popup || candidate?.reason !== pendingDialog?.reason) dialogSince = Date.now();
        pendingDialog = candidate;
        return Date.now() - dialogSince >= DIALOG_SETTLE_MS ? candidate : null;
      };
      let opened = await h.waitUntil(
        ctx,
        doc.documentElement,
        findLayer,
        Boolean,
        info.freeText ? Math.min(FREE_TEXT_OPEN_MS, h.timeoutMs ?? FREE_TEXT_OPEN_MS) : void 0
      );
      if (opened.reason === "verification_timeout" && pendingDialog) opened = { value: pendingDialog };
      if (calendarWanted && opened.reason === "verification_timeout") {
        const open = calendarNear(info, h);
        if (open) opened = { value: { popup: open, layer: open } };
      }
      if (calendarWanted && opened.reason === "verification_timeout" && !h.stop(ctx, true)) {
        info.el.dispatchEvent(new doc.defaultView.FocusEvent("focus"));
        info.el.dispatchEvent(new doc.defaultView.FocusEvent("focusin", { bubbles: true }));
        opened = await h.waitUntil(ctx, doc.documentElement, () => genericOpened(), Boolean);
      }
      let typedFirst = false;
      let typedAt = 0;
      const typeSearch = (input, query) => {
        if (state.searchInput !== input) state.searchBefore = input.value;
        state.searchInput = input;
        state.query = query;
        state.searchable = true;
        if (info.freeText || info.library === "generic" || input === ariaTypeAhead) h.type(input, query, ctx);
        else {
          h.write(input, query, ctx);
          h.input(input);
        }
        typedAt = Date.now();
      };
      const typeInto = info.library === "boss" ? B.BOSS_SELECTION_INPUT_SELECTOR && info.combo.querySelector(B.BOSS_SELECTION_INPUT_SELECTOR) || info.combo.querySelector("input") : info.library === "generic" || info.freeText ? info.el : ariaTypeAhead ? ariaTypeAhead : ["antd", "element", "fusion"].includes(info.library) && !info.cascade && !antdAutoComplete2(info) && !F.fusionAutoComplete(info) ? Array.from(info.root.querySelectorAll("input")).find((input) => safeSearch(input) && h.visible(input)) : null;
      if (typeInto && !dateWanted && opened.reason === "verification_timeout" && safeSearch(typeInto) && h.visible(typeInto)) {
        for (const query of searchPlan(desired[0]).queries) {
          if (opened.reason !== "verification_timeout" || !typeInto.isConnected || !safeSearch(typeInto) || !h.visible(typeInto)) break;
          const reason = h.stop(ctx, true);
          if (reason) return { reason };
          typeSearch(typeInto, query);
          typedFirst = true;
          opened = await h.waitUntil(
            ctx,
            doc.documentElement,
            info.library === "generic" ? () => isUdSelect2(info) && U.udPopup(info, h, staleLayer) || genericOpened(1) : findOpened,
            Boolean,
            info.freeText ? Math.min(FREE_TEXT_TYPED_MS, h.timeoutMs ?? FREE_TEXT_TYPED_MS) : void 0
          );
        }
      }
      if (opened.reason) return { reason: opened.reason === "verification_timeout" ? "options_not_rendered" : opened.reason };
      if (opened.value.reason) return opened.value;
      let popup = opened.value.popup;
      ctx.popup = opened.value.layer || popup;
      info.popup = popup;
      state.openMs = alreadyOpen ? 0 : Date.now() - state.clickedAt;
      const dialog = opened.value.dialog ? popup : null;
      const role = dialog ? "component" : popup.getAttribute("role");
      ctx.observed = { library: info.library, popupRole: ["listbox", "tree", "menu"].includes(role) ? role : "component" };
      if (dialog) {
        state.openedDialog = dialog;
        if (!region) region = regions?.resolve?.(wholeValue);
      }
      const multiplePopup = () => popup.getAttribute("aria-multiselectable") === "true" || Boolean(popup.querySelector('[aria-multiselectable="true"]')) || info.library === "element" && E.isElementMultiplePopup(popup);
      if (!dialog && multiplePopup()) {
        if (!info.cascade && !typedFirst && ["antd", "element", "fusion"].includes(info.library)) {
          info.multiple = true;
          return await pickMultiple(ctx, raw, h, info, state, popup);
        }
        return { reason: "unsupported_control" };
      }
      if (!dialog && info.library === "generic" && G.looksCalendar(ctx.popup, popup, h, calendarView)) {
        if (calendarWanted) return await pickDate(ctx, desired[0], h, ctx.popup, info);
        ctx.observed.popupRole = "calendar";
        const meta = ctx.entry?.binding || ctx.entry;
        const el = info.el || ctx.el;
        const arrivalField = meta || el ? {
          ...meta && typeof meta === "object" ? meta : {},
          name: meta?.name || meta?.anchorName || el?.getAttribute?.("name") || "",
          idAttr: meta?.idAttr || meta?.anchorId || el?.id || "",
          ariaLabel: meta?.ariaLabel || el?.getAttribute?.("aria-label") || "",
          placeholder: meta?.placeholder || meta?.inferredPlaceholder || el?.getAttribute?.("placeholder") || ""
        } : null;
        return { reason: h.helpers?.isRelativeArrival?.(arrivalField, desired[0]) ? "relative_date" : "unsupported_control" };
      }
      if (dateWanted) return { reason: "unsupported_control" };
      const candidates = info.library === "generic" ? [...ctx.popup.querySelectorAll("input"), info.combo, ...info.root.querySelectorAll("input")] : [info.combo, ...info.root.querySelectorAll("input"), ...popup.querySelectorAll("input")];
      const linkedSearch = ariaTypeAhead && safeSearch(ariaTypeAhead) && h.visible(ariaTypeAhead) ? ariaTypeAhead : null;
      const searchInput = linkedSearch || candidates.find(
        (input) => safeSearch(input) && h.visible(input) && (info.library !== "boss" || B.BOSS_SEARCH_INPUT_SELECTOR && input.matches(B.BOSS_SEARCH_INPUT_SELECTOR))
      );
      const searchable = !dialog && !info.cascade && searchInput && (linkedSearch || ctx.hints.searchable === true || info.library === "generic" || info.library === "boss" || E.elementIsSearchable(info, searchInput) && safeSearch(searchInput) || F.fusionIsSearchable(info, searchInput) && safeSearch(searchInput) || info.library === "iview" && info.root.contains(searchInput) && safeSearch(searchInput) && I.iviewFilterInput(info.root, h.visible) === searchInput || info.combo.getAttribute("aria-autocomplete") === "list" || searchInput.getAttribute("aria-autocomplete") === "list" || searchInput.getAttribute("role") === "searchbox" || searchInput.type === "search" || Boolean(B.BOSS_SELECTION_INPUT_SELECTOR && searchInput.matches(B.BOSS_SELECTION_INPUT_SELECTOR)) || A.antdIsSearchableRoot(info.root, antdEnv()));
      let searchDone = typedFirst;
      state.searchable = Boolean(searchable || typedFirst);
      const optionKey = (option) => option.full ?? option.text;
      const seenOptions = /* @__PURE__ */ new Set();
      const readOptions = (level) => {
        if (info.library === "boss") {
          const current = B.bossPopup(info, h, staleLayer)?.popup;
          if (!current) return [];
          popup = current;
          ctx.popup = current;
          info.popup = current;
        }
        if (info.library === "iview") {
          const current = I.iviewSelectPopup(info, h, staleLayer)?.popup;
          if (!current) return [];
          popup = current;
          ctx.popup = current;
          info.popup = current;
        }
        if (info.library === "generic" && (!popup.isConnected || isUdSelect2(info) && !h.visible(popup))) {
          const again = isUdSelect2(info) && U.udPopup(info, h, staleLayer) || genericOpened(searchDone ? 1 : 2);
          if (again?.popup) {
            popup = again.popup;
            ctx.popup = again.layer || popup;
            info.popup = popup;
          }
        }
        if (!popup.isConnected) {
          const linked = ownedPopup(info, h.visible);
          if (linked.popup && !linked.ambiguous) {
            popup = linked.popup;
            ctx.popup = popup;
            info.popup = popup;
          }
        }
        if (info.library === "generic" && ctx.popup !== popup && ctx.popup?.isConnected && ctx.popup.contains(popup)) {
          const grown = genericPopupFrom2(ctx.popup, info, h, searchDone ? 1 : 2);
          if (grown && grown !== popup && grown.contains(popup)) {
            popup = grown;
            info.popup = popup;
          }
        }
        const list = options(popup, info, level, h);
        if (!info.cascade) list.forEach((option) => seenOptions.add(optionKey(option)));
        if (level === 0 && !searchDone) {
          if (state.firstEmpty === void 0) state.firstEmpty = list.length === 0;
          else if (state.firstEmpty && list.length) state.lateOptions = true;
        }
        return list;
      };
      const faded = (node) => {
        for (let el = node; el && ctx.popup.contains(el); el = el.parentElement) {
          if (parseFloat(el.ownerDocument.defaultView.getComputedStyle(el).opacity) === 0) return true;
        }
        return false;
      };
      const spinnerShown = () => info.library === "generic" && Boolean(ctx.popup?.isConnected) && Array.from(ctx.popup.querySelectorAll("[class]")).some(
        (node) => !trim(node.textContent) && String(node.getAttribute("class")).split(/\s+/).some((token) => G.LOADING_TOKEN.test(token)) && h.visible(node) && !faded(node)
      );
      const ACTIVE_SPINNER_TOKEN = /(?:^|[-_])(?:spinner|spinning)$/i;
      const IDLE_SPIN_WRAPPER = /(?:^|[-_])nested[-_]loading$/i;
      const PASSIVE_LOADING_TOKEN = /(?:^|[-_])(?:loading|spin)$/i;
      const dialogLoading = () => dialog?.isConnected && Array.from(dialog.querySelectorAll('[aria-busy="true"], [class*="spin" i], [class*="loading" i]')).some((node) => {
        const busy = node.getAttribute("aria-busy") === "true";
        if (!busy) {
          const tokens = Array.from(node.classList);
          if (!tokens.some((token) => ACTIVE_SPINNER_TOKEN.test(token))) {
            if (tokens.some((token) => IDLE_SPIN_WRAPPER.test(token)) || !tokens.some((token) => PASSIVE_LOADING_TOKEN.test(token))) {
              return false;
            }
            const text = trim(node.textContent);
            if (text && !G.GENERIC_LOADING.test(text)) return false;
          }
        }
        return h.visible(node) && !faded(node);
      });
      const loading = () => {
        const now = info.combo.getAttribute("aria-busy") === "true" || popup.getAttribute("aria-busy") === "true" || spinnerShown() || dialogLoading() || info.library === "antd" && A.antdSelectLoading(popup, antdEnv(), info.root) || info.library === "element" && E.elementSelectLoading(popup, h) || info.library === "iview" && I.iviewSelectLoading(popup, h) || info.library === "boss" && B.bossSelectLoading(popup, h);
        if (now) state.sawLoading = true;
        return now;
      };
      const remainingLoadingWait = (from) => Math.max(0, (h.timeoutMs ?? 2e3) * GENERIC_LOADING_WAITS - (Date.now() - from));
      const emptyMarker = () => info.library === "antd" && !info.cascade && !info.freeText && A.antdEmptyMarker(popup, antdEnv());
      const componentEmpty = () => emptyMarker() || info.library === "element" && E.elementSelectEmpty(popup, h);
      const confirmedEmpty = () => !loading() && (componentEmpty() || hasGenericEmptyText([popup, ctx.popup], { visible: h.visible, emptyRe: G.GENERIC_EMPTY, loadingRe: G.GENERIC_LOADING }));
      const emptyWait = (tracker) => info.library === "antd" ? A.createAntdEmptyWait(tracker) : tracker.settledAfterLoading;
      const layerOptions = () => {
        if (!ctx.popup?.isConnected || !h.visible(ctx.popup)) return null;
        if (!dialog) return options(ctx.popup, info, 0, h);
        const excluded = antd(
          dialog,
          joinSelectors(REGION_TABS, '[role="tablist"], header, footer, [role="heading"]', A.ANTD_MODAL_TITLE_SELECTOR, 'button, [role="button"]')
        );
        return G.genericOptions(dialog, h).filter((option) => !G.layerWord(option, dialog) && !option.target.closest(excluded));
      };
      let shownBefore = null;
      let freshSince = 0;
      const freshLevel = () => {
        if (!shownBefore) return false;
        const list = layerOptions() || [];
        const seen = list.filter((option) => shownBefore.has(optionKey(option)));
        return list.filter((option) => !shownBefore.has(optionKey(option)) && !seen.some((other) => option.node.parentElement?.contains(other.node))).length >= 2;
      };
      const nextLevel = () => {
        if (!freshLevel()) {
          freshSince = 0;
          return false;
        }
        freshSince = freshSince || Date.now();
        return Date.now() - freshSince >= NEXT_LEVEL_MS;
      };
      const collapsed = () => ![info.combo, info.el].some((node) => node.getAttribute("aria-expanded") === "true");
      const noSuggestions = (list) => info.freeText && !list.length && collapsed() && (!popup.isConnected || !h.visible(popup)) && Date.now() - typedAt >= FREE_TEXT_SETTLE_MS;
      const chosenLabels = [];
      const chosenValues = [];
      let singleAlternatives = [];
      const bossBefore = info.library === "boss" && !info.cascade ? B.bossValueInput(info)?.value : null;
      const accepted = (picking = true) => {
        if (info.library === "boss" && info.cascade && info.combo.getAttribute("aria-expanded") === "true") return false;
        if (info.library === "boss" && (B.isBossSelectOpen(info.root) || state.searchInput && info.combo.contains(state.searchInput) && (!B.bossValueInput(info)?.value || B.bossValueInput(info).value === bossBefore))) {
          return false;
        }
        if (info.library === "iview" && !info.cascade && (I.iviewSelectOpen(info.root) || state.searchInput && info.combo.contains(state.searchInput) && I.iviewHiddenInput(info.root) && !I.iviewHiddenInput(info.root).value)) {
          return false;
        }
        const values = selectedTexts(info);
        if (dialog) {
          if (picking && dialog.isConnected && h.visible(dialog) || !values?.length || !chosenLabels.length) return false;
          return dialogRegionMatches(values, chosenLabels, region.path.slice(0, regionAt), regions);
        }
        if (values === null && info.freeText && info.library === "aria") {
          return chosenLabels.length === 1 && (!picking || collapsed()) && h.helpers.normalizeText(info.el.value) === h.helpers.normalizeText(chosenLabels[0]);
        }
        if (elementRegion && values?.length === 1 && chosenLabels.length > 1) {
          const flat = (text) => h.helpers.normalizeText(text.replace(PATH_SEPARATORS, ""));
          const shownStr = flat(values[0]);
          return shownStr === flat(chosenLabels.join("")) || shownStr === flat(chosenLabels.at(-1)) && E.elementCascadeChecked(info);
        }
        if (region && ["generic", "boss"].includes(info.library) && (info.cascade || info.library === "generic")) {
          if (!values?.length || !chosenLabels.length) return false;
          const flat = (text) => h.helpers.normalizeText(String(text ?? "").replace(PATH_SEPARATORS, ""));
          const shownStr = flat(values.join(""));
          const reached = region.path.slice(0, regionAt);
          const named = reached.filter((part) => !part.placeholder);
          const forms = [
            chosenLabels[chosenLabels.length - 1],
            chosenLabels.join(""),
            chosenValues[chosenValues.length - 1],
            chosenValues.join(""),
            named.map((part) => part.name).join(""),
            reached.map((part) => part.name).join("")
          ];
          if (!forms.some((form) => flat(form) === shownStr) && !(named.length && regions.matches(values.join(""), named[named.length - 1]))) {
            return false;
          }
          return !(state.searchInput && info.root.contains(state.searchInput) && popup.isConnected && h.visible(popup));
        }
        if (!values || values.length !== chosenLabels.length) return false;
        const hidden = info.library === "aria" && info.el.tagName === "INPUT" && (!info.el.readOnly || info.requireCommitSignal) ? info.root.querySelectorAll('input[type="hidden"]') : [];
        const explicitLabel = trim(info.combo.getAttribute("aria-valuetext"));
        const same = (value, index) => {
          const expected = hidden.length === 1 && !explicitLabel ? [chosenValues[index]] : [chosenLabels[index], ...singleAlternatives];
          if (info.library === "generic") expected.push(chosenValues[index]);
          return expected.some((text) => h.helpers.normalizeText(value) === h.helpers.normalizeText(text));
        };
        if (!values.every(same)) return false;
        if (info.library === "generic" && state.searchInput && info.root.contains(state.searchInput) && popup.isConnected && h.visible(popup)) {
          return false;
        }
        return true;
      };
      let regionAt = 0;
      let repeatMunicipality = false;
      let elementRadio = null;
      const regionStep = (list, k, level) => {
        const usable = list.filter((option) => !option.disabled && !h.helpers.isPlaceholderOption(option));
        const one = (test) => {
          const hits = usable.filter((option) => [option.text, option.value].some((text) => text != null && test(String(text))));
          return hits.length === 1 ? { option: hits[0] } : hits.length ? { reason: "ambiguous_option" } : null;
        };
        const parts = region.path;
        if (repeatMunicipality) {
          const hit2 = one((text) => regions.matches(text, parts[0]));
          return hit2?.option ? { option: hit2.option, next: 1 } : hit2 || { reason: "no_option_match" };
        }
        let at = k;
        for (; at < parts.length && parts[at].placeholder; at += 1) {
          const hit2 = one((text) => regions.placeholderLike(text, parts[at]) || regions.matches(text, parts[at]));
          if (hit2) return hit2.option ? { option: hit2.option, next: at + 1 } : hit2;
        }
        if (at >= parts.length) return { reason: "no_option_match" };
        const hit = one((text) => regions.matches(text, parts[at]) || sameText(text, parts[at].name));
        if (hit) return hit.option ? { option: hit.option, next: at + 1 } : hit;
        for (const name of [parts[at].name, ...parts[at].aliases]) {
          const loose = matchOption(usable, name, h.helpers, Boolean(dialog));
          if (loose.option) return { option: loose.option, next: at + 1 };
          if (loose.reason === "ambiguous_option") return loose;
        }
        const above = parts.slice(0, at).reverse().find((part) => !part.placeholder);
        const pass = one((text) => Boolean(above && regions.matches(text, above)) || level === 0 && at === 0 && COUNTRY_NAMES.test(trim(text)));
        if (pass) return pass.option ? { option: pass.option, next: k, pass: true } : pass;
        return { reason: "no_option_match" };
      };
      const markChecked = (mark, node) => isCheckedNode(mark) || isCheckedNode(node);
      const dialogBreadcrumb = () => {
        if (!dialog?.isConnected) return [];
        const nodes = Array.from(dialog.querySelectorAll("[class]")).filter(
          (node) => G.BREADCRUMB_CLASS.test(node.getAttribute("class") || "") && h.visible(node)
        );
        const outer = nodes.filter((node) => !nodes.some((other) => other !== node && other.contains(node)));
        const textOf = (root) => {
          const chunks = [];
          const walker = root.ownerDocument.createTreeWalker(root, 4);
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const parent = node.parentElement;
            if (parent && !["SCRIPT", "STYLE", "TEMPLATE"].includes(parent.tagName) && trim(node.data) && h.visible(parent)) {
              chunks.push(trim(node.data));
            }
          }
          return chunks.join(" ");
        };
        const parts = outer.flatMap((node) => textOf(node).split(PATH_SEPARATORS)).filter(Boolean);
        if (parts[0] === "全部") parts.shift();
        if (domesticGroup(parts[0])) parts.shift();
        return parts;
      };
      const regionStart = (list) => {
        const usable = list.filter((option) => !option.disabled && !h.helpers.isPlaceholderOption(option));
        const named = region.path.map((part, at) => ({ part, at })).filter((item) => !item.part.placeholder);
        const fits = (option, part) => [option.text, option.value].some((text) => text != null && regions.matches(String(text), part));
        const crumb = dialog ? dialogBreadcrumb() : [];
        const active = dialog ? usable.filter((option) => markChecked(option.mark, option.node)) : [];
        const optionLevel = (option) => {
          for (const text of [option.text, option.value]) {
            if (text == null) continue;
            const resolved = regions.resolve(String(text));
            const last = resolved?.path?.filter((part) => !part.placeholder).at(-1);
            if (last) return last.level;
          }
          return null;
        };
        const canJump = (part, at) => {
          if (!dialog) return true;
          const namedBefore = named.filter((item) => item.at < at);
          if (!namedBefore.length) return true;
          if (crumb.length) {
            return crumb.length >= namedBefore.length && crumb.length <= named.length && namedBefore.every((item, i) => regions.matches(crumb[i], item.part));
          }
          if (active.length) {
            if (namedBefore.some((item) => usable.some((option) => fits(option, item.part)) && !active.some((option) => fits(option, item.part)))) {
              return false;
            }
            if (active.some((option) => {
              if (namedBefore.some((item) => fits(option, item.part))) return false;
              const level = optionLevel(option);
              return level !== null && level < part.level;
            })) {
              return false;
            }
          }
          return true;
        };
        for (const { part, at } of named.slice().reverse()) {
          if (!canJump(part, at)) continue;
          const hits = usable.filter((option) => fits(option, part) && !named.some((other) => other.part !== part && fits(option, other.part)));
          if (hits.length) return hits.length === 1 ? { option: hits[0], next: at + 1 } : { reason: "ambiguous_option" };
        }
        return regionStep(list, 0, 0);
      };
      const layerList = () => layerOptions() || [];
      const nameTarget = (option) => clickTarget(option.node, (child) => Boolean(trim(child.textContent)));
      const expandable = (option) => isExpandableOption(option.node, { expandClass: G.EXPAND_CLASS, expandCamel: G.EXPAND_CAMEL });
      const searchRegion = async () => {
        if (!safeSearch(searchInput) || !searchInput.isConnected) return { reason: "no_option_match" };
        const named = region.path.map((part, at) => ({ part, at })).filter((item) => !item.part.placeholder);
        const whole = wholeValue;
        const leaf = named[named.length - 1];
        const upper = named[named.length - 2];
        const municipality = region.path[1]?.placeholder && ["市辖区", "县"].includes(region.path[1].name);
        const cityTerm = leaf.part.level === 2 && upper && (upper.part.level === 1 || municipality) ? [upper] : [];
        const terms = [leaf, ...named.some((item) => item.part.name === whole) ? [] : [{ whole }], ...cityTerm];
        for (const [index, term] of terms.entries()) {
          const { part, at } = term;
          const stopped = h.stop(ctx, true);
          if (stopped) return { reason: stopped };
          const signature = layerList().map((option) => option.full).join("\n");
          state.searchInput = searchInput;
          state.searchBefore = searchInput.value;
          state.query = term.whole ?? (regions.shortName(part.name).length >= 2 ? regions.shortName(part.name) : part.name);
          h.write(searchInput, state.query, ctx);
          h.input(searchInput);
          searchDone = true;
          let lastSignature = signature;
          let stableSince = Date.now();
          const updated = await h.waitUntil(
            ctx,
            doc.documentElement,
            () => {
              const list2 = layerList();
              const next = list2.map((option) => option.full).join("\n");
              if (next !== lastSignature) {
                lastSignature = next;
                stableSince = Date.now();
              }
              return list2;
            },
            (list2) => !loading() && lastSignature !== signature && list2.length > 0 && Date.now() - stableSince >= 80
          );
          if (updated.reason && updated.reason !== "verification_timeout") return { reason: updated.reason };
          const list = updated.value || layerList();
          const same = list.filter(
            (option) => !option.disabled && !disabledMark(option.mark, markLimit(option, ctx.popup)) && [option.text, option.value].some((text) => text != null && sameText(String(text), whole))
          );
          if (same.length === 1) return { option: same[0], next: region.path.length, final: true };
          if (same.length > 1) return { reason: "ambiguous_option" };
          if (term.whole) continue;
          const upTo = named.filter((item) => item.at <= at).map((item) => item.part.name).join("/");
          const samePlace = (text) => {
            const found = regions.resolve(text);
            return Boolean(found) && found.path.filter((one) => !one.placeholder).map((one) => one.name).join("/") === upTo;
          };
          let hits = list.filter(
            (option) => !option.disabled && !disabledMark(option.mark, markLimit(option, ctx.popup)) && [option.text, option.value].some((text) => text != null && (regions.matches(String(text), part) || samePlace(String(text))))
          );
          if (hits.length > 1) {
            const above = named.filter((item) => item.at < at).map((item) => item.part);
            const row = (option) => {
              let node = option.node;
              while (node.parentElement && node.parentElement !== ctx.popup && !hits.some((other) => other !== option && node.parentElement.contains(other.node))) {
                node = node.parentElement;
              }
              return String(node.textContent || "").replace(/\s+/g, "");
            };
            hits = hits.filter((option) => above.every((u) => u.aliases.some((alias) => row(option).includes(alias))));
            if (!hits.length) return { reason: "ambiguous_option" };
          }
          if (hits.length === 1) return { option: hits[0], next: at + 1, final: index > 0 };
          if (hits.length > 1) return { reason: "ambiguous_option" };
        }
        return { reason: "no_option_match" };
      };
      const startDrill = (first) => {
        const whole = first.filter(
          (option) => !option.disabled && [option.text, option.value].some((text) => text != null && sameText(String(text), wholeValue))
        );
        return whole.length === 1 ? { option: whole[0], next: region.path.length, final: true } : whole.length ? { reason: "ambiguous_option" } : regionStart(first);
      };
      const unsupportedDialog = () => !region || multiplePopup() || dialog.matches('[role="alertdialog"]') || dialog.querySelector('[role="alertdialog"], input[type="checkbox"], [role="checkbox"], select[multiple]');
      const switchableRegionTabs = () => {
        const selector = antd(dialog, REGION_TABS);
        const province = region.path[0];
        const special = /^(?:香港|澳门|台湾)/.test(province.name);
        const skipTabSel = joinSelectors('[aria-selected="true"], [aria-disabled="true"]', A.ANTD_TABS_ACTIVE_DISABLED_SELECTOR);
        return Array.from(dialog.querySelectorAll(selector)).filter((tab) => {
          if (!h.visible(tab) || tab.querySelector(selector) || tab.closest(antd(tab, skipTabSel))) return false;
          const label = trim(tab.textContent);
          return regions.matches(label, province) || (special ? label === "港澳台" : domesticGroup(label));
        });
      };
      const switchRegionTab = async (first) => {
        const tabs = switchableRegionTabs();
        if (tabs.length !== 1) return { reason: tabs.length ? "ambiguous_option" : "no_option_match" };
        const beforeKey = first.map(optionKey).join("\n");
        const reason = h.click(tabs[0], ctx);
        if (reason) return { reason };
        const next = await h.waitUntil(
          ctx,
          doc.documentElement,
          () => {
            if (loading()) return null;
            if (unsupportedDialog()) return { reason: "unsupported_control" };
            const list = layerList();
            if (!list.length || list.map(optionKey).join("\n") === beforeKey) return null;
            const step = startDrill(list);
            return step.reason === "no_option_match" ? null : step;
          },
          Boolean
        );
        return next.reason === "verification_timeout" ? { reason: "no_option_match" } : next.value || next;
      };
      const drillGeneric = async (first) => {
        let step = startDrill(first);
        if (dialog && step.reason === "no_option_match") step = await switchRegionTab(first);
        if (!step.option && step.reason !== "ambiguous_option" && searchable && !searchDone) step = await searchRegion();
        if (!step.option) return { reason: step.reason || "no_option_match" };
        const itemSig = (item) => `${item.full}\0${Boolean(activeMark(item, ctx.popup))}\0${disabledMark(item.mark, markLimit(item, ctx.popup))}`;
        const freshList = (beforeItems, beforeMap, beforeTexts, beforeSigs, clickedOption, allowSameNameChild) => {
          const all = layerList();
          const allNodes = new Set(all.map((item) => item.node));
          const keptAll = beforeItems.length > 0 && beforeItems.every((item) => allNodes.has(item.node));
          const added = all.filter((item) => !beforeMap.has(item.node));
          if (keptAll && added.length) {
            const changed = all.filter((item) => !beforeMap.has(item.node) || beforeMap.get(item.node).full !== item.full);
            const copiesOnly = Boolean(clickedOption) && changed.every((item) => optionKey(item) === optionKey(clickedOption));
            if (copiesOnly && !allowSameNameChild) return [];
            return changed;
          }
          const allTexts = new Set(all.map(optionKey));
          const sameTexts = all.length >= beforeItems.length && all.every((item) => beforeTexts.has(optionKey(item))) && beforeItems.every((item) => allTexts.has(optionKey(item)));
          if (sameTexts && (beforeItems.length > 1 || all.every((item) => beforeSigs.has(itemSig(item))))) return [];
          return all.filter((item) => beforeMap.get(item.node)?.sig !== itemSig(item));
        };
        const targetEnd = municipalityOnly ? 1 : region.path.length;
        for (let clicks = 0; !step.final && step.next < targetEnd; clicks += 1) {
          if (clicks >= 8) return { reason: "cascade_unsupported" };
          const option2 = step.option;
          const beforeItems = layerList();
          const beforeMap = new Map(beforeItems.map((item) => [item.node, { full: item.full, sig: itemSig(item) }]));
          const beforeTexts = new Set(beforeItems.map(optionKey));
          const beforeSigs = new Set(beforeItems.map(itemSig));
          const clickedPart = !step.pass ? region.path[step.next - 1] : null;
          const nextPart = !step.pass ? region.path[step.next] : null;
          const allowSameName = Boolean(
            clickedPart && (Boolean(regions.resolve(`${clickedPart.name}/市辖区`)) || nextPart && (sameText(nextPart.name, clickedPart.name) || nextPart.placeholder && ["市辖区", "县"].includes(nextPart.name)))
          );
          state.activated = true;
          info.lastChoice = option2.node;
          const reason2 = h.click(nameTarget(option2), ctx, true);
          if (reason2) return { reason: reason2 };
          chosenLabels.push(option2.text);
          chosenValues.push(String(option2.value));
          regionAt = step.next;
          let lastKey = null;
          let steadySince = 0;
          const fresh = () => {
            if (!ctx.popup?.isConnected || !h.visible(ctx.popup)) return null;
            const list = freshList(beforeItems, beforeMap, beforeTexts, beforeSigs, option2, allowSameName);
            const key = list.map((item) => item.full).join("\n");
            if (key !== lastKey) {
              lastKey = key;
              steadySince = Date.now();
            }
            return list;
          };
          const next = await h.waitUntil(
            ctx,
            doc.documentElement,
            fresh,
            (list) => list === null || !loading() && list.length > 0 && Date.now() - steadySince >= DRILL_STEADY_MS,
            Math.max(h.timeoutMs ?? 2e3, DRILL_STEADY_MS * 3)
          );
          if (next.reason && next.reason !== "verification_timeout") return { reason: next.reason };
          if (next.reason || next.value === null) {
            if (loading() || next.reason && (dialog || expandable(option2))) return { reason: "cascade_timeout" };
            const current = option2.node.isConnected ? option2 : layerList().find((item) => optionKey(item) === optionKey(option2));
            const leaf = current || option2;
            if (step.pass || disabledMark(leaf.mark, markLimit(leaf, ctx.popup))) return { reason: "no_option_match" };
            const mark2 = activeMark(leaf, ctx.popup);
            if (mark2 && mark2.isConnected && !markChecked(mark2, leaf.node)) {
              shownBefore = new Set(layerList().map(optionKey));
              const clicked = h.click(mark2, ctx, true);
              if (clicked) return { reason: clicked };
            }
            return {};
          }
          if (dialog && unsupportedDialog()) return { reason: "unsupported_control" };
          step = regionStep(next.value, regionAt, 1);
          if (!step.option) return { reason: step.reason };
        }
        const option = step.option;
        const mark = activeMark(option, ctx.popup);
        const markOff = disabledMark(option.mark, markLimit(option, ctx.popup));
        if (municipalityOnly && !searchDone && (markOff || !mark)) {
          const beforeItems = layerList();
          const beforeMap = new Map(beforeItems.map((item) => [item.node, { full: item.full, sig: itemSig(item) }]));
          const beforeTexts = new Set(beforeItems.map(optionKey));
          const beforeSigs = new Set(beforeItems.map(itemSig));
          state.activated = true;
          info.lastChoice = option.node;
          const reason2 = h.click(nameTarget(option), ctx, true);
          if (reason2) return { reason: reason2 };
          chosenLabels.push(option.text);
          chosenValues.push(String(option.value));
          regionAt = step.next;
          let lastKey = null;
          let steadySince = 0;
          const fresh = () => {
            if (!ctx.popup?.isConnected || !h.visible(ctx.popup) || accepted()) return null;
            const list = freshList(beforeItems, beforeMap, beforeTexts, beforeSigs, option, true);
            const key = list.map((item) => item.full).join("\n");
            if (key !== lastKey) {
              lastKey = key;
              steadySince = Date.now();
            }
            return list;
          };
          const next = await h.waitUntil(
            ctx,
            doc.documentElement,
            fresh,
            (list) => list === null || !loading() && list.length > 0 && Date.now() - steadySince >= DRILL_STEADY_MS,
            Math.max(h.timeoutMs ?? 2e3, DRILL_STEADY_MS * 3)
          );
          if (next.reason && next.reason !== "verification_timeout") return { reason: next.reason };
          if (next.value === null) return {};
          if (next.reason) return markOff ? { reason: loading() ? "cascade_timeout" : "no_option_match" } : {};
          const placeholder = { name: "市辖区", placeholder: true };
          const hits = next.value.filter(
            (item) => !item.disabled && !disabledMark(item.mark, markLimit(item, ctx.popup)) && [item.text, item.value].some(
              (text) => text != null && (regions.matches(String(text), municipalityOnly) || regions.placeholderLike(String(text), placeholder))
            )
          );
          if (hits.length !== 1) return { reason: hits.length > 1 ? "ambiguous_option" : "no_option_match" };
          const leaf = hits[0];
          if (!markChecked(activeMark(leaf, ctx.popup), leaf.node)) {
            shownBefore = new Set(layerList().map(optionKey));
            state.activated = true;
            info.lastChoice = leaf.node;
            const clicked = h.click(activationTarget(leaf, ctx.popup), ctx, true);
            if (clicked) return { reason: clicked };
          }
          chosenLabels.push(leaf.text);
          chosenValues.push(String(leaf.value));
          regionAt = region.path.length;
          return {};
        }
        if (markOff) return { reason: "no_option_match" };
        shownBefore = new Set(layerList().map(optionKey));
        state.activated = true;
        info.lastChoice = option.node;
        const reason = h.click(activationTarget(option, ctx.popup), ctx, true);
        if (reason) return { reason };
        chosenLabels.push(option.text);
        chosenValues.push(String(option.value));
        regionAt = step.next;
        return {};
      };
      for (let level = 0; region ? regionAt < region.path.length && level < 8 : level < desired.length; level += 1) {
        if (dialog) {
          const ready2 = await h.waitUntil(
            ctx,
            doc.documentElement,
            () => {
              if (loading()) return null;
              if (unsupportedDialog()) return { reason: "unsupported_control" };
              const list2 = layerList();
              return list2.length || switchableRegionTabs().length ? { list: list2 } : null;
            },
            Boolean
          );
          if (ready2.reason) return { reason: ready2.reason === "verification_timeout" ? "options_timeout" : ready2.reason };
          if (ready2.value.reason) return ready2.value;
          ctx.observed.hasOptions = ready2.value.list.length > 0;
          const drilled = await drillGeneric(ready2.value.list);
          if (drilled.reason) return drilled;
          break;
        }
        const generic = info.library === "generic";
        const eagerSearch = searchable && !searchDone && !generic;
        let lastSeen = null;
        let steadySince = Date.now();
        const watchOptions = () => {
          const list2 = readOptions(level);
          const seen = list2.map((option) => option.full ?? option.text).join("\n");
          if (seen !== lastSeen) {
            lastSeen = seen;
            steadySince = Date.now();
          }
          return list2;
        };
        const typedAntd = typedFirst && !generic;
        const typedGeneric = typedFirst && generic;
        const { queries: planned, original, education } = searchPlan(desired[level]);
        const laterQueries = searchable ? planned.slice(1).filter((query) => query !== state.query) : [];
        const canTryAlternate = laterQueries.length > 0;
        const partial = (current) => partialList2(current, popup, ctx.popup);
        const insistOriginal = (items) => education && (partial(items) || Boolean(original) && state.query === original);
        const country = (items) => countryOption(items, desired[level], ctx.entry.binding, h.helpers, partial(items));
        const wanted = (items) => insistOriginal(items) ? desired[level] : wantedIn(items, level);
        const sameName = (list2) => {
          if (mainland !== void 0) return Boolean(country(list2).option);
          const value = wanted(list2);
          return list2.some(
            (option) => !option.disabled && [option.text, option.value, option.translation].some((text) => text != null && sameText(text, value))
          );
        };
        const typedSettled = (since) => info.freeText && Date.now() - since >= FREE_TEXT_STEADY_MS && Date.now() - typedAt >= FREE_TEXT_SETTLE_MS;
        const pick = (items) => {
          if (info.freeText) return sameOption(items, desired[level], h.helpers);
          if (mainland !== void 0) return country(items);
          const value = wanted(items);
          if (value === null) return { reason: "no_option_match" };
          if (!value) return { reason: "ambiguous_option" };
          if (ariaTypeAhead && state.searchInput === ariaTypeAhead || generic && items.length === 1 && isMokaOption(info, items[0], h)) {
            return sameOption(items, value, h.helpers);
          }
          if (info.library === "boss") {
            return insistOriginal(items) ? sameOption(items, value, h.helpers) : B.bossOption(items, value, bossLabel, h.helpers);
          }
          return matchOption(items, value, h.helpers, typedGeneric || insistOriginal(items) || partial(items), englishLevel);
        };
        const initialEmpty = createEmptyStateTracker({ timeoutMs: h.timeoutMs });
        const initialSettled = emptyWait(initialEmpty);
        const listReady = (list2) => {
          const busy = initialEmpty.noteLoading(loading());
          const empty = initialEmpty.sawLoading() && (typedAntd || info.library === "element") ? confirmedEmpty : emptyMarker;
          return !busy && list2.length > 0 && (!generic || Date.now() - steadySince >= 300) && (!typedAntd || sameName(list2) || typedSettled(steadySince)) && (!typedGeneric || sameName(list2)) || eagerSearch && list2.length === 0 || !eagerSearch && !info.freeText && initialSettled(!busy && !list2.length && empty()) || typedAntd && noSuggestions(list2);
        };
        const waitedFrom = Date.now();
        let ready = await h.waitUntil(ctx, doc.documentElement, generic || typedAntd ? watchOptions : () => readOptions(level), listReady);
        if ((generic || info.library === "element") && ready.reason === "verification_timeout" && loading() && !readOptions(level).length) {
          ready = await h.waitUntil(ctx, doc.documentElement, watchOptions, listReady, remainingLoadingWait(waitedFrom));
          if (ready.reason === "verification_timeout" && loading() && !readOptions(level).length) {
            if (level === 0) {
              ctx.observed.hasOptions = false;
              if (!searchDone) {
                state.firstList = [];
                state.firstTotal = 0;
              }
            }
            return { reason: info.cascade ? "cascade_timeout" : "options_timeout" };
          }
        }
        if (ready.reason === "verification_timeout" && (generic && (searchable && !searchDone || lastSeen) || typedAntd && lastSeen || canTryAlternate && !loading())) {
          ready = { value: readOptions(level) };
        }
        if (ready.reason) {
          if (ready.reason === "verification_timeout" && !loading() && !readOptions(level).length && confirmedEmpty()) {
            if (level === 0) ctx.observed.hasOptions = false;
            return { reason: "no_option_match" };
          }
          return { reason: ready.reason === "verification_timeout" ? info.cascade ? "cascade_timeout" : "options_not_rendered" : ready.reason };
        }
        let list = ready.value;
        if (level === 0 && !searchDone) {
          ctx.observed.hasOptions = list.length > 0;
          state.firstList = list.slice(0, 40).map((option) => trim(option.text));
          state.firstTotal = list.length;
        }
        if (generic && region) {
          const drilled = await drillGeneric(list);
          if (drilled.reason) return drilled;
          break;
        }
        const regionPick = (items) => level === 0 ? regionStart(items) : regionStep(items, regionAt, level);
        let found = region ? regionPick(list) : pick(list);
        const queries = searchable ? [!searchDone && planned[0], ...laterQueries].filter(Boolean) : [];
        for (const query of queries) {
          if (found.option || found.reason === "ambiguous_option") break;
          const reason2 = h.stop(ctx, true);
          if (reason2) return { reason: reason2 };
          if (!safeSearch(searchInput)) return { reason: "unsupported_control" };
          if (!searchInput.isConnected || !info.root.contains(searchInput) && !popup.contains(searchInput) && !ctx.popup.contains(searchInput)) {
            return { reason: "element_disconnected" };
          }
          const signature = list.map((option) => `${option.value}:${option.text}`).join("\n");
          const queryEmpty = createEmptyStateTracker({ timeoutMs: h.timeoutMs });
          const querySettled = emptyWait(queryEmpty);
          info.requireCommitSignal = info.library === "aria";
          typeSearch(searchInput, query);
          searchDone = true;
          let lastSignature = signature;
          let stableSince = Date.now();
          const readUpdated = () => {
            const current = readOptions(level);
            const next = current.map((option) => `${option.value}:${option.text}`).join("\n");
            if (next !== lastSignature) {
              stableSince = Date.now();
              lastSignature = next;
            }
            return current;
          };
          const updatedReady = (current) => {
            const busy = queryEmpty.noteLoading(loading());
            return !busy && lastSignature !== signature && current.length > 0 && (info.freeText ? sameName(current) || typedSettled(stableSince) : Date.now() - stableSince >= 80) || !info.freeText && querySettled(!busy && !current.length && componentEmpty()) || noSuggestions(current);
          };
          let updated = await h.waitUntil(ctx, doc.documentElement, readUpdated, updatedReady);
          if ((generic || info.library === "element") && updated.reason === "verification_timeout" && (!lastSignature || lastSignature === signature) && loading()) {
            updated = await h.waitUntil(ctx, doc.documentElement, readUpdated, updatedReady, remainingLoadingWait(typedAt));
          }
          if (updated.reason === "verification_timeout" && !loading() && !readOptions(level).length && (signature || confirmedEmpty() || canTryAlternate && query !== queries[queries.length - 1])) {
            list = [];
            found = { reason: "no_option_match" };
            continue;
          }
          if (updated.reason === "verification_timeout" && (education || mainland !== void 0) && !loading()) {
            list = readOptions(level);
            found = pick(list);
            continue;
          }
          if (updated.reason) return { reason: updated.reason === "verification_timeout" ? "options_timeout" : updated.reason };
          list = updated.value;
          found = pick(list);
        }
        let scanned = false;
        if (!searchable && !region && !info.cascade && !info.freeText && ["antd", "element", "fusion"].includes(info.library) && found.reason === "no_option_match" && partial(list)) {
          found = await scanList2(ctx, h, () => readOptions(level), popup, ctx.popup, desired[level], englishLevel);
          scanned = Boolean(found.option);
        }
        if (found.reason) {
          if (level === 0 && !seenOptions.size && ctx.observed.hasOptions === void 0) ctx.observed.hasOptions = false;
          return found;
        }
        const latest = scanned ? await found.again() : region ? regionPick(readOptions(level)) : pick(readOptions(level));
        if (multiplePopup()) return { reason: "unsupported_control" };
        if (latest.reason) return latest;
        if (!info.pathNodes) info.pathNodes = [];
        info.pathNodes[level] = latest.option.node;
        const previousChildren = info.cascade ? readOptions(level + 1) : [];
        const parentActive = latest.option.node.getAttribute("aria-expanded") === "true" || A.antdCascaderActive(latest.option.node, antdEnv()) || E.elementCascaderActive(latest.option.node) || R.arcoCascaderActive(latest.option.node);
        const activation = info.library === "arco" && info.cascade ? R.arcoCascaderActivation(latest.option.node) : info.library === "generic" ? activationTarget(latest.option, ctx.popup) : latest.option.target || latest.option.node;
        if (info.library === "generic" && disabledMark(latest.option.mark, markLimit(latest.option, ctx.popup))) {
          return { reason: "no_option_match" };
        }
        if (!info.cascade && !info.freeText) shownBefore = /* @__PURE__ */ new Set([...seenOptions, ...(layerOptions() || []).map(optionKey)]);
        state.activated = true;
        info.lastChoice = latest.option.node;
        if (info.library === "element" && info.cascade) {
          info.lastChoiceLevel = level;
          info.lastChoiceLabel = latest.option.text;
        }
        if (elementRegion) {
          const node = info.lastChoice;
          const branch = E.isElementCascaderBranch(node);
          if (latest.next === region.path.length || !branch) {
            elementRadio = E.elementCascaderStrictRadio(node);
            if (elementRadio) info.requireCascadeSignal = true;
          }
          repeatMunicipality = level === 0 && branch && !elementRadio && latest.next === 1 && region.path.length === 1 && ["北京市", "天津市", "上海市", "重庆市"].includes(region.path[0].name);
        }
        const reason = h.click(elementRadio || activation, ctx, true);
        if (reason) return { reason };
        chosenLabels.push(latest.option.text);
        chosenValues.push(String(latest.option.value));
        if (!info.cascade) singleAlternatives = bilingualAlternatives(latest.option);
        if (elementRadio) break;
        if (region) regionAt = repeatMunicipality ? 0 : latest.next;
        if (info.cascade && (region ? regionAt < region.path.length : level < desired.length - 1)) {
          if (elementRegion && E.hasElementCascaderHoverZone(activation)) {
            const stopped = h.stop(ctx, true);
            if (stopped) return { reason: stopped };
            activation.dispatchEvent(new doc.defaultView.MouseEvent("mouseenter"));
          }
          const leafCommitted = () => Boolean(region) && (!popup.isConnected || !h.visible(popup)) && accepted();
          const next = await h.waitUntil(
            ctx,
            doc.documentElement,
            () => leafCommitted() ? null : readOptions(level + 1),
            (children) => children === null || !loading() && children.length > 0 && (parentActive || children.length !== previousChildren.length || children.some(
              (child, index) => child.node !== previousChildren[index]?.node || child.value !== previousChildren[index]?.value || child.text !== previousChildren[index]?.text
            ))
          );
          if (next.reason) return { reason: next.reason === "verification_timeout" ? "cascade_timeout" : next.reason };
          if (next.value === null) break;
        }
      }
      const settled = () => accepted() ? "accepted" : nextLevel() ? "next" : "";
      if (dialog || info.library === "generic") {
        const quick = await h.waitUntil(ctx, doc.documentElement, settled, Boolean, 400);
        if (quick.reason && quick.reason !== "verification_timeout") return { reason: quick.reason };
        if (quick.value === "next") return { reason: "cascade_unsupported" };
        const layer = ctx.popup?.isConnected ? ctx.popup : popup;
        if (dialog?.isConnected && h.visible(dialog) && unsupportedDialog()) return { reason: "unsupported_control" };
        const confirm = quick.reason && !freshLevel() && layer?.isConnected && h.visible(layer) && !(dialog && loading()) ? confirmButton(layer, h) : null;
        if (confirm) {
          const reason = h.click(confirm, ctx, true);
          if (reason) return { reason };
        }
      }
      const committed = await h.waitUntil(ctx, doc.documentElement, settled, Boolean);
      if (committed.reason) return { reason: committed.reason === "verification_timeout" ? "selection_not_committed" : committed.reason };
      if (committed.value === "next") return { reason: "cascade_unsupported" };
      return { accepted: () => accepted(false), closeSuggestions: Boolean(info.freeText && searchDone || elementRadio && !collapsed()) };
    }
    async function pickMultiple(ctx, raw, h, info, state, openedPopup = null) {
      const doc = info.el.ownerDocument;
      const helpers = h.helpers;
      const norm = (text) => helpers.normalizeText(text);
      const wantedFrom = (knownTexts) => helpers.splitMultipleValues ? helpers.splitMultipleValues(raw, knownTexts) : [trim(raw)].filter(Boolean);
      const searchLabel = ctx.entry?.binding?.label;
      const englishLevel = helpers.isEnglishLevelLabel?.(ctx.entry?.binding?.label);
      const safeSearch = (input) => input?.tagName === "INPUT" && !input.readOnly && !input.disabled && ["text", "search"].includes(input.type);
      state.safeSearch = safeSearch;
      let popup = openedPopup;
      const clearSearch = () => {
        const searched = state.searchInput;
        if (searched?.isConnected && searched.value && searched.value === state.query && safeSearch(searched) && !h.stop(ctx)) {
          h.write(searched, "", ctx);
          h.input(searched);
        }
        state.searchInput = null;
      };
      const gone = () => F.fusionLayerClosed(popup, h);
      const close = async () => {
        if (!popup || gone() || h.stop(ctx)) return;
        const dialog = dialogOf2(info.root);
        const treePopup = isAntdTreePopup2(popup, info);
        let left = { reason: "verification_timeout" };
        if (info.library === "antd" && !treePopup) {
          const active = doc.activeElement;
          if (info.root.contains(active)) h.blur(active);
          left = await h.waitUntil(ctx, doc.documentElement, gone, Boolean, ESC_LEAVE_MS);
        }
        if (left.reason === "verification_timeout" && !gone() && !h.stop(ctx)) {
          if (dialog) {
            const active = doc.activeElement;
            if (info.root.contains(active)) h.blur(active);
            const spot = pressSpot(info.root, dialog);
            if (spot) press(spot);
          } else {
            const active = doc.activeElement;
            const escTarget = treePopup ? (active && info.root.contains(active) ? active : searchInput()) || info.el : info.el;
            escTarget.dispatchEvent(new doc.defaultView.KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, which: 27, bubbles: true }));
            if (info.root.contains(active)) h.blur(active);
          }
          left = await h.waitUntil(ctx, doc.documentElement, gone, Boolean, ESC_LEAVE_MS);
          if (left.reason === "verification_timeout" && !dialog && !gone() && !h.stop(ctx)) press(doc.body);
        }
      };
      const fail = async (outcome) => {
        if (outcome?.reason && ctx.options?.captureSkeleton !== false) state.failedDomSkeleton = captureControlSkeleton(info.root, state.openedDialog?.isConnected ? state.openedDialog : popup?.isConnected ? popup : ctx.popup);
        clearSearch();
        await close();
        return outcome;
      };
      const tagOf = (tags2, value) => {
        const index = helpers.findSelectOptionIndex(tags2.map((tag) => ({ value: tag.text, text: tag.text })), value, englishLevel);
        return index >= 0 ? tags2[index] : null;
      };
      const tags = multiTags(info);
      if (!tags) return fail({ reason: "unsupported_control" });
      let wanted;
      let kept;
      let pending;
      const plan = (values) => {
        wanted = values;
        kept = new Set(wanted.map((value) => tagOf(tags, value)).filter(Boolean));
        pending = wanted.filter((value) => !tagOf(Array.from(kept), value));
        return !tags.some((tag) => !kept.has(tag) && !tag.remove);
      };
      if (!plan(wantedFrom(tags.map((tag) => tag.text)))) return fail({ reason: "unsupported_control" });
      if (!wanted.length) return fail({ reason: "no_option_match" });
      const before = info.before || ctx.popupsBeforeFocus || shownLayers(doc, h.visible);
      info.before = before;
      const findPopup = () => {
        if (isUdSelect2(info)) return U.udPopup(info, h, staleLayer);
        const owned = ownedPopup(info, h.visible);
        if (owned.ambiguous) return { reason: "ambiguous_popup" };
        if (owned.popup) return { popup: owned.popup };
        const added = popups(doc, h.visible).filter((node) => !before.has(node) && !staleLayer(node, info));
        return added.length > 1 ? { reason: "ambiguous_popup" } : added.length === 1 ? { popup: added[0] } : null;
      };
      const isFusionTag = F.fusionIsTagMode(info);
      const searchInput = () => [...info.root.querySelectorAll("input"), ...popup?.querySelectorAll("input") || []].find((node) => safeSearch(node) && h.visible(node));
      const openPopup = async (initialQuery = "") => {
        const clickedAt = Date.now();
        const alreadyOpen = info.library === "element" && hasOpenPopup(ctx, info, h);
        if (!alreadyOpen) {
          const reason = clickTrigger(ctx, info, h);
          if (reason) return { reason };
        }
        let opened = await h.waitUntil(ctx, doc.documentElement, findPopup, Boolean);
        if (isFusionTag && opened.reason === "verification_timeout" && initialQuery) {
          const input = [...info.root.querySelectorAll("input")].find((node) => safeSearch(node) && h.visible(node));
          if (input) {
            const stopped = h.stop(ctx, true);
            if (stopped) return { reason: stopped };
            state.searchInput = input;
            state.searchBefore = input.value;
            state.query = initialQuery;
            state.searchable = true;
            h.write(input, initialQuery, ctx);
            h.input(input);
            opened = await h.waitUntil(ctx, doc.documentElement, findPopup, Boolean);
          }
        }
        if (opened.reason) return { reason: opened.reason === "verification_timeout" ? "options_not_rendered" : opened.reason };
        if (opened.value.reason) return opened.value;
        popup = opened.value.popup;
        if (!Number.isInteger(state.openMs)) state.openMs = alreadyOpen ? 0 : Date.now() - clickedAt;
        ctx.popup = popup;
        info.popup = popup;
        const role = popup.getAttribute("role");
        ctx.observed = { ...ctx.observed || {}, library: info.library, popupRole: ["listbox", "tree", "menu"].includes(role) ? role : "component" };
        if (searchInput()) state.searchable = true;
        return {};
      };
      if (pending.length && !popup) {
        const opened = await openPopup(pending[0]);
        if (opened.reason) return fail(opened);
      }
      if (popup) {
        ctx.popup = popup;
        info.popup = popup;
        const role = popup.getAttribute("role");
        ctx.observed = { ...ctx.observed || {}, library: info.library, popupRole: ["listbox", "tree", "menu"].includes(role) ? role : "component" };
        if (searchInput()) state.searchable = true;
      }
      const listOf = () => {
        if (F.fusionLayerClosed(popup, h)) {
          const again = findPopup();
          if (again?.popup) {
            popup = again.popup;
            ctx.popup = popup;
            info.popup = popup;
            if (searchInput()) state.searchable = true;
          }
        }
        return !F.fusionLayerClosed(popup, h) ? options(popup, info, 0, h) : [];
      };
      let firstRecorded = false;
      const recordFirstList = (list) => {
        if (firstRecorded || !ctx.observed) return;
        firstRecorded = true;
        ctx.observed.hasOptions = list.length > 0;
        state.firstList = list.slice(0, 40).map((option) => trim(option.text));
        state.firstTotal = list.length;
      };
      const emptyShown = () => Boolean(
        popup?.isConnected && (info.library === "antd" && A.antdIsEmptyPopup(popup, antdEnv()) || info.library === "element" && E.elementSelectEmpty(popup, h) || hasGenericEmptyText([popup], { visible: h.visible, emptyRe: G.GENERIC_EMPTY, loadingRe: G.GENERIC_LOADING }))
      );
      const signature = (list) => list.map((option) => `${option.value}:${option.text}`).join("\n");
      const search = async (text, list) => {
        const input = searchInput();
        if (!input) return { none: true };
        const reason = h.stop(ctx, true);
        if (reason) return { reason };
        const beforeSig = signature(list);
        let last = beforeSig;
        let since = Date.now();
        if (state.searchInput !== input) state.searchBefore = input.value;
        state.searchInput = input;
        state.query = text;
        state.searchable = true;
        if (info.library === "generic") h.type(input, text, ctx);
        else {
          h.write(input, text, ctx);
          h.input(input);
        }
        const updated = await h.waitUntil(
          ctx,
          doc.documentElement,
          () => {
            const current = listOf();
            const next = signature(current);
            if (next !== last) {
              last = next;
              since = Date.now();
            }
            return current;
          },
          () => last !== beforeSig && Date.now() - since >= 80
        );
        if (updated.reason && updated.reason !== "verification_timeout") return { reason: updated.reason };
        return { list: listOf() };
      };
      const emptyTagWait = isFusionTag && Boolean(searchInput()) ? Math.min(300, h.timeoutMs ?? 300) : void 0;
      let initialList = null;
      if (popup && wanted.length > 1) {
        const first = await h.waitUntil(ctx, doc.documentElement, listOf, (list) => list.length > 0, emptyTagWait);
        if (first.reason && first.reason !== "verification_timeout") return fail({ reason: first.reason });
        if (first.value) {
          initialList = first.value;
          recordFirstList(first.value);
          if (!plan(wantedFrom(first.value.map((option) => option.text)))) return fail({ reason: "unsupported_control" });
          if (wanted.length > 1 && partialList2(first.value, popup, ctx.popup)) {
            const whole = await search(trim(raw), first.value);
            if (whole.reason) return fail(whole);
            if (whole.list && !plan(wantedFrom(whole.list.map((option) => option.text)))) return fail({ reason: "unsupported_control" });
            clearSearch();
            initialList = null;
          }
        } else if (first.reason === "verification_timeout") {
          recordFirstList([]);
          if (searchInput()) initialList = [];
          else return fail({ reason: "options_not_rendered" });
        }
      }
      const marked = (option) => {
        const node = option.node;
        if (node.getAttribute("aria-selected") === "true" || node.getAttribute("aria-checked") === "true") return true;
        if (String(node.getAttribute("class") || "").split(/\s+/).some((token) => SELECTED_TOKEN.test(token))) return true;
        if (info.library === "antd") return A.antdTreeOptionMarked(option, antdEnv());
        return isCheckedNode(option.mark) || !option.tree && Boolean(node.querySelector('input[type="checkbox"]:checked'));
      };
      const regions = scope2.ResumeProRegions;
      const chosen = Array.from(kept, (tag) => tag.text);
      for (const value of pending) {
        if (F.fusionLayerClosed(popup, h)) {
          initialList = null;
          const again = findPopup();
          if (again?.reason) return fail(again);
          if (again?.popup) {
            popup = again.popup;
            ctx.popup = popup;
            info.popup = popup;
            if (searchInput()) state.searchable = true;
          } else {
            const reopened = await openPopup(value);
            if (reopened.reason) return fail(reopened);
          }
        }
        const { queries: planned, original, education } = optionSearchPlan(helpers, value, searchLabel, englishLevel);
        const shortRegion = regions?.shortName ? regions.shortName(value) : "";
        const queries = [...planned];
        if (shortRegion && shortRegion.length >= 2 && shortRegion !== trim(value) && !queries.includes(shortRegion)) {
          queries.push(shortRegion);
        }
        const hasSearch = Boolean(searchInput());
        if (hasSearch) state.searchable = true;
        const tagSearch = isFusionTag && hasSearch;
        const reuseInitial = initialList;
        initialList = null;
        const ready = reuseInitial !== null ? reuseInitial.length > 0 ? { value: reuseInitial } : { reason: "verification_timeout" } : await h.waitUntil(ctx, doc.documentElement, listOf, (list2) => list2.length > 0, tagSearch ? emptyTagWait : void 0);
        if (ready.reason && !(hasSearch && ready.reason === "verification_timeout")) {
          if (ready.reason === "verification_timeout") recordFirstList([]);
          return fail({ reason: ready.reason === "verification_timeout" ? "options_not_rendered" : ready.reason });
        }
        const hadInitialOptions = !ready.reason && Boolean(ready.value?.length);
        recordFirstList(ready.value || []);
        const pick = (items, exact) => {
          const partial = exact || partialList2(items, popup, ctx.popup);
          const wantedVal = !partial && education && helpers.controlChoiceValue ? helpers.controlChoiceValue(ctx.entry?.binding, items, value) : value;
          return wantedVal ? matchOption(items, wantedVal, helpers, partial, englishLevel) : { reason: "ambiguous_option" };
        };
        let list = ready.value ?? listOf();
        let found = pick(list);
        for (const query of queries) {
          if (found.option || found.reason === "ambiguous_option") break;
          const searched = await search(query, list);
          if (searched.reason) return fail(searched);
          if (searched.list) {
            list = searched.list;
            found = pick(list, query === original);
          } else {
            if (["antd", "element", "fusion"].includes(info.library) && partialList2(list, popup, ctx.popup)) {
              found = await scanList2(ctx, h, listOf, popup, ctx.popup, value, englishLevel);
              if (found.option) found = await found.again();
            }
            break;
          }
        }
        if (found.reason) {
          if (!hadInitialOptions && !list.length && !emptyShown()) return fail({ reason: "options_not_rendered" });
          return fail(found);
        }
        const option = found.option;
        if (!marked(option)) {
          const reason = h.click(option.target || option.node, ctx, true);
          if (reason) return fail({ reason });
          state.activated = true;
        }
        const labels = [option.text, ...bilingualAlternatives(option)].map(norm);
        const shownTag = await h.waitUntil(
          ctx,
          doc.documentElement,
          () => {
            const listNow = multiTags(info);
            return listNow && listNow.find((tag) => labels.includes(norm(tag.text)));
          },
          (tag) => tag !== void 0
        );
        if (shownTag.reason) return fail({ reason: shownTag.reason === "verification_timeout" ? "selection_not_committed" : shownTag.reason });
        if (shownTag.value === null) return fail({ reason: "unsupported_control" });
        if (!chosen.some((label) => norm(label) === norm(shownTag.value.text))) chosen.push(shownTag.value.text);
        clearSearch();
      }
      for (; ; ) {
        const now = multiTags(info);
        if (!now) return fail({ reason: "unsupported_control" });
        const extra = now.find((tag) => !chosen.some((label) => norm(label) === norm(tag.text)));
        if (!extra) break;
        if (!extra.remove) return fail({ reason: "unsupported_control" });
        const reason = h.click(extra.remove, ctx, true);
        if (reason) return fail({ reason });
        state.activated = true;
        const removed = await h.waitUntil(
          ctx,
          doc.documentElement,
          () => multiTags(info),
          (list) => Boolean(list) && !list.some((tag) => norm(tag.text) === norm(extra.text))
        );
        if (removed.reason) return fail({ reason: removed.reason === "verification_timeout" ? "selection_not_committed" : removed.reason });
      }
      const accepted = () => {
        const now = multiTags(info);
        return Boolean(now) && now.length === chosen.length && chosen.every((label) => now.some((tag) => norm(tag.text) === norm(label)));
      };
      await close();
      const done = await h.waitUntil(ctx, doc.documentElement, accepted, Boolean);
      if (done.reason) {
        return { reason: done.reason !== "verification_timeout" ? done.reason : multiTags(info) === null ? "unsupported_control" : "selection_not_committed" };
      }
      return { accepted };
    }
    async function suggest(ctx, raw, h, { afterRollback = false } = {}) {
      const el = ctx.el;
      const doc = el?.ownerDocument;
      const View = doc?.defaultView;
      const wanted = trim(raw);
      if (el?.tagName !== "INPUT" || el.readOnly || el.disabled || !["text", "search"].includes(el.type) || !wanted || !View?.MutationObserver) {
        return {};
      }
      const info = { el, root: el, combo: el, library: "generic", cascade: false, multiple: false, before: shownLayers(doc, h.visible) };
      const listSelector = 'ul, ol, [role="listbox"]';
      if (afterRollback) doc.querySelectorAll(listSelector).forEach((node) => {
        if (h.visible(node)) info.before.add(node);
      });
      const touched = /* @__PURE__ */ new Set();
      const watch = new View.MutationObserver((records) => {
        for (const record of records) {
          if (record.type === "attributes") touched.add(record.target);
          else record.addedNodes.forEach((node) => {
            if (node.nodeType === 1) touched.add(node);
          });
        }
      });
      watch.observe(doc.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ["class", "style", "hidden"] });
      const before = String(el.value ?? "");
      const dialog = dialogOf2(el);
      let layer = null;
      let undo = false;
      try {
        h.focus(el);
        await new Promise((resolve) => setTimeout(resolve, 0));
        const reason = h.stop(ctx, true);
        if (reason) return { reason };
        h.type(el, wanted, ctx);
        let lastSeen = null;
        let steadySince = Date.now();
        const look = () => {
          const layers = /* @__PURE__ */ new Map();
          const foreignDialog = (node) => {
            const owner = dialogOf2(node);
            return node.matches(antd(node, DIALOGS)) || owner && owner !== dialog;
          };
          for (const node of touched) {
            if (!node.isConnected || G.hintLayer(node, el) || foreignDialog(node)) continue;
            const box = genericPopupFrom2(node, info, h, 1);
            if (!box || G.hintLayer(box, el) || staleLayer(box, info) || foreignDialog(box) || G.looksCalendar(node, box, h, calendarView)) continue;
            if (afterRollback && !box.matches(listSelector) && !box.querySelector('[role="option"]')) {
              const positioned = (elNode) => ["absolute", "fixed"].includes(View.getComputedStyle(elNode).position);
              if (!positioned(node) && !positioned(box)) continue;
              const list2 = G.genericOptions(box, h).filter((option) => !G.layerWord(option, box));
              const repeated = list2.some(
                (item, index) => index > 0 && item.node.parentElement === list2[index - 1].node.parentElement && item.node.tagName === list2[index - 1].node.tagName
              );
              const popupWord = (elNode) => /(?:popup|popper|popover|dropdown|suggest|autocomplete|menu|listbox|option|select)/i.test(String(elNode?.getAttribute?.("class") || ""));
              const singleExact = list2.length === 1 && Boolean(sameOption(list2, wanted, h.helpers).option) && (popupWord(box) || popupWord(node) || popupWord(list2[0].node));
              if (!repeated && !singleExact) continue;
            }
            if (!layers.has(box) || node.contains(layers.get(box))) layers.set(box, node);
          }
          const found2 = Array.from(layers.keys());
          const outer = found2.filter((node) => !found2.some((other) => other !== node && other.contains(node)));
          if (outer.length !== 1) {
            lastSeen = null;
            return outer.length > 1 ? { reason: "ambiguous_popup" } : null;
          }
          const list = G.genericOptions(outer[0], h).filter((option) => !G.layerWord(option, outer[0]));
          const seen2 = list.map((option) => option.full).join("\n");
          if (seen2 !== lastSeen) {
            lastSeen = seen2;
            steadySince = Date.now();
          }
          return { popup: outer[0], layer: layers.get(outer[0]), list };
        };
        const sameIn = (list) => Boolean(sameOption(list, wanted, h.helpers).option);
        const settled = await h.waitUntil(
          ctx,
          doc.documentElement,
          look,
          (seen2) => Boolean(seen2?.popup && seen2.list.length && (sameIn(seen2.list) || Date.now() - steadySince >= 300)),
          Math.min(SUGGEST_MS, h.timeoutMs ?? SUGGEST_MS)
        );
        if (settled.reason && settled.reason !== "verification_timeout") return { reason: settled.reason };
        const seen = settled.value || look();
        if (!seen) return { typed: true };
        ctx.options?.beforeDismiss?.();
        undo = true;
        if (seen.reason) return seen;
        layer = seen.layer || seen.popup;
        const found = sameOption(seen.list, wanted, h.helpers);
        if (!found.option) return { reason: found.reason };
        undo = false;
        if (h.click(activationTarget(found.option, layer), ctx, true)) {
          const reasonStop = h.stop(ctx);
          return reasonStop ? { reason: reasonStop } : { typed: true };
        }
        const shownVal = await h.waitUntil(
          ctx,
          doc.documentElement,
          () => String(el.value ?? ""),
          (value) => h.helpers.normalizeText(value) === h.helpers.normalizeText(found.option.text),
          POPUP_LEAVE_MS2
        );
        if (shownVal.reason && shownVal.reason !== "verification_timeout") return { reason: shownVal.reason };
        return shownVal.reason ? { typed: true } : { accepted: true };
      } finally {
        watch.disconnect();
        if (undo && !h.stop(ctx)) {
          if (el.isConnected && String(el.value ?? "") === wanted && before !== wanted) {
            h.write(el, before);
            h.input(el);
          }
          h.blur(el);
          const gone = () => !layer?.isConnected || !h.visible(layer);
          if (layer && !gone()) await h.waitUntil(ctx, doc.documentElement, gone, Boolean, ESC_LEAVE_MS);
        }
      }
    }
    const dialogTrigger2 = (el) => G.dialogTrigger(el, antd(el, joinSelectors(ROOTS, E.ELEMENT_AUTOCOMPLETE_ROOT, '[role="combobox"], [aria-autocomplete]')));
    const dialogCloseSelector = (node) => antd(node, joinSelectors(A.ANTD_DIALOG_CLOSE_SELECTOR, E.ELEMENT_DIALOG_CLOSE_SELECTOR));
    const pickDialog2 = (ctx, raw, h) => {
      const doc = ctx.el.ownerDocument;
      return G.pickDialog(ctx, raw, h, {
        dialogSelector: antd(doc, joinSelectors('dialog[open], [role="dialog"], [aria-modal="true"]', A.ANTD_DIALOG_SELECTORS, E.ELEMENT_DIALOG_SELECTORS, ".modal")),
        closeSelector: dialogCloseSelector(doc),
        busySelector: antd(doc, joinSelectors('[aria-busy="true"]', A.ANTD_SPIN_SELECTOR)),
        emptySelector: antd(doc, joinSelectors(A.ANTD_EMPTY_SELECTOR, '.empty, [role="status"]')),
        isKnownEmpty: (node) => Boolean(A.ANTD_EMPTY_SELECTOR && node.matches(antd(node, A.ANTD_EMPTY_SELECTOR)))
      });
    };
    function openLayers(doc, visible) {
      return doc?.querySelectorAll ? new Set(Array.from(doc.querySelectorAll(antd(doc, LAYERS))).filter(visible)) : null;
    }
    async function dismissOpened(ctx, before, h) {
      const el = ctx.el;
      const doc = el?.ownerDocument;
      if (!before || !doc || h.stop(ctx)) return;
      const fresh = Array.from(openLayers(doc, h.visible) || []).filter((node) => !before.has(node) && !node.contains(el));
      const outer = fresh.filter((node) => !fresh.some((other) => other !== node && other.contains(node)));
      if (outer.length !== 1) return;
      const layer = outer[0];
      const gone = () => !layer.isConnected || !h.visible(layer);
      const dialog = dialogOf2(el);
      if (!dialog && Array.from(before).some((node) => node.isConnected && h.visible(node) && node.matches(antd(node, DIALOGS)) && !node.contains(el))) {
        return;
      }
      if (dialog) {
        let near = el;
        while (!near.contains(layer) && near.parentElement && dialog.contains(near.parentElement)) near = near.parentElement;
        const spot = pressSpot(near.contains(layer) ? near : el, dialog);
        if (spot) press(spot);
        return;
      }
      el.dispatchEvent(new doc.defaultView.KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true }));
      const left = await h.waitUntil(ctx, doc.documentElement, gone, Boolean, ESC_LEAVE_MS);
      if (left.reason === "verification_timeout" && !gone() && !h.stop(ctx)) press(doc.body);
    }
    function libraryVersion(info) {
      const root = info?.root;
      if (!root?.matches) return "";
      if (info.library === "antd") return A.antdLibraryVersion(root, antdEnv());
      if (info.library === "element") return E.elementLibraryVersion(root);
      return "";
    }
    function spinnerShowing(state, ctx, h) {
      const info = state.info;
      if (info?.combo?.getAttribute?.("aria-busy") === "true" || info?.library === "element" && E.elementSelectLoading(info.popup, h)) return true;
      return [info?.popup, ctx.popup].some(
        (layer) => layer?.isConnected && h.visible(layer) && (layer.getAttribute("aria-busy") === "true" || Array.from(layer.querySelectorAll("[class], [aria-busy]")).slice(0, 500).some(
          (node) => h.visible(node) && (node.getAttribute("aria-busy") === "true" || String(node.getAttribute("class") || "").split(/\s+/).some((token) => SPINNER_TOKEN.test(token)) || node.children.length === 0 && G.GENERIC_LOADING.test(trim(node.textContent)))
        ))
      );
    }
    async function run(ctx, raw, h) {
      const state = { startedAt: Date.now() };
      let outcome;
      try {
        outcome = await perform(ctx, raw, h, state);
      } catch {
        outcome = { reason: "operation_failed" };
      }
      try {
        const info = state.info;
        if (info) {
          const domSkeleton2 = outcome?.reason && ctx.options?.captureSkeleton !== false ? state.failedDomSkeleton || captureControlSkeleton(info.root, state.openedDialog?.isConnected ? state.openedDialog : ctx.popup) : null;
          ctx.observed = {
            ...ctx.observed || {},
            shape: {
              search: Boolean(state.searchable),
              remote: Boolean(state.sawLoading || state.lateOptions),
              multi: Boolean(info.multiple),
              freeText: Boolean(info.freeText),
              version: libraryVersion(info),
              waitMs: Date.now() - state.startedAt,
              ...Number.isInteger(state.openMs) ? { openMs: state.openMs } : {},
              spinner: outcome?.reason ? spinnerShowing(state, ctx, h) : false,
              ...Array.isArray(state.firstList) ? { options: state.firstList, optionTotal: state.firstTotal } : {},
              ...domSkeleton2 ? { domSkeleton: domSkeleton2 } : {}
            }
          };
        }
      } catch {
      }
      try {
        return outcome;
      } finally {
        state.watch?.disconnect();
        if (outcome?.reason && !h.stop(ctx)) {
          const input = state.searchInput;
          if (!state.activated && input?.isConnected && state.safeSearch?.(input) && (state.info.root.contains(input) || ctx.popup?.contains(input)) && input.value === state.query) {
            h.write(input, state.searchBefore);
            h.input(input);
          }
          const info = state.info;
          const active = info?.el?.ownerDocument?.activeElement;
          if (info?.root?.contains(active) && !h.stop(ctx)) h.blur(active);
          if (info?.library === "yui" && ctx.popup?.isConnected && h.visible(ctx.popup) && !h.stop(ctx)) {
            info.el.dispatchEvent(new info.el.ownerDocument.defaultView.FocusEvent("blur"));
          }
          if (state.openedDialog) {
            const dialog = state.openedDialog;
            if (dialog.isConnected && h.visible(dialog) && !h.stop(ctx)) {
              ctx.options.beforeDismiss?.();
              await G.dismissPickerDialog(dialog, ctx, h, dialogCloseSelector(dialog));
            }
          } else if (info?.library === "fusion" && !F.fusionLayerClosed(ctx.popup, h) && !h.stop(ctx)) {
            await F.dismissFusionLayer(ctx, info.el, info.root, ctx.popup, h, driverDeps());
          } else if ((["generic", "element", "boss", "iview", "aria"].includes(info?.library) || isAntdTreePopup2(ctx.popup, info) || outcome.reason === "cascade_unsupported") && !F.fusionLayerClosed(ctx.popup, h) && !h.stop(ctx)) {
            const doc = info.el.ownerDocument;
            const View = doc.defaultView;
            const layer = ctx.popup;
            const dialog = dialogOf2(info.root);
            const leaveLimit = info?.library === "aria" ? Math.min(ESC_LEAVE_MS, h.timeoutMs ?? ESC_LEAVE_MS) : ESC_LEAVE_MS;
            if (dialog) {
              const spot = pressSpot(info.root, dialog);
              if (spot) press(spot);
            } else {
              (["boss", "iview"].includes(info.library) ? info.combo : info.el).dispatchEvent(
                new View.KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, which: 27, bubbles: true })
              );
              const left = await h.waitUntil(ctx, doc.documentElement, () => F.fusionLayerClosed(layer, h), Boolean, leaveLimit);
              if (left.reason === "verification_timeout" && !F.fusionLayerClosed(layer, h) && !h.stop(ctx)) press(doc.body);
            }
          }
        }
        const own = ["generic", "boss", "iview", "fusion"].includes(state.info?.library) || outcome?.reason && ["antd", "element"].includes(state.info?.library) ? state.info.popup : null;
        const gone = () => F.fusionLayerClosed(own, h);
        if (!state.openedDialog && own && !gone()) {
          await h.waitUntil(ctx, state.info.el.ownerDocument.documentElement, gone, Boolean, POPUP_LEAVE_MS2);
        }
      }
    }
    function visiblePopups(target, visible) {
      const info = describe(target);
      const doc = info.el?.ownerDocument;
      if (info.library === "hc") return new Set(G.hcDialogs(doc, visible));
      return doc?.querySelectorAll ? shownLayers(doc, visible, info.library === "boss") : null;
    }
    scope2.ResumeProCustomControls = {
      describe,
      acceptsFreeText,
      snapshot,
      hasExistingValue,
      pickPeriod,
      periodShown,
      readSelection,
      visiblePopups,
      optionTarget,
      isChecked,
      run,
      suggest,
      libraryVersion,
      openLayers,
      dismissOpened,
      dialogTrigger: dialogTrigger2,
      dialogValueMatches: G.dialogValueMatches,
      hcAlreadySelected: G.hcAlreadySelected,
      pickDialog: pickDialog2,
      pickRange,
      leaveRange,
      pickBossDate: pickBossDate2,
      pickFusionDate: pickFusionDate2,
      pickFusionRange: pickFusionRange2,
      matchOption,
      sameOption,
      dismissLayer: leaveCalendar,
      shownDate,
      dateTarget,
      yearOf,
      monthOf,
      yearMonthOf
    };
  }

  // src/controls/core/driver.js
  var EVIDENCE_TIERS = Object.freeze({
    OWNED: "owned-structure",
    WIRED_ARIA: "wired-aria",
    GENERIC: "generic"
  });
  var EVIDENCE_TIER_ORDER = Object.freeze([
    EVIDENCE_TIERS.OWNED,
    EVIDENCE_TIERS.WIRED_ARIA,
    EVIDENCE_TIERS.GENERIC
  ]);
  var VALID_TIERS = new Set(EVIDENCE_TIER_ORDER);
  var CONTROL_KINDS = Object.freeze([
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
  var VALID_KINDS = new Set(CONTROL_KINDS);
  var FAILURE_REASONS = Object.freeze({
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
  var OPTIONAL_DRIVER_METHODS = Object.freeze([
    "describe",
    "read",
    "operate",
    "cleanup",
    "matchesPopup",
    "parseCalendarView"
  ]);
  var DRIVER_ID_PATTERN = /^[a-z0-9][a-z0-9._-]*$/i;
  var ALWAYS_FORBIDDEN_INPUT_TYPES = /* @__PURE__ */ new Set([
    "password",
    "file",
    "hidden",
    "submit",
    "reset",
    "image"
  ]);
  var POPUP_HASPOPUP_VALUES = /* @__PURE__ */ new Set([
    "true",
    "listbox",
    "tree",
    "grid",
    "dialog",
    "menu"
  ]);
  function isElementNode(node) {
    return Boolean(
      node && typeof node === "object" && node.nodeType === 1 && typeof node.tagName === "string"
    );
  }
  function safeMatches2(node, selector) {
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
      node.disabled || typeof node.hasAttribute === "function" && node.hasAttribute("disabled") || safeMatches2(node, "fieldset[disabled]")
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
  function isDisabledControl(node) {
    if (!isElementNode(node)) return false;
    if (Boolean(node.disabled)) return true;
    if (typeof node.hasAttribute === "function" && node.hasAttribute("disabled")) return true;
    if (safeMatches2(node, ":disabled")) return true;
    for (let cur = node; isElementNode(cur); cur = cur.parentElement) {
      if (String(cur.getAttribute?.("aria-disabled") || "").trim().toLowerCase() === "true") {
        return true;
      }
      if (cur !== node && isDisabledFieldset(cur)) {
        const firstLegend = getFirstDirectLegend(cur);
        const inFirstLegend = Boolean(
          firstLegend && (firstLegend === node || typeof firstLegend.contains === "function" && firstLegend.contains(node))
        );
        if (!inFirstLegend) return true;
      }
    }
    return false;
  }
  function isForbiddenControl(node, { includeDisabled = true } = {}) {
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
      const effectiveType = propType || (attrType === "button" || attrType === "submit" || attrType === "reset" ? attrType : "submit");
      if (effectiveType !== "button") return true;
      if (!hasExplicitPopupTrigger(node)) return true;
    }
    if (includeDisabled && isDisabledControl(node)) return true;
    return false;
  }
  function validateDriver(driver) {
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
    const seenKinds = /* @__PURE__ */ new Set();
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
      if (driver[method] !== void 0 && typeof driver[method] !== "function") {
        throw new TypeError(
          `ControlDriver "${driver.id}" optional member "${method}" must be a function when provided`
        );
      }
    }
    return driver;
  }
  function validateDetection(detection, driver) {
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
    const validEvidence = typeof detection.evidence === "string" && detection.evidence.trim().length > 0 || Array.isArray(detection.evidence) && detection.evidence.length > 0 && detection.evidence.every((item) => typeof item === "string" && item.trim().length > 0);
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

  // src/controls/core/settle-verify.js
  async function settleVerify(ctx, {
    waitUntil,
    accepted,
    inspect,
    anchor = ctx.presentCheckbox || ctx.el,
    settleMs,
    timeoutMs,
    now,
    result
  }) {
    let stableStart, previous;
    const answer = await waitUntil(ctx, anchor.parentElement || anchor, () => {
      const same2 = accepted();
      const verdict2 = same2 && inspect ? inspect() : null;
      const signature = `${same2}:${verdict2?.reason || ""}`;
      if (signature !== previous) {
        stableStart = now();
        previous = signature;
      }
      return { same: same2, verdict: verdict2 };
    }, () => now() - stableStart >= settleMs, Math.max(timeoutMs, settleMs + 100));
    if (answer.reason) return result(false, answer.reason, ctx);
    const { same, verdict } = answer.value;
    if (!same) return result(false, ctx.acceptedOnce ? "value_reverted" : "value_not_committed", ctx);
    if (verdict && !verdict.ok) return result(false, verdict.reason, ctx);
    return result(true, "", ctx);
  }
  async function settleWithCommitWindow(ctx, {
    waitUntil,
    accepted,
    anchor,
    commitMs,
    settleMs,
    now,
    result
  }) {
    const duration = Math.max(0, Number(commitMs) || 0);
    const deadline = now() + duration;
    let sawAccepted = Boolean(accepted());
    let acceptedSince = null;
    const answer = await waitUntil(ctx, anchor, () => {
      const same = accepted();
      const time = now();
      if (!same) {
        acceptedSince = null;
        return { gaveUp: time >= deadline };
      }
      sawAccepted = true;
      acceptedSince ??= time;
      return { settled: time - acceptedSince >= settleMs };
    }, (state) => state.settled || state.gaveUp, duration + settleMs + 100);
    if (answer.reason) return result(false, answer.reason, ctx);
    if (answer.value.settled) return result(true, "", ctx);
    return result(false, sawAccepted ? "value_reverted" : "value_not_committed", ctx);
  }
  function retryStop(ctx, { stop, hasUserEdited }) {
    const reason = stop?.(ctx, true);
    return ctx.userEdited || hasUserEdited?.(ctx) ? "user_edited" : reason;
  }
  function rebindBeforeRetry(ctx, opts) {
    const { rebindEntry, selectElement, validateEntry, onRebound, publishRebound } = opts;
    const disconnected = { ok: false, reason: "element_disconnected" };
    let prev;
    try {
      const reason = retryStop(ctx, opts);
      if (reason && reason !== disconnected.reason) return { ok: false, reason };
      if (ctx.el?.isConnected && !ctx.nodes?.some((node) => !node.isConnected)) {
        return reason ? disconnected : { ok: true, rebound: false };
      }
      const entry = rebindEntry?.(ctx);
      const nodes = entry?.elements ?? [entry?.element];
      const element = nodes[0];
      if (!element || !selectElement && entry.element && entry.element !== element) return disconnected;
      const target = selectElement ? selectElement(entry) : element;
      const doc = ctx.el?.ownerDocument;
      const usable = () => target && nodes.includes(target) && !target.disabled && !isDisabledControl(target) && nodes.every((node) => node?.isConnected && node.ownerDocument === doc);
      if (!usable()) return disconnected;
      const prepared = validateEntry ? validateEntry(element, entry) : true;
      if (!prepared) return disconnected;
      const candidate = { ...ctx, el: element, entry, nodes };
      const blocked = retryStop(candidate, opts);
      if (blocked) return { ok: false, reason: blocked };
      prev = { el: ctx.el, entry: ctx.entry, nodes: ctx.nodes };
      Object.assign(ctx, { el: element, entry, nodes });
      onRebound?.(element, entry, prepared);
      if (!usable()) return disconnected;
      const interrupted = retryStop(ctx, opts);
      if (interrupted) return { ok: false, reason: interrupted };
      publishRebound?.(element, entry);
      prev = null;
      return { ok: true, rebound: true, element, entry };
    } catch {
      return disconnected;
    } finally {
      if (prev) Object.assign(ctx, prev);
    }
  }
  async function runSettleVerifyPipeline(ctx, hooks) {
    const { accepted, inspect, beforeBlur, direct, blur, settle, retries = [], registerCheck, result } = hooks;
    const verify = (retry = false) => {
      ctx.acceptedOnce = Boolean(accepted());
      const reason = beforeBlur?.(ctx);
      if (reason) return result(false, reason, ctx);
      if (!direct && blur) {
        const targets = hooks.blurTargets?.(ctx) ?? [ctx.el];
        for (const target of new Set(targets)) {
          if (target?.isConnected) blur(target);
        }
      }
      return settle(ctx, retry);
    };
    let verified = await verify();
    for (const retry of retries.slice()) {
      if (verified.ok) break;
      if (!retry.when(verified)) continue;
      const binding = rebindBeforeRetry(ctx, hooks);
      if (!binding.ok) return result(false, binding.reason, ctx);
      if (binding.rebound && accepted()) {
        verified = await verify(true);
        if (verified.ok) break;
        if (verified.reason !== "value_reverted" && verified.reason !== "value_not_committed") break;
        const stopped = retryStop(ctx, hooks);
        if (stopped) return result(false, stopped, ctx);
      }
      const terminal = await retry.run(ctx, verified);
      if (terminal) return terminal;
      verified = await verify(true);
    }
    if (verified.ok || verified.reason === "validation_not_cleared") {
      const extra = hooks.observations?.(ctx);
      if (extra) {
        ctx.observed = { ...ctx.observed, ...extra };
        Object.assign(verified.observed, extra);
      }
      registerCheck?.(verified, { ctx, accepted, inspect });
    }
    return verified;
  }

  // src/controls/legacy/control-adapters.js
  function initControlAdapters(scope2, { drivers: drivers2 = {} } = {}) {
    const {
      ANTD_DATE_FLOATING_LAYERS: ANTD_DATE_FLOATING_LAYERS2 = "",
      ANTD_DATE_PRESENT_EXTRA: ANTD_DATE_PRESENT_EXTRA2 = "",
      ANTD_DISABLED_ROOT_SELECTOR: ANTD_DISABLED_ROOT_SELECTOR2 = "",
      ANTD_MODAL_SELECTORS: ANTD_MODAL_SELECTORS2 = "",
      ANTD_PICKER_DROPDOWN: ANTD_PICKER_DROPDOWN2 = "",
      ANTD_PICKER_DROPDOWN_HIDDEN: ANTD_PICKER_DROPDOWN_HIDDEN2 = "",
      ANTD_RADIO_GROUP_SELECTOR: ANTD_RADIO_GROUP_SELECTOR2 = "",
      ANTD_RADIO_WAIT_MS: ANTD_RADIO_WAIT_MS2 = 800,
      antDate: runAntDate = async () => ({ reason: "unsupported_control" }),
      antRange: runAntRange = async () => ({ reason: "unsupported_control" }),
      antdClickTargetState: antdClickTargetState2 = (el) => ({ treeNode: null, disabled: Boolean(el?.closest?.('[aria-disabled="true"]')) }),
      antdCss: driverAntdCss = (node, selector) => scope2.ResumeProAntdPrefix?.css(node, selector) ?? selector,
      antdHas: driverAntdHas = (el, name) => scope2.ResumeProAntdPrefix?.has(el, name) ?? Boolean(el?.classList?.contains?.(name)),
      antdRadioPrefix: antdRadioPrefix2 = () => "",
      antdRadioWrapper: driverAntdRadioWrapper = () => null,
      findAntdRadioFallbackTarget: driverFindAntdRadioFallbackTarget = () => null,
      isAntdRadioWrapperChecked: driverIsAntdRadioWrapperChecked = () => false,
      isAntdRadioWrapperDisabled: driverIsAntdRadioWrapperDisabled = () => false
    } = drivers2.antd || {};
    const { ELEMENT_DATE_PANEL: ELEMENT_DATE_PANEL2 = "", ELEMENT_MODAL_SELECTORS: ELEMENT_MODAL_SELECTORS2 = "", isElementCascaderStrictRadioInput: isElementCascaderStrictRadioInput2 = () => false, isElementDateEditor: isElementDateEditor2 = () => false } = drivers2.element || {};
    const { ARCO_DISABLED_OPTION_SELECTOR: ARCO_DISABLED_OPTION_SELECTOR2 = "", ARCO_DISABLED_ROOT_SELECTOR: ARCO_DISABLED_ROOT_SELECTOR2 = "" } = drivers2.arco || {};
    const { FUSION_DATE_PANELS: FUSION_DATE_PANELS2 = "", FUSION_DISABLED_CLASS: FUSION_DISABLED_CLASS2 = "", fusionOverlayClosing: fusionOverlayClosing2 = () => false } = drivers2.fusion || {};
    const { IVIEW_DATE_PICKER: IVIEW_DATE_PICKER2 = "" } = drivers2.iview || {};
    const { LAYUI_DISABLED_ROOT_SELECTOR: LAYUI_DISABLED_ROOT_SELECTOR2 = "" } = drivers2.layui || {};
    const { BOSS_DATE_PICKER_SELECTOR: BOSS_DATE_PICKER_SELECTOR2 = "", BOSS_DISABLED_OPTION_SELECTOR: BOSS_DISABLED_OPTION_SELECTOR2 = "", BOSS_DISABLED_ROOT_SELECTOR: BOSS_DISABLED_ROOT_SELECTOR2 = "", isBossLockedFormItem: isBossLockedFormItem2 = () => false } = drivers2.boss || {};
    const { UD_DISABLED_ROOT_SELECTOR: UD_DISABLED_ROOT_SELECTOR2 = "", UD_DISABLED_SELECTOR_CHILD: UD_DISABLED_SELECTOR_CHILD2 = "", UD_ROOT: UD_ROOT2 = "" } = drivers2.ud || {};
    const joinSelectors = (...parts) => parts.filter(Boolean).join(", ");
    const isBossCampus = typeof nodeRequire === "function" ? nodeRequire("./boss-campus.js").isBossCampus : scope2.ResumeProIsBossCampus;
    const KINDS = /* @__PURE__ */ new Set(["text", "textarea", "native-select", "radio", "checkbox", "date", "custom-select", "cascader", "contenteditable"]);
    const DATE_DEBOUNCE_WAIT_MS = 1e3;
    const MODAL_DIALOG_SELECTOR = joinSelectors('dialog[open], [aria-modal="true"], [role="dialog"], [role="alertdialog"]', ANTD_MODAL_SELECTORS2, ELEMENT_MODAL_SELECTORS2);
    const MAX_PRESENT_SCOPE_DEPTH = 8;
    const PRESENT_EXTRA_DATE_SELECTOR = joinSelectors(BOSS_DATE_PICKER_SELECTOR2, IVIEW_DATE_PICKER2, ANTD_DATE_PRESENT_EXTRA2);
    const DISABLED_ROOT_SELECTOR = joinSelectors(ANTD_DISABLED_ROOT_SELECTOR2, ".is-disabled", ARCO_DISABLED_ROOT_SELECTOR2, LAYUI_DISABLED_ROOT_SELECTOR2, FUSION_DISABLED_CLASS2, UD_DISABLED_ROOT_SELECTOR2);
    const DISABLED_OPTION_SELECTOR = joinSelectors(".is-disabled", ARCO_DISABLED_OPTION_SELECTOR2, FUSION_DISABLED_CLASS2);
    const PRESENT_CONTROL_SELECTOR = "input, textarea, select, [role='combobox'], button[aria-haspopup='listbox']";
    const PRESENT_DATE_TYPES = /* @__PURE__ */ new Set(["date", "month", "datetime-local", "time", "week"]);
    const PRESENT_NON_CONTROL_TYPES = /* @__PURE__ */ new Set(["hidden", "button", "submit", "reset", "image"]);
    const PRESENT_DATE_HINT = /时间|日期|年月|起止|期间|开始|起始|入学|入职|结束|截止|毕业|离职|\b(?:date|month|year|start|end|from|until)\b/i;
    const PRESENT_NON_DATE_HINT = /时长|年限|年龄|薪资|工资|手机|电话|邮箱|姓名|公司|学校|专业|学历|职位|岗位|地址|城市|籍贯|民族|性别|证件|身份证|绩点|gpa|salary|phone|email|name|company|school|major/i;
    function cleanHints(hints) {
      const clean = {};
      if (!hints || typeof hints !== "object") return clean;
      for (const key of ["searchable", "multiple"]) if (typeof hints[key] === "boolean") clean[key] = hints[key];
      if (["inline", "portal"].includes(hints.popup)) clean.popup = hints.popup;
      if (["YYYY-MM-DD", "YYYY-MM", "YYYY"].includes(hints.dateFormat)) clean.dateFormat = hints.dateFormat;
      return clean;
    }
    function localType(name) {
      if (name === "HTMLInputElement") return typeof HTMLInputElement === "function" ? HTMLInputElement : null;
      if (name === "HTMLSelectElement") return typeof HTMLSelectElement === "function" ? HTMLSelectElement : null;
      return typeof HTMLTextAreaElement === "function" ? HTMLTextAreaElement : null;
    }
    function isA(node, name) {
      if (!node || typeof node !== "object") return false;
      const Local = localType(name);
      if (Local && node instanceof Local) return true;
      const Own = node.ownerDocument?.defaultView?.[name];
      return typeof Own === "function" && Own !== Local && node instanceof Own;
    }
    const isInput = (node) => isA(node, "HTMLInputElement");
    const antdEnv = () => ({ antdPrefix: scope2.ResumeProAntdPrefix });
    const antd = (node, selector) => driverAntdCss(node, selector, antdEnv());
    const antdHas2 = (el, name) => driverAntdHas(el, name, antdEnv());
    function create(deps = {}) {
      const helpers = deps.helpers || scope2.ResumeProAIHelpers || (typeof nodeRequire === "function" ? nodeRequire("./ai-helpers.js") : {});
      const {
        DATE_PICKER_SELECTOR = ":not(*)",
        isPresentToggleText = () => false,
        normalizeControlKind = (kind) => kind === "date-picker" ? "date" : kind === "select" ? "native-select" : kind
      } = helpers;
      const choiceIn = (ctx, options, value) => helpers?.controlChoiceValue ? helpers.controlChoiceValue(ctx.entry?.binding, options, value) : value;
      const isEnglishLevel = (ctx) => helpers?.isEnglishLevelLabel?.(ctx.entry?.binding?.label);
      const choiceIndex = (ctx, options, value) => helpers?.findSelectOptionIndex?.(options, choiceIn(ctx, options, value), isEnglishLevel(ctx)) ?? -1;
      const now = () => typeof performance !== "undefined" ? performance.now() : Date.now();
      const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const settleMs = () => deps.getSettleMs ? deps.getSettleMs() : deps.settleMs ?? 250;
      const dateDebounceMs = () => (deps.getDateDebounceMs ? deps.getDateDebounceMs() : deps.dateDebounceMs) ?? DATE_DEBOUNCE_WAIT_MS;
      const customAntdRadioWaitMs = () => deps.getAntdRadioWaitMs ? deps.getAntdRadioWaitMs() : deps.antdRadioWaitMs;
      const checks = /* @__PURE__ */ new WeakMap();
      const timeoutMs = deps.timeoutMs ?? 2e3;
      const visible = (el) => {
        if (!el || el.isConnected === false || el.hidden || ANTD_PICKER_DROPDOWN_HIDDEN2 && antdHas2(el, ANTD_PICKER_DROPDOWN_HIDDEN2)) return false;
        if (deps.isVisible ? deps.isVisible(el) : !el.getBoundingClientRect || el.getBoundingClientRect().height > 0) return true;
        const css = el.ownerDocument?.defaultView?.getComputedStyle?.(el);
        return Boolean(css && css.display !== "none" && css.visibility !== "hidden" && el.offsetHeight > 0 && el.offsetWidth > 0);
      };
      const result = (ok, reason, ctx, extra = {}) => ({ ok, reason, observed: {
        ...KINDS.has(ctx.kind) ? { controlKind: ctx.kind } : {},
        connected: ctx.nodes.every((el) => el.isConnected !== false),
        rolledBack: reason === "value_reverted",
        ...ctx.observed,
        ...extra
      } });
      function kindOf(entry, el) {
        if (entry?.kind === "radio") return "radio";
        if (isA(el, "HTMLSelectElement")) return "native-select";
        if (isInput(el)) {
          if (["file", "submit", "button", "reset", "image", "hidden", "password"].includes(el.type)) return "unsupported";
          if (["checkbox", "radio"].includes(el.type)) return el.type;
          if (["date", "month", "datetime-local", "time", "week"].includes(el.type)) return "date";
        }
        if (isA(el, "HTMLTextAreaElement")) return "textarea";
        const kind = normalizeControlKind(entry?.controlKind);
        if (kind) return KINDS.has(kind) ? kind : "unsupported";
        if (entry?.pickerType) return "date";
        if (isInput(el)) return "text";
        return el?.isContentEditable ? "contenteditable" : "unsupported";
      }
      function stop(ctx, writing = false) {
        if (ctx.presentCheckbox) {
          const box = ctx.presentCheckbox;
          if (!box.isConnected || !isInput(box) || String(box.type || "").toLowerCase() !== "checkbox") return "element_disconnected";
          if (box.disabled || box.matches?.(":disabled") || Boolean(box.closest?.('[aria-disabled="true"]'))) return "control_disabled";
          if (ctx.options.isCurrent && !ctx.options.isCurrent()) return "cancelled";
          if (ctx.userEdited) {
            ctx.options.beforeWrite?.(true);
            return "value_changed";
          }
          if (writing && !ctx.wrote && ctx.options.beforeWrite && !ctx.options.beforeWrite()) return "value_changed";
          return "";
        }
        if (!ctx.nodes.length || ctx.nodes.some((el) => el.isConnected === false)) return "element_disconnected";
        if (ctx.nodes.some((el) => isInput(el) && ["file", "password", "hidden", "submit", "reset", "button", "image"].includes(el.type))) return "unsupported_control";
        if (ctx.kind === "checkbox" && ctx.el.type !== "checkbox") return "unsupported_control";
        if (ctx.kind === "radio" && ctx.nodes.some((el) => ctx.customRadio ? isInput(el) : el.type !== "radio")) return "unsupported_control";
        if (ctx.kind !== "radio" && ctx.nodes.some((el) => el.disabled)) return "control_disabled";
        if (isBossLockedFormItem2(ctx.el, { isBossCampus })) return "control_disabled";
        if (["custom-select", "cascader"].includes(ctx.kind)) {
          const info = scope2.ResumeProCustomControls?.describe(ctx.entry);
          const root = info?.root;
          if (!(ctx.fallback && !scope2.ResumeProCustomControls)) {
            if (!root?.isConnected || !root.contains(ctx.el)) return "element_disconnected";
            if (root.getAttribute("aria-disabled") === "true" || DISABLED_ROOT_SELECTOR && root.matches(antd(root, DISABLED_ROOT_SELECTOR))) return "control_disabled";
            if (UD_ROOT2 && root.matches(UD_ROOT2) && UD_DISABLED_SELECTOR_CHILD2 && root.querySelector(UD_DISABLED_SELECTOR_CHILD2)) return "control_disabled";
            if (info.library === "boss" && BOSS_DISABLED_ROOT_SELECTOR2 && root.matches(BOSS_DISABLED_ROOT_SELECTOR2)) return "control_disabled";
            if (info.library === "hc") {
              const reason = scope2.ResumeProFieldScan?.hcSelectorBlockReason(root);
              if (reason) return reason;
            }
          }
        }
        if (ctx.kind === "date" && ["date", "month", "datetime-local", "time", "week"].includes(ctx.el.type) && ctx.el.readOnly) return "unsupported_control";
        if (ctx.options.isCurrent && !ctx.options.isCurrent(ctx.entry)) return "cancelled";
        if (ctx.userEdited) {
          ctx.options.beforeWrite?.(true);
          return "value_changed";
        }
        if (writing && !ctx.wrote && ctx.options.beforeWrite && !ctx.options.beforeWrite()) return "value_changed";
        return "";
      }
      function markWrite(ctx) {
        if (!ctx.wrote) ctx.options.onWrite?.();
        ctx.wrote = true;
      }
      function write(el, value, ctx) {
        if (ctx) markWrite(ctx);
        if (deps.writeValue) return deps.writeValue(el, value);
        const descriptor = Object.getOwnPropertyDescriptor(el.constructor.prototype, "value");
        if (descriptor?.set) descriptor.set.call(el, value);
        else el.value = value;
      }
      function input(el) {
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      }
      function type(el, value, ctx) {
        const View = el.ownerDocument?.defaultView;
        const ViewKeyboardEvent = View?.KeyboardEvent || (typeof KeyboardEvent === "function" ? KeyboardEvent : null);
        const last = Array.from(String(value ?? "")).pop() || "";
        const code = /^[0-9a-z]$/i.test(last) ? last.toUpperCase().charCodeAt(0) : 0;
        const key = (name) => ViewKeyboardEvent && el.dispatchEvent(new ViewKeyboardEvent(name, { key: last || "Unidentified", keyCode: code, which: code, bubbles: true, cancelable: true }));
        key("keydown");
        write(el, value, ctx);
        const ViewInputEvent = View?.InputEvent || (typeof InputEvent === "function" ? InputEvent : null);
        el.dispatchEvent(ViewInputEvent ? new ViewInputEvent("input", { bubbles: true, inputType: "insertText", data: String(value ?? "") }) : new (View?.Event || Event)("input", { bubbles: true }));
        key("keyup");
      }
      function focus(el) {
        if (deps.focus) deps.focus(el);
        else el.focus?.();
      }
      function blur(el) {
        if (deps.blur) deps.blur(el);
        else el.blur?.();
      }
      function click(el, ctx, committing = false, stillSelected) {
        const reason = stop(ctx, true);
        if (reason) return reason;
        const disabled = () => {
          const antdState = antdClickTargetState2(el, antdEnv());
          return el.disabled || antdState.disabled || Boolean(DISABLED_OPTION_SELECTOR && el.closest?.(DISABLED_OPTION_SELECTOR)) || Boolean(BOSS_DISABLED_OPTION_SELECTOR2 && el.closest?.(BOSS_DISABLED_OPTION_SELECTOR2)) && scope2.ResumeProCustomControls?.describe(ctx.entry).library === "boss";
        };
        if (disabled()) return "control_disabled";
        const submits = () => ["BUTTON", "INPUT"].includes(el.tagName) && ["submit", "reset", "image"].includes(el.type) && !(el.tagName === "BUTTON" && !el.hasAttribute("type") && !el.form);
        const navigates = () => Boolean(el.closest?.("a[href], area[href]"));
        if (submits() || navigates()) return "unsupported_control";
        const ViewMouseEvent = el.ownerDocument?.defaultView?.MouseEvent || (typeof MouseEvent === "function" ? MouseEvent : null);
        const ViewPointerEvent = el.ownerDocument?.defaultView?.PointerEvent || (typeof PointerEvent === "function" ? PointerEvent : null);
        const presentBox = Boolean(ctx.presentCheckbox && el === ctx.presentCheckbox);
        if (committing && (ctx.fallback || presentBox || ["custom-select", "cascader"].includes(ctx.kind))) markWrite(ctx);
        const dispatch = (event) => {
          const previous = ctx.activating;
          if (committing && (ctx.fallback || ["custom-select", "cascader"].includes(ctx.kind))) ctx.activating = true;
          try {
            el.dispatchEvent(event);
          } finally {
            ctx.activating = previous;
          }
        };
        if (ViewPointerEvent) dispatch(new ViewPointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }));
        if (ViewMouseEvent) dispatch(new ViewMouseEvent("mousedown", { bubbles: true }));
        const afterPress = stop(ctx, true);
        if (afterPress || el.isConnected === false) return afterPress || "element_disconnected";
        if (submits() || navigates()) return "unsupported_control";
        if (disabled()) return "control_disabled";
        if (ViewPointerEvent) dispatch(new ViewPointerEvent("pointerup", { bubbles: true, pointerType: "mouse" }));
        if (ViewMouseEvent) dispatch(new ViewMouseEvent("mouseup", { bubbles: true }));
        const beforeActivation = stop(ctx, true);
        if (beforeActivation || el.isConnected === false) return beforeActivation || "element_disconnected";
        if (stillSelected && !stillSelected()) return "selection_not_committed";
        if (submits() || navigates()) return "unsupported_control";
        if (disabled()) return "control_disabled";
        const elementRadio = committing && ctx.kind === "cascader" && ctx.observed?.library === "element" && isElementCascaderStrictRadioInput2(el);
        const preventDefaultActivation = (event) => {
          if (!elementRadio || el.type !== "radio") event.preventDefault();
        };
        const cancelDefault = !presentBox && (el.tagName === "BUTTON" || ctx.fallback || ["custom-select", "cascader"].includes(ctx.kind));
        if (cancelDefault) el.addEventListener("click", preventDefaultActivation, { capture: !elementRadio });
        ctx.activating = true;
        try {
          if (committing) markWrite(ctx);
          if (typeof el.click === "function") el.click();
          else if (ViewMouseEvent) el.dispatchEvent(new ViewMouseEvent("click", { bubbles: true, cancelable: true }));
        } finally {
          if (cancelDefault) el.removeEventListener("click", preventDefaultActivation, !elementRadio);
          ctx.activating = false;
        }
        return "";
      }
      function waitUntil(ctx, root, read, ready, limit = timeoutMs) {
        return new Promise((resolve) => {
          const start = now();
          let timer, observer, finished = false;
          const done = (answer) => {
            if (finished) return;
            finished = true;
            clearTimeout(timer);
            observer?.disconnect();
            resolve(answer);
          };
          const check2 = () => {
            try {
              const reason = stop(ctx);
              if (reason) return done({ reason });
              const value = read();
              if (ready(value)) return done({ value });
              if (now() - start >= limit) return done({ reason: "verification_timeout" });
              clearTimeout(timer);
              timer = setTimeout(check2, 20);
            } catch {
              done({ reason: "operation_failed" });
            }
          };
          const Observer = root?.ownerDocument?.defaultView?.MutationObserver || (typeof MutationObserver === "function" ? MutationObserver : null);
          if (Observer && root) {
            observer = new Observer(check2);
            observer.observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
          }
          check2();
        });
      }
      function verify(ctx, accepted, inspect) {
        return settleVerify(ctx, { waitUntil, accepted, inspect, settleMs: settleMs(), timeoutMs, now, result });
      }
      const antdRadioWrapper2 = (node) => driverAntdRadioWrapper(node, antdEnv());
      const isAntdRadioWrapperChecked2 = (wrapper) => driverIsAntdRadioWrapperChecked(wrapper, antdEnv());
      const isAntdRadioWrapperDisabled2 = (wrapper) => driverIsAntdRadioWrapperDisabled(wrapper, antdEnv());
      const findAntdRadioFallbackTarget2 = (wrapper, chosen) => driverFindAntdRadioFallbackTarget(wrapper, chosen, antdEnv());
      function visibleModalDialogs(doc, target, extraPrefix = "") {
        if (!doc?.querySelectorAll) return /* @__PURE__ */ new Set();
        let selector = antd(doc, MODAL_DIALOG_SELECTOR);
        if (extraPrefix && extraPrefix !== "ant" && /^[A-Za-z][\w-]*$/.test(extraPrefix)) {
          selector += `, .${extraPrefix}-modal-wrap, .${extraPrefix}-modal, .${extraPrefix}-modal-confirm, .${extraPrefix}-drawer-open`;
        }
        const out = /* @__PURE__ */ new Set();
        for (const node of doc.querySelectorAll(selector)) {
          if ((!target || !node.contains(target)) && !node.closest?.("#resume-pro-sidebar-host") && visible(node)) out.add(node);
        }
        return out;
      }
      function hasNewModalDialog(doc, before, target, extraPrefix = "") {
        for (const node of visibleModalDialogs(doc, target, extraPrefix)) {
          if (!before.has(node)) return true;
        }
        return false;
      }
      function clickWithPreventedCheck(el, ctx, committing = false) {
        const clickEvents = [];
        const observeClick = (event) => {
          clickEvents.push(event);
        };
        const hostTarget = el.ownerDocument || el;
        hostTarget?.addEventListener?.("click", observeClick, true);
        if (hostTarget !== el && !hostTarget?.contains?.(el)) el.addEventListener?.("click", observeClick, true);
        try {
          const reason = click(el, ctx, committing);
          return { reason, defaultPrevented: clickEvents.some((event) => Boolean(event?.defaultPrevented)) };
        } finally {
          hostTarget?.removeEventListener?.("click", observeClick, true);
          if (hostTarget !== el && !hostTarget?.contains?.(el)) el.removeEventListener?.("click", observeClick, true);
        }
      }
      function verifyAntdRadio(ctx, accepted, radio, isFallback) {
        const configured = customAntdRadioWaitMs();
        const stable = settleMs(), budget = Math.max(timeoutMs, stable + 100);
        const remaining = isFallback ? Math.max(0, budget - (now() - radio.startedAt) - stable) : Math.max(stable, Math.floor((budget - stable) / 2));
        return settleWithCommitWindow(ctx, {
          waitUntil,
          accepted,
          anchor: radio.groupRoot,
          commitMs: configured ?? Math.min(ANTD_RADIO_WAIT_MS2, remaining),
          settleMs: stable,
          now,
          result
        });
      }
      const radioOptions = (nodes) => nodes.map((node) => ({ value: node.value, text: deps.radioLabel?.(node) || node.value, disabled: node.disabled }));
      function radioBinding(nodes, index) {
        const chosen = nodes[index], chosenWrapper = antdRadioWrapper2(chosen);
        if (!chosenWrapper) return null;
        const siblings = nodes.filter((node) => node !== chosen);
        const wrappers = siblings.map(antdRadioWrapper2);
        const accepted = () => chosen.isConnected && !siblings.some((node) => node.checked) && (chosen.checked === true || isAntdRadioWrapperChecked2(chosenWrapper) && !wrappers.some(isAntdRadioWrapperChecked2));
        const groupRoot = (ANTD_RADIO_GROUP_SELECTOR2 ? chosenWrapper.closest(antd(chosenWrapper, ANTD_RADIO_GROUP_SELECTOR2)) : null) || chosenWrapper.parentElement || chosen.parentElement || chosen;
        return { chosen, chosenWrapper, siblings, accepted, groupRoot };
      }
      function prepareRadioBinding(radio, nodes) {
        const list = radioOptions(nodes);
        if (list.length !== radio.list.length || list.some((item, i) => item.value !== radio.list[i].value || item.text !== radio.list[i].text)) return false;
        const fresh = radioBinding(nodes, radio.index);
        return fresh && !isAntdRadioWrapperDisabled2(fresh.chosenWrapper) && antdRadioPrefix2(fresh.chosenWrapper) === radio.prefix ? fresh : null;
      }
      function retryRadio(ctx, radio, verified) {
        const { chosen, chosenWrapper, siblings, siblingsBefore, doc, dialogsBefore, prefix } = radio;
        if (chosen.disabled || isAntdRadioWrapperDisabled2(chosenWrapper)) return verified;
        const unchanged = siblings.every((node, i) => Boolean(node.checked) === siblingsBefore[i].checked && isAntdRadioWrapperChecked2(antdRadioWrapper2(node)) === siblingsBefore[i].wrapperChecked);
        if (!unchanged || hasNewModalDialog(doc, dialogsBefore, chosen, prefix)) return verified;
        const target = findAntdRadioFallbackTarget2(chosenWrapper, chosen);
        if (!target) return verified;
        const fallback = clickWithPreventedCheck(target, ctx, true);
        if (fallback.reason) return result(false, fallback.reason, ctx);
        if (fallback.defaultPrevented) ctx.observed = { ...ctx.observed, defaultPrevented: true };
      }
      function shows(el, expected) {
        const current = String(el.value ?? "");
        return current === expected || Boolean(deps.sameTextValue?.(el, current, expected));
      }
      const RETRY_OVERLAY_SELECTOR = [
        '[role="listbox"]',
        '[role="menu"]',
        '[role="tree"]',
        '[role="dialog"]',
        '[role="alertdialog"]',
        '[class*="dropdown" i]',
        '[class*="popper" i]',
        '[class*="popover" i]',
        '[class*="popup" i]',
        '[class*="suggest" i]',
        '[class*="autocomplete" i]',
        '[class*="picker" i]',
        '[class*="calendar" i]',
        '[class*="laydate" i]',
        '[class*="modal" i]'
      ].join(", ");
      function visibleRetryOverlays(el) {
        const doc = el?.ownerDocument;
        if (!doc?.querySelectorAll) return /* @__PURE__ */ new Set();
        const out = /* @__PURE__ */ new Set();
        for (const node of doc.querySelectorAll(antd(doc, RETRY_OVERLAY_SELECTOR))) {
          if (!node.contains(el) && !node.closest?.("#resume-pro-sidebar-host") && !node.closest?.('[role="alert"], [aria-live]') && visible(node)) out.add(node);
        }
        return out;
      }
      function matchesRetriedDate(el, dateExpected, rawValue) {
        const shownNow = String(el.value ?? "");
        if (shownNow === dateExpected) return true;
        if (deps.sameDateText) return Boolean(deps.sameDateText(shownNow, rawValue));
        return shows(el, dateExpected);
      }
      async function waitWhileActive(ctx, ms) {
        if (ms <= 0) return stop(ctx);
        const start = now();
        while (true) {
          const reason = stop(ctx);
          if (reason) return reason;
          const left = ms - (now() - start);
          if (left <= 0) return "";
          await delay(Math.min(20, left));
        }
      }
      async function retryDateCommit(ctx, dateText, rawValue) {
        let stopped = stop(ctx, true);
        if (stopped) return { stopped };
        if (ctx.el.readOnly || ctx.el.disabled) return { ok: false, overlayOpened: false, locked: true };
        const overlaysBefore = visibleRetryOverlays(ctx.el);
        const hasFreshOverlay = () => {
          for (const node of visibleRetryOverlays(ctx.el)) {
            if (!overlaysBefore.has(node)) return true;
          }
          return false;
        };
        focus(ctx.el);
        await delay(0);
        stopped = stop(ctx, true);
        if (stopped) return { stopped };
        if (ctx.el.readOnly || ctx.el.disabled) {
          blur(ctx.el);
          stopped = stop(ctx);
          return stopped ? { stopped } : { ok: false, overlayOpened: false, locked: true };
        }
        write(ctx.el, dateText, ctx);
        if (deps.dispatchTextInput) deps.dispatchTextInput(ctx.el, dateText);
        else ctx.el.dispatchEvent(new (ctx.el.ownerDocument?.defaultView?.Event || Event)("input", { bubbles: true }));
        stopped = await waitWhileActive(ctx, Math.max(0, Number(dateDebounceMs()) || 0));
        if (stopped) return { stopped };
        ctx.options.beforeDismiss?.();
        let overlayOpened = Boolean(ctx.options.sawOverlay?.()) || hasFreshOverlay();
        const locked = Boolean(ctx.el.readOnly || ctx.el.disabled);
        if (!overlayOpened && !locked) {
          stopped = stop(ctx);
          if (stopped) return { stopped };
          ctx.el.dispatchEvent(new (ctx.el.ownerDocument?.defaultView?.Event || Event)("change", { bubbles: true }));
          stopped = stop(ctx);
          if (stopped) return { stopped };
          ctx.options.beforeDismiss?.();
          overlayOpened = Boolean(ctx.options.sawOverlay?.()) || hasFreshOverlay();
        }
        blur(ctx.el);
        stopped = stop(ctx);
        if (stopped) return { stopped };
        if (overlayOpened || locked) {
          await deps.waitTextCommit();
          stopped = stop(ctx);
          return stopped ? { stopped } : { ok: false, overlayOpened, locked };
        }
        const dateExpected = deps.normalizeText(ctx.el, dateText);
        const committed = matchesRetriedDate(ctx.el, dateExpected, rawValue);
        await deps.waitTextCommit();
        stopped = stop(ctx);
        if (stopped) return { stopped };
        const overlayAfter = Boolean(ctx.options.sawOverlay?.()) || hasFreshOverlay();
        const lockedAfter = Boolean(ctx.el.readOnly || ctx.el.disabled);
        if (overlayAfter) {
          return { ok: false, matched: false, overlayOpened: true, locked: lockedAfter };
        }
        const shownNow = String(ctx.el.value ?? "");
        if (!matchesRetriedDate(ctx.el, dateExpected, rawValue)) {
          return {
            ok: false,
            matched: false,
            overlayOpened: false,
            locked: lockedAfter,
            verdict: { ok: false, reason: committed ? "value_reverted" : "value_not_committed" },
            expected: dateExpected,
            committed
          };
        }
        const verdict = deps.inspectText(ctx.el, shownNow, committed);
        return { ok: verdict.ok, matched: true, overlayOpened: false, locked: lockedAfter, verdict, expected: dateExpected, committed };
      }
      const rejected = (reason) => ["value_not_committed", "value_reverted"].includes(reason);
      function leftover(el, previous) {
        const now2 = String(el.value ?? "");
        return !now2.trim() ? "empty" : now2 === previous ? "previous" : "other";
      }
      function droppedNonDigits(left, typed) {
        if (left === typed || !/^[\d.-]*$/.test(left) || !left && /\d/.test(typed)) return false;
        let index = 0;
        for (const char of typed) if (char === left[index]) index += 1;
        return index === left.length;
      }
      async function text(ctx, value, shown = false) {
        if (!deps.runTextLifecycle) return result(false, "unsupported_control", ctx);
        const previous = String(ctx.el.value ?? "");
        const prepared = shown || !ctx.options.prepare || !deps.prepareText ? { value } : deps.prepareText(ctx.el, value);
        if (prepared.reason) return result(false, prepared.reason, ctx);
        if (prepared.dayDefaulted) ctx.observed = { ...ctx.observed, dayDefaulted: true };
        let typed = String(prepared.value ?? "");
        let expected = deps.normalizeText(ctx.el, typed);
        const guard = () => !stop(ctx, true);
        const didWrite = () => markWrite(ctx);
        const readonly = !shown && ctx.el.readOnly === true;
        const layersBefore = readonly ? scope2.ResumeProCustomControls?.openLayers?.(ctx.el.ownerDocument, visible) || null : null;
        const dialogCandidate = !shown && ctx.kind === "text" && expected.trim() && scope2.ResumeProCustomControls?.dialogTrigger?.(ctx.el);
        if (dialogCandidate && scope2.ResumeProCustomControls.dialogValueMatches(previous, expected)) {
          shown = true;
          expected = previous;
        }
        if (!shown && !await deps.runTextLifecycle(ctx.el, typed, false, guard, didWrite, {
          beforeBlur: ctx.options.beforeDismiss
        })) return result(false, stop(ctx) || "value_changed", ctx);
        ctx.acceptedOnce = shows(ctx.el, expected);
        await deps.waitTextCommit();
        let stopped = stop(ctx);
        if (stopped) return result(false, stopped, ctx);
        let verdict = deps.inspectText(ctx.el, expected, ctx.acceptedOnce);
        if (!verdict.ok && ["validation_not_cleared", "framework_state_unsynced"].includes(verdict.reason)) {
          stopped = stop(ctx);
          if (stopped) return result(false, stopped, ctx);
          await deps.replayFocusBlur(ctx.el);
          await deps.waitTextCommit();
          stopped = stop(ctx);
          if (stopped) return result(false, stopped, ctx);
          verdict = deps.inspectText(ctx.el, expected, String(ctx.el.value ?? "") === expected);
        }
        const plainInput = ctx.kind === "text" && isInput(ctx.el) && ["text", "search"].includes(ctx.el.type) && !readonly;
        const sequential = Boolean(deps.prefersSequential?.(ctx.el));
        let current = String(ctx.el.value ?? "");
        let afterRollback = verdict.reason === "value_reverted" && ctx.options.sawOverlay?.() && (current === previous || !current.trim());
        let refusedText = verdict.reason === "value_not_committed" && current === previous && !sequential;
        let dateRetried = false;
        let dateRetryBlocked = false;
        let failedDateRetry = null;
        const dateRejected = !verdict.ok && (verdict.reason === "value_not_committed" || verdict.reason === "value_reverted" && (!current.trim() || current === previous));
        const dateCandidate = !shown && ctx.options.prepare && plainInput && !sequential && dateRejected && !ctx.el.readOnly && !ctx.el.disabled ? deps.retryDateText?.(ctx.el, value) : null;
        if (dateCandidate?.value) ctx.options.beforeDismiss?.();
        const dateRetry = dateCandidate?.value && !ctx.options.sawOverlay?.() ? dateCandidate : null;
        if (dateRetry?.value) {
          const saved = { verdict, current, afterRollback, refusedText };
          const retried = await retryDateCommit(ctx, dateRetry.value, value);
          if (retried.stopped) return result(false, retried.stopped, ctx);
          const keepRetried = retried.ok || retried.matched && ["validation_not_cleared", "framework_state_unsynced"].includes(retried.verdict?.reason);
          if (keepRetried) {
            dateRetried = true;
            typed = dateRetry.value;
            expected = retried.expected;
            ctx.acceptedOnce = retried.committed;
            verdict = retried.verdict;
            current = String(ctx.el.value ?? "");
            afterRollback = false;
            refusedText = false;
            let defaultedDay;
            if (current === retried.expected) {
              defaultedDay = Boolean(dateRetry.dayDefaulted);
            } else if (deps.parseDateText) {
              const sourceDate = deps.parseDateText(value);
              const shownDate2 = deps.parseDateText(current);
              defaultedDay = Boolean(sourceDate && !sourceDate.d && shownDate2?.d);
            } else {
              defaultedDay = Boolean(dateRetry.dayDefaulted && dateParts(current)?.d);
            }
            if (defaultedDay) {
              ctx.observed = { ...ctx.observed, dayDefaulted: true };
            } else if (ctx.observed?.dayDefaulted) {
              const { dayDefaulted: _drop, ...rest } = ctx.observed;
              ctx.observed = rest;
            }
          } else {
            verdict = saved.verdict;
            current = saved.current;
            afterRollback = saved.afterRollback;
            refusedText = saved.refusedText;
            dateRetryBlocked = Boolean(retried.overlayOpened || retried.locked || ctx.el.readOnly || ctx.el.disabled);
            failedDateRetry = {
              typed: dateRetry.value,
              normalized: deps.normalizeText(ctx.el, dateRetry.value),
              savedCurrent: saved.current
            };
          }
        }
        if (!shown && dialogCandidate && rejected(verdict.reason) && !sequential && !dateCandidate && current === previous && !ctx.options.sawOverlay?.() && !ctx.el.readOnly && !ctx.el.disabled) {
          const picked = await scope2.ResumeProCustomControls.pickDialog(ctx, typed, host2);
          stopped = stop(ctx);
          if (stopped || picked?.reason) return result(false, stopped || picked.reason, ctx);
          if (picked) {
            expected = picked.text;
            await deps.waitTextCommit();
            stopped = stop(ctx);
            if (stopped) return result(false, stopped, ctx);
            verdict = deps.inspectText(ctx.el, expected, true);
            afterRollback = refusedText = false;
          }
        }
        if (!shown && plainInput && (afterRollback || refusedText) && scope2.ResumeProCustomControls?.suggest) {
          const picked = await scope2.ResumeProCustomControls.suggest(ctx, typed, host2, { afterRollback });
          stopped = stop(ctx);
          if (stopped) return result(false, stopped, ctx);
          if (picked.accepted || picked.typed) {
            failedDateRetry = null;
            const current2 = String(ctx.el.value ?? "");
            if (helpers?.normalizeText?.(current2) === helpers?.normalizeText?.(expected)) expected = current2;
            const committed = Boolean(picked.accepted || afterRollback) && shows(ctx.el, expected);
            blur(ctx.el);
            await deps.waitTextCommit();
            stopped = stop(ctx);
            if (stopped) return result(false, stopped, ctx);
            ctx.acceptedOnce = committed;
            verdict = deps.inspectText(ctx.el, expected, committed);
          } else if (picked.reason) verdict = { ok: false, reason: picked.reason };
        }
        let left = String(ctx.el.value ?? "");
        if (failedDateRetry && (left === failedDateRetry.typed || left === failedDateRetry.normalized || deps.normalizeText(ctx.el, left) === failedDateRetry.normalized)) {
          left = failedDateRetry.savedCurrent;
        }
        let after = rejected(verdict.reason) ? !left.trim() ? "empty" : left === previous ? "previous" : "other" : "";
        const deferChange = ctx.options.prepare && plainInput && verdict.reason === "value_reverted" && !left && !previous && !dateRetryBlocked && !ctx.el.readOnly && !ctx.el.disabled && !stop(ctx) && !ctx.options.sawOverlay?.();
        if (!verdict.ok && !shown && rejected(verdict.reason) && (sequential || deferChange)) {
          if (!await deps.runTextLifecycle(ctx.el, typed, sequential, guard, didWrite, {
            beforeBlur: ctx.options.beforeDismiss,
            deferChange
          })) {
            return result(false, stop(ctx) || "value_changed", ctx);
          }
          const committed = shows(ctx.el, expected);
          await deps.waitTextCommit();
          stopped = stop(ctx);
          if (stopped) return result(false, stopped, ctx);
          verdict = deps.inspectText(ctx.el, expected, committed);
          after = rejected(verdict.reason) ? leftover(ctx.el, previous) : "";
          left = String(ctx.el.value ?? "");
          if (!verdict.ok && ["value_not_committed", "value_reverted"].includes(verdict.reason) && !shows(ctx.el, expected) && guard()) {
            write(ctx.el, previous);
            deps.dispatchTextInput(ctx.el, previous);
            ctx.el.dispatchEvent(new Event("change", { bubbles: true }));
          }
        }
        const refused = rejected(verdict.reason) && String(ctx.el.value ?? "") === previous;
        const mobile = !shown && ctx.options.prepare && (verdict.reason === "validation_not_cleared" || refused) ? deps.retryMobile?.(ctx.el, typed, refused) : "";
        const retryNumeric = rejected(verdict.reason) && "numeric" in prepared && (prepared.numeric !== null || droppedNonDigits(left, typed));
        if (!verdict.ok && !shown && ctx.options.prepare && plainInput && prepared.gpaRetry) ctx.options.beforeDismiss?.();
        const retryGpa = !shown && ctx.options.prepare && plainInput && !ctx.el.readOnly && !ctx.el.disabled && Boolean(prepared.gpaRetry) && (rejected(verdict.reason) && (after === "other" || !ctx.options.sawOverlay?.()) || verdict.reason === "validation_not_cleared" && !ctx.options.sawOverlay?.());
        const retryValue = mobile || (retryNumeric ? prepared.numeric : retryGpa ? prepared.gpaRetry : void 0);
        if (!verdict.ok && (mobile || retryNumeric || retryGpa) && guard()) {
          if (retryValue === null) {
            if (String(ctx.el.value ?? "") !== previous) {
              write(ctx.el, previous);
              deps.dispatchTextInput(ctx.el, previous);
              ctx.el.dispatchEvent(new Event("change", { bubbles: true }));
            }
            return result(false, "format_mismatch", ctx);
          }
          typed = retryValue;
          expected = deps.normalizeText(ctx.el, typed);
          if (!await deps.runTextLifecycle(ctx.el, typed, false, guard, didWrite)) return result(false, stop(ctx) || "value_changed", ctx);
          const committed = shows(ctx.el, expected);
          await deps.waitTextCommit();
          stopped = stop(ctx);
          if (stopped) return result(false, stopped, ctx);
          verdict = deps.inspectText(ctx.el, expected, committed);
          after = rejected(verdict.reason) ? leftover(ctx.el, previous) : "";
          if (!verdict.ok && rejected(verdict.reason) && !shows(ctx.el, expected) && String(ctx.el.value ?? "") !== previous && guard()) {
            write(ctx.el, previous);
            deps.dispatchTextInput(ctx.el, previous);
            ctx.el.dispatchEvent(new Event("change", { bubbles: true }));
          }
        }
        if (readonly && !verdict.ok && rejected(verdict.reason)) {
          if (layersBefore) {
            ctx.options.beforeDismiss?.();
            await scope2.ResumeProCustomControls.dismissOpened?.(ctx, layersBefore, host2);
          }
          return result(false, "readonly_picker", ctx, after ? { after } : {});
        }
        if (verdict.ok || verdict.reason === "validation_not_cleared") checks.set(ctx.el, {
          ctx,
          previous,
          accepted: () => dateRetried ? matchesRetriedDate(ctx.el, expected, value) : shows(ctx.el, expected),
          inspect: () => {
            if (!dateRetried) return deps.inspectText(ctx.el, expected, true);
            const shownNow = String(ctx.el.value ?? "");
            if (!matchesRetriedDate(ctx.el, expected, value)) return { ok: false, reason: "value_reverted" };
            return deps.inspectText(ctx.el, shownNow, true);
          }
        });
        return result(verdict.ok, verdict.reason, ctx, after ? { after } : {});
      }
      function pressTab(el) {
        const ViewKeyboardEvent = el.ownerDocument?.defaultView?.KeyboardEvent || (typeof KeyboardEvent === "function" ? KeyboardEvent : null);
        if (!ViewKeyboardEvent) return;
        el.dispatchEvent(new ViewKeyboardEvent("keydown", { key: "Tab", code: "Tab", keyCode: 9, which: 9, bubbles: true, cancelable: true }));
      }
      async function freeText(ctx, value, shown) {
        const typed = await text(ctx, value, shown);
        if (!typed.ok || !ctx.el?.isConnected || stop(ctx)) return typed;
        pressTab(ctx.el);
        const saved = checks.get(ctx.el);
        if (!saved) return typed;
        const again = await verify(ctx, saved.accepted, saved.inspect);
        if (!again.ok && again.reason !== "validation_not_cleared") checks.delete(ctx.el);
        return again;
      }
      async function operate(target, desiredValue, options = {}) {
        if (target?.recipeOp && !options.skipRecipeOp && scope2.ResumeProControlFallback) {
          const el2 = target?.kind === "element" ? target.element : target;
          const preValue = isInput(el2) || isA(el2, "HTMLTextAreaElement") ? String(el2.value ?? "") : null;
          const preText = preValue === null && el2 && typeof el2.textContent === "string" ? String(el2.textContent) : null;
          let replayWrote = false;
          const replayed = await operateFallback(target, desiredValue, {
            ...options,
            recipeOp: target.recipeOp,
            onWrite: () => {
              replayWrote = true;
            }
          });
          if (replayed.ok || ["cancelled", "value_changed", "validation_not_cleared"].includes(replayed.reason)) {
            if (replayWrote) options.onWrite?.();
            return replayed;
          }
          const connected = Boolean(el2 && el2.isConnected !== false);
          const restored = connected && (preValue !== null ? String(el2.value ?? "") === preValue : preText !== null ? String(el2.textContent ?? "") === preText : true);
          if (!restored || replayed.observed?.unrecoveredWrite || replayed.observed?.partialCommit) {
            if (replayWrote) options.onWrite?.();
            return { ...replayed, observed: { ...replayed.observed, replayUnrecovered: true } };
          }
          return operate(target, desiredValue, { ...options, skipRecipeOp: true });
        }
        const el = target?.kind === "element" ? target.element : target;
        const nodes = target?.kind === "radio" ? target.elements || [] : el ? [el] : [];
        const ctx = { el: nodes[0], nodes, entry: target, options, hints: cleanHints(options.hints), kind: kindOf(target, el), wrote: false, userEdited: false };
        scope2.ResumeProAntdPrefix?.prefixes(ctx.el, { fresh: true });
        ctx.customRadio = ctx.kind === "radio" && nodes.length > 0 && nodes.every((node) => !isInput(node));
        if (ctx.customRadio && !scope2.ResumeProCustomControls) return result(false, "unsupported_control", ctx);
        ctx.startedEditable = isInput(ctx.el) && !ctx.el.readOnly;
        const custom = ["custom-select", "cascader"].includes(ctx.kind);
        if (!KINDS.has(ctx.kind) || custom && !scope2.ResumeProCustomControls) return result(false, "unsupported_control", ctx);
        if (custom) ctx.nodes = Array.from(new Set([...nodes, scope2.ResumeProCustomControls.describe(ctx.entry).root].filter(Boolean)));
        if (ctx.el && typeof ctx.el === "object") checks.delete(ctx.el);
        const refused = stop(ctx, true);
        if (refused) return result(false, refused, ctx);
        const track = (event) => {
          if (!event.isTrusted || ctx.activating) return;
          if (custom && event.currentTarget === ctx.el.ownerDocument && !ctx.entry.root?.contains(event.target) && !ctx.el.contains(event.target) && !ctx.popup?.contains(event.target)) return;
          ctx.userEdited = true;
        };
        const watched = [];
        function watch(nodes2) {
          for (const node of nodes2) {
            if (!node || watched.includes(node)) continue;
            watched.push(node);
            for (const type2 of ["input", "change", "keydown", "pointerdown"]) node.addEventListener?.(type2, track, true);
          }
        }
        watch(custom ? [...nodes, ctx.entry.root, ctx.el.ownerDocument] : nodes);
        try {
          const scrollControl = ctx.entry?.pickerType === "boss" || custom;
          if (scrollControl) {
            const anchor = (custom ? scope2.ResumeProCustomControls.describe(ctx.entry)?.root : null) || ctx.el;
            const elRect = ctx.el.getBoundingClientRect?.();
            const anchorRect = anchor && anchor !== ctx.el ? anchor.getBoundingClientRect?.() : null;
            const hasBox = (r) => Boolean(r && r.width > 2 && r.height > 2);
            const hasAnyRect = (r) => Boolean(r && (r.width > 0 || r.height > 0 || r.top !== 0 || r.bottom !== 0 || r.left !== 0 || r.right !== 0));
            const preferAnchor = !hasBox(elRect) && hasBox(anchorRect);
            const rect = preferAnchor ? anchorRect : hasAnyRect(elRect) ? elRect : anchorRect;
            const view = ctx.el.ownerDocument?.defaultView;
            if (rect && view && (rect.top < 0 || rect.bottom > view.innerHeight || rect.left < 0 || rect.right > view.innerWidth)) {
              const offscreen = (r) => Boolean(r && (r.top < 0 || r.bottom > view.innerHeight || r.left < 0 || r.right > view.innerWidth));
              const scrollTarget = preferAnchor ? typeof anchor.scrollIntoView === "function" ? anchor : ctx.el : offscreen(elRect) && typeof ctx.el.scrollIntoView === "function" ? ctx.el : typeof anchor?.scrollIntoView === "function" ? anchor : ctx.el;
              scrollTarget?.scrollIntoView?.({ block: "center", inline: "nearest", behavior: "instant" });
              await delay(0);
            }
          }
          if (["text", "textarea"].includes(ctx.kind) && !["range", "color"].includes(ctx.el.type)) return await text(ctx, desiredValue);
          const direct = ["week", "range", "color"].includes(ctx.el.type);
          if (ctx.kind === "date" && ctx.entry.pickerType === "antd" && ANTD_PICKER_DROPDOWN2 && ctx.el.ownerDocument) {
            const doc = ctx.el.ownerDocument;
            ctx.popupsBefore = new Set(Array.from(doc.querySelectorAll(antd(doc, ANTD_PICKER_DROPDOWN2))).filter(visible));
            ctx.alreadyOpen = doc.activeElement === ctx.el && ctx.popupsBefore.size === 1;
          }
          if (custom || ctx.kind === "date" && (ctx.el?.readOnly || ["iview", "fusion"].includes(ctx.entry.pickerType))) ctx.popupsBeforeFocus = scope2.ResumeProCustomControls?.visiblePopups?.(ctx.entry, visible) || null;
          if (!direct && !(ctx.kind === "date" && (editablePicker(ctx) || rangeBoxes(ctx) || ["boss", "period", "fusion"].includes(ctx.entry.pickerType)))) focus(ctx.el);
          await delay(0);
          const afterFocus = stop(ctx, true);
          if (afterFocus) return result(false, afterFocus, ctx);
          let accepted, typedDate = false, picker, antdRadio = null;
          if (custom) {
            const outcome = await scope2.ResumeProCustomControls.run(ctx, desiredValue, host2);
            const linked = outcome.reason === "no_option_match" && ctx.observed?.popupRole === "calendar" && isPresentTarget(ctx, desiredValue) ? activatePresentCheckbox(ctx, watched, track) : null;
            if (linked?.reason) return result(false, linked.reason, ctx);
            if (linked?.accepted) {
              accepted = linked.accepted;
            } else {
              if (outcome.reason && scope2.ResumeProCustomControls.acceptsFreeText(ctx) && !stop(ctx)) {
                const shown = outcome.reason === "selection_not_committed" && Boolean(deps.normalizeText) && String(ctx.el.value ?? "") === deps.normalizeText(ctx.el, desiredValue);
                if (shown || ["no_option_match", "options_not_rendered", "options_timeout"].includes(outcome.reason)) return await freeText(ctx, desiredValue, shown);
              }
              if (outcome.reason) return result(false, outcome.reason, ctx);
              accepted = outcome.accepted;
              typedDate = Boolean(outcome.typedDate);
              if (outcome.closeSuggestions) pressTab(ctx.el);
              if (outcome.dayDefaulted) ctx.observed = { ...ctx.observed, dayDefaulted: true };
            }
          } else if (ctx.kind === "radio" && ctx.customRadio) {
            const custom2 = scope2.ResumeProCustomControls;
            const text2 = (node) => String(node.textContent || "").replace(/\s+/g, " ").trim();
            const disabled = (node) => node.getAttribute("aria-disabled") === "true" || /(?:^|[-_])disabled$/i.test(String(node.className || "")) || Boolean(node.querySelector('[aria-disabled="true"]'));
            const list = nodes.map((node) => ({ value: text2(node), text: text2(node), disabled: disabled(node) }));
            const index = choiceIndex(ctx, list, desiredValue);
            const chosen = nodes[index];
            if (!chosen) return result(false, "no_option_match", ctx);
            if (!custom2.isChecked(chosen)) {
              const reason = click(custom2.optionTarget(chosen), ctx, true);
              if (reason) return result(false, reason, ctx);
            }
            accepted = () => chosen.isConnected && custom2.isChecked(chosen) && nodes.every((node) => node === chosen || !custom2.isChecked(node));
          } else if (ctx.kind === "radio") {
            const list = radioOptions(nodes);
            const index = choiceIndex(ctx, list, desiredValue);
            const chosen = nodes[index];
            if (!chosen) return result(false, "no_option_match", ctx);
            const binding = radioBinding(nodes, index);
            if (binding) {
              accepted = () => binding.accepted();
              if (!accepted()) {
                const siblingsBefore = binding.siblings.map((node) => ({
                  checked: Boolean(node.checked),
                  wrapperChecked: isAntdRadioWrapperChecked2(antdRadioWrapper2(node))
                }));
                const doc = chosen.ownerDocument, prefix = antdRadioPrefix2(binding.chosenWrapper);
                const dialogsBefore = visibleModalDialogs(doc, chosen, prefix);
                const first = clickWithPreventedCheck(chosen, ctx, true);
                if (first.reason) return result(false, first.reason, ctx);
                if (first.defaultPrevented) ctx.observed = { ...ctx.observed, defaultPrevented: true };
                antdRadio = Object.assign(binding, { list, index, siblingsBefore, doc, dialogsBefore, prefix, startedAt: now() });
              }
            } else {
              const reason = click(chosen, ctx, true);
              if (reason) return result(false, reason, ctx);
              accepted = () => chosen.checked === true;
            }
          } else if (ctx.kind === "checkbox") {
            const value = String(desiredValue).trim().toLowerCase();
            if (!["true", "false", "1", "0", "是", "否"].includes(value)) return result(false, "no_option_match", ctx);
            const checked = ["true", "1", "是"].includes(value);
            if (Boolean(ctx.el.checked) !== checked) {
              const reason = click(ctx.el, ctx, true);
              if (reason) return result(false, reason, ctx);
            }
            accepted = () => Boolean(ctx.el.checked) === checked;
          } else if (ctx.kind === "native-select" && ctx.el.multiple) {
            const options2 = Array.from(ctx.el.options).map((option) => ({ value: option.value, text: option.text, disabled: option.disabled }));
            const parts = helpers?.splitMultipleValues?.(desiredValue, options2) ?? [String(desiredValue ?? "").trim()].filter(Boolean);
            const indexes = parts.map((part) => helpers?.findSelectOptionIndex?.(options2, part, isEnglishLevel(ctx)) ?? -1);
            if (!parts.length || indexes.some((index) => index < 0)) return result(false, "no_option_match", ctx);
            const wanted = new Set(indexes);
            markWrite(ctx);
            Array.from(ctx.el.options).forEach((option, index) => {
              option.selected = wanted.has(index);
            });
            input(ctx.el);
            const texts = Array.from(wanted, (index) => ctx.el.options[index].text);
            accepted = () => Array.from(ctx.el.options).every((option, index) => option.selected === wanted.has(index)) && Array.from(wanted).every((index, at) => ctx.el.options[index]?.text === texts[at]);
          } else if (ctx.kind === "native-select") {
            const list = Array.from(ctx.el.options).map((option) => ({ value: option.value, text: option.text, disabled: option.disabled }));
            const index = choiceIndex(ctx, list, desiredValue);
            if (index < 0) return result(false, "no_option_match", ctx);
            const chosenValue = ctx.el.options[index].value;
            const chosenText = ctx.el.options[index].text;
            write(ctx.el, chosenValue, ctx);
            ctx.el.selectedIndex = index;
            input(ctx.el);
            accepted = () => ctx.el.selectedIndex === index && ctx.el.options[index]?.value === chosenValue && ctx.el.options[index]?.text === chosenText;
          } else if (ctx.kind === "date") {
            const date = await operateDate(ctx, desiredValue);
            if (date.typeText) return await text(ctx, desiredValue);
            const linked = date.reason === "no_option_match" && isPresentTarget(ctx, desiredValue) ? activatePresentCheckbox(ctx, watched, track) : null;
            if (linked?.reason) return result(false, linked.reason, ctx);
            if (linked?.accepted) {
              accepted = linked.accepted;
            } else {
              if (date.reason) return result(false, date.reason, ctx, date.observed);
              typedDate = Boolean(date.typedDate);
              picker = date.picker;
              if (date.dayDefaulted) ctx.observed = { ...ctx.observed, dayDefaulted: true };
              accepted = date.accepted || (() => {
                const display = String(ctx.el.value ?? "");
                const canonical = date.mode === "year" ? display.match(/^\s*(\d{4})(?:年)?\s*$/)?.[1] : date.mode ? helpers?.normalizeDateValue?.(display, date.mode) : display;
                return canonical === date.expected;
              });
            }
          } else if (ctx.kind === "contenteditable") {
            const expected = String(desiredValue ?? "");
            markWrite(ctx);
            ctx.el.textContent = expected;
            ctx.el.dispatchEvent(new Event("input", { bubbles: true }));
            accepted = () => ctx.el.textContent === expected;
          } else {
            const expected = String(desiredValue ?? "");
            write(ctx.el, expected, ctx);
            input(ctx.el);
            accepted = () => ctx.el.value === expected;
          }
          const inspect = ctx.presentCheckbox && deps.inspectText ? () => {
            const hostEl = ctx.el?.isConnected && !ctx.el.disabled ? ctx.el : ctx.presentCheckbox;
            return deps.inspectText(hostEl, String(hostEl.value ?? ""), true);
          } : ["date", "custom-select", "cascader"].includes(ctx.kind) && !direct && deps.inspectText ? () => deps.inspectText(ctx.el, String(ctx.el.value ?? ""), true) : null;
          const retryable = ({ reason }) => rejected(reason) || reason === "element_disconnected";
          const alternate = (answer) => picker?.alternate && editablePicker(ctx) && retryable(answer);
          const retries = antdRadio ? [
            { when: retryable, run: (ctx2, verified) => retryRadio(ctx2, antdRadio, verified) }
          ] : [
            // #717 先换一次年月 / 年月日，仍不收就点日历格子。
            { when: alternate, run: async (ctx2) => {
              const reason = await typePickerDate(ctx2, picker.alternate);
              if (reason) return result(false, reason, ctx2);
            } },
            // #366 日历自带输入框回车后失焦又把值改回，改按逐级点选年、月、日。
            {
              when: (answer) => !ctx.noCalendarTyping && scope2.ResumeProCustomControls?.run && (alternate(answer) || typedDate && ctx.observed?.popupRole === "calendar" && ["value_reverted", "element_disconnected"].includes(answer.reason)),
              run: async (ctx2, verified) => {
                ctx2.noCalendarTyping = true;
                ctx2.popupsBeforeFocus = scope2.ResumeProCustomControls.visiblePopups?.(ctx2.entry, visible) || null;
                focus(ctx2.el);
                await delay(0);
                const stopped = stop(ctx2, true);
                if (stopped) return result(false, stopped, ctx2);
                if (picker && !editablePicker(ctx2)) return verified;
                const retry = await scope2.ResumeProCustomControls.run(ctx2, picker?.raw ?? desiredValue, host2);
                const afterRetry = stop(ctx2, true);
                if (afterRetry) return result(false, afterRetry, ctx2);
                if (retry.reason) return verified;
                if (!picker) {
                  accepted = retry.accepted;
                  if (retry.dayDefaulted) ctx2.observed = { ...ctx2.observed, dayDefaulted: true };
                }
              }
            }
          ];
          return await runSettleVerifyPipeline(ctx, {
            direct,
            result,
            stop,
            retries,
            inspect,
            accepted: () => accepted(),
            beforeBlur() {
              if (!picker || ctx.noCalendarTyping || !editablePicker(ctx)) return;
              const reason = stop(ctx, true);
              if (reason) return reason;
              pressTab(ctx.el);
            },
            blur,
            blurTargets: () => ctx.presentCheckbox ? [ctx.el?.disabled ? null : ctx.el, ctx.presentCheckbox] : [ctx.el, antdRadio?.chosen],
            settle: (ctx2, fallback) => antdRadio ? verifyAntdRadio(ctx2, accepted, antdRadio, fallback) : verify(ctx2, accepted, inspect),
            rebindEntry: (ctx2) => (options.rebind ?? deps.rebindFieldEntry)?.(ctx2.entry),
            selectElement: antdRadio ? (entry) => entry.elements[antdRadio.index] : null,
            // 重画出的日期框里已有不同内容，不能当成上一次拒收后留下的空框。
            hasUserEdited: (current) => (options.hasUserEdited ?? deps.hasUserEdited)?.(current) || picker && current.el !== ctx.el && String(current.el.value ?? "").trim() && !accepted(current.el),
            validateEntry(element, entry) {
              if (kindOf(entry, element) !== ctx.kind || entry.kind !== ctx.entry.kind) return false;
              if (antdRadio) return prepareRadioBinding(antdRadio, entry.elements);
              if (entry.binding?.element && entry.binding.element !== element) return false;
              return entry.pickerType === ctx.entry.pickerType && element.type === ctx.el.type && (!picker || isInput(element) && entry.pickerInputType === ctx.entry.pickerInputType && editablePicker({ ...ctx, el: element, entry }));
            },
            onRebound(element, entry, prepared) {
              if (antdRadio) Object.assign(antdRadio, prepared);
              if (typedDate && !picker) accepted = () => false;
              if (custom) ctx.nodes = [.../* @__PURE__ */ new Set([...ctx.nodes, scope2.ResumeProCustomControls.describe(entry).root])];
              watch(ctx.nodes);
            },
            publishRebound(element, entry) {
              checks.delete(element);
              deps.onRebound?.(target, entry);
            },
            observations: () => ({
              ...picker?.monthOnly && dateParts(ctx.el.value)?.d ? { dayDefaulted: true } : {},
              ...ctx.presentCheckbox ? { presentCheckbox: true } : {}
            }),
            registerCheck: (_, snapshot) => checks.set(ctx.el, snapshot)
          });
        } catch {
          return result(false, stop(ctx) || "operation_failed", ctx);
        } finally {
          for (const node of watched) for (const type2 of ["input", "change", "keydown", "pointerdown"]) node.removeEventListener?.(type2, track, true);
        }
      }
      const dateHint2 = (ctx) => [ctx.entry?.binding?.label, ctx.el?.getAttribute?.("placeholder"), ctx.el?.getAttribute?.("aria-label")].filter(Boolean).join(" ");
      const presentHint = (ctx) => {
        const base = dateHint2(ctx);
        if (helpers?.spanSide?.(base)) return base;
        const part = ctx.entry?.binding?.rangePart || ctx.entry?.rangePart || "";
        return part ? `${base} ${part}`.trim() : base;
      };
      const isEndDateTarget = (ctx) => {
        const rangePart = ctx.entry?.binding?.rangePart || ctx.entry?.rangePart || "";
        if (rangePart === "开始") return false;
        if (rangePart === "结束") return true;
        const field = {
          label: ctx.entry?.binding?.label || "",
          placeholder: ctx.el?.getAttribute?.("placeholder") || "",
          ariaLabel: ctx.el?.getAttribute?.("aria-label") || "",
          name: ctx.el?.getAttribute?.("name") || "",
          idAttr: ctx.el?.getAttribute?.("id") || ""
        };
        if (helpers?.askedSpanSide) return helpers.askedSpanSide(field) === "end";
        return helpers?.spanSide?.(dateHint2(ctx)) === "end";
      };
      const isPresentTarget = (ctx, raw) => {
        const value = helpers?.rangeDateValue?.(raw, presentHint(ctx)) ?? raw;
        return Boolean(helpers?.isPresentDate?.(value));
      };
      function checkboxVisible(el) {
        if (visible(el)) return true;
        if (!el || el.hidden || el.isConnected === false) return false;
        const css = el.ownerDocument?.defaultView?.getComputedStyle?.(el);
        if (css && (css.display === "none" || css.visibility === "hidden")) return false;
        const label = el.closest?.("label");
        return Boolean(label && visible(label) && !Array.from(label.querySelectorAll?.("input, select, textarea") || []).some((other) => other !== el));
      }
      function isDisabledCheckbox(el) {
        return Boolean(el.disabled || el.matches?.(":disabled") || el.closest?.('[aria-disabled="true"]'));
      }
      function isRelevantControl(el) {
        if (!el || el.isConnected === false) return false;
        if (isInput(el)) {
          const type2 = String(el.type || "text").toLowerCase();
          if (PRESENT_NON_CONTROL_TYPES.has(type2)) return false;
          if (type2 === "checkbox") return checkboxVisible(el);
        }
        return visible(el);
      }
      function isPresentCheckbox(el, scopeNode) {
        if (!isInput(el) || String(el.type || "").toLowerCase() !== "checkbox") return false;
        if ([el.getAttribute?.("aria-label"), el.getAttribute?.("title")].some(isPresentToggleText)) return true;
        const wrapping = el.closest?.("label");
        if (wrapping) {
          const others = Array.from(wrapping.querySelectorAll?.(PRESENT_CONTROL_SELECTOR) || []).filter((c) => c !== el && isRelevantControl(c));
          if (!others.length) {
            const labelText = trim(wrapping.textContent);
            if (labelText) return isPresentToggleText(labelText);
          }
        }
        const explicitLabels = Array.from(el.labels || []).filter((lbl) => lbl !== wrapping);
        if (explicitLabels.length) {
          const texts = explicitLabels.map((lbl) => trim(lbl.textContent)).filter(Boolean);
          if (texts.length) return texts.some(isPresentToggleText);
        }
        let node = el.parentElement;
        for (let d = 0; node && node !== scopeNode?.parentElement && d < 2; d += 1, node = node.parentElement) {
          if (["FORM", "BODY", "HTML"].includes(node.tagName)) break;
          const others = Array.from(node.querySelectorAll?.(PRESENT_CONTROL_SELECTOR) || []).filter((c) => c !== el && isRelevantControl(c));
          if (others.length) break;
          const holderText = trim(node.textContent);
          if (holderText) return isPresentToggleText(holderText);
        }
        for (const sib of [el.nextSibling, el.nextElementSibling]) {
          if (!sib) continue;
          if (sib.nodeType === 3) {
            const text2 = trim(sib.data);
            if (text2) return isPresentToggleText(text2);
          } else if (sib.nodeType === 1) {
            if (sib.matches?.(PRESENT_CONTROL_SELECTOR) || sib.querySelector?.(PRESENT_CONTROL_SELECTOR)) break;
            const text2 = trim(sib.textContent);
            if (text2) return isPresentToggleText(text2);
          }
        }
        return false;
      }
      function isDateLikeControl(el, ctx) {
        if (el === ctx.el || ctx.nodes.includes(el) || ctx.entry?.root?.contains?.(el)) return true;
        if (!isInput(el) && el.getAttribute?.("role") !== "combobox") return false;
        if (isInput(el)) {
          const type2 = String(el.type || "text").toLowerCase();
          if (PRESENT_DATE_TYPES.has(type2)) return true;
          if (!["text", "search"].includes(type2)) return false;
        }
        if (el.closest?.(antd(el, DATE_PICKER_SELECTOR)) || el.closest?.(antd(el, PRESENT_EXTRA_DATE_SELECTOR))) return true;
        const ownHint = [el.getAttribute?.("placeholder"), el.getAttribute?.("aria-label"), el.getAttribute?.("name"), el.getAttribute?.("id")].filter(Boolean).join(" ");
        if (ownHint && PRESENT_DATE_HINT.test(ownHint) && !PRESENT_NON_DATE_HINT.test(ownHint)) return true;
        const item = el.closest?.(".form-item, .el-form-item, .ant-form-item, label");
        if (item && !item.contains(ctx.el)) {
          const titleEl = item.querySelector?.(".form-item__title, .el-form-item__label, .ant-form-item-label, label");
          const title = trim(titleEl ? titleEl.textContent : item.textContent);
          if (title && title.length <= 40 && PRESENT_DATE_HINT.test(title) && !PRESENT_NON_DATE_HINT.test(title)) return true;
        }
        return false;
      }
      function isOtherEndDate(el, ctx) {
        if (el === ctx.el || ctx.nodes.includes(el) || ctx.entry?.root?.contains?.(el)) return false;
        const item = el.closest?.(".form-item, .el-form-item, .ant-form-item, label");
        const titleEl = item && !item.contains(ctx.el) ? item.querySelector?.(".form-item__title, .el-form-item__label, .ant-form-item-label, label") || item : null;
        const field = {
          label: titleEl ? trim(titleEl.textContent) : "",
          placeholder: el.getAttribute?.("placeholder") || "",
          ariaLabel: el.getAttribute?.("aria-label") || "",
          name: el.getAttribute?.("name") || "",
          idAttr: el.getAttribute?.("id") || ""
        };
        return helpers?.askedSpanSide ? helpers.askedSpanSide(field) === "end" : helpers?.spanSide?.(Object.values(field).join(" ")) === "end";
      }
      function findPresentCheckbox(ctx) {
        const el = ctx.el;
        if (!el?.parentElement) return null;
        const ownForm = el.form || el.closest?.("form") || null;
        for (let node = el.parentElement, depth = 0; node && depth < MAX_PRESENT_SCOPE_DEPTH && !["BODY", "HTML"].includes(node.tagName); node = node.parentElement, depth += 1) {
          if (ownForm && !ownForm.contains(node)) break;
          if (node.querySelector?.('[role="radiogroup"]')) break;
          const inside = Array.from(node.querySelectorAll?.(PRESENT_CONTROL_SELECTOR) || []).filter(isRelevantControl);
          let valid = true;
          const present = [];
          const dateRoots = /* @__PURE__ */ new Set();
          for (const control of inside) {
            const controlForm = control.form || control.closest?.("form") || null;
            if (controlForm !== ownForm) {
              valid = false;
              break;
            }
            if (isPresentCheckbox(control, node)) {
              present.push(control);
              continue;
            }
            if (!isDateLikeControl(control, ctx) || isOtherEndDate(control, ctx)) {
              valid = false;
              break;
            }
            const root = control.closest?.(antd(control, DATE_PICKER_SELECTOR)) || control.closest?.(antd(control, PRESENT_EXTRA_DATE_SELECTOR)) || control.closest?.(".phoenix-select") || (ctx.entry?.root?.contains?.(control) ? ctx.entry.root : control);
            dateRoots.add(root);
          }
          if (!valid || dateRoots.size > 2) break;
          if (present.length > 0) return present.length === 1 && !isDisabledCheckbox(present[0]) ? present[0] : null;
          if (node.tagName === "FORM") break;
        }
        return null;
      }
      function activatePresentCheckbox(ctx, watched, track) {
        if (!isEndDateTarget(ctx)) return null;
        const checkbox = findPresentCheckbox(ctx);
        if (!checkbox) return null;
        if (!checkbox.isConnected) return { reason: "element_disconnected" };
        if (isDisabledCheckbox(checkbox)) return { reason: "control_disabled" };
        const before = stop(ctx, true);
        if (before) return { reason: before };
        if (checkbox.checked) {
          const shown = String(ctx.el.value ?? "").trim();
          const selectedTexts = ctx.kind === "custom-select" ? scope2.ResumeProCustomControls?.readSelection?.(ctx.entry)?.texts || [] : [];
          if (shown && !helpers?.isPresentDate?.(shown) || selectedTexts.some((t) => String(t ?? "").trim() && !helpers?.isPresentDate?.(t))) {
            return { reason: "no_option_match" };
          }
        }
        if (!watched.includes(checkbox)) {
          watched.push(checkbox);
          for (const type2 of ["input", "change", "keydown", "pointerdown"]) checkbox.addEventListener?.(type2, track, true);
        }
        ctx.presentCheckbox = checkbox;
        ctx.options.onPresentCheckbox?.(checkbox);
        if (!checkbox.checked) {
          const reason = click(checkbox, ctx, true);
          if (reason) return { reason };
        }
        return { accepted: () => Boolean(checkbox.isConnected && checkbox.checked === true) };
      }
      const editablePicker = (ctx) => ctx.startedEditable && !ctx.el.readOnly && ["text", "search"].includes(ctx.el.type) && ["element", "generic"].includes(ctx.entry.pickerType);
      async function operateDate(ctx, raw) {
        if (ctx.entry.pickerType === "boss") return await scope2.ResumeProCustomControls?.pickBossDate?.(ctx, raw, host2) || { reason: "unsupported_control" };
        if (ctx.entry.pickerType === "period") return await scope2.ResumeProCustomControls?.pickPeriod?.(ctx, raw, host2) || { reason: "unsupported_control" };
        const boxes = rangeBoxes(ctx);
        const ranged = boxes ? await operateRange(ctx, raw, boxes) : null;
        if (ranged && !ranged.single) return ranged;
        if (ranged?.single && !editablePicker(ctx)) focus(ctx.el);
        raw = helpers?.rangeDateValue?.(raw, dateHint2(ctx)) ?? raw;
        if (["date", "month", "datetime-local", "time", "week"].includes(ctx.el.type)) {
          const expected = helpers?.normalizeDateValue?.(raw, ctx.el.type) ?? String(raw ?? "");
          const ok = ctx.el.type === "date" ? /^\d{4}-\d{2}-\d{2}$/.test(expected) && Boolean(dateParts(expected)?.d) : ctx.el.type === "month" ? /^\d{4}-\d{2}$/.test(expected) && Boolean(dateParts(expected)) : ctx.el.type === "datetime-local" ? /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(expected) && Boolean(dateParts(expected.slice(0, 10))?.d) : ctx.el.type === "time" ? /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(expected) : validIsoWeek(expected);
          if (!ok) return { reason: "invalid_date" };
          write(ctx.el, expected, ctx);
          input(ctx.el);
          return { expected };
        }
        if (ctx.entry.pickerType === "antd") {
          if (isPresentTarget(ctx, raw) && isEndDateTarget(ctx) && findPresentCheckbox(ctx)) return { reason: "no_option_match" };
          return await antDate2(ctx, raw);
        }
        if (ctx.entry.pickerType === "jiandaoyun") {
          if (isPresentTarget(ctx, raw) && isEndDateTarget(ctx) && findPresentCheckbox(ctx)) return { reason: "no_option_match" };
          return await jdyDate(ctx, raw);
        }
        if (ctx.entry.pickerType === "fusion") {
          if (isPresentTarget(ctx, raw) && isEndDateTarget(ctx) && findPresentCheckbox(ctx)) return { reason: "no_option_match" };
          return await scope2.ResumeProCustomControls?.pickFusionDate?.(ctx, raw, host2) || { reason: "unsupported_control" };
        }
        if ((ctx.el.readOnly || ctx.entry.pickerType === "iview" && helpers?.rangeDateParts?.(raw)) && scope2.ResumeProCustomControls?.run) {
          return await scope2.ResumeProCustomControls.run(ctx, raw, host2);
        }
        if (ctx.el.readOnly) return { reason: "unsupported_control" };
        if (helpers?.isPresentDate?.(raw)) return { reason: "no_option_match" };
        const typed = pickerDateInput(ctx, raw);
        const reason = await typePickerDate(ctx, typed.expected);
        if (reason === "element_disconnected" && typed.picker?.alternate && ctx.wrote) return typed;
        return reason ? { reason } : typed;
      }
      function pickerDateInput(ctx, raw) {
        const mode = ctx.entry.pickerInputType;
        const expected = helpers?.normalizeDateValue?.(raw, mode || "date") ?? String(raw ?? "");
        if (!editablePicker(ctx) || !ctx.options.prepare) return { expected };
        const element = ctx.entry.pickerType === "element" || isElementDateEditor2(ctx.el);
        if (element && mode === "year") return { expected: helpers?.datePart?.(raw, "year") || expected, mode, picker: { raw } };
        if (element && mode === "datetime-local" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(expected)) {
          return {
            expected: expected.replace("T", " ") + ":00",
            picker: { raw },
            accepted: () => helpers.normalizeDateValue(ctx.el.value, mode) === expected
          };
        }
        const want = (!mode || mode === "month" || mode === "date") && dateParts(raw);
        if (!want) return { expected };
        const month = dateInputValue(want, "month"), day = dateInputValue(want, "date");
        const target = { ...want, d: want.d || 1 };
        const accepted = (el = ctx.el) => deps.sameDateText ? deps.sameDateText(el.value, day) : showsDate(el, target);
        if (!element) return { expected, accepted };
        const monthFirst = mode === "month" || !mode && !want.d;
        return { expected: monthFirst ? month : day, accepted, picker: { raw, monthOnly: !want.d, alternate: monthFirst ? day : month } };
      }
      async function typePickerDate(ctx, expected) {
        const beforeRetry = ctx.wrote ? ctx.el.value : null;
        if (editablePicker(ctx)) {
          const stopped = stop(ctx, true);
          if (stopped) return stopped;
          focus(ctx.el);
          await delay(0);
        }
        if (typeof ctx.el.click === "function") {
          const reason = click(ctx.el, ctx);
          if (reason) return reason;
        }
        await delay(150);
        if (beforeRetry !== null && ctx.el.value !== beforeRetry) ctx.userEdited = true;
        const afterOpening = stop(ctx, true);
        if (afterOpening) return afterOpening;
        if (ctx.el.readOnly) return "unsupported_control";
        write(ctx.el, expected, ctx);
        input(ctx.el);
        return stop(ctx, true);
      }
      const antDate2 = (ctx, raw) => runAntDate(ctx, raw, host2, antdEnv());
      function rangeBoxes(ctx) {
        const root = ctx.entry?.root;
        if (!ctx.entry?.binding?.rangePart || typeof root?.contains !== "function" || !root.contains(ctx.el)) return null;
        const boxes = Array.from(root.querySelectorAll("input")).filter((box) => !["hidden", "checkbox", "radio"].includes(box.type) && visible(box));
        return boxes.length === 2 && boxes.includes(ctx.el) ? boxes : null;
      }
      const dateInputValue = (date, mode) => mode === "month" ? `${date.y}-${pad2(date.m)}` : `${date.y}-${pad2(date.m)}-${pad2(date.d || 1)}`;
      function dateParts(value) {
        const text2 = String(value ?? "").trim();
        const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(helpers?.normalizeDateValue?.(text2, "date") ?? text2);
        const hit = day || /^(\d{4})-(\d{2})$/.exec(helpers?.normalizeDateValue?.(text2, "month") ?? text2);
        if (!hit) return null;
        const parts = { y: Number(hit[1]), m: Number(hit[2]), d: day ? Number(day[3]) : 0 };
        const real = new Date(parts.y, parts.m - 1, parts.d || 1);
        return parts.y >= 1900 && parts.y <= 2100 && real.getMonth() === parts.m - 1 && real.getDate() === (parts.d || 1) ? parts : null;
      }
      function validIsoWeek(value) {
        const hit = /^(\d{4})-W(0[1-9]|[1-4]\d|5[0-3])$/.exec(String(value ?? ""));
        if (!hit) return false;
        const y = Number(hit[1]), w = Number(hit[2]);
        return y >= 1900 && y <= 2100 && (w < 53 || new Date(y, 0, 1).getDay() === 4 || new Date(y, 11, 31).getDay() === 4);
      }
      function showsDate(box, want) {
        const shown = dateParts(box?.value);
        return Boolean(shown && want) && shown.y === want.y && shown.m === want.m && (!want.d || !shown.d || shown.d === want.d);
      }
      const CALENDAR_LAYERS = joinSelectors(ANTD_DATE_FLOATING_LAYERS2, ELEMENT_DATE_PANEL2, FUSION_DATE_PANELS2);
      const isFusionClosing = (node) => fusionOverlayClosing2(node);
      async function operateRange(ctx, raw, boxes) {
        const own = boxes.indexOf(ctx.el), other = 1 - own;
        const hint = (entry, box) => [entry?.binding?.label, box.getAttribute("placeholder"), box.getAttribute("aria-label")].filter(Boolean).join(" ");
        const end = (value, entry, box) => String(helpers?.rangeDateValue?.(value ?? "", hint(entry, box)) ?? value ?? "").trim();
        const ownValue = end(raw, ctx.entry, ctx.el);
        if (helpers?.isPresentDate?.(ownValue)) return { reason: "no_option_match" };
        const want = [];
        want[own] = dateParts(ownValue);
        if (!want[own]) return { reason: "invalid_date" };
        const partner = ctx.options.range?.entry?.element === boxes[other] ? ctx.options.range : null;
        want[other] = dateParts(partner?.value != null ? end(partner.value, partner.entry, boxes[other]) : "") || dateParts(helpers?.rangeDateParts?.(raw)?.[other]) || dateParts(boxes[other].value);
        if (!want[other]) {
          const typing = !boxes.some((box) => box.readOnly);
          if (typing && ctx.entry.pickerType === "generic") return { single: true };
          if (typing && ctx.entry.pickerType === "element" && !ctx.options.prepare) {
            const typed = await typedRange(ctx, want, boxes, own);
            return { reason: typed.reason || "range_incomplete" };
          }
          if (ctx.entry.pickerType !== "antd") return { reason: "range_incomplete" };
        }
        const order = (date) => (date.y * 12 + date.m) * 32 + (date.d || 1);
        if (want[other] && order(want[0]) > order(want[1])) return { reason: "invalid_date" };
        const accepted = () => showsDate(ctx.el, want[own]);
        const finished = () => ({ accepted, dayDefaulted: !want[own].d && Boolean(dateParts(ctx.el.value)?.d) });
        const doc = ctx.el.ownerDocument;
        const calendarOpen = () => Array.from(doc.querySelectorAll(antd(doc, CALENDAR_LAYERS))).some((node) => visible(node) && !isFusionClosing(node));
        const settled = (index) => want[index] ? showsDate(boxes[index], want[index]) : !String(boxes[index].value ?? "").trim();
        if (settled(0) && settled(1) && !calendarOpen()) return finished();
        const custom = scope2.ResumeProCustomControls;
        const monthFirst = ctx.entry.pickerType === "generic" && ctx.entry.pickerInputType !== "month" && want.every((date) => !date || !date.d);
        let done = ctx.entry.pickerType === "antd" ? await antRange2(ctx, want, boxes) : ctx.entry.pickerType === "fusion" ? custom?.pickFusionRange ? await custom.pickFusionRange(ctx, want, boxes, host2) : { reason: "unsupported_control" } : boxes.some((box) => box.readOnly) ? custom?.pickRange ? await custom.pickRange(ctx, want, boxes, host2) : { reason: "unsupported_control" } : await typedRange(ctx, want, boxes, -1, monthFirst ? "month" : "");
        if (done.retype && monthFirst && !stop(ctx, true)) done = await typedRange(ctx, want, boxes, -1, "date");
        if (done.retype && custom?.pickRange && !stop(ctx, true)) done = await custom.pickRange(ctx, want, boxes, host2);
        if (done.reason) return { reason: done.reason };
        if (!want[other]) return settled(0) && settled(1) && !done.open ? finished() : { reason: "range_incomplete" };
        if (!showsDate(boxes[0], want[0]) || !showsDate(boxes[1], want[1])) return { reason: "selection_not_committed" };
        return finished();
      }
      const antRange2 = (ctx, want, boxes) => runAntRange(ctx, want, boxes, host2, { showsDate }, antdEnv());
      async function typedRange(ctx, want, boxes, only = -1, forced = "") {
        const mode = forced || (ctx.entry.pickerInputType === "month" ? "month" : "date");
        const doc = ctx.el.ownerDocument, View = doc.defaultView;
        const layers = () => Array.from(doc.querySelectorAll(antd(doc, CALENDAR_LAYERS))).filter(visible);
        const before = new Set(layers());
        const calendarOpen = () => layers().some((layer) => !before.has(layer));
        for (const index of only < 0 ? [0, 1] : [only]) {
          focus(boxes[index]);
          const reason = click(boxes[index], ctx);
          if (reason) return { reason };
          if (index === 0 || only >= 0) await delay(150);
          if (index === 0 && !layers().some((layer) => !before.has(layer))) before.clear();
          const stopped2 = stop(ctx, true);
          if (stopped2) return { reason: stopped2 };
          write(boxes[index], dateInputValue(want[index], mode), ctx);
          input(boxes[index]);
          await delay(0);
          if (ctx.entry.pickerType === "generic" && only < 0 && index === 0 && View?.KeyboardEvent) {
            boxes[0].dispatchEvent(new View.KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true }));
            await delay(0);
          }
        }
        if (only >= 0) return {};
        const stopped = stop(ctx, true);
        if (stopped) return { reason: stopped };
        if (View?.KeyboardEvent) boxes[1].dispatchEvent(new View.KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true }));
        const taken = await waitUntil(ctx, doc.documentElement, () => showsDate(boxes[0], want[0]) && showsDate(boxes[1], want[1]) && !calendarOpen(), Boolean);
        if (!taken.reason) return {};
        if (taken.reason !== "verification_timeout") return { reason: taken.reason };
        const open = await scope2.ResumeProCustomControls?.leaveRange?.(ctx, boxes, host2, before);
        return open || calendarOpen() ? { reason: "selection_not_committed" } : { retype: true };
      }
      function jdyDateParts(raw) {
        const text2 = String(raw ?? "").trim();
        const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(helpers?.normalizeDateValue?.(text2, "date") || "");
        const month = /^(\d{4})-(\d{2})$/.exec(helpers?.normalizeDateValue?.(text2, "month") || "");
        const year = /^(\d{4})(?:年)?$/.exec(text2);
        const parts = day ? { year: day[1], month: day[2], day: day[3] } : month ? { year: month[1], month: month[2], day: "" } : year ? { year: year[1], month: "", day: "" } : null;
        if (!parts) return null;
        const y = Number(parts.year), m = Number(parts.month || 1), d = Number(parts.day || 1);
        const date = new Date(y, m - 1, d);
        if (y < 1900 || y > 2100 || date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) return null;
        return parts;
      }
      const JDY_MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
      function jdyMonthOf(text2) {
        const value = String(text2 || "").trim().toLowerCase();
        const digits = /^(\d{1,2})/.exec(value);
        if (digits) return Number(digits[1]);
        const index = JDY_MONTHS.findIndex((name) => value.startsWith(name));
        return index >= 0 ? index + 1 : 0;
      }
      async function jdyDate(ctx, raw) {
        const doc = ctx.el.ownerDocument;
        const root = ctx.el.closest?.(".fx-form-datetime .x-datetime");
        if (!doc?.querySelectorAll || !root) return { reason: "unsupported_control" };
        const want = jdyDateParts(raw);
        if (!want) return { reason: "invalid_date" };
        const popups = () => Array.from(doc.querySelectorAll(".x-popup.x-datetime-content")).filter(visible);
        const before = new Set(popups());
        const original = ctx.el.value;
        const reason = click(ctx.el, ctx);
        if (reason) return { reason };
        const opened = await waitUntil(ctx, doc.documentElement, () => {
          const added = popups().filter((node) => !before.has(node));
          return added.length === 1 ? added[0] : null;
        }, Boolean);
        if (opened.reason) return { reason: opened.reason };
        const popup = opened.value;
        ctx.observed = { library: "jiandaoyun", popupRole: "calendar" };
        const picked = await jdyPick(ctx, want, popup).catch(() => ({ reason: "operation_failed" }));
        if (picked.reason && !stop(ctx) && popup.isConnected && visible(popup)) await jdyRestore(ctx, root, popup, original);
        return picked;
      }
      async function jdyRestore(ctx, root, popup, original) {
        const doc = ctx.el.ownerDocument;
        const gone = () => !popup.isConnected || !visible(popup);
        const settle = () => waitUntil(ctx, doc.documentElement, gone, Boolean, 600);
        if (ctx.el.value !== original) {
          if (original) {
            write(ctx.el, original, ctx);
            input(ctx.el);
          } else {
            const clear = root.querySelector(".clear-icon");
            if (clear && !click(clear, ctx)) await settle();
            const View = doc.defaultView;
            if (!gone() && !stop(ctx) && View?.KeyboardEvent) {
              ctx.el.dispatchEvent(new View.KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, which: 27, bubbles: true, cancelable: true }));
              await settle();
            }
          }
        }
        if (!gone() && !stop(ctx)) {
          blur(ctx.el);
          await delay(0);
          if (!stop(ctx) && !click(root, ctx)) await settle();
        }
        if (!stop(ctx) && doc.activeElement === ctx.el) blur(ctx.el);
      }
      async function jdyPick(ctx, want, popup) {
        const mode = popup.querySelector(".date-time-picker, .time-body, .week-cell") ? "" : popup.querySelector(".date-body .day") ? "date" : popup.querySelector(".date-month") ? "month" : popup.querySelector(".date-year") ? "year" : "";
        if (!mode) return { reason: "unsupported_control" };
        if (mode !== "year" && !want.month) return { reason: "invalid_date" };
        const text2 = want.day ? `${want.year}-${want.month}-${want.day}` : want.month ? `${want.year}-${want.month}` : want.year;
        const stopped = stop(ctx, true);
        if (stopped) return { reason: stopped };
        write(ctx.el, text2, ctx);
        input(ctx.el);
        const year = () => (popup.querySelector(".date-head .btn-year")?.textContent || "").trim();
        const usable = (cell) => cell && !cell.matches(".disabled, .oday") && !cell.querySelector(".disabled");
        const target = () => {
          if (mode === "year") {
            const cells = Array.from(popup.querySelectorAll(".date-year .item-cell")).filter((cell) => cell.querySelector(".cell-btn.select"));
            return cells.length === 1 && usable(cells[0]) && cells[0].textContent.trim() === want.year ? cells[0] : null;
          }
          if (year() !== want.year) return null;
          if (mode === "month") {
            const cells = Array.from(popup.querySelectorAll(".date-month .item-cell"));
            const chosen = cells.filter((cell) => cell.querySelector(".cell-btn.select"));
            return cells.length === 12 && chosen.length === 1 && cells.indexOf(chosen[0]) === Number(want.month) - 1 && usable(chosen[0]) ? chosen[0] : null;
          }
          if (jdyMonthOf(popup.querySelector(".date-head .btn-month")?.textContent) !== Number(want.month)) return null;
          const days = Array.from(popup.querySelectorAll(".date-body .day.selected"));
          return days.length === 1 && usable(days[0]) && days[0].textContent.trim() === String(Number(want.day || 1)) ? days[0] : null;
        };
        const found = await waitUntil(ctx, popup, target, Boolean);
        if (found.reason) return { reason: found.reason === "verification_timeout" ? "no_option_match" : found.reason };
        const why = click(found.value, ctx, true);
        if (why) return { reason: why };
        const closed = await waitUntil(ctx, popup, () => !popup.isConnected || !visible(popup), Boolean);
        if (closed.reason) return { reason: closed.reason === "verification_timeout" ? "selection_not_committed" : closed.reason };
        const expected = mode === "year" ? want.year : mode === "month" ? `${want.year}-${want.month}` : `${want.year}-${want.month}-${want.day || "01"}`;
        return { expected, mode, dayDefaulted: mode === "date" && !want.day };
      }
      function check(target) {
        const el = target?.kind === "radio" ? target.elements?.[0] : target?.kind === "element" ? target.element : target;
        const saved = checks.get(el);
        if (!saved) return null;
        try {
          if (saved.ctx.presentCheckbox) {
            const box = saved.ctx.presentCheckbox;
            if (!box.isConnected || !isInput(box) || String(box.type || "").toLowerCase() !== "checkbox") {
              return result(false, "element_disconnected", saved.ctx);
            }
            if (!saved.accepted()) return result(false, "value_reverted", saved.ctx);
            const verdict2 = saved.inspect?.();
            return result(verdict2 ? verdict2.ok : true, verdict2?.reason || "", saved.ctx);
          }
          if (saved.ctx.nodes.some((node) => node.isConnected === false)) return result(false, "element_disconnected", saved.ctx);
          if (saved.ctx.nodes.some((node) => isInput(node) && ["file", "password", "hidden", "submit", "reset", "button", "image"].includes(node.type))) return result(false, "element_disconnected", saved.ctx);
          if (saved.ctx.kind === "radio" && saved.ctx.nodes.some((node) => saved.ctx.customRadio ? isInput(node) : node.type !== "radio")) return result(false, "element_disconnected", saved.ctx);
          if (saved.ctx.kind === "checkbox" && saved.ctx.el.type !== "checkbox") return result(false, "element_disconnected", saved.ctx);
          if (kindOf(saved.ctx.entry, saved.ctx.el) !== saved.ctx.kind) return result(false, "element_disconnected", saved.ctx);
          if (!saved.accepted()) return result(false, "value_reverted", saved.ctx, typeof saved.previous === "string" ? { after: leftover(saved.ctx.el, saved.previous) } : {});
          const verdict = saved.inspect?.();
          const ok = verdict ? verdict.ok : true;
          return result(
            ok,
            verdict?.reason || "",
            saved.ctx,
            ok && saved.ctx.fallback && saved.ctx.options?.recipeOp ? { recipeOpReplayed: true } : {}
          );
        } catch {
          return result(false, "operation_failed", saved.ctx);
        }
      }
      function buildFallbackCtx(target, options) {
        const el = target?.kind === "element" ? target.element : target;
        const nodes = target?.kind === "radio" ? target.elements || [] : el ? [el] : [];
        const ctx = { el: nodes[0], nodes, entry: target, options, hints: cleanHints(options.hints), kind: kindOf(target, el), wrote: false, userEdited: false, fallback: true };
        ctx.startedEditable = isInput(ctx.el) && !ctx.el.readOnly;
        return ctx;
      }
      function watchFallback(ctx) {
        const track = (event) => {
          if (!event.isTrusted || ctx.activating) return;
          if (event.currentTarget === ctx.el.ownerDocument && !ctx.entry?.root?.contains(event.target) && !ctx.el.contains(event.target) && !ctx.popup?.contains(event.target)) return;
          ctx.userEdited = true;
        };
        const watched = Array.from(new Set([...ctx.nodes, ctx.entry?.root].filter(Boolean)));
        if (ctx.el?.ownerDocument) watched.push(ctx.el.ownerDocument);
        for (const node of watched) for (const type2 of ["input", "change", "keydown", "pointerdown"]) node.addEventListener?.(type2, track, true);
        return () => {
          for (const node of watched) for (const type2 of ["input", "change", "keydown", "pointerdown"]) node.removeEventListener?.(type2, track, true);
        };
      }
      async function openFallbackControl(target, options = {}) {
        const ctx = buildFallbackCtx(target, options);
        const fb = scope2.ResumeProControlFallback;
        if (!fb || !ctx.el) return result(false, "unsupported_control", ctx);
        const refused = stop(ctx, true);
        if (refused) return result(false, refused, ctx);
        const unwatch = watchFallback(ctx);
        try {
          const opened = await fb.openForStep2(ctx, host2, options);
          if (opened?.ok && ctx.userEdited) {
            opened.dispose?.();
            stop(ctx, true);
            return result(false, "value_changed", ctx);
          }
          if (!opened?.ok) return result(false, opened?.reason || "operation_failed", ctx);
          return {
            ...result(true, "", ctx),
            beforeSnapshot: opened.beforeSnapshot,
            freshLayer: opened.freshLayer,
            savedValues: opened.savedValues,
            dispose: opened.dispose,
            dismiss: opened.dismiss,
            restore: opened.restore
          };
        } catch {
          return result(false, "operation_failed", ctx);
        } finally {
          unwatch();
        }
      }
      async function operateFallback(target, desiredValue, options = {}) {
        const ctx = buildFallbackCtx(target, options);
        const fb = scope2.ResumeProControlFallback;
        if (!fb || !ctx.el) return result(false, "unsupported_control", ctx);
        if (ctx.el && typeof ctx.el === "object") checks.delete(ctx.el);
        const refused = stop(ctx, true);
        if (refused) {
          fb.restoreSavedValues?.(options.savedValues, host2, { userEdited: ctx.userEdited, reason: refused });
          return result(false, refused, ctx);
        }
        const unwatch = watchFallback(ctx);
        let outcome = null;
        const inspect = () => {
          if (deps.inspectText) {
            const verdict = deps.inspectText(ctx.el, String(ctx.el.value ?? ""), true);
            if (verdict && !verdict.ok) return verdict;
          }
          if (ctx.el.getAttribute?.("aria-invalid") === "true" || ctx.entry?.root?.getAttribute?.("aria-invalid") === "true") {
            return { ok: false, reason: "validation_not_cleared" };
          }
          return { ok: true, reason: "" };
        };
        try {
          outcome = await fb.execute(ctx, desiredValue, host2, options);
          if (outcome?.reason) {
            return result(false, outcome.reason, ctx, {
              ...outcome.unrecoveredWrite ? { unrecoveredWrite: true } : {},
              ...outcome.partialCommit ? { partialCommit: true } : {},
              ...outcome.userEdited ? { userEdited: true } : {}
            });
          }
          if (outcome?.dayDefaulted) ctx.observed = { ...ctx.observed, dayDefaulted: true };
          ctx.acceptedOnce = outcome.accepted();
          const verified = await verify(ctx, outcome.accepted, inspect);
          if (!verified.ok) {
            if (verified.reason === "validation_not_cleared" && options.recipeOp) {
              checks.set(ctx.el, { ctx, accepted: outcome.accepted, inspect });
              await outcome.dismissOnly?.();
              return verified;
            }
            const cleaned = await outcome.cleanup?.(verified.reason);
            return result(false, verified.reason, ctx, {
              ...cleaned?.unrecovered ? { unrecoveredWrite: true } : {},
              ...cleaned?.skippedUserEdit ? { userEdited: true } : {}
            });
          }
          outcome.dispose?.();
          checks.set(ctx.el, { ctx, accepted: outcome.accepted, inspect });
          return verified;
        } catch {
          const cleaned = await outcome?.cleanup?.("operation_failed");
          return result(false, "operation_failed", ctx, {
            ...cleaned?.unrecovered ? { unrecoveredWrite: true } : {},
            ...cleaned?.skippedUserEdit ? { userEdited: true } : {}
          });
        } finally {
          unwatch();
        }
      }
      const host2 = { helpers, visible, click, stop, write, input, type, waitUntil, blur, focus, timeoutMs };
      return { operate, check, openFallbackControl, operateFallback };
    }
    scope2.ResumeProControls = { create, cleanHints, controlKinds: Object.freeze(Array.from(KINDS)), DATE_DEBOUNCE_WAIT_MS };
  }

  // src/controls/core/registry.js
  function elementContains(container, target) {
    if (!isElementNode(container) || !isElementNode(target)) return false;
    if (container === target) return true;
    return typeof container.contains === "function" && Boolean(container.contains(target));
  }
  function strictlyEncloses(outer, inner) {
    return outer !== inner && elementContains(outer, inner);
  }
  function resolveStrictNarrowestMatch(node, matches) {
    const narrowest = matches.filter((candidate) => {
      const candidateRoot = candidate.detection.root;
      if (!elementContains(candidateRoot, node)) return false;
      return matches.every(
        (other) => other === candidate || strictlyEncloses(other.detection.root, candidateRoot)
      );
    });
    return narrowest.length === 1 ? narrowest[0] : null;
  }
  function sortCandidatesDeterministically(matches) {
    return [...matches].sort((a, b) => a.driver.id < b.driver.id ? -1 : a.driver.id > b.driver.id ? 1 : 0).map(({ driver, detection }) => ({
      driverId: driver.id,
      driver,
      detection
    }));
  }
  function createRegistry(initialDrivers = []) {
    const driversById = /* @__PURE__ */ new Map();
    function register(driver) {
      const validated = validateDriver(driver);
      if (driversById.has(validated.id)) {
        throw new Error(`ControlDriver "${validated.id}" is already registered`);
      }
      const frozenDriver = Object.freeze({
        ...validated,
        kinds: Object.freeze([...validated.kinds])
      });
      driversById.set(frozenDriver.id, frozenDriver);
      return registry;
    }
    function get(id) {
      return driversById.get(id);
    }
    function has(id) {
      return driversById.has(id);
    }
    function list(filter) {
      const all = Array.from(driversById.values());
      if (filter && typeof filter === "object" && typeof filter.tier === "string") {
        return all.filter((driver) => driver.tier === filter.tier);
      }
      return all;
    }
    function detect(node, env = {}) {
      const safeEnv = env && typeof env === "object" ? env : {};
      const includeDisabled = Boolean(safeEnv.includeDisabled);
      if (!isElementNode(node)) {
        return {
          status: "forbidden",
          reason: FAILURE_REASONS.UNSUPPORTED_CONTROL,
          driver: null,
          detection: null
        };
      }
      if (isForbiddenControl(node, { includeDisabled: false })) {
        return {
          status: "forbidden",
          reason: FAILURE_REASONS.UNSUPPORTED_CONTROL,
          driver: null,
          detection: null
        };
      }
      if (!includeDisabled && isDisabledControl(node)) {
        return {
          status: "forbidden",
          reason: FAILURE_REASONS.DISABLED_CONTROL,
          driver: null,
          detection: null
        };
      }
      const readOnlyEnv = Object.freeze({ ...safeEnv, readOnly: true });
      for (const tier of EVIDENCE_TIER_ORDER) {
        const tierDrivers = [];
        for (const driver of driversById.values()) {
          if (driver.tier === tier) tierDrivers.push(driver);
        }
        if (tierDrivers.length === 0) continue;
        const matches = [];
        for (const driver of tierDrivers) {
          let validated;
          try {
            const detection = driver.detect(node, readOnlyEnv);
            if (detection == null) continue;
            validated = validateDetection(detection, driver);
            if (!elementContains(validated.root, node)) continue;
          } catch {
            continue;
          }
          matches.push({ driver, detection: validated });
        }
        if (matches.length === 0) continue;
        const winner = matches.length === 1 ? matches[0] : resolveStrictNarrowestMatch(node, matches);
        if (!winner) {
          return {
            status: "ambiguous",
            reason: FAILURE_REASONS.AMBIGUOUS_CONTROL,
            driver: null,
            detection: null,
            candidates: sortCandidatesDeterministically(matches)
          };
        }
        if (isForbiddenControl(winner.detection.root, { includeDisabled: false })) {
          return {
            status: "forbidden",
            reason: FAILURE_REASONS.UNSUPPORTED_CONTROL,
            driver: winner.driver,
            detection: winner.detection
          };
        }
        if (!includeDisabled && (winner.detection.disabled || isDisabledControl(winner.detection.root))) {
          return {
            status: "forbidden",
            reason: FAILURE_REASONS.DISABLED_CONTROL,
            driver: winner.driver,
            detection: winner.detection
          };
        }
        return {
          status: "matched",
          reason: "",
          driver: winner.driver,
          detection: winner.detection
        };
      }
      return {
        status: "unmatched",
        reason: "",
        driver: null,
        detection: null
      };
    }
    function detectAll(root, env = {}) {
      if (!root || typeof root.querySelectorAll !== "function") return [];
      const nodes = [];
      if (isElementNode(root)) nodes.push(root);
      for (const child of root.querySelectorAll("*")) {
        nodes.push(child);
      }
      const results = [];
      const seenMatchedRoots = /* @__PURE__ */ new Set();
      const seenAmbiguous = /* @__PURE__ */ new Set();
      const ambiguousSignatures = [];
      for (const node of nodes) {
        const outcome = detect(node, env);
        if (outcome.status === "matched") {
          if (seenMatchedRoots.has(outcome.detection.root)) continue;
          seenMatchedRoots.add(outcome.detection.root);
          results.push({ node, ...outcome });
        } else if (outcome.status === "ambiguous") {
          const keyParts = outcome.candidates.map((c) => c.driverId).join("|");
          const roots = outcome.candidates.map((c) => c.detection.root);
          const alreadySeen = ambiguousSignatures.some(
            (entry) => entry.keyParts === keyParts && entry.roots.length === roots.length && entry.roots.every((r, idx) => r === roots[idx])
          );
          if (alreadySeen || seenAmbiguous.has(node)) continue;
          seenAmbiguous.add(node);
          ambiguousSignatures.push({ keyParts, roots });
          results.push({ node, ...outcome });
        }
      }
      return results;
    }
    const registry = Object.freeze({
      register,
      get,
      has,
      list,
      detect,
      detectAll
    });
    if (initialDrivers) {
      for (const driver of initialDrivers) {
        register(driver);
      }
    }
    return registry;
  }
  function createDefaultRegistry() {
    return createRegistry();
  }

  // src/controls/drivers/fusion.js
  var fusion_exports = {};
  __export(fusion_exports, {
    FUSION_CASCADER_ROOT: () => FUSION_CASCADER_ROOT,
    FUSION_COLLAPSED_TAG: () => FUSION_COLLAPSED_TAG,
    FUSION_DATE_PANELS: () => FUSION_DATE_PANELS,
    FUSION_DATE_PICKER_SELECTOR: () => FUSION_DATE_PICKER_SELECTOR,
    FUSION_DISABLED_CLASS: () => FUSION_DISABLED_CLASS,
    FUSION_FADE_OUT: () => FUSION_FADE_OUT,
    FUSION_FLOATING_LAYERS: () => FUSION_FLOATING_LAYERS,
    FUSION_OPTION_LABEL_SELECTOR: () => FUSION_OPTION_LABEL_SELECTOR,
    FUSION_OPTION_SELECTOR: () => FUSION_OPTION_SELECTOR,
    FUSION_POPUP_SHELL: () => FUSION_POPUP_SHELL,
    FUSION_SELECT_ROOT: () => FUSION_SELECT_ROOT,
    dismissFusionLayer: () => dismissFusionLayer,
    formatFusionDate: () => formatFusionDate,
    fusionAutoComplete: () => fusionAutoComplete,
    fusionConfirmButton: () => fusionConfirmButton,
    fusionDateMode: () => fusionDateMode,
    fusionDatePanel: () => fusionDatePanel,
    fusionDriver: () => fusionDriver,
    fusionIsSearchable: () => fusionIsSearchable,
    fusionIsTagMode: () => fusionIsTagMode,
    fusionLayerClosed: () => fusionLayerClosed,
    fusionListLimit: () => fusionListLimit,
    fusionMultiTags: () => fusionMultiTags,
    fusionOverlayClosing: () => fusionOverlayClosing,
    fusionSingleValues: () => fusionSingleValues,
    fusionTagText: () => fusionTagText,
    fusionTrigger: () => fusionTrigger,
    isFusionSrOnly: () => isFusionSrOnly,
    parseFusionCalendarNav: () => parseFusionCalendarNav,
    parseFusionCalendarView: () => parseFusionCalendarView,
    pickFusionDate: () => pickFusionDate,
    pickFusionRange: () => pickFusionRange,
    typeFusionPanelInput: () => typeFusionPanelInput
  });
  var FUSION_SELECT_ROOT = ".next-select, .next-cascader-select, .next-select-auto-complete, .next-select-tag";
  var FUSION_CASCADER_ROOT = ".next-cascader-select";
  var FUSION_DATE_PICKER_SELECTOR = ".next-date-picker, .next-month-picker, .next-year-picker, .next-range-picker, .next-range-picker-trigger, .next-date-picker2, .next-range-picker2, .next-range-picker2-trigger";
  var FUSION_POPUP_SHELL = ".next-select-popup-wrap";
  var FUSION_DATE_PANELS = ".next-date-picker-body, .next-month-picker-body, .next-year-picker-body, .next-range-picker-body, .next-date-picker-panel, .next-month-picker-panel, .next-year-picker-panel, .next-range-picker-panel, .next-date-picker2-wrapper, .next-date-picker2-panel, .next-date-picker2-body, .next-range-picker2-wrapper, .next-range-picker2-panel, .next-range-picker2-body";
  var FUSION_FLOATING_LAYERS = `${FUSION_POPUP_SHELL}, ${FUSION_DATE_PANELS}`;
  var FUSION_OPTION_SELECTOR = '.next-select-menu-item, .next-menu-item[role="option"]';
  var FUSION_OPTION_LABEL_SELECTOR = ".next-menu-item-text";
  var FUSION_DISABLED_CLASS = ".next-disabled";
  var FUSION_COLLAPSED_TAG = /^(?:已选(?:择)?\s*\d+\s*\/\s*\d+\s*项?|\d+\s*\/\s*\d+\s*项?)$/;
  var FUSION_FADE_OUT = /(?:^|\s)(?:fadeOut|zoomOut|slideOut)/;
  var FUSION_POPUP_CONTAINER = `${FUSION_POPUP_SHELL}, ${FUSION_DATE_PANELS}`;
  var FUSION_CALENDAR_DISABLED_CELL = ".disabled, .next-disabled, .next-calendar-cell-disabled, .next-calendar2-cell-disabled";
  var FUSION_PREFIX_STRIP = /(?:^|\s)next-(?=(?:calendar2?|date(?:-picker2?)?|month-picker|year-picker|range-picker2?|overlay|btn|icon|input|panel)\b)/g;
  var INTERACTIVE_OUTSIDE = 'input, textarea, select, button, a[href], label, summary, [role="button"], [role="link"], [contenteditable="true"]';
  var DEFAULT_CONFIRM_TEXT = /^(?:确定|确认|完成|ok|confirm|done)$/i;
  function safeMatches3(node, selector) {
    if (!node || typeof node.matches !== "function" || !selector) return false;
    try {
      return Boolean(node.matches(selector));
    } catch {
      return false;
    }
  }
  function safeClosest2(node, selector) {
    if (!node || typeof node.closest !== "function" || !selector) return null;
    try {
      return node.closest(selector);
    } catch {
      return null;
    }
  }
  function isFusionSrOnly(node) {
    return Boolean(node?.classList?.contains("next-sr-only"));
  }
  function defaultShown2(node) {
    for (let current = node; current; current = current.parentElement) {
      if (current.hidden || current.getAttribute?.("aria-hidden") === "true" || isFusionSrOnly(current)) return false;
      const css = current.ownerDocument?.defaultView?.getComputedStyle?.(current);
      if (css && (css.display === "none" || css.visibility === "hidden")) return false;
    }
    return true;
  }
  function fusionOverlayClosing(node) {
    if (!node) return false;
    const wrapper = safeClosest2(node, ".next-overlay-wrapper");
    if (wrapper && !wrapper.classList.contains("opened")) return true;
    const inner = safeMatches3(node, ".next-overlay-inner") ? node : safeClosest2(node, ".next-overlay-inner");
    return Boolean(inner && FUSION_FADE_OUT.test(String(inner.getAttribute("class") || "")));
  }
  function fusionLayerClosed(layer, h) {
    const visible = typeof h?.visible === "function" ? h.visible : defaultShown2;
    return !layer?.isConnected || !visible(layer) || fusionOverlayClosing(layer);
  }
  function fusionAutoComplete(info) {
    return info?.library === "fusion" && !info.cascade && safeMatches3(info.root, ".next-select-auto-complete");
  }
  function fusionIsTagMode(info) {
    return info?.library === "fusion" && safeMatches3(info.root, ".next-select-tag");
  }
  function fusionTrigger(info) {
    return info?.root?.querySelector?.(".next-select-inner, .next-input") || info?.root;
  }
  function fusionListLimit(base) {
    return safeClosest2(base, ".next-select-menu-wrapper") || base;
  }
  function fusionIsSearchable(info, searchInput) {
    return Boolean(
      info?.library === "fusion" && searchInput && info.root?.contains?.(searchInput) && (safeMatches3(info.root, ".next-has-search, .next-select-auto-complete, .next-select-tag") || !safeMatches3(info.root, ".next-no-search"))
    );
  }
  function fusionTagText(node, shown = defaultShown2) {
    const body = node.querySelector(".next-tag-body");
    if (body) return trimText(body.textContent);
    const parts = [];
    const walker = node.ownerDocument.createTreeWalker(node, 4);
    for (let textNode = walker.nextNode(); textNode; textNode = walker.nextNode()) {
      const parent = textNode.parentElement;
      if (parent && !parent.closest(".next-tag-close-btn, .next-sr-only, .next-icon") && shown(parent)) {
        const chunk = trimText(textNode.data);
        if (chunk) parts.push(chunk);
      }
    }
    return trimText(parts.join(" "));
  }
  function fusionSingleValues(root, el, helpers) {
    const box = root.querySelector(".next-select-values");
    if (!box) {
      const value = el?.tagName === "INPUT" && el.readOnly ? trimText(el.value) : "";
      return value && !helpers?.isPlaceholderOption?.(value) ? [value] : [];
    }
    const locallyShown = (node) => {
      for (let current = node; current && current !== root.parentElement; current = current.parentElement) {
        if (current.hidden || current.getAttribute?.("aria-hidden") === "true" || isFusionSrOnly(current)) return false;
        const css = current.ownerDocument?.defaultView?.getComputedStyle?.(current);
        if (css && (css.display === "none" || css.visibility === "hidden")) return false;
      }
      return true;
    };
    if (!locallyShown(box)) return [];
    const skip = ".next-sr-only, .next-select-placeholder, .next-select-trigger-search, input";
    const ems = Array.from(box.querySelectorAll(":scope > em")).filter((node) => locallyShown(node) && !node.closest(skip)).map((node) => trimText(node.textContent)).filter(Boolean);
    if (ems.length) return ems;
    const parts = [];
    for (const child of Array.from(box.childNodes)) {
      if (child.nodeType === 3) {
        const chunk = trimText(child.data);
        if (chunk) parts.push(chunk);
      } else if (child.nodeType === 1 && !child.matches(`${skip}, .next-icon`) && locallyShown(child)) {
        const walker = box.ownerDocument.createTreeWalker(child, 4);
        for (let textNode = walker.nextNode(); textNode; textNode = walker.nextNode()) {
          const parent = textNode.parentElement;
          if (parent && !parent.closest(`${skip}, .next-icon`) && locallyShown(parent)) {
            const chunk = trimText(textNode.data);
            if (chunk) parts.push(chunk);
          }
        }
      }
    }
    const text = trimText(parts.join(" "));
    return text && !helpers?.isPlaceholderOption?.(text) ? [text] : [];
  }
  function fusionMultiTags(root, shown = defaultShown2, isCollapsedTag = null) {
    const collapsed = isCollapsedTag || ((tag) => !tag.remove && (FUSION_COLLAPSED_TAG.test(tag.text) || /^\+\s*\d+\s*(?:\.\.\.|…)?$/.test(tag.text)));
    const compact = root.querySelector(".next-select-tag-compact");
    const css = compact?.ownerDocument?.defaultView?.getComputedStyle?.(compact);
    if (compact && !compact.hidden && css?.display !== "none" && css?.visibility !== "hidden" && parseFloat(css?.opacity ?? "1") !== 0 && trimText(compact.textContent)) return null;
    const tags = Array.from(root.querySelectorAll(".next-select-values .next-tag")).filter((node) => shown(node) && !node.closest(".next-sr-only")).map((node) => ({ node, text: fusionTagText(node, shown), remove: node.querySelector(".next-tag-close-btn") })).filter((tag) => tag.text);
    if (tags.some(collapsed)) return null;
    if (!tags.length) {
      const summary = Array.from(root.querySelectorAll(".next-select-values > em")).filter((node) => shown(node) && !node.closest(".next-sr-only")).map((node) => trimText(node.textContent));
      if (summary.some((text) => FUSION_COLLAPSED_TAG.test(text) || /^\+\s*\d+\s*(?:\.\.\.|…)?$/.test(text))) return null;
    }
    return tags;
  }
  function parseFusionCalendarNav(el, inferredCells = []) {
    const cls = String(el.getAttribute("class") || "").toLowerCase().replace(FUSION_PREFIX_STRIP, " ");
    const dir = /prev|last|left/.test(cls) ? -1 : /next|right/.test(cls) ? 1 : 0;
    const level = /year|decade|super|d-arrow|double/.test(cls) ? "year" : /month|arrow/.test(cls) ? "month" : "";
    if (!dir || !level || inferredCells.some((cell) => el.contains(cell))) return null;
    return { el, dir, level };
  }
  function parseFusionCalendarView(layer, h) {
    return parseCalendarView(layer, h, {
      disabledCellSelector: FUSION_CALENDAR_DISABLED_CELL,
      parseNavButton: parseFusionCalendarNav
    });
  }
  function fusionDatePanel(info, h, staleLayer = () => false) {
    const doc = info.el.ownerDocument;
    const layers = Array.from(doc.querySelectorAll(FUSION_DATE_PANELS)).filter((node) => h.visible(node) && !fusionOverlayClosing(node) && !staleLayer(node, info));
    const outer = layers.filter((node) => !layers.some((other) => other !== node && other.contains(node)));
    if (outer.length === 1) return outer[0];
    if (outer.length > 1) return null;
    const overlays = Array.from(doc.querySelectorAll(".next-overlay-inner, .next-overlay-wrapper")).filter(
      (node) => h.visible(node) && !fusionOverlayClosing(node) && !staleLayer(node, info) && !node.contains(info.root) && Boolean(node.querySelector(
        ".next-calendar, .next-calendar2, .next-date-picker-panel-input, .next-month-picker-panel-input, .next-year-picker-panel-input, .next-range-picker-panel-input, .next-date-picker2-panel-input, .next-range-picker2-panel-input"
      ))
    );
    const outerOverlays = overlays.filter((node) => !overlays.some((other) => other !== node && other.contains(node)));
    return outerOverlays.length === 1 ? outerOverlays[0] : null;
  }
  function fusionConfirmButton(layer, h, confirmText2 = DEFAULT_CONFIRM_TEXT) {
    const footer = layer.querySelector(
      ".next-date-picker-panel-footer, .next-range-picker-panel-footer, .next-date-picker2-footer, .next-range-picker2-footer"
    );
    if (!footer || !h.visible(footer)) return null;
    const buttons = Array.from(footer.querySelectorAll('button, [role="button"]')).filter(
      (btn) => h.visible(btn) && !btn.disabled && btn.getAttribute("aria-disabled") !== "true" && confirmText2.test(trimText(btn.textContent).replace(/\s/g, ""))
    );
    return buttons.length === 1 ? buttons[0] : null;
  }
  function fusionDateMode(root, layer, placeholder = "", hintMode = "", shown = defaultShown2) {
    const ph = String(placeholder || "").trim();
    if (/^y{4}\s*[-/.]\s*m{1,2}\s*[-/.]\s*d{1,2}$/i.test(ph)) return "date";
    if (/^y{4}\s*[-/.]\s*m{1,2}$/i.test(ph)) return "month";
    if (/^y{4}$/i.test(ph)) return "year";
    const hasShown = (selector) => Boolean(layer && Array.from(layer.querySelectorAll(selector)).some(shown));
    if (hintMode === "year" || safeMatches3(root, ".next-year-picker, .next-date-picker2-year") || safeMatches3(layer, ".next-year-picker-body, .next-year-picker-panel") || hasShown(".next-calendar2-panel-year")) return "year";
    if (hintMode === "month" || safeMatches3(root, ".next-month-picker, .next-date-picker2-month") || safeMatches3(layer, ".next-month-picker-body, .next-month-picker-panel") || hasShown(".next-calendar2-panel-month")) return "month";
    if (/选择?年(?:份)?$|^\s*year\s*$/i.test(ph)) return "year";
    if (/选择?月(?:份)?$|年月|^\s*month\s*$/i.test(ph)) return "month";
    return "date";
  }
  function formatFusionDate(date, mode, placeholder = "") {
    const ph = String(placeholder || "");
    const sep = ph.includes("/") ? "/" : ph.includes(".") ? "." : "-";
    if (mode === "year") return String(date.y);
    if (mode === "month") return `${date.y}${sep}${pad2(date.m)}`;
    return `${date.y}${sep}${pad2(date.m)}${sep}${pad2(date.d || 1)}`;
  }
  function pressEnter(input) {
    const View = input?.ownerDocument?.defaultView;
    if (!View?.KeyboardEvent) return;
    for (const type of ["keydown", "keypress", "keyup"]) {
      input.dispatchEvent(new View.KeyboardEvent(type, {
        key: "Enter",
        code: "Enter",
        keyCode: 13,
        which: 13,
        bubbles: true,
        cancelable: true
      }));
    }
  }
  function ensureFocus(el, h) {
    let entered = false;
    const seen = () => {
      entered = true;
    };
    el.addEventListener("focusin", seen, true);
    try {
      h.focus(el);
    } finally {
      el.removeEventListener("focusin", seen, true);
    }
    const View = el.ownerDocument?.defaultView;
    if (!entered && View?.FocusEvent) {
      el.dispatchEvent(new View.FocusEvent("focus"));
      el.dispatchEvent(new View.FocusEvent("focusin", { bubbles: true }));
    }
  }
  function ensureBlur(el, h) {
    let left = false;
    const seen = () => {
      left = true;
    };
    el.addEventListener("focusout", seen, true);
    try {
      h.blur(el);
    } finally {
      el.removeEventListener("focusout", seen, true);
    }
    const View = el.ownerDocument?.defaultView;
    if (!left && View?.FocusEvent) {
      el.dispatchEvent(new View.FocusEvent("blur"));
      el.dispatchEvent(new View.FocusEvent("focusout", { bubbles: true }));
    }
  }
  var fusionYield = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));
  function isInertOutsideTarget(node) {
    return Boolean(node && isElementNode(node) && !safeMatches3(node, INTERACTIVE_OUTSIDE));
  }
  function dispatchInertClick(target) {
    const View = target?.ownerDocument?.defaultView;
    if (!View || !isInertOutsideTarget(target)) return;
    for (const [type, EventCtor] of [
      ["pointerdown", View.PointerEvent],
      ["mousedown", View.MouseEvent],
      ["pointerup", View.PointerEvent],
      ["mouseup", View.MouseEvent],
      ["click", View.MouseEvent]
    ]) {
      if (EventCtor) target.dispatchEvent(new EventCtor(type, { bubbles: true, cancelable: true }));
    }
  }
  function dispatchEscape(target) {
    const View = target?.ownerDocument?.defaultView;
    if (!View?.KeyboardEvent || !target?.isConnected) return;
    target.dispatchEvent(new View.KeyboardEvent("keydown", {
      key: "Escape",
      code: "Escape",
      keyCode: 27,
      which: 27,
      bubbles: true
    }));
  }
  async function dismissFusionLayer(ctx, el, root, layer, h, deps = {}) {
    const gone = () => fusionLayerClosed(layer, h);
    if (gone()) return;
    const doc = el?.ownerDocument || root?.ownerDocument;
    if (!doc) return;
    const escLeaveMs = deps.escLeaveMs ?? 600;
    const popupLeaveMs = deps.popupLeaveMs ?? 1e3;
    const dialog = typeof deps.dialogOf === "function" ? deps.dialogOf(root) : safeClosest2(root, 'dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]');
    if (dialog) {
      const pickSpot = () => {
        const candidate = typeof deps.pressSpot === "function" ? deps.pressSpot(root, dialog) : null;
        if (candidate && candidate !== dialog && (!layer || !layer.contains(candidate)) && isInertOutsideTarget(candidate)) {
          return candidate;
        }
        return null;
      };
      const spot = pickSpot();
      if (spot) {
        dispatchInertClick(spot);
        const left = await h.waitUntil(ctx, doc.documentElement, gone, Boolean, Math.min(350, popupLeaveMs));
        if (left.reason === "verification_timeout" && !gone() && !h.stop(ctx)) {
          const retrySpot = pickSpot();
          if (retrySpot) dispatchInertClick(retrySpot);
        }
      }
      if (!h.stop(ctx) && !gone()) {
        await h.waitUntil(ctx, doc.documentElement, gone, Boolean, popupLeaveMs);
      }
      return;
    }
    const escTarget = el?.isConnected ? el : root;
    dispatchEscape(escTarget);
    const firstWait = await h.waitUntil(ctx, doc.documentElement, gone, Boolean, Math.min(180, escLeaveMs));
    if (!firstWait.reason || gone() || h.stop(ctx)) return;
    if (doc.body && (!layer || !layer.contains(doc.body))) {
      dispatchInertClick(doc.body);
      const afterClick = await h.waitUntil(ctx, doc.documentElement, gone, Boolean, Math.min(350, popupLeaveMs));
      if (!afterClick.reason || gone() || h.stop(ctx)) return;
    }
    if (!gone() && !h.stop(ctx)) {
      dispatchEscape(escTarget?.isConnected ? escTarget : doc.body);
      await h.waitUntil(ctx, doc.documentElement, gone, Boolean, popupLeaveMs);
    }
  }
  async function typeFusionPanelInput(ctx, input, formatted, h, { clickFirst = true, blurAfter = true } = {}) {
    const stopped = h.stop(ctx, true);
    if (stopped) return stopped;
    if (clickFirst) {
      const clicked = h.click(input, ctx);
      if (clicked) return clicked;
    }
    if (!input.isConnected) return "element_disconnected";
    ensureFocus(input, h);
    await fusionYield(30);
    const afterFocus = h.stop(ctx, true);
    if (afterFocus) return afterFocus;
    if (!input.isConnected) return "element_disconnected";
    h.write(input, formatted, ctx);
    h.input(input);
    await fusionYield(30);
    const afterWrite = h.stop(ctx, true);
    if (afterWrite) return afterWrite;
    if (input.isConnected && !fusionOverlayClosing(input) && trimText(input.value) !== trimText(formatted)) {
      ensureFocus(input, h);
      await fusionYield(30);
      const afterRetryFocus = h.stop(ctx, true);
      if (afterRetryFocus) return afterRetryFocus;
      if (!input.isConnected) return "element_disconnected";
      h.write(input, formatted, ctx);
      h.input(input);
      await fusionYield(30);
      const afterRetryWrite = h.stop(ctx, true);
      if (afterRetryWrite) return afterRetryWrite;
    }
    if (input.isConnected && !fusionOverlayClosing(input)) {
      pressEnter(input);
      await fusionYield(30);
    }
    const afterEnter = h.stop(ctx, true);
    if (afterEnter) return afterEnter;
    if (blurAfter && input.isConnected && h.visible(input) && !fusionOverlayClosing(input)) {
      const active = input.ownerDocument.activeElement;
      const movedToSibling = active && active !== input && Boolean(active.closest?.(".next-range-picker-panel-input"));
      if (!movedToSibling) {
        ensureBlur(input, h);
        await fusionYield(30);
      }
    }
    return h.stop(ctx, true);
  }
  async function pickFusionDate(ctx, raw, h, deps) {
    const el = ctx.el;
    const doc = el.ownerDocument;
    const root = ctx.entry.root;
    raw = h.helpers.rangeDateValue?.(raw, dateHint(ctx)) ?? raw;
    if (isPresentDate(raw, h.helpers)) return { reason: "no_option_match" };
    const target = dateTarget(raw, h.helpers);
    if (!target || target.y < 1900 || target.y > 2100) return { reason: "invalid_date" };
    const info = { el, root, library: "fusion", before: ctx.popupsBeforeFocus || deps.shownLayers(doc, h.visible) };
    let layer = fusionDatePanel(info, h, deps.staleLayer);
    if (!layer) {
      const reason = h.click(el, ctx);
      if (reason) return { reason };
      const opened = await h.waitUntil(ctx, doc.documentElement, () => fusionDatePanel(info, h, deps.staleLayer), Boolean, 1500);
      if (opened.reason) return { reason: opened.reason === "verification_timeout" ? "options_not_rendered" : opened.reason };
      layer = opened.value;
    }
    ctx.observed = { ...ctx.observed, library: "fusion", popupRole: "calendar" };
    ctx.popup = layer;
    info.popup = layer;
    const closed = () => fusionLayerClosed(layer, h);
    const cleanup = async (outcome2) => {
      if (outcome2.reason && !h.stop(ctx) && !closed()) {
        await dismissFusionLayer(ctx, el, root, layer, h, deps);
      }
      return outcome2;
    };
    if (Array.from(layer.querySelectorAll(".next-time-picker-panel, .next-date-picker-panel-input-time")).some(h.visible)) {
      return cleanup({ reason: "unsupported_control" });
    }
    const panelInput = Array.from(
      layer.querySelectorAll(".next-date-picker-panel-input input, .next-month-picker-panel-input input, .next-year-picker-panel-input input")
    ).find((node) => h.visible(node) && !node.readOnly && !node.disabled);
    if (panelInput) {
      const ph = panelInput.getAttribute("placeholder") || "";
      const mode = fusionDateMode(root, layer, ph, ctx.entry.pickerInputType, deps.shown);
      if (mode !== "year" && !target.m) return cleanup({ reason: "invalid_date" });
      const formatted = formatFusionDate(target, mode, ph);
      const expected = mode === "year" ? String(target.y) : mode === "month" ? `${target.y}-${pad2(target.m)}` : `${target.y}-${pad2(target.m)}-${pad2(target.d || 1)}`;
      const dayDefaulted = mode === "date" && !target.d;
      const err = await typeFusionPanelInput(ctx, panelInput, formatted, h);
      if (err) return cleanup({ reason: err });
      const read = (text) => shownDate(h.helpers.numericDateText?.(text) ?? text, mode);
      const ready = await h.waitUntil(
        ctx,
        doc.documentElement,
        () => closed() || fusionConfirmButton(layer, h) || read(el.value) === expected,
        Boolean,
        300
      );
      if (ready.reason && ready.reason !== "verification_timeout") return cleanup({ reason: ready.reason });
      if (!closed()) {
        const confirm = fusionConfirmButton(layer, h);
        if (confirm) {
          const why = h.click(confirm, ctx, true);
          if (why) return cleanup({ reason: why });
        } else if (read(el.value) === expected) {
          await dismissFusionLayer(ctx, panelInput.isConnected ? panelInput : el, root, layer, h, deps);
        }
      }
      const done = await h.waitUntil(ctx, doc.documentElement, () => read(el.value) === expected && closed(), Boolean);
      if (done.reason) return cleanup({ reason: done.reason === "verification_timeout" ? "selection_not_committed" : done.reason });
      return { accepted: () => read(el.value) === expected, expected, mode, dayDefaulted };
    }
    const outcome = await deps.pickDate(ctx, raw, h, layer, info);
    return cleanup(outcome);
  }
  async function pickFusionRange(ctx, want, boxes, h, deps) {
    const doc = ctx.el.ownerDocument;
    const root = ctx.entry.root;
    const info = { el: boxes[0], root, library: "fusion", before: ctx.popupsBeforeFocus || deps.shownLayers(doc, h.visible) };
    let layer = fusionDatePanel(info, h, deps.staleLayer);
    if (!layer) {
      const reason = h.click(boxes[0], ctx);
      if (reason) return { reason };
      const opened = await h.waitUntil(ctx, doc.documentElement, () => fusionDatePanel(info, h, deps.staleLayer), Boolean, 1500);
      if (opened.reason) return { reason: opened.reason === "verification_timeout" ? "options_not_rendered" : opened.reason };
      layer = opened.value;
    }
    ctx.observed = { ...ctx.observed, library: "fusion", popupRole: "calendar" };
    ctx.popup = layer;
    info.popup = layer;
    const closed = () => fusionLayerClosed(layer, h);
    const cleanup = async (outcome2) => {
      if (outcome2.reason && !h.stop(ctx) && !closed()) {
        await dismissFusionLayer(ctx, boxes[0], root, layer, h, deps);
      }
      return outcome2;
    };
    if (Array.from(layer.querySelectorAll(".next-time-picker-panel, .next-range-picker-panel-input-start-time, .next-range-picker-panel-input-end-time")).some(h.visible)) {
      return cleanup({ reason: "unsupported_control" });
    }
    const rangePanelInput = (index) => {
      const specific = layer.querySelector(
        index === 0 ? ".next-range-picker-panel-input-start-date input" : ".next-range-picker-panel-input-end-date input"
      );
      if (specific && h.visible(specific) && !specific.readOnly && !specific.disabled) return specific;
      const inputs = Array.from(layer.querySelectorAll(".next-range-picker-panel-input input")).filter((node) => h.visible(node) && !node.readOnly && !node.disabled);
      return inputs.length === 2 ? inputs[index] : null;
    };
    if (rangePanelInput(0) && rangePanelInput(1)) {
      const modes = ["date", "date"];
      for (let i = 0; i < 2; i += 1) {
        const panelInput = rangePanelInput(i);
        if (!panelInput) return cleanup({ reason: "element_disconnected" });
        const ph = panelInput.getAttribute("placeholder") || "";
        const mode = fusionDateMode(root, layer, ph, ctx.entry.pickerInputType, deps.shown);
        modes[i] = mode;
        const formatted = formatFusionDate(want[i], mode, ph);
        const err = await typeFusionPanelInput(ctx, panelInput, formatted, h);
        if (err) return cleanup({ reason: err });
      }
      const matchesEnd = (index) => {
        const mode = modes[index];
        const date = want[index];
        const expected = mode === "year" ? String(date.y) : mode === "month" ? `${date.y}-${pad2(date.m)}` : `${date.y}-${pad2(date.m)}-${pad2(date.d || 1)}`;
        return shownDate(h.helpers.numericDateText?.(boxes[index].value) ?? boxes[index].value, mode) === expected;
      };
      const ready = await h.waitUntil(ctx, doc.documentElement, () => closed() || fusionConfirmButton(layer, h), Boolean, 400);
      if (ready.reason && ready.reason !== "verification_timeout") return cleanup({ reason: ready.reason });
      if (!closed()) {
        const confirm = fusionConfirmButton(layer, h);
        if (confirm) {
          const why = h.click(confirm, ctx, true);
          if (why) return cleanup({ reason: why });
        } else if (matchesEnd(0) && matchesEnd(1)) {
          await dismissFusionLayer(ctx, boxes[0], root, layer, h, deps);
        }
      }
      const done = await h.waitUntil(ctx, doc.documentElement, closed, Boolean);
      if (done.reason) return cleanup({ reason: done.reason === "verification_timeout" ? "selection_not_committed" : done.reason });
      if (!matchesEnd(0) || !matchesEnd(1)) {
        const settled = await h.waitUntil(ctx, doc.documentElement, () => matchesEnd(0) && matchesEnd(1), Boolean, 100);
        if (settled.reason) return cleanup({ reason: settled.reason === "verification_timeout" ? "selection_not_committed" : settled.reason });
      }
      return {};
    }
    let outcome;
    try {
      outcome = await deps.clickRange(ctx, want, h, layer, {
        confirmOf: fusionConfirmButton,
        parseView: parseFusionCalendarView
      });
    } catch {
      outcome = { reason: "operation_failed" };
    }
    return cleanup(outcome);
  }
  function outermostMatching(node, selector, maxDepth = 6) {
    let best = null;
    let current = node;
    const body = node?.ownerDocument?.body;
    for (let depth = 0; current && current !== body && depth < maxDepth; depth += 1, current = current.parentElement) {
      if (safeMatches3(current, selector)) best = current;
    }
    return best;
  }
  function isFusionDisabled(root, node) {
    if (isDisabledControl(root) || isDisabledControl(node)) return true;
    if (safeMatches3(root, ".next-disabled") || Boolean(safeClosest2(node, ".next-disabled"))) return true;
    const inputs = Array.from(root.querySelectorAll('input:not([type="hidden"])'));
    return inputs.length > 0 && inputs.every((input) => input.disabled || Boolean(safeClosest2(input, ".next-disabled")));
  }
  var fusionDriver = Object.freeze({
    id: "fusion",
    kinds: Object.freeze(["custom-select", "cascader", "date"]),
    tier: EVIDENCE_TIERS.OWNED,
    detect(node, env = {}) {
      if (!isElementNode(node)) return null;
      if (isForbiddenControl(node, { includeDisabled: false })) return null;
      if (safeClosest2(node, FUSION_POPUP_CONTAINER)) return null;
      const hasCustomDateSel = Boolean(env && Object.prototype.hasOwnProperty.call(env, "fusionDateSelector"));
      const dateSelector = hasCustomDateSel ? env.fusionDateSelector : FUSION_DATE_PICKER_SELECTOR;
      const dateRoot = dateSelector ? outermostMatching(node, dateSelector) : null;
      const selectRoot = safeClosest2(node, FUSION_SELECT_ROOT);
      if (dateRoot && (!selectRoot || dateRoot.contains(selectRoot) === false)) {
        if (!selectRoot || selectRoot.contains(dateRoot)) {
          return {
            root: dateRoot,
            kind: "date",
            evidence: "owned-structure",
            disabled: isFusionDisabled(dateRoot, node),
            multiple: false,
            pickerType: "fusion"
          };
        }
      }
      if (selectRoot) {
        const isCascader = safeMatches3(selectRoot, FUSION_CASCADER_ROOT);
        const combo = safeMatches3(selectRoot, '[role="combobox"]') ? selectRoot : selectRoot.querySelector('[role="combobox"]');
        const multiple = Boolean(
          !isCascader && (combo?.getAttribute?.("aria-multiselectable") === "true" || safeMatches3(selectRoot, ".next-select-multiple, .next-select-tag") || Boolean(selectRoot.querySelector(".next-select-values .next-tag")))
        );
        return {
          root: selectRoot,
          kind: isCascader ? "cascader" : "custom-select",
          evidence: "owned-structure",
          disabled: isFusionDisabled(selectRoot, node),
          multiple
        };
      }
      return null;
    },
    describe(detection) {
      const root = detection.root;
      const isDate = detection.kind === "date";
      return {
        library: "fusion",
        root,
        kind: detection.kind,
        cascade: detection.kind === "cascader",
        multiple: detection.multiple,
        pickerType: isDate ? "fusion" : ""
      };
    },
    read(detection, env = {}) {
      const root = detection.root;
      if (!root?.isConnected) return null;
      if (detection.kind === "date") {
        const inputs = Array.from(root.querySelectorAll('input:not([type="hidden"])'));
        return inputs.map((input2) => trimText(input2.value)).filter(Boolean);
      }
      if (detection.multiple && detection.kind !== "cascader") {
        const tags = fusionMultiTags(root, env.shown || defaultShown2);
        return tags ? tags.map((tag) => tag.text) : null;
      }
      const input = root.querySelector('input:not([type="hidden"])');
      if (safeMatches3(root, ".next-select-auto-complete")) {
        const text = trimText(input?.value);
        return text ? [text] : [];
      }
      return fusionSingleValues(root, input, env.helpers);
    },
    matchesPopup(popup) {
      if (!isElementNode(popup) || fusionOverlayClosing(popup)) return false;
      if (safeMatches3(popup, FUSION_FLOATING_LAYERS)) return true;
      return safeMatches3(popup, ".next-overlay-inner, .next-overlay-wrapper") && Boolean(popup.querySelector(".next-select-popup-wrap, .next-menu, .next-calendar, .next-calendar2"));
    },
    parseCalendarView(popup, _detection, env = {}) {
      return parseFusionCalendarView(popup, env);
    },
    async operate(detection, value, env = {}) {
      if (env.isCurrent && !env.isCurrent()) return { ok: false, reason: FAILURE_REASONS.CANCELLED };
      if (env.readOnly) return { ok: false, reason: FAILURE_REASONS.UNSUPPORTED_CONTROL };
      if (detection.disabled || isFusionDisabled(detection.root, detection.root)) {
        return { ok: false, reason: FAILURE_REASONS.DISABLED_CONTROL };
      }
      if (env.beforeWrite && !env.beforeWrite()) return { ok: false, reason: FAILURE_REASONS.VALUE_CHANGED };
      if (typeof env.operate === "function") return env.operate(detection, value, env);
      return { ok: false, reason: FAILURE_REASONS.UNSUPPORTED_CONTROL };
    },
    async cleanup(detection, env = {}) {
      if (env.ctx && env.layer && env.h) {
        await dismissFusionLayer(env.ctx, env.el || detection.root, detection.root, env.layer, env.h, env.deps || {});
      }
    }
  });

  // src/controls/drivers/iview.js
  var iview_exports = {};
  __export(iview_exports, {
    IVIEW_CALENDAR_CELL: () => IVIEW_CALENDAR_CELL,
    IVIEW_CALENDAR_DISABLED_CELL: () => IVIEW_CALENDAR_DISABLED_CELL,
    IVIEW_CASCADER_ROOT: () => IVIEW_CASCADER_ROOT,
    IVIEW_DATE_PICKER: () => IVIEW_DATE_PICKER,
    IVIEW_DATE_TRANSFER: () => IVIEW_DATE_TRANSFER,
    IVIEW_DIALOG_SELECTORS: () => IVIEW_DIALOG_SELECTORS,
    IVIEW_FLOATING_LAYERS: () => IVIEW_FLOATING_LAYERS,
    IVIEW_OPTION_SELECTOR: () => IVIEW_OPTION_SELECTOR,
    IVIEW_SELECT_DROPDOWN: () => IVIEW_SELECT_DROPDOWN,
    IVIEW_SELECT_ROOT: () => IVIEW_SELECT_ROOT,
    IVIEW_SELECT_STRUCTURED: () => IVIEW_SELECT_STRUCTURED,
    IVIEW_SELECT_TRANSFER: () => IVIEW_SELECT_TRANSFER,
    iviewCalendarNear: () => iviewCalendarNear,
    iviewDriver: () => iviewDriver,
    iviewFilterInput: () => iviewFilterInput,
    iviewHiddenInput: () => iviewHiddenInput,
    iviewRangePanels: () => iviewRangePanels,
    iviewSelectLoading: () => iviewSelectLoading,
    iviewSelectOpen: () => iviewSelectOpen,
    iviewSelectOptionDisabled: () => iviewSelectOptionDisabled,
    iviewSelectOptionNodes: () => iviewSelectOptionNodes,
    iviewSelectPopup: () => iviewSelectPopup,
    iviewSelectTrigger: () => iviewSelectTrigger,
    iviewSelectedTexts: () => iviewSelectedTexts,
    iviewSelection: () => iviewSelection,
    parseIviewCalendarNav: () => parseIviewCalendarNav,
    parseIviewCalendarView: () => parseIviewCalendarView,
    pickIviewDate: () => pickIviewDate,
    pickIviewRange: () => pickIviewRange
  });
  var IVIEW_DATE_PICKER = ".ivu-date-picker";
  var IVIEW_DATE_TRANSFER = '.ivu-date-picker-transfer[data-transfer="true"]';
  var IVIEW_SELECT_ROOT = ".ivu-select";
  var IVIEW_CASCADER_ROOT = ".ivu-cascader";
  var IVIEW_SELECT_STRUCTURED = ".ivu-select:has(> .ivu-select-selection)";
  var IVIEW_SELECT_DROPDOWN = ".ivu-select-dropdown";
  var IVIEW_SELECT_TRANSFER = '.ivu-select-dropdown-transfer[data-transfer="true"], .ivu-select-dropdown[data-transfer="true"]';
  var IVIEW_OPTION_SELECTOR = ".ivu-select-dropdown-list .ivu-select-item";
  var IVIEW_CALENDAR_CELL = ".ivu-date-picker-cells-cell:not(.ivu-date-picker-cells-cell-week-label)";
  var IVIEW_CALENDAR_DISABLED_CELL = ".disabled, .ivu-date-picker-cells-cell-disabled";
  var IVIEW_DIALOG_SELECTORS = ".ivu-modal-wrap, .ivu-drawer-wrap";
  var IVIEW_FLOATING_LAYERS = `${IVIEW_DATE_TRANSFER}, .ivu-select-dropdown-transfer[data-transfer="true"]`;
  var IVIEW_POPUP_CONTAINER = ".ivu-select-dropdown, .ivu-date-picker-transfer";
  function safeMatches4(node, selector) {
    if (!node || typeof node.matches !== "function" || !selector) return false;
    try {
      return Boolean(node.matches(selector));
    } catch {
      return false;
    }
  }
  function safeClosest3(node, selector) {
    if (!node || typeof node.closest !== "function" || !selector) return null;
    try {
      return node.closest(selector);
    } catch {
      return null;
    }
  }
  function defaultShown3(node) {
    for (let current = node; current; current = current.parentElement) {
      if (current.hidden || current.getAttribute?.("aria-hidden") === "true") return false;
      const css = current.ownerDocument?.defaultView?.getComputedStyle?.(current);
      if (css && (css.display === "none" || css.visibility === "hidden")) return false;
    }
    return true;
  }
  function iviewSelection(root) {
    if (!root || typeof root.querySelectorAll !== "function") return null;
    const selections = root.querySelectorAll(":scope > .ivu-select-selection");
    return selections.length === 1 ? selections[0] : null;
  }
  function iviewHiddenInput(root) {
    return iviewSelection(root)?.querySelector(':scope > input[type="hidden"]') || null;
  }
  function iviewFilterInput(root, shown = defaultShown3) {
    const selection = iviewSelection(root);
    if (!selection) return null;
    return Array.from(selection.querySelectorAll("input.ivu-select-input")).find((input) => shown(input)) || null;
  }
  function iviewSelectOpen(root) {
    return Boolean(root?.classList?.contains("ivu-select-visible"));
  }
  function iviewSelectTrigger(info) {
    if (info.cascade) return info.el;
    const selection = iviewSelection(info.root);
    if (!selection) return info.combo || info.root;
    const input = Array.from(selection.querySelectorAll("input.ivu-select-input")).find((el) => !el.disabled && defaultShown3(el));
    return input || selection;
  }
  function iviewSelectedTexts(root, el, shown = defaultShown3) {
    if (!root?.isConnected) return null;
    if (safeMatches4(root, IVIEW_DATE_PICKER)) {
      const input2 = el?.tagName === "INPUT" ? el : root.querySelector('input:not([type="hidden"])');
      const text = trimText(input2?.value);
      return text ? [text] : [];
    }
    if (safeMatches4(root, IVIEW_CASCADER_ROOT)) {
      const input2 = el?.tagName === "INPUT" ? el : root.querySelector('input:not([type="hidden"])');
      return trimText(input2?.value).split(/\s*[/／>→]\s*/).filter(Boolean);
    }
    const selection = iviewSelection(root);
    if (!selection) return [];
    if (root.classList.contains("ivu-select-multiple")) {
      const maxTag = selection.querySelector(".ivu-select-max-tag");
      if (maxTag && shown(maxTag) && trimText(maxTag.textContent)) return null;
      return Array.from(selection.querySelectorAll(".ivu-tag .ivu-tag-text")).filter((node) => shown(node) && !node.classList.contains("ivu-select-max-tag")).map((node) => trimText(node.textContent)).filter(Boolean);
    }
    const labels = Array.from(selection.querySelectorAll(".ivu-select-selected-value")).filter(shown).map((node) => trimText(node.textContent)).filter(Boolean);
    if (labels.length) return labels;
    const input = selection.querySelector("input.ivu-select-input");
    if (input && trimText(input.value)) {
      const hidden = iviewHiddenInput(root);
      if (hidden) return hidden.value ? [trimText(input.value)] : [];
      if (input.readOnly || !iviewSelectOpen(root)) return [trimText(input.value)];
    }
    return [];
  }
  function iviewSelectPopup(info, h, staleLayer = () => false) {
    const local = Array.from(info.root.querySelectorAll(IVIEW_SELECT_DROPDOWN)).filter(
      (node) => safeClosest3(node, IVIEW_SELECT_ROOT) === info.root && !node.querySelector(".ivu-picker-panel-body-wrapper") && h.visible(node)
    );
    if (local.length) {
      return local.length > 1 ? { reason: "ambiguous_popup" } : { popup: local[0] };
    }
    if (!iviewSelectOpen(info.root)) return null;
    const anchor = info.combo || info.root;
    const a = anchor.getBoundingClientRect();
    const nearby = (node) => {
      const b = node.getBoundingClientRect();
      if (a.width === 0 && b.width === 0) return true;
      return a.width > 0 && b.width > 0 && a.left < b.right + 16 && a.right > b.left - 16 && Math.min(Math.abs(a.bottom - b.top), Math.abs(a.top - b.bottom)) <= 48;
    };
    const transferred = Array.from(info.el.ownerDocument.querySelectorAll(IVIEW_SELECT_TRANSFER)).filter(
      (node) => !safeClosest3(node, `${IVIEW_SELECT_ROOT}, ${IVIEW_DATE_PICKER}`) && !node.classList.contains("ivu-date-picker-transfer") && !node.querySelector(".ivu-picker-panel-body-wrapper") && h.visible(node) && !staleLayer(node, info) && nearby(node)
    );
    return transferred.length > 1 ? { reason: "ambiguous_popup" } : transferred.length === 1 ? { popup: transferred[0] } : null;
  }
  function iviewSelectOptionNodes(popup) {
    return Array.from(popup.querySelectorAll(IVIEW_OPTION_SELECTOR));
  }
  function iviewSelectOptionDisabled(node) {
    return Boolean(
      node.classList?.contains("ivu-select-item-disabled") || node.getAttribute?.("aria-disabled") === "true" || node.disabled
    );
  }
  function iviewSelectLoading(popup, h) {
    return Array.from(popup.querySelectorAll(".ivu-select-loading")).some(h.visible);
  }
  function iviewCalendarNear(info, h, staleLayer = () => false) {
    const doc = info.el.ownerDocument;
    const c = info.root.getBoundingClientRect();
    const near = (r) => r.right > c.left - 16 && r.left < c.right + 16 && r.top <= c.bottom + 60 && r.bottom >= c.top - 60;
    const shownPanel = (node) => h.visible(node) && Boolean(node.querySelector(".ivu-picker-panel-body-wrapper .ivu-date-picker-header"));
    const local = Array.from(info.root.querySelectorAll(IVIEW_SELECT_DROPDOWN)).filter(
      (node) => safeClosest3(node, IVIEW_DATE_PICKER) === info.root && shownPanel(node)
    );
    if (local.length) return local.length === 1 ? local[0] : null;
    const transferred = Array.from(doc.querySelectorAll(IVIEW_DATE_TRANSFER)).filter((node) => {
      if (safeClosest3(node, IVIEW_DATE_PICKER) || !shownPanel(node) || staleLayer(node, info)) return false;
      const rect = node.getBoundingClientRect();
      return c.width > 0 && rect.width > 0 && near(rect);
    });
    return transferred.length === 1 ? transferred[0] : null;
  }
  function parseIviewCalendarNav(el, inferredCells = []) {
    const tokens = String(el.getAttribute("class") || "").toLowerCase().split(/\s+/).filter(Boolean);
    let dir = 0;
    let level = "";
    for (const token of tokens) {
      const parts = token.split("-");
      if (parts[0] !== "ivu") continue;
      if (!parts.includes("btn") && !parts.includes("arrow")) continue;
      if (parts.includes("prev")) dir = -1;
      else if (parts.includes("next") && dir === 0) dir = 1;
      if (parts.includes("double")) level = "year";
      else if (!level && parts.includes("arrow")) level = "month";
    }
    if (!dir || !level || inferredCells.some((cell) => el.contains(cell))) return null;
    return { el, dir, level };
  }
  function parseIviewCalendarView(layer, h) {
    return parseCalendarView(layer, h, {
      cellSelector: IVIEW_CALENDAR_CELL,
      disabledCellSelector: IVIEW_CALENDAR_DISABLED_CELL,
      parseNavButton: parseIviewCalendarNav
    });
  }
  function iviewRangePanels(popup, h) {
    const range = popup.querySelector(".ivu-picker-panel-body-wrapper.ivu-date-picker-with-range");
    const panels = Array.from(range?.querySelectorAll(".ivu-picker-panel-content-left, .ivu-picker-panel-content-right") || []).filter(h.visible);
    return panels.length === 2 && panels[0].matches(".ivu-picker-panel-content-left") && panels[1].matches(".ivu-picker-panel-content-right") ? panels : null;
  }
  async function pickIviewRange(ctx, raw, h, layer, info, deps) {
    const parts = h.helpers.rangeDateParts(raw);
    if (!parts) return { reason: "unsupported_control" };
    const want = parts.map((part) => dateTarget(part, h.helpers));
    if (want.some((part) => !part?.m || part.y < 1900 || part.y > 2100 || new Date(part.y, part.m - 1, part.d ?? 1).getMonth() !== part.m - 1)) return { reason: "invalid_date" };
    const expected = want.map(({ y, m, d }) => `${y}-${pad2(m)}-${pad2(d || 1)}`);
    if (expected[0] > expected[1]) return { reason: "invalid_date" };
    const chosen = await deps.clickRange(ctx, want, h, layer, {
      panelsOf: iviewRangePanels,
      dateOnly: true,
      parseView: parseIviewCalendarView
    });
    if (chosen.reason) return chosen;
    const accepted = () => {
      const displayed = h.helpers.rangeDateParts(info.el.value);
      return displayed?.every((value, index) => shownDate(value, "date") === expected[index]) && !iviewCalendarNear(info, h, deps.staleLayer);
    };
    const done = await h.waitUntil(ctx, info.el.ownerDocument.documentElement, accepted, Boolean);
    return done.reason ? { reason: done.reason === "verification_timeout" ? "selection_not_committed" : done.reason } : { accepted, dayDefaulted: want.some((date) => !date.d) };
  }
  async function pickIviewDate(ctx, raw, h, info, state, deps) {
    const doc = info.el.ownerDocument;
    info.before = ctx.popupsBeforeFocus || deps.shownLayers(doc, h.visible);
    ctx.observed = { ...ctx.observed, library: "iview" };
    const started = Date.now();
    const alreadyOpen = iviewCalendarNear(info, h, deps.staleLayer);
    if (!alreadyOpen) {
      const reason = h.click(info.el, ctx);
      if (reason) return { reason };
    }
    const opened = await h.waitUntil(ctx, doc.documentElement, () => iviewCalendarNear(info, h, deps.staleLayer), Boolean);
    if (opened.reason) return { reason: opened.reason === "verification_timeout" ? "options_not_rendered" : opened.reason };
    const layer = opened.value;
    state.openMs = alreadyOpen ? 0 : Date.now() - started;
    ctx.observed.popupRole = "calendar";
    const range = layer.querySelector(".ivu-date-picker-with-range");
    if (range && info.before.has(layer)) return { reason: "ambiguous_popup" };
    ctx.popup = layer;
    info.popup = layer;
    if (layer.querySelector(".ivu-picker-confirm, .ivu-picker-panel-body-time")) return { reason: "unsupported_control" };
    if (!range) {
      const date = h.helpers.rangeDateValue(raw, dateHint(ctx));
      if (h.helpers.rangeDateParts(date)) return { reason: "unsupported_control" };
      return await deps.pickDate(ctx, date, h, layer, info);
    }
    const outcome = await pickIviewRange(ctx, raw, h, layer, info, deps);
    if (outcome.reason && !h.stop(ctx)) await deps.leaveCalendar(ctx, info.el, info.root, layer, h);
    return outcome;
  }
  function isIviewDisabled(root, node, kind) {
    if (isDisabledControl(root) || isDisabledControl(node)) return true;
    if (kind === "date") {
      if (root.classList.contains("ivu-date-picker-disabled")) return true;
      const input2 = root.querySelector('input:not([type="hidden"])');
      return Boolean(input2 && (input2.disabled || input2.classList.contains("ivu-input-disabled")));
    }
    if (kind === "cascader") {
      if (root.classList.contains("ivu-cascader-disabled")) return true;
      const input2 = root.querySelector('input:not([type="hidden"])');
      return Boolean(input2 && (input2.disabled || input2.classList.contains("ivu-input-disabled")));
    }
    if (root.classList.contains("ivu-select-disabled")) return true;
    const input = iviewSelection(root)?.querySelector("input.ivu-select-input");
    return Boolean(input && input.disabled);
  }
  var iviewDriver = Object.freeze({
    id: "iview",
    kinds: Object.freeze(["custom-select", "cascader", "date"]),
    tier: EVIDENCE_TIERS.OWNED,
    detect(node) {
      if (!isElementNode(node)) return null;
      if (isForbiddenControl(node, { includeDisabled: false })) return null;
      if (safeClosest3(node, IVIEW_POPUP_CONTAINER)) return null;
      const dateRoot = safeClosest3(node, IVIEW_DATE_PICKER);
      if (dateRoot) {
        const hasInput = node.tagName === "INPUT" || Boolean(dateRoot.querySelector('input:not([type="hidden"])'));
        if (!hasInput) return null;
        return {
          root: dateRoot,
          kind: "date",
          evidence: "owned-structure",
          disabled: isIviewDisabled(dateRoot, node, "date"),
          multiple: false,
          pickerType: "iview"
        };
      }
      const cascaderRoot = safeClosest3(node, IVIEW_CASCADER_ROOT);
      if (cascaderRoot) {
        return {
          root: cascaderRoot,
          kind: "cascader",
          evidence: "owned-structure",
          disabled: isIviewDisabled(cascaderRoot, node, "cascader"),
          multiple: false
        };
      }
      const selectRoot = safeClosest3(node, IVIEW_SELECT_ROOT);
      if (selectRoot) {
        const selection = iviewSelection(selectRoot);
        if (!selection) return null;
        return {
          root: selectRoot,
          kind: "custom-select",
          evidence: "owned-structure",
          disabled: isIviewDisabled(selectRoot, node, "custom-select"),
          multiple: selectRoot.classList.contains("ivu-select-multiple")
        };
      }
      return null;
    },
    describe(detection) {
      const root = detection.root;
      const isDate = detection.kind === "date";
      return {
        library: "iview",
        root,
        kind: detection.kind,
        cascade: detection.kind === "cascader",
        multiple: detection.multiple,
        pickerType: isDate ? "iview" : ""
      };
    },
    read(detection, env = {}) {
      const root = detection.root;
      if (!root?.isConnected) return null;
      const el = root.querySelector('input.ivu-select-input, input:not([type="hidden"])') || root;
      return iviewSelectedTexts(root, el, env.shown || defaultShown3);
    },
    matchesPopup(popup) {
      if (!isElementNode(popup)) return false;
      return safeMatches4(popup, `${IVIEW_SELECT_DROPDOWN}, ${IVIEW_DATE_TRANSFER}`);
    },
    parseCalendarView(popup, _detection, env = {}) {
      return parseIviewCalendarView(popup, env);
    },
    async operate(detection, value, env = {}) {
      if (env.isCurrent && !env.isCurrent()) return { ok: false, reason: FAILURE_REASONS.CANCELLED };
      if (env.readOnly) return { ok: false, reason: FAILURE_REASONS.UNSUPPORTED_CONTROL };
      if (detection.disabled || isIviewDisabled(detection.root, detection.root, detection.kind)) {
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

  // src/controls/drivers/antd.js
  var antd_exports = {};
  __export(antd_exports, {
    ANTD_CALENDAR_CONTAINER: () => ANTD_CALENDAR_CONTAINER,
    ANTD_CALENDAR_PICKER: () => ANTD_CALENDAR_PICKER,
    ANTD_CALENDAR_RANGE_INPUT: () => ANTD_CALENDAR_RANGE_INPUT,
    ANTD_CASCADERS: () => ANTD_CASCADERS,
    ANTD_CASCADER_ITEM_SELECTOR: () => ANTD_CASCADER_ITEM_SELECTOR,
    ANTD_CASCADER_MENU_SELECTOR: () => ANTD_CASCADER_MENU_SELECTOR,
    ANTD_DATE_FLOATING_LAYERS: () => ANTD_DATE_FLOATING_LAYERS,
    ANTD_DATE_POPUP_CONTAINERS: () => ANTD_DATE_POPUP_CONTAINERS,
    ANTD_DATE_PRESENT_EXTRA: () => ANTD_DATE_PRESENT_EXTRA,
    ANTD_DIALOG_CLOSE_SELECTOR: () => ANTD_DIALOG_CLOSE_SELECTOR,
    ANTD_DIALOG_SELECTORS: () => ANTD_DIALOG_SELECTORS,
    ANTD_DISABLED_OPTION_SELECTOR: () => ANTD_DISABLED_OPTION_SELECTOR,
    ANTD_DISABLED_ROOT_SELECTOR: () => ANTD_DISABLED_ROOT_SELECTOR,
    ANTD_EMPTY_SELECTOR: () => ANTD_EMPTY_SELECTOR,
    ANTD_FLOATING_LAYERS: () => ANTD_FLOATING_LAYERS,
    ANTD_MODAL_SELECTORS: () => ANTD_MODAL_SELECTORS,
    ANTD_MODAL_TITLE_SELECTOR: () => ANTD_MODAL_TITLE_SELECTOR,
    ANTD_MULTIPLE_OVERFLOW_SELECTOR: () => ANTD_MULTIPLE_OVERFLOW_SELECTOR,
    ANTD_MULTIPLE_ROOT_SELECTOR: () => ANTD_MULTIPLE_ROOT_SELECTOR,
    ANTD_OPTION_LABEL_SELECTOR: () => ANTD_OPTION_LABEL_SELECTOR,
    ANTD_OPTION_SELECTOR: () => ANTD_OPTION_SELECTOR,
    ANTD_PERIOD_DROPDOWN: () => ANTD_PERIOD_DROPDOWN,
    ANTD_PERIOD_LABEL: () => ANTD_PERIOD_LABEL,
    ANTD_PERIOD_PICKER: () => ANTD_PERIOD_PICKER,
    ANTD_PICKER_DROPDOWN: () => ANTD_PICKER_DROPDOWN,
    ANTD_PICKER_DROPDOWN_HIDDEN: () => ANTD_PICKER_DROPDOWN_HIDDEN,
    ANTD_PICKER_RANGE_SELECTOR: () => ANTD_PICKER_RANGE_SELECTOR,
    ANTD_PICKER_SELECTOR: () => ANTD_PICKER_SELECTOR,
    ANTD_POPUPS: () => ANTD_POPUPS,
    ANTD_POPUP_SHELLS: () => ANTD_POPUP_SHELLS,
    ANTD_RADIO_GROUP_SELECTOR: () => ANTD_RADIO_GROUP_SELECTOR,
    ANTD_RADIO_WAIT_MS: () => ANTD_RADIO_WAIT_MS,
    ANTD_RADIO_WRAPPER_SELECTOR: () => ANTD_RADIO_WRAPPER_SELECTOR,
    ANTD_ROOTS: () => ANTD_ROOTS,
    ANTD_SELECT_ROOT: () => ANTD_SELECT_ROOT,
    ANTD_SPIN_SELECTOR: () => ANTD_SPIN_SELECTOR,
    ANTD_TABS_ACTIVE_DISABLED_SELECTOR: () => ANTD_TABS_ACTIVE_DISABLED_SELECTOR,
    ANTD_TABS_TAB_SELECTOR: () => ANTD_TABS_TAB_SELECTOR,
    antDate: () => antDate,
    antDatePick: () => antDatePick,
    antRange: () => antRange,
    antdAutoComplete: () => antdAutoComplete,
    antdCascaderActive: () => antdCascaderActive,
    antdClickTargetState: () => antdClickTargetState,
    antdCss: () => antdCss,
    antdDriver: () => antdDriver,
    antdEmptyMarker: () => antdEmptyMarker,
    antdHas: () => antdHas,
    antdIsEmptyPopup: () => antdIsEmptyPopup,
    antdIsSearchableRoot: () => antdIsSearchableRoot,
    antdLibraryVersion: () => antdLibraryVersion,
    antdMultiTags: () => antdMultiTags,
    antdNotFound: () => antdNotFound,
    antdPeriodLabels: () => antdPeriodLabels,
    antdPeriodRoot: () => antdPeriodRoot,
    antdPeriodShown: () => antdPeriodShown,
    antdRadioPrefix: () => antdRadioPrefix,
    antdRadioWrapper: () => antdRadioWrapper,
    antdRefresh: () => antdRefresh,
    antdSelectLoading: () => antdSelectLoading,
    antdSelectTrigger: () => antdSelectTrigger,
    antdSelectedValues: () => antdSelectedValues,
    antdTreeOptionMarked: () => antdTreeOptionMarked,
    antdTreeOptionNodes: () => antdTreeOptionNodes,
    antdTreeOptions: () => antdTreeOptions,
    createAntdEmptyWait: () => createAntdEmptyWait,
    detectAntdDate: () => detectAntdDate,
    findAntdRadioFallbackTarget: () => findAntdRadioFallbackTarget,
    isAntdCalendarFollowsTyping: () => isAntdCalendarFollowsTyping,
    isAntdDateDisabled: () => isAntdDateDisabled,
    isAntdDatePopup: () => isAntdDatePopup,
    isAntdPeriodRoot: () => isAntdPeriodRoot,
    isAntdRadioWrapperChecked: () => isAntdRadioWrapperChecked,
    isAntdRadioWrapperDisabled: () => isAntdRadioWrapperDisabled,
    isAntdTreePopup: () => isAntdTreePopup,
    leaveAntdPicker: () => leaveAntdPicker,
    pickAntdPeriod: () => pickAntdPeriod,
    readAntdDate: () => readAntdDate,
    resolveAntdPrefixApi: () => resolveAntdPrefixApi
  });

  // src/controls/drivers/antd-date.js
  var ANTD_PICKER_SELECTOR = ".ant-picker";
  var ANTD_PICKER_RANGE_SELECTOR = ".ant-picker-range";
  var ANTD_PICKER_DROPDOWN = ".ant-picker-dropdown";
  var ANTD_PICKER_DROPDOWN_HIDDEN = "ant-picker-dropdown-hidden";
  var ANTD_CALENDAR_PICKER = ".ant-calendar-picker";
  var ANTD_CALENDAR_RANGE_INPUT = ".ant-calendar-range-picker-input";
  var ANTD_CALENDAR_CONTAINER = ".ant-calendar-picker-container";
  var ANTD_PERIOD_PICKER = ".ant-date-picker-period-month";
  var ANTD_PERIOD_LABEL = ".ant-date-picker-period-month-label";
  var ANTD_PERIOD_DROPDOWN = ".ant-date-picker-dropdown";
  var ANTD_DATE_FLOATING_LAYERS = `${ANTD_CALENDAR_CONTAINER}, ${ANTD_PICKER_DROPDOWN}`;
  var ANTD_DATE_PRESENT_EXTRA = `${ANTD_CALENDAR_PICKER}, ${ANTD_PERIOD_PICKER}`;
  var ANTD_DATE_POPUP_CONTAINERS = `${ANTD_PICKER_DROPDOWN}, ${ANTD_CALENDAR_CONTAINER}, ${ANTD_PERIOD_DROPDOWN}`;
  var nowMs = () => typeof performance !== "undefined" ? performance.now() : Date.now();
  function safeMatches5(node, selector) {
    if (!node || typeof node.matches !== "function" || !selector) return false;
    try {
      return Boolean(node.matches(selector));
    } catch {
      return false;
    }
  }
  function safeClosest4(node, selector) {
    if (!node || typeof node.closest !== "function" || !selector) return null;
    try {
      return node.closest(selector);
    } catch {
      return null;
    }
  }
  function resolveAntdPrefixApi(node, env) {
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
  function antdCss(node, selector, env) {
    return resolveAntdPrefixApi(node, env)?.css?.(node, selector) ?? selector;
  }
  function antdHas(el, name, env) {
    const api = resolveAntdPrefixApi(el, env);
    if (api && typeof api.has === "function") return Boolean(api.has(el, name));
    return Boolean(el?.classList?.contains?.(name));
  }
  function antdRefresh(node, env) {
    resolveAntdPrefixApi(node, env)?.prefixes?.(node, { fresh: true });
  }
  function antdPeriodLabels(root, env) {
    if (!root || typeof root.querySelectorAll !== "function") return [];
    return Array.from(root.querySelectorAll(antdCss(root, ANTD_PERIOD_LABEL, env))).filter((label) => label.parentElement === root);
  }
  function isAntdPeriodRoot(root, env) {
    return Boolean(
      root && safeMatches5(root, antdCss(root, ANTD_PERIOD_PICKER, env)) && antdPeriodLabels(root, env).length === 2
    );
  }
  function periodText(label) {
    const text = trimText(label?.textContent).replace(/\s+/g, "");
    return /^\d{4}-\d{2}$/.test(text) ? text : "";
  }
  function antdPeriodRoot(entry, env) {
    const root = entry?.root;
    return isAntdPeriodRoot(root, env) ? root : null;
  }
  function antdPeriodShown(entry, env) {
    const root = antdPeriodRoot(entry, env);
    if (!root) return "";
    const index = (entry?.binding?.rangePart || entry?.rangePart) === "结束" ? 1 : 0;
    return periodText(antdPeriodLabels(root, env)[index]);
  }
  function isAntdDateDisabled(root, node, env) {
    if (isDisabledControl(root) || isDisabledControl(node)) return true;
    const disabledSel = antdCss(root, ".ant-picker-disabled, .ant-calendar-picker-disabled, .ant-date-picker-disabled", env);
    if (safeMatches5(root, disabledSel) || Boolean(safeClosest4(node, disabledSel))) return true;
    const inputs = Array.from(root.querySelectorAll('input:not([type="hidden"])'));
    return inputs.length > 0 && inputs.every((input) => input.disabled || antdHas(input, "ant-input-disabled", env));
  }
  function isAntdDatePopup(popup, env) {
    if (!isElementNode(popup)) return false;
    if (antdHas(popup, ANTD_PICKER_DROPDOWN_HIDDEN, env)) return false;
    return safeMatches5(popup, antdCss(popup, ANTD_DATE_POPUP_CONTAINERS, env));
  }
  function isAntdCalendarFollowsTyping(input) {
    if (!input?.classList) return false;
    return Array.from(input.classList).some((token) => {
      const prefix = /^([A-Za-z][\w-]*)-calendar-input$/.exec(token)?.[1];
      return Boolean(prefix && safeClosest4(input, `.${prefix}-calendar`));
    });
  }
  function detectAntdDate(node, env = {}) {
    if (!isElementNode(node)) return null;
    if (isForbiddenControl(node, { includeDisabled: false })) return null;
    if (safeClosest4(node, antdCss(node, ANTD_DATE_POPUP_CONTAINERS, env))) return null;
    const periodCandidate = safeClosest4(node, antdCss(node, ANTD_PERIOD_PICKER, env));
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
    const pickerRoot = safeClosest4(node, antdCss(node, ANTD_PICKER_SELECTOR, env));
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
    const calendarRoot = safeClosest4(node, antdCss(node, ANTD_CALENDAR_PICKER, env));
    if (calendarRoot) {
      const rangeInputSel = antdCss(calendarRoot, ANTD_CALENDAR_RANGE_INPUT, env);
      const isRange = safeMatches5(node, rangeInputSel) || Boolean(calendarRoot.querySelector(rangeInputSel));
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
  function readAntdDate(detection, env = {}) {
    const root = detection?.root;
    if (!root?.isConnected) return null;
    if (detection.pickerType === "period" || isAntdPeriodRoot(root, env)) {
      return antdPeriodLabels(root, env).map(periodText).filter(Boolean);
    }
    const inputs = Array.from(root.querySelectorAll('input:not([type="hidden"])'));
    return inputs.map((input) => trimText(input.value)).filter(Boolean);
  }
  function leaveAntdPicker(el, blurFn) {
    if (!el) return;
    let left = false;
    const seen = () => {
      left = true;
    };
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
  async function antDatePick(ctx, raw, popup, h, range = false, env) {
    const find = (node, selector) => node.querySelector(antdCss(node, selector, env));
    const helpers = h.helpers;
    const timeoutMs = h.timeoutMs ?? 2e3;
    if (popup.querySelectorAll(antdCss(popup, ".ant-picker-panel", env)).length !== (range ? 2 : 1)) {
      return { reason: "unsupported_control" };
    }
    const mode = find(popup, ".ant-picker-month-panel") ? "month" : find(popup, ".ant-picker-year-panel") ? "year" : "date";
    const expected = mode === "year" ? String(helpers?.numericDateText?.(raw) ?? raw).match(/^\s*(\d{4})(?:年|\b)/)?.[1] : helpers?.normalizeDateValue?.(raw, mode);
    if (!expected || !(mode === "year" ? /^\d{4}$/ : mode === "month" ? /^\d{4}-\d{2}$/ : /^\d{4}-\d{2}-\d{2}$/).test(expected)) {
      return { reason: "invalid_date" };
    }
    const year = Number(expected.slice(0, 4));
    if (year < 1900 || year > 2100) return { reason: "invalid_date" };
    const take = async (node, committing = false) => {
      if (!node || node.disabled || safeClosest4(node, antdCss(node, ".ant-picker-cell-disabled", env))) {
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
        const why2 = await take(cell, mode === "year");
        if (why2) return { reason: why2 };
        selected = true;
        break;
      }
      const years = Array.from(panel.querySelectorAll("td[title]")).map((node) => Number(node.title)).filter(Number.isFinite);
      if (!years.length) return { reason: "selection_not_committed" };
      const previous = panel.textContent;
      const navSel = year < Math.min(...years) ? ".ant-picker-header-super-prev-btn" : ".ant-picker-header-super-next-btn";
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
        () => find(popup, `.ant-picker-date-panel td.ant-picker-cell-in-view[title="${expected}"]`) || find(popup, `.ant-picker-date-panel td[title="${expected}"]`),
        Boolean
      );
      if (day.reason) return { reason: day.reason };
      const why = await take(day.value, true);
      if (why) return { reason: why };
    }
    return { expected, mode };
  }
  async function antDate(ctx, raw, h, env) {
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
    }, (popup2) => Boolean(popup2));
    if (opened.reason) return { reason: opened.reason };
    const popup = opened.value;
    ctx.observed = { library: "antd", popupRole: "calendar" };
    const timed = Boolean(popup.querySelector(antdCss(popup, ".ant-picker-time-panel", env)));
    const range = Boolean(safeClosest4(ctx.el, antdCss(ctx.el, ANTD_PICKER_RANGE_SELECTOR, env)));
    const picked = timed ? { reason: "unsupported_control", typeText: !range } : await antDatePick(ctx, raw, popup, h, false, env).catch(() => ({ reason: "operation_failed" }));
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
  async function antRange(ctx, want, boxes, h, deps = {}, env) {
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
            const shown = popup && h.visible(popup) ? popup : added.length === 1 ? added[0] : ctx.alreadyOpen && all.length === 1 ? all[0] : null;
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
  async function pickAntdPeriod(ctx, raw, h, deps = {}, env) {
    const root = antdPeriodRoot(ctx.entry, env);
    if (!root) return { reason: "unsupported_control" };
    const doc = root.ownerDocument;
    const leaveCalendar = deps.leaveCalendar;
    const label = (index) => antdPeriodLabels(antdPeriodRoot(ctx.entry, env) || root, env)[index];
    const own = (ctx.entry.binding?.rangePart || ctx.entry.rangePart) === "结束" ? 1 : 0;
    const other = 1 - own;
    const part = (index) => index ? "结束" : "开始";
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
    const panels = () => Array.from(doc.querySelectorAll(antdCss(doc, ANTD_PERIOD_DROPDOWN, env))).filter((layer) => h.visible(layer) && layer.querySelector(antdCss(layer, ".ant-date-picker-period-month-panel", env)));
    const lists = (layer) => Array.from(layer.querySelectorAll(antdCss(layer, ".ant-date-picker-period-month-panel-list", env)));
    const itemIn = (list, text) => Array.from(list?.querySelectorAll(antdCss(list, ".ant-date-picker-period-month-panel-list-item", env)) || []).filter((item) => trimText(item.textContent) === text);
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
        const reason2 = h.click(label(index), ctx);
        if (reason2) return { reason: reason2 };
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
      const next = index === 0 ? await h.waitUntil(
        ctx,
        doc.documentElement,
        () => {
          const open = panels();
          return Date.now() - pickedAt >= 200 && open.length === 1 ? open[0] : null;
        },
        Boolean,
        600
      ) : { reason: "none" };
      autoOpened = next.reason ? null : next.value;
    }
    if (typeof leaveCalendar === "function") {
      for (const layer of panels()) await leaveCalendar(ctx, ctx.el, root, layer, h);
    }
    return { accepted: () => periodText(label(own)) === want[own] };
  }

  // src/controls/drivers/antd.js
  var ANTD_CASCADERS = ".ant-cascader, .ant-cascader-picker";
  var ANTD_SELECT_ROOT = ".ant-select, .ant-tree-select";
  var ANTD_ROOTS = `${ANTD_SELECT_ROOT}, ${ANTD_CASCADERS}`;
  var ANTD_POPUP_SHELLS = ".ant-select-dropdown, .ant-select-tree-dropdown, .ant-cascader-dropdown";
  var ANTD_POPUPS = `${ANTD_POPUP_SHELLS}, .ant-cascader-menus`;
  var ANTD_FLOATING_LAYERS = `${ANTD_DATE_FLOATING_LAYERS}, .ant-cascader-menus`;
  var ANTD_OPTION_SELECTOR = ".ant-select-item-option";
  var ANTD_OPTION_LABEL_SELECTOR = ".ant-select-item-option-content";
  var ANTD_DISABLED_ROOT_SELECTOR = ".ant-select-disabled, .ant-cascader-disabled";
  var ANTD_DISABLED_OPTION_SELECTOR = ".ant-select-item-option-disabled, .ant-cascader-menu-item-disabled, .ant-select-tree-checkbox-disabled";
  var ANTD_RADIO_WRAPPER_SELECTOR = "label.ant-radio-wrapper, label.ant-radio-button-wrapper";
  var ANTD_RADIO_GROUP_SELECTOR = ".ant-radio-group";
  var ANTD_RADIO_WAIT_MS = 800;
  var ANTD_DIALOG_SELECTORS = ".ant-modal-wrap, .ant-modal, .ant-drawer";
  var ANTD_MODAL_SELECTORS = ".ant-modal-wrap, .ant-modal, .ant-modal-confirm, .ant-drawer-open";
  var ANTD_MODAL_TITLE_SELECTOR = ".ant-modal-title";
  var ANTD_DIALOG_CLOSE_SELECTOR = ".ant-modal-close";
  var ANTD_TABS_TAB_SELECTOR = ".ant-tabs-tab";
  var ANTD_TABS_ACTIVE_DISABLED_SELECTOR = ".ant-tabs-tab-active, .ant-tabs-tab-disabled";
  var ANTD_SPIN_SELECTOR = ".ant-spin-spinning";
  var ANTD_EMPTY_SELECTOR = ".ant-empty";
  var ANTD_MULTIPLE_ROOT_SELECTOR = ".ant-select-multiple";
  var ANTD_MULTIPLE_OVERFLOW_SELECTOR = ".ant-select-selection-overflow, .ant-select-selection--multiple";
  var ANTD_CASCADER_MENU_SELECTOR = ".ant-cascader-menu";
  var ANTD_CASCADER_ITEM_SELECTOR = ".ant-cascader-menu-item";
  var ANTD_ALL_POPUPS = `${ANTD_POPUPS}, ${ANTD_DATE_POPUP_CONTAINERS}`;
  var ANTD_CALENDAR_DISABLED_CELL = ".disabled, .ant-picker-cell-disabled, .ant-calendar-disabled-cell";
  var CSSINJS_TOKEN = /^css-(?:dev-only-do-not-override-|var-)?[a-z0-9]{3,}$/i;
  var DEFAULT_COLLAPSED_TAG = /^\+\s*\d+\s*(?:\.\.\.|…)?$/;
  var ANTD_EMPTY_QUIET_MS = 400;
  function isRadioInput(node) {
    return isElementNode(node) && node.tagName.toUpperCase() === "INPUT" && String(node.type || "").toLowerCase() === "radio";
  }
  function antdAutoComplete(info, env) {
    return Boolean(
      info?.library === "antd" && !info.cascade && safeMatches5(info.root, antdCss(info.root, ".ant-select-auto-complete, .ant-select-combobox", env))
    );
  }
  function isAntdTreePopup(popup, info, env) {
    if (!popup || info?.library !== "antd") return false;
    const selector = antdCss(popup, ".ant-select-tree-dropdown, .ant-select-tree", env);
    return safeMatches5(popup, selector) || Boolean(popup.querySelector?.(selector));
  }
  function antdSelectTrigger(info, env) {
    if (info?.cascade) return info.el;
    return info?.root?.querySelector?.(
      antdCss(info.root, ".ant-select-selector, .ant-select-content, .ant-select-selection", env)
    ) || info?.root;
  }
  function antdIsSearchableRoot(root, env) {
    return safeMatches5(root, antdCss(root, ".ant-select-show-search", env));
  }
  function antdIsEmptyPopup(popup, env) {
    return safeMatches5(popup, antdCss(popup, ".ant-select-dropdown--empty", env));
  }
  function antdCascaderActive(node, env) {
    return safeMatches5(node, antdCss(node, ".ant-cascader-menu-item-active", env));
  }
  function antdMultiTags(root, isCollapsedTag = null, env, shown = defaultShown) {
    if (!root?.isConnected) return null;
    const collapsed = isCollapsedTag || ((tag) => !tag.remove && DEFAULT_COLLAPSED_TAG.test(tag.text));
    const rest = root.querySelector(antdCss(root, ".ant-select-selection-overflow-item-rest, .ant-select-content-item-rest", env));
    const css = rest?.ownerDocument?.defaultView?.getComputedStyle?.(rest);
    if (rest && !rest.hidden && css?.display !== "none" && css?.visibility !== "hidden" && parseFloat(css?.opacity ?? "1") !== 0 && /^\+\s*\d/.test(trimText(rest.textContent))) {
      return null;
    }
    const tagSelector = antdCss(
      root,
      ".ant-select-selection-overflow-item:not(.ant-select-selection-overflow-item-suffix):not(.ant-select-selection-overflow-item-rest) .ant-select-selection-item, .ant-select-content-item:not(.ant-select-content-item-suffix):not(.ant-select-content-item-rest) .ant-select-selection-item, .ant-select-selection__choice",
      env
    );
    const tags = Array.from(root.querySelectorAll(tagSelector), (node) => ({
      node,
      text: visibleLabelText(node.querySelector(antdCss(node, ".ant-select-selection-item-content, .ant-select-selection__choice__content", env)) || node, shown),
      remove: node.querySelector(antdCss(node, ".ant-select-selection-item-remove, .ant-select-selection__choice__remove", env))
    })).filter((tag) => tag.text);
    return tags.some(collapsed) ? null : tags;
  }
  function antdSelectedValues(root, el, { cascade = false, multiple = false, shown = defaultShown, collapsedTag = null } = {}, env) {
    if (!root?.isConnected) return null;
    if (multiple && !cascade) {
      const tags = antdMultiTags(root, collapsedTag, env, shown);
      return tags ? tags.map((tag) => tag.text) : null;
    }
    if (!cascade && safeMatches5(root, antdCss(root, ".ant-select-auto-complete, .ant-select-combobox", env))) {
      const text = trimText(el?.tagName === "INPUT" ? el.value : "");
      return text ? [text] : [];
    }
    const selector = antdCss(
      root,
      `.ant-select-selection-item, .ant-select-selection-selected-value${cascade ? ", .ant-cascader-picker-label" : ""}`,
      env
    );
    const values = Array.from(root.querySelectorAll(selector)).filter(shown).map((node) => visibleLabelText(node, shown)).filter(Boolean);
    if (!multiple && !values.length) {
      const content = root.querySelector(antdCss(root, ":scope > .ant-select-content", env));
      const contentText = content && shown(content) ? visibleLabelText(content, shown, antdCss(content, "input, .ant-select-placeholder", env)) : "";
      if (contentText) values.push(contentText);
    }
    if (values.length) {
      return cascade ? values.join(" / ").split(/\s*(?:\/|>|→)\s*/).filter(Boolean) : values;
    }
    return [];
  }
  function antdSelectLoading(popup, env, root = null) {
    const selector = antdCss(popup, `${ANTD_SPIN_SELECTOR}, [aria-busy="true"]`, env);
    return [popup, root].some((layer) => layer && (safeMatches5(layer, selector) || Array.from(layer.querySelectorAll(selector)).some(defaultShown)));
  }
  function createAntdEmptyWait(tracker) {
    let emptySince = null;
    return (empty) => {
      if (tracker.sawLoading()) return tracker.settledAfterLoading(empty);
      if (!empty) {
        emptySince = null;
        return false;
      }
      const now = Date.now();
      emptySince ??= now;
      return now - emptySince >= ANTD_EMPTY_QUIET_MS;
    };
  }
  function antdEmptyMarker(popup, env) {
    const selector = antdCss(popup, ".ant-select-tree-empty, .ant-empty", env);
    return Array.from(popup.querySelectorAll(selector)).find(
      (node) => !safeClosest4(node, '[role="option"]') && defaultShown(node)
    );
  }
  function antdNotFound(popup, nodes, genericEmpty, env) {
    if (!nodes.length) {
      return !antdSelectLoading(popup, env) && Boolean(antdIsEmptyPopup(popup, env) || antdEmptyMarker(popup, env));
    }
    if (antdIsEmptyPopup(popup, env)) return true;
    const only = nodes.length === 1 ? nodes[0] : null;
    const text = trimText(only?.textContent);
    return Boolean(
      only && safeMatches5(only, antdCss(only, '[aria-disabled="true"], .ant-select-dropdown-menu-item-disabled', env)) && (only.querySelector(antdCss(only, ".ant-empty, .ant-spin", env)) || !text || Boolean(genericEmpty?.test?.(text)))
    );
  }
  function antdTreeOptionNodes(popup, env) {
    return Array.from(popup.querySelectorAll(antdCss(popup, 'li[role="treeitem"], .ant-select-tree-treenode', env)));
  }
  function antdTreeOptions(popup, nodes, h, env) {
    const visible = typeof h?.visible === "function" ? h.visible : defaultShown;
    const treeItemSel = antdCss(popup, 'li[role="treeitem"], .ant-select-tree-treenode', env);
    const ownPart = (node, sel) => Array.from(node.querySelectorAll(antdCss(node, sel, env))).find((el) => safeClosest4(el, treeItemSel) === node) || null;
    const hasCheckboxes = Boolean(popup.querySelector(antdCss(popup, ".ant-select-tree-checkbox", env)));
    const mapped = [];
    for (const node of nodes) {
      const title = ownPart(node, ".ant-select-tree-title");
      const wrapper = ownPart(node, ".ant-select-tree-node-content-wrapper");
      const labelEl = title || wrapper;
      if (!labelEl || !visible(labelEl)) continue;
      const text = visibleLabelText(labelEl, visible);
      if (!text) continue;
      const checkbox = ownPart(node, ".ant-select-tree-checkbox");
      const switcher = ownPart(node, ".ant-select-tree-switcher");
      const childTree = ownPart(node, '.ant-select-tree-child-tree, [role="group"]');
      const isBranch = Boolean(
        childTree || switcher && !antdHas(switcher, "ant-select-tree-switcher-noop", env) && !antdHas(node, "ant-select-tree-treenode-switcher-noop", env)
      );
      const checkboxVisible = Boolean(checkbox && visible(checkbox));
      const checkboxDisabled = Boolean(
        checkbox && (checkbox.getAttribute("aria-disabled") === "true" || antdHas(checkbox, "ant-select-tree-checkbox-disabled", env))
      );
      const nodeDisabled = node.getAttribute("aria-disabled") === "true" || antdHas(node, "ant-select-tree-treenode-disabled", env) || antdHas(node, "ant-select-tree-treenode-checkbox-disabled", env) || Boolean(wrapper && (wrapper.getAttribute("aria-disabled") === "true" || antdHas(wrapper, "ant-select-tree-node-content-wrapper-disabled", env))) || Boolean(node.disabled);
      const disabled = nodeDisabled || checkboxDisabled || isBranch && (hasCheckboxes && !checkboxVisible || !wrapper && !checkboxVisible);
      const target = checkboxVisible && !checkboxDisabled ? checkbox : wrapper || title || node;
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
    return mapped.map((item) => !item.leaf && !item.disabled && leafTexts.has(trimText(item.text)) ? { ...item, disabled: true } : item);
  }
  function antdTreeOptionMarked(option, env) {
    const node = option?.node;
    if (!node) return false;
    if (antdHas(node, "ant-select-tree-treenode-checkbox-checked", env) || antdHas(node, "ant-select-tree-treenode-selected", env)) return true;
    if (option.checkbox && (option.checkbox.getAttribute("aria-checked") === "true" || antdHas(option.checkbox, "ant-select-tree-checkbox-checked", env))) return true;
    if (option.wrapper && (option.wrapper.getAttribute("aria-selected") === "true" || antdHas(option.wrapper, "ant-select-tree-node-selected", env))) return true;
    return false;
  }
  function antdLibraryVersion(root, env) {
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
      const tokens = [root, ...root.querySelectorAll("[class]")].slice(0, 20).flatMap((node) => String(node.getAttribute("class") || "").split(/\s+/));
      return tokens.some((token) => CSSINJS_TOKEN.test(token)) ? "antd5" : "antd4";
    }
    return has(antdCss(root, ".ant-select-selection, .ant-cascader-picker-label", env)) || safeMatches5(root, antdCss(root, ".ant-cascader-picker", env)) ? "antd3" : "";
  }
  function antdClickTargetState(el, env) {
    const treeNode = safeClosest4(el, antdCss(el, 'li[role="treeitem"], .ant-select-tree-treenode', env));
    let ariaDisabled = false;
    if (!treeNode) {
      ariaDisabled = Boolean(safeClosest4(el, '[aria-disabled="true"]'));
    } else {
      for (let current = el; current; current = current.parentElement) {
        if (current.getAttribute?.("aria-disabled") === "true") {
          ariaDisabled = true;
          break;
        }
        if (current === treeNode) break;
      }
    }
    const disabled = ariaDisabled || Boolean(safeClosest4(el, antdCss(el, ANTD_DISABLED_OPTION_SELECTOR, env))) || Boolean(treeNode && antdHas(treeNode, "ant-select-tree-treenode-disabled", env));
    return { treeNode, disabled };
  }
  function antdRadioPrefix(wrapper) {
    const classes = String(wrapper?.getAttribute?.("class") || "").split(/\s+/);
    const token = classes.find((cls) => /^[A-Za-z][\w-]*-radio(?:-button)?-wrapper$/.test(cls));
    return token ? token.slice(0, token.indexOf("-radio")) : "";
  }
  function antdRadioWrapper(node, env) {
    if (!isRadioInput(node) || typeof node.closest !== "function") return null;
    const matched = safeClosest4(node, antdCss(node, ANTD_RADIO_WRAPPER_SELECTOR, env));
    if (matched) return matched;
    const label = safeClosest4(node, "label");
    const prefix = antdRadioPrefix(label);
    if (!label || !prefix) return null;
    const hasInputMarker = node.classList?.contains(`${prefix}-radio-input`) || node.classList?.contains(`${prefix}-radio-button-input`) || Boolean(safeClosest4(node, `.${prefix}-radio, .${prefix}-radio-button`));
    return hasInputMarker ? label : null;
  }
  function isAntdRadioWrapperChecked(wrapper, env) {
    if (!wrapper) return false;
    if (antdHas(wrapper, "ant-radio-wrapper-checked", env) || antdHas(wrapper, "ant-radio-button-wrapper-checked", env)) return true;
    return String(wrapper.getAttribute?.("class") || "").split(/\s+/).some((cls) => /^[A-Za-z][\w-]*-radio(?:-button)?-wrapper-checked$/.test(cls));
  }
  function isAntdRadioWrapperDisabled(wrapper, env) {
    if (!wrapper) return false;
    if (antdHas(wrapper, "ant-radio-wrapper-disabled", env) || antdHas(wrapper, "ant-radio-button-wrapper-disabled", env)) return true;
    return String(wrapper.getAttribute?.("class") || "").split(/\s+/).some((cls) => /^[A-Za-z][\w-]*-radio(?:-button)?-wrapper-disabled$/.test(cls));
  }
  function findAntdRadioFallbackTarget(wrapper, chosen, env) {
    if (!wrapper || wrapper.tagName !== "LABEL" || !wrapper.isConnected || !wrapper.contains(chosen)) return null;
    if (wrapper.control !== chosen) return null;
    const inputs = Array.from(wrapper.querySelectorAll("input"));
    if (inputs.length !== 1 || inputs[0] !== chosen) return null;
    const candidates = Array.from(wrapper.children).filter(
      (child) => child.tagName === "SPAN" && !child.contains(chosen) && !antdHas(child, "ant-radio", env) && !antdHas(child, "ant-radio-button", env) && !String(child.getAttribute?.("class") || "").split(/\s+/).some((cls) => /^[A-Za-z][\w-]*-radio(?:-button)?$/.test(cls)) && !child.querySelector("input, select, textarea, button, a[href]") && trimText(child.textContent).length > 0
    );
    if (candidates.length === 1) {
      let target = candidates[0];
      while (target.children.length === 1 && target.firstElementChild?.tagName === "SPAN" && !Array.from(target.childNodes).some((node) => node.nodeType === 3 && trimText(node.data)) && trimText(target.firstElementChild.textContent).length > 0) {
        target = target.firstElementChild;
      }
      return target;
    }
    if (!wrapper.querySelector("select, textarea, button, a[href]") && Array.from(wrapper.childNodes).some((node) => node.nodeType === 3 && trimText(node.data).length > 0)) {
      return wrapper;
    }
    return null;
  }
  function isAntdSelectDisabled(root, node, env) {
    if (isDisabledControl(root) || isDisabledControl(node)) return true;
    const disabledSel = antdCss(root, ANTD_DISABLED_ROOT_SELECTOR, env);
    if (safeMatches5(root, disabledSel) || Boolean(safeClosest4(node, disabledSel))) return true;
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
    const narrowest = candidates.find(
      (candidate) => candidates.every((other) => other === candidate || other.root !== candidate.root && other.root.contains(candidate.root))
    );
    return narrowest || candidates[0];
  }
  var antdDriver = Object.freeze({
    id: "antd",
    kinds: Object.freeze(["custom-select", "cascader", "date", "radio"]),
    tier: EVIDENCE_TIERS.OWNED,
    detect(node, env = {}) {
      if (!isElementNode(node)) return null;
      if (isForbiddenControl(node, { includeDisabled: false })) return null;
      if (safeClosest4(node, antdCss(node, ANTD_ALL_POPUPS, env))) return null;
      const candidates = [];
      const dateDetection = detectAntdDate(node, env);
      if (dateDetection) candidates.push(dateDetection);
      const selectRoot = safeClosest4(node, antdCss(node, ANTD_ROOTS, env));
      if (selectRoot) {
        const isCascader = safeMatches5(selectRoot, antdCss(selectRoot, ANTD_CASCADERS, env));
        const combo = safeMatches5(selectRoot, '[role="combobox"]') ? selectRoot : selectRoot.querySelector('[role="combobox"]');
        const multiple = Boolean(
          combo?.getAttribute?.("aria-multiselectable") === "true" || safeMatches5(selectRoot, antdCss(selectRoot, ".ant-select-multiple, .ant-select-tags", env)) || Boolean(selectRoot.querySelector(antdCss(selectRoot, ".ant-select-selection-overflow, .ant-select-selection--multiple", env)))
        );
        candidates.push({
          root: selectRoot,
          kind: isCascader ? "cascader" : "custom-select",
          evidence: "owned-structure",
          disabled: isAntdSelectDisabled(selectRoot, node, env),
          multiple
        });
      }
      const radioWrapper = safeClosest4(node, antdCss(node, ANTD_RADIO_WRAPPER_SELECTOR, env));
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
        pickerType: isDate ? detection.pickerType || "antd" : "",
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
      return isAntdDatePopup(popup, env) || safeMatches5(popup, antdCss(popup, ANTD_POPUPS, env));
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

  // src/controls/drivers/element.js
  var element_exports = {};
  __export(element_exports, {
    ELEMENT_AUTOCOMPLETE_ROOT: () => ELEMENT_AUTOCOMPLETE_ROOT,
    ELEMENT_CALENDAR_DISABLED_CELL: () => ELEMENT_CALENDAR_DISABLED_CELL,
    ELEMENT_CASCADER_LABEL_SELECTOR: () => ELEMENT_CASCADER_LABEL_SELECTOR,
    ELEMENT_CASCADER_MENU_SELECTOR: () => ELEMENT_CASCADER_MENU_SELECTOR,
    ELEMENT_CASCADER_NODE_SELECTOR: () => ELEMENT_CASCADER_NODE_SELECTOR,
    ELEMENT_CASCADER_ROOT: () => ELEMENT_CASCADER_ROOT,
    ELEMENT_DATE_PANEL: () => ELEMENT_DATE_PANEL,
    ELEMENT_DATE_PICKER_SELECTOR: () => ELEMENT_DATE_PICKER_SELECTOR,
    ELEMENT_DIALOG_CLOSE_SELECTOR: () => ELEMENT_DIALOG_CLOSE_SELECTOR,
    ELEMENT_DIALOG_SELECTORS: () => ELEMENT_DIALOG_SELECTORS,
    ELEMENT_FLOATING_LAYERS: () => ELEMENT_FLOATING_LAYERS,
    ELEMENT_MODAL_SELECTORS: () => ELEMENT_MODAL_SELECTORS,
    ELEMENT_OPTION_SELECTOR: () => ELEMENT_OPTION_SELECTOR,
    ELEMENT_POPUP_SHELLS: () => ELEMENT_POPUP_SHELLS,
    ELEMENT_ROOTS: () => ELEMENT_ROOTS,
    ELEMENT_SELECT_ROOT: () => ELEMENT_SELECT_ROOT,
    ELEMENT_SELECT_WRAPPER: () => ELEMENT_SELECT_WRAPPER,
    ELEMENT_STRICT_RADIO_SELECTOR: () => ELEMENT_STRICT_RADIO_SELECTOR,
    ELEMENT_VIRTUAL_LIST_SELECTOR: () => ELEMENT_VIRTUAL_LIST_SELECTOR,
    elementCascadeChecked: () => elementCascadeChecked,
    elementCascaderActive: () => elementCascaderActive,
    elementCascaderStrictRadio: () => elementCascaderStrictRadio,
    elementDriver: () => elementDriver,
    elementIsSearchable: () => elementIsSearchable,
    elementLibraryVersion: () => elementLibraryVersion,
    elementMultiTags: () => elementMultiTags,
    elementSelectEmpty: () => elementSelectEmpty,
    elementSelectLoading: () => elementSelectLoading,
    elementSelectOptionNodes: () => elementSelectOptionNodes,
    elementSelectTrigger: () => elementSelectTrigger,
    elementSelectedValues: () => elementSelectedValues,
    hasElementCascaderHoverZone: () => hasElementCascaderHoverZone,
    hasOpenElementPopup: () => hasOpenElementPopup,
    hoverElementTrigger: () => hoverElementTrigger,
    isElementCascaderBranch: () => isElementCascaderBranch,
    isElementCascaderStrictRadioInput: () => isElementCascaderStrictRadioInput,
    isElementDateDisabled: () => isElementDateDisabled,
    isElementDateEditor: () => isElementDateEditor,
    isElementMultiplePopup: () => isElementMultiplePopup,
    isElementSelectDisabled: () => isElementSelectDisabled,
    parseElementCalendarView: () => parseElementCalendarView,
    pressElementTabCommit: () => pressElementTabCommit
  });
  var ELEMENT_SELECT_ROOT = ".el-select, .el-select-v2";
  var ELEMENT_SELECT_WRAPPER = ".el-select__wrapper";
  var ELEMENT_CASCADER_ROOT = ".el-cascader";
  var ELEMENT_ROOTS = `${ELEMENT_SELECT_ROOT}, ${ELEMENT_CASCADER_ROOT}`;
  var ELEMENT_DATE_PICKER_SELECTOR = ".el-date-editor";
  var ELEMENT_POPUP_SHELLS = ".el-select__popper, .el-select-dropdown, .el-cascader__dropdown";
  var ELEMENT_DATE_PANEL = ".el-picker-panel";
  var ELEMENT_FLOATING_LAYERS = `.el-popper, ${ELEMENT_DATE_PANEL}, .el-autocomplete-suggestion`;
  var ELEMENT_OPTION_SELECTOR = ".el-select-dropdown__item";
  var ELEMENT_CASCADER_MENU_SELECTOR = ".el-cascader-menu";
  var ELEMENT_CASCADER_NODE_SELECTOR = ".el-cascader-node";
  var ELEMENT_CASCADER_LABEL_SELECTOR = ".el-cascader-node__label";
  var ELEMENT_VIRTUAL_LIST_SELECTOR = ".el-vl__wrapper";
  var ELEMENT_DIALOG_SELECTORS = ".el-dialog__wrapper, .el-dialog, .el-overlay, .el-drawer__wrapper, .el-drawer, .el-message-box__wrapper";
  var ELEMENT_MODAL_SELECTORS = ".el-dialog__wrapper, .el-overlay-dialog, .el-message-box__wrapper";
  var ELEMENT_DIALOG_CLOSE_SELECTOR = ".el-dialog__headerbtn";
  var ELEMENT_AUTOCOMPLETE_ROOT = ".el-autocomplete";
  var ELEMENT_STRICT_RADIO_SELECTOR = '.el-cascader-node.is-selectable > .el-radio input.el-radio__original[type="radio"]';
  var ELEMENT_CALENDAR_DISABLED_CELL = ".disabled, .is-disabled";
  var ELEMENT_POPUP_CONTAINERS = `${ELEMENT_POPUP_SHELLS}, ${ELEMENT_DATE_PANEL}, .el-popper, .el-autocomplete-suggestion`;
  var ELEMENT_DISABLED_SELECT_ANCESTOR = ".el-select--disabled, .el-select__wrapper.is-disabled, .el-cascader.is-disabled, .el-input.is-disabled";
  var DEFAULT_COLLAPSED_TAG2 = /^\+\s*\d+\s*(?:\.\.\.|…)?$/;
  var ELEMENT_LOADING_TEXT = /^(?:(?:正在|努力)?(?:加载|搜索|查询|获取|检索)中?(?:[，,、\s]*请稍[候后])?|(?:loading|searching|fetching)(?:\s+(?:data|options|results))?)\s*(?:\.{0,3}|…)?$/i;
  var ELEMENT_EMPTY_TEXT = /^(?:无匹配数据|无数据|暂无数据|没有数据|暂无搜索结果|暂无匹配(?:数据|结果)?|no\s+matching\s+data|no\s+data|no\s+results?)$/i;
  var ELEMENT_EMPTY_SELECTOR = ".el-select-dropdown__empty";
  var ELEMENT_LOADING_SELECTOR = ".is-loading, .el-icon-loading, .el-select-dropdown__loading";
  var ELEMENT_LIST_SELECTOR = ".el-select-dropdown__list";
  var ELEMENT_CUSTOM_ITEM_SELECTOR = ':scope > li, :scope > [class*="item" i]';
  var ELEMENT_SKIP_CUSTOM_ITEM = '.el-select-dropdown__empty, .el-select-group__title, .el-select-group__wrap, .is-disabled, [aria-disabled="true"], [role="heading" i], [role="presentation" i], [role="none" i], [role="separator" i], [role="group" i], [role="status" i], [role="alert" i], [role="progressbar" i]';
  var ELEMENT_STRUCTURAL_CLASS = /(?:^|[-_])(?:header|footer|title|heading|divider|separator|empty|loading)(?:$|[-_])/i;
  var closedPlaceholder = /* @__PURE__ */ new WeakMap();
  function safeMatches6(node, selector) {
    if (!node || typeof node.matches !== "function" || !selector) return false;
    try {
      return Boolean(node.matches(selector));
    } catch {
      return false;
    }
  }
  function safeClosest5(node, selector) {
    if (!node || typeof node.closest !== "function" || !selector) return null;
    try {
      return node.closest(selector);
    } catch {
      return null;
    }
  }
  function defaultShown4(node) {
    for (let current = node; current; current = current.parentElement) {
      if (current.hidden || current.getAttribute?.("aria-hidden") === "true") return false;
      const css = current.ownerDocument?.defaultView?.getComputedStyle?.(current);
      if (css && (css.display === "none" || css.visibility === "hidden")) return false;
    }
    return true;
  }
  function isElementDateEditor(node) {
    return Boolean(safeClosest5(node, ELEMENT_DATE_PICKER_SELECTOR));
  }
  function isElementDateDisabled(root, node) {
    if (isDisabledControl(root) || isDisabledControl(node)) return true;
    if (safeMatches6(root, ".is-disabled") || Boolean(safeClosest5(node, ".el-date-editor.is-disabled, .el-input.is-disabled, .el-range-editor.is-disabled"))) {
      return true;
    }
    if (root.querySelector?.(":scope > .el-input.is-disabled")) return true;
    const inputs = Array.from(root.querySelectorAll('input:not([type="hidden"])'));
    return inputs.length > 0 && inputs.every((input) => input.disabled);
  }
  function isElementSelectDisabled(root, node) {
    if (isDisabledControl(root) || isDisabledControl(node)) return true;
    if (safeMatches6(root, `${ELEMENT_DISABLED_SELECT_ANCESTOR}, .is-disabled`) || Boolean(safeClosest5(node, ELEMENT_DISABLED_SELECT_ANCESTOR))) {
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
    return detection.kind === "date" ? isElementDateDisabled(detection.root, detection.root) : isElementSelectDisabled(detection.root, detection.root);
  }
  function elementMultiTags(root, isCollapsedTag = null) {
    if (!root?.isConnected) return null;
    const collapsed = isCollapsedTag || ((tag) => !tag.remove && DEFAULT_COLLAPSED_TAG2.test(tag.text));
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
  function elementCascadeChecked(info) {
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
    if (leaf.getAttribute("aria-checked") === "true" || leaf.classList.contains("is-checked") || leaf.querySelector('input[type="radio"]:checked, .el-radio.is-checked')) {
      return true;
    }
    if (!leaf.classList.contains("is-active")) return false;
    const prefix = leaf.querySelector(":scope > .el-cascader-node__prefix");
    if (!prefix || prefix.classList.contains("is-loading") || prefix.querySelector(".is-loading")) return false;
    return prefix.classList.contains("el-icon-check") || prefix.matches("svg") || Boolean(prefix.querySelector("svg"));
  }
  function elementSelectedValues(info, { shown = defaultShown4, ownedPopup = null, collapsedTag = null, shownText: shownText2 = null, helpers = null } = {}) {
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
    if (!cascade && !values.length && info.combo?.getAttribute?.("aria-expanded") === "true") {
      const label = root.querySelector(".el-select__selected-item.el-select__placeholder.is-transparent");
      const text = label && shown(label) && trimText(label.textContent);
      const selected = text && typeof ownedPopup === "function" ? ownedPopup(info, shown)?.popup?.querySelectorAll('.el-select-dropdown__item.is-selected[aria-selected="true"]') : null;
      if (selected?.length === 1 && trimText(selected[0].textContent) === text) values.push(text);
    }
    if (values.length) {
      return cascade ? values.join(" / ").split(/\s*(?:\/|>|→)\s*/).filter(Boolean) : values;
    }
    if (!cascade && root.querySelector(ELEMENT_SELECT_WRAPPER)) return [];
    const value = el?.tagName === "INPUT" ? trimText(el.value) : el?.getAttribute?.("role") === "combobox" && typeof shownText2 === "function" ? shownText2(el, el, true) : "";
    if (!value || helpers?.isPlaceholderOption?.(value)) return [];
    return cascade ? value.split(/\s*(?:\/|>|→)\s*/).filter(Boolean) : [value];
  }
  function elementSelectTrigger(info) {
    if (info?.cascade) return info.el;
    return info?.root?.querySelector?.(`${ELEMENT_SELECT_WRAPPER}, .el-input`) || info?.root;
  }
  function hasOpenElementPopup(ctx, info, h, { popups, staleLayer } = {}) {
    if (info?.library !== "element" || !ctx?.popupsBeforeFocus || typeof popups !== "function") return false;
    const added = popups(info.el.ownerDocument, h.visible).filter(
      (node) => !ctx.popupsBeforeFocus.has(node) && (!staleLayer || !staleLayer(node, info))
    );
    return added.length === 1 && safeMatches6(added[0], ELEMENT_POPUP_SHELLS);
  }
  function hoverElementTrigger(ctx, info, trigger, h, isAlreadyOpen) {
    if (info?.library !== "element" || info.cascade) return null;
    const MouseEventCtor = info.el?.ownerDocument?.defaultView?.MouseEvent;
    if (typeof MouseEventCtor !== "function") return null;
    for (const node of /* @__PURE__ */ new Set([info.root, trigger])) {
      for (const type of ["mouseenter", "mouseover"]) {
        const reason = h.stop(ctx, true);
        if (reason) return reason;
        node.dispatchEvent(new MouseEventCtor(type, { bubbles: type === "mouseover" }));
      }
    }
    if (typeof isAlreadyOpen === "function" && isAlreadyOpen()) return "";
    return null;
  }
  function isElementMultiplePopup(popup) {
    return Boolean(
      popup && (safeMatches6(popup, ".el-select-dropdown.is-multiple") || popup.querySelector?.(".el-select-dropdown.is-multiple"))
    );
  }
  function elementIsSearchable(info, searchInput) {
    return Boolean(
      info?.library === "element" && searchInput && (info.root?.contains?.(searchInput) || Boolean(info.root?.querySelector?.(".el-select__wrapper.is-filterable")))
    );
  }
  function hasStructuralClass(node) {
    return String(node.getAttribute?.("class") || "").split(/\s+/).some((token) => ELEMENT_STRUCTURAL_CLASS.test(token));
  }
  function elementCustomListItems(popup, visible) {
    const lists = safeMatches6(popup, ELEMENT_LIST_SELECTOR) ? visible(popup) ? [popup] : [] : Array.from(popup.querySelectorAll(ELEMENT_LIST_SELECTOR)).filter(visible);
    const items = [];
    for (const list of lists) {
      for (const node of list.querySelectorAll(ELEMENT_CUSTOM_ITEM_SELECTOR)) {
        if (!visible(node) || safeMatches6(node, ELEMENT_SKIP_CUSTOM_ITEM) || hasStructuralClass(node) || node.querySelector?.(ELEMENT_EMPTY_SELECTOR)) {
          continue;
        }
        const text = trimText(node.textContent);
        if (!text || ELEMENT_LOADING_TEXT.test(text) || ELEMENT_EMPTY_TEXT.test(text)) continue;
        items.push(node);
      }
    }
    return items;
  }
  function elementSelectLoading(popup, h) {
    if (!popup?.isConnected) return false;
    const visible = typeof h?.visible === "function" ? h.visible : defaultShown4;
    if (Array.from(popup.querySelectorAll(ELEMENT_LOADING_SELECTOR)).some(visible)) return true;
    return Array.from(popup.querySelectorAll(ELEMENT_EMPTY_SELECTOR)).some(
      (node) => visible(node) && ELEMENT_LOADING_TEXT.test(trimText(node.textContent))
    );
  }
  function elementSelectEmpty(popup, h) {
    if (!popup?.isConnected || elementSelectLoading(popup, h)) return false;
    const visible = typeof h?.visible === "function" ? h.visible : defaultShown4;
    const empties = Array.from(popup.querySelectorAll(ELEMENT_EMPTY_SELECTOR)).filter(visible);
    if (!empties.length) return false;
    const hasStandard = Array.from(popup.querySelectorAll(`${ELEMENT_OPTION_SELECTOR}, [role="option"]`)).some(
      (node) => !safeMatches6(node, ELEMENT_EMPTY_SELECTOR) && visible(node)
    );
    if (hasStandard) return false;
    const texts = empties.map((node) => trimText(node.textContent)).filter(Boolean);
    return texts.some((text) => ELEMENT_EMPTY_TEXT.test(text));
  }
  function elementSelectOptionNodes(popup, h) {
    if (!popup?.isConnected) return [];
    const visible = typeof h?.visible === "function" ? h.visible : defaultShown4;
    const standard = Array.from(popup.querySelectorAll(ELEMENT_OPTION_SELECTOR)).filter(visible);
    if (standard.length) return standard;
    const aria = Array.from(popup.querySelectorAll('[role="option"]')).filter(visible);
    if (aria.length) return aria;
    if (elementSelectEmpty(popup, h) || elementSelectLoading(popup, h)) return [];
    return elementCustomListItems(popup, visible);
  }
  function elementCascaderActive(node) {
    return safeMatches6(node, ".el-cascader-node.is-active");
  }
  function isElementCascaderBranch(node) {
    return Boolean(
      node && (node.getAttribute?.("aria-haspopup") === "true" || Boolean(node.querySelector?.(":scope > .el-cascader-node__postfix")))
    );
  }
  function elementCascaderStrictRadio(node) {
    if (!node?.classList?.contains?.("is-selectable")) return null;
    return node.querySelector?.(':scope > .el-radio input.el-radio__original[type="radio"]') || null;
  }
  function isElementCascaderStrictRadioInput(el) {
    return safeMatches6(el, ELEMENT_STRICT_RADIO_SELECTOR);
  }
  function hasElementCascaderHoverZone(activation) {
    return Boolean(
      activation?.isConnected && activation.parentElement?.querySelector?.(":scope > .el-cascader-menu__hover-zone")
    );
  }
  function elementLibraryVersion(root) {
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
  function parseElementCalendarView(layer, h) {
    return parseCalendarView(layer, h, {
      disabledCellSelector: ELEMENT_CALENDAR_DISABLED_CELL
    });
  }
  function pressElementTabCommit(el) {
    const View = el?.ownerDocument?.defaultView;
    if (!View?.KeyboardEvent) return;
    for (const type of ["keydown", "keyup"]) {
      el.dispatchEvent(new View.KeyboardEvent(type, {
        key: "Tab",
        code: "Tab",
        keyCode: 9,
        which: 9,
        bubbles: true,
        cancelable: true
      }));
    }
  }
  function pickNarrowestCandidate2(candidates) {
    if (candidates.length === 0) return null;
    if (candidates.length === 1) return candidates[0];
    const narrowest = candidates.find(
      (candidate) => candidates.every((other) => other === candidate || other.root !== candidate.root && other.root.contains(candidate.root))
    );
    return narrowest || candidates[0];
  }
  var elementDriver = Object.freeze({
    id: "element",
    kinds: Object.freeze(["custom-select", "cascader", "date"]),
    tier: EVIDENCE_TIERS.OWNED,
    detect(node) {
      if (!isElementNode(node)) return null;
      if (isForbiddenControl(node, { includeDisabled: false })) return null;
      if (safeClosest5(node, ELEMENT_POPUP_CONTAINERS)) return null;
      const candidates = [];
      const dateRoot = safeClosest5(node, ELEMENT_DATE_PICKER_SELECTOR);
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
      const selectRoot = safeClosest5(node, ELEMENT_ROOTS) || safeClosest5(node, ELEMENT_SELECT_WRAPPER);
      if (selectRoot) {
        const isCascader = safeMatches6(selectRoot, ELEMENT_CASCADER_ROOT);
        const combo = safeMatches6(selectRoot, '[role="combobox"]') ? selectRoot : selectRoot.querySelector('[role="combobox"]');
        const multiple = Boolean(
          !isCascader && (combo?.getAttribute?.("aria-multiselectable") === "true" || safeMatches6(selectRoot, ".el-select--multiple") || Boolean(selectRoot.querySelector(".el-select__tags, .el-select__selection .el-tag")))
        );
        candidates.push({
          root: selectRoot,
          kind: isCascader ? "cascader" : "custom-select",
          evidence: "owned-structure",
          disabled: isElementSelectDisabled(selectRoot, node),
          multiple
        });
      }
      return pickNarrowestCandidate2(candidates);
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
        return inputs.map((input2) => trimText(input2.value)).filter(Boolean);
      }
      const input = root.querySelector('input:not([type="hidden"])');
      const combo = safeMatches6(root, '[role="combobox"]') ? root : root.querySelector('[role="combobox"]') || input || root;
      return elementSelectedValues(
        {
          root,
          el: input || root,
          combo,
          cascade: detection.kind === "cascader",
          multiple: detection.multiple
        },
        {
          shown: env.shown || defaultShown4,
          ownedPopup: env.ownedPopup || null,
          helpers: env.helpers || null
        }
      );
    },
    matchesPopup(popup) {
      if (!isElementNode(popup)) return false;
      return safeMatches6(popup, `${ELEMENT_POPUP_SHELLS}, ${ELEMENT_DATE_PANEL}, .el-popper`);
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

  // src/controls/drivers/arco.js
  var arco_exports = {};
  __export(arco_exports, {
    ARCO_CALENDAR_DISABLED_CELL: () => ARCO_CALENDAR_DISABLED_CELL,
    ARCO_CASCADER_LABEL_SELECTOR: () => ARCO_CASCADER_LABEL_SELECTOR,
    ARCO_CASCADER_MENU_SELECTOR: () => ARCO_CASCADER_MENU_SELECTOR,
    ARCO_CASCADER_NODE_SELECTOR: () => ARCO_CASCADER_NODE_SELECTOR,
    ARCO_CASCADER_ROOT: () => ARCO_CASCADER_ROOT,
    ARCO_DATE_PICKER_SELECTOR: () => ARCO_DATE_PICKER_SELECTOR,
    ARCO_DATE_POPUPS: () => ARCO_DATE_POPUPS,
    ARCO_DIALOG_SELECTORS: () => ARCO_DIALOG_SELECTORS,
    ARCO_DISABLED_OPTION_SELECTOR: () => ARCO_DISABLED_OPTION_SELECTOR,
    ARCO_DISABLED_ROOT_SELECTOR: () => ARCO_DISABLED_ROOT_SELECTOR,
    ARCO_OPTION_SELECTOR: () => ARCO_OPTION_SELECTOR,
    ARCO_POPUPS: () => ARCO_POPUPS,
    ARCO_POPUP_SHELLS: () => ARCO_POPUP_SHELLS,
    ARCO_ROOTS: () => ARCO_ROOTS,
    ARCO_SELECT_ROOT: () => ARCO_SELECT_ROOT,
    ARCO_SELECT_VIEW: () => ARCO_SELECT_VIEW,
    arcoCascaderActivation: () => arcoCascaderActivation,
    arcoCascaderActive: () => arcoCascaderActive,
    arcoDriver: () => arcoDriver,
    arcoMultiTags: () => arcoMultiTags,
    arcoSelectTrigger: () => arcoSelectTrigger,
    arcoSelectedValues: () => arcoSelectedValues,
    isArcoDateDisabled: () => isArcoDateDisabled,
    isArcoSelectDisabled: () => isArcoSelectDisabled,
    parseArcoCalendarView: () => parseArcoCalendarView
  });
  var ARCO_SELECT_ROOT = ".arco-select";
  var ARCO_SELECT_VIEW = ".arco-select-view, .arco-select-view-single, .arco-select-view-multiple";
  var ARCO_CASCADER_ROOT = ".arco-cascader";
  var ARCO_ROOTS = `${ARCO_SELECT_ROOT}, ${ARCO_CASCADER_ROOT}`;
  var ARCO_DATE_PICKER_SELECTOR = ".arco-picker, .arco-picker-range";
  var ARCO_POPUP_SHELLS = ".arco-select-popup, .arco-cascader-popup, .arco-trigger-popup";
  var ARCO_POPUPS = `${ARCO_POPUP_SHELLS}, .arco-select-dropdown, .arco-cascader-panel`;
  var ARCO_DATE_POPUPS = ".arco-picker-container, .arco-picker-dropdown";
  var ARCO_OPTION_SELECTOR = ".arco-select-option";
  var ARCO_CASCADER_MENU_SELECTOR = ".arco-cascader-list";
  var ARCO_CASCADER_NODE_SELECTOR = ".arco-cascader-list-item";
  var ARCO_CASCADER_LABEL_SELECTOR = ".arco-cascader-list-item-label";
  var ARCO_DISABLED_ROOT_SELECTOR = ".arco-select-disabled, .arco-select-view-disabled, .arco-cascader-disabled";
  var ARCO_DISABLED_OPTION_SELECTOR = ".arco-select-option-disabled, .arco-cascader-list-item-disabled";
  var ARCO_DIALOG_SELECTORS = ".arco-modal-wrapper, .arco-modal, .arco-drawer-wrapper, .arco-drawer";
  var ARCO_CALENDAR_DISABLED_CELL = ".disabled, .arco-picker-cell-disabled";
  var ARCO_POPUP_CONTAINERS = `${ARCO_POPUPS}, ${ARCO_DATE_POPUPS}`;
  var ARCO_VALUE_SELECTOR = ".arco-select-view-value, .arco-select-view-tag, .arco-cascader-view-value";
  var DEFAULT_COLLAPSED_TAG3 = /^\+\s*\d+\s*(?:\.\.\.|…)?$/;
  function safeMatches7(node, selector) {
    if (!node || typeof node.matches !== "function" || !selector) return false;
    try {
      return Boolean(node.matches(selector));
    } catch {
      return false;
    }
  }
  function safeClosest6(node, selector) {
    if (!node || typeof node.closest !== "function" || !selector) return null;
    try {
      return node.closest(selector);
    } catch {
      return null;
    }
  }
  function defaultShown5(node) {
    for (let current = node; current; current = current.parentElement) {
      if (current.hidden || current.getAttribute?.("aria-hidden") === "true") return false;
      const css = current.ownerDocument?.defaultView?.getComputedStyle?.(current);
      if (css && (css.display === "none" || css.visibility === "hidden")) return false;
    }
    return true;
  }
  function isArcoDateDisabled(root, node) {
    if (isDisabledControl(root) || isDisabledControl(node)) return true;
    if (safeMatches7(root, ".arco-picker-disabled") || Boolean(safeClosest6(node, ".arco-picker-disabled"))) {
      return true;
    }
    const inputs = Array.from(root.querySelectorAll('input:not([type="hidden"])'));
    return inputs.length > 0 && inputs.every((input) => input.disabled);
  }
  function isArcoSelectDisabled(root, node) {
    if (isDisabledControl(root) || isDisabledControl(node)) return true;
    if (safeMatches7(root, ARCO_DISABLED_ROOT_SELECTOR) || Boolean(safeClosest6(node, ARCO_DISABLED_ROOT_SELECTOR))) {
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
    return detection.kind === "date" ? isArcoDateDisabled(detection.root, detection.root) : isArcoSelectDisabled(detection.root, detection.root);
  }
  function arcoSelectTrigger(info) {
    if (info?.cascade) return info.el;
    return info?.root?.querySelector?.(".arco-select-view") || info?.root;
  }
  function arcoCascaderActivation(node) {
    return node?.querySelector?.(ARCO_CASCADER_LABEL_SELECTOR) || node;
  }
  function arcoCascaderActive(node) {
    return safeMatches7(node, ".arco-cascader-list-item-active");
  }
  function arcoMultiTags(root, shown = defaultShown5, isCollapsedTag = null) {
    if (!root?.isConnected) return null;
    const collapsed = isCollapsedTag || ((tag) => !tag.remove && DEFAULT_COLLAPSED_TAG3.test(tag.text));
    const tags = Array.from(root.querySelectorAll(".arco-select-view-tag")).filter(shown).map((node) => ({
      node,
      text: trimText((node.querySelector(".arco-tag-content") || node).textContent),
      remove: node.querySelector(".arco-tag-close-btn")
    })).filter((tag) => tag.text);
    return tags.some(collapsed) ? null : tags;
  }
  function arcoSelectedValues(root, { cascade = false, shown = defaultShown5 } = {}) {
    if (!root?.isConnected) return null;
    const values = Array.from(root.querySelectorAll(ARCO_VALUE_SELECTOR)).filter(shown).map((node) => trimText(node.textContent)).filter(Boolean);
    if (!values.length) return [];
    return cascade ? values.join(" / ").split(/\s*(?:\/|>|→)\s*/).filter(Boolean) : values;
  }
  function parseArcoCalendarView(layer, h) {
    return parseCalendarView(layer, h, {
      disabledCellSelector: ARCO_CALENDAR_DISABLED_CELL
    });
  }
  function pickNarrowestCandidate3(candidates) {
    if (candidates.length === 0) return null;
    if (candidates.length === 1) return candidates[0];
    const narrowest = candidates.find(
      (candidate) => candidates.every((other) => other === candidate || other.root !== candidate.root && other.root.contains(candidate.root))
    );
    return narrowest || candidates[0];
  }
  var arcoDriver = Object.freeze({
    id: "arco",
    kinds: Object.freeze(["custom-select", "cascader", "date"]),
    tier: EVIDENCE_TIERS.OWNED,
    detect(node) {
      if (!isElementNode(node)) return null;
      if (isForbiddenControl(node, { includeDisabled: false })) return null;
      if (safeClosest6(node, ARCO_POPUP_CONTAINERS)) return null;
      const candidates = [];
      const dateRoot = safeClosest6(node, ARCO_DATE_PICKER_SELECTOR);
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
      const selectRoot = safeClosest6(node, ARCO_ROOTS) || safeClosest6(node, ARCO_SELECT_VIEW);
      if (selectRoot) {
        const isCascader = safeMatches7(selectRoot, ARCO_CASCADER_ROOT);
        const combo = safeMatches7(selectRoot, '[role="combobox"]') ? selectRoot : selectRoot.querySelector('[role="combobox"]');
        const multiple = Boolean(
          !isCascader && (combo?.getAttribute?.("aria-multiselectable") === "true" || safeMatches7(selectRoot, ".arco-select-multiple, .arco-select-view-multiple") || Boolean(selectRoot.querySelector(".arco-select-view-multiple, .arco-select-view-tag")))
        );
        candidates.push({
          root: selectRoot,
          kind: isCascader ? "cascader" : "custom-select",
          evidence: "owned-structure",
          disabled: isArcoSelectDisabled(selectRoot, node),
          multiple
        });
      }
      return pickNarrowestCandidate3(candidates);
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
        shown: env.shown || defaultShown5
      });
    },
    matchesPopup(popup) {
      if (!isElementNode(popup)) return false;
      return safeMatches7(popup, ARCO_POPUP_CONTAINERS);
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

  // src/controls/drivers/layui.js
  var layui_exports = {};
  __export(layui_exports, {
    LAYUI_DIALOG_SELECTORS: () => LAYUI_DIALOG_SELECTORS,
    LAYUI_DISABLED_OPTION_SELECTOR: () => LAYUI_DISABLED_OPTION_SELECTOR,
    LAYUI_DISABLED_ROOT_SELECTOR: () => LAYUI_DISABLED_ROOT_SELECTOR,
    LAYUI_OPTION_SELECTOR: () => LAYUI_OPTION_SELECTOR,
    LAYUI_POPUP_SELECTOR: () => LAYUI_POPUP_SELECTOR,
    LAYUI_SELECT_ROOT: () => LAYUI_SELECT_ROOT,
    isLayuiDisabled: () => isLayuiDisabled,
    isLayuiOptionDisabled: () => isLayuiOptionDisabled,
    layuiDriver: () => layuiDriver,
    layuiOptionNodes: () => layuiOptionNodes,
    layuiPopup: () => layuiPopup,
    layuiSelectedTexts: () => layuiSelectedTexts
  });
  var LAYUI_SELECT_ROOT = ".layui-form-select";
  var LAYUI_OPTION_SELECTOR = "dd:not(.layui-select-tips)";
  var LAYUI_DISABLED_ROOT_SELECTOR = ".layui-select-disabled";
  var LAYUI_DISABLED_OPTION_SELECTOR = ".layui-disabled";
  var LAYUI_DIALOG_SELECTORS = ".layui-layer";
  var LAYUI_POPUP_SELECTOR = ".layui-form-select > dl";
  function isLayuiDisabled(root, node) {
    if (isDisabledControl(root) || isDisabledControl(node)) return true;
    if (safeMatches(root, `${LAYUI_DISABLED_ROOT_SELECTOR}, ${LAYUI_DISABLED_OPTION_SELECTOR}`) || Boolean(safeClosest(node, `${LAYUI_DISABLED_ROOT_SELECTOR}, ${LAYUI_DISABLED_OPTION_SELECTOR}`))) {
      return true;
    }
    const inputs = Array.from(root.querySelectorAll('input:not([type="hidden"])'));
    return inputs.length > 0 && inputs.every((input) => input.disabled || input.classList.contains("layui-disabled"));
  }
  function layuiPopup(root, visible) {
    const list = root?.querySelector?.(":scope > dl") || null;
    if (!list) return null;
    return typeof visible === "function" ? visible(list) ? list : null : list;
  }
  function layuiOptionNodes(popup) {
    if (!popup?.querySelectorAll) return [];
    return Array.from(popup.querySelectorAll(LAYUI_OPTION_SELECTOR));
  }
  function isLayuiOptionDisabled(node) {
    return Boolean(
      node?.classList?.contains("layui-disabled") || node?.getAttribute?.("aria-disabled") === "true" || node?.disabled
    );
  }
  function layuiSelectedTexts(root, el, helpers = null) {
    if (!root?.isConnected) return null;
    const input = el?.tagName === "INPUT" ? el : root.querySelector('.layui-select-title input:not([type="hidden"]), input:not([type="hidden"])');
    const value = input ? trim(input.value) : "";
    if (!value || helpers?.isPlaceholderOption?.(value)) return [];
    return [value];
  }
  var layuiDriver = Object.freeze({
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

  // src/controls/drivers/boss.js
  var boss_exports = {};
  __export(boss_exports, {
    BOSS_CALENDAR: () => BOSS_CALENDAR,
    BOSS_CASCADER_LABEL_SELECTOR: () => BOSS_CASCADER_LABEL_SELECTOR,
    BOSS_CASCADER_MENU_SELECTOR: () => BOSS_CASCADER_MENU_SELECTOR,
    BOSS_CASCADER_NODE_SELECTOR: () => BOSS_CASCADER_NODE_SELECTOR,
    BOSS_CASCADER_ROOT: () => BOSS_CASCADER_ROOT,
    BOSS_CASCADER_SCOPED_ROOT: () => BOSS_CASCADER_SCOPED_ROOT,
    BOSS_CASCADE_POPUP: () => BOSS_CASCADE_POPUP,
    BOSS_DATE_PICKER_SELECTOR: () => BOSS_DATE_PICKER_SELECTOR,
    BOSS_DISABLED_OPTION_SELECTOR: () => BOSS_DISABLED_OPTION_SELECTOR,
    BOSS_DISABLED_ROOT_SELECTOR: () => BOSS_DISABLED_ROOT_SELECTOR,
    BOSS_FLOATING_LAYERS: () => BOSS_FLOATING_LAYERS,
    BOSS_LOCKED_ITEM_SELECTOR: () => BOSS_LOCKED_ITEM_SELECTOR,
    BOSS_OPTION_SELECTOR: () => BOSS_OPTION_SELECTOR,
    BOSS_POPUP: () => BOSS_POPUP,
    BOSS_POPUP_TRANSFER: () => BOSS_POPUP_TRANSFER,
    BOSS_SEARCH_INPUT_SELECTOR: () => BOSS_SEARCH_INPUT_SELECTOR,
    BOSS_SELECTION_INPUT_SELECTOR: () => BOSS_SELECTION_INPUT_SELECTOR,
    BOSS_SELECT_ROOT: () => BOSS_SELECT_ROOT,
    BOSS_SELECT_STRUCTURED: () => BOSS_SELECT_STRUCTURED,
    bossCalendar: () => bossCalendar,
    bossDriver: () => bossDriver,
    bossOption: () => bossOption,
    bossOptionNodes: () => bossOptionNodes,
    bossPopup: () => bossPopup,
    bossSchoolRegion: () => bossSchoolRegion,
    bossSelectLoading: () => bossSelectLoading,
    bossSelectedTexts: () => bossSelectedTexts,
    bossSelection: () => bossSelection,
    bossValueInput: () => bossValueInput,
    isBossCampusHost: () => isBossCampusHost,
    isBossCascaderDisabled: () => isBossCascaderDisabled,
    isBossDateDisabled: () => isBossDateDisabled,
    isBossLockedFormItem: () => isBossLockedFormItem,
    isBossOptionDisabled: () => isBossOptionDisabled,
    isBossSelectDisabled: () => isBossSelectDisabled,
    isBossSelectOpen: () => isBossSelectOpen,
    pickBossDate: () => pickBossDate
  });
  var BOSS_SELECT_ROOT = ".ui-select";
  var BOSS_SELECT_STRUCTURED = ".ui-select:has(> .ui-select-selection)";
  var BOSS_CASCADER_ROOT = ".ui-cascader2";
  var BOSS_CASCADER_SCOPED_ROOT = "form.ui-form .form-item .ui-cascader2";
  var BOSS_DATE_PICKER_SELECTOR = ".ui-date-editor-date, .ui-date-editor-month";
  var BOSS_POPUP = ".ui-select-dropdown";
  var BOSS_POPUP_TRANSFER = '.ui-select-dropdown-transfer[data-transfer="true"]';
  var BOSS_CALENDAR = ".ui-picker-panel.ui-date-picker.ui-popper";
  var BOSS_CASCADE_POPUP = ".ui-cascader2__dropdown";
  var BOSS_FLOATING_LAYERS = `${BOSS_POPUP}, ${BOSS_CALENDAR}, ${BOSS_CASCADE_POPUP}`;
  var BOSS_OPTION_SELECTOR = ".ui-dropdown-list .ui-select-item";
  var BOSS_CASCADER_MENU_SELECTOR = ".ui-cascader2-menu__list";
  var BOSS_CASCADER_NODE_SELECTOR = ".ui-cascader2-node";
  var BOSS_CASCADER_LABEL_SELECTOR = ".ui-cascader2-node__label";
  var BOSS_SEARCH_INPUT_SELECTOR = "input.ui-select-input, .select-dropdown-search input";
  var BOSS_SELECTION_INPUT_SELECTOR = ".ui-select-selection input.ui-select-input";
  var BOSS_DISABLED_ROOT_SELECTOR = ".ui-select-disabled";
  var BOSS_DISABLED_OPTION_SELECTOR = ".ui-select-item-disabled";
  var BOSS_LOCKED_ITEM_SELECTOR = "form.ui-form .form-item.lock";
  var BOSS_POPUP_CONTAINERS = `${BOSS_POPUP}, ${BOSS_CALENDAR}, ${BOSS_CASCADE_POPUP}`;
  var BOSS_CAMPUS_HOST = "xiaoyuan.zhipin.com";
  function isBossCampusHost(nodeOrHostname, env = {}) {
    if (typeof env?.bossCampus === "boolean") return env.bossCampus;
    const hostname = typeof nodeOrHostname === "string" ? nodeOrHostname : nodeOrHostname?.ownerDocument?.location?.hostname || "";
    if (typeof env?.isBossCampus === "function") return Boolean(env.isBossCampus(hostname));
    if (typeof globalThis !== "undefined" && typeof globalThis.ResumeProIsBossCampus === "function") {
      return Boolean(globalThis.ResumeProIsBossCampus(hostname));
    }
    return hostname === BOSS_CAMPUS_HOST;
  }
  function isBossLockedFormItem(node, env = {}) {
    return Boolean(isBossCampusHost(node, env) && safeClosest(node, BOSS_LOCKED_ITEM_SELECTOR));
  }
  function bossSelection(root) {
    if (!root || typeof root.querySelectorAll !== "function") return null;
    const selections = root.querySelectorAll(":scope > .ui-select-selection");
    return selections.length === 1 ? selections[0] : null;
  }
  function bossValueInput(info) {
    return info?.combo?.querySelector?.(':scope > input[type="hidden"]') || null;
  }
  function bossSchoolRegion(info) {
    if (!safeMatches(info?.root, ".combo-input-container > .content > .ui-select")) return null;
    return trim(
      info.root.parentElement?.parentElement?.querySelector?.(":scope > .ui-dropmenu > .ui-dropmenu-label")?.textContent
    );
  }
  function isBossSelectOpen(root) {
    return Boolean(root?.classList?.contains("ui-select-visible"));
  }
  function isBossSelectDisabled(root, node, env = {}) {
    if (isDisabledControl(root) || isDisabledControl(node)) return true;
    if (isBossLockedFormItem(node || root, env)) return true;
    if (root.classList.contains("ui-select-disabled") || Boolean(safeClosest(node, BOSS_DISABLED_ROOT_SELECTOR))) {
      return true;
    }
    const input = bossSelection(root)?.querySelector("input.ui-select-input");
    return Boolean(input && input.disabled);
  }
  function isBossCascaderDisabled(root, node, env = {}) {
    if (isDisabledControl(root) || isDisabledControl(node)) return true;
    if (isBossLockedFormItem(node || root, env)) return true;
    if (safeMatches(root, ".is-disabled")) return true;
    const inputs = Array.from(root.querySelectorAll('input:not([type="hidden"])'));
    return inputs.length > 0 && inputs.every((input) => input.disabled);
  }
  function isBossDateDisabled(root, node, env = {}) {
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
  function bossSelectedTexts(info, shown = defaultShown) {
    if (!info?.root?.isConnected) return null;
    if (info.cascade) {
      const input2 = info.el?.tagName === "INPUT" ? info.el : info.root.querySelector('input:not([type="hidden"])');
      return trim(input2?.value).split(/\s*[/／>→]\s*/).filter(Boolean);
    }
    const combo = info.combo || bossSelection(info.root);
    if (!combo) return [];
    const labels = Array.from(combo.querySelectorAll(".ui-select-selected-value")).filter(shown).map((node) => trim(node.textContent)).filter(Boolean);
    if (labels.length) return labels;
    const input = combo.querySelector("input.ui-select-input");
    const hidden = combo.querySelector(':scope > input[type="hidden"]');
    return input && trim(input.value) && hidden?.value ? [trim(input.value)] : [];
  }
  function bossPopup(info, h, staleLayer = () => false) {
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
      return a.width > 0 && b.width > 0 && a.left < b.right && a.right > b.left && Math.min(Math.abs(a.bottom - b.top), Math.abs(a.top - b.bottom)) <= 24;
    };
    const transferred = info.cascade ? selector : BOSS_POPUP_TRANSFER;
    const layers = local.length ? local : Array.from(info.el.ownerDocument.querySelectorAll(transferred)).filter(
      (node) => !safeClosest(node, owner) && h.visible(node) && !staleLayer(node, info) && nearby(node)
    );
    return layers.length > 1 ? { reason: "ambiguous_popup" } : layers.length === 1 ? { popup: layers[0] } : null;
  }
  function bossOptionNodes(popup, info, level) {
    if (info.cascade) {
      const column = Array.from(popup.querySelectorAll(BOSS_CASCADER_MENU_SELECTOR))[level];
      return column ? Array.from(column.querySelectorAll(BOSS_CASCADER_NODE_SELECTOR)) : [];
    }
    return Array.from(popup.querySelectorAll(BOSS_OPTION_SELECTOR));
  }
  function isBossOptionDisabled(node) {
    return Boolean(node?.classList?.contains("ui-select-item-disabled"));
  }
  function bossSelectLoading(popup, h) {
    return Array.from(popup.querySelectorAll(".ui-dropdown-loading")).some(h.visible);
  }
  function bossOption(list, value, label, helpers) {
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
  function bossCalendar(info, h, staleLayer = () => false) {
    const local = Array.from(info.root.querySelectorAll(BOSS_CALENDAR)).filter(h.visible);
    if (local.length) return local.length === 1 ? local[0] : null;
    const a = info.el.getBoundingClientRect();
    const near = Array.from(info.el.ownerDocument.querySelectorAll(BOSS_CALENDAR)).filter((node) => {
      if (!h.visible(node) || staleLayer(node, info) || safeClosest(node, ".ui-date-editor")) return false;
      const b = node.getBoundingClientRect();
      if (a.width <= 0 || b.width <= 0) return false;
      const alignedX = a.left < b.right && a.right > b.left;
      const alignedY = a.top < b.bottom && a.bottom > b.top;
      return alignedX && Math.min(Math.abs(a.bottom - b.top), Math.abs(a.top - b.bottom)) <= 24 || alignedY && Math.min(Math.abs(a.right - b.left), Math.abs(a.left - b.right)) <= 24;
    });
    return near.length === 1 ? near[0] : null;
  }
  async function pickBossDate(ctx, raw, h, deps = {}) {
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
  function pickNarrowestCandidate4(candidates) {
    if (candidates.length === 0) return null;
    if (candidates.length === 1) return candidates[0];
    const narrowest = candidates.find(
      (candidate) => candidates.every(
        (other) => other === candidate || other.root !== candidate.root && other.root.contains(candidate.root)
      )
    );
    return narrowest || candidates[0];
  }
  var bossDriver = Object.freeze({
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
      return pickNarrowestCandidate4(candidates);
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

  // src/controls/drivers/ud.js
  var ud_exports = {};
  __export(ud_exports, {
    UD_DISABLED_ROOT_SELECTOR: () => UD_DISABLED_ROOT_SELECTOR,
    UD_DISABLED_SELECTOR_CHILD: () => UD_DISABLED_SELECTOR_CHILD,
    UD_DROPDOWN: () => UD_DROPDOWN,
    UD_ITEM: () => UD_ITEM,
    UD_ROOT: () => UD_ROOT,
    UD_TREE_NODE: () => UD_TREE_NODE,
    isUdDisabled: () => isUdDisabled,
    isUdFreeText: () => isUdFreeText,
    isUdMultiple: () => isUdMultiple,
    isUdOption: () => isUdOption,
    isUdSelect: () => isUdSelect,
    udDriver: () => udDriver,
    udMultiTags: () => udMultiTags,
    udOptions: () => udOptions,
    udPopup: () => udPopup,
    udSelectedValues: () => udSelectedValues
  });
  var UD_ROOT = ".ud__select";
  var UD_DROPDOWN = ".ud__select__dropdown";
  var UD_LIST_ITEM = ".ud__select__list__item";
  var UD_TREE_NODE = `${UD_DROPDOWN} .ud__tree__node`;
  var UD_ITEM = `${UD_LIST_ITEM}, ${UD_TREE_NODE}`;
  var UD_DISABLED_ROOT_SELECTOR = ".ud__select-disabled";
  var UD_DISABLED_SELECTOR_CHILD = ":scope > .ud__select__selector-disabled";
  var DEFAULT_COLLAPSED_TAG4 = /^\+\s*\d+\s*(?:\.\.\.|…)?$/;
  var DEFAULT_EMPTY = /^(?:暂无数据|无匹配数据|没有数据|无数据|这里什么都没有|暂无搜索结果|加载中|搜索中|no data|no results?|loading)/i;
  var DEFAULT_ACTION = /^(?:确定|确认|完成|取消|关闭|清空|清空已选|重置|全选|已选\s*\d+\s*\/\s*\d+|ok|cancel|confirm|done|clear|reset)$/i;
  function isUdSelect(info) {
    return Boolean(safeMatches(info?.root, UD_ROOT) || safeClosest(info?.el, UD_ROOT));
  }
  function isUdMultiple(root) {
    return Boolean(
      safeMatches(root, UD_ROOT) && (safeMatches(root, ".ud__select-multiple") || Boolean(root.querySelector(".ud__select__selector-multiple")))
    );
  }
  function isUdDisabled(root, node) {
    if (isDisabledControl(root) || isDisabledControl(node)) return true;
    if (safeMatches(root, UD_DISABLED_ROOT_SELECTOR) || Boolean(safeClosest(node, `${UD_DISABLED_ROOT_SELECTOR}, .ud__select__selector-disabled`)) || Boolean(root.querySelector?.(UD_DISABLED_SELECTOR_CHILD))) {
      return true;
    }
    const inputs = Array.from(root.querySelectorAll('input:not([type="hidden"])'));
    return inputs.length > 0 && inputs.every((input) => input.disabled);
  }
  function isUdFreeText(info, el) {
    return Boolean(
      isUdSelect(info) && !info.multiple && !info.cascade && safeClosest(el, ".ud__input") && !info.root?.querySelector?.(".ud__select__selector") && (info.root?.querySelectorAll?.('input:not([type="hidden"])').length ?? 0) <= 1
    );
  }
  function udMultiTags(root, shown = defaultShown, isCollapsedTag = null) {
    if (!root?.isConnected) return null;
    const collapsed = isCollapsedTag || ((tag) => !tag.remove && DEFAULT_COLLAPSED_TAG4.test(tag.text));
    const holder = root.querySelector(".ud__select__selector") || root;
    const rest = holder.querySelector(".ud__overflow__rest, .ud__select__selector__rest");
    if (rest && shown(rest) && parseFloat(rest.ownerDocument?.defaultView?.getComputedStyle?.(rest)?.opacity ?? "1") !== 0 && /^\+\s*\d/.test(trim(rest.textContent))) {
      return null;
    }
    const found = Array.from(
      holder.querySelectorAll(".ud__tag, .ud__select__selector__tag, .ud__select__selector__selectItem")
    ).filter((node) => !safeClosest(node, UD_DROPDOWN) && shown(node));
    const outer = found.filter((node) => !found.some((other) => other !== node && other.contains(node)));
    const tags = outer.map((node) => {
      const remove = node.querySelector(
        '.ud__tag__close, .ud__select__selector__tag__close, .ud__tag__close-icon, [class*="close" i]'
      );
      const textEl = node.querySelector(
        ".ud__tag__content, .ud__tag__text, .ud__select__selector__tag__content, .ud__textOverflow"
      );
      const text = trim(
        textEl ? textEl.textContent : Array.from(node.childNodes).filter((child) => !remove || child !== remove && !child.contains?.(remove)).map((child) => child.textContent).join("")
      );
      return { node, text, remove };
    }).filter((tag) => tag.text);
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
  function isUdOption(info, option, h) {
    if (!isUdSelect(info)) return false;
    const row = safeClosest(option.node, UD_ITEM) || option.node?.querySelector?.(UD_ITEM);
    if (!safeClosest(row, UD_DROPDOWN) || !h.visible(row)) return false;
    const text = safeMatches(row, UD_TREE_NODE) ? treeLabel(row, h).full : trim(row.textContent);
    return Boolean(text && text === option.full);
  }
  function udPopup(info, h, staleLayer = () => false) {
    if (!isUdSelect(info)) return null;
    const doc = info.el.ownerDocument;
    const local = Array.from(info.root.querySelectorAll(UD_DROPDOWN)).filter(
      (node) => safeClosest(node, UD_ROOT) === info.root && h.visible(node) && !staleLayer(node, info)
    );
    if (local.length) {
      const outer2 = local.filter((node) => !local.some((other) => other !== node && other.contains(node)));
      return outer2.length > 1 ? { reason: "ambiguous_popup" } : outer2.length === 1 ? { popup: outer2[0], layer: outer2[0] } : null;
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
    return picked.length > 1 ? { reason: "ambiguous_popup" } : picked.length === 1 ? { popup: picked[0], layer: picked[0] } : null;
  }
  function udTreeOptions(rows, h, emptyPattern, actionPattern) {
    const options = [];
    const depths = rows.map((node) => node.querySelectorAll(":scope > .ud__tree__node__indent").length);
    for (const [index, node] of rows.entries()) {
      const { label, full } = treeLabel(node, h);
      if (!full || emptyPattern.test(full) || actionPattern.test(full)) continue;
      const mark = treePart(node, 'input.ud__checkbox__input, input[type="checkbox"]') || treePart(node, ".ud__tree__node__checkbox");
      const target = mark || label;
      const icon = treePart(node, ".ud__tree__node__expandIcon[aria-expanded]");
      const branch = node.hasAttribute("aria-expanded") || safeMatches(node.parentElement, '[role="treeitem"][aria-expanded]') || icon && !disabledMark(icon, node) && !safeMatches(icon, ".ud__tree__node__expandIcon-leaf") || depths[index + 1] > depths[index];
      options.push({
        node,
        mark,
        target,
        full,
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
  function udOptions(popup, h, { emptyPattern = DEFAULT_EMPTY, actionPattern = DEFAULT_ACTION } = {}) {
    const rows = Array.from(popup.querySelectorAll(UD_TREE_NODE)).filter(h.visible);
    if (rows.length) return udTreeOptions(rows, h, emptyPattern, actionPattern);
    const items = Array.from(popup.querySelectorAll(UD_LIST_ITEM)).filter(
      (node) => h.visible(node) && trim(node.textContent)
    );
    return items.map((node) => {
      const full = trim(node.textContent);
      const disabled = node.getAttribute("aria-disabled") === "true" || DISABLED_CLASS.test(String(node.getAttribute("class") || "")) || Boolean(node.querySelector("input[disabled]"));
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
    }).filter((option) => !emptyPattern.test(option.full) && !actionPattern.test(option.full));
  }
  function udSelectedValues(root, el, { multiple = false, shown = defaultShown, collapsedTag = null, helpers = null } = {}) {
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
  var udDriver = Object.freeze({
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

  // src/controls/drivers/aria.js
  var aria_exports = {};
  __export(aria_exports, {
    ARIA_POPUP_ROLES: () => ARIA_POPUP_ROLES,
    ARIA_QUERY_INPUT_SELECTOR: () => ARIA_QUERY_INPUT_SELECTOR,
    ARIA_SIGNALS: () => ARIA_SIGNALS,
    ARIA_WIRING: () => ARIA_WIRING,
    ariaDriver: () => ariaDriver,
    ariaOwnedPopup: () => ariaOwnedPopup,
    ariaQueryInput: () => ariaQueryInput,
    ariaSelectedTexts: () => ariaSelectedTexts,
    ariaTreeOptionNodes: () => ariaTreeOptionNodes,
    ariaTypeAheadInput: () => ariaTypeAheadInput,
    hasAriaSignals: () => hasAriaSignals,
    hasAriaWiring: () => hasAriaWiring,
    isAriaDisabled: () => isAriaDisabled
  });
  var ARIA_SIGNALS = '[role="combobox"], [aria-haspopup]:not([aria-haspopup="false"]), [aria-controls], [aria-owns], [aria-autocomplete]';
  var ARIA_WIRING = '[aria-haspopup]:not([aria-haspopup="false"]), [aria-controls], [aria-owns], [aria-expanded]';
  var ARIA_POPUP_ROLES = '[role="listbox"], [role="tree"]';
  var ARIA_QUERY_INPUT_SELECTOR = 'input[aria-autocomplete="list"], input[aria-autocomplete="both"], input[role="searchbox"], input[type="search"]';
  var WIRED_HASPOPUP_VALUES = /* @__PURE__ */ new Set(["listbox", "tree", "menu", "true"]);
  var NATIVE_REFUSED_TAGS = /* @__PURE__ */ new Set(["SELECT", "TEXTAREA", "A"]);
  var NATIVE_REFUSED_INPUT_TYPES = /* @__PURE__ */ new Set(["radio", "checkbox"]);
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
    return hasSupportedPopupAttr(node) || hasNonEmptyAttr(node, "aria-controls") || hasNonEmptyAttr(node, "aria-owns") || hasExpandedAttr(node);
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
  function hasAriaSignals(root, el) {
    return Boolean(
      safeMatches(root, ARIA_SIGNALS) || safeMatches(el, ARIA_SIGNALS) || root?.querySelector?.(ARIA_SIGNALS)
    );
  }
  function hasAriaWiring(root, el) {
    return Boolean(
      safeMatches(root, ARIA_WIRING) || safeMatches(el, ARIA_WIRING) || root?.querySelector?.(ARIA_WIRING)
    );
  }
  function isAriaDisabled(root, combo, node) {
    if (isDisabledControl(root) || isDisabledControl(combo) || isDisabledControl(node)) return true;
    const inputs = Array.from(root.querySelectorAll('input:not([type="hidden"])'));
    return inputs.length > 0 && inputs.every((input) => input.disabled);
  }
  function ariaOwnedPopup(info, visible, outerPopup = (node) => node) {
    const sources = [info.combo, info.el, info.root, ...info.root.querySelectorAll("[aria-controls], [aria-owns]")];
    const ids = new Set(
      sources.flatMap(
        (node) => `${node?.getAttribute?.("aria-controls") || ""} ${node?.getAttribute?.("aria-owns") || ""}`.split(/\s+/).filter(Boolean)
      )
    );
    const escaped = (id) => id.replace(/[\u0000-\u001f\u007f"\\]/g, (character) => `\\${character.codePointAt(0).toString(16)} `);
    const referenced = Array.from(ids).flatMap(
      (id) => Array.from(info.el.ownerDocument.querySelectorAll(`[id="${escaped(id)}"]`))
    );
    const layers = Array.from(new Set(referenced.map(outerPopup).filter(visible)));
    const owned = layers.filter(
      (node) => !layers.some((other) => other !== node && other.contains(node) && !other.contains(info.root))
    );
    return { hasIds: ids.size > 0, popup: owned.length === 1 ? owned[0] : null, ambiguous: owned.length > 1 };
  }
  function ariaTreeOptionNodes(popup, info, level) {
    const parent = level === 0 ? popup : info.pathNodes?.[level - 1];
    if (!parent?.isConnected) return [];
    return Array.from(parent.querySelectorAll('[role="treeitem"]')).filter((node) => {
      const ancestor = node.parentElement?.closest?.('[role="treeitem"]');
      return level === 0 ? !ancestor : ancestor === parent;
    });
  }
  function ariaQueryInput(info, shown = defaultShown, extraSelector = "") {
    if (info?.el?.tagName === "INPUT") return info.el;
    if (info?.library !== "aria" || !info.root) return null;
    const selector = extraSelector ? `${ARIA_QUERY_INPUT_SELECTOR}, ${extraSelector}` : ARIA_QUERY_INPUT_SELECTOR;
    const inputs = Array.from(info.root.querySelectorAll(selector)).filter(
      (input) => !input.readOnly && !input.disabled && shown(input)
    );
    return inputs.length === 1 ? inputs[0] : null;
  }
  function ariaTypeAheadInput(info, initiallyOwned, queryInputFn) {
    const ariaInput = info?.library === "aria" && !info.cascade && initiallyOwned?.hasIds ? queryInputFn(info) : null;
    return ariaInput && [info.combo, ariaInput].some((node) => ["list", "both"].includes(node?.getAttribute?.("aria-autocomplete"))) ? ariaInput : null;
  }
  function ariaSelectedTexts(info, { shown = defaultShown, helpers = null, extraSkipSelector = "" } = {}) {
    const { root, el, combo, cascade = false } = info || {};
    if (!root?.isConnected) return null;
    const explicit = trim(combo?.getAttribute?.("aria-valuetext"));
    if (explicit) return [explicit];
    if (el?.tagName === "INPUT" && (!el.readOnly || info.requireCommitSignal)) {
      const hidden = root.querySelectorAll('input[type="hidden"]');
      if (hidden.length === 1) return hidden[0].value ? [String(hidden[0].value)] : [];
      return el.value ? null : [];
    }
    const value = el?.tagName === "INPUT" ? trim(el.value) : el?.getAttribute?.("role") === "combobox" ? shownText(el, el, { ariaSelection: true, shown, extraSkipSelector }) : "";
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
        const wired = hasDirectWiring(current) || current !== node && hasDirectWiring(node);
        if (!wired) return null;
        return current;
      }
    }
    return null;
  }
  var ariaDriver = Object.freeze({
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
        !isCascader && (combo.getAttribute?.("aria-multiselectable") === "true" || root.getAttribute?.("aria-multiselectable") === "true")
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

  // src/controls/drivers/generic.js
  var generic_exports = {};
  __export(generic_exports, {
    AUTOCOMPLETE_TOKEN: () => AUTOCOMPLETE_TOKEN,
    BREADCRUMB_CLASS: () => BREADCRUMB_CLASS,
    CHOICE_SELECTOR: () => CHOICE_SELECTOR,
    DATE_VALUE: () => DATE_VALUE,
    EXPAND_CAMEL: () => EXPAND_CAMEL,
    EXPAND_CLASS: () => EXPAND_CLASS,
    FLOATING_WORDS: () => FLOATING_WORDS,
    GENERIC_ACTION: () => GENERIC_ACTION,
    GENERIC_COUNTER: () => GENERIC_COUNTER,
    GENERIC_EMPTY: () => GENERIC_EMPTY,
    GENERIC_LOADING: () => GENERIC_LOADING,
    GENERIC_NOISE: () => GENERIC_NOISE,
    GENERIC_PROMPT: () => GENERIC_PROMPT,
    GENERIC_RESULT_COUNT: () => GENERIC_RESULT_COUNT,
    HC_INNER: () => HC_INNER,
    HINT_ROLES: () => HINT_ROLES,
    HINT_TOKEN: () => HINT_TOKEN,
    LOADING_TOKEN: () => LOADING_TOKEN,
    coverOf: () => coverOf,
    dialogButton: () => dialogButton,
    dialogMatch: () => dialogMatch,
    dialogOptions: () => dialogOptions,
    dialogTrigger: () => dialogTrigger,
    dialogValueMatches: () => dialogValueMatches,
    dismissPickerDialog: () => dismissPickerDialog,
    genericDriver: () => genericDriver,
    genericOptions: () => genericOptions,
    genericPopupFrom: () => genericPopupFrom,
    hcAlreadySelected: () => hcAlreadySelected,
    hcDialogVisible: () => hcDialogVisible,
    hcDialogs: () => hcDialogs,
    hcSelectorBlockReason: () => hcSelectorBlockReason,
    hcValue: () => hcValue,
    hintLayer: () => hintLayer,
    isGenericDisabled: () => isGenericDisabled,
    layerWord: () => layerWord,
    looksCalendar: () => looksCalendar,
    neighbourQuestion: () => neighbourQuestion,
    openPickerDialog: () => openPickerDialog,
    pickDialog: () => pickDialog,
    pickHcSelector: () => pickHcSelector,
    pickYui: () => pickYui,
    yuiBox: () => yuiBox
  });
  var GENERIC_EMPTY = /^(?:暂无数据|无匹配数据|没有数据|无数据|这里什么都没有|暂无搜索结果|加载中|搜索中|no data|no results?|loading)/i;
  var GENERIC_LOADING = /^(?:加载中|搜索中|loading)/i;
  var GENERIC_ACTION = /^(?:确定|确认|完成|取消|关闭|清空|清空已选|重置|全选|已选\s*\d+\s*\/\s*\d+|ok|cancel|confirm|done|clear|reset)$/i;
  var GENERIC_NOISE = /(?:^|[-_])(?:error|message|tip|tips|tooltip|help|hint|feedback)(?:$|[-_])/i;
  var GENERIC_COUNTER = /^已选[\u4e00-\u9fff]{0,4}\s*\d+\s*\/\s*\d+$/;
  var GENERIC_PROMPT = /^请(?:在|从)左(?:侧|边)选择/;
  var GENERIC_RESULT_COUNT = /^搜索结果\s*\d+\s*个$/;
  var BREADCRUMB_CLASS = /breadcrumb|(?:^|[\s_-])(?:label[-_]path|path[-_]item)(?:$|[\s_-])/i;
  var LOADING_TOKEN = /(?:^|[-_])loading$/i;
  var DATE_VALUE = /^\s*\d{4}\s*[-./年]\s*\d{1,2}/;
  var EXPAND_CLASS = /(?:^|[-_\s])(?:arrow|caret)|(?:^|[-_\s])(?:expand|expandable|has-?children|submenu|postfix)(?:$|[-_\s])/i;
  var EXPAND_CAMEL = /[a-z](?:Arrow|Caret|Expand)/;
  var AUTOCOMPLETE_TOKEN = /(?:^|[-_])auto-?complete$/i;
  var CHOICE_SELECTOR = 'input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"], [role="radiogroup"], [class*="radio-group" i], [class*="radiogroup" i], [class*="checkbox-group" i]';
  var HINT_ROLES = /* @__PURE__ */ new Set(["alert", "alertdialog", "tooltip", "status", "log"]);
  var HINT_TOKEN = /(?:^|[-_])(?:explain|error|errors|invalid|validate|validation|warning|tooltip|tip|tips|message|help|hint|feedback)(?:$|[-_])/i;
  var FLOATING_WORDS = [
    "popper",
    "popover",
    "popup",
    "dropdown",
    "picker-panel",
    "suggest",
    "calendar",
    "datepicker",
    "date-picker"
  ].map((word) => `[class*="${word}" i]`).join(", ");
  var HC_INNER = ":scope > .component-container > .component-input-inner";
  var GENERIC_DATE_TOKEN = /(?:^|[-_])(?:date-?picker|calendar-?picker|month-?picker|year-?picker)(?:$|[-_])/i;
  var GENERIC_CASCADER_TOKEN = /(?:^|[-_])cascader(?:$|[-_])/i;
  var GENERIC_SELECT_TOKEN = /(?:^|[-_])(?:select|selector|dropdown|treeselect|multiselect|combobox)(?:$|[-_])/i;
  var NOT_GENERIC_SELECT_TOKEN = /^(?:user-)?select-(?:none|text|all|auto)$|(?:^|[-_])number-?picker(?:$|[-_])/i;
  var GENERIC_REFUSED_TAGS = /* @__PURE__ */ new Set(["SELECT", "TEXTAREA", "A"]);
  var GENERIC_REFUSED_INPUT_TYPES = /* @__PURE__ */ new Set([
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
  var POPUP_LEAVE_MS = 1e3;
  function yuiBox(el, tag = el?.tagName) {
    if (tag !== "INPUT" || !el?.classList?.contains("yui-ac-input")) return null;
    const boxes = safeClosest(el, ".yui-ac")?.querySelectorAll(".yui-ac-container") || [];
    return boxes.length === 1 ? boxes[0] : null;
  }
  function hcSelectorBlockReason(el) {
    if (safeClosest(el, "hc-form-component.read-only") || safeMatches(el, "[disabled], [aria-disabled='true']") || Boolean(el?.querySelector?.(":scope > .component-container > .input-icon.ng-hide"))) {
      return "control_disabled";
    }
    const opts = String(el?.getAttribute?.("options") || "");
    if (safeMatches(el, "[multiple], [multi]:not([multi='false'])") || /(?:^|[{,])\s*["']?multi["']?\s*:\s*true\b/.test(opts)) {
      return "unsupported_control";
    }
    return "";
  }
  function hcValue(root) {
    return root?.querySelector?.(`${HC_INNER}:not(.placeholder)`)?.textContent?.trim() || "";
  }
  function hcAlreadySelected(el, wanted) {
    return el?.tagName === "HC-SUPER-SELECTOR" && dialogValueMatches(hcValue(el), wanted);
  }
  function hcDialogVisible(dialog, visible) {
    return Boolean(
      dialog?.isConnected && !dialog.classList.contains("ng-hide") && visible(dialog.querySelector(".hc-dialog-window") || dialog)
    );
  }
  function hcDialogs(doc, visible) {
    if (!doc?.querySelectorAll) return [];
    return Array.from(doc.querySelectorAll('hc-dialog[name="hc-super-selector"]')).filter(
      (dialog) => hcDialogVisible(dialog, visible)
    );
  }
  function genericOptions(popup, h) {
    const hasText = (node) => Boolean(trim(node.textContent));
    const marked = Array.from(popup.querySelectorAll('[role="option"]')).filter((node) => h.visible(node) && hasText(node));
    const leaves = marked.length ? [] : Array.from(popup.querySelectorAll("*")).filter(
      (node) => h.visible(node) && hasText(node) && (!Array.from(node.children).some(hasText) || highlightedText(node)) && !(node.parentElement && highlightedText(node.parentElement)) && trim(node.textContent).length <= 40 && !safeClosest(node, 'input, textarea, select, button[type="submit"]')
    );
    const items = marked.slice();
    const beside = Boolean(popup.querySelector(`${MARK_INPUTS}, [class*="radio" i], [class*="check" i]`)) ? items : null;
    for (const leaf of leaves) {
      let item = leaf;
      while (item.parentElement && item.parentElement !== popup && leaves.filter((other) => item.parentElement.contains(other)).length === 1) {
        item = item.parentElement;
      }
      if (!items.includes(item) && !item.querySelector("input, textarea, select")) items.push(item);
    }
    return items.map((node) => {
      const full = trim(node.textContent);
      const disabled = node.getAttribute("aria-disabled") === "true" || DISABLED_CLASS.test(String(node.getAttribute("class") || ""));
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
    }).filter(
      (option) => !GENERIC_EMPTY.test(option.full) && !GENERIC_ACTION.test(option.full) && !safeClosest(option.node, 'button, [role="button"], [class*="footer" i]')
    );
  }
  function looksCalendar(layer, popup, h, parseView = parseCalendarView) {
    const nodes = [popup, layer, ...layer.querySelectorAll("[class]")];
    if (nodes.some((node) => CALENDAR_CLASS.test(String(node.className || "")))) return true;
    const list = genericOptions(popup, h);
    if (!(list.length >= 20 && list.filter((option) => /^\d{1,2}$/.test(option.full)).length >= list.length * 0.6)) {
      return false;
    }
    const view = parseView(layer, h);
    return Boolean(view.headYear || view.headMonth);
  }
  function neighbourQuestion(node, h) {
    if (!Array.from(node.querySelectorAll(CHOICE_SELECTOR)).some(
      (el) => h.visible(el) || Boolean(safeClosest(el, 'label, [class*="radio" i], [class*="checkbox" i]'))
    )) {
      return false;
    }
    for (let current = node; current && current.nodeType === 1; current = current.parentElement) {
      const position = current.ownerDocument?.defaultView?.getComputedStyle?.(current)?.position;
      if (position === "absolute" || position === "fixed") return false;
    }
    return true;
  }
  function genericPopupFrom(node, info, h, minOptions = 2, isStructuredSingleOption = null) {
    if (!node?.isConnected || node.nodeType !== 1 || !h.visible(node) || node.contains(info.root) || info.root.contains(node) && !innerPopup(node, info.root, info.el)) {
      return null;
    }
    if (node.getAttribute("role") === "alert" || GENERIC_NOISE.test(String(node.className || ""))) return null;
    if (neighbourQuestion(node, h)) return null;
    const list = genericOptions(node, h);
    if (list.length < minOptions && !(list.length === 1 && typeof isStructuredSingleOption === "function" && isStructuredSingleOption(info, list[0], h))) {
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
  function layerWord(option, popup) {
    if (GENERIC_PROMPT.test(option.full) || GENERIC_RESULT_COUNT.test(option.full) || /^[/／>＞→]+$/.test(option.full)) {
      return true;
    }
    const crumb = Array.from(option.node.querySelectorAll("[class]")).find(
      (node) => BREADCRUMB_CLASS.test(node.getAttribute("class") || "")
    );
    if (crumb && trim(crumb.textContent) === option.full) return true;
    for (let node = option.mark ? option.node : option.target; node && node !== popup; node = node.parentElement) {
      if (BREADCRUMB_CLASS.test(node.getAttribute("class") || "") || GENERIC_COUNTER.test(trim(node.textContent))) {
        return true;
      }
    }
    return false;
  }
  function hintLayer(node, el) {
    if (node.querySelector('[role="alert"], [role="tooltip"]')) return true;
    for (let current = node; current && current.nodeType === 1 && !current.contains(el); current = current.parentElement) {
      if (HINT_ROLES.has(current.getAttribute("role")) || current.hasAttribute("aria-live")) return true;
      if (String(current.getAttribute("class") || "").split(/\s+/).some((token) => HINT_TOKEN.test(token))) return true;
    }
    return false;
  }
  function coverOf(trigger, info) {
    const doc = trigger.ownerDocument;
    if (typeof doc.elementFromPoint !== "function") return null;
    const r = trigger.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    const top = doc.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    if (!top || top === trigger || trigger.contains(top) || top.contains(trigger)) return null;
    let scope2 = info.root;
    for (let depth = 0; depth < 3 && scope2.parentElement; depth += 1) scope2 = scope2.parentElement;
    if (!scope2.contains(top) || safeClosest(top, 'input, textarea, select, button, a[href], [role="button"]') || trim(top.textContent)) {
      return null;
    }
    return top;
  }
  function dialogTrigger(el, excludeSelector = '[role="combobox"], [aria-autocomplete]') {
    return Boolean(
      el?.tagName === "INPUT" && el.type === "text" && !el.readOnly && !el.disabled && (el.getAttribute?.("aria-haspopup") === "dialog" || /选择|选取|\b(?:choose|select|pick)\b/i.test(el.placeholder)) && !safeClosest(el, excludeSelector)
    );
  }
  function dialogButton(dialog, action, h, closeSelector = "") {
    const buttons = Array.from(dialog.querySelectorAll('button, [role="button"]')).filter((node) => {
      const label = (trim(node.textContent) || node.getAttribute("aria-label") || "").replace(/\s/g, "");
      if (action === "close") {
        return (closeSelector && safeMatches(node, closeSelector) || /^(?:关闭|close|×)$/i.test(label)) && h.visible(node);
      }
      return (action === "ok" ? CONFIRM_TEXT : /^(?:取消|cancel)$/i).test(label) && h.visible(node);
    });
    return buttons.length === 1 ? buttons[0] : null;
  }
  async function dismissPickerDialog(dialog, ctx, h, closeSelector = "") {
    const gone = () => !dialog.isConnected || !h.visible(dialog);
    for (const action of ["cancel", "close"]) {
      if (gone() || h.stop(ctx)) break;
      const dismiss = dialogButton(dialog, action, h, closeSelector);
      if (dismiss && !h.click(dismiss, ctx)) {
        await h.waitUntil(ctx, dialog.ownerDocument.documentElement, gone, Boolean, POPUP_LEAVE_MS);
      }
    }
  }
  function dialogOptions(dialog, h) {
    const rows = dialog.querySelectorAll(
      '[role="option"], .school-list > .school-item, ul > li, ol > li, .search-results > .item, .result-list > .item'
    );
    return Array.from(rows).filter((node) => h.visible(node) && !safeClosest(node, 'a[href], button, [role="button"]')).map((node) => ({ node, text: node.textContent.trim() })).filter((item) => item.text && !GENERIC_EMPTY.test(item.text));
  }
  function dialogValueMatches(text, wanted) {
    const name = String(wanted ?? "").trim();
    const shown = String(text ?? "").trim();
    if (!name || !shown.startsWith(name)) return false;
    if (shown === name) return true;
    const suffix = shown.slice(name.length).trim();
    return Boolean(suffix.slice(1, -1).trim()) && /^(?:\([^()（）]+\)|（[^()（）]+）)$/.test(suffix);
  }
  function dialogMatch(rows, wanted) {
    const exact = rows.filter((row) => row.text === wanted);
    const matches = exact.length ? exact : rows.filter((row) => dialogValueMatches(row.text, wanted));
    return matches.length === 1 ? matches[0] : { reason: matches.length ? "ambiguous_option" : "no_option_match" };
  }
  async function openPickerDialog(ctx, h, trigger, opened) {
    const page = trigger.ownerDocument.documentElement;
    const cleanup = { el: page, nodes: [page], options: {} };
    const reason = h.click(trigger, ctx);
    const opening = await h.waitUntil(cleanup, page, opened, (list) => list.length || reason, POPUP_LEAVE_MS);
    const until = (read, limit, failure = "options_not_rendered") => h.waitUntil(ctx, opening.value[0], read, Boolean, limit).then((answer) => answer.reason === "verification_timeout" ? { reason: failure } : answer);
    return { cleanup, reason, opening, until };
  }
  async function pickHcSelector(ctx, wanted, h, info, state) {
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
        const panel2 = dialog.querySelector(".selector-panel:not(.ng-hide):not(#child-list)");
        if (!panel2?.querySelector(".selector-list") || !h.visible(panel2) || panel2.querySelector(".wait")) return null;
        return (hasFooter() || dialog.querySelector(".hc-dialog-content.no-footer")) && panel2;
      }, POPUP_LEAVE_MS);
      if (ready.reason) return ready;
      if (hasFooter()) return { reason: "unsupported_control" };
      const panel = ready.value;
      const rows = () => Array.from(panel.querySelectorAll(".selector-list > .selector-item:not(.is_disabled)")).filter(h.visible).map((node) => ({ node, text: node.querySelector("span.ellipsis-text")?.textContent.trim() })).filter((row) => row.text);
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
          const changed = current.length !== options.length || current.some(({ node, text }, i) => node !== options[i].node || text !== options[i].text);
          return changed ? current : null;
        }, 2e3);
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
  async function pickYui(ctx, wanted, h, info, state) {
    const el = info.el;
    const doc = el.ownerDocument;
    const View = doc.defaultView;
    const content = yuiBox(el).querySelector(".yui-ac-content") || yuiBox(el);
    const items = () => content.isConnected && h.visible(content) ? Array.from(content.querySelectorAll("li")).filter((li) => h.visible(li) && trim(li.textContent)) : [];
    const collapsed = () => el.getAttribute("aria-expanded") !== "true" && !items().length;
    if (!doc.hasFocus?.()) el.dispatchEvent(new View.FocusEvent("focus"));
    const lookup = async (text) => {
      const reason2 = h.stop(ctx, true);
      if (reason2) return { reason: reason2 };
      const same = (li) => h.helpers.normalizeText(li.textContent) === h.helpers.normalizeText(text);
      const texts = (list2) => list2.map((li) => trim(li.textContent)).join("\n");
      const stale = texts(items());
      h.type(el, text, ctx);
      let lastSeen = "";
      let steadySince = Date.now();
      const read = () => {
        const list2 = items();
        const seen = texts(list2);
        if (seen !== lastSeen) {
          lastSeen = seen;
          steadySince = Date.now();
        }
        return list2;
      };
      const shown = await h.waitUntil(
        ctx,
        doc.documentElement,
        read,
        (list2) => list2.length > 0 && lastSeen !== stale && (list2.some(same) || Date.now() - steadySince >= 200)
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
  async function pickDialog(ctx, raw, h, deps = {}) {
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
          const search2 = inputs[0];
          if (inputs.length !== 1 || !(safeMatches(search2, 'input[type="search"], [role="searchbox"]') || safeClosest(search2, ".search-bar, [role='search'], .school-wrap") || /搜索|查询|search/i.test(search2.placeholder))) {
            return null;
          }
          return button("ok") && (button("cancel") || button("close")) && search2;
        },
        POPUP_LEAVE_MS,
        "options_not_rendered"
      );
      if (ready.reason) return ready;
      const search = ready.value;
      const initial = new Map(dialogOptions(dialog, h).map((row) => [row.node, row.text]));
      const lists = () => Array.from(dialog.querySelectorAll('.school-list, [role="listbox"], .search-results, .result-list, ul, ol')).filter(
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
          if (emptyList && Array.from(dialog.querySelectorAll(emptySelector)).some(
            (node) => h.visible(node) && (isKnownEmpty(node) || GENERIC_EMPTY.test(trim(node.textContent)))
          )) {
            return [];
          }
          return null;
        },
        3e3,
        "options_not_rendered"
      );
      if (results.reason === "options_not_rendered" && emptyList) return { reason: "no_option_match" };
      if (results.reason) return results;
      const match = dialogMatch(results.value, wanted);
      if (match.reason) return match;
      const marked = (node) => safeMatches(node, '[aria-selected="true"], [aria-checked="true"]') || !node.hasAttribute("aria-selected") && !node.hasAttribute("aria-checked") && safeMatches(node, ".active, .selected, .is-selected");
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
  function isGenericDisabled(root, node) {
    if (isDisabledControl(root) || isDisabledControl(node)) return true;
    if (safeMatches(root, ".is-disabled, .disabled") || Boolean(safeClosest(node, ".is-disabled"))) return true;
    const inputs = nonHiddenInputs(root);
    return inputs.length > 0 && inputs.every((input) => input.disabled);
  }
  function isGenericMultiple(root) {
    return Boolean(
      root.getAttribute?.("aria-multiselectable") === "true" || classTokens(root).some((token) => /(?:^|[-_])(?:multiple|multiselect)(?:$|[-_])/i.test(token))
    );
  }
  var genericDriver = Object.freeze({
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
      let current = node;
      for (let depth = 0; current && current !== body && depth < 4; depth += 1, current = current.parentElement) {
        if (current.tagName === "FORM" || current.tagName === "HTML") break;
        const tokens = classTokens(current);
        if (tokens.some((token) => GENERIC_DATE_TOKEN.test(token) && !NOT_GENERIC_SELECT_TOKEN.test(token)) && isSingleControlScope(current, 2)) {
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
          const hasCustomTriggerCue = isAutoComplete || inputs.length > 0 && inputs.some((input) => input.readOnly || input.type === "search") || inputs.length === 0 && (current.hasAttribute("tabindex") || Boolean(current.getAttribute("role")));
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
        return nonHiddenInputs(root).map((input2) => trim(input2.value)).filter(Boolean);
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

  // src/controls/index.js
  var { fusionDriver: fusionDriver2 } = fusion_exports;
  var { iviewDriver: iviewDriver2 } = iview_exports;
  var { antdDriver: antdDriver2 } = antd_exports;
  var { elementDriver: elementDriver2 } = element_exports;
  var { arcoDriver: arcoDriver2 } = arco_exports;
  var { layuiDriver: layuiDriver2 } = layui_exports;
  var { bossDriver: bossDriver2 } = boss_exports;
  var { udDriver: udDriver2 } = ud_exports;
  var { ariaDriver: ariaDriver2 } = aria_exports;
  var { genericDriver: genericDriver2 } = generic_exports;
  var scope = typeof globalThis !== "undefined" ? globalThis : self;
  var host = typeof self !== "undefined" ? self : scope;
  var driverModules = Object.freeze({
    fusion: fusion_exports,
    iview: iview_exports,
    antd: antd_exports,
    element: element_exports,
    arco: arco_exports,
    layui: layui_exports,
    boss: boss_exports,
    ud: ud_exports,
    aria: aria_exports,
    generic: generic_exports
  });
  initCustomControls(host, { drivers: driverModules });
  initControlAdapters(host, { drivers: driverModules });
  var domSkeleton = Object.freeze({ ...dom_skeleton_exports });
  if (host.ResumeProControls) {
    host.ResumeProControls = { ...host.ResumeProControls, domSkeleton };
  }
  var defaultRegistry = createDefaultRegistry();
  defaultRegistry.register(fusionDriver2).register(iviewDriver2).register(antdDriver2).register(elementDriver2).register(arcoDriver2).register(layuiDriver2).register(bossDriver2).register(udDriver2).register(ariaDriver2).register(genericDriver2);
  var drivers = Object.freeze({
    fusion: fusionDriver2,
    iview: iviewDriver2,
    antd: antdDriver2,
    element: elementDriver2,
    arco: arcoDriver2,
    layui: layuiDriver2,
    boss: bossDriver2,
    ud: udDriver2,
    aria: ariaDriver2,
    generic: genericDriver2
  });
  host.ResumeProControlRegistry = Object.freeze({
    EVIDENCE_TIERS,
    EVIDENCE_TIER_ORDER,
    CONTROL_KINDS,
    FAILURE_REASONS,
    OPTIONAL_DRIVER_METHODS,
    isElementNode,
    isDisabledControl,
    isForbiddenControl,
    validateDriver,
    validateDetection,
    createRegistry,
    createDefaultRegistry,
    defaultRegistry,
    drivers
  });
  if (host !== scope) {
    scope.ResumeProCustomControls = host.ResumeProCustomControls;
    scope.ResumeProControls = host.ResumeProControls;
    scope.ResumeProControlRegistry = host.ResumeProControlRegistry;
  }
})();

  try {
    if (typeof module === "object" && module && typeof module.exports === "object") {
      module.exports = {
        customControls: scope.ResumeProCustomControls,
        controls: scope.ResumeProControls,
        registry: scope.ResumeProControlRegistry
      };
    }
  } catch {
    // Accessing a cross-origin frame's properties throws SecurityError.
  }
})(typeof globalThis !== "undefined" ? globalThis : self, typeof require === "function" ? require : undefined);

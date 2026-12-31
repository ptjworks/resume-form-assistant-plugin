// Library-agnostic calendar parsing, grid detection, and date/range utilities.
//
// Architectural invariant: strictly library-agnostic — ZERO UI-library CSS
// class prefixes anywhere in this file, and ZERO imports from drivers/ or legacy/.
// Library-specific cell/disabled/navigation selectors are supplied via hooks
// passed into `parseCalendarView(layer, h, hooks)`.

export const CN_MONTHS = Object.freeze([
  "一", "二", "三", "四", "五", "六",
  "七", "八", "九", "十", "十一", "十二"
]);

export const YEAR_RANGE = /^\d{4}(?:\s*年)?\s*[-–~至]\s*\d{4}(?:\s*年)?$/;
export const OTHER_MONTH_CLASS = /(?:prev|last|next|other|pre)[-_]?month|disabled|outside|out-of/i;
export const DEFAULT_CALENDAR_CELL = 'td, [role="gridcell"]';
export const DEFAULT_DISABLED_CELL = ".disabled";
export const TIME_COLUMN_TOKEN = /(?:^|[\s_-])(?:time|hour|minute|second)(?:$|[\s_-])/i;
export const DATE_TOKEN = /(?:^|[\s_-])(?:date|calendar|day)(?:$|[\s_-])/i;
export const SELECTED_TOKEN = /(?:^|[-_])selected(?:$|[-_])/i;
export const CALENDAR_CLASS = /(?:^|[-_])(?:date|calendar|datepicker|daterange)(?:$|[-_])|date-?picker/i;

// Component-noun stems that identify a leading framework namespace token
// (e.g. `<prefix>-calendar-header-month-btn`) rather than a pagination direction.
const COMPONENT_NOUN_STEM = /^(?:calendar\d*|date|picker\d*|panel|overlay|modal|dialog|popup|dropdown|input|range|form|menu|select|wrapper|body|header|footer|table|cell|row|col|content|container|btn|icon)$/;

export function trimText(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

export function pad2(value) {
  return String(value).padStart(2, "0");
}

export function yearOf(text) {
  const hit = /^(\d{4})\s*年?$/.exec(trimText(text));
  return hit ? Number(hit[1]) : 0;
}

export function monthOf(text) {
  const value = trimText(text);
  const number = /^(\d{1,2})\s*月$/.exec(value);
  const chinese = /^(十一|十二|[一二三四五六七八九十])月$/.exec(value);
  return number ? Number(number[1]) : chinese ? CN_MONTHS.indexOf(chinese[1]) + 1 : 0;
}

// Year + month combined heading (e.g. "2026 年 11 月").
export function yearMonthOf(text) {
  const hit = /^(\d{4})\s*年\s*(\d{1,2})\s*月$/.exec(trimText(text));
  return hit && Number(hit[2]) >= 1 && Number(hit[2]) <= 12
    ? { y: Number(hit[1]), m: Number(hit[2]) }
    : null;
}

// First date segment shown in text, matched at the requested calendar precision.
export function shownDate(text, mode) {
  const hit = /(\d{4})\s*(?:[-/.年]\s*(\d{1,2})\s*(?:[-/.月]\s*(\d{1,2}))?)?/.exec(String(text || ""));
  if (!hit) return "";
  if (mode === "year") return hit[1];
  if (!hit[2]) return "";
  if (mode === "month") return `${hit[1]}-${pad2(hit[2])}`;
  return hit[3] ? `${hit[1]}-${pad2(hit[2])}-${pad2(hit[3])}` : "";
}

export function dateTarget(raw, helpers) {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(helpers.normalizeDateValue(raw, "date"));
  if (day) return { y: Number(day[1]), m: Number(day[2]), d: Number(day[3]) };
  const month = /^(\d{4})-(\d{2})$/.exec(helpers.normalizeDateValue(raw, "month"));
  if (month) return { y: Number(month[1]), m: Number(month[2]), d: null };
  const year = yearOf(raw);
  return year ? { y: year, m: null, d: null } : null;
}

export function isPresentDate(text, helpers) {
  const value = trimText(text);
  return helpers?.isPresentDate?.(value)
    ?? /^(?:至今|至今在读|今|现在|present|now|till now|to date)$/i.test(value);
}

export function dateHint(ctx) {
  return [
    ctx?.entry?.binding?.label,
    ctx?.el?.getAttribute?.("placeholder"),
    ctx?.el?.getAttribute?.("aria-label")
  ].filter(Boolean).join(" ");
}

export function calendarGrid(nodes, infer = false) {
  const days = nodes.filter((el) => /^(?:0?[1-9]|[12]\d|3[01])$/.test(trimText(el.textContent)));
  const months = nodes.filter((el) => monthOf(el.textContent));
  let years = nodes.filter((el) => yearOf(el.textContent));
  // If only the heading carries "年" in a year grid, keep only the numeric cells.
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
  // Custom div/span calendars: require cohesive numeric cells and year/month headings.
  if (mode === "date" && days.length >= nodes.length * 0.6 && new Set(days.map((el) => Number(el.textContent))).size >= 28
    && ((years.length === 1 && months.length === 1) || nodes.some((el) => yearMonthOf(el.textContent)))) {
    return { days, months: [], years: [], mode };
  }
  if (mode === "month" && new Set(months.map((el) => monthOf(el.textContent))).size === 12) {
    return { days: [], months, years: [], mode };
  }
  if (mode === "year" && years.length >= nodes.length * 0.6 && new Set(years.map((el) => yearOf(el.textContent))).size >= 6
    && years.every((el) => /^(?:19|20|21)/.test(trimText(el.textContent)))) {
    return { days: [], months: [], years, mode };
  }
  return null;
}

/**
 * Strip a leading framework namespace segment from a single CSS class token
 * when the first segment is followed by a widget/component stem (e.g.
 * `<ns>-calendar-header-month-btn` or `<ns>-month-picker-panel`), while
 * preserving genuine directional tokens such as `nextYearBtn`, `prev-year`,
 * or `date-picker-forward-arrow`.
 *
 * Strictly library-agnostic: never hardcodes any framework prefix.
 * @param {string} rawClass
 * @returns {string}
 */
export function normalizeNavClassString(rawClass) {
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

/**
 * Library-agnostic calendar navigation button classifier.
 * @param {Element} el
 * @param {Element[]} inferredCells
 * @returns {{ el: Element, dir: -1 | 1, level: "year" | "month" } | null}
 */
export function parseGenericCalendarNav(el, inferredCells = []) {
  const cls = normalizeNavClassString(el.getAttribute("class"));
  const dir = /prev|last|left/.test(cls) ? -1 : /next|right/.test(cls) ? 1 : 0;
  const level = /year|decade|super|d-arrow|double/.test(cls) ? "year" : /month|arrow/.test(cls) ? "month" : "";
  if (!dir || !level || inferredCells.some((cell) => el.contains(cell))) return null;
  return { el, dir, level };
}

/**
 * Parse a calendar popup layer into structured grid/header/navigation metadata.
 * Library-specific drivers pass optional hooks (`cellSelector`,
 * `disabledCellSelector`, `parseNavButton`) rather than leaking prefixes into core.
 *
 * @param {Element} layer
 * @param {{ visible: (el: Element) => boolean }} h
 * @param {{
 *   cellSelector?: string,
 *   disabledCellSelector?: string,
 *   parseNavButton?: (el: Element, inferredCells: Element[]) => { el: Element, dir: -1 | 1, level: "year" | "month" } | null
 * }} [hooks]
 */
export function parseCalendarView(layer, h, hooks = {}) {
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
      if (node.getAttribute?.("aria-disabled") === "true" || node.hasAttribute?.("disabled")
        || (disabledSelector && node.matches?.(disabledSelector))) return true;
      if (node.matches?.(cellSelector)) return false;
    }
    return false;
  };
  const cells = (nodes, read) => nodes.map((el) => ({ value: read(el.textContent), node: el, disabled: disabledCell(el) }));
  const pickedCell = (el) => {
    for (let node = el; node && node !== layer; node = node.parentElement) {
      if (node.getAttribute?.("aria-selected") === "true"
        || String(node.getAttribute?.("class") || "").split(/\s+/).some((token) => SELECTED_TOKEN.test(token))) return true;
      if (node.matches?.(cellSelector)) return false;
    }
    return false;
  };
  const buttons = Array.from(layer.querySelectorAll("[class]"))
    .filter((el) => visible(el) && !inCell(el))
    .map((el) => parseNav(el, inferredCells))
    .filter(Boolean);

  const noYear = !headYear && !headBoth?.y && !buttons.some((button) => button.level === "year");
  const hasYearRange = headings.some((el) => YEAR_RANGE.test(trimText(el.textContent)));
  const plainMonths = inferred?.mode === "month" && noYear;
  const plainYears = inferred?.mode === "year" && noYear && !hasYearRange;
  const grid = inferred && !plainMonths && !plainYears ? inferred : marked;
  const input = Array.from(layer.querySelectorAll("input")).find(
    (el) => visible(el) && !el.readOnly && !el.disabled
      && (/(^|[-_])(?:calendar|date)[-_]?input/i.test(String(el.className || ""))
        || /^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}$/.test(trimText(el.value)))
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

/**
 * Split a two-table range calendar layer into `[leftPanel, rightPanel]`.
 * @param {Element} layer
 * @param {{ visible: (el: Element) => boolean }} h
 */
export function rangePanels(layer, h) {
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

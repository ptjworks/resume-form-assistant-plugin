// Library-agnostic option matching, bilingual label splitting, radio/checkbox
// mark discovery, and confirm-button helpers.
//
// Architectural invariant: strictly library-agnostic; zero UI-framework CSS
// class prefixes and zero driver/legacy imports.

import { safeMatches, trim } from "./dom.js";

export const INLINE_TAGS = new Set(["MARK", "SPAN", "B", "EM", "STRONG", "I"]);
export const MARK_CLASS = /radio|checkbox|check-?box|checked|unchecked/i;
export const MARK_INPUTS = 'input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"]';
export const DISABLED_CLASS = /(?:^|[\s_-])disabled(?:$|[\s_-])/i;
export const CHECKED_TOKEN = /(?:^|[-_])checked$/i;
export const CONFIRM_TEXT = /^(?:确定|确认|完成|ok|confirm|done)$/i;

export function highlightedText(node) {
  const children = Array.from(node.children);
  return (
    children.some((child) => child.tagName === "MARK")
    && children.every((child) => INLINE_TAGS.has(child.tagName) && !child.children.length)
  );
}

export function splitBilingualSlashLabel(full) {
  if (!full.includes("/")) return { text: full };
  if (/^[\x20-\x7e]+$/.test(full)) return { text: full, asciiSlash: true };
  const [first, ...rest] = full.split(/\s*\/\s*/);
  const translation = rest.join("/");
  return /[^\x00-\x7f]/.test(first) && /^[\x20-\x7e]+$/.test(translation)
    ? { text: first, translation }
    : { text: full };
}

export function bilingualAlternatives(option) {
  return option.translation ? [option.full, option.translation] : [];
}

export function clickTarget(node, hasText) {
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

export function markBeside(node, hasText, items, popup) {
  const follows = (a, b) => Boolean(a.compareDocumentPosition(b) & 4);
  for (let up = node.parentElement, depth = 0; up && up !== popup && depth < 2; up = up.parentElement, depth += 1) {
    const others = items.filter((other) => other !== node && up.contains(other));
    if (others.some((other) => follows(other, node))) return null;
    const marks = Array.from(up.children)
      .filter((child) => !child.contains(node) && !hasText(child))
      .flatMap((child) => [child, ...child.querySelectorAll("*")])
      .filter((el) => safeMatches(el, MARK_INPUTS) || MARK_CLASS.test(String(el.getAttribute?.("class") || "")))
      .filter((el) => !(follows(node, el) && others.some((other) => follows(el, other))));
    const outer = marks.filter((el) => !marks.some((other) => other !== el && other.contains(el)));
    if (outer.length) return outer.length === 1 ? outer[0] : null;
  }
  return null;
}

export function optionMark(node, hasText, items, popup) {
  const marks = Array.from(
    node.querySelectorAll('input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"], [class]')
  ).filter(
    (el) =>
      safeMatches(el, 'input, [role="radio"], [role="checkbox"]')
      || (!hasText(el) && MARK_CLASS.test(String(el.getAttribute?.("class") || "")))
  );
  const outer = marks.filter((el) => !marks.some((other) => other !== el && other.contains(el)));
  const picked = outer.length === 1 ? outer[0] : !outer.length && items ? markBeside(node, hasText, items, popup) : null;
  if (!picked || safeMatches(picked, "input")) return picked;
  const inputs = picked.querySelectorAll('input[type="radio"], input[type="checkbox"]');
  return inputs.length === 1 ? inputs[0] : picked;
}

export function disabledMark(mark, limit) {
  if (!mark) return false;
  for (let current = mark; current && current !== limit; current = current.parentElement) {
    if (
      current.disabled
      || current.getAttribute?.("aria-disabled") === "true"
      || DISABLED_CLASS.test(String(current.getAttribute?.("class") || ""))
    ) {
      return true;
    }
  }
  return false;
}

export function hiddenMark(mark, limit) {
  if (!mark || safeMatches(mark, "input")) return false;
  for (let current = mark; current && current !== limit; current = current.parentElement) {
    if (current.hidden) return true;
    const css = current.ownerDocument?.defaultView?.getComputedStyle?.(current);
    if (css && (css.display === "none" || css.visibility === "hidden")) return true;
  }
  return false;
}

export function markLimit(option, popup) {
  return option?.node && option.mark && option.node.contains(option.mark) ? option.node.parentElement : popup;
}

export function activeMark(option, popup) {
  return option?.mark && !hiddenMark(option.mark, markLimit(option, popup)) ? option.mark : null;
}

export function activationTarget(option, popup) {
  const mark = activeMark(option, popup);
  if (mark) return mark;
  return option.mark ? clickTarget(option.node, (el) => Boolean(trim(el.textContent))) : option.target || option.node;
}

export function confirmText(el) {
  return trim(el.textContent).replace(/([\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])/g, "$1");
}

export function confirmButton(layer, h) {
  const found = Array.from(layer.querySelectorAll("*")).filter(
    (el) =>
      h.visible(el)
      && CONFIRM_TEXT.test(confirmText(el))
      && !Array.from(el.children).some((child) => CONFIRM_TEXT.test(confirmText(child)))
  );
  return found.length === 1 ? found[0] : null;
}

export function optionTarget(node) {
  const hasText = (el) => Boolean(trim(el.textContent));
  return optionMark(node, hasText) || clickTarget(node, hasText);
}

export function isChecked(node) {
  const InputCtor = node?.ownerDocument?.defaultView?.HTMLInputElement;
  if (InputCtor && node instanceof InputCtor) return node.checked;
  return [node, ...node.querySelectorAll("[aria-checked], [class]")].some(
    (el) =>
      el.getAttribute("aria-checked") === "true"
      || String(el.getAttribute("class") || "").split(/\s+/).some((token) => CHECKED_TOKEN.test(token))
  );
}

export function unmatchedOptionReason(list, value, helpers, partial) {
  if (partial) return "no_option_match";
  const target = helpers.normalizeText(value);
  const possible = list.filter((option) => {
    if (helpers.isPlaceholderOption(option)) return false;
    const text = helpers.normalizeText(option.text);
    return text.includes(target) || target.includes(text);
  });
  return possible.length > 1 ? "ambiguous_option" : "no_option_match";
}

export function countryOption(list, value, binding, helpers, partial = false) {
  const wanted = helpers.controlChoiceValue(binding, list, value);
  if (wanted === null || (partial && !helpers.isSameOptionText(wanted, value))) return { reason: "no_option_match" };
  if (wanted === "") return { reason: "ambiguous_option" };
  const hits = list.filter((option) => !helpers.isPlaceholderOption(option) && helpers.isSameOptionText(option.text, wanted));
  if (!hits.length) return { reason: unmatchedOptionReason(list, wanted, helpers, partial) };
  return hits.length === 1 ? { option: hits[0] } : { reason: "ambiguous_option" };
}

export function matchOption(list, value, helpers, partial = false, englishLevel = false, scanned = false) {
  const original = list;
  if (list.some((option) => option.translation)) {
    const target = trim(value).toLowerCase();
    list = list.map((option) =>
      option.translation?.toLowerCase() === target ? { ...option, text: option.translation } : option
    );
  }
  const allowEnglishSynonyms = englishLevel && (!partial || scanned);
  const same = (option) =>
    [option.value, option.text].some(
      (text) =>
        trim(text) === trim(value)
        || (helpers.isSameOptionText
          ? helpers.isSameOptionText(text, value, allowEnglishSynonyms)
          : helpers.normalizeText(text) === helpers.normalizeText(value))
    );
  const index = helpers.findSelectOptionIndex(list, value, englishLevel);
  if (index >= 0 && (partial || list[index].asciiSlash) && !same(list[index])) return { reason: "no_option_match" };
  if (index < 0) {
    if (allowEnglishSynonyms && list.filter((option) => !helpers.isPlaceholderOption(option) && same(option)).length > 1) {
      return { reason: "ambiguous_option" };
    }
    return { reason: unmatchedOptionReason(list, value, helpers, partial) };
  }
  const remaining = list.map((option, at) => (at === index ? { ...option, disabled: true } : option));
  const another = helpers.findSelectOptionIndex(remaining, value, englishLevel);
  if (another >= 0) {
    const exact = (option) => [trim(option.value), trim(option.text)].includes(trim(value));
    const normalized = (option) =>
      [option.value, option.text].some((text) => helpers.normalizeText(text) === helpers.normalizeText(value));
    if (
      (exact(list[index]) && exact(list[another]))
      || (!exact(list[index]) && normalized(list[index]) && normalized(list[another]))
    ) {
      return { reason: "ambiguous_option" };
    }
  }
  return { option: original[index] };
}

export function sameOption(list, value, helpers) {
  const usable = list.filter((option) => !option.disabled);
  const texts = (option) =>
    [option.text, option.value, option.full, option.translation].filter((text) => text != null).map(String);
  const exact = usable.filter((option) => texts(option).some((text) => trim(text) === trim(value)));
  const pool = exact.length
    ? exact
    : usable.filter((option) => texts(option).some((text) => helpers.normalizeText(text) === helpers.normalizeText(value)));
  return pool.length === 1 ? { option: pool[0] } : { reason: pool.length > 1 ? "ambiguous_option" : "no_option_match" };
}

function hasUsableSearchBase(base) {
  const cjk = (base.match(/[\u4e00-\u9fff]/g) || []).length;
  if (cjk >= 2) return true;
  const ascii = (base.match(/[A-Za-z]/g) || []).length;
  return ascii >= 4;
}

export function searchBaseTerm(value) {
  const raw = trim(value);
  if (!raw) return "";
  let base = raw;
  for (;;) {
    const next = trim(base.replace(/\s*[（(][^()（）]+[）)]\s*$/, ""));
    if (next === base) break;
    base = next;
  }
  const dashSplit =
    /^(.*?[\u4e00-\u9fff])\s*[-–—－]\s*\S.*$/.exec(base)
    || /^(.+?)\s*[-–—－]\s*[\u4e00-\u9fff].*$/.exec(base)
    || /^(.+?)\s+[-–—－]\s+\S.*$/.exec(base);
  if (dashSplit) {
    base = trim(dashSplit[1]);
    for (;;) {
      const next = trim(base.replace(/\s*[（(][^()（）]+[）)]\s*$/, ""));
      if (next === base) break;
      base = next;
    }
  }
  if (!base || base === raw || !hasUsableSearchBase(base)) return "";
  return base;
}

export function optionSearchPlan(helpers, value, label, englishLevel) {
  const terms = label && helpers.educationSearchTerms?.(label, value);
  const education = Boolean(terms) || Boolean(label && helpers.isEducationLevelLabel?.(label));
  if (terms) {
    const text = String(value).trim();
    const original =
      helpers.normalizeText(text.normalize("NFKC")) !== helpers.normalizeText(terms[0]) ? text : undefined;
    return { queries: original ? [original, ...terms] : terms, original, education };
  }
  const first = helpers.optionSearchText?.(value) ?? value;
  const alternate = englishLevel
    ? helpers.englishLevelSearchAlternative?.(value)
    : !education
      ? searchBaseTerm(first)
      : "";
  const norm =
    typeof helpers?.normalizeText === "function"
      ? (text) => helpers.normalizeText(text)
      : (text) => trim(text).toLowerCase();
  const queries = [first].filter(Boolean);
  if (alternate && norm(alternate) !== norm(first)) queries.push(alternate);
  return { queries, education };
}

export function hasGenericEmptyText(layers, { visible, emptyRe, loadingRe }) {
  return layers.some(
    (layer) =>
      layer?.isConnected
      && Array.from(layer.querySelectorAll("*")).some((node) => {
        const text = trim(node.textContent);
        return (
          emptyRe.test(text)
          && !loadingRe.test(text)
          && !Array.from(node.children).some((child) => trim(child.textContent))
          && visible(node)
        );
      })
  );
}

export function isCheckedNode(el) {
  return (
    Boolean(el)
    && (el.getAttribute("aria-checked") === "true"
      || el.getAttribute("aria-selected") === "true"
      || el.checked === true
      || String(el.getAttribute("class") || "")
        .split(/\s+/)
        .some((token) => /(?:checked|selected)$/i.test(token) && !/un-?(?:checked|selected)$/i.test(token)))
  );
}

export function isExpandableOption(node, { expandClass, expandCamel }) {
  return [node, ...node.querySelectorAll("[class], [aria-expanded], [aria-haspopup]")].some(
    (el) =>
      el.hasAttribute("aria-expanded")
      || (el.hasAttribute("aria-haspopup") && el.getAttribute("aria-haspopup") !== "false")
      || expandClass.test(String(el.getAttribute("class") || ""))
      || expandCamel.test(String(el.getAttribute("class") || ""))
  );
}

export function createEmptyStateTracker({ timeoutMs = 2000, now = () => Date.now() } = {}) {
  const budget = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 2000;
  const fastMs = Math.min(80, Math.floor(budget / 4));
  const steadyMs = Math.min(500, Math.max(fastMs, Math.floor(budget / 3)));
  let emptySince = 0;
  let sawLoading = false;
  const settled = (isEmpty, hasItems) => {
    if (!isEmpty || hasItems) {
      emptySince = 0;
      return false;
    }
    const current = now();
    if (!emptySince) emptySince = current;
    return current - emptySince >= (sawLoading ? fastMs : steadyMs);
  };
  return {
    noteLoading(isLoading) {
      if (isLoading) {
        sawLoading = true;
        emptySince = 0;
      }
      return Boolean(isLoading);
    },
    settledInitial(isEmpty, hasItems = false) {
      return settled(isEmpty, hasItems);
    },
    settledAfterQuery({ isEmpty, hasItems = false, hadOptions = false, emptyBefore = false, textChanged = false }) {
      return settled(isEmpty && (sawLoading || hadOptions || !emptyBefore || textChanged), hasItems);
    },
    sawLoading: () => sawLoading
  };
}

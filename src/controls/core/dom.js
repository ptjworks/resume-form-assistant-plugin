// Library-agnostic DOM traversal, visibility, dialog, and region-path helpers.
//
// Architectural invariant: strictly library-agnostic; zero UI-framework CSS
// class prefixes and zero driver/legacy imports.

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

export function trim(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

export function defaultShown(node, isExtraHidden = null) {
  for (let current = node; current; current = current.parentElement) {
    if (
      current.hidden
      || current.getAttribute?.("aria-hidden") === "true"
      || (typeof isExtraHidden === "function" && isExtraHidden(current))
    ) {
      return false;
    }
    const css = current.ownerDocument?.defaultView?.getComputedStyle?.(current);
    if (css && (css.display === "none" || css.visibility === "hidden")) return false;
  }
  return true;
}

// For an already identified label, keep the original spacing across inline
// highlights and omit hidden copies. A title can itself be the label.
export function visibleLabelText(label, shown = defaultShown, skip = "") {
  const walker = label.ownerDocument.createTreeWalker(label, 4);
  let text = "";
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (skip && safeClosest(parent, skip)) continue;
    if (shown(parent) && (shown === defaultShown || defaultShown(parent))) text += node.data;
  }
  return trim(text);
}

export const NOT_VALUE_TOKEN = /(?:^|[-_])(?:title|placeholder)$/i;
export const ARIA_POPUP_CONTENT =
  '[role="listbox"], [role="tree"], [role="menu"], [role="option"], [role="treeitem"], [role="menuitem"]';

export function innerPopup(node, root, el) {
  const frame = el?.closest?.("label");
  if (!frame || !root.contains(frame) || node === root || !root.contains(node) || node.contains(frame) || frame.contains(node)) {
    return false;
  }
  for (let current = node; current && current !== root; current = current.parentElement) {
    if (current.ownerDocument?.defaultView?.getComputedStyle?.(current)?.position === "fixed") return true;
  }
  return false;
}

export function shownText(
  root,
  el,
  { ariaSelection = false, shown = defaultShown, extraSkipSelector = "" } = {}
) {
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
    if (
      parent
      && !["SCRIPT", "STYLE", "TEMPLATE"].includes(parent.tagName)
      && trim(node.data)
      && shown(parent)
      && !notValue(parent)
    ) {
      parts.push(trim(node.data));
    }
  }
  return trim(parts.join(" "));
}

export const DIALOG_WORD = /^(?:modal|dialog|drawer)$/i;
export const PREFIXED_DIALOG = /^[A-Z][a-z]*(?:Modal|Dialog|Drawer)$/;
export const DIALOG_PART =
  /^(?:wrap|wrapper|container|root|mask|content|body|box|panel|paper|inner|main|layer|popup)$/i;
export const HASH_PART = /^(?=.*\d|.[^A-Z]*[A-Z])(?![A-Za-z][a-z]+(?:[A-Z][a-z]+)+$)[A-Za-z0-9]{1,10}$/;

export function dialogWord(token) {
  const parts = token.split(/[-_]+/).filter(Boolean);
  const at = parts.findIndex((part) => DIALOG_WORD.test(part) || PREFIXED_DIALOG.test(part));
  const next = parts[at + 1];
  return at >= 0 && (next === undefined || DIALOG_PART.test(next) || HASH_PART.test(next)) ? parts[at] : "";
}

export function dialogOf(node, { dialogSelector = "", expandSelector = null } = {}) {
  const body = node?.ownerDocument?.body;
  const View = node?.ownerDocument?.defaultView;
  const floating = (el) => {
    for (let current = el; current && current !== body; current = current.parentElement) {
      if (View?.getComputedStyle?.(current)?.position === "fixed") return true;
    }
    return false;
  };
  for (let current = node?.parentElement; current && current !== body; current = current.parentElement) {
    const sel = dialogSelector
      ? (typeof expandSelector === "function" ? expandSelector(current, dialogSelector) : dialogSelector)
      : "";
    if (sel && safeMatches(current, sel)) return current;
    const words = String(current.getAttribute?.("class") || "").split(/\s+/).map(dialogWord).filter(Boolean);
    if (words.some((word) => !/drawer$/i.test(word)) || (words.length && floating(current))) return current;
  }
  return null;
}

export function visibleDialogs(info, h, { dialogSelector = "", expandSelector = null } = {}) {
  const doc = info.el.ownerDocument;
  const selector = dialogSelector
    ? (typeof expandSelector === "function" ? expandSelector(doc, dialogSelector) : dialogSelector)
    : 'dialog, [role="dialog"], [role="alertdialog"], [aria-modal="true"], .modal';
  const candidates = doc.querySelectorAll(
    `${selector}, [class*="modal" i], [class*="dialog" i], [class*="drawer" i]`
  );
  return Array.from(candidates).filter(
    (node) =>
      !node.contains(info.root)
      && (safeMatches(node, selector)
        || (node.firstElementChild
          && doc.defaultView?.getComputedStyle?.(node)?.position === "fixed"
          && dialogOf(node.firstElementChild, { dialogSelector, expandSelector }) === node))
      && h.visible(node)
  );
}

export function pressSpot(root, dialog) {
  for (let current = root.parentElement; current && dialog.contains(current); current = current.parentElement) {
    if (
      !safeMatches(
        current,
        'input, textarea, select, button, a[href], label, summary, [role="button"], [role="link"], [contenteditable="true"]'
      )
    ) {
      return current;
    }
  }
  return null;
}

export function press(target) {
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

export const PATH_SEPARATORS = /[\s\u3000/／>＞→\-－—·•,，、|｜]+/g;
export const COUNTRY_NAMES = /^(?:中国|中国大陆|中华人民共和国)$/;

export function domesticGroup(text) {
  return text === "国内" || COUNTRY_NAMES.test(text);
}

export function dialogRegionMatches(values, chosen, reached, regions) {
  const parts = values.join("/").split(PATH_SEPARATORS).filter(Boolean);
  if (domesticGroup(parts[0])) parts.shift();
  const named = reached.filter((part) => !part.placeholder);
  if (!parts.length || !named.length) return false;
  const labels = chosen.join("/").split(PATH_SEPARATORS).filter(Boolean);
  if (domesticGroup(labels[0])) labels.shift();
  if (
    labels.length >= named.length
    && parts.length === labels.length
    && parts.every((part, index) => part === labels[index])
  ) {
    return true;
  }
  const matches = (path) =>
    parts.length === path.length && parts.every((part, index) => regions.matches(part, path[index]));
  return matches(reached) || matches(named);
}

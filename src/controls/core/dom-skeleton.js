// Strictly zero-PII, library-agnostic structural DOM skeleton serializer for
// private-layer failure diagnostics.
//
// Architectural invariant: strictly library-agnostic; zero UI-framework CSS
// class prefixes and zero driver/legacy/extension imports.

const DEFAULT_MAX_DEPTH = 5;
const DEFAULT_MAX_NODES = 40;
const DEFAULT_MAX_BYTES = 700;
const DEFAULT_MAX_CLASSES = 4;
const MAX_CHILDREN_INSPECT = 80;

const SKIP_SUBTREE_TAGS = new Set([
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

const LEAF_ONLY_TAGS = new Set(["svg", "textarea"]);
const TAG_RE = /^[a-z][a-z0-9-]{0,23}$/;
const CLASS_TOKEN_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/;
const FIVE_DIGITS_RE = /\d{5,}/;
const HEX_HASH_SEG_RE = /^(?=.*\d)[0-9a-f]{8,}$/i;
const LONG_ALNUM_HASH_SEG_RE = /^(?=.*\d)(?=.*[a-zA-Z])[a-zA-Z0-9]{12,}$/;
const ALT_HASH_SEG_RE = /(?:[a-zA-Z]\d|\d[a-zA-Z]){3,}/;
const CREDENTIAL_TOKEN_RE =
  /^(?:eyJ|gh[pousr]_|github_pat_|xox[baprs]-|(?:sk|oc_sk|key|token|secret|passwd|password|auth|cookie|jwt)[-_])/i;

const SAFE_TYPES = new Set([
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

export const SAFE_ROLES = Object.freeze([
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
const SAFE_ROLE_SET = new Set(SAFE_ROLES);

const ITEM_TAGS = new Set(["li", "option", "tr", "dd"]);
const ITEM_ROLES = new Set([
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

const BOOLEAN_ATTRS = ["readonly", "disabled", "multiple", "hidden"];
const ARIA_TRI_ATTRS = [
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
const ARIA_TRI_VALUES = new Set(["true", "false", "mixed"]);
const ARIA_ENUM_ATTRS = [
  ["aria-haspopup", new Set(["true", "false", "menu", "listbox", "tree", "grid", "dialog"])],
  ["aria-autocomplete", new Set(["none", "inline", "list", "both"])],
  ["aria-live", new Set(["off", "polite", "assertive"])]
];

const SENSITIVE_INPUT_TYPES = new Set(["password", "hidden"]);
const SENSITIVE_AUTOCOMPLETE_RE = /one-time-code|cc-|current-password/i;
const SENSITIVE_INPUT_META_RE =
  /密码|口令|验证码|校验码|授权码|密钥|私钥|令牌|password|passwd|captcha|vcode|verify[-_]?code|sms[-_]?code|otp|token|secret/i;
const CAPTCHA_CONTAINER_RE =
  /(?:^|[-_\s])(?:captcha|recaptcha|hcaptcha|turnstile|vcode|verify[-_]?code|sms[-_]?code)(?:$|[-_\s])|验证码|校验码/i;

const EMPTY_TEXT_RE =
  /^(?:无匹配数据|无数据|暂无数据|暂无匹配|没有数据|暂无结果|暂无搜索结果|无结果|这里什么都没有|no data|no matching data|no match|no results?|empty)(?:[.。!！]|…|\.{2,3})?$/i;
const LOADING_TEXT_RE =
  /^(?:加载中|正在加载|搜索中|请求中|拼命加载中|loading|searching)(?:[.。!！]|…|\.{1,3})?$/i;

function utf8Bytes(text) {
  let size = 0;
  for (const ch of String(text)) {
    const code = ch.codePointAt(0);
    size += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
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

export function isSafeClassToken(token) {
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
  const seen = new Set();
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
      /* ignore hostile attribute getter */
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

  const childShape =
    node.children.map((c) => c.shapeSig).join(",") + (node.depthCut ? ",…" : "");
  const shapeSig = `${node.tag}:${node.role}:${node.type}:${node.textState}(${childShape})`;
  const childSigs = node.children.map((c) => (c.repeated ? `${c.sig}\x01*` : c.sig)).join("\x02");
  const sig = `${header}\x03${childSigs}${node.depthCut ? "\x00d" : ""}${node.childCut ? "\x00…" : ""}`;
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
  const textState =
    a.textState === b.textState
      ? a.textState
      : a.textState || b.textState
        ? "[text]"
        : "";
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
  const bySig = new Map();
  const byGroup = new Map();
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
      if (exactIdx !== undefined) {
        kept[exactIdx].repeated = true;
        continue;
      }

      const groupKey = foldGroupKey(childNode);
      const groupIdx = byGroup.get(groupKey);
      if (groupIdx !== undefined) {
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

export function serializeDomSkeleton(root, options = {}) {
  if (!root || root.nodeType !== 1 || root.isConnected === false) return "";
  const maxDepth = Number.isInteger(options.maxDepth) && options.maxDepth >= 0 ? options.maxDepth : DEFAULT_MAX_DEPTH;
  const maxNodes = Number.isInteger(options.maxNodes) && options.maxNodes >= 1 ? options.maxNodes : DEFAULT_MAX_NODES;
  const maxBytes = Number.isInteger(options.maxBytes) && options.maxBytes >= 3 ? options.maxBytes : DEFAULT_MAX_BYTES;
  const maxClasses =
    Number.isInteger(options.maxClasses) && options.maxClasses >= 0 ? options.maxClasses : DEFAULT_MAX_CLASSES;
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
    // Reserve 4 bytes for trailing "\n…" if truncation occurs.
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

export function captureControlSkeleton(controlRoot, popupRoot = null, options = {}) {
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
    ...(control ? { control } : {}),
    ...(popup ? { popup } : {})
  };
}

const SKELETON_CLASS_HEAD_RE = /^( {0,16}[a-z][a-z0-9-]{0,23})((?:\.[A-Za-z][A-Za-z0-9_-]{0,39})+)(.*)$/;

function normalizeResumeToken(text) {
  return String(text ?? "").normalize("NFKC").replace(/\s+/g, "").toLowerCase();
}

export function redactSkeleton(skeleton, values = []) {
  if (typeof skeleton !== "string" || !skeleton) return "";
  if (!Array.isArray(values) || !values.length) return skeleton;
  const needles = [];
  const seen = new Set();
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
  return skeleton
    .split("\n")
    .map((line) => {
      const match = SKELETON_CLASS_HEAD_RE.exec(line);
      if (!match) return line;
      const kept = match[2]
        .slice(1)
        .split(".")
        .filter((cls) => {
          const lower = cls.normalize("NFKC").toLowerCase();
          const compact = lower.replace(/[-_]+/g, "");
          return !needles.some((needle) => lower.includes(needle) || compact.includes(needle));
        });
      return `${match[1]}${kept.length ? `.${kept.join(".")}` : ""}${match[3]}`;
    })
    .join("\n");
}

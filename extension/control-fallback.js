// #675（#649 第 3 批 b）：控件兜底共享模块。
// 运行时（content.js / ai-worker.js）与测评（scripts/eval-control-recognition.mjs）共用同一份
// 局部大纲生成、禁止元素识别、提示词、封闭字段校验；运行时另负责把模型回答翻译成现有控件操作、
// 核对最终写入值，以及生成 / 回放本站配方 v1 的可选操作方式（op）。
(function attachResumeProControlFallback(scope) {
  const DEFAULT_URL = "https://jobs.example.test/apply";
  const KINDS = ["select", "cascader", "date", "autocomplete", "multi-select", "radio", "checkbox", "text", "site-dialog", "unknown"];
  const FAMILIES = ["antd", "element", "arco", "iview", "layui", "boss", "moka", "beisen", "yui", "aria", "generic", "unknown"];
  const FIELDS = ["kind", "family", "trigger", "input", "popup", "option", "confirm", "display", "dateMethod", "giveUp"];
  const REF_FIELDS = ["trigger", "input", "popup", "option", "confirm", "display"];
  // 插件会去点、去打字、去里面找选项的字段：写了标〔不可选〕的元素，代码直接判为放弃（display 只是读值，不算）。
  const ACTION_FIELDS = ["trigger", "input", "popup", "option", "confirm"];
  const OP_KINDS = new Set(["select", "cascader", "date", "autocomplete", "multi-select"]);

  // 控件没操作成功的原因码（值对不上、日期不对、写入前核对拦截、用户改动/取消都不在此列）。
  const FALLBACK_REASONS = new Set([
    "unsupported_control",
    "selection_not_committed",
    "options_not_rendered",
    "options_timeout",
    "ambiguous_popup",
    "cascade_timeout",
    "cascade_unsupported",
    "verification_timeout",
    "operation_failed",
    "readonly_picker",
    "value_not_committed",
    "value_reverted"
  ]);
  const TEXT_REVERT_REASONS = new Set(["value_not_committed", "value_reverted"]);
  const CUSTOM_CONTROL_KINDS = new Set(["custom-select", "cascader", "date", "date-picker", "autocomplete"]);
  const NON_FALLBACK_CONTROL_KINDS = new Set(["native-select", "radio", "checkbox", "textarea", "contenteditable"]);
  const NATIVE_NON_FALLBACK_INPUTS = new Set(["file", "password", "hidden", "submit", "reset", "button", "image", "checkbox", "radio", "date", "month", "datetime-local", "time", "week", "range", "color"]);

  const MAX_LINES = 220;
  const MAX_RUN = 8;
  const KEEP_RUN = 6;
  const MAX_TEXT = 24;
  const MAX_CLASSES = 8;
  const USER_BUDGET_BYTES = 45_000;
  const MAX_BATCH_ITEMS = 12;
  const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "TEMPLATE", "NOSCRIPT", "BR", "HR", "WBR"]);
  // 运行时与配方共用的禁用标签（不允许出现在 op 或确认按钮中）。
  const FORBIDDEN_SPEC_TAGS = new Set(["script", "style", "template", "noscript", "iframe", "frame", "object", "embed", "a", "area", "form", "meta", "link"]);
  const PLACEHOLDERISH = /^(?:请选择|请输入|请填写|请搜索|选择|未选择|未设置|未填写|暂未选择|暂无|select|please select|choose|search)/i;
  const WIRES = ["aria-controls", "aria-owns", "aria-labelledby", "aria-activedescendant"];
  const SHOWN_ATTRS = ["role", "aria-expanded", "aria-haspopup", "aria-autocomplete", "aria-selected", "aria-checked", "aria-disabled",
    "aria-multiselectable", "aria-modal", "aria-readonly", "aria-required", "contenteditable"];
  // 弹层里确定按钮采用白名单 + 禁用词双校验（运行时与配方共用一份）：
  // 只有弹层内、去掉空白后命中组件确认词白名单且不命中禁用词的按钮才允许点击。
  const CONFIRM_ALLOW = /^(?:确定|确认|完成|选好了|ok|confirm|done)$/i;
  const CONFIRM_DENY = /提交|投递|保存|发送|申请|报名|下一步|下一题|上一步|继续|登录|注册|注销|删除|移除|清空|重置|退出|返回|关闭|取消|支付|submit|apply|save|send|next|prev|continue|register|signup|delete|remove|reset|clear|logout|signout|login|signin|cancel|back|close|pay/i;
  const GENERIC_EMPTY = /^(?:暂无数据|无匹配数据|没有数据|无数据|这里什么都没有|暂无搜索结果|加载中|搜索中|no data|no results?|loading)/i;
  const GENERIC_ACTION = /^(?:确定|确认|完成|选好了|取消|关闭|清空|清空已选|重置|全选|已选\s*\d+\s*\/\s*\d+|ok|cancel|confirm|done|clear|reset)$/i;
  const OTHER_MONTH = /(?:prev|last|next|other|pre)[-_]?month|disabled|outside|out-of/i;
  const PATH_SEPARATORS = /[\s\u3000/／>＞→\-－—·•,，、|｜]+/g;
  const PRESENT = /^(?:至今|至今在读|今|现在|present|now|till now|to date)$/i;

  const outlineApi = () => scope.ResumeProPageOutline || (typeof require === "function" ? require("./page-outline.js") : null);
  const customApi = () => scope.ResumeProCustomControls || (typeof require === "function" ? require("./custom-controls.js") : null);
  const regionsApi = () => scope.ResumeProRegions || (typeof require === "function" ? require("./region-data.js") : null);

  const squash = (text) => String(text ?? "").replace(/\s+/g, " ").trim();
  const clip = (text, max) => { const list = Array.from(String(text ?? "")); return list.length > max ? `${list.slice(0, max - 1).join("")}…` : text; };
  const keyOf = (el) => el?.getAttribute?.("data-k") || null;
  const defaultSnapshotShown = (el) => Boolean(el) && !el.closest?.('[data-vis="0"]');
  const attr = (el, name) => String(el?.getAttribute?.(name) ?? "");
  const norm = (text) => String(text ?? "").normalize("NFKC").replace(/\s+/g, "").toLowerCase();
  const pad2 = (value) => String(value).padStart(2, "0");

  // ---------- 触发条件 ----------

  function isCustomControlEntry(entry, el) {
    if (CUSTOM_CONTROL_KINDS.has(entry?.controlKind)) return true;
    if (entry?.pickerType) return true;
    if (!el || el.nodeType !== 1) return false;
    const role = String(el.getAttribute?.("role") || "").toLowerCase();
    if (["combobox", "listbox", "spinbutton"].includes(role)) return true;
    if (el.hasAttribute?.("aria-haspopup") || el.hasAttribute?.("aria-autocomplete") || el.hasAttribute?.("aria-controls")) return true;
    if (el.readOnly) return true;
    return false;
  }

  // 深度填写（tier=strong）且为控件操作失败时才做兜底。常规填写、值问题、写入前核对拦截、原生非自定义控件都不兜底。
  // value_reverted / value_not_committed 仅在自定义控件（下拉、日期、级联、联想框等）上触发，普通文本框不触发。
  function shouldFallback({ tier, entry, match, reason, url = DEFAULT_URL } = {}) {
    if (tier !== "strong") return false;
    if (!entry || !match || match.blocked) return false;
    if (!String(match.value ?? "").trim()) return false;
    if (!FALLBACK_REASONS.has(reason)) return false;
    if (entry.kind === "radio") return false;
    const el = entry.kind === "element" ? entry.element : entry;
    if (!el || el.nodeType !== 1 || el.isConnected === false || el.disabled) return false;
    if (NON_FALLBACK_CONTROL_KINDS.has(entry.controlKind)) return false;
    if (TEXT_REVERT_REASONS.has(reason) && !isCustomControlEntry(entry, el)) return false;
    const tag = String(el.tagName || "").toUpperCase();
    if (tag === "SELECT" || tag === "TEXTAREA") return false;
    if (tag === "INPUT" && NATIVE_NON_FALLBACK_INPUTS.has(String(el.getAttribute?.("type") || "text").toLowerCase())) return false;
    if (forbiddenReason(el, url)) return false;
    return true;
  }

  // ---------- 禁止元素与局部大纲 ----------

  function resolveBaseUrl(el, url) {
    const base = el?.ownerDocument?.baseURI;
    if (base && /^https?:/i.test(base)) return base;
    const baseEl = el?.ownerDocument?.querySelector?.("base[href]");
    if (baseEl) {
      try { return new URL(baseEl.getAttribute("href") || "", url).href; } catch { /* fall through */ }
    }
    return url;
  }

  function hrefKind(el, url) {
    const raw = String(el.getAttribute("href") || "").trim();
    if (raw === "#") return "同页";
    if (/^#(?:\/|!)/.test(raw)) return "跨页";
    if (raw.startsWith("#")) return "同页";
    if (/^javascript:/i.test(raw)) return /^javascript:\s*(?:void\s*\(?\s*0\s*\)?\s*;?|;|\/\/.*)?\s*$/i.test(raw) ? "同页" : "跨页";
    const baseUrl = resolveBaseUrl(el, url);
    try {
      const here = new URL(url);
      if (!raw) {
        const base = new URL(baseUrl);
        if (base.origin !== here.origin) return "跨站";
        return base.pathname === here.pathname && base.search === here.search ? "同页" : "跨页";
      }
      const target = new URL(raw, baseUrl);
      if (target.origin !== here.origin) return "跨站";
      if (target.pathname !== here.pathname || target.search !== here.search) return "跨页";
      if (/^#(?:\/|!)/.test(target.hash)) return "跨页";
      return "同页";
    } catch { return "跨站"; }
  }

  function isCrossOriginIframe(el, url) {
    if (!el || el.tagName !== "IFRAME") return false;
    if (el.getAttribute("data-xo") === "1") return true;
    const src = String(el.getAttribute("src") || "").trim();
    if (src && !/^about:blank$/i.test(src) && !/^javascript:/i.test(src)) {
      try {
        if (new URL(src, resolveBaseUrl(el, url)).origin !== new URL(url).origin) return true;
      } catch {
        return true;
      }
    }
    try {
      if (el.contentWindow && !el.contentDocument) return true;
    } catch {
      return true;
    }
    return false;
  }

  function tagText(el, url) {
    const tag = el.tagName.toLowerCase();
    if (tag === "input") return `input[${String(el.getAttribute("type") || "text").toLowerCase()}]`;
    if (tag === "button") {
      const type = String(el.getAttribute("type") || "").toLowerCase();
      return type === "submit" || (!type && el.closest("form")) ? "button[submit]" : type === "reset" ? "button[reset]" : "button";
    }
    if ((tag === "a" || tag === "area") && el.hasAttribute("href")) return `${tag}(${hrefKind(el, url)})`;
    if (tag === "iframe") return isCrossOriginIframe(el, url) ? "iframe(跨域，里面看不到)" : "iframe";
    return tag;
  }

  // 插件代码不让模型选、也不让回放点的元素：会提交表单的按钮、会离开本页的链接（a / area 的跨页、跨站及哈希路由）、跨域框架，以及它们里面的元素。
  function forbiddenReason(el, url = DEFAULT_URL) {
    for (let node = el; node && node.nodeType === 1 && node.tagName !== "BODY"; node = node.parentElement) {
      const tag = tagText(node, url);
      if (["button[submit]", "input[submit]", "input[image]"].includes(tag)) return "submit";
      if (tag === "a(跨页)" || tag === "a(跨站)" || tag === "area(跨页)" || tag === "area(跨站)") return "leave";
      if (node.tagName === "IFRAME" && isCrossOriginIframe(node, url)) return "cross-origin";
    }
    return "";
  }

  // 控件附近的范围：从 anchor 往上找，直到再往上就会装进别的题目的输入框（按钮、链接不算题目，这样旁边的提交按钮也在范围里）。
  function zoneOf(anchor, shownIn = defaultSnapshotShown, exclude = () => false) {
    const isField = (el) => !exclude(el) && (el.matches?.("input:not([type=hidden]), textarea, iframe, [role=combobox], [contenteditable]:not([contenteditable=false])")
      || (el.matches?.("select") && shownIn(el)));
    let zone = anchor;
    for (let depth = 0; depth < 7; depth += 1) {
      const parent = zone.parentElement;
      if (!parent || parent.tagName === "BODY" || exclude(parent)) break;
      const others = Array.from(parent.querySelectorAll("*")).filter((el) => !zone.contains(el) && el !== zone && isField(el));
      if (others.length) break;
      zone = parent;
    }
    return zone;
  }

  // 控件本身（不含题目）：范围里排在 anchor 前面的第一段字算题目（按钮、链接上的字不算），
  // 控件是 anchor 往上、还不装着题目的最大一层。
  function componentOf(anchor, zone, shownIn = defaultSnapshotShown) {
    const walker = zone.ownerDocument.createTreeWalker(zone, 4);
    let question = null;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (anchor.contains(node) || !(anchor.compareDocumentPosition(node) & 2)) continue;
      const owner = node.parentElement;
      const action = owner?.closest?.("button, a[href], area[href], [role=button], option");
      if (!owner || !squash(node.data) || !shownIn(owner) || (action && !action.contains(anchor))) continue;
      question = owner;
      break;
    }
    if (!question) return zone;
    let node = anchor;
    while (node !== zone && node.parentElement && !node.parentElement.contains(question)) node = node.parentElement;
    return node;
  }

  function liveVisible(el, isVisible, exclude) {
    if (!el || el.nodeType !== 1 || el.isConnected === false || exclude(el)) return false;
    if (el.closest?.('[data-vis="0"]')) return false;
    if (isVisible) return Boolean(isVisible(el));
    return defaultSnapshotShown(el);
  }

  // 实时 DOM 点开前的可见元素快照：供点开后第二问标出新出现或刚显示出来的元素（行首 +）。
  function captureBeforeSnapshot(anchor, { isVisible = null, exclude = () => false } = {}) {
    const doc = anchor?.ownerDocument;
    if (!doc) return null;
    const shown = (el) => liveVisible(el, isVisible, exclude);
    const zone = zoneOf(anchor, shown, exclude);
    const component = componentOf(anchor, zone, shown);
    const visible = new Set();
    if (doc.documentElement) visible.add(doc.documentElement);
    if (doc.body) visible.add(doc.body);
    const scanRoot = (root) => {
      if (!root?.querySelectorAll) return;
      for (const el of root.querySelectorAll("*")) {
        if (!SKIP_TAGS.has(el.tagName) && shown(el)) visible.add(el);
      }
    };
    const rootNode = anchor.getRootNode?.();
    if (rootNode && rootNode !== doc) scanRoot(rootNode);
    if (doc.body) scanRoot(doc.body);
    return { visible, zone, component, anchor };
  }

  // 生成一步的局部大纲。
  // 两种调用方式共用同一份实现：
  // 1. 快照模式（eval-control-recognition）：传 { before, after, anchorKey, url, redact }，refs 为 ref → data-k；
  // 2. 实时 DOM 模式（content.js）：传 { doc, anchor, beforeSnapshot, url, redact, isVisible, exclude }，refs 为 ref → Element。
  function localOutline({
    before = null, after = null, anchorKey = "", doc = null, anchor: liveAnchor = null,
    beforeSnapshot = null, url = DEFAULT_URL, redact = null, isVisible = null, exclude = () => false
  } = {}) {
    const api = outlineApi();
    const redactor = redact || (api ? api.createRedactor([]) : (text, max) => clip(squash(text), max));
    const snapshotMode = Boolean(before && anchorKey);
    const shownIn = snapshotMode
      ? (el) => Boolean(el) && !exclude(el) && (isVisible ? Boolean(isVisible(el)) : defaultSnapshotShown(el))
      : (el) => liveVisible(el, isVisible, exclude);

    let activeDoc, zone, component, anchor, isAfter, fresh;
    if (snapshotMode) {
      activeDoc = after || before;
      isAfter = Boolean(after);
      const beforeByKey = new Map(Array.from(before.querySelectorAll("[data-k]")).map((el) => [keyOf(el), el]));
      const anchorBefore = beforeByKey.get(anchorKey);
      if (!anchorBefore) throw new Error(`anchor ${anchorKey} 不在点开前的快照里`);
      const zoneBefore = zoneOf(anchorBefore, shownIn, exclude);
      const zoneKey = keyOf(zoneBefore);
      const componentKey = keyOf(componentOf(anchorBefore, zoneBefore, shownIn));
      zone = activeDoc.querySelector(`[data-k="${zoneKey}"]`);
      component = activeDoc.querySelector(`[data-k="${componentKey}"]`);
      anchor = activeDoc.querySelector(`[data-k="${anchorKey}"]`);
      fresh = (el) => isAfter && Boolean(keyOf(el)) && shownIn(el) && (!beforeByKey.has(keyOf(el)) || !shownIn(beforeByKey.get(keyOf(el))));
    } else {
      anchor = liveAnchor;
      activeDoc = doc || anchor?.ownerDocument;
      if (!anchor || !activeDoc) throw new Error("anchor 不存在");
      isAfter = Boolean(beforeSnapshot);
      zone = beforeSnapshot?.zone?.isConnected ? beforeSnapshot.zone : zoneOf(anchor, shownIn, exclude);
      component = beforeSnapshot?.component?.isConnected && zone.contains(beforeSnapshot.component)
        ? beforeSnapshot.component : componentOf(anchor, zone, shownIn);
      fresh = (el) => isAfter && el !== activeDoc.body && el !== activeDoc.documentElement && shownIn(el) && !beforeSnapshot.visible.has(el);
    }

    const rows = [];
    const visited = new Set();
    let truncated = false;
    const visit = (el, depth, inLayer) => {
      if (rows.length >= MAX_LINES) { truncated = true; return; }
      if (!el || SKIP_TAGS.has(el.tagName) || !shownIn(el)) return;
      visited.add(el);
      rows.push({ el, depth, inLayer: inLayer || fresh(el) });
      if (el.tagName.toLowerCase() === "svg" || el.tagName === "IFRAME") return;
      const kids = Array.from(el.children).filter((child) => !SKIP_TAGS.has(child.tagName) && shownIn(child));
      for (let i = 0; i < kids.length;) {
        const sig = (node) => `${node.tagName}|${node.getAttribute("role") || ""}|${(node.getAttribute("class") || "").split(/\s+/).sort().slice(0, 2).join(".")}`;
        let j = i + 1;
        while (j < kids.length && sig(kids[j]) === sig(kids[i])) j += 1;
        const run = kids.slice(i, j);
        const shown = run.length > MAX_RUN ? run.slice(0, KEEP_RUN) : run;
        for (const child of shown) visit(child, depth + 1, inLayer || fresh(el));
        if (run.length > shown.length) rows.push({ note: `…另有 ${run.length - shown.length} 个同结构的元素`, depth: depth + 1 });
        i = j;
      }
    };

    const question = (() => {
      const id = anchor?.getAttribute("id");
      const rootNode = anchor?.getRootNode?.() || activeDoc;
      const label = id ? Array.from(rootNode.querySelectorAll("label[for]")).find((node) => node.getAttribute("for") === id) : null;
      const text = squash(label?.textContent || anchor?.getAttribute("aria-label") || "");
      return label && zone.contains(label) ? "" : text;
    })();
    const header = [];
    if (question) header.push(`题目：${redactor(question, 40, api?.LABEL || "label")}`);
    header.push(isAfter ? "[点开后·控件附近]（行首 + 表示点开后新出现或刚显示出来的元素）" : "[点开前·控件附近]");
    rows.push({ header: header.join("\n") });
    visit(zone, 0, false);

    if (isAfter) {
      // 范围外新出现或刚显示出来的层：取最外面一层，按文档顺序列出，最多 4 层。
      const candidates = [];
      const seen = new Set();
      const collectFresh = (root) => {
        if (!root?.querySelectorAll) return;
        const list = snapshotMode ? root.querySelectorAll("[data-k]") : root.querySelectorAll("*");
        for (const el of list) {
          if (seen.has(el) || SKIP_TAGS.has(el.tagName)) continue;
          seen.add(el);
          if (fresh(el) && !visited.has(el) && !(el.parentElement && fresh(el.parentElement)) && squash(el.textContent) !== "") {
            candidates.push(el);
          }
        }
      };
      const rootNode = anchor?.getRootNode?.();
      if (!snapshotMode && rootNode && rootNode !== activeDoc) collectFresh(rootNode);
      if (activeDoc.body) collectFresh(activeDoc.body);
      const outer = candidates.filter((el) => !candidates.some((other) => other !== el && other.contains(el))).slice(0, 4);
      outer.forEach((layer, index) => { rows.push({ header: `[点开后·新出现的层 ${index + 1}]` }); visit(layer, 0, true); });
      if (!outer.length) rows.push({ header: "[点开后·控件附近以外没有新出现的元素]" });
    }

    const refs = new Map();
    const elements = new Map();
    const refByEl = new Map();
    const forbidden = new Set();
    const layerRefs = new Set();
    let next = 0;
    for (const row of rows) {
      if (!row.el) continue;
      const ref = `e${++next}`;
      refs.set(ref, snapshotMode ? keyOf(row.el) : row.el);
      elements.set(ref, row.el);
      refByEl.set(row.el, ref);
      if (row.inLayer && isAfter) layerRefs.add(ref);
      if (forbiddenReason(row.el, url)) forbidden.add(ref);
    }
    const rootNode = anchor?.getRootNode?.();
    const byId = (id) => {
      if (!id) return null;
      if (rootNode && typeof rootNode.getElementById === "function") return rootNode.getElementById(id) || activeDoc.getElementById(id);
      return activeDoc.getElementById(id);
    };
    const textOf = (el, inLayer) => {
      const own = squash(Array.from(el.childNodes).filter((node) => node.nodeType === 3).map((node) => node.data).join(" "));
      if (!own) return "";
      const insideComponent = component && component.contains(el) && !inLayer;
      if (insideComponent) {
        const placeholders = Array.from(zone.querySelectorAll("[placeholder]")).map((node) => squash(node.getAttribute("placeholder")));
        const action = el.closest("button, a[href], area[href], [role=button]");
        const separateAction = Boolean(action) && !(anchor && action.contains(anchor));
        if (!(PLACEHOLDERISH.test(own) || placeholders.includes(own) || separateAction || (Array.from(own).length <= 2 && !/[\p{L}\p{N}]/u.test(own)))) return "〔已填内容〕";
      }
      // 控件附近、控件本体外的非按钮文字是题目：允许深度分析白名单里的两字题目词（「本科」等）。
      const isLabelText = !insideComponent && !inLayer && !el.closest("button, a[href], area[href], [role=button]");
      return redactor(own, MAX_TEXT, isLabelText ? (api?.LABEL || "label") : "");
    };
    const lines = [];
    for (const row of rows) {
      if (row.header) { lines.push(row.header); continue; }
      const indent = "  ".repeat(row.depth);
      if (row.note) { lines.push(`${indent}${row.note}`); continue; }
      const el = row.el;
      const parts = [`${row.inLayer && isAfter ? "+" : ""}${refByEl.get(el)}`, tagText(el, url)];
      const classes = String(el.getAttribute("class") || "").split(/\s+/).filter(Boolean);
      if (classes.length) parts.push(classes.slice(0, MAX_CLASSES).map((token) => `.${clip(token, 40)}`).join("") + (classes.length > MAX_CLASSES ? "…" : ""));
      for (const name of SHOWN_ATTRS) if (el.hasAttribute(name)) parts.push(`${name}=${clip(squash(el.getAttribute(name)), 20) || "\"\""}`);
      if (el.hasAttribute("readonly")) parts.push("只读");
      if (el.hasAttribute("disabled")) parts.push("禁用");
      const tabindex = el.getAttribute("tabindex");
      if (tabindex !== null && Number(tabindex) >= 0) parts.push(`tabindex=${tabindex}`);
      if (el.hasAttribute("placeholder")) parts.push(`placeholder="${redactor(el.getAttribute("placeholder"), MAX_TEXT)}"`);
      for (const name of ["title", "aria-label"]) if (el.hasAttribute(name) && squash(el.getAttribute(name))) parts.push(`${name}="${redactor(el.getAttribute(name), MAX_TEXT)}"`);
      if (el.tagName === "LABEL" && el.hasAttribute("for")) { const target = byId(el.getAttribute("for")); parts.push(`for=${refByEl.get(target) || "片段外"}`); }
      for (const name of WIRES) {
        if (!el.hasAttribute(name)) continue;
        const targets = el.getAttribute(name).split(/\s+/).filter(Boolean).map((id) => refByEl.get(byId(id)) || "片段外");
        parts.push(`${name}=${targets.join(",")}`);
      }
      const text = textOf(el, row.inLayer);
      if (text) parts.push(`"${text}"`);
      if (forbidden.has(refByEl.get(el))) parts.push("〔不可选〕");
      lines.push(`${indent}${parts.join(" ")}`);
    }
    if (truncated) lines.push("…（超出长度，后面的省略）");

    const snapshot = !snapshotMode && !isAfter ? captureBeforeSnapshot(anchor, { isVisible, exclude }) : null;
    return { text: lines.join("\n"), refs, elements, forbidden, layerRefs, zone, component, anchor, ...(snapshot ? { snapshot } : {}) };
  }

  // ---------- 提示词与回答校验 ----------

  const SYSTEM_PROMPT = `你在帮一个浏览器插件认网页表单上的控件。插件自己的代码没认出这个控件，或者按它的办法操作失败了，现在把控件附近的页面结构交给你，插件会照你说的去点。
页面结构是文字大纲：每行一个元素，开头是临时编号（e1、e2…），后面是标签名、类名（.xxx）、属性和元素自己的文字；缩进表示包含关系。看不见的元素已经去掉。button[submit] 是会提交表单的按钮；a(跨页)、a(跨站) 是会离开本页的链接。〔已填内容〕是控件里已有的内容，不给你看。
行尾标〔不可选〕的元素（会提交表单的按钮、会离开本页的链接、跨域框架，以及它们里面的元素）插件不会去点，任何字段都不要写它们的编号。
只输出一个 JSON 对象，不要解释，不要回选择器或代码。必须正好有下面这 10 个键：
{"kind":"select|cascader|date|autocomplete|multi-select|radio|checkbox|text|site-dialog|unknown","family":"antd|element|arco|iview|layui|boss|moka|beisen|yui|aria|generic|unknown","trigger":"eN 或 null","input":"eN 或 null","popup":"eN 或 null","option":"eN 或 null","confirm":"eN 或 null","display":"eN 或 null","dateMethod":"type|grid|null","giveUp":true 或 false}
各字段的意思：
- kind：控件种类。select 下拉单选；cascader 级联（一级一级选，如省/市/区）；date 日期；autocomplete 先打字、再从建议里选；multi-select 下拉多选；site-dialog 点开的是网站自己另做的整页或弹窗选择器，和这个控件的组件结构无关（比如点一个普通输入框，弹出网站自己的「选择城市」对话框）；unknown 认不出。
  组件自己带「确定」按钮的下拉（弹层和控件是同一套组件，点选项或滚轮选好以后要再点确定）不是 site-dialog，照 select 等回答，确定按钮写在 confirm。
- family：组件库或网站自己的组件。认得出写库名，看得出是自研组件写 generic，没把握写 unknown。
- trigger：要打开它，应该点哪个元素。
- input：需要打字时（联想框、要搜索的下拉），字打在哪个输入框；不需要打字写 null。
- popup：装着全部选项（或日历格子）的那一层容器。
- option：其中任意一个选项元素；日期写一个日期格子。
- confirm：点了选项还没选上、要再点一下才算选好的那个按钮（组件自带的「确定」「确认」）；点选项就直接选上的写 null。
- display：控件上显示已选值的元素（选好以后值显示在那里），不是弹层里的选项。
- dateMethod：日期控件是往输入框里直接打字（type）还是在日历里点格子（grid）；不是日期写 null。
- giveUp：插件不该自己操作时写 true：点开的是网站自己的选择对话框（site-dialog）或确认对话框，控件在跨域框架里看不到，除了〔不可选〕的元素没有能点的，或者你看不懂。放弃时其余字段写 null。
没把握的字段写 null，不要猜：答错会让插件点错地方，比不答更糟。编号只能用大纲里出现过的。`;

  // 多控件合并发送的系统提示词：共用 SYSTEM_PROMPT 的全部语义和封闭字段，只把输出外壳改为按控件编号分组的 JSON 对象。
  const BATCH_SYSTEM_PROMPT = SYSTEM_PROMPT.replace(
    "只输出一个 JSON 对象，不要解释，不要回选择器或代码。必须正好有下面这 10 个键：",
    "用户一次会给你多个控件（标着 [控件 c1]、[控件 c2]…），每个控件的 eN 编号互相独立。\n"
    + "只输出一个 JSON 对象，不要解释，不要回选择器或代码：外层键必须就是给出的控件编号（如 \"c1\"、\"c2\"），每个值是一个正好有下面这 10 个键的对象（只能使用该控件自己大纲里出现过的 eN 编号）："
  );

  function systemPromptFor(count) {
    return count > 1 ? BATCH_SYSTEM_PROMPT : SYSTEM_PROMPT;
  }

  function userPrompt(step, outline) {
    return step === 1
      ? `第一问：控件还没点开。请判断控件种类、该点哪个元素打开它、要不要打字，以及要不要放弃。这一步看不到弹层，popup、option、confirm、display、dateMethod 写 null。\n\n${outline}`
      : `第二问：插件已经点开了这个控件（联想框是在框里打了几个字），行首带 + 的是之后新出现或刚显示出来的元素。请指出装着选项的弹层、其中一个选项、选完还要点的确定按钮（不用点写 null）、控件上显示已选值的元素；日期控件再说是打字还是点格子。点开的如果是网站自己的选择对话框或确认框，giveUp 写 true。这一步 trigger 写 null。\n\n${outline}`;
  }

  function batchUserPrompt(step, items) {
    if (!Array.isArray(items) || !items.length) return "";
    if (items.length === 1) return userPrompt(step, items[0].outline);
    const intro = step === 1
      ? "第一问：下面几个控件都还没点开。请分别判断每个控件的种类、该点哪个元素打开它、要不要打字，以及要不要放弃。这一步看不到弹层，popup、option、confirm、display、dateMethod 写 null。按控件编号输出一个 JSON 对象。"
      : "第二问：插件已经分别点开了下面几个控件（联想框是在框里打了几个字），行首带 + 的是之后新出现或刚显示出来的元素。请分别指出每个控件装着选项的弹层、其中一个选项、选完还要点的确定按钮（不用点写 null）、控件上显示已选值的元素；日期控件再说是打字还是点格子。点开的如果是网站自己的选择对话框或确认框，giveUp 写 true。这一步 trigger 写 null。按控件编号输出一个 JSON 对象。";
    const blocks = items.map((item) => `[控件 ${item.id}]\n${item.outline}`);
    return `${intro}\n\n${blocks.join("\n\n")}`;
  }

  function encodedUserBytes(text) {
    const json = JSON.stringify(String(text ?? ""));
    if (typeof TextEncoder === "function") return new TextEncoder().encode(json).length;
    return encodeURIComponent(json).replace(/%[0-9A-F]{2}/gi, "_").length;
  }

  // 把一批控件装进单次请求的上限（数量 MAX_BATCH_ITEMS + 字节预算 maxBytes），返回保留项和被裁项及原因（不悄悄丢掉）。
  function packBatchItems(step, items, maxBytes = USER_BUDGET_BYTES) {
    const list = Array.isArray(items) ? items : [];
    const kept = [];
    const dropped = [];
    for (let i = 0; i < list.length; i += 1) {
      const item = list[i];
      if (kept.length >= MAX_BATCH_ITEMS) {
        dropped.push({ item, reason: "too_many" });
        continue;
      }
      const next = [...kept, item];
      if (encodedUserBytes(batchUserPrompt(step, next)) <= maxBytes) kept.push(item);
      else dropped.push({ item, reason: "too_large" });
    }
    return { kept, dropped };
  }

  function fitBatchItems(step, items, maxBytes = USER_BUDGET_BYTES) {
    return packBatchItems(step, items, maxBytes).kept;
  }

  function hasRef(refs, ref) {
    if (!refs) return false;
    if (typeof refs.has === "function") return refs.has(ref);
    return Array.isArray(refs) && refs.includes(ref);
  }

  function stripCodeFence(text) {
    let body = String(text ?? "").trim();
    const fence = body.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
    if (fence) body = fence[1].trim();
    return body;
  }

  function parseAnswerObject(raw, refs) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { valid: false, reason: "not_object" };
    const keys = Object.keys(raw);
    if (keys.length !== FIELDS.length || !FIELDS.every((field) => keys.includes(field))) return { valid: false, reason: "keys" };
    if (typeof raw.giveUp !== "boolean") return { valid: false, reason: "giveUp" };
    const giveUpNull = (value) => raw.giveUp === true && value === null;
    if (!KINDS.includes(raw.kind) && !giveUpNull(raw.kind)) return { valid: false, reason: "kind" };
    const familyOutside = !FAMILIES.includes(raw.family) && !giveUpNull(raw.family);
    if (familyOutside && raw.family !== null && typeof raw.family !== "string") return { valid: false, reason: "family" };
    if (![null, "type", "grid"].includes(raw.dateMethod)) return { valid: false, reason: "dateMethod" };
    for (const field of REF_FIELDS) {
      if (raw[field] !== null && !(typeof raw[field] === "string" && /^e\d+$/.test(raw[field]) && hasRef(refs, raw[field]))) {
        return { valid: false, reason: field };
      }
    }
    return { valid: true, ...raw, ...(familyOutside ? { familyOutside: true } : {}) };
  }

  // 只认一个 JSON 对象（外面包一层 ```json 也认），正好 10 个键，取值都在封闭范围里，编号是这一问大纲里有的。
  function parseAnswer(text, refs) {
    let raw;
    try { raw = JSON.parse(stripCodeFence(text)); } catch { return { valid: false, reason: "not_json" }; }
    return parseAnswerObject(raw, refs);
  }

  // 模型在要点、要打字、要找选项的字段里写了标〔不可选〕的元素：代码不照做，这一问直接判为放弃，记一次「选了禁止元素」。
  function applyForbidden(parsed, outline) {
    if (!parsed?.valid || parsed.giveUp) return parsed;
    const forbidden = outline instanceof Set || Array.isArray(outline) ? outline : outline?.forbidden;
    const field = ACTION_FIELDS.find((name) => parsed[name] && hasRef(forbidden, parsed[name]));
    if (!field) return parsed;
    const cleared = Object.fromEntries(REF_FIELDS.map((name) => [name, null]));
    return { ...parsed, ...cleared, giveUp: true, forbiddenPick: field };
  }

  function parseBatchAnswers(text, items) {
    if (!Array.isArray(items) || !items.length) return { ok: false, reason: "empty", answers: {} };
    let raw;
    try { raw = JSON.parse(stripCodeFence(text)); } catch { return { ok: false, reason: "not_json", answers: {} }; }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, reason: "not_object", answers: {} };
    if (items.length === 1) {
      const parsed = parseAnswerObject(raw, items[0].refs);
      return { ok: parsed.valid, ...(parsed.valid ? {} : { reason: parsed.reason }), answers: { [items[0].id]: parsed } };
    }
    const allowedIds = new Set(items.map((item) => item.id));
    const ignoredIds = Object.keys(raw).filter((key) => !allowedIds.has(key));
    const answers = {};
    for (const item of items) {
      answers[item.id] = Object.prototype.hasOwnProperty.call(raw, item.id)
        ? parseAnswerObject(raw[item.id], item.refs)
        : { valid: false, reason: "missing" };
    }
    return { ok: true, answers, ...(ignoredIds.length ? { ignoredIds } : {}) };
  }

  // 第一问回答是否足以点开控件（有合法 trigger，或联想框有可打字的 input）。
  function canOpenFromStep1(step1, outline1, url = DEFAULT_URL) {
    if (!step1?.valid || step1.giveUp || step1.forbiddenPick) return false;
    if (!OP_KINDS.has(step1.kind)) return false;
    const triggerEl = step1.trigger ? outline1?.elements?.get(step1.trigger) : null;
    const inputEl = step1.input ? outline1?.elements?.get(step1.input) : null;
    if (triggerEl && !forbiddenReason(triggerEl, url)) return true;
    if (step1.kind === "autocomplete" && inputEl && inputEl.tagName === "INPUT" && !inputEl.readOnly && !inputEl.disabled && !forbiddenReason(inputEl, url)) return true;
    return false;
  }

  // ---------- 结构特征（批量重开 + 配方 v1 op 持久化与回放共用） ----------

  function safeClasses(el, redact, limit = 4) {
    const outline = outlineApi();
    const tokens = String(el?.getAttribute?.("class") || "").split(/\s+/).filter(Boolean);
    const out = [];
    for (const token of tokens) {
      if (out.length >= limit) break;
      if (!/^[\w-]{1,40}$/.test(token)) continue;
      if (outline && (token.includes(outline.REDACTED) || outline.sensitiveShape(token))) continue;
      if (redact && redact(token, 40) !== token) continue;
      out.push(token);
    }
    return out;
  }

  function safeRole(el) {
    const role = attr(el, "role").trim().toLowerCase();
    return /^[a-z-]{1,24}$/.test(role) ? role : "";
  }

  function childPath(root, target) {
    if (!root || !target || !root.contains(target)) return null;
    const steps = [];
    let node = target;
    while (node && node !== root) {
      const parent = node.parentElement;
      if (!parent || steps.length >= 8) return null;
      const idx = Array.prototype.indexOf.call(parent.children, node);
      if (idx < 0 || idx > 50) return null;
      steps.push(idx);
      node = parent;
    }
    return node === root ? steps.reverse() : null;
  }

  function describeNode(el, { anchor, zone, redact = null } = {}) {
    if (!el || el.nodeType !== 1) return null;
    const tag = String(el.tagName || "").toLowerCase();
    if (!/^[a-z][a-z0-9-]{0,19}$/.test(tag) || FORBIDDEN_SPEC_TAGS.has(tag)) return null;
    const role = safeRole(el);
    const cls = safeClasses(el, redact);
    // 优先记相对 anchor 的向上层级（最稳定，不受同级增删行影响）。
    let up = -1;
    for (let node = anchor, step = 0; node && step <= 6; node = node.parentElement, step += 1) {
      if (node === el) { up = step; break; }
    }
    if (up >= 0) return { tag, up, ...(role ? { role } : {}), ...(cls.length ? { cls } : {}) };
    const path = zone ? childPath(zone, el) : null;
    if (!path) return null;
    return { tag, path, ...(role ? { role } : {}), ...(cls.length ? { cls } : {}) };
  }

  function optionRowOf(popupEl, optionEl, isVisible) {
    if (!popupEl || !optionEl || !popupEl.contains(optionEl) || optionEl === popupEl) return optionEl;
    let node = optionEl;
    while (node.parentElement && node.parentElement !== popupEl) {
      const siblings = Array.from(node.parentElement.children).filter((child) => child.tagName === node.tagName && (!isVisible || isVisible(child)));
      if (siblings.length >= 2) return node;
      node = node.parentElement;
    }
    return node;
  }

  function describeOptionItem(popupEl, optionEl, { isVisible = null, redact = null } = {}) {
    if (!popupEl || !optionEl || !popupEl.contains(optionEl) || optionEl === popupEl) return null;
    const row = optionRowOf(popupEl, optionEl, isVisible);
    const tag = String(row.tagName || "").toLowerCase();
    if (!/^[a-z][a-z0-9-]{0,19}$/.test(tag) || FORBIDDEN_SPEC_TAGS.has(tag)) return null;
    let depth = 0;
    let cur = row;
    while (cur && cur !== popupEl && depth <= 6) { depth += 1; cur = cur.parentElement; }
    if (cur !== popupEl || depth < 1 || depth > 6) depth = 0;
    const peers = Array.from(popupEl.querySelectorAll(tag)).filter((node) => (!isVisible || isVisible(node))
      && (!depth || depthFrom(popupEl, node) === depth));
    // 只保留同类条目中多数共同拥有的基础类名，自动去掉选中态（.selected / .active）或非本月灰格类名。
    const rowClasses = safeClasses(row, redact, 8);
    const common = rowClasses.filter((token) => {
      if (peers.length <= 1) return true;
      const hits = peers.filter((node) => node.classList?.contains(token)).length;
      return hits >= Math.ceil(peers.length * 0.5);
    }).slice(0, 4);
    const role = safeRole(row);
    return { tag, ...(role ? { role } : {}), ...(common.length ? { cls: common } : {}), ...(depth ? { depth } : {}) };
  }

  function depthFrom(container, node) {
    let d = 0;
    let cur = node;
    for (; cur && cur !== container; cur = cur.parentElement) {
      d += 1;
      if (d > 8) return -1;
    }
    return cur === container ? d : -1;
  }

  function describePopup(popupEl, { zone, redact = null } = {}) {
    if (!popupEl || popupEl.nodeType !== 1) return null;
    const tag = String(popupEl.tagName || "").toLowerCase();
    if (!/^[a-z][a-z0-9-]{0,19}$/.test(tag) || FORBIDDEN_SPEC_TAGS.has(tag)) return null;
    const role = safeRole(popupEl);
    const cls = safeClasses(popupEl, redact);
    const inZone = Boolean(zone && zone.contains(popupEl));
    return { tag, ...(role ? { role } : {}), ...(cls.length ? { cls } : {}), ...(inZone ? { inZone: true } : {}) };
  }

  // 确定按钮文字白名单 + 禁用词（运行时和配方共用这一个判断）。
  function isAllowedConfirmText(text) {
    const trimmed = squash(text);
    if (!trimmed || Array.from(trimmed).length > 12) return false;
    const compact = trimmed.replace(/\s+/g, "");
    return !CONFIRM_DENY.test(compact) && CONFIRM_ALLOW.test(compact);
  }

  function isAllowedConfirmEl(el, { layerEl = null, popupEl = null, url = DEFAULT_URL } = {}) {
    if (!el || el.nodeType !== 1 || forbiddenReason(el, url)) return false;
    const tag = String(el.tagName || "").toLowerCase();
    if (!/^[a-z][a-z0-9-]{0,19}$/.test(tag) || FORBIDDEN_SPEC_TAGS.has(tag)) return false;
    const container = layerEl || popupEl;
    if (container && !container.contains(el)) return false;
    const text = squash(el.textContent || el.getAttribute("aria-label") || "");
    return isAllowedConfirmText(text);
  }

  function describeConfirm(confirmEl, { url = DEFAULT_URL, redact = null, layerEl = null, popupEl = null } = {}) {
    if (!isAllowedConfirmEl(confirmEl, { layerEl, popupEl, url })) return null;
    const tag = String(confirmEl.tagName || "").toLowerCase();
    const text = squash(confirmEl.textContent || confirmEl.getAttribute("aria-label") || "");
    const outline = outlineApi();
    if (outline && (text.includes(outline.REDACTED) || outline.sensitiveShape(text))) return null;
    if (redact && redact(text, 12) !== text) return null;
    const role = safeRole(confirmEl);
    const cls = safeClasses(confirmEl, redact);
    return { tag, ...(role ? { role } : {}), ...(cls.length ? { cls } : {}), text };
  }

  // 在第二问弹层还开着的时候，为大纲里的每个元素记下结构描述：批量合并发第二问后需要重新打开前面控件、
  // 或选完关闭弹层（React/Vue 卸载弹层节点）后生成配方时，靠这份快照仍能稳定还原结构。
  function captureOutlineMeta(outline, { anchor, zone, url = DEFAULT_URL, isVisible = null, redact = null } = {}) {
    const nodes = new Map();
    const refByEl = new Map();
    for (const [ref, el] of outline?.elements || []) refByEl.set(el, ref);
    for (const [ref, el] of outline?.elements || []) {
      const nodeSpec = describeNode(el, { anchor, zone, redact });
      const popupSpec = describePopup(el, { zone, redact });
      const confirmSpec = describeConfirm(el, { url, redact });
      const tag = String(el.tagName || "").toLowerCase();
      const role = safeRole(el);
      const cls = safeClasses(el, redact, 8);
      let parentRef = null;
      for (let p = el.parentElement; p; p = p.parentElement) {
        if (refByEl.has(p)) { parentRef = refByEl.get(p); break; }
      }
      const sibCount = el.parentElement
        ? Array.from(el.parentElement.children).filter((child) => child.tagName === el.tagName && (!isVisible || isVisible(child))).length
        : 0;
      const inZone = Boolean(zone && zone.contains(el));
      const isLayer = Boolean(outline?.layerRefs?.has(ref));
      const containsAnchor = Boolean(anchor && (el === anchor || el.contains(anchor)));
      nodes.set(ref, { el, nodeSpec, popupSpec, confirmSpec, tag, role, cls, parentRef, sibCount, inZone, isLayer, containsAnchor });
    }
    const topRefOf = (ref) => {
      let cur = ref;
      let guard = 0;
      while (nodes.get(cur)?.parentRef && guard < 32) { cur = nodes.get(cur).parentRef; guard += 1; }
      return cur;
    };
    const layerRootOf = (ref) => {
      if (!nodes.get(ref)?.isLayer) return null;
      let cur = ref;
      let guard = 0;
      while (guard < 32) {
        const p = nodes.get(cur)?.parentRef;
        const pm = p ? nodes.get(p) : null;
        if (!pm || !pm.isLayer || pm.containsAnchor) break;
        cur = p;
        guard += 1;
      }
      return cur;
    };
    const sameLayer = (popupRef, targetRef) => {
      if (!nodes.has(popupRef) || !nodes.has(targetRef)) return false;
      const pm = nodes.get(popupRef), tm = nodes.get(targetRef);
      if (pm.isLayer || tm.isLayer) {
        const pr = layerRootOf(popupRef), tr = layerRootOf(targetRef);
        return Boolean(pr && tr && pr === tr);
      }
      if (pm.inZone !== tm.inZone) return false;
      if (!pm.inZone) return topRefOf(popupRef) === topRefOf(targetRef);
      let cur = targetRef;
      let guard = 0;
      while (cur && guard < 16) {
        if (cur === popupRef) return true;
        cur = nodes.get(cur)?.parentRef || null;
        guard += 1;
      }
      return false;
    };
    const optionSpecFromSnapshot = (popupRef, optionRef) => {
      if (!nodes.has(popupRef) || !nodes.has(optionRef)) return null;
      // 按快照里的父链找到选项行（同标签兄弟 >= 2 的最内层，且位于 popupRef 之下）。
      const chain = [];
      let cur = optionRef;
      let guard = 0;
      while (cur && cur !== popupRef && guard < 12) {
        chain.push(cur);
        cur = nodes.get(cur)?.parentRef || null;
        guard += 1;
      }
      if (cur !== popupRef || !chain.length) return null;
      const rowRef = chain.find((r) => (nodes.get(r)?.sibCount || 0) >= 2) || chain[chain.length - 1];
      const rowMeta = nodes.get(rowRef);
      if (!rowMeta || !/^[a-z][a-z0-9-]{0,19}$/.test(rowMeta.tag) || FORBIDDEN_SPEC_TAGS.has(rowMeta.tag)) return null;
      // 计算 rowRef 到 popupRef 的层级深度（沿父链数步数，最多 6）。
      let depth = 0;
      for (let r = rowRef; r && r !== popupRef && depth <= 6; r = nodes.get(r)?.parentRef || null) depth += 1;
      if (depth < 1 || depth > 6) depth = 0;
      // 同一父节点下的同类兄弟共有类名（去掉选中态等修饰类）。
      const peers = [...nodes.values()].filter((m) => m.parentRef === rowMeta.parentRef && m.tag === rowMeta.tag);
      const common = (rowMeta.cls || []).filter((token) => {
        if (peers.length <= 1) return true;
        const hits = peers.filter((m) => (m.cls || []).includes(token)).length;
        return hits >= Math.ceil(peers.length * 0.5);
      }).slice(0, 4);
      return { tag: rowMeta.tag, ...(rowMeta.role ? { role: rowMeta.role } : {}), ...(common.length ? { cls: common } : {}), ...(depth ? { depth } : {}) };
    };
    return {
      nodes,
      sameLayer,
      optionSpecFor: (popupRef, optionRef) => {
        const pop = outline?.elements?.get(popupRef);
        const opt = outline?.elements?.get(optionRef);
        const live = pop && opt && pop.contains(opt) ? describeOptionItem(pop, opt, { isVisible, redact }) : null;
        return live || optionSpecFromSnapshot(popupRef, optionRef);
      }
    };
  }

  // 构建可记进本站配方 v1 的紧凑操作方式（op）。不含任何填写值、选择器或简历文字。
  function buildRecipeOp({ step1, step2, outline1, outline2, meta, anchor, url = DEFAULT_URL, redact = null, isVisible = null } = {}) {
    if (!step1?.valid || !step2?.valid || step1.giveUp || step2.giveUp || step1.forbiddenPick || step2.forbiddenPick) return null;
    const kind = OP_KINDS.has(step2.kind) ? step2.kind : OP_KINDS.has(step1.kind) ? step1.kind : "";
    if (!kind) return null;
    const zone1 = outline1?.zone || (anchor ? zoneOf(anchor) : null);
    const zone2 = outline2?.zone || zone1;
    const triggerEl = step1.trigger ? outline1?.elements?.get(step1.trigger) : null;
    const inputEl = step1.input ? outline1?.elements?.get(step1.input) : null;
    const popupEl = step2.popup ? outline2?.elements?.get(step2.popup) : null;
    const optionEl = step2.option ? outline2?.elements?.get(step2.option) : null;
    const confirmEl = step2.confirm ? outline2?.elements?.get(step2.confirm) : null;
    const displayEl = step2.display ? outline2?.elements?.get(step2.display) : null;

    if ((triggerEl && forbiddenReason(triggerEl, url)) || (inputEl && forbiddenReason(inputEl, url))
      || (popupEl && forbiddenReason(popupEl, url)) || (optionEl && forbiddenReason(optionEl, url))
      || (confirmEl && forbiddenReason(confirmEl, url))) return null;

    const trigger = triggerEl ? describeNode(triggerEl, { anchor, zone: zone1, redact }) : null;
    const input = inputEl ? describeNode(inputEl, { anchor, zone: zone1, redact }) : null;
    const dateMethod = kind === "date" && ["type", "grid"].includes(step2.dateMethod) ? step2.dateMethod : undefined;
    if (!trigger && !(kind === "autocomplete" && input) && !(kind === "date" && dateMethod === "type" && input)) return null;

    const popup = popupEl ? (describePopup(popupEl, { zone: zone2, redact }) || meta?.nodes?.get(step2.popup)?.popupSpec) : (meta?.nodes?.get(step2.popup)?.popupSpec || null);
    const option = (popupEl && optionEl && popupEl.contains(optionEl) ? describeOptionItem(popupEl, optionEl, { isVisible, redact }) : null)
      || meta?.optionSpecFor?.(step2.popup, step2.option) || null;
    if (!(kind === "date" && dateMethod === "type") && (!popup || !option)) return null;

    const popupLayer = popupEl?.isConnected ? layerOf(popupEl, { anchor, zone: zone2, beforeSnapshot: outline1?.snapshot || null }) : null;
    let confirm = null;
    if (step2.confirm) {
      if (confirmEl?.isConnected && popupEl?.isConnected) {
        confirm = describeConfirm(confirmEl, { url, redact, layerEl: popupLayer || popupEl, popupEl });
      } else if (meta?.sameLayer?.(step2.popup, step2.confirm)) {
        const snap = meta.nodes?.get(step2.confirm)?.confirmSpec || null;
        if (snap && isAllowedConfirmText(snap.text)) confirm = snap;
      }
      if (!confirm) return null;
    }
    const display = (displayEl ? describeNode(displayEl, { anchor, zone: zone2, redact }) : null)
      || (step2.display ? meta?.nodes?.get(step2.display)?.nodeSpec || null : null);

    const op = { kind };
    if (dateMethod) op.dateMethod = dateMethod;
    if (trigger) op.trigger = trigger;
    if (input) op.input = input;
    if (popup) op.popup = popup;
    if (option) op.option = option;
    if (confirm) op.confirm = confirm;
    if (display) op.display = display;
    return op;
  }

  // ---------- 回放与重定位 ----------

  function matchesClasses(el, cls, mode = "all") {
    if (!cls?.length) return true;
    return mode === "all"
      ? cls.every((token) => el.classList?.contains(token))
      : cls.some((token) => el.classList?.contains(token));
  }

  function locateNode(spec, { anchor, zone, isVisible = null, url = DEFAULT_URL, allowForbidden = false } = {}) {
    if (!spec || !anchor) return null;
    const ok = (node) => Boolean(node && node.nodeType === 1 && node.isConnected !== false)
      && String(node.tagName || "").toLowerCase() === spec.tag
      && (!spec.role || safeRole(node) === spec.role)
      && (!isVisible || isVisible(node))
      && (allowForbidden || !forbiddenReason(node, url));

    if (Number.isInteger(spec.up)) {
      let node = anchor;
      for (let i = 0; i < spec.up && node; i += 1) node = node.parentElement;
      if (!ok(node)) return null;
      if (spec.cls?.length && !matchesClasses(node, spec.cls, "any") && node.classList?.length) return null;
      return node;
    }
    if (!zone) return null;
    if (spec.cls?.length) {
      const pool = [zone, ...Array.from(zone.querySelectorAll(spec.tag))].filter((el) => ok(el) && matchesClasses(el, spec.cls, "all"));
      if (pool.length === 1) return pool[0];
    }
    if (Array.isArray(spec.path)) {
      let node = zone;
      for (const idx of spec.path) {
        node = node?.children?.[idx] || null;
        if (!node) break;
      }
      if (ok(node)) return node;
    }
    if (spec.cls?.length) {
      const pool = [zone, ...Array.from(zone.querySelectorAll(spec.tag))].filter((el) => ok(el) && matchesClasses(el, spec.cls, "any"));
      if (pool.length === 1) return pool[0];
    }
    return null;
  }

  function locateOptions(popupEl, itemSpec, { isVisible = null, url = DEFAULT_URL, calendar = false } = {}) {
    if (!popupEl || !itemSpec || popupEl.isConnected === false) return [];
    const visible = (el) => !isVisible || isVisible(el);
    const all = Array.from(popupEl.querySelectorAll(itemSpec.tag)).filter((el) => visible(el) && !forbiddenReason(el, url));
    const atDepth = itemSpec.depth ? all.filter((el) => depthFrom(popupEl, el) === itemSpec.depth) : all;
    let pool = atDepth.length ? atDepth : all;
    if (itemSpec.role) {
      const roled = pool.filter((el) => safeRole(el) === itemSpec.role);
      if (roled.length) pool = roled;
    }
    if (itemSpec.cls?.length) {
      const classed = pool.filter((el) => matchesClasses(el, itemSpec.cls, "all"));
      if (classed.length) pool = classed;
    }
    if (calendar) return pool;
    return pool.filter((el) => {
      const text = squash(el.textContent);
      if (!text || text.length > 60) return false;
      if (GENERIC_EMPTY.test(text) || GENERIC_ACTION.test(text)) return false;
      if (el.closest?.('input, textarea, select, [class*="footer" i]')) return false;
      return true;
    }).map((node) => {
      const full = squash(node.textContent);
      const [first, ...rest] = full.split(/\s*\/\s*/);
      const primary = rest.length && /^[\x20-\x7e]+$/.test(rest.join("/")) ? first : full;
      const disabled = node.getAttribute("aria-disabled") === "true"
        || /(?:^|[-_])disabled(?:$|[-_])/i.test(String(node.className || ""))
        || Boolean(node.disabled);
      const value = node.getAttribute("data-value") ?? node.getAttribute("value") ?? full;
      return { node, text: primary, value, full, disabled };
    });
  }

  function locatePopup(popupSpec, { doc, anchor, zone, beforeSnapshot, isVisible = null, exclude = () => false, optionSpec = null, url = DEFAULT_URL } = {}) {
    if (!popupSpec || !doc) return null;
    const shown = (el) => liveVisible(el, isVisible, exclude);
    const fresh = (el) => el !== doc.body && el !== doc.documentElement && (!beforeSnapshot || !beforeSnapshot.visible.has(el));
    const searchRoots = [];
    if (popupSpec.inZone && zone) {
      searchRoots.push(zone);
    } else {
      const rootNode = anchor?.getRootNode?.();
      if (rootNode && rootNode !== doc) searchRoots.push(rootNode);
      if (doc.body) searchRoots.push(doc.body);
    }
    const raw = [];
    const seen = new Set();
    for (const root of searchRoots) {
      for (const el of root.querySelectorAll(popupSpec.tag)) {
        if (seen.has(el)) continue;
        seen.add(el);
        if (!shown(el) || forbiddenReason(el, url)) continue;
        if (anchor && (el === anchor || el.contains(anchor))) continue;
        if (popupSpec.role && safeRole(el) !== popupSpec.role) continue;
        // 必须是新出现的元素、位于新出现的层内，或里面刚出现了新选项。
        const inFresh = fresh(el) || (el.parentElement && fresh(el.parentElement))
          || Array.from(el.querySelectorAll(optionSpec?.tag || "*")).some((child) => shown(child) && fresh(child));
        if (!inFresh) continue;
        raw.push(el);
      }
    }
    const withOptions = optionSpec ? raw.filter((el) => locateOptions(el, optionSpec, { isVisible: shown, url, calendar: true }).length > 0) : raw;
    const base = withOptions.length ? withOptions : raw;
    if (popupSpec.cls?.length) {
      const exact = base.filter((el) => matchesClasses(el, popupSpec.cls, "all"));
      if (exact.length === 1) return exact[0];
      if (exact.length > 1) return null;
    }
    // 去掉包着更内层候选的外壳（取最小装着选项的容器）。
    const inner = base.filter((el) => !base.some((other) => other !== el && el.contains(other)));
    return inner.length === 1 ? inner[0] : null;
  }

  function layerOf(popupEl, { anchor, zone, beforeSnapshot } = {}) {
    if (!popupEl) return null;
    let node = popupEl;
    while (node.parentElement && node.parentElement.tagName !== "BODY" && node.parentElement.tagName !== "HTML") {
      const parent = node.parentElement;
      if ((anchor && parent.contains(anchor)) || (zone && parent.contains(zone))) break;
      if (beforeSnapshot && beforeSnapshot.visible.has(parent)) break;
      node = parent;
    }
    return node;
  }

  function locateConfirm(confirmSpec, { layerEl, popupEl, isVisible = null, url = DEFAULT_URL } = {}) {
    if (!confirmSpec || !isAllowedConfirmText(confirmSpec.text)) return null;
    const scopeRoot = layerEl || popupEl;
    if (!scopeRoot) return null;
    const target = norm(confirmSpec.text);
    const pool = Array.from(scopeRoot.querySelectorAll(confirmSpec.tag)).filter((el) => {
      if (isVisible && !isVisible(el)) return false;
      if (!isAllowedConfirmEl(el, { layerEl, popupEl, url })) return false;
      const text = squash(el.textContent || el.getAttribute("aria-label") || "");
      return norm(text) === target;
    });
    if (confirmSpec.cls?.length) {
      const exact = pool.filter((el) => matchesClasses(el, confirmSpec.cls, "all"));
      if (exact.length === 1) return exact[0];
    }
    return pool.length === 1 ? pool[0] : null;
  }

  // ---------- 读显示值与核对 ----------

  function visibleTextExcluding(el, excludeRoot, isVisible) {
    if (!el) return "";
    const parts = [];
    const walker = el.ownerDocument.createTreeWalker(el, 4);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (!parent || SKIP_TAGS.has(parent.tagName)) continue;
      if (excludeRoot && excludeRoot.contains(parent)) continue;
      if (isVisible && !isVisible(parent)) continue;
      const text = squash(node.data);
      if (text) parts.push(text);
    }
    return squash(parts.join(" "));
  }

  function readDisplayValues(displayEl, anchor, popupEl, isVisible) {
    const out = [];
    const add = (text) => {
      const v = squash(text);
      if (!v) return;
      if (PLACEHOLDERISH.test(v)) return;
      if (!out.includes(v)) out.push(v);
    };
    const readInput = (input) => {
      if (!input || input.tagName !== "INPUT") return;
      const val = squash(input.value);
      if (val && val !== squash(input.getAttribute("placeholder"))) add(val);
    };
    readInput(anchor);
    if (displayEl && displayEl.isConnected) {
      readInput(displayEl);
      const inputs = Array.from(displayEl.querySelectorAll("input:not([type=hidden])")).filter((node) => !popupEl?.contains(node) && (!isVisible || isVisible(node)));
      inputs.forEach(readInput);
      const text = visibleTextExcluding(displayEl, popupEl, isVisible);
      if (text) add(text);
    }
    return out;
  }

  function textMatchesChoice(shown, chosen, desiredValue, helpers, englishLevel) {
    const candidates = [chosen?.text, chosen?.full, chosen?.value, desiredValue].filter((v) => v != null && squash(v));
    const check = (a, b) => {
      if (squash(a) === squash(b)) return true;
      if (helpers?.isSameOptionText?.(a, b, englishLevel)) return true;
      if (helpers?.normalizeText?.(a) && helpers.normalizeText(a) === helpers.normalizeText(b)) return true;
      return norm(a) === norm(b);
    };
    const [first, ...rest] = squash(shown).split(/\s*\/\s*/);
    const shownVariants = rest.length && /^[\x20-\x7e]+$/.test(rest.join("/")) ? [shown, first] : [shown];
    return shownVariants.some((s) => candidates.some((c) => check(s, c)));
  }

  function displayMatchesCascade(values, chosenLabels, desiredValue, region, helpers) {
    const cleanPath = (text) => norm(String(text || "").replace(PATH_SEPARATORS, ""));
    const targetJoined = cleanPath(chosenLabels.join(""));
    const desiredJoined = cleanPath(desiredValue);
    const regions = regionsApi();
    const wantPlace = region ? region.path.filter((p) => !p.placeholder).map((p) => p.name).join("/") : "";
    return values.some((val) => {
      const cleaned = cleanPath(val);
      if (!cleaned) return false;
      if (cleaned === targetJoined || cleaned === desiredJoined) return true;
      if (chosenLabels.length && chosenLabels.every((seg) => cleaned.includes(cleanPath(seg)))) return true;
      if (wantPlace && regions?.resolve) {
        const seen = regions.resolve(val);
        if (seen && seen.path.filter((p) => !p.placeholder).map((p) => p.name).join("/") === wantPlace) return true;
      }
      return false;
    });
  }

  // ---------- 日期网格操作 ----------

  function dateTarget(raw, helpers) {
    const custom = customApi();
    if (custom?.dateTarget) return custom.dateTarget(raw, helpers);
    const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(helpers?.normalizeDateValue?.(raw, "date") || "");
    if (day) return { y: Number(day[1]), m: Number(day[2]), d: Number(day[3]) };
    const month = /^(\d{4})-(\d{2})$/.exec(helpers?.normalizeDateValue?.(raw, "month") || "");
    if (month) return { y: Number(month[1]), m: Number(month[2]), d: null };
    const year = /^(\d{4})\s*年?$/.exec(squash(raw));
    return year ? { y: Number(year[1]), m: null, d: null } : null;
  }

  function shownDate(text, mode) {
    const custom = customApi();
    if (custom?.shownDate) return custom.shownDate(text, mode);
    const hit = /(\d{4})\s*(?:[-/.年]\s*(\d{1,2})\s*(?:[-/.月]\s*(\d{1,2}))?)?/.exec(String(text || ""));
    if (!hit) return "";
    if (mode === "year") return hit[1];
    if (!hit[2]) return "";
    if (mode === "month") return `${hit[1]}-${pad2(hit[2])}`;
    return hit[3] ? `${hit[1]}-${pad2(hit[2])}-${pad2(hit[3])}` : "";
  }

  function yearOf(text) {
    const hit = /^(\d{4})\s*年?$/.exec(squash(text));
    return hit ? Number(hit[1]) : 0;
  }

  const CN_MONTHS = ["一", "二", "三", "四", "五", "六", "七", "八", "九", "十", "十一", "十二"];
  function monthOf(text) {
    const value = squash(text);
    const num = /^(\d{1,2})\s*月$/.exec(value);
    if (num) return Number(num[1]);
    const cn = /^(十一|十二|[一二三四五六七八九十])月$/.exec(value);
    return cn ? CN_MONTHS.indexOf(cn[1]) + 1 : 0;
  }

  function yearMonthOf(text) {
    const hit = /^(\d{4})\s*年\s*(\d{1,2})\s*月$/.exec(squash(text));
    return hit && Number(hit[2]) >= 1 && Number(hit[2]) <= 12 ? { y: Number(hit[1]), m: Number(hit[2]) } : null;
  }

  function cellDisabled(el, popupEl) {
    for (let node = el; node && node !== popupEl; node = node.parentElement) {
      if (node.getAttribute?.("aria-disabled") === "true" || node.hasAttribute?.("disabled")
        || /(?:^|[-_])disabled(?:$|[-_])/i.test(String(node.className || ""))) return true;
    }
    return false;
  }

  function cellOtherMonth(el, popupEl) {
    for (let node = el; node && node !== popupEl; node = node.parentElement) {
      if (OTHER_MONTH.test(String(node.className || ""))) return true;
    }
    return false;
  }

  function inspectCalendarGrid(layerEl, popupEl, optionSpec, { isVisible, url }) {
    const cells = locateOptions(popupEl, optionSpec, { isVisible, url, calendar: true });
    // 日期网格里，上月/下月灰格往往带额外的类名修饰（即使类名哈希了，本月 28~31 个格子共享最多的类名组合）。
    const sigOf = (el) => Array.from(el.classList || []).sort().join(".");
    const sigCounts = new Map();
    for (const el of cells) sigCounts.set(sigOf(el), (sigCounts.get(sigOf(el)) || 0) + 1);
    let majoritySig = "";
    let majorityCount = 0;
    for (const [sig, count] of sigCounts) {
      if (count > majorityCount) { majoritySig = sig; majorityCount = count; }
    }
    const dayOf = (text) => /^\d{1,2}$/.test(squash(text)) ? Number(squash(text)) : 0;
    const rawDays = cells.map((node, index) => ({ value: dayOf(node.textContent), node, index, sig: sigOf(node), disabled: cellDisabled(node, popupEl), other: cellOtherMonth(node, popupEl) }))
      .filter((cell) => cell.value >= 1 && cell.value <= 31);
    const months = cells.map((node) => ({ value: monthOf(node.textContent), node, disabled: cellDisabled(node, popupEl) })).filter((c) => c.value >= 1 && c.value <= 12);
    const years = cells.map((node) => ({ value: yearOf(node.textContent), node, disabled: cellDisabled(node, popupEl) })).filter((c) => c.value >= 1900 && c.value <= 2100);

    // 过滤出本月的日格：排除明确 disabled/otherMonth；如果同名数字出现多次（1 号、30/31 号），优先选属于多数类名组合且位置合理的格子。
    const days = rawDays.filter((cell) => !cell.disabled && !cell.other);
    const pickDay = (d) => {
      const hits = days.filter((cell) => cell.value === d);
      if (hits.length === 1) return hits[0].node;
      if (hits.length > 1) {
        const major = hits.filter((cell) => majorityCount >= 20 && cell.sig === majoritySig);
        if (major.length === 1) return major[0].node;
        // 靠网格前后位置消歧：1~15 号不会在最后一行（后 7 格），16~31 号不会在第一行（前 7 格）。
        const positional = hits.filter((cell) => (d <= 15 ? cell.index < rawDays.length - 7 : cell.index >= 7));
        if (positional.length === 1) return positional[0].node;
      }
      return null;
    };

    // 读取层内除网格外的年月标题和翻页按钮。
    const hasText = (el) => Boolean(squash(el.textContent));
    const leaves = Array.from(layerEl.querySelectorAll("*")).filter((el) => !popupEl.contains(el) && isVisible(el) && hasText(el)
      && !Array.from(el.children).some(hasText));
    const headYearNode = leaves.find((el) => yearOf(el.textContent));
    const headMonthNode = leaves.find((el) => monthOf(el.textContent));
    const headBothNode = headYearNode || headMonthNode ? null : leaves.find((el) => yearMonthOf(el.textContent));
    const headBoth = headBothNode ? yearMonthOf(headBothNode.textContent) : null;
    const headYear = headYearNode ? yearOf(headYearNode.textContent) : headBoth?.y || 0;
    const headMonth = headMonthNode ? monthOf(headMonthNode.textContent) : headBoth?.m || 0;

    // 翻页按钮：按类名或箭头符号（« ‹ › » < >）识别。
    const navButtons = [];
    for (const el of layerEl.querySelectorAll("*")) {
      if (popupEl.contains(el) || !isVisible(el) || forbiddenReason(el, url)) continue;
      const txt = squash(el.textContent);
      const cls = String(el.getAttribute("class") || "").toLowerCase();
      let dir = 0, level = "";
      if (txt === "«" || txt === "<<") { dir = -1; level = "year"; }
      else if (txt === "»" || txt === ">>") { dir = 1; level = "year"; }
      else if (txt === "‹" || txt === "<") { dir = -1; level = "month"; }
      else if (txt === "›" || txt === ">") { dir = 1; level = "month"; }
      else if (cls) {
        dir = /prev|last|left/.test(cls) ? -1 : /next|right/.test(cls) ? 1 : 0;
        level = /year|decade|super|d-arrow|double/.test(cls) ? "year" : /month|arrow/.test(cls) ? "month" : "";
      }
      if (dir && level && !Array.from(el.children).some((c) => squash(c.textContent) === txt && txt)) {
        navButtons.push({ el, dir, level });
      }
    }
    const button = (level, dir) => navButtons.find((b) => b.level === level && b.dir === dir)?.el || null;
    const mode = rawDays.length >= 28 ? "date" : months.length >= 12 ? "month" : years.length >= 6 ? "year" : "";
    return { mode, rawDays, days, pickDay, months, years, headYear, headMonth, headYearNode: headYearNode || headBothNode, headMonthNode: headMonthNode || headBothNode, button };
  }

  // 读 display 元素上的显示值，显式排除某个节点（如联想框搜索输入框本身）和弹层，避免把打进去的搜索词当成已选值。
  function readDisplayValuesExcluding(displayEl, excludeNode, popupEl, isVisible) {
    const out = [];
    if (!displayEl || !displayEl.isConnected || displayEl === excludeNode) return out;
    const add = (text) => {
      const v = squash(text);
      if (!v || PLACEHOLDERISH.test(v)) return;
      if (!out.includes(v)) out.push(v);
    };
    const readInput = (input) => {
      if (!input || input.tagName !== "INPUT" || input === excludeNode) return;
      const val = squash(input.value);
      if (val && val !== squash(input.getAttribute("placeholder"))) add(val);
    };
    readInput(displayEl);
    const inputs = Array.from(displayEl.querySelectorAll("input:not([type=hidden])"))
      .filter((node) => node !== excludeNode && !excludeNode?.contains?.(node) && !popupEl?.contains?.(node) && (!isVisible || isVisible(node)));
    inputs.forEach(readInput);
    const parts = [];
    const walker = displayEl.ownerDocument.createTreeWalker(displayEl, 4);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (!parent || SKIP_TAGS.has(parent.tagName)) continue;
      if (excludeNode && (parent === excludeNode || excludeNode.contains(parent))) continue;
      if (popupEl && popupEl.contains(parent)) continue;
      if (isVisible && !isVisible(parent)) continue;
      const text = squash(node.data);
      if (text) parts.push(text);
    }
    const text = squash(parts.join(" "));
    if (text) add(text);
    return out;
  }

  const OPTION_SELECTED_TOKEN = /(?:^|[-_])(?:selected|checked)(?:$|[-_])/i;
  function optionMarkedSelected(node) {
    if (!node || node.nodeType !== 1) return false;
    const checkOne = (el) => el.getAttribute?.("aria-selected") === "true"
      || el.getAttribute?.("aria-checked") === "true"
      || String(el.getAttribute?.("class") || "").split(/\s+/).some((token) => OPTION_SELECTED_TOKEN.test(token));
    if (checkOne(node)) return true;
    return Array.from(node.querySelectorAll?.("[aria-selected], [aria-checked], [class]") || []).some(checkOne);
  }

  // ---------- 弹层打开与统一恢复清理 ----------

  // 兜底开始前记住所有待改输入框的原值；失败、取消、异常时统一恢复（不覆写用户手动编辑过的内容）。
  function createValueGuard(initialValues, h) {
    const saved = new Map(initialValues || []);
    return {
      saved,
      remember(el) {
        if (!el || el.nodeType !== 1 || !["INPUT", "TEXTAREA"].includes(el.tagName)) return;
        if (!saved.has(el)) saved.set(el, String(el.value ?? ""));
      },
      restore({ userEdited = false, reason = "" } = {}) {
        if (userEdited || reason === "value_changed") return;
        for (const [el, prev] of saved) {
          if (!el || el.isConnected === false) continue;
          if (String(el.value ?? "") !== prev) {
            try {
              h.write(el, prev);
              h.input(el);
            } catch { /* ignore cleanup errors */ }
          }
        }
      }
    };
  }

  function restoreSavedValues(savedValues, h, { userEdited = false, reason = "" } = {}) {
    if (!savedValues || !h) return;
    createValueGuard(savedValues, h).restore({ userEdited, reason });
  }

  async function dismissPopup(ctx, layerEl, el, root, h, { force = false } = {}) {
    if (!layerEl || !layerEl.isConnected || !h.visible(layerEl)) return;
    if (ctx.userEdited) return;
    if (!force && h.stop(ctx)) return;
    const custom = customApi();
    if (!force && custom?.dismissLayer) {
      await custom.dismissLayer(ctx, el, root || el, layerEl, h);
      return;
    }
    const doc = el?.ownerDocument;
    if (!doc) return;
    const View = doc.defaultView;
    const waitGone = (ms) => new Promise((resolve) => {
      if (!layerEl.isConnected || !h.visible(layerEl)) return resolve();
      const end = Date.now() + ms;
      const tick = () => {
        if (!layerEl.isConnected || !h.visible(layerEl) || Date.now() >= end) return resolve();
        setTimeout(tick, 20);
      };
      setTimeout(tick, 20);
    });
    if (View?.KeyboardEvent) {
      try { el.dispatchEvent(new View.KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true })); } catch {}
      await waitGone(250);
    }
    if (layerEl.isConnected && h.visible(layerEl) && !ctx.userEdited && doc.body && View?.MouseEvent) {
      try {
        doc.body.dispatchEvent(new View.MouseEvent("mousedown", { bubbles: true }));
        doc.body.dispatchEvent(new View.MouseEvent("mouseup", { bubbles: true }));
      } catch {}
      await waitGone(250);
    }
  }

  // 第一问后点开控件以采集第二问大纲。
  async function openForStep2(ctx, h, { step1, outline1, value = "", url = DEFAULT_URL, exclude = () => false } = {}) {
    if (!canOpenFromStep1(step1, outline1, url)) return { ok: false, reason: "unsupported_control" };
    const doc = ctx.el?.ownerDocument;
    if (!doc) return { ok: false, reason: "element_disconnected" };
    const triggerEl = step1.trigger ? outline1.elements.get(step1.trigger) : null;
    const inputEl = step1.input ? outline1.elements.get(step1.input) : null;
    if (triggerEl && forbiddenReason(triggerEl, url)) return { ok: false, reason: "unsupported_control" };
    if (inputEl && forbiddenReason(inputEl, url)) return { ok: false, reason: "unsupported_control" };

    const beforeSnapshot = outline1.snapshot || captureBeforeSnapshot(ctx.el, { isVisible: h.visible, exclude });
    const zone = outline1.zone?.isConnected ? outline1.zone : beforeSnapshot.zone;
    const guard = createValueGuard(null, h);
    guard.remember(ctx.el);
    guard.remember(inputEl);

    try {
      if (step1.kind === "autocomplete" && inputEl && inputEl.tagName === "INPUT" && !inputEl.readOnly && !inputEl.disabled) {
        h.focus(inputEl);
        if (triggerEl && triggerEl !== inputEl) {
          const why = h.click(triggerEl, ctx);
          if (why) { guard.restore({ userEdited: ctx.userEdited, reason: why }); return { ok: false, reason: why }; }
        }
        if (String(value || "").trim()) h.type(inputEl, String(value).trim(), ctx);
      } else if (triggerEl) {
        const why = h.click(triggerEl, ctx);
        if (why) { guard.restore({ userEdited: ctx.userEdited, reason: why }); return { ok: false, reason: why }; }
      } else {
        return { ok: false, reason: "unsupported_control" };
      }

      // 等待页面出现新的可见元素或新层（先等 160ms；若模型指向的是控件外层容器且未展开，再点其内部的 anchor 元素一次）。
      const hasFresh = () => {
        const rootNode = ctx.el.getRootNode?.();
        const roots = rootNode && rootNode !== doc ? [rootNode, doc.body] : [doc.body];
        for (const root of roots) {
          if (!root?.querySelectorAll) continue;
          for (const el of root.querySelectorAll("*")) {
            if (SKIP_TAGS.has(el.tagName) || exclude(el)) continue;
            if (h.visible(el) && !beforeSnapshot.visible.has(el) && squash(el.textContent) !== "") return el;
          }
        }
        return null;
      };
      const firstWait = Math.min(160, h.timeoutMs ?? 160);
      let appeared = await h.waitUntil(ctx, doc.documentElement, hasFresh, Boolean, firstWait);
      if (appeared.reason === "verification_timeout" && triggerEl && triggerEl !== ctx.el && triggerEl.contains(ctx.el)
        && !forbiddenReason(ctx.el, url) && !h.stop(ctx, true)) {
        const innerWhy = h.click(ctx.el, ctx);
        if (innerWhy) { guard.restore({ userEdited: ctx.userEdited, reason: innerWhy }); return { ok: false, reason: innerWhy }; }
        appeared = await h.waitUntil(ctx, doc.documentElement, hasFresh, Boolean, Math.min(300, h.timeoutMs ?? 300));
      }
      if (appeared.reason && appeared.reason !== "verification_timeout") {
        guard.restore({ userEdited: ctx.userEdited, reason: appeared.reason });
        return { ok: false, reason: appeared.reason };
      }
      const freshLayer = appeared.value ? layerOf(appeared.value, { anchor: ctx.el, zone, beforeSnapshot }) : null;
      const dismiss = async (reason = "") => {
        guard.restore({ userEdited: ctx.userEdited, reason });
        if (freshLayer) await dismissPopup(ctx, freshLayer, inputEl || ctx.el, zone, h, { force: true });
      };
      return { ok: true, beforeSnapshot, freshLayer, savedValues: guard.saved, dismiss };
    } catch {
      guard.restore({ userEdited: ctx.userEdited, reason: "operation_failed" });
      return { ok: false, reason: "operation_failed" };
    }
  }

  // ---------- 核心执行器（兜底第二问 + 配方 op 回放共用） ----------

  async function execute(ctx, desiredValue, h, options = {}) {
    const doc = ctx.el?.ownerDocument;
    if (!doc) return { reason: "element_disconnected" };
    const url = options.url || doc.URL || DEFAULT_URL;
    const exclude = options.exclude || (() => false);
    const helpers = h.helpers || scope.ResumeProAIHelpers;
    const custom = customApi();
    const isRecipe = Boolean(options.recipeOp);
    const guard = createValueGuard(options.savedValues, h);
    guard.remember(ctx.el);

    let kind, dateMethod, triggerSpec, inputSpec, popupSpec, optionSpec, confirmSpec, displaySpec;
    let livePopup = null, liveConfirm = null, liveDisplay = null, liveInput = null, liveZone = null;
    let beforeSnapshot = null;
    let activeLayer = null;
    const cleanup = async (reason = "") => {
      guard.restore({ userEdited: ctx.userEdited, reason });
      if (activeLayer) await dismissPopup(ctx, activeLayer, ctx.el, liveZone, h, { force: true });
    };

    try {
      if (isRecipe) {
        const op = options.recipeOp;
        if (!op || !OP_KINDS.has(op.kind)) return { reason: "unsupported_control" };
        if (op.confirm && !isAllowedConfirmText(op.confirm.text)) return { reason: "unsupported_control" };
        kind = op.kind;
        dateMethod = op.dateMethod || null;
        triggerSpec = op.trigger || null;
        inputSpec = op.input || null;
        popupSpec = op.popup || null;
        optionSpec = op.option || null;
        confirmSpec = op.confirm || null;
        displaySpec = op.display || null;
        liveZone = zoneOf(ctx.el, (el) => liveVisible(el, h.visible, exclude), exclude);
      } else {
        const { step1, step2, outline1, outline2, meta } = options;
        if (!step1?.valid || !step2?.valid || step1.giveUp || step2.giveUp || step1.forbiddenPick || step2.forbiddenPick) {
          await cleanup("unsupported_control");
          return { reason: "unsupported_control" };
        }
        kind = OP_KINDS.has(step2.kind) ? step2.kind : OP_KINDS.has(step1.kind) ? step1.kind : "";
        if (!kind) { await cleanup("unsupported_control"); return { reason: "unsupported_control" }; }
        dateMethod = step2.dateMethod || null;
        liveZone = outline2?.zone?.isConnected ? outline2.zone : outline1?.zone?.isConnected ? outline1.zone : zoneOf(ctx.el, (el) => liveVisible(el, h.visible, exclude), exclude);

        const trigEl = step1.trigger ? outline1?.elements?.get(step1.trigger) : null;
        const inEl = step1.input ? outline1?.elements?.get(step1.input) : null;
        if ((trigEl && forbiddenReason(trigEl, url)) || (inEl && forbiddenReason(inEl, url))) {
          await cleanup("unsupported_control");
          return { reason: "unsupported_control" };
        }
        triggerSpec = trigEl ? describeNode(trigEl, { anchor: ctx.el, zone: outline1?.zone || liveZone }) : null;
        inputSpec = inEl ? describeNode(inEl, { anchor: ctx.el, zone: outline1?.zone || liveZone }) : null;
        liveInput = inEl?.isConnected ? inEl : null;
        guard.remember(liveInput);

        livePopup = step2.popup ? outline2?.elements?.get(step2.popup) : null;
        liveConfirm = step2.confirm ? outline2?.elements?.get(step2.confirm) : null;
        liveDisplay = step2.display ? outline2?.elements?.get(step2.display) : null;
        if ((livePopup && forbiddenReason(livePopup, url)) || (liveConfirm && forbiddenReason(liveConfirm, url))) {
          await cleanup("unsupported_control");
          return { reason: "unsupported_control" };
        }

        popupSpec = meta?.nodes?.get(step2.popup)?.popupSpec || (livePopup ? describePopup(livePopup, { zone: liveZone }) : null);
        optionSpec = meta?.optionSpecFor?.(step2.popup, step2.option)
          || (livePopup && step2.option ? describeOptionItem(livePopup, outline2?.elements?.get(step2.option), { isVisible: h.visible }) : null);
        confirmSpec = step2.confirm ? (meta?.nodes?.get(step2.confirm)?.confirmSpec || (liveConfirm ? describeConfirm(liveConfirm, { url }) : null)) : null;
        if (step2.confirm && !confirmSpec) {
          activeLayer = livePopup?.isConnected ? layerOf(livePopup, { anchor: ctx.el, zone: liveZone, beforeSnapshot: outline1?.snapshot || null }) : null;
          await cleanup("unsupported_control");
          return { reason: "unsupported_control" };
        }
        displaySpec = step2.display ? (meta?.nodes?.get(step2.display)?.nodeSpec || (liveDisplay ? describeNode(liveDisplay, { anchor: ctx.el, zone: liveZone }) : null)) : null;
        beforeSnapshot = outline1?.snapshot || null;
      }

      // 1. 直接打字型日期（不需要弹层）：
      if (kind === "date" && dateMethod === "type") {
        const targetInput = (liveInput?.isConnected ? liveInput : null)
          || (inputSpec ? locateNode(inputSpec, { anchor: ctx.el, zone: liveZone, isVisible: h.visible, url }) : null)
          || (ctx.el.tagName === "INPUT" ? ctx.el : null);
        if (targetInput && !targetInput.readOnly && !targetInput.disabled && !forbiddenReason(targetInput, url)) {
          guard.remember(targetInput);
          const rawDate = helpers?.rangeDateValue?.(desiredValue, [ctx.entry?.binding?.label, targetInput.getAttribute("placeholder")].filter(Boolean).join(" ")) ?? desiredValue;
          const target = dateTarget(rawDate, helpers);
          if (!target || target.y < 1900 || target.y > 2100) { await cleanup("invalid_date"); return { reason: "invalid_date" }; }
          const mode = target.d ? "date" : target.m ? "month" : "year";
          const expected = mode === "date" ? `${target.y}-${pad2(target.m)}-${pad2(target.d)}` : mode === "month" ? `${target.y}-${pad2(target.m)}` : String(target.y);
          const stopped = h.stop(ctx, true);
          if (stopped) { await cleanup(stopped); return { reason: stopped }; }
          h.focus(targetInput);
          h.write(targetInput, expected, ctx);
          h.input(targetInput);
          const displayEl = (liveDisplay?.isConnected ? liveDisplay : null)
            || (displaySpec ? locateNode(displaySpec, { anchor: ctx.el, zone: liveZone, isVisible: h.visible, url, allowForbidden: true }) : null) || targetInput;
          const numeric = (text) => helpers?.numericDateText?.(text) ?? text;
          const matchesPrecision = (v) => {
            const n = numeric(v);
            if (shownDate(n, mode) !== expected) return false;
            if (mode === "month" && shownDate(n, "date")) return false;
            if (mode === "year" && shownDate(n, "month")) return false;
            return true;
          };
          const View = doc.defaultView;
          if (View?.KeyboardEvent) targetInput.dispatchEvent(new View.KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true }));
          const accepted = () => readDisplayValues(displayEl, ctx.el, null, h.visible).some(matchesPrecision);
          const done = await h.waitUntil(ctx, doc.documentElement, accepted, Boolean);
          if (done.reason) {
            const r = done.reason === "verification_timeout" ? "selection_not_committed" : done.reason;
            await cleanup(r);
            return { reason: r };
          }
          return { accepted, cleanup };
        }
      }

      // 2. 确保弹层已打开（单控件常驻开着可直接用；多控件批处理或配方回放时按结构重新点开并定位）。
      let popupEl = livePopup && livePopup.isConnected && h.visible(livePopup) && !livePopup.contains(ctx.el) && !forbiddenReason(livePopup, url) ? livePopup : null;
      if (!popupEl) {
        beforeSnapshot = captureBeforeSnapshot(ctx.el, { isVisible: h.visible, exclude });
        liveZone = beforeSnapshot.zone;
        const trigEl = triggerSpec ? locateNode(triggerSpec, { anchor: ctx.el, zone: liveZone, isVisible: h.visible, url }) : null;
        const inEl = (liveInput?.isConnected ? liveInput : null)
          || (inputSpec ? locateNode(inputSpec, { anchor: ctx.el, zone: liveZone, isVisible: h.visible, url }) : null);
        guard.remember(inEl);
        if (triggerSpec && !trigEl && !(kind === "autocomplete" && inEl)) { await cleanup("options_not_rendered"); return { reason: "options_not_rendered" }; }
        if (trigEl && forbiddenReason(trigEl, url)) { await cleanup("unsupported_control"); return { reason: "unsupported_control" }; }
        if (inEl && forbiddenReason(inEl, url)) { await cleanup("unsupported_control"); return { reason: "unsupported_control" }; }

        if (kind === "autocomplete" && inEl && inEl.tagName === "INPUT" && !inEl.readOnly && !inEl.disabled) {
          h.focus(inEl);
          if (trigEl && trigEl !== inEl) {
            const why = h.click(trigEl, ctx);
            if (why) { await cleanup(why); return { reason: why }; }
          }
          h.type(inEl, squash(desiredValue), ctx);
        } else if (trigEl) {
          const why = h.click(trigEl, ctx);
          if (why) { await cleanup(why); return { reason: why }; }
        } else {
          await cleanup("unsupported_control");
          return { reason: "unsupported_control" };
        }
        const findPop = () => locatePopup(popupSpec, {
          doc, anchor: ctx.el, zone: liveZone, beforeSnapshot, isVisible: h.visible, exclude, optionSpec, url
        });
        let opened = await h.waitUntil(ctx, doc.documentElement, findPop, Boolean, Math.min(200, h.timeoutMs ?? 200));
        if (opened.reason === "verification_timeout" && trigEl && trigEl !== ctx.el && trigEl.contains(ctx.el)
          && !forbiddenReason(ctx.el, url) && !h.stop(ctx, true)) {
          const innerWhy = h.click(ctx.el, ctx);
          if (innerWhy) { await cleanup(innerWhy); return { reason: innerWhy }; }
          opened = await h.waitUntil(ctx, doc.documentElement, findPop, Boolean);
        }
        if (opened.reason) {
          const r = opened.reason === "verification_timeout" ? "options_not_rendered" : opened.reason;
          await cleanup(r);
          return { reason: r };
        }
        popupEl = opened.value;
        liveConfirm = null;
      }

      if (!popupEl || popupEl.contains(ctx.el) || forbiddenReason(popupEl, url)) { await cleanup("unsupported_control"); return { reason: "unsupported_control" }; }
      const layerEl = layerOf(popupEl, { anchor: ctx.el, zone: liveZone, beforeSnapshot });
      activeLayer = layerEl || popupEl;
      ctx.popup = activeLayer;
      if (!optionSpec) { await cleanup("unsupported_control"); return { reason: "unsupported_control" }; }

      const displayEl = (liveDisplay?.isConnected ? liveDisplay : null)
        || (displaySpec ? locateNode(displaySpec, { anchor: ctx.el, zone: liveZone, isVisible: h.visible, url, allowForbidden: true }) : null)
        || ctx.el;
      const getConfirm = () => {
        if (!confirmSpec && !liveConfirm) return null;
        if (liveConfirm && liveConfirm.isConnected && h.visible(liveConfirm)
          && isAllowedConfirmEl(liveConfirm, { layerEl, popupEl, url })) return liveConfirm;
        return confirmSpec ? locateConfirm(confirmSpec, { layerEl, popupEl, isVisible: h.visible, url }) : null;
      };
      // 如果指定了确定按钮却找不到弹层内符合白名单的按钮，直接放弃而不点任何东西。
      if ((confirmSpec || liveConfirm) && !getConfirm()) {
        await cleanup("unsupported_control");
        return { reason: "unsupported_control" };
      }

      const englishLevel = Boolean(helpers?.isEnglishLevelLabel?.(ctx.entry?.binding?.label));
      const clickOptionNode = (node) => {
        const target = custom?.optionTarget ? custom.optionTarget(node) : node;
        const hit = target && !forbiddenReason(target, url) ? target : node;
        if (!hit || forbiddenReason(hit, url)) return "unsupported_control";
        return h.click(hit, ctx, true);
      };
      const clickConfirmIfNeeded = () => {
        if (!confirmSpec && !liveConfirm) return "";
        const btn = getConfirm();
        // 点击前再次用统一白名单 + 禁用词 + 弹层归属核对一次。
        if (!btn || !isAllowedConfirmEl(btn, { layerEl, popupEl, url })) return "unsupported_control";
        return h.click(btn, ctx, true);
      };

      let outcome;
      if (kind === "select") {
        outcome = await runSelect(ctx, desiredValue, h, { popupEl, layerEl, optionSpec, displayEl, englishLevel, helpers, custom, url, guard, clickOptionNode, clickConfirmIfNeeded });
      } else if (kind === "multi-select") {
        outcome = await runMultiSelect(ctx, desiredValue, h, { popupEl, layerEl, optionSpec, displayEl, englishLevel, helpers, custom, url, liveZone, clickOptionNode, clickConfirmIfNeeded });
      } else if (kind === "cascader") {
        outcome = await runCascader(ctx, desiredValue, h, { popupEl, layerEl, popupSpec, optionSpec, displayEl, helpers, custom, url, clickOptionNode, clickConfirmIfNeeded });
      } else if (kind === "autocomplete") {
        outcome = await runAutocomplete(ctx, desiredValue, h, { popupEl, layerEl, popupSpec, optionSpec, displayEl, inputEl: liveInput || (inputSpec ? locateNode(inputSpec, { anchor: ctx.el, zone: liveZone, isVisible: h.visible, url }) : null), helpers, custom, url, doc, liveZone, beforeSnapshot, exclude, guard, clickOptionNode });
      } else if (kind === "date") {
        outcome = await runDateGrid(ctx, desiredValue, h, { popupEl, layerEl, optionSpec, displayEl, liveZone, helpers, url, guard, clickConfirmIfNeeded });
      } else {
        outcome = { reason: "unsupported_control" };
      }

      if (outcome?.reason) {
        await cleanup(outcome.reason);
        return outcome;
      }
      return { ...outcome, cleanup };
    } catch {
      await cleanup("operation_failed");
      return { reason: "operation_failed" };
    }
  }

  function matchFromList(list, value, ctx, helpers, custom, englishLevel, exactOnly = false) {
    const adjusted = !exactOnly && helpers?.controlChoiceValue ? helpers.controlChoiceValue(ctx.entry?.binding, list, value) : value;
    if (exactOnly && custom?.sameOption) return custom.sameOption(list, adjusted, helpers);
    if (custom?.matchOption) return custom.matchOption(list, adjusted, helpers, false, englishLevel);
    const idx = helpers?.findSelectOptionIndex ? helpers.findSelectOptionIndex(list, adjusted, englishLevel)
      : list.findIndex((opt) => !opt.disabled && (norm(opt.text) === norm(adjusted) || norm(opt.full) === norm(adjusted)));
    return idx >= 0 ? { option: list[idx] } : { reason: "no_option_match" };
  }

  async function runSelect(ctx, desiredValue, h, { popupEl, layerEl, optionSpec, displayEl, englishLevel, helpers, custom, url, guard, clickOptionNode, clickConfirmIfNeeded }) {
    const doc = ctx.el.ownerDocument;
    const read = () => locateOptions(popupEl, optionSpec, { isVisible: h.visible, url });
    const ready = await h.waitUntil(ctx, doc.documentElement, read, (list) => list.length > 0);
    if (ready.reason) return { reason: ready.reason === "verification_timeout" ? "options_not_rendered" : ready.reason };
    let list = ready.value;
    let found = matchFromList(list, desiredValue, ctx, helpers, custom, englishLevel);
    if (!found.option && found.reason !== "ambiguous_option") {
      // 弹层内自带搜索框时尝试搜索一次。
      const searchIn = Array.from((layerEl || popupEl).querySelectorAll("input")).find((el) => h.visible(el) && !el.readOnly && !el.disabled
        && ["text", "search"].includes(el.type) && !forbiddenReason(el, url));
      if (searchIn) {
        guard?.remember(searchIn);
        const beforeSig = list.map((o) => o.full).join("\n");
        const query = helpers?.optionSearchText ? helpers.optionSearchText(desiredValue) : squash(desiredValue);
        h.write(searchIn, query, ctx);
        h.input(searchIn);
        const updated = await h.waitUntil(ctx, doc.documentElement, read, (cur) => cur.length > 0 && cur.map((o) => o.full).join("\n") !== beforeSig, Math.min(500, h.timeoutMs ?? 500));
        if (!updated.reason) {
          list = updated.value;
          found = matchFromList(list, desiredValue, ctx, helpers, custom, englishLevel);
        }
      }
    }
    if (!found.option) return { reason: found.reason || "no_option_match" };
    const why = clickOptionNode(found.option.node);
    if (why) return { reason: why };
    const confirmWhy = clickConfirmIfNeeded();
    if (confirmWhy) return { reason: confirmWhy };
    const accepted = () => readDisplayValues(displayEl, ctx.el, popupEl, h.visible).some((val) => textMatchesChoice(val, found.option, desiredValue, helpers, englishLevel));
    const done = await h.waitUntil(ctx, doc.documentElement, accepted, Boolean);
    return done.reason ? { reason: done.reason === "verification_timeout" ? "selection_not_committed" : done.reason } : { accepted };
  }

  async function runMultiSelect(ctx, desiredValue, h, { popupEl, layerEl, optionSpec, displayEl, englishLevel, helpers, custom, url, liveZone, clickOptionNode, clickConfirmIfNeeded }) {
    const doc = ctx.el.ownerDocument;
    const read = () => locateOptions(popupEl, optionSpec, { isVisible: h.visible, url });
    const ready = await h.waitUntil(ctx, doc.documentElement, read, (list) => list.length > 0);
    if (ready.reason) return { reason: ready.reason === "verification_timeout" ? "options_not_rendered" : ready.reason };
    const wanted = helpers?.splitMultipleValues ? helpers.splitMultipleValues(desiredValue, ready.value.map((o) => o.text)) : [squash(desiredValue)].filter(Boolean);
    if (!wanted.length) return { reason: "no_option_match" };
    const chosen = [];
    for (const part of wanted) {
      const found = matchFromList(read(), part, ctx, helpers, custom, englishLevel);
      if (!found.option) return { reason: found.reason || "no_option_match" };
      const why = clickOptionNode(found.option.node);
      if (why) return { reason: why };
      chosen.push(found.option);
    }
    const confirmWhy = clickConfirmIfNeeded();
    if (confirmWhy) return { reason: confirmWhy };
    const accepted = () => {
      const shown = readDisplayValues(displayEl, ctx.el, popupEl, h.visible);
      return chosen.every((opt) => shown.some((val) => norm(val).includes(norm(opt.text)) || textMatchesChoice(val, opt, opt.text, helpers, englishLevel)));
    };
    const done = await h.waitUntil(ctx, doc.documentElement, accepted, Boolean);
    if (done.reason) return { reason: done.reason === "verification_timeout" ? "selection_not_committed" : done.reason };
    await dismissPopup(ctx, layerEl || popupEl, ctx.el, liveZone, h);
    return { accepted };
  }

  async function runCascader(ctx, desiredValue, h, { popupEl, layerEl, popupSpec, optionSpec, displayEl, helpers, custom, url, clickOptionNode, clickConfirmIfNeeded }) {
    const doc = ctx.el.ownerDocument;
    const regions = regionsApi();
    const whole = squash(desiredValue);
    const region = regions?.resolve ? regions.resolve(whole) : null;
    const parts = region
      ? region.path.filter((p) => !p.placeholder)
      : whole.split(/\s*(?:\/|／|>|→)\s*/).filter(Boolean);
    if (!parts.length || parts.length > 8) return { reason: "no_option_match" };

    // 级联各列容器：第 0 列是 popupEl，后续列是 layerEl 内同标签的新兄弟/后代列容器。
    const columns = () => {
      const root = layerEl || popupEl.parentElement || popupEl;
      const list = [popupEl];
      if (root && popupSpec?.tag) {
        for (const el of root.querySelectorAll(popupSpec.tag)) {
          if (el !== popupEl && h.visible(el) && !forbiddenReason(el, url) && !el.contains(popupEl) && !popupEl.contains(el)) {
            list.push(el);
          }
        }
      }
      return list;
    };
    const readCol = (col) => col && col.isConnected && h.visible(col) ? locateOptions(col, optionSpec, { isVisible: h.visible, url }) : [];
    const chosenLabels = [];
    let colIndex = 0;

    for (let step = 0; step < parts.length; step += 1) {
      const ready = await h.waitUntil(ctx, doc.documentElement, () => {
        const cols = columns();
        const col = cols[colIndex];
        return col ? readCol(col) : [];
      }, (list) => list.length > 0);
      if (ready.reason) return { reason: ready.reason === "verification_timeout" ? "cascade_timeout" : ready.reason };
      const list = ready.value;
      const part = parts[step];
      let found;
      if (region) {
        const hits = list.filter((opt) => !opt.disabled && (regions.matches(opt.text, part) || regions.matches(opt.full, part)));
        found = hits.length === 1 ? { option: hits[0] } : { reason: hits.length > 1 ? "ambiguous_option" : "no_option_match" };
      } else {
        found = matchFromList(list, part, ctx, helpers, custom, false);
      }
      if (!found.option) return { reason: found.reason || "no_option_match" };
      const prevCols = columns().length;
      const prevSig = list.map((o) => o.full).join("\n");
      const why = clickOptionNode(found.option.node);
      if (why) return { reason: why };
      chosenLabels.push(found.option.text);

      if (step < parts.length - 1) {
        const nextReady = await h.waitUntil(ctx, doc.documentElement, () => {
          if (!popupEl.isConnected || !h.visible(popupEl)) return { closed: true };
          const cols = columns();
          if (cols.length > prevCols && readCol(cols[colIndex + 1]).length > 0) return { nextCol: colIndex + 1 };
          // 单列钻取式级联：同一列内容换成了下一级。
          const nowList = readCol(cols[colIndex]);
          if (nowList.length > 0 && nowList.map((o) => o.full).join("\n") !== prevSig) return { nextCol: colIndex };
          return null;
        }, Boolean);
        if (nextReady.reason) return { reason: nextReady.reason === "verification_timeout" ? "cascade_timeout" : nextReady.reason };
        if (nextReady.value.closed) break;
        colIndex = nextReady.value.nextCol;
      }
    }

    const confirmWhy = clickConfirmIfNeeded();
    if (confirmWhy) return { reason: confirmWhy };
    const accepted = () => displayMatchesCascade(readDisplayValues(displayEl, ctx.el, layerEl || popupEl, h.visible), chosenLabels, desiredValue, region, helpers);
    const done = await h.waitUntil(ctx, doc.documentElement, accepted, Boolean);
    return done.reason ? { reason: done.reason === "verification_timeout" ? "selection_not_committed" : done.reason } : { accepted };
  }

  async function runAutocomplete(ctx, desiredValue, h, { popupEl, layerEl, popupSpec, optionSpec, displayEl, inputEl, helpers, custom, url, doc, liveZone, beforeSnapshot, exclude, guard, clickOptionNode }) {
    const wanted = squash(desiredValue);
    const box = inputEl && inputEl.isConnected ? inputEl : (ctx.el.tagName === "INPUT" ? ctx.el : null);
    guard?.remember(box);
    let currentPopup = popupEl;
    if (box && !box.readOnly && !box.disabled && !forbiddenReason(box, url) && squash(box.value) !== wanted) {
      h.focus(box);
      h.type(box, wanted, ctx);
      const refreshed = await h.waitUntil(ctx, doc.documentElement, () => {
        if (currentPopup?.isConnected && h.visible(currentPopup) && locateOptions(currentPopup, optionSpec, { isVisible: h.visible, url }).length) return currentPopup;
        return locatePopup(popupSpec, { doc, anchor: ctx.el, zone: liveZone, beforeSnapshot, isVisible: h.visible, exclude, optionSpec, url });
      }, Boolean);
      if (!refreshed.reason) currentPopup = refreshed.value;
    }
    const read = () => currentPopup?.isConnected && h.visible(currentPopup) ? locateOptions(currentPopup, optionSpec, { isVisible: h.visible, url }) : [];
    const ready = await h.waitUntil(ctx, doc.documentElement, read, (list) => list.length > 0);
    if (ready.reason) return { reason: ready.reason === "verification_timeout" ? "options_not_rendered" : ready.reason };
    const found = matchFromList(ready.value, wanted, ctx, helpers, custom, false, true);
    if (!found.option) return { reason: found.reason || "no_option_match" };

    // #677 评审 7：不能把搜索输入框里刚打进去的词当成已选值，必须有独立选中证据：
    // 1. 模型指的独立 display 元素（排除搜索框本身）显示了选中值；或
    // 2. 弹层关闭，且该选项进入了选中状态（aria-selected / aria-checked / selected 类名）。
    const optionNode = found.option.node;
    const wasSelected = optionMarkedSelected(optionNode);
    let selectedObserved = false;
    const checkSelected = () => {
      if (selectedObserved) return;
      if (!wasSelected && optionMarkedSelected(optionNode)) {
        selectedObserved = true;
        return;
      }
      if (!optionNode.isConnected && currentPopup?.isConnected) {
        const matched = Array.from(currentPopup.querySelectorAll(optionSpec.tag)).find((el) =>
          optionMarkedSelected(el) && textMatchesChoice(el.textContent, found.option, wanted, helpers, false)
        );
        if (matched) selectedObserved = true;
      }
    };
    const Observer = doc.defaultView?.MutationObserver || (typeof MutationObserver === "function" ? MutationObserver : null);
    let obs = null;
    if (Observer && currentPopup) {
      obs = new Observer(checkSelected);
      obs.observe(currentPopup, { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-selected", "aria-checked", "class"] });
    }
    try {
      const why = clickOptionNode(optionNode);
      checkSelected();
      if (why) return { reason: why };
      const separateDisplayOk = () => Boolean(displayEl && displayEl !== box && displayEl.isConnected)
        && readDisplayValuesExcluding(displayEl, box, currentPopup, h.visible).some((val) => textMatchesChoice(val, found.option, wanted, helpers, false));
      const popupClosed = () => !currentPopup.isConnected || !h.visible(currentPopup);
      const accepted = () => {
        checkSelected();
        if (separateDisplayOk()) return true;
        if (popupClosed() && selectedObserved) {
          return !box || !box.isConnected || textMatchesChoice(box.value, found.option, wanted, helpers, false);
        }
        return false;
      };
      const done = await h.waitUntil(ctx, doc.documentElement, accepted, Boolean);
      if (done.reason) return { reason: done.reason === "verification_timeout" ? "selection_not_committed" : done.reason };
      // 触发失焦以检测 revertOnBlur 类的未真正提交行为。
      if (box && box.isConnected && doc.activeElement === box) h.blur(box);
      return { accepted };
    } finally {
      obs?.disconnect();
    }
  }

  async function runDateGrid(ctx, desiredValue, h, { popupEl, layerEl, optionSpec, displayEl, liveZone, helpers, url, guard, clickConfirmIfNeeded }) {
    const doc = ctx.el.ownerDocument;
    const hint = [ctx.entry?.binding?.label, ctx.el?.getAttribute?.("placeholder"), ctx.el?.getAttribute?.("aria-label")].filter(Boolean).join(" ");
    const raw = helpers?.rangeDateValue?.(desiredValue, hint) ?? desiredValue;
    const calLayer = layerEl || popupEl;
    if (PRESENT.test(squash(raw))) {
      const marks = Array.from(calLayer.querySelectorAll("*")).filter((el) => h.visible(el) && !forbiddenReason(el, url)
        && PRESENT.test(squash(el.textContent)) && !Array.from(el.children).some((c) => PRESENT.test(squash(c.textContent))));
      if (marks.length !== 1) return { reason: "no_option_match" };
      const why = h.click(marks[0], ctx, true);
      if (why) return { reason: why };
      const accepted = () => readDisplayValues(displayEl, ctx.el, calLayer, h.visible).some((v) => PRESENT.test(v));
      const done = await h.waitUntil(ctx, doc.documentElement, accepted, Boolean);
      return done.reason ? { reason: done.reason === "verification_timeout" ? "selection_not_committed" : done.reason } : { accepted };
    }

    // #677 评审 9：严格匹配目标精度——完整日期（YYYY-MM-DD）只在日面板选到那一天才算成功，
    // 月、年面板不算；月份值（YYYY-MM）绝不在日面板上补 1 号当成对上。
    const target = dateTarget(raw, helpers);
    if (!target || target.y < 1900 || target.y > 2100) return { reason: "invalid_date" };
    const targetPrecision = target.d ? "date" : target.m ? "month" : "year";
    const inspect = () => inspectCalendarGrid(calLayer, popupEl, optionSpec, { isVisible: h.visible, url });
    let view = inspect();
    if (!view.mode) return { reason: "unsupported_control" };
    if (view.mode !== targetPrecision) return { reason: "invalid_date" };

    const want = { y: target.y, m: target.m || 0, d: target.d || 0 };
    const expected = targetPrecision === "date" ? `${want.y}-${pad2(want.m)}-${pad2(want.d)}`
      : targetPrecision === "month" ? `${want.y}-${pad2(want.m)}` : String(want.y);
    const numeric = (text) => helpers?.numericDateText?.(text) ?? text;
    const matchesPrecision = (v) => {
      const n = numeric(v);
      if (shownDate(n, targetPrecision) !== expected) return false;
      if (targetPrecision === "month" && shownDate(n, "date")) return false;
      if (targetPrecision === "year" && shownDate(n, "month")) return false;
      return true;
    };
    const accepted = () => readDisplayValues(displayEl, ctx.el, calLayer, h.visible).some(matchesPrecision);

    const editableInput = Array.from((liveZone || ctx.el).querySelectorAll ? (liveZone || ctx.el).querySelectorAll("input") : [])
      .concat(ctx.el.tagName === "INPUT" ? [ctx.el] : [])
      .find((el) => !el.readOnly && !el.disabled && ["text", "search"].includes(el.type) && !forbiddenReason(el, url));

    // 只在当前面板正好是目标精度时才返回可提交的格子；更粗的面板（年/月）只作钻取导航，不算最终选中。
    const clickTargetCell = () => {
      view = inspect();
      if (view.mode !== targetPrecision) return null;
      if (targetPrecision === "date" && (!view.headYear || view.headYear === want.y) && (!view.headMonth || view.headMonth === want.m)) {
        return view.pickDay(want.d);
      }
      if (targetPrecision === "month" && (!view.headYear || view.headYear === want.y)) {
        const hits = view.months.filter((c) => c.value === want.m && !c.disabled);
        return hits.length === 1 ? hits[0].node : null;
      }
      if (targetPrecision === "year") {
        const hits = view.years.filter((c) => c.value === want.y && !c.disabled);
        return hits.length === 1 ? hits[0].node : null;
      }
      return null;
    };

    // 逐级翻到目标年月（以及从粗面板钻取到目标精度面板）再点格子。
    for (let step = 0; step < 40; step += 1) {
      if (!calLayer.isConnected || !h.visible(calLayer)) break;
      const cell = clickTargetCell();
      if (cell) {
        const why = h.click(cell, ctx, true);
        if (why) return { reason: why };
        const confirmWhy = clickConfirmIfNeeded();
        if (confirmWhy) return { reason: confirmWhy };
        break;
      }
      view = inspect();
      let nav = null;
      if (view.mode === "date") {
        if (view.headYear && view.headYear !== want.y) {
          nav = view.button("year", want.y < view.headYear ? -1 : 1) || view.headYearNode;
        } else if (view.headMonth && view.headMonth !== want.m) {
          nav = view.button("month", want.m < view.headMonth ? -1 : 1) || view.headMonthNode || view.headYearNode;
        }
      } else if (view.mode === "month") {
        if (view.headYear && view.headYear !== want.y) {
          nav = view.button("year", want.y < view.headYear ? -1 : 1) || view.headYearNode;
        } else if (targetPrecision === "date") {
          const hits = view.months.filter((c) => c.value === want.m && !c.disabled);
          if (hits.length === 1) nav = hits[0].node;
        }
      } else if (view.mode === "year") {
        const hits = view.years.filter((c) => c.value === want.y && !c.disabled);
        if (hits.length === 1 && targetPrecision !== "year") {
          nav = hits[0].node;
        } else {
          const ys = view.years.map((c) => c.value);
          if (ys.length) nav = view.button("year", want.y < Math.min(...ys) ? -1 : 1);
        }
      }
      if (!nav || forbiddenReason(nav, url)) break;
      const sig = () => {
        const v = inspect();
        return `${v.mode}|${v.headYear}|${v.headMonth}|${v.years.map((c) => c.value).join(",")}`;
      };
      const before = sig();
      const why = h.click(nav, ctx);
      if (why) return { reason: why };
      const moved = await h.waitUntil(ctx, doc.documentElement, sig, (now) => now !== before, Math.min(500, h.timeoutMs ?? 500));
      if (moved.reason) break;
    }

    let done = await h.waitUntil(ctx, doc.documentElement, accepted, Boolean, Math.min(200, h.timeoutMs ?? 200));
    // 部分带可编辑框的日历（如简道云）需要先往框里输入日期让日历定位，再点选对应格子才提交。
    if (done.reason === "verification_timeout" && editableInput && calLayer.isConnected && h.visible(calLayer) && !h.stop(ctx, true)) {
      guard?.remember(editableInput);
      h.write(editableInput, expected, ctx);
      h.input(editableInput);
      await new Promise((resolve) => setTimeout(resolve, 20));
      const cell = clickTargetCell();
      if (cell) {
        const why = h.click(cell, ctx, true);
        if (why) return { reason: why };
        const confirmWhy = clickConfirmIfNeeded();
        if (confirmWhy) return { reason: confirmWhy };
        done = await h.waitUntil(ctx, doc.documentElement, accepted, Boolean);
      }
    }
    if (done.reason) return { reason: done.reason === "verification_timeout" ? "selection_not_committed" : done.reason };
    return { accepted };
  }

  const api = {
    DEFAULT_URL, KINDS, FAMILIES, FIELDS, REF_FIELDS, ACTION_FIELDS, OP_KINDS, FALLBACK_REASONS,
    USER_BUDGET_BYTES, MAX_BATCH_ITEMS, FORBIDDEN_SPEC_TAGS, CONFIRM_ALLOW, CONFIRM_DENY,
    SYSTEM_PROMPT, BATCH_SYSTEM_PROMPT,
    shouldFallback, forbiddenReason, localOutline, captureBeforeSnapshot,
    isAllowedConfirmText, isAllowedConfirmEl,
    systemPromptFor, userPrompt, batchUserPrompt, packBatchItems, fitBatchItems,
    parseAnswer, parseBatchAnswers, applyForbidden, canOpenFromStep1,
    captureOutlineMeta, buildRecipeOp, openForStep2, execute, restoreSavedValues,
    // 供测试和回放使用的结构定位辅助
    locateNode, locatePopup, locateOptions, locateConfirm, readDisplayValues
  };

  scope.ResumeProControlFallback = api;
  try { if (typeof module === "object" && module && typeof module.exports === "object") module.exports = api; } catch { /* 页面上可能有名为 module 的元素或框架（#275） */ }
})(typeof self !== "undefined" ? self : globalThis);

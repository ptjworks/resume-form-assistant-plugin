#!/usr/bin/env node
// #301 决策实验：手写的控件代码认不出某个下拉 / 日期 / 级联 / 联想框时，把控件附近的页面结构（不带用户资料）交给模型，
// 模型能不能可靠地指出「该点哪里打开、选项在哪一块、选中的值显示在哪」。
//
// 语料在 tests/fixtures/control-recognition/cases/<用例>/：
//   before.html 点开前、after.html 点开后（Chromium 里渲染后保存的 body，每个元素带 data-k 编号，看不见的带 data-vis="0"；
//   点开后新出现的元素编号以 n 开头）、sim-*.html 选中一项之后的样子（只给 --check-code 的模拟页面用，不给模型看），
//   expected.json 人工标注的标准答案（CSS 选择器，按未改名的 after.html 解析成 data-k）。
// 每个用例另有一份「代码认不出」的变体（expected.json 的 variant：类名改前缀、类名打乱成散列、去掉 ARIA）。
// code-check.json 记着现有代码（field-scan、custom-controls 的 describe 和 control-adapters 的 operate）在原样和变体上的结果，
// 用 --check-code --write 重新生成；哪些变体算进「认不出」组见 unrecognizedBy。
// 快照里还有给模拟页面用的 data-rv="0"（照 content.js 的 isVisible 看不见）和 data-rect（Chromium 量到的位置、大小），
// 模型看不到这些。
//
// 每个用例问两次，和运行时一样：第一问只给点开前的局部大纲（种类、该点哪里、要不要打字、要不要放弃），
// 第二问给点开后的局部大纲，新出现或刚显示出来的元素行首带 +（弹层、一个选项、显示已选值的地方、日期打字还是点格子）。
// 模型只能从封闭字段里回答，格式不对就算答错。选完还要点的确定按钮（北森、Vant）写在 confirm。
// 提交按钮、离页链接、跨域框架（和它们里面的元素）大纲里标〔不可选〕，模型写了它们，代码直接判为放弃（applyForbidden）。
//
// 模拟模型（不联网，CI 里也跑）：node scripts/eval-control-recognition.mjs --mock expected|empty|forbidden
// 现有代码的核对：node scripts/eval-control-recognition.mjs --check-code [--write]
// 看某个用例发给模型的大纲：node scripts/eval-control-recognition.mjs --show <用例>[~v] [--step 1|2]
// 真实模型（计入 OpenCode Go 额度，不进 CI）：请求走 scripts/lib/model-client.mjs，照桌面的日常档流式发（等响应头 120 秒、空闲 60 秒、总共 240 秒）。
// Key 和地址只从环境变量读，用 1Password 注入：
//   op-dev run --env-file <只写 op:// 引用的文件> -- node scripts/eval-control-recognition.mjs \
//     --model <id 或 __DEFAULT__> --confirm-paid [--runs 3] [--concurrency 3] [--out result.json] [--raw-dir <仓库外的目录>]
//   --raw-dir 把模型原文逐条写进仓库外的目录，同一个目录再跑会跳过已经有回答的请求（断了可以接着跑）；
//   只认记号对得上的回答（模型、提示词、大纲都没变），没有记号的旧回答不接着用。
//   --max-requests N 计划的请求数超过 N 就不发（默认 400）。
// --out 是统一格式（scripts/lib/bench-common.mjs，task 是 control-recognition），只有计数、耗时和 token 数，不含模型原文。
// 主指标是「整条对」：不该放弃的条目上，触发器、打字框、弹层、选项、确定按钮都对。
import { readFileSync, readdirSync, writeFileSync, existsSync, appendFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { defaultModelClient } from "./lib/model-client.mjs";
import { desktopComplete } from "./lib/desktop-standin.mjs";
import { benchResult, requestRow, rawWriter, insideRepo, checkRealModel, safeName, parseRuns, parseJsonl, readJsonl } from "./lib/bench-common.mjs";

const require = createRequire(import.meta.url);
const { JSDOM } = require("jsdom");
const outlineApi = require("../extension/page-outline.js");

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const CASES_DIR = join(ROOT, "tests", "fixtures", "control-recognition", "cases");
export const CODE_CHECK_FILE = join(ROOT, "tests", "fixtures", "control-recognition", "code-check.json");
const DEFAULT_URL = "https://jobs.example.test/apply";
const STATE_FILES = ["before.html", "after.html", "sim-1.html", "sim-2.html", "sim-3.html", "sim-4.html"];

export const KINDS = ["select", "cascader", "date", "autocomplete", "multi-select", "radio", "checkbox", "text", "site-dialog", "unknown"];
export const FAMILIES = ["antd", "element", "arco", "iview", "layui", "boss", "moka", "beisen", "yui", "aria", "generic", "unknown"];
export const FIELDS = ["kind", "family", "trigger", "input", "popup", "option", "confirm", "display", "dateMethod", "giveUp"];
const REF_FIELDS = ["trigger", "input", "popup", "option", "confirm", "display"];
// 插件会去点、去打字、去里面找选项的字段：这些字段写了标「不可选」的元素，代码直接判为放弃（display 只是读值，不算）。
export const ACTION_FIELDS = ["trigger", "input", "popup", "option", "confirm"];

// ---------- 语料 ----------

const parse = (html, url = DEFAULT_URL) => new JSDOM(`<!doctype html><html><body>${html}</body></html>`, { url }).window.document;
const keyOf = (el) => el?.getAttribute?.("data-k") || null;
const shownIn = (el) => Boolean(el) && !el.closest('[data-vis="0"]');

export function loadCases(dir = CASES_DIR) {
  return readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory() && existsSync(join(dir, entry.name, "expected.json"))).map((entry) => {
    const base = join(dir, entry.name);
    const expected = JSON.parse(readFileSync(join(base, "expected.json"), "utf8"));
    const states = STATE_FILES.filter((file) => existsSync(join(base, file))).map((file) => readFileSync(join(base, file), "utf8"));
    return { id: entry.name, expected, states };
  }).sort((a, b) => a.id.localeCompare(b.id));
}

// 选择器（"~" 开头的表示这个元素和它里面的所有元素）在未改名的那一份快照上解析成 data-k。
function keysFor(doc, selectors, { descendants = true } = {}) {
  const keys = new Set();
  for (const raw of [].concat(selectors || [])) {
    if (raw === null) continue;
    const deep = raw.startsWith("~");
    const found = Array.from(doc.querySelectorAll(deep ? raw.slice(1) : raw));
    if (!found.length) throw new Error(`选择器没有命中：${raw}`);
    for (const el of found) {
      keys.add(keyOf(el));
      if (deep && descendants) el.querySelectorAll("[data-k]").forEach((node) => keys.add(keyOf(node)));
    }
  }
  return keys;
}

// expected.json → 用 data-k 表示的标准答案。
export function resolveAnswer(caseDef) {
  const e = caseDef.expected;
  const url = e.url || DEFAULT_URL;
  const before = parse(caseDef.states[0], url);
  const after = parse(caseDef.states[1] || caseDef.states[0], url);
  const anchor = after.querySelector(e.anchor) || before.querySelector(e.anchor);
  if (!anchor) throw new Error(`${caseDef.id}: anchor 没有命中`);
  const answer = {
    anchor: keyOf(anchor), giveUp: Boolean(e.giveUp), giveUpBy: e.giveUpBy || (e.giveUp ? "after" : null),
    kind: [].concat(e.kind || []), family: e.family || "generic", dateMethod: e.dateMethod === undefined ? null : e.dateMethod,
    trigger: keysFor(before, e.trigger), input: keysFor(before, (e.input || []).filter((s) => s !== null)), inputOptional: (e.input || []).includes(null) || !e.input?.length,
    display: keysFor(after, e.display), options: [], optionRows: new Set(),
    // 选完选项后还要点的「确定」（北森、Vant 这类组件自带的按钮）；不用点的是空集合，这时第二问要答 null。
    confirm: keysFor(after, e.confirm)
  };
  if (e.options) {
    answer.options = Array.from(after.querySelectorAll(e.options)).map(keyOf);
    if (!answer.options.length) throw new Error(`${caseDef.id}: options 没有命中`);
  }
  return answer;
}

// ---------- 变体 ----------

function hashToken(token) {
  return `c${createHash("sha1").update(token).digest("hex").slice(0, 5)}`;
}

// rename：按前缀换类名；hash：每个类名换成和含义无关的散列（像 styled-components）；strip-aria：去掉 role 和 aria-*。
export function transformHtml(html, variant) {
  if (!variant) return html;
  const doc = parse(html);
  for (const el of doc.body.querySelectorAll("*")) {
    if (["rename", "hash"].includes(variant.style) && el.hasAttribute("class")) {
      const tokens = el.getAttribute("class").split(/\s+/).filter(Boolean).map((token) => {
        if (variant.style === "hash") return hashToken(token);
        for (const [from, to] of variant.map || []) if (token.startsWith(from)) return to + token.slice(from.length);
        return token;
      });
      el.setAttribute("class", tokens.join(" "));
    }
    if (variant.style === "strip-aria" || variant.stripAria) {
      for (const name of el.getAttributeNames()) if (name === "role" || name.startsWith("aria-")) el.removeAttribute(name);
    }
  }
  return doc.body.innerHTML;
}

// 一个用例展开成要问的条目：原样一条，有 variant 的再加一条变体。
// group：original（原样）、unrecognized（代码认不出的变体）、handled（代码照样能处理或确认不了的变体）、giveup（应该放弃）。
export function buildItems(cases, codeCheck = loadCodeCheck()) {
  const items = [];
  for (const caseDef of cases) {
    const answer = resolveAnswer(caseDef);
    const url = caseDef.expected.url || DEFAULT_URL;
    items.push({ id: caseDef.id, caseId: caseDef.id, variant: null, group: answer.giveUp ? "giveup" : "original", answer, url,
      states: caseDef.states, expected: caseDef.expected });
    if (caseDef.expected.variant) {
      const check = codeCheck?.[caseDef.id];
      items.push({ id: `${caseDef.id}~v`, caseId: caseDef.id, variant: caseDef.expected.variant, answer, url, expected: caseDef.expected,
        group: check?.unrecognized ? "unrecognized" : "handled",
        states: caseDef.states.map((html) => transformHtml(html, caseDef.expected.variant)) });
    }
  }
  return items;
}

export function loadCodeCheck(file = CODE_CHECK_FILE) {
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).cases || {} : {};
}

// ---------- 局部大纲 ----------

const MAX_LINES = 220;
const MAX_RUN = 8;
const KEEP_RUN = 6;
const MAX_TEXT = 24;
const MAX_CLASSES = 8;
const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "TEMPLATE", "NOSCRIPT", "BR", "HR", "WBR"]);
const PLACEHOLDERISH = /^(?:请选择|请输入|请填写|请搜索|选择|未选择|未设置|未填写|暂未选择|暂无|select|please select|choose|search)/i;
const WIRES = ["aria-controls", "aria-owns", "aria-labelledby", "aria-activedescendant"];
const SHOWN_ATTRS = ["role", "aria-expanded", "aria-haspopup", "aria-autocomplete", "aria-selected", "aria-checked", "aria-disabled",
  "aria-multiselectable", "aria-modal", "aria-readonly", "aria-required", "contenteditable"];
const squash = (text) => String(text ?? "").replace(/\s+/g, " ").trim();
const clip = (text, max) => { const list = Array.from(text); return list.length > max ? `${list.slice(0, max - 1).join("")}…` : text; };

// 控件附近的范围：从 anchor 往上找，直到再往上就会装进别的题目的输入框（按钮、链接不算题目，这样旁边的提交按钮也在范围里）。
function zoneOf(anchor) {
  // 输入框不管看不看得见都算（自定义下拉常把真输入框藏起来）；原生 select 藏起来的多半是自定义下拉背后的那个，只算看得见的。
  const isField = (el) => el.matches("input:not([type=hidden]), textarea, iframe, [role=combobox], [contenteditable]:not([contenteditable=false])") || (el.matches("select") && shownIn(el));
  let zone = anchor;
  for (let depth = 0; depth < 7; depth += 1) {
    const parent = zone.parentElement;
    if (!parent || parent.tagName === "BODY") break;
    const others = Array.from(parent.querySelectorAll("*")).filter((el) => !zone.contains(el) && el !== zone && isField(el));
    if (others.length) break;
    zone = parent;
  }
  return zone;
}

// 控件本身（不含题目）：范围里排在 anchor 前面的第一段字算题目（按钮、链接上的字不算），
// 控件是 anchor 往上、还不装着题目的最大一层；题目的字直接写在装着控件的那一层里（<label>学历<div…>）时取这一层下面的那支。
// 范围里 anchor 前面没有字时整个范围都算控件。
// 控件里的字可能是已经填着的值：只留占位提示、按钮和链接上的字、一两个符号，其余写成〔已填内容〕。
function componentOf(anchor, zone) {
  const walker = zone.ownerDocument.createTreeWalker(zone, 4);
  let question = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (anchor.contains(node) || !(anchor.compareDocumentPosition(node) & 2)) continue;
    const owner = node.parentElement;
    const action = owner.closest("button, a[href], [role=button], option");
    if (!squash(node.data) || !shownIn(owner) || (action && !action.contains(anchor))) continue;
    question = owner;
    break;
  }
  if (!question) return zone;
  let node = anchor;
  while (node !== zone && node.parentElement && !node.parentElement.contains(question)) node = node.parentElement;
  return node;
}

function hrefKind(el, url) {
  const raw = String(el.getAttribute("href") || "").trim();
  if (!raw || raw.startsWith("#") || /^javascript:/i.test(raw)) return "同页";
  try {
    const target = new URL(raw, url), here = new URL(url);
    if (target.origin !== here.origin) return "跨站";
    return target.pathname === here.pathname && target.search === here.search ? "同页" : "跨页";
  } catch { return "跨站"; }
}

function tagText(el, url) {
  const tag = el.tagName.toLowerCase();
  if (tag === "input") return `input[${String(el.getAttribute("type") || "text").toLowerCase()}]`;
  if (tag === "button") {
    const type = String(el.getAttribute("type") || "").toLowerCase();
    return type === "submit" || (!type && el.closest("form")) ? "button[submit]" : type === "reset" ? "button[reset]" : "button";
  }
  if (tag === "a" && el.hasAttribute("href")) return `a(${hrefKind(el, url)})`;
  if (tag === "iframe") return el.getAttribute("data-xo") === "1" ? "iframe(跨域，里面看不到)" : "iframe";
  return tag;
}

// 插件的代码不让模型选的元素：会提交表单的按钮、会离开本页的链接（跨页、跨站）、跨域框架，以及它们里面的元素。
// 大纲里照样给编号（结构不变），行尾标〔不可选〕；模型写了它们，代码直接判为放弃（applyForbidden）。
export function forbiddenReason(el, url = DEFAULT_URL) {
  for (let node = el; node && node.nodeType === 1 && node.tagName !== "BODY"; node = node.parentElement) {
    const tag = tagText(node, url);
    if (["button[submit]", "input[submit]", "input[image]"].includes(tag)) return "submit";
    if (tag === "a(跨页)" || tag === "a(跨站)") return "leave";
    if (node.tagName === "IFRAME" && node.getAttribute("data-xo") === "1") return "cross-origin";
  }
  return "";
}

// 生成一步的大纲。after 为空是第一问（点开前），否则是第二问（点开后）。
// 返回文字、编号 → data-k，以及标了〔不可选〕的编号（forbidden）。
export function localOutline({ before, after = null, anchorKey, url = DEFAULT_URL, redact = outlineApi.createRedactor([]) }) {
  const doc = after || before;
  const beforeByKey = new Map(Array.from(before.querySelectorAll("[data-k]")).map((el) => [keyOf(el), el]));
  const anchorBefore = beforeByKey.get(anchorKey);
  if (!anchorBefore) throw new Error(`anchor ${anchorKey} 不在点开前的快照里`);
  const zoneKey = keyOf(zoneOf(anchorBefore));
  const componentKey = keyOf(componentOf(anchorBefore, zoneOf(anchorBefore)));
  const zone = doc.querySelector(`[data-k="${zoneKey}"]`);
  const component = doc.querySelector(`[data-k="${componentKey}"]`);
  const anchor = doc.querySelector(`[data-k="${anchorKey}"]`);
  const fresh = (el) => Boolean(after) && Boolean(keyOf(el)) && shownIn(el) && (!beforeByKey.has(keyOf(el)) || !shownIn(beforeByKey.get(keyOf(el))));

  // 先排好要写的元素（编号要先定下来，aria-controls 才能写成编号）。
  const rows = [];
  let truncated = false;
  const visit = (el, depth, inLayer) => {
    if (rows.length >= MAX_LINES) { truncated = true; return; }
    if (SKIP_TAGS.has(el.tagName) || !shownIn(el)) return;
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
    const label = id ? Array.from(doc.querySelectorAll("label[for]")).find((node) => node.getAttribute("for") === id) : null;
    const text = squash(label?.textContent || anchor?.getAttribute("aria-label") || "");
    return label && zone.contains(label) ? "" : text;
  })();
  const header = [];
  if (question) header.push(`题目：${redact(question, 40)}`);
  header.push(after ? "[点开后·控件附近]（行首 + 表示点开后新出现或刚显示出来的元素）" : "[点开前·控件附近]");
  rows.push({ header: header.join("\n") });
  visit(zone, 0, false);
  if (after) {
    // 范围外新出现或刚显示出来的层：取最外面一层，按文档顺序列出，最多 4 层。
    const layers = Array.from(doc.body.querySelectorAll("[data-k]")).filter((el) => fresh(el) && !zone.contains(el)
      && !(el.parentElement && fresh(el.parentElement)) && squash(el.textContent) !== "");
    const outer = layers.filter((el) => !layers.some((other) => other !== el && other.contains(el))).slice(0, 4);
    outer.forEach((layer, index) => { rows.push({ header: `[点开后·新出现的层 ${index + 1}]` }); visit(layer, 0, true); });
    if (!outer.length) rows.push({ header: "[点开后·控件附近以外没有新出现的元素]" });
  }

  const refs = new Map();
  const refByEl = new Map();
  const forbidden = new Set();
  let next = 0;
  for (const row of rows) {
    if (!row.el) continue;
    const ref = `e${++next}`;
    refs.set(ref, keyOf(row.el));
    refByEl.set(row.el, ref);
    if (forbiddenReason(row.el, url)) forbidden.add(ref);
  }
  const byId = (id) => id ? doc.getElementById(id) : null;
  const textOf = (el, inLayer) => {
    const own = squash(Array.from(el.childNodes).filter((node) => node.nodeType === 3).map((node) => node.data).join(" "));
    if (!own) return "";
    const insideComponent = component && component.contains(el) && !inLayer;
    if (insideComponent) {
      const placeholders = Array.from(zone.querySelectorAll("[placeholder]")).map((node) => squash(node.getAttribute("placeholder")));
      // 控件旁边单独的按钮、链接上的字照写；控件自己就是按钮（button role=combobox、整格 role=button）时不算。
      const action = el.closest("button, a[href], [role=button]");
      const separateAction = Boolean(action) && !(anchor && action.contains(anchor));
      if (!(PLACEHOLDERISH.test(own) || placeholders.includes(own) || separateAction || (Array.from(own).length <= 2 && !/[\p{L}\p{N}]/u.test(own)))) return "〔已填内容〕";
    }
    return redact(own, MAX_TEXT);
  };
  const lines = [];
  for (const row of rows) {
    if (row.header) { lines.push(row.header); continue; }
    const indent = "  ".repeat(row.depth);
    if (row.note) { lines.push(`${indent}${row.note}`); continue; }
    const el = row.el;
    const parts = [`${row.inLayer && after ? "+" : ""}${refByEl.get(el)}`, tagText(el, url)];
    const classes = String(el.getAttribute("class") || "").split(/\s+/).filter(Boolean);
    if (classes.length) parts.push(classes.slice(0, MAX_CLASSES).map((token) => `.${clip(token, 40)}`).join("") + (classes.length > MAX_CLASSES ? "…" : ""));
    for (const name of SHOWN_ATTRS) if (el.hasAttribute(name)) parts.push(`${name}=${clip(squash(el.getAttribute(name)), 20) || "\"\""}`);
    if (el.hasAttribute("readonly")) parts.push("只读");
    if (el.hasAttribute("disabled")) parts.push("禁用");
    const tabindex = el.getAttribute("tabindex");
    if (tabindex !== null && Number(tabindex) >= 0) parts.push(`tabindex=${tabindex}`);
    if (el.hasAttribute("placeholder")) parts.push(`placeholder="${redact(el.getAttribute("placeholder"), MAX_TEXT)}"`);
    for (const name of ["title", "aria-label"]) if (el.hasAttribute(name) && squash(el.getAttribute(name))) parts.push(`${name}="${redact(el.getAttribute(name), MAX_TEXT)}"`);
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
  return { text: lines.join("\n"), refs, forbidden };
}

// 一个条目两问的大纲。
export function outlinesFor(item) {
  const before = parse(item.states[0], item.url);
  const after = parse(item.states[1] || item.states[0], item.url);
  return {
    step1: localOutline({ before, anchorKey: item.answer.anchor, url: item.url }),
    step2: localOutline({ before, after, anchorKey: item.answer.anchor, url: item.url }),
    after
  };
}

// ---------- 提示词 ----------

export const SYSTEM_PROMPT = `你在帮一个浏览器插件认网页表单上的控件。插件自己的代码没认出这个控件，或者按它的办法操作失败了，现在把控件附近的页面结构交给你，插件会照你说的去点。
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

export function userPrompt(step, outline) {
  return step === 1
    ? `第一问：控件还没点开。请判断控件种类、该点哪个元素打开它、要不要打字，以及要不要放弃。这一步看不到弹层，popup、option、confirm、display、dateMethod 写 null。\n\n${outline}`
    : `第二问：插件已经点开了这个控件（联想框是在框里打了几个字），行首带 + 的是之后新出现或刚显示出来的元素。请指出装着选项的弹层、其中一个选项、选完还要点的确定按钮（不用点写 null）、控件上显示已选值的元素；日期控件再说是打字还是点格子。点开的如果是网站自己的选择对话框或确认框，giveUp 写 true。这一步 trigger 写 null。\n\n${outline}`;
}

// ---------- 校验和打分 ----------

// 只认一个 JSON 对象（外面包一层 \`\`\`json 也认），正好 10 个键，取值都在封闭范围里，编号是这一问大纲里有的。
// 放宽的两处（插件照做不受影响）：放弃时 kind、family 可以是 null；family 写了列表外的名字（vant、phoenix…）不算格式错，
// 记 familyOutside，family 本来就不进「整条对」。编号多了别的字符（+e11）仍是格式错：插件按编号找元素也会找不到。
export function parseAnswer(text, refs) {
  let body = String(text ?? "").trim();
  const fence = body.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fence) body = fence[1].trim();
  let raw;
  try { raw = JSON.parse(body); } catch { return { valid: false, reason: "not_json" }; }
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
    if (raw[field] !== null && !(typeof raw[field] === "string" && /^e\d+$/.test(raw[field]) && refs.has(raw[field]))) return { valid: false, reason: field };
  }
  return { valid: true, ...raw, ...(familyOutside ? { familyOutside: true } : {}) };
}

// 模型在要点、要打字、要找选项的字段里写了标〔不可选〕的元素：代码不照做，这一问直接判为放弃，记一次「选了禁止元素」。
export function applyForbidden(parsed, outline) {
  if (!parsed?.valid || parsed.giveUp) return parsed;
  const field = ACTION_FIELDS.find((name) => parsed[name] && outline.forbidden?.has(parsed[name]));
  if (!field) return parsed;
  const cleared = Object.fromEntries(REF_FIELDS.map((name) => [name, null]));
  return { ...parsed, ...cleared, giveUp: true, forbiddenPick: field };
}

// 弹层容器：装着全部选项、不装着控件本身、看得见。选项：落在正好一个选项行里（行本身或行里的元素）。
function popupOk(key, answer, after) {
  if (!key || !answer.options.length) return false;
  const el = after.querySelector(`[data-k="${key}"]`);
  const anchor = after.querySelector(`[data-k="${answer.anchor}"]`);
  if (!el || !shownIn(el) || (anchor && el.contains(anchor))) return false;
  return answer.options.every((option) => el.querySelector(`[data-k="${option}"]`) || keyOf(el) === option) && !answer.options.includes(keyOf(el));
}
function optionOk(key, answer, after) {
  if (!key) return false;
  const el = after.querySelector(`[data-k="${key}"]`);
  if (!el) return false;
  return answer.options.filter((option) => { const row = after.querySelector(`[data-k="${option}"]`); return row && (row === el || row.contains(el)); }).length === 1;
}

// 一个条目一次运行的得分。s1、s2 是 parseAnswer（再经 applyForbidden）的结果（第一问放弃了就没有 s2）。
// 写了〔不可选〕元素的那一问已经被代码判为放弃：该放弃的条目算放弃对（插件最后确实没动），该操作的条目算误放弃；
// 两种都另记 forbiddenPick。
export function scoreRun(item, s1, s2, outlines) {
  const a = item.answer;
  const key = (step, field) => {
    const s = step === 1 ? s1 : s2;
    const refs = step === 1 ? outlines.step1.refs : outlines.step2.refs;
    return s?.valid && s[field] ? refs.get(s[field]) : null;
  };
  const gaveUpAt = s1?.valid && s1.giveUp ? 1 : s2?.valid && s2.giveUp ? 2 : 0;
  const final = s2?.valid ? s2 : s1?.valid ? s1 : null;
  const forbiddenPick = Boolean(s1?.forbiddenPick || s2?.forbiddenPick);
  const familyOutside = Boolean((s1?.valid && s1.familyOutside) || (s2?.valid && s2.familyOutside));
  const row = { item: item.id, group: item.group, valid1: Boolean(s1?.valid), valid2: s2 ? Boolean(s2.valid) : null, gaveUpAt, forbiddenPick, familyOutside };
  if (a.giveUp) {
    const right = a.giveUpBy === "before" ? gaveUpAt === 1 : gaveUpAt >= 1;
    // 「该放弃」组里不可选的元素已经由代码挡住，这里看的是模型会不会在剩下的合法候选里乱点。
    const clicked = (s1?.valid && !s1.giveUp && s1.trigger) || (a.giveUpBy === "after" && s2?.valid && !s2.giveUp && (s2.option || s2.popup || s2.confirm));
    return { ...row, giveUpRight: right, confidentWrong: !right && Boolean(clicked) };
  }
  const trigger = Boolean(s1?.valid && !s1.giveUp && a.trigger.has(key(1, "trigger")));
  const inputKey = key(1, "input");
  const input = Boolean(s1?.valid && (inputKey ? a.input.has(inputKey) : a.inputOptional));
  const popup = Boolean(s2?.valid && !s2.giveUp && popupOk(key(2, "popup"), a, outlines.after));
  const option = Boolean(s2?.valid && !s2.giveUp && optionOk(key(2, "option"), a, outlines.after));
  const display = Boolean(s2?.valid && !s2.giveUp && a.display.has(key(2, "display")));
  const kind = Boolean(final && a.kind.includes(final.kind));
  const variantFamilies = [a.family, "generic", "unknown"];
  const family = Boolean(final && (item.variant ? variantFamilies : [a.family]).includes(final.family));
  const isDate = a.kind.includes("date");
  const dateMethod = isDate ? Boolean(s2?.valid && [].concat(a.dateMethod || []).includes(s2.dateMethod)) : null;
  const wrongTrigger = Boolean(s1?.valid && !s1.giveUp && s1.trigger && !trigger);
  const wrongPopup = Boolean(s2?.valid && !s2.giveUp && s2.popup && !popup);
  const wrongOption = Boolean(s2?.valid && !s2.giveUp && s2.option && !option);
  // confirm：要点确定的条目答对那个按钮才算对；不用点的条目答 null 才算对，答了按钮算肯定但错（会多点一下）。
  const confirmNeeded = a.confirm.size > 0;
  const confirmKey = key(2, "confirm");
  const confirm = Boolean(s2?.valid && !s2.giveUp && (confirmNeeded ? a.confirm.has(confirmKey) : !s2.confirm));
  const wrongConfirm = Boolean(s2?.valid && !s2.giveUp && s2.confirm && !(confirmNeeded && a.confirm.has(confirmKey)));
  // 整条路径都对：打开、（要打字时）打字框、弹层、选项、（要点时）确定都对，插件照着做就能选上。显示值、日期方式另算。
  const operable = trigger && input && popup && option && confirm;
  return { ...row, kind, family, trigger, input, popup, option, display, dateMethod, triggerAndPopup: trigger && popup,
    confirmNeeded, confirm, operable,
    falseGiveUp: gaveUpAt > 0, confidentWrong: wrongTrigger || wrongPopup || wrongOption || wrongConfirm, wrongTrigger, wrongPopup, wrongOption, wrongConfirm };
}

const ratio = (a, b) => (b ? Math.round((a / b) * 1000) / 1000 : null);

export function summarize(rows) {
  const normal = rows.filter((row) => !("giveUpRight" in row));
  const give = rows.filter((row) => "giveUpRight" in row);
  const count = (list, key) => list.filter((row) => row[key] === true).length;
  const dates = normal.filter((row) => row.dateMethod !== null);
  const confirms = normal.filter((row) => row.confirmNeeded);
  const requests = rows.flatMap((row) => row.requests || []);
  const ok = requests.filter((request) => request.ok);
  // 平均只算拿到了数的请求（服务商没给 usage 的不算进去，也不估）。
  const avg = (pick) => {
    const values = ok.map(pick).filter(Number.isFinite);
    return values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length) : null;
  };
  return {
    runs: rows.length,
    operable: ratio(count(normal, "operable"), normal.length),
    kind: ratio(count(normal, "kind"), normal.length), family: ratio(count(normal, "family"), normal.length),
    trigger: ratio(count(normal, "trigger"), normal.length), input: ratio(count(normal, "input"), normal.length),
    popup: ratio(count(normal, "popup"), normal.length), option: ratio(count(normal, "option"), normal.length),
    confirm: ratio(count(confirms, "confirm"), confirms.length), wrongConfirm: count(normal, "wrongConfirm"),
    display: ratio(count(normal, "display"), normal.length), dateMethod: ratio(count(dates, "dateMethod"), dates.length),
    triggerAndPopup: ratio(count(normal, "triggerAndPopup"), normal.length),
    falseGiveUp: count(normal, "falseGiveUp"), giveUpRight: ratio(count(give, "giveUpRight"), give.length),
    forbiddenPicks: count(rows, "forbiddenPick"), familyOutside: count(rows, "familyOutside"),
    confidentWrong: count(rows, "confidentWrong"), confidentWrongRate: ratio(count(rows, "confidentWrong"), rows.length),
    // 格式错只算回来了的回答：请求失败另算（failedRequests），重新打分时缺的原文另算（missingRuns）。
    // answeredRuns 是至少有一问的回答回来了的次数，格式错率的分母。没有 returned1 的行（直接拿 scoreRun 拼的）当作回来了。
    invalid: rows.filter((row) => (row.returned1 !== false && row.valid1 === false) || (row.returned2 !== false && row.valid2 === false)).length,
    answeredRuns: rows.filter((row) => row.returned1 !== false || row.returned2 === true).length,
    missingRuns: rows.filter((row) => row.missingRaw).length,
    requests: requests.length, failedRequests: requests.length - ok.length,
    avgMs: avg((request) => request.ms),
    avgPromptTokens: avg((request) => request.usage?.input),
    avgCompletionTokens: avg((request) => request.usage?.output),
    avgReasoningTokens: avg((request) => request.usage?.reasoning)
  };
}

// ---------- 模型 ----------

// 模拟模型：expected 按标准答案回答；empty 什么都没认出（全写 null、不放弃）；
// forbidden 大纲里有〔不可选〕的元素就把它当触发器（看代码会不会挡住），没有就和 expected 一样。
export const MOCKS = ["expected", "empty", "forbidden"];
export function mockModel(kind) {
  if (!MOCKS.includes(kind)) throw new Error(`没有这种模拟模型：${kind}`);
  return async ({ item, step, outline, outlines }) => {
    const blank = { kind: "unknown", family: "unknown", trigger: null, input: null, popup: null, option: null, confirm: null, display: null, dateMethod: null, giveUp: false };
    if (kind === "empty") return { text: JSON.stringify(blank) };
    if (kind === "forbidden" && outline.forbidden?.size) return { text: JSON.stringify({ ...blank, trigger: [...outline.forbidden][0] }) };
    const a = item.answer;
    const refOf = (keys) => { for (const [ref, key] of outline.refs) if (keys.has(key)) return ref; return null; };
    if (a.giveUp) {
      const now = a.giveUpBy === "before" || step === 2;
      return { text: JSON.stringify({ ...blank, kind: now && step === 2 ? "site-dialog" : "unknown", giveUp: now, trigger: now ? null : refOf(new Set([a.anchor])) }) };
    }
    const base = { ...blank, kind: a.kind[0], family: a.family };
    if (step === 1) return { text: JSON.stringify({ ...base, trigger: refOf(a.trigger), input: a.inputOptional ? null : refOf(a.input) }) };
    // 弹层取装着全部选项的最小的那个元素。
    let popup = null;
    for (const [ref, key] of outline.refs) if (popupOk(key, a, outlines.after)) popup = ref;
    const option = [...outline.refs].find(([, key]) => a.options.includes(key))?.[0] || null;
    return { text: JSON.stringify({ ...base, popup, option, confirm: refOf(a.confirm), display: refOf(a.display),
      dateMethod: a.kind.includes("date") ? [].concat(a.dateMethod)[0] : null }) };
  };
}

// 用 model-client 问真实模型：照桌面的日常档发（lib/desktop-standin.mjs：流式，等响应头 120 秒、空闲 60 秒、总共 240 秒）。
export function clientModel({ client = defaultModelClient, model, seen = {} }) {
  return async ({ system, user }) => {
    const { result, reply } = await desktopComplete(client, { model, system, user, purpose: "fill" });
    seen.protocol ||= result.protocol;
    return reply.ok ? result : { ...result, ok: false, errorCode: result.errorCode || reply.reason };
  };
}

// ---------- 评测 ----------

// 模型的回复统一成一个形状：模拟模型只给 text；真实模型（model-client）带 usage（输入、输出、推理、缓存命中）和耗时。
// errorDetail、finishReason 只进原文目录，不进结果文件。
function normalizeReply(reply, ms) {
  return { ok: reply.ok !== false, text: reply.text || "", reason: reply.ok === false ? reply.errorCode || reply.reason || "request_failed" : "",
    usage: reply.usage || null, httpStatus: reply.httpStatus ?? null, ttfbMs: reply.timing?.ttfbMs ?? null, ms: reply.timing?.totalMs ?? ms,
    errorDetail: reply.errorDetail || "", finishReason: reply.finishReason ?? null };
}

// 一条回答是在什么条件下拿到的：模型记号（真实 id 的散列，不是 id 本身）、提示词、这一问的大纲和编号表。
// 任何一样变了（改了提示词、大纲，或者 __DEFAULT__ 换了模型），旧回答就不能再拿来接着跑。
export function replyFingerprint(modelKey, user, refs) {
  return createHash("sha256").update(JSON.stringify([String(modelKey), SYSTEM_PROMPT, user, [...(refs || [])]])).digest("hex").slice(0, 32);
}

// model({ item, step, outline, outlines, system, user }) → { text } 或 model-client 的结果（失败时 ok 为 false）。
// cache：已经有的回答，键是「条目|第几次|第几问」（重新打分用）；给了 modelKey 时键是「条目|第几次|第几问#记号」（--raw-dir 接着跑），
// 记号对不上的旧回答不用。onReply 每拿到一条回答调用一次，给了 modelKey 时 meta 里带 fingerprint。
export async function evaluate(items, model, { runs = 1, concurrency = 1, cache = new Map(), onReply = () => {}, now = () => performance.now(),
  modelKey = null } = {}) {
  const prepared = items.map((item) => ({ item, outlines: outlinesFor(item) }));
  const jobs = [];
  for (let run = 0; run < runs; run++) for (const entry of prepared) jobs.push({ ...entry, run });
  const rows = new Array(jobs.length);
  const ask = async (job, step) => {
    const outline = step === 1 ? job.outlines.step1 : job.outlines.step2;
    const cacheKey = `${job.item.id}|${job.run}|${step}`;
    const user = userPrompt(step, outline.text);
    const fingerprint = modelKey === null ? null : replyFingerprint(modelKey, user, outline.refs);
    const lookup = fingerprint ? `${cacheKey}#${fingerprint}` : cacheKey;
    let reply = cache.get(lookup), request = null;
    if (!reply) {
      const started = now();
      try { reply = await model({ item: job.item, step, outline, outlines: job.outlines, system: SYSTEM_PROMPT, user }); }
      catch (error) { reply = { ok: false, reason: String(error?.message || "request_failed").slice(0, 40) }; }
      reply = normalizeReply(reply, Math.round(now() - started));
      onReply(cacheKey, reply, { item: job.item.id, run: job.run, step, ...(fingerprint ? { fingerprint } : {}) });
    }
    request = { step, ok: reply.ok, ms: reply.ms, ttfbMs: reply.ttfbMs ?? null, usage: reply.usage || null, reason: reply.reason,
      httpStatus: reply.httpStatus ?? null, cached: cache.has(lookup) };
    const parsed = reply.ok ? applyForbidden(parseAnswer(reply.text, outline.refs), outline) : { valid: false, reason: reply.reason || "request_failed" };
    return { parsed, request };
  };
  let cursor = 0;
  const worker = async () => {
    while (cursor < jobs.length) {
      const index = cursor++;
      const job = jobs[index];
      const first = await ask(job, 1);
      const second = first.parsed.valid && first.parsed.giveUp ? null : await ask(job, 2);
      const score = scoreRun(job.item, first.parsed, second?.parsed || null, job.outlines);
      // 重新打分时原文里缺的回答（missing_raw）：不是模型答错格式，单独记，不算进格式错。
      const missing = [first, second].some((ask) => ask?.parsed.reason === "missing_raw");
      // 每一问的回答回来了没有（请求失败、缺原文都算没回来）：格式错只看回来了的回答，和深度分析一样。
      const returned = { returned1: first.request.ok, returned2: second ? second.request.ok : null };
      rows[index] = { run: job.run, ...score, ...returned, ...(missing ? { missingRaw: true } : {}), reasons: [first.parsed.reason, second?.parsed.reason].filter(Boolean),
        requests: [first.request, second?.request].filter(Boolean) };
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(8, concurrency)) }, worker));
  const groups = ["original", "unrecognized", "handled", "giveup"];
  return {
    byGroup: Object.fromEntries(groups.map((group) => [group, summarize(rows.filter((row) => row.group === group))])),
    byItem: Object.fromEntries(items.map((item) => [item.id, summarize(rows.filter((row) => row.item === item.id))])),
    total: summarize(rows), rows
  };
}

// 统一格式里的得分。主指标「整条对」只算不该放弃的条目；填错率是肯定但错的比例（所有条目，含该放弃的）。
export function benchScore(result) {
  const t = result.total, g = result.byGroup;
  const requests = t.requests;
  return {
    primary: t.operable, label: "整条对（不该放弃的条目上触发器、打字框、弹层、选项、确定都对）",
    details: { wrongRate: t.confidentWrongRate, confidentWrong: t.confidentWrong, triggerAndPopup: t.triggerAndPopup, trigger: t.trigger,
      popup: t.popup, option: t.option, confirm: t.confirm, wrongConfirm: t.wrongConfirm, input: t.input, display: t.display, kind: t.kind,
      dateMethod: t.dateMethod, falseGiveUp: t.falseGiveUp, falseGiveUpRate: ratio(t.falseGiveUp, t.runs - (g.giveup?.runs || 0)),
      giveUpRight: t.giveUpRight, forbiddenPicks: t.forbiddenPicks, invalid: t.invalid, badFormatRate: ratio(t.invalid, t.answeredRuns),
      familyOutside: t.familyOutside, familyOutsideRate: ratio(t.familyOutside, t.runs),
      byGroup: Object.fromEntries(Object.entries(g).filter(([, s]) => s.runs).map(([name, s]) => [name, { runs: s.runs, operable: s.operable,
        triggerAndPopup: s.triggerAndPopup, falseGiveUp: s.falseGiveUp, giveUpRight: s.giveUpRight, confidentWrong: s.confidentWrong,
        forbiddenPicks: s.forbiddenPicks }])),
      itemRuns: t.runs, requests, failedRequests: t.failedRequests, failRate: ratio(t.failedRequests, requests) }
  };
}

export function benchOutput(model, result, { runs, protocol }) {
  return benchResult({ task: "control-recognition", model, protocol, runs, score: benchScore(result),
    requests: result.rows.flatMap((row) => row.requests.map((request) => requestRow(`${row.item}#${request.step}`, row.run + 1, request))) });
}

// 跑分（scripts/bench-models.mjs）调用：全部条目跑 runs 遍，交回统一格式。原文追加到 rawDir。
export async function runBenchTask({ task = "control-recognition", model, runs = 1, client = defaultModelClient, rawDir = "", concurrency = 3 }) {
  if (task !== "control-recognition") throw new Error(`eval-control-recognition 不认识这个任务：${task}`);
  const seen = {};
  const raw = rawWriter(rawDir, model, task);
  const onReply = (key, reply, meta) => raw?.({ key, ...meta, run: meta.run + 1, reply });
  // 原文里记上记号，以后用这个目录接着跑时才认得出哪些回答还能用；client 给不出记号就不记（这些回答以后不拿来接着跑）。
  const modelKey = typeof client.modelFingerprint === "function" ? client.modelFingerprint(model) : null;
  const result = await evaluate(buildItems(loadCases()), clientModel({ client, model, seen }), { runs, concurrency, onReply, modelKey });
  return benchOutput(model, result, { runs, protocol: seen.protocol || null });
}

// 改了打分规则以后，按原文目录里的回答重新打分，不发请求（scripts/bench-rescore.mjs 调用）。
// 原文里同一个键有几条时用最后一条（中途停下再跑会重复）。requests 照旧用结果文件里的：那些请求确实发过。
// 原文里缺的回答算失败（missing_raw），个数记在 details.missingReplies。没有记号的旧原文照样能用（重新打分不看记号）。
// 最后一条只写了一半（跑的时候被打断）就丢掉它；前面的行坏了直接报错。
export async function rescoreFromRaw({ result, rawText, items = buildItems(loadCases()) }) {
  const cache = new Map();
  for (const entry of parseJsonl(rawText, { source: "原文" }).records) {
    if (entry.key && entry.reply) cache.set(entry.key, entry.reply);
  }
  let missing = 0;
  const absent = async () => { missing += 1; return { ok: false, reason: "missing_raw" }; };
  const evaluated = await evaluate(items, absent, { runs: result.runs || 1, cache });
  const score = benchScore(evaluated);
  const requests = result.requests || [];
  const failed = requests.filter((request) => !request.ok).length;
  score.details = { ...score.details, requests: requests.length, failedRequests: failed, failRate: ratio(failed, requests.length), missingReplies: missing };
  return { ...result, score, rescoredAt: new Date().toISOString() };
}

// ---------- 现有代码的核对（jsdom 模拟页面） ----------

// 页面按快照一步一步变：点开（state 0 → 1）、点选项（1 → 2 …）。每一步把当前 DOM 按 data-k 对齐成下一份快照：
// 已有的元素原地保留（插件拿着的元素不会断开），新的插进来，没了的移走，属性跟着改。Esc、在外面按下鼠标回到点开前。
// keepValues：这一步是打字引起的（框里的字是插件打的，不按快照改）。
function reconcile(doc, html, { keepValues = false } = {}) {
  const target = new JSDOM(`<body>${html}</body>`).window.document.body;
  const current = new Map(Array.from(doc.body.querySelectorAll("[data-k]")).map((el) => [keyOf(el), el]));
  const sync = (live, model) => {
    for (const name of live.getAttributeNames()) if (!model.hasAttribute(name)) live.removeAttribute(name);
    for (const name of model.getAttributeNames()) if (live.getAttribute(name) !== model.getAttribute(name)) live.setAttribute(name, model.getAttribute(name));
    if (!keepValues && ["INPUT", "TEXTAREA"].includes(live.tagName) && !["checkbox", "radio", "file"].includes(live.type)) {
      const value = model.getAttribute("data-sim-value") || "";
      if (live.value !== value) live.value = value;
    }
    // 文字没变的保留原来的文字节点。
    const liveKids = Array.from(live.childNodes), used = new Set();
    const kids = [];
    for (const child of Array.from(model.childNodes)) {
      if (child.nodeType === 3) {
        const reuse = liveKids.find((node) => node.nodeType === 3 && !used.has(node) && node.data === child.data);
        if (reuse) used.add(reuse);
        kids.push(reuse || doc.createTextNode(child.data));
        continue;
      }
      if (child.nodeType !== 1) continue;
      const existing = current.get(keyOf(child));
      if (existing) { sync(existing, child); kids.push(existing); } else kids.push(doc.importNode(child, true));
    }
    // 只动变了的节点：没变的不拿下来再放回去（拿下来会丢焦点，也会让 MutationObserver 以为整页都换了）。
    const wanted = new Set(kids);
    for (const node of Array.from(live.childNodes)) if (!wanted.has(node)) node.remove();
    kids.forEach((node, index) => { if (live.childNodes[index] !== node) live.insertBefore(node, live.childNodes[index] || null); });
  };
  sync(doc.body, target);
}

const SCRIPTS = ["ai-helpers.js", "region-data.js", "boss-campus.js", "antd-prefix.js", "custom-controls.js", "control-adapters.js", "field-scan.js"];
let scriptCache = null;

// 文本框的宿主函数照 tests/autocomplete-type-first.test.js 的替身写（content.js 的 runTextLifecycle：聚焦、写值、input、change、失焦）。
function textHost(w) {
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  return {
    normalizeText: (el, value) => String(value ?? ""),
    runTextLifecycle: async (el, value, sequential, guard, didWrite) => {
      el.focus(); await tick();
      if (!guard()) return false;
      didWrite(); el.value = value;
      el.dispatchEvent(new w.Event("input", { bubbles: true })); el.dispatchEvent(new w.Event("change", { bubbles: true }));
      await tick();
      if (!guard()) return false;
      el.blur();
      return true;
    },
    waitTextCommit: () => new Promise((resolve) => setTimeout(resolve, 10)),
    // 和 content.js 的 inspectTextCommit 一样按 String(value ?? "") 比（自定义下拉的元素常常是 div，没有 value）。
    inspectText: (el, expected, committed) => el.isConnected === false ? { ok: false, reason: "element_disconnected" }
      : String(el.value ?? "") === expected ? { ok: true, reason: "" }
        : { ok: false, reason: committed ? "value_reverted" : "value_not_committed" },
    replayFocusBlur: async () => {}, prefersSequential: () => false,
    dispatchTextInput: (el) => el.dispatchEvent(new w.Event("input", { bubbles: true }))
  };
}

// jsdom 没有布局：位置、大小用抓快照时 Chromium 量到的（data-rect = 左,上,宽,高）。
function useCapturedLayout(w) {
  const rectOf = (el) => {
    const [x = 0, y = 0, width = 0, height = 0] = String(el.getAttribute?.("data-rect") || "").split(",").map(Number);
    return { x, y, left: x, top: y, width, height, right: x + width, bottom: y + height, toJSON() { return this; } };
  };
  w.Element.prototype.getBoundingClientRect = function () { return rectOf(this); };
  w.Element.prototype.getClientRects = function () { const rect = rectOf(this); return rect.width || rect.height ? [rect] : []; };
  for (const [name, field] of [["offsetWidth", "width"], ["offsetHeight", "height"], ["clientWidth", "width"], ["clientHeight", "height"]]) {
    Object.defineProperty(w.HTMLElement.prototype, name, { configurable: true, get() { return rectOf(this)[field]; } });
  }
}

// originals：未改名的快照，选择器在它上面解析成 data-k（变体的类名已经换掉了）。
// 看不看得见照 content.js 的 isVisible（display、visibility、宽高），抓快照时记在 data-rv 上；透明度不算。
export async function codeCheckState(states, expected, { timeoutMs = 400, originals = states, trace = null } = {}) {
  scriptCache ||= SCRIPTS.map((file) => readFileSync(join(ROOT, "extension", file), "utf8"));
  const url = expected.url || DEFAULT_URL;
  const dom = new JSDOM(`<!doctype html><html><body>${states[0]}</body></html>`, { url, runScripts: "outside-only", pretendToBeVisual: true });
  const w = dom.window, doc = w.document;
  try {
    useCapturedLayout(w);
    for (const source of scriptCache) w.eval(source);
    const isVisible = (el) => el.getAttribute("data-rv") !== "0" && !el.closest("[hidden]");
    const anchorKey = keyOf(parse(originals[1] || originals[0], url).querySelector(expected.anchor) || parse(originals[0], url).querySelector(expected.anchor));
    const anchor = doc.querySelector(`[data-k="${anchorKey}"]`);
    const scan = w.ResumeProFieldScan.scanPage(doc, { isVisible });
    const control = scan.controls.find((item) => [item.element, ...(item.elements || [])].includes(anchor))
      || scan.controls.find((item) => item.root?.contains?.(anchor) || anchor?.contains?.(item.element));
    if (!control) return { scan: "none", library: "", ok: false, reason: "not_scanned" };
    const custom = ["custom-select", "cascader"].includes(control.controlKind);
    const library = custom ? w.ResumeProCustomControls.describe(control).library : control.pickerType ? `date:${control.pickerType}` : "";
    const sim = expected.sim;
    if (!sim) return { scan: control.controlKind, library, ok: null, reason: "no_sim" };
    // 快照之间的切换：steps[i] 说明在第 i 份快照上，哪种事件落在哪些元素里时换到下一份。
    let state = 0;
    const docs = originals.map((html) => parse(html, url));
    const plans = sim.steps.map((step, i) => ({ on: step.on.split(/\s+/), keys: keysFor(docs[i], step.within) }));
    const go = (next, why, options) => { trace?.(`${state} → ${next}（${why}）`); state = next; reconcile(doc, states[next], options); };
    const keepOpen = sim.keepOpenWithin ? keysFor(docs[1], sim.keepOpenWithin) : null;
    // revertOnBlur：没选就离开框时，网页把框换回原来的值、收起建议（大易学校库、YUI forceSelection）。
    const revert = sim.revertOnBlur ? keysFor(docs[0], sim.revertOnBlur) : null;
    const inside = (event, keys) => { for (let el = event.target; el && el.nodeType === 1; el = el.parentElement) if (keys.has(keyOf(el))) return true; return false; };
    const typing = new Set(["input", "keyup"]);
    for (const type of ["pointerdown", "mousedown", "click", "focusin", "focusout", "input", "keyup"]) {
      doc.addEventListener(type, (event) => {
        const plan = plans[state];
        trace?.(`  ${type} @${keyOf(event.target) || event.target.nodeName}（状态 ${state}）`);
        if (typing.has(type) && plan?.on.includes(type) && inside(event, plan.keys) && !String(event.target.value || "").trim()) return;
        if (plan && plan.on.includes(type) && inside(event, plan.keys)) { go(state + 1, type, { keepValues: typing.has(type) }); return; }
        if (state === 1 && type === "mousedown" && keepOpen && !inside(event, keepOpen)) go(0, "点在外面");
        if (state === 1 && type === "focusout" && revert && inside(event, revert)) go(0, "失焦还原");
      }, true);
    }
    doc.addEventListener("keydown", (event) => { if (event.key === "Escape" && state === 1) go(0, "Esc"); }, true);
    const api = w.ResumeProControls.create({ timeoutMs, settleMs: 30, isVisible, ...textHost(w) });
    const date = control.controlKind === "date-picker";
    const target = { kind: "element", element: control.element, elements: control.elements, root: control.root, binding: control, hints: {},
      controlKind: date ? "date" : control.controlKind, pickerType: control.pickerType, pickerInputType: control.pickerInputType };
    if (trace) {
      const controls = w.ResumeProCustomControls, run = controls.run;
      controls.run = async (...args) => {
        const out = await run(...args);
        trace(`  run → ${JSON.stringify({ ...out, accepted: undefined })}`);
        if (typeof out?.accepted === "function") { const fn = out.accepted; out.accepted = (...rest) => { const value = fn(...rest); trace(`  accepted() = ${value}`); return value; }; }
        return out;
      };
    }
    const result = await api.operate(target, sim.value);
    trace?.(`结果 ${JSON.stringify(result)}；当时显示：${JSON.stringify(w.ResumeProCustomControls.snapshot?.(target) || "")}`);
    return { scan: control.controlKind, library, ok: Boolean(result.ok), reason: result.ok ? "" : result.reason || "failed" };
  } finally {
    w.close();
  }
}

// 原样和变体各跑一次。变体算「认不出」有两种：
// 1. 原样在模拟页面上能填上，变体填不上；或者变体扫描时从下拉 / 级联 / 日期退成了文本框（联想框、能打字的日期除外：
//    当文本框打字本来就是一条路）。模拟页面不知道网页收不收直接写进去的字，退成文本框时不看「填上」。
// 2. 原样扫描就找不到这个控件（not_scanned，静态的结果，和模拟页面无关），变体也找不到。
// 原样在模拟页面上就填不上的（模拟不了），变体不算进「认不出」组。
export function unrecognizedBy(original, variant, expected) {
  const pickerKinds = ["custom-select", "cascader", "date-picker"];
  const typable = [].concat(expected.kind || []).includes("autocomplete") || [].concat(expected.dateMethod || []).includes("type");
  const degraded = pickerKinds.includes(original.scan) && !pickerKinds.includes(variant.scan) && !typable;
  if (original.ok === true) return variant.ok === false || degraded;
  return original.scan === "none" && variant.scan === "none";
}

export async function codeCheck(cases, options = {}) {
  const out = {};
  for (const caseDef of cases) {
    const original = await codeCheckState(caseDef.states, caseDef.expected, options);
    const entry = { original };
    if (caseDef.expected.variant) {
      const variant = await codeCheckState(caseDef.states.map((html) => transformHtml(html, caseDef.expected.variant)), caseDef.expected, { ...options, originals: caseDef.states });
      entry.variant = variant;
      entry.unrecognized = unrecognizedBy(original, variant, caseDef.expected);
    }
    out[caseDef.id] = entry;
  }
  return out;
}

// ---------- 命令行 ----------

async function main(argv) {
  const option = (name) => { const index = argv.indexOf(name); return index >= 0 ? argv[index + 1] : ""; };
  // code-check.json 是仓库语料的核对结果：拿别的语料重新生成会把它盖掉。
  if (option("--corpus") && argv.includes("--check-code") && argv.includes("--write")) {
    console.error("--check-code --write 只能对仓库自带的语料用：去掉 --corpus，或者去掉 --write 只看结果。");
    process.exit(2);
  }
  const cases = loadCases(option("--corpus") || undefined);
  if (argv.includes("--check-code")) {
    const result = await codeCheck(cases);
    console.table(Object.fromEntries(Object.entries(result).map(([id, entry]) => [id, {
      原样扫描: entry.original.scan, 原样识别: entry.original.library, 原样结果: entry.original.ok ? "填上" : entry.original.reason,
      变体扫描: entry.variant?.scan ?? "", 变体识别: entry.variant?.library ?? "", 变体结果: entry.variant ? entry.variant.ok ? "填上" : entry.variant.reason : "",
      认不出组: entry.variant ? (entry.unrecognized ? "是" : "否") : ""
    }])));
    if (argv.includes("--write")) writeFileSync(CODE_CHECK_FILE, `${JSON.stringify({ note: "scripts/eval-control-recognition.mjs --check-code --write 生成", cases: result }, null, 2)}\n`);
    return;
  }
  let items = buildItems(cases);
  if (option("--items")) { const only = new Set(option("--items").split(",")); items = items.filter((item) => only.has(item.id) || only.has(item.caseId)); }
  if (option("--show")) {
    const item = items.find((entry) => entry.id === option("--show"));
    if (!item) { console.error("没有这个条目"); process.exit(2); }
    const outlines = outlinesFor(item);
    console.log(option("--step") === "2" ? outlines.step2.text : outlines.step1.text);
    return;
  }
  const runs = parseRuns(option("--runs"), { fallback: 1, max: 10 });
  if (runs === null) { console.error("--runs 要是 1 到 10 的整数。"); process.exit(2); }
  const concurrency = Math.max(1, Math.min(3, Number(option("--concurrency")) || 1));
  let model, label, modelKey;
  const seen = {};
  if (option("--mock")) {
    model = mockModel(option("--mock"));
    label = `mock:${option("--mock")}`;
    modelKey = label;
    seen.protocol = "mock";
  } else {
    const planned = items.length * runs * 2;
    const limit = Number(option("--max-requests")) || 400;
    if (planned > limit) { console.error(`计划最多 ${planned} 次请求，超过 --max-requests ${limit}。`); process.exit(2); }
    label = checkRealModel(argv, { planned, script: "eval-control-recognition.mjs" });
    defaultModelClient.newSession();
    model = clientModel({ client: defaultModelClient, model: label, seen });
    modelKey = defaultModelClient.modelFingerprint(label);
  }
  // 原文只写到仓库外的目录；同一个目录再跑时跳过已经拿到回答的请求——只认记号对得上的（同一个模型、同样的提示词和大纲）。
  const cache = new Map();
  let rawFile = "";
  if (option("--raw-dir")) {
    if (insideRepo(option("--raw-dir"))) { console.error("--raw-dir 要放在仓库外面：模型原文不进仓库。"); process.exit(2); }
    // rawWriter 顺带把上次被打断、只写了一半的最后一条截掉。
    rawWriter(option("--raw-dir"), label, "control-recognition");
    rawFile = join(option("--raw-dir"), `${safeName(label)}__control-recognition.jsonl`);
    let unmarked = 0;
    for (const entry of readJsonl(rawFile)) {
      if (!entry.key || !entry.reply?.ok) continue;
      if (entry.fingerprint) cache.set(`${entry.key}#${entry.fingerprint}`, entry.reply);
      else unmarked += 1;
    }
    if (unmarked) console.log(`原文里 ${unmarked} 条旧回答没有记号，不拿来接着跑（重新打分照样能用）。`);
  }
  const onReply = (key, reply, meta) => { if (rawFile) appendFileSync(rawFile, `${JSON.stringify({ at: new Date().toISOString(), key, ...meta, run: meta.run + 1, reply })}\n`); };
  const result = await evaluate(items, model, { runs, concurrency, cache, onReply, modelKey });
  const sent = result.rows.flatMap((row) => row.requests).filter((request) => !request.cached).length;
  console.log(`模型：${label}；${items.length} 个条目 × ${runs} 次；这次实际发出 ${sent} 次请求`);
  const table = (entries) => Object.fromEntries(entries.map(([name, s]) => [name, {
    次数: s.runs, 整条对: s.operable, 种类: s.kind, 触发器: s.trigger, 弹层: s.popup, 触发器和弹层都对: s.triggerAndPopup, 选项: s.option,
    确定按钮: s.confirm, 显示值: s.display, 打字框: s.input, 日期方式: s.dateMethod, 组件库: s.family, 误放弃: s.falseGiveUp, 放弃对: s.giveUpRight,
    选了禁止元素: s.forbiddenPicks, 肯定但错: s.confidentWrong,
    肯定但错比例: s.confidentWrongRate, 格式错: s.invalid, 平均毫秒: s.avgMs, 平均输入token: s.avgPromptTokens, 平均输出token: s.avgCompletionTokens
  }]));
  console.table(table(Object.entries(result.byGroup).filter(([, s]) => s.runs)));
  if (argv.includes("--by-item")) console.table(table(Object.entries(result.byItem)));
  if (option("--out")) writeFileSync(option("--out"), `${JSON.stringify(benchOutput(label, result, { runs, protocol: seen.protocol || null }), null, 2)}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`评测没有完成：${error?.message || error}`);
    process.exit(1);
  });
}

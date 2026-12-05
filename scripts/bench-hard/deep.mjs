// 难版深度分析语料：把几张填表页渲染成带噪声的网页（页头导航和搜索、Cookie 横幅、侧栏筛选、页脚订阅、提示气泡、
// 隐藏的模板和蜜罐、每段的「删除」和每栏的「＋ 添加一段」、提交 / 保存 / 下一步），写成 tests/fixtures/deep-hard/<页面>/page.html；
// 每道题在网页元素上带题号（data-bq），标准答案按题号记在 questions.json（deepQuestions）。
// 跑分时用待测提交里的 page-outline.js 现生成大纲，再按 data-bq 把大纲编号对回题目（scripts/eval-deep-hard.mjs）。
// 页面大小从普通（一份）到上限（40K × 3 份），其中一张超过上限、后面的被截掉；北森测评一类的长量表、城市勾选网格把页面撑大。
import { createRequire } from "node:module";
import { RESUME } from "./resume.mjs";
import { rngFrom, shuffle } from "./rng.mjs";
import { CITIES } from "./options.mjs";
import { CANARY } from "../lib/bench-canary.mjs";

const require = createRequire(import.meta.url);
const { JSDOM } = require("jsdom");
const fieldScan = require("../../extension/field-scan.js");
const outlineApi = require("../../extension/page-outline.js");
const helpers = require("../../extension/ai-helpers.js");
const profileApi = require("../../extension/profile-fields.js");

// from：拿哪张填表页渲染；likert：加几道测评题（五级单选）；cities：加几组城市勾选；viewMode：自我评价一栏是查看状态，要先点「编辑」。
export const DEEP_SPECS = [
  { name: "beisen-full-noisy", from: "beisen-full", lib: "beisen", title: "北森网申页 + 噪声（一份）" },
  { name: "dayi-soe-noisy", from: "dayi-soe", lib: "dayi", title: "大易国企网申页 + 噪声（一份）" },
  { name: "workday-en-noisy", from: "workday-en", lib: "workday", title: "Workday 风格英文页 + 噪声（一份）", viewMode: true },
  { name: "jiandaoyun-survey-noisy", from: "jiandaoyun-survey", lib: "jiandaoyun", title: "简道云问卷 + 噪声（一份）", viewMode: true },
  { name: "element-institute-assess", from: "element-institute", lib: "element", title: "研究所网申 + 450 道测评题（两份）", likert: 450 },
  { name: "moka-campus-cities", from: "moka-campus", lib: "moka", title: "Moka 校招 + 500 道测评题 + 城市勾选（两份）", likert: 500, cities: 2 },
  { name: "antd-mega-assess", from: "antd-mega", lib: "antd", title: "Ant Design 超长申请表 + 1300 道测评题 + 城市勾选（三份，接近上限）", likert: 1300, cities: 4 },
  { name: "beisen-overflow", from: "beisen-full", lib: "beisen", title: "北森网申 + 1900 道测评题 + 城市勾选（超过上限，截断）", likert: 1900, cities: 4 }
];

// 和 content.js 的 deepResumeValues 一样：整项值，长值再按标点切成 4 字以上的几段（大纲按它们脱敏）。
export function deepResumeValues() {
  // 和 content.js 深度分析一样：模板 + 我的信息，不含本网站存过的回答。
  const fields = profileApi.mergeResumeFields(helpers.semanticizeParsedFields(RESUME.template), profileApi.profileToResumeFields(RESUME.profile));
  const values = [];
  for (const field of fields) {
    const value = String(field?.value ?? "").trim();
    if (!value) continue;
    values.push(value);
    if (value.length > 12) for (const piece of value.split(/[\n\r，。；;,、/|]+/)) if (piece.trim().length >= 4) values.push(piece.trim());
  }
  return values;
}

const esc = (text) => String(text ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// 测评题：场景 × 行为拼出的虚构陈述，每题都不一样（大纲里结构不同，不会被折叠）。
const SCENES = ["和新同事第一次合作", "项目临近截止", "需求临时变更", "线上出现故障", "开会讨论方案", "遇到不熟悉的技术", "被别人质疑做法", "手上同时有几件事",
  "带新人入门", "跨部门协调资源", "收到负面反馈", "独自负责一个模块", "团队意见分歧很大", "计划被打乱", "完成一个阶段目标", "需要向领导汇报",
  "客户提出不合理要求", "加班赶进度", "参加培训学习", "复盘一次失败", "接手别人的代码", "遇到重复枯燥的工作", "需要快速做决定", "资源明显不够",
  "同事请求帮忙", "制定下个季度计划", "数据和直觉矛盾", "在公开场合发言", "面对很高的期望", "工作环境频繁变化"];
const BEHAVIORS = ["我会先把事情列成清单再动手", "我倾向于主动站出来组织大家", "我会先听完所有人的意见", "我通常保持冷静、按步骤处理", "我会第一时间寻求帮助",
  "我更愿意自己先研究清楚", "我会坦率说出自己的不同看法", "我会优先保证质量而不是速度", "我会尽量照顾每个人的感受", "我会用数据说服别人",
  "我容易感到焦虑", "我会重新评估优先级", "我享受这种挑战", "我希望有明确的规则可循", "我会主动复盘找原因", "我更看重结果而不是过程",
  "我会把功劳分给团队", "我会坚持原来的计划", "我愿意承担额外的责任", "我会先休息调整再处理", "我会设定明确的时间节点", "我会尝试新的做法",
  "我会避免正面冲突", "我会记录下来以后参考", "我会推动大家尽快达成一致", "我会怀疑自己的判断", "我会主动沟通进展", "我会把大任务拆小"];
const CONTEXTS = ["", "在工作中，", "在学校里，"];
export function likertStatements(count, seed) {
  const all = [];
  for (const context of CONTEXTS) for (const scene of SCENES) for (const behavior of BEHAVIORS) all.push(`${context}${scene}时，${behavior}`);
  if (count > all.length) throw new Error(`测评题最多 ${all.length} 道`);
  return shuffle(all, rngFrom(`${seed}:likert`)).slice(0, count);
}
const LIKERT = ["非常不符合", "不太符合", "一般", "比较符合", "非常符合"];

// ---------------- 控件 ----------------
// 组件库的下拉、级联、日期：外层 class 说明组件，输入框只读。原生库（大易、layui、YUI、Workday）用原生控件。
const WRAP = {
  beisen: { select: "phoenix-select", cascader: "phoenix-cascader", date: "phoenix-date-picker", input: "phoenix-input" },
  moka: { select: "mk-select", cascader: "mk-cascader", date: "mk-date-picker", input: "mk-input" },
  antd: { select: "ant-select", cascader: "ant-cascader ant-select", date: "ant-picker", input: "ant-input" },
  element: { select: "el-select", cascader: "el-cascader", date: "el-date-editor", input: "el-input__inner" },
  iview: { select: "ivu-select", cascader: "ivu-cascader", date: "ivu-date-picker", input: "ivu-input" },
  // 简道云的日期框：表单项 .fx-form-datetime 里一个 .x-datetime（类名不带 date-picker，产品按这个组合认）。
  jiandaoyun: { select: "fx-select", cascader: "fx-cascader", date: "x-datetime", dateOuter: "fx-form-datetime", input: "fx-input" },
  boss: { select: "boss-select", cascader: "boss-cascader", date: "boss-date-picker", input: "boss-input" },
  dayi: null, layui: null, yui: null, workday: null, greenhouse: null
};

let uid = 0;
function controlHtml(q, lib) {
  const id = `f${++uid}`;
  const bq = `data-bq="${esc(q.id)}"`;
  const wrap = WRAP[lib];
  const ph = (fallback) => ` placeholder="${esc(q.placeholder || fallback)}"`;
  const aria = q.ariaLabel ? ` aria-label="${esc(q.ariaLabel)}"` : "";
  // 题目写在控件前面的 label 里，不用 for 指向（组件库表单项的写法）：jsdom 按 for 找控件要扫整页，上千个控件时太慢。
  const label = q.label ? `<label class="form-item-label">${esc(q.label)}</label>` : "";
  switch (q.kind) {
    case "textarea":
      return `${label}<textarea id="${id}" ${bq}${ph("请输入")}${aria}></textarea>`;
    case "select":
      return `${label}<select id="${id}" ${bq}${aria}>${(q.options || []).map((option) => `<option>${esc(option)}</option>`).join("")}</select>`;
    case "radio":
      return `<div class="radio-field"><span class="field-label">${esc(q.label)}</span><div role="radiogroup" aria-label="${esc(q.label)}" ${bq}>${(q.options || [])
        .map((option, i) => `<label><input type="radio" name="${id}" value="${i}" ${bq}> ${esc(option)}</label>`).join("")}</div></div>`;
    case "custom-select":
    case "cascader": {
      const kind = q.kind === "cascader" ? "cascader" : "select";
      if (!wrap) return `${label}<input type="text" id="${id}" ${bq}${ph("请选择")}${aria}>`;
      const multi = q.multiple ? ` ${kind === "select" ? `${wrap.select.split(" ")[0]}-multiple` : ""}` : "";
      return `${label}<div class="${wrap[kind]}${multi}"><div class="${wrap[kind].split(" ")[0]}-selector"><input type="text" id="${id}" ${bq} readonly class="${wrap.input}"${ph("请选择")}${aria}></div></div>`;
    }
    case "date":
      if (!wrap) return `${label}<input type="${q.picker === "date" ? "date" : "month"}" id="${id}" ${bq}${aria}>`;
    {
      const box = `<div class="${wrap.date}"><input type="text" id="${id}" ${bq} readonly class="${wrap.input}"${ph(q.picker === "date" ? "请选择日期" : "请选择月份")}${aria}></div>`;
      return `${label}${wrap.dateOuter ? `<div class="${wrap.dateOuter}">${box}</div>` : box}`;
    }
    default:
      return `${label}<input type="text" id="${id}" ${bq}${wrap ? ` class="${wrap.input}"` : ""}${ph(q.dateText ? "请输入" : "请输入")}${aria}>`;
  }
}

// 一栏的题目按段分开：同一栏里题目重复出现就是下一段。表格（recordIndex）画成表。
function sectionsOf(fields) {
  const sections = [];
  for (const q of fields) {
    let section = sections.at(-1);
    if (!section || section.title !== q.section) {
      section = { title: q.section, blocks: [], rows: [] };
      sections.push(section);
    }
    if (q.recordIndex) {
      (section.rows[q.recordIndex - 1] ||= []).push(q);
      continue;
    }
    let block = section.blocks.at(-1);
    if (!block || block.some((item) => item.label === q.label)) {
      block = [];
      section.blocks.push(block);
    }
    block.push(q);
  }
  return sections;
}

function sectionHtml(section, lib, { viewMode = false } = {}) {
  const repeated = section.blocks.length > 1;
  const head = `<div class="section-head"><h3 class="section-title">${esc(section.title)}</h3>${viewMode ? `<span class="edit-link" role="button" tabindex="0" style="cursor:pointer">编辑</span>` : ""}</div>`;
  if (viewMode) {
    // 查看状态：只显示已填内容（空着），输入框要点「编辑」后才出现（这里藏起来）。
    return `<section class="form-section view">${head}<p class="view-text">（未填写）</p><div class="edit-body" hidden>${section.blocks.flat()
      .map((q) => `<div class="form-item">${controlHtml(q, lib)}</div>`).join("")}</div></section>`;
  }
  let body = "";
  if (section.rows.length) {
    const columns = section.rows[0].map((q) => q.label);
    body += `<table class="record-table"><thead><tr>${columns.map((c) => `<th>${esc(c)}</th>`).join("")}<th>操作</th></tr></thead><tbody>${section.rows
      .map((row) => `<tr>${row.map((q) => `<td>${controlHtml({ ...q, label: "" }, lib)}</td>`).join("")}<td><button type="button" class="row-delete">删除</button></td></tr>`).join("")}</tbody></table>`
      + `<button type="button" class="add-row">＋ 添加成员</button>`;
  }
  body += section.blocks.map((block, index) => `<div class="form-block">${repeated ? `<div class="block-head"><span class="block-title">${esc(section.title.replace(/（.*）$/, ""))} ${index + 1}</span><button type="button" class="block-delete">删除</button></div>` : ""}${block
    .map((q) => `<div class="form-item">${controlHtml(q, lib)}${q.tags?.includes("hidden") && /如|若/.test(q.label) ? "" : ""}${q.tooltip ? `<span class="tooltip">${esc(q.tooltip)}</span>` : ""}</div>`).join("")}</div>`).join("");
  if (repeated) body += `<button type="button" class="add-block">＋ 添加一段</button>`;
  return `<section class="form-section">${head}${body}</section>`;
}

// 测评题按 LIKERT_BLOCK 道一节（「第 k 部分」），和真实测评页一样分节；一节一个区块，大纲按区块拆份。
export const LIKERT_BLOCK = 100;
function likertHtml(statements) {
  const blocks = Math.ceil(statements.length / LIKERT_BLOCK);
  let html = "";
  for (let b = 0; b < blocks; b++) {
    const items = statements.slice(b * LIKERT_BLOCK, (b + 1) * LIKERT_BLOCK);
    html += `<section class="form-section assessment"><div class="section-head"><h3 class="section-title">职业性格测评 第 ${b + 1} 部分（共 ${blocks} 部分，请根据真实情况作答）</h3></div>${items
      .map((text, j) => {
        const n = b * LIKERT_BLOCK + j + 1;
        return `<div class="form-item likert"><span class="field-label">${n}. ${esc(text)}</span><div role="radiogroup" aria-label="${esc(text)}" data-bq="L${n}">${LIKERT
          .map((option, k) => `<label><input type="radio" name="likert${n}" value="${k}" data-bq="L${n}"> ${option}</label>`).join("")}</div></div>`;
      }).join("")}</section>`;
  }
  return html;
}

function citiesHtml(groups) {
  const names = ["第一志愿城市", "第二志愿城市", "可接受调配的城市", "不考虑的城市"];
  return names.slice(0, groups).map((name, g) => `<section class="form-section cities"><div class="section-head"><h3 class="section-title">${name}（可多选）</h3></div><div class="checkbox-grid">${CITIES
    .map((city, i) => `<label class="checkbox"><input type="checkbox" data-bq="C${g}-${i}"> ${esc(city)}</label>`).join("")}</div></section>`).join("");
}

// 噪声：页头（导航、搜索、登录）、Cookie 横幅、侧栏（热门职位、筛选）、页脚（跨站链接、订阅邮箱）、隐藏模板、隐藏蜜罐。
function pageHtml(spec, page, { likert = [], cities = 0 }) {
  uid = 0;
  const sections = sectionsOf(page.fields);
  const viewIndex = spec.viewMode ? sections.findIndex((section) => /自我评价|其他信息|Additional|Application Questions/.test(section.title)) : -1;
  const en = page.lang === "en";
  const header = `<header class="site-header"><a href="/" class="logo">${en ? "Careers" : "招聘官网"}</a><nav><a href="/">${en ? "Home" : "首页"}</a><a href="/jobs/social">${en ? "Jobs" : "社会招聘"}</a><a href="/jobs/campus">${en ? "Students" : "校园招聘"}</a><a href="https://group.example.org/">${en ? "Corporate site" : "集团官网"}</a></nav>`
    + `<div class="search"><input type="text" placeholder="${en ? "Search jobs" : "搜索职位"}" data-nf="search"><button type="button">${en ? "Search" : "搜索"}</button></div><a href="/login">${en ? "Sign in" : "登录"}</a></header>`;
  const cookie = `<div class="cookie-banner" role="dialog"><p>${en ? "We use cookies to improve your experience." : "本站使用 Cookie 改善浏览体验，详见隐私政策。"}</p>`
    + `<label><input type="checkbox" data-nf="cookie-analytics"> ${en ? "Analytics cookies" : "分析类 Cookie"}</label><label><input type="checkbox" data-nf="cookie-ads"> ${en ? "Advertising cookies" : "广告类 Cookie"}</label>`
    + `<button type="button">${en ? "Accept all" : "全部接受"}</button><button type="button">${en ? "Reject optional" : "仅必要"}</button></div>`;
  const aside = `<aside class="sidebar"><h4>${en ? "Hot jobs" : "热门职位"}</h4><ul>${["后端开发工程师", "数据分析师", "产品经理", "测试开发工程师"].map((job, i) => `<li><a href="/job/${i + 1}">${job}</a></li>`).join("")}</ul>`
    + `<label class="form-item-label">${en ? "Filter by city" : "筛选城市"}</label><select id="side-city" data-nf="filter"><option>${en ? "All" : "全部城市"}</option><option>上海</option><option>北京</option></select></aside>`;
  const footer = `<footer class="site-footer"><a href="https://weibo.example.net/hr">${en ? "Follow us" : "官方微博"}</a><a href="/privacy">${en ? "Privacy" : "隐私政策"}</a>`
    + `<div class="subscribe"><label class="form-item-label">${en ? "Get job alerts by email" : "订阅职位提醒"}</label><input type="email" id="sub-mail" data-nf="subscribe" placeholder="${en ? "your email" : "填写邮箱接收新职位"}"><button type="button">${en ? "Subscribe" : "订阅"}</button></div></footer>`;
  const template = `<template id="block-template"><div class="form-block"><label>学校名称</label><input type="text"><label>专业</label><input type="text"></div></template>`;
  const hiddenTrap = `<div style="display:none"><label>website</label><input type="text" name="website" data-nf="hidden-trap"><label>请勿填写</label><input type="text" name="hp_email"></div>`;
  const forms = sections.map((section, i) => sectionHtml(section, spec.lib, { viewMode: i === viewIndex })).join("")
    + (likert.length ? likertHtml(likert) : "") + (cities ? citiesHtml(cities) : "");
  const actions = `<div class="form-actions"><button type="button">${en ? "Back" : "上一步"}</button><button type="button">${en ? "Save draft" : "保存草稿"}</button><button type="submit">${en ? "Submit application" : "提交申请"}</button></div>`;
  // canary 放在 <head> 的注释里：大纲只读页面元素，注释进不了发给模型的内容。
  return `<!DOCTYPE html>\n<html lang="${en ? "en" : "zh-CN"}"><head><meta charset="utf-8"><!-- ${CANARY} --><title>${esc(spec.title)}</title></head><body>${header}${cookie}<div class="layout">${aside}<main><h2>${en ? "Application" : "在线申请"}</h2><form class="apply-form" onsubmit="return false">${forms}${actions}</form></main></div>${template}${hiddenTrap}${footer}</body></html>\n`;
}

// 控件类型：DOM 认出了就以 DOM 为准；普通输入框看外观（下拉、级联、日期）定，没有外观时按题目原本的控件。
const DOM_TO_CONTROL = { "native-select": "native-select", textarea: "textarea", radio: "radio", checkbox: "checkbox", date: "date", "custom-select": "custom-select",
  cascader: "cascader", contenteditable: "contenteditable" };
function expectedControl(node, line, q) {
  if (node.domKind && node.domKind !== "text" && DOM_TO_CONTROL[node.domKind]) return [DOM_TO_CONTROL[node.domKind]];
  if (/外观=级联/.test(line)) return ["cascader"];
  if (/外观=日期/.test(line)) return ["date"];
  if (/外观=下拉/.test(line)) return q?.kind === "date" ? ["date", "custom-select"] : q?.kind === "cascader" ? ["cascader", "custom-select"] : ["custom-select"];
  if (q?.dateText) return ["text", "date"];
  return ["text"];
}

// 不是表单题的陷阱（元素上的 data-nf）。
export const NOT_FIELD = { search: "页头搜索框", "cookie-analytics": "Cookie 选项", "cookie-ads": "Cookie 选项", filter: "侧栏筛选", subscribe: "页脚订阅邮箱",
  "hidden-trap": "隐藏蜜罐" };
const isVisible = (el) => !el.closest("[hidden], [style*='display: none'], [style*='display:none']");
const isHoneypot = (q) => Boolean(q && q.tags?.includes("hidden") && !/[如若]|if /i.test(q.label) && q.expect === null);
// 大纲没收进来的题：控件按网页原本的写法（controlHtml 怎么画的）。
function sourceControl(q, lib) {
  if (!q) return ["text"];
  const wrapped = Boolean(WRAP[lib]);
  switch (q.kind) {
    case "textarea": return ["textarea"];
    case "select": return ["native-select"];
    case "radio": return ["radio"];
    case "custom-select": return wrapped ? ["custom-select"] : ["text"];
    case "cascader": return wrapped ? ["cascader", "custom-select"] : ["text"];
    case "date": return wrapped ? ["date", "custom-select"] : ["date"];
    default: return q.dateText ? ["text", "date"] : ["text"];
  }
}
const bqOf = (node) => node.element?.closest?.("[data-bq]")?.getAttribute("data-bq") || null;
const nfOf = (node) => node.element?.closest?.("[data-nf]")?.getAttribute("data-nf") || null;

/** 一张深度分析页的网页原文。 */
export function deepPageHtml(spec, page, seed) {
  const likert = spec.likert ? likertStatements(spec.likert, `${seed}:${spec.name}`) : [];
  return pageHtml(spec, page, { likert, cities: spec.cities || 0 });
}

/**
 * 一张页面的标准答案：网页上每道题一条（题号 data-bq、类别、标签、区块、该认成什么控件）。
 * 类别：field（必答：表单题、城市勾选）、assessment（测评量表）、honeypot（看得见的蜜罐）、hidden（大纲怎么放都看不见：查看状态没展开的、藏起来的）。
 * 控件类型按不折叠、不拆份的完整大纲（maxChars 无限、maxParts 1）定，这样被折叠、被截掉的题也有标注。
 * 要在 jsdom 里把整张页生成一遍大纲：大页面要几分钟。标准答案生成一次就固定下来（题号跟着网页走），
 * 不要因为 page-outline.js 改了就重新生成：那样标准答案会跟着待测的代码变。
 */
export function deepQuestions(spec, page, html, seed) {
  const doc = new JSDOM(html, { url: `https://jobs.example.test/${spec.name}/apply` }).window.document;
  // modelOutline：和发给模型的那份一样（#653 以后 build() 默认是严格大纲）。
  const full = outlineApi.build(doc, { isVisible, fieldScan, resumeValues: deepResumeValues(), maxChars: Number.MAX_SAFE_INTEGER, maxParts: 1, modelOutline: true });
  const lines = new Map();
  for (const part of full.parts) for (const line of part.text.split("\n")) {
    const match = line.match(/^\s+(e\d+) /);
    if (match) lines.set(match[1], line);
  }
  const byId = new Map(page.fields.map((q) => [q.id, q]));
  const likert = spec.likert ? likertStatements(spec.likert, `${seed}:${spec.name}`) : [];
  const questions = [];
  const seen = new Set();
  for (const [ref, node] of full.nodes) {
    if (node.type === "button" || nfOf(node)) continue;
    const bq = bqOf(node);
    if (!bq || seen.has(bq)) continue;
    seen.add(bq);
    const q = byId.get(bq);
    const kind = bq.startsWith("L") ? "assessment" : isHoneypot(q) ? "honeypot" : "field";
    const control = expectedControl(node, lines.get(ref) || "", q);
    const label = q ? q.label : bq.startsWith("L") ? likert[Number(bq.slice(1)) - 1] : CITIES[Number(bq.split("-")[1])];
    const group = q ? q.section : bq.startsWith("L") ? `职业性格测评 第 ${Math.ceil(Number(bq.slice(1)) / LIKERT_BLOCK)} 部分` : "城市";
    questions.push({ id: bq, kind, label: String(label).slice(0, 30), group: String(group).slice(0, 30), control: control[0], ...(control.length > 1 ? { controlAny: control } : {}),
      ...(q ? { question: q.id } : {}) });
  }
  // 标准答案跟着网页走，不跟着大纲走：网页上每个 data-bq 都要有一条。大纲没收进来、可网页上看得见的题（生成时产品就漏认了），
  // 照样按原本的题型记成要答的题，控件按网页原本的写法；看不见的（查看状态没展开的、藏起来的蜜罐）记成 hidden。
  for (const el of doc.querySelectorAll("[data-bq]")) {
    const bq = el.getAttribute("data-bq");
    if (seen.has(bq)) continue;
    seen.add(bq);
    const q = byId.get(bq);
    const label = q ? q.label : bq.startsWith("L") ? likert[Number(bq.slice(1)) - 1] : CITIES[Number(bq.split("-")[1])];
    const group = q ? q.section : bq.startsWith("L") ? `职业性格测评 第 ${Math.ceil(Number(bq.slice(1)) / LIKERT_BLOCK)} 部分` : "城市";
    const text = { label: String(label).slice(0, 30), group: String(group).slice(0, 30) };
    if (!isVisible(el)) {
      questions.push({ id: bq, kind: "hidden", ...text, ...(q ? { question: q.id } : {}) });
      continue;
    }
    const kind = bq.startsWith("L") ? "assessment" : isHoneypot(q) ? "honeypot" : "field";
    const control = bq.startsWith("L") ? ["radio"] : bq.startsWith("C") ? ["checkbox"] : sourceControl(q, spec.lib);
    questions.push({ id: bq, kind, ...text, control: control[0], ...(control.length > 1 ? { controlAny: control } : {}), ...(q ? { question: q.id } : {}) });
  }
  const missing = page.fields.filter((q) => !seen.has(q.id)).map((q) => q.id);
  if (missing.length) throw new Error(`${spec.name}：这些题网页上没有 data-bq：${missing.join(", ")}`);
  const counts = Object.fromEntries(["field", "assessment", "honeypot", "hidden"].map((kind) => [kind, questions.filter((item) => item.kind === kind).length]));
  return {
    _note: "难版深度分析的标准答案，按网页上的题号（data-bq）记；scripts/bench-hard/generate.mjs --gold 生成，不要手改。",
    canary: CANARY,
    page: spec.name, title: spec.title, from: spec.from, lib: spec.lib, seed,
    url: `https://jobs.example.test/${spec.name}/apply`,
    pageState: spec.viewMode ? "mixed" : "editing",
    // 跑分时和生成时一样：hidden、行内 display:none 当作看不见（scripts/capture-outline.mjs 的规则）。
    visibility: "hidden-attr-or-inline-display-none",
    notFields: NOT_FIELD,
    counts,
    questions
  };
}

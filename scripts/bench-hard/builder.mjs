// 一张页面的题目怎么写：区块（section）、题目、控件类型、标准答案、难点标签。
// finalize 时按 field-scan.js 的规矩算 group 和重复序号：同一区块里同名的题按出现顺序编 repeatIndex，
// group 写成「区块 序号」；表格行（recordIndex）一样写成「区块 行号」。
import { rngFrom, pick } from "./rng.mjs";

// 难点标签：每题可以有几个。plain 是一个难点都没有的题。打分器按标签分开报，定义放在 scripts/lib/hard-tags.mjs。
export { TAGS, TAG_LABELS } from "../lib/hard-tags.mjs";

const normalizeKey = (text) => String(text ?? "").replace(/[\s:：*＊]/g, "").toLowerCase();

export class Page {
  constructor(name, { source, lib, lang = "zh", seed = name, style = {} }) {
    this.name = name;
    this.source = source;
    this.lib = lib;
    this.lang = lang;
    this.rng = rngFrom(`${seed}`);
    this.style = style;
    this.questions = [];
    this.memo = new Map();
    this.section = "";
    this.sectionNote = "";
  }

  pick(list) { return pick(list, this.rng); }
  // 同一个区块里重复的几段用同一种说法、同一种控件（真实页面每段长得一样）：按「区块标题 + 备选项 + key」只挑一次。
  once(list, key = "") {
    const slot = `${this.section}\u0000${list.join("|")}\u0000${key}`;
    if (!this.memo.has(slot)) this.memo.set(slot, this.pick(list));
    return this.memo.get(slot);
  }
  chance(p) { return this.rng() < p; }

  // 开一个区块。note 是区块说明（「请从本科开始填写」），产品扫描时多半进不了题目，渲染成网页时放在标题下面。
  sec(title, note = "") {
    this.section = title;
    this.sectionNote = note;
    return this;
  }

  add(q) {
    const tags = new Set(q.tags || []);
    if (q.expect === null) tags.add("blank");
    if (q.kind === "date" || q.dateText) tags.add("date");
    if (!tags.size) tags.add("plain");
    const item = { section: this.section, ...(this.sectionNote ? { sectionNote: this.sectionNote } : {}), ...q, tags: [...tags] };
    if (item.expect !== null && !item.src && !item.open) throw new Error(`${this.name}「${q.label}」有答案却没写来源`);
    this.questions.push(item);
    return item;
  }

  // ---- 题型 ----
  text(label, fact, extra = {}) {
    return this.add({ label, kind: "text", expect: fact ? fact.text : null, ...(fact ? { src: fact.src } : {}), ...extra });
  }
  area(label, fact, extra = {}) {
    return this.add({ label, kind: "textarea", expect: fact ? fact.text : null, ...(fact ? { src: fact.src } : {}), ...extra });
  }
  open(label, extra = {}) {
    return this.add({ label, kind: "textarea", open: true, expect: null, ...extra });
  }
  // 日期控件：picker 是 date 或 month。
  date(label, fact, picker = "month", extra = {}) {
    return this.add({ label, kind: "date", picker, expect: fact ? fact.date : null, ...(fact ? { src: fact.src } : {}), ...extra });
  }
  // 写日期的文本框（「格式 YYYY-MM」）：按日期比，资料原文的写法也算对。
  textDate(label, fact, mode = "month", extra = {}) {
    return this.add({ label, kind: "text", dateText: mode, expect: fact ? fact.date : null, ...(fact ? { src: fact.src } : {}), ...extra });
  }
  // 原生下拉、单选：选项发给 AI；expect 是该选的那一项。
  select(label, options, expect, fact, extra = {}) {
    return this.add({ label, kind: "select", options, expect, ...(fact ? { src: fact.src } : {}), ...extra });
  }
  radio(label, options, expect, fact, extra = {}) {
    return this.add({ label, kind: "radio", options, expect, ...(fact ? { src: fact.src } : {}), ...extra });
  }
  // 组件库下拉：选项要点开才有，不发给 AI，只用来打分（pageOptions）。
  custom(label, pageOptions, expect, fact, extra = {}) {
    return this.add({ label, kind: "custom-select", pageOptions, expect, ...(fact ? { src: fact.src } : {}), ...extra });
  }
  cascader(label, fact, extra = {}) {
    return this.add({ label, kind: "cascader", expect: fact ? fact.text : null, ...(fact ? { src: fact.src } : {}), ...extra });
  }
  // 联动下拉（省 → 市 → 区县）：第一级带选项，后面几级要等上一级选好才有选项。
  linked(labels, facts, firstOptions, pageOptions, extra = {}) {
    const group = `cascade-${this.questions.length}`;
    return labels.map((label, level) => this.add({
      label, kind: "select", cascadeGroup: group, cascadeLevel: level,
      options: level === 0 ? firstOptions : ["请选择"], ...(level > 0 ? { pageOptions: pageOptions[level - 1] } : {}),
      expect: facts[level] ? facts[level].text : null, ...(facts[level] ? { src: facts[level].src } : {}), ...extra
    }));
  }

  finalize() {
    const slots = new Map();
    for (const q of this.questions) {
      if (q.recordIndex) continue;
      const slot = `${normalizeKey(q.section)}\u0000${normalizeKey(q.label)}`;
      if (!slots.has(slot)) slots.set(slot, []);
      slots.get(slot).push(q);
    }
    for (const list of slots.values()) {
      list.forEach((q, index) => {
        if (list.length > 1) { q.repeatIndex = index + 1; q.repeatCount = list.length; }
      });
    }
    const prefix = this.style.idPrefix || this.name.slice(0, 2);
    return this.questions.map((q, index) => {
      const ordinal = q.recordIndex || q.repeatIndex;
      const { section, sectionNote, ...rest } = q;
      return {
        id: `${prefix}${String(index + 1).padStart(3, "0")}`,
        group: section ? (ordinal ? `${section} ${ordinal}` : section) : "",
        ...rest,
        ...(sectionNote ? { sectionNote } : {}),
        section
      };
    });
  }
}

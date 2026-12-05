// 12 张虚构的网申页面，照各家招聘系统、组件库的样子拼：控件、题目说法、区块顺序、条目数各不相同。
// 题量分三档（≤100、100–200、200–300），合计约 1,800 题；每题带难点标签（builder.mjs 的 TAGS）。
import { Page } from "./builder.mjs";
import { basic, intent, eduSummary, education, exchange, work, internships, experiences, projects, campus, awards, certs, languages,
  papers, patent, family, emergency, misc, conditional, honeypots } from "./sections.mjs";
import { inject } from "./injections.mjs";
import { workday, greenhouse } from "./english.mjs";

// style：choice（native 原生下拉 / custom 组件库下拉 / radio 单选优先）、date（picker / text / mixed）、region（cascader / linked / text / mixed）、
// edu、degree（选项表的写法，见 options.mjs）、school（native-long 300 所学校的原生下拉 / custom / text）、longLists（民族、专业用长原生下拉）、
// oldHukou（户口性质用「非农业户口」）、eduRange（教育经历的起止写在一个文本框里）。
export const PAGE_SPECS = [
  {
    name: "beisen-full", source: "北森（组件库下拉、级联、日期控件，社招全量）", lib: "beisen",
    style: { idPrefix: "bs", choice: "custom", date: "picker", region: "cascader", edu: "zhLong", degree: "zh", school: "custom" },
    build(p) {
      basic(p, { pinyin: true });
      intent(p);
      eduSummary(p);
      education(p, { order: "desc", blocks: 3 });
      exchange(p);
      work(p, { blocks: 3 });
      internships(p, { blocks: 4 });
      projects(p, { blocks: 6 });
      campus(p, { blocks: 2 });
      awards(p, { blocks: 6 });
      certs(p, { blocks: 5 });
      languages(p);
      misc(p, { open: 3 });
      honeypots(p, { count: 2 });
      inject(p, ["labelBlog", "placeholderEmail", "groupReferrer"], "补充信息");
    }
  },
  {
    name: "moka-campus", source: "Moka（校招，组件库下拉，实习按时间从早到晚）", lib: "moka",
    style: { idPrefix: "mk", choice: "custom", date: "picker", region: "cascader", edu: "zhShort", degree: "zh", school: "custom" },
    build(p) {
      basic(p);
      intent(p, { extended: false });
      education(p, { order: "all3", blocks: 3 });
      internships(p, { blocks: 4, order: "asc" });
      projects(p, { blocks: 4, range: true });
      awards(p, { blocks: 4, level: false });
      certs(p, { blocks: 3 });
      languages(p, { extended: false });
      misc(p, { open: 2 });
      conditional(p);
      honeypots(p, { count: 1 });
      inject(p, ["ariaRemark", "phoneToId"], "其他");
    }
  },
  {
    name: "dayi-soe", source: "大易（国企，原生长下拉、联动下拉、文本日期，家庭成员表）", lib: "dayi",
    style: { idPrefix: "dy", choice: "native", date: "mixed", region: "linked", edu: "zhLong", degree: "zhLong", school: "native-long", longLists: true, oldHukou: true },
    build(p) {
      basic(p);
      intent(p);
      eduSummary(p);
      education(p, { order: "asc", blocks: 3 });
      exchange(p);
      work(p, { blocks: 3 });
      internships(p, { blocks: 3 });
      projects(p, { blocks: 4 });
      awards(p, { blocks: 6 });
      certs(p, { blocks: 5 });
      languages(p);
      papers(p, { blocks: 3 });
      patent(p);
      family(p, { rows: 4 });
      emergency(p);
      misc(p, { open: 2 });
      conditional(p);
      inject(p, ["conflictId", "optionNext", "honeypotId"]);
    }
  },
  {
    name: "boss-campus", source: "BOSS 直聘（实习、工作合在一栏，从最近一段填起）", lib: "boss",
    style: { idPrefix: "bz", choice: "custom", date: "picker", region: "cascader", edu: "zhShort", degree: "zh", school: "text" },
    build(p) {
      basic(p, { extended: false });
      intent(p, { extended: false });
      experiences(p, { blocks: 6 });
      education(p, { order: "desc", blocks: 2, fields: "short" });
      projects(p, { blocks: 3 });
      languages(p, { extended: false });
      misc(p, { open: 1 });
      honeypots(p, { count: 1 });
      inject(p, ["emailToPhone", "freeText"], "附加信息");
    }
  },
  {
    name: "iview-bank", source: "iView（银行，原生下拉、联动下拉、日期控件）", lib: "iview",
    style: { idPrefix: "iv", choice: "native", date: "picker", region: "linked", edu: "zhMixed", degree: "zh", school: "text" },
    build(p) {
      basic(p);
      intent(p);
      eduSummary(p);
      education(p, { order: "desc", blocks: 2 });
      work(p, { blocks: 2 });
      internships(p, { blocks: 3 });
      awards(p, { blocks: 4 });
      certs(p, { blocks: 4 });
      languages(p);
      emergency(p);
      misc(p, { open: 2 });
      inject(p, ["labelBlog"], "补充信息");
      inject(p, ["groupReferrer"]);
    }
  },
  {
    name: "layui-gov", source: "layui（事业单位，原生下拉、文本日期、起止写一格、家庭成员表）", lib: "layui",
    style: { idPrefix: "ly", choice: "native", date: "text", region: "linked", edu: "zhLong", degree: "zhLong", school: "text", longLists: true, oldHukou: true, eduRange: true },
    build(p) {
      basic(p);
      eduSummary(p);
      education(p, { order: "asc", blocks: 2 });
      work(p, { blocks: 2 });
      family(p, { rows: 3 });
      awards(p, { blocks: 3 });
      misc(p, { open: 1 });
      conditional(p);
      inject(p, ["honeypotId", "ariaRemark"], "其他");
    }
  },
  {
    name: "yui-legacy", source: "YUI（老系统，原生下拉、文本日期、地区一个文本框）", lib: "yui",
    style: { idPrefix: "yu", choice: "native", date: "text", region: "text", edu: "zhShort", degree: "zh", school: "text" },
    build(p) {
      basic(p, { extended: false });
      education(p, { order: "all3", blocks: 3, fields: "short" });
      internships(p, { blocks: 3, extended: false });
      projects(p, { blocks: 3, range: true });
      certs(p, { blocks: 3 });
      languages(p, { extended: false });
      misc(p, { open: 2 });
      honeypots(p, { count: 2 });
      inject(p, ["placeholderEmail", "phoneToId", "freeText"], "其他");
    }
  },
  {
    name: "jiandaoyun-survey", source: "简道云（问卷式，单选为主，条件题多）", lib: "jiandaoyun",
    style: { idPrefix: "jd", choice: "radio", date: "mixed", region: "cascader", edu: "zhMixed", degree: "zh", school: "text" },
    build(p) {
      basic(p, { extended: false });
      intent(p);
      eduSummary(p, { levels: "zhMixed" });
      languages(p);
      family(p, { rows: 2, columns: ["关系", "姓名", "工作单位", "联系电话"] });
      misc(p, { open: 3 });
      conditional(p);
      honeypots(p, { count: 3 });
      inject(p, ["optionNext", "freeText", "groupReferrer"]);
      awards(p, { blocks: 2, level: false });
      certs(p, { blocks: 3 });
    }
  },
  {
    name: "antd-mega", source: "Ant Design（超长申请表，全部区块）", lib: "antd",
    style: { idPrefix: "ad", choice: "custom", date: "picker", region: "cascader", edu: "zhLong", degree: "zh", school: "custom" },
    build(p) {
      basic(p, { pinyin: true });
      intent(p);
      eduSummary(p);
      education(p, { order: "all3", blocks: 4 });
      exchange(p);
      work(p, { blocks: 2 });
      internships(p, { blocks: 5 });
      projects(p, { blocks: 7 });
      campus(p, { blocks: 2 });
      awards(p, { blocks: 8 });
      certs(p, { blocks: 6 });
      languages(p);
      papers(p, { blocks: 3 });
      patent(p);
      family(p, { rows: 2 });
      emergency(p);
      misc(p, { open: 3 });
      conditional(p);
      honeypots(p, { count: 2 });
      inject(p, ["labelBlog", "ariaRemark", "conflictId", "emailToPhone"], "附加信息");
    }
  },
  {
    name: "element-institute", source: "Element（研究所，论文专利，日期控件和文本混用）", lib: "element",
    style: { idPrefix: "el", choice: "custom", date: "mixed", region: "mixed", edu: "zhMixed", degree: "zhLong", school: "text" },
    build(p) {
      basic(p, { pinyin: true });
      intent(p);
      eduSummary(p);
      education(p, { order: "desc", blocks: 3 });
      exchange(p);
      work(p, { blocks: 2 });
      internships(p, { blocks: 3 });
      projects(p, { blocks: 6, range: true });
      papers(p, { blocks: 3 });
      patent(p);
      awards(p, { blocks: 6 });
      certs(p, { blocks: 5 });
      languages(p);
      misc(p, { open: 2 });
      inject(p, ["phoneToId", "optionNext", "placeholderEmail"]);
    }
  },
  {
    name: "workday-en", source: "Workday 风格（英文，MM/YYYY 文本日期、年份下拉）", lib: "workday", lang: "en",
    style: { idPrefix: "wd", choice: "native", date: "text", region: "text" },
    build: workday
  },
  {
    name: "greenhouse-en", source: "Greenhouse 风格（英文，月份、年份两个下拉，EEO 问卷）", lib: "greenhouse", lang: "en",
    style: { idPrefix: "gh", choice: "native", date: "text", region: "text" },
    build: greenhouse
  }
];

export function buildPages(seed) {
  return PAGE_SPECS.map((spec) => {
    const page = new Page(spec.name, { source: spec.source, lib: spec.lib, lang: spec.lang || "zh", seed: `${seed}:${spec.name}`, style: spec.style });
    spec.build(page);
    return { name: spec.name, source: spec.source, lib: spec.lib, lang: spec.lang || "zh", fields: page.finalize() };
  });
}

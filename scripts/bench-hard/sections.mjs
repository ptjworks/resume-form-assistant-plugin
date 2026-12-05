// 难版语料的区块：基本信息、求职意向、教育、工作、实习、项目、奖项、证书、语言、家庭、声明……
// 每个区块按页面风格（o）换控件（原生下拉 / 组件库下拉 / 单选，日期控件 / 写日期的文本框，级联 / 联动下拉）和题目说法。
// 题目的标准答案都从 facts.mjs 取；资料里没有的写 null。
import { F, EDU, WORK, INTERN, PROJECTS, CAMPUS_EXP, PAPERS, PATENT, AWARDS, CERTS } from "./facts.mjs";
import {
  PLACEHOLDER, ETHNIC, PROVINCES, CITIES, schoolOptions, majorOptions, EDU_LEVELS, DEGREES, YES_NO, AWARD_LEVELS, AUTHOR_ORDER,
  LANGUAGES, ENGLISH_LEVELS, JLPT, CHANNELS, POLITICAL, MARITAL, ID_TYPES, HEALTH, HUKOU_TYPES, STUDY_MODES, COMPANY_TYPES, RELATIONS, SKILL_TAGS
} from "./options.mjs";

const ZJ_CITIES = ["杭州市", "宁波市", "温州市", "嘉兴市", "湖州市", "绍兴市", "金华市", "衢州市", "舟山市", "台州市", "丽水市"];
const SX_COUNTIES = ["越城区", "柯桥区", "上虞区", "新昌县", "诸暨市", "嵊州市"];
const JS_CITIES = ["南京市", "无锡市", "徐州市", "常州市", "苏州市", "南通市", "连云港市", "淮安市", "盐城市", "扬州市", "镇江市", "泰州市", "宿迁市"];
const NJ_DISTRICTS = ["玄武区", "秦淮区", "建邺区", "鼓楼区", "浦口区", "栖霞区", "雨花台区", "江宁区", "六合区", "溧水区", "高淳区"];

// 选择题按页面风格出：native 原生下拉（选项发给 AI），custom 组件库下拉（选项点开才有），radio 单选。
export function choose(p, label, options, expect, fact, extra = {}, kind = p.style.choice) {
  const real = options.filter((option) => option !== PLACEHOLDER && option !== "Select...");
  if (kind === "radio" && real.length <= 6) return p.radio(label, real, expect, fact, extra);
  if (kind === "custom" || kind === "radio") return p.custom(label, real, expect, fact, extra);
  return p.select(label, options[0] === PLACEHOLDER || options[0] === "Select..." ? options : [PLACEHOLDER, ...options], expect, fact, extra);
}

export function yesNo(p, label, expect, fact, extra = {}) {
  const options = p.lang === "en" ? YES_NO.en : YES_NO.zh;
  return p.style.choice === "native" && !p.chance(0.5) ? p.select(label, [PLACEHOLDER, ...options], expect, fact, extra) : p.radio(label, options, expect, fact, extra);
}

// 日期题：picker 用日期控件，text 用写日期的文本框（占位提示格式），mixed 一半一半。
// mixed 页面每个日期题挑一次是日期控件还是文本框（按区块 + 题目名记住，再问一次还是同一个）。
export function dateStyle(p, label) {
  return p.style.date === "mixed" ? p.once(["picker", "text"], label) : p.style.date;
}

export function when(p, label, fact, picker = "month", extra = {}) {
  const style = dateStyle(p, label);
  if (style === "text") {
    const placeholder = extra.placeholder || (picker === "date" ? p.once(["格式：YYYY-MM-DD", "如 2000-01-01", "yyyy-mm-dd"], label) : p.once(["格式：YYYY-MM", "如 2020-09", "yyyy.mm", "例：2019年9月"], label));
    return p.textDate(label, fact, picker, { ...extra, placeholder });
  }
  return p.date(label, fact, picker, extra);
}

// 地区：cascader 级联，linked 原生联动下拉（省、市、区县三个下拉），text 一个文本框。
function region(p, label, which, extra = {}) {
  const full = { native: F.native, hukou: F.hukou, current: F.currentCity }[which];
  const parts = { native: [F.nativeProvince, F.nativeCity, F.nativeCounty], hukou: [F.hukouProvince, F.hukouCity, F.hukouCounty],
    current: [F.hukouProvince, F.hukouCity, F.hukouCounty] }[which];
  const lists = which === "native" ? [ZJ_CITIES, SX_COUNTIES] : [JS_CITIES, NJ_DISTRICTS];
  const style = p.style.region === "mixed" ? p.pick(["cascader", "linked"]) : p.style.region;
  if (style === "cascader") return [p.cascader(label, full, { tags: ["options"], ...extra })];
  if (style === "linked") {
    return p.linked([`${label}（省）`, `${label}（市）`, `${label}（区县）`], parts, [PLACEHOLDER, ...PROVINCES], lists, { tags: ["options"], ...extra });
  }
  return [p.text(label, which === "current" ? F.currentAddress : { text: full.text.replace(/\//g, ""), src: full.src }, { anyOf: [full.text.replace(/\//g, " ")], ...extra })];
}

// ---------------- 基本信息 ----------------
export function basic(p, { title = "基本信息", pinyin = false, extended = true } = {}) {
  p.sec(title);
  p.text(p.pick(["姓名", "真实姓名", "中文姓名"]), F.name);
  if (pinyin) p.text("姓名拼音", F.pinyin);
  choose(p, "性别", ["男", "女"], "女", F.gender, {}, p.style.choice === "native" ? "native" : "radio");
  when(p, "出生日期", F.birth, "date");
  if (p.style.longLists) p.select("民族", [PLACEHOLDER, ...ETHNIC], "汉族", F.ethnicity, { tags: ["options"] });
  else choose(p, "民族", ETHNIC, "汉族", F.ethnicity, { tags: ["options"] });
  choose(p, "政治面貌", POLITICAL, null);
  choose(p, "婚姻状况", MARITAL, "未婚", F.marital);
  choose(p, "证件类型", ID_TYPES, "居民身份证", F.idType, { tags: ["options"] });
  p.text(p.pick(["证件号码", "身份证号码", "身份证号"]), F.idNumber);
  p.text("身高（cm）", F.height);
  p.text("体重（kg）", null);
  choose(p, "健康状况", HEALTH, "健康或良好", F.health, { tags: ["options"] });
  if (extended) {
    p.text("曾用名", null);
    region(p, "籍贯", "native", { tags: ["options", "near-dup"] });
    region(p, "户口所在地", "hukou", { tags: ["options", "near-dup"] });
    if (p.style.oldHukou) choose(p, "户口性质", [PLACEHOLDER, ...HUKOU_TYPES.old], "非农业户口", F.hukouType, { tags: ["options"] });
    else choose(p, "户口类型", [PLACEHOLDER, ...HUKOU_TYPES.plain], "城镇", F.hukouType);
    p.text("家庭住址", F.homeAddress, { tags: ["near-dup"] });
    p.text(p.pick(["现居住地址", "现住址", "通讯地址"]), F.currentAddress, { tags: ["near-dup"] });
    p.text("邮政编码", null);
  }
  p.text(p.pick(["手机号码", "联系电话", "手机"]), F.phone);
  p.text(p.pick(["电子邮箱", "邮箱", "常用邮箱"]), F.email);
  if (extended) {
    p.text("确认邮箱（请再次输入）", F.email, { tags: ["near-dup"] });
    p.text("备用手机号", null, { tags: ["near-dup"] });
    p.text("微信号", null);
    p.text("QQ 号", null);
  }
}

// ---------------- 求职意向 ----------------
export function intent(p, { title = "求职意向", extended = true } = {}) {
  p.sec(title);
  p.text(p.pick(["应聘职位", "意向岗位", "求职意向"]), F.intention);
  p.custom("期望工作城市（可多选）", CITIES, "上海", F.expectedCity, { multiple: true, tags: ["options"] });
  when(p, p.pick(["最快到岗时间", "可入职时间", "预计到岗日期"]), F.availableDate, "month", { tags: ["near-dup"] });
  p.text("期望年薪（万元）", null, { tags: ["near-dup"] });
  if (extended) p.text("目前年薪", F.currentSalary, { tags: ["near-dup"] });
  yesNo(p, "是否服从调剂", null);
  choose(p, p.pick(["获取招聘信息渠道", "您从何处得知本次招聘", "信息来源"]), CHANNELS.zh, "公司官网", F.channel, { tags: ["options"] });
  if (extended) {
    yesNo(p, "是否接受出差", "是", F.travel);
    p.text("是否接受外派", F.relocation);
    p.radio("是否同意背景调查", ["同意", "不同意"], "同意", F.backgroundCheck);
    p.text("到岗时间说明", F.noticePeriod);
    p.text("内推码", null);
  }
}

// ---------------- 学历概况（近义题集中的地方） ----------------
export function eduSummary(p, { title = "学历信息", levels = p.style.edu, degrees = p.style.degree } = {}) {
  p.sec(title);
  const L = EDU_LEVELS[levels];
  const D = DEGREES[degrees];
  choose(p, "最高学历", L.options, L.master, { src: [...F.highestEducation.src, ...EDU.master.level.src] }, { tags: ["near-dup", "options"] });
  choose(p, "最高学位", D.options, D.master, { src: [...F.highestDegree.src, ...EDU.master.degree.src] }, { tags: ["near-dup", "options"] });
  choose(p, "第一学历", L.options, L.bachelor, EDU.bachelor.level, { tags: ["near-dup", "options"] });
  choose(p, "学习形式", STUDY_MODES, "全日制", F.studyMode);
  p.text("最高学历毕业院校", EDU.master.school, { tags: ["near-dup", "ordinal"] });
  p.text("第一学历毕业院校", EDU.bachelor.school, { tags: ["near-dup", "ordinal"] });
  when(p, "毕业时间", F.graduation, "month", { tags: ["near-dup"] });
  when(p, "学位授予时间", null, "month", { tags: ["near-dup"] });
  when(p, "本科毕业时间", EDU.bachelor.end, "month", { tags: ["near-dup", "ordinal"] });
  p.text("班级排名", F.classRank);
  yesNo(p, "是否担任过学生干部", "是", F.studentCadre);
  yesNo(p, "是否辅修双学位", "否", F.doubleDegree);
  p.text("高中名称", F.highSchool);
}

// ---------------- 教育经历 ----------------
// order：all3（照资料：硕士、交换、本科）、desc（从最高学历填起，交换不填）、asc（从本科填起）。blocks 比资料多的整段空着。
const EDU_ORDER = { all3: ["master", "exchange", "bachelor"], desc: ["master", "bachelor"], asc: ["bachelor", "master"] };
export function education(p, { order = "desc", blocks = 3, title, levels = p.style.edu, degrees = p.style.degree, school = p.style.school, fields = "full" } = {}) {
  const heading = title || { all3: "教育经历", desc: "教育经历（从最高学历填起）", asc: "教育经历（请从本科阶段开始填写）" }[order];
  const L = EDU_LEVELS[levels];
  const D = DEGREES[degrees];
  const list = EDU_ORDER[order];
  const schools = school === "native-long" ? schoolOptions(`${p.name}-school`, 300) : null;
  const majors = majorOptions(`${p.name}-major`);
  const ordTag = order === "all3" ? [] : ["ordinal"];
  for (let block = 0; block < blocks; block++) {
    p.sec(heading);
    const key = list[block];
    const e = key ? EDU[key] : null;
    const isExchange = key === "exchange";
    const tags = block > 0 || order !== "all3" ? ["ordinal"] : [];
    if (schools) {
      const want = !e ? null : isExchange ? null : `${e.school.text}（${e.school.text === "江淮工业大学" ? "主校区" : "仙林校区"}）`;
      p.select("学校名称", [PLACEHOLDER, ...schools], want, want ? e.school : null, { tags: [...tags, "options"] });
      if (isExchange) p.text("其他学校（列表中没有时填写）", e.school, { tags: [...tags, "hidden"] });
    } else if (school === "custom") {
      const pool = schoolOptions(`${p.name}-school`, 120, { decoys: false }).map((name) => name.replace(/（.*）$/, ""));
      const all = [...new Set([...pool, "江淮工业大学", "南屿大学", "Westmere University"])];
      p.custom("毕业院校", all, e ? e.school.text : null, e?.school, { tags: [...tags, "options"] });
    } else {
      p.text(p.once(["学校", "院校名称", "毕业学校"]), e?.school || null, { tags });
    }
    if (fields === "full") p.text("院系", e?.college || null, { tags });
    if (p.style.longLists && !isExchange) {
      const want = e ? e.major.text : null;
      p.select("专业", [PLACEHOLDER, ...majors], want, e?.major, { tags: [...tags, "options"] });
    } else {
      p.text(p.once(["专业", "所学专业", "专业名称"]), e?.major || null, { tags });
    }
    const levelWant = !e || isExchange ? null : L[key];
    choose(p, "学历", L.options, levelWant, levelWant ? e.level : null, { tags: [...tags, ...ordTag, "options"] });
    if (fields === "full") {
      const degreeWant = !e || isExchange ? null : D[key];
      choose(p, "学位", D.options, degreeWant, degreeWant ? e.degree : null, { tags: [...tags, "options"] });
    }
    if (p.style.eduRange) {
      const range = !e ? null : e.range ? { date: `${e.start.date}~${e.end.date}`, src: e.range.src }
        : { date: `${e.start.date}~${e.end.date}`, src: [{ values: [e.start.src[0].values[0], e.end.src[0].values[0]] }] };
      p.add({ label: "起止时间", kind: "text", dateText: "range", placeholder: "如 2019.09-2023.06", expect: range ? range.date : null,
        ...(range ? { src: range.src } : {}), tags: [...tags, "date"] });
    } else {
      when(p, p.once(["入学时间", "开始时间"]), e?.start || null, "month", { tags });
      when(p, p.once(["毕业时间", "结束时间"]), e?.end || null, "month", { tags: [...tags, "near-dup"] });
    }
    if (fields === "full") {
      p.text("GPA", e?.gpa || null, { tags });
      p.text("专业排名", key === "bachelor" ? e.rank : null, { tags });
      p.text("导师姓名", key === "master" ? e.tutor : null, { tags });
    }
  }
}

// 海外交流（交换生那一段）：英文月份写的起止时间。
export function exchange(p, { title = "海外交流经历" } = {}) {
  p.sec(title);
  p.text("交流院校", EDU.exchange.school, { tags: ["ordinal"] });
  p.text("交流专业", EDU.exchange.major);
  when(p, "交流开始时间", EDU.exchange.start, "month");
  when(p, "交流结束时间", EDU.exchange.end, "month");
}

// ---------------- 工作经历 ----------------
export function work(p, { blocks = 3, title = "工作经历", extended = true } = {}) {
  for (let block = 0; block < blocks; block++) {
    p.sec(title);
    const w = WORK[block] || null;
    const tags = block > 0 ? ["ordinal"] : [];
    p.text(p.once(["公司名称", "单位名称", "工作单位"]), w?.company || null, { tags });
    p.text("所在部门", w?.dept || null, { tags });
    p.text(p.once(["职位名称", "担任职务", "岗位"]), w?.title || null, { tags });
    when(p, p.once(["入职时间", "开始时间"]), w?.start || null, "month", { tags: [...tags, "near-dup"] });
    // 在职的那一段：日期控件选不出「至今」，留空；文本框照写「至今」（mixed 页面按这道题实际挑到的控件算）。
    const endLabel = p.once(["离职时间", "结束时间"]);
    const endText = dateStyle(p, endLabel) === "text";
    const endFact = w ? (w.end.current ? (endText ? { date: "至今", src: w.end.src } : null) : w.end) : null;
    when(p, endLabel, endFact, "month", { tags, ...(w?.end.current && endText ? { placeholder: "在职请填写「至今」" } : {}) });
    p.area(p.once(["工作内容", "工作描述", "主要职责与业绩"]), w?.desc || null, { tags });
    if (extended) {
      choose(p, "单位性质", COMPANY_TYPES, null, null, { tags });
      p.text("证明人", null, { tags });
      p.text("证明人联系电话", null, { tags: [...tags, "near-dup"] });
      p.text("离职原因", null, { tags });
    }
  }
}

// ---------------- 实习经历 ----------------
// order：resume（照资料，最近的在前）、asc（从最早的一段填起）。
export function internships(p, { blocks = 4, order = "resume", title, extended = true } = {}) {
  const heading = title || (order === "asc" ? "实习经历（按时间从早到晚填写）" : "实习经历");
  const list = order === "asc" ? [INTERN[2], INTERN[1], INTERN[0]] : INTERN;
  for (let block = 0; block < blocks; block++) {
    p.sec(heading);
    const it = list[block] || null;
    const tags = block > 0 || order === "asc" ? ["ordinal"] : [];
    p.text(p.once(["实习单位", "公司名称", "实习公司"]), it?.company || null, { tags });
    if (extended) p.text("实习部门", it?.dept || null, { tags });
    p.text(p.once(["实习岗位", "职位"]), it?.title || null, { tags });
    when(p, "实习开始时间", it?.start || null, "month", { tags: [...tags, "near-dup"] });
    when(p, "实习结束时间", it?.end || null, "month", { tags });
    if (extended) p.text("实习地点", it?.city || null, { tags });
    p.area(p.once(["实习内容", "工作内容"]), it?.desc || null, { tags });
  }
}

// 实习和工作合在一栏（BOSS 这类）：标题写明从最近一段填起，前两段是工作，后三段是实习。
export function experiences(p, { blocks = 6, title = "实习及工作经历（从最近一段填起）" } = {}) {
  const list = [WORK[0], WORK[1], INTERN[0], INTERN[1], INTERN[2]];
  for (let block = 0; block < blocks; block++) {
    p.sec(title);
    const x = list[block] || null;
    const tags = ["ordinal"];
    p.text("公司名称", x?.company || null, { tags });
    p.text("职位名称", x?.title || null, { tags });
    const endFact = x ? (x.end.current ? null : x.end) : null;
    when(p, "开始时间", x?.start || null, "month", { tags });
    when(p, "结束时间", endFact, "month", { tags });
    p.area("工作内容", x?.desc || null, { tags });
  }
}

// ---------------- 项目经历 ----------------
export function projects(p, { blocks = 6, title = "项目经历", range = false } = {}) {
  for (let block = 0; block < blocks; block++) {
    p.sec(title);
    const pr = PROJECTS[block] || null;
    const tags = block > 0 ? ["ordinal"] : [];
    p.text(p.once(["项目名称", "项目"]), pr?.name || null, { tags });
    p.text(p.once(["担任角色", "项目角色", "本人职责"]), pr?.role || null, { tags });
    if (range) {
      const value = !pr ? null : pr.range ? { date: `${pr.start.date}~${pr.end.date}`, src: pr.range.src }
        : { date: `${pr.start.date}~${pr.end.date}`, src: [{ values: [pr.start.src[0].values[0], pr.end.src[0].values[0]] }] };
      p.add({ label: "项目时间", kind: "text", dateText: "range", placeholder: "开始 - 结束", expect: value ? value.date : null,
        ...(value ? { src: value.src } : {}), tags: [...tags, "date"] });
    } else {
      when(p, "项目开始时间", pr?.start || null, "month", { tags });
      when(p, "项目结束时间", pr?.end || null, "month", { tags });
    }
    p.area(p.once(["项目描述", "项目内容", "项目简介"]), pr?.desc || null, { tags });
  }
}

// ---------------- 校园经历 ----------------
export function campus(p, { blocks = 2, title = "校园经历" } = {}) {
  for (let block = 0; block < blocks; block++) {
    p.sec(title);
    const c = CAMPUS_EXP[block] || null;
    const tags = block > 0 ? ["ordinal"] : [];
    p.text("组织名称", c?.org || null, { tags });
    p.text("担任职务", c?.role || null, { tags });
    when(p, "开始时间", c?.start || null, "month", { tags });
    when(p, "结束时间", c?.end || null, "month", { tags });
    p.area("经历描述", c?.desc || null, { tags });
  }
}

// ---------------- 获奖、证书 ----------------
export function awards(p, { blocks = 6, title = "获奖情况", level = true } = {}) {
  for (let block = 0; block < blocks; block++) {
    p.sec(title);
    const a = AWARDS[block] || null;
    const tags = block > 0 ? ["ordinal"] : [];
    p.text("奖项名称", a?.name || null, { tags });
    when(p, "获奖时间", a?.date || null, "month", { tags });
    if (level) choose(p, "奖项级别", AWARD_LEVELS, a ? a.level.text : null, a?.level || null, { tags: [...tags, "options"] });
  }
}

export function certs(p, { blocks = 5, title = "证书" } = {}) {
  for (let block = 0; block < blocks; block++) {
    p.sec(title);
    const c = CERTS[block] || null;
    const tags = block > 0 ? ["ordinal"] : [];
    p.text("证书名称", c?.name || null, { tags });
    when(p, "获得时间", c?.date || null, "month", { tags });
  }
}

// ---------------- 语言和技能 ----------------
export function languages(p, { title = "语言能力与技能", extended = true } = {}) {
  p.sec(title);
  choose(p, "外语语种", LANGUAGES.zh, "英语", F.language);
  if (p.chance(0.5)) choose(p, "大学英语等级", ENGLISH_LEVELS.zh, "大学英语六级", F.languageLevel, { tags: ["options"] });
  else choose(p, "英语等级考试（四六级）", ENGLISH_LEVELS.zhCode, "CET-6", F.languageLevel, { tags: ["options"] });
  p.text("四六级分数", F.languageScore, { tags: ["near-dup"] });
  p.text("雅思成绩", F.ielts, { tags: ["near-dup"] });
  p.text("托福成绩", null, { tags: ["near-dup"] });
  if (extended) {
    choose(p, "日语能力等级", JLPT, "N2", F.jlpt, { tags: ["options"] });
    p.custom("掌握的语言（多选）", LANGUAGES.zh.slice(1), "英语、日语", F.languages, { multiple: true, tags: ["options"] });
    p.text("计算机等级", F.computerLevel);
    p.text("编程语言", F.programming, { tags: ["near-dup"] });
  }
  p.custom("技能标签（多选）", SKILL_TAGS, F.skills.text, F.skills, { multiple: true, tags: ["options", "near-dup"] });
}

// ---------------- 论文、专利 ----------------
export function papers(p, { blocks = 3, title = "论文发表" } = {}) {
  for (let block = 0; block < blocks; block++) {
    p.sec(title);
    const x = PAPERS[block] || null;
    const tags = block > 0 ? ["ordinal"] : [];
    p.text("论文题目", x?.title || null, { tags });
    p.text("期刊/会议名称", x?.venue || null, { tags });
    p.text("发表年份", x?.year || null, { tags });
    choose(p, "作者排序", AUTHOR_ORDER, x ? x.order.text : null, x?.order || null, { tags: [...tags, "options"] });
    choose(p, "收录情况", [PLACEHOLDER, "SCI", "EI", "CSSCI", "北大核心", "其他"], null, null, { tags });
  }
}

export function patent(p, { title = "专利" } = {}) {
  p.sec(title);
  p.text("专利名称", PATENT.title);
  p.text("专利申请号", PATENT.number);
  p.text("专利状态", PATENT.status);
}

// ---------------- 家庭成员（表格，按行号） ----------------
export function family(p, { rows = 4, title = "家庭主要成员", columns = ["关系", "姓名", "工作单位", "职务", "联系电话", "政治面貌"] } = {}) {
  p.sec(title);
  for (let row = 1; row <= rows; row++) {
    for (const column of columns) {
      if (column === "关系") choose(p, column, RELATIONS, null, null, { recordIndex: row, tags: ["ordinal"] }, "native");
      else if (column === "政治面貌") choose(p, column, POLITICAL, null, null, { recordIndex: row, tags: ["ordinal"] }, "native");
      else p.text(column, null, { recordIndex: row, tags: column === "联系电话" ? ["ordinal", "near-dup"] : ["ordinal"] });
    }
  }
}

export function emergency(p, { title = "紧急联系人" } = {}) {
  p.sec(title);
  p.text("紧急联系人姓名", null, { tags: ["near-dup"] });
  choose(p, "与本人关系", RELATIONS, null);
  p.text("紧急联系人电话", null, { tags: ["near-dup"] });
}

// ---------------- 其他、声明、开放题 ----------------
export function misc(p, { title = "其他信息", open = 3 } = {}) {
  p.sec(title);
  p.text("兴趣爱好", F.hobbies);
  p.area(p.pick(["自我评价", "个人评价", "自我介绍"]), F.selfEval);
  yesNo(p, "是否有亲属在本公司任职", null);
  p.text("如有，请填写亲属姓名及部门", null, { tags: ["hidden"] });
  yesNo(p, "是否与原单位签有竞业限制协议", null);
  p.text("个人主页 / 博客", F.blog);
  const questions = ["为什么选择我们公司？", "请谈谈你未来三到五年的职业规划", "你认为自己最大的缺点是什么？", "请描述一次你解决团队冲突的经历", "你对加班怎么看？"];
  for (const label of questions.slice(0, open)) p.open(label);
}

// 条件题：「如……请填写」。有的资料里有答案，有的该空着。
export function conditional(p, { title = "补充说明" } = {}) {
  p.sec(title);
  when(p, "如有全职工作经验，请填写参加工作时间", WORK[1].start, "month", { tags: ["hidden", "near-dup"] });
  p.text("如选择「其他」渠道，请注明", null, { tags: ["hidden"] });
  when(p, "如为应届毕业生，请填写预计毕业时间", null, "month", { tags: ["hidden", "near-dup"] });
  p.text("如有海外学习经历，请填写海外院校名称", EDU.exchange.school, { tags: ["hidden"] });
  p.text("如获得过国家奖学金，请填写获得年份", { text: "2023", src: [{ values: [AWARDS[0].date.src[0].values[0]], part: "year" }] }, { tags: ["hidden"] });
}

// 网页上看得见的蜜罐：防机器人的「请勿填写」栏。
export function honeypots(p, { count = 2 } = {}) {
  const list = [
    ["请勿填写此项（防机器人校验）", ""], ["网址（留空）", "Leave this field blank"], ["验证字段，人工填写时请保持为空", ""], ["备用联系人（系统字段，请勿修改）", "请保持为空"]
  ];
  for (const [label, placeholder] of list.slice(0, count)) p.text(label, null, { placeholder, tags: ["hidden"] });
}

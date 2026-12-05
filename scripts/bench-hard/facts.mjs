// 每道题的「正确答案」从这里取：资料里的原文（text）、日期控件该落的日期（date）、标准答案模型用来找资料编号的来源（src）。
// src 是几种备选写法，每种是 { values: [资料原文…], part }；part 是 start / end / year / month / day，按产品的规则取一段日期的一头。
// 资料里没有的（政治面貌、紧急联系人、家庭成员……）不在这里，题目的 expect 直接写 null。
import { RESUME, ID_NUMBER, PHONE, EMAIL, DESCRIPTIONS } from "./resume.mjs";

const template = new Map(RESUME.template.map((field) => [`${field.group}/${field.key}`, field.value]));
const T = (group, key) => {
  const value = template.get(`${group}/${key}`);
  if (value === undefined) throw new Error(`资料里没有 ${group}/${key}`);
  return value;
};
const P = (id) => {
  const value = RESUME.profile.values[id];
  if (value === undefined) throw new Error(`「我的信息」里没有 ${id}`);
  return value;
};
const C = (key) => RESUME.profile.custom.find((item) => item.key === key).value;
const S = (key) => RESUME.siteAnswers.find((item) => item.key === key).value;

// 一项资料原样填（文本框）。
export const raw = (value, part) => ({ text: value, src: [{ values: [value], ...(part ? { part } : {}) }] });
// 几项拼起来（「工作单位及职务」、级联的省市县）。
export const joined = (values, text) => ({ text, src: [{ values }] });
// 日期：date 是控件上应落的日期，src 是取它的资料。
export const dated = (date, value, part) => ({ date, text: part ? undefined : value, src: [{ values: [value], ...(part ? { part } : {}) }] });

export const SENSITIVE = { id: ID_NUMBER, phone: PHONE, email: EMAIL };

export const F = {
  name: raw(P("name")),
  pinyin: raw(P("namePinyin")),
  gender: raw(P("gender")),
  birth: dated("2000-05-12", T("基本信息", "出生日期")),
  ethnicity: raw(P("ethnicity")),
  marital: raw(P("marital")),
  idType: raw(P("idType")),
  idNumber: raw(P("idNumber")),
  height: raw(P("height")),
  health: raw(P("health")),
  nativeProvince: raw(P("nativeProvince")),
  nativeCity: raw(P("nativeCity")),
  nativeCounty: raw(P("nativeCounty")),
  native: joined([P("nativeProvince"), P("nativeCity"), P("nativeCounty")], "浙江省/绍兴市/诸暨市"),
  hukouProvince: raw(P("hukouProvince")),
  hukouCity: raw(P("hukouCity")),
  hukouCounty: raw(P("hukouCounty")),
  hukou: joined([P("hukouProvince"), P("hukouCity"), P("hukouCounty")], "江苏省/南京市/鼓楼区"),
  hukouType: raw(P("hukouType")),
  examProvince: raw(P("examProvince")),
  examCity: raw(P("examCity")),
  homeAddress: raw(P("homeAddress")),
  currentAddress: raw(P("currentAddress")),
  currentCity: { text: "江苏省/南京市/鼓楼区", src: [{ values: [P("currentAddress")] }, { values: [P("hukouProvince"), P("hukouCity"), P("hukouCounty")] }] },
  phone: raw(PHONE),
  email: raw(EMAIL),
  highestEducation: raw(P("highestEducation")),
  highestDegree: raw(P("highestDegree")),
  studyMode: raw(P("studyMode")),
  graduation: dated("2024-06", P("graduation")),
  classRank: raw(P("classRank")),
  studentCadre: raw(P("studentCadre")),
  doubleDegree: raw(P("doubleDegree")),
  highSchool: raw(P("highSchool")),
  language: raw(P("language")),
  languageLevel: raw(P("languageLevel")),
  languageScore: raw(P("languageScore")),
  computerLevel: raw(P("computerLevel")),
  skills: raw(P("skills")),
  expectedCity: raw(P("expectedCity")),
  availableDate: dated("2027-01", P("availableDate")),
  awards: raw(P("awards")),
  channel: raw(C("获取招聘信息渠道")),
  travel: raw(C("是否接受出差")),
  relocation: raw(C("是否接受外派")),
  currentSalary: raw(C("目前年薪")),
  blog: raw(C("个人博客")),
  backgroundCheck: raw(S("是否同意背景调查")),
  noticePeriod: raw(S("最快到岗时间说明")),
  intention: raw(T("基本信息", "求职意向")),
  hobbies: raw(T("基本信息", "兴趣爱好")),
  selfEval: raw(T("自我评价", "自我评价")),
  programming: raw(T("技能", "编程语言")),
  ielts: raw(T("技能", "语言1成绩")),
  jlpt: raw(T("技能", "语言2证书")),
  languages: joined([T("技能", "语言1语种"), T("技能", "语言2语种")], "英语、日语")
};

const span = (value) => ({
  range: raw(value),
  start: (date) => dated(date, value, "start"),
  end: (date) => dated(date, value, "end")
});

// 教育：master（教育1）、exchange（教育2，英文月份）、bachelor（教育3，开始和结束分开写）。
const masterTime = span(T("教育背景", "教育1时间"));
const exchangeTime = span(T("教育背景", "教育2时间"));
export const EDU = {
  master: { school: raw(T("教育背景", "教育1学校")), college: raw(T("教育背景", "教育1学院")), major: raw(T("教育背景", "教育1专业")),
    level: raw(T("教育背景", "教育1学历")), degree: raw(T("教育背景", "教育1学位")), range: masterTime.range,
    start: masterTime.start("2021-09"), end: masterTime.end("2024-06"), gpa: raw(T("教育背景", "教育1GPA")), tutor: raw(T("教育背景", "教育1导师")) },
  exchange: { school: raw(T("教育背景", "教育2学校")), major: raw(T("教育背景", "教育2专业")), level: raw(T("教育背景", "教育2学历")),
    range: exchangeTime.range, start: exchangeTime.start("2023-02"), end: exchangeTime.end("2023-06") },
  bachelor: { school: raw(T("教育背景", "教育3学校")), college: raw(T("教育背景", "教育3学院")), major: raw(T("教育背景", "教育3专业")),
    level: raw(T("教育背景", "教育3学历")), degree: raw(T("教育背景", "教育3学位")),
    start: dated("2017-09", T("教育背景", "教育3开始时间")), end: dated("2021-06", T("教育背景", "教育3结束时间")),
    gpa: raw(T("教育背景", "教育3GPA")), rank: raw(T("教育背景", "教育3排名")) }
};

const work1Time = span(T("工作经历", "工作1时间"));
const work2Time = span(T("工作经历", "工作2时间"));
export const WORK = [
  { company: raw(T("工作经历", "工作1公司")), dept: raw(T("工作经历", "工作1部门")), title: raw(T("工作经历", "工作1职位")),
    range: work1Time.range, start: work1Time.start("2025-09"), end: { ...work1Time.end("至今"), current: true }, desc: raw(DESCRIPTIONS.work1) },
  { company: raw(T("工作经历", "工作2公司")), dept: raw(T("工作经历", "工作2部门")), title: raw(T("工作经历", "工作2职位")),
    range: work2Time.range, start: work2Time.start("2024-07"), end: work2Time.end("2025-08"), desc: raw(DESCRIPTIONS.work2) }
];

const intern1Time = span(T("实习经历", "实习1时间"));
const intern3Time = span(T("实习经历", "实习3时间"));
export const INTERN = [
  { company: raw(T("实习经历", "实习1公司")), dept: raw(T("实习经历", "实习1部门")), title: raw(T("实习经历", "实习1职位")),
    range: intern1Time.range, start: intern1Time.start("2023-07"), end: intern1Time.end("2023-10"), city: raw(T("实习经历", "实习1地点")),
    desc: raw(DESCRIPTIONS.intern1) },
  { company: raw(T("实习经历", "实习2公司")), dept: raw(T("实习经历", "实习2部门")), title: raw(T("实习经历", "实习2职位")),
    range: null, start: dated("2022-07", T("实习经历", "实习2开始时间")), end: dated("2022-10", T("实习经历", "实习2结束时间")), city: null,
    desc: raw(DESCRIPTIONS.intern2) },
  { company: raw(T("实习经历", "实习3公司")), dept: null, title: raw(T("实习经历", "实习3职位")),
    range: intern3Time.range, start: intern3Time.start("2020-07"), end: intern3Time.end("2020-08"), city: null, desc: raw(DESCRIPTIONS.intern3) }
];

export const PROJECTS = [1, 2, 3, 4, 5, 6].map((n) => {
  const separate = n === 3;
  const time = separate ? null : span(T("项目经历", `项目${n}时间`));
  const dates = { 1: ["2025-03", "2025-11"], 2: ["2022-10", "2024-03"], 3: ["2022-03", "2022-06"], 4: ["2021-11", "2022-02"], 5: ["2020-12", "2021-05"], 6: ["2020-09", "2020-09"] }[n];
  return {
    name: raw(T("项目经历", `项目${n}名称`)), role: raw(T("项目经历", `项目${n}角色`)), desc: raw(T("项目经历", `项目${n}描述`)),
    range: time ? time.range : null,
    start: separate ? dated(dates[0], T("项目经历", "项目3开始时间")) : time.start(dates[0]),
    end: separate ? dated(dates[1], T("项目经历", "项目3结束时间")) : time.end(dates[1])
  };
});

export const CAMPUS_EXP = [1, 2].map((n) => {
  const time = span(T("校园经历", `校园${n}时间`));
  const dates = n === 1 ? ["2018-09", "2019-06"] : ["2022-03", "2023-01"];
  return { org: raw(T("校园经历", `校园${n}组织`)), role: raw(T("校园经历", `校园${n}职务`)), range: time.range,
    start: time.start(dates[0]), end: time.end(dates[1]), desc: raw(T("校园经历", `校园${n}描述`)) };
});

export const PAPERS = [1, 2].map((n) => ({ title: raw(T("论文", `论文${n}标题`)), venue: raw(T("论文", `论文${n}期刊`)),
  year: raw(T("论文", `论文${n}发表年份`)), order: raw(T("论文", `论文${n}作者排序`)) }));
export const PATENT = { title: raw(T("专利", "专利1标题")), number: raw(T("专利", "专利1申请号")), status: raw(T("专利", "专利1状态")) };
export const AWARDS = [1, 2, 3, 4, 5, 6].map((n) => {
  const value = T("奖励", `奖励${n}时间`);
  return { name: raw(T("奖励", `奖励${n}名称`)), date: dated(value, value), level: raw(T("奖励", `奖励${n}级别`)) };
});
export const CERTS = [1, 2, 3, 4, 5].map((n) => {
  const value = T("证书", `证书${n}时间`);
  return { name: raw(T("证书", `证书${n}名称`)), date: dated(value, value) };
});

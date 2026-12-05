// 虚构简历的素材、日期写法和标准答案。全部按种子生成，同一个种子每次一样。
//
// 只用虚构信息：电话 138 0000 00xx，邮箱 @example.com，身份证号 000000 开头；学校、公司是「示例」「虚构」「样例」这类名字。
// 有些名字故意带「长」「门」「见」「页」「高」「黄」「龙」「户」这些字：思源黑体、等线打出来的 PDF 里它们会变成部首码位（radicals.mjs）。
//
// 标准答案的格式和 tests/fixtures/resume-parse 一样（见那里的 README），由 factsFor(person) 从同一份数据算出来。
// 版式只管怎么排，值都用 fmtDate 和 person 里的原样字符串，所以标准答案里的值一定原样出现在文件里。

// ---- 随机 ----
export function seeded(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (lo, hi) => lo + Math.floor(next() * (hi - lo + 1));
  const pick = (list) => list[Math.floor(next() * list.length)];
  const take = (list, n) => {
    const copy = list.slice();
    const out = [];
    while (out.length < n && copy.length) out.push(copy.splice(Math.floor(next() * copy.length), 1)[0]);
    return out;
  };
  return { next, int, pick, take, shuffle: (list) => take(list, list.length) };
}

// ---- 日期 ----
const EN_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const EN_MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const pad = (m) => String(m).padStart(2, "0");

/** 年月；写成 "2021.09" 也行。 */
export function ym(text) {
  if (text === "present") return "present";
  const [y, m] = String(text).split(".").map(Number);
  return { y, m };
}

/** 一个日期按简历的写法：dot 2021.09、dash 2021-09、slash 2021/09、zh 2021年9月、en Sep 2021、enlong September 2021。 */
export function fmtDate(d, style, present = "至今") {
  if (d === "present") return present;
  switch (style) {
    case "dot": return `${d.y}.${pad(d.m)}`;
    case "dash": return `${d.y}-${pad(d.m)}`;
    case "slash": return `${d.y}/${pad(d.m)}`;
    case "zh": return `${d.y}年${d.m}月`;
    case "en": return `${EN_MONTHS[d.m - 1]} ${d.y}`;
    case "enlong": return `${EN_MONTHS_LONG[d.m - 1]} ${d.y}`;
    default: throw new Error(`不认识的日期写法 ${style}`);
  }
}
export const dateKey = (d) => (d === "present" ? "present" : `${d.y}-${pad(d.m)}`);
/** 一段起止，按这个人的写法。 */
export const fmtRange = (p, start, end) => `${fmtDate(start, p.dateStyle, p.present)}${p.rangeSep}${fmtDate(end, p.dateStyle, p.present)}`;

// ---- 素材 ----
export const POOLS = {
  surname: ["陈", "林", "周", "黄", "吴", "徐", "孙", "马", "朱", "胡", "郭", "何", "高", "罗", "梁", "宋", "唐", "许", "韩", "冯"],
  given: ["思远", "晓雨", "子涵", "一鸣", "雨桐", "浩然", "欣怡", "明轩", "嘉怡", "梓萱", "宇航", "若曦", "俊杰", "诗涵", "天佑", "可馨", "文博", "静怡", "长青", "立人"],
};

// 经历要点：text 是整句，fact 是标准答案里的一段（text 的子串）。
const BULLETS = {
  backend: [
    (r) => { const a = r.int(5, 9) * 100, b = r.int(12, 30) * 10; return { text: `负责订单服务的接口开发，将核心接口平均响应时间从 ${a}ms 降到 ${b}ms`, fact: `从 ${a}ms 降到 ${b}ms` }; },
    (r) => { const n = r.int(12, 40); return { text: `参与库存系统重构，完成 ${n} 个接口的设计与联调，并补充单元测试`, fact: `完成 ${n} 个接口的设计与联调` }; },
    (r) => { const n = r.int(3, 9); return { text: `主导用户中心从单体拆分为 ${n} 个微服务，发布频率提升到每周 2 次`, fact: `拆分为 ${n} 个微服务` }; },
    (r) => { const p = r.int(70, 92); return { text: `编写自动化测试，核心模块单元测试覆盖率提升到 ${p}%`, fact: `覆盖率提升到 ${p}%` }; },
    (r) => { const n = r.int(15, 60); return { text: `排查线上慢查询 ${n} 条，为高频查询补充联合索引，数据库负载明显下降`, fact: `排查线上慢查询 ${n} 条` }; },
    (r) => { const n = r.int(2, 9); return { text: `设计消息重试与幂等方案，月均故障工单减少到 ${n} 张以内`, fact: `月均故障工单减少到 ${n} 张以内` }; },
  ],
  data: [
    (r) => { const n = r.int(20, 80); return { text: `搭建运营日报看板，覆盖 ${n} 个核心指标，替代原有的手工表格`, fact: `覆盖 ${n} 个核心指标` }; },
    (r) => { const p = r.int(3, 15); return { text: `分析新用户留存，提出引导流程改版建议，次日留存提升 ${p} 个百分点`, fact: `次日留存提升 ${p} 个百分点` }; },
    (r) => { const n = r.int(2, 9) * 100; return { text: `清洗并整合 ${n} 万条交易记录，建立用户分层模型`, fact: `整合 ${n} 万条交易记录` }; },
    (r) => { const n = r.int(4, 12); return { text: `设计并分析 ${n} 组 A/B 实验，输出实验报告供产品决策`, fact: `分析 ${n} 组 A/B 实验` }; },
  ],
  product: [
    (r) => { const n = r.int(8, 30); return { text: `负责会员中心的需求梳理，撰写 ${n} 份需求文档并跟进上线`, fact: `撰写 ${n} 份需求文档` }; },
    (r) => { const n = r.int(10, 40); return { text: `组织 ${n} 场用户访谈，整理出 3 类核心痛点并推动改版`, fact: `组织 ${n} 场用户访谈` }; },
    (r) => { const p = r.int(5, 25); return { text: `优化下单流程，支付转化率提升 ${p}%`, fact: `支付转化率提升 ${p}%` }; },
  ],
  finance: [
    (r) => { const n = r.int(5, 20); return { text: `协助完成 ${n} 家上市公司的行业研究，撰写深度报告初稿`, fact: `完成 ${n} 家上市公司的行业研究` }; },
    (r) => { const n = r.int(30, 120); return { text: `整理并核对 ${n} 份财务底稿，发现并纠正 4 处勾稽错误`, fact: `核对 ${n} 份财务底稿` }; },
    (r) => { const n = r.int(3, 9); return { text: `参与 ${n} 个审计项目的存货监盘和函证工作`, fact: `参与 ${n} 个审计项目` }; },
  ],
  marketing: [
    (r) => { const n = r.int(2, 9) * 10; return { text: `策划公众号推文 ${n} 篇，单篇最高阅读量 5 万`, fact: `策划公众号推文 ${n} 篇` }; },
    (r) => { const n = r.int(3, 12); return { text: `执行 ${n} 场线下校园推广活动，累计触达学生约 8000 人`, fact: `执行 ${n} 场线下校园推广活动` }; },
    (r) => { const n = r.int(10, 60); return { text: `维护 ${n} 个高校社群，策划话题互动，社群月活提升明显`, fact: `维护 ${n} 个高校社群` }; },
  ],
  algo: [
    (r) => { const p = (r.int(15, 60) / 10).toFixed(1); return { text: `优化推荐排序模型的特征工程，线上点击率提升 ${p}%`, fact: `点击率提升 ${p}%` }; },
    (r) => { const n = r.int(2, 8); return { text: `将文本分类模型蒸馏为轻量版本，推理耗时降为原来的 1/${n}`, fact: `推理耗时降为原来的 1/${n}` }; },
    (r) => { const n = r.int(10, 50); return { text: `构建 ${n} 万条标注数据的训练集，并设计数据质检流程`, fact: `构建 ${n} 万条标注数据的训练集` }; },
  ],
  mech: [
    (r) => { const n = r.int(6, 30); return { text: `使用 SolidWorks 完成 ${n} 个夹具的三维建模与工程图，并跟进试制`, fact: `完成 ${n} 个夹具的三维建模` }; },
    (r) => { const p = r.int(5, 20); return { text: `参与产线节拍优化，调整工位布局后单件工时缩短 ${p}%`, fact: `单件工时缩短 ${p}%` }; },
    (r) => { const n = r.int(40, 200); return { text: `整理 ${n} 份零件检验报告，协助供应商完成质量整改`, fact: `整理 ${n} 份零件检验报告` }; },
  ],
  frontend: [
    (r) => { const p = r.int(20, 60); return { text: `用 React 重构活动页组件库，首屏渲染时间缩短 ${p}%`, fact: `首屏渲染时间缩短 ${p}%` }; },
    (r) => { const n = r.int(10, 40); return { text: `封装 ${n} 个通用表单与表格组件，供 4 条业务线复用`, fact: `封装 ${n} 个通用表单与表格组件` }; },
    (r) => { const n = r.int(50, 300); return { text: `接入前端监控，两周内定位并修复 ${n} 个线上报错`, fact: `修复 ${n} 个线上报错` }; },
  ],
  en: [
    (r) => { const a = r.int(5, 9) * 100, b = r.int(12, 30) * 10; return { text: `Cut p95 latency of the checkout API from ${a} ms to ${b} ms by redesigning the cache layer`, fact: `from ${a} ms to ${b} ms` }; },
    (r) => { const n = r.int(3, 9); return { text: `Split a legacy billing monolith into ${n} services and set up blue-green deployments`, fact: `into ${n} services` }; },
    (r) => { const n = r.int(20, 90); return { text: `Built ${n} data quality checks that now gate every nightly pipeline run`, fact: `Built ${n} data quality checks` }; },
    (r) => { const p = r.int(5, 30); return { text: `Raised weekly active users by ${p}% through an onboarding redesign shipped with two designers`, fact: `by ${p}%` }; },
    (r) => { const n = r.int(4, 15); return { text: `Mentored ${n} interns and wrote the team's on-call handbook`, fact: `Mentored ${n} interns` }; },
    (r) => { const n = r.int(2, 9) * 10; return { text: `Migrated ${n} TB of event logs to a columnar warehouse, cutting storage cost in half`, fact: `Migrated ${n} TB of event logs` }; },
  ],
};

/** n 条某一类的要点（不重复），每条 { text, fact }。 */
export function bullets(r, kind, n) {
  return r.take(BULLETS[kind], n).map((make) => make(r));
}

export function zhName(r) { return `${r.pick(POOLS.surname)}${r.pick(POOLS.given)}`; }

// 项目：desc 是整段，fact 是标准答案里的一段。n 是随机的数字。
const PROJECTS = {
  "校园二手书交易平台": { n: [800, 3000], desc: (n) => `基于 Vue 和 Spring Boot 的校内二手书网站，负责后端与数据库设计，上线后累计注册用户 ${n} 人`, fact: (n) => `累计注册用户 ${n} 人` },
  "图书馆座位预约小程序": { n: [300, 1500], desc: (n) => `使用微信小程序和云开发实现座位预约与签到，高峰期日活 ${n} 人`, fact: (n) => `高峰期日活 ${n} 人` },
  "简易文件同步工具": { n: [3, 9], desc: (n) => `用 Python 实现局域网文件增量同步，支持断点续传，传输速度较全量同步提升 ${n} 倍`, fact: (n) => `较全量同步提升 ${n} 倍` },
  "电商评论情感分析系统": { n: [3000, 9000], desc: (n) => `基于 BERT 微调的评论情感分类，在 ${n} 条测试集上准确率达到 92%`, fact: (n) => `在 ${n} 条测试集上准确率达到 92%` },
  "城市共享单车调度分析": { n: [8, 30], desc: (n) => `用聚类和时间序列预测各站点需求，模拟调度后空桩率下降 ${n}%`, fact: (n) => `空桩率下降 ${n}%` },
  "长江流域水质监测平台": { n: [40, 300], desc: (n) => `负责数据采集服务和告警规则，接入监测点 ${n} 个，告警延迟控制在 1 分钟内`, fact: (n) => `接入监测点 ${n} 个` },
  "高并发秒杀系统": { n: [8, 30], desc: (n) => `基于 Redis 预扣库存和消息队列削峰，压测峰值 ${n * 1000} QPS`, fact: (n) => `压测峰值 ${n * 1000} QPS` },
  "门店销量预测模型": { n: [60, 400], desc: (n) => `用 LightGBM 预测 ${n} 家门店的周销量，误差较原方法降低 18%`, fact: (n) => `预测 ${n} 家门店的周销量` },
  "校园新媒体矩阵运营": { n: [2, 9], desc: (n) => `统筹学院公众号、视频号和小红书账号，一学期涨粉 ${n} 万`, fact: (n) => `一学期涨粉 ${n} 万` },
  "企业财务舞弊识别研究": { n: [200, 900], desc: (n) => `收集 ${n} 家上市公司的财务数据，用逻辑回归识别舞弊风险`, fact: (n) => `收集 ${n} 家上市公司的财务数据` },
  "黄金价格波动预测": { n: [5, 15], desc: (n) => `用 GARCH 模型刻画黄金日收益率波动，样本外预测误差降低 ${n}%`, fact: (n) => `样本外预测误差降低 ${n}%` },
  "一站式门户网站改版": { n: [20, 60], desc: (n) => `负责门户首页和栏目页前端重构，首屏加载时间缩短 ${n}%`, fact: (n) => `首屏加载时间缩短 ${n}%` },
  "Smart Campus Navigator": { n: [2, 9], desc: (n) => `Indoor navigation app for a 40-building campus; served ${n},000 students in its first term`, fact: (n) => `served ${n},000 students` },
  "Open Course Recommender": { n: [10, 60], desc: (n) => `Collaborative-filtering recommender over ${n},000 enrollment records, deployed as a REST service`, fact: (n) => `${n},000 enrollment records` },
  "Realtime Bus Tracker": { n: [3, 9], desc: (n) => `Streams GPS pings from ${n}0 buses into a live map with arrival predictions`, fact: (n) => `${n}0 buses` },
};

/** 一个项目 { name, role, start, end, desc, facts }。 */
export function project(r, name, role, start, end) {
  const t = PROJECTS[name];
  if (!t) throw new Error(`没有这个项目模板：${name}`);
  const n = r.int(t.n[0], t.n[1]);
  return { name, role, start: start && ym(start), end: end && ym(end), desc: t.desc(n), facts: [t.fact(n)] };
}

/** 一段经历 { company, title, start, end, bullets, facts }：kind 那一类里取 count 条要点，前 factCount 条进标准答案。 */
export function job(r, company, title, start, end, kind, count = 3, factCount = 2, extra = {}) {
  const list = bullets(r, kind, count);
  return { company, title, start: ym(start), end: ym(end), bullets: list.map((b) => b.text), facts: list.slice(0, factCount).map((b) => b.fact), ...extra };
}

// ---- 标准答案 ----
const EXACT = {
  name: ["姓名", "名字", "name", "fullname"],
  gender: ["性别"],
  phone: ["手机", "电话", "手机号", "手机号码", "联系电话", "phone", "mobile", "tel"],
  email: ["邮箱", "电子邮箱", "邮件", "email", "e-mail"],
  id: ["身份证号", "身份证", "身份证号码", "证件号码"],
};
const ENTRY_LABEL = { project: "项目", research: "科研", campus: "校园" };

/**
 * person → expected.json（facts、entries、distractors），格式同 tests/fixtures/resume-parse。
 * person 的字段：name gender birth{value,date} phone email city hometown politics intent idNumber website basicExtra[]、
 * education[] work[]（workGroup「实习经历 / 工作经历」，workKey「实习 / 工作」）projects[] research[] campus[] papers[] patents[]
 * awards[] skills[] certificates[] distractors[]；日期用 ym()，按 dateStyle / present 写。
 */
export function factsFor(p, { id, description }) {
  const facts = [];
  const add = (fact) => facts.push(Object.fromEntries(Object.entries(fact).filter(([, v]) => v !== undefined && v !== null && !(Array.isArray(v) && !v.length))));
  const basic = (key, value, extra = {}) => { if (value) add({ id: `basic.${key}`, group: "基本信息", key, value, ...extra }); };
  basic("姓名", p.name, { alt: p.nameAlt, exactKeys: EXACT.name });
  basic("性别", p.gender, { alt: p.genderAlt, exactKeys: EXACT.gender });
  if (p.birth) basic("出生年月", p.birth.value, { date: p.birth.date });
  basic("手机", p.phone, { alt: p.phoneAlt, exactKeys: EXACT.phone });
  basic("邮箱", p.email, { exactKeys: EXACT.email });
  basic("现居地", p.city);
  basic("籍贯", p.hometown);
  basic("政治面貌", p.politics);
  basic("求职意向", p.intent, { alt: p.intentAlt });
  basic("身份证号", p.idNumber, { exactKeys: EXACT.id });
  basic("个人主页", p.website);
  for (const extra of p.basicExtra || []) basic(extra.key, extra.value, { alt: extra.alt });

  const dateFact = (base, i, label, key, d, group, entry) => add({ id: `${base}${i}.${key}`, group, key: `${label}${i + 1}${key}`,
    value: fmtDate(d, p.dateStyle, p.present), date: dateKey(d), entry });
  (p.education || []).forEach((e, i) => {
    const entry = `education:${i}`, g = "教育背景", n = i + 1;
    add({ id: `education${i}.学校`, group: g, key: `教育${n}学校`, value: e.school, alt: e.schoolAlt, entry, anchor: true });
    add({ id: `education${i}.专业`, group: g, key: `教育${n}专业`, value: e.major, alt: e.majorAlt, entry });
    add({ id: `education${i}.学历`, group: g, key: `教育${n}学历`, value: e.degree, alt: e.degreeAlt, entry });
    dateFact("education", i, "教育", "开始时间", e.start, g, entry);
    dateFact("education", i, "教育", "结束时间", e.end, g, entry);
    if (e.gpa) add({ id: `education${i}.GPA`, group: g, key: `教育${n}GPA`, value: e.gpa, entry });
    if (e.rank) add({ id: `education${i}.专业排名`, group: g, key: `教育${n}专业排名`, value: e.rank, entry });
  });
  (p.work || []).forEach((w, i) => {
    const entry = `work:${i}`, g = p.workGroup, n = i + 1;
    add({ id: `work${i}.公司`, group: g, key: `${p.workKey}${n}公司`, value: w.company, alt: w.companyAlt, entry, anchor: true });
    add({ id: `work${i}.职位`, group: g, key: `${p.workKey}${n}职位`, value: w.title, alt: w.titleAlt, entry });
    dateFact("work", i, p.workKey, "开始时间", w.start, g, entry);
    dateFact("work", i, p.workKey, "结束时间", w.end, g, entry);
    (w.facts || []).forEach((fact, k) => add({ id: `work${i}.工作内容${k + 1}`, group: g, key: `${p.workKey}${n}工作内容${k + 1}`, value: fact, entry }));
  });
  const projectLike = (list, base, group) => (list || []).forEach((x, i) => {
    const entry = `${base}:${i}`, label = ENTRY_LABEL[base], n = i + 1;
    add({ id: `${base}${i}.名称`, group, key: `${label}${n}名称`, value: x.name, alt: x.nameAlt, entry, anchor: true });
    if (x.role) add({ id: `${base}${i}.角色`, group, key: `${label}${n}角色`, value: x.role, entry });
    if (x.start) dateFact(base, i, label, "开始时间", x.start, group, entry);
    if (x.end) dateFact(base, i, label, "结束时间", x.end, group, entry);
    (x.facts || []).forEach((fact, k) => add({ id: `${base}${i}.描述${k ? k + 1 : ""}`, group, key: `${label}${n}描述${k ? k + 1 : ""}`, value: fact, entry }));
  });
  projectLike(p.projects, "project", "项目经历");
  projectLike(p.research, "research", "科研经历");
  (p.campus || []).forEach((c, i) => {
    const entry = `campus:${i}`, g = "校园经历", n = i + 1;
    add({ id: `campus${i}.组织`, group: g, key: `校园${n}组织`, value: c.org, entry, anchor: true });
    add({ id: `campus${i}.职务`, group: g, key: `校园${n}职务`, value: c.role, entry });
    dateFact("campus", i, "校园", "开始时间", c.start, g, entry);
    dateFact("campus", i, "校园", "结束时间", c.end, g, entry);
  });
  (p.papers || []).forEach((paper, i) => {
    const entry = `paper:${i}`, g = "论文", n = i + 1;
    add({ id: `paper${i}.标题`, group: g, key: `论文${n}标题`, value: paper.title, entry, anchor: true });
    if (paper.venue) add({ id: `paper${i}.期刊`, group: g, key: `论文${n}期刊`, value: paper.venue, entry });
    if (paper.year) add({ id: `paper${i}.发表年份`, group: g, key: `论文${n}发表年份`, value: String(paper.year), date: String(paper.year), entry });
  });
  (p.patents || []).forEach((patent, i) => {
    add({ id: `patent${i}.标题`, group: "专利", key: `专利${i + 1}标题`, value: patent.title });
    if (patent.number) add({ id: `patent${i}.申请号`, group: "专利", key: `专利${i + 1}申请号`, value: patent.number });
  });
  (p.awards || []).forEach((a, i) => add({ id: `奖励.奖励${i + 1}`, group: "奖励", key: `奖励${i + 1}`, value: a.name, alt: a.alt }));
  (p.skills || []).filter((s) => s.fact !== false).forEach((s) => add({ id: `技能.${s.label}`, group: "技能", key: s.key || s.label, value: s.value, alt: s.alt }));
  (p.certificates || []).forEach((c, i) => add({ id: `证书.证书${i + 1}`, group: "证书", key: `证书${i + 1}`, value: c }));

  const entries = { education: 0, work: 0, project: 0, research: 0, campus: 0, paper: 0 };
  for (const f of facts) if (f.entry) {
    const [type, index] = f.entry.split(":");
    entries[type] = Math.max(entries[type], Number(index) + 1);
  }
  const ids = facts.map((f) => f.id);
  const dup = ids.find((x, i) => ids.indexOf(x) !== i);
  if (dup) throw new Error(`${id}: 事实 id 重复 ${dup}`);
  return { id, description, facts, entries, distractors: p.distractors || [] };
}

// ---- 学术简历（贴着 6 万字上限的那两份）----
const AC = {
  methodEn: ["Graph Neural Networks", "Contrastive Learning", "Federated Optimization", "Sparse Attention", "Diffusion Models", "Causal Inference",
    "Reinforcement Learning", "Knowledge Distillation", "Bayesian Optimization", "Meta-Learning", "Self-Supervised Pretraining", "Low-Rank Adaptation",
    "Spectral Clustering", "Variational Inference", "Neural Architecture Search", "Mixture-of-Experts Routing", "Retrieval-Augmented Generation",
    "Temporal Point Processes", "Differential Privacy", "Hypergraph Embedding"],
  taskEn: ["Traffic Forecasting", "Medical Image Segmentation", "Code Search", "Sequential Recommendation", "Anomaly Detection", "Text-to-SQL",
    "Protein Structure Prediction", "Power Load Forecasting", "Fraud Detection", "Few-Shot Classification", "Entity Linking", "Remote Sensing Change Detection",
    "Speech Enhancement", "Open-Domain Question Answering", "Molecular Property Prediction", "Query Optimization", "Log Parsing", "Point Cloud Registration",
    "Crop Yield Estimation", "Session-Based Search"],
  titleEn: ["{M} for {T}", "Towards Robust {T} with {M}", "Revisiting {M} in {T}", "Scalable {T} via {M}", "{M} for {T} under Distribution Shift",
    "Efficient {T} with {M} on Edge Devices", "A Study of {M} for Multilingual {T}", "Interpretable {T} through {M}"],
  methodZh: ["图神经网络", "对比学习", "联邦优化", "稀疏注意力", "扩散模型", "因果推断", "强化学习", "知识蒸馏", "贝叶斯优化", "元学习", "自监督预训练", "低秩适配"],
  taskZh: ["交通流量预测", "医学图像分割", "代码检索", "序列推荐", "异常检测", "电力负荷预测", "欺诈识别", "遥感变化检测", "语音增强", "开放域问答", "分子性质预测", "日志解析"],
  titleZh: ["基于{M}的{T}方法研究", "面向{T}的{M}模型", "{M}在{T}中的应用", "一种融合{M}的{T}框架", "{T}中{M}的鲁棒性分析"],
  venueEn: ["Journal of Example Computing", "Transactions on Sample Intelligent Systems", "Proceedings of the Fictional Conference on Machine Learning (FCML)",
    "Proceedings of the Placeholder Symposium on Data Engineering (PSDE)", "Example Letters on Signal Processing", "Annals of Hypothetical Informatics"],
  venueZh: ["示例计算机学报", "虚构软件学报", "样例自动化学报", "演示电子学报"],
  coauthor: ["Wang Y.", "Li M.", "Zhang H.", "Liu J.", "Chen X.", "Yang L.", "Zhao Q.", "Wu T.", "Zhou K.", "Xu F.", "Sun R.", "Hu B.", "Guo D.", "He W."],
  fund: ["国家自然科学基金示例项目", "示例省自然科学基金", "虚构市科技计划项目", "样例企业横向合作项目", "示范重点研发计划课题"],
};

/** 贴着长度上限的学术简历：papers 篇论文、projects 个科研项目，其余条数固定。 */
export function academicPerson(r, { papers, projects, patents = 16, awards = 24, talks = 50, students: students_ = 24, highlights: highlights_ = 10, selfName = "Ma C." }) {
  const titles = new Set();
  const title = (zh) => {
    for (;;) {
      const t = zh
        ? r.pick(AC.titleZh).replace("{M}", r.pick(AC.methodZh)).replace("{T}", r.pick(AC.taskZh))
        : r.pick(AC.titleEn).replace("{M}", r.pick(AC.methodEn)).replace("{T}", r.pick(AC.taskEn));
      if (!titles.has(t)) { titles.add(t); return t; }
    }
  };
  const paperList = [];
  for (let i = 0; i < papers; i++) {
    const zh = r.next() < 0.22;
    const year = 2026 - Math.floor((i / papers) * 12);
    const authors = r.take(AC.coauthor, r.int(2, 7));
    authors.splice(r.int(0, authors.length), 0, `${selfName}*`);
    const vol = r.int(8, 52), issue = r.int(1, 12), from = r.int(1, 900);
    paperList.push({ title: title(zh), venue: zh ? r.pick(AC.venueZh) : r.pick(AC.venueEn), year, authors: authors.join(", "),
      tail: `${vol}(${issue}): ${from}–${from + r.int(8, 18)}. DOI: 10.0000/ex.${year}.${String(1000 + i).padStart(5, "0")}` });
  }
  const research = [];
  for (let i = 0; i < projects; i++) {
    const y = 2025 - Math.floor((i / projects) * 10);
    let name;
    do name = `面向${r.pick(AC.taskZh)}的${r.pick(AC.methodZh)}关键技术研究`; while (titles.has(name));
    titles.add(name);
    research.push({ name, role: i % 3 === 0 ? "主持" : "参与",
      start: ym(`${y}.01`), end: i < 3 ? "present" : ym(`${y + r.int(1, 3)}.12`), fund: r.pick(AC.fund), no: `000000${String(r.int(1000, 9999))}`, money: r.int(10, 300),
      desc: `围绕${r.pick(AC.taskZh)}中的${r.pick(AC.methodZh)}问题，研究数据稀缺和分布漂移条件下的建模方法，完成原型系统并在 ${r.int(2, 9)} 家合作单位试用。`
        + `项目提出的${r.pick(AC.methodZh)}改进方案在 ${r.int(3, 8)} 个公开数据集上验证有效，培养研究生 ${r.int(2, 6)} 名，发表论文 ${r.int(3, 12)} 篇。` });
  }
  const patentList = Array.from({ length: patents }, (_, i) => ({ title: `一种基于${r.pick(AC.methodZh)}的${r.pick(AC.taskZh)}方法及系统`, number: `CN000000${String(100000 + i * 7919).slice(0, 6)}.${i % 10}` }))
    .filter((p, i, list) => list.findIndex((q) => q.title === p.title) === i);
  const awardList = Array.from({ length: awards }, (_, i) => {
    const y = 2025 - i % 10;
    return { name: `${y} 年${r.pick(["示例省科学技术进步奖", "虚构学会青年科技奖", "样例大学优秀教学成果奖", "示范期刊年度优秀论文奖", "演示学会自然科学奖"])}${r.pick(["一等奖", "二等奖", "三等奖", ""])}（排名第 ${i % 5 + 1}）` };
  }).filter((a, i, list) => list.findIndex((b) => b.name === a.name) === i);
  const talkList = Array.from({ length: talks }, () => {
    const y = r.int(2017, 2026);
    return `${y}.${String(r.int(1, 12)).padStart(2, "0")}  ${r.pick(["虚构计算机大会", "示例人工智能论坛", "Fictional Workshop on Graph Learning", "样例数据科学研讨会", "Placeholder Summit on Trustworthy AI"])}，特邀报告：${title(r.next() < 0.5)}`;
  });
  const students = Array.from({ length: students_ }, (_, i) => `${2026 - (i % 8)} 届${r.pick(["硕士", "硕士", "博士"])}研究生 ${r.pick(["王", "李", "张", "刘", "陈"])}同学：论文《${title(true)}》，毕业去向：${r.pick(["示例科技有限公司", "虚构网络有限公司", "攻读博士学位", "样例数据技术有限公司", "高校任教"])}`);
  const highlights = paperList.slice(0, highlights_).map((paper) => `《${paper.title}》（${paper.year}）：针对${r.pick(AC.taskZh)}中标注稀缺、分布漂移的问题，提出基于${r.pick(AC.methodZh)}的${r.pick(["统一框架", "两阶段方法", "轻量化模型", "可解释方法"])}，`
    + `在 ${r.int(3, 9)} 个基准上取得当时最好结果，被引用 ${r.int(20, 400)} 次，相关代码已开源并被 ${r.int(2, 30)} 个下游项目使用。`);
  return { papers: paperList, research, patents: patentList, awards: awardList, talks: talkList, students, highlights };
}

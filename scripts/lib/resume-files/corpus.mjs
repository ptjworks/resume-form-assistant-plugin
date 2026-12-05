// 简历文件跑分语料的清单：每份简历的种子、版式、文件格式和人。
// scripts/gen-resume-files.mjs 按这张表生成 tests/fixtures/resume-files/ 下的文件和标准答案。
import { academicPerson, job, project, seeded, ym, zhName } from "./people.mjs";

const zh = (extra) => ({ lang: "zh", dateStyle: "dot", rangeSep: " – ", present: "至今", workGroup: "实习经历", workKey: "实习", ...extra });
const en = (extra) => ({ lang: "en", dateStyle: "en", rangeSep: " – ", present: "Present", workGroup: "实习经历", workKey: "实习", ...extra });
const edu = (school, major, degree, start, end, more = {}) => ({ school, major, degree, start: ym(start), end: ym(end),
  degreeAlt: { 本科: ["学士"], 硕士: ["硕士研究生"], 博士: ["博士研究生"] }[degree], ...more });
const award = (name, date) => ({ name, ...(date ? { date: ym(date) } : {}) });

// 学术简历：near / over 两份同一个人、同一种版式，只差论文和项目的条数。
function academic(r, { phoneNo, ...tune }) {
  const a = academicPerson(r, { ...tune, selfName: "Ma L." });
  return {
    ...zh({ workGroup: "工作经历", workKey: "工作" }),
    name: "马立人", gender: "男", phone: `138 0000 00${phoneNo}`, email: "ma.liren@example.com", city: "示例市虚构区", intent: "副教授（人工智能方向）",
    education: [edu("虚构理工大学", "计算机科学与技术", "博士", "2014.09", "2019.06"), edu("示例大学", "软件工程", "硕士", "2011.09", "2014.06"), edu("样例师范大学", "数学与应用数学", "本科", "2007.09", "2011.06")],
    work: [
      { company: "青山虚构大学 计算机学院", title: "副教授、硕士生导师", start: ym("2021.07"), end: "present", facts: [],
        bullets: ["主讲本科生《机器学习》《数据结构》，研究生《图学习专题》", "指导硕士研究生 14 名，其中 3 人获国家奖学金"] },
      { company: "演示科技大学 人工智能研究院", title: "博士后", start: ym("2019.07"), end: ym("2021.06"), facts: [],
        bullets: ["合作导师：周教授；从事图神经网络与时空数据挖掘研究"] },
    ],
    research: a.research, papers: a.papers, patents: a.patents, awards: a.awards,
    skills: [{ label: "研究方向", value: "图学习、时空数据挖掘、可信机器学习" }, { label: "编程", value: "Python、PyTorch、C++" }],
    extra: [
      { label: "代表性成果简介", items: a.highlights },
      { label: "学术报告", items: a.talks },
      { label: "研究生培养", items: a.students },
      { label: "学术服务", items: ["示例计算机学报、虚构软件学报 审稿人", "FCML 2024–2026 程序委员会委员", "示例省人工智能学会 青年工作委员会 委员"] },
      { label: "教学与指导", items: ["2022–2026 主讲《机器学习》（本科，每年约 120 人）", "2023–2026 主讲《图学习专题》（研究生）", "指导本科毕业设计 21 人，2 人获校级优秀毕业设计"] },
    ],
  };
}

export const CORPUS = [
  {
    id: "01-zh-single", format: "pdf", layout: "single", options: { font: "yahei" }, seed: 101,
    description: "单栏中文校招简历，微软雅黑，标题和日期用 flex 排在一行：最干净的基线",
    person: (r) => ({
      ...zh(), name: zhName(r), gender: "男", birth: { value: "2003.08", date: "2003-08" }, phone: "138 0000 0031", email: "campus.zhou@example.com",
      city: "示例市虚构区", politics: "共青团员", intent: "后端开发工程师",
      education: [edu("长江示例大学", "软件工程", "本科", "2022.09", "2026.06", { gpa: "3.62/4.0", rank: "8/126", courses: "数据结构、操作系统、计算机网络、数据库系统" })],
      work: [job(r, "飞鱼虚构科技有限公司", "后端开发实习生", "2025.06", "2025.09", "backend", 3, 2), job(r, "样例数据技术有限公司", "数据分析实习生", "2024.07", "2024.09", "data", 2, 1)],
      projects: [project(r, "高并发秒杀系统", "后端负责人", "2025.03", "2025.05"), project(r, "校园二手书交易平台", "项目负责人", "2023.10", "2024.01")],
      campus: [{ org: "长江示例大学计算机协会", role: "技术部部长", start: ym("2023.09"), end: ym("2024.06"), desc: "组织 6 次技术分享，带领 12 名干事维护社团网站" }],
      awards: [award("国家励志奖学金", "2024.10"), award("示例杯程序设计竞赛 省级二等奖", "2024.05"), award("校级一等奖学金", "2023.10")],
      skills: [{ label: "编程语言", value: "Java、Go、Python、SQL" }, { label: "框架与工具", value: "Spring Boot、MySQL、Redis、Kafka、Docker" }, { label: "英语", value: "CET-6 568分" }],
    }),
  },
  {
    id: "02-zh-sidebar", format: "pdf", layout: "sidebarGrid", options: { font: "noto" }, seed: 202,
    description: "两栏：左侧深色侧栏放联系方式、技能、证书、奖项（grid，DOM 里侧栏在前），思源黑体（部首码位），中文年月写法",
    person: (r) => ({
      ...zh({ dateStyle: "zh", rangeSep: " - " }), name: "高一鸣", gender: "男", phone: "138 0000 0032", email: "gao.yiming@example.com",
      city: "长安示例区", intent: "算法工程师（推荐方向）",
      education: [edu("龙门示范大学", "人工智能", "硕士", "2023.09", "2026.06", { gpa: "3.78/4.0" }), edu("黄河样例大学", "数据科学与大数据技术", "本科", "2019.09", "2023.06", { rank: "5/96" })],
      work: [job(r, "青龙样例智能有限公司", "推荐算法实习生", "2025.06", "2025.10", "algo", 3, 2), job(r, "门户示例网络有限公司", "数据挖掘实习生", "2024.07", "2024.09", "data", 3, 2)],
      research: [{ name: "面向长尾商品的序列推荐方法研究", role: "核心成员", start: ym("2024.03"), end: "present",
        desc: "提出长尾感知的对比学习目标，在 3 个公开数据集上 NDCG@10 平均提升 4.2%，相关成果投稿 FCML", facts: ["NDCG@10 平均提升 4.2%"] }],
      papers: [{ title: "Long-Tail Aware Contrastive Learning for Sequential Recommendation", venue: "Proceedings of the Fictional Conference on Machine Learning (FCML)", year: 2025, authors: "Gao Y.*, Li M., Wang Y." }],
      projects: [project(r, "电商评论情感分析系统", "独立完成", "2023.02", "2023.05")],
      awards: [award("研究生一等学业奖学金"), award("示例省大学生数学建模竞赛一等奖")],
      skills: [{ label: "编程", value: "Python、PyTorch、Spark、SQL" }, { label: "算法", value: "推荐系统、对比学习、图神经网络" }, { label: "英语", value: "CET-6 590分" }],
      certificates: ["计算机技术与软件专业技术资格（中级）"],
    }),
  },
  {
    id: "03-zh-builder-float", format: "pdf", layout: "builderFloat", seed: 303,
    options: { font: "noto", watermark: "简历模板来源：样例简历网 www.example.com/tpl/2045", qr: "扫码查看我的作品集", photo: "请在此处粘贴一寸证件照" },
    description: "网页简历生成器式：日期 float:right（PDF 里整页日期跑到页首）、图标、技能条带百分比、二维码说明、水印，思源黑体",
    person: (r) => ({
      ...zh({ rangeSep: " - " }), name: zhName(r), gender: "女", phone: "138 0000 0033", email: "builder.033@example.com", city: "高新样例区",
      intent: "产品经理（校招）",
      education: [edu("高新虚构学院", "市场营销", "本科", "2022.09", "2026.06", { gpa: "3.51/4.0" })],
      work: [job(r, "一页样例教育科技有限公司", "产品经理实习生", "2025.07", "2025.10", "product", 3, 2),
        job(r, "马良虚构文化传媒有限公司", "新媒体运营实习生", "2025.01", "2025.03", "marketing", 3, 2),
        job(r, "示范银行股份有限公司", "零售业务实习生", "2024.07", "2024.08", "data", 2, 1)],
      projects: [project(r, "校园新媒体矩阵运营", "负责人", "2024.03", "2024.12"), project(r, "图书馆座位预约小程序", "产品负责人", "2023.09", "2023.12")],
      campus: [{ org: "高新虚构学院学生会", role: "宣传部副部长", start: ym("2023.09"), end: ym("2024.06"), desc: "负责学生会公众号排版与活动海报" },
        { org: "青年志愿者协会", role: "志愿者", start: ym("2022.10"), end: ym("2023.06"), desc: "参与社区助老志愿服务 60 小时" }],
      awards: [award("校级优秀学生干部", "2024.06"), award("示例杯营销策划大赛 三等奖", "2024.04"), award("二等学业奖学金", "2023.10")],
      skills: [{ label: "办公软件", value: "Excel、PowerPoint、Visio", display: "Excel、PowerPoint、Visio　■■■■□ 80%" },
        { label: "设计工具", value: "Axure、Figma、墨刀", display: "Axure、Figma、墨刀　■■■□□ 60%" },
        { label: "数据分析", value: "SQL、Python 基础", display: "SQL、Python 基础　■■■□□ 60%" }],
      // 水印「简历模板来源：样例简历网 …」：前缀和网站名分开抄进字段都算混入干扰文字。
      distractors: ["简历模板来源", "样例简历网", "扫码查看我的作品集", "请在此处粘贴一寸证件照"],
    }),
  },
  {
    id: "04-zh-table", format: "pdf", layout: "tablePdf", options: { font: "simsun" }, seed: 404,
    description: "表格简历（常见 Word 表格模板的样子直接打成 PDF）：标签格 + 内容格，照片格跨行，宋体，含身份证号、籍贯、政治面貌",
    person: (r) => ({
      ...zh({ dateStyle: "slash", rangeSep: "—" }), name: zhName(r), gender: "女", birth: { value: "2004年3月", date: "2004-03" }, politics: "中共党员",
      hometown: "虚构省样例市", idNumber: "000000200403150026", phone: "138 0000 0034", email: "table.034@example.com", city: "示例市虚构区", intent: "审计助理",
      education: [edu("示范财经大学", "会计学", "本科", "2022.09", "2026.06", { gpa: "3.85/4.0", rank: "3/210" })],
      work: [job(r, "演示证券有限责任公司", "投资研究实习生", "2025.07", "2025.09", "finance", 3, 2), job(r, "高见示例咨询有限公司", "审计实习生", "2025.01", "2025.02", "finance", 2, 1)],
      projects: [project(r, "企业财务舞弊识别研究", "负责人", "2024.09", "2025.03")],
      awards: [award("国家奖学金", "2024.10"), award("示例省会计技能大赛 一等奖", "2024.05"), award("优秀共青团员", "2023.05")],
      skills: [{ label: "专业技能", value: "Excel 数据透视、Wind、Python 基础" }, { label: "语言能力", value: "CET-6 601分" }],
      certificates: ["初级会计专业技术资格", "证券从业资格"],
      summary: "做事细致，熟悉审计底稿与财务报表分析，能适应出差。",
    }),
  },
  {
    id: "05-zh-multipage", format: "pdf", layout: "multipage", seed: 505,
    options: (p) => ({ font: "deng", header: `${p.name} · ${p.intent} · ${p.phone}` }),
    description: "社招三页，等线（部首码位），Chromium 页眉页脚每页都打（姓名、电话、页码），经历跨页断开",
    person: (r) => ({
      ...zh({ dateStyle: "dash", rangeSep: " ~ ", workGroup: "工作经历", workKey: "工作" }), name: "马长青", gender: "男", phone: "138 0000 0035",
      email: "ma.changqing@example.com", city: "高新样例区", intent: "高级后端工程师 / 技术经理",
      summary: "九年后端开发经验，其中三年带 8 人团队。熟悉高并发交易系统、消息队列和分布式事务，主导过两次核心系统重构；重视工程质量，推动团队建立代码评审和故障复盘制度。",
      work: [job(r, "长风示例信息技术有限公司", "技术经理", "2022.03", "present", "backend", 6, 2),
        job(r, "门户示例网络有限公司", "高级后端工程师", "2019.07", "2022.02", "backend", 6, 2),
        job(r, "虚构网络有限公司", "后端工程师", "2017.07", "2019.06", "backend", 5, 2),
        job(r, "示例科技有限公司", "开发实习生", "2016.07", "2016.12", "backend", 3, 1)],
      projects: [project(r, "高并发秒杀系统", "架构负责人", "2023.03", "2023.11"), project(r, "长江流域水质监测平台", "后端负责人", "2020.05", "2021.04"),
        project(r, "一站式门户网站改版", "技术负责人", "2018.02", "2018.09")],
      education: [edu("金陵演示大学", "计算机科学与技术", "硕士", "2014.09", "2017.06"), edu("示例大学", "软件工程", "本科", "2010.09", "2014.06")],
      skills: [{ label: "语言", value: "Java、Go、Python" }, { label: "中间件", value: "Kafka、RocketMQ、Redis、Elasticsearch" }, { label: "数据库", value: "MySQL、TiDB、PostgreSQL" },
        { label: "管理", value: "敏捷开发、OKR、技术面试官" }],
      certificates: ["系统架构设计师（高级）", "PMP 项目管理专业人士"],
    }),
  },
  {
    id: "06-en-single", format: "pdf", layout: "enSingle", options: { font: "calibri" }, seed: 606,
    description: "英文单栏校招简历：Sep 2024 这类英文日期、大写加字距的节标题、两端对齐加断字",
    person: (r) => ({
      ...en(), name: "Avery Lin", phone: "+86 138 0000 0036", phoneAlt: ["138 0000 0036"], email: "avery.lin@example.com", city: "Sampletown, Exampleland",
      website: "https://example.com/avery", intent: "Software Engineer (New Grad)",
      education: [edu("University of Exampleton", "Computer Science", "Bachelor of Science", "2022.09", "2026.06", { degreeAlt: ["本科", "学士", "B.Sc."], gpa: "3.86/4.00" })],
      work: [job(r, "Example Cloud Systems Ltd.", "Software Engineering Intern", "2025.06", "2025.09", "en", 3, 2), job(r, "Sample Analytics Inc.", "Data Engineering Intern", "2024.06", "2024.08", "en", 3, 1)],
      projects: [project(r, "Smart Campus Navigator", "Team Lead", "2025.01", "2025.05"), project(r, "Open Course Recommender", "Solo Project", "2024.02", "2024.04")],
      awards: [award("Dean's List (six semesters)"), award("Exampleton Hackathon, First Place")],
      skills: [{ label: "Languages", key: "编程语言", value: "Python, Java, TypeScript, SQL" }, { label: "Tools", key: "工具", value: "Docker, Kubernetes, PostgreSQL, Git" }],
    }),
  },
  {
    id: "07-en-two-column", format: "pdf", layout: "enSidebarRight", seed: 707,
    options: { font: "georgia", languages: ["English (fluent)", "Mandarin (native)"] },
    description: "英文两栏：右侧栏 position:absolute（PDF 里排到最后），左边是日期一栏 + 内容一栏的时间轴，September 2019 这类长月份",
    person: (r) => ({
      ...en({ dateStyle: "enlong", workGroup: "工作经历", workKey: "工作" }), name: "Morgan Example", phone: "138 0000 0037", email: "morgan.example@example.com",
      city: "Placeholder City", website: "https://example.com/morgan", intent: "Senior Data Engineer",
      work: [job(r, "Example Cloud Systems Ltd.", "Senior Data Engineer", "2022.04", "present", "en", 4, 2), job(r, "Placeholder Robotics Co.", "Data Engineer", "2019.08", "2022.03", "en", 4, 2),
        job(r, "Demo Labs", "Analytics Intern", "2017.06", "2017.09", "en", 2, 1)],
      education: [edu("Sampletown Institute of Technology", "Data Science", "Master of Science", "2016.09", "2018.06", { degreeAlt: ["硕士", "Master"] }),
        edu("Placeholder State University", "Statistics", "Bachelor of Science", "2012.09", "2016.06", { degreeAlt: ["本科", "学士"] })],
      skills: [{ label: "Data", key: "数据", value: "Spark, Flink, Airflow, dbt" }, { label: "Cloud", key: "云平台", value: "Kubernetes, Terraform, S3-compatible storage" }],
      certificates: ["Example Certified Cloud Architect", "Placeholder Data Professional"],
      awards: [award("Engineering Excellence Award 2023")],
    }),
  },
  {
    id: "08-mixed-zh-en", format: "pdf", layout: "single", options: { font: "mixed" }, seed: 808,
    description: "中英混排：节标题中英双写，公司、职位、学校都带英文名，+86 带横线的手机号",
    person: (r) => ({
      ...zh({ lang: "mixed", rangeSep: " - " }), name: "林晓雨 Xiaoyu Lin", nameAlt: ["林晓雨", "Xiaoyu Lin"], gender: "女", phone: "+86 138-0000-0038", phoneAlt: ["138-0000-0038"],
      email: "xiaoyu.lin@example.com", city: "示例市虚构区 Example District", intent: "Data Analyst 数据分析师", intentAlt: ["Data Analyst", "数据分析师"],
      education: [edu("样例师范大学 Sample Normal University", "统计学 Statistics", "本科", "2022.09", "2026.06", { schoolAlt: ["样例师范大学", "Sample Normal University"],
        majorAlt: ["统计学", "Statistics"], degreeAlt: ["学士", "Bachelor"], gpa: "3.72/4.0" })],
      work: [job(r, "Example Cloud Systems Ltd.（示例云系统有限公司）", "Data Analyst Intern 数据分析实习生", "2025.06", "2025.09", "data", 3, 2,
        { companyAlt: ["Example Cloud Systems Ltd.", "示例云系统有限公司"], titleAlt: ["Data Analyst Intern", "数据分析实习生"] }),
      job(r, "Sample Analytics Inc.（样例分析公司）", "BI Intern 商业智能实习生", "2024.07", "2024.09", "data", 2, 1,
        { companyAlt: ["Sample Analytics Inc.", "样例分析公司"], titleAlt: ["BI Intern", "商业智能实习生"] })],
      projects: [project(r, "城市共享单车调度分析", "Team Lead 组长", "2024.10", "2025.01"), project(r, "门店销量预测模型", "Modeling 建模", "2024.03", "2024.06")],
      awards: [award("Meritorious Winner, Example Mathematical Contest in Modeling"), award("校级一等奖学金 First-Class Scholarship")],
      skills: [{ label: "Tools 工具", key: "工具", value: "SQL, Python (pandas), Tableau, Excel" }, { label: "Languages 语言", key: "语言", value: "IELTS 7.5，普通话（母语）" }],
    }),
  },
  {
    id: "09-academic-near-limit", format: "pdf", layout: "academic", options: (p) => ({ font: "times", extra: p.extra }), seed: 909,
    description: "学术简历贴着 6 万字上限：上百篇论文、几十个科研项目、专利、奖项、报告，页眉页脚，小字号",
    tune: { papers: 214, projects: 40, talks: 70, highlights: 14 },
    person: (r, tune) => academic(r, { ...tune, phoneNo: "39" }),
  },
  {
    id: "10-academic-over-limit", format: "pdf", layout: "academic", options: (p) => ({ font: "times", extra: p.extra }), seed: 909,
    description: "同一个人、同一种版式，比上限多一点：产品应当拦下不发",
    tune: { papers: 222, projects: 41, talks: 70, highlights: 14 },
    person: (r, tune) => academic(r, { ...tune, phoneNo: "39" }),
  },
  {
    id: "11-scanned", format: "pdf", layout: "single", scan: true, options: { font: "yahei" }, seed: 1111,
    description: "扫描件：一页中文简历截图（灰、轻微倾斜、噪点）做成只有图片的 PDF，没有文字层",
    person: (r) => ({
      ...zh(), name: zhName(r), gender: "女", phone: "138 0000 0041", email: "scan.041@example.com", city: "样例市演示区", intent: "人力资源专员",
      education: [edu("样例师范大学", "人力资源管理", "本科", "2022.09", "2026.06", { gpa: "3.55/4.0" })],
      work: [job(r, "高见示例咨询有限公司", "招聘实习生", "2025.07", "2025.09", "product", 2, 1), job(r, "示例科技有限公司", "行政实习生", "2024.07", "2024.08", "marketing", 2, 1)],
      projects: [project(r, "校园新媒体矩阵运营", "成员", "2024.03", "2024.06")],
      awards: [award("校级三好学生", "2024.06"), award("二等奖学金", "2023.10")],
      skills: [{ label: "办公", value: "Excel、Word、PPT" }, { label: "证书", key: "证书", value: "人力资源管理师（四级）" }],
    }),
  },
  {
    id: "12-design-tool", format: "pdf", layout: "designTool", options: { font: "noto" }, seed: 1212,
    description: "设计工具导出式：grid 定位，DOM 按图层（标题、名称、日期、正文、侧栏）排，PDF 里的文字顺序和阅读顺序不一致，思源黑体",
    person: (r) => ({
      ...zh({ rangeSep: " - " }), name: "黄若曦", gender: "女", phone: "138 0000 0042", email: "huang.ruoxi@example.com", city: "长安示例区", intent: "用户研究 / 产品运营",
      education: [edu("青山虚构大学", "新闻学", "本科", "2022.09", "2026.06", { gpa: "3.66/4.0" })],
      work: [job(r, "马良虚构文化传媒有限公司", "内容运营实习生", "2025.06", "2025.09", "marketing", 3, 2), job(r, "一页样例教育科技有限公司", "用户研究实习生", "2024.12", "2025.03", "product", 3, 2)],
      projects: [project(r, "校园新媒体矩阵运营", "主编", "2024.03", "2024.12")],
      campus: [{ org: "青山虚构大学融媒体中心", role: "记者团团长", start: ym("2023.09"), end: ym("2024.07"), desc: "带领 20 人记者团完成校园新闻采写" }],
      awards: [award("全国大学生广告艺术大赛示例赛区 二等奖"), award("校级优秀学生")],
      skills: [{ label: "研究方法", value: "深度访谈、问卷设计、可用性测试" }, { label: "工具", value: "SPSS、Figma、剪映" }],
      certificates: ["CET-6", "普通话一级乙等"],
    }),
  },
  {
    id: "13-docx-table", format: "docx", layout: "docxTable", options: { blanks: ["民族", "健康状况"] }, seed: 1313,
    description: "经典中文 Word 表格简历：一张大表、照片格跨行、合并单元格，两个没填的格子还留着模板的占位提示",
    person: (r) => ({
      ...zh({ rangeSep: " - " }), name: zhName(r), gender: "男", birth: { value: "2003年11月", date: "2003-11" }, politics: "共青团员", hometown: "虚构省示例市",
      idNumber: "000000200311200017", phone: "138 0000 0043", email: "docx.043@example.com", city: "示例市虚构区", intent: "机械设计工程师",
      education: [edu("东方样例理工学院", "机械工程", "本科", "2022.09", "2026.06", { gpa: "3.48/4.0", rank: "12/150" })],
      work: [job(r, "长风示例信息技术有限公司", "机械设计实习生", "2025.07", "2025.09", "mech", 3, 2), job(r, "示例科技有限公司", "生产管理实习生", "2024.07", "2024.08", "mech", 2, 1)],
      projects: [project(r, "门店销量预测模型", "组员", "2024.03", "2024.06")],
      campus: [{ org: "东方样例理工学院机器人协会", role: "机械组组长", start: ym("2023.09"), end: ym("2024.06"), desc: "带队参加示例机器人大赛" }],
      awards: [award("示例机器人大赛 省级一等奖", "2024.08"), award("校级二等奖学金", "2023.10"), award("优秀团员", "2023.05")],
      skills: [{ label: "软件", value: "SolidWorks、AutoCAD、ANSYS" }, { label: "语言", value: "CET-4 520分" }],
      certificates: ["机械制图员（中级）", "全国计算机二级"],
      summary: "动手能力强，熟悉机械制图标准，愿意到生产一线。",
      distractors: ["单击或点击此处输入文字"],
    }),
  },
  {
    id: "14-docx-textbox", format: "docx", layout: "docxTextbox", options: { anchorAwardsInWork: 0 }, seed: 1414,
    description: "Word 文本框侧栏：联系方式和技能在浮动文本框里（Word 的存法，带 VML 备用），荣誉文本框锚在第一段实习的要点里",
    person: (r) => ({
      ...zh({ dateStyle: "zh", rangeSep: " - " }), name: zhName(r), gender: "女", birth: { value: "2004年1月", date: "2004-01" }, phone: "138 0000 0044",
      email: "textbox.044@example.com", city: "样例市演示区", intent: "前端开发工程师",
      education: [edu("演示科技大学", "软件工程", "本科", "2022.09", "2026.06", { gpa: "3.70/4.0" })],
      work: [job(r, "飞鱼虚构科技有限公司", "前端开发实习生", "2025.06", "2025.09", "frontend", 3, 2), job(r, "门户示例网络有限公司", "测试开发实习生", "2024.07", "2024.09", "backend", 2, 1)],
      projects: [project(r, "一站式门户网站改版", "前端负责人", "2025.02", "2025.05"), project(r, "图书馆座位预约小程序", "前端开发", "2023.10", "2024.01")],
      campus: [{ org: "演示科技大学开源社", role: "社长", start: ym("2023.09"), end: ym("2024.06"), desc: "组织校内开源贡献月活动" }],
      awards: [award("示例杯前端设计大赛 一等奖"), award("校级优秀学生")],
      skills: [{ label: "前端", value: "TypeScript、React、Vue、Vite" }, { label: "后端", value: "Node.js、MySQL" }, { label: "英语", value: "CET-6 548分" }],
      certificates: ["全国计算机等级考试三级"],
    }),
  },
  {
    id: "15-docx-header", format: "docx", layout: "docxHeader", seed: 1515,
    description: "Word 社招两页：姓名、电话、邮箱、城市只写在页眉里，页脚是页码；正文用右对齐制表位排日期",
    person: (r) => ({
      ...zh({ rangeSep: " - ", workGroup: "工作经历", workKey: "工作" }), name: zhName(r), phone: "138 0000 0045", email: "header.045@example.com", city: "样例市演示区",
      intent: "数据分析经理",
      summary: "六年数据分析经验，熟悉电商和本地生活业务，擅长指标体系搭建和实验分析，带过 4 人分析小组。",
      work: [job(r, "样例数据技术有限公司", "数据分析经理", "2023.04", "present", "data", 4, 2), job(r, "门户示例网络有限公司", "高级数据分析师", "2020.07", "2023.03", "data", 4, 2),
        job(r, "示范银行股份有限公司", "数据分析师", "2019.07", "2020.06", "data", 3, 1)],
      projects: [project(r, "门店销量预测模型", "负责人", "2024.02", "2024.08"), project(r, "城市共享单车调度分析", "核心成员", "2021.03", "2021.09")],
      education: [edu("示范财经大学", "统计学", "硕士", "2016.09", "2019.06")],
      skills: [{ label: "分析工具", value: "SQL、Python、R、Tableau" }, { label: "方法", value: "因果推断、A/B 实验、时间序列预测" }, { label: "管理", value: "需求排期、跨团队协作" }],
      certificates: ["CDA 数据分析师二级"],
    }),
  },
  {
    id: "16-docx-en", format: "docx", layout: "docxEn", seed: 1616,
    description: "英文 Word：自动编号的要点、右对齐制表位的日期，技能那一节分两栏",
    person: (r) => ({
      ...en({ workGroup: "工作经历", workKey: "工作" }), name: "Riley Sample", phone: "138 0000 0046", email: "riley.sample@example.com", city: "Exampleville",
      website: "https://example.com/riley",
      summary: "Backend engineer with four years of experience in payments and data platforms; enjoys turning flaky pipelines into boring ones.",
      work: [job(r, "Placeholder Robotics Co.", "Backend Engineer", "2023.02", "present", "en", 4, 2), job(r, "Fictional Bank plc", "Software Engineer", "2021.07", "2023.01", "en", 3, 2)],
      projects: [project(r, "Realtime Bus Tracker", "Maintainer", "2022.05", "2022.12")],
      education: [edu("University of Exampleton", "Software Engineering", "Master of Engineering", "2019.09", "2021.06", { degreeAlt: ["硕士", "Master"] }),
        edu("Placeholder State University", "Computer Science", "Bachelor of Science", "2015.09", "2019.06", { degreeAlt: ["本科", "学士"] })],
      awards: [award("Fictional Bank Innovation Award 2022"), award("Graduate Research Fellowship, University of Exampleton")],
      skills: [{ label: "Languages", key: "编程语言", value: "Go, Java, Python" }, { label: "Data", key: "数据", value: "PostgreSQL, Kafka, ClickHouse" }, { label: "Ops", key: "运维", value: "Kubernetes, Terraform, Grafana" }],
    }),
  },
  {
    id: "17-docx-nested", format: "docx", layout: "docxNested", options: { checkboxes: [[true, "接受调剂 Open to other roles"], [false, "需要住宿 Need housing"]] }, seed: 1717,
    description: "中英混排的 Word 表格：教育那一格里套一张小表、合并单元格、勾选框内容控件",
    person: (r) => ({
      ...zh({ lang: "mixed", dateStyle: "dash", rangeSep: " ~ " }), name: "周可馨", gender: "女", phone: "138 0000 0047", email: "zhou.kexin@example.com",
      intent: "管培生 Management Trainee", intentAlt: ["管培生", "Management Trainee"],
      education: [edu("示范财经大学", "金融学", "本科", "2022.09", "2026.06"), edu("University of Exampleton", "Finance (Exchange)", "交换生", "2024.09", "2025.01", { degreeAlt: ["Exchange"] })],
      work: [job(r, "示范银行股份有限公司", "管培生实习生", "2025.06", "2025.08", "finance", 3, 2), job(r, "马良虚构文化传媒有限公司", "市场实习生", "2024.07", "2024.08", "marketing", 2, 1)],
      projects: [project(r, "黄金价格波动预测", "组长", "2024.03", "2024.06")],
      awards: [award("示例商业案例大赛 冠军"), award("一等奖学金 First-Class Scholarship")],
      skills: [{ label: "语言 Languages", key: "语言", value: "English (CET-6 612), 粤语" }, { label: "工具 Tools", key: "工具", value: "Excel VBA, Wind, Python" }],
    }),
  },
  {
    id: "18-docx-textbox-drawingml", format: "docx", layout: "docxTextbox", options: { anchorAwardsInWork: 0, vml: false }, seed: 1818,
    description: "和 14 同一种文本框侧栏，但文本框只按 DrawingML 存、没有 VML 备用（有的工具这样存）：mammoth 读不到，联系方式、技能、荣誉整块丢",
    person: (r) => ({
      ...zh({ dateStyle: "dot", rangeSep: " - " }), name: zhName(r), gender: "男", birth: { value: "2003.08", date: "2003-08" }, phone: "138 0000 0048",
      email: "drawingml.048@example.com", city: "示例市虚构区", intent: "数据分析师",
      education: [edu("东方样例理工学院", "数据科学与大数据技术", "本科", "2021.09", "2025.06", { gpa: "3.62/4.0" })],
      work: [job(r, "样例数据技术有限公司", "数据分析实习生", "2024.07", "2024.12", "data", 3, 2), job(r, "示例科技有限公司", "运营实习生", "2023.07", "2023.09", "marketing", 2, 1)],
      projects: [project(r, "城市共享单车调度分析", "组长", "2024.03", "2024.06")],
      awards: [award("示例数据分析大赛 二等奖"), award("校级优秀毕业生")],
      skills: [{ label: "数据", value: "SQL、Python、Tableau" }, { label: "英语", value: "CET-6 521分" }],
      certificates: ["全国计算机等级考试二级"],
    }),
  },
];

/** 按清单生成 person（同一个种子每次一样）。 */
export function personOf(spec) {
  return spec.person(seeded(spec.seed), spec.tune);
}

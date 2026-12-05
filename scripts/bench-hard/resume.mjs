// 难版填表语料的那一份密集简历（全部虚构）：3 段教育、3 段实习、2 段工作、6 个项目、论文、专利、奖项、证书、语言、技能。
// 手机号 138 0000 00xx、邮箱 @example.com、证件号以 000000 开头（末位按校验规则算出）。
// 格式和 tests/fixtures/fill-eval/resume.json 一样：profile 是桌面「我的信息」，template 是桌面解析简历得到的原始字段
// （「教育1学校」这种，还没按 semanticizeParsedFields 改名），siteAnswers 是按网站存过的回答。
// 故意没有的：政治面貌、曾用名、体重、重大疾病史、紧急联系人、家庭成员、期望薪资、是否服从调剂、亲属在本公司、微信、QQ。
// 经历按简历常见的写法倒序排（最近的在前），日期写法混着来，其中两段是英文月份。

// 18 位证件号的末位（GB 11643）。
export function idCheckDigit(first17) {
  const weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  const sum = [...first17].reduce((total, digit, index) => total + Number(digit) * weights[index], 0);
  return "10X98765432"[sum % 11];
}

const ID17 = "00000020000512002";
export const ID_NUMBER = `${ID17}${idCheckDigit(ID17)}`;
export const PHONE = "13800000012";
export const EMAIL = "chengyining@example.com";

const DESC = {
  work1: "负责交易中台订单履约服务的设计与开发，主导把单体结算模块拆成 4 个 Go 微服务，接入 Kafka 异步对账，峰值吞吐从每秒 1.2 万单提升到 3.5 万单；牵头梳理 60 多个接口的幂等与重试策略，线上资损类故障从每季度 3 起降到 0 起；带 2 名新人完成灰度发布平台的权限改造。",
  work2: "参与企业协同办公产品的后端开发，负责审批流引擎和消息中心两个模块；用 Redis Stream 重写消息推送链路，消息延迟 P99 从 2.1 秒降到 380 毫秒；为审批流设计可视化配置的数据模型，支撑 200 多家客户的自定义流程；编写单元测试，把核心模块覆盖率从 41% 提升到 78%。",
  intern1: "在平台研发部参与云原生日志平台建设，用 Go 开发日志采集 Agent 的限流与断点续传功能，单机采集能力提升 40%；编写 Kubernetes Operator 自动扩缩采集节点，接入 300 多个业务服务；整理压测报告和运维手册。",
  intern2: "在数据中台组负责离线数仓的 ETL 开发，用 Spark SQL 重构 18 张核心宽表的加工逻辑，日批耗时从 5 小时缩短到 2 小时；搭建数据质量校验规则 120 余条，提前发现上游字段口径变更 6 次。",
  intern3: "Assisted the research team with factor back-testing in Python; cleaned 10 years of A-share daily data and wrote a report on momentum factor decay.",
  proj1: "面向中小商户的分布式任务调度系统，支持 Cron、依赖编排和失败重试。负责调度核心与执行器通信协议设计，基于 etcd 实现选主与任务分片，单集群稳定调度 5 万个任务；用 Prometheus 和 Grafana 搭建监控大盘。",
  proj2: "研究生课题：基于图神经网络的微服务故障根因定位。构建服务调用拓扑与指标时序的异构图，提出时空注意力聚合方法，在公开数据集上 Top-3 准确率达到 87.6%，相关成果整理成论文投稿。",
  proj3: "校园二手交易小程序后端，负责商品、订单和即时消息模块，采用 Spring Boot 和 MySQL，用 Redis 缓存热门商品列表，上线一学期注册用户 4200 人。",
  proj4: "开源贡献：为一个 Go 语言的轻量级 RPC 框架实现连接池与熔断中间件，提交 9 个合并请求，其中熔断器被选入 v1.6 正式版本。",
  proj5: "本科毕业设计：基于深度学习的车牌识别系统，使用 YOLO 检测加 CRNN 识别，在自建数据集上识别准确率 96.2%，毕业设计获评校级优秀。",
  proj6: "数学建模竞赛项目：城市共享单车调度优化，建立需求预测与车辆调度的混合整数规划模型，负责建模与 Python 求解。",
  campus1: "组织迎新晚会和学院科技节，协调 30 多名干事分工，负责赞助洽谈与预算，活动参与人数超过 1500 人。",
  campus2: "负责算法协会每周的周赛出题与讲评，整理题解 80 余篇，带领 12 名同学参加程序设计竞赛。"
};

export const DESCRIPTIONS = DESC;

export const RESUME = {
  _note: "难版填表语料（scripts/bench-hard/generate.mjs 生成，种子见 pages.json）的虚构资料。格式同 tests/fixtures/fill-eval/resume.json。手机号 138 0000 00xx、邮箱 @example.com、证件号以 000000 开头（末位按校验规则算出），人名、单位、学校都是编的。",
  profile: {
    values: {
      name: "程以宁",
      namePinyin: "CHENG YINING",
      gender: "女",
      ethnicity: "汉族",
      marital: "未婚",
      idType: "居民身份证",
      idNumber: ID_NUMBER,
      height: "168",
      health: "健康",
      nativeProvince: "浙江省",
      nativeCity: "绍兴市",
      nativeCounty: "诸暨市",
      hukouProvince: "江苏省",
      hukouCity: "南京市",
      hukouCounty: "鼓楼区",
      hukouType: "城镇",
      examProvince: "浙江省",
      examCity: "绍兴市",
      homeAddress: "浙江省绍兴市诸暨市暨阳街道望云路 18 号",
      currentAddress: "江苏省南京市鼓楼区宁海路 122 号",
      phone: PHONE,
      email: EMAIL,
      highestEducation: "硕士研究生",
      highestDegree: "硕士",
      studyMode: "全日制",
      graduation: "2024-06",
      classRank: "前 10%",
      studentCadre: "是",
      doubleDegree: "否",
      upgrade: "否",
      highSchool: "暨阳第一高级中学",
      language: "英语",
      languageLevel: "CET-6",
      languageScore: "586",
      computerLevel: "全国计算机等级考试二级",
      skills: "Go、Python、Java、SQL、Kubernetes、Kafka、PyTorch、Spark",
      expectedCity: "上海",
      availableDate: "2027-01",
      awards: "2023 年研究生国家奖学金；2020 年全国大学生数学建模竞赛省级一等奖"
    },
    family: [],
    custom: [
      { key: "获取招聘信息渠道", value: "公司官网" },
      { key: "是否接受出差", value: "是" },
      { key: "是否接受外派", value: "可以接受短期外派" },
      { key: "目前年薪", value: "28 万元" },
      { key: "个人博客", value: "chengyining.example.com" }
    ]
  },
  template: [
    { group: "基本信息", key: "出生日期", value: "2000-05-12" },
    { group: "基本信息", key: "求职意向", value: "后端开发工程师" },
    { group: "基本信息", key: "兴趣爱好", value: "长跑、围棋、摄影" },
    // 教育背景：硕士、交换、本科（倒序）。硕士写一段起止，交换是英文月份，本科开始、结束分开写。
    { group: "教育背景", key: "教育1学校", value: "南屿大学" },
    { group: "教育背景", key: "教育1学院", value: "软件学院" },
    { group: "教育背景", key: "教育1专业", value: "软件工程" },
    { group: "教育背景", key: "教育1学历", value: "硕士研究生" },
    { group: "教育背景", key: "教育1学位", value: "工学硕士" },
    { group: "教育背景", key: "教育1时间", value: "2021.09-2024.06" },
    { group: "教育背景", key: "教育1GPA", value: "3.81/4.0" },
    { group: "教育背景", key: "教育1导师", value: "宋维钧" },
    { group: "教育背景", key: "教育2学校", value: "Westmere University" },
    { group: "教育背景", key: "教育2专业", value: "Computer Science" },
    { group: "教育背景", key: "教育2学历", value: "交换生" },
    { group: "教育背景", key: "教育2时间", value: "Feb 2023 - Jun 2023" },
    { group: "教育背景", key: "教育3学校", value: "江淮工业大学" },
    { group: "教育背景", key: "教育3学院", value: "计算机与信息学院" },
    { group: "教育背景", key: "教育3专业", value: "计算机科学与技术" },
    { group: "教育背景", key: "教育3学历", value: "本科" },
    { group: "教育背景", key: "教育3学位", value: "工学学士" },
    { group: "教育背景", key: "教育3开始时间", value: "2017年9月" },
    { group: "教育背景", key: "教育3结束时间", value: "2021年6月" },
    { group: "教育背景", key: "教育3GPA", value: "3.62/4.0" },
    { group: "教育背景", key: "教育3排名", value: "前 15%" },
    // 工作经历：现在这一份在前。
    { group: "工作经历", key: "工作1公司", value: "上海衡远网络科技有限公司" },
    { group: "工作经历", key: "工作1部门", value: "交易中台" },
    { group: "工作经历", key: "工作1职位", value: "后端开发工程师" },
    { group: "工作经历", key: "工作1时间", value: "2025年9月 - 至今" },
    { group: "工作经历", key: "工作1内容", value: DESC.work1 },
    { group: "工作经历", key: "工作2公司", value: "苏州启明软件有限公司" },
    { group: "工作经历", key: "工作2部门", value: "协同办公事业部" },
    { group: "工作经历", key: "工作2职位", value: "软件开发工程师" },
    { group: "工作经历", key: "工作2时间", value: "2024/07-2025/08" },
    { group: "工作经历", key: "工作2内容", value: DESC.work2 },
    // 实习经历：2023、2022、2020。第二段开始、结束分开写，第三段是英文。
    { group: "实习经历", key: "实习1公司", value: "杭州云栖数智科技有限公司" },
    { group: "实习经历", key: "实习1部门", value: "平台研发部" },
    { group: "实习经历", key: "实习1职位", value: "后端开发实习生" },
    { group: "实习经历", key: "实习1时间", value: "2023.07-2023.10" },
    { group: "实习经历", key: "实习1地点", value: "杭州" },
    { group: "实习经历", key: "实习1内容", value: DESC.intern1 },
    { group: "实习经历", key: "实习2公司", value: "南京紫金信息服务有限公司" },
    { group: "实习经历", key: "实习2部门", value: "数据中台组" },
    { group: "实习经历", key: "实习2职位", value: "数据开发实习生" },
    { group: "实习经历", key: "实习2开始时间", value: "2022-07" },
    { group: "实习经历", key: "实习2结束时间", value: "2022-10" },
    { group: "实习经历", key: "实习2内容", value: DESC.intern2 },
    { group: "实习经历", key: "实习3公司", value: "上海澄观咨询有限公司" },
    { group: "实习经历", key: "实习3职位", value: "量化研究实习生" },
    { group: "实习经历", key: "实习3时间", value: "Jul 2020 - Aug 2020" },
    { group: "实习经历", key: "实习3内容", value: DESC.intern3 },
    // 项目经历：6 个，倒序。
    { group: "项目经历", key: "项目1名称", value: "分布式任务调度平台" },
    { group: "项目经历", key: "项目1角色", value: "核心开发者" },
    { group: "项目经历", key: "项目1时间", value: "2025.03-2025.11" },
    { group: "项目经历", key: "项目1描述", value: DESC.proj1 },
    { group: "项目经历", key: "项目2名称", value: "微服务故障根因定位研究" },
    { group: "项目经历", key: "项目2角色", value: "课题负责人" },
    { group: "项目经历", key: "项目2时间", value: "2022年10月 - 2024年3月" },
    { group: "项目经历", key: "项目2描述", value: DESC.proj2 },
    { group: "项目经历", key: "项目3名称", value: "校园二手交易小程序" },
    { group: "项目经历", key: "项目3角色", value: "后端负责人" },
    { group: "项目经历", key: "项目3开始时间", value: "2022-03" },
    { group: "项目经历", key: "项目3结束时间", value: "2022-06" },
    { group: "项目经历", key: "项目3描述", value: DESC.proj3 },
    { group: "项目经历", key: "项目4名称", value: "轻量级 RPC 框架开源贡献" },
    { group: "项目经历", key: "项目4角色", value: "贡献者" },
    { group: "项目经历", key: "项目4时间", value: "2021.11-2022.02" },
    { group: "项目经历", key: "项目4描述", value: DESC.proj4 },
    { group: "项目经历", key: "项目5名称", value: "基于深度学习的车牌识别系统" },
    { group: "项目经历", key: "项目5角色", value: "独立完成" },
    { group: "项目经历", key: "项目5时间", value: "2020.12-2021.05" },
    { group: "项目经历", key: "项目5描述", value: DESC.proj5 },
    { group: "项目经历", key: "项目6名称", value: "共享单车调度优化建模" },
    { group: "项目经历", key: "项目6角色", value: "建模与求解" },
    { group: "项目经历", key: "项目6时间", value: "2020.09-2020.09" },
    { group: "项目经历", key: "项目6描述", value: DESC.proj6 },
    // 校园经历
    { group: "校园经历", key: "校园1组织", value: "计算机与信息学院学生会" },
    { group: "校园经历", key: "校园1职务", value: "副主席" },
    { group: "校园经历", key: "校园1时间", value: "2018.09-2019.06" },
    { group: "校园经历", key: "校园1描述", value: DESC.campus1 },
    { group: "校园经历", key: "校园2组织", value: "南屿大学算法协会" },
    { group: "校园经历", key: "校园2职务", value: "会长" },
    { group: "校园经历", key: "校园2时间", value: "2022.03-2023.01" },
    { group: "校园经历", key: "校园2描述", value: DESC.campus2 },
    // 论文、专利
    { group: "论文", key: "论文1标题", value: "基于时空图注意力的微服务故障根因定位方法" },
    { group: "论文", key: "论文1期刊", value: "计算机工程与应用" },
    { group: "论文", key: "论文1发表年份", value: "2024" },
    { group: "论文", key: "论文1作者排序", value: "第一作者" },
    { group: "论文", key: "论文2标题", value: "Graph-Based Anomaly Propagation Analysis for Cloud Services" },
    { group: "论文", key: "论文2期刊", value: "International Workshop on Cloud Reliability" },
    { group: "论文", key: "论文2发表年份", value: "2023" },
    { group: "论文", key: "论文2作者排序", value: "第二作者" },
    { group: "专利", key: "专利1标题", value: "一种微服务调用链异常定位方法及系统" },
    { group: "专利", key: "专利1申请号", value: "CN2023104455667" },
    { group: "专利", key: "专利1状态", value: "实质审查中" },
    // 奖励
    { group: "奖励", key: "奖励1名称", value: "研究生国家奖学金" },
    { group: "奖励", key: "奖励1时间", value: "2023-10" },
    { group: "奖励", key: "奖励1级别", value: "国家级" },
    { group: "奖励", key: "奖励2名称", value: "南屿大学优秀研究生干部" },
    { group: "奖励", key: "奖励2时间", value: "2022-12" },
    { group: "奖励", key: "奖励2级别", value: "校级" },
    { group: "奖励", key: "奖励3名称", value: "中国大学生程序设计竞赛区域赛银奖" },
    { group: "奖励", key: "奖励3时间", value: "2019-11" },
    { group: "奖励", key: "奖励3级别", value: "国家级" },
    { group: "奖励", key: "奖励4名称", value: "全国大学生数学建模竞赛省级一等奖" },
    { group: "奖励", key: "奖励4时间", value: "2020-11" },
    { group: "奖励", key: "奖励4级别", value: "省级" },
    { group: "奖励", key: "奖励5名称", value: "江淮工业大学一等学业奖学金" },
    { group: "奖励", key: "奖励5时间", value: "2019-10" },
    { group: "奖励", key: "奖励5级别", value: "校级" },
    { group: "奖励", key: "奖励6名称", value: "江淮工业大学优秀毕业生" },
    { group: "奖励", key: "奖励6时间", value: "2021-06" },
    { group: "奖励", key: "奖励6级别", value: "校级" },
    // 证书
    { group: "证书", key: "证书1名称", value: "软件设计师（中级）" },
    { group: "证书", key: "证书1时间", value: "2021-12" },
    { group: "证书", key: "证书2名称", value: "CKA 认证 Kubernetes 管理员" },
    { group: "证书", key: "证书2时间", value: "2025-05" },
    { group: "证书", key: "证书3名称", value: "大学英语六级" },
    { group: "证书", key: "证书3时间", value: "2018-12" },
    { group: "证书", key: "证书4名称", value: "全国计算机等级考试二级" },
    { group: "证书", key: "证书4时间", value: "2018-03" },
    { group: "证书", key: "证书5名称", value: "机动车驾驶证 C1" },
    { group: "证书", key: "证书5时间", value: "2019-08" },
    // 语言、技能
    { group: "技能", key: "语言1语种", value: "英语" },
    { group: "技能", key: "语言1证书", value: "IELTS" },
    { group: "技能", key: "语言1成绩", value: "7.5" },
    { group: "技能", key: "语言2语种", value: "日语" },
    { group: "技能", key: "语言2证书", value: "JLPT N2" },
    { group: "技能", key: "编程语言", value: "Go、Python、Java、SQL" },
    { group: "自我评价", key: "自我评价", value: "两年后端研发经验，熟悉高并发交易系统与云原生基础设施；做事有条理，重视代码质量和线上稳定性，乐于分享和带新人。" }
  ],
  siteAnswers: [
    { key: "是否同意背景调查", value: "同意" },
    { key: "最快到岗时间说明", value: "离职交接约一个月" }
  ]
};

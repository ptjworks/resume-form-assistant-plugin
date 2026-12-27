import { test } from "node:test";
import assert from "node:assert/strict";
import { buildRequest, charLength, mergeRawParsedSegments, mergeSegmentsToGroups, shouldStopRemainingSegments, splitResumeText } from "./parse-resume.ts";
import { CHUNK_THRESHOLD_CHARS, MAX_USER_CHARS } from "./parse-limits.ts";

test("未超过分段阈值时保持单段原样返回", () => {
  const shortText = "张三\r\n教育背景\r\n示例大学 本科 2019.09-2023.06";
  const chunks = splitResumeText(shortText);
  assert.equal(chunks.length, 1);
  assert.equal(chunks[0].index, 0);
  assert.equal(chunks[0].text, shortText);
  assert.equal(chunks[0].charCount, charLength(shortText));

  const exactLimit = "字".repeat(CHUNK_THRESHOLD_CHARS);
  assert.equal(splitResumeText(exactLimit).length, 1);
});

test("超过阈值时优先按章节标题、日期区间和空行边界分段，并在续段补上章节标题", () => {
  const edu = [
    "张三",
    "手机：13800000001  邮箱：zhangsan@example.com",
    "教育背景",
    "示例大学 计算机科学与技术 本科 2016.09-2020.06",
    "主修数据结构、操作系统与分布式系统，成绩专业前 5%。",
  ].join("\n");
  const work1 = [
    "甲公司  后端工程师  2020.07 - 2022.06",
    "负责订单与支付核心链路架构重构，支撑双十一峰值流量并把接口延迟降低 40%。",
  ].join("\n");
  const work2 = [
    "乙公司  高级工程师  2022.07 - 至今",
    "主导搜索与推荐在线服务稳定性治理，推动多活容灾和链路压测自动化落地。",
  ].join("\n");
  const text = `${edu}\n工作经历\n${work1}\n${work2}`;

  // targetChars=130：首段应在「工作经历」标题处切开；「工作经历」内两条经历再按日期区间切开，续段补上「工作经历」。
  const chunks = splitResumeText(text, { thresholdChars: 120, targetChars: 130 });
  assert.equal(chunks.length, 3);
  assert.ok(chunks[0].text.includes("示例大学"));
  assert.equal(chunks[0].text.includes("工作经历"), false);
  assert.ok(chunks[1].text.startsWith("工作经历\n甲公司"));
  assert.equal(chunks[1].text.includes("乙公司"), false);
  assert.ok(chunks[2].text.startsWith("工作经历\n乙公司"));
  for (const chunk of chunks) {
    assert.ok(chunk.charCount <= 130, `第 ${chunk.index} 段超长：${chunk.charCount}`);
  }
});

test("纯日期行紧跟公司名时，从公司名那一行之前切分，不把公司和日期拆开", () => {
  const text = [
    "工作经历",
    "甲示例科技有限公司  资深研发",
    "2019.07 - 2021.06",
    "负责基础组件研发与线上性能调优工作，覆盖三十余个核心业务服务。",
    "乙虚构网络有限公司  技术专家",
    "2021.07 - 至今",
    "负责多云调度平台设计与交付，团队规模十五人，支撑百万级容器调度。",
  ].join("\n");

  const chunks = splitResumeText(text, { thresholdChars: 80, targetChars: 90 });
  assert.equal(chunks.length, 2);
  assert.equal(chunks[0].text.includes("乙虚构网络有限公司"), false);
  assert.ok(chunks[1].text.startsWith("工作经历\n乙虚构网络有限公司  技术专家\n2021.07 - 至今"));
});

test("无标题无日期时退回空行边界；无换行的超长文本也按单次上限切分", () => {
  const para = (tag: string) => `${tag}：${"负责研发交付。".repeat(12)}`;
  const byBlank = [para("第一段"), para("第二段"), para("第三段")].join("\n\n");
  const blankChunks = splitResumeText(byBlank, { thresholdChars: 120, targetChars: 130 });
  assert.equal(blankChunks.length, 3);
  assert.ok(blankChunks[0].text.startsWith("第一段"));
  assert.ok(blankChunks[1].text.startsWith("第二段"));
  assert.ok(blankChunks[2].text.startsWith("第三段"));

  // 无任何换行、超过 6 万字的纯长文本：每段加上请求前缀都不能超过 MAX_USER_CHARS，且不截断代理对。
  const wall = "简历正文。".repeat(13_000) + "😀".repeat(500);
  const wallChunks = splitResumeText(wall);
  assert.ok(wallChunks.length >= 4);
  for (const chunk of wallChunks) {
    const userChars = charLength(buildRequest(chunk.text).user);
    assert.ok(userChars <= MAX_USER_CHARS, `用户内容 ${userChars} 超过 ${MAX_USER_CHARS}`);
    assert.equal(chunk.text.includes("\uFFFD"), false);
  }
  assert.equal(wallChunks.map((c) => c.text).join("").length, wall.length);
});

test("合并多段结果：基本信息只取第一段，忽略后续段页眉页脚带出的基本信息", () => {
  const seg0 = [
    { group: "基本信息", key: "姓名", value: "马立人" },
    { group: "基本信息", key: "手机", value: "138 0000 0039" },
    { group: "教育背景", key: "教育1学校", value: "虚构理工大学" },
  ];
  const seg1 = [
    { group: "基本信息", key: "姓名", value: "马立人（页眉）" },
    { group: "基本信息", key: "邮箱", value: "footer@example.com" },
    { group: "论文", key: "论文1标题", value: "第一篇论文" },
  ];
  const merged = mergeRawParsedSegments([seg0, seg1]);
  const basic = merged.filter((f) => f.group === "基本信息");
  assert.deepEqual(basic, [
    { group: "基本信息", key: "姓名", value: "马立人" },
    { group: "基本信息", key: "手机", value: "138 0000 0039" },
  ]);
  assert.deepEqual(
    merged.filter((f) => f.group === "论文"),
    [{ group: "论文", key: "论文1标题", value: "第一篇论文" }],
  );
});

test("合并多段结果：跨段重复经历去重并补全字段，不同经历顺延编号", () => {
  const seg0 = [
    { group: "工作经历", key: "工作1公司", value: "甲科技有限公司" },
    { group: "工作经历", key: "工作1职位", value: "后端工程师" },
    { group: "工作经历", key: "工作1开始时间", value: "2020.07" },
    { group: "工作经历", key: "工作2公司", value: "乙网络有限公司" },
    { group: "工作经历", key: "工作2职位", value: "架构师" },
    { group: "工作经历", key: "工作2开始时间", value: "2022.07" },
    { group: "论文", key: "论文1标题", value: "基于图神经网络的方法研究" },
    { group: "论文", key: "论文1期刊", value: "示例计算机学报" },
    { group: "论文", key: "论文1发表年份", value: "2025" },
  ];
  const seg1 = [
    // 与 seg0 的工作2重复，但补充了工作内容
    { group: "工作经历", key: "工作1公司", value: "乙网络有限公司" },
    { group: "工作经历", key: "工作1职位", value: "架构师" },
    { group: "工作经历", key: "工作1开始时间", value: "2022年7月" },
    { group: "工作经历", key: "工作1工作内容", value: "负责核心网关重构" },
    // 新的工作经历：应顺延为 工作3
    { group: "工作经历", key: "工作2公司", value: "丙数据有限公司" },
    { group: "工作经历", key: "工作2职位", value: "实习生" },
    // 与 seg0 论文1 重复（格式略有空格差异）
    { group: "论文", key: "论文1标题", value: "基于 图神经网络 的方法研究" },
    { group: "论文", key: "论文1发表年份", value: "2025" },
    // 新论文：应顺延为 论文2
    { group: "论文", key: "论文2标题", value: "面向日志解析的低秩适配框架" },
    { group: "论文", key: "论文2期刊", value: "演示电子学报" },
    { group: "论文", key: "论文2发表年份", value: "2026" },
  ];

  const merged = mergeRawParsedSegments([seg0, seg1]);
  assert.deepEqual(
    merged.filter((f) => f.group === "工作经历"),
    [
      { group: "工作经历", key: "工作1公司", value: "甲科技有限公司" },
      { group: "工作经历", key: "工作1职位", value: "后端工程师" },
      { group: "工作经历", key: "工作1开始时间", value: "2020.07" },
      { group: "工作经历", key: "工作2公司", value: "乙网络有限公司" },
      { group: "工作经历", key: "工作2职位", value: "架构师" },
      { group: "工作经历", key: "工作2开始时间", value: "2022.07" },
      { group: "工作经历", key: "工作2工作内容", value: "负责核心网关重构" },
      { group: "工作经历", key: "工作3公司", value: "丙数据有限公司" },
      { group: "工作经历", key: "工作3职位", value: "实习生" },
    ],
  );
  assert.deepEqual(
    merged.filter((f) => f.group === "论文"),
    [
      { group: "论文", key: "论文1标题", value: "基于图神经网络的方法研究" },
      { group: "论文", key: "论文1期刊", value: "示例计算机学报" },
      { group: "论文", key: "论文1发表年份", value: "2025" },
      { group: "论文", key: "论文2标题", value: "面向日志解析的低秩适配框架" },
      { group: "论文", key: "论文2期刊", value: "演示电子学报" },
      { group: "论文", key: "论文2发表年份", value: "2026" },
    ],
  );
});

test("同校不同学历、同公司不同时间段不会被误判为重复经历", () => {
  const seg0 = [
    { group: "教育背景", key: "教育1学校", value: "示例大学" },
    { group: "教育背景", key: "教育1学历", value: "硕士" },
    { group: "教育背景", key: "教育1开始时间", value: "2020.09" },
    { group: "工作经历", key: "工作1公司", value: "示例科技" },
    { group: "工作经历", key: "工作1职位", value: "后端工程师" },
    { group: "工作经历", key: "工作1开始时间", value: "2023.07" },
  ];
  const seg1 = [
    { group: "教育背景", key: "教育1学校", value: "示例大学" },
    { group: "教育背景", key: "教育1学历", value: "本科" },
    { group: "教育背景", key: "教育1开始时间", value: "2016.09" },
    { group: "工作经历", key: "工作1公司", value: "示例科技" },
    { group: "工作经历", key: "工作1职位", value: "实习生" },
    { group: "工作经历", key: "工作1开始时间", value: "2022.07" },
  ];

  const merged = mergeRawParsedSegments([seg0, seg1]);
  assert.equal(merged.filter((f) => f.group === "教育背景" && f.key.endsWith("学历")).length, 2);
  assert.equal(merged.filter((f) => f.group === "工作经历" && f.key.endsWith("职位")).length, 2);

  const groups = mergeSegmentsToGroups([seg0, seg1]);
  assert.equal(groups.find((g) => g.name === "教育背景")?.fields.length, 6);
  assert.equal(groups.find((g) => g.name === "工作经历")?.fields.length, 6);
});

test("简单编号条目（奖励、证书）跨段去重并顺延编号", () => {
  const seg0 = [
    { group: "奖励", key: "奖励1", value: "国家奖学金" },
    { group: "奖励", key: "奖励2", value: "优秀毕业生" },
  ];
  const seg1 = [
    { group: "奖励", key: "奖励1", value: "优秀毕业生" },
    { group: "奖励", key: "奖励2", value: "挑战杯一等奖" },
  ];
  const merged = mergeRawParsedSegments([seg0, seg1]);
  assert.deepEqual(merged, [
    { group: "奖励", key: "奖励1", value: "国家奖学金" },
    { group: "奖励", key: "奖励2", value: "优秀毕业生" },
    { group: "奖励", key: "奖励3", value: "挑战杯一等奖" },
  ]);
});

test("普通字段与经历内部字段均按「字段名+值」去重，同值不同名的字段不丢", () => {
  const seg0 = [
    { group: "技能", key: "英语水平", value: "熟练" },
    { group: "个人情况", key: "出生地", value: "北京" },
    { group: "工作经历", key: "工作1公司", value: "示例科技有限公司" },
    { group: "工作经历", key: "工作1开始时间", value: "2024.01" },
  ];
  const seg1 = [
    // 同值不同字段名：必须保留
    { group: "技能", key: "日语水平", value: "熟练" },
    // 同名同值（仅大小写和空白不同）：去重
    { group: "技能", key: "英语 水平", value: " 熟练 " },
    // 同值不同字段名：必须保留
    { group: "个人情况", key: "现居地", value: "北京" },
    // 同一段经历内「结束时间=2024.01」与「开始时间=2024.01」同值不同名：必须保留
    { group: "工作经历", key: "工作1公司", value: "示例科技有限公司" },
    { group: "工作经历", key: "工作1结束时间", value: "2024.01" },
  ];
  const merged = mergeRawParsedSegments([seg0, seg1]);
  assert.deepEqual(
    merged.filter((f) => f.group === "技能"),
    [
      { group: "技能", key: "英语水平", value: "熟练" },
      { group: "技能", key: "日语水平", value: "熟练" },
    ],
  );
  assert.deepEqual(
    merged.filter((f) => f.group === "个人情况"),
    [
      { group: "个人情况", key: "出生地", value: "北京" },
      { group: "个人情况", key: "现居地", value: "北京" },
    ],
  );
  assert.deepEqual(
    merged.filter((f) => f.group === "工作经历"),
    [
      { group: "工作经历", key: "工作1公司", value: "示例科技有限公司" },
      { group: "工作经历", key: "工作1开始时间", value: "2024.01" },
      { group: "工作经历", key: "工作1结束时间", value: "2024.01" },
    ],
  );
});

test("空的基本信息不占基本信息来源段，后续段里的真实姓名和联系方式正常保留", () => {
  const seg0 = [
    { group: "基本信息", key: "姓名", value: "" },
    { group: "基本信息", key: "手机", value: "   " },
    { group: "教育背景", key: "教育1学校", value: "示例大学" },
  ];
  const seg1 = [
    { group: "基本信息", key: "姓名", value: "马立人" },
    { group: "基本信息", key: "手机", value: "13800000039" },
  ];
  const seg2 = [
    { group: "基本信息", key: "姓名", value: "马立人（页眉重复）" },
  ];
  const merged = mergeRawParsedSegments([seg0, seg1, seg2]);
  assert.deepEqual(
    merged.filter((f) => f.group === "基本信息"),
    [
      { group: "基本信息", key: "姓名", value: "马立人" },
      { group: "基本信息", key: "手机", value: "13800000039" },
    ],
  );
});

test("同公司不同职位要求起止两头都有值且相等才合并；分开起止日期与合并日期区间可互相比对", () => {
  // 1. 同一公司、同一开始月份的两个职位（缺少结束时间）：不合并
  const onlyStart = mergeRawParsedSegments([
    [
      { group: "工作经历", key: "工作1公司", value: "甲科技有限公司" },
      { group: "工作经历", key: "工作1职位", value: "前端工程师" },
      { group: "工作经历", key: "工作1开始时间", value: "2022.01" },
    ],
    [
      { group: "工作经历", key: "工作1公司", value: "甲科技有限公司" },
      { group: "工作经历", key: "工作1职位", value: "全栈工程师" },
      { group: "工作经历", key: "工作1开始时间", value: "2022.01" },
    ],
  ]);
  assert.equal(onlyStart.filter((f) => f.key.endsWith("职位")).length, 2);

  // 2. 一边是分开的开始/结束时间，另一边是合并的时间区间「2022.01–2023.01」：起止两头都相等 -> 合并
  const matchedRange = mergeRawParsedSegments([
    [
      { group: "工作经历", key: "工作1公司", value: "甲科技有限公司" },
      { group: "工作经历", key: "工作1职位", value: "后端工程师" },
      { group: "工作经历", key: "工作1开始时间", value: "2022.01" },
      { group: "工作经历", key: "工作1结束时间", value: "2023.01" },
    ],
    [
      { group: "工作经历", key: "工作1公司", value: "甲科技有限公司" },
      { group: "工作经历", key: "工作1职位", value: "高级后端工程师" },
      { group: "工作经历", key: "工作1时间", value: "2022.01–2023.01" },
      { group: "工作经历", key: "工作1工作内容", value: "负责网关架构" },
    ],
  ]);
  assert.equal(matchedRange.filter((f) => f.key.endsWith("公司")).length, 1);
  assert.equal(matchedRange.some((f) => f.key === "工作1工作内容" && f.value === "负责网关架构"), true);

  // 3. 一边分开起止「2022.01 / 2023.01」，另一边合并区间「2020.01–2021.06」：起止冲突 -> 不合并
  const conflictRange = mergeRawParsedSegments([
    [
      { group: "工作经历", key: "工作1公司", value: "甲科技有限公司" },
      { group: "工作经历", key: "工作1职位", value: "后端工程师" },
      { group: "工作经历", key: "工作1开始时间", value: "2022.01" },
      { group: "工作经历", key: "工作1结束时间", value: "2023.01" },
    ],
    [
      { group: "工作经历", key: "工作1公司", value: "甲科技有限公司" },
      { group: "工作经历", key: "工作1职位", value: "后端工程师" },
      { group: "工作经历", key: "工作1时间", value: "2020.01–2021.06" },
    ],
  ]);
  assert.equal(conflictRange.filter((f) => f.key.endsWith("公司")).length, 2);
});

test("续段只有明细没有锚点时并入前一段最后一条同类经历，前一段无同类经历时独立编号", () => {
  const seg0 = [
    { group: "工作经历", key: "工作1公司", value: "甲公司" },
    { group: "工作经历", key: "工作1职位", value: "研发工程师" },
    { group: "工作经历", key: "工作2公司", value: "乙公司" },
    { group: "工作经历", key: "工作2职位", value: "架构师" },
    { group: "工作经历", key: "工作2工作内容", value: "负责交易核心系统" },
    { group: "论文", key: "论文1标题", value: "分布式图计算研究" },
  ];
  const seg1 = [
    // 无锚点（只有工作内容）：应并入 seg0 的工作2，不另编工作3
    { group: "工作经历", key: "工作1工作内容", value: "主导多活容灾与降本增效" },
    // 随后的有锚点工作：编成工作3
    { group: "工作经历", key: "工作2公司", value: "丙公司" },
    { group: "工作经历", key: "工作2职位", value: "技术专家" },
    // 论文无锚点（只有期刊名称和年份）：应并入 seg0 的论文1，不另编论文2
    { group: "论文", key: "论文1期刊名称", value: "示例计算机学报" },
    { group: "论文", key: "论文1发表年份", value: "2025" },
    // 前一段没有项目经历：无锚点项目仍独立编号为项目1，不丢数据
    { group: "项目经历", key: "项目1项目描述", value: "独立续段项目说明" },
  ];

  const merged = mergeRawParsedSegments([seg0, seg1]);
  const work = merged.filter((f) => f.group === "工作经历");
  assert.deepEqual(work, [
    { group: "工作经历", key: "工作1公司", value: "甲公司" },
    { group: "工作经历", key: "工作1职位", value: "研发工程师" },
    { group: "工作经历", key: "工作2公司", value: "乙公司" },
    { group: "工作经历", key: "工作2职位", value: "架构师" },
    { group: "工作经历", key: "工作2工作内容", value: "负责交易核心系统\n主导多活容灾与降本增效" },
    { group: "工作经历", key: "工作3公司", value: "丙公司" },
    { group: "工作经历", key: "工作3职位", value: "技术专家" },
  ]);
  assert.deepEqual(
    merged.filter((f) => f.group === "论文"),
    [
      { group: "论文", key: "论文1标题", value: "分布式图计算研究" },
      { group: "论文", key: "论文1期刊名称", value: "示例计算机学报" },
      { group: "论文", key: "论文1发表年份", value: "2025" },
    ],
  );
  assert.deepEqual(
    merged.filter((f) => f.group === "项目经历"),
    [{ group: "项目经历", key: "项目1项目描述", value: "独立续段项目说明" }],
  );
});

test("失败分段用空数组占位时，第 3 段无锚点描述不会跨过空段并进第 1 段经历，基本信息归属也不受影响", () => {
  const seg0 = [
    { group: "工作经历", key: "工作1公司", value: "甲公司" },
    { group: "工作经历", key: "工作1工作内容", value: "第一段职责" },
  ];
  const seg2 = [
    { group: "基本信息", key: "姓名", value: "马立人" },
    { group: "工作经历", key: "工作1工作内容", value: "第三段续接描述" },
  ];
  const merged = mergeRawParsedSegments([seg0, [], seg2]);
  assert.deepEqual(
    merged.filter((f) => f.group === "工作经历"),
    [
      { group: "工作经历", key: "工作1公司", value: "甲公司" },
      { group: "工作经历", key: "工作1工作内容", value: "第一段职责" },
      { group: "工作经历", key: "工作2工作内容", value: "第三段续接描述" },
    ],
  );
  assert.deepEqual(
    merged.filter((f) => f.group === "基本信息"),
    [{ group: "基本信息", key: "姓名", value: "马立人" }],
  );

  // 第 1 段失败（空数组）、第 2 段带基本信息时，第 2 段正常作为基本信息来源段，第 3 段重复基本信息被跳过。
  const basicFromSecond = mergeRawParsedSegments([
    [],
    [{ group: "基本信息", key: "姓名", value: "李明" }],
    [{ group: "基本信息", key: "姓名", value: "李明（页眉）" }],
  ]);
  assert.deepEqual(basicFromSecond, [{ group: "基本信息", key: "姓名", value: "李明" }]);
});

test("简单编号条目跨段去重同时比对前缀和值，不同前缀同值不丢", () => {
  const seg0 = [
    { group: "获奖情况", key: "奖学金1", value: "一等奖" },
  ];
  const seg1 = [
    { group: "获奖情况", key: "竞赛奖1", value: "一等奖" },
    { group: "获奖情况", key: "奖学金1", value: "一等奖" },
    { group: "获奖情况", key: "奖学金2", value: "二等奖" },
  ];
  const merged = mergeRawParsedSegments([seg0, seg1]);
  assert.deepEqual(merged, [
    { group: "获奖情况", key: "奖学金1", value: "一等奖" },
    { group: "获奖情况", key: "竞赛奖1", value: "一等奖" },
    { group: "获奖情况", key: "奖学金2", value: "二等奖" },
  ]);
});

test("教育类将「学院」识别为锚点，不并进上一段的学校", () => {
  const seg0 = [
    { group: "教育背景", key: "教育1学校", value: "甲大学" },
    { group: "教育背景", key: "教育1专业", value: "计算机科学" },
  ];
  const seg1 = [
    { group: "教育背景", key: "教育1学院", value: "乙学院" },
    { group: "教育背景", key: "教育1专业", value: "应用数学" },
  ];
  const merged = mergeRawParsedSegments([seg0, seg1]);
  assert.deepEqual(merged, [
    { group: "教育背景", key: "教育1学校", value: "甲大学" },
    { group: "教育背景", key: "教育1专业", value: "计算机科学" },
    { group: "教育背景", key: "教育2学院", value: "乙学院" },
    { group: "教育背景", key: "教育2专业", value: "应用数学" },
  ]);
});

test("续段无锚点条目若职位或学历与上一段最后一条同类经历冲突则不合并，仅带描述仍可合并", () => {
  // 工作经历：上一段「甲公司 / 工程师」，下一段开头「会计 / 负责审计」→ 不并，单独成条。
  const workConflict = mergeRawParsedSegments([
    [
      { group: "工作经历", key: "工作1公司", value: "甲公司" },
      { group: "工作经历", key: "工作1职位", value: "工程师" },
    ],
    [
      { group: "工作经历", key: "工作1职位", value: "会计" },
      { group: "工作经历", key: "工作1工作内容", value: "负责审计" },
    ],
  ]);
  assert.deepEqual(workConflict, [
    { group: "工作经历", key: "工作1公司", value: "甲公司" },
    { group: "工作经历", key: "工作1职位", value: "工程师" },
    { group: "工作经历", key: "工作2职位", value: "会计" },
    { group: "工作经历", key: "工作2工作内容", value: "负责审计" },
  ]);

  // 教育经历：上一段「甲大学 / 本科」，下一段开头「硕士 / 机器学习」→ 学历冲突不并。
  const degreeConflict = mergeRawParsedSegments([
    [
      { group: "教育背景", key: "教育1学校", value: "甲大学" },
      { group: "教育背景", key: "教育1学历", value: "本科" },
    ],
    [
      { group: "教育背景", key: "教育1学历", value: "硕士" },
      { group: "教育背景", key: "教育1专业", value: "机器学习" },
    ],
  ]);
  assert.deepEqual(degreeConflict, [
    { group: "教育背景", key: "教育1学校", value: "甲大学" },
    { group: "教育背景", key: "教育1学历", value: "本科" },
    { group: "教育背景", key: "教育2学历", value: "硕士" },
    { group: "教育背景", key: "教育2专业", value: "机器学习" },
  ]);
});

test("跨段同类有锚点条目若年份不同（不限于论文）不合并，不同年份的同名奖项均保留", () => {
  const seg0 = [
    { group: "获奖经历", key: "奖励1名称", value: "国家奖学金" },
    { group: "获奖经历", key: "奖励1获奖年份", value: "2023" },
  ];
  const seg1 = [
    { group: "获奖经历", key: "奖励1名称", value: "国家奖学金" },
    { group: "获奖经历", key: "奖励1获奖年份", value: "2024" },
  ];
  const merged = mergeRawParsedSegments([seg0, seg1]);
  assert.deepEqual(merged, [
    { group: "获奖经历", key: "奖励1名称", value: "国家奖学金" },
    { group: "获奖经历", key: "奖励1获奖年份", value: "2023" },
    { group: "获奖经历", key: "奖励2名称", value: "国家奖学金" },
    { group: "获奖经历", key: "奖励2获奖年份", value: "2024" },
  ]);
});

test("提取年份时跳过开始年份/结束年份等边界字段，两段字段顺序相反的同一经历正常合并", () => {
  const seg0 = [
    { group: "工作经历", key: "工作1公司", value: "甲公司" },
    { group: "工作经历", key: "工作1开始年份", value: "2021" },
    { group: "工作经历", key: "工作1结束年份", value: "2023" },
  ];
  const seg1 = [
    { group: "工作经历", key: "工作1公司", value: "甲公司" },
    { group: "工作经历", key: "工作1结束年份", value: "2023" },
    { group: "工作经历", key: "工作1开始年份", value: "2021" },
    { group: "工作经历", key: "工作1工作内容", value: "负责核心平台开发" },
  ];
  const merged = mergeRawParsedSegments([seg0, seg1]);
  assert.deepEqual(merged, [
    { group: "工作经历", key: "工作1公司", value: "甲公司" },
    { group: "工作经历", key: "工作1开始年份", value: "2021" },
    { group: "工作经历", key: "工作1结束年份", value: "2023" },
    { group: "工作经历", key: "工作1工作内容", value: "负责核心平台开发" },
  ]);
});

test("续段开头连续两个同类无锚点块都并进上一段最后一条经历，不误并进更早一条", () => {
  const seg0 = [
    { group: "工作经历", key: "工作1公司", value: "甲公司" },
    { group: "工作经历", key: "工作1工作内容", value: "甲原有职责" },
    { group: "工作经历", key: "工作2公司", value: "乙公司" },
    { group: "工作经历", key: "工作2工作内容", value: "乙原有职责" },
  ];
  const seg1 = [
    { group: "工作经历", key: "工作1工作内容", value: "乙续接职责一" },
    { group: "工作经历", key: "工作2工作内容", value: "乙续接职责二" },
  ];
  const merged = mergeRawParsedSegments([seg0, seg1]);
  assert.deepEqual(merged, [
    { group: "工作经历", key: "工作1公司", value: "甲公司" },
    { group: "工作经历", key: "工作1工作内容", value: "甲原有职责" },
    { group: "工作经历", key: "工作2公司", value: "乙公司" },
    { group: "工作经历", key: "工作2工作内容", value: "乙原有职责\n乙续接职责一\n乙续接职责二" },
  ]);
});

test("遇到不支持的协议、400、额度不足或 529 时立即停止后续分段，单段超时/超长继续", () => {
  for (const code of [
    "AI_UNSUPPORTED_PROTOCOL",
    "AI_HTTP_400",
    "AI_HTTP_400_PARAM",
    "AI_HTTP_400_MODEL",
    "AI_HTTP_400_PROTOCOL",
    "AI_HTTP_402",
    "AI_HTTP_429",
    "AI_HTTP_529",
  ]) {
    assert.equal(shouldStopRemainingSegments(code), true, code);
  }
  for (const code of ["AI_TIMEOUT", "AI_HTTP_413", "AI_INPUT_TOO_LARGE", "AI_HTTP_400_CONTEXT", "AI_HTTP_4000"]) {
    assert.equal(shouldStopRemainingSegments(code), false, code);
  }
});

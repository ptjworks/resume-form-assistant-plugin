const test = require("node:test");
const assert = require("node:assert/strict");
const helpers = require("../extension/ai-helpers.js");

test("中文格式 '1999年1月1日' → type=date → '1999-01-01'", () => {
  assert.equal(helpers.normalizeDateValue("1999年1月1日", "date"), "1999-01-01");
});

test("中文格式 '1999年1月1日' → type=month → '1999-01'", () => {
  assert.equal(helpers.normalizeDateValue("1999年1月1日", "month"), "1999-01");
});

test("中文格式无日 '1999年3月' → type=date → 原值（缺 day）", () => {
  assert.equal(helpers.normalizeDateValue("1999年3月", "date"), "1999年3月");
});

test("中文格式无日 '1999年3月' → type=month → '1999-03'", () => {
  assert.equal(helpers.normalizeDateValue("1999年3月", "month"), "1999-03");
});

test("斜杠格式 '1999/1/1' → type=date → '1999-01-01'", () => {
  assert.equal(helpers.normalizeDateValue("1999/1/1", "date"), "1999-01-01");
});

test("斜杠格式 '1999/01/01' → type=date → '1999-01-01'", () => {
  assert.equal(helpers.normalizeDateValue("1999/01/01", "date"), "1999-01-01");
});

test("点号格式 '1999.1.1' → type=date → '1999-01-01'", () => {
  assert.equal(helpers.normalizeDateValue("1999.1.1", "date"), "1999-01-01");
});

test("连字符格式 '1999-01-01' → type=date → '1999-01-01'（已是标准格式）", () => {
  assert.equal(helpers.normalizeDateValue("1999-01-01", "date"), "1999-01-01");
});

test("斜杠年月 '1999/01' → type=month → '1999-01'", () => {
  assert.equal(helpers.normalizeDateValue("1999/01", "month"), "1999-01");
});

test("点号年月 '1999.3' → type=month → '1999-03'", () => {
  assert.equal(helpers.normalizeDateValue("1999.3", "month"), "1999-03");
});

test("时间格式 '09:30' → type=time → '09:30'", () => {
  assert.equal(helpers.normalizeDateValue("09:30", "time"), "09:30");
});

test("时间格式 '9:05' → type=time → '09:05'", () => {
  assert.equal(helpers.normalizeDateValue("9:05", "time"), "09:05");
});

test("datetime-local '1999/01/01 09:30' → type=datetime-local → '1999-01-01T09:30'", () => {
  assert.equal(helpers.normalizeDateValue("1999/01/01 09:30", "datetime-local"), "1999-01-01T09:30");
});

test("中文日期带时间 '1999年1月1日 09:30' → type=datetime-local → '1999-01-01T09:30'", () => {
  assert.equal(helpers.normalizeDateValue("1999年1月1日 09:30", "datetime-local"), "1999-01-01T09:30");
});

test("中文日期带时间 '1999年1月1日 09:30' → type=date → '1999-01-01'（时间部分忽略）", () => {
  assert.equal(helpers.normalizeDateValue("1999年1月1日 09:30", "date"), "1999-01-01");
});

test("datetime-local '1999-01-01T08:00' → type=datetime-local → '1999-01-01T08:00'", () => {
  assert.equal(helpers.normalizeDateValue("1999-01-01T08:00", "datetime-local"), "1999-01-01T08:00");
});

test("月份范围 '2023.06-2023.08' → type=month → 原值（不应被解析为单月）", () => {
  assert.equal(helpers.normalizeDateValue("2023.06-2023.08", "month"), "2023.06-2023.08");
});

test("月份范围 '2023/06-2023/08' → type=month → 原值", () => {
  assert.equal(helpers.normalizeDateValue("2023/06-2023/08", "month"), "2023/06-2023/08");
});

test("无效输入 '出生日期' → type=date → 原值不崩溃", () => {
  assert.equal(helpers.normalizeDateValue("出生日期", "date"), "出生日期");
});

test("空字符串 → type=date → 返回空字符串", () => {
  assert.equal(helpers.normalizeDateValue("", "date"), "");
});

test("null 输入 → type=date → 返回空字符串", () => {
  assert.equal(helpers.normalizeDateValue(null, "date"), "");
});

test("未知 inputType → 返回原值", () => {
  assert.equal(helpers.normalizeDateValue("1999-01-01", "unknown"), "1999-01-01");
});

test("月份个位数补零 '2000/5/8' → type=date → '2000-05-08'", () => {
  assert.equal(helpers.normalizeDateValue("2000/5/8", "date"), "2000-05-08");
});

test("月份个位数补零 '2000/5' → type=month → '2000-05'", () => {
  assert.equal(helpers.normalizeDateValue("2000/5", "month"), "2000-05");
});

// 英文简历的日期按原文存（「Sep 2023」「Jul 2020 – Present」），英文月份名也要认。只有虚构的值。
test("英文月份名：全称、缩写、Sept、带点、任意大小写、带逗号", () => {
  const cases = [
    ["Sep 2023", "2023-09"], ["September 2023", "2023-09"], ["Sept. 2019", "2019-09"], ["Sept 2019", "2019-09"],
    ["September, 2023", "2023-09"], ["SEP 2023", "2023-09"], ["sep. 2023", "2023-09"], ["Sep.2023", "2023-09"],
    ["Sep,2023", "2023-09"], ["  Sep 2023  ", "2023-09"],
    ["January 2020", "2020-01"], ["Jan 2020", "2020-01"], ["February 2020", "2020-02"], ["Feb 2020", "2020-02"],
    ["March 2020", "2020-03"], ["Mar 2020", "2020-03"], ["April 2020", "2020-04"], ["Apr 2020", "2020-04"],
    ["May 2020", "2020-05"], ["June 2020", "2020-06"], ["Jun 2020", "2020-06"], ["July 2020", "2020-07"],
    ["Jul 2020", "2020-07"], ["August 2020", "2020-08"], ["Aug 2020", "2020-08"], ["October 2020", "2020-10"],
    ["Oct 2020", "2020-10"], ["November 2020", "2020-11"], ["Nov 2020", "2020-11"], ["December 2020", "2020-12"],
    ["Dec 2020", "2020-12"]
  ];
  for (const [raw, month] of cases) assert.equal(helpers.normalizeDateValue(raw, "month"), month, raw);
});

test("英文带日的写法：日在月前、日在月后", () => {
  for (const raw of ["5 Sep 2023", "Sep 5, 2023", "Sep 5 2023", "September 05, 2023", "5 September, 2023", "Sept. 5, 2023"]) {
    assert.equal(helpers.normalizeDateValue(raw, "date"), "2023-09-05", raw);
    assert.equal(helpers.normalizeDateValue(raw, "month"), "2023-09", raw);
  }
  assert.equal(helpers.normalizeDateValue("Sep 2023", "date"), "Sep 2023", "没有日的不补日");
});

test("只是含有月份名的词、不完整或多余的写法不认", () => {
  for (const raw of ["Marketing 2023", "Mayor 2023", "Decision 2023", "Augment 2023", "Dismay 2023", "Junior 2020",
    "Sepp 2023", "Septem 2023", "Sep2023", "Sep 23", "Sep '23", "Sep 12023", "Sep 1823", "2023 Sep",
    "5 Sep 6, 2023", "May 2023 intern", "Joined May 2023", "Sep-2023", "Spring 2023", "Sep", "May"]) {
    assert.equal(helpers.normalizeDateValue(raw, "month"), raw, raw);
    assert.equal(helpers.rangeDateParts(raw), null, raw);
    assert.equal(helpers.valueShape(raw) === "日期" || helpers.valueShape(raw) === "起止日期", false, raw);
  }
});

test("英文起止日期：各种短横，结束可以是至今类的词", () => {
  const spans = [
    ["Jul 2020 - Aug 2022", ["Jul 2020", "Aug 2022"]],
    ["Jul 2020 – Aug 2022", ["Jul 2020", "Aug 2022"]],
    ["Jul 2020—Aug 2022", ["Jul 2020", "Aug 2022"]],
    ["Jul 2020~Aug 2022", ["Jul 2020", "Aug 2022"]],
    ["Sept. 2019 - June 2023", ["Sept. 2019", "June 2023"]],
    ["September, 2019 – June, 2023", ["September, 2019", "June, 2023"]],
    ["5 Sep 2019 - Jun 30, 2023", ["5 Sep 2019", "Jun 30, 2023"]],
    ["Sep 2019 - 2023.06", ["Sep 2019", "2023.06"]],
    ["Sep 2023 – Present", ["Sep 2023", "Present"]],
    ["Jul 2020 - present", ["Jul 2020", "present"]],
    ["Jul 2020 — Now", ["Jul 2020", "Now"]],
    ["Jul 2020 - to date", ["Jul 2020", "to date"]],
    ["May 2021 – till now", ["May 2021", "till now"]],
    ["Sep 2023 至今", ["Sep 2023", "至今"]]
  ];
  for (const [raw, parts] of spans) {
    assert.deepEqual(helpers.rangeDateParts(raw), parts, raw);
    assert.equal(helpers.valueShape(raw), "起止日期", raw);
    assert.equal(helpers.normalizeDateValue(raw, "month"), raw, "一段起止不是一个日期");
  }
  for (const raw of ["Marketing 2019 - Mayor 2023", "Intern Sep 2023 - Present", "Jun - Aug 2023", "Jul 2020 to Aug 2022"]) {
    assert.equal(helpers.rangeDateParts(raw), null, raw);
  }
});

test("英文日期进日期控件、年月下拉和教育经历", () => {
  const month = { label: "Graduation date", inputType: "month" };
  assert.equal(helpers.pickerDate(month, "June 2023"), "2023-06");
  assert.equal(helpers.pickerDate(month, "Sep 2019 – Jun 2023"), "2023-06");
  assert.equal(helpers.pickerDate({ label: "Start date", inputType: "month" }, "Jul 2020 – Present"), "2020-07");
  assert.equal(helpers.pickerDate({ label: "出生日期", inputType: "date" }, "5 Sep 2001"), "2001-09-05");
  assert.equal(helpers.pickerDate({ label: "出生日期", inputType: "date" }, "31 Feb 2001"), "");
  assert.equal(helpers.pickerDate({ label: "出生日期", inputType: "date" }, "Sep 2001"), "");
  assert.equal(helpers.datePart("Sep 2023", "month", { label: "毕业月份" }), "09");
  assert.equal(helpers.datePart("Sep 2023", "year", { label: "毕业年份" }), "2023");
  assert.equal(helpers.valueShape("Sep 2023"), "日期");
  assert.equal(helpers.valueShape("5 Sep 2023"), "日期");
});

test("numericDateText 只改写英文月份名日期，别的原样返回", () => {
  assert.equal(helpers.numericDateText("Sept. 2019"), "2019-09");
  assert.equal(helpers.numericDateText("Sep 5, 2023"), "2023-09-05");
  for (const raw of ["2019.09", "2023年9月", "Present", " Marketing ", "Jul 2020 - Aug 2022", ""]) {
    assert.equal(helpers.numericDateText(raw), raw);
  }
});

test("英文日期的教育起止能给到学习时间的开始、结束框", () => {
  const targets = [
    { fieldId: "s", label: "时间段（开始）", educationRange: "start", educationRangePair: "p", educationRangeUnique: true },
    { fieldId: "e", label: "时间段（结束）", educationRange: "end", educationRangePair: "p", educationRangeUnique: true }
  ];
  const resume = [{ group: "教育经历", key: "学校名称", value: "虚构大学" }, { group: "教育经历", key: "起止时间", value: "Sep 2019 – June 2023" }];
  assert.deepEqual(helpers.localRuleMatches(targets, resume, require("../extension/profile-fields.js")).map(match => [match.fieldId, match.value]),
    [["s", "2019-09"], ["e", "2023-06"]]);
});

// #708 日期控件认出全角字符、更多起止横线和括号状态备注，仍拦下猜不出月份或分不清段落的写法。
test("#708 日期控件认全角数字/符号、各种起止横线和波浪线，按开始/结束返回标准年月或年月日", () => {
  const start = { label: "开始时间", inputType: "date-picker" };
  const end = { label: "结束时间", inputType: "date-picker" };
  const spans = [
    ["2019.09－2023.06", "2019-09", "2023-06"],       // 全角横杠 U+FF0D
    ["2019.09−2023.06", "2019-09", "2023-06"],       // 减号 U+2212
    ["2019.09‐2023.06", "2019-09", "2023-06"],       // 连字符 U+2010
    ["2019.09‑2023.06", "2019-09", "2023-06"],       // 不换行连字符 U+2011
    ["2019.09‒2023.06", "2019-09", "2023-06"],       // 数字横线 U+2012
    ["2019.09―2023.06", "2019-09", "2023-06"],       // 水平线 U+2015
    ["2019.09〜2023.06", "2019-09", "2023-06"],       // 波浪线 U+301C
    ["2019．09-2023．06", "2019-09", "2023-06"],     // 全角句点 U+FF0E
    ["２０１９.０９-２０２３.０６", "2019-09", "2023-06"], // 全角数字
    ["2019/09－2023/06", "2019-09", "2023-06"],      // 斜杠 + 全角横杠
    ["2019／09－2023／06", "2019-09", "2023-06"],    // 全角斜杠 U+FF0F
    ["２０１９年０９月－２０２３年０６月", "2019-09", "2023-06"],
    ["2019.09.01－2023.06.30", "2019-09-01", "2023-06-30"],
    ["2019．09．01−2023．06．30", "2019-09-01", "2023-06-30"],
    ["２０１９／０９／０１〜２０２３／０６／３０", "2019-09-01", "2023-06-30"]
  ];
  for (const [raw, expectedStart, expectedEnd] of spans) {
    assert.equal(helpers.pickerDate(start, raw), expectedStart, `start: ${raw}`);
    assert.equal(helpers.pickerDate(end, raw), expectedEnd, `end: ${raw}`);
    assert.equal(helpers.valueShape(raw), "起止日期", `shape: ${raw}`);
  }
  // 带「至今」的起止同样认这些横线和全角写法。
  for (const raw of ["2019.09－至今", "2019.09−至今", "2019.09‐至今", "2019.09‑至今", "2019.09‒至今", "2019.09―至今", "2019.09〜至今", "２０１９．０９－至今"]) {
    assert.equal(helpers.pickerDate(start, raw), "2019-09", `open start: ${raw}`);
    assert.equal(helpers.pickerDate(end, raw), "至今", `open end: ${raw}`);
    assert.equal(helpers.pickerDate({ label: "结束时间", inputType: "month" }, raw), "", `native month rejects present: ${raw}`);
  }
});

test("#708 括号状态备注（预计、在读）：一段起止和单个日期都认，不放宽成任意括号内容", () => {
  const start = { label: "开始时间", inputType: "date-picker" };
  const end = { label: "结束时间", inputType: "date-picker" };
  const spanCases = [
    ["2019.09-2023.06 (预计)", "2019-09", "2023-06"],
    ["2019.09-2023.06（预计）", "2019-09", "2023-06"],
    ["2019.09-2023.06(在读)", "2019-09", "2023-06"],
    ["2019.09-2023.06（在读）", "2019-09", "2023-06"],
    ["2019.09－2023.06（预计）", "2019-09", "2023-06"],
    ["2019.09.01-2023.06.30 (预计)", "2019-09-01", "2023-06-30"],
    ["2019.09.01-2023.06.30（在读）", "2019-09-01", "2023-06-30"],
    ["2019.09-2023.06 预计毕业", "2019-09", "2023-06"],
    ["2019.09-至今（在读）", "2019-09", "至今"],
    ["2019.09-至今(在读)", "2019-09", "至今"]
  ];
  for (const [raw, expectedStart, expectedEnd] of spanCases) {
    assert.equal(helpers.pickerDate(start, raw), expectedStart, `start: ${raw}`);
    assert.equal(helpers.pickerDate(end, raw), expectedEnd, `end: ${raw}`);
    assert.equal(helpers.valueShape(raw), "起止日期", `shape: ${raw}`);
  }

  const singleCases = [
    ["2023.06 (预计)", "2023-06"],
    ["2023.06（预计）", "2023-06"],
    ["2023.06(在读)", "2023-06"],
    ["2023.06（在读）", "2023-06"],
    ["2023.06.30（预计）", "2023-06-30"],
    ["2023.06.30(在读)", "2023-06-30"],
    ["2023年06月（预计）", "2023-06"],
    ["２０２３．０６（预计）", "2023-06"],
    ["２０２３／０６／３０（在读）", "2023-06-30"],
    ["２０２３－０６－１５", "2023-06-15"],
    ["Sep 2023 (预计)", "2023-09"],
    ["Sep 2023（在读）", "2023-09"]
  ];
  for (const [raw, expected] of singleCases) {
    assert.equal(helpers.pickerDate(end, raw), expected, `single: ${raw}`);
    assert.equal(helpers.pickerDate(start, raw), expected, `single start: ${raw}`);
    assert.equal(helpers.valueShape(raw), "日期", `single shape: ${raw}`);
  }

  // 起止区间和英文单日期不放宽成任意括号内容或无括号的「预计」「在读」。
  for (const raw of [
    "2019.09-2023.06（本科）",
    "2019.09-2023.06（全日制）",
    "2019.09-2023.06 (其他)",
    "2019.09-2023.06 预计",
    "2019.09-2023.06 在读",
    "Sep 2023 (本科)"
  ]) {
    assert.equal(helpers.pickerDate(start, raw), "", `reject start: ${raw}`);
    assert.equal(helpers.pickerDate(end, raw), "", `reject end: ${raw}`);
    assert.equal(helpers.normalizeDateValue(raw, "month"), raw, `normalize unchanged: ${raw}`);
  }

  // 单个数字/中文日期后面带字沿用前缀解析旧行为，不收紧。
  assert.equal(helpers.pickerDate(end, "2023.06 本科"), "2023-06");
  assert.equal(helpers.pickerDate(end, "2023.06（全日制）"), "2023-06");
  assert.equal(helpers.pickerDate(end, "2023-06-01 星期四"), "2023-06-01");
});

test("#708 猜不出月份或分不清哪一段的写法仍然拦下", () => {
  const start = { label: "开始时间", inputType: "date-picker" };
  const end = { label: "结束时间", inputType: "date-picker" };
  const rejected = [
    "2019-2023",
    "2019",
    "2019年-2023年",
    "２０１９－２０２３",
    "2019（预计）",
    "2019.09-2023.06 本科",
    "2019.09、2023.06",
    "2019.09，2023.06",
    "2019.09, 2023.06",
    "2019.09-2023.06; 2023.09-至今",
    "2019.09-2023.06；2023.09-2026.06",
    "201909-202306",
    "２０１９０９－２０２３０６",
    "201909"
  ];
  for (const raw of rejected) {
    assert.equal(helpers.pickerDate(start, raw), "", `start blocked: ${raw}`);
    assert.equal(helpers.pickerDate(end, raw), "", `end blocked: ${raw}`);
  }
  // 题目看不出取哪一头时，新认出的起止写法仍不猜；原生日期框仍不收缺日的写法。
  assert.equal(helpers.pickerDate({ label: "在校时间", inputType: "date-picker" }, "2019.09－2023.06"), "");
  assert.equal(helpers.pickerDate({ label: "起止时间", inputType: "date-picker" }, "2019.09-2023.06（预计）"), "");
  assert.equal(helpers.pickerDate({ label: "出生日期", inputType: "date" }, "２００１．０９"), "");
  assert.equal(helpers.pickerDate({ label: "出生日期", inputType: "date" }, "２００１．０９．０５"), "2001-09-05");
  assert.equal(helpers.pickerDate({ label: "面试时间", inputType: "datetime-local" }, "２０２６／０７／１５　１４：３０"), "2026-07-15T14:30");
  // 双年份起止或带多余文字的区间 normalizeDateValue 原样交回，不截断成单月。
  for (const raw of ["２０１９.０９-２０２３.０６", "2019.09-2023.06 本科", "2019.09、2023.06", "201909-202306"]) {
    assert.equal(helpers.normalizeDateValue(raw, "month"), raw, `normalize unchanged: ${raw}`);
  }
});

test("#708 拆分年月下拉和本地规则也受益于新日期写法，不破坏年份起止提取", () => {
  assert.equal(helpers.datePart("２０１９．０９－２０２３．０６（预计）", "year", { label: "开始年份" }), "2019");
  assert.equal(helpers.datePart("２０１９．０９－２０２３．０６（预计）", "month", { label: "结束月份" }), "06");
  assert.equal(helpers.datePart("2019.09−2023.06(在读)", "month", { label: "入学月份" }), "09");
  assert.equal(helpers.datePart("２０１９－２０２３", "year", { label: "毕业年份" }), "2023");
  assert.equal(helpers.datePart("２００１", "year", { label: "出生年份" }), "2001");

  const profile = require("../extension/profile-fields.js");
  const eduTargets = [
    { fieldId: "s", label: "时间段（开始）", educationRange: "start", educationRangePair: "p", educationRangeUnique: true },
    { fieldId: "e", label: "时间段（结束）", educationRange: "end", educationRangePair: "p", educationRangeUnique: true }
  ];
  const eduResume = [{ group: "教育经历", key: "学校名称", value: "虚构大学" }, { group: "教育经历", key: "起止时间", value: "2019.09−2023.06（预计）" }];
  assert.deepEqual(helpers.localRuleMatches(eduTargets, eduResume, profile).map(match => [match.fieldId, match.value]),
    [["s", "2019-09"], ["e", "2023-06"]]);

  const birthResume = [
    { group: "基本信息", key: "出生日期", value: "２０１９０９－２０２３０６" },
    { group: "基本信息", key: "出生日期", value: "2000-03-17" }
  ];
  for (const inputType of ["text", "date-picker"]) {
    assert.deepEqual(
      helpers.localRuleMatches([{ fieldId: "b", label: "出生日期", inputType }], birthResume, profile).map(match => [match.fieldId, match.value]),
      [["b", "2000-03-17"]],
      `birth_date ${inputType}`
    );
  }
});

test("#708 评审回归：只转全角字符、认不出的起止不退回单日期、月份数字边界、只剥一个尾注", () => {
  const start = { label: "开始时间", inputType: "date-picker" };
  const end = { label: "结束时间", inputType: "date-picker" };

  // 1. 不做 NFKC：上标、带圈数字不转成普通数字。
  assert.equal(helpers.pickerDate(start, "2023.06.1²"), "2023-06-01");
  assert.equal(helpers.pickerDate(end, "2023.06.1²"), "2023-06-01");
  assert.equal(helpers.pickerDate(start, "2023.6¹"), "2023-06");
  assert.equal(helpers.pickerDate(end, "2023.6¹"), "2023-06");
  assert.equal(helpers.datePart("2023.6¹", "month", { label: "开始月份" }), "06");
  assert.equal(helpers.datePart("2023.6¹", "month", { label: "结束月份" }), "06");
  assert.equal(helpers.pickerDate(start, "2023.06.①"), "2023-06");
  assert.equal(helpers.pickerDate(end, "2023.06.①"), "2023-06");

  // 3. 认不出的一段起止或列表（紧跟分隔符/英文至今词，或跨行双年份）不退回成单个日期。
  for (const raw of [
    "２０１９．０９−至今（本科）",
    "2019年09月−至今（本科）",
    "2019.09 - 今（本科）",
    "2019.09 - 现在在职",
    "2019.09 - present (本科)",
    "2019.09 - now（本科）",
    "2019.09 - till now (其他)",
    "2019.09 - to date (其他)",
    "2019.09 present (本科)",
    "2019.09 now（本科）",
    "2019.09 till now (其他)",
    "2019.09 to date (其他)",
    "2019.09，\n2023.06",
    "２０１９．０９，\n２０２３．０６",
    "２０２３．０６．０１、０６．３０",
    "2023.06.01、06.30",
    "2023.06.01，06.30",
    "2023.06.01; 06.30"
  ]) {
    assert.equal(helpers.pickerDate(start, raw), "", `unrecognized span start: ${raw}`);
    assert.equal(helpers.pickerDate(end, raw), "", `unrecognized span end: ${raw}`);
    assert.equal(helpers.valueShape(raw) === "日期" || helpers.valueShape(raw) === "起止日期", false, `unrecognized span shape: ${raw}`);
  }
  // 单个日期后仅跟普通文字或含「今」「Now」的括号内容仍按前缀解析。
  for (const [raw, expected] of [
    ["2023.06 本科", "2023-06"],
    ["2023.06（全日制）", "2023-06"],
    ["2023-06-01 星期四", "2023-06-01"],
    ["2023.06（今年毕业）", "2023-06"],
    ["2023.06（参与Now项目）", "2023-06"]
  ]) {
    assert.equal(helpers.pickerDate(start, raw), expected, `prefix start: ${raw}`);
    assert.equal(helpers.pickerDate(end, raw), expected, `prefix end: ${raw}`);
  }

  // 4. 数字月份后须有非数字边界，不把长数字串当成日期。
  for (const raw of ["２０２３－０６１２３４", "2023-061234", "2023.061234", "2023/0612"]) {
    assert.equal(helpers.pickerDate(start, raw), "", `month boundary start: ${raw}`);
    assert.equal(helpers.pickerDate(end, raw), "", `month boundary end: ${raw}`);
    assert.notEqual(helpers.valueShape(raw), "日期", `month boundary shape: ${raw}`);
    assert.equal(helpers.datePart(raw, "month", { label: "开始月份" }), "", `month boundary datePart: ${raw}`);
  }

  // 5. 一次解析只剥一个状态尾注，不连续剥掉多个；不带括号的「预计毕业」只在两日期起止里忽略。
  for (const raw of ["Sep 2023 (在读) (预计)", "Sep 2023（在读）（预计）", "2019.09-2023.06 (在读) (预计)", "2019.09-至今 (在读) (预计)"]) {
    assert.equal(helpers.pickerDate(start, raw), "", `double note start: ${raw}`);
    assert.equal(helpers.pickerDate(end, raw), "", `double note end: ${raw}`);
    assert.equal(helpers.valueShape(raw), "", `double note shape: ${raw}`);
  }
  assert.equal(helpers.datePart("Sep 2023 (在读) (预计)", "month", { label: "毕业月份" }), "");
  assert.equal(helpers.numericDateText("5 Sep 2000 (预计)"), "5 Sep 2000 (预计)");
  assert.equal(helpers.numericDateText("Sep 2023 (预计)"), "Sep 2023 (预计)");
  assert.equal(helpers.numericDateText("Sep 2023 (在读) (预计)"), "Sep 2023 (在读) (预计)");
  assert.equal(helpers.pickerDate(end, "Sep 2023（预计）"), "2023-09");
  assert.equal(helpers.pickerDate(start, "Sep 2023 预计毕业"), "");
  assert.equal(helpers.pickerDate(end, "Sep 2023 预计毕业"), "");
  assert.equal(helpers.normalizeDateValue("Sep 2023 预计毕业", "month"), "Sep 2023 预计毕业");
  assert.equal(helpers.numericDateText("Sep 2023 预计毕业"), "Sep 2023 预计毕业");
  assert.equal(helpers.valueShape("Sep 2023 预计毕业"), "");
  assert.equal(helpers.datePart("Sep 2023 预计毕业", "month", { label: "毕业月份" }), "");
  assert.equal(helpers.pickerDate(end, "Sep 2023（预计毕业）"), "2023-09");
  assert.equal(helpers.valueShape("2023.06 预计毕业"), "");
});

test("#708 二轮评审回归：educationRecords 日期分支与 datetime-local 多空格", () => {
  const profile = require("../extension/profile-fields.js");
  const eduTargets = [
    { fieldId: "s", label: "时间段（开始）", educationRange: "start", educationRangePair: "p", educationRangeUnique: true },
    { fieldId: "e", label: "时间段（结束）", educationRange: "end", educationRangePair: "p", educationRangeUnique: true }
  ];
  const bossTargets = [
    { fieldId: "s", label: "开始时间", inputType: "date-picker", pickerInputType: "month", bossEducation: { row: 0, role: "start", school: "虚构大学" } },
    { fieldId: "e", label: "结束时间", inputType: "date-picker", pickerInputType: "month", bossEducation: { row: 0, role: "end", school: "虚构大学" } }
  ];
  for (const targets of [eduTargets, bossTargets]) {
    for (const bad of ["2019.1²−2023.06", "2019.09-2023.06（在读）（预计）"]) {
      const resume = [{ group: "教育经历", key: "学校名称", value: "虚构大学" }, { group: "教育经历", key: "起止时间", value: bad }];
      assert.deepEqual(helpers.localRuleMatches(targets, resume, profile), [], `education blocked: ${bad}`);
    }
    for (const ok of ["2019.09-2023.06（全日制）", "2019.09-2023.06（在读）"]) {
      const resume = [{ group: "教育经历", key: "学校名称", value: "虚构大学" }, { group: "教育经历", key: "起止时间", value: ok }];
      assert.deepEqual(
        helpers.localRuleMatches(targets, resume, profile).map(match => [match.fieldId, match.value]),
        [["s", "2019-09"], ["e", "2023-06"]],
        `education filled: ${ok}`
      );
    }
    for (const presentEnd of ["至今（在读）", "至今（预计）"]) {
      const resume = [
        { group: "教育经历", key: "教育经历1-学校", value: "虚构大学" },
        { group: "教育经历", key: "教育经历1-入学时间", value: "2019.09" },
        { group: "教育经历", key: "教育经历1-毕业时间", value: presentEnd }
      ];
      assert.deepEqual(
        helpers.localRuleMatches(targets, resume, profile).map(match => [match.fieldId, match.value]),
        [["s", "2019-09"], ["e", "至今"]],
        `separate present end filled: ${presentEnd}`
      );
    }
    assert.deepEqual(
      helpers.localRuleMatches(targets, [
        { group: "教育经历", key: "教育经历1-学校", value: "虚构大学" },
        { group: "教育经历", key: "教育经历1-入学时间", value: "2019.09" },
        { group: "教育经历", key: "教育经历1-毕业时间", value: "至今（在读）（预计）" }
      ], profile),
      [],
      "separate present end with double note blocked"
    );
  }

  const dt = { label: "面试时间", inputType: "datetime-local" };
  for (const raw of ["2026/07/15  14:30", "２０２６／０７／１５　　１４：３０", "2026年07月15日  14:30", "２０２６年０７月１５日　　１４：３０"]) {
    assert.equal(helpers.pickerDate(dt, raw), "2026-07-15T14:30", `datetime-local picker: ${raw}`);
    assert.equal(helpers.normalizeDateValue(raw, "datetime-local"), "2026-07-15T14:30", `datetime-local normalize: ${raw}`);
  }
});

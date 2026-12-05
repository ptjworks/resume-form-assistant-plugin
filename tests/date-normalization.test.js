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

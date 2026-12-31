const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const helpers = require("../extension/ai-helpers.js");

const options = (texts) => texts.map((text) => ({ value: text, text }));

// 用真实的 ai-worker.js，桩掉桌面回包，看它到底把哪些字段交给了 AI。
function loadWorker(onRequest) {
  const context = vm.createContext({
    importScripts() {}, ResumeProAIHelpers: helpers,
    ResumeProProfile: require('../extension/profile-fields.js'),
    AbortController, TextEncoder, SyntaxError, performance,
    crypto: { randomUUID: () => 'synthetic-call' }
  });
  context.self = { postMessage(message) {
    if (message.kind !== 'desktop-complete') return;
    onRequest(message);
    queueMicrotask(() => context.self.onmessage({ data: { kind: 'desktop-result', callId: message.callId, reply: { ok: true, text: '[]' } } }));
  } };
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../extension/ai-worker.js"), "utf8"), context);
  return context;
}

test("rule-based matching keeps strong basic info and ignores unsupported pinyin derivation", () => {
  const formFields = [
    { fieldId: "field-name", label: "姓名", placeholder: "", name: "", idAttr: "", ariaLabel: "" },
    { fieldId: "field-pinyin", label: "姓拼音", placeholder: "", name: "", idAttr: "", ariaLabel: "" },
    { fieldId: "field-email", label: "邮箱", placeholder: "", name: "", idAttr: "", ariaLabel: "" },
    { fieldId: "field-phone", label: "手机号码", placeholder: "", name: "", idAttr: "", ariaLabel: "" }
  ];

  const resumeFields = [
    { group: "基本信息", key: "姓名", value: "测试用户" },
    { group: "基本信息", key: "邮箱", value: "demo.user@example.com" },
    { group: "基本信息", key: "手机号码", value: "13800138000" }
  ];

  const matches = helpers.buildRuleBasedMatches(formFields, resumeFields);

  assert.deepEqual(matches, [
    { fieldId: "field-name", value: "测试用户" },
    { fieldId: "field-email", value: "demo.user@example.com" },
    { fieldId: "field-phone", value: "13800138000" }
  ]);
});

test("value validation rejects obviously wrong AI matches", () => {
  const formFields = [
    { fieldId: "pinyin", label: "姓拼音", placeholder: "", name: "", idAttr: "", ariaLabel: "" },
    { fieldId: "birth", label: "出生日期", placeholder: "", name: "", idAttr: "", ariaLabel: "" },
    { fieldId: "email", label: "邮箱", placeholder: "", name: "", idAttr: "", ariaLabel: "" }
  ];

  const filtered = helpers.filterValidMatches(formFields, [
    { fieldId: "pinyin", value: "demo.user@example.com" },
    { fieldId: "birth", value: "博士研究生" },
    { fieldId: "email", value: "化学工程与技术" }
  ]);

  assert.deepEqual(filtered, []);
});

test("select and radio matches must hit actual options", () => {
  const filtered = helpers.filterValidMatches([
    { fieldId: "gender", label: "性别", inputType: "radio", options: ["男", "女"] },
    { fieldId: "degree", label: "学历", inputType: "select", options: ["本科", "硕士", "博士"] }
  ], [
    { fieldId: "gender", value: "男" },
    { fieldId: "degree", value: "华东理工大学" }
  ]);

  assert.deepEqual(filtered, [
    { fieldId: "gender", value: "男" }
  ]);
});

test("select validation accepts the same loose spellings the page fill accepts", () => {
  const filtered = helpers.filterValidMatches([
    { fieldId: "degree", label: "最高学历", inputType: "select", options: ["请选择", "大学本科", "硕士研究生"] }
  ], [{ fieldId: "degree", value: "本科" }]);

  assert.deepEqual(filtered, [{ fieldId: "degree", value: "本科" }]);
});

// 没被识别成联动组的下一级下拉框，刚出来时只有「请选择」。AI 给的值要留到页面上等选项加载后再选。
test("a select whose options have not loaded yet does not throw the value away", () => {
  const filtered = helpers.filterValidMatches([
    { fieldId: "city", label: "所在城市", inputType: "select", options: ["请选择"] },
    { fieldId: "empty", label: "所在区县", inputType: "select", options: [] }
  ], [{ fieldId: "city", value: "南阳市" }, { fieldId: "empty", value: "南召县" }]);

  assert.deepEqual(filtered, [{ fieldId: "city", value: "南阳市" }, { fieldId: "empty", value: "南召县" }]);
});

test("region: 户口性质 is filled from a field with exactly that name", () => {
  const matches = helpers.buildRuleBasedMatches(
    [{ fieldId: "a", label: "户口性质", inputType: "select", options: ["城镇", "农村"] }],
    [
      { group: "户籍与地区", key: "户口所在地省", value: "河南省" },
      { group: "户籍与地区", key: "户口性质", value: "农村" }
    ]
  );

  assert.deepEqual(matches, [{ fieldId: "a", value: "农村" }]);
});

test("parsed fields get semantic names from anchor values", () => {
  const normalized = helpers.normalizeParsedFields([
    { group: "实习经历", key: "实习1公司", value: "陶氏" },
    { group: "实习经历", key: "实习1岗位", value: "研发实习生" },
    { group: "实习经历", key: "实习1起止时间", value: "2023.06-2023.08" },
    { group: "教育背景", key: "教育1学校", value: "华东理工大学" },
    { group: "教育背景", key: "教育1专业", value: "化学工程与技术" }
  ]);

  assert.deepEqual(normalized, [
    { group: "实习经历", key: "陶氏实习经历-公司", value: "陶氏" },
    { group: "实习经历", key: "陶氏实习经历-岗位", value: "研发实习生" },
    { group: "实习经历", key: "陶氏实习经历-起止时间", value: "2023.06-2023.08" },
    { group: "教育背景", key: "华东理工大学教育经历-学校", value: "华东理工大学" },
    { group: "教育背景", key: "华东理工大学教育经历-专业", value: "化学工程与技术" }
  ]);
});

test("findSelectOptionIndex: exact value or text", () => {
  assert.equal(helpers.findSelectOptionIndex(options(["男", "女"]), "男"), 0);
  assert.equal(helpers.findSelectOptionIndex([{ value: "1", text: "身份证" }], "1"), 0);
  assert.equal(helpers.findSelectOptionIndex(["汉族", "回族"], "回族"), 1);
});

test("findSelectOptionIndex: 选择其他 is a real option, Select… is a placeholder, values compare loosely", () => {
  assert.equal(helpers.findSelectOptionIndex(options(["选择", "选择其他", "本科"]), "选择其他"), 1);
  assert.equal(helpers.findSelectOptionIndex(options(["Select Degree", "Bachelor"]), "degree"), -1);
  assert.equal(helpers.findSelectOptionIndex([{ value: "MALE", text: "Man" }, { value: "FEMALE", text: "Woman" }], "male"), 0);
  assert.equal(helpers.isPlaceholderOption({ value: "", text: "Choose one" }), true);
});

test("person scope: English emergency contact and a 父母 group stay off the applicant", () => {
  const matches = helpers.buildRuleBasedMatches(
    [
      { fieldId: "emg", label: "Emergency Contact Name", inputType: "text", options: [] },
      { fieldId: "parents", label: "姓名", group: "父母情况", inputType: "text", options: [] },
      { fieldId: "own", label: "姓名", inputType: "text", options: [] }
    ],
    [{ group: "基本信息", key: "姓名", value: "张三" }]
  );

  assert.deepEqual(matches, [{ fieldId: "own", value: "张三" }]);
});

test("findSelectOptionIndex: ignores spacing, brackets and hyphens", () => {
  assert.equal(helpers.findSelectOptionIndex(options(["中国(CHINA)", "美国(USA)"]), "中国（CHINA）"), 0);
  assert.equal(helpers.findSelectOptionIndex(options(["CET-6", "CET-4"]), "cet6"), 0);
});

test("findSelectOptionIndex: containment in either direction when it is unambiguous", () => {
  assert.equal(helpers.findSelectOptionIndex(options(["请选择学位", "大学本科", "硕士研究生"]), "本科"), 1);
  assert.equal(helpers.findSelectOptionIndex(options(["学士", "硕士", "博士"]), "硕士学位"), 1);
});

test("findSelectOptionIndex: refuses to guess between several containing options", () => {
  assert.equal(helpers.findSelectOptionIndex(options(["博士研究生", "博士后"]), "博士"), -1);
});

// #301 #418 证件类型：「我的信息」里写「居民身份证」「港澳居民来往内地通行证」「台湾居民来往大陆通行证」（profile-fields.js），
// 网站常写「身份证」「回乡证」「台胞证」，旁边还有「香港居民身份证」「澳门居民身份证」，按包含比会几项都沾边。
test("findSelectOptionIndex: an ID type picks the one option that is another name for it", () => {
  const csair = options(["身份证", "护照", "回乡证", "外国人永久居留证", "港澳通行证", "香港居民身份证", "澳门居民身份证", "台湾身份证", "台胞证", "台湾通行证"]);
  const pick = (list, value) => list[helpers.findSelectOptionIndex(list, value)]?.text;
  assert.equal(pick(csair, "居民身份证"), "身份证");
  assert.equal(pick(csair, "港澳居民来往内地通行证"), "回乡证");
  assert.equal(pick(csair, "台湾居民来往大陆通行证"), "台胞证");
  // 反过来：资料写简称，网站写全称。
  const full = options(["居民身份证", "香港居民身份证", "澳门居民身份证", "港澳居民来往内地通行证", "台湾居民来往大陆通行证", "护照"]);
  assert.equal(pick(full, "身份证"), "居民身份证");
  assert.equal(pick(full, "二代身份证"), "居民身份证");
  assert.equal(pick(full, "回乡证"), "港澳居民来往内地通行证");
  assert.equal(pick(full, "台胞证"), "台湾居民来往大陆通行证");
  assert.equal(pick(options(["中华人民共和国居民身份证", "香港居民身份证", "护照"]), "大陆居民身份证"), "中华人民共和国居民身份证");
});

test("findSelectOptionIndex: an ID-type synonym is used only when exactly one option is one", () => {
  // 两项都是身份证的写法：不猜。
  assert.equal(helpers.findSelectOptionIndex(options(["中国居民身份证", "大陆居民身份证", "香港居民身份证"]), "居民身份证"), -1);
  // 「港澳通行证」也可能是内地居民往来港澳通行证，不当成回乡证。
  assert.equal(helpers.findSelectOptionIndex(options(["港澳通行证", "护照"]), "港澳居民来往内地通行证"), -1);
  // 禁用的选项不算。
  assert.equal(helpers.findSelectOptionIndex([{ value: "1", text: "身份证", disabled: true }, { value: "2", text: "香港居民身份证" }, { value: "3", text: "澳门居民身份证" }], "居民身份证"), -1);
  // 同名的照旧先用。
  assert.equal(helpers.findSelectOptionIndex(options(["身份证", "居民身份证", "护照"]), "居民身份证"), 1);
});

test("select validation keeps an ID type that only matches by its other name", () => {
  const filtered = helpers.filterValidMatches([
    { fieldId: "idtype", label: "证件类型", inputType: "select", options: ["请选择", "身份证", "护照", "香港居民身份证", "澳门居民身份证"] }
  ], [{ fieldId: "idtype", value: "居民身份证" }]);
  assert.deepEqual(filtered, [{ fieldId: "idtype", value: "居民身份证" }]);
});

// #429 同义词表（ai-helpers.js 的 OPTION_SYNONYMS）：从源码里取出这张表，查每种写法只在一组里、民族是 56 个。
function synonymTable() {
  const source = fs.readFileSync(path.join(__dirname, "..", "extension", "ai-helpers.js"), "utf8");
  const start = source.indexOf("  const ETHNIC_NAMES");
  const end = source.indexOf("  const SYNONYM_GROUPS");
  assert.ok(start > 0 && end > start, "the synonym table is found in ai-helpers.js");
  return new Function(`${source.slice(start, end)}\nreturn { ETHNIC_NAMES, LEVEL_SYNONYMS, OPTION_SYNONYMS };`)();
}

test("option synonyms: every way of writing belongs to one group only, and all 56 ethnic groups are listed", () => {
  const { ETHNIC_NAMES, LEVEL_SYNONYMS, OPTION_SYNONYMS } = synonymTable();
  assert.equal(new Set(ETHNIC_NAMES).size, 56);
  const owner = new Map();
  for (const names of OPTION_SYNONYMS) {
    assert.ok(names.length >= 2, names.join("/"));
    for (const name of names) {
      const key = helpers.normalizeText(name);
      assert.ok(!owner.has(key) || owner.get(key) === names, `${name} is in ${owner.get(key)?.join("/")} and ${names.join("/")}`);
      owner.set(key, names);
      // 每种写法都认得出同组的其他写法；外语等级要看整张列表，单看一项不算。
      for (const other of names) {
        const level = LEVEL_SYNONYMS.includes(names) && helpers.normalizeText(other) !== key;
        assert.equal(helpers.isSameOptionText(other, name), !level, `${other} = ${name}`);
      }
    }
  }
});

test("findSelectOptionIndex: another way of writing the same thing is used when exactly one option is one", () => {
  const pick = (list, value) => list[helpers.findSelectOptionIndex(options(list), value)];
  // 民族：网站写不带「族」的，单字的也算。
  assert.equal(pick(["汉", "蒙古", "回", "土家", "土"], "汉族"), "汉");
  assert.equal(pick(["汉", "蒙古", "回", "土家", "土"], "土家族"), "土家");
  assert.equal(pick(["汉", "蒙古", "回", "土家", "土"], "土族"), "土");
  // 政治面貌：国标全称不含「共青团员」，按包含比对不上。
  const gb = ["中国共产党党员", "中国共产党预备党员", "中国共产主义青年团团员", "无党派民主人士", "群众"];
  assert.equal(pick(gb, "共青团员"), "中国共产主义青年团团员");
  assert.equal(pick(gb, "中共党员"), "中国共产党党员");
  assert.equal(pick(gb, "中共预备党员"), "中国共产党预备党员");
  // 「中共党员」包含于「中共预备党员」以外的写法。
  assert.equal(pick(["中国共产党党员", "中国共产党预备党员", "中国农工民主党党员"], "共产党员"), "中国共产党党员");
  // 外语等级、性别、学历。
  assert.equal(pick(["四级", "六级", "专四", "专八"], "CET-6"), "六级");
  assert.equal(pick(["CET-4", "CET-6", "TEM-4", "TEM-8"], "专业英语四级"), "TEM-4");
  assert.equal(pick(["Male", "Female"], "女"), "Female");
  assert.equal(pick(["男", "女"], "男性"), "男");
  assert.equal(pick(["高中", "大专", "本科", "硕士研究生"], "大学专科"), "大专");
});

test("#481 a labeled English level field accepts a single equivalent option before filling", () => {
  const field = { label: "英语等级", inputType: "select", options: ["六级", "其他"] };
  assert.equal(helpers.isValueValidForField(field, "CET6"), true);
  assert.equal(helpers.isValueValidForField({ ...field, label: "计算机等级" }, "CET6"), false);
  assert.equal(helpers.isValueValidForField({ ...field, options: ["六级", "大学英语六级"] }, "CET6"), false);
});

test("#481 an education level keeps an offered program-specific choice and separates degrees from levels", () => {
  const value = "博士研究生（直博）";
  const field = { label: "学历", inputType: "select", options: ["本科", "博士研究生"] };
  assert.equal(helpers.choiceValue(field, value), "博士研究生");
  assert.equal(helpers.choiceValue({ ...field, options: [...field.options, value] }, value), value);
  assert.equal(helpers.isValueValidForField({ ...field, options: ["博士研究生（普博）"] }, value), false);
  assert.equal(helpers.isValueValidForField(field, "理学学士"), true);
  assert.equal(helpers.choiceValue({ ...field, label: "学位" }, value), value);
  assert.equal(helpers.choiceValue({ ...field, options: ["硕士研究生"] }, "非全日制硕士研究生"), "硕士研究生");
  const attained = { ...field, label: "最高已取得学历", options: ["硕士研究生"] };
  assert.equal(helpers.isValueValidForField(attained, "全日制硕士研究生"), true);
  assert.equal(helpers.isValueValidForField(attained, "硕士研究生（未毕业）"), false);
  assert.equal(helpers.choiceValue({ ...field, options: ["大学本科"] }, "本科（全日制、统招）"), "本科");
  assert.equal(helpers.choiceValue({ ...field, options: ["专科"] }, "大专（自考）"), "大专");
  assert.equal(helpers.isValueValidForField({ ...field, options: ["本科", "大学本科"] }, "本科（全日制）"), false);
  for (const [annotated, plain] of [["本科（未毕业）", "本科"], ["大专（肄业）", "大专"], ["硕士在读", "硕士"]]) {
    // 「在读」不影响层次（#301）：硕士在读可以选「硕士」；未毕业、肄业仍不换。
    assert.equal(helpers.isValueValidForField({ ...field, options: [plain] }, annotated), annotated === "硕士在读");
    assert.equal(helpers.isValueValidForField({ ...field, options: [annotated] }, plain), false);
    assert.equal(helpers.isValueValidForField({ ...field, options: [plain, annotated] }, annotated), true);
  }
});

for (const [key, value, allowed] of [
  ["电话", "010-12345678", true], ["联系电话", "021 6123 4567", true], ["联系电话", "0755-88886666", true],
  ["手机号码", "08613800138000", true], ["手机号码", "0086 13800138000", true], ["电话", "61234567", true],
  ["手机号码", "+852 51234567", false], ["电话", "00 1 202 555 0199", false],
  ["手机号码", "852 51234567", false], ["手机号码", "853 61234567", false], ["手机号码", "886 912345678", false]
]) {
  test(`mainland phone: ${key} ${value}`, () => {
    assert.equal(helpers.hasMainlandId([{ key: "证件类型", value: "身份证" }, { key, value }]), allowed);
  });
}

test("country fields match across languages without taking a local place", () => {
  const names = ["国家/地区", "国家地区", "国家或地区", "国家或者地区", "国家", "Country/Region", "Country"];
  for (const label of names) {
    assert.equal(helpers.isChinaChoice({ label, inputType: "select" }, "中国"), true, label);
    for (const key of names) {
      const matches = helpers.buildRuleBasedMatches([
        { fieldId: "place", label: "所在地区", name: "country" },
        { fieldId: "nation", label }
      ], [
        { group: "基本信息", key: "期望地区", value: "深圳市" },
        { group: "基本信息", key, value: "中国" }
      ]);
      assert.deepEqual(matches, [{ fieldId: "nation", value: "中国" }], label + " / " + key);
    }
  }
});

test("nationality stays available to the AI while China choice validation still applies", () => {
  for (const label of ["国籍", "国籍/地区", "Nationality"]) {
    const field = { fieldId: "nation", label, inputType: "select" };
    const resume = { group: "基本信息", key: label, value: "中国" };
    assert.equal(helpers.isChinaChoice(field, resume.value), true, label);
    for (const choices of [[], options(["中国", "其他"])]) {
      assert.deepEqual(helpers.buildRuleBasedMatches([{ ...field, options: choices }],
        [resume, { ...resume, key: "国家/地区" }]), [], label);
    }
    assert.deepEqual(helpers.buildRuleBasedMatches([{ ...field, label: "国家/地区" }], [resume]), [], label);
  }
});

test("region matching rejects non-country labels and experience or intent groups on either side", () => {
  const country = { group: "基本信息", key: "国家/地区", value: "中国" };
  const field = { fieldId: "nation", label: country.key, group: "基本信息" };
  for (const label of ["地区", "办公地区", "期望地区", "面试地区", "学校地区", "居住地区", "所在地区", "Region", "Work country"]) {
    assert.deepEqual(helpers.buildRuleBasedMatches([{ ...field, label, name: "country" }], [country]), [], label);
    assert.deepEqual(helpers.buildRuleBasedMatches([field], [{ ...country, key: label }]), [], label);
  }
  assert.deepEqual(helpers.buildRuleBasedMatches([{ ...field, label: "期望地区", name: "regionName" }],
    [country, { key: "姓名", value: "测试用户" }]), []);
  assert.deepEqual(helpers.buildRuleBasedMatches([{ ...field, label: "请选择", placeholder: "国家/地区" }], [country]),
    [{ fieldId: "nation", value: "中国" }]);
  assert.deepEqual(helpers.buildRuleBasedMatches([{ ...field, label: "所在地区", placeholder: "请选择国家/地区" }], [country]), []);
  for (const group of ["工作经历 1", "实习经历", "教育经历", "项目经历", "校园经历", "科研经历", "求职意向", "Work Experience"]) {
    assert.deepEqual(helpers.buildRuleBasedMatches([{ ...field, group }], [country]), [], group);
    assert.deepEqual(helpers.buildRuleBasedMatches([field], [{ ...country, group }]), [], group);
  }
});

test("mainland choice: country labels and evidence stay scoped to the applicant", () => {
  const choose = (names, evidence, value = "China") => {
    const field = { fieldId: "cn", label: "国家/地区", inputType: "select", options: options(names) };
    const resume = Object.entries({ "国家/地区": value, ...evidence }).map(([key, value]) => ({ group: "基本信息", key, value }));
    return helpers.buildRuleBasedMatches([field], resume)[0]?.value;
  };
  const id = { 证件类型: "中国居民身份证", 手机: "13800138000" };
  for (const label of ["中国大陆", "中国内地", "大陆", "内地", "中国（大陆）", "中国 (不含港澳台)",
    "Mainland China", "Chinese Mainland", "China (Mainland)", "China Mainland"]) {
    assert.equal(choose([label, "中国香港", "其他"], id), label);
  }
  assert.equal(choose(["中国大陆", "China"], id, "中国"), "China");
  assert.equal(choose(["中国大陆"], { ...id, 手机区号: "+86" }), "中国大陆");
  assert.equal(choose(["中国大陆"], { 证件类型: "身份证", 固定电话: "010-12345678" }), "中国大陆");
  assert.equal(choose(["中国大陆", "中国内地"], id), undefined);
  assert.equal(choose(["中国大陆"], { ...id, 紧急联系人手机: "+85251234567" }), "中国大陆");
  for (const evidence of [{ 父亲证件类型: "居民身份证" }, { 证件号码: "110105194912310021" }, { 证件号码: "820000200002290021" },
    { 证件类型: "护照", 证件号码: "11010519491231002X" }, { ...id, 证件号码: "830000199201300022" },
    { ...id, 手机: "+85361234567" }, { ...id, 手机: "+886912345678" }, { ...id, 手机: "+1 202 555 0199" }]) {
    assert.equal(choose(["中国大陆", "其他"], evidence, "中国"), undefined);
  }
});

for (const [labels, mainlandOnly] of [
  [["中国 China", "美国 United States", "日本 Japan"], false],
  [["中国（含港澳台）", "外国"], false],
  [["中国大陆地区", "港澳台地区", "海外"], true]
]) {
  for (const id of [true, false]) {
    test(`country fallback: ${labels[0]} ${id ? "with" : "without"} ID`, () => {
      const resume = id ? [{ key: "证件类型", value: "身份证" }] : [];
      const expected = mainlandOnly && !id ? -1 : 0;
      for (const label of ["国籍", "国家/地区"]) {
        const field = { label, inputType: "select", options: options(labels) };
        const chosen = helpers.choiceValue(field, "中国", resume);
        const control = helpers.controlChoiceValue({ label, mainlandChina: id }, field.options, "中国");
        assert.equal(helpers.isValueValidForField(field, "中国", resume), expected >= 0);
        assert.equal(helpers.findSelectOptionIndex(field.options, chosen), expected);
        assert.equal(helpers.findSelectOptionIndex(field.options, control), expected);
      }
    });
  }
}

test("country fallback: mainland qualifiers, ambiguity and standalone China", () => {
  const choose = (labels, id = true) => helpers.controlChoiceValue({ label: "国籍", mainlandChina: id }, options(labels), "China");
  for (const name of ["大陆地区", "内地地区", "中国内地地区", "中国大陆（不含港澳台）", "中国（大陆地区）", "Mainland China (PRC)"]) {
    assert.equal(choose([name, "Hong Kong, China"]), name);
  }
  assert.equal(choose(["中国大陆地区", "内地（不含港澳台）"]), "");
  assert.equal(choose(["中国大陆地区", "内地地区", "中国"]), "中国");
  assert.equal(choose(["Mainland China (PRC)", "Japan"], false), null);
  for (const label of ["中国（不含港澳台地区）", "中国大陆 Mainland China"]) {
    const field = { label: "国籍", inputType: "radio", options: [label, "其他"] };
    assert.equal(helpers.isValueValidForField(field, "中国", []), false);
  }
});

test("findSelectOptionIndex: synonyms stay inside their own meaning", () => {
  const index = (list, value) => helpers.findSelectOptionIndex(options(list), value);
  // 学历和学位不混。
  assert.equal(index(["学士", "硕士", "博士"], "本科"), -1);
  assert.equal(index(["本科", "硕士研究生"], "学士"), -1);
  // 国标里「群众」和「无党派民主人士」是两项。
  assert.equal(index(["无党派民主人士", "中共党员"], "群众"), -1);
  assert.equal(index(["无党派民主人士", "群众"], "无党派人士"), 0);
  // 「中国」不当成「中国大陆」：港澳台居民的国籍也是中国。
  assert.equal(index(["中国大陆", "中国香港", "中国澳门", "中国台湾"], "中国"), -1);
  // 「健康」「良好」不当同义。
  assert.equal(index(["健康", "一般", "较差"], "良好"), -1);
  // 单写「党员」不收：民主党派的党员也这么写，几项都沾边时照旧不选。
  assert.equal(index(["中共党员", "中共预备党员", "农工党党员", "致公党党员"], "党员"), -1);
  // 外语等级只在选项里至少有两种外语等级时才用：计算机等级题的「四级」不收「CET-4」。
  assert.equal(index(["一级", "二级", "三级", "四级"], "CET-4"), -1);
  assert.equal(index(["英语四级", "未通过"], "CET-4"), -1);
  assert.equal(index(["CET-4", "CET-6", "未通过"], "四级"), 0);
  // 两项都是同组的写法：不猜。
  assert.equal(index(["中共党员", "中国共产党党员", "群众"], "共产党员"), -1);
  // 同名的照旧先用。
  assert.equal(index(["汉", "汉族"], "汉族"), 1);
});

test("select validation keeps an answer whose option is written another way", () => {
  const filtered = helpers.filterValidMatches([
    { fieldId: "nation", label: "民族", inputType: "select", options: ["请选择", "汉", "回", "满"] },
    { fieldId: "party", label: "政治面貌", inputType: "select", options: ["中国共产党党员", "中国共产主义青年团团员", "群众"] }
  ], [{ fieldId: "nation", value: "汉族" }, { fieldId: "party", value: "共青团员" }]);
  assert.deepEqual(filtered, [{ fieldId: "nation", value: "汉族" }, { fieldId: "party", value: "共青团员" }]);
});

test("optionSearchText: types the part every way of writing shares, otherwise the value itself", () => {
  assert.equal(helpers.optionSearchText("土家族"), "土家");
  assert.equal(helpers.optionSearchText("共青团员"), "团员");
  assert.equal(helpers.optionSearchText("中国共产主义青年团团员"), "团员");
  assert.equal(helpers.optionSearchText(" 汉族 "), "汉");
  // 没有共有的一段（「CET-6」和「六级」，「中共党员」和「中国共产党党员」），或不在表里：照原样。
  assert.equal(helpers.optionSearchText("中共党员"), "中共党员");
  assert.equal(helpers.optionSearchText("CET-6"), "CET-6");
  assert.equal(helpers.optionSearchText("男性"), "男性");
  assert.equal(helpers.optionSearchText("北京大学"), "北京大学");
  assert.equal(helpers.optionSearchText(""), "");
});

test("findSelectOptionIndex: negated options never stand in for the positive one, and back", () => {
  assert.equal(helpers.findSelectOptionIndex(options(["全日制", "非全日制"]), "全日制"), 0);
  assert.equal(helpers.findSelectOptionIndex(options(["全日制", "非全日制"]), "非全日制"), 1);
  assert.equal(helpers.findSelectOptionIndex(options(["全日制（统招）", "在职"]), "全日制"), 0);
  assert.equal(helpers.findSelectOptionIndex(options(["全日制", "在职"]), "非全日制"), -1);
});

test("findSelectOptionIndex: placeholders and misses return -1", () => {
  assert.equal(helpers.findSelectOptionIndex(options(["请选择学历", "大学本科"]), "学历"), -1);
  assert.equal(helpers.findSelectOptionIndex(options(["男", "女"]), "保密"), -1);
  assert.equal(helpers.findSelectOptionIndex(options(["汉族"]), ""), -1);
  assert.equal(helpers.findSelectOptionIndex(null, "男"), -1);
});

test("findSelectOptionIndex: a placeholder or disabled option is never a match, even exactly", () => {
  assert.equal(helpers.findSelectOptionIndex(options(["请选择", "男", "女"]), "请选择"), -1);
  assert.equal(helpers.findSelectOptionIndex(options(["Please select", "Yes", "No"]), "Please select"), -1);
  assert.equal(helpers.findSelectOptionIndex([{ value: "x", text: "已停招", disabled: true }, { value: "y", text: "在招" }], "已停招"), -1);
  assert.equal(helpers.findSelectOptionIndex([{ value: " 1 ", text: "身份证" }], "1"), 0);
});

test("rules: an invalid first candidate does not block a valid later one", () => {
  const matches = helpers.buildRuleBasedMatches(
    [{ fieldId: "a", label: "籍贯", inputType: "select", options: ["河南省"] }],
    [
      { group: "户籍与地区", key: "籍贯县", value: "南召县" },
      { group: "户籍与地区", key: "籍贯省", value: "河南省" }
    ]
  );

  assert.deepEqual(matches, [{ fieldId: "a", value: "河南省" }]);
});

test("region: a form field's own label decides its topic before its group name", () => {
  const matches = helpers.buildRuleBasedMatches(
    [{ fieldId: "a", label: "籍贯", group: "户籍与地区", inputType: "select", options: ["河南省"] }],
    [{ group: "基本信息", key: "籍贯", value: "河南省" }]
  );

  assert.deepEqual(matches, [{ fieldId: "a", value: "河南省" }]);
});

test("region: 户口性质 is not a place and never takes 户口所在地", () => {
  const matches = helpers.buildRuleBasedMatches(
    [{ fieldId: "a", label: "户口性质", inputType: "text", options: [] }],
    [{ group: "户籍与地区", key: "户口所在地省", value: "河南省" }]
  );

  assert.deepEqual(matches, []);
});

test("person scope: shortened emergency labels and a generic 家庭主要成员 name stay off the applicant", () => {
  const byId = new Map(helpers.buildRuleBasedMatches(
    [
      { fieldId: "own-name", label: "姓名", inputType: "text", options: [] },
      { fieldId: "emg", label: "紧急联系电话", inputType: "text", options: [] }
    ],
    [
      { group: "家庭主要成员", key: "姓名", value: "张父" },
      { group: "基本信息", key: "手机", value: "13800000000" },
      { group: "基本信息", key: "姓名", value: "张三" }
    ]
  ).map((match) => [match.fieldId, match.value]));

  assert.equal(byId.get("own-name"), "张三");
  assert.equal(byId.has("emg"), false, "the applicant's own mobile is not an emergency contact number");
});

test("region: exam origin is never filled from native place", () => {
  const matches = helpers.buildRuleBasedMatches(
    [
      { fieldId: "a", label: "籍贯", inputType: "select", options: ["河南省"] },
      { fieldId: "b", label: "高考生源地", inputType: "select", options: ["河南省"] }
    ],
    [
      { group: "户籍与地区", key: "籍贯省", value: "河南省" },
      { group: "户籍与地区", key: "籍贯市", value: "南阳市" },
      { group: "户籍与地区", key: "高考生源地省", value: "河南省" }
    ]
  );

  const byId = new Map(matches.map((m) => [m.fieldId, m.value]));
  assert.equal(byId.get("a"), "河南省");
  assert.equal(byId.get("b"), "河南省");
  assert.ok(!matches.some((m) => m.value === "南阳市"));
});

// #429 一个级联框从省选到区县（content.js 给这类字段写 cascade）：简历里分开存的省、市、县拼成一条路径。
test("region: a cascader for 籍贯 gets province/city/county joined, from its own question only", () => {
  const resume = [
    { group: "户籍与地区", key: "籍贯省", value: "河南省" },
    { group: "户籍与地区", key: "籍贯市", value: "南阳市" },
    { group: "户籍与地区", key: "籍贯县", value: "南召县" },
    { group: "户籍与地区", key: "户口所在地省", value: "广东省" },
    { group: "户籍与地区", key: "户口所在地市", value: "深圳市" },
    { group: "户籍与地区", key: "高考生源地省", value: "湖北省" }
  ];
  const matches = helpers.buildRuleBasedMatches([
    { fieldId: "native", label: "籍贯", inputType: "select", options: [], cascade: true },
    { fieldId: "hukou", label: "户口所在地", inputType: "select", options: [], cascade: true },
    { fieldId: "origin", label: "高考生源地", inputType: "select", options: [], cascade: true }
  ], resume);
  const byId = new Map(matches.map((m) => [m.fieldId, m.value]));
  assert.equal(byId.get("native"), "河南省/南阳市/南召县");
  assert.equal(byId.get("hukou"), "广东省/深圳市");
  // 只有省：不拼，照原来填省。
  assert.equal(byId.get("origin"), "湖北省");
});

test("region: a cascader that names its own level, or a plain select, still takes one level", () => {
  const resume = [
    { group: "户籍与地区", key: "籍贯省", value: "河南省" },
    { group: "户籍与地区", key: "籍贯市", value: "南阳市" }
  ];
  assert.deepEqual(helpers.buildRuleBasedMatches(
    [{ fieldId: "a", label: "籍贯（省）", inputType: "select", options: [], cascade: true }], resume), [{ fieldId: "a", value: "河南省" }]);
  assert.deepEqual(helpers.buildRuleBasedMatches(
    [{ fieldId: "a", label: "籍贯", inputType: "select", options: ["河南省"] }], resume), [{ fieldId: "a", value: "河南省" }]);
});

test("region: a single generic custom-select for 籍贯/户口 composes province/city/county, while paired fields keep one level", () => {
  const resume = [
    { group: "户籍与地区", key: "籍贯省", value: "安徽省" },
    { group: "户籍与地区", key: "籍贯市", value: "合肥市" },
    { group: "户籍与地区", key: "户口所在地省", value: "广东省" },
    { group: "户籍与地区", key: "户口所在地市", value: "深圳市" },
    { group: "户籍与地区", key: "户口所在地区县", value: "南山区" },
    { group: "户籍与地区", key: "户口性质", value: "城镇" }
  ];
  const single = helpers.buildRuleBasedMatches([
    { fieldId: "native", label: "籍贯", inputType: "select", options: [], dynamicOptions: true, genericSelect: true },
    { fieldId: "hukou", label: "户口所在地", inputType: "select", options: [], dynamicOptions: true, genericSelect: true },
    { fieldId: "hukouType", label: "户口性质", inputType: "select", options: ["城镇", "农村"] }
  ], resume);
  const byId = new Map(single.map((m) => [m.fieldId, m.value]));
  assert.equal(byId.get("native"), "安徽省/合肥市");
  assert.equal(byId.get("hukou"), "广东省/深圳市/南山区");
  assert.equal(byId.get("hukouType"), "城镇");
  // 同主题拆成两框（省 + 市）或属于联动组时，不能拼成整条路径吞掉市。
  const paired = helpers.buildRuleBasedMatches([
    { fieldId: "p", label: "籍贯", inputType: "select", options: [], dynamicOptions: true, genericSelect: true },
    { fieldId: "c", label: "籍贯（市）", inputType: "select", options: [], dynamicOptions: true, genericSelect: true }
  ], resume);
  assert.deepEqual(paired, [{ fieldId: "p", value: "安徽省" }, { fieldId: "c", value: "合肥市" }]);
  // 非通用自定义下拉（如只列省的组件库下拉，没有 genericSelect）照旧只取省。
  const libSelect = helpers.buildRuleBasedMatches(
    [{ fieldId: "a", label: "籍贯", inputType: "select", options: [], dynamicOptions: true }], resume
  );
  assert.deepEqual(libSelect, [{ fieldId: "a", value: "安徽省" }]);
});

test("region: a 户籍 group name does not turn 籍贯 into hukou", () => {
  const matches = helpers.buildRuleBasedMatches(
    [{ fieldId: "a", label: "籍贯", inputType: "select", options: ["河南省"] }],
    [{ group: "户籍与地区", key: "籍贯省", value: "河南省" }]
  );

  assert.deepEqual(matches, [{ fieldId: "a", value: "河南省" }]);
});

test("region: province, city and county each take their own level", () => {
  const matches = helpers.buildRuleBasedMatches(
    [
      { fieldId: "p", label: "户口所在地", placeholder: "请选择省", inputType: "select", options: ["河南省"] },
      { fieldId: "c", label: "户口所在地", placeholder: "请选择市", inputType: "select", options: ["南阳市"] },
      { fieldId: "d", label: "户口所在地", placeholder: "请选择区县", inputType: "select", options: ["南召县"] }
    ],
    [
      { group: "户籍与地区", key: "户口所在地省", value: "河南省" },
      { group: "户籍与地区", key: "户口所在地市", value: "南阳市" },
      { group: "户籍与地区", key: "户口所在地区县", value: "南召县" }
    ]
  );

  const byId = new Map(matches.map((m) => [m.fieldId, m.value]));
  assert.equal(byId.get("p"), "河南省");
  assert.equal(byId.get("c"), "南阳市");
  assert.equal(byId.get("d"), "南召县");
});

test("region: the 区 in 地区 is not a county level", () => {
  const matches = helpers.buildRuleBasedMatches(
    [{ fieldId: "p", label: "籍贯地区", inputType: "select", options: ["河南省"] }],
    [
      { group: "户籍与地区", key: "籍贯省", value: "河南省" },
      { group: "户籍与地区", key: "籍贯县", value: "南召县" }
    ]
  );

  assert.deepEqual(matches, [{ fieldId: "p", value: "河南省" }]);
});

// 工行把紧急联系人放在「个人基本信息」分组下，紧急联系人的姓名和电话曾被填成本人的。
test("person scope: emergency contact and parents never take the applicant's own values", () => {
  const resumeFields = [
    { group: "基本信息", key: "姓名", value: "张三" },
    { group: "基本信息", key: "手机", value: "13800000000" },
    { group: "联系方式", key: "紧急联系人姓名", value: "张父" },
    { group: "联系方式", key: "紧急联系人电话", value: "13700000000" },
    { group: "家庭主要成员", key: "父亲姓名", value: "张父" }
  ];
  const formFields = [
    { fieldId: "own-name", label: "真实姓名", inputType: "text", options: [] },
    { fieldId: "own-phone", label: "移动电话", inputType: "text", options: [] },
    { fieldId: "emg-name", label: "紧急联系人", placeholder: "请输入姓名", inputType: "text", options: [], group: "个人基本信息" },
    { fieldId: "emg-phone", label: "紧急联系人电话", inputType: "text", options: [], group: "个人基本信息" },
    { fieldId: "father-name", label: "请输入姓名", inputType: "text", options: [], group: "父亲" },
    { fieldId: "mother-name", label: "请输入姓名", inputType: "text", options: [], group: "母亲" }
  ];

  const byId = new Map(helpers.buildRuleBasedMatches(formFields, resumeFields).map((m) => [m.fieldId, m.value]));

  assert.equal(byId.get("own-name"), "张三");
  assert.equal(byId.get("own-phone"), "13800000000");
  assert.equal(byId.get("emg-name"), "张父");
  assert.equal(byId.get("emg-phone"), "13700000000");
  assert.equal(byId.get("father-name"), "张父");
  assert.equal(byId.has("mother-name"), false, "no mother data, so nothing, and certainly not the applicant or father");
});

test("person scope: an unspecified family member row gets neither the applicant nor a guessed relative", () => {
  const matches = helpers.buildRuleBasedMatches(
    [{ fieldId: "member", label: "姓名", inputType: "text", options: [], group: "家庭成员" }],
    [
      { group: "基本信息", key: "姓名", value: "张三" },
      { group: "家庭主要成员", key: "父亲姓名", value: "张父" }
    ]
  );

  assert.deepEqual(matches, []);
});

// 简历字段名认得出类别时只按名字算：手机号也是 8 到 18 位数字，纯数字的身份证号也像电话。
const ruleValues = (formFields, resumeFields) =>
  Object.fromEntries(helpers.buildRuleBasedMatches(formFields, resumeFields).map((m) => [m.fieldId, m.value]));
const textField = (fieldId, label, extra = {}) => ({ fieldId, label, inputType: "text", options: [], ...extra });

test("rules: a mobile listed before the ID number does not fill the ID field", () => {
  const byId = ruleValues(
    [textField("name", "姓名"), textField("id", "证件号码"), textField("phone", "手机"), textField("mail", "邮箱")],
    [
      { group: "基本信息", key: "姓名", value: "测试用户" },
      { group: "基本信息", key: "手机", value: "13800138000" },
      { group: "基本信息", key: "身份证号", value: "110101199003071234" },
      { group: "基本信息", key: "邮箱", value: "tester@example.com" }
    ]
  );

  assert.deepEqual(byId, { name: "测试用户", id: "110101199003071234", phone: "13800138000", mail: "tester@example.com" });
});

test("rules: an ID number listed before the mobile does not fill the phone field", () => {
  const byId = ruleValues(
    [textField("phone", "手机号码"), textField("id", "证件号码")],
    [
      { group: "基本信息", key: "证件号码", value: "110101199003071234" },
      { group: "联系方式", key: "手机号码", value: "13800138000" }
    ]
  );

  assert.deepEqual(byId, { phone: "13800138000", id: "110101199003071234" });
});

// 群里反映的手机号和身份证号填反：题目写着证件号码，name、id 或占位文字里却带着 mobile、phone、手机。
// 几样拼在一起找时电话排在证件号前面，这种框被认成了电话。以题目为准，题目认不出再依次看 aria-label、占位文字、name、id。
test("field kind goes by the question before the aria-label, placeholder, name and id", () => {
  const kind = (field) => helpers.inferFieldSemantic(field);
  assert.equal(kind({ label: "身份证号码", name: "mobile" }), "id_number");
  assert.equal(kind({ label: "证件号码", placeholder: "请输入手机号码" }), "id_number");
  assert.equal(kind({ label: "证件号码", idAttr: "contactPhone" }), "id_number");
  assert.equal(kind({ label: "证件号码", placeholder: "请输入手机号码", name: "mobile", idAttr: "contactPhone" }), "id_number");
  assert.equal(kind({ label: "身份证号码", ariaLabel: "请输入手机号码" }), "id_number");
  assert.equal(kind({ ariaLabel: "身份证号码", name: "mobile" }), "id_number");
  assert.equal(kind({ label: "手机号码", name: "idNumber", placeholder: "请输入身份证号" }), "phone");
  // 题目认不出时，依次看后面几样。
  assert.equal(kind({ label: "号码", ariaLabel: "身份证号", placeholder: "请输入手机号" }), "id_number");
  assert.equal(kind({ label: "号码", placeholder: "请输入身份证号", name: "mobile" }), "id_number");
  assert.equal(kind({ label: "号码", placeholder: "请输入手机号", name: "idNumber" }), "phone");
  assert.equal(kind({ label: "请填写", placeholder: "请输入", name: "idNumber", idAttr: "mobile" }), "id_number");
  assert.equal(kind({ name: "mobile", idAttr: "idNumber" }), "phone");
  assert.equal(kind({ idAttr: "mobile" }), "phone");
  assert.equal(kind({ label: "备注", placeholder: "选填" }), "");
});

// 「联系方式」是泛称：只靠它认成电话的，后面几样写明了邮箱就是邮箱，写明了手机就是手机，都没写才按电话。
// 后面认出的是别的类（name 是 contactName）不算，还按电话。
test("a 联系方式 question is a phone unless what follows says email", () => {
  const kind = (field) => helpers.inferFieldSemantic(field);
  assert.equal(kind({ label: "联系方式", placeholder: "请输入邮箱" }), "email");
  assert.equal(kind({ label: "联系方式", placeholder: "请输入手机号" }), "phone");
  assert.equal(kind({ label: "联系方式" }), "phone");
  assert.equal(kind({ label: "联系方式", ariaLabel: "联系方式", name: "email" }), "email");
  assert.equal(kind({ label: "联系方式", name: "contactName" }), "phone");
  assert.equal(kind({ label: "联系方式", name: "contactName", idAttr: "contactEmail" }), "email");
  // 同一样文字里泛称和明确的词都有，按明确的算。
  assert.equal(kind({ label: "联系方式（邮箱）", placeholder: "请输入手机号" }), "email");
  assert.equal(kind({ label: "联系方式/Email" }), "email");
  assert.equal(kind({ label: "联系方式（手机）", placeholder: "请输入邮箱" }), "phone");
  assert.equal(kind({ label: "联系电话", placeholder: "请输入邮箱" }), "phone");

  assert.deepEqual(ruleValues(
    [textField("contact", "联系方式", { placeholder: "请输入邮箱" }), textField("phone", "联系方式", { placeholder: "请输入手机号" })],
    [{ group: "基本信息", key: "手机号码", value: "13812345678" }, { group: "基本信息", key: "邮箱", value: "tester@example.com" }]
  ), { contact: "tester@example.com", phone: "13812345678" });
});

// 同一个原因：name 是 schoolName、majorName 的框，拼在一起找会先碰上「name」，认成姓名，本人的姓名填进了毕业学校。
test("a school or major question is not taken for the name because of its name attribute", () => {
  assert.equal(helpers.inferFieldSemantic({ label: "毕业学校", name: "schoolName" }), "school");
  assert.equal(helpers.inferFieldSemantic({ label: "所学专业", name: "majorName" }), "major");
  assert.deepEqual(ruleValues(
    [textField("school", "毕业学校", { name: "schoolName" }), textField("name", "姓名", { name: "realName" })],
    [{ group: "基本信息", key: "姓名", value: "测试用户" }, { group: "教育经历", key: "学校", value: "示例大学" }]
  ), { name: "测试用户" });
});

const MOBILE = "13812345678";
const ID_18 = "110101199003071233";

test("value validation keeps mobiles out of ID fields and 18-digit ID numbers out of phone fields", () => {
  const fields = [{ fieldId: "phone", label: "手机号码" }, { fieldId: "id", label: "身份证号码" }];
  const kept = (matches) => helpers.filterValidMatches(fields, matches);

  // AI 把两个值对调了，或本地认错了框。
  assert.deepEqual(kept([{ fieldId: "phone", value: ID_18 }, { fieldId: "id", value: MOBILE }]), []);
  assert.deepEqual(kept([{ fieldId: "phone", value: "110101 19900307 1233" }, { fieldId: "id", value: "138 1234 5678" }]), []);
  assert.deepEqual(kept([{ fieldId: "id", value: "8613812345678" }]), []);
  // 带短横的不当证件号：去掉短横就成了 8 到 18 位数字的座机、日期也不收；带短横的身份证号进不了手机框。
  assert.deepEqual(kept([
    { fieldId: "id", value: "010-12345678" }, { fieldId: "id", value: "2001-05-07" }, { fieldId: "id", value: "138-1234-5678" },
    { fieldId: "phone", value: "110101-19900307-1233" }
  ]), []);
  // AI 回的值不是字符串时照样核对，不抛错。
  assert.deepEqual(kept([{ fieldId: "id", value: 13812345678 }, { fieldId: "phone", value: null }, { fieldId: "id", value: undefined }]), []);
  assert.deepEqual(kept([{ fieldId: "phone", value: 13812345678 }]), [{ fieldId: "phone", value: 13812345678 }]);
  // 对的照旧收下：手机、座机、带 X 的身份证号，别的证件的 8 位号码。
  const right = [
    { fieldId: "phone", value: MOBILE }, { fieldId: "phone", value: "+86 138 1234 5678" }, { fieldId: "phone", value: "010-12345678" },
    { fieldId: "id", value: ID_18 }, { fieldId: "id", value: "11010519491231002X" }, { fieldId: "id", value: "12345678" }
  ];
  assert.deepEqual(kept(right), right);
});

test("rules: crossed name, id and placeholder attributes still put each number in its own field", () => {
  const forms = [
    textField("id", "证件号码", { name: "mobile", idAttr: "contactPhone", placeholder: "请输入手机号码" }),
    textField("phone", "手机号码", { name: "idcard" })
  ];
  const mine = [{ group: "基本信息", key: "手机号码", value: MOBILE }, { group: "基本信息", key: "身份证号", value: ID_18 }];
  const unnamed = [{ group: "补充字段", key: "号码1", value: MOBILE }, { group: "补充字段", key: "号码2", value: ID_18 }];

  for (const resume of [mine, [...mine].reverse(), unnamed, [...unnamed].reverse()]) {
    assert.deepEqual(ruleValues(forms, resume), { id: ID_18, phone: MOBILE }, resume.map((field) => field.key).join(","));
    assert.deepEqual(ruleValues([...forms].reverse(), resume), { id: ID_18, phone: MOBILE });
  }
});

test("rules: a named field of another kind is not taken for its look-alike value", () => {
  const byId = ruleValues(
    [textField("id", "身份证号"), textField("phone", "联系电话"), textField("gender", "性别"), textField("birth", "出生日期")],
    [
      { group: "基本信息", key: "姓名", value: "李亚男" },
      { group: "补充字段", key: "学位证书编号", value: "1028712023001234" },
      { group: "基本信息", key: "Mobile", value: "13800138000" },
      { group: "教育补充", key: "毕业时间", value: "2026-06" },
      { group: "实习经历", key: "示例科技实习经历-起止时间", value: "2023.06-2023.08" },
      { group: "基本信息", key: "性别", value: "女" },
      { group: "基本信息", key: "出生年月", value: "2001-05" },
      { group: "基本信息", key: "身份证号", value: "110101199003071234" }
    ]
  );

  assert.deepEqual(byId, { id: "110101199003071234", phone: "13800138000", gender: "女", birth: "2001-05" });
});

test("rules: keys the table cannot name are still matched by what the value looks like", () => {
  const byId = ruleValues(
    [textField("id", "证件号码"), textField("phone", "手机"), textField("gender", "性别"), textField("mail", "邮箱")],
    [
      { group: "补充字段", key: "号码1", value: "110101199003071234" },
      { group: "补充字段", key: "号码2", value: "13800138000" },
      { group: "补充字段", key: "Sex", value: "女" },
      { group: "联系方式", key: "电子邮件", value: "tester@example.com" }
    ]
  );

  assert.deepEqual(byId, { id: "110101199003071234", phone: "13800138000", gender: "女", mail: "tester@example.com" });
});

test("person scope: family and emergency numbers stay with their own person and kind", () => {
  const byId = ruleValues(
    [
      textField("own-phone", "手机号码"),
      textField("own-id", "证件号码"),
      textField("father-id", "身份证号", { group: "父亲" }),
      textField("father-phone", "联系电话", { group: "父亲" }),
      textField("member-phone", "联系电话", { group: "家庭成员" }),
      textField("emg-phone", "紧急联系人电话")
    ],
    [
      { group: "家庭主要成员", key: "父亲联系电话", value: "13900000000" },
      { group: "联系方式", key: "紧急联系人电话", value: "13700000000" },
      { group: "基本信息", key: "证件号码", value: "110101199003071234" },
      { group: "联系方式", key: "手机号码", value: "13800138000" }
    ]
  );

  assert.deepEqual(byId, {
    "own-phone": "13800138000",
    "own-id": "110101199003071234",
    "father-phone": "13900000000",
    "emg-phone": "13700000000"
  });
});

// 合并后模板字段排在「我的信息」前面：模板里的微信、QQ、学号、准考证号不能顶替「我的信息」里的手机和证件号码。
test("rules: other numbers in the template do not stand in for the profile's mobile and ID number", () => {
  const profile = require("../extension/profile-fields.js");
  const mine = profile.profileToResumeFields({ values: { phone: "13800138000", idNumber: "110101199003071234" } });
  const forms = [textField("name", "姓名"), textField("phone", "手机号码"), textField("id", "证件号码"), textField("mail", "邮箱")];
  for (const other of [
    { key: "微信", value: "13911112222" },
    { key: "QQ", value: "123456789" },
    { key: "学号", value: "2019123456" },
    { key: "准考证号", value: "110105123456" }
  ]) {
    const resume = profile.mergeResumeFields([
      { group: "基本信息", key: "姓名", value: "测试用户" },
      { group: "基本信息", ...other },
      { group: "基本信息", key: "邮箱", value: "tester@example.com" }
    ], mine);

    assert.deepEqual(ruleValues(forms, resume),
      { name: "测试用户", phone: "13800138000", id: "110101199003071234", mail: "tester@example.com" }, other.key);
  }
});

// 英文简历的出生日期常写成 DOB：整个字段名是 DOB、D.O.B.、Born 才算，Adobe 不算；排在电话前也不进手机框。
test("rules: a DOB key fills the birth date and is not taken for the phone", () => {
  for (const key of ["DOB", "D.O.B.", "Born"]) {
    const byId = ruleValues(
      [textField("phone", "手机号码"), textField("birth", "出生日期"), textField("mail", "邮箱")],
      [
        { group: "Basic", key: "Adobe 认证", value: "2022.03" },
        { group: "Basic", key, value: "2001-05-07" },
        { group: "Basic", key: "Tel", value: "13800138000" },
        { group: "Basic", key: "E-mail", value: "tester@example.com" }
      ]
    );

    assert.deepEqual(byId, { phone: "13800138000", birth: "2001-05-07", mail: "tester@example.com" }, key);
  }
});

// 性别按值猜时整个值要像性别：模板里带「女」字的经历描述排在「我的信息」的性别前面，也不进性别框。
test("rules: a description that mentions 女 is not taken for the gender", () => {
  const profile = require("../extension/profile-fields.js");
  const resume = profile.mergeResumeFields([
    { group: "基本信息", key: "姓名", value: "测试用户" },
    { group: "实习经历", key: "示例服饰实习经历-工作内容", value: "负责女装线上店铺的商品上新" }
  ], profile.profileToResumeFields({ values: { gender: "女" } }));

  assert.deepEqual(ruleValues([textField("name", "姓名"), textField("gender", "性别")], resume), { name: "测试用户", gender: "女" });
});

// 字段名认得出类别时分组名也不算：「证件信息」下的准考证号、「手机与微信」下的微信、「姓名与性别」下的姓名排在前面，
// 都不能因为分组名填进证件号码、手机、性别。字段名认不出的「号码1」照旧看分组名和值。
test("rules: a group name does not turn a named field of another kind into the ID, phone or gender", () => {
  const forms = [textField("gender", "性别"), textField("name", "姓名"), textField("id", "证件号码"), textField("phone", "手机号码")];
  assert.deepEqual(ruleValues(forms, [
    { group: "证件信息", key: "准考证号", value: "110105123456" },
    { group: "证件信息", key: "身份证号", value: "110101199003071234" },
    { group: "手机与微信", key: "微信", value: "13911112222" },
    { group: "手机与微信", key: "手机", value: "13800138000" },
    { group: "姓名与性别", key: "姓名", value: "李亚男" },
    { group: "姓名与性别", key: "性别", value: "女" }
  ]), { gender: "女", name: "李亚男", id: "110101199003071234", phone: "13800138000" });

  assert.deepEqual(ruleValues([textField("id", "证件号码"), textField("phone", "手机号码")], [
    { group: "证件信息", key: "号码1", value: "110101199003071234" },
    { group: "手机与微信", key: "号码1", value: "13800138000" }
  ]), { id: "110101199003071234", phone: "13800138000" });
  // 7 位的固话按值认不出（按值要 8 位以上），只能靠分组名。
  assert.deepEqual(ruleValues([textField("phone", "联系电话")], [{ group: "联系电话", key: "号码1", value: "6123456" }]), { phone: "6123456" });
});

// 字段名自己带着「证件」「手机」「电话」就算：「证件编号」里的「编号」、「手机/邮箱」里的「邮箱」不能把它挡在外面。
test("rules: a key that names the ID or mobile itself fills it even if it also reads as another kind", () => {
  const forms = [textField("id", "证件号码"), textField("phone", "手机号码")];
  for (const key of ["证件编号", "证件账号", "证件卡号"]) {
    assert.deepEqual(ruleValues(forms, [
      { group: "基本信息", key, value: "110101199003071234" },
      { group: "联系方式", key: "手机", value: "13800138000" }
    ]), { id: "110101199003071234", phone: "13800138000" }, key);
  }
  for (const key of ["手机/邮箱", "邮箱/手机", "电话/邮箱"]) {
    assert.deepEqual(ruleValues(forms, [
      { group: "联系方式", key, value: "13800138000" },
      { group: "基本信息", key: "身份证号", value: "110101199003071234" }
    ]), { id: "110101199003071234", phone: "13800138000" }, key);
  }
});

// 字段名认不出、只能按值猜时，长得明确是手机号的不算证件号，长得明确是身份证号的不算电话：
// 「号码1」「号码2」不管谁排前面、网页先问哪一题，都不互相顶替。
test("rules: unnamed keys holding a mobile and an ID number do not swap in either order", () => {
  const mobile = { group: "补充字段", key: "号码1", value: "13800138000" };
  const idNumber = { group: "补充字段", key: "号码2", value: "11010119900307123X" };
  const plainId = { group: "补充字段", key: "号码2", value: "110101199003071234" };
  for (const resume of [[mobile, idNumber], [idNumber, mobile], [mobile, plainId], [plainId, mobile]]) {
    const id = resume.find((item) => item !== mobile).value;
    for (const forms of [
      [textField("id", "证件号码"), textField("phone", "手机号码")],
      [textField("phone", "手机号码"), textField("id", "证件号码")]
    ]) {
      assert.deepEqual(ruleValues(forms, resume), { id, phone: "13800138000" }, `${resume.map((r) => r.value)} / ${forms.map((f) => f.fieldId)}`);
    }
  }
  // 两样都说不准的号码照旧按值猜。
  assert.deepEqual(ruleValues([textField("phone", "联系电话")], [{ group: "补充字段", key: "Tel", value: "010-62345678" }]), { phone: "010-62345678" });
  assert.deepEqual(ruleValues([textField("id", "证件号码")], [{ group: "补充字段", key: "号码1", value: "12345678" }]), { id: "12345678" });
});

// 姓名和出生日期也只看字段名：分组「姓名与性别」下排在前面的性别不进姓名框，
// 分组名带「出生」的毕业时间不进出生日期框。字段名认不出的才看分组名。
test("rules: a group name does not turn a named field of another kind into the name or birth date", () => {
  assert.deepEqual(ruleValues([textField("name", "姓名"), textField("gender", "性别")], [
    { group: "姓名与性别", key: "性别", value: "女" },
    { group: "姓名与性别", key: "姓名", value: "李亚男" }
  ]), { name: "李亚男", gender: "女" });
  assert.deepEqual(ruleValues([textField("birth", "出生日期")], [
    { group: "出生与毕业", key: "毕业时间", value: "2023-06" },
    { group: "基本信息", key: "出生年月", value: "2001-05" }
  ]), { birth: "2001-05" });
  // 字段名是 schoolName 这类认作「姓名」以外类别的，分组带「姓名」也不算；认不出的「中文」照旧按分组名。
  assert.deepEqual(ruleValues([textField("name", "姓名")], [
    { group: "姓名", key: "性别", value: "女" },
    { group: "姓名", key: "中文", value: "李亚男" }
  ]), { name: "李亚男" });
});

// 以前政治面貌、学历、学位、年月这类下拉框被挡在 AI 外面，本地规则又不处理，永远填不上。
// 证件类型现在由本地规则按资料和号码填（#429），见下面的 id_type 用例。
test("worker: choice fields the rules cannot fill are sent to AI with their options", async () => {
  let body = null;
  const worker = loadWorker((request) => { body = request; });

  const result = await worker.handleAiFill({
    formFields: [
      { fieldId: "f1", label: "政治面貌", inputType: "select", tagName: "select", options: ["共青团员", "群众"] },
      { fieldId: "f2", label: "最高学历", inputType: "select", tagName: "select", options: ["大学本科", "硕士研究生"] },
      { fieldId: "f3", label: "出生年份", inputType: "select", tagName: "select", options: ["2005", "2006"] }
    ],
    resumeFields: [
      { group: "基本信息", key: "政治面貌", value: "共青团员" },
      { group: "教育背景", key: "最高学历", value: "大学本科" },
      { group: "基本信息", key: "出生年月", value: "2005-09" }
    ]
  });

  assert.equal(result.diagnostics.aiFields, 3);
  const prompt = body.user;
  for (const text of ["政治面貌", "最高学历", "出生年份", "共青团员"]) {
    assert.ok(prompt.includes(text), `${text} should reach the prompt`);
  }
});

test("worker: a rule value the field cannot accept does not count as matched", async () => {
  let body = null;
  const worker = loadWorker((request) => { body = request; });

  const result = await worker.handleAiFill({
    formFields: [{ fieldId: "g", label: "Gender", inputType: "select", tagName: "select", options: ["Herr", "Frau"] }],
    resumeFields: [{ group: "基本信息", key: "性别", value: "男" }, { group: "基本信息", key: "姓名", value: "测试用户" }]
  });

  assert.equal(result.diagnostics.ruleMatches, 0);
  assert.equal(result.diagnostics.aiFields, 1);
  // #429 第 11 项：没有一项资料填得进选项的下拉不发给 AI，记作没有对应的资料。
  assert.equal(body, null);
  assert.equal(result.diagnostics.skippedNoContext, 1);
});

test("worker: an English gender select takes M or F for 男 or 女", async () => {
  const result = await loadWorker(() => {}).handleAiFill({
    formFields: [{ fieldId: "g", label: "Gender", inputType: "select", tagName: "select", options: ["M", "F"] }],
    resumeFields: [{ group: "基本信息", key: "性别", value: "女" }]
  });
  assert.deepEqual(JSON.parse(JSON.stringify(result.matches)), [{ fieldId: "g", value: "F" }]);
  // M、F 不是全局的同义写法：只在问性别的字段上换（choiceValue）。
  assert.equal(helpers.findSelectOptionIndex(["M", "F"], "女"), -1);
  assert.equal(helpers.choiceValue({ label: "Sex", inputType: "radio", options: ["M", "F"] }, "男"), "M");
  assert.equal(helpers.choiceValue({ label: "T恤尺码", inputType: "select", options: ["S", "M", "L"] }, "男"), "男");
});

test("sex counts as a gender question only as a whole word, not inside Middlesex or Essex", async () => {
  assert.equal(helpers.inferFieldSemantic({ label: "Sex", inputType: "radio", options: ["M", "F"] }), "gender");
  assert.notEqual(helpers.inferFieldSemantic({ label: "Middlesex", inputType: "text" }), "gender");
  assert.notEqual(helpers.inferFieldSemantic({ label: "Essex campus address", inputType: "text" }), "gender");
  const result = await loadWorker(() => {}).handleAiFill({
    formFields: [{ fieldId: "school", label: "Middlesex", inputType: "text" }, { fieldId: "address", label: "Essex campus address", inputType: "text" }],
    resumeFields: [{ group: "基本信息", key: "性别", value: "男" }]
  });
  assert.equal(result.diagnostics.ruleMatches, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(result.matches)), []);
});

// #429 身份证号自检：校验码、出生日期和开头。号码都是按规则算出来的虚构号码。
test("idNumberInfo checks the check digit, the birth date and the leading code", () => {
  const info = helpers.idNumberInfo;
  assert.deepEqual(info("11010519491231002X"), { valid: true, kind: "resident" });
  assert.deepEqual(info("11010519491231002x"), { valid: true, kind: "resident" });
  assert.deepEqual(info("110105 19491231 002X"), { valid: true, kind: "resident" });
  assert.deepEqual(info("44030620050712003X"), { valid: true, kind: "resident" });
  assert.deepEqual(info("810000199408230021"), { valid: true, kind: "hkmo" });
  assert.deepEqual(info("820000200002290021"), { valid: true, kind: "hkmo" }, "2000-02-29 is a real day");
  assert.deepEqual(info("830000199201300022"), { valid: true, kind: "tw" });
  assert.deepEqual(info("911840199001010018"), { valid: true, kind: "foreign" });
  // 校验码错、日期不存在、还没到的日期、开头不是省级代码。
  assert.deepEqual(info("110105194912310021"), { valid: false, kind: "" });
  assert.deepEqual(info("110105200002300015"), { valid: false, kind: "" });
  assert.deepEqual(info("11010520991231002X"), { valid: false, kind: "" });
  assert.deepEqual(info("710000199001010015"), { valid: false, kind: "" });
  // 出生日期按本地的年月日和今天比：今天出生的算数，明天的不算。
  const W = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  const withCheck = (body) => body + "10X98765432"[[...body].reduce((sum, digit, i) => sum + W[i] * Number(digit), 0) % 11];
  const ymd = (date) => `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, "0")}${String(date.getDate()).padStart(2, "0")}`;
  const now = new Date();
  assert.equal(info(withCheck(`110105${ymd(now)}001`)).valid, true);
  assert.equal(info(withCheck(`110105${ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1))}001`)).valid, false);
  // 不是 18 位的不判：15 位一代证、护照、通行证。
  for (const value of ["110105491231002", "E12345678", "H12345678", "", null]) assert.equal(info(value), null, String(value));
});

// #727 资料里的生日只到年月，按本人身份证号补上日。
test("completeBirthDay adds the day only from the person's own valid ID number of the same month", () => {
  const item = (key, value, group = "基本信息") => ({ group, key, value });
  const id = item("证件号码", "110101200105120011");
  const run = (...fields) => helpers.completeBirthDay(fields);
  for (const month of ["2001-05", "2001.5", "2001年5月", "May 2001"]) {
    const done = run(item("出生年月", month), id);
    assert.equal(done.fields[0].value, "2001-05-12", month);
    assert.deepEqual([done.date, done.month], ["2001-05-12", month]);
  }
  // 资料已经到日的、不是同一个月的、别的日期、别人的生日都不动。
  for (const field of [item("出生日期", "2001-05-11"), item("出生年月", "2001-04"), item("毕业时间", "2001-05"), item("父亲出生年月", "2001-05", "家庭成员")]) {
    const done = run(field, id);
    assert.equal(done.fields[0], field, field.key);
    assert.deepEqual([done.date, done.month], ["2001-05-12", ""]);
  }
  // 没有能用的号码：校验码错、护照、别人的号码、两个号码生日不一样。
  const birth = item("出生年月", "2001-05");
  for (const numbers of [[], [item("证件号码", "110101200105120012")], [item("证件号码", "E12345678")], [item("父亲证件号码", id.value, "家庭成员")],
    [id, item("身份证号", "11010519491231002X")]]) {
    const done = run(birth, ...numbers);
    assert.equal(done.fields[0], birth);
    assert.deepEqual([done.date, done.month], ["", ""]);
  }
});

test("male and female never stand in for each other when only one of them is listed", () => {
  const pick = (texts, value) => helpers.findSelectOptionIndex(options(texts), value);
  assert.equal(pick(["Female"], "Male"), -1);
  assert.equal(pick(["Male"], "Female"), -1);
  assert.equal(pick(["Male / 男"], "Male"), 0);
  // 只写一个「M」的两项都沾边，照旧不选。
  assert.equal(pick(["Male / 男", "Female / 女"], "M"), -1);
  assert.equal(pick(["Cafe Barista"], "Barista"), 0);
});

test("residence permits fall back to the joint option only when the page has no separate one", () => {
  const pick = (texts, value) => { const index = helpers.findSelectOptionIndex(options(texts), value); return index < 0 ? null : texts[index]; };
  assert.equal(pick(["居民身份证", "港澳台居民居住证"], "港澳居民居住证"), "港澳台居民居住证");
  assert.equal(pick(["居民身份证", "港澳台居民居住证"], "台湾居民居住证"), "港澳台居民居住证");
  assert.equal(pick(["港澳居民居住证", "台湾居民居住证", "港澳台居民居住证"], "台湾居民居住证"), "台湾居民居住证");
  // 合写的要分到港澳还是台湾看不出来，不选。
  assert.equal(pick(["港澳居民居住证", "台湾居民居住证"], "港澳台居民居住证"), null);
  assert.equal(pick(["护照", "外国人永久居留证"], "外国人永久居留身份证"), "外国人永久居留证");
  assert.equal(pick(["护照", " 港澳台居民居住证 "], "港澳居民居住证"), " 港澳台居民居住证 ");
});

const idTypeField = (texts, extra = {}) => ({ fieldId: "type", label: "证件类型", inputType: "select", tagName: "select", options: options(texts), ...extra });
const idResume = (type, number) => [
  ...(type ? [{ group: "基本信息", key: "证件类型", value: type }] : []),
  ...(number ? [{ group: "基本信息", key: "证件号码", value: number }] : [])
];
const idTypeMatch = (field, resume) => helpers.buildRuleBasedMatches([field], resume).find((match) => match.fieldId === field.fieldId);

test("id type: without a stated type the number picks the option", () => {
  const all = ["请选择", "身份证", "护照", "港澳居民居住证", "台湾居民居住证", "港澳台居民居住证"];
  assert.deepEqual(idTypeMatch(idTypeField(all), idResume("", "11010519491231002X")), { fieldId: "type", value: "居民身份证" });
  assert.deepEqual(idTypeMatch(idTypeField(all), idResume("", "810000199408230021")), { fieldId: "type", value: "港澳居民居住证" });
  assert.deepEqual(idTypeMatch(idTypeField(all), idResume("", "830000199201300022")), { fieldId: "type", value: "台湾居民居住证" });
  // 选项只有合写的「港澳台居民居住证」：填分写的名字，选的时候落到合写那项。选项读不到（自定义下拉）时也填分写的。
  const joint = idTypeField(["居民身份证", "护照", "港澳台居民居住证"]);
  const jointValue = idTypeMatch(joint, idResume("", "810000199408230021")).value;
  assert.equal(jointValue, "港澳居民居住证");
  assert.equal(helpers.findSelectOptionIndex(joint.options, jointValue), 2);
  assert.equal(idTypeMatch(idTypeField([], { tagName: "input" }), idResume("", "830000199201300022")).value, "台湾居民居住证");
  assert.equal(idTypeMatch(idTypeField(["身份证", "护照", "外国人永久居留证"]), idResume("", "911840199001010018")).value, "外国人永久居留身份证");
  // 号码没过校验、看不出类型，或选项里没有这一类：不填。
  assert.equal(idTypeMatch(idTypeField(all), idResume("", "110105194912310021")), undefined);
  assert.equal(idTypeMatch(idTypeField(all), idResume("", "E12345678")), undefined);
  assert.equal(idTypeMatch(idTypeField(["身份证", "护照"]), idResume("", "810000199408230021")), undefined);
  // 「身份证件类型」也是证件类型；号码框的占位文字提到证件类型的照旧是号码框。
  assert.equal(idTypeMatch(idTypeField(all, { label: "身份证件类型" }), idResume("", "11010519491231002X")).value, "居民身份证");
  assert.deepEqual(ruleValues([textField("no", "证件号码", { placeholder: "请先选择证件类型" })], idResume("居民身份证", "11010519491231002X")),
    { no: "11010519491231002X" });
});

test("id type: a stated type wins, and one the number contradicts is blocked instead of filled", () => {
  const all = ["身份证", "护照", "港澳居民来往内地通行证", "港澳台居民居住证", "其他"];
  assert.deepEqual(idTypeMatch(idTypeField(all), idResume("居民身份证", "11010519491231002X")), { fieldId: "type", value: "居民身份证" });
  assert.deepEqual(idTypeMatch(idTypeField(all), idResume("护照", "E12345678")), { fieldId: "type", value: "护照" });
  assert.deepEqual(idTypeMatch(idTypeField(all), idResume("护照", "")), { fieldId: "type", value: "护照" });
  assert.deepEqual(idTypeMatch(idTypeField(all), idResume("居民身份证", "110105194912310021")), { fieldId: "type", value: "居民身份证" },
    "a number that fails the check says nothing about the type");
  assert.deepEqual(idTypeMatch(idTypeField(all), idResume("居民身份证", "810000199408230021")),
    { fieldId: "type", value: "居民身份证", blocked: "id_type_mismatch" });
  assert.deepEqual(idTypeMatch(idTypeField(all), idResume("港澳居民来往内地通行证", "11010519491231002X")),
    { fieldId: "type", value: "港澳居民来往内地通行证", blocked: "id_type_mismatch" });
  // 「我的信息」没有居住证可选，选了「其他」的按号码选；选项里也没有就填「其他」。持居民身份证却选「其他」的算对不上。
  assert.equal(idTypeMatch(idTypeField(all), idResume("其他", "830000199201300022")).value, "台湾居民居住证", "lands on the joint option");
  assert.equal(idTypeMatch(idTypeField(["身份证", "护照", "其他"]), idResume("其他", "830000199201300022")).value, "其他");
  assert.equal(idTypeMatch(idTypeField(all), idResume("其他", "11010519491231002X")).blocked, "id_type_mismatch");
  // 认得出的写法才比：同义写法、括号里的补充照样对得上；港澳和台湾的居住证不互认；认不出的写法照资料填。
  assert.deepEqual(idTypeMatch(idTypeField(all), idResume("居民身份证（二代）", "11010519491231002X")), { fieldId: "type", value: "居民身份证（二代）" });
  assert.equal(idTypeMatch(idTypeField(all), idResume("台胞证", "11010519491231002X")).blocked, "id_type_mismatch");
  assert.equal(idTypeMatch(idTypeField(all), idResume("台湾居民居住证", "810000199408230021")).blocked, "id_type_mismatch");
  assert.equal(idTypeMatch(idTypeField(all), idResume("港澳居民居住证", "830000199201300022")).blocked, "id_type_mismatch");
  assert.deepEqual(idTypeMatch(idTypeField(all), idResume("港澳台居民居住证", "830000199201300022")), { fieldId: "type", value: "港澳台居民居住证" });
  assert.deepEqual(idTypeMatch(idTypeField(all), idResume("港澳台居住证", "810000199408230021")), { fieldId: "type", value: "港澳台居住证" });
  assert.deepEqual(idTypeMatch(idTypeField(all), idResume("居民身份证 (二代)", "11010519491231002X")), { fieldId: "type", value: "居民身份证 (二代)" });
  // 资料写合写的居住证、选项分开写：按号码选分写的那项。
  const split = idTypeField(["居民身份证", "港澳居民居住证", "台湾居民居住证"]);
  assert.deepEqual(idTypeMatch(split, idResume("港澳台居民居住证", "830000199201300022")), { fieldId: "type", value: "台湾居民居住证" });
  assert.equal(idTypeMatch(idTypeField(["身份证", "护照", "其它"]), idResume("其它", "810000199408230021")).value, "其它");
  assert.equal(idTypeMatch(idTypeField(all), idResume("其它", "810000199408230021")).value, "港澳居民居住证");
  // 两种护照号都能填，核对种类时也用第一条，不拿后面的身份证号来比。
  const both = (first, second) => [{ group: "基本信息", key: "证件类型", value: "护照" },
    { group: "基本信息", key: "证件号码", value: first }, { group: "基本信息", key: "身份证号", value: second }];
  assert.deepEqual(idTypeMatch(idTypeField(all), both("123456789", "11010519491231002X")), { fieldId: "type", value: "护照" });
  assert.deepEqual(idTypeMatch(idTypeField(all), both("E12345678", "11010519491231002X")), { fieldId: "type", value: "护照" });
  // 字段名认不出（「号码1」）的号码照样按值认作证件号，和号码框一样。
  assert.equal(idTypeMatch(idTypeField(["身份证", "港澳台居民居住证"]), [{ group: "基本信息", key: "号码1", value: "810000199408230021" }]).value, "港澳居民居住证");
  // 同一张表上：号码框填的就是拿来比的那条。
  for (const [first, type, number] of [["123456789", { value: "护照" }, "123456789"], ["E12345678", { value: "护照" }, "E12345678"]]) {
    const matches = helpers.buildRuleBasedMatches([idTypeField(all), textField("no", "证件号码")], both(first, "11010519491231002X"));
    assert.deepEqual(matches, [{ fieldId: "type", ...type }, { fieldId: "no", value: number }], first);
    // 号码框排在前面也一样。
    const reversed = helpers.buildRuleBasedMatches([textField("no", "证件号码"), idTypeField(all)], both(first, "11010519491231002X"));
    assert.deepEqual(reversed, [{ fieldId: "no", value: number }, { fieldId: "type", ...type }], `${first} reversed`);
  }
  // 紧急联系人的证件类型不用本人的资料。
  assert.equal(idTypeMatch(idTypeField(all, { group: "紧急联系人" }), idResume("", "11010519491231002X")), undefined);
});

const numberMatches = (label, resume, extra) => helpers.localRuleMatches([textField("no", label, extra)], resume, require("../extension/profile-fields.js"));
const namedNumber = (key, value) => ({ group: "基本信息", key, value });

test("#728 Passport No keeps its word boundary before an instruction or qualifier", () => {
  const resume = idResume("护照", "E12345678");
  for (const label of ["Passport No.", "Passport No. *", "Passport No.（必填）", "Passport No. (Required)",
    "Passport No (if any)", "Passport Number (Required)", "Passport-No. (optional)"]) {
    assert.deepEqual(numberMatches(label, resume), [{ fieldId: "no", value: "E12345678" }], label);
    assert.equal(helpers.writeCheck({ label }, [resume[1]], resume[1].value, { resumeFields: resume }), "", label);
  }
  for (const label of ["Passport Notes", "Passport not available", "Passport Nationality", "Do you have a passport? No",
    "Passport: No", "Passport / No", "Passport Numbering"]) {
    assert.deepEqual(numberMatches(label, resume), [], label);
    assert.equal(helpers.writeCheck({ label }, [resume[1]], resume[1].value, { resumeFields: resume }), "sensitive_field", label);
  }
  for (const name of ["passportNo", "passport_no", "passportNumber"]) {
    for (const attr of ["name", "idAttr"]) assert.equal(helpers.inferFieldSemantic({ [attr]: name }), "id_number");
  }
});

const residentNo = namedNumber("身份证号", "11010519491231002X");
const passportNo = namedNumber("护照号", "E12345678");
const homeNo = namedNumber("回乡证号", "H12345678");
const residenceNo = namedNumber("证件号码", "810000199408230021");
const numericNo = namedNumber("证件号码", "12345678");

// 单独走 worker 的编号回填，避免本地规则先匹配后跳过来源核对。
function checkDocumentFields(fields, type, source, accepted = true) {
  const resume = [...idResume(type), source];
  const worker = loadWorker(() => {});
  const catalog = worker.buildCatalog(resume);
  const expected = accepted ? [{ fieldId: "no", value: source.value }] : [];
  for (const input of fields) {
    const field = textField("no", "", typeof input === "string" ? { label: input } : input);
    const found = worker.refMatches([{ fieldId: "no", ref: `r${resume.length}` }], [field], catalog);
    const ai = helpers.filterValidMatches([field], found);
    const local = helpers.localRuleMatches([field], resume, require("../extension/profile-fields.js"));
    assert.deepEqual([local, JSON.parse(JSON.stringify(ai))], [expected, expected], JSON.stringify(input));
  }
}

const residentPassport = ["身份证/护照号码", "身份证号/护照号", "身份证或护照号码", "身份证（护照）号码",
  "身份证号码（外籍填护照号码）", "护照/身份证号码", "护照或身份证号"];
const residentPermit = ["身份证号（港澳台填通行证号）"];
const mixedQuestions = [...residentPassport, ...residentPermit, "身份证/护照/通行证号码", "证件号码（如护照号）",
  "ID Number / Passport Number", "证件号码（身份证/护照）", "身份证件号码", "身份证明号码"];
for (const [type, source] of [["居民身份证", residentNo], ["护照", passportNo], ["回乡证", homeNo]]) {
  test(`#728 revised: mixed document questions accept ${type}`, () => {
    const excluded = type === "回乡证" ? residentPassport : type === "护照" ? residentPermit : [];
    const item = namedNumber("证件号码", source.value);
    checkDocumentFields(mixedQuestions.filter(label => !excluded.includes(label)), type, item);
    if (excluded.length) checkDocumentFields(excluded, type, item, false);
  });
}

const kPassport = namedNumber("护照号", "K12345678");
const hkType = "港澳居民来往内地通行证";
const untypedId = namedNumber("证件号码", residentNo.value);
const untypedPassport = namedNumber("证件号码", passportNo.value);
const either = "身份证/护照号码";
const allThree = "身份证/护照/通行证号码";
for (const [label, type, items, preferred, allowed] of [
  [either, hkType, [kPassport, homeNo], kPassport, [kPassport]],
  [either, "", [homeNo, kPassport], kPassport, [kPassport]],
  [either, hkType, [residentNo, homeNo], residentNo, [residentNo]],
  ["身份证/回乡证号码", "护照", [passportNo], null, []],
  [either, "居民身份证", [residentNo, kPassport], residentNo, [residentNo]],
  [either, "护照", [residentNo, kPassport], kPassport, [residentNo, kPassport]],
  [either, hkType, [residentNo, kPassport], residentNo, [residentNo, kPassport]],
  [either, "", [residentNo, kPassport], residentNo, [residentNo, kPassport]],
  [either, "", [untypedPassport, untypedId], untypedId, [untypedId, untypedPassport]],
  [either, "", [namedNumber("证件号码", homeNo.value), kPassport], kPassport, [kPassport]],
  ["身份证/回乡证号码", hkType, [residentNo, homeNo], homeNo, [residentNo, homeNo]],
  ["身份证/回乡证号码", "护照", [passportNo, homeNo], homeNo, [homeNo]],
  [allThree, "护照", [homeNo, kPassport], kPassport, [kPassport]],
  [allThree, hkType, [kPassport, homeNo], homeNo, [homeNo]],
  [allThree, "", [homeNo, kPassport], null, [homeNo, kPassport]]
]) {
  test(`#728 listed IDs: ${label} / ${type || "未注明"} / ${items.map(item => item.key).join("、")}`, () => {
    const worker = loadWorker(() => {});
    const field = textField("no", label);
    for (const order of [items, [...items].reverse()]) {
      const resume = [...order, ...idResume(type)];
      const chosen = preferred || order.find(item => allowed.includes(item));
      assert.deepEqual(numberMatches(label, resume), chosen ? [{ fieldId: "no", value: chosen.value }] : []);
      const catalog = worker.buildCatalog(resume);
      for (const [i, item] of order.entries()) {
        const reasons = new Map();
        const found = worker.refMatches([{ fieldId: "no", ref: `r${i + 1}` }], [field], catalog, null, false, reasons);
        const accepted = allowed.includes(item);
        assert.equal(helpers.filterValidMatches([field], found)[0]?.value, accepted ? item.value : undefined);
        assert.equal(reasons.get("no"), accepted ? undefined : "sensitive_field");
      }
    }
  });
}

test("#728 listed IDs: untyped values must match a listed format and 18 digit residence cards still fit", () => {
  for (const item of [untypedId, untypedPassport, residenceNo]) checkDocumentFields([either], "", item);
  checkDocumentFields([either], "港澳居民居住证", residenceNo);
  checkDocumentFields([either], "外国人永久居留身份证", namedNumber("证件号码", "911840199001010018"));
  checkDocumentFields([either], "", namedNumber("证件号码", homeNo.value), false);
  checkDocumentFields([either], "", namedNumber("台胞证号", "12345678"), false);
  checkDocumentFields([either], "", namedNumber("通行证号", homeNo.value), false);
  checkDocumentFields(["身份证/回乡证号码"], "", namedNumber("台胞证号", "12345678"), false);
  checkDocumentFields([...residentPermit, allThree], "", namedNumber("台胞证号", "1234567801"));
});

const permitQuestions = ["回乡证/台胞证号码", "港澳通行证/回乡证号码", "港澳居民来往内地通行证/台湾居民来往大陆通行证号码"];
const travelQuestions = ["护照/通行证号码", "护照/回乡证/台胞证号码", "护照号/回乡证号", "外籍护照或港澳台通行证号码"];
for (const [type, value, permit, travel] of [
  ["居民身份证", residentNo.value, false, false],
  ["护照", passportNo.value, false, true],
  ["回乡证", homeNo.value, true, true],
  ["台胞证", "1234567801", true, true],
  ["", passportNo.value, false, false],
  ["港澳居民居住证", residenceNo.value, false, false],
  ["通行证", numericNo.value, true, true]
]) {
  for (const [questions, accepted] of [[permitQuestions, permit], [travelQuestions, travel]]) {
    test(`#728 travel-only: ${questions[0]} and variants with ${type || "未注明种类"}`, () => {
      const source = namedNumber("证件号码", value);
      checkDocumentFields(questions, type, source, accepted);
      if (!accepted) {
        for (const label of questions) {
          assert.equal(helpers.writeCheck({ label }, [source], value, { resumeFields: idResume(type, value) }), "sensitive_field", label);
        }
      }
    });
  }
}

test("#728 travel-only: a combined source key respects the stated kind and does not imply a specific document", () => {
  const key = "护照/通行证号";
  checkDocumentFields(["护照号码", ...travelQuestions], "护照", namedNumber(key, "TR1234567"));
  checkDocumentFields(["通行证号码", ...permitQuestions, ...travelQuestions], "台胞证", namedNumber(key, "1234567801"));
  checkDocumentFields(["回乡证号", ...permitQuestions], "回乡证", namedNumber("回乡证/台胞证号", homeNo.value));
  checkDocumentFields(["台胞证号", ...travelQuestions], "台胞证", namedNumber("回乡证/台胞证号", "1234567801"));
  checkDocumentFields(travelQuestions, "", namedNumber(key, "1234567801"));
  checkDocumentFields(["护照号码", "通行证号码"], "", namedNumber(key, passportNo.value), false);
  checkDocumentFields(travelQuestions, "居民身份证", namedNumber(key, residentNo.value), false);
});

test("#728 travel-only: source formats still apply and generic wording still accepts resident IDs", () => {
  for (const label of travelQuestions) {
    assert.deepEqual(numberMatches(label, idResume("回乡证", passportNo.value)), [{ fieldId: "no", value: "", blocked: "invalid_id_number" }]);
    for (const value of [residentNo.value, residenceNo.value, "ABC110180010101"]) {
      assert.equal(helpers.isValueValidForField({ label }, value), false);
    }
  }
  checkDocumentFields(["身份证/护照/通行证号码", "证件号（护照或通行证号）", "ID Number / Passport Number / 通行证号",
    "身份证件号码（护照或通行证）", "身份证明号码（护照或通行证）"], "居民身份证", residentNo);
});

test("#728 revised: mixed questions use generic source priority, aliases keep one kind", () => {
  const resume = [...idResume("居民身份证"), passportNo, residentNo];
  assert.deepEqual(numberMatches("身份证号/护照号", resume), [{ fieldId: "no", value: residentNo.value }]);
  assert.equal(helpers.writeCheck({ label: "身份证号/护照号" }, [passportNo], passportNo.value, { resumeFields: resume }), "sensitive_field");
  const hk = "港澳居民来往内地通行证（回乡证）号码";
  const tw = "台湾居民来往大陆通行证（台胞证）号码";
  checkDocumentFields([hk], "回乡证", homeNo);
  checkDocumentFields([tw], "台胞证", numericNo);
  checkDocumentFields([hk, "护照号码", "护照号（须与护照照片一致）", "通行证号码"], "居民身份证", residentNo, false);
  checkDocumentFields([tw, "身份证号码（须与身份证照片一致）"], "回乡证", homeNo, false);
});

test("#728 revised: generic number fields retain 8 and 10 digit permit numbers", () => {
  for (const type of ["回乡证", "台胞证", "通行证"]) {
    for (const value of ["12345678", "1234567801"]) checkDocumentFields(["证件号码"], type, namedNumber("证件号码", value));
  }
});

test("#728 revised: a Taiwan permit number may include its two digit issue count", () => {
  const source = namedNumber("证件号码", "1234567801");
  checkDocumentFields(["台胞证号", "台湾居民来往大陆通行证号码", "通行证号码"], "台胞证", source);
  assert.equal(helpers.isValueValidForField({ label: "回乡证号" }, source.value), false);
  assert.equal(helpers.isValueValidForField({ label: "台胞证号" }, "123456789"), false);
});

test("#728 revised: passport identifiers normalize differently from visible wording", () => {
  for (const attr of ["name", "idAttr"]) {
    checkDocumentFields(["passportNumberInput", "passportNo1", "passport_no_1", "user.passport.number", "passport[number]"]
      .map(value => ({ [attr]: value })), "护照", passportNo);
  }
  for (const attr of ["label", "ariaLabel", "placeholder"]) {
    checkDocumentFields([{ [attr]: "Passport No. (Required)" }], "护照", passportNo);
    checkDocumentFields([{ [attr]: "Passport Notes" }, { [attr]: "Passport / No" }], "护照", passportNo, false);
  }
});

test("#728 revised: 编号 also identifies a passport or permit number", () => {
  checkDocumentFields(["护照编号"], "", passportNo);
  checkDocumentFields(["通行证编号"], "", homeNo);
  checkDocumentFields(["护照编号", "通行证编号"], "居民身份证", residentNo, false);
});

for (const [type, items, selected, chosen, blocked] of [
  ["居民身份证", [passportNo, residentNo], "居民身份证", residentNo],
  ["居民身份证", [homeNo, residentNo], "居民身份证", residentNo],
  ["居民身份证", [passportNo], "居民身份证", null],
  ["", [passportNo, residentNo], "居民身份证", residentNo],
  ["其他", [passportNo, residenceNo], "港澳居民居住证", residenceNo],
  ["港澳居民居住证", [homeNo, residenceNo], "港澳居民居住证", residenceNo],
  ["", [passportNo], "", passportNo],
  ["护照", [residentNo], "护照", residentNo, "id_type_mismatch"],
  ["护照", [residentNo, passportNo], "护照", passportNo],
  ["护照", [namedNumber("证件号码", residentNo.value), passportNo], "护照", passportNo],
  ["护照", [namedNumber("护照号", residentNo.value), passportNo], "护照", passportNo],
  ["护照", [residentNo, namedNumber("证件号码", passportNo.value)], "护照", passportNo],
  ["回乡证", [residentNo, homeNo], "回乡证", homeNo],
  ["回乡证", [numericNo, homeNo], "回乡证", numericNo],
  ["回乡证", [residentNo, namedNumber("证件号码", homeNo.value)], "回乡证", homeNo],
  ["居民身份证", [residenceNo, residentNo], "居民身份证", residentNo],
  ["台胞证", [homeNo, namedNumber("通行证号", "12345678")], "台胞证", namedNumber("通行证号", "12345678")],
  ["通行证", [passportNo, homeNo], "通行证", homeNo]
]) {
  test(`#728 generic ID: ${type || "未注明"} / ${items.map(item => item.key).join("、")}`, async () => {
    const resumeFields = [...idResume(type), ...items];
    const fields = [idTypeField(["居民身份证", "护照", "回乡证", "台胞证", "通行证", "港澳居民居住证", "其他"]), textField("no", "证件号码")];
    const expected = [
      ...(selected ? [{ fieldId: "type", value: selected, ...(blocked ? { blocked } : {}) }] : []),
      ...(chosen ? [{ fieldId: "no", value: chosen.value }] : [])
    ];
    const worker = loadWorker(() => {});
    for (const formFields of [fields, [...fields].reverse()]) {
      const wanted = formFields === fields ? expected : [...expected].reverse();
      const result = await worker.handleAiFill({ formFields, resumeFields });
      assert.deepEqual(helpers.buildRuleBasedMatches(formFields, resumeFields), wanted);
      assert.deepEqual(JSON.parse(JSON.stringify(result.matches)), wanted);
    }
  });
}

for (const [type, label, selected, chosen] of [
  ["护照", "护照号码", "护照", passportNo],
  ["", "身份证号码", "居民身份证", residentNo],
  ["护照", "身份证/护照号码", "护照", passportNo]
]) {
  test(`#728 round 2: a generic question after ${label} goes to AI instead of taking a different document`, async () => {
    const first = textField("first", label);
    const generic = textField("no", "证件号码");
    const choice = idTypeField(["居民身份证", "护照"]);
    for (const items of [[residentNo, passportNo], [passportNo, residentNo]]) {
      const resumeFields = [...idResume(type), ...items];
      for (const formFields of [[first, generic, choice], [choice, first, generic], [first, choice, generic]]) {
        const expected = formFields.filter(field => field !== generic).map(({ fieldId }) =>
          ({ fieldId, value: fieldId === "type" ? selected : chosen.value }));
        let sent = [];
        const worker = loadWorker(request => { sent = JSON.parse(request.user.split("\n")[1]); });
        const result = await worker.handleAiFill({ formFields, resumeFields });
        assert.deepEqual(helpers.buildRuleBasedMatches(formFields, resumeFields), expected);
        assert.deepEqual(JSON.parse(JSON.stringify(result.matches)), expected);
        assert.deepEqual(sent.map(field => field.fieldId), ["no"]);
      }
    }
  });
}

for (const type of ["港澳居民居住证", "外国人永久居留身份证", "军官证"]) {
  test(`#728 round 2: ${type} excludes named travel documents from generic questions`, () => {
    for (const source of [passportNo, homeNo]) {
      const resumeFields = [...idResume(type), source];
      const field = textField("no", "证件号码");
      assert.deepEqual(helpers.buildRuleBasedMatches([idTypeField([type, "护照", "回乡证"]), field], resumeFields),
        [{ fieldId: "type", value: type }]);
      assert.equal(helpers.writeCheck(field, [source], source.value, { resumeFields }), "sensitive_field");
      checkDocumentFields(["证件号码"], type, source, false);
      checkDocumentFields([source.key], type, source);
    }
  });
}

test("#728 round 2: unnamed and other types still allow a named travel document", () => {
  for (const type of ["", "其他", "其它"]) {
    for (const source of [passportNo, homeNo]) checkDocumentFields(["证件号码"], type, source);
  }
});

for (const type of ["日本护照", "中华人民共和国护照", "因私普通护照", "南非护照"]) {
  test(`#728 round 2: ${type} identifies the passport source`, () => {
    checkDocumentFields(["证件号码", "护照号码"], type, namedNumber("证件号码", "TR1234567"));
  });
}

test("#728 round 2: negative descriptions do not identify a passport", () => {
  for (const type of ["非护照", "非普通护照", "并非护照", "不是护照", "无护照", "没有护照", "未持有护照"]) {
    checkDocumentFields(["护照号码"], type, namedNumber("证件号码", "TR1234567"), false);
  }
});

test("#728 explicit document questions still take their own named source", () => {
  for (const [type, label, item] of [["居民身份证", "护照号码", passportNo], ["居民身份证", "通行证号码", homeNo], ["护照", "身份证号码", residentNo]]) {
    assert.deepEqual(numberMatches(label, [...idResume(type), item]), [{ fieldId: "no", value: item.value }]);
  }
});

const taiwanNo = namedNumber("台胞证号", "12345678");
for (const [type, number] of [["护照", passportNo], ["台胞证", taiwanNo]]) {
  test(`#728 round 4: ${type} ignores eight digits from unrelated fields`, () => {
    const label = `${type}号码`;
    for (const key of ["参加工作时间", "Passport expiry date", "签证有效期", "入党时间", "号码1"]) {
      const other = namedNumber(key, key === "Passport expiry date" ? "20291231" : "20200701");
      const resumeFields = [...idResume(type), other, number];
      assert.deepEqual(numberMatches(label, resumeFields), [{ fieldId: "no", value: number.value }], key);
      assert.equal(helpers.writeCheck({ label }, [other], other.value, { resumeFields }), "sensitive_field", key);
      checkDocumentFields([label, "护照/台胞证号码"], type, other, false);
    }
  });
}

test("#728 round 4: generic and resident questions still allow custom numeric sources", () => {
  checkDocumentFields(["证件号码", either], "护照", namedNumber("号码1", "20200701"));
});

for (const label of ["护照/台胞证号码", "护照/通行证号码", "护照/回乡证号码"]) {
  test(`#728 round 4: ${label} follows the selected type in either order`, () => {
    const fields = [idTypeField(["护照", "台胞证", "回乡证"]), textField("no", label)];
    const expected = [{ fieldId: "type", value: "护照" }, { fieldId: "no", value: passportNo.value }];
    for (const other of [taiwanNo, homeNo]) {
      for (const items of [[other, passportNo], [passportNo, other]]) {
        const resume = [...idResume("护照"), ...items];
        assert.deepEqual(helpers.buildRuleBasedMatches(fields, resume), expected);
        assert.deepEqual(helpers.buildRuleBasedMatches([...fields].reverse(), resume), [...expected].reverse());
        assert.equal(helpers.writeCheck({ label }, [passportNo], passportNo.value, { resumeFields: resume }), "");
        assert.equal(helpers.writeCheck({ label }, [other], other.value, { resumeFields: resume }), "sensitive_field");
      }
      checkDocumentFields([label], "护照", other, false);
      checkDocumentFields([label], "", other);
    }
    checkDocumentFields([label, "护照号码"], "居民身份证", passportNo);
  });
}

test("#728 round 4: a named permit type narrows 通行证号 to the matching permit", () => {
  const hk = namedNumber("通行证号", homeNo.value);
  const tw = namedNumber("通行证号", taiwanNo.value);
  checkDocumentFields(["回乡证号码", "港澳居民来往内地通行证号码"], "回乡证", hk);
  checkDocumentFields(["台胞证号码"], "台胞证", tw);
  checkDocumentFields(["台胞证号码"], "回乡证", hk, false);
  checkDocumentFields(["回乡证号码"], "台胞证", tw, false);
});

test("#728 round 4: an unrelated stated type does not replace the kinds on a combined source", () => {
  for (const value of ["123456789", residentNo.value]) {
    checkDocumentFields(["护照或身份证号", either], "回乡证", namedNumber(either, value));
  }
});

test("#728 round 4: expiry and issue details after a document number are not number questions", () => {
  for (const [source, labels] of [
    [passportNo, ["护照号有效期", "护照号码有效期", "护照号码签发日期", "护照号签发机关"]],
    [residentNo, ["证件号码有效期", "身份证号有效期", "证件号有效期至", "证件号码有效期限", "身份证号码到期日", "证件号发证日期", "身份证号码发证机关"]]
  ]) {
    checkDocumentFields(labels, "", source, false);
    for (const label of labels) {
      assert.equal(helpers.writeCheck({ label }, [source], source.value), "sensitive_field", label);
      assert.deepEqual(numberMatches("证件号码", [namedNumber(label, "20291231")]), [], label);
    }
  }
  checkDocumentFields(["证件号码（有效期内的证件）", "护照号码（请填写有效护照）"], "", passportNo);
});

test("#728 round 4: an old permanent residence number survives source and value checks", () => {
  const source = namedNumber("外国人永久居留身份证号码", "ABC123456789012");
  const labels = ["证件号码", source.key];
  checkDocumentFields(labels, "", source);
  checkDocumentFields(labels, "外国人永久居留身份证", source);
  checkDocumentFields([...labels, "身份证号码"], "外国人永久居留身份证", namedNumber(source.key, "911840199001010018"));
  checkDocumentFields(["证件号码"], "", namedNumber("证件号码", source.value));
  checkDocumentFields(["护照号码", "通行证号码", "身份证号码"], "", source, false);
  for (const label of labels) {
    assert.equal(helpers.writeCheck({ label }, [source], source.value), "");
    assert.equal(helpers.isValueValidForField({ label }, source.value), true);
  }
});

test("document follow-up 1: resident questions keep numeric IDs whose stated type is not a travel document", () => {
  for (const [type, value] of [["其他", "810000199408230021"], ["港澳居民居住证", "810000199408230021"],
    ["台湾居民居住证", "830000199201300022"], ["外国人永久居留身份证", "911840199001010018"]]) {
    assert.deepEqual(numberMatches("身份证号码", idResume(type, value)), [{ fieldId: "no", value }], type);
  }
  for (const type of ["护照", "通行证", "回乡证", "台胞证"]) {
    assert.deepEqual(numberMatches("身份证号码", idResume(type, "12345678")), []);
  }
});

test("document follow-up 2: passport sources allow 6 to 9 letters and digits with at least one digit", () => {
  for (const value of ["TR1234567", "A12345678", "12AB34567", "aB123456", "M123A4567", "C01X00T47",
    "abcD5F", "123456", "12aB345", "E1234567", "S20210001"]) {
    for (const label of ["证件号码", "Passport No."]) {
      for (const resume of [idResume("护照", value), [namedNumber("护照号", value)]]) {
        assert.deepEqual(numberMatches(label, resume), [{ fieldId: "no", value }], value);
      }
    }
    assert.ok(!numberMatches("证件号码", idResume("", value)).some(match => match.value), value);
  }
  for (const value of ["AB123", "AB12345678", "1234567890", "ABCDEF", "XXXXXXXX", "AB_12345", "汉123456"]) {
    for (const label of ["护照号", "证件号码"]) {
      assert.deepEqual(numberMatches(label, idResume("护照", value)), [{ fieldId: "no", value: "", blocked: "invalid_id_number" }]);
    }
  }
  for (const key of ["学号", "工号", "微信号"]) {
    for (const value of ["TR1234567", "S20210001", "E1234567"]) {
      assert.deepEqual(numberMatches("证件号码", [...idResume("护照"), namedNumber(key, value)]), []);
    }
  }
});

test("document follow-up 3: a valid number already used by another question keeps the second one available to AI", async () => {
  const value = "11010519491231002X";
  const formFields = [textField("first", "证件号码"), textField("second", "身份证号码")];
  for (const numbers of [[namedNumber("身份证号", value), namedNumber("证件号码", "E12345678")],
    [namedNumber("证件号码", "E12345678"), namedNumber("身份证号", value)]]) {
    const resumeFields = [...idResume("居民身份证"), ...numbers];
    let sent = [];
    const worker = loadWorker(request => { sent = JSON.parse(request.user.split("\n")[1]); });
    const result = await worker.handleAiFill({ formFields, resumeFields });
    assert.deepEqual(JSON.parse(JSON.stringify(result.matches)), [{ fieldId: "first", value }]);
    assert.deepEqual(sent.map(field => field.fieldId), ["second"]);
  }
});

for (const [label, value] of [
  ["身份证号码（须与身份证照片一致）", ID_18],
  ["身份证号码（请同时上传身份证正面照）", ID_18],
  ["证件号码（以证件有效期内的为准）", ID_18],
  ["护照号（须与护照照片一致）", "E12345678"],
  ["通行证号（请核对通行证有效期）", "H12345678"]
]) {
  test(`document number wording: ${label}`, () => {
    const filled = [{ fieldId: "no", value }];
    assert.deepEqual(numberMatches(label, [namedNumber(label.split("（")[0], value)]), filled);
    assert.deepEqual(numberMatches("证件号码", [namedNumber(label, value)]), filled);
  });
}

test("document number wording: 身份证住址 and 身份证有效期 stay separate from the number", () => {
  for (const label of ["身份证住址", "身份证有效期"]) {
    assert.deepEqual(numberMatches(label, idResume("居民身份证", ID_18)), []);
    assert.deepEqual(numberMatches("证件号码", [namedNumber(label, "20300101")]), []);
  }
});

test("document follow-up 4: document dates, issuing details, addresses and photos are never numbers or format errors", () => {
  for (const key of ["护照有效期", "证件失效日期", "身份证件签发日期", "居民身份证住址", "通行证到期日", "护照签发地",
    "证件地址", "身份证照片", "证件照", "通行证签发机关", "台胞证有效期", "回乡证到期时间"]) {
    const resume = [...idResume("护照"), namedNumber(key, "20300101")];
    assert.deepEqual(numberMatches("证件号码", resume), [], key);
    assert.deepEqual(numberMatches("护照号", resume), [], key);
    assert.deepEqual(numberMatches("证件号码", [namedNumber(key, "示例")]), [], key);
    assert.deepEqual(numberMatches(key, idResume("居民身份证", ID_18)), [], key);
    assert.deepEqual(numberMatches("证件号码", [...resume, namedNumber("护照号", "E12345678")]),
      [{ fieldId: "no", value: "E12345678" }], key);
  }
});

test("document follow-up: old home return permits have ten digits after H or M", () => {
  for (const value of ["H1234567801", "m9876543202"]) {
    assert.deepEqual(numberMatches("证件号码", idResume("", value)), [{ fieldId: "no", value }]);
    assert.deepEqual(numberMatches("通行证号", idResume("回乡证", value)), [{ fieldId: "no", value }]);
    assert.deepEqual(numberMatches("身份证号码", idResume("回乡证", value)), []);
  }
  assert.equal(helpers.isValueValidForField({ label: "通行证号" }, "H123456789"), false);
});

test("ID numbers A/B: generic questions accept document formats and preserve case, resident ID questions keep the old format", () => {
  for (const label of ["证件号码", "证件号", "身份证件号码", "有效身份证件号码"]) {
    for (const [type, value] of [["", "E12345678"], ["", "eA1234567"], ["", "g98765432"], ["", "H12345678"], ["", "m76543210"],
      ["", "ABC110180010101"], ["", "abc110180010101"], ["", "a2345678"], ["居民身份证", ID_18], ["护照", "123456789"], ["台胞证", "12345678"],
      ["护照", "M123A4567"], ["护照", "c01x00T47"]]) {
      assert.deepEqual(numberMatches(label, idResume(type, value)), [{ fieldId: "no", value }], label);
    }
  }
  for (const label of ["身份证号", "身份证号码", "居民身份证号"]) {
    for (const value of ["12345678", ID_18, "11010519491231002x"]) assert.ok(helpers.isValueValidForField({ label }, value));
    for (const value of ["E12345678", "H12345678", "ABC110180010101", "M123A4567"]) {
      assert.equal(helpers.isValueValidForField({ label }, value), false);
    }
    assert.deepEqual(numberMatches(label, idResume("护照", "123456789")), []);
    assert.deepEqual(numberMatches(label, [namedNumber("通行证号", "12345678")]), []);
  }
});

test("ID numbers A: unrelated values and other number keys never supply a document number", () => {
  for (const value of [MOBILE, "010-12345678", "2001-05-07", "demo@example.test", "wxid_xxx", "ABC12345678901"]) {
    assert.equal(helpers.isValueValidForField({ label: "证件号码" }, value), false);
    assert.ok(!numberMatches("证件号码", idResume("护照", value)).some(match => match.value));
  }
  for (const key of ["微信号", "学号", "工号", "准考证号", "学生证号", "报名号", "证书编号", "账号", "邮编"]) {
    assert.deepEqual(numberMatches("证件号码", [...idResume("护照"), namedNumber(key, "E12345678")]), [], key);
  }
  assert.deepEqual(numberMatches("证件号码", [namedNumber("工号", "A2345678")]), []);
});

test("ID numbers C/D: passport and permit questions require a matching type or a number key naming the document", () => {
  for (const [label, type, value, key] of [
    ["护照号码", "护照", "E12345678", "护照号"], ["护照号", "护照", "123456789", "护照号码"],
    ["Passport No.", "护照", "M123A4567", "Passport Number"], ["通行证号码", "港澳居民来往内地通行证", "H12345678", "通行证号"],
    ["通行证号", "台胞证", "12345678", "台湾居民来往大陆通行证号码"]
  ]) {
    const filled = [{ fieldId: "no", value }];
    assert.equal(helpers.inferFieldSemantic({ label }), "id_number");
    assert.deepEqual(numberMatches(label, idResume(type, value)), filled, label);
    assert.deepEqual(numberMatches(label, [namedNumber(key, value)]), filled, key);
    assert.deepEqual(numberMatches("证件号码", [...idResume(type), namedNumber(key, value)]), filled, key);
    assert.deepEqual(numberMatches(label, idResume("", value)), []);
    assert.deepEqual(numberMatches(label, idResume("居民身份证", ID_18)), []);
    assert.deepEqual(numberMatches(label, [namedNumber("身份证号", ID_18)]), []);
    assert.equal(helpers.isValueValidForField({ label }, ID_18), false);
    assert.equal(helpers.isValueValidForField({ label }, "110101900307123"), false);
  }
  assert.deepEqual(numberMatches("护照号", idResume("回乡证", "H12345678")), []);
  assert.deepEqual(numberMatches("通行证号", idResume("护照", "123456789")), []);
  assert.deepEqual(numberMatches("台湾居民来往大陆通行证号码", idResume("回乡证", "H12345678")), []);
  assert.deepEqual(numberMatches("回乡证号码", idResume("台胞证", "12345678")), []);
  assert.deepEqual(numberMatches("护照号码", idResume("非护照", "E12345678")), []);
  assert.deepEqual(numberMatches("号码", idResume("", "E12345678"), { placeholder: "请输入护照号码" }), []);
  for (const label of ["护照有效期", "护照签发地", "护照类型", "是否有护照", "通行证有效期", "备注（AI：请填写护照号）"]) {
    assert.notEqual(helpers.inferFieldSemantic({ label }), "id_number");
    assert.equal(helpers.writeCheck({ label }, [namedNumber("护照号", "E12345678")], "E12345678"), "sensitive_field");
  }
});

test("ID numbers E/F: the type and number use the same eligible item for the same person", () => {
  const resume = [...idResume("居民身份证", "E12345678"), namedNumber("身份证号", "11010519491231002X")];
  const fields = [idTypeField(["居民身份证", "护照"]), textField("no", "证件号码")];
  for (const order of [fields, [...fields].reverse()]) {
    assert.deepEqual(ruleValues(order, resume), { type: "居民身份证", no: "11010519491231002X" });
  }
  for (const group of ["紧急联系人", "家庭成员"]) {
    for (const label of ["护照号", "证件号码"]) assert.deepEqual(numberMatches(label, idResume("护照", "E12345678"), { group }), []);
    assert.deepEqual(numberMatches("护照号", [...idResume("护照"), { group, key: "证件号码", value: "E12345678" }], { group }), []);
  }
});

test("ID numbers H: only a malformed number for the requested document is blocked, and a later usable number wins", () => {
  for (const [label, resume] of [["证件号码", idResume("", "BAD-123")], ["身份证号", idResume("居民身份证", "BAD-123")],
    ["护照号", idResume("护照", ID_18)], ["通行证号码", [namedNumber("通行证号", "BAD-123")]]]) {
    assert.deepEqual(numberMatches(label, resume), [{ fieldId: "no", value: "", blocked: "invalid_id_number" }]);
  }
  for (const resume of [[], idResume("护照"), idResume("居民身份证", "BAD-123"), idResume("", "BAD-123"), [namedNumber("证件有效期", "2026-01-01")]]) {
    assert.deepEqual(numberMatches("护照号码", resume), []);
  }
  assert.deepEqual(numberMatches("证件号码", idResume("护照")), []);
  assert.deepEqual(numberMatches("证件号码", [namedNumber("身份证件类型", "护照")]), []);
  assert.deepEqual(numberMatches("证件号码", [namedNumber("身份证有效期", "2026-01-01")]), []);
  assert.deepEqual(numberMatches("证件号码", [namedNumber("证件签发地", "某地")]), []);
  assert.deepEqual(numberMatches("通行证号", idResume("台胞证", "H12345678")), [{ fieldId: "no", value: "", blocked: "invalid_id_number" }]);
  assert.deepEqual(numberMatches("护照号", idResume("护照", "E12345678"), { inputType: "select", options: ["甲", "乙"] }), []);
  assert.deepEqual(numberMatches("证件号码", [...idResume("护照", "BAD-123"), namedNumber("护照号", "E12345678")]),
    [{ fieldId: "no", value: "E12345678" }]);
});

test("id type: a blocked match survives the validity filter and keeps the field away from the AI", async () => {
  const field = idTypeField(["身份证", "港澳台居民居住证"]);
  const resume = idResume("护照", "810000199408230021");
  const profile = require("../extension/profile-fields.js");
  // 资料写的「护照」选项里没有，也照样留着，填写时报出来。
  assert.deepEqual(helpers.localRuleMatches([field], resume, profile), [{ fieldId: "type", value: "护照", blocked: "id_type_mismatch" }]);
  let body = null;
  const worker = loadWorker((request) => { body = request; });
  const result = await worker.handleAiFill({ formFields: [field, { fieldId: "major", label: "专业", inputType: "text", options: [] }],
    resumeFields: [...resume, { group: "教育背景", key: "专业", value: "示例专业" }] });
  assert.deepEqual(JSON.parse(body.user.split("\n")[1]).map((item) => item.label), ["专业"], "the type field is not sent to the AI");
  assert.deepEqual(JSON.parse(JSON.stringify(result.matches)), [{ fieldId: "type", value: "护照", blocked: "id_type_mismatch" }]);
});

// #718：证件种类下拉和号码框共用「证件号码」题目时，按占位、aria-label 或选项改判成 id_type。
test("#718 a choice field labeled 证件号码 becomes id_type when hints or options show ID types", () => {
  const kind = (field) => helpers.inferFieldSemantic(field);
  // 题目写证件号码、占位或 aria-label / name 写证件类型的下拉判成 id_type。
  assert.equal(kind({ label: "证件号码", placeholder: "选一种证件类型", inputType: "select", options: [] }), "id_type");
  assert.equal(kind({ label: "证件号码", ariaLabel: "请选择证件种类", inputType: "select", options: [] }), "id_type");
  assert.equal(kind({ label: "证件号码", placeholder: "请选择", name: "idType", inputType: "select", options: [] }), "id_type");
  // 题目写证件号码、选项是证件名称的下拉或单选判成 id_type。
  assert.equal(kind({ label: "证件号码", placeholder: "请选择", inputType: "select", options: options(["请选择", "身份证", "护照"]) }), "id_type");
  assert.equal(kind({ label: "证件号码", inputType: "radio", options: options(["居民身份证", "护照", "回乡证"]) }), "id_type");
  assert.equal(kind({ label: "证件号码", inputType: "select", options: options(["请选择证件种类"]) }), "id_type");
  // 选项看不出、文字也没提证件类型的下拉不硬改。
  assert.equal(kind({ label: "证件号码", placeholder: "请选择", inputType: "select", options: options(["请选择", "甲", "乙"]) }), "id_number");
  // 题目写证件号码的输入框（含占位写「请先选择证件类型」）仍是 id_number。
  assert.equal(kind({ label: "证件号码", inputType: "text" }), "id_number");
  assert.equal(kind({ label: "证件号码", placeholder: "请先选择证件类型", inputType: "text" }), "id_number");

  // 改判后走现有 #429 逻辑：按 18 位身份证号能选中「身份证」，同表号码框照填号码。
  const dropdown = idTypeField(["请选择", "身份证", "护照"], { label: "证件号码", placeholder: "选一种证件类型" });
  const numberBox = textField("no", "证件号码", { placeholder: "请先选择证件类型" });
  const idNumber = "11010519491231002X";
  assert.deepEqual(helpers.buildRuleBasedMatches([dropdown, numberBox], idResume("", idNumber)), [
    { fieldId: "type", value: "居民身份证" },
    { fieldId: "no", value: idNumber }
  ]);
  assert.equal(dropdown.options[helpers.findSelectOptionIndex(dropdown.options, "居民身份证")].text, "身份证");

  // 写入核对会拦住往改判后的下拉里写证件号码，号码框照常放行。
  const source = [{ group: "基本信息", key: "证件号码", value: idNumber }];
  assert.equal(helpers.writeCheck(dropdown, source, idNumber), "sensitive_field");
  assert.equal(helpers.writeCheck(numberBox, source, idNumber), "");
});

// #429 C20：日期的哪一头、哪一部分，题目写在 name、id、aria-label 上的也认。
test("a date part reads which end of a span to take from the name or id when the label does not say it", () => {
  assert.equal(helpers.datePart("2019.09-2023.06", "month", { label: "月", name: "graduationMonth", options: [] }), "06");
  assert.equal(helpers.datePart("2019.09-2023.06", "year", { label: "年", idAttr: "start-year", options: [] }), "2019");
  assert.equal(helpers.datePart("2019.09-2023.06", "year", { label: "年", ariaLabel: "End year", options: [] }), "2023");
  assert.equal(helpers.questionHint({ label: "a", placeholder: "b", ariaLabel: "c", name: "d", idAttr: "e" }), "a b c d e");
});

test("#301 an education-level select that lists bare levels takes the same level, and a study-mode select takes 全日制", () => {
  const levels = { label: "学历", inputType: "select", options: ["博士", "MBA", "硕士", "本科", "大专"] };
  assert.equal(helpers.choiceValue(levels, "博士研究生（直博）"), "博士");
  assert.equal(helpers.choiceValue(levels, "硕士研究生"), "硕士");
  assert.equal(helpers.choiceValue(levels, "大学本科"), "本科");
  // 状态、学位、别的题都不换。
  // 「在读」不影响层次，学历栏只写了学士就是本科（学士学位只授予本科毕业）；硕士、博士学位不推。
  assert.equal(helpers.choiceValue(levels, "硕士在读"), "硕士");
  assert.equal(helpers.choiceValue(levels, "理学学士"), "本科");
  // 硕士、博士学位不是学历层次：明确不选（不会被唯一包含认成「博士」）。
  assert.equal(helpers.choiceValue(levels, "理学博士"), "");
  assert.equal(helpers.choiceValue({ ...levels, label: "最高已取得学历" }, "硕士在读"), "硕士在读");
  assert.equal(helpers.choiceValue({ ...levels, label: "学位" }, "博士研究生"), "博士研究生");
  assert.equal(helpers.choiceValue({ ...levels, options: ["博士", "博士后"] }, "博士研究生"), "博士");
  const mode = { label: "学历类型", inputType: "select", options: ["海外及港澳台", "统招全日制", "统招非全日制", "自考", "其他"] };
  assert.equal(helpers.choiceValue(mode, "博士研究生（全日制）"), "全日制");
  assert.equal(helpers.choiceValue(mode, "硕士研究生（非全日制）"), "非全日制");
  assert.equal(helpers.choiceValue(mode, "自考"), "自考");
  assert.equal(helpers.findSelectOptionIndex(mode.options, "非全日制"), 2);
});

test("#301 exactProfileMatches matches unique 成绩排名 and 计算机 in basic info with strict guards", () => {
  const profile = require("../extension/profile-fields.js");
  const resume = profile.profileToResumeFields({
    values: { classRank: "前 10%", computerLevel: "全国计算机等级考试二级" }
  });
  const local = (fields, resumeFields = resume, pageFields = fields) =>
    helpers.localRuleMatches(fields, resumeFields, profile, pageFields);

  // 基本信息里唯一的「成绩排名」得到专业排名的值；「计算机」得到计算机水平的值。
  assert.deepEqual(
    local([
      textField("rank", "成绩排名", { group: "基本信息" }),
      textField("comp", "计算机", { group: "基本信息" })
    ]),
    [
      { fieldId: "rank", value: "前 10%" },
      { fieldId: "comp", value: "全国计算机等级考试二级" }
    ]
  );

  // 下拉题「计算机」也能通过 option synonyms 选中「全国计算机等级二级」。
  assert.deepEqual(
    local([
      {
        fieldId: "comp-select",
        label: "计算机",
        group: "语言与技能",
        inputType: "select",
        options: options(["请选择", "全国计算机等级一级", "全国计算机等级二级", "无"])
      }
    ]),
    [{ fieldId: "comp-select", value: "全国计算机等级考试二级" }]
  );

  // 同一页「成绩排名」出现两次不配（直接同页出现两次，或补填时 pageFields 已有另一道同名题）。
  assert.deepEqual(
    local([
      textField("r1", "成绩排名", { group: "基本信息" }),
      textField("r2", "成绩排名", { group: "个人基本信息" })
    ]),
    []
  );
  assert.deepEqual(
    local(
      [textField("r1", "成绩排名", { group: "基本信息" })],
      resume,
      [textField("r1", "成绩排名", { group: "基本信息" }), textField("r2", "成绩排名", { group: "教育经历" })]
    ),
    []
  );

  // 在重复条目或教育经历分组里不配。
  assert.deepEqual(
    local([
      textField("repeat", "成绩排名", { group: "基本信息", repeatIndex: 1 }),
      textField("record", "计算机", { group: "基本信息", recordIndex: 2 }),
      textField("edu-rank", "成绩排名", { group: "教育经历" }),
      textField("edu-comp", "计算机", { group: "教育经历" })
    ]),
    []
  );

  // 「GPA」「绩点」「成绩」不配；「计算机科学与技术」「计算机等级证书」「计算机二级成绩」不配。
  assert.deepEqual(
    local([
      textField("gpa", "GPA", { group: "基本信息" }),
      textField("jd", "绩点", { group: "基本信息" }),
      textField("score", "成绩", { group: "基本信息" }),
      textField("cs", "计算机科学与技术", { group: "基本信息" }),
      textField("cert", "计算机等级证书", { group: "基本信息" }),
      textField("ncre2", "计算机二级成绩", { group: "基本信息" })
    ]),
    []
  );

  // 资料里专业排名有两个不同的值不配。
  const conflictResume = [
    ...resume,
    { group: "基本信息", key: "专业排名", value: "前 20%" }
  ];
  assert.deepEqual(
    local([textField("rank", "成绩排名", { group: "基本信息" })], conflictResume),
    []
  );
});

test("isRelativeArrival recognizes relative arrival phrases outside experience sections only", () => {
  const arrivalFields = [
    { label: "到岗时间", group: "基本信息" },
    { label: "最早到岗时间", group: "求职意向" },
    { label: "可到岗时间", group: "" },
    { label: "预计入职时间", group: "申请信息" },
    { label: "可以实习入职时间", group: "实习意向" },
    { label: "实习入职时间", section: "基本信息" },
    { label: "入职时间", group: "求职意向" },
    { label: "Available Start Date", group: "Application" }
  ];
  const relativeValues = [
    "随时", "随时到岗", "立即可到", "立即到岗", "马上", "即刻", "尽快",
    "一周内", "1周内", "两周内", "2周内", "半个月内", "一个月内", "1个月内", "三个月内",
    "7天内", "1-2周内", "面议", "可商议", "待定", "ASAP", "immediately", "within 2 weeks", "within a month"
  ];
  for (const field of arrivalFields) {
    for (const value of relativeValues) {
      assert.equal(helpers.isRelativeArrival(field, value), true, `${field.label} + ${value}`);
    }
  }
  // 经历区块里的入职时间、起止日期、非到岗字段都不触发。
  const excludedFields = [
    { label: "入职时间", group: "工作经历" },
    { label: "入职时间", group: "工作经历 1" },
    { label: "入职时间", group: "实习经历" },
    { label: "入职时间", group: "项目经历" },
    { label: "入职时间", group: "教育经历" },
    { label: "入职时间", section: "Work Experience" },
    { label: "入职时间", group: "", bossWork: { role: "start" } },
    { label: "入职时间", group: "", recordIndex: 1 },
    { label: "入职时间", group: "基本信息", section: "工作经历" },
    { label: "入职时间", group: "工作经历", section: "基本信息" },
    { label: "最早到岗时间", group: "工作经历/求职意向" },
    { label: "最早到岗时间", group: "工作/求职意向" },
    { label: "最早到岗时间", group: "基本信息", sectionRepeatable: true },
    { label: "入职时间", group: "", sectionRepeatable: true },
    { label: "入职时间", group: "", rangePart: "开始" },
    { label: "出生日期", group: "基本信息" },
    { label: "毕业时间", group: "基本信息" },
    { label: "离职时间", group: "求职意向" },
    { label: "可实习时长", group: "求职意向" }
  ];
  for (const field of excludedFields) {
    assert.equal(helpers.isRelativeArrival(field, "随时"), false, JSON.stringify(field));
  }
  // field-scan.js 给非记录控件标 recordIndex: 0；意向区块内因其他题重复标 sectionRepeatable: true 时，纯意向区块的到岗题仍放行。
  for (const field of [
    { label: "最早到岗时间", group: "基本信息", recordIndex: 0 },
    { label: "最早到岗时间", group: "求职意向", section: "求职意向", sectionRepeatable: true },
    { label: "可以实习入职时间", section: "实习意向", sectionRepeatable: true }
  ]) {
    assert.equal(helpers.isRelativeArrival(field, "随时"), true, JSON.stringify(field));
  }
  // 具体日期、非法日期、至今、纯时长都不算相对到岗时间。
  for (const bad of ["2026-07-01", "2026-07", "2026.07", "2026年7月", "Sep 2026", "2026-13-45", "至今", "现在", "present", "3个月", "随时联系我"]) {
    assert.equal(helpers.isRelativeArrival({ label: "最早到岗时间", group: "基本信息" }, bad), false, bad);
  }
});

test("localRuleMatches dateChecked blocks relative arrival on date pickers as relative_date while keeping text and select unchanged", () => {
  const profile = require("../extension/profile-fields.js");
  const resume = [
    { group: "补充字段", key: "最早到岗时间", value: "随时" },
    { group: "补充字段", key: "到岗时间", value: "一周内" },
    { group: "基本信息", key: "出生日期", value: "2001.05" }
  ];
  const datePicker = { fieldId: "dp", label: "最早到岗时间", group: "基本信息", inputType: "date-picker", options: [] };
  const nativeDate = { fieldId: "nd", label: "到岗时间", group: "求职意向", inputType: "date", options: [] };
  const birthDate = { fieldId: "bd", label: "出生日期", group: "基本信息", inputType: "date", options: [] };
  assert.deepEqual(helpers.localRuleMatches([datePicker, nativeDate, birthDate], resume, profile), [
    { fieldId: "bd", value: "", blocked: "invalid_date" },
    { fieldId: "dp", value: "", blocked: "relative_date" },
    { fieldId: "nd", value: "", blocked: "relative_date" }
  ]);
  // 普通文本框和提供相对到岗选项的下拉照常填写。
  const plainText = { fieldId: "txt", label: "最早到岗时间", group: "基本信息", inputType: "text", options: [] };
  const optionSelect = { fieldId: "sel", label: "到岗时间", group: "求职意向", inputType: "select", options: options(["请选择", "随时", "一周内", "一个月内"]) };
  assert.deepEqual(helpers.localRuleMatches([plainText, optionSelect], resume, profile), [
    { fieldId: "txt", value: "随时" },
    { fieldId: "sel", value: "一周内" }
  ]);
});

test("declarations are never answered and checkbox labels cannot consume personal details", () => {
  const checkbox = label => ({ fieldId: label, label, inputType: "checkbox" });
  const profile = require("../extension/profile-fields.js");
  const resume = [{ group: "基本信息", key: "电子邮箱", value: "lin@example.org" }];
  for (const label of ["本人承诺申请属实并允许通过电子邮箱联系", "已阅读并同意", "同意招聘声明", "声明条款",
    "本人承诺所填信息真实有效", "我已阅读并同意隐私政策", "同意", "本人同意处理申请信息",
    "同意向我的邮箱发送活动通知", "个人信息保护", "授权声明", "隐私政策", "Terms & Conditions", "Terms of Use",
    "User Agreement", "Cookie Policy", "Privacy Policy", "Privacy Notice", "I agree", "Consent"]) {
    const field = checkbox(label);
    assert.equal(helpers.isConsentCheckbox(field), true, label);
    assert.equal(helpers.isValueValidForField(field, "是"), false);
    assert.deepEqual(helpers.localRuleMatches([field], [...resume, { group: "补充字段", key: label, value: "是" }], profile), []);
  }
  assert.equal(helpers.isConsentCheckbox({ label: "隐私政策", inputType: "text" }), false);
  const preference = { ...checkbox("是否服从调剂"), name: "consent_relocate", idAttr: "relocation-consent" };
  assert.equal(helpers.isConsentCheckbox(preference), false);
  assert.equal(helpers.isValueValidForField(preference, "是"), true);
  assert.equal(helpers.isConsentCheckbox({ ...preference, idAttr: "privacy_policy" }), true);
  assert.equal(helpers.isConsentCheckbox({ ...preference, ariaLabel: "Consent" }), true);
  const fields = [checkbox("电子邮箱"), checkbox("姓名"), { fieldId: "mail", label: "邮箱", inputType: "text" }];
  assert.deepEqual(helpers.buildRuleBasedMatches(fields, [...resume, { key: "姓名", value: "是" }]),
    [{ fieldId: "mail", value: "lin@example.org" }]);
  for (const label of ["是否毕业", "无工作经历", "是否接受调剂", "是否服从分配", "我同意调剂", "本人同意服从调剂", "是否有邮箱"]) {
    const field = checkbox(label);
    assert.equal(helpers.isConsentCheckbox(field), false, label);
    for (const value of [true, false, 0, 1, " True ", "FALSE", "是", "否"]) assert.equal(helpers.isValueValidForField(field, value), true, label);
    for (const value of ["lin@example.org", "13800138000", "林禾", "至今", "2023-05", "yes", "", null]) {
      assert.equal(helpers.isValueValidForField(field, value), false, label);
    }
  }
});

test("standalone present checkboxes keep valid end dates through validation and normalize before writing", () => {
  const field = { fieldId: "now", label: "至今", inputType: "checkbox" };
  for (const [value, expected] of [["至今", "true"], ["2024-06", "false"], ["2022.01-至今", "true"], ["否", "否"],
    ["2024-02-31", ""], ["2024-06@example.org", ""], ["林禾", ""]]) {
    const match = { fieldId: field.fieldId, value };
    assert.equal(helpers.isValueValidForField(field, value), Boolean(expected), value);
    const valid = helpers.filterValidMatches([field], [match]);
    assert.deepEqual(valid, expected ? [match] : []);
    if (expected) assert.equal(helpers.checkboxValue(field, valid[0].value), expected);
  }
});

test("rank buckets use the narrowest containing interval without rounding or guessing", () => {
  const choose = (value, choices, label = "专业排名") => helpers.choiceValue({ label, inputType: "select", options: choices }, value);
  const choices = ["前20%", "前5%", "前10%", "5%-10%", "10%-20%", "20%-50%", "其他"];
  for (const value of ["3/120", "第3名/共120人", "前5%"]) assert.equal(choose(value, choices), "前5%");
  for (const value of ["8 / 100", "第8名(共100人)", "前8%", "Top 8%", "8%", "8.5%", "10%"]) {
    assert.equal(choose(value, choices), "5%-10%", value);
  }
  assert.equal(choose("前 10%", choices), "前10%");
  assert.equal(choose("TOP １０％", ["Top 10%", "5%-10%"]), "Top 10%");
  assert.equal(choose("前10%", [{ text: "前10%", disabled: true }, "5%-10%"]), "5%-10%");
  assert.equal(choose("前15%", ["前10%", "前30%"], "年级排名"), "前30%");
  for (const bucket of ["前10%", "Top 10%", "10%以内", "≤10%", "<10%", "前10%(含)", "5%~10%", "5% - 10%", "前5%-10%", "5%-10%(含)"]) {
    assert.equal(choose("8%", [bucket, "前20%"], "年级排名"), bucket);
  }
  for (const bucket of ["50%以后", "50%以上", ">50%", "后50%"]) {
    assert.equal(choose("51%", ["前50%", bucket], "班级排名"), bucket);
    assert.equal(choose("50%", ["前50%", bucket]), "前50%");
  }
  assert.equal(choose("12%", choices), "10%-20%");
  assert.equal(choose("10%", ["<10%", "前20%"]), "前20%");
  assert.equal(choose("12%", ["前10%", "其他"]), "12%");
  assert.equal(choose("8%", ["前10%", "Top 10%"]), "8%");
  assert.equal(choose("8%", choices, "成绩百分比"), "8%");
  assert.equal(choose("8%", [{ text: "前10%", disabled: true }, { text: "前20%" }]), "前20%");
  for (const value of ["3", "0/50", "3/0", "21/20", "8.2/100", "101%", "前5%-10%"]) assert.equal(choose(value, choices), value);
  for (const [value, option] of [["10%", "<10%"], ["12%", "前2%"], ["前12%", "前1.2%"], ["3", { value: "3", text: "前30%" }]]) {
    assert.equal(helpers.isValueValidForField({ inputType: "select", label: "成绩排名", options: [option] }, value), false);
  }
  assert.equal(helpers.controlChoiceValue({ label: "排名" }, options(choices), "3/120"), "前5%");
});

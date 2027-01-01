const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { JSDOM } = require("jsdom");
const helpers = require("../extension/ai-helpers.js");
const agent = require("../extension/form-agent.js");
const profile = require("../extension/profile-fields.js");

const options = (texts) => texts.map((text) => ({ value: text, text }));
const visible = (el) => Boolean(el && !el.hidden && !el.closest?.("[hidden]"));

function createWorker(respond) {
  const calls = [];
  const context = vm.createContext({
    importScripts() {},
    ResumeProAIHelpers: helpers,
    ResumeProProfile: profile,
    AbortController,
    TextEncoder,
    SyntaxError,
    performance: { now: () => 0 },
    crypto: { randomUUID: () => `call-${calls.length}` }
  });
  context.self = {
    postMessage(message) {
      if (message.kind !== "desktop-complete") return;
      calls.push(message);
      const catalog = JSON.parse(message.user.split("\n")[4]);
      const text = JSON.stringify(respond(message, catalog));
      queueMicrotask(() => context.self.onmessage({
        data: { kind: "desktop-result", callId: message.callId, reply: { ok: true, text } }
      }));
    }
  };
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "extension", "ai-worker.js"), "utf8"), context);
  return {
    calls,
    context,
    run: async (input) => JSON.parse(JSON.stringify(await context.handleAiFill(input)))
  };
}

// --- Bug 1: findSelectOptionIndex institution/school superstring guard ---

test("findSelectOptionIndex: rejects school/institution superstring options with a different leading prefix", () => {
  const rejectedPairs = [
    ["南海大学", ["庆南道立南海大学"]],
    ["电子科技大学", ["西安电子科技大学"]],
    ["电子科技大学", ["杭州电子科技大学"]],
    ["交通大学", ["华东交通大学"]],
    ["理工大学", ["北京理工大学"]],
    ["海洋大学", ["中国海洋大学"]],
    ["南开中学", ["重庆南开中学"]],
    ["电影学院", ["北京电影学院"]],
    ["实验学校", ["北师大附属实验学校"]],
    ["计算技术研究所", ["中国科学院计算技术研究所"]],
    ["研究院", ["清华大学研究院"]],
    ["书院", ["湖南大学岳麓书院"]],
    ["University of Technology", ["Sydney University of Technology"]],
    ["Columbia College", ["British Columbia College"]],
    ["Institute of Technology", ["Massachusetts Institute of Technology"]],
    ["High School", ["Junior High School"]],
    ["Phillips Academy", ["Andover Phillips Academy"]],
    ["Polytechnic", ["Hong Kong Polytechnic"]],
    ["Theological Seminary", ["Union Theological Seminary"]],
    ["Music Conservatory", ["Shanghai Music Conservatory"]]
  ];
  for (const [target, list] of rejectedPairs) {
    assert.equal(helpers.findSelectOptionIndex(options(list), target), -1, `${target} must not match ${list[0]}`);
  }
});

test("findSelectOptionIndex: rejects school/institution options that drop a distinguishing leading prefix", () => {
  const rejectedPairs = [
    ["清华大学", ["华大学"]],
    ["西安电子科技大学", ["电子科技大学"]],
    ["庆南道立南海大学", ["南海大学"]],
    ["华东交通大学", ["交通大学"]],
    ["清华大学", ["大学"]],
    ["Sydney University of Technology", ["University of Technology"]],
    ["London School of Economics", ["School of Economics"]],
    ["Stanford University", ["University"]]
  ];
  for (const [target, list] of rejectedPairs) {
    assert.equal(helpers.findSelectOptionIndex(options(list), target), -1, `${target} must not match ${list[0]}`);
  }
});

test("findSelectOptionIndex: still allows exact school matches, bilingual aliases, and valid trailing qualifiers", () => {
  assert.equal(helpers.findSelectOptionIndex(options(["清华大学（北京）"]), "清华大学"), 0);
  assert.equal(helpers.findSelectOptionIndex(options(["清华大学(Tsinghua University)"]), "清华大学"), 0);
  assert.equal(helpers.findSelectOptionIndex(options(["清华大学 (Tsinghua University)"]), "清华大学"), 0);
  assert.equal(helpers.findSelectOptionIndex(options(["清华大学 Tsinghua University"]), "清华大学"), 0);
  assert.equal(helpers.findSelectOptionIndex(options(["清华大学-深圳国际研究生院"]), "清华大学"), 0);
  assert.equal(helpers.findSelectOptionIndex(options(["山东大学威海校区"]), "山东大学"), 0);
  assert.equal(helpers.findSelectOptionIndex(options(["清华大学"]), "清华大学（北京）"), 0);
  assert.equal(helpers.findSelectOptionIndex(options(["Tsinghua University (Beijing)"]), "Tsinghua University"), 0);
  assert.equal(helpers.findSelectOptionIndex(options(["西安电子科技大学", "电子科技大学"]), "电子科技大学"), 1);
  // Complete bilingual aliases match in both directions (parenthesized or script-separated).
  const bilingualCases = [
    ["Tsinghua University", ["清华大学 (Tsinghua University)"]],
    ["Tsinghua University", ["清华大学 Tsinghua University"]],
    ["清华大学", ["Tsinghua University 清华大学"]],
    ["清华大学", ["Tsinghua University (清华大学)"]],
    ["清华大学", ["Tsinghua University (清华大学)", "Peking University (北京大学)"]],
    ["Tsinghua University", ["清华大学 (Tsinghua University)", "北京大学 (Peking University)"]],
    ["清华大学 (Tsinghua University)", ["Tsinghua University"]],
    ["Tsinghua University (清华大学)", ["清华大学"]]
  ];
  for (const [target, list] of bilingualCases) {
    assert.equal(helpers.findSelectOptionIndex(options(list), target), 0, `${target} should match ${list[0]}`);
    assert.equal(
      helpers.isValueValidForField({ label: "学校", inputType: "select", options: list }, target),
      true,
      `isValueValidForField should accept ${target} for ${list[0]}`
    );
  }
  // Affiliated secondary schools / distinct sub-institutions must NOT match the parent university.
  assert.equal(helpers.findSelectOptionIndex(options(["国立清华大学", "清华大学附属中学"]), "清华大学"), -1);
  assert.equal(helpers.findSelectOptionIndex(options(["清华大学附属中学"]), "清华大学"), -1);
  assert.equal(helpers.findSelectOptionIndex(options(["清华大学"]), "清华大学附属中学"), -1);
  assert.equal(helpers.findSelectOptionIndex(options(["北京工业大学耿丹学院"]), "北京工业大学"), -1);
  assert.equal(helpers.findSelectOptionIndex(options(["国立清华大学 (National Tsing Hua University)"]), "清华大学"), -1);
  // Ambiguous campus variants still return -1.
  assert.equal(helpers.findSelectOptionIndex(options(["云海大学（东校区）", "云海大学（西校区）"]), "云海大学"), -1);
});

test("findSelectOptionIndex: institution prefix guard does not regress education levels, college language exams, or generic degree labels", () => {
  assert.equal(helpers.findSelectOptionIndex(options(["请选择", "大学本科", "硕士研究生"]), "本科"), 1);
  assert.equal(helpers.findSelectOptionIndex(options(["全国大学英语四级", "全国大学英语六级"]), "英语四级"), 0);
  assert.equal(helpers.findSelectOptionIndex(options(["全国大学德语四级", "全国大学德语六级"]), "德语四级"), 0);
  assert.equal(helpers.findSelectOptionIndex(options(["全国大学日语四级", "全国大学日语六级"]), "日语四级"), 0);
  assert.equal(helpers.findSelectOptionIndex(options(["全国大学法语四级", "全国大学法语六级"]), "法语四级"), 0);
  assert.equal(helpers.findSelectOptionIndex(options(["成人大学文凭", "普通高中文凭"]), "大学文凭"), 0);
  assert.equal(helpers.findSelectOptionIndex(options(["Community College Degree", "Master Degree"]), "College Degree"), 0);
  assert.equal(helpers.findSelectOptionIndex(options(["在读大学生", "已毕业"]), "大学生"), 0);
});

// --- Bug 2: emptyToggles splitWork when page has a separate 实习经历 section ---

const INTERNSHIP_FIELDS = [
  { group: "实习经历", key: "星海科技实习经历-公司", value: "星海科技" },
  { group: "实习经历", key: "星海科技实习经历-时间", value: "2024.06-2024.09" },
  { group: "实习经历", key: "云帆数据实习经历-公司", value: "云帆数据" },
  { group: "实习经历", key: "云帆数据实习经历-时间", value: "2025.01-2025.04" }
];

const WORK_AND_INTERNSHIP_FIELDS = [
  ...INTERNSHIP_FIELDS,
  { group: "工作经历", key: "晨光软件工作经历-公司", value: "晨光软件" },
  { group: "工作经历", key: "晨光软件工作经历-时间", value: "2025.07-至今" }
];

const SPLIT_SECTIONS_HTML = `<form>
  <section class="block">
    <h3>工作经历</h3>
    <label><input type="checkbox" checked>没有工作经历</label>
  </section>
  <section class="block">
    <h3>实习经历</h3>
    <div class="row"><label>公司名称</label><input type="text"></div>
    <button type="button">添加</button>
  </section>
</form>`;

test("emptyToggles: skips 没有工作经历 when page has a separate 实习经历 section and resume has only internships", (t) => {
  const { window } = new JSDOM(SPLIT_SECTIONS_HTML);
  t.after(() => window.close());
  const toggles = agent.emptyToggles(window.document, INTERNSHIP_FIELDS, visible);
  assert.deepEqual(toggles, []);
});

test("emptyToggles: includes 没有工作经历 with full-time work count when page has a separate 实习经历 section", (t) => {
  const { window } = new JSDOM(SPLIT_SECTIONS_HTML);
  t.after(() => window.close());
  const toggles = agent.emptyToggles(window.document, WORK_AND_INTERNSHIP_FIELDS, visible);
  assert.deepEqual(toggles.map(({ domain, text, count }) => ({ domain, text, count })), [
    { domain: "work", text: "没有工作经历", count: 1 }
  ]);
});

test("emptyToggles: keeps counting internships into work when page has no separate 实习经历 section", (t) => {
  const { window } = new JSDOM(`<form>
    <nav><span>实习经历</span></nav>
    <section class="block">
      <h3>工作经历</h3>
      <label><input type="checkbox" checked>没有工作经历</label>
    </section>
  </form>`);
  t.after(() => window.close());
  const toggles = agent.emptyToggles(window.document, INTERNSHIP_FIELDS, visible);
  assert.deepEqual(toggles.map(({ domain, text, count }) => ({ domain, text, count })), [
    { domain: "work", text: "没有工作经历", count: 2 }
  ]);
});

test("emptyToggles: preserves custom work fields with unknown roles when splitWork is true", (t) => {
  const { window } = new JSDOM(SPLIT_SECTIONS_HTML);
  t.after(() => window.close());
  const customWorkFields = [
    ...INTERNSHIP_FIELDS,
    { group: "工作经历", key: "工作1收获", value: "独立完成核心服务重构" },
    { group: "工作经历", key: "工作2公司", value: "晨光软件" }
  ];
  const toggles = agent.emptyToggles(window.document, customWorkFields, visible);
  assert.deepEqual(toggles.map(({ domain, text, count }) => ({ domain, text, count })), [
    { domain: "work", text: "没有工作经历", count: 2 }
  ]);
});

test("emptyToggles: does not treat a field <label>实习经历</label> inside a combined work form as a separate section", (t) => {
  const htmlVariants = [
    `<form>
      <section class="work">
        <h3>工作经历</h3>
        <label><input type="checkbox" checked>没有工作经历</label>
        <div class="field"><label for="intern-note">实习经历</label><textarea id="intern-note"></textarea></div>
      </section>
    </form>`,
    `<form>
      <section class="work">
        <h3>工作经历</h3>
        <label><input type="checkbox" checked>没有工作经历</label>
        <div class="field"><label>实习经历</label><textarea></textarea></div>
      </section>
    </form>`,
    `<form>
      <section class="work">
        <h3>工作经历</h3>
        <label><input type="checkbox" checked>没有工作经历</label>
        <div class="el-form-item">
          <label class="el-form-item__label">实习经历</label>
          <div class="el-form-item__content"><textarea></textarea></div>
        </div>
      </section>
    </form>`
  ];
  for (const html of htmlVariants) {
    const { window } = new JSDOM(html);
    t.after(() => window.close());
    assert.deepEqual(agent.pageSections(window.document, visible), ["employment"]);
    const toggles = agent.emptyToggles(window.document, INTERNSHIP_FIELDS, visible);
    assert.deepEqual(toggles.map(({ domain, text, count }) => ({ domain, text, count })), [
      { domain: "work", text: "没有工作经历", count: 2 }
    ]);
  }
});

// --- Bug 3: answersOnTopic self-summary labels with verbose placeholder ---

test("answersOnTopic: accepts 自我评价 for 自我描述 and self-summary textareas even with verbose placeholders", async () => {
  const resumeFields = [{ group: "自我评价", key: "自我评价", value: "认真负责，擅长系统设计与工程落地。" }];
  const placeholder = "建议输入个人优势描述，1000字以内";
  const formFields = [
    { fieldId: "f1", label: "自我描述", group: "自我描述", placeholder, tagName: "textarea", inputType: "textarea" },
    { fieldId: "f2", label: "个人评价", group: "补充信息", placeholder, tagName: "textarea", inputType: "textarea" },
    { fieldId: "f3", label: "个人简介", group: "基本信息", placeholder, tagName: "textarea", inputType: "textarea" },
    { fieldId: "f4", label: "自我介绍", group: "基本信息", placeholder, tagName: "textarea", inputType: "textarea" },
    { fieldId: "f5", label: "个人总结", group: "其他", placeholder, tagName: "textarea", inputType: "textarea" },
    { fieldId: "f6", label: "自我总结", group: "其他", placeholder, tagName: "textarea", inputType: "textarea" },
    { fieldId: "f7", label: "自我描述（1000字以内）", group: "自我描述", placeholder, tagName: "textarea", inputType: "textarea" },
    { fieldId: "f8", label: "", group: "自我描述", placeholder, tagName: "textarea", inputType: "textarea" },
    { fieldId: "f9", label: "自我描述", group: "自我描述", placeholder: "请输入个人简介", tagName: "textarea", inputType: "textarea" },
    { fieldId: "f10", label: "自我描述", group: "自我描述", placeholder: "", ariaLabel: "自我评价", tagName: "textarea", inputType: "textarea" }
  ];
  for (const sendValues of [false, true]) {
    const env = createWorker((_, catalog) => {
      const ref = catalog.find((entry) => entry.key === "自我评价").ref;
      return formFields.map((field) => ({ fieldId: field.fieldId, ref }));
    });
    const result = await env.run({ formFields, resumeFields, sendValues });
    assert.deepEqual(
      result.matches.map((match) => match.fieldId).sort(),
      formFields.map((field) => field.fieldId).sort(),
      `sendValues=${sendValues}`
    );
    assert.equal(result.diagnostics.openUnanswered, 0, `sendValues=${sendValues}`);
  }
});

test("answersOnTopic: still rejects open motivation/opinion/strengths questions and off-topic items", async () => {
  const resumeFields = [
    { group: "自我评价", key: "自我评价", value: "认真负责，擅长系统设计与工程落地。" },
    { group: "求职补充", key: "期望工作地点", value: "杭州" },
    { group: "工作经历", key: "工作1内容", value: "负责后端架构升级" }
  ];
  const box = (fieldId, label, extra = {}) => ({ fieldId, label, tagName: "textarea", inputType: "textarea", ...extra });
  const formFields = [
    box("why", "为什么选择我们"),
    box("whyJoin", "为什么加入我们"),
    box("plan", "职业规划"),
    box("sw", "你的优势和不足"),
    box("achieve", "讲一段最有成就感的经历"),
    box("adv", "个人优势"),
    box("team", "请评价你的团队"),
    box("phWhy", "自我描述", { placeholder: "请说明你为什么选择我们公司" }),
    box("phSw", "自我描述", { placeholder: "请谈谈你的优势和不足" }),
    box("phCompany", "自我描述", { placeholder: "请谈谈你对本公司的理解" }),
    box("phShortcoming", "自我描述", { placeholder: "请谈谈你的短板" }),
    box("phGoal", "自我描述", { placeholder: "请谈谈加入岗位的目标与期望" }),
    box("phOvertime", "自我描述", { placeholder: "请谈谈你对加班的观点" }),
    box("phRelocate", "自我描述", { placeholder: "What is your opinion on relocation?" }),
    box("phPurpose", "自我描述", { placeholder: "Describe your purpose and expectations" }),
    box("ariaWhy", "自我描述", { ariaLabel: "为什么选择我们公司" }),
    box("ariaShortcoming", "自我描述", { ariaLabel: "请谈谈你的短板" }),
    box("ariaNarrative", "自我描述", { ariaLabel: "Tell us why you want to join" }),
    box("offLoc", "自我描述", { placeholder: "建议输入个人优势描述，1000字以内" }),
    box("offWork", "自我描述", { placeholder: "建议输入个人优势描述，1000字以内" }),
    { fieldId: "lineIntro", label: "自我介绍", inputType: "text" }
  ];
  const env = createWorker((_, catalog) => {
    const ref = (key) => catalog.find((entry) => entry.key === key).ref;
    return [
      { fieldId: "why", ref: ref("自我评价") },
      { fieldId: "whyJoin", ref: ref("自我评价") },
      { fieldId: "plan", ref: ref("自我评价") },
      { fieldId: "sw", ref: ref("自我评价") },
      { fieldId: "achieve", ref: ref("自我评价") },
      { fieldId: "adv", ref: ref("自我评价") },
      { fieldId: "team", ref: ref("自我评价") },
      { fieldId: "phWhy", ref: ref("自我评价") },
      { fieldId: "phSw", ref: ref("自我评价") },
      { fieldId: "phCompany", ref: ref("自我评价") },
      { fieldId: "phShortcoming", ref: ref("自我评价") },
      { fieldId: "phGoal", ref: ref("自我评价") },
      { fieldId: "phOvertime", ref: ref("自我评价") },
      { fieldId: "phRelocate", ref: ref("自我评价") },
      { fieldId: "phPurpose", ref: ref("自我评价") },
      { fieldId: "ariaWhy", ref: ref("自我评价") },
      { fieldId: "ariaShortcoming", ref: ref("自我评价") },
      { fieldId: "ariaNarrative", ref: ref("自我评价") },
      { fieldId: "offLoc", ref: ref("期望工作地点") },
      { fieldId: "offWork", ref: ref("工作1内容") },
      { fieldId: "lineIntro", ref: ref("自我评价") }
    ];
  });
  const result = await env.run({ formFields, resumeFields });
  assert.deepEqual(result.matches, []);
  assert.equal(result.diagnostics.openUnanswered, formFields.length);
});

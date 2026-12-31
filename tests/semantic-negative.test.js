const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { JSDOM } = require("jsdom");
const helpers = require("../extension/ai-helpers.js");
const profile = require("../extension/profile-fields.js");

test("#798 similar section titles cannot turn a saved work card into a row number", () => {
  const resumeFields = ["星河科技", "绿洲集团"].map((value, i) =>
    ({ group: "工作经历", key: `工作经历${i + 1}-公司`, value }));
  for (const section of ["家庭成员工作经历", "工作经历说明", "项目经历要求", "实习意向"]) {
    assert.equal(helpers.resolveSingleCardRecordIndex({
      section, resumeFields, cards: [{ text: "星河科技 2024" }], priorCount: 1
    }), 0, section);
  }
});

test("#798 a year, degree or contradictory clues cannot identify a saved record", () => {
  const resumeFields = ["本科", "硕士"].flatMap((level, i) => [
    { group: "教育经历", key: `教育经历${i + 1}-学校`, value: "清河大学" },
    { group: "教育经历", key: `教育经历${i + 1}-学历`, value: level },
    { group: "教育经历", key: `教育经历${i + 1}-专业`, value: i ? "材料科学" : "电气工程" },
    { group: "教育经历", key: `教育经历${i + 1}-毕业日期`, value: i ? "2026-06" : "2023-06" }
  ]);
  for (const text of ["其他学校 硕士 2026", "清河大学 硕士 电气工程", "清河大学 本科 2026"]) {
    assert.equal(helpers.resolveSingleCardRecordIndex({
      section: "教育经历", resumeFields, cards: [{ text }], priorCount: 0
    }), 0, text);
  }
});

test("#798 ambiguous and conflicting company clues cannot trigger a positional fallback", () => {
  const resumeFields = ["助理", "主管"].flatMap((role, i) => [
    { group: "工作经历", key: `工作${i + 1}公司`, value: "星河科技" },
    { group: "工作经历", key: `工作${i + 1}职位`, value: role },
    { group: "工作经历", key: `工作${i + 1}开始时间`, value: i ? "2024" : "2021" }
  ]);
  for (const text of ["星河科技", "星河科技 助理 2024", "星河科技 主管 2021"]) {
    assert.equal(helpers.resolveSingleCardRecordIndex({
      section: "工作经历", resumeFields, cards: [{ text }], priorCount: 1
    }), 0, text);
  }
});

function page(t, html, { withHelpers = true, configure } = {}) {
  const { window } = new JSDOM(`<form>${html}</form>`, { runScripts: "outside-only" });
  t.after(() => window.close());
  const load = file => window.eval(fs.readFileSync(path.join(__dirname, "../extension", file), "utf8"));
  if (withHelpers) load("ai-helpers.js");
  configure?.(window.ResumeProAIHelpers);
  for (const file of ["boss-campus.js", "controls-bundle.js", "field-scan.js"]) load(file);
  const doc = window.document;
  const isVisible = el => !el.closest("[hidden]");
  const api = window.ResumeProControls.create({ isVisible, timeoutMs: 200, settleMs: 10 });
  const scan = () => window.ResumeProFieldScan.scanPage(doc, { isVisible }).controls;
  return { doc, api, scan, load, custom: window.ResumeProCustomControls };
}

test("consent filtering lets explicit preference answers through, even with a consent_ name", () => {
  // Isolate consent filtering from the profile's separate policy for reusing job-specific answers.
  const answered = { ...profile, savedAnswerMatches: fields => fields.map(({ fieldId }) => ({ fieldId, value: "是" })) };
  const checkbox = (label, name = "") => ({ fieldId: "box", inputType: "checkbox", label, name });
  for (const field of [checkbox("我同意调剂"), checkbox("是否服从调剂"), checkbox("本人同意服从岗位调剂"),
    checkbox("同意异地工作"), checkbox("是否接受异地工作", "consent_relocate")]) {
    assert.equal(helpers.isConsentCheckbox(field), false, field.label);
    assert.deepEqual(helpers.localRuleMatches([field], [], answered), [{ fieldId: "box", value: "是" }], field.label);
  }
  const consent = checkbox("本人已阅读并同意隐私政策与招聘声明");
  assert.equal(helpers.isConsentCheckbox(consent), true);
  assert.deepEqual(helpers.localRuleMatches([consent], [], answered), []);
});

test("rank choices survive worker validation and a second conversion against the opened list", () => {
  const worker = { self: {}, importScripts() {}, ResumeProAIHelpers: helpers, ResumeProProfile: profile };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../extension/ai-worker.js"), "utf8"), worker);
  for (const [options, value, expected] of [
    [["前10名", "11-50名", "51名以后"], "第23名", "11-50名"],
    [["前10%", "5%-10%", "10%-20%"], "2/100", "前10%"]
  ]) {
    const field = { fieldId: "rank", group: "教育经历", label: "专业排名", inputType: "select", options };
    const catalog = worker.buildCatalog([{ group: field.group, key: "排名", value }]);
    // Accept a verified count bucket. For a percentage bucket, recompute from the source rank.
    const answer = { fieldId: "rank", ref: "r1", option: options[1] };
    const matches = worker.refMatches([answer], [field], catalog, undefined, true);
    const selected = helpers.filterValidMatches([field], matches);
    assert.deepEqual(Array.from(selected, match => match.value), [expected]);
    const opened = options.map((text, i) => ({ text, value: String(i) }));
    const final = helpers.controlChoiceValue(field, opened, selected[0].value);
    assert.equal(final, expected);
    assert.equal(helpers.findSelectOptionIndex(opened, final), options.indexOf(expected));
  }
});

for (const ud of [false, true]) {
  test(`${ud ? "Universe Design" : "generic"} partial list preserves ASCII slash labels and matches either language`, async t => {
    const choices = ["C/C++", "Java/Go", "N/A", "UI/UX", "硕士 / Master", "本科/Bachelor"];
    const { doc, api } = page(t, `<div class="${ud ? "ud__select" : "sd-Select-container"}"><input readonly></div>`);
    const root = doc.querySelector("form > div"), element = root.querySelector("input");
    const target = { kind: "element", controlKind: "custom-select", root, element };
    const clicks = [];
    let partial = true;
    root.onclick = () => {
      const popup = doc.createElement("div");
      popup.className = ud ? "ud__select__dropdown" : "sd-Dropdown";
      element.onkeydown = event => { if (event.key === "Escape") popup.remove(); };
      // A virtual list has more options beyond this screen, so substring matches are unsafe.
      popup.innerHTML = `<div class="${partial ? "virtual-list" : "list"}">${choices.map(text =>
        `<div class="${ud ? "ud__select__list__item" : "option"}">${text}</div>`).join("")}</div>`;
      popup.onclick = event => {
        element.value = event.target.textContent;
        clicks.push(element.value);
        popup.remove();
      };
      doc.body.append(popup);
    };
    for (const prefix of ["C", "Java", "N", "UI"]) {
      const result = await api.operate(target, prefix);
      assert.equal(result.reason, "no_option_match", prefix);
      assert.deepEqual(clicks, []);
    }
    for (const [value, expected] of [...choices.slice(0, 4).map(text => [text, text]),
      ["硕士", choices[4]], ["Master", choices[4]], ["本科", choices[5]], ["Bachelor", choices[5]]]) {
      element.value = "";
      const result = await api.operate(target, value);
      assert.equal(result.ok, true, `${value}: ${JSON.stringify(result)}`);
      assert.deepEqual(clicks.splice(0), [expected]);
    }
    partial = false;
    element.value = "";
    assert.equal((await api.operate(target, "C")).reason, "no_option_match");
    assert.deepEqual(clicks, []);
  });
}

function udDegreePicker(t, multiple = false) {
  const { doc, api, custom } = page(t, `<div class="ud__select">
    <div class="ud__select__selector ${multiple ? "ud__select__selector-multiple" : ""}">
      <input readonly role="combobox" aria-controls="degrees">
    </div></div>`);
  const element = doc.querySelector("input"), root = element.closest(".ud__select");
  const target = { kind: "element", controlKind: "custom-select", element, root };
  assert.equal(custom.describe(target).library, "aria");
  const clicks = [];
  element.onclick = () => {
    const popup = doc.createElement("div");
    popup.id = "degrees";
    popup.className = "ud__select__dropdown";
    popup.setAttribute("role", "listbox");
    for (const [id, text] of [["m", "硕士 / Master"], ["b", "本科"]]) {
      const item = doc.createElement("div");
      item.className = "ud__select__list__item";
      item.dataset.value = id;
      item.innerHTML = `<span class="ud__textOverflow">${text}</span>`;
      item.firstElementChild.onclick = () => {
        clicks.push(text);
        if (multiple) {
          const tag = doc.createElement("span");
          tag.className = "ud__tag";
          tag.textContent = text;
          element.before(tag);
        } else element.value = text;
        popup.remove();
      };
      popup.append(item);
    }
    doc.body.append(popup);
  };
  return { api, target, clicks, custom };
}

test("UD ARIA read-back accepts the full bilingual label after selecting its translation", async t => {
  const { api, target, clicks } = udDegreePicker(t);
  const result = await api.operate(target, "Master");
  assert.deepEqual(clicks, ["硕士 / Master"]);
  assert.equal(target.element.value, "硕士 / Master");
  assert.equal(result.ok, true, JSON.stringify(result));
  for (const label of ["硕士", "Master"]) {
    target.element.value = label;
    assert.equal(api.check(target).ok, true, label);
  }
  target.element.value = "m";
  assert.equal(api.check(target).ok, false, "an internal id is not a visible label");
});

test("UD multi-select retains the full bilingual tag through the next pick and final check", async t => {
  const { api, target, clicks, custom } = udDegreePicker(t, true);
  const result = await api.operate(target, "Master、本科");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(clicks, ["硕士 / Master", "本科"]);
  assert.deepEqual(Array.from(custom.readSelection(target).texts), clicks);
  assert.equal(api.check(target).ok, true);
  target.root.querySelector(".ud__tag").remove();
  assert.equal(api.check(target).ok, false);
});

function datePair(cls, label) {
  return `<div><label>工作时间</label><div class="${cls}"><input readonly></div>
    <div class="${cls}"><input readonly></div><label><input type="checkbox">${label}</label></div>`;
}

async function checkPair({ doc, api, scan }) {
  const dates = scan().filter(item => item.controlKind === "date-picker");
  assert.deepEqual(Array.from(dates, item => item.rangePart), ["开始", "结束"]);
  const binding = dates[1];
  const result = await api.operate({ ...binding, binding }, "至今");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.observed.controlKind, "date");
  assert.equal(doc.querySelector("[type=checkbox]").checked, true);
  return binding.pickerType;
}

test("Fusion dates pair with 至今, and preference or consent checkboxes cannot stand in for it", async t => {
  for (const cls of ["next-date-picker", "next-month-picker"]) {
    assert.equal(await checkPair(page(t, datePair(cls, "至今"))), "fusion");
    for (const label of ["我同意调剂", "本人已阅读并同意隐私政策与招聘声明"]) {
      const { doc, api, scan } = page(t, `<div><label for="end">结束时间</label>
        <div class="${cls}"><input id="end" readonly></div><label><input type="checkbox">${label}</label></div>`);
      const binding = scan().find(item => item.element.id === "end");
      assert.equal(binding.pickerType, "fusion");
      const result = await api.operate({ ...binding, binding }, "至今");
      assert.equal(result.reason, "no_option_match");
      assert.equal(doc.querySelector("[type=checkbox]").checked, false);
    }
  }
});

test("scan and operate both consume the same date selector and present-toggle predicate", async t => {
  const selectors = helpers.DATE_PICKER_SELECTOR.split(/,\s*/);
  for (const name of ["date-picker", "date-picker2", "month-picker", "year-picker", "range-picker", "range-picker2",
    "range-picker-trigger", "range-picker2-trigger"]) assert.ok(selectors.includes(`.next-${name}`), name);
  for (const label of ["至今", "在职", "Current", "until now", "同意异地工作", "当前在职意愿"]) {
    assert.equal(helpers.isPresentToggleText(label), helpers.PRESENT_TOGGLE.test(label));
  }
  // Neither date input has a date hint. Local copies of either contract cannot recognize this pair.
  await checkPair(page(t, datePair("contract-probe", "仍在此处"), {
    configure(contracts) {
      contracts.DATE_PICKER_SELECTOR = ".contract-probe";
      contracts.FUSION_DATE_PICKER_SELECTOR = ".contract-probe";
      contracts.isPresentToggleText = text => text === "仍在此处";
    }
  }));
});

test("a scanner loaded before AI helpers picks up Fusion dates and present toggles on the next scan", t => {
  const { scan, load } = page(t, datePair("next-month-picker", "至今"), { withHelpers: false });
  assert.equal(scan().some(control => control.pickerType === "fusion"), false);
  load("ai-helpers.js");
  const dates = scan().filter(control => control.pickerType === "fusion");
  assert.deepEqual(Array.from(dates, control => control.rangePart), ["开始", "结束"]);
});

test("isolated date-picker operations preserve every present-date alias", async t => {
  const { doc, api, scan } = page(t, '<div class="custom-date-picker"><input aria-label="结束时间" readonly></div>', { withHelpers: false });
  const [target] = scan();
  assert.equal(target.controlKind, "date-picker");
  const { element } = target;
  for (const label of ["至今", "至今在读", "今", "现在", "present", "now", "till now", "to date"]) {
    assert.equal(helpers.isPresentDate(label), true, label);
    element.value = "";
    element.onclick = () => {
      const popup = doc.createElement("div");
      popup.className = "custom-calendar";
      popup.innerHTML = `<span>2026年</span><span>1月</span><button type="button">${label}</button>`;
      popup.querySelector("button").onclick = () => {
        element.value = label;
        popup.remove();
      };
      doc.body.append(popup);
    };
    const result = await api.operate(target, label);
    assert.equal(result.observed.controlKind, "date", label);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(element.value, label);
  }
});

test("control kind normalization handles scanner aliases and is idempotent", () => {
  for (const [raw, expected] of [["date-picker", "date"], ["select", "native-select"], ["custom-select", "custom-select"],
    ["unknown", "unknown"], [undefined, undefined]]) {
    assert.equal(helpers.normalizeControlKind(raw), expected);
    assert.equal(helpers.normalizeControlKind(expected), expected);
  }
});

test("calendar navigation distinguishes next buttons from Fusion class prefixes", async t => {
  for (const [arrow, target, count] of [["ivu-date-picker-next-btn-arrow", "2026-02-03", 28], ["next-year-btn", "2027-03", 12]]) {
    const { doc, api, scan, custom } = page(t, `<label for="date">日期</label>
      <div class="custom-date-picker ${arrow} btn-next-step"><input id="date" readonly></div>`);
    const binding = scan()[0], { element } = binding;
    assert.equal(binding.pickerType, "generic");
    assert.equal(custom.describe(binding).library, "generic");
    const clicks = [];
    element.onclick = () => {
      const popup = doc.createElement("div");
      popup.className = "custom-calendar";
      const days = count === 28;
      const cells = Array.from({ length: count }, (_, i) => `<td>${i + 1}${days ? "" : "月"}</td>`).join("");
      popup.innerHTML = `<span>2026年</span>${days ? "<span>1月</span>" : ""}
        <a class="btn-next-step"></a><a class="next-calendar-header-${days ? "month" : "year"}-btn"></a>
        <a class="${arrow}"></a><table><tbody><tr>${cells}</tr></tbody></table>`;
      popup.onclick = event => {
        const node = event.target;
        clicks.push(node.className || node.textContent);
        if (node.className === arrow) popup.querySelectorAll("span")[days ? 1 : 0].textContent = days ? "2月" : "2027年";
        if (node.matches("td")) {
          element.value = target;
          popup.remove();
        }
      };
      doc.body.append(popup);
    };
    const result = await api.operate({ ...binding, binding }, target);
    assert.deepEqual(clicks, [arrow, count === 28 ? "3" : "3月"]);
    assert.equal(result.ok, true, JSON.stringify(result));
  }
});

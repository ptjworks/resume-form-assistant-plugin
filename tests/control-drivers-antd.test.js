// Comprehensive contract, physical isolation, custom-prefix (`atsx-`), and
// 3-library real-driver N×N matrix tests for the isolated Ant Design driver
// (`src/controls/drivers/antd.js` + `src/controls/drivers/antd-date.js`).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const antdPrefix = require("../extension/antd-prefix.js");
const scanner = require("../extension/field-scan.js");
const {
  runDriverContract,
  runNxNDetectMatrix
} = require("./helpers/driver-contract.js");

const { registry: registryApi } = require("../extension/controls-bundle.js");
const {
  defaultRegistry,
  drivers
} = registryApi;

const antdDriver = drivers?.antd || defaultRegistry.get("antd");
const fusionDriver = drivers?.fusion || defaultRegistry.get("fusion");
const iviewDriver = drivers?.iview || defaultRegistry.get("iview");

assert.ok(antdDriver, "antdDriver must be registered in defaultRegistry");
assert.ok(fusionDriver, "fusionDriver must be registered in defaultRegistry");
assert.ok(iviewDriver, "iviewDriver must be registered in defaultRegistry");

// ---------------------------------------------------------------------------
// 1. Physical isolation & zero-foreign-prefix invariants
// ---------------------------------------------------------------------------

// Matches any foreign UI-library CSS class prefix token (e.g. `.el-`, `.next-`,
// `ivu-`, `arco-`, `layui-`, `ud__`, `ui-select`, `ui-date-editor`, `sd-Dropdown`)
// without false-positiving on legitimate AntD class names such as
// `.ant-picker-header-super-next-btn`.
const FOREIGN_CSS_PREFIX =
  /(?:^|[^A-Za-z0-9_-])(?:el|next|ivu|arco|layui)-|\bud__|\bui-(?:select|date-editor|picker|cascader)|\bsd-Dropdown\b/i;

test("architectural isolation: drivers/antd.js has zero foreign CSS prefixes and only same-library or core imports", () => {
  const antdPath = path.join(__dirname, "..", "src", "controls", "drivers", "antd.js");
  const source = fs.readFileSync(antdPath, "utf8");
  const hit = source.match(FOREIGN_CSS_PREFIX);
  assert.equal(hit, null, `drivers/antd.js leaked foreign prefix: ${hit?.[0]}`);

  const imports = Array.from(source.matchAll(/from\s+["']([^"']+)["']/g), (m) => m[1]);
  assert.ok(imports.length > 0, "expected ESM imports in drivers/antd.js");
  for (const spec of imports) {
    assert.ok(
      spec === "./antd-date.js" || spec.startsWith("../core/"),
      `drivers/antd.js has forbidden import "${spec}"`
    );
  }
});

test("architectural isolation: drivers/antd-date.js has zero foreign CSS prefixes and only core imports", () => {
  const antdDatePath = path.join(__dirname, "..", "src", "controls", "drivers", "antd-date.js");
  const source = fs.readFileSync(antdDatePath, "utf8");
  const hit = source.match(FOREIGN_CSS_PREFIX);
  assert.equal(hit, null, `drivers/antd-date.js leaked foreign prefix: ${hit?.[0]}`);

  const imports = Array.from(source.matchAll(/from\s+["']([^"']+)["']/g), (m) => m[1]);
  assert.ok(imports.length > 0, "expected ESM imports in drivers/antd-date.js");
  for (const spec of imports) {
    assert.ok(
      spec.startsWith("../core/"),
      `drivers/antd-date.js has forbidden import "${spec}"`
    );
  }
});

test("architectural isolation: src/controls/core/* has zero ant- prefixes", () => {
  const coreDir = path.join(__dirname, "..", "src", "controls", "core");
  for (const file of fs.readdirSync(coreDir).filter((f) => f.endsWith(".js"))) {
    const source = fs.readFileSync(path.join(coreDir, file), "utf8");
    const hit = source.match(/(?:^|[^A-Za-z0-9_-])(?:ant|atsx)-/i);
    assert.equal(hit, null, `src/controls/core/${file} leaked AntD prefix: ${hit?.[0]}`);
  }
});

// ---------------------------------------------------------------------------
// 2. Fixture catalogs for AntD (v3/v4/v5/v6 + atsx-), Fusion, iView & foreign
// ---------------------------------------------------------------------------

const ANTD_FIXTURES = [
  {
    name: "AntD 4 single select",
    html: `<form><div class="ant-select ant-select-single ant-select-show-arrow">
      <div class="ant-select-selector">
        <span class="ant-select-selection-search"><input type="search" role="combobox" readonly value=""></span>
        <span class="ant-select-selection-item" title="本科">本科</span>
      </div></div></form>`,
    selector: ".ant-select input",
    expectedKind: "custom-select",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: ".ant-select"
  },
  {
    name: "AntD 4 multi-select",
    html: `<form><div class="ant-select ant-select-multiple">
      <div class="ant-select-selector">
        <div class="ant-select-selection-overflow">
          <div class="ant-select-selection-overflow-item"><span class="ant-select-selection-item"><span class="ant-select-selection-item-content">英语</span></span></div>
          <div class="ant-select-selection-overflow-item ant-select-selection-overflow-item-suffix"><input type="search" role="combobox" value=""></div>
        </div>
      </div></div></form>`,
    selector: ".ant-select input",
    expectedKind: "custom-select",
    expectedDisabled: false,
    expectedMultiple: true,
    expectedRootSelector: ".ant-select"
  },
  {
    name: "AntD 4 AutoComplete",
    html: `<form><div class="ant-select ant-select-auto-complete ant-select-single ant-select-show-search">
      <div class="ant-select-selector">
        <span class="ant-select-selection-search"><input type="search" role="combobox" value="北京大学"></span>
      </div></div></form>`,
    selector: ".ant-select input",
    expectedKind: "custom-select",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: ".ant-select"
  },
  {
    name: "AntD 4 Cascader",
    html: `<form><div class="ant-select ant-cascader ant-select-single">
      <div class="ant-select-selector">
        <span class="ant-select-selection-search"><input type="search" role="combobox" readonly value=""></span>
        <span class="ant-select-selection-item">广东省 / 深圳市</span>
      </div></div></form>`,
    selector: ".ant-cascader input",
    expectedKind: "cascader",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: ".ant-cascader"
  },
  {
    name: "AntD 3 Cascader (.ant-cascader-picker)",
    html: `<form><span class="ant-cascader-picker" tabindex="0">
      <span class="ant-cascader-picker-label">北京市 / 海淀区</span>
      <input class="ant-input ant-cascader-input" type="text" readonly tabindex="-1">
    </span></form>`,
    selector: ".ant-cascader-picker input",
    expectedKind: "cascader",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: ".ant-cascader-picker"
  },
  {
    name: "AntD 3 tags select (.ant-select-tags)",
    html: `<form><div class="ant-select ant-select-tags ant-select-enabled">
      <div class="ant-select-selection ant-select-selection--multiple" role="combobox" tabindex="0">
        <div class="ant-select-selection__rendered"><input class="ant-select-search__field" value=""></div>
      </div></div></form>`,
    selector: ".ant-select input",
    expectedKind: "custom-select",
    expectedDisabled: false,
    expectedMultiple: true,
    expectedRootSelector: ".ant-select"
  },
  {
    name: "AntD 3 TreeSelect (.ant-tree-select)",
    html: `<form><div class="ant-select ant-tree-select ant-select-enabled">
      <div class="ant-select-selection ant-select-selection--single" role="combobox" tabindex="0">
        <div class="ant-select-selection__rendered"><div class="ant-select-selection-selected-value">研发部</div></div>
      </div></div></form>`,
    selector: ".ant-tree-select [role='combobox']",
    expectedKind: "custom-select",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: ".ant-tree-select"
  },
  {
    name: "AntD 4 DatePicker (.ant-picker)",
    html: `<form><div class="ant-picker"><div class="ant-picker-input">
      <input readonly placeholder="请选择日期" value="2024-06-15">
    </div></div></form>`,
    selector: ".ant-picker input",
    expectedKind: "date",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: ".ant-picker"
  },
  {
    name: "AntD 4 RangePicker (.ant-picker.ant-picker-range)",
    html: `<form><div class="ant-picker ant-picker-range">
      <div class="ant-picker-input"><input readonly placeholder="开始日期" value="2020-09-01"></div>
      <div class="ant-picker-range-separator">~</div>
      <div class="ant-picker-input"><input readonly placeholder="结束日期" value="2024-06-30"></div>
    </div></form>`,
    selector: ".ant-picker input",
    expectedKind: "date",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: ".ant-picker"
  },
  {
    name: "AntD 3 single DatePicker (.ant-calendar-picker)",
    html: `<form><span class="ant-calendar-picker"><div>
      <input readonly placeholder="请选择日期" class="ant-calendar-picker-input ant-input" value="2024-05-01">
    </div></span></form>`,
    selector: ".ant-calendar-picker input",
    expectedKind: "date",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: ".ant-calendar-picker"
  },
  {
    name: "AntD 3 RangePicker (.ant-calendar-picker with .ant-calendar-range-picker-input)",
    html: `<form><span class="ant-calendar-picker"><span class="ant-calendar-picker-input ant-input">
      <input readonly placeholder="开始日期" class="ant-calendar-range-picker-input" value="2020-09-01">
      <span class="ant-calendar-range-picker-separator">~</span>
      <input readonly placeholder="结束日期" class="ant-calendar-range-picker-input" value="2024-06-30">
    </span></span></form>`,
    selector: ".ant-calendar-range-picker-input",
    expectedKind: "date",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: ".ant-calendar-picker"
  },
  {
    name: "Custom prefix atsx-select",
    html: `<form class="atsx-form"><div class="atsx-select atsx-select-single">
      <div class="atsx-select-selector">
        <span class="atsx-select-selection-search"><input type="search" role="combobox" readonly value=""></span>
        <span class="atsx-select-selection-item">硕士</span>
      </div></div></form>`,
    selector: ".atsx-select input",
    env: { antdPrefix },
    expectedKind: "custom-select",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: ".atsx-select"
  },
  {
    name: "Custom prefix atsx-picker",
    html: `<form class="atsx-form"><div class="atsx-form-item-control-input"><div class="atsx-form-item-control-input-content">
      <div class="atsx-picker"><div class="atsx-picker-input"><input readonly placeholder="请选择月份" value="2024-06"></div></div>
    </div></div></form>`,
    selector: ".atsx-picker input",
    env: { antdPrefix },
    expectedKind: "date",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: ".atsx-picker"
  },
  {
    name: "AntD period-month picker (.ant-date-picker-period-month)",
    html: `<form><div class="ant-date-picker ant-date-picker-period-month">
      <div class="ant-date-picker-period-month-label" data-part="0"><span>2020</span><span>-</span><span>09</span></div>
      <div class="ant-date-picker-period-line"></div>
      <div class="ant-date-picker-period-month-label" data-part="1"><span>2024</span><span>-</span><span>06</span></div>
      <input class="ant-date-picker-period-hidden-input">
    </div></form>`,
    selector: ".ant-date-picker-period-hidden-input",
    expectedKind: "date",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: ".ant-date-picker-period-month"
  },
  {
    name: "AntD Radio wrapper (.ant-radio-wrapper)",
    html: `<form><div class="ant-radio-group">
      <label class="ant-radio-wrapper ant-radio-wrapper-checked">
        <span class="ant-radio ant-radio-checked"><input type="radio" class="ant-radio-input" name="gender" value="1" checked><span class="ant-radio-inner"></span></span>
        <span>男</span>
      </label>
    </div></form>`,
    selector: ".ant-radio-wrapper input",
    expectedKind: "radio",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: ".ant-radio-wrapper"
  },
  {
    name: "AntD Radio.Button wrapper (.ant-radio-button-wrapper)",
    html: `<form><div class="ant-radio-group">
      <label class="ant-radio-button-wrapper">
        <span class="ant-radio-button"><input type="radio" class="ant-radio-button-input" name="m" value="2"><span class="ant-radio-button-inner"></span></span>
        <span>已婚</span>
      </label>
    </div></form>`,
    selector: ".ant-radio-button-wrapper",
    expectedKind: "radio",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: ".ant-radio-button-wrapper"
  }
];

const FUSION_FIXTURES = [
  {
    name: "Fusion single select",
    library: "fusion",
    html: `<form><span class="next-select next-select-single next-no-search">
      <span class="next-input next-select-inner"><span class="next-select-values">
        <span class="next-select-trigger-search"><input role="combobox" readonly value=""></span>
      </span></span></span></form>`,
    selector: ".next-select input",
    expectedKind: "custom-select"
  },
  {
    name: "Fusion cascader select",
    library: "fusion",
    html: `<form><span class="next-select next-cascader-select">
      <span class="next-input next-select-inner"><input role="combobox" readonly value=""></span>
    </span></form>`,
    selector: ".next-cascader-select input",
    expectedKind: "cascader"
  },
  {
    name: "Fusion DatePicker",
    library: "fusion",
    html: `<form><div class="next-date-picker"><span class="next-input"><input placeholder="请选择日期" readonly value=""></span></div></form>`,
    selector: ".next-date-picker input",
    expectedKind: "date"
  }
];

const IVIEW_FIXTURES = [
  {
    name: "iView single select",
    library: "iview",
    html: `<form><div class="ivu-select ivu-select-single">
      <div tabindex="0" class="ivu-select-selection"><input type="hidden" value="sh"><div>
        <span class="ivu-select-selected-value">上海</span>
      </div></div></div></form>`,
    selector: ".ivu-select",
    expectedKind: "custom-select"
  },
  {
    name: "iView cascader",
    library: "iview",
    html: `<form><div class="ivu-cascader"><div class="ivu-cascader-rel">
      <div class="ivu-input-wrapper"><input class="ivu-input" readonly value=""></div>
    </div></div></form>`,
    selector: ".ivu-cascader input",
    expectedKind: "cascader"
  },
  {
    name: "iView DatePicker",
    library: "iview",
    html: `<form><div class="ivu-date-picker"><div class="ivu-date-picker-rel">
      <input class="ivu-input" type="text" readonly value="2024-06-01">
    </div></div></form>`,
    selector: ".ivu-date-picker input",
    expectedKind: "date"
  }
];

const OTHER_FOREIGN_FIXTURES = [
  {
    name: "Fusion radio wrapper (.next-radio-wrapper)",
    library: "fusion",
    html: `<form><label class="next-radio-wrapper"><span class="next-radio"><input type="radio" class="next-radio-input" value="1"></span><span>男</span></label></form>`,
    selector: "input"
  },
  {
    name: "iView radio wrapper (.ivu-radio-wrapper)",
    library: "iview",
    html: `<form><label class="ivu-radio-wrapper"><span class="ivu-radio"><input type="radio" class="ivu-radio-input" value="1"></span><span>男</span></label></form>`,
    selector: "input"
  },
  {
    name: "Element Select",
    library: "element",
    html: `<form><div class="el-select"><div class="el-select__wrapper"><input readonly></div></div></form>`,
    selector: ".el-select input"
  },
  {
    name: "Element DateEditor",
    library: "element",
    html: `<form><div class="el-date-editor el-date-editor--date"><input class="el-input__inner" readonly></div></form>`,
    selector: ".el-date-editor input"
  },
  {
    name: "Arco Select",
    library: "arco",
    html: `<form><div class="arco-select arco-select-single" role="combobox"><div class="arco-select-view"><input readonly></div></div></form>`,
    selector: ".arco-select input"
  },
  {
    name: "BOSS ui-select",
    library: "boss",
    html: `<form><div class="ui-select"><div class="ui-select-selection"><span class="ui-select-placeholder">请选择</span></div></div></form>`,
    selector: ".ui-select"
  },
  {
    name: "BOSS ui-date-editor",
    library: "boss",
    html: `<form><div class="ui-date-editor-date"><input readonly></div></form>`,
    selector: ".ui-date-editor-date input"
  }
];

// ---------------------------------------------------------------------------
// 3. Standardized ControlDriver contract for antdDriver
// ---------------------------------------------------------------------------

runDriverContract(test, antdDriver, {
  positive: ANTD_FIXTURES,
  foreign: [
    ...FUSION_FIXTURES,
    ...IVIEW_FIXTURES,
    ...OTHER_FOREIGN_FIXTURES
  ],
  disabled: [
    {
      name: "AntD disabled select",
      html: `<form><div class="ant-select ant-select-single ant-select-disabled"><div class="ant-select-selector"><input role="combobox" readonly></div></div></form>`,
      selector: ".ant-select input"
    },
    {
      name: "AntD disabled cascader",
      html: `<form><div class="ant-select ant-cascader ant-cascader-disabled"><div class="ant-select-selector"><input role="combobox" readonly></div></div></form>`,
      selector: ".ant-cascader input"
    },
    {
      name: "AntD disabled DatePicker",
      html: `<form><div class="ant-picker ant-picker-disabled"><div class="ant-picker-input"><input readonly></div></div></form>`,
      selector: ".ant-picker input"
    },
    {
      name: "AntD 3 disabled CalendarPicker",
      html: `<form><span class="ant-calendar-picker ant-calendar-picker-disabled"><div><input class="ant-calendar-picker-input" readonly></div></span></form>`,
      selector: ".ant-calendar-picker input"
    },
    {
      name: "AntD disabled Radio wrapper",
      html: `<form><label class="ant-radio-wrapper ant-radio-wrapper-disabled"><span class="ant-radio ant-radio-disabled"><input type="radio" class="ant-radio-input" value="1"></span><span>不可选</span></label></form>`,
      selector: ".ant-radio-wrapper"
    }
  ],
  operate: {
    fixture: ANTD_FIXTURES[0],
    value: "硕士",
    disabledFixture: {
      name: "AntD disabled select",
      html: `<form><div class="ant-select ant-select-single ant-select-disabled"><div class="ant-select-selector"><input role="combobox" readonly></div></div></form>`,
      selector: ".ant-select input"
    },
    readonlyFixture: ANTD_FIXTURES[0],
    env: {
      operate(detection, value) {
        const item = detection.root.querySelector(".ant-select-selection-item");
        item.textContent = value;
        item.title = value;
        return { ok: true, reason: "", value };
      }
    },
    verify({ detection }, result) {
      assert.equal(result.value, "硕士");
      assert.deepEqual(antdDriver.read(detection), ["硕士"]);
    }
  }
});

// ---------------------------------------------------------------------------
// 4. 3-library real-driver N×N matrix in defaultRegistry (fusion × iview × antd)
// ---------------------------------------------------------------------------

runNxNDetectMatrix(
  test,
  defaultRegistry,
  {
    fusion: FUSION_FIXTURES,
    iview: IVIEW_FIXTURES,
    antd: ANTD_FIXTURES
  },
  { name: "defaultRegistry-3x3-fusion-iview-antd", env: { antdPrefix } }
);

// ---------------------------------------------------------------------------
// 5. Targeted AntD driver behavior checks (read, matchesPopup, period guard)
// ---------------------------------------------------------------------------

test("antdDriver.detect returns pickerType 'period' only when 2 period-month labels exist and ignores popups", (t) => {
  const dom = new JSDOM(`<!doctype html><body>
    <div id="bad-period" class="ant-date-picker-period-month">
      <div class="ant-date-picker-period-month-label">2020-09</div>
      <input class="ant-date-picker-period-hidden-input">
    </div>
    <div id="good-period" class="ant-date-picker-period-month">
      <div class="ant-date-picker-period-month-label">2020-09</div>
      <div class="ant-date-picker-period-month-label">2024-06</div>
      <input class="ant-date-picker-period-hidden-input">
    </div>
    <div id="picker-popup" class="ant-picker-dropdown"><div class="ant-picker-panel"><input id="inside-popup"></div></div>
    <div id="hidden-popup" class="ant-picker-dropdown ant-picker-dropdown-hidden"></div>
    <div id="select-popup" class="ant-select-dropdown"></div>
    <div id="foreign-popup" class="next-select-popup-wrap"></div>
  </body>`, { url: "https://jobs.example.test/apply" });
  t.after(() => dom.window.close());
  const doc = dom.window.document;

  assert.equal(antdDriver.detect(doc.querySelector("#bad-period input")), null);
  const good = antdDriver.detect(doc.querySelector("#good-period input"));
  assert.ok(good);
  assert.equal(good.kind, "date");
  assert.equal(good.pickerType, "period");
  assert.deepEqual(antdDriver.read(good), ["2020-09", "2024-06"]);

  assert.equal(antdDriver.detect(doc.getElementById("inside-popup")), null);
  assert.equal(antdDriver.matchesPopup(doc.getElementById("picker-popup")), true);
  assert.equal(antdDriver.matchesPopup(doc.getElementById("hidden-popup")), false);
  assert.equal(antdDriver.matchesPopup(doc.getElementById("select-popup")), true);
  assert.equal(antdDriver.matchesPopup(doc.getElementById("foreign-popup")), false);
});

test("antdDriver.read extracts values accurately across AntD 3/4/5/6, AutoComplete, Cascader, Date, and Radio", (t) => {
  const dom = new JSDOM(`<!doctype html><body>
    <div id="s6" class="ant-select"><div class="ant-select-content">博士<input class="ant-select-input"></div></div>
    <div id="ac" class="ant-select ant-select-auto-complete"><div class="ant-select-selector"><input role="combobox" value="清华大学"></div></div>
    <div id="cas" class="ant-select ant-cascader"><div class="ant-select-selector"><span class="ant-select-selection-item">浙江省 / 杭州市 / 西湖区</span></div></div>
    <div id="rng" class="ant-picker ant-picker-range"><div class="ant-picker-input"><input value="2020-09-01"></div><div class="ant-picker-input"><input value="2024-06-30"></div></div>
    <label id="rad-on" class="ant-radio-wrapper ant-radio-wrapper-checked"><span class="ant-radio"><input type="radio" checked></span><span>男</span></label>
    <label id="rad-off" class="ant-radio-wrapper"><span class="ant-radio"><input type="radio"></span><span>女</span></label>
  </body>`, { url: "https://jobs.example.test/apply" });
  t.after(() => dom.window.close());
  const doc = dom.window.document;

  assert.deepEqual(antdDriver.read(antdDriver.detect(doc.getElementById("s6"))), ["博士"]);
  assert.deepEqual(antdDriver.read(antdDriver.detect(doc.getElementById("ac"))), ["清华大学"]);
  assert.deepEqual(antdDriver.read(antdDriver.detect(doc.getElementById("cas"))), ["浙江省", "杭州市", "西湖区"]);
  assert.deepEqual(antdDriver.read(antdDriver.detect(doc.getElementById("rng"))), ["2020-09-01", "2024-06-30"]);
  assert.deepEqual(antdDriver.read(antdDriver.detect(doc.getElementById("rad-on"))), ["男"]);
  assert.deepEqual(antdDriver.read(antdDriver.detect(doc.getElementById("rad-off"))), []);
});

test("DI safety: initCustomControls and initControlAdapters work safely without injected drivers", async (t) => {
  const { initCustomControls } = await import("../src/controls/legacy/custom-controls.js");
  const { initControlAdapters } = await import("../src/controls/legacy/control-adapters.js");
  const dom = new JSDOM(`<form>
    <div class="plain-select"><input id="sel" readonly></div>
    <div class="ant-picker"><div class="ant-picker-input"><input id="dt" readonly></div></div>
    <label><input id="rad" type="radio" name="g" value="1">男</label>
  </form>`, { runScripts: "outside-only", url: "https://jobs.example.test/apply" });
  t.after(() => dom.window.close());
  const doc = dom.window.document;
  const scope = { ResumeProIsBossCampus: () => false };
  initCustomControls(scope);
  initControlAdapters(scope);

  const selInput = doc.getElementById("sel");
  const selTarget = { kind: "element", element: selInput, root: selInput.parentElement, controlKind: "custom-select" };
  assert.equal(scope.ResumeProCustomControls.describe(selTarget).library, "generic");
  assert.equal(scope.ResumeProCustomControls.periodShown(selTarget), "");
  assert.deepEqual(
    await scope.ResumeProCustomControls.pickPeriod({ el: selInput, entry: selTarget }, "2024-06", {}),
    { reason: "unsupported_control" }
  );

  const helpers = require("../extension/ai-helpers.js");
  const api = scope.ResumeProControls.create({ helpers, timeoutMs: 120, settleMs: 20, isVisible: () => true });
  const dtInput = doc.getElementById("dt");
  const dtRes = await api.operate({ kind: "element", element: dtInput, root: dtInput.closest(".ant-picker"), controlKind: "date", pickerType: "antd" }, "2024-06-01");
  assert.equal(dtRes.ok, false);
  assert.equal(dtRes.reason, "unsupported_control");

  const rad = doc.getElementById("rad");
  const radRes = await api.operate({ kind: "radio", elements: [rad], root: doc.body }, "1");
  assert.equal(radRes.ok, true, JSON.stringify(radRes));
  assert.equal(rad.checked, true);
});

test("A1 regression: AntD v3 .ant-calendar-picker single and range report pickerType 'generic' (never 'antd'), while .ant-picker reports 'antd' and period reports 'period'", (t) => {
  const dom = new JSDOM(`<!doctype html><body><form>
    <div class="row"><label class="row-label">出生日期</label>
      <span id="cal-single" class="ant-calendar-picker"><div>
        <input readonly placeholder="请选择日期" class="ant-calendar-picker-input ant-input">
      </div></span></div>
    <div class="row"><label class="row-label">在校时间</label>
      <span id="cal-range" class="ant-calendar-picker"><span class="ant-calendar-picker-input ant-input">
        <input readonly placeholder="开始日期" class="ant-calendar-range-picker-input">
        <span class="ant-calendar-range-picker-separator">~</span>
        <input readonly placeholder="结束日期" class="ant-calendar-range-picker-input">
      </span></span></div>
    <div class="row"><label class="row-label">毕业日期</label>
      <div id="v4-picker" class="ant-picker"><div class="ant-picker-input">
        <input readonly placeholder="请选择日期">
      </div></div></div>
    <div class="row"><label class="row-label">起止时间</label>
      <div id="period-picker" class="ant-date-picker ant-date-picker-period-month">
        <div class="ant-date-picker-period-month-label">YYYY-MM</div>
        <div class="ant-date-picker-period-month-label">YYYY-MM</div>
        <input class="ant-date-picker-period-hidden-input">
      </div></div>
  </form></body>`, { url: "https://jobs.example.test/apply" });
  t.after(() => dom.window.close());
  const doc = dom.window.document;

  const singleDet = antdDriver.detect(doc.querySelector("#cal-single input"));
  assert.ok(singleDet);
  assert.equal(singleDet.kind, "date");
  assert.equal(singleDet.calendarVariant, "calendar-single");
  assert.equal(singleDet.pickerType, "generic");
  assert.equal(antdDriver.describe(singleDet).pickerType, "generic");

  const rangeDet = antdDriver.detect(doc.querySelector("#cal-range input"));
  assert.ok(rangeDet);
  assert.equal(rangeDet.kind, "date");
  assert.equal(rangeDet.calendarVariant, "calendar-range");
  assert.equal(rangeDet.pickerType, "generic");
  assert.equal(antdDriver.describe(rangeDet).pickerType, "generic");

  const v4Det = antdDriver.detect(doc.querySelector("#v4-picker input"));
  assert.ok(v4Det);
  assert.equal(v4Det.pickerType, "antd");
  assert.equal(antdDriver.describe(v4Det).pickerType, "antd");

  const periodDet = antdDriver.detect(doc.querySelector("#period-picker input"));
  assert.ok(periodDet);
  assert.equal(periodDet.pickerType, "period");
  assert.equal(antdDriver.describe(periodDet).pickerType, "period");

  const scanned = scanner.scanPage(doc, { isVisible: () => true }).controls;
  const byLabel = Object.fromEntries(scanned.map((c) => [c.label, c]));
  assert.equal(byLabel["出生日期"].controlKind, "custom-select");
  assert.notEqual(byLabel["出生日期"].pickerType, "antd");
  assert.equal(byLabel["在校时间（开始）"].controlKind, "date-picker");
  assert.equal(byLabel["在校时间（开始）"].pickerType, "generic");
  assert.equal(byLabel["在校时间（结束）"].pickerType, "generic");
  assert.equal(byLabel["毕业日期"].controlKind, "date-picker");
  assert.equal(byLabel["毕业日期"].pickerType, "antd");
  assert.equal(byLabel["起止时间（开始）"].pickerType, "period");
  assert.equal(byLabel["起止时间（结束）"].pickerType, "period");
});

test("A3 regression: period-month picker with hidden carrier input and Fusion date wrapper is detected cleanly", (t) => {
  const dom = new JSDOM(`<!doctype html><body><form>
    <div class="ant-form-item">
      <div class="ant-form-item-label"><label>实习起止</label></div>
      <div class="ant-form-item-control">
        <div id="period-css-hidden" class="ant-date-picker ant-date-picker-period-month">
          <div class="ant-date-picker-period-month-label"><span>YYYY</span><span>-</span><span>MM</span></div>
          <div class="ant-date-picker-period-month-label"><span>YYYY</span><span>-</span><span>MM</span></div>
          <input class="ant-date-picker-period-hidden-input" hidden>
        </div>
      </div>
    </div>
    <div class="ant-form-item">
      <div class="ant-form-item-label"><label>隐藏类型</label></div>
      <div class="ant-form-item-control">
        <div id="period-type-hidden" class="ant-date-picker ant-date-picker-period-month">
          <div class="ant-date-picker-period-month-label"><span>YYYY</span><span>-</span><span>MM</span></div>
          <div class="ant-date-picker-period-month-label"><span>YYYY</span><span>-</span><span>MM</span></div>
          <input type="hidden" class="ant-date-picker-period-hidden-input">
        </div>
      </div>
    </div>
  </form></body>`, { url: "https://jobs.example.test/apply" });
  t.after(() => dom.window.close());
  const doc = dom.window.document;

  // 1. CSS/attribute-hidden carrier input (0x0 in real DOM) uses periodCarrierRoot to resolve visibility on the root.
  const isVisible = (el) => !el.hidden && !el.closest("[hidden]");
  const scanned = scanner.scanPage(doc, { isVisible }).controls;
  const periodFields = scanned.filter((c) => c.pickerType === "period");
  assert.deepEqual(
    periodFields.map((c) => [c.label, c.controlKind, c.rangePart]),
    [["实习起止（开始）", "date-picker", "开始"], ["实习起止（结束）", "date-picker", "结束"]]
  );

  // 2. Carrier with type="hidden": direct detection refuses forbidden hidden input, while probing parentElement
  // with fusionDateSelector: "" cleanly identifies the period root.
  const hiddenCarrier = doc.querySelector("#period-type-hidden input");
  assert.equal(antdDriver.detect(hiddenCarrier), null);
  const parentMatch = defaultRegistry.detect(hiddenCarrier.parentElement, { includeDisabled: true, fusionDateSelector: "" });
  assert.equal(parentMatch.status, "matched");
  assert.equal(parentMatch.driver.id, "antd");
  assert.equal(parentMatch.detection.pickerType, "period");
  assert.equal(parentMatch.detection.root, doc.getElementById("period-type-hidden"));
});


// Comprehensive contract, physical isolation, and 5-library real-driver N×N
// matrix tests for the isolated Element (`src/controls/drivers/element.js`) and
// Arco (`src/controls/drivers/arco.js`) drivers.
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

const fusionDriver = drivers?.fusion || defaultRegistry.get("fusion");
const iviewDriver = drivers?.iview || defaultRegistry.get("iview");
const antdDriver = drivers?.antd || defaultRegistry.get("antd");
const elementDriver = drivers?.element || defaultRegistry.get("element");
const arcoDriver = drivers?.arco || defaultRegistry.get("arco");

assert.ok(fusionDriver, "fusionDriver must be registered in defaultRegistry");
assert.ok(iviewDriver, "iviewDriver must be registered in defaultRegistry");
assert.ok(antdDriver, "antdDriver must be registered in defaultRegistry");
assert.ok(elementDriver, "elementDriver must be registered in defaultRegistry");
assert.ok(arcoDriver, "arcoDriver must be registered in defaultRegistry");

// ---------------------------------------------------------------------------
// 1. Physical isolation & zero-foreign-prefix invariants
// ---------------------------------------------------------------------------

const ELEMENT_FOREIGN_CSS_PREFIX =
  /(?:^|[^A-Za-z0-9_-])(?:ant|next|ivu|arco|layui|atsx)-|\bud__|\bui-(?:select|date-editor|picker|cascader)|\bsd-Dropdown\b/i;

const ARCO_FOREIGN_CSS_PREFIX =
  /(?:^|[^A-Za-z0-9_-])(?:ant|el|next|ivu|layui|atsx)-|\bud__|\bui-(?:select|date-editor|picker|cascader)|\bsd-Dropdown\b/i;

test("architectural isolation: drivers/element.js has zero foreign CSS prefixes and only core imports", () => {
  const elementPath = path.join(__dirname, "..", "src", "controls", "drivers", "element.js");
  const source = fs.readFileSync(elementPath, "utf8");
  const hit = source.match(ELEMENT_FOREIGN_CSS_PREFIX);
  assert.equal(hit, null, `drivers/element.js leaked foreign prefix: ${hit?.[0]}`);

  const imports = Array.from(source.matchAll(/from\s+["']([^"']+)["']/g), (m) => m[1]);
  assert.ok(imports.length > 0, "expected ESM imports in drivers/element.js");
  for (const spec of imports) {
    assert.ok(
      spec.startsWith("../core/"),
      `drivers/element.js has forbidden import "${spec}"`
    );
  }
});

test("architectural isolation: drivers/arco.js has zero foreign CSS prefixes and only core imports", () => {
  const arcoPath = path.join(__dirname, "..", "src", "controls", "drivers", "arco.js");
  const source = fs.readFileSync(arcoPath, "utf8");
  const hit = source.match(ARCO_FOREIGN_CSS_PREFIX);
  assert.equal(hit, null, `drivers/arco.js leaked foreign prefix: ${hit?.[0]}`);

  const imports = Array.from(source.matchAll(/from\s+["']([^"']+)["']/g), (m) => m[1]);
  assert.ok(imports.length > 0, "expected ESM imports in drivers/arco.js");
  for (const spec of imports) {
    assert.ok(
      spec.startsWith("../core/"),
      `drivers/arco.js has forbidden import "${spec}"`
    );
  }
});

test("architectural isolation: src/controls/core/* has zero el- or arco- prefixes", () => {
  const coreDir = path.join(__dirname, "..", "src", "controls", "core");
  for (const file of fs.readdirSync(coreDir).filter((f) => f.endsWith(".js"))) {
    const source = fs.readFileSync(path.join(coreDir, file), "utf8");
    const hit = source.match(/(?:^|[^A-Za-z0-9_-])(?:el|arco)-/i);
    assert.equal(hit, null, `src/controls/core/${file} leaked Element/Arco prefix: ${hit?.[0]}`);
  }
});

// ---------------------------------------------------------------------------
// 2. Fixture catalogs across all 5 owned libraries + other foreign controls
// ---------------------------------------------------------------------------

const ELEMENT_FIXTURES = [
  {
    name: "Element UI 2 single select",
    library: "element",
    html: `<form><div class="el-select"><div class="el-input el-input--suffix">
      <input type="text" readonly placeholder="请选择" class="el-input__inner" value="本科">
    </div></div></form>`,
    selector: ".el-select input",
    expectedKind: "custom-select",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: ".el-select"
  },
  {
    name: "Element Plus single select (.el-select__wrapper)",
    library: "element",
    html: `<form><div class="el-select"><div class="el-select__wrapper">
      <div class="el-select__selection">
        <div class="el-select__selected-item el-select__input-wrapper"><input role="combobox" readonly value=""></div>
        <div class="el-select__selected-item el-select__placeholder"><span>硕士</span></div>
      </div></div></div></form>`,
    selector: ".el-select input",
    expectedKind: "custom-select",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: ".el-select"
  },
  {
    name: "Element Plus filterable select",
    library: "element",
    html: `<form><div class="el-select"><div class="el-select__wrapper is-filterable">
      <input role="combobox" aria-autocomplete="none" value="">
    </div></div></form>`,
    selector: ".el-select input",
    expectedKind: "custom-select",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: ".el-select"
  },
  {
    name: "Element Plus el-select-v2",
    library: "element",
    html: `<form><div class="el-select-v2"><div class="el-select__wrapper">
      <input role="combobox" readonly value="">
    </div></div></form>`,
    selector: ".el-select-v2 input",
    expectedKind: "custom-select",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: ".el-select-v2"
  },
  {
    name: "Element UI 2 multi-select (.el-select__tags)",
    library: "element",
    html: `<form><div class="el-select">
      <div class="el-select__tags">
        <span class="el-tag"><span class="el-select__tags-text">英语</span><i class="el-tag__close"></i></span>
      </div>
      <div class="el-input"><input class="el-input__inner" readonly></div>
    </div></form>`,
    selector: ".el-select input",
    expectedKind: "custom-select",
    expectedDisabled: false,
    expectedMultiple: true,
    expectedRootSelector: ".el-select"
  },
  {
    name: "Element Plus multi-select (.el-select__selection .el-tag)",
    library: "element",
    html: `<form><div class="el-select"><div class="el-select__wrapper"><div class="el-select__selection">
      <span class="el-tag"><span class="el-select__tags-text">日语</span><i class="el-tag__close"></i></span>
      <input role="combobox" readonly value="">
    </div></div></div></form>`,
    selector: ".el-select input",
    expectedKind: "custom-select",
    expectedDisabled: false,
    expectedMultiple: true,
    expectedRootSelector: ".el-select"
  },
  {
    name: "Element Cascader",
    library: "element",
    html: `<form><div class="el-cascader"><div class="el-input"><div class="el-input__wrapper">
      <input readonly class="el-input__inner" value="广东省 / 深圳市">
    </div></div></div></form>`,
    selector: ".el-cascader input",
    expectedKind: "cascader",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: ".el-cascader"
  },
  {
    name: "Element DatePicker (.el-date-editor--date)",
    library: "element",
    html: `<form><div class="el-date-editor el-input el-date-editor--date">
      <input class="el-input__inner" placeholder="选择日期" value="2024-06-15">
    </div></form>`,
    selector: ".el-date-editor input",
    expectedKind: "date",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: ".el-date-editor"
  },
  {
    name: "Element MonthPicker (.el-date-editor--month)",
    library: "element",
    html: `<form><div class="el-date-editor el-input el-date-editor--month">
      <input class="el-input__inner" placeholder="选择月份" value="2024-06">
    </div></form>`,
    selector: ".el-date-editor input",
    expectedKind: "date",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: ".el-date-editor"
  },
  {
    name: "Element YearPicker (.el-date-editor--year)",
    library: "element",
    html: `<form><div class="el-date-editor el-input el-date-editor--year">
      <input class="el-input__inner" placeholder="选择年份" value="2024">
    </div></form>`,
    selector: ".el-date-editor input",
    expectedKind: "date",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: ".el-date-editor"
  },
  {
    name: "Element DateRangePicker (.el-date-editor--daterange)",
    library: "element",
    html: `<form><div class="el-date-editor el-range-editor el-date-editor--daterange">
      <input class="el-range-input" placeholder="开始日期" value="2020-09-01">
      <span>至</span>
      <input class="el-range-input" placeholder="结束日期" value="2024-06-30">
    </div></form>`,
    selector: ".el-date-editor input",
    expectedKind: "date",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: ".el-date-editor"
  },
  {
    name: "Element MonthRangePicker (.el-date-editor--monthrange)",
    library: "element",
    html: `<form><div class="el-date-editor el-range-editor el-date-editor--monthrange">
      <input class="el-range-input" placeholder="开始月份" value="2020-09">
      <span>至</span>
      <input class="el-range-input" placeholder="结束月份" value="2024-06">
    </div></form>`,
    selector: ".el-date-editor input",
    expectedKind: "date",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: ".el-date-editor"
  },
  {
    name: "Element DateTimeRangePicker (.el-date-editor--datetimerange)",
    library: "element",
    html: `<form><div class="el-date-editor el-range-editor el-date-editor--datetimerange">
      <input class="el-range-input" placeholder="开始时间" value="2024-06-01 09:00:00">
      <span>至</span>
      <input class="el-range-input" placeholder="结束时间" value="2024-06-01 18:00:00">
    </div></form>`,
    selector: ".el-date-editor input",
    expectedKind: "date",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: ".el-date-editor"
  }
];

const ARCO_FIXTURES = [
  {
    name: "Arco React single select",
    library: "arco",
    html: `<form><div role="combobox" aria-haspopup="listbox" aria-expanded="false" class="arco-select arco-select-single">
      <div class="arco-select-view">
        <input class="arco-select-view-input" readonly value="">
        <span class="arco-select-view-value">本科</span>
      </div></div></form>`,
    selector: ".arco-select input",
    expectedKind: "custom-select",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: ".arco-select"
  },
  {
    name: "Arco Vue single select (.arco-select-view-single.arco-select)",
    library: "arco",
    html: `<form><span class="arco-select-view-single arco-select arco-select-view">
      <input class="arco-select-view-input" readonly placeholder="请选择">
    </span></form>`,
    selector: ".arco-select input",
    expectedKind: "custom-select",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: ".arco-select"
  },
  {
    name: "Arco standalone .arco-select-view",
    library: "arco",
    html: `<form><div class="arco-select-view arco-select-view-single">
      <input class="arco-select-view-input" readonly value="">
      <span class="arco-select-view-value">硕士</span>
    </div></form>`,
    selector: ".arco-select-view input",
    expectedKind: "custom-select",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: ".arco-select-view"
  },
  {
    name: "Arco multi-select (.arco-select-multiple)",
    library: "arco",
    html: `<form><div role="combobox" aria-haspopup="listbox" class="arco-select arco-select-multiple">
      <div class="arco-select-view arco-select-view-multiple">
        <span class="arco-select-view-tag"><span class="arco-tag-content">英语</span><span class="arco-tag-close-btn"></span></span>
        <input class="arco-select-view-input" value="">
      </div></div></form>`,
    selector: ".arco-select input",
    expectedKind: "custom-select",
    expectedDisabled: false,
    expectedMultiple: true,
    expectedRootSelector: ".arco-select"
  },
  {
    name: "Arco Cascader",
    library: "arco",
    html: `<form><div role="combobox" class="arco-cascader">
      <div class="arco-cascader-view">
        <input class="arco-cascader-view-input" readonly value="">
        <span class="arco-cascader-view-value">广东省 / 深圳市</span>
      </div></div></form>`,
    selector: ".arco-cascader input",
    expectedKind: "cascader",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: ".arco-cascader"
  },
  {
    name: "Arco DatePicker (.arco-picker)",
    library: "arco",
    html: `<form><div class="arco-picker arco-picker-size-default">
      <div class="arco-picker-input"><input placeholder="请选择日期" value="2024-06-15"></div>
      <div class="arco-picker-suffix"></div>
    </div></form>`,
    selector: ".arco-picker input",
    expectedKind: "date",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: ".arco-picker"
  },
  {
    name: "Arco RangePicker (.arco-picker-range)",
    library: "arco",
    html: `<form><div class="arco-picker arco-picker-range">
      <div class="arco-picker-input"><input placeholder="开始日期" value="2020-09-01"></div>
      <span class="arco-picker-separator">-</span>
      <div class="arco-picker-input"><input placeholder="结束日期" value="2024-06-30"></div>
    </div></form>`,
    selector: ".arco-picker input",
    expectedKind: "date",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: ".arco-picker"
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

const ANTD_FIXTURES = [
  {
    name: "AntD 4 single select",
    library: "antd",
    html: `<form><div class="ant-select ant-select-single"><div class="ant-select-selector">
      <input type="search" role="combobox" readonly value="">
      <span class="ant-select-selection-item">本科</span>
    </div></div></form>`,
    selector: ".ant-select input",
    expectedKind: "custom-select"
  },
  {
    name: "AntD 4 Cascader",
    library: "antd",
    html: `<form><div class="ant-select ant-cascader"><div class="ant-select-selector">
      <input type="search" role="combobox" readonly value="">
    </div></div></form>`,
    selector: ".ant-cascader input",
    expectedKind: "cascader"
  },
  {
    name: "AntD 4 DatePicker",
    library: "antd",
    html: `<form><div class="ant-picker"><div class="ant-picker-input">
      <input readonly placeholder="请选择日期" value="2024-06-15">
    </div></div></form>`,
    selector: ".ant-picker input",
    expectedKind: "date"
  },
  {
    name: "Custom prefix atsx-select",
    library: "antd",
    html: `<form class="atsx-form"><div class="atsx-select atsx-select-single">
      <div class="atsx-select-selector"><input type="search" role="combobox" readonly value=""></div>
    </div></form>`,
    selector: ".atsx-select input",
    env: { antdPrefix },
    expectedKind: "custom-select"
  }
];

const OTHER_FOREIGN_FIXTURES = [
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
  },
  {
    name: "Layui select",
    library: "layui",
    html: `<form><div class="layui-form-select"><div class="layui-select-title"><input readonly></div></div></form>`,
    selector: ".layui-form-select input"
  },
  {
    name: "Universe Design select",
    library: "ud",
    html: `<form><div class="ud__select"><div class="ud__select__selector"><input readonly></div></div></form>`,
    selector: ".ud__select input"
  }
];

// ---------------------------------------------------------------------------
// 3. Standardized ControlDriver contract for elementDriver & arcoDriver
// ---------------------------------------------------------------------------

runDriverContract(test, elementDriver, {
  positive: ELEMENT_FIXTURES,
  foreign: [
    ...ARCO_FIXTURES,
    ...FUSION_FIXTURES,
    ...IVIEW_FIXTURES,
    ...ANTD_FIXTURES,
    ...OTHER_FOREIGN_FIXTURES
  ],
  disabled: [
    {
      name: "Element disabled select (.el-select--disabled)",
      html: `<form><div class="el-select el-select--disabled"><input readonly></div></form>`,
      selector: ".el-select input"
    },
    {
      name: "Element Plus disabled select wrapper (.el-select__wrapper.is-disabled)",
      html: `<form><div class="el-select"><div class="el-select__wrapper is-disabled"><input role="combobox"></div></div></form>`,
      selector: ".el-select input"
    },
    {
      name: "Element Plus disabled select queried on root",
      html: `<form><div class="el-select"><div class="el-select__wrapper is-disabled"><input role="combobox"></div></div></form>`,
      selector: ".el-select"
    },
    {
      name: "Element disabled cascader (.el-cascader.is-disabled)",
      html: `<form><div class="el-cascader is-disabled"><input readonly></div></form>`,
      selector: ".el-cascader input"
    },
    {
      name: "Element disabled date editor (.el-date-editor.is-disabled)",
      html: `<form><div class="el-date-editor el-input is-disabled"><input class="el-input__inner"></div></form>`,
      selector: ".el-date-editor input"
    }
  ],
  operate: {
    fixture: ELEMENT_FIXTURES[0],
    value: "硕士",
    disabledFixture: {
      name: "Element disabled select",
      html: `<form><div class="el-select el-select--disabled"><input readonly></div></form>`,
      selector: ".el-select input"
    },
    readonlyFixture: ELEMENT_FIXTURES[0],
    env: {
      operate(detection, value) {
        const input = detection.root.querySelector("input");
        input.value = value;
        return { ok: true, reason: "", value };
      }
    },
    verify({ detection }, result) {
      assert.equal(result.value, "硕士");
      assert.deepEqual(elementDriver.read(detection), ["硕士"]);
    }
  }
});

runDriverContract(test, arcoDriver, {
  positive: ARCO_FIXTURES,
  foreign: [
    ...ELEMENT_FIXTURES,
    ...FUSION_FIXTURES,
    ...IVIEW_FIXTURES,
    ...ANTD_FIXTURES,
    ...OTHER_FOREIGN_FIXTURES
  ],
  disabled: [
    {
      name: "Arco disabled select (.arco-select-disabled)",
      html: `<form><div class="arco-select arco-select-disabled"><div class="arco-select-view"><input readonly></div></div></form>`,
      selector: ".arco-select input"
    },
    {
      name: "Arco disabled select view (.arco-select-view-disabled)",
      html: `<form><div class="arco-select"><div class="arco-select-view arco-select-view-disabled"><input readonly></div></div></form>`,
      selector: ".arco-select input"
    },
    {
      name: "Arco disabled select queried on root",
      html: `<form><div class="arco-select"><div class="arco-select-view arco-select-view-disabled"><input readonly></div></div></form>`,
      selector: ".arco-select"
    },
    {
      name: "Arco disabled cascader (.arco-cascader-disabled)",
      html: `<form><div class="arco-cascader arco-cascader-disabled"><div class="arco-cascader-view"><input readonly></div></div></form>`,
      selector: ".arco-cascader input"
    },
    {
      name: "Arco disabled date picker (.arco-picker-disabled)",
      html: `<form><div class="arco-picker arco-picker-disabled"><div class="arco-picker-input"><input></div></div></form>`,
      selector: ".arco-picker input"
    }
  ],
  operate: {
    fixture: ARCO_FIXTURES[0],
    value: "硕士",
    disabledFixture: {
      name: "Arco disabled select",
      html: `<form><div class="arco-select arco-select-disabled"><div class="arco-select-view"><input readonly></div></div></form>`,
      selector: ".arco-select input"
    },
    readonlyFixture: ARCO_FIXTURES[0],
    env: {
      operate(detection, value) {
        const span = detection.root.querySelector(".arco-select-view-value");
        span.textContent = value;
        return { ok: true, reason: "", value };
      }
    },
    verify({ detection }, result) {
      assert.equal(result.value, "硕士");
      assert.deepEqual(arcoDriver.read(detection), ["硕士"]);
    }
  }
});

// ---------------------------------------------------------------------------
// 4. 5-library real-driver N×N matrix in defaultRegistry
//    (fusion × iview × antd × element × arco = 25 cells + order invariance)
// ---------------------------------------------------------------------------

runNxNDetectMatrix(
  test,
  defaultRegistry,
  {
    fusion: FUSION_FIXTURES,
    iview: IVIEW_FIXTURES,
    antd: ANTD_FIXTURES,
    element: ELEMENT_FIXTURES,
    arco: ARCO_FIXTURES
  },
  { name: "defaultRegistry-5x5-fusion-iview-antd-element-arco", env: { antdPrefix } }
);

// ---------------------------------------------------------------------------
// 5. Targeted Element & Arco driver behavior checks
// ---------------------------------------------------------------------------

test("elementDriver & arcoDriver ignore inputs inside their own popups and match only their own popups", (t) => {
  const dom = new JSDOM(`<!doctype html><body>
    <div id="el-popper" class="el-select__popper"><div class="el-select-dropdown"><input id="in-el-popup"></div></div>
    <div id="el-panel" class="el-picker-panel"><input id="in-el-panel"></div>
    <div id="arco-popup" class="arco-select-popup"><div class="arco-select-dropdown"><input id="in-arco-popup"></div></div>
    <div id="arco-picker-popup" class="arco-picker-dropdown"><input id="in-arco-picker-popup"></div>
    <div id="ant-popup" class="ant-select-dropdown"></div>
  </body>`, { url: "https://jobs.example.test/apply" });
  t.after(() => dom.window.close());
  const doc = dom.window.document;

  assert.equal(elementDriver.detect(doc.getElementById("in-el-popup")), null);
  assert.equal(elementDriver.detect(doc.getElementById("in-el-panel")), null);
  assert.equal(elementDriver.matchesPopup(doc.getElementById("el-popper")), true);
  assert.equal(elementDriver.matchesPopup(doc.getElementById("el-panel")), true);
  assert.equal(elementDriver.matchesPopup(doc.getElementById("arco-popup")), false);
  assert.equal(elementDriver.matchesPopup(doc.getElementById("ant-popup")), false);

  assert.equal(arcoDriver.detect(doc.getElementById("in-arco-popup")), null);
  assert.equal(arcoDriver.detect(doc.getElementById("in-arco-picker-popup")), null);
  assert.equal(arcoDriver.matchesPopup(doc.getElementById("arco-popup")), true);
  assert.equal(arcoDriver.matchesPopup(doc.getElementById("arco-picker-popup")), true);
  assert.equal(arcoDriver.matchesPopup(doc.getElementById("el-popper")), false);
  assert.equal(arcoDriver.matchesPopup(doc.getElementById("ant-popup")), false);
});

test("elementDriver & arcoDriver read(), describe(), and parseCalendarView() handle multi/collapsed/cascader/date controls", (t) => {
  const dom = new JSDOM(`<!doctype html><body>
    <div id="el-multi" class="el-select"><div class="el-select__wrapper"><div class="el-select__selection">
      <span class="el-tag"><span class="el-select__tags-text">英语</span><i class="el-tag__close"></i></span>
      <span class="el-tag"><span class="el-select__tags-text">日语</span><i class="el-tag__close"></i></span>
      <input role="combobox" readonly>
    </div></div></div>
    <div id="el-collapsed" class="el-select"><div class="el-select__tags">
      <span class="el-tag"><span class="el-select__tags-text">英语</span><i class="el-tag__close"></i></span>
      <span class="el-tag"><span class="el-select__tags-text">+ 2</span></span>
      <input readonly>
    </div></div>
    <div id="el-range" class="el-date-editor el-range-editor el-date-editor--daterange">
      <input value="2020-09-01"><input value="2024-06-30">
    </div>
    <div id="el-cal" class="el-picker-panel el-date-picker">
      <div class="el-date-picker__header">
        <button class="el-picker-panel__icon-btn d-arrow-left"></button>
        <button class="el-picker-panel__icon-btn arrow-left"></button>
        <span>2024 年</span><span>6 月</span>
        <button class="el-picker-panel__icon-btn arrow-right"></button>
        <button class="el-picker-panel__icon-btn d-arrow-right"></button>
      </div>
      <table><tr>${Array.from({ length: 30 }, (_, i) => `<td class="${i === 0 ? "disabled" : "available"}"><span>${i + 1}</span></td>`).join("")}</tr></table>
    </div>
    <div id="arco-cas" class="arco-cascader"><div class="arco-cascader-view">
      <span class="arco-cascader-view-value">浙江省 / 杭州市 / 西湖区</span>
    </div></div>
    <div id="arco-range" class="arco-picker arco-picker-range">
      <div class="arco-picker-input"><input value="2021-07-01"></div>
      <div class="arco-picker-input"><input value="2025-07-01"></div>
    </div>
  </body>`, { url: "https://jobs.example.test/apply" });
  t.after(() => dom.window.close());
  const doc = dom.window.document;

  const elMulti = elementDriver.detect(doc.getElementById("el-multi"));
  assert.deepEqual(elementDriver.read(elMulti), ["英语", "日语"]);
  assert.equal(elementDriver.describe(elMulti).version, "element-plus");

  const elCollapsed = elementDriver.detect(doc.getElementById("el-collapsed"));
  assert.equal(elementDriver.read(elCollapsed), null);
  assert.equal(elementDriver.describe(elCollapsed).version, "element-ui");

  const elRange = elementDriver.detect(doc.getElementById("el-range"));
  assert.deepEqual(elementDriver.read(elRange), ["2020-09-01", "2024-06-30"]);
  assert.equal(elementDriver.describe(elRange).pickerType, "element");

  const calView = elementDriver.parseCalendarView(doc.getElementById("el-cal"), elRange, { visible: () => true });
  assert.equal(calView.mode, "date");
  assert.equal(calView.headYear, 2024);
  assert.equal(calView.headMonth, 6);
  assert.equal(calView.days.length, 29);
  assert.ok(calView.button("year", -1));
  assert.ok(calView.button("month", 1));

  const arcoCas = arcoDriver.detect(doc.getElementById("arco-cas"));
  assert.deepEqual(arcoDriver.read(arcoCas), ["浙江省", "杭州市", "西湖区"]);
  assert.equal(arcoDriver.describe(arcoCas).cascade, true);

  const arcoRange = arcoDriver.detect(doc.getElementById("arco-range"));
  assert.deepEqual(arcoDriver.read(arcoRange), ["2021-07-01", "2025-07-01"]);
  assert.equal(arcoDriver.describe(arcoRange).pickerType, "arco");
});

test("field-scan delegates Element & Arco disabled and date pickerType detection through defaultRegistry", (t) => {
  const dom = new JSDOM(`<!doctype html><body><form>
    <div class="row"><label>入职日期</label><div class="el-date-editor el-date-editor--date"><input placeholder="选择日期"></div></div>
    <div class="row"><label>毕业日期</label><div class="arco-picker"><div class="arco-picker-input"><input placeholder="请选择日期"></div></div></div>
    <div class="row"><label>禁用下拉</label><div class="arco-select"><div class="arco-select-view arco-select-view-disabled"><input readonly></div></div></div>
    <div class="row"><label>禁用级联</label><div class="arco-cascader arco-cascader-disabled"><div class="arco-cascader-view"><input readonly></div></div></div>
    <div class="row"><label>禁用日期</label><div class="arco-picker arco-picker-disabled"><div class="arco-picker-input"><input></div></div></div>
  </form></body>`, { url: "https://jobs.example.test/apply" });
  t.after(() => dom.window.close());
  const { controls } = scanner.scanPage(dom.window.document, { isVisible: () => true });
  assert.deepEqual(
    controls.map((c) => [c.label, c.controlKind, c.pickerType]),
    [
      ["入职日期", "date-picker", "element"],
      ["毕业日期", "date-picker", "generic"]
    ]
  );
  const outlined = scanner.outlineControls(dom.window.document, { isVisible: () => true });
  assert.deepEqual(outlined.map((c) => c.disabled), [false, false, true, true, true]);
});

test("DI safety: initCustomControls and initControlAdapters work safely without injected Element/Arco drivers", async (t) => {
  const { initCustomControls } = await import("../src/controls/legacy/custom-controls.js");
  const { initControlAdapters } = await import("../src/controls/legacy/control-adapters.js");
  const dom = new JSDOM(`<form>
    <div class="el-select"><div class="el-select__wrapper"><input id="el-sel" readonly value=""></div></div>
    <div class="arco-select"><div class="arco-select-view"><input id="arco-sel" readonly value=""></div></div>
    <div class="el-date-editor el-date-editor--date"><input id="el-dt" type="text" readonly value=""></div>
    <label><input id="rad" type="radio" name="g" value="1">男</label>
  </form>`, { runScripts: "outside-only", url: "https://jobs.example.test/apply" });
  t.after(() => dom.window.close());
  const doc = dom.window.document;
  const scope = { ResumeProIsBossCampus: () => false };
  assert.doesNotThrow(() => initCustomControls(scope));
  assert.doesNotThrow(() => initControlAdapters(scope));

  const elSel = doc.getElementById("el-sel");
  const elTarget = { kind: "element", element: elSel, root: elSel.closest(".el-select"), controlKind: "custom-select" };
  assert.equal(scope.ResumeProCustomControls.describe(elTarget).library, "generic");
  assert.doesNotThrow(() => scope.ResumeProCustomControls.readSelection(elTarget));
  assert.doesNotThrow(() => scope.ResumeProCustomControls.snapshot(elTarget));

  const arcoSel = doc.getElementById("arco-sel");
  const arcoTarget = { kind: "element", element: arcoSel, root: arcoSel.closest(".arco-select"), controlKind: "custom-select" };
  assert.equal(scope.ResumeProCustomControls.describe(arcoTarget).library, "generic");
  assert.doesNotThrow(() => scope.ResumeProCustomControls.readSelection(arcoTarget));

  const helpers = require("../extension/ai-helpers.js");
  const api = scope.ResumeProControls.create({ helpers, timeoutMs: 80, settleMs: 20, isVisible: () => true });
  const elDt = doc.getElementById("el-dt");
  const dtRes = await api.operate(
    { kind: "element", element: elDt, root: elDt.closest(".el-date-editor"), controlKind: "date-picker", pickerType: "element", pickerInputType: "date" },
    "2024-06-15"
  );
  assert.equal(dtRes.ok, false);
  assert.notEqual(dtRes.reason, "operation_failed");

  const rad = doc.getElementById("rad");
  const radRes = await api.operate({ kind: "radio", elements: [rad], root: doc.body }, "1");
  assert.equal(radRes.ok, true, JSON.stringify(radRes));
  assert.equal(rad.checked, true);
});

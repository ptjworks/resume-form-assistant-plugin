// Comprehensive contract, strict DI, physical isolation, tier precedence,
// fail-closed ambiguity, and 8-library real-driver N×N matrix tests for the
// remaining 5 drivers: Layui, BOSS, Feishu UD, ARIA, and Generic.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const antdPrefix = require("../extension/antd-prefix.js");
const {
  runDriverContract,
  runNxNDetectMatrix
} = require("./helpers/driver-contract.js");

const { registry: registryApi } = require("../extension/controls-bundle.js");
const {
  EVIDENCE_TIERS,
  FAILURE_REASONS,
  createRegistry,
  defaultRegistry,
  drivers
} = registryApi;

const fusionDriver = drivers?.fusion || defaultRegistry.get("fusion");
const iviewDriver = drivers?.iview || defaultRegistry.get("iview");
const antdDriver = drivers?.antd || defaultRegistry.get("antd");
const elementDriver = drivers?.element || defaultRegistry.get("element");
const arcoDriver = drivers?.arco || defaultRegistry.get("arco");
const layuiDriver = drivers?.layui || defaultRegistry.get("layui");
const bossDriver = drivers?.boss || defaultRegistry.get("boss");
const udDriver = drivers?.ud || defaultRegistry.get("ud");
const ariaDriver = drivers?.aria || defaultRegistry.get("aria");
const genericDriver = drivers?.generic || defaultRegistry.get("generic");

for (const [name, drv] of Object.entries({
  fusion: fusionDriver,
  iview: iviewDriver,
  antd: antdDriver,
  element: elementDriver,
  arco: arcoDriver,
  layui: layuiDriver,
  boss: bossDriver,
  ud: udDriver,
  aria: ariaDriver,
  generic: genericDriver
})) {
  assert.ok(drv, `${name}Driver must be registered and exposed in defaultRegistry / drivers`);
}

// ---------------------------------------------------------------------------
// 1. Strict DI & zero-foreign-prefix architectural invariants
// ---------------------------------------------------------------------------

const ALL_PREFIX_TOKENS = [
  "ant-",
  "el-",
  "next-",
  "ivu-",
  "arco-",
  "layui-",
  "ud__",
  "ui-select",
  "ui-date-editor",
  "atsx-",
  "sd-Dropdown"
];

const ALLOWED_PREFIXES_BY_DRIVER_FILE = {
  "fusion.js": ["next-"],
  "iview.js": ["ivu-"],
  "antd.js": ["ant-"],
  "antd-date.js": ["ant-"],
  "element.js": ["el-"],
  "arco.js": ["arco-"],
  "layui.js": ["layui-"],
  "boss.js": ["ui-select", "ui-date-editor"],
  "ud.js": ["ud__"],
  "aria.js": [],
  "generic.js": []
};

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

test("strict DI: src/controls/legacy/* has ZERO direct imports from ../drivers/*", () => {
  const legacyDir = path.join(__dirname, "..", "src", "controls", "legacy");
  const files = fs.readdirSync(legacyDir).filter((f) => f.endsWith(".js"));
  assert.ok(files.length >= 2, "expected custom-controls.js and control-adapters.js");
  for (const file of files) {
    const source = fs.readFileSync(path.join(legacyDir, file), "utf8");
    const imports = Array.from(source.matchAll(/from\s+["']([^"']+)["']/g), (m) => m[1]);
    for (const spec of imports) {
      assert.equal(
        spec.includes("drivers/"),
        false,
        `src/controls/legacy/${file} must not import driver "${spec}" directly; inject via src/controls/index.js`
      );
      assert.equal(
        spec.includes("extension/"),
        false,
        `src/controls/legacy/${file} must not import from extension/: "${spec}"`
      );
    }
  }
});

test("architectural isolation: every driver file has zero foreign prefixes and only valid core/same-lib imports", () => {
  const driversDir = path.join(__dirname, "..", "src", "controls", "drivers");
  const files = fs.readdirSync(driversDir).filter((f) => f.endsWith(".js"));
  assert.deepEqual(
    files.sort(),
    Object.keys(ALLOWED_PREFIXES_BY_DRIVER_FILE).sort(),
    "driver directory file set should match expected isolated drivers"
  );

  for (const file of files) {
    const source = fs.readFileSync(path.join(driversDir, file), "utf8");
    const allowed = ALLOWED_PREFIXES_BY_DRIVER_FILE[file];
    for (const token of ALL_PREFIX_TOKENS) {
      if (allowed.includes(token)) continue;
      const pattern = new RegExp(`(?:^|[^A-Za-z0-9_-])${escapeRegExp(token)}`, "i");
      const hit = source.match(pattern);
      assert.equal(hit, null, `src/controls/drivers/${file} leaked foreign prefix "${token}" (matched: ${hit?.[0]})`);
    }

    const imports = Array.from(source.matchAll(/from\s+["']([^"']+)["']/g), (m) => m[1]);
    assert.ok(imports.length > 0, `expected ESM imports in src/controls/drivers/${file}`);
    for (const spec of imports) {
      const valid = spec.startsWith("../core/") || (file === "antd.js" && spec === "./antd-date.js");
      assert.ok(valid, `src/controls/drivers/${file} has forbidden import "${spec}"`);
    }
    assert.equal(/\brequire\s*\(/.test(source), false, `src/controls/drivers/${file} must not use require()`);
  }
});

test("architectural isolation: src/controls/core/* has zero library prefixes and zero driver/legacy/extension imports", () => {
  const coreDir = path.join(__dirname, "..", "src", "controls", "core");
  const files = fs.readdirSync(coreDir).filter((f) => f.endsWith(".js"));
  assert.ok(files.length >= 3);
  for (const file of files) {
    const source = fs.readFileSync(path.join(coreDir, file), "utf8");
    for (const token of ALL_PREFIX_TOKENS) {
      const pattern = new RegExp(`(?:^|[^A-Za-z0-9_-])${escapeRegExp(token)}`, "i");
      const hit = source.match(pattern);
      assert.equal(hit, null, `src/controls/core/${file} leaked library prefix "${token}" (matched: ${hit?.[0]})`);
    }
    const imports = Array.from(source.matchAll(/from\s+["']([^"']+)["']/g), (m) => m[1]);
    for (const spec of imports) {
      assert.ok(spec.startsWith("./"), `src/controls/core/${file} has forbidden import "${spec}"`);
    }
  }
});

test("registry registers all 10 drivers with expected tiers", () => {
  assert.deepEqual(
    defaultRegistry.list().map((d) => [d.id, d.tier]),
    [
      ["fusion", EVIDENCE_TIERS.OWNED],
      ["iview", EVIDENCE_TIERS.OWNED],
      ["antd", EVIDENCE_TIERS.OWNED],
      ["element", EVIDENCE_TIERS.OWNED],
      ["arco", EVIDENCE_TIERS.OWNED],
      ["layui", EVIDENCE_TIERS.OWNED],
      ["boss", EVIDENCE_TIERS.OWNED],
      ["ud", EVIDENCE_TIERS.OWNED],
      ["aria", EVIDENCE_TIERS.WIRED_ARIA],
      ["generic", EVIDENCE_TIERS.GENERIC]
    ]
  );
  assert.equal(Object.keys(drivers).length, 10);
});

// ---------------------------------------------------------------------------
// 2. Fixture catalogs for all 8 owned-structure libraries + ARIA + Generic
// ---------------------------------------------------------------------------

const BOSS_CAMPUS_URL = "https://xiaoyuan.zhipin.com/volunteer/index";

const OWNED_FIXTURES_8 = {
  fusion: [
    {
      name: "Fusion single select",
      library: "fusion",
      html: `<form><span class="next-select next-select-trigger next-select-single">
        <span class="next-input next-select-inner">
          <span class="next-select-values"><input role="combobox" readonly value=""></span>
        </span></span></form>`,
      selector: ".next-select input",
      expectedKind: "custom-select"
    },
    {
      name: "Fusion date picker",
      library: "fusion",
      html: `<form><div class="next-date-picker"><span class="next-input"><input readonly value="2025-06-01"></span></div></form>`,
      selector: ".next-date-picker input",
      expectedKind: "date"
    }
  ],
  iview: [
    {
      name: "iView single select",
      library: "iview",
      html: `<form><div class="ivu-select ivu-select-single">
        <div class="ivu-select-selection"><input type="hidden" value="1"><span class="ivu-select-selected-value">本科</span></div>
      </div></form>`,
      selector: ".ivu-select",
      expectedKind: "custom-select"
    },
    {
      name: "iView date picker",
      library: "iview",
      html: `<form><div class="ivu-date-picker"><input class="ivu-input" readonly value="2024-09-01"></div></form>`,
      selector: ".ivu-date-picker input",
      expectedKind: "date"
    }
  ],
  antd: [
    {
      name: "AntD v5 single select",
      library: "antd",
      html: `<form><div class="ant-select ant-select-single"><div class="ant-select-selector">
        <span class="ant-select-selection-search"><input role="combobox" readonly></span>
        <span class="ant-select-selection-item">硕士</span>
      </div></div></form>`,
      selector: ".ant-select input",
      expectedKind: "custom-select",
      env: { antdPrefix }
    },
    {
      name: "AntD v5 date picker",
      library: "antd",
      html: `<form><div class="ant-picker"><div class="ant-picker-input"><input readonly value="2025-06-01"></div></div></form>`,
      selector: ".ant-picker input",
      expectedKind: "date",
      env: { antdPrefix }
    }
  ],
  element: [
    {
      name: "Element Plus single select",
      library: "element",
      html: `<form><div class="el-select"><div class="el-select__wrapper">
        <input role="combobox" readonly value="">
      </div></div></form>`,
      selector: ".el-select input",
      expectedKind: "custom-select"
    },
    {
      name: "Element date editor",
      library: "element",
      html: `<form><div class="el-date-editor el-date-editor--date"><input class="el-input__inner" value="2025-06-01"></div></form>`,
      selector: ".el-date-editor input",
      expectedKind: "date"
    }
  ],
  arco: [
    {
      name: "Arco single select",
      library: "arco",
      html: `<form><div class="arco-select arco-select-single"><div class="arco-select-view">
        <span class="arco-select-view-value">本科</span><input readonly>
      </div></div></form>`,
      selector: ".arco-select input",
      expectedKind: "custom-select"
    },
    {
      name: "Arco date picker",
      library: "arco",
      html: `<form><div class="arco-picker"><div class="arco-picker-input"><input readonly value="2025-06-01"></div></div></form>`,
      selector: ".arco-picker input",
      expectedKind: "date"
    }
  ],
  layui: [
    {
      name: "Layui single select (readonly)",
      library: "layui",
      html: `<form class="layui-form"><div class="layui-unselect layui-form-select">
        <div class="layui-select-title"><input type="text" placeholder="请选择" readonly value="本科" class="layui-input layui-unselect"><i class="layui-edge"></i></div>
        <dl class="layui-anim"><dd lay-value="" class="layui-select-tips">请选择</dd><dd lay-value="1">本科</dd></dl>
      </div></form>`,
      selector: ".layui-form-select input",
      expectedKind: "custom-select",
      expectedDisabled: false,
      expectedMultiple: false,
      expectedRootSelector: ".layui-form-select"
    },
    {
      name: "Layui searchable select (lay-search)",
      library: "layui",
      html: `<form class="layui-form"><div class="layui-form-select">
        <div class="layui-select-title"><input type="text" placeholder="请选择" value="" class="layui-input"></div>
        <dl><dd lay-value="2">硕士</dd></dl>
      </div></form>`,
      selector: ".layui-form-select input",
      expectedKind: "custom-select",
      expectedDisabled: false,
      expectedMultiple: false,
      expectedRootSelector: ".layui-form-select"
    }
  ],
  boss: [
    {
      name: "BOSS ui-select single",
      library: "boss",
      html: `<form class="ui-form"><div class="form-item"><div class="ui-select ui-select-single">
        <div class="ui-select-selection" tabindex="0"><input type="hidden" value="1"><span class="ui-select-selected-value">本科</span></div>
      </div></div></form>`,
      selector: ".ui-select",
      expectedKind: "custom-select",
      expectedDisabled: false,
      expectedMultiple: false,
      expectedRootSelector: ".ui-select"
    },
    {
      name: "BOSS ui-select searchable",
      library: "boss",
      html: `<form class="ui-form"><div class="form-item"><div class="ui-select ui-select-single">
        <div class="ui-select-selection" tabindex="0"><input type="hidden" value="1"><input class="ui-select-input" value="示例大学"></div>
      </div></div></form>`,
      selector: ".ui-select input.ui-select-input",
      expectedKind: "custom-select",
      expectedDisabled: false,
      expectedMultiple: false,
      expectedRootSelector: ".ui-select"
    },
    {
      name: "BOSS campus cascader (.ui-cascader2)",
      library: "boss",
      url: BOSS_CAMPUS_URL,
      html: `<form class="ui-form"><div class="form-item"><div class="ui-cascader2">
        <input type="text" readonly value="广东省 / 深圳市">
      </div></div></form>`,
      selector: ".ui-cascader2 input",
      expectedKind: "cascader",
      expectedDisabled: false,
      expectedMultiple: false,
      expectedRootSelector: ".ui-cascader2"
    },
    {
      name: "BOSS campus date editor (.ui-date-editor-date)",
      library: "boss",
      url: BOSS_CAMPUS_URL,
      html: `<form class="ui-form"><div class="form-item"><div class="ui-date-editor ui-date-editor-date">
        <input type="text" readonly value="2025-06-01">
      </div></div></form>`,
      selector: ".ui-date-editor-date input",
      expectedKind: "date",
      expectedDisabled: false,
      expectedMultiple: false,
      expectedRootSelector: ".ui-date-editor-date"
    }
  ],
  ud: [
    {
      name: "Feishu UD single select",
      library: "ud",
      html: `<form><div class="ud__select"><div class="ud__select__selector"><div class="ud__select__selector__content">
        <div class="ud__select__selector__selectItem">硕士</div>
        <div class="ud__select__selector__search"><input class="ud__select__selector__search__input ud__native-input" role="combobox" readonly></div>
      </div></div></div></form>`,
      selector: ".ud__select input",
      expectedKind: "custom-select",
      expectedDisabled: false,
      expectedMultiple: false,
      expectedRootSelector: ".ud__select"
    },
    {
      name: "Feishu UD multi-select",
      library: "ud",
      html: `<form><div class="ud__select"><div class="ud__select__selector ud__select__selector-multiple">
        <span class="ud__tag"><span class="ud__tag__content">北京</span><span class="ud__tag__close"></span></span>
        <input class="ud__select__selector__search__input" role="combobox" type="search">
      </div></div></form>`,
      selector: ".ud__select input",
      expectedKind: "custom-select",
      expectedDisabled: false,
      expectedMultiple: true,
      expectedRootSelector: ".ud__select"
    }
  ]
};

function foreignFor(ownerId) {
  return Object.entries(OWNED_FIXTURES_8)
    .filter(([id]) => id !== ownerId)
    .flatMap(([, list]) => list);
}

// ---------------------------------------------------------------------------
// 3. Driver Contract Suites for all 5 new drivers
// ---------------------------------------------------------------------------

runDriverContract(test, layuiDriver, {
  positive: OWNED_FIXTURES_8.layui,
  foreign: [
    ...foreignFor("layui"),
    {
      name: "Layui option inside popup dl",
      html: '<form><div class="layui-form-select"><dl><dd lay-value="1">本科</dd></dl></div></form>',
      selector: "dd"
    }
  ],
  disabled: [
    {
      name: "Layui disabled root (.layui-select-disabled)",
      html: '<form><div class="layui-form-select layui-select-disabled"><div class="layui-select-title"><input readonly class="layui-input layui-disabled"></div></div></form>',
      selector: ".layui-form-select input"
    }
  ],
  operate: {
    disabledFixture: {
      name: "Layui disabled root",
      html: '<form><div class="layui-form-select layui-select-disabled"><div class="layui-select-title"><input readonly class="layui-input layui-disabled"></div></div></form>',
      selector: ".layui-form-select input"
    },
    readonlyFixture: OWNED_FIXTURES_8.layui[0]
  }
});

runDriverContract(test, bossDriver, {
  positive: OWNED_FIXTURES_8.boss,
  foreign: [
    ...foreignFor("boss"),
    {
      name: "Non-campus ui-date-editor-date is not claimed by BOSS",
      url: "https://jobs.example.test/apply",
      html: '<form class="ui-form"><div class="form-item"><div class="ui-date-editor ui-date-editor-date"><input readonly></div></div></form>',
      selector: ".ui-date-editor-date input"
    },
    {
      name: "BOSS popup option inside .ui-select-dropdown",
      html: '<form><div class="ui-select-dropdown"><ul class="ui-dropdown-list"><li class="ui-select-item">本科</li></ul></div></form>',
      selector: ".ui-select-item"
    }
  ],
  disabled: [
    {
      name: "BOSS disabled select (.ui-select-disabled)",
      html: '<form class="ui-form"><div class="form-item"><div class="ui-select ui-select-single ui-select-disabled"><div class="ui-select-selection"><span class="ui-select-placeholder">请选择</span></div></div></div></form>',
      selector: ".ui-select"
    },
    {
      name: "BOSS locked campus form item (.form-item.lock)",
      url: BOSS_CAMPUS_URL,
      html: '<form class="ui-form"><div class="form-item lock"><div class="ui-date-editor ui-date-editor-date"><input readonly></div></div></form>',
      selector: ".ui-date-editor-date input"
    }
  ],
  operate: {
    disabledFixture: {
      name: "BOSS disabled select",
      html: '<form class="ui-form"><div class="form-item"><div class="ui-select ui-select-single ui-select-disabled"><div class="ui-select-selection"><span class="ui-select-placeholder">请选择</span></div></div></div></form>',
      selector: ".ui-select"
    },
    readonlyFixture: OWNED_FIXTURES_8.boss[0]
  }
});

runDriverContract(test, udDriver, {
  positive: OWNED_FIXTURES_8.ud,
  foreign: [
    ...foreignFor("ud"),
    {
      name: "Feishu UD popup option inside .ud__select__dropdown",
      html: '<form><div class="ud__select__dropdown"><div class="ud__select__list__item"><span class="ud__textOverflow">硕士</span></div></div></form>',
      selector: ".ud__select__list__item"
    }
  ],
  disabled: [
    {
      name: "Feishu UD disabled root (.ud__select-disabled)",
      html: '<form><div class="ud__select ud__select-disabled"><div class="ud__select__selector"><input readonly></div></div></form>',
      selector: ".ud__select input"
    },
    {
      name: "Feishu UD disabled selector child (.ud__select__selector-disabled)",
      html: '<form><div class="ud__select"><div class="ud__select__selector ud__select__selector-disabled"><input readonly></div></div></form>',
      selector: ".ud__select input"
    }
  ],
  operate: {
    disabledFixture: {
      name: "Feishu UD disabled root",
      html: '<form><div class="ud__select ud__select-disabled"><div class="ud__select__selector"><input readonly></div></div></form>',
      selector: ".ud__select input"
    },
    readonlyFixture: OWNED_FIXTURES_8.ud[0]
  }
});

const ARIA_POSITIVE_FIXTURES = [
  {
    name: "Wired ARIA combobox button with aria-controls",
    html: '<form><button type="button" role="combobox" aria-controls="edu-list" aria-expanded="false">本科</button></form>',
    selector: 'button[role="combobox"]',
    expectedKind: "custom-select",
    expectedDisabled: false,
    expectedMultiple: false
  },
  {
    name: "Wired ARIA combobox input with aria-owns and aria-autocomplete",
    html: '<form><input role="combobox" aria-owns="school-list" aria-autocomplete="list" readonly value="示例大学"></form>',
    selector: 'input[role="combobox"]',
    expectedKind: "custom-select",
    expectedDisabled: false,
    expectedMultiple: false
  },
  {
    name: "Wired ARIA tree cascader (aria-haspopup=tree)",
    html: '<form><input role="combobox" readonly aria-haspopup="tree" aria-controls="region-tree" value="北京 / 海淀"></form>',
    selector: 'input[role="combobox"]',
    expectedKind: "cascader",
    expectedDisabled: false,
    expectedMultiple: false
  },
  {
    name: "Wired ARIA listbox trigger button (aria-haspopup=listbox)",
    html: '<form><button type="button" aria-haspopup="listbox" aria-expanded="false">请选择</button></form>',
    selector: 'button[aria-haspopup="listbox"]',
    expectedKind: "custom-select",
    expectedDisabled: false,
    expectedMultiple: false
  }
];

runDriverContract(test, ariaDriver, {
  positive: ARIA_POSITIVE_FIXTURES,
  foreign: [
    {
      name: "Bare unwired role=combobox (no aria-controls/owns/expanded/haspopup)",
      html: '<form><div role="combobox"><input readonly></div></form>',
      selector: "input"
    },
    {
      name: "Bare unwired Feishu UD combobox",
      html: '<form><div class="ud__select"><div class="ud__select__selector"><input role="combobox" readonly></div></div></form>',
      selector: "input"
    },
    {
      name: "Plain native text input",
      html: '<form><input type="text" name="name"></form>',
      selector: "input"
    },
    {
      name: "Native select with role=combobox",
      html: '<form><select role="combobox" aria-controls="x"><option>本科</option></select></form>',
      selector: "select"
    },
    {
      name: "Link with aria-controls",
      html: '<form><a href="#section" role="combobox" aria-controls="menu">导航</a></form>',
      selector: "a"
    },
    {
      name: "Plain accordion button with aria-controls only",
      html: '<form><button type="button" aria-controls="panel" aria-expanded="false">展开</button></form>',
      selector: "button"
    },
    {
      name: "Option node inside listbox popup",
      html: '<form><div role="listbox"><div role="option">本科</div></div></form>',
      selector: '[role="option"]'
    }
  ],
  disabled: [
    {
      name: "Disabled wired ARIA combobox",
      html: '<form><button type="button" role="combobox" aria-controls="choices" aria-disabled="true">请选择</button></form>',
      selector: "button"
    }
  ],
  operate: {
    disabledFixture: {
      name: "Disabled wired ARIA combobox",
      html: '<form><button type="button" role="combobox" aria-controls="choices" aria-disabled="true">请选择</button></form>',
      selector: "button"
    },
    readonlyFixture: ARIA_POSITIVE_FIXTURES[0]
  }
});

const GENERIC_POSITIVE_FIXTURES = [
  {
    name: "Generic custom-select with readonly input",
    html: '<form><div class="phoenix-select"><input type="text" readonly value="本科"></div></form>',
    selector: ".phoenix-select input",
    expectedKind: "custom-select",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: ".phoenix-select"
  },
  {
    name: "Generic bare unwired combobox",
    html: '<form><div role="combobox"><input type="text" readonly value="硕士"></div></form>',
    selector: "input",
    expectedKind: "custom-select",
    expectedDisabled: false,
    expectedMultiple: false
  },
  {
    name: "Generic cascader container",
    html: '<form><div class="custom-cascader"><input type="text" readonly value="广东 / 深圳"></div></form>',
    selector: ".custom-cascader input",
    expectedKind: "cascader",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: ".custom-cascader"
  },
  {
    name: "Generic date-picker container",
    html: '<form><div class="custom-date-picker"><input type="text" readonly value="2025-06-01"></div></form>',
    selector: ".custom-date-picker input",
    expectedKind: "date",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: ".custom-date-picker"
  },
  {
    name: "Custom <hc-super-selector> element",
    html: '<form><hc-super-selector><div class="component-container"><div class="component-input-inner">本科</div></div></hc-super-selector></form>',
    selector: "hc-super-selector",
    expectedKind: "custom-select",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: "hc-super-selector"
  }
];

runDriverContract(test, genericDriver, {
  positive: GENERIC_POSITIVE_FIXTURES,
  foreign: [
    {
      name: "Plain native text input",
      html: '<form><div class="field"><label>姓名</label><input type="text" name="name"></div></form>',
      selector: "input"
    },
    {
      name: "Plain editable input inside incidental select-wrapper",
      html: '<form><div class="select-wrapper"><input type="text" name="school"></div></form>',
      selector: "input"
    },
    {
      name: "Tailwind user-select-none wrapper with text input",
      html: '<form><div class="user-select-none"><input type="text" name="city"></div></form>',
      selector: "input"
    },
    {
      name: "Plain native textarea",
      html: '<form><textarea name="bio"></textarea></form>',
      selector: "textarea"
    },
    {
      name: "Plain native select",
      html: '<form><select name="edu"><option>本科</option></select></form>',
      selector: "select"
    },
    {
      name: "Native date input",
      html: '<form><input type="date" name="grad"></form>',
      selector: "input"
    },
    {
      name: "Checkbox input",
      html: '<form><input type="checkbox" name="present"></form>',
      selector: "input"
    },
    {
      name: "Radio input",
      html: '<form><input type="radio" name="gender"></form>',
      selector: "input"
    },
    {
      name: "Anchor link",
      html: '<form><a href="/home" class="custom-select">首页</a></form>',
      selector: "a"
    }
  ],
  disabled: [
    {
      name: "Disabled generic select (.is-disabled)",
      html: '<form><div class="phoenix-select is-disabled"><input type="text" readonly></div></form>',
      selector: ".phoenix-select input"
    },
    {
      name: "Disabled <hc-super-selector> inside read-only host",
      html: '<form><hc-form-component class="read-only"><hc-super-selector><div class="component-container"><div class="component-input-inner">本科</div></div></hc-super-selector></hc-form-component></form>',
      selector: "hc-super-selector"
    }
  ],
  operate: {
    disabledFixture: {
      name: "Disabled generic select",
      html: '<form><div class="phoenix-select is-disabled"><input type="text" readonly></div></form>',
      selector: ".phoenix-select input"
    },
    readonlyFixture: GENERIC_POSITIVE_FIXTURES[0]
  }
});

// ---------------------------------------------------------------------------
// 4. Tier Precedence (owned-structure > wired-aria > generic) & Fail-Closed Ambiguity
// ---------------------------------------------------------------------------

test("tier precedence: owned-structure beats wired-aria beats generic in defaultRegistry", (t) => {
  const dom = new JSDOM(
    `<form>
      <div id="owned-wired" class="ud__select"><div class="ud__select__selector">
        <input id="ud-in" role="combobox" aria-controls="ud-list" aria-expanded="false" readonly value="硕士">
      </div></div>
      <div id="aria-box" class="custom-select">
        <input id="aria-in" role="combobox" aria-controls="aria-list" aria-expanded="false" readonly value="本科">
      </div>
      <div id="generic-box" class="phoenix-select">
        <input id="gen-in" type="text" readonly value="大专">
      </div>
      <input id="plain-in" type="text" value="张三">
    </form>`,
    { url: "https://jobs.example.test/apply", runScripts: "outside-only", pretendToBeVisual: true }
  );
  t.after(() => dom.window.close());
  const doc = dom.window.document;

  const ownedRes = defaultRegistry.detect(doc.getElementById("ud-in"), { antdPrefix });
  assert.equal(ownedRes.status, "matched");
  assert.equal(ownedRes.driver.id, "ud", "owned-structure (ud) must strictly beat wired-aria and generic");

  const ariaRes = defaultRegistry.detect(doc.getElementById("aria-in"), { antdPrefix });
  assert.equal(ariaRes.status, "matched");
  assert.equal(ariaRes.driver.id, "aria", "wired-aria must strictly beat generic");

  const genRes = defaultRegistry.detect(doc.getElementById("gen-in"), { antdPrefix });
  assert.equal(genRes.status, "matched");
  assert.equal(genRes.driver.id, "generic", "generic matches when higher tiers yield 0 matches");

  const plainRes = defaultRegistry.detect(doc.getElementById("plain-in"), { antdPrefix });
  assert.equal(plainRes.status, "unmatched", "generic must never steal a plain native text input");
});

test("fail-closed ambiguity: two same-tier owned-structure drivers claiming the same node return ambiguous_control", (t) => {
  const dom = new JSDOM(
    `<form>
      <div id="clash" class="layui-form-select ud__select">
        <div class="layui-select-title"><input type="text" readonly value="本科"></div>
      </div>
    </form>`,
    { url: "https://jobs.example.test/apply", runScripts: "outside-only", pretendToBeVisual: true }
  );
  t.after(() => dom.window.close());
  const input = dom.window.document.querySelector("#clash input");

  const forward = defaultRegistry.detect(input, { antdPrefix });
  assert.equal(forward.status, "ambiguous");
  assert.equal(forward.reason, FAILURE_REASONS.AMBIGUOUS_CONTROL);
  assert.deepEqual(
    forward.candidates.map((c) => c.driverId),
    ["layui", "ud"]
  );

  const reversedReg = createRegistry([...defaultRegistry.list()].reverse());
  const reversed = reversedReg.detect(input, { antdPrefix });
  assert.equal(reversed.status, "ambiguous");
  assert.equal(reversed.reason, FAILURE_REASONS.AMBIGUOUS_CONTROL);
  assert.deepEqual(
    reversed.candidates.map((c) => c.driverId),
    ["layui", "ud"]
  );
});

// ---------------------------------------------------------------------------
// 5. Full 8×8 Owned-Structure Real-Driver N×N Cross-Library Isolation Matrix
// ---------------------------------------------------------------------------

const owned8Registry = createRegistry([
  fusionDriver,
  iviewDriver,
  antdDriver,
  elementDriver,
  arcoDriver,
  layuiDriver,
  bossDriver,
  udDriver
]);

runNxNDetectMatrix(test, owned8Registry, OWNED_FIXTURES_8, {
  name: "real-8-library-owned-structure",
  env: { antdPrefix }
});

// ---------------------------------------------------------------------------
// 6. DI safety: initCustomControls and initControlAdapters work safely without { drivers }
// ---------------------------------------------------------------------------

test("DI safety: initCustomControls and initControlAdapters work safely without injected remaining drivers", async (t) => {
  const { initCustomControls } = await import("../src/controls/legacy/custom-controls.js");
  const { initControlAdapters } = await import("../src/controls/legacy/control-adapters.js");
  const dom = new JSDOM(
    `<form class="ui-form">
      <div class="layui-form-select"><div class="layui-select-title"><input id="lay" readonly value="本科"></div></div>
      <div class="form-item"><div class="ui-select ui-select-single"><div class="ui-select-selection"><span class="ui-select-selected-value">硕士</span></div></div></div>
      <div class="ud__select"><div class="ud__select__selector"><input id="ud" readonly value=""></div></div>
      <button id="aria-btn" type="button" role="combobox" aria-controls="list" aria-expanded="false">本科</button>
      <div class="phoenix-select"><input id="gen" readonly value="大专"></div>
      <label><input id="rad" type="radio" name="g" value="1">男</label>
    </form>`,
    { runScripts: "outside-only", url: BOSS_CAMPUS_URL }
  );
  t.after(() => dom.window.close());
  const doc = dom.window.document;
  const scope = { ResumeProIsBossCampus: () => true };

  assert.doesNotThrow(() => initCustomControls(scope));
  assert.doesNotThrow(() => initControlAdapters(scope));

  for (const el of [
    doc.getElementById("lay"),
    doc.querySelector(".ui-select"),
    doc.getElementById("ud"),
    doc.getElementById("aria-btn"),
    doc.getElementById("gen")
  ]) {
    const target = { kind: "element", element: el, root: el.parentElement, controlKind: "custom-select" };
    assert.equal(scope.ResumeProCustomControls.describe(target).library, "generic");
    assert.doesNotThrow(() => scope.ResumeProCustomControls.readSelection(target));
    assert.doesNotThrow(() => scope.ResumeProCustomControls.snapshot(target));
  }

  const helpers = require("../extension/ai-helpers.js");
  const api = scope.ResumeProControls.create({ helpers, timeoutMs: 80, settleMs: 20, isVisible: () => true });
  const rad = doc.getElementById("rad");
  const radRes = await api.operate({ kind: "radio", elements: [rad], root: doc.body }, "1");
  assert.equal(radRes.ok, true, JSON.stringify(radRes));
  assert.equal(rad.checked, true);
});

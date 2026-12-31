// Comprehensive contract, N×N cross-library isolation, and real-bug regression tests
// for the physically isolated Fusion (@alifd/next) and iView (view-design) drivers.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const scanner = require("../extension/field-scan.js");
const { loadControlStack } = require("./helpers/load-extension.js");
const {
  runDriverContract,
  runNxNDetectMatrix
} = require("./helpers/driver-contract.js");

const { registry: registryApi } = require("../extension/controls-bundle.js");
const {
  EVIDENCE_TIERS,
  createRegistry,
  defaultRegistry,
  drivers,
  isDisabledControl
} = registryApi;

const fusionDriver = drivers?.fusion || defaultRegistry.get("fusion");
const iviewDriver = drivers?.iview || defaultRegistry.get("iview");

assert.ok(fusionDriver, "fusionDriver must be registered in defaultRegistry");
assert.ok(iviewDriver, "iviewDriver must be registered in defaultRegistry");

// ---------------------------------------------------------------------------
// 1. Physical isolation & zero-foreign-prefix invariants
// ---------------------------------------------------------------------------

test("architectural isolation: core/calendar.js has zero library prefixes and zero driver/legacy imports", () => {
  const calendarPath = path.join(__dirname, "..", "src", "controls", "core", "calendar.js");
  const source = fs.readFileSync(calendarPath, "utf8");
  const anyLibraryPrefix = /\b(?:ant|el|next|ivu|arco|layui|atsx)-|\bud__|\bui-(?:select|date-editor|picker|cascader)|\bsd-Dropdown\b/i;
  const prefixHit = source.match(anyLibraryPrefix);
  assert.equal(prefixHit, null, `core/calendar.js leaked library prefix: ${prefixHit?.[0]}`);
  assert.equal(/from\s+["'][^"']*(?:drivers|legacy)/.test(source), false, "core/calendar.js must not import drivers/ or legacy/");
});

test("architectural isolation: drivers/fusion.js has zero foreign prefixes and zero cross-driver imports", () => {
  const fusionPath = path.join(__dirname, "..", "src", "controls", "drivers", "fusion.js");
  const source = fs.readFileSync(fusionPath, "utf8");
  const foreignPrefixes = /\b(?:ivu|ant|el|arco|layui|atsx)-|\bud__|\bui-(?:select|date-editor|picker|cascader)|\bsd-Dropdown\b/i;
  const prefixHit = source.match(foreignPrefixes);
  assert.equal(prefixHit, null, `drivers/fusion.js leaked foreign prefix: ${prefixHit?.[0]}`);
  assert.equal(/from\s+["'][^"']*(?:iview|legacy)/.test(source), false, "drivers/fusion.js must not import iview.js or legacy/");
});

test("architectural isolation: drivers/iview.js has zero foreign prefixes and zero cross-driver imports", () => {
  const iviewPath = path.join(__dirname, "..", "src", "controls", "drivers", "iview.js");
  const source = fs.readFileSync(iviewPath, "utf8");
  const foreignPrefixes = /\b(?:next|ant|el|arco|layui|atsx)-|\bud__|\bui-(?:select|date-editor|picker|cascader)|\bsd-Dropdown\b/i;
  const prefixHit = source.match(foreignPrefixes);
  assert.equal(prefixHit, null, `drivers/iview.js leaked foreign prefix: ${prefixHit?.[0]}`);
  assert.equal(/from\s+["'][^"']*(?:fusion|legacy)/.test(source), false, "drivers/iview.js must not import fusion.js or legacy/");
});

// ---------------------------------------------------------------------------
// 2. Shared fixture catalog
// ---------------------------------------------------------------------------

const FUSION_FIXTURES = [
  {
    name: "Fusion single select",
    html: `<form><span class="next-select next-select-trigger next-select-single next-no-search">
      <span class="next-input next-select-inner"><span class="next-select-values">
        <span class="next-select-placeholder">请选择</span>
        <span class="next-select-trigger-search"><input role="combobox" readonly value=""></span>
      </span></span></span></form>`,
    selector: ".next-select input",
    expectedKind: "custom-select",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: ".next-select"
  },
  {
    name: "Fusion multiple select",
    html: `<form><span class="next-select next-select-multiple">
      <span class="next-input next-select-inner"><span class="next-select-values">
        <span class="next-tag"><span class="next-tag-body">英语</span></span>
        <span class="next-select-trigger-search"><input role="combobox" value=""></span>
      </span></span></span></form>`,
    selector: ".next-select input",
    expectedKind: "custom-select",
    expectedDisabled: false,
    expectedMultiple: true,
    expectedRootSelector: ".next-select"
  },
  {
    name: "Fusion tag select",
    html: `<form><span class="next-select next-select-tag">
      <span class="next-input next-select-inner"><span class="next-select-values">
        <span class="next-select-trigger-search"><input role="combobox" value=""></span>
      </span></span></span></form>`,
    selector: ".next-select",
    expectedKind: "custom-select",
    expectedDisabled: false,
    expectedMultiple: true,
    expectedRootSelector: ".next-select"
  },
  {
    name: "Fusion auto-complete",
    html: `<form><span class="next-select next-select-auto-complete">
      <span class="next-input next-select-inner"><input role="combobox" value="北京大学"></span>
    </span></form>`,
    selector: ".next-select input",
    expectedKind: "custom-select",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: ".next-select"
  },
  {
    name: "Fusion cascader select",
    html: `<form><span class="next-select next-cascader-select">
      <span class="next-input next-select-inner"><input role="combobox" readonly value=""></span>
    </span></form>`,
    selector: ".next-cascader-select input",
    expectedKind: "cascader",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: ".next-cascader-select"
  },
  {
    name: "Fusion DatePicker",
    html: `<form><div class="next-date-picker"><span class="next-input"><input placeholder="请选择日期" readonly value="2000-01-01"></span></div></form>`,
    selector: ".next-date-picker input",
    expectedKind: "date",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: ".next-date-picker"
  },
  {
    name: "Fusion MonthPicker",
    html: `<form><div class="next-month-picker"><span class="next-input"><input placeholder="请选择月份" readonly value=""></span></div></form>`,
    selector: ".next-month-picker input",
    expectedKind: "date",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: ".next-month-picker"
  },
  {
    name: "Fusion YearPicker",
    html: `<form><div class="next-year-picker"><span class="next-input"><input placeholder="请选择年份" readonly value=""></span></div></form>`,
    selector: ".next-year-picker input",
    expectedKind: "date",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: ".next-year-picker"
  },
  {
    name: "Fusion RangePicker (outer root owns trigger)",
    html: `<form><div class="next-range-picker"><div class="next-range-picker-trigger">
      <span class="next-input"><input placeholder="开始日期" readonly></span>
      <span class="next-input"><input placeholder="结束日期" readonly></span>
    </div></div></form>`,
    selector: ".next-range-picker input",
    expectedKind: "date",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: ".next-range-picker"
  }
];

const IVIEW_FIXTURES = [
  {
    name: "iView filterable single select",
    html: `<form><div class="ivu-select ivu-select-single">
      <div tabindex="-1" class="ivu-select-selection"><input type="hidden" value="master"><div>
        <input type="text" class="ivu-select-input" placeholder="请选择学历" value="硕士">
      </div></div></div></form>`,
    selector: ".ivu-select input.ivu-select-input",
    expectedKind: "custom-select",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: ".ivu-select"
  },
  {
    name: "iView non-filterable single select (no visible input, no role=combobox)",
    html: `<form><div class="ivu-select ivu-select-single">
      <div tabindex="0" class="ivu-select-selection"><input type="hidden" value="sh"><div>
        <span class="ivu-select-selected-value">上海</span>
      </div></div></div></form>`,
    selector: ".ivu-select",
    expectedKind: "custom-select",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: ".ivu-select"
  },
  {
    name: "iView multiple select",
    html: `<form><div class="ivu-select ivu-select-multiple">
      <div tabindex="0" class="ivu-select-selection"><input type="hidden" value=""><div>
        <div class="ivu-tag"><span class="ivu-tag-text">英语</span></div>
      </div></div></div></form>`,
    selector: ".ivu-select",
    expectedKind: "custom-select",
    expectedDisabled: false,
    expectedMultiple: true,
    expectedRootSelector: ".ivu-select"
  },
  {
    name: "iView cascader",
    html: `<form><div class="ivu-cascader"><div class="ivu-cascader-rel">
      <div class="ivu-input-wrapper"><input class="ivu-input" readonly value="浙江省 / 杭州市"></div>
    </div></div></form>`,
    selector: ".ivu-cascader input",
    expectedKind: "cascader",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: ".ivu-cascader"
  },
  {
    name: "iView DatePicker (including ivu-date-picker-next-btn-arrow sibling inside rel)",
    html: `<form><div class="ivu-date-picker">
      <div class="ivu-date-picker-rel"><div class="ivu-date-picker-editor ivu-input-wrapper">
        <span class="ivu-date-picker-next-btn-arrow"></span>
        <input class="ivu-input" type="text" readonly value="2024-06-01">
      </div></div></div></form>`,
    selector: ".ivu-date-picker input",
    expectedKind: "date",
    expectedDisabled: false,
    expectedMultiple: false,
    expectedRootSelector: ".ivu-date-picker"
  }
];

const FOREIGN_OTHER_FIXTURES = {
  antd: [
    {
      name: "AntD Select",
      library: "antd",
      html: `<form><div class="ant-select ant-select-single"><div class="ant-select-selector"><input role="combobox" readonly></div></div></form>`,
      selector: ".ant-select input",
      expectedKind: "custom-select"
    },
    {
      name: "AntD DatePicker",
      library: "antd",
      html: `<form><div class="ant-picker"><div class="ant-picker-input"><input readonly placeholder="请选择日期"></div></div></form>`,
      selector: ".ant-picker input",
      expectedKind: "date"
    }
  ],
  element: [
    {
      name: "Element Select",
      library: "element",
      html: `<form><div class="el-select"><div class="el-select__wrapper"><input readonly></div></div></form>`,
      selector: ".el-select input",
      expectedKind: "custom-select"
    },
    {
      name: "Element DateEditor",
      library: "element",
      html: `<form><div class="el-date-editor el-date-editor--date"><input class="el-input__inner" readonly></div></form>`,
      selector: ".el-date-editor input",
      expectedKind: "date"
    }
  ],
  arco: [
    {
      name: "Arco Select",
      library: "arco",
      html: `<form><div class="arco-select arco-select-single" role="combobox"><div class="arco-select-view"><input readonly></div></div></form>`,
      selector: ".arco-select input",
      expectedKind: "custom-select"
    }
  ],
  boss: [
    {
      name: "BOSS ui-select",
      library: "boss",
      html: `<form><div class="ui-select"><div class="ui-select-selection"><span class="ui-select-placeholder">请选择</span></div></div></form>`,
      selector: ".ui-select",
      expectedKind: "custom-select"
    }
  ]
};

// ---------------------------------------------------------------------------
// 3. Standardized ControlDriver contracts
// ---------------------------------------------------------------------------

runDriverContract(test, fusionDriver, {
  positive: FUSION_FIXTURES,
  foreign: [
    ...IVIEW_FIXTURES.map((f) => ({ ...f, library: "iview" })),
    ...FOREIGN_OTHER_FIXTURES.antd,
    ...FOREIGN_OTHER_FIXTURES.element,
    ...FOREIGN_OTHER_FIXTURES.arco,
    ...FOREIGN_OTHER_FIXTURES.boss
  ],
  disabled: [
    {
      name: "Fusion disabled select",
      html: `<form><span class="next-select next-select-single next-disabled"><span class="next-input"><input role="combobox" readonly></span></span></form>`,
      selector: ".next-select input"
    },
    {
      name: "Fusion disabled DatePicker",
      html: `<form><div class="next-date-picker next-disabled"><span class="next-input"><input readonly></span></div></form>`,
      selector: ".next-date-picker input"
    }
  ],
  operate: {
    fixture: FUSION_FIXTURES[0],
    value: "硕士",
    disabledFixture: {
      name: "Fusion disabled select",
      html: `<form><span class="next-select next-select-single next-disabled"><span class="next-input"><input role="combobox" readonly></span></span></form>`,
      selector: ".next-select input"
    },
    readonlyFixture: FUSION_FIXTURES[0],
    env: {
      operate(detection, value) {
        const box = detection.root.querySelector(".next-select-values");
        box.innerHTML = `<em>${value}</em>`;
        return { ok: true, reason: "", value };
      }
    },
    verify({ detection }, result) {
      assert.equal(result.value, "硕士");
      assert.deepEqual(fusionDriver.read(detection), ["硕士"]);
    }
  }
});

runDriverContract(test, iviewDriver, {
  positive: IVIEW_FIXTURES,
  foreign: [
    ...FUSION_FIXTURES.map((f) => ({ ...f, library: "fusion" })),
    ...FOREIGN_OTHER_FIXTURES.antd,
    ...FOREIGN_OTHER_FIXTURES.element,
    ...FOREIGN_OTHER_FIXTURES.arco,
    ...FOREIGN_OTHER_FIXTURES.boss
  ],
  disabled: [
    {
      name: "iView disabled non-filterable select",
      html: `<form><div class="ivu-select ivu-select-single ivu-select-disabled"><div class="ivu-select-selection"><span class="ivu-select-placeholder">请选择</span></div></div></form>`,
      selector: ".ivu-select"
    },
    {
      name: "iView disabled DatePicker",
      html: `<form><div class="ivu-date-picker ivu-date-picker-disabled"><div class="ivu-date-picker-rel"><input class="ivu-input ivu-input-disabled" disabled></div></div></form>`,
      selector: ".ivu-date-picker"
    },
    {
      name: "iView disabled cascader",
      html: `<form><div class="ivu-cascader ivu-cascader-disabled"><input class="ivu-input" readonly></div></form>`,
      selector: ".ivu-cascader"
    }
  ],
  operate: {
    fixture: IVIEW_FIXTURES[1],
    value: "北京",
    disabledFixture: {
      name: "iView disabled non-filterable select",
      html: `<form><div class="ivu-select ivu-select-single ivu-select-disabled"><div class="ivu-select-selection"><span class="ivu-select-placeholder">请选择</span></div></div></form>`,
      selector: ".ivu-select"
    },
    readonlyFixture: IVIEW_FIXTURES[1],
    env: {
      operate(detection, value) {
        const val = detection.root.querySelector(".ivu-select-selected-value");
        val.textContent = value;
        return { ok: true, reason: "", value };
      }
    },
    verify({ detection }, result) {
      assert.equal(result.value, "北京");
      assert.deepEqual(iviewDriver.read(detection), ["北京"]);
    }
  }
});

// ---------------------------------------------------------------------------
// 4. Automatic N×N cross-library isolation matrix + order invariance
// ---------------------------------------------------------------------------

function makeMockOwnedDriver(id, rules) {
  return {
    id,
    kinds: ["custom-select", "date"],
    tier: EVIDENCE_TIERS.OWNED,
    detect(node) {
      if (!node || typeof node.closest !== "function") return null;
      for (const { selector, kind } of rules) {
        const root = node.closest(selector);
        if (root) {
          return {
            root,
            kind,
            evidence: `mock:${selector}`,
            disabled: isDisabledControl(root) || isDisabledControl(node),
            multiple: false
          };
        }
      }
      return null;
    }
  };
}

const nxnRegistry = createRegistry([
  fusionDriver,
  iviewDriver,
  makeMockOwnedDriver("antd", [
    { selector: ".ant-picker", kind: "date" },
    { selector: ".ant-select", kind: "custom-select" }
  ]),
  makeMockOwnedDriver("element", [
    { selector: ".el-date-editor", kind: "date" },
    { selector: ".el-select", kind: "custom-select" }
  ]),
  makeMockOwnedDriver("arco", [
    { selector: ".arco-select", kind: "custom-select" }
  ])
]);

runNxNDetectMatrix(
  test,
  nxnRegistry,
  {
    fusion: FUSION_FIXTURES,
    iview: IVIEW_FIXTURES,
    antd: FOREIGN_OTHER_FIXTURES.antd,
    element: FOREIGN_OTHER_FIXTURES.element,
    arco: FOREIGN_OTHER_FIXTURES.arco
  },
  { name: "fusion-iview-5x5" }
);

// ---------------------------------------------------------------------------
// 5. Bug #1 regression: Fusion Overlay v1 enter animation & click-outside dismissal
// ---------------------------------------------------------------------------

test("Bug #1: Fusion footerless DatePicker dismisses Overlay v1 during 300ms enter window via inert doc.body click without clicking buttons", async (t) => {
  const dom = new JSDOM(`<form>
    <div class="next-form-item"><div class="next-form-item-label"><label>毕业年月</label></div>
      <div class="next-form-item-control"><div class="next-month-picker"><span class="next-input"><input id="grad" placeholder="请选择月份" readonly value=""></span></div></div></div>
    <button type="button" id="danger-btn">提交</button>
  </form>`, { runScripts: "outside-only", url: "https://jobs.example.test/apply" });
  t.after(() => dom.window.close());
  const w = dom.window;
  const doc = w.document;
  loadControlStack(w);
  const visible = (el) => !el.closest("[hidden]");
  const api = w.ResumeProControls.create({ timeoutMs: 800, settleMs: 30, isVisible: visible });
  const gradInput = doc.getElementById("grad");
  const dangerBtn = doc.getElementById("danger-btn");
  let dangerClicks = 0;
  let bodyClicks = 0;
  let escDuringEnter = 0;
  let overlay = null;
  let entered = false;

  dangerBtn.addEventListener("click", () => { dangerClicks += 1; });

  const closeOverlay = () => {
    if (!overlay) return;
    overlay.classList.remove("opened");
    overlay.firstElementChild.classList.add("fadeOutDown");
  };

  gradInput.addEventListener("click", () => {
    if (overlay && overlay.classList.contains("opened")) return;
    entered = false;
    overlay = doc.createElement("div");
    overlay.className = "next-overlay-wrapper opened";
    overlay.innerHTML = `<div class="next-overlay-inner expandInDown next-month-picker-body">
      <div class="next-month-picker-panel-input"><span class="next-input"><input placeholder="YYYY-MM" value=""></span></div>
    </div>`;
    const pInput = overlay.querySelector("input");
    pInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && /^\d{4}-\d{2}$/.test(pInput.value)) {
        gradInput.value = pInput.value;
      }
    });
    doc.body.append(overlay);
    // Simulate Fusion Overlay v1's 300ms enter CSS animation before onEntered() registers manager.isCurrentOverlay.
    const timer = setTimeout(() => { entered = true; }, 350);
    t.after(() => clearTimeout(timer));
  });

  // Real @alifd/next Overlay v1: Escape only closes once entered; document 'click' closes immediately if outside wrapper & trigger.
  doc.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && overlay?.classList.contains("opened")) {
      if (!entered) { escDuringEnter += 1; return; }
      closeOverlay();
    }
  });
  doc.addEventListener("click", (e) => {
    if (!overlay?.classList.contains("opened")) return;
    if (overlay.contains(e.target) || gradInput.closest(".next-month-picker").contains(e.target)) return;
    if (e.target === doc.body) bodyClicks += 1;
    closeOverlay();
  });

  const scanned = scanner.scanPage(doc, { isVisible: visible }).controls;
  assert.equal(scanned.length, 1);
  assert.equal(scanned[0].pickerType, "fusion");

  const outcome = await api.operate({ ...scanned[0], binding: scanned[0], controlKind: "date" }, "2023-06");
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  assert.equal(gradInput.value, "2023-06");
  assert.equal(overlay.classList.contains("opened"), false, "animated overlay dismissed cleanly");
  assert.ok(escDuringEnter >= 1, "first Escape fired during enter window");
  assert.equal(bodyClicks, 1, "fell back to inert document.body click to trigger Overlay v1 handleDocumentClick");
  assert.equal(dangerClicks, 0, "never clicked interactive buttons on the page");
  assert.equal(api.check({ ...scanned[0], binding: scanned[0], controlKind: "date" }).ok, true);
});

test("Bug #1: Fusion dismissal inside a modal dialog never presses Escape or clicks outside the dialog", async (t) => {
  const dom = new JSDOM(`<div role="dialog" aria-modal="true" id="modal">
    <div class="dialog-padding" id="pad">
      <div class="next-month-picker"><span class="next-input"><input id="grad" placeholder="请选择月份" readonly value=""></span></div>
    </div>
  </div>`, { runScripts: "outside-only", url: "https://jobs.example.test/apply" });
  t.after(() => dom.window.close());
  const w = dom.window;
  const doc = w.document;
  loadControlStack(w);
  const visible = (el) => !el.closest("[hidden]");
  const api = w.ResumeProControls.create({ timeoutMs: 800, settleMs: 30, isVisible: visible });
  const gradInput = doc.getElementById("grad");
  const modal = doc.getElementById("modal");
  let modalEscapes = 0;
  let outsideBodyClicks = 0;
  let insideDialogClicks = 0;
  let overlay = null;

  doc.addEventListener("keydown", (e) => { if (e.key === "Escape") modalEscapes += 1; });
  doc.addEventListener("click", (e) => {
    if (!overlay?.classList.contains("opened")) return;
    if (overlay.contains(e.target) || gradInput.closest(".next-month-picker").contains(e.target)) return;
    if (e.target === doc.body) outsideBodyClicks += 1;
    if (modal.contains(e.target)) {
      insideDialogClicks += 1;
      overlay.classList.remove("opened");
      overlay.firstElementChild.classList.add("fadeOutDown");
    }
  });

  gradInput.addEventListener("click", () => {
    overlay = doc.createElement("div");
    overlay.className = "next-overlay-wrapper opened";
    overlay.innerHTML = `<div class="next-overlay-inner expandInDown next-month-picker-body">
      <div class="next-month-picker-panel-input"><span class="next-input"><input placeholder="YYYY-MM" value=""></span></div>
    </div>`;
    const pInput = overlay.querySelector("input");
    pInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") gradInput.value = pInput.value;
    });
    doc.body.append(overlay);
  });

  const target = {
    kind: "element",
    element: gradInput,
    root: gradInput.closest(".next-month-picker"),
    controlKind: "date",
    pickerType: "fusion",
    pickerInputType: "month",
    binding: { label: "毕业年月" }
  };
  const outcome = await api.operate(target, "2023-06");
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  assert.equal(modalEscapes, 0, "must never dispatch Escape inside a modal dialog");
  assert.equal(outsideBodyClicks, 0, "must never click outside the modal dialog");
  assert.ok(insideDialogClicks >= 1, "dismissed via inert spot inside the modal dialog");
});

test("Bug #1 (A4/B2): Fusion dismissal inside a modal dialog with no inert interior pressSpot never clicks the dialog backdrop itself", async (t) => {
  const dom = new JSDOM(`<div role="dialog" aria-modal="true" id="modal">
    <label id="interactive-wrap">
      <div class="next-month-picker"><span class="next-input"><input id="grad" placeholder="请选择月份" readonly value=""></span></div>
    </label>
  </div>`, { runScripts: "outside-only", url: "https://jobs.example.test/apply" });
  t.after(() => dom.window.close());
  const w = dom.window;
  const doc = w.document;
  const modal = doc.getElementById("modal");
  const root = doc.querySelector(".next-month-picker");
  const gradInput = doc.getElementById("grad");
  const overlay = doc.createElement("div");
  overlay.className = "next-overlay-wrapper opened";
  overlay.innerHTML = `<div class="next-overlay-inner expandInDown next-month-picker-body"></div>`;
  doc.body.append(overlay);

  let backdropClicks = 0;
  let bodyClicks = 0;
  let escCount = 0;
  modal.addEventListener("click", (e) => {
    if (e.target === modal) backdropClicks += 1;
  });
  doc.addEventListener("click", (e) => {
    if (e.target === doc.body) bodyClicks += 1;
  });
  doc.addEventListener("keydown", (e) => {
    if (e.key === "Escape") escCount += 1;
  });

  const ctx = {};
  const h = {
    visible: (el) => Boolean(el?.isConnected && !el.closest("[hidden]")),
    stop: () => "",
    waitUntil: async () => ({ reason: "verification_timeout" })
  };

  // Case A: pressSpot returns dialog itself (the only non-interactive ancestor).
  await fusionDriver.cleanup({ root }, {
    ctx,
    el: gradInput,
    layer: overlay,
    h,
    deps: {
      dialogOf: () => modal,
      pressSpot: () => modal,
      popupLeaveMs: 20,
      escLeaveMs: 20
    }
  });
  // Case B: deps.dialogOf omitted — fallback detects [role="dialog"] and does not press Escape or click backdrop.
  await fusionDriver.cleanup({ root }, {
    ctx,
    el: gradInput,
    layer: overlay,
    h,
    deps: { popupLeaveMs: 20, escLeaveMs: 20 }
  });

  assert.equal(backdropClicks, 0, "must never click the modal dialog backdrop element itself");
  assert.equal(bodyClicks, 0, "must never click document.body outside the modal dialog");
  assert.equal(escCount, 0, "must never dispatch Escape inside a modal dialog");
});

test("DI safety (A1/B1): initCustomControls works safely when invoked without injected drivers", async (t) => {
  const { initCustomControls } = await import("../src/controls/legacy/custom-controls.js");
  const dom = new JSDOM(`<form><div class="plain-select"><input id="in" readonly></div></form>`, {
    runScripts: "outside-only",
    url: "https://jobs.example.test/apply"
  });
  t.after(() => dom.window.close());
  const scope = { ResumeProIsBossCampus: () => false };
  initCustomControls(scope);
  const input = dom.window.document.getElementById("in");
  const target = { kind: "element", element: input, root: input.parentElement, controlKind: "custom-select" };
  assert.equal(scope.ResumeProCustomControls.describe(target).library, "generic");
  assert.equal(scope.ResumeProCustomControls.visiblePopups(target, () => true) instanceof Set, true);
  assert.deepEqual(await scope.ResumeProCustomControls.pickFusionDate({ el: input, entry: target }, "2024-06", {}), { reason: "unsupported_control" });
  assert.deepEqual(await scope.ResumeProCustomControls.pickFusionRange({ el: input, entry: target }, [], [input], {}), { reason: "unsupported_control" });
});

// ---------------------------------------------------------------------------
// 6. Bug #2 regression: view-design non-filterable <i-select> end-to-end
// ---------------------------------------------------------------------------

test("Bug #2: non-filterable iView <i-select> scans, opens via .ivu-select-selection, commits, reads, and verifies", async (t) => {
  const dom = new JSDOM(`<form>
    <div class="field-row">
      <label>意向城市</label>
      <div class="ivu-select ivu-select-single ivu-select-default" id="city-select">
        <div tabindex="0" class="ivu-select-selection">
          <input type="hidden" value="">
          <div>
            <span class="ivu-select-placeholder">请选择意向城市</span>
            <i class="ivu-icon ivu-icon-ios-arrow-down ivu-select-arrow"></i>
          </div>
        </div>
      </div>
    </div>
    <div class="field-row">
      <label>禁用城市</label>
      <div class="ivu-select ivu-select-single ivu-select-disabled" id="disabled-select">
        <div tabindex="-1" class="ivu-select-selection">
          <input type="hidden" value="">
          <div><span class="ivu-select-placeholder">不可选</span></div>
        </div>
      </div>
    </div>
  </form>`, { runScripts: "outside-only", url: "https://jobs.example.test/apply" });
  t.after(() => dom.window.close());
  const w = dom.window;
  const doc = w.document;
  loadControlStack(w);
  const visible = (el) => !el.closest("[hidden]");
  const api = w.ResumeProControls.create({ timeoutMs: 300, settleMs: 25, isVisible: visible });

  // Scan page: non-filterable <i-select> MUST be scanned; disabled one MUST be skipped!
  const scanned = scanner.scanPage(doc, { isVisible: visible }).controls;
  assert.equal(scanned.length, 1, `expected only enabled non-filterable i-select, got: ${JSON.stringify(scanned.map((c) => c.label))}`);
  assert.equal(scanned[0].label, "意向城市");
  assert.equal(scanned[0].controlKind, "custom-select");
  assert.equal(scanned[0].root, doc.getElementById("city-select"));

  const root = doc.getElementById("city-select");
  const selection = root.querySelector(".ivu-select-selection");
  const hidden = selection.querySelector('input[type="hidden"]');
  const displaySpan = selection.querySelector("span");
  const target = { ...scanned[0], binding: scanned[0] };

  assert.equal(w.ResumeProCustomControls.describe(target).library, "iview");
  assert.equal(w.ResumeProCustomControls.hasExistingValue(target), false);
  assert.deepEqual(Array.from(w.ResumeProCustomControls.readSelection(target).texts), []);

  // Wire realistic view-design 4.7.0 transferred dropdown behavior.
  const rect = (top, height) => ({ left: 20, right: 280, top, bottom: top + height, width: 260, height });
  root.getBoundingClientRect = selection.getBoundingClientRect = () => rect(40, 32);
  const dropdown = doc.createElement("div");
  dropdown.className = "ivu-select-dropdown ivu-select-dropdown-transfer";
  dropdown.dataset.transfer = "true";
  dropdown.hidden = true;
  dropdown.getBoundingClientRect = () => rect(76, 120);
  dropdown.innerHTML = `<ul class="ivu-select-dropdown-list">
    <li class="ivu-select-item" data-val="bj">北京</li>
    <li class="ivu-select-item" data-val="sh">上海</li>
    <li class="ivu-select-item" data-val="hz">杭州</li>
  </ul>`;
  doc.body.append(dropdown);

  selection.addEventListener("click", () => {
    const open = !root.classList.contains("ivu-select-visible");
    root.classList.toggle("ivu-select-visible", open);
    dropdown.hidden = !open;
  });
  dropdown.addEventListener("click", (e) => {
    const item = e.target.closest(".ivu-select-item");
    if (!item) return;
    hidden.value = item.dataset.val;
    displaySpan.className = "ivu-select-selected-value";
    displaySpan.textContent = item.textContent.trim();
    root.classList.remove("ivu-select-visible");
    dropdown.hidden = true;
  });

  const outcome = await api.operate(target, "上海");
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  assert.equal(hidden.value, "sh");
  assert.equal(displaySpan.textContent, "上海");
  assert.equal(dropdown.hidden, true);
  assert.deepEqual(Array.from(w.ResumeProCustomControls.readSelection(target).texts), ["上海"]);
  assert.equal(api.check(target).ok, true);
});

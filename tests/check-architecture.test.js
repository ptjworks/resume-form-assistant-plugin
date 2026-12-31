"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const load = () => import("../scripts/check-architecture.mjs");
const SCRIPT_PATH = path.join(__dirname, "..", "scripts", "check-architecture.mjs");

function makeMetafile(edges) {
  const inputs = {};
  for (const [importer, deps] of Object.entries(edges)) {
    inputs[importer] = {
      bytes: 100,
      imports: deps.map((dep) => ({ path: dep, kind: "import-statement" })),
    };
  }
  return { inputs };
}

test("real repository passes checkArchitecture() and CLI exits 0", { timeout: 30000 }, async () => {
  const { checkArchitecture, MONOLITH_LIMITS } = await load();
  const result = await checkArchitecture();
  assert.equal(result.ok, true, JSON.stringify(result.violations, null, 2));
  assert.deepEqual(result.violations, []);
  assert.equal("extension/controls-bundle.js" in MONOLITH_LIMITS, false);

  const cli = spawnSync(process.execPath, [SCRIPT_PATH], { encoding: "utf8", timeout: 20000 });
  assert.equal(cli.status, 0, cli.stderr || cli.stdout);
  assert.match(cli.stdout, /Architecture check: PASS/);
});

test("Rule 1: fails closed on empty or missing metafile", async () => {
  const { checkDependencyGraph } = await load();

  for (const bad of [null, undefined, {}, { inputs: {} }]) {
    const violations = checkDependencyGraph(bad);
    assert.equal(violations.length, 1);
    assert.equal(violations[0].rule, "dep-graph/empty-metafile");
  }
});

test("Rule 1: catches cross-driver direct and transitive imports including via index.js and same-library helpers", async () => {
  const { checkDependencyGraph } = await load();

  const direct = checkDependencyGraph(
    makeMetafile({
      "src/controls/index.js": ["src/controls/drivers/fusion.js", "src/controls/drivers/iview.js"],
      "src/controls/drivers/fusion.js": ["src/controls/drivers/iview.js"],
      "src/controls/drivers/iview.js": [],
    })
  );
  assert.ok(
    direct.some((v) => v.rule === "dep-graph/driver-isolation" && v.file === "src/controls/drivers/fusion.js"),
    JSON.stringify(direct)
  );

  const transitive = checkDependencyGraph(
    makeMetafile({
      "src/controls/index.js": ["src/controls/drivers/fusion.js"],
      "src/controls/drivers/fusion.js": ["src/controls/shared-helper.js"],
      "src/controls/shared-helper.js": ["src/controls/drivers/iview.js"],
      "src/controls/drivers/iview.js": [],
    })
  );
  assert.ok(
    transitive.some(
      (v) =>
        v.rule === "dep-graph/driver-isolation" &&
        v.file === "src/controls/drivers/fusion.js" &&
        v.message.includes("transitively")
    ),
    JSON.stringify(transitive)
  );

  const sameLibToForeign = checkDependencyGraph(
    makeMetafile({
      "src/controls/index.js": ["src/controls/drivers/antd.js"],
      "src/controls/drivers/antd.js": ["src/controls/drivers/antd-date.js"],
      "src/controls/drivers/antd-date.js": ["src/controls/drivers/element.js"],
      "src/controls/drivers/element.js": [],
    })
  );
  assert.ok(
    sameLibToForeign.some(
      (v) =>
        v.rule === "dep-graph/driver-isolation" &&
        v.file === "src/controls/drivers/antd.js" &&
        v.message.includes("transitively") &&
        v.message.includes("element.js")
    ),
    JSON.stringify(sameLibToForeign)
  );

  const coreViaIndex = checkDependencyGraph(
    makeMetafile({
      "src/controls/core/registry.js": ["src/controls/index.js"],
      "src/controls/index.js": ["src/controls/drivers/fusion.js"],
      "src/controls/drivers/fusion.js": [],
    })
  );
  assert.ok(
    coreViaIndex.some(
      (v) =>
        v.rule === "dep-graph/core-isolation" &&
        v.file === "src/controls/core/registry.js" &&
        v.message.includes("fusion.js")
    ),
    JSON.stringify(coreViaIndex)
  );

  const driverViaIndex = checkDependencyGraph(
    makeMetafile({
      "src/controls/drivers/fusion.js": ["src/controls/index.js"],
      "src/controls/index.js": ["src/controls/legacy/custom-controls.js"],
      "src/controls/legacy/custom-controls.js": [],
    })
  );
  assert.ok(
    driverViaIndex.some(
      (v) =>
        v.rule === "dep-graph/only-index-wires" &&
        v.file === "src/controls/drivers/fusion.js" &&
        v.message.includes("custom-controls.js")
    ),
    JSON.stringify(driverViaIndex)
  );
});

test("Rule 1: allows same-library driver imports (antd -> antd-date) while blocking cross-library and agnostic drivers", async () => {
  const { checkDependencyGraph } = await load();

  const sameLib = checkDependencyGraph(
    makeMetafile({
      "src/controls/index.js": ["src/controls/drivers/antd.js"],
      "src/controls/drivers/antd.js": ["src/controls/drivers/antd-date.js", "src/controls/core/dom.js"],
      "src/controls/drivers/antd-date.js": ["src/controls/drivers/antd-select.js"],
      "src/controls/drivers/antd-select.js": ["src/controls/core/dom.js"],
      "src/controls/core/dom.js": [],
    })
  );
  assert.deepEqual(sameLib, []);

  const crossLib = checkDependencyGraph(
    makeMetafile({
      "src/controls/index.js": ["src/controls/drivers/antd.js"],
      "src/controls/drivers/antd.js": ["src/controls/drivers/element.js"],
      "src/controls/drivers/element.js": [],
    })
  );
  assert.ok(
    crossLib.some((v) => v.rule === "dep-graph/driver-isolation" && v.file === "src/controls/drivers/antd.js"),
    JSON.stringify(crossLib)
  );

  const agnosticCross = checkDependencyGraph(
    makeMetafile({
      "src/controls/index.js": ["src/controls/drivers/aria.js"],
      "src/controls/drivers/aria.js": ["src/controls/drivers/generic.js"],
      "src/controls/drivers/generic.js": [],
    })
  );
  assert.ok(
    agnosticCross.some((v) => v.rule === "dep-graph/driver-isolation" && v.file === "src/controls/drivers/aria.js"),
    JSON.stringify(agnosticCross)
  );
});

test("Rule 1: catches core importing driver or legacy, direct extension imports, and non-index wiring", async () => {
  const { checkDependencyGraph } = await load();

  const coreToDriver = checkDependencyGraph(
    makeMetafile({
      "src/controls/index.js": ["src/controls/core/registry.js"],
      "src/controls/core/registry.js": ["src/controls/drivers/fusion.js"],
      "src/controls/drivers/fusion.js": [],
    })
  );
  assert.ok(
    coreToDriver.some((v) => v.rule === "dep-graph/core-isolation" && v.file === "src/controls/core/registry.js"),
    JSON.stringify(coreToDriver)
  );

  const coreToLegacy = checkDependencyGraph(
    makeMetafile({
      "src/controls/core/registry.js": ["src/controls/legacy/custom-controls.js"],
    })
  );
  assert.ok(
    coreToLegacy.some((v) => v.rule === "dep-graph/core-isolation" && v.file === "src/controls/core/registry.js"),
    JSON.stringify(coreToLegacy)
  );

  const extImports = checkDependencyGraph(
    makeMetafile({
      "src/controls/drivers/antd.js": ["extension/field-scan.js"],
      "src/controls/core/dom.js": ["extension/content.js"],
      "src/controls/index.js": ["extension/ai-helpers.js"],
    })
  );
  assert.equal(extImports.filter((v) => v.rule === "dep-graph/no-extension-import").length, 3);

  const nonIndexWiring = checkDependencyGraph(
    makeMetafile({
      "src/controls/legacy/control-adapters.js": ["src/controls/drivers/fusion.js"],
      "src/controls/drivers/fusion.js": ["src/controls/legacy/custom-controls.js"],
    })
  );
  assert.equal(nonIndexWiring.filter((v) => v.rule === "dep-graph/only-index-wires").length, 2);

  const valid = checkDependencyGraph(
    makeMetafile({
      "src/controls/index.js": [
        "src/controls/core/registry.js",
        "src/controls/drivers/fusion.js",
        "src/controls/drivers/iview.js",
        "src/controls/legacy/custom-controls.js",
      ],
      "src/controls/drivers/fusion.js": ["src/controls/core/registry.js"],
      "src/controls/drivers/iview.js": ["src/controls/core/registry.js"],
      "src/controls/core/registry.js": ["src/controls/core/dom.js"],
      "src/controls/core/dom.js": [],
      "src/controls/legacy/custom-controls.js": ["src/controls/core/dom.js"],
    })
  );
  assert.deepEqual(valid, []);
});

test("Rule 2: catches foreign CSS prefixes, regex \\s boundaries, unicode/hex escapes, and top-level shared modules", async () => {
  const { checkCssPrefixIsolation } = await load();

  const foreignInDriver = checkCssPrefixIsolation([
    {
      path: "src/controls/drivers/fusion.js",
      source: 'export function nextBtn(el) { return el.closest(".ivu-date-picker-next-btn"); }\n',
    },
  ]);
  assert.equal(foreignInDriver.length, 1);
  assert.equal(foreignInDriver[0].rule, "css-prefix/isolation");
  assert.match(foreignInDriver[0].message, /iview.*"ivu-"/);

  const leakInCore = checkCssPrefixIsolation([
    {
      path: "src/controls/core/calendar.js",
      source: [
        'const sel = ".next-calendar";',
        "const re = /\\bant-select/;",
        "const reSpace = /\\sant-picker/;",
        'const escU = "\\u0061nt-select";',
        'const escX = "\\x65l-select";',
        "const tpl = `.el-select-${id}`;",
        'const boss = ".ui-date-editor";',
      ].join("\n"),
    },
  ]);
  assert.equal(leakInCore.length, 7, JSON.stringify(leakInCore));
  assert.ok(leakInCore.some((v) => v.file.endsWith(":3") && v.message.includes('"ant-"')));
  assert.ok(leakInCore.some((v) => v.file.endsWith(":4") && v.message.includes('"ant-"')));
  assert.ok(leakInCore.some((v) => v.file.endsWith(":5") && v.message.includes('"el-"')));

  const leakInAgnosticAndShared = checkCssPrefixIsolation([
    { path: "src/controls/drivers/aria.js", source: 'export const S = ".ant-select";' },
    { path: "src/controls/drivers/generic.js", source: 'export const S = ".ui-select-dropdown";' },
    { path: "src/controls/shared-helper.js", source: 'export const S = ".arco-select";' },
  ]);
  assert.equal(leakInAgnosticAndShared.length, 3, JSON.stringify(leakInAgnosticAndShared));
});

test("Rule 2: strips JS comments and avoids false positives on own prefixes, division, and nested templates", async () => {
  const { checkCssPrefixIsolation, stripComments } = await load();

  const cleanSource = [
    "// must not match ivu-date-picker",
    "/* also ignore ant-select, el-select, next-calendar, arco-select, layui-form, ud__select, ui-select */",
    'export const ok = "https://example.test/path"; // keep URL strings intact',
    'export const words = "important-field label-text";',
    "export const math = (total, foo, obj) => total / 2 + foo() / 2 + ({ a: 1 }).a / 2 + obj.in / 2;",
    "export const tpl = (x) => `outer ${`inner ${x} tail`} post-${({ a: 1 }).a} clean`; // ant-select in comment",
  ].join("\n");
  assert.match(stripComments(cleanSource), /https:\/\/example\.test\/path/);
  assert.doesNotMatch(stripComments(cleanSource), /ivu-date-picker/);
  assert.doesNotMatch(stripComments(cleanSource), /ant-select/);

  const violations = checkCssPrefixIsolation([
    { path: "src/controls/core/calendar.js", source: cleanSource },
    { path: "src/controls/drivers/fusion.js", source: `${cleanSource}\nexport const P = ".next-calendar-panel-header-year-btn";` },
    { path: "src/controls/drivers/iview.js", source: 'export const B = ".ivu-date-picker-next-btn";' },
    { path: "src/controls/drivers/antd-date.js", source: 'export const A = ".ant-picker-header-super-next-btn";' },
    { path: "src/controls/drivers/layui.js", source: 'export const L = ".layui-select-tips";' },
    { path: "src/controls/drivers/boss.js", source: 'export const B = ".ui-select-dropdown, .ui-date-editor-month";' },
    { path: "src/controls/drivers/ud.js", source: 'export const U = ".ud__select__dropdown";' },
  ]);
  assert.deepEqual(violations, []);

  // Verify post-interpolation template tail IS still scanned after nested template & object literal.
  const tailLeak = checkCssPrefixIsolation([
    {
      path: "src/controls/core/calendar.js",
      source: "export const bad = (x) => `ok ${`nested ${x}`} ${({ a: 1 }).a} .ant-select`;",
    },
  ]);
  assert.equal(tailLeak.length, 1, JSON.stringify(tailLeak));
  assert.match(tailLeak[0].message, /"ant-"/);
});

test("Rule 2: collectControlFiles scans core/, drivers/, and top-level src/controls/*.js (excluding index.js & legacy/)", async () => {
  const { collectControlFiles, checkCssPrefixIsolation } = await load();
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "arch-check-"));
  try {
    fs.mkdirSync(path.join(tmpRoot, "src", "controls", "core"), { recursive: true });
    fs.mkdirSync(path.join(tmpRoot, "src", "controls", "drivers"), { recursive: true });
    fs.mkdirSync(path.join(tmpRoot, "src", "controls", "legacy"), { recursive: true });
    fs.writeFileSync(path.join(tmpRoot, "src", "controls", "index.js"), 'export const x = ".ant-select";\n', "utf8");
    fs.writeFileSync(path.join(tmpRoot, "src", "controls", "legacy", "old.js"), 'export const x = ".el-select";\n', "utf8");
    fs.writeFileSync(path.join(tmpRoot, "src", "controls", "shared.js"), 'export const bad = ".arco-select";\n', "utf8");
    fs.writeFileSync(
      path.join(tmpRoot, "src", "controls", "core", "calendar.js"),
      'export const bad = "next-calendar";\n',
      "utf8"
    );
    fs.writeFileSync(
      path.join(tmpRoot, "src", "controls", "drivers", "fusion.js"),
      '// must not match ivu-date-picker\nexport const good = ".next-select";\n',
      "utf8"
    );
    const files = collectControlFiles(tmpRoot);
    assert.deepEqual(
      files.map((f) => f.path),
      ["src/controls/core/calendar.js", "src/controls/drivers/fusion.js", "src/controls/shared.js"]
    );
    const violations = checkCssPrefixIsolation(files);
    assert.equal(violations.length, 2, JSON.stringify(violations));
    assert.ok(violations.some((v) => v.file === "src/controls/core/calendar.js:1"));
    assert.ok(violations.some((v) => v.file === "src/controls/shared.js:1"));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("Rule 3: catches dotted filenames, missing/unpacked background worker, allowlist/operand drift, src/, and missing outline files", async () => {
  const { checkManifestAndPackaging } = await load();

  const dotted = checkManifestAndPackaging({
    manifest: {
      background: { service_worker: "background.js" },
      content_scripts: [{ js: ["controls.bundle.js"] }],
    },
    archiveOperands: ["manifest.json", "background.js", "controls.bundle.js"],
    assertAllowlist: () => {},
    outlineFiles: ["extension/antd-prefix.js", "extension/controls-bundle.js"],
    fileExists: () => true,
    isDirectory: () => false,
  });
  assert.ok(
    dotted.violations.some((v) => v.rule === "manifest/filename-format" && v.message.includes("controls.bundle.js")),
    JSON.stringify(dotted.violations)
  );

  const missingBg = checkManifestAndPackaging({
    manifest: {
      background: { service_worker: "missing-bg.js" },
      content_scripts: [{ js: ["content.js"] }],
    },
    archiveOperands: ["manifest.json", "content.js"],
    assertAllowlist: (entries) => {
      if (entries.includes("missing-bg.js")) throw new Error("not allowed");
    },
    outlineFiles: ["extension/antd-prefix.js", "extension/controls-bundle.js"],
    fileExists: (p) => !p.endsWith("missing-bg.js"),
    isDirectory: () => false,
  });
  assert.ok(missingBg.violations.some((v) => v.rule === "manifest/file-exists" && v.message.includes("missing-bg.js")));
  assert.ok(missingBg.violations.some((v) => v.rule === "packaging/operand-sync" && v.message.includes("missing-bg.js")));
  assert.ok(missingBg.violations.some((v) => v.rule === "packaging/allowlist-sync" && v.message.includes("missing-bg.js")));

  const drift = checkManifestAndPackaging({
    manifest: {
      background: { service_worker: "background.js" },
      content_scripts: [{ js: ["missing-script.js"] }],
    },
    archiveOperands: ["manifest.json", "src/controls/index.js"],
    assertAllowlist: () => {
      throw new Error("not allowed");
    },
    outlineFiles: ["extension/page-outline.js"],
    fileExists: () => false,
    isDirectory: () => false,
  });
  const rules = new Set(drift.violations.map((v) => v.rule));
  assert.ok(rules.has("packaging/no-src"));
  assert.ok(rules.has("manifest/file-exists"));
  assert.ok(rules.has("packaging/operand-sync"));
  assert.ok(rules.has("packaging/allowlist-sync"));
  assert.ok(rules.has("outline/cache-sync"));
  assert.ok(rules.has("outline/file-exists"));
  assert.equal(drift.violations.filter((v) => v.rule === "outline/cache-sync").length, 2);
});

test("Rule 4: catches legacy monolith growth beyond ratchet, +0 on src/controls/legacy/*, and missing monolith files", async () => {
  const { checkMonolithLimits, countLines, MONOLITH_LIMITS } = await load();

  assert.equal(countLines(""), 0);
  assert.equal(countLines("a\nb\n"), 2);
  assert.equal(countLines("a\r\nb\r\nc"), 3);
  assert.equal(MONOLITH_LIMITS["src/controls/legacy/custom-controls.js"].headroom, 0);
  assert.equal(MONOLITH_LIMITS["src/controls/legacy/control-adapters.js"].headroom, 0);

  const makeLines = (n) => Array.from({ length: n }, () => "x").join("\n") + "\n";

  const withinHeadroom = checkMonolithLimits({
    limits: {
      "extension/content.js": { baseline: 100, headroom: 120 },
      "src/controls/legacy/custom-controls.js": { baseline: 50, headroom: 0 },
    },
    readFile: (fullPath) =>
      fullPath.endsWith("content.js") ? makeLines(220) : makeLines(50),
  });
  assert.deepEqual(withinHeadroom.violations, []);

  const exceeded = checkMonolithLimits({
    limits: {
      "extension/content.js": { baseline: 100, headroom: 120 },
      "src/controls/legacy/custom-controls.js": { baseline: 50, headroom: 0 },
    },
    readFile: (fullPath) =>
      fullPath.endsWith("content.js") ? makeLines(221) : makeLines(51),
  });
  assert.equal(exceeded.violations.length, 2, JSON.stringify(exceeded.violations));
  assert.ok(exceeded.violations.every((v) => v.rule === "monolith/line-ratchet"));

  const missing = checkMonolithLimits({
    limits: {
      "extension/content.js": { baseline: 100, headroom: 120 },
    },
    readFile: () => null,
  });
  assert.equal(missing.violations.length, 1);
  assert.equal(missing.violations[0].rule, "monolith/missing-file");
});

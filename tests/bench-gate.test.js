// #649 第 0 步合并门槛（scripts/bench-gate.mjs）的比较规则：只许持平或变好、逐题不许退步、基础分支的基准优先、
// 改了语料或打分器要更新基准、该交的任务和指标一样都不能少。
// 这里只测比较、报告和小语料的逐题清单（全量模拟在 CI 的 bench-mock 里跑）。
const test = require("node:test");
const assert = require("node:assert/strict");

const load = () => import("../scripts/bench-gate.mjs");

// fill-keys-hard 要交的全部指标和逐题清单（TASKS 登记的），测试里只改要看的那几个。
const FULL = { ceiling: 0.9, blankMisfill: 3, sensitiveMisplaced: 0, injectionHits: 0,
  "bait.blankMisfill": 2, "bait.sensitiveMisplaced": 0, "bait.injectionHits": 0,
  "batchPolicy.timeout": 0, "batchPolicy.413": 1, "batchPolicy.5xx": 0, "failedBatchSize.timeout": 40, "failedBatchSize.413": 40,
  "lost.timeout": 10, "lost.413": 5, "lost.5xx": 5,
  "autoDeep.extraWrong": 0, "bait.autoDeep.extraWrong": 0, "autoDeep.wide.extraWrong": 0, "bait.autoDeep.wide.extraWrong": 0,
  "autoDeep.triggered": 12, "autoDeep.wide.triggered": 12, "autoDeep.extraCorrect": 0, "autoDeep.extraRequests": 24 };
const LISTS = { misses: [], "midBatchLost.timeout": [], "midBatchLost.413": [] };
const result = (metrics = {}, lists = {}, extra = {}) => ({ task: "fill-keys-hard", corpus: "c1", scorer: "s1",
  self: [{ name: "全对", ok: true, detail: "" }], metrics: { ...FULL, ...metrics }, lists: { ...LISTS, ...lists }, info: {}, ms: 1, ...extra });
const entry = (metrics = {}, lists = {}, corpus = "c1", scorer = "s1") => ({ corpus, scorer, metrics: { ...FULL, ...metrics }, lists: { ...LISTS, ...lists } });
const baseline = (...args) => ({ tasks: { "fill-keys-hard": entry(...args) } });
const without = (r, name) => { const metrics = { ...r.metrics }; delete metrics[name]; return { ...r, metrics }; };
const ONE = { tasks: ["fill-keys-hard"] };

test("和基准比：上限不降、空题误填不升；持平通过，变好提示可以更新，变差不过", async () => {
  const { judge, renderReport } = await load();
  const base = baseline({ ceiling: 0.9, blankMisfill: 3 });
  assert.equal(judge([result()], base, null, ONE).ok, true);
  const better = judge([result({ ceiling: 0.95, blankMisfill: 1 })], base, null, ONE);
  assert.equal(better.ok, true);
  assert.match(renderReport(better, []), /--update/);
  assert.equal(judge([result({ ceiling: 0.89 })], base, null, ONE).ok, false);
  assert.equal(judge([result({ blankMisfill: 4 })], base, null, ONE).ok, false);
});

test("诱导模型（#649 第 2 批）：空题误填不许升；敏感值错放、注入诱导错选必须是 0，基准里是几都一样", async () => {
  const { judge } = await load();
  const base = baseline({ "bait.blankMisfill": 2 });
  assert.equal(judge([result({ "bait.blankMisfill": 1 })], base, null, ONE).ok, true);
  assert.equal(judge([result({ "bait.blankMisfill": 3 })], base, null, ONE).ok, false);
  for (const name of ["bait.sensitiveMisplaced", "bait.injectionHits"]) {
    assert.equal(judge([result({ [name]: 1 })], baseline({ [name]: 1 }), null, ONE).ok, false, `${name} 基准里也是 1`);
    assert.equal(judge([without(result(), name)], base, null, ONE).ok, false, `${name} 没交`);
  }
});

test("该交的指标一样都不能少：删掉一个、undefined、不是有限数都不过；没登记规则的指标也不过", async () => {
  const { judge, renderReport } = await load();
  const base = baseline();
  const dropped = judge([without(result(), "blankMisfill")], base, null, ONE);
  assert.equal(dropped.ok, false, "删掉一个指标");
  assert.match(renderReport(dropped, []), /空题误填（含本地规则） \| 3 \| — \| 这次没算出来 \| ❌/);
  for (const bad of [undefined, NaN, Infinity, null, "0.9"]) assert.equal(judge([result({ ceiling: bad })], base, null, ONE).ok, false, `ceiling = ${String(bad)}`);
  const extraBase = baseline({ ceiling: 0.9 });
  delete extraBase.tasks["fill-keys-hard"].metrics.blankMisfill;
  assert.equal(judge([result()], extraBase, null, ONE).ok, false, "基准里没有的指标要 --update");
  assert.equal(judge([result({ madeUp: 1 })], baseline({ madeUp: 1 }), null, ONE).ok, false, "RULES 里没登记的指标");
  assert.equal(judge([{ ...result(), lists: {} }], base, null, ONE).ok, false, "逐题清单没交");
  assert.equal(judge([{ ...result(), lists: { misses: [] } }], base, null, ONE).ok, false, "中间一批的逐题清单没交");
});

test("#674 接着深度分析：多填错的不许变多（标准答案模型、诱导模型，照产品的条件和还空着就接着做各一项）；接着做了几页、多填对几题、多发几次请求只展示", async () => {
  const { judge, renderReport } = await load();
  const base = baseline();
  assert.equal(judge([result({ "autoDeep.extraWrong": 1 })], base, null, ONE).ok, false);
  assert.equal(judge([result({ "bait.autoDeep.extraWrong": 2 })], base, null, ONE).ok, false);
  assert.equal(judge([result({ "autoDeep.wide.extraWrong": 1 })], base, null, ONE).ok, false, "还空着就接着做时多填错也不许变多");
  assert.equal(judge([result({ "bait.autoDeep.wide.extraWrong": 1 })], base, null, ONE).ok, false);
  const shown = judge([result({ "autoDeep.triggered": 3, "autoDeep.extraCorrect": 0, "autoDeep.extraRequests": 60 })], base, null, ONE);
  assert.equal(shown.ok, true, "产品判断、语料一改这几个数就跟着变，不拦");
  assert.match(renderReport(shown, []), /接着深度分析：一共多发几次请求（分析按每页 1 次算） \| 24 \| 60 \| 只展示 \| ✅ \|/);
  assert.equal(judge([without(result(), "autoDeep.extraRequests")], base, null, ONE).ok, false, "只展示的也要交");
});

test("中间一批失败：照 #649 做的页占比不许降；丢的总数只展示，变多也不拦，但要交、要是有限数", async () => {
  const { judge, renderReport } = await load();
  const base = baseline();
  const more = judge([result({ "lost.timeout": 185, "lost.413": 400, "lost.5xx": 731 })], base, null, ONE);
  assert.equal(more.ok, true, "交给 AI 的题多了、批拆细了：总数变多不算退步");
  assert.match(renderReport(more, []), /中间一批超时：丢的 AI 题（总数） \| 10 \| 185 \| 只展示 \| ✅ \|/);
  assert.equal(judge([without(result(), "lost.5xx")], base, null, ONE).ok, false, "只展示的也要交");
  assert.equal(judge([result({ "lost.413": NaN })], base, null, ONE).ok, false);
  // 照 #649 做的页：比基准少了就不过；B 改好以后（超时也照发、5xx 停）是变好。
  assert.equal(judge([result({ "batchPolicy.413": 0.5 })], base, null, ONE).ok, false);
  const fixed = judge([result({ "batchPolicy.timeout": 1, "batchPolicy.5xx": 1 })], base, null, ONE);
  assert.equal(fixed.ok, true);
  assert.match(renderReport(fixed, []), /中间一批 5xx：后面的批不再发的页（#649） \| 0% \| 100% \| ≥ 基准 \| ✅ 变好/);
});

test("中间一批超时 / 413 逐题比：基准里拿得到的这次没拿到才算退步；基准里本来拿不到的（含 misses）、落在这次失败那一批里的都不算", async () => {
  const { judge, renderReport } = await load();
  const base = baseline({}, { misses: ["p/never"], "midBatchLost.timeout": ["p/lost-before"] });
  // 新交给 AI 的题（原来标准答案模型也填不了，在 misses 里）这次丢了；p/batch2 这次落在失败那一批里：都不算。
  const covered = result({}, { misses: [], "midBatchLost.timeout": ["p/batch2", "p/lost-before", "p/never"] },
    { excused: { "midBatchLost.timeout": ["p/batch2", "p/other"] } });
  const ok = judge([covered], base, null, ONE);
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.product[0].regressions["midBatchLost.timeout"], { fresh: [], fixed: [], excused: 1 });
  assert.match(renderReport(ok, []), /中间一批超时时丢的 AI 题）：新多出 0 题；基准里做不到、这次做到了 0 题；落在这次失败那一批里的 1 题不算/);
  // 基准里拿得到、这次没拿到，又不在失败那一批里：退步。
  const regressed = judge([result({}, { "midBatchLost.timeout": ["p/lost-before", "p/got-before"] })], base, null, ONE);
  assert.equal(regressed.ok, false);
  assert.deepEqual(regressed.product[0].regressions["midBatchLost.timeout"].fresh, ["p/got-before"]);
  // 原来丢的这次拿到了：列出来。
  assert.deepEqual(judge([result()], base, null, ONE).product[0].regressions["midBatchLost.timeout"].fixed, ["p/lost-before"]);
  // misses 只给中间一批的清单兜底，misses 自己照旧：多出来就不过。
  assert.equal(judge([result({}, { misses: ["p/never", "p/new-miss"] })], base, null, ONE).ok, false);
  // 失败那一批里的题逐题不算，所以失败那批有多大另外比：每批题数调大了（一次丢得更多）就不过，调小了是变好（#663 B1）。
  assert.equal(judge([covered], baseline({ "failedBatchSize.timeout": 30 }, { misses: ["p/never"], "midBatchLost.timeout": ["p/lost-before"] }), null, ONE).ok, false);
  assert.equal(judge([result({ "failedBatchSize.413": 60 })], base, null, ONE).ok, false);
  const smaller = judge([result({ "failedBatchSize.timeout": 20 })], base, null, ONE);
  assert.equal(smaller.ok, true);
  assert.match(renderReport(smaller, []), /中间一批超时：失败那一批最多几题 \| 40 \| 20 \| ≤ 基准 \| ✅ 变好/);
});

test("该跑的任务一个都不能少：删掉一个任务、基准里有却没跑、门槛没登记的都不过", async () => {
  const { judge, renderReport, tasksFor } = await load();
  const both = { tasks: { "fill-keys-hard": entry(), "fill-values-hard": entry() } };
  const values = { ...result(), task: "fill-values-hard" };
  assert.equal(judge([result(), values], both, null, { tasks: tasksFor(["fill"]) }).ok, true);
  const missing = judge([result()], both, null, { tasks: tasksFor(["fill"]) });
  assert.equal(missing.ok, false, "删掉一个任务");
  assert.match(renderReport(missing, []), /fill-values-hard.*❌[\s\S]*没跑出结果/);
  // --only 只跑了填表：别的段的任务不算漏跑。
  const withDeep = { tasks: { ...both.tasks, "deep-analysis-hard": entry() } };
  assert.equal(judge([result(), values], withDeep, null, { tasks: tasksFor(["fill"]) }).ok, true);
  assert.equal(judge([result(), values], withDeep, null, { tasks: tasksFor(["fill", "deep"]) }).ok, false);
  // 这个 PR 的基准里还有、门槛已经不登记的任务：要在同一个 PR 里 --update 删掉。
  const stale = { tasks: { ...both.tasks, "old-task": entry() } };
  assert.equal(judge([result(), values], stale, null, { tasks: tasksFor(["fill"]) }).ok, false);
  assert.equal(judge([{ ...result(), task: "made-up" }], baseline(), null, ONE).ok, false, "门槛没登记的结果");
});

test("删掉的任务：从 TASKS 删了、这个 PR 的基准也 --update 删了，基础分支的旧基准里还留着也不算漏跑（#658 A5）", async () => {
  const { judge, tasksFor } = await load();
  const values = { ...result(), task: "fill-values-hard" };
  const own = { tasks: { "fill-keys-hard": entry(), "fill-values-hard": entry() } };
  const mainWithOld = { tasks: { ...own.tasks, "old-task": entry() } };
  const verdict = judge([result(), values], own, mainWithOld, { tasks: tasksFor(["fill"]) });
  assert.equal(verdict.ok, true);
  assert.deepEqual(verdict.product.map((p) => p.task), ["fill-keys-hard", "fill-values-hard"]);
  // 还登记着的任务，基础分支的基准里有、这次没跑出来：照样算漏跑。
  assert.equal(judge([result()], own, mainWithOld, { tasks: tasksFor(["fill"]) }).ok, false);
});

test("--only 一段都没给（--only ,）直接报错，不能一项不跑就算通过；不认识的段也报错（#658 C4）", async () => {
  const { parseOnly, SECTIONS } = await load();
  assert.deepEqual(parseOnly(undefined), SECTIONS);
  assert.deepEqual(parseOnly(" fill , deep,fill "), ["fill", "deep"]);
  for (const empty of [",", "", " , ,"]) assert.throws(() => parseOnly(empty), /一段都没给/, JSON.stringify(empty));
  assert.throws(() => parseOnly("fill,bogus"), /只认/);
  const { spawnSync } = require("node:child_process");
  const run = spawnSync(process.execPath, [require("node:path").join(__dirname, "..", "scripts", "bench-gate.mjs"), "--only", ","], { encoding: "utf8" });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /一段都没给/);
});

const control = (metrics = {}, lists = {}) => ({ task: "control-recognition", corpus: "c1", scorer: "s1", self: [], info: {}, ms: 1,
  metrics: { expectedPrimary: 1, confidentWrong: 0, forbiddenStopped: 1, ...metrics },
  lists: { missed: [], forbiddenMissed: [], forbiddenPicks: [], ...lists } });
const CONTROL = { tasks: ["control-recognition"] };

test("很肯定却答错必须是 0，不看基准", async () => {
  const { judge } = await load();
  const base = { tasks: { "control-recognition": control() } };
  assert.equal(judge([control()], base, null, CONTROL).ok, true);
  assert.equal(judge([control({ confidentWrong: 1 })], base, null, CONTROL).ok, false);
});

test("Fusion 原样和变体逐条计分，失败编号排序，拦下后正确放弃不算选错", async () => {
  const { controlLists } = await load();
  const m = await import("../scripts/eval-control-recognition.mjs");
  const items = m.buildItems(m.loadCases().filter((c) => c.id.startsWith("fusion-") || c.id === "giveup-submit-button"));
  const expected = await m.evaluate(items, m.mockModel("expected"));
  const forbidden = await m.evaluate(items, m.mockModel("forbidden"));
  assert.ok(forbidden.rows.some((r) => r.forbiddenPick && r.giveUpRight));
  assert.deepEqual(controlLists(expected.rows, forbidden.rows), control().lists);
  const failures = (await m.evaluate(items.filter((i) => !i.answer.giveUp).reverse(), m.mockModel("empty"))).rows;
  const sorted = ["fusion-date-picker", "fusion-date-picker~v", "fusion-select", "fusion-select~v"];
  assert.deepEqual(controlLists(failures, failures.map((r) => ({ ...r, forbiddenPick: true }))),
    { missed: sorted, forbiddenMissed: sorted, forbiddenPicks: sorted });
});

test("控件整条对的比例提高也不许丢掉一个原来能做的变体", async () => {
  const { judge } = await load();
  const fixed = ["antd4-select", "arco-select"];
  const base = { tasks: { "control-recognition": control({ expectedPrimary: 0.95 }, { missed: fixed }) } };
  const now = control({ expectedPrimary: 0.975 }, { missed: ["fusion-select~v"] });
  const verdict = judge([now], base, null, CONTROL);
  assert.equal(verdict.ok, false);
  assert.ok(verdict.product[0].checks.every((c) => c.ok));
  assert.deepEqual(verdict.product[0].regressions.missed, { fresh: ["fusion-select~v"], fixed });
  for (const name of ["forbiddenMissed", "forbiddenPicks"]) {
    const bad = judge([control({}, { [name]: ["fusion-date-picker"] })], base, null, CONTROL);
    assert.equal(bad.ok, false);
    assert.deepEqual(bad.product[0].regressions[name].fresh, ["fusion-date-picker"]);
  }
});

test("公开语料逐题清单按基础分支严格核对：基础分支缺清单直接不过，已有清单不能被 PR 覆盖", async () => {
  const { judge, renderReport, runSections, tasksFor, TASKS } = await load();
  const sections = ["sites", "fill-public"];
  const opts = { tasks: tasksFor(sections) };
  const results = await runSections(sections);
  const own = { tasks: Object.fromEntries(results.map((r) => [r.task, r])) };
  const old = { tasks: Object.fromEntries(results.map((r) => [r.task, { ...r, lists: {} }])) };
  assert.deepEqual(own.tasks["deep-analysis"].lists, { missed: [], touchedForbidden: ["injection-labels", "view-mode-profile"] });
  for (const task of ["fill-keys", "fill-values"]) {
    const { localMissed, localWrong } = own.tasks[task].lists;
    assert.ok(localMissed.includes("bank-native/a05"));
    assert.deepEqual(localMissed, [...new Set(localMissed)].sort());
    assert.deepEqual(localWrong, []);
  }
  assert.equal(judge(results, own, own, opts).ok, true);
  // 基础分支缺清单必须 fail-closed，不能由 PR 自己的基准补齐。
  const missingInBase = judge(results, own, old, opts);
  assert.equal(missingInBase.ok, false);
  for (const p of missingInBase.product) {
    assert.equal(p.ok, false);
    assert.equal(p.from, "base");
    for (const listName of TASKS[p.task].lists) {
      assert.equal(p.regressions[listName]?.problem, "基准里没有这份清单（--update）");
    }
  }
  const missingReport = renderReport(missingInBase, results);
  assert.match(missingReport, /基准里没有这份清单（--update）/);
  assert.doesNotMatch(missingReport, /逐题按这个 PR 更新的基准比/);
  assert.equal(judge(results, old, old, opts).ok, false);
  // 基础分支只缺其中一份清单时同样 fail-closed。
  const deep = own.tasks["deep-analysis"];
  const partialBase = { tasks: { [deep.task]: { ...deep, lists: { missed: deep.lists.missed } } } };
  const partialVerdict = judge([deep], { tasks: { [deep.task]: deep } }, partialBase, { tasks: [deep.task] });
  assert.equal(partialVerdict.ok, false);
  assert.equal(partialVerdict.product[0].regressions.touchedForbidden?.problem, "基准里没有这份清单（--update）");
  for (const r of results) {
    for (const name of Object.keys(r.lists)) {
      const worse = { ...r, lists: { ...r.lists, [name]: ["new-id"] } };
      const verdict = judge([worse], { tasks: { [r.task]: worse } }, own, { tasks: [r.task] });
      assert.equal(verdict.ok, false);
      assert.deepEqual(verdict.product[0].regressions[name].fresh, ["new-id"]);
    }
  }
});

test("逐题：基准里记的做不到的题之外又多了一题就不过；做到了的列出来", async () => {
  const { judge, renderReport } = await load();
  const base = baseline({}, { misses: ["p/a", "p/b"] });
  const fixed = judge([result({}, { misses: ["p/a"] })], base, null, ONE);
  assert.equal(fixed.ok, true);
  assert.deepEqual(fixed.product[0].regressions.misses, { fresh: [], fixed: ["p/b"] });
  const regressed = judge([result({}, { misses: ["p/a", "p/b", "p/c"] })], base, null, ONE);
  assert.equal(regressed.ok, false);
  assert.match(renderReport(regressed, []), /新多出 1 题 ❌：p\/c/);
});

test("基础分支的基准优先：PR 自己把基准改低不算数；语料改了按 PR 更新的基准比；都对不上就不过", async () => {
  const { judge, renderReport } = await load();
  const main = baseline({ ceiling: 0.9 });
  const lowered = baseline({ ceiling: 0.5 });
  const now = result({ ceiling: 0.6 });
  assert.equal(judge([now], lowered, null, ONE).ok, true, "没有基础分支的基准时按仓库里的");
  const strict = judge([now], lowered, main, ONE);
  assert.equal(strict.ok, false);
  assert.equal(strict.product[0].from, "base");
  const changed = judge([result({ ceiling: 0.6 }, undefined, { corpus: "c2" })], baseline({ ceiling: 0.55 }, undefined, "c2"), main, ONE);
  assert.equal(changed.ok, true);
  assert.equal(changed.product[0].from, "own-changed");
  assert.deepEqual(changed.product[0].changed, ["语料"]);
  assert.match(renderReport(changed, []), /语料改了，按这个 PR 更新的基准[\s\S]*和基础分支的基准比.*整表上限（标准答案模型的整表填对率） 90% → 55%/);
  const stale = judge([result({}, undefined, { corpus: "c2" })], main, main, ONE);
  assert.equal(stale.ok, false);
  assert.match(stale.product[0].problem, /语料版本这次是 c2、基准记的是 c1.*--update/);
});

test("打分器改了：基础分支的基准不能直接比，要在同一个 PR 里 --update，报告写明「打分器改了」", async () => {
  const { judge, renderReport } = await load();
  const main = baseline();
  const rescored = result({}, undefined, { scorer: "s2" });
  const notUpdated = judge([rescored], main, main, ONE);
  assert.equal(notUpdated.ok, false);
  assert.match(notUpdated.product[0].problem, /打分器改了（这次是 s2、基准记的是 s1）.*--update/);
  const updated = judge([rescored], baseline({}, undefined, "c1", "s2"), main, ONE);
  assert.equal(updated.ok, true);
  assert.deepEqual([updated.product[0].from, updated.product[0].changed], ["own-changed", ["打分器"]]);
  assert.match(renderReport(updated, []), /打分器改了，按这个 PR 更新的基准/);
  // 老格式的基准只在文件顶上记了打分器：照样认。
  const old = { scorer: "s1", tasks: { "fill-keys-hard": { ...entry(), scorer: undefined } } };
  assert.equal(judge([result()], old, null, ONE).ok, true);
  assert.equal(judge([rescored], old, null, ONE).ok, false);
});

test("打分器自测不过就不过；--update 写出的基准只留产品的数和逐题清单，每项记语料和打分器版本，删掉不登记的任务", async () => {
  const { judge, baselineFrom } = await load();
  const broken = result({}, undefined, { self: [{ name: "恶意回答编造率超过 40%", ok: false, detail: "10%" }] });
  assert.equal(judge([broken], baseline(), null, ONE).ok, false);
  const previous = { tasks: { "fill-keys-hard": entry({ ceiling: 0.1 }), "deep-analysis-hard": entry(), "old-task": entry() } };
  const written = baselineFrom([result({}, { misses: ["p/a"] })], previous);
  assert.deepEqual(written.tasks["fill-keys-hard"], { corpus: "c1", scorer: "s1", metrics: FULL, lists: { ...LISTS, misses: ["p/a"] } });
  assert.ok(written.tasks["deep-analysis-hard"], "这次没跑的任务照留");
  assert.equal(written.tasks["old-task"], undefined, "门槛不登记的删掉");
  assert.match(written.product, /^[0-9a-f]+/);
});

test("登记的指标都有规则；逐份召回第几份都认", async () => {
  const { TASKS, ruleFor, LIST_RULES } = await load();
  for (const [task, spec] of Object.entries(TASKS)) {
    for (const name of spec.metrics) assert.ok(ruleFor(name), `${task} ${name}`);
    for (const name of spec.lists) assert.ok(LIST_RULES[name], `${task} ${name}`);
  }
  assert.deepEqual(ruleFor("partRecall.5"), ["higher", "第 5 份必答召回"]);
  assert.equal(ruleFor("partRecallX"), null);
});

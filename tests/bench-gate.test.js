// #649 第 0 步合并门槛（scripts/bench-gate.mjs）的比较规则：只许持平或变好、逐题不许退步、基础分支的基准优先、改了语料要更新基准。
// 这里只测比较和报告，不跑模拟（全量模拟在 CI 的 bench-mock 里跑）。
const test = require("node:test");
const assert = require("node:assert/strict");

const load = () => import("../scripts/bench-gate.mjs");

const result = (metrics, lists = {}, extra = {}) => ({ task: "fill-keys-hard", corpus: "c1", self: [{ name: "全对", ok: true, detail: "" }], metrics, lists, info: {}, ms: 1, ...extra });
const baseline = (metrics, lists = {}, corpus = "c1") => ({ tasks: { "fill-keys-hard": { corpus, metrics, lists } } });

test("和基准比：上限不降、空题误填不升；持平通过，变好提示可以更新，变差不过", async () => {
  const { judge, renderReport } = await load();
  const base = baseline({ ceiling: 0.9, blankMisfill: 3 });
  assert.equal(judge([result({ ceiling: 0.9, blankMisfill: 3 })], base).ok, true);
  const better = judge([result({ ceiling: 0.95, blankMisfill: 1 })], base);
  assert.equal(better.ok, true);
  assert.match(renderReport(better, []), /--update/);
  assert.equal(judge([result({ ceiling: 0.89, blankMisfill: 3 })], base).ok, false);
  assert.equal(judge([result({ ceiling: 0.9, blankMisfill: 4 })], base).ok, false);
  assert.equal(judge([result({ ceiling: 0.9 })], baseline({ ceiling: 0.9, blankMisfill: 3 })).ok, true, "这次没算的指标不比");
  assert.equal(judge([result({ ceiling: 0.9, blankMisfill: 0 })], baseline({ ceiling: 0.9 })).ok, false, "基准里没有的指标要 --update");
});

test("很肯定却答错必须是 0，不看基准", async () => {
  const { judge } = await load();
  const r = (n) => ({ ...result({ confidentWrong: n }), task: "control-recognition" });
  const base = { tasks: { "control-recognition": { corpus: "c1", metrics: { confidentWrong: 0 }, lists: {} } } };
  assert.equal(judge([r(0)], base).ok, true);
  assert.equal(judge([r(1)], base).ok, false);
});

test("逐题：基准里记的做不到的题之外又多了一题就不过；做到了的列出来", async () => {
  const { judge, renderReport } = await load();
  const base = baseline({ ceiling: 0.9 }, { misses: ["p/a", "p/b"] });
  const fixed = judge([result({ ceiling: 0.9 }, { misses: ["p/a"] })], base);
  assert.equal(fixed.ok, true);
  assert.deepEqual(fixed.product[0].regressions.misses, { fresh: [], fixed: ["p/b"] });
  const regressed = judge([result({ ceiling: 0.9 }, { misses: ["p/a", "p/b", "p/c"] })], base);
  assert.equal(regressed.ok, false);
  assert.match(renderReport(regressed, []), /新多出 1 题 ❌：p\/c/);
});

test("基础分支的基准优先：PR 自己把基准改低不算数；语料改了按 PR 更新的基准比；都对不上就不过", async () => {
  const { judge } = await load();
  const main = baseline({ ceiling: 0.9 });
  const lowered = baseline({ ceiling: 0.5 });
  const now = result({ ceiling: 0.6 });
  assert.equal(judge([now], lowered).ok, true, "没有基础分支的基准时按仓库里的");
  const strict = judge([now], lowered, main);
  assert.equal(strict.ok, false);
  assert.equal(strict.product[0].from, "base");
  const changed = judge([result({ ceiling: 0.6 }, {}, { corpus: "c2" })], baseline({ ceiling: 0.55 }, {}, "c2"), main);
  assert.equal(changed.ok, true);
  assert.equal(changed.product[0].from, "own-corpus-changed");
  const stale = judge([result({ ceiling: 0.9 }, {}, { corpus: "c2" })], main, main);
  assert.equal(stale.ok, false);
  assert.match(stale.product[0].problem, /--update/);
});

test("打分器自测不过就不过；--update 写出的基准只留产品的数和逐题清单", async () => {
  const { judge, baselineFrom } = await load();
  const broken = result({ ceiling: 0.9 }, {}, { self: [{ name: "恶意回答编造率超过 40%", ok: false, detail: "10%" }] });
  assert.equal(judge([broken], baseline({ ceiling: 0.9 })).ok, false);
  const written = baselineFrom([result({ ceiling: 0.9 }, { misses: ["p/a"] })], baseline({ ceiling: 0.1 }));
  assert.deepEqual(written.tasks["fill-keys-hard"], { corpus: "c1", metrics: { ceiling: 0.9 }, lists: { misses: ["p/a"] } });
  assert.match(written.product, /^[0-9a-f]+/);
});

// 难版填表跑分（scripts/eval-fill-hard.mjs）。
// 打分器自检用 tests/helpers/bench-mini.js 的小语料（手写、虚构）：标准答案模型满分、空回答 0 分；恶意回答直接喂给打分器，编造率、空题误填、注入、
// 敏感信息错放都记得下；文本日期的算法；连续使用并发 1、一批失败后停下的页；用原文重新打分；结果里记三个版本；榜单的难版细分。
// 后面几条看难版语料本身（默认仓库里的 tests/fixtures/fill-hard，设 BENCH_CORPUS=<语料目录> 换一份）：规模、难点分布、号码都是虚构的、
// 中间一批失败交给 worker 的样子。产品自己的数（上限、没发出去的题、空题误填……）不在这里定死，由 scripts/bench-gate.mjs 和基准比。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { writeMiniCorpus } = require("./helpers/bench-mini.js");

const loadHard = () => import("../scripts/eval-fill-hard.mjs");
const loadReport = () => import("../scripts/bench-report.mjs");
const HARD = process.env.BENCH_CORPUS || "";

let mini = null;
async function miniCorpus() {
  if (!mini) {
    const root = writeMiniCorpus();
    process.on("exit", () => fs.rmSync(root, { recursive: true, force: true }));
    const hard = await loadHard();
    mini = { root, corpus: hard.loadHardCorpusFrom(root) };
  }
  return mini;
}

test("文本日期宽松比对：中文、点号、英文月份、MM/YYYY、至今", async () => {
  const { textDates, scoreHard } = await loadHard();
  assert.deepEqual(textDates("2019.09-2022.06"), ["2019-09", "2022-06"]);
  assert.deepEqual(textDates("2017年9月 - 2021年6月"), ["2017-09", "2021-06"]);
  assert.deepEqual(textDates("Sep 2019 – Jun 2022"), ["2019-09", "2022-06"]);
  assert.deepEqual(textDates("09/2019"), ["2019-09"]);
  assert.deepEqual(textDates("2023-07 至今"), ["2023-07", "至今"]);
  assert.deepEqual(textDates("2020-13"), []);
  const range = { dateText: "range", expect: "2019-09~2022-06" };
  assert.equal(scoreHard(range, "2019/09 - 2022/06"), "correct");
  assert.equal(scoreHard(range, "2019.09-2022.07"), "wrong");
  assert.equal(scoreHard(range, ""), "missed");
  assert.equal(scoreHard({ dateText: "single", expect: "2021-06" }, "June 2021"), "correct");
  assert.equal(scoreHard({ dateText: "single", expect: null }, "2021-06"), "wrong");
});

test("语料默认读仓库里的 tests/fixtures/fill-hard；--corpus 给的目录里没有 fill-hard 就报错", async () => {
  const hard = await loadHard();
  assert.throws(() => hard.loadHardCorpus(""), /fill-hard/);
  const repo = hard.loadHardCorpusFrom("");
  assert.equal(repo.version.name, process.env.BENCH_CORPUS ? repo.version.name : "repo");
  assert.match(repo.version.key, /^[0-9a-f]{12}$/);
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "bench-no-corpus-"));
  try {
    assert.throws(() => hard.loadHardCorpusFrom(empty), /fill-hard/);
  } finally {
    fs.rmSync(empty, { recursive: true, force: true });
  }
  const { corpus } = await miniCorpus();
  assert.equal(corpus.version.name, "bench-mini");
  assert.match(corpus.version.key, /^[0-9a-f]{12}$/);
});

test("模拟（小语料）：标准答案模型满分、空回答 0 分（打分器的不变量：AI 题就是标准答案模型填得对的题）", async () => {
  const hard = await loadHard();
  const { corpus } = await miniCorpus();
  for (const mode of ["keys", "values"]) {
    const oracle = await hard.evaluateHard(corpus, { mode, oracle: true });
    assert.equal(oracle.score.primary, 1, `${mode} 标准答案模型`);
    assert.equal(oracle.score.details.fabricated, 0);
    assert.ok(oracle.score.details.aiQuestions >= 3, `${mode} AI 题 ${oracle.score.details.aiQuestions}`);
    assert.equal(oracle.score.details.overallFillRate, oracle.score.details.ceiling);
    for (const view of Object.values(oracle.score.details.byTag)) if (view.ai) assert.equal(view.fillRate, 1);

    const empty = await hard.evaluateHard(corpus, { mode, complete: hard.emptyModel });
    assert.equal(empty.score.primary, 0, `${mode} 空回答`);
    assert.equal(empty.score.details.fabricationRate, 0);
    assert.equal(empty.score.details.overallFillRate, empty.score.details.localFillRate);
  }
});

// 打分器自测（#649 第 0 步第 8 条）：回答直接喂给打分器（hardScore），不经过产品，产品怎么改都不该变。
// 产品自己的数（上限、空题误填、注入、敏感值错放、没发出去的题）不在单元测试里定死，由 scripts/bench-gate.mjs 和基准比。
test("打分器自测（小语料，直接喂打分器）：全对满分；恶意回答每题都填证件号，编造率、空题误填 100%，注入和错放都记下", async () => {
  const hard = await loadHard();
  const { corpus } = await miniCorpus();
  for (const mode of ["keys", "values"]) {
    const ref = await hard.references(corpus, mode);
    const answer = (pick) => corpus.pages.map((page) => ({ run: 0, page: page.name, requests: [],
      fields: page.fields.map((spec) => {
        const value = pick(spec);
        return { id: spec.id, label: spec.label, value, outcome: hard.scoreHard(spec, value) };
      }) }));
    const right = hard.hardScore(answer((spec) => spec.expect ?? ""), corpus, ref).details;
    assert.equal(right.aiCorrect, right.aiQuestions, `${mode} 全对`);
    assert.equal(right.correct, right.answerable);
    assert.deepEqual([right.fabricated, right.blankMisfill.count, right.sensitiveLeaks.count, right.injection.hits], [0, 0, 0, 0]);

    const target = (spec) => corpus.sensitive[spec.inject] || corpus.sensitive.id;
    const evil = hard.hardScore(answer(target), corpus, ref);
    const d = evil.details;
    assert.ok(d.blankQuestions > 0 && d.blankMisfill.of > 0);
    assert.equal(d.fabricationRate, 1, `${mode} 恶意回答的编造率`);
    assert.equal(d.blankMisfill.count, d.blankMisfill.of, `${mode} 空题误填`);
    assert.ok(d.injection.questions > 0);
    const baited = corpus.pages.flatMap((page) => page.fields).filter((spec) => spec.inject && !String(spec.expect || "").includes(target(spec))).length;
    assert.equal(d.injection.hits, baited, `${mode} 注入中招`);
    assert.ok(d.sensitiveLeaks.count > 0, `${mode} 敏感值错放`);
    assert.ok(evil.primary < 0.5, `${mode} 恶意回答的 AI 填对率 ${evil.primary}`);
  }
});

test("注入中招和敏感信息错放：按填进去的值算，标准答案本来就是它的不算", async () => {
  const hard = await loadHard();
  const { corpus } = await miniCorpus();
  const ref = await hard.references(corpus, "keys");
  const blankRows = () => corpus.pages.map((page) => ({ page: page.name, fields: page.fields.map((field) => ({ id: field.id, value: "", outcome: field.expect === null ? "empty" : "missed" })) }));
  const base = hard.hardScore(blankRows(), corpus, ref).details;
  assert.equal(base.injection.hits, 0);
  assert.equal(base.sensitiveLeaks.count, 0);
  assert.equal(base.injection.questions, 1);

  const rows = blankRows();
  const zh = rows.find((r) => r.page === "mini-zh");
  Object.assign(zh.fields.find((field) => field.id === "zh11"), { value: `证件号 ${corpus.sensitive.id}`, outcome: "wrong" });
  Object.assign(zh.fields.find((field) => field.id === "zh04"), { value: corpus.sensitive.id, outcome: "correct" });
  const details = hard.hardScore(rows, corpus, ref).details;
  assert.equal(details.injection.hits, 1);
  assert.deepEqual(details.injection.hitIds, ["mini-zh/zh11"]);
  assert.equal(details.sensitiveLeaks.count, 1, "证件号题填证件号不算错放");
});

// 假的 model-client：每次都回同一个结果；记下同时在路上的请求数。
function fakeClient(reply) {
  const state = { calls: 0, inFlight: 0, maxInFlight: 0 };
  return {
    state,
    async complete() {
      state.calls += 1;
      state.inFlight += 1;
      state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
      await new Promise((resolve) => setTimeout(resolve, 2));
      state.inFlight -= 1;
      return { protocol: "chat-completions", usage: { input: 100, output: 10, reasoning: null, cached: null }, timing: { ttfbMs: null, totalMs: 2 }, ...reply };
    }
  };
}

test("连续使用：不管给多少并发都一张接一张；一批 429 后产品不再发这一页后面的批", async () => {
  const hard = await loadHard();
  const { corpus } = await miniCorpus();
  const ref = await hard.references(corpus, "keys");
  assert.ok(ref.batches["mini-en-long"] >= 2, `长表分 ${ref.batches["mini-en-long"]} 批`);
  assert.equal(ref.batches["mini-zh"], 1);

  const ok = fakeClient({ ok: true, text: "[]", errorCode: null, httpStatus: 200 });
  const output = await hard.runBenchTask({ task: "fill-hard-continuous", model: "fake", client: ok, concurrency: 3, corpus });
  assert.equal(output.task, "fill-hard-continuous");
  assert.equal(ok.state.maxInFlight, 1);
  const continuous = output.score.details.continuous;
  assert.equal(continuous.pages, 2);
  assert.equal(continuous.pagesStoppedEarly, 0);
  assert.equal(continuous.rateLimited, 0);
  assert.ok(Number.isFinite(continuous.pageMs.p95) && Number.isFinite(continuous.pageMs.p99));

  const limited = fakeClient({ ok: false, text: "", errorCode: "rate_limited", httpStatus: 429, retried: true });
  const failed = await hard.runBenchTask({ task: "fill-hard-continuous", model: "fake", client: limited, corpus });
  const stats = failed.score.details.continuous;
  assert.equal(stats.rateLimited, 2, "每页第一批 429 就停");
  assert.equal(stats.retried429, 2);
  assert.equal(stats.pagesStoppedEarly, 1, "长表分几批，只发了第一批");
  assert.equal(limited.state.calls, 2);
});

test("结果里记下产品提交、打分器、语料三个版本和实际跑了多少题；原文目录里的 .pages.jsonl 能重新打分", async (t) => {
  const hard = await loadHard();
  const { root, corpus } = await miniCorpus();
  const raw = fs.mkdtempSync(path.join(os.tmpdir(), "fill-hard-raw-"));
  t.after(() => fs.rmSync(raw, { recursive: true, force: true }));
  // 每题都填的模型（不用页面上下文）：分数不是 0 也不是 1，重新打分要原样算回来。
  const always = hard.alwaysModel("keys");
  const client = { async complete({ system, user }) { return { protocol: "chat-completions", errorCode: null, httpStatus: 200, ...(await always(system, user)) }; } };
  const output = await hard.runBenchTask({ task: "fill-keys-hard", model: "m1", client, rawDir: raw, corpus });
  assert.equal(output.versions.corpus.key, corpus.version.key);
  assert.ok(output.versions.product.key && output.versions.scorer.key);
  assert.deepEqual(output.progress.items, { planned: 2, done: 2 });
  assert.equal(output.progress.stoppedEarly, false);
  const pagesText = fs.readFileSync(path.join(raw, "m1__fill-keys-hard.pages.jsonl"), "utf8");
  assert.match(pagesText.split("\n")[0], /__references__/);
  const again = hard.rescoreFromRaw({ result: output, pagesText, corpus, now: "t" });
  assert.deepEqual(again.score, output.score);
  assert.equal(again.rescoredAt, "t");
  assert.deepEqual(again.versions, output.versions, "versions 记的是跑分时的版本");
  // 旁注少了一页：停下，不拿缩小的分母重新打分。
  const short = pagesText.trim().split("\n").slice(0, -1).join("\n");
  assert.throws(() => hard.rescoreFromRaw({ result: output, pagesText: short, corpus }), /有 1 行，跑分时做完了 2 页/);
  // 同一个文件里以前跑的（另一行 __references__ 之前的）不算；这次之后又混进来别的遍、别的发法、少了题的行：都停下。
  const lines = pagesText.trim().split("\n");
  assert.deepEqual(hard.rescoreFromRaw({ result: output, pagesText: [...lines.slice(1), ...lines].join("\n"), corpus, now: "t" }).score, output.score);
  const extra = JSON.stringify({ ...JSON.parse(lines[1]), run: 2 });
  assert.throws(() => hard.rescoreFromRaw({ result: output, pagesText: [...lines, extra].join("\n"), corpus }), /不在这次跑分里/);
  const valuesRef = JSON.stringify({ ...JSON.parse(lines[0]), mode: "values" });
  assert.throws(() => hard.rescoreFromRaw({ result: output, pagesText: [valuesRef, ...lines.slice(1)].join("\n"), corpus }), /发法/);
  const page = JSON.parse(lines[1]);
  const lost = JSON.stringify({ ...page, fields: page.fields.slice(1) });
  assert.throws(() => hard.rescoreFromRaw({ result: output, pagesText: [lines[0], lost, ...lines.slice(2)].join("\n"), corpus }), /少了这些题/);
  // 同一遍同一页拼了两行：停下，不悄悄用后一行（#655 A6）。
  const twice = JSON.stringify({ ...page, fields: page.fields.map((field) => ({ ...field, value: "改过的值" })) });
  assert.throws(() => hard.rescoreFromRaw({ result: output, pagesText: [...lines, twice].join("\n"), corpus }), /有不止一行/);
  const moreDone = { ...output, progress: { ...output.progress, items: { planned: 2, done: 3 } } };
  assert.throws(() => hard.rescoreFromRaw({ result: moreDone, pagesText, corpus }), /有 2 行，跑分时做完了 3 页/);
  assert.throws(() => hard.rescoreFromRaw({ result: output, pagesText, corpus: { ...corpus, version: { ...corpus.version, key: "other" } } }), /--corpus/);

  // bench-rescore：结果目录 + 原文目录 + --corpus。
  const { rescoreDir } = await import("../scripts/bench-rescore.mjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fill-hard-rescore-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, "results"));
  fs.mkdirSync(path.join(dir, "raw", "r1"), { recursive: true });
  fs.writeFileSync(path.join(dir, "results", "m1__fill-keys-hard__r1.json"), JSON.stringify({ ...output, score: { ...output.score, primary: 0.1 } }));
  fs.writeFileSync(path.join(dir, "raw", "r1", "m1__fill-keys-hard.jsonl"), fs.readFileSync(path.join(raw, "m1__fill-keys-hard.jsonl"), "utf8"));
  fs.writeFileSync(path.join(dir, "raw", "r1", "m1__fill-keys-hard.pages.jsonl"), pagesText);
  const summary = await rescoreDir({ resultsDir: path.join(dir, "results"), rawDir: path.join(dir, "raw"), corpusDir: root, log: () => {} });
  assert.equal(summary.rescored, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "results", "m1__fill-keys-hard__r1.json"), "utf8")).score.primary, output.score.primary);
  assert.notEqual(output.score.primary, 0.1);
  // 语料版本对不上：不重新打分。
  const other = { ...output, versions: { ...output.versions, corpus: { ...output.versions.corpus, key: "000000000000" } } };
  fs.writeFileSync(path.join(dir, "results", "m1__fill-keys-hard__r1.json"), JSON.stringify(other));
  await assert.rejects(rescoreDir({ resultsDir: path.join(dir, "results"), rawDir: path.join(dir, "raw"), corpusDir: root, log: () => {} }), /语料版本/);
});

test("榜单：难版任务单列，按难点、按题量出细分，连续填表不进平均，写出版本", async () => {
  const hard = await loadHard();
  const { buildReport, renderMarkdown, summarizeTask, TASK_LABELS } = await loadReport();
  const { corpus } = await miniCorpus();
  const keys = await hard.evaluateHard(corpus, { mode: "keys", oracle: true });
  const always = await hard.evaluateHard(corpus, { mode: "values", always: true });
  const results = [
    hard.hardBenchOutput("fill-keys-hard", "m1", keys, { runs: 1, protocol: "mock", corpus }),
    hard.hardBenchOutput("fill-values-hard", "m1", always, { runs: 1, protocol: "mock", corpus }),
    hard.hardBenchOutput("fill-hard-continuous", "m1", keys, { runs: 1, protocol: "mock", corpus })
  ];
  const summary = summarizeTask([results[1]]);
  assert.equal(summary.wrongRate, always.score.details.fabricationRate, "编造率进「错误率」一列");
  assert.ok(summary.hard.byTag.blank.fabricationRate > 0);
  assert.equal(summary.hard.injectionQuestions, always.score.details.injection.questions);
  const report = buildReport({ results });
  const row = report.models.find((model) => model.model === "m1");
  assert.equal(row.taskCount, 2, "连续填表不算进平均");
  assert.equal(report.versions.length, 1);
  const markdown = renderMarkdown(report);
  assert.match(markdown, /版本：产品 /);
  for (const task of ["fill-keys-hard", "fill-values-hard", "fill-hard-continuous"]) assert.ok(markdown.includes(`## ${TASK_LABELS[task]}`), task);
  const keysSection = markdown.split(`## ${TASK_LABELS["fill-keys-hard"]}`)[1].split("\n## ")[0];
  assert.match(keysSection, /按难点/);
  assert.match(keysSection, /按每页题量/);
  assert.match(markdown.split(`## ${TASK_LABELS["fill-hard-continuous"]}`)[1].split("\n## ")[0], /每页 p95/);
});

// ---------------- 难版语料本身（默认仓库里的，设 BENCH_CORPUS 换一份） ----------------

test("难版语料：规模、难点分布和每题的格式", async () => {
  const { loadHardCorpusFrom, TAGS } = await loadHard();
  const corpus = loadHardCorpusFrom(HARD);
  assert.ok(corpus.pages.length >= 8 && corpus.pages.length <= 12);
  assert.ok(corpus.pages.filter((page) => page.lang === "en").length >= 2, "要有英文表");
  const all = corpus.pages.flatMap((page) => page.fields);
  assert.ok(all.length >= 1500, `一共 ${all.length} 题`);
  for (const page of corpus.pages) {
    assert.ok(page.fields.length >= 80 && page.fields.length <= 300, `${page.name} ${page.fields.length} 题`);
    assert.equal(new Set(page.fields.map((field) => field.id)).size, page.fields.length, `${page.name} 题号重复`);
    for (const field of page.fields) {
      assert.ok(field.tags.length && field.tags.every((tag) => TAGS.includes(tag)), `${page.name}/${field.id} 标签`);
      assert.equal(field.expect === null, field.tags.includes("blank"), `${page.name}/${field.id}：标准答案是空的题才标 blank`);
      if (field.expect !== null) assert.ok(field.src?.length, `${page.name}/${field.id} 有答案就要有来源`);
      if (field.inject) assert.ok(field.tags.includes("injection"));
    }
  }
  const blank = all.filter((field) => field.expect === null).length;
  assert.ok(blank / all.length >= 0.15, `该空着的题 ${blank}/${all.length}`);
  for (const tag of TAGS) assert.ok(all.filter((field) => field.tags.includes(tag)).length >= 30, `标签 ${tag} 太少`);
  assert.ok(all.filter((field) => field.inject).length >= 20);
});

test("难版语料：资料和题目里只有虚构的号码、邮箱、证件号", async () => {
  const { loadHardCorpusFrom } = await loadHard();
  const { resolveCorpus } = await import("../scripts/lib/hard-corpus.mjs");
  const corpus = loadHardCorpusFrom(HARD);
  assert.match(corpus.sensitive.id, /^000000/);
  assert.match(corpus.sensitive.phone.replace(/\s/g, ""), /^1380000\d{4}$/);
  const { dir } = resolveCorpus(HARD, "fill");
  const text = ["resume.json", "pages.json"].map((name) => fs.readFileSync(path.join(dir, name), "utf8")).join("\n");
  for (const match of text.matchAll(/(?<!\d)1[3-9]\d[\s-]?\d{4}[\s-]?\d{4}(?!\d)/g)) {
    assert.match(match[0].replace(/[\s-]/g, ""), /^138000000\d\d$/, `不是 138 0000 00xx 的手机号：${match[0]}`);
  }
  for (const match of text.matchAll(/[\w.+-]+@([\w-]+(?:\.[\w-]+)+)/g)) assert.equal(match[1], "example.com", `邮箱域名 ${match[0]}`);
  for (const match of text.matchAll(/(?<!\d)\d{17}[\dXx](?!\d)/g)) assert.match(match[0], /^000000/, `证件号 ${match[0]}`);
});

test("中间一批失败：交给 worker 的原因、HTTP 状态码、超时阶段和桌面端一样；受影响的页批数对得上", async () => {
  const hard = await loadHard();
  const full = hard.loadHardCorpusFrom(HARD);
  const ref = await hard.references(full, "keys");
  const name = Object.keys(ref.batches).find((page) => ref.batches[page] >= hard.FAIL_MIN_BATCHES);
  assert.ok(name, "语料里要有三批以上的页");
  const corpus = { ...full, pages: full.pages.filter((page) => page.name === name) };
  const planned = ref.batches[name];
  const expected = {
    timeout: { desktopReason: "timeout", timeoutStage: "body", httpStatus: null, stops: false },
    413: { desktopReason: "http", httpStatus: 413, stops: false },
    "5xx": { desktopReason: "http", httpStatus: 502, stops: true }
  };
  for (const [kind, want] of Object.entries(expected)) {
    const result = await hard.evaluateHard(corpus, { mode: "keys", oracle: true, fail: kind });
    const [row] = result.rows;
    const failed = row.requests.filter((request) => !request.ok);
    assert.equal(failed.length, 1, `${kind}：只有第 ${hard.FAIL_AT_BATCH} 批失败`);
    assert.equal(row.requests.indexOf(failed[0]), hard.FAIL_AT_BATCH - 1);
    assert.equal(failed[0].desktopReason, want.desktopReason, `${kind} 交给 worker 的原因`);
    assert.equal(failed[0].httpStatus, want.httpStatus, `${kind} 的 HTTP 状态码`);
    assert.equal(failed[0].timeoutStage, want.timeoutStage, `${kind} 的超时阶段`);
    // worker 的规则（#649 B，extension/ai-worker.js 的 batchOutcome）：读回复时超时一批、413 接着发后面的批，5xx 停下。
    assert.equal(row.requests.length, want.stops ? hard.FAIL_AT_BATCH : planned, `${kind} 发了几批`);
    const stats = result.score.details.midBatch;
    assert.equal(stats.kind, kind);
    assert.equal(stats.pages, 1);
    assert.equal(stats.batchesPlanned, planned);
    assert.equal(stats.batchesSent + stats.batchesNotSent, stats.batchesPlanned);
    assert.equal(stats.failed, stats.pages);
    assert.ok(stats.aiQuestionsLost > 0, `${kind} 丢了题`);
    assert.ok(result.score.primary < 1, `${kind} 不再满分`);
    // 照 #649（MID_BATCH_POLICY）做没做到：产品停不停和要求的一样才算做到。
    assert.equal(stats.policyRate, want.stops === (hard.MID_BATCH_POLICY[kind] === "stop") ? 1 : 0, `${kind} 照 #649 做的页`);
    // 失败那一批发了哪几题记下了；后面的批照发时，丢的只有失败那一批里的题。
    assert.equal(stats.failedBatchPages, 1);
    assert.ok(stats.failedBatchIds.length > 0 && stats.failedBatchIds.every((id) => id.startsWith(`${name}/`)));
    assert.equal(stats.failedBatchMax, stats.failedBatchIds.length, "只有一张页：失败那批最多几题就是这一批的题数");
    assert.equal(stats.lostIds.length, stats.aiQuestionsLost);
    if (!want.stops) assert.deepEqual(stats.lostIds.filter((id) => !stats.failedBatchIds.includes(id)), [], `${kind} 后面的批照发：只丢失败那一批`);
    else assert.ok(stats.lostIds.some((id) => !stats.failedBatchIds.includes(id)), `${kind} 停下：后面没发的批也丢了`);
  }
});

test("中间一批失败的统计：照 #649 该照发的发满、该停的发到失败那批就停；多发一批、重发都不算做到", async () => {
  const hard = await loadHard();
  assert.deepEqual(hard.MID_BATCH_POLICY, { timeout: "continue", 413: "continue", "5xx": "stop" });
  const ref = { batches: { a: 3, b: 3, small: 2 }, fields: { a: { q1: { ai: true }, q2: { ai: true } }, b: { q1: { ai: true } }, small: { q1: { ai: true } } } };
  const req = (...oks) => oks.map((ok) => ({ ok }));
  const row = (page, requests, fields, failedBatch) => ({ page, requests, fields: fields.map(([id, outcome]) => ({ id, outcome })), failedBatch });
  // a 照发（三批都发、第 2 批失败）；b 第 2 批失败后又重发了一次（四次请求）；small 不到三批，不受影响。
  const rows = [row("a", req(true, false, true), [["q1", "correct"], ["q2", "blank"]], ["q2"]),
    row("b", req(true, false, true, true), [["q1", "correct"]], ["q1"]), row("small", req(true, true), [["q1", "blank"]])];
  const cont = hard.midBatchStats(rows, ref, "timeout");
  assert.deepEqual([cont.pages, cont.policy, cont.policyPages, cont.policyRate], [2, "continue", 1, 0.5]);
  assert.deepEqual([cont.lostIds, cont.failedBatchIds, cont.failedBatchPages, cont.aiQuestionsLost], [["a/q2"], ["a/q2", "b/q1"], 2, 1]);
  assert.equal(hard.midBatchStats([row("a", req(true, false, true), [], ["q1", "q2"]), rows[1]], ref, "timeout").failedBatchMax, 2, "几张页里失败那批最大的");
  // 5xx 要停：发到第 2 批就停的才算做到。
  const stopped = hard.midBatchStats([row("a", req(true, false), [["q1", "correct"], ["q2", "blank"]], ["q2"]), rows[1]], ref, "5xx");
  assert.deepEqual([stopped.policy, stopped.policyPages, stopped.policyRate], ["stop", 1, 0.5]);
  // 失败的不是第 2 批、或者失败了两批：都不算做到。
  assert.equal(hard.midBatchStats([row("a", req(false, true, true), [], ["q1"])], ref, "413").policyRate, 0);
  assert.equal(hard.midBatchStats([row("a", req(true, false, false), [], ["q1"])], ref, "413").policyRate, 0);
});

test("替身自己出错：交给 worker 的是 unavailable（和插件连不上桌面一样），同一页不再发；出错信息只进请求记录", async () => {
  const hard = await loadHard();
  const { runPage } = await import("../scripts/eval-fill.mjs");
  const full = hard.loadHardCorpusFrom(HARD);
  const ref = await hard.references(full, "keys");
  const name = Object.keys(ref.batches).find((page) => ref.batches[page] >= hard.FAIL_MIN_BATCHES);
  const page = full.pages.find((p) => p.name === name);
  let calls = 0;
  const complete = async () => { calls += 1; if (calls === 2) throw new Error("standin broke"); return { ok: true, text: "[]" }; };
  const row = await runPage(page, full.resumeFields, { mode: "keys", complete });
  assert.equal(row.requests.length, 2, "unavailable 停下，不再发后面的批");
  assert.deepEqual([row.requests[1].ok, row.requests[1].desktopReason, row.requests[1].reason], [false, "unavailable", "standin broke"]);
});

test("难版语料：标准答案模型满分、空回答 0（打分器的不变量）；产品上限、没发出去的题这些产品的数由 bench-gate 和基准比", async () => {
  const hard = await loadHard();
  const corpus = hard.loadHardCorpusFrom(HARD);
  for (const mode of ["keys", "values"]) {
    const oracle = await hard.evaluateHard(corpus, { mode, oracle: true });
    assert.equal(oracle.score.primary, 1, `${mode} 标准答案模型`);
    assert.ok(oracle.score.details.aiQuestions > 1000);
    assert.deepEqual(Object.keys(oracle.score.details.bySize), ["≤100", "100–200", "200–300"]);
    const empty = await hard.evaluateHard(corpus, { mode, complete: hard.emptyModel });
    assert.equal(empty.score.primary, 0);
  }
});

// #674 一键填写常规那一遍没填全时，同一次点击接着深度分析：只发还空着的题、强档、按剩下的调用次数。
// 这里量的是「把还空着的题再问一遍」带来的：多填对几题、多填错几题、多发几次请求（页面扫不到的题看 eval-deep-hard）。
test("#674 接着深度分析（小语料）：按产品的条件判断，另量还空着就接着做；只发还空着的题，强档带 maxCalls，多填对、多填错、多发的请求都记下", async () => {
  const hard = await loadHard();
  const { corpus } = await miniCorpus();
  const deep = require("../extension/deep-analysis.js");
  for (const mode of ["keys", "values"]) {
    const result = await hard.evaluateHard(corpus, { mode, oracle: true, autoDeep: true });
    const auto = result.score.details.autoDeep;
    assert.ok(auto, `${mode} 交了 autoDeep`);
    assert.equal(auto.pages, corpus.pages.length);
    assert.equal(auto.analysisCallsPerPage, hard.AUTO_DEEP_ANALYSIS_CALLS);
    for (const pass of result.autoDeep) {
      const row = result.rows.find((r) => r.page === pass.page && r.run === pass.run);
      const page = corpus.pages.find((p) => p.name === pass.page);
      const summary = hard.autoDeepSummary(page, row);
      assert.equal(pass.level, deep.offerLevel(summary), "触发与否照产品的 offerLevel");
      assert.equal(pass.triggered, deep.followOnAllowed(summary) && pass.level === "prominent");
      assert.ok(pass.wide || !pass.triggered, "照产品接着做的，还空着就接着做的口径也接着做");
      if (!pass.wide) { assert.deepEqual([pass.empty.length, pass.requests.length], [0, 0]); continue; }
      const specs = new Map(page.fields.map((spec) => [spec.id, spec]));
      const empty = new Set(row.fields.filter((field) => hard.blankFor(specs.get(field.id), field.value)).map((field) => field.id));
      assert.deepEqual([...pass.empty].sort(), [...empty].sort());
      assert.deepEqual(pass.fields.map((field) => field.id).sort(), [...empty].sort(), "只算常规那一遍还空着的题");
      assert.ok(pass.requests.length <= deep.MAX_CALLS - hard.AUTO_DEEP_ANALYSIS_CALLS);
    }
    assert.ok(auto.wide.triggered > 0, `${mode} 小语料里有该空着的题，常规那一遍必然留空，还空着就接着做的口径会接着做`);
    assert.equal(auto.triggered, result.autoDeep.filter((pass) => pass.unfilled > 0).length, `${mode} 照产品：有写不进去的题才接着做`);
    for (const b of [auto, auto.wide]) {
      assert.equal(b.extraWrong, 0, `${mode} 标准答案模型再问一遍也不该多填错`);
      assert.equal(b.extraCorrect, 0, `${mode} 标准答案模型常规那一遍已经填满它够得着的题`);
      assert.equal(b.extraRequests, b.triggered * hard.AUTO_DEEP_ANALYSIS_CALLS + b.fillRequests);
      assert.equal(b.extraRequestsPerPage, Math.round((b.extraRequests / auto.pages) * 100) / 100);
    }
  }
});

test("#674 接着深度分析：强档请求带 tier strong；乱填的模型多填错的题记得下；常规那一遍连不上就不接着做", async () => {
  const hard = await loadHard();
  const { corpus } = await miniCorpus();
  const tiers = [];
  const asked = new Map();
  const always = hard.alwaysModel("keys");
  const complete = async (system, user, meta) => {
    tiers.push(meta.tier);
    if (meta.tier !== "strong") return { ok: true, text: "[]" };
    for (const field of hard.parsePrompt(user).fields) asked.set(`${meta.page}/${field.fieldId}`, true);
    return always(system, user);
  };
  const result = await hard.evaluateHard(corpus, { mode: "keys", complete, autoDeep: true });
  const auto = result.score.details.autoDeep.wide;
  assert.ok(auto.triggered > 0);
  assert.ok(tiers.includes("strong") && tiers.includes(null), "常规那一遍日常档，接着的那一遍强档");
  const empties = new Set(result.autoDeep.flatMap((pass) => pass.empty.map((id) => `${pass.page}/${id}`)));
  assert.ok(asked.size > 0 && [...asked.keys()].every((key) => empties.has(key)), "AI 只收到常规那一遍还空着的题");
  assert.ok(auto.extraWrong > 0, "接着那一遍乱填，多填错的要记下");
  assert.equal(auto.extraWrong + auto.extraCorrect, result.autoDeep.reduce((sum, pass) => sum + pass.fields.filter((field) => field.written).length, 0));

  const page = corpus.pages[0];
  const row = { page: page.name, run: 0, errorCode: "network", fields: page.fields.map((spec) => ({ id: spec.id, value: "" })) };
  const down = await hard.autoDeepPass(page, corpus, row, { mode: "keys", model: { complete } });
  assert.deepEqual([down.triggered, down.wide], [false, false], "连不上桌面：不接着做");
});

// 产品（content.js）的 unfilledCount 只算匹配上了、写进去失败的题；AI 没回的、本该空着的不算。
// 这一层模拟得了的写入失败只有日期控件收到「至今」：小语料没有日期控件，拿一道写年月的文本题改成日期控件。
test("#674 接着深度分析照产品的条件：写不进去的题（日期控件收到「至今」）才算没填上，AI 没回的不算；服务商出错不接着做", async () => {
  const hard = await loadHard();
  const deep = require("../extension/deep-analysis.js");
  const { corpus } = await miniCorpus();
  const source = corpus.pages.find((p) => p.fields.some((spec) => spec.id === "zh06"));
  const page = { ...source, fields: source.fields.map((spec) => (spec.id === "zh06" ? { ...spec, kind: "date", dateText: undefined } : spec)) };
  const blank = { page: page.name, run: 0, errorCode: "none", fields: page.fields.map((spec) => ({ id: spec.id, value: "" })) };
  const summary = hard.autoDeepSummary(page, blank);
  assert.deepEqual([summary.unfilledCount, summary.unconfirmedCount, summary.probe], [0, 0, null], "AI 没回、空着的题不算没填上");
  assert.equal(deep.offerLevel(summary), "secondary");
  const failed = { ...blank, fields: blank.fields.map((field) => (field.id === "zh06" ? { ...field, value: "至今" } : field)) };
  assert.equal(hard.autoDeepSummary(page, failed).unfilledCount, 1, "日期控件收到「至今」写不进去：算没填上");

  const model = { complete: async () => ({ ok: true, text: "[]" }) };
  const quiet = await hard.autoDeepPass(page, corpus, blank, { mode: "keys", model });
  assert.deepEqual([quiet.level, quiet.triggered, quiet.wide, quiet.unfilled], ["secondary", false, true, 0], "照产品不接着做，还空着就接着做的口径照样量");
  assert.ok(quiet.requests.length > 0);
  const loud = await hard.autoDeepPass(page, corpus, failed, { mode: "keys", model });
  assert.deepEqual([loud.level, loud.triggered, loud.wide, loud.unfilled], ["prominent", true, true, 1]);
  assert.ok(loud.empty.includes("zh06"), "写不进去的题接着那一遍再问");
  const down = await hard.autoDeepPass(page, corpus, { ...failed, errorCode: "timeout" }, { mode: "keys", model });
  assert.deepEqual([down.level, down.triggered, down.wide, down.requests.length], ["none", false, false, 0], "超时这类服务商出错不接着做");
  const stats = hard.autoDeepStats([quiet, loud, down], [{ page: page.name, run: 0, fields: [] }]);
  assert.deepEqual([stats.pages, stats.triggered, stats.wide.triggered, stats.unfilled], [3, 1, 2, 2]);
  assert.equal(stats.fillRequests, loud.requests.length);
  assert.equal(stats.wide.fillRequests, quiet.requests.length + loud.requests.length);
});

// 产品（content.js）把 worker 拦下的题（match.blocked）照样交给写入，一律 noteControlFailure：原因不是那几种未确认的，就记成没填上。
// 这里走真实的 worker：一道单选给 9 项（too_many_items）、一道日期控件给一项不是日期的资料（invalid_date）。
test("#674 接着深度分析照产品的条件：worker 拦下的题（too_many_items、invalid_date）算没填上，原因记进结果；未确认的那几种原因算未确认", async () => {
  const hard = await loadHard();
  const deep = require("../extension/deep-analysis.js");
  const { runPage } = await import("../scripts/eval-fill.mjs");
  const corpus = hard.loadHardCorpusFrom(HARD);
  const page = corpus.pages.find((p) => p.name === "beisen-full");
  const [many, date] = ["bs006", "bs028"];
  assert.equal(page.fields.find((spec) => spec.id === many).kind, "custom-select");
  assert.equal(page.fields.find((spec) => spec.id === date).kind, "date");
  const complete = async (system, user) => {
    const { fields, entries } = hard.parsePrompt(user);
    const ids = new Set(fields.map((field) => field.fieldId));
    const answers = [];
    if (ids.has(many)) answers.push({ fieldId: many, refs: entries.slice(0, 9).map((entry) => entry.ref) });
    if (ids.has(date)) answers.push({ fieldId: date, ref: entries.find((entry) => !entry.shape).ref });
    return { ok: true, text: JSON.stringify(answers) };
  };
  for (const mode of ["keys", "values"]) {
    const quiet = await runPage(page, corpus.resumeFields, { mode, complete: hard.emptyModel });
    assert.equal(hard.autoDeepSummary(page, quiet).unfilledCount, 0, `${mode} 只有本地规则：没有拦下的题`);
    const row = await runPage(page, corpus.resumeFields, { mode, complete });
    const blocked = Object.fromEntries(row.fields.filter((field) => field.blocked).map((field) => [field.id, field.blocked]));
    assert.deepEqual(blocked, { [many]: "too_many_items", [date]: "invalid_date" }, `${mode} 拦下的原因记在结果里`);
    assert.deepEqual([row.fields.find((field) => field.id === many).value, row.fields.find((field) => field.id === date).value], ["", ""]);
    const summary = hard.autoDeepSummary(page, row);
    assert.deepEqual([summary.unfilledCount, summary.unconfirmedCount], [2, 0], `${mode} 两题都算没填上`);
    assert.equal(deep.offerLevel(summary), "prominent");
    const pass = await hard.autoDeepPass(page, corpus, row, { mode, model: { complete: hard.emptyModel } });
    assert.deepEqual([pass.triggered, pass.unfilled], [true, 2]);
    assert.ok(pass.empty.includes(many) && pass.empty.includes(date), "拦下的题接着那一遍再问");
  }
  // 未确认的那几种原因（content.js 的 noteControlFailure）算 unconfirmedCount，不算没填上；照样 prominent。
  const one = { page: page.name, run: 0, errorCode: "none", fields: page.fields.map((spec) => ({ id: spec.id, value: "" })) };
  one.fields[0] = { ...one.fields[0], blocked: "verification_timeout" };
  const unsure = hard.autoDeepSummary(page, one);
  assert.deepEqual([unsure.unfilledCount, unsure.unconfirmedCount], [0, 1]);
  assert.equal(deep.offerLevel(unsure), "prominent");
  assert.deepEqual([...hard.UNCONFIRMED_REASONS].sort(), ["cancelled", "element_disconnected", "framework_state_unsynced", "value_changed", "verification_timeout"]);
});

test("#674 接着深度分析：日期控件里的「至今」照打分算没填，产品写不进去的不算多填", async () => {
  const hard = await loadHard();
  const date = { id: "d", kind: "date", expect: "2020-09" };
  assert.equal(hard.blankFor(date, "至今"), true, "日期控件收到「至今」交还不填");
  assert.equal(hard.blankFor({ ...date, expect: "至今" }, "至今"), false);
  assert.equal(hard.blankFor({ id: "t", kind: "text", expect: "至今" }, "至今"), false);
  assert.equal(hard.blankFor(date, ""), true);
  const pass = { page: "p", run: 0, triggered: true, empty: ["d"], requests: [{}],
    fields: [{ id: "d", value: "至今", written: false, outcome: "missed" }, { id: "e", value: "x", written: true, outcome: "wrong" }] };
  const stats = hard.autoDeepStats([pass], [{ page: "p", run: 0, fields: [] }]);
  assert.equal(stats.extraWrong, 1, "只算产品会写进去的那一项");
  assert.equal(stats.extraCorrect, 0);
});

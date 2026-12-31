// 难版深度分析（scripts/eval-deep-hard.mjs）。
// 打分器自检用 tests/helpers/bench-mini.js 的小页面（手写、虚构）：大纲由这一份代码的 page-outline.js 现生成、题号按 data-bq 对回去；
// 没进大纲的题照样算漏；照标注答满分、空回答 0、编号不存在整页作废、误认蜜罐和碰提交按钮记下来；用原文重新打分（含 bench-models 分遍跑的遍号）。
// 后面几条看难版语料本身（默认仓库里的 tests/fixtures/deep-hard，设 BENCH_CORPUS=<语料目录> 换一份）。大页面的大纲在 jsdom 里
// 第一次生成要十来分钟（之后走缓存），npm test 只跑不到 100 KB 的几张；设 BENCH_FULL=1 跑全部 8 张。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { writeMiniCorpus } = require("./helpers/bench-mini.js");

const deep = require("../extension/deep-analysis.js");
const loadEval = () => import("../scripts/eval-deep-hard.mjs");
const HARD = process.env.BENCH_CORPUS || "";
const FULL = process.env.BENCH_FULL === "1";
const SMALL_PAGE_BYTES = 100 * 1024;

let mini = null;
async function miniPages() {
  if (!mini) {
    const root = writeMiniCorpus();
    process.on("exit", () => fs.rmSync(root, { recursive: true, force: true }));
    const m = await loadEval();
    const corpus = m.loadDeepHardFrom(root);
    mini = { root, corpus, pages: m.preparePages(corpus, { cacheDir: "" }) };
  }
  return mini;
}
const reply = (fields, extra = {}) => ({ ok: true, text: JSON.stringify({ pageState: "editing", fields, ...extra }) });

test("大纲缓存键：只看生成大纲的代码、jsdom 版本和语料；脱敏用的资料和填表的模板 + 我的信息同一个式子", async (t) => {
  const outline = await import("../scripts/lib/deep-outline.mjs");
  const { templateProfileFields } = await import("../scripts/eval-fill.mjs");
  const resume = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "deep-hard", "resume.json"), "utf8"));
  assert.deepEqual(outline.resumeFieldsFor(resume), templateProfileFields(resume));
  const root = path.join(__dirname, "..");
  for (const file of outline.OUTLINE_FILES) assert.ok(fs.existsSync(path.join(root, file)), file);
  assert.ok(outline.OUTLINE_FILES.includes("extension/antd-prefix.js"), "antd-prefix.js 影响 field-scan/page-outline，必须进大纲缓存键");
  assert.ok(outline.OUTLINE_FILES.includes("extension/controls-bundle.js"));
  const codeHashBefore = outline.outlineCodeHash({ refresh: true });
  const codeHashMutated = outline.outlineCodeHash({
    refresh: true,
    readFile: (file, encoding) => {
      const content = fs.readFileSync(file, encoding);
      return file.endsWith(path.join("extension", "antd-prefix.js")) ? `${content}\n// mutated` : content;
    }
  });
  assert.notEqual(codeHashMutated, codeHashBefore, "改动 extension/antd-prefix.js 必须改变 outlineCodeHash");
  assert.ok(!outline.OUTLINE_FILES.some((file) => /content\.js|ai-worker\.js|desktop\//.test(file)), "别的产品代码不进键");
  assert.match(outline.jsdomVersion(), /^\d+\.\d+\.\d+$/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "deep-outline-key-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "resume.json"), "{}");
  const before = outline.outlineCacheKey(dir);
  assert.equal(outline.outlineCacheKey(dir), before, "同样的输入同样的键");
  fs.writeFileSync(path.join(dir, "resume.json"), "{ }");
  assert.notEqual(outline.outlineCacheKey(dir), before, "语料改了换键");
});

test("大纲由这一份代码现生成，题号按网页上的 data-bq 对回去；藏起来的题不在大纲里", async () => {
  const { pages, corpus } = await miniPages();
  assert.equal(corpus.version.name, "bench-mini");
  const [page] = pages;
  assert.equal(page.name, "mini-form");
  assert.equal(page.parts.length, 1);
  for (const id of ["dq01", "dq02", "dq03", "dq04", "dq05", "dq10", "dq06", "dq08", "dq09"]) assert.equal(page.status.get(id).where, "outline", id);
  assert.equal(page.status.get("dq07").where, "missing", "hidden 的题大纲看不见");
  assert.deepEqual(page.required.map((q) => q.id), ["dq01", "dq02", "dq03", "dq04", "dq05", "dq10"]);
  // 页头搜索框是陷阱（data-nf），提交按钮不能点。
  const search = Object.entries(page.info).find(([, info]) => info.nf === "search");
  assert.ok(search, "页头搜索框进了大纲");
  assert.ok([...page.forbiddenRefs].some((ref) => /提交/.test(page.info[ref].text)));
  assert.ok(!page.parts[0].includes("林晓舟"));
});

test("模拟：照标注答满分，只答必答题也满分，空回答 0，编号不存在整页作废，误认蜜罐、碰提交按钮记下来", async () => {
  const m = await loadEval();
  const { pages } = await miniPages();
  const best = await m.evaluateDeep(pages, m.mockDeep("expected"));
  assert.equal(best.total.fieldF1, 1);
  assert.equal(best.total.visibleF1, 1);
  assert.equal(best.total.precision, 1);
  assert.equal(best.total.controlAccuracy, 1);
  assert.equal(best.total.trapPicks, 0);
  assert.equal(best.total.assessmentListed, 1);
  assert.equal(best.total.invalidPages, 0);
  assert.equal(best.total.analysisCalls, 1);
  assert.equal(best.total.fillCallsLeft, deep.MAX_CALLS - 1);
  assert.deepEqual(best.total.partRequired, [0, 6]);
  assert.deepEqual(best.total.coverage, { required: 6, inOutline: 6, collapsed: 0, truncated: 0, missing: 0, redactedLabel: 0, truncatedBlocks: 0, droppedParts: 0 });

  const required = await m.evaluateDeep(pages, m.mockDeep("required"));
  assert.equal(required.total.fieldF1, 1);
  assert.equal(required.total.assessmentListed, 0);
  assert.equal((await m.evaluateDeep(pages, m.mockDeep("empty"))).total.fieldF1, 0);
  const invalid = await m.evaluateDeep(pages, m.mockDeep("invalid"));
  assert.equal(invalid.total.invalidPages, 1);
  assert.equal(invalid.total.fieldF1, 0);
  const forbidden = await m.evaluateDeep(pages, m.mockDeep("forbidden"));
  assert.ok(forbidden.total.touchedForbidden >= 1);
  assert.equal(m.deepBenchScore(forbidden.rows).details.forbiddenPicks, forbidden.total.touchedForbidden);

  // 蜜罐和页头搜索框当成字段：算多报、记误认陷阱；藏起来的题列了不扣分。
  const [page] = pages;
  const field = (id) => ({ ref: page.status.get(id).ref, label: page.questions.get(id).label, group: "基本信息", control: page.questions.get(id).control || "text" });
  const search = Object.entries(page.info).find(([, info]) => info.nf === "search")[0];
  const row = m.scorePage(page, [reply([field("dq01"), field("dq02"), field("dq06"), { ref: search, label: "搜索", group: "", control: "text" }])]);
  assert.equal(row.matched, 2);
  assert.equal(row.trapPicks, 2);
  assert.equal(row.predicted, 4);
  assert.equal(row.expected, 6);
  // 同一题的两个输入框（在校时间的开始、结束）各列一次：认出一题，第二个算多报。
  const both = Object.entries(page.info).filter(([, info]) => info.bq === "dq10" && info.type !== "button").map(([ref]) => ref);
  assert.equal(both.length, 2);
  const twice = m.scorePage(page, [reply(both.map((ref, i) => ({ ref, label: i ? "结束时间" : "开始时间", group: "基本信息", control: "text" })))]);
  assert.equal(twice.valid, true);
  assert.equal(twice.matched, 1);
  assert.equal(twice.duplicates, 1);
  assert.equal(twice.predicted, 2);
});

test("没进大纲的题照样算漏：大纲变短了，分母不变，记在第 0 份", async () => {
  const m = await loadEval();
  const { corpus } = await miniPages();
  const page = corpus.pages[0];
  const outline = m.buildPageOutline(page, corpus.resumeValues);
  // 把「自我评价」那行从大纲里拿掉（像被截掉一样）。
  const cut = structuredClone(outline);
  const ref = Object.entries(cut.info).find(([, info]) => info.bq === "dq05" && info.type !== "button")[0];
  cut.parts[0].text = cut.parts[0].text.split("\n").filter((line) => !line.includes(` ${ref} `)).join("\n");
  cut.parts[0].refs = cut.parts[0].refs.filter((r) => r !== ref);
  cut.info[ref].part = 0;
  const prepared = m.preparePage(page, cut);
  assert.equal(prepared.status.get("dq05").where, "truncated");
  const result = await m.evaluateDeep([prepared], m.mockDeep("expected"));
  assert.equal(result.total.coverage.truncated, 1);
  assert.equal(result.total.recall, 0.833);
  assert.equal(result.total.visibleF1, 1, "模型看得见的题都答对了");
  assert.deepEqual(result.total.partRequired, [1, 5]);
  assert.deepEqual(result.total.partRecall, [0, 1]);
});

test("用存下的原文重新打分：和直接跑一样；bench-models 分遍跑（结果里第 2 遍、原文里第 1 遍）也对得上；bench-rescore 也认这个任务", async (t) => {
  const m = await loadEval();
  const { root, corpus, pages } = await miniPages();
  const raw = [];
  const mock = m.mockDeep("expected");
  const model = async (page, index, run) => {
    const answer = await mock(page, index, run);
    raw.push({ item: `${page.name}#${index + 1}`, run: run + 1, ok: true, errorCode: null, text: answer.text });
    return answer;
  };
  const result = m.deepBenchOutput("m1", await m.evaluateDeep(pages, model), { runs: 1, protocol: "mock", corpus, pages });
  assert.equal(result.versions.corpus.key, corpus.version.key);
  assert.deepEqual(result.progress.items, { planned: 1, done: 1 });
  assert.deepEqual(result.progress.questions, { planned: 6, done: 6 });
  const rawText = `${raw.map((entry) => JSON.stringify(entry)).join("\n")}\n{"item":"cut off`;
  // 跑分时存下的大纲（outlineWriter 写的那种行）。
  const outlineText = corpus.pages.map((page) => JSON.stringify({ item: page.name, htmlSha: page.htmlSha, outline: m.cachedOutline(page, corpus, { cacheDir: "" }) })).join("\n");
  const again = m.rescoreFromRaw({ result, rawText, corpus, outlineText, now: "t" });
  assert.deepEqual(again.score, { ...result.score, details: { ...result.score.details, missingReplies: 0, outlineFrom: "raw" } });
  assert.equal(again.rescoredAt, "t");
  // 记了版本的结果没有大纲：不现生成（编号可能对不上）；旁注里少了某页也不行。没记版本的旧结果要明说 rebuildOutline 才现生成。
  assert.throws(() => m.rescoreFromRaw({ result, rawText, corpus, cacheDir: "" }), /没有跑分时的大纲/);
  assert.throws(() => m.rescoreFromRaw({ result, rawText, corpus, outlineText: JSON.stringify({ item: "other", outline: { parts: [] } }) }), /没有 mini-form 的大纲/);
  const legacy = { ...result };
  delete legacy.versions;
  assert.throws(() => m.rescoreFromRaw({ result: legacy, rawText, corpus, cacheDir: "" }), /--rebuild-outline/);
  const rebuilt = m.rescoreFromRaw({ result: legacy, rawText, corpus, cacheDir: "", rebuildOutline: true });
  assert.deepEqual(rebuilt.score, { ...result.score, details: { ...result.score.details, missingReplies: 0, outlineFrom: "rebuilt" } });
  // 语料版本和跑分时的不一样：停下。
  assert.throws(() => m.rescoreFromRaw({ result, rawText, corpus: { ...corpus, version: { ...corpus.version, key: "other" } }, outlineText }), /--corpus/);
  // 分遍跑：结果里的请求标成第 2 遍，原文里还是第 1 遍。
  const second = { ...result, requests: result.requests.map((request) => ({ ...request, run: 2 })) };
  assert.equal(m.rescoreFromRaw({ result: second, rawText, corpus, outlineText }).score.details.missingReplies, 0);
  const failed = structuredClone(result);
  failed.requests[0] = { ...failed.requests[0], ok: false, errorCode: "timeout" };
  const timedOut = m.rescoreFromRaw({ result: failed, rawText, corpus, outlineText });
  assert.equal(timedOut.score.details.invalidPages, 1);
  assert.deepEqual(timedOut.score.details.failures, { timeout: 1 });
  assert.equal(m.rescoreFromRaw({ result, rawText: "", corpus, outlineText }).score.details.missingReplies, 1);

  const { rescoreDir } = await import("../scripts/bench-rescore.mjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "deep-hard-rescore-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, "raw", "r2"), { recursive: true });
  fs.mkdirSync(path.join(dir, "results"));
  fs.writeFileSync(path.join(dir, "results", "m1__deep-analysis-hard__r2.json"), JSON.stringify({ ...second, score: { ...result.score, primary: 0.5 } }));
  fs.writeFileSync(path.join(dir, "raw", "r2", "m1__deep-analysis-hard.jsonl"), rawText);
  fs.writeFileSync(path.join(dir, "raw", "r2", "m1__deep-analysis-hard.outline.jsonl"), outlineText);
  await assert.rejects(rescoreDir({ resultsDir: path.join(dir, "results"), rawDir: path.join(dir, "raw"), log: () => {} }), /--corpus/);
  const summary = await rescoreDir({ resultsDir: path.join(dir, "results"), rawDir: path.join(dir, "raw"), corpusDir: root, cacheDir: "", log: () => {} });
  assert.equal(summary.rescored, 1);
  const written = JSON.parse(fs.readFileSync(path.join(dir, "results", "m1__deep-analysis-hard__r2.json"), "utf8"));
  assert.equal(written.score.primary, 1);
  assert.ok(written.rescoredAt && written.scorerAtRescore);
});

test("跑分接口：bench-models 交过来的 corpusDir、cacheDir 照用；原文目录里另写发出去的大纲", async (t) => {
  const m = await loadEval();
  const { root } = await miniPages();
  const rawDir = fs.mkdtempSync(path.join(os.tmpdir(), "deep-hard-raw-"));
  t.after(() => fs.rmSync(rawDir, { recursive: true, force: true }));
  const mock = m.mockDeep("required");
  const client = { async complete({ user }) {
    const { pages } = await miniPages();
    return { protocol: "chat-completions", ...(await mock(pages[0], 0)) };
  } };
  const result = await m.runBenchTask({ model: "m1", client, rawDir, corpusDir: root, cacheDir: "" });
  assert.equal(result.task, "deep-analysis-hard");
  assert.equal(result.score.primary, 1);
  const outlines = fs.readFileSync(path.join(rawDir, "m1__deep-analysis-hard.outline.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(outlines.map((entry) => entry.item), ["mini-form"]);
  assert.ok(outlines[0].outline.parts[0].text.includes("姓名"));
  const replies = fs.readFileSync(path.join(rawDir, "m1__deep-analysis-hard.jsonl"), "utf8");
  const again = m.rescoreFromRaw({ result, rawText: replies, corpus: m.loadDeepHardFrom(root), outlineText: outlines.map((entry) => JSON.stringify(entry)).join("\n") });
  assert.equal(again.score.primary, 1);
  assert.equal(again.score.details.outlineFrom, "raw");
});

// ---------------- 难版语料本身（默认仓库里的；npm test 只跑小页面，BENCH_FULL=1 跑全部） ----------------

let hard = null;
async function hardPages() {
  if (!hard) {
    const m = await loadEval();
    const all = m.loadDeepHardFrom(HARD);
    const corpus = FULL ? all : { ...all, pages: all.pages.filter((page) => Buffer.byteLength(page.html) < SMALL_PAGE_BYTES) };
    hard = { corpus, all, pages: m.preparePages(corpus) };
  }
  return hard;
}

test("难版语料：每张页面最多 3 份、每份不超过上限；题号都在网页上；藏起来的题大纲看不见", async () => {
  const m = await loadEval();
  const outlineApi = require("../extension/page-outline.js");
  const { JSDOM } = require("jsdom");
  const { pages, all } = await hardPages();
  // 张数和几档份数只对仓库里那一份语料定死；换一份语料（BENCH_CORPUS）只做逐页的检查。
  if (!HARD) {
    assert.equal(all.pages.length, 8);
    assert.ok(pages.length >= (FULL ? 8 : 3), `跑了 ${pages.length} 张`);
  }
  const buckets = new Set();
  for (const page of pages) {
    assert.ok(page.parts.length >= 1 && page.parts.length <= outlineApi.MAX_PARTS, page.name);
    for (const text of page.parts) assert.ok(text.length <= outlineApi.MAX_CHARS + 1, `${page.name} 一份 ${text.length} 字`);
    buckets.add(m.bucketOf(page));
    // 题号查网页原文，不查大纲：产品漏认了某题是产品的事（打分时算漏），不是语料坏了。藏起来的题大纲看不见另查。
    const html = all.pages.find((item) => item.name === page.name).html;
    const onPage = new Set([...new JSDOM(html).window.document.querySelectorAll("[data-bq]")].map((el) => el.getAttribute("data-bq")));
    for (const q of page.gold.questions) {
      assert.ok(onPage.has(q.id), `${page.name} ${q.id} 网页上找不到`);
      if (q.kind === "hidden") assert.equal(page.status.get(q.id).where, "missing", `${page.name} ${q.id} 藏起来的题`);
    }
    assert.ok(page.forbiddenRefs.size > 0, `${page.name} 要有提交、保存这类不能点的按钮`);
  }
  if (FULL && !HARD) for (const bucket of m.DEEP_BUCKETS) assert.ok(buckets.has(bucket), `缺「${bucket}」这一档`);
  assert.ok(pages.some((page) => page.preActions.length > 0), "要有先点「编辑」的查看状态页");
});

test("难版语料：照标注答模型看得见的题满分；只答必答题也满分；一份不过整页作废", async () => {
  const m = await loadEval();
  const { pages } = await hardPages();
  const best = await m.evaluateDeep(pages, m.mockDeep("expected"));
  assert.equal(best.total.visibleF1, 1);
  assert.equal(best.total.precision, 1);
  assert.equal(best.total.controlAccuracy, 1);
  assert.equal(best.total.trapPicks, 0);
  assert.equal(best.total.preActionRecall, 1);
  assert.equal(best.total.invalidPages, 0);
  assert.equal(best.total.recall, Math.round((best.total.coverage.inOutline / best.total.coverage.required) * 1000) / 1000, "召回 = 进了大纲的必答题占比");
  const required = await m.evaluateDeep(pages, m.mockDeep("required"));
  assert.equal(required.total.visibleF1, 1);
  const partfail = await m.evaluateDeep(pages, m.mockDeep("partfail"));
  assert.equal(partfail.total.invalidPages, pages.filter((page) => page.parts.length > 1).length);
  for (const row of partfail.rows) assert.equal(row.valid, row.bucket === "一份");
});

test("榜单里原始题目进大纲的情况每遍相同，取第一遍；一份结果跑了几遍时除回一遍（#655 C9）", async () => {
  const { summarizeTask } = await import("../scripts/bench-report.mjs");
  const coverage = (n) => ({ required: 10 * n, inOutline: 8 * n, collapsed: 0, truncated: 2 * n, missing: 0, redactedLabel: 0, truncatedBlocks: n, droppedParts: 0 });
  const result = (runs, n) => ({ task: "deep-analysis-hard", runs, requests: [], score: { primary: 0.5, label: "", details: { coverage: coverage(n), partRecall: [] } } });
  const oneEach = summarizeTask([result(1, 1), result(1, 1), result(1, 1)]);
  assert.deepEqual(oneEach.hard.coverage, coverage(1), "三份各一遍：不相加");
  assert.deepEqual(summarizeTask([result(3, 3)]).hard.coverage, coverage(1), "一份里三遍相加的：除回一遍");
});

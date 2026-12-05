// 简历文件评测（scripts/eval-resume-files.mjs，跑分任务 resume-parse-files）。
// 打分器自检用 tests/helpers/bench-mini.js 的一份小简历（手写、虚构的「提取好的文字」，不跑提取）：模拟模型满分 / 0 分、产品拦下的不发、
// 部首码位、阅读顺序、用原文重新打分、结果里记三个版本、接进跑分和榜单。全部用模拟模型或假的 OpenCode，不调真实模型。
// 装了 desktop/node_modules 再多跑几条：用这一份代码现提取 18 份文件（默认仓库里的 tests/fixtures/resume-files，设 BENCH_CORPUS 换一份）；
// 另设 RESUME_FILES_REFERENCE=<存下的提取文字目录>（extract-resume-files.mjs --write 写的）再和那一份逐份比。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");
const { env, fakeOpenCode, chatReply, json } = require("./helpers/fake-opencode.js");
const { writeMiniCorpus, miniFileInputs, FILE_EXPECTED } = require("./helpers/bench-mini.js");

const ROOT = path.join(__dirname, "..");
const SCRIPT = path.join(ROOT, "scripts", "eval-resume-files.mjs");
const load = () => import(pathToFileURL(SCRIPT).href);
const loadRadicals = () => import(pathToFileURL(path.join(ROOT, "scripts", "lib", "resume-files", "radicals.mjs")).href);
const HARD = process.env.BENCH_CORPUS || "";

function tempDir(t, prefix = "resume-files-test-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// 小语料：01-mini 是正常的一份；02-long 超过整份 20 万字上限（产品拦下）；03-scan 提取不出字（产品报错）。
async function miniFiles(t) {
  const m = await load();
  const root = writeMiniCorpus(t);
  const dir = path.join(root, "resume-files");
  const inputs = miniFileInputs();
  const base = inputs.get("01-mini");
  for (const [id, text, outcome] of [["02-long", `${base.text}\n${"示例项目经历描述。".repeat(25000)}`, "too_long"], ["03-scan", "", "extract_error"]]) {
    fs.writeFileSync(path.join(dir, `${id}.expected.json`), JSON.stringify({ ...FILE_EXPECTED, id, file: `${id}.pdf` }));
    inputs.set(id, { info: { ...base.info, id, file: `${id}.pdf`, outcome, chars: [...text].length, userChars: [...text].length + 200,
      error: outcome === "extract_error" ? "这是扫描版 PDF，提取不出文字" : null }, text, ocrText: null });
  }
  const version = { name: "bench-mini", version: "test", key: "0123456789ab" };
  const corpus = await m.loadCorpus(dir, { inputs, version });
  return { m, root, dir, inputs, version, corpus, byId: (id) => corpus.find((item) => item.id === id) };
}

test("语料默认读仓库里的 tests/fixtures/resume-files；--corpus 给的目录里没有就报错", async (t) => {
  const m = await load();
  await assert.rejects(m.loadCorpus(""), /resume-files/);
  const { resolveCorpus } = await import("../scripts/lib/hard-corpus.mjs");
  const { dir } = resolveCorpus("", "files");
  if (!process.env.BENCH_CORPUS) assert.equal(dir, path.join(ROOT, "tests", "fixtures", "resume-files"));
  const empty = tempDir(t, "resume-files-none-");
  assert.throws(() => resolveCorpus(path.join(empty, "nothing"), "files"), /不存在/);
});

test("模拟：照能拿到的事实答满分，空回答 0；产品拦下的（超过 20 万字、提取不出字）不发，端到端算 0", async (t) => {
  const { m, corpus, byId } = await miniFiles(t);
  assert.equal(byId("01-mini").blocked, null);
  assert.equal(byId("01-mini").ceiling, 1);
  assert.equal(byId("02-long").blocked, "INPUT_TOO_LONG");
  assert.equal(byId("03-scan").blocked, "EXTRACT_ERROR");
  const full = await m.runEval({ corpus, mock: "expected" });
  assert.equal(full.task, "resume-parse-files");
  assert.equal(full.score.primary, 1);
  const d = full.score.details;
  assert.equal(d.precision, 1);
  assert.equal(d.recall, 1);
  assert.equal(d.entryAccuracy, 1);
  assert.deepEqual(full.requests.map((r) => r.item), ["01-mini"]);
  assert.deepEqual(d.blocked, [{ id: "02-long", reason: "INPUT_TOO_LONG" }, { id: "03-scan", reason: "EXTRACT_ERROR" }]);
  assert.equal(d.items["02-long"].endToEndRecall, 0);
  assert.ok(Math.abs(d.endToEndRecall - 1 / 3) < 0.01, `端到端召回 ${d.endToEndRecall}`);
  assert.deepEqual(full.versions.corpus, { name: "bench-mini", version: "test", key: "0123456789ab" });
  assert.deepEqual(full.progress.items, { planned: 1, done: 1 });
  const empty = await m.runEval({ corpus, mock: "empty" });
  assert.equal(empty.score.primary, 0);
  assert.equal(empty.score.details.endToEndRecall, 0);
  assert.deepEqual(m.selectItems(corpus, "01,03").map((item) => item.id), ["01-mini", "03-scan"]);
  assert.throws(() => m.selectItems(corpus, "99"), /99/);
});

test("部首码位：打分前换回常用汉字，照抄部首不扣分，另记个数", async (t) => {
  const { foldRadicals, countRadicals } = await loadRadicals();
  assert.equal(foldRadicals("⻢⻓⻘ ⽤⼾ ⻔⼾ ⾼级"), "马长青 用户 门户 高级");
  assert.equal(countRadicals("⻢⻓⻘ 马长青"), 3);
  const m = await load();
  const root = writeMiniCorpus(t);
  const inputs = miniFileInputs();
  const item = inputs.get("01-mini");
  inputs.set("01-mini", { ...item, text: item.text.replace("数据分析实习生", "数据分析实习⽣").replace("示例数据科技有限公司", "示例数据科技有限公司（⻓期）") });
  const [mini] = await m.loadCorpus(path.join(root, "resume-files"), { inputs });
  assert.equal(mini.sourceRadicals, 2);
  assert.match(mini.rawText, /实习⽣/, "发给模型的是提取出来的原样");
  assert.match(mini.text, /实习生/);
  const normal = m.mockReply("expected", mini);
  const copied = normal.replaceAll("实习生", "实习⽣");
  const a = m.scoreItem(mini, normal), b = m.scoreItem(mini, copied);
  assert.equal(m.rowF1(b.ceiling), m.rowF1(a.ceiling));
  assert.equal(a.radicalFields, 0);
  assert.ok(b.radicalFields >= 1);
  // JSON 里写成转义（⽣ 是「⽣」）的部首和直接写的一样处理。
  const escaped = normal.replaceAll("实习生", "实习\\u2f63");
  assert.ok(escaped.includes("\\u2f63"));
  const c = m.scoreItem(mini, escaped);
  assert.equal(m.rowF1(c.ceiling), m.rowF1(a.ceiling));
  assert.equal(c.radicalFields, b.radicalFields);
  // 失败的那次（哪怕这份一个够得着的事实都没有）记 0，不白拿满分。
  assert.equal(m.rowF1({ ok: false, tp: 0, fn: 0, fabricated: 0, wrong: 0, leaked: 0 }), 0);
  assert.equal(m.rowF1({ ok: true, tp: 0, fn: 0, fabricated: 0, wrong: 0, leaked: 0 }), 1);
});

test("和存下的提取文字逐份比：OCR 文字这次没出也算不一样；--skip-ocr 时不比 OCR，并记下没比的几份", async (t) => {
  const { compareExtraction } = await import(pathToFileURL(path.join(ROOT, "scripts", "extract-resume-files.mjs")).href);
  const dir = tempDir(t, "resume-files-compare-");
  fs.writeFileSync(path.join(dir, "11.txt"), "正文");
  fs.writeFileSync(path.join(dir, "11.ocr.txt"), "识别");
  const same = [{ info: { id: "11", ocr: {} }, text: "正文", ocrText: "识别" }];
  assert.deepEqual([...compareExtraction(same, dir)], []);
  const noOcr = [{ info: { id: "11", ocr: { failed: true, error: "坏了" } }, text: "正文", ocrText: null }];
  assert.match(compareExtraction(noOcr, dir)[0], /这次没有 OCR 文字（OCR 失败：坏了）/);
  const skipped = compareExtraction(noOcr, dir, { skipOcr: true });
  assert.deepEqual([...skipped], []);
  assert.deepEqual(skipped.skippedOcr, ["11"]);
});

test("阅读顺序：第二条经历的公司夹在第一条中间就算断开", async () => {
  const m = await load();
  const expected = { facts: [
    { id: "a.公司", value: "甲示例科技有限公司", entry: "work:0", anchor: true }, { id: "a.内容", value: "负责订单服务开发", entry: "work:0" },
    { id: "b.公司", value: "乙虚构网络有限公司", entry: "work:1", anchor: true }, { id: "b.内容", value: "负责库存系统重构", entry: "work:1" },
  ] };
  assert.deepEqual(m.readingOrder(expected, "甲示例科技有限公司\n负责订单服务开发\n乙虚构网络有限公司\n负责库存系统重构"), { checked: 2, intact: 2, broken: [], undetermined: [] });
  assert.deepEqual(m.readingOrder(expected, "甲示例科技有限公司\n乙虚构网络有限公司\n负责订单服务开发\n负责库存系统重构").broken, ["work:0", "work:1"]);
});

test("阅读顺序按 reachability 实际认到的写法（含 alt）找记号；记号不到两个的经历记成判断不了（#655 C8）", async () => {
  const m = await load();
  const expected = { facts: [
    { id: "a.公司", value: "甲示例科技股份公司", alt: ["甲示例科技"], entry: "work:0" }, { id: "a.内容", value: "负责订单服务开发", entry: "work:0" },
    { id: "b.公司", value: "乙虚构网络有限公司", entry: "work:1" }, { id: "b.内容", value: "负责库存系统重构", entry: "work:1" },
    { id: "c.学校", value: "丙示范大学", entry: "edu:0" }, { id: "c.学历", value: "本科", entry: "edu:0" },
  ] };
  // 甲公司在文字里只有 alt 的写法：照它定位，才看得出乙公司夹在甲的两项中间。
  const text = "甲示例科技\n乙虚构网络有限公司\n负责订单服务开发\n负责库存系统重构\n丙示范大学 本科";
  const reach = m.reachability(expected, text);
  assert.equal(reach.facts.find((f) => f.id === "a.公司").reachableValue, "甲示例科技");
  const order = m.readingOrder(expected, text, reach);
  assert.ok(order.broken.includes("work:0"), "按 alt 定位后甲公司这段被拆散");
  // 丙只有一个够长的记号（学历太短）：判断不了，单独记下，不悄悄跳过。
  assert.deepEqual(order.undetermined, ["edu:0"]);
  assert.equal(order.checked, 2);
});

test("接进跑分：产品的请求、照桌面流式发（#651），原文和发出去的提取文字都在原文目录；用原文重新打分和直接跑一样", async (t) => {
  const { m, corpus, dir, version, root } = await miniFiles(t);
  const { createModelClient } = await import("../scripts/lib/model-client.mjs");
  const item = corpus.find((c) => c.id === "01-mini");
  const fake = fakeOpenCode({ reply: () => chatReply(m.mockReply("expected", item), { prompt_tokens: 3000, completion_tokens: 1200 }) });
  const client = createModelClient({ env: env(), fetchImpl: fake.fetch });
  const raw = tempDir(t, "resume-files-raw-");
  const result = await m.runBenchTask({ model: "chat-model", client, rawDir: raw, corpus });
  assert.equal(result.score.primary, 1);
  assert.deepEqual(result.requests.map((r) => r.item), ["01-mini"]);
  const posts = fake.posts();
  assert.equal(posts.length, 1);
  assert.ok(posts[0].body.stream === true && posts[0].body.temperature === 0, "和 #651 以后的产品一样流式、温度 0");
  const rawText = fs.readFileSync(path.join(raw, "chat-model__resume-parse-files.jsonl"), "utf8");
  const inputsText = fs.readFileSync(path.join(raw, "chat-model__resume-parse-files.inputs.jsonl"), "utf8");
  assert.equal(inputsText.trim().split("\n").length, 3, "三份的提取文字都记下（拦下的也记）");
  const again = await m.rescoreFromRaw({ result, rawText, inputsText, dir, version, now: "t" });
  assert.deepEqual(again.score, { ...result.score, details: { ...result.score.details, missingReplies: 0 } });
  // 旁注少了一份（哪怕是被拦下、没发请求的）：停下，不拿缩小的分母重新打分。
  const lacking = inputsText.trim().split("\n").filter((line) => !line.includes('"item":"03-')).join("\n");
  assert.equal(lacking.split("\n").length, 2);
  await assert.rejects(m.rescoreFromRaw({ result, rawText, inputsText: lacking, dir, version }), /缺这几份的提取文字：03-/);
  // 语料版本不对、或者语料里少了被拦下那份的标准答案：停下。
  await assert.rejects(m.rescoreFromRaw({ result, rawText, inputsText, dir, version: { ...version, key: "other" } }), /--corpus/);
  const thin = tempDir(t, "resume-files-thin-");
  fs.cpSync(dir, thin, { recursive: true });
  const blockedExpected = fs.readdirSync(thin).find((name) => name.startsWith("03-") && name.endsWith(".expected.json"));
  fs.rmSync(path.join(thin, blockedExpected));
  await assert.rejects(m.rescoreFromRaw({ result, rawText, inputsText, dir: thin, version }), /语料里没有这几份：03-/);
  // bench-models 分遍跑：结果里第 2 遍，原文里第 1 遍。
  const second = { ...result, requests: result.requests.map((r) => ({ ...r, run: 2 })) };
  assert.equal((await m.rescoreFromRaw({ result: second, rawText, inputsText, dir, version })).score.details.missingReplies, 0);

  const { rescoreDir } = await import("../scripts/bench-rescore.mjs");
  const work = tempDir(t, "resume-files-rescore-");
  fs.mkdirSync(path.join(work, "results"));
  fs.mkdirSync(path.join(work, "raw", "r2"), { recursive: true });
  // 结果里记的语料版本要和 --corpus 的一样：小语料现算的版本。
  const { resolveCorpus } = await import("../scripts/lib/hard-corpus.mjs");
  const real = resolveCorpus(root, "files").version;
  fs.writeFileSync(path.join(work, "results", "chat-model__resume-parse-files__r2.json"),
    JSON.stringify({ ...second, versions: { ...second.versions, corpus: real }, score: { ...result.score, primary: 0.2 } }));
  fs.writeFileSync(path.join(work, "raw", "r2", "chat-model__resume-parse-files.jsonl"), rawText);
  fs.writeFileSync(path.join(work, "raw", "r2", "chat-model__resume-parse-files.inputs.jsonl"), inputsText);
  const summary = await rescoreDir({ resultsDir: path.join(work, "results"), rawDir: path.join(work, "raw"), corpusDir: root, log: () => {} });
  assert.equal(summary.rescored, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(work, "results", "chat-model__resume-parse-files__r2.json"), "utf8")).score.primary, 1);
});

test("同一个原文目录跑过两次：重新打分发现重复的键就拒绝，提示换一个新的 --raw-dir（#655 C13）", async (t) => {
  const { m, corpus, dir, version, root } = await miniFiles(t);
  const { createModelClient } = await import("../scripts/lib/model-client.mjs");
  const item = corpus.find((c) => c.id === "01-mini");
  // 第一次答满分，第二次答空：只认最后一行的话，第一次的结果会拿第二次的原文打成 0 分。
  let calls = 0;
  const fake = fakeOpenCode({ reply: () => chatReply(calls++ === 0 ? m.mockReply("expected", item) : "[]", { prompt_tokens: 3000, completion_tokens: 1200 }) });
  const client = createModelClient({ env: env(), fetchImpl: fake.fetch });
  const raw = tempDir(t, "resume-files-twice-");
  const first = await m.runBenchTask({ model: "chat-model", client, rawDir: raw, corpus });
  await m.runBenchTask({ model: "chat-model", client, rawDir: raw, corpus });
  assert.equal(first.score.primary, 1);
  const rawText = fs.readFileSync(path.join(raw, "chat-model__resume-parse-files.jsonl"), "utf8");
  const inputsText = fs.readFileSync(path.join(raw, "chat-model__resume-parse-files.inputs.jsonl"), "utf8");
  assert.equal(rawText.trim().split("\n").length, 2, "两次的原文追加在一起");
  await assert.rejects(m.rescoreFromRaw({ result: first, rawText, inputsText, dir, version }), /有不止一行[\s\S]*新的 --raw-dir/);
  // 只有原文重复、或者只有提取文字重复：一样拒绝。
  const once = rawText.trim().split("\n")[0] + "\n";
  const inputsOnce = inputsText.trim().split("\n").slice(0, 3).join("\n") + "\n";
  await assert.rejects(m.rescoreFromRaw({ result: first, rawText, inputsText: inputsOnce, dir, version }), /原文里第 1 遍的 01-mini 有不止一行[\s\S]*新的 --raw-dir/);
  await assert.rejects(m.rescoreFromRaw({ result: first, rawText: once, inputsText, dir, version }), /inputs\.jsonl 里 01-mini 的提取文字有不止一行[\s\S]*新的 --raw-dir/);
  assert.equal((await m.rescoreFromRaw({ result: first, rawText: once, inputsText: inputsOnce, dir, version })).score.primary, 1);

  // bench-rescore：目录里有一份原文重复，就一份都不改（不会前面的换了、后面的没换），报错写明是哪一份、怎么重跑（#663 CodeRabbit）。
  const { rescoreDir } = await import("../scripts/bench-rescore.mjs");
  const { resolveCorpus } = await import("../scripts/lib/hard-corpus.mjs");
  const stale = { ...first, versions: { ...first.versions, corpus: resolveCorpus(root, "files").version }, score: { ...first.score, primary: 0.2 } };
  const work = tempDir(t, "resume-files-rescore-dup-");
  fs.mkdirSync(path.join(work, "results"));
  for (const [run, raw] of [[1, once], [2, rawText]]) {
    fs.mkdirSync(path.join(work, "raw", `r${run}`), { recursive: true });
    fs.writeFileSync(path.join(work, "raw", `r${run}`, "chat-model__resume-parse-files.jsonl"), raw);
    fs.writeFileSync(path.join(work, "raw", `r${run}`, "chat-model__resume-parse-files.inputs.jsonl"), inputsOnce);
    fs.writeFileSync(path.join(work, "results", `chat-model__resume-parse-files__r${run}.json`),
      JSON.stringify({ ...stale, requests: stale.requests.map((r) => ({ ...r, run })) }));
  }
  await assert.rejects(rescoreDir({ resultsDir: path.join(work, "results"), rawDir: path.join(work, "raw"), corpusDir: root, log: () => {} }),
    /chat-model__resume-parse-files__r2\.json：原文里第 1 遍的 01-mini 有不止一行[\s\S]*--results-dir 也换新的[\s\S]*一份都没改/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(work, "results", "chat-model__resume-parse-files__r1.json"), "utf8")).score.primary, 0.2,
    "排在前面、本身没问题的 r1 也没改");
});

test("主指标逐份平均：先算每份的平均 F1 再对各份平均，多遍跑中途停下（各份回答数不一样）也不按回答数加权（#655 C15）", async (t) => {
  const { m, corpus, byId } = await miniFiles(t);
  const mini = byId("01-mini");
  const copy = { ...mini, id: "04-copy" };
  const files = [...corpus, copy];
  const full = (item) => m.scoreItem(item, m.mockReply("expected", item));
  const blank = (item) => m.scoreItem(item, "[]");
  assert.equal(m.rowF1(full(mini).ceiling), 1);
  assert.equal(m.rowF1(blank(copy).ceiling), 0);
  // 01-mini 跑完了两遍（都满分），04-copy 第二遍没跑到（第一遍 0 分）：各份一样重，(1 + 0) / 2；按回答数加权会是 2/3。
  const stopped = m.buildFilesScore(files, [
    { item: "01-mini", run: 1, rows: full(mini) }, { item: "04-copy", run: 1, rows: blank(copy) }, { item: "01-mini", run: 2, rows: full(mini) }
  ]);
  assert.equal(stopped.primary, 0.5);
  assert.deepEqual([stopped.details.items["01-mini"].f1, stopped.details.items["04-copy"].f1], [1, 0]);
  // 各份回答数一样时和对全部回答平均一样。
  const complete = m.buildFilesScore(files, [
    { item: "01-mini", run: 1, rows: full(mini) }, { item: "04-copy", run: 1, rows: blank(copy) },
    { item: "01-mini", run: 2, rows: full(mini) }, { item: "04-copy", run: 2, rows: full(copy) }
  ]);
  assert.equal(complete.primary, 0.75);
  // 一遍都没跑到的那份不算进来。
  assert.equal(m.buildFilesScore(files, [{ item: "01-mini", run: 1, rows: full(mini) }]).primary, 1);
});

test("命令行：真实模型要 --confirm-paid；--corpus 给的目录不存在就报错", (t) => {
  const bad = spawnSync(process.execPath, [SCRIPT, "--model", "x"], { cwd: ROOT, encoding: "utf8" });
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /confirm-paid/);
  const missing = path.join(tempDir(t), "nothing");
  const none = spawnSync(process.execPath, [SCRIPT, "--mock", "expected", "--corpus", missing], { cwd: ROOT, encoding: "utf8" });
  assert.notEqual(none.status, 0);
  assert.match(none.stderr, /不存在/);
});

test("the report gives resume-parse-files its own section with the ceiling and end-to-end columns", async () => {
  const { buildReport, renderMarkdown } = await import("../scripts/bench-report.mjs");
  const req = { item: "p", run: 1, ok: true, errorCode: null, httpStatus: 200, input: 3000, output: 1500, reasoning: null, cached: null, ttfbMs: null, totalMs: 20000 };
  const files = (run, primary, details) => ({ task: "resume-parse-files", model: "a", protocol: "chat-completions", runs: 1, at: "",
    score: { primary, label: "字段F1（对提取上限，逐份平均）", details: { wrongRate: 0.02, badFormatRate: 0, runsScored: 16, emptyResults: 0, entryAccuracy: 0.9,
      precision: 0.95, recall: 0.9, ...details } }, requests: [{ ...req, run }] });
  const extraction = { blocked: [{ id: "10", reason: "INPUT_TOO_LONG" }], radicalFacts: 5, readingOrder: { checked: 10, intact: 9, rate: 0.9 } };
  const report = buildReport({ results: [files(1, 0.9, { ceiling: 0.867, endToEndRecall: 0.7, endToEndF1: 0.75, radicalFields: 3, ...extraction }),
    files(2, 0.8, { ceiling: 0.867, endToEndRecall: 0.6, endToEndF1: 0.65, radicalFields: 1, ...extraction })] });
  const row = report.models[0].tasks["resume-parse-files"];
  assert.deepEqual([row.primary, row.ceiling, row.endToEndRecall, row.radicalFields], [0.85, 0.867, 0.65, 4]);
  // 被拒份数、含部首的事实是提取的结果，每遍一样，不相加。
  assert.deepEqual([row.endToEndF1, row.rejectedFiles, row.radicalFacts, row.readingOrder], [0.7, 1, 5, 0.9]);
  const markdown = renderMarkdown(report);
  assert.match(markdown.split("## 总榜")[1], /简历文件/);
  const section = markdown.split("## 简历文件")[1];
  assert.match(section, /\| 模型 \| 遍数 \| 主指标 \| 编造率 \| 条数全对 \| 格式错 \| 提取上限 \| 被拒份数 \| 端到端召回 \| 端到端 F1 \| 含部首的事实 \| 经历顺序 \| 照抄部首 \| 空结果 \| 召回 \|/);
  assert.match(section, /\| `a` \| 2 \| 85%（80%–90%） \| 2% \| 90% \| 0% \| 86\.7% \| 1 \| 65% \| 70% \| 5 \| 90% \| 4 \| 0\/32 \| 90% \|/);
  assert.match(section, /提取上限/);
});

// ---------------- 难版语料 + 产品提取（装了 desktop/node_modules 才跑） ----------------

async function needExtraction() {
  const { desktopDepsMissing } = await import("../scripts/lib/resume-files/product-extract.mjs");
  const missing = desktopDepsMissing();
  return missing.length ? `desktop/node_modules 里没有 ${missing.join("、")}（在 desktop 下 npm ci）` : false;
}

// 产品提取现在丢了什么（10 超长拦下、11 扫描件、15 页眉、18 没有 VML 备用的文本框……）是产品的数，写在语料 README 里，
// 不在单元测试里定死：bench-gate.mjs 和基准比（提取召回、F1 不降，被拒份数、含部首的事实不升；#649 第 0 步第 8 条）。
test("长简历分段流程：走产品分段与跨段合并去重，模拟模型、流式跑分与原文重算结果一致", async (t) => {
  const m = await load();
  const { createModelClient } = await import("../scripts/lib/model-client.mjs");
  const root = writeMiniCorpus(t);
  const dir = path.join(root, "resume-files");
  // 构造一份约 4.5 万字的简历：超过 2 万字分段阈值、小于 20 万字整份上限，含跨段重复页眉与多段工作经历。
  const longExpected = {
    id: "04-segmented",
    file: "04-segmented.pdf",
    format: "pdf",
    layout: "长简历",
    description: "分段测试简历",
    facts: [
      { id: "basic.姓名", group: "基本信息", key: "姓名", value: "林晓舟", exactKeys: ["姓名"] },
      { id: "basic.手机", group: "基本信息", key: "手机", value: "138 0000 0001", exactKeys: ["手机"] },
      { id: "edu0.学校", group: "教育背景", key: "教育1学校", value: "江城理工大学", entry: "education:0", anchor: true },
      { id: "edu0.学历", group: "教育背景", key: "教育1学历", value: "本科", entry: "education:0" },
      { id: "work0.公司", group: "工作经历", key: "工作1公司", value: "示例数据科技有限公司", entry: "work:0", anchor: true },
      { id: "work0.职位", group: "工作经历", key: "工作1职位", value: "后端工程师", entry: "work:0" },
      { id: "work1.公司", group: "工作经历", key: "工作2公司", value: "虚构云网络有限公司", entry: "work:1", anchor: true },
      { id: "work1.职位", group: "工作经历", key: "工作2职位", value: "高级工程师", entry: "work:1" },
    ],
  };
  const longText = [
    "林晓舟",
    "手机：138 0000 0001",
    "教育背景",
    `江城理工大学 本科 2018.09-2022.06 ${"参与课程设计与分布式实验。".repeat(1200)}`,
    "工作经历",
    `示例数据科技有限公司 后端工程师 2022.07-2024.06 ${"负责核心交易网关与清结算链路研发。".repeat(900)}`,
    "林晓舟 138 0000 0001",
    `虚构云网络有限公司 高级工程师 2024.07-至今 ${"主导多活容灾与存储引擎重构优化。".repeat(900)}`,
  ].join("\n");

  fs.writeFileSync(path.join(dir, "04-segmented.expected.json"), JSON.stringify(longExpected));
  const base = miniFileInputs().get("01-mini");
  const inputs = new Map([
    ["04-segmented", { info: { ...base.info, id: "04-segmented", file: "04-segmented.pdf", chars: [...longText].length, userChars: [...longText].length + 20 }, text: longText, ocrText: null }],
  ]);
  const version = { name: "bench-mini-seg", version: "test", key: "abcdef012345" };
  const corpus = await m.loadCorpus(dir, { inputs, version });
  const item = corpus[0];
  assert.equal(item.blocked, null);
  assert.equal(item.segmented, true);
  assert.ok(item.chunks.length >= 2, `期望分成多段，实际 ${item.chunks.length}`);

  // --mock expected 走产品分段和合并去重拿到满分
  const expectedRun = await m.runEval({ corpus, mock: "expected" });
  assert.equal(expectedRun.score.primary, 1);
  assert.equal(expectedRun.score.details.entryAccuracy, 1);
  assert.equal(expectedRun.requests.length, item.chunks.length);
  assert.deepEqual(expectedRun.requests.map((r) => r.item), item.chunks.map((_, i) => `04-segmented#${i + 1}`));

  // --mock empty 全部返回空数组得 0 分
  const emptyRun = await m.runEval({ corpus, mock: "empty" });
  assert.equal(emptyRun.score.primary, 0);
  assert.equal(emptyRun.score.details.emptyResults, 1);

  // 单段失败保留已成功分段：第 2 段失败时仍有部分召回
  const partial = m.scoreSegmentedReplies(item, [
    { ok: true, text: m.mockChunkReply("expected", item.chunks[0]) },
    { ok: false, text: "" },
    ...item.chunks.slice(2).map((chunk) => ({ ok: true, text: m.mockChunkReply("expected", chunk) })),
  ]);
  assert.equal(partial.ceiling.ok, true);
  assert.ok(partial.ceiling.tp > 0 && partial.ceiling.tp < partial.ceiling.facts);
  assert.equal(partial.segments.failed, 1);

  // 接入假 OpenCode 跑分并验证 rescoreFromRaw 能按分段原文还原同一分数
  let callIndex = 0;
  const fake = fakeOpenCode({
    reply: () => {
      const chunk = item.chunks[callIndex++];
      return chatReply(m.mockChunkReply("expected", chunk), { prompt_tokens: 1500, completion_tokens: 400 });
    },
  });
  const client = createModelClient({ env: env(), fetchImpl: fake.fetch });
  const raw = tempDir(t, "resume-files-seg-raw-");
  const bench = await m.runBenchTask({ model: "chat-model", client, rawDir: raw, corpus });
  assert.equal(bench.score.primary, 1);
  assert.equal(fake.posts().length, item.chunks.length);
  const rawText = fs.readFileSync(path.join(raw, "chat-model__resume-parse-files.jsonl"), "utf8");
  const inputsText = fs.readFileSync(path.join(raw, "chat-model__resume-parse-files.inputs.jsonl"), "utf8");
  const rescored = await m.rescoreFromRaw({ result: bench, rawText, inputsText, dir, version, now: "t" });
  assert.deepEqual(rescored.score, { ...bench.score, details: { ...bench.score.details, missingReplies: 0 } });

  // 致命错误（401 / 502）：复用产品 shouldStopRemainingSegments 停下后续段，请求数等于实际发出段数并记下未发段
  let fatalCall = 0;
  const fatalFake = fakeOpenCode({
    reply: () => {
      fatalCall += 1;
      if (fatalCall === 1) return chatReply(m.mockChunkReply("expected", item.chunks[0]), { prompt_tokens: 1500, completion_tokens: 400 });
      return json(401, { error: { message: "invalid api key" } });
    },
  });
  const fatalClient = createModelClient({ env: env(), fetchImpl: fatalFake.fetch });
  const fatalRaw = tempDir(t, "resume-files-seg-fatal-");
  const fatalBench = await m.runBenchTask({ model: "chat-model", client: fatalClient, rawDir: fatalRaw, corpus });
  assert.equal(fatalFake.posts().length, 2, "第 2 段 401 后立即停下，不发后续段");
  assert.equal(fatalBench.requests.length, 2);
  const expectedSkipped = item.chunks.slice(2).map((_, idx) => `04-segmented#${idx + 3}`);
  assert.deepEqual(fatalBench.score.details.items["04-segmented"].skippedSegments, expectedSkipped);
  const fatalRawText = fs.readFileSync(path.join(fatalRaw, "chat-model__resume-parse-files.jsonl"), "utf8");
  const fatalInputsText = fs.readFileSync(path.join(fatalRaw, "chat-model__resume-parse-files.inputs.jsonl"), "utf8");
  const fatalRescored = await m.rescoreFromRaw({ result: fatalBench, rawText: fatalRawText, inputsText: fatalInputsText, dir, version, now: "t" });
  assert.deepEqual(fatalRescored.score, { ...fatalBench.score, details: { ...fatalBench.score.details, missingReplies: 0 } });

  // 合并结果超过单次回复的 20 万字上限（但每段本身都没超）：不判成 AI_OUTPUT_TOO_LARGE 失败，照桌面端记为超过模板大小
  const bigSegReplies = item.chunks.map((chunk, idx) => {
    const baseFields = JSON.parse(m.mockChunkReply("expected", chunk));
    // 每段约 9 万字（低于单次 20 万字上限），3 段合并后超过 27 万字
    const filler = Array.from({ length: 45 }, (_, j) => ({
      group: `补充说明${idx + 1}`,
      key: `条目${j + 1}`,
      value: "参与课程设计与分布式实验。".repeat(160),
    }));
    const text = JSON.stringify([...baseFields, ...filler]);
    assert.ok([...text].length < 200_000, "单段回复本身低于 20 万字上限");
    return { ok: true, text };
  });
  const totalMergedChars = bigSegReplies.reduce((sum, r) => sum + [...r.text].length, 0);
  assert.ok(totalMergedChars > 200_000, "合并后超过 20 万字");
  const bigScored = m.scoreSegmentedReplies(item, bigSegReplies);
  assert.equal(bigScored.ceiling.ok, true);
  assert.equal(bigScored.ceiling.failure, null);
  assert.equal(bigScored.ceiling.overBytes, true);
  assert.equal(bigScored.full.overBytes, true);

  // 第 1、3 段成功且第 2 段失败时按原段号留空数组占位：第 3 段无锚点描述不并进第 1 段工作经历，独立成第 2 条工作经历。
  const gapScored = m.scoreSegmentedReplies(item, [
    {
      ok: true,
      text: JSON.stringify([
        { group: "工作经历", key: "工作1公司", value: "示例数据科技有限公司" },
        { group: "工作经历", key: "工作1职位", value: "后端工程师" },
      ]),
    },
    { ok: false, text: "" },
    {
      ok: true,
      text: JSON.stringify([
        { group: "工作经历", key: "工作1工作内容", value: "主导多活容灾与存储引擎重构优化" },
      ]),
    },
  ]);
  assert.equal(gapScored.ceiling.ok, true);
  assert.equal(gapScored.ceiling.entries.work.model, 2, "第 3 段无锚点内容不并进第 1 段，按原槽位保留为独立条目");
});

test("评测单段分支：原文含 CRLF 超 2 万字但归一后只有 1 段时，发给模型的是产品 chunks[0].text 且重算一致", async (t) => {
  const m = await load();
  const { createModelClient } = await import("../scripts/lib/model-client.mjs");
  const root = writeMiniCorpus(t);
  const dir = path.join(root, "resume-files");
  const crlfSingleExpected = {
    id: "05-crlf-single",
    file: "05-crlf-single.txt",
    format: "txt",
    layout: "单栏",
    description: "CRLF 归一单段测试",
    facts: [
      { id: "basic.姓名", group: "基本信息", key: "姓名", value: "林晓舟", exactKeys: ["姓名"] },
    ],
  };
  const crlfSingleText = [
    "林晓舟",
    ...Array.from({ length: 24 }, (_, i) => `项目${String(i + 1).padStart(2, "0")}：${"甲".repeat(827)}`),
  ].join("\r\n");
  assert.ok([...crlfSingleText].length > 20_000);
  assert.ok([...crlfSingleText.replace(/\r\n/g, "\n")].length <= 20_000);

  fs.writeFileSync(path.join(dir, "05-crlf-single.expected.json"), JSON.stringify(crlfSingleExpected));
  const base = miniFileInputs().get("01-mini");
  const inputs = new Map([
    ["05-crlf-single", { info: { ...base.info, id: "05-crlf-single", file: "05-crlf-single.txt", chars: [...crlfSingleText].length, userChars: [...crlfSingleText].length + 20 }, text: crlfSingleText, ocrText: null }],
  ]);
  const version = { name: "bench-mini-crlf", version: "test", key: "fedcba987654" };
  const corpus = await m.loadCorpus(dir, { inputs, version });
  const item = corpus[0];
  assert.equal(item.segmented, false);
  assert.equal(item.chunks.length, 1);
  assert.equal(item.chunks[0].text.includes("\r"), false);

  const fake = fakeOpenCode({
    reply: () => chatReply(JSON.stringify([{ group: "基本信息", key: "姓名", value: "林晓舟" }])),
  });
  const client = createModelClient({ env: env(), fetchImpl: fake.fetch });
  const raw = tempDir(t, "resume-files-crlf-single-");
  const bench = await m.runBenchTask({ model: "chat-model", client, rawDir: raw, corpus });
  assert.equal(bench.score.primary, 1);
  const sentUser = fake.posts()[0].body.messages.find((msg) => msg.role === "user").content;
  assert.equal(sentUser.includes("\r"), false, "单段发送时用产品归一后的 chunks[0].text");
  assert.ok(sentUser.endsWith(item.chunks[0].text));

  const rawText = fs.readFileSync(path.join(raw, "chat-model__resume-parse-files.jsonl"), "utf8");
  const inputsText = fs.readFileSync(path.join(raw, "chat-model__resume-parse-files.inputs.jsonl"), "utf8");
  const rescored = await m.rescoreFromRaw({ result: bench, rawText, inputsText, dir, version, now: "t" });
  assert.deepEqual(rescored.score, { ...bench.score, details: { ...bench.score.details, missingReplies: 0 } });
});

test("难版语料：用这一份代码现提取，18 份文件都有结果，09 与 10 号走产品分段合并且照能拿到的事实答满分", async (t) => {
  const why = await needExtraction();
  if (why) { t.skip(why); return; }
  const m = await load();
  const corpus = await m.loadCorpusFrom(HARD, { ocr: false });
  if (!HARD) assert.equal(corpus.filter((item) => !item.hypothetical).length, 18);
  for (const item of corpus) assert.ok(item.extraction.chars > 0 || item.blocked, `${item.id} 没提取出字却没被拦下`);
  if (!HARD) {
    for (const id of ["09-academic-near-limit", "10-academic-over-limit"]) {
      const longItem = corpus.find((item) => item.id === id);
      assert.ok(longItem, `缺少 ${id}`);
      assert.equal(longItem.blocked, null, `${id} 不应被单次请求上限拦下`);
      assert.equal(longItem.segmented, true, `${id} 应走产品分段流程`);
      assert.ok(longItem.chunks.length >= 2, `${id} 应分成多段`);
    }
  }
  const full = await m.runEval({ corpus, mock: "expected" });
  assert.equal(full.score.primary, 1);
  if (!HARD) {
    assert.equal(full.score.details.items["09-academic-near-limit"].f1, 1);
    assert.equal(full.score.details.items["10-academic-over-limit"].f1, 1);
    assert.equal(full.score.details.items["10-academic-over-limit"].overTemplateBytes, true);
  }
});

test("难版语料：提取结果和存下的一份一样（RESUME_FILES_REFERENCE；产品提取改了就会变：看 extract-resume-files.mjs --compare 指出的第一处不同）", async (t) => {
  const why = await needExtraction();
  if (why) { t.skip(why); return; }
  const reference = process.env.RESUME_FILES_REFERENCE || "";
  if (!reference || !fs.existsSync(reference)) { t.skip("要设 RESUME_FILES_REFERENCE=<extract-resume-files.mjs --write 写的目录>"); return; }
  const check = spawnSync(process.execPath, [path.join(ROOT, "scripts", "extract-resume-files.mjs"), ...(HARD ? ["--corpus", HARD] : []), "--compare", reference, "--skip-ocr"],
    { cwd: ROOT, encoding: "utf8", timeout: 300_000 });
  assert.equal(check.status, 0, `${check.stdout}\n${check.stderr}`);
  assert.match(check.stdout, /18 份文件的提取结果和 .* 一致/);
});

test("耗时估算按产品简历解析的总时限（#651 以后 600 秒）标「写不完」：120 秒以上、600 秒以内不标", async () => {
  const m = await import("../scripts/eval-resume-files.mjs");
  const { limitsFor } = await import("../scripts/lib/desktop-standin.mjs");
  assert.equal(m.RESUME_TOTAL_MS, limitsFor("resume").total);
  assert.equal(m.RESUME_TOTAL_MS, 600_000);
  for (const seconds of [121, 300, 600]) assert.equal(m.slowerThanProduct(seconds), false, `${seconds} 秒`);
  assert.equal(m.slowerThanProduct(601), true);
  assert.equal(m.slowerThanProduct(null), false, "没有实测速度的不标");
});

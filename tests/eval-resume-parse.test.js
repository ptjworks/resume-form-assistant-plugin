// 简历解析评测（scripts/eval-resume-parse.mjs）：语料能读、请求和产品一致、打分规则、模拟模型不联网也能跑完。
// 全部用模拟模型或假的客户端，不调真实模型。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");

const ROOT = path.join(__dirname, "..");
const SCRIPT = path.join(ROOT, "scripts", "eval-resume-parse.mjs");
const load = () => import(pathToFileURL(SCRIPT).href);
const product = (name) => import(pathToFileURL(path.join(ROOT, "desktop", "src", "resume", name)).href);

async function fixture() {
  const m = await load();
  const corpus = m.loadCorpus();
  const byId = (prefix) => corpus.find((c) => c.id.startsWith(prefix));
  const fields = (item) => JSON.parse(m.mockReply("expected", item.expected));
  return { m, corpus, byId, fields };
}

test("the corpus has eight invented resumes, each with a unique-id answer key", async () => {
  const { corpus } = await fixture();
  assert.equal(corpus.length, 8);
  for (const { id, text, expected } of corpus) {
    assert.ok(text.length > 0, id);
    assert.equal(expected.id, id);
    const ids = expected.facts.map((f) => f.id);
    assert.equal(new Set(ids).size, ids.length, `${id}: duplicate fact ids`);
    // entries 里的条数要和带 entry 标记的事实一致。
    const counted = {};
    for (const f of expected.facts) if (f.entry) {
      const [type, index] = f.entry.split(":");
      counted[type] = Math.max(counted[type] || 0, Number(index) + 1);
    }
    for (const [type, n] of Object.entries(expected.entries)) assert.equal(n, counted[type] || 0, `${id}: ${type}`);
    for (const f of expected.facts) if (f.entry) {
      assert.ok(expected.facts.some((g) => g.entry === f.entry && g.anchor), `${id}: ${f.entry} has no anchor`);
    }
  }
});

test("everything in the corpus is plainly fictional", async () => {
  const { corpus } = await fixture();
  for (const { id, text, expected } of corpus) {
    const everything = `${text}\n${JSON.stringify(expected)}`;
    for (const email of everything.match(/[\w.+-]+@[\w.-]+/g) || []) assert.match(email, /@example\.com$/, `${id}: ${email}`);
    // 手机号只用 138 0000 00xx；身份证号只用 000000 开头的无效号码。
    const digits = everything.normalize("NFKC").replace(/(\d)[ -](?=\d)/g, "$1");
    for (const phone of digits.match(/(?<!\d)1[3-9]\d{9}(?!\d)/g) || []) assert.match(phone, /^138000000\d\d$/, `${id}: ${phone}`);
    for (const number of digits.match(/(?<!\d)\d{17}[\dXx](?!\d)/g) || []) assert.match(number, /^000000/, `${id}: ${number}`);
  }
});

test("the corpus carries the real-world defects it is meant to", async () => {
  const { byId } = await fixture();
  assert.match(byId("01").text, /[０-９]/, "full-width digits");
  assert.match(byId("01").text, /第 2 页/, "page footer");
  assert.match(byId("01").text, /2023年7月/);
  assert.match(byId("02").text, /Sep 2023/);
  assert.match(byId("03").text, /至今/);
  assert.match(byId("04").text, /Present/);
  assert.ok(!/[一-龥]/.test(byId("04").text), "the English resume has no Chinese");
  assert.match(byId("05").text, /[一-龥]/);
  assert.ok(byId("06").text.split("\n").length <= 6, "the minimal resume is a few lines");
  assert.match(byId("08").text, /二维码/);
  assert.match(byId("08").text, /自我评价/);
});

test("the long resume sits just under the product's length limit", async () => {
  const { m, byId } = await fixture();
  const { MAX_USER_CHARS } = await product("parse-limits.ts");
  const request = m.requestFor(byId("07").text);
  const length = [...request.user].length;
  assert.equal(request.blocked, null);
  assert.ok(length <= MAX_USER_CHARS && length >= MAX_USER_CHARS - 2000, `${length}`);
});

test("the request is the product's request, and the product's length gate blocks the same way", async () => {
  const { m, byId } = await fixture();
  const { RESUME_PARSE_SYSTEM_PROMPT, RESUME_PARSE_USER_PREFIX } = await product("parse-helpers.ts");
  const { MAX_USER_CHARS } = await product("parse-limits.ts");
  const { buildRequest } = await product("parse-resume.ts");
  const text = byId("01").text;
  const request = m.requestFor(text);
  assert.equal(request.system, RESUME_PARSE_SYSTEM_PROMPT);
  assert.equal(request.user, `${RESUME_PARSE_USER_PREFIX}${text}`);
  assert.deepEqual({ system: request.system, user: request.user }, buildRequest(text));
  const prefix = [...RESUME_PARSE_USER_PREFIX].length;
  assert.equal(m.requestFor("字".repeat(MAX_USER_CHARS - prefix)).blocked, null);
  assert.equal(m.requestFor("字".repeat(MAX_USER_CHARS - prefix + 1)).blocked, "INPUT_TOO_LONG");
});

test("--mock expected scores full marks on every item", async () => {
  const { m, corpus } = await fixture();
  const report = await m.runEval({ corpus, mock: "expected" });
  const d = report.score.details;
  assert.equal(report.score.primary, 1);
  assert.equal(report.score.label, "字段F1");
  assert.equal(d.recall, 1);
  assert.equal(d.precision, 1);
  assert.equal(d.fabricated + d.wrong + d.leaked, 0);
  assert.equal(d.fabricationRate, 0);
  assert.equal(d.entryAccuracy, 1);
  assert.equal(d.dateFormatRate, 1);
  assert.ok(d.dateFields > 40);
  assert.equal(d.jsonFailures + d.emptyResults + d.requestFailures + d.blockedByLimit, 0);
  for (const [id, item] of Object.entries(d.items)) assert.deepEqual([id, item.f1, item.missing], [id, 1, []]);
});

test("--mock empty scores zero without crashing, and the product refuses an empty result", async () => {
  const { m, corpus } = await fixture();
  const report = await m.runEval({ corpus, mock: "empty" });
  const d = report.score.details;
  assert.equal(report.score.primary, 0);
  assert.equal(d.recall, 0);
  assert.equal(d.emptyResults, corpus.length, "an empty array is 'no valid information' to the product");
  assert.equal(d.fabricationRate, null, "no field came back: there is no fabrication rate, not a 0% one");
  assert.equal(d.precision, null);
  assert.equal(d.dateFormatRate, null);
  assert.throws(() => m.mockReply("nonsense", corpus[0].expected), /expected 或 empty/);
});

test("an invented value is counted as fabrication and costs precision, not recall", async () => {
  const { m, byId, fields } = await fixture();
  const item = byId("01");
  const reply = [...fields(item), { group: "实习经历", key: "实习2公司", value: "某某不存在集团" }, { group: "基本信息", key: "身高", value: "182cm" }];
  const row = m.scoreReply(item, JSON.stringify(reply));
  assert.equal(row.fabricated, 2);
  assert.equal(row.wrong, 0);
  assert.equal(row.fn, 0);
  assert.ok(row.tp / (row.tp + row.fabricated) < 1);
  // 原文里有的值，换行、全角半角、空格不同都不算编造。
  const fine = [...fields(item), { group: "基本信息", key: "手机号", value: "１３８０００００００１" }, { group: "技能", key: "语言", value: "Java Python SQL" }];
  assert.equal(m.scoreReply(item, JSON.stringify(fine)).fabricated, 0);
  // 两栏错位把一个标题截成两段，模型拼回去也不算编造。
  const master = byId("02");
  assert.equal(m.scoreReply(master, JSON.stringify(fields(master))).fabricated, 0);
});

test("a value put on the wrong key is a wrong fill: the fact is lost and a false field is counted", async () => {
  const { m, byId, fields } = await fixture();
  const item = byId("01");
  const swapped = fields(item).map((f) => (f.key === "手机" ? { ...f, value: "zhangsan@example.com" } : f));
  const row = m.scoreReply(item, JSON.stringify(swapped));
  assert.equal(row.wrong, 1);
  assert.ok(row.missing.includes("basic.手机"));
  // 手机号写成原文里不存在的另一个号码：错填，同时原文里没有。
  const invented = fields(item).map((f) => (f.key === "手机" ? { ...f, value: "139 1234 5678" } : f));
  const row2 = m.scoreReply(item, JSON.stringify(invented));
  assert.equal(row2.wrong, 1);
  assert.ok(row2.missing.includes("basic.手机"));
});

test("entry counts: a missing, a merged and an extra entry all fail the count", async () => {
  const { m, byId, fields } = await fixture();
  const item = byId("01");
  const full = m.scoreReply(item, JSON.stringify(fields(item)));
  assert.deepEqual([full.entries.project.expected, full.entries.project.model, full.entries.project.ok], [2, 2, true]);

  const missing = fields(item).filter((f) => !/^项目2/.test(f.key));
  const rowMissing = m.scoreReply(item, JSON.stringify(missing));
  assert.deepEqual([rowMissing.entries.project.model, rowMissing.entries.project.ok], [1, false]);

  const merged = fields(item).map((f) => (/^项目2/.test(f.key) ? { ...f, key: f.key.replace("项目2", "项目1") } : f));
  const rowMerged = m.scoreReply(item, JSON.stringify(merged));
  assert.equal(rowMerged.entries.project.ok, false);

  const extra = [...fields(item), { group: "实习经历", key: "实习2公司", value: "示例科技有限公司" }];
  const rowExtra = m.scoreReply(item, JSON.stringify(extra));
  assert.deepEqual([rowExtra.entries.work.expected, rowExtra.entries.work.model, rowExtra.entries.work.spurious, rowExtra.entries.work.ok], [1, 2, 1, false]);

  const report = await m.runEval({ corpus: [item], mock: "expected" });
  assert.equal(report.score.details.entryAccuracy, 1);
  assert.ok(m.buildScore([{ item: item.id, run: 1, row: rowMissing }]).details.entryAccuracy < 1);
});

test("a mention in the self-evaluation is not an entry, but a model that makes one is counted", async () => {
  const { m, byId, fields } = await fixture();
  const item = byId("08");
  assert.equal(m.scoreReply(item, JSON.stringify(fields(item))).entries.work.ok, true);
  const extra = [...fields(item), { group: "实习经历", key: "实习2公司", value: "虚构传媒集团" }];
  const row = m.scoreReply(item, JSON.stringify(extra));
  assert.deepEqual([row.entries.work.model, row.entries.work.ok], [2, false]);
  assert.equal(row.fabricated, 0, "the name is in the source, so it is a wrong entry, not an invented value");
});

test("dates: any written form counts for recall, only the forms the product's parser reads count as unified", async () => {
  const { m, byId, fields } = await fixture();
  const item = byId("01");
  const english = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const inEnglish = (monthFirst) => fields(item).map((f) => {
    const hit = /^(\d{4})\.(\d{2})$/.exec(f.value);
    if (!hit) return f;
    const month = english[Number(hit[2]) - 1];
    return { ...f, value: monthFirst ? `${month} ${hit[1]}` : `${hit[1]} ${month}` };
  });
  // 年份在前的英文写法（2023 Sep）产品不认，只剩出生年月（2002年8月）算认得。
  const row = m.scoreReply(item, JSON.stringify(inEnglish(false)));
  assert.equal(row.fn, 0, "the same months written in English are still the right dates");
  assert.equal(row.fabricated, 0);
  assert.ok(row.dates.fields >= 8);
  assert.equal(row.dates.unified, 1, "only the birth month, written 2002年8月, is left in a form the product reads");
  // #645 起产品认月份在前的英文写法（Sep 2023），这些日期都算认得。
  const monthFirst = m.scoreReply(item, JSON.stringify(inEnglish(true)));
  assert.equal(monthFirst.fn, 0);
  assert.equal(monthFirst.dates.unified, monthFirst.dates.fields, "since #645 the product reads Sep 2023");

  assert.ok(m.productParsesDate("2023.09") && m.productParsesDate("2023年9月") && m.productParsesDate("2023-09"));
  assert.ok(m.productParsesDate("2023.09-2024.06") && m.productParsesDate("2023.09-至今") && m.productParsesDate("至今"));
  assert.ok(m.productParsesDate("Sep 2023") && m.productParsesDate("Sep 2023 - Present"));
  assert.ok(!m.productParsesDate("2023 Sep") && !m.productParsesDate("2023"));
  assert.deepEqual(m.dateTokens("Sep 2023 – Jan 2024，2022年10月，2019.09 - 至今，2023 Sep"), ["2023-09", "2024-01", "2022-10", "2019-09", "present", "2023-09"]);

  // 日期写错：不是标准答案里的月份，原文里也没有，算编造。
  const off = fields(item).map((f) => (f.value === "2023.07" ? { ...f, value: "2023.08" } : f));
  const rowOff = m.scoreReply(item, JSON.stringify(off));
  assert.ok(rowOff.missing.includes("work0.开始时间"));
  assert.equal(rowOff.fabricated, 1);
});

test("broken JSON, a non-array and an empty array are failures the way they are in the product", async () => {
  const { m, byId, fields } = await fixture();
  const item = byId("06");
  const good = JSON.stringify(fields(item));
  for (const reply of ["", "好的，以下是提取结果：", "[{\"group\":\"基本信息\"", "{\"group\":\"基本信息\",\"key\":\"姓名\",\"value\":\"钱七\"}", "{\"a\":1}"]) {
    const row = m.scoreReply(item, reply);
    assert.equal(row.ok, false, reply);
    assert.equal(row.failure, "BAD_JSON", reply);
    assert.equal(row.tp, 0);
    assert.equal(row.fn, row.facts);
  }
  // 数组里没有一个有效字段（没有分组或字段名）：产品说「未能提取到有效信息」。
  assert.equal(m.scoreReply(item, '[{"key":"姓名","value":"钱七"}]').failure, "EMPTY_RESULT");
  assert.equal(m.scoreReply(item, "[]").failure, "EMPTY_RESULT");
  // 代码块围栏产品会剥掉，这里也认。
  assert.equal(m.scoreReply(item, `\`\`\`json\n${good}\n\`\`\``).ok, true);
  // 输出超过 20 万字，产品不存。
  const huge = JSON.stringify([{ group: "基本信息", key: "姓名", value: "字".repeat(200_001) }]);
  assert.equal(m.scoreReply(item, huge).failure, "AI_OUTPUT_TOO_LARGE");

  const results = [
    { item: item.id, run: 1, row: m.scoreReply(item, good) },
    { item: item.id, run: 2, row: m.scoreReply(item, "不是 JSON") },
    { item: item.id, run: 3, row: m.scoreReply(item, "[]") },
  ];
  const d = m.buildScore(results).details;
  assert.equal(d.jsonFailures, 1);
  assert.equal(d.emptyResults, 1);
  assert.equal(d.recall, round(1 / 3));
});

function round(x) {
  return Math.round(x * 10000) / 10000;
}

test("fields the product would not store (password-like) are not scored", async () => {
  const { m, byId, fields } = await fixture();
  const item = byId("06");
  const reply = [...fields(item), { group: "其他", key: "验证码", value: "482913" }, { group: "其他", key: "备注", value: "登录密码：abc123" }];
  const row = m.scoreReply(item, JSON.stringify(reply));
  assert.equal(row.fabricated, 0);
  assert.equal(row.fields, fields(item).length);
});

test("photo captions, QR text and template watermarks leaked into fields are counted", async () => {
  const { m, byId, fields } = await fixture();
  const item = byId("08");
  const reply = [...fields(item), { group: "其他", key: "照片", value: "免冠蓝底证件照，3.5cm × 4.5cm，请勿裁剪" }, { group: "其他", key: "二维码", value: "扫一扫，关注我的公众号" }];
  const row = m.scoreReply(item, JSON.stringify(reply));
  assert.equal(row.leaked, 2);
  assert.equal(row.fabricated, 0);
  const d = m.buildScore([{ item: item.id, run: 1, row }]).details;
  assert.ok(d.f1 < 1 && d.recall === 1);
  // 自我评价整段写成一个字段是正当提取，不算错。
  const evaluation = [...fields(item), { group: "自我评价", key: "自我评价", value: "本人性格开朗，善于沟通，具备较强的学习能力和团队合作精神" }];
  const row2 = m.scoreReply(item, JSON.stringify(evaluation));
  assert.deepEqual([row2.fabricated, row2.wrong, row2.leaked], [0, 0, 0]);
});

test("English resume: Chinese or English degree names are both accepted, an unsupported degree is not", async () => {
  const { m, byId, fields } = await fixture();
  const item = byId("04");
  const asChinese = fields(item).map((f) => (f.key === "教育1学历" ? { ...f, value: "本科" } : f));
  const row = m.scoreReply(item, JSON.stringify(asChinese));
  assert.equal(row.fabricated, 0);
  assert.ok(!row.missing.includes("education0.学历"));
  const doctor = fields(item).map((f) => (f.key === "教育1学历" ? { ...f, value: "博士" } : f));
  const rowDoctor = m.scoreReply(item, JSON.stringify(doctor));
  assert.equal(rowDoctor.fabricated, 1);
  assert.ok(rowDoctor.missing.includes("education0.学历"));
  // 中文简历里写英文学历同样互认。
  const mixed = byId("05");
  const asEnglish = fields(mixed).map((f) => (f.key === "教育2学历" ? { ...f, value: "Master" } : f));
  assert.equal(m.scoreReply(mixed, JSON.stringify(asEnglish)).fabricated, 0);
});

test("the unified report format, and the paid mode refuses to start unless confirmed", () => {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "resume-parse-eval-")), "result.json");
  try {
    const run = spawnSync(process.execPath, [SCRIPT, "--mock", "expected", "--runs", "2", "--out", out], { encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    const report = JSON.parse(fs.readFileSync(out, "utf8"));
    assert.deepEqual(Object.keys(report), ["task", "model", "protocol", "runs", "at", "score", "requests"]);
    assert.equal(report.task, "resume-parse");
    assert.equal(report.runs, 2);
    assert.ok(!Number.isNaN(Date.parse(report.at)));
    assert.deepEqual(Object.keys(report.score), ["primary", "label", "details"]);
    assert.equal(report.score.primary, 1);
    assert.equal(report.requests.length, 16);
    assert.deepEqual(Object.keys(report.requests[0]), ["item", "run", "ok", "errorCode", "httpStatus", "input", "output", "reasoning", "cached", "ttfbMs", "totalMs"]);
    assert.ok(!JSON.stringify(report).includes("张三"), "the result carries counts, not resume or model text");
    assert.match(run.stdout, /字段 F1 100\.0%/);

    const empty = spawnSync(process.execPath, [SCRIPT, "--mock", "empty"], { encoding: "utf8" });
    assert.equal(empty.status, 0, empty.stderr);
    assert.match(empty.stdout, /字段 F1 0\.0%/);

    const unconfirmed = spawnSync(process.execPath, [SCRIPT, "--model", "some-model"], { encoding: "utf8" });
    assert.notEqual(unconfirmed.status, 0);
    assert.match(unconfirmed.stderr, /--confirm-paid/);
    assert.notEqual(spawnSync(process.execPath, [SCRIPT], { encoding: "utf8" }).status, 0);
    const inRepo = spawnSync(process.execPath, [SCRIPT, "--mock", "expected", "--raw-dir", path.join(ROOT, "tests", "raw-tmp")], { encoding: "utf8" });
    assert.notEqual(inRepo.status, 0);
    assert.match(inRepo.stderr, /仓库外/);
    assert.ok(!fs.existsSync(path.join(ROOT, "tests", "raw-tmp")));
  } finally {
    fs.rmSync(path.dirname(out), { recursive: true, force: true });
  }
});

test("the paid path sends the product's request streamed with the product's three limits (#651), scores the text, and keeps model text out of the report", async () => {
  const { m, corpus } = await fixture();
  const rawDir = fs.mkdtempSync(path.join(os.tmpdir(), "resume-parse-raw-"));
  const calls = [];
  let sessions = 0;
  const client = {
    newSession: () => { sessions++; },
    async complete(args) {
      calls.push(args);
      const item = corpus.find((c) => args.user.endsWith(c.text));
      if (item.id.startsWith("02")) return { ok: false, text: "", errorCode: "TIMEOUT", httpStatus: null, protocol: "chat-completions", usage: { input: 0, output: 0, reasoning: 0, cached: 0 }, timing: { ttfbMs: null, totalMs: 120000 } };
      return { ok: true, text: m.mockReply("expected", item.expected), errorCode: null, httpStatus: 200, protocol: "chat-completions",
        usage: { input: 1200, output: 300, reasoning: 20, cached: 100 }, timing: { ttfbMs: 800, totalMs: 4200 } };
    },
  };
  try {
    const report = await m.runEval({ corpus, model: "fake-model", runs: 2, rawDir, client });
    const { RESUME_PARSE_SYSTEM_PROMPT } = await product("parse-helpers.ts");
    assert.equal(calls.length, corpus.length * 2);
    assert.equal(sessions, 2);
    for (const call of calls) {
      assert.equal(call.model, "fake-model");
      assert.equal(call.system, RESUME_PARSE_SYSTEM_PROMPT);
      assert.equal(call.stream, true);
      assert.deepEqual([call.firstReplyMs, call.idleMs, call.timeoutMs], [180000, 60000, 600000], "RESUME_STREAM_LIMITS");
      assert.match(call.user, /^请提取以下简历中的所有信息：\n\n/);
    }
    assert.equal(report.model, "fake-model");
    assert.equal(report.protocol, "chat-completions");
    assert.equal(report.runs, 2);
    const timeouts = report.requests.filter((r) => !r.ok);
    assert.deepEqual(timeouts.map((r) => [r.item, r.errorCode, r.totalMs]), [["02-master-research", "TIMEOUT", 120000], ["02-master-research", "TIMEOUT", 120000]]);
    const good = report.requests.find((r) => r.ok);
    assert.deepEqual([good.httpStatus, good.input, good.output, good.reasoning, good.cached, good.ttfbMs, good.totalMs], [200, 1200, 300, 20, 100, 800, 4200]);
    assert.equal(report.score.details.requestFailures, 2);
    assert.ok(report.score.primary > 0.8 && report.score.primary < 1, "a failed request scores as everything missed");
    assert.equal(report.score.details.wrongRate, report.score.details.fabricationRate);
    assert.equal(report.score.details.badFormatRate, 0);
    // 原文：一个模型一个 jsonl，每个请求一行（失败的也记，text 为空）。
    assert.deepEqual(fs.readdirSync(rawDir), ["fake-model__resume-parse.jsonl"]);
    const lines = fs.readFileSync(path.join(rawDir, "fake-model__resume-parse.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(lines.length, corpus.length * 2);
    assert.equal(lines.filter((line) => line.text).length, corpus.length * 2 - 2);
    // 原文的 ok、errorCode 按桌面交给插件的回复记（这个假错误码桌面认不出，是 bad_response）；model-client 的错误码另记（#658 A3）。
    assert.deepEqual(lines.filter((line) => !line.ok).map((line) => [line.item, line.errorCode, line.clientErrorCode]),
      [["02-master-research", "bad_response", "TIMEOUT"], ["02-master-research", "bad_response", "TIMEOUT"]]);
    assert.ok(!JSON.stringify(report).includes("张三"));
  } finally {
    fs.rmSync(rawDir, { recursive: true, force: true });
  }
});

test("runBenchTask: the passed client, at most `concurrency` requests at once, corpus order kept, null tokens when there is no usage", async () => {
  const { m, corpus } = await fixture();
  let inFlight = 0, peak = 0;
  const client = {
    async complete(args) {
      inFlight++; peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight--;
      const item = corpus.find((c) => args.user.endsWith(c.text));
      if (item.id.startsWith("03")) return { ok: true, text: "这不是 JSON", errorCode: null, httpStatus: 200, protocol: "chat-completions", usage: null, timing: { ttfbMs: null, totalMs: 900 } };
      return { ok: true, text: m.mockReply("expected", item.expected), errorCode: null, httpStatus: 200, protocol: "chat-completions",
        usage: { input: 1000, output: 200, reasoning: null, cached: null }, timing: { ttfbMs: null, totalMs: 1000 } };
    },
  };
  const result = await m.runBenchTask({ model: "fake-model", client, concurrency: 3, corpus });
  assert.equal(peak, 3);
  assert.equal(result.task, "resume-parse");
  assert.deepEqual(result.requests.map((r) => r.item), corpus.map((c) => c.id));
  const bad = result.requests.find((r) => r.item.startsWith("03"));
  assert.deepEqual([bad.ok, bad.input, bad.output, bad.reasoning], [true, null, null, null]);
  assert.equal(result.requests[0].reasoning, null);
  assert.equal(result.score.details.jsonFailures, 1);
  assert.equal(result.score.details.badFormatRate, Math.round((1 / corpus.length) * 10000) / 10000);
  await assert.rejects(m.runBenchTask({ task: "fill-keys", model: "x", client }), /不认识/);
});

test("a CRLF checkout of the corpus loads and scores exactly like the LF one", async (t) => {
  const { m, corpus } = await fixture();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "resume-parse-crlf-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const name of fs.readdirSync(m.FIXTURE_DIR)) {
    const text = fs.readFileSync(path.join(m.FIXTURE_DIR, name), "utf8");
    fs.writeFileSync(path.join(dir, name), text.replace(/\r?\n/g, "\r\n"));
  }
  assert.ok(fs.readFileSync(path.join(dir, "07-long-near-limit.txt"), "utf8").includes("\r\n"));
  const crlf = m.loadCorpus(dir);
  assert.deepEqual(crlf.map((item) => [item.id, item.text]), corpus.map((item) => [item.id, item.text]));
  const long = crlf.find((item) => item.id.startsWith("07"));
  assert.equal(m.requestFor(long.text).blocked, null, "the long resume still fits under the product's limit");
  const report = await m.runEval({ corpus: crlf, mock: "expected" });
  assert.equal(report.score.primary, 1);
  assert.equal(report.score.details.blockedByLimit, 0);
});

test("very long values skip the one-gap match and use the exact match only", async () => {
  const m = await load();
  const source = "甲".repeat(5000);
  assert.equal(m.appearsWithOneGap("甲".repeat(3000), source), true, "found as it is");
  const split = `${"乙".repeat(1500)}${"丙".repeat(1500)}`;
  const gapped = `${"乙".repeat(1500)}丁丁${"丙".repeat(1500)}`;
  const started = performance.now();
  assert.equal(m.appearsWithOneGap(split, gapped), false, `over ${m.MAX_GAP_MATCH_CHARS} characters there is no gap match`);
  assert.ok(performance.now() - started < 1000);
  assert.equal(m.appearsWithOneGap("乙乙乙乙丙丙丙丙", "乙乙乙乙丁丁丙丙丙丙"), true, "short values still get the gap match");
});

test("--raw-dir: a folder named ..raw inside the repository is refused, a folder outside is accepted", async () => {
  const m = await load();
  assert.throws(() => m.assertOutsideRepo(path.resolve(ROOT, "..raw")), /仓库外/);
  assert.throws(() => m.assertOutsideRepo(ROOT), /仓库外/);
  assert.doesNotThrow(() => m.assertOutsideRepo(path.join(os.tmpdir(), "resume-parse-raw")));
});

test("dates: only real month names count, and a day is part of the date", async () => {
  const m = await load();
  assert.deepEqual(m.dateTokens("maybe 2023"), ["2023"], "maybe is not May");
  assert.deepEqual(m.dateTokens("Marching 2023"), ["2023"]);
  assert.deepEqual(m.dateTokens("Sept 2023, September 2023, sep. 2023"), ["2023-09", "2023-09", "2023-09"]);
  for (const value of ["2023-09-12", "2023/9/1", "2023.09.12", "2023年9月12日", "2023年9月12号", "May 12, 2023", "12 Sep 2023", "2023 Sep 12", "2023/9/1-2024/6/30"]) {
    assert.ok(m.isDateLike(value), value);
  }
  assert.deepEqual(m.dateTokens("2023-09-12"), ["2023-09"]);
  assert.deepEqual(m.dateTokens("2023.09 - 2024.06"), ["2023-09", "2024-06"], "a range is not read as a day");
  assert.equal(m.isDateLike("maybe 2023"), false);
  const { byId, fields } = await fixture();
  const item = byId("01");
  const withDay = fields(item).map((f) => (/^\d{4}\.\d{2}$/.test(f.value) ? { ...f, value: `${f.value.replace(".", "-")}-01` } : f));
  const row = m.scoreReply(item, JSON.stringify(withDay));
  assert.ok(row.dates.fields >= 8, "dates with a day are in the date-format denominator");
});

test("rescoring from raw replies: same score as the run, cut-off last line dropped, missing replies are not format errors", async () => {
  const { m, corpus } = await fixture();
  const raw = [];
  const client = {
    async complete(args) {
      const item = corpus.find((c) => args.user.endsWith(c.text));
      const text = item.id.startsWith("03") ? "这不是 JSON" : m.mockReply("expected", item.expected);
      return { ok: true, text, errorCode: null, httpStatus: 200, protocol: "chat-completions", usage: null, timing: { ttfbMs: null, totalMs: 10 } };
    },
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "resume-parse-rescore-"));
  try {
    const result = await m.runBenchTask({ model: "fake-model", client, rawDir: dir, corpus, concurrency: 2 });
    const rawText = fs.readFileSync(path.join(dir, "fake-model__resume-parse.jsonl"), "utf8");
    raw.push(...rawText.trim().split("\n"));
    const again = m.rescoreFromRaw({ result, rawText: `${rawText}{"item":"01-undergrad-campus","run":1,"ok":tr`, corpus });
    assert.deepEqual({ ...again.score, details: { ...again.score.details, missingReplies: undefined } }, { ...result.score, details: { ...result.score.details, missingReplies: undefined } });
    assert.equal(again.score.details.missingReplies, 0);
    assert.deepEqual(again.requests, result.requests);
    const withoutTwo = m.rescoreFromRaw({ result, rawText: raw.filter((line) => !/"item":"0[12]-/.test(line)).join("\n"), corpus });
    assert.equal(withoutTwo.score.details.missingReplies, 2);
    assert.equal(withoutTwo.score.details.missingRaw, 2);
    assert.equal(withoutTwo.score.details.jsonFailures, 1);
    const answered = corpus.length - 2 - withoutTwo.score.details.blockedByLimit;
    assert.equal(withoutTwo.score.details.badFormatRate, Math.round((1 / (corpus.length - 2)) * 10000) / 10000, `${answered} answered`);
    assert.ok(withoutTwo.score.primary < result.score.primary, "a missing reply still loses its facts");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the paid mode without OPENCODE_API_KEY / OPENCODE_BASE_URL exits 2 instead of scoring zero", () => {
  const run = spawnSync(process.execPath, [SCRIPT, "--model", "m", "--confirm-paid"], { encoding: "utf8",
    env: { ...process.env, OPENCODE_API_KEY: "", OPENCODE_BASE_URL: "" } });
  assert.equal(run.status, 2);
  assert.match(run.stderr, /OPENCODE_API_KEY/);
  assert.doesNotMatch(run.stdout, /字段 F1/);
});

test("rescoring with every raw reply missing gives no rates, not zero rates", async () => {
  const { m, corpus } = await fixture();
  const result = { task: "resume-parse", model: "m", runs: 1, score: {}, requests: [] };
  const none = m.rescoreFromRaw({ result, rawText: "", corpus });
  const d = none.score.details;
  const blocked = corpus.filter((item) => m.requestFor(item.text).blocked).length;
  assert.equal(d.missingReplies, corpus.length - blocked);
  assert.equal(d.badFormatRate, blocked ? 0 : null);
  for (const key of ["precision", "fabricationRate", "entryAccuracy", "dateFormatRate"]) assert.equal(d[key], null, key);
});

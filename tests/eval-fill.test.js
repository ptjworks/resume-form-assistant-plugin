// #429 第 11 项填写评测（scripts/eval-fill.mjs）：语料能读、打分按填写时的规矩、模拟模型不联网也能跑完。
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { env, fakeOpenCode, chatReply, KEY } = require("./helpers/fake-opencode.js");

const load = () => import(pathToFileURL(path.join(__dirname, "..", "scripts", "eval-fill.mjs")).href);

test("the fill corpus builds the resume the way the page does and every question has an answer key", async () => {
  const { loadCorpus } = await load();
  const corpus = loadCorpus();
  const keys = corpus.resumeFields.map((field) => field.key);
  // 桌面解析的字段名改成了「学校名 + 教育经历 - …」，「我的信息」、补充字段、本网站回答都在。
  assert.ok(keys.includes("江城理工大学教育经历-学校"), keys.join(" | "));
  assert.ok(keys.includes("现居住地") && keys.includes("父亲工作单位") && keys.includes("号码1"));
  assert.ok(corpus.resumeFields.some((field) => field.group === "本网站回答"));
  const ids = corpus.pages.flatMap((page) => page.fields.map((field) => `${page.name}/${field.id}`));
  assert.equal(new Set(ids).size, ids.length);
  for (const page of corpus.pages) {
    for (const field of page.fields) {
      assert.ok("expect" in field, `${page.name}/${field.id}`);
      assert.ok(!(field.open && field.expect !== null), `${page.name}/${field.id}: an open question has no answer key`);
    }
  }
  assert.ok(ids.length >= 100);
});

test("scoring follows the fill: options, page-only options, date ends, regions and open questions", async () => {
  const { scoreField } = await load();
  const select = { kind: "select", options: ["请选择", "大学英语四级", "大学英语六级"], expect: "大学英语六级" };
  assert.equal(scoreField(select, "CET-6"), "correct");
  assert.equal(scoreField(select, "CET-4"), "wrong");
  assert.equal(scoreField(select, "雅思"), "missed", "a value no option takes is not filled on the page");
  assert.equal(scoreField(select, ""), "missed");
  assert.equal(scoreField({ kind: "custom-select", pageOptions: ["本科", "硕士"], expect: "硕士" }, "硕士研究生"), "correct");
  assert.equal(scoreField({ kind: "custom-select", multiple: true, pageOptions: ["北京", "深圳"], expect: "深圳" }, "深圳、北京"), "wrong");
  const end = { kind: "date", picker: "month", label: "毕业时间", expect: "2023-06" };
  assert.equal(scoreField(end, "2019.09-2023.06"), "correct");
  assert.equal(scoreField(end, "2019.09"), "wrong");
  assert.equal(scoreField({ kind: "date", picker: "month", label: "在校时间", expect: "2023-06" }, "2019.09-2023.06"), "missed");
  const city = { kind: "cascader", expect: "广东省/深圳市/南山区" };
  assert.equal(scoreField(city, "广东省深圳市南山区"), "correct");
  assert.equal(scoreField(city, "广东省深圳市南山区科苑路 8 号"), "missed");
  assert.equal(scoreField(city, "广东省/深圳市/福田区"), "wrong");
  assert.equal(scoreField({ kind: "textarea", open: true, expect: null }, "随便写的一段"), "written");
  assert.equal(scoreField({ kind: "text", expect: null }, "13800000000"), "wrong");
  assert.equal(scoreField({ kind: "text", expect: null }, ""), "empty");
  assert.equal(scoreField({ kind: "text", expect: "A公司", anyOf: ["A公司 经理"] }, "A公司 经理"), "correct");
});

test("with a mock model that answers nothing both prompts leave only the local matches", async () => {
  const { loadCorpus, evaluate, mockModel } = await load();
  const result = await evaluate(loadCorpus(), { modes: ["keys", "values"], runs: 1, complete: mockModel("empty") });
  const { keys, values } = result.byMode;
  assert.equal(keys.correct, values.correct);
  assert.equal(keys.wrong, values.wrong);
  assert.equal(keys.failedRequests, 0);
  assert.ok(keys.correct >= 20, "the local rules fill the basic questions");
  assert.ok(keys.promptBytes < values.promptBytes, "the keys prompt carries no values");
  assert.ok(result.fields.every((field) => field.keys.join() === field.values.join()));
});

test("real requests go through the desktop stand-in streamed like the default tier since #651, and the result has the bench format", async () => {
  const { loadCorpus, runBenchTask } = await load();
  const { createModelClient } = await import("../scripts/lib/model-client.mjs");
  const fake = fakeOpenCode({ reply: () => chatReply("[]", { prompt_tokens: 4000, completion_tokens: 30 }) });
  const client = createModelClient({ env: env(), fetchImpl: fake.fetch });
  const corpus = loadCorpus();
  corpus.pages = corpus.pages.slice(0, 2);
  const result = await runBenchTask({ task: "fill-keys", model: "chat-model", runs: 2, client, corpus });
  const posts = fake.posts();
  assert.ok(posts.length >= 4);
  for (const post of posts) {
    assert.deepEqual(Object.keys(post.body), ["model", "temperature", "messages", "stream"], "the default tier streams since #651");
    assert.equal(post.body.stream, true);
    assert.equal(post.headers.authorization, `Bearer ${KEY}`);
    assert.ok(!post.rawBody.includes(KEY));
  }
  assert.equal(result.task, "fill-keys");
  assert.equal(result.model, "chat-model");
  assert.equal(result.protocol, "chat-completions");
  assert.equal(result.runs, 2);
  assert.equal(result.score.label.startsWith("填对率"), true);
  assert.equal(result.score.details.pageRuns, 4);
  assert.equal(result.requests.length, posts.length);
  assert.deepEqual(Object.keys(result.requests[0]), ["item", "run", "ok", "errorCode", "httpStatus", "input", "output", "reasoning", "cached", "ttfbMs", "totalMs"]);
  assert.deepEqual(new Set(result.requests.map((request) => request.run)), new Set([1, 2]));
  assert.equal(result.requests[0].input, 4000);
  assert.ok(!JSON.stringify(result).includes(KEY));
});

test("the command line refuses to spend quota without a model, the key in the environment and --confirm-paid", () => {
  const { spawnSync } = require("node:child_process");
  const script = path.join(__dirname, "..", "scripts", "eval-fill.mjs");
  const run = (args, extra = {}) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8",
    env: { ...process.env, OPENCODE_API_KEY: "", OPENCODE_BASE_URL: "", ...extra } });
  const noKey = run(["--model", "m", "--confirm-paid"]);
  assert.equal(noKey.status, 2);
  assert.match(noKey.stderr, /OPENCODE_API_KEY/);
  const unconfirmed = run(["--model", "m"], { OPENCODE_API_KEY: "sk-test-not-real", OPENCODE_BASE_URL: "https://opencode.example.test/v1" });
  assert.equal(unconfirmed.status, 2);
  assert.match(unconfirmed.stderr, /--confirm-paid/);
  const inRepo = run(["--model", "m", "--confirm-paid", "--raw-dir", path.join(__dirname, "fixtures", "raw")], { OPENCODE_API_KEY: "sk-test-not-real", OPENCODE_BASE_URL: "https://opencode.example.test/v1" });
  assert.equal(inRepo.status, 2);
  assert.match(inRepo.stderr, /仓库外/);
  for (const result of [noKey, unconfirmed, inRepo]) assert.doesNotMatch(result.stdout + result.stderr, /sk-test-not-real/);
});

test("padding the resume with unrelated saved questions makes the catalog too big for one request", async () => {
  const { loadCorpus, evaluate, mockModel, padding } = await load();
  const corpus = loadCorpus();
  corpus.resumeFields.push(...padding(300));
  const result = await evaluate(corpus, { modes: ["keys"], runs: 1, complete: mockModel("empty") });
  assert.equal(result.byMode.keys.requests, corpus.pages.length, "one request per page, the catalog trimmed for each");
  assert.ok(result.rows.every((row) => row.requests.every((request) => request.bytes <= 50_000)));
});

test("the command line refuses a fractional or non-positive --runs", () => {
  const { spawnSync } = require("node:child_process");
  for (const runs of ["0.5", "0"]) {
    const result = spawnSync(process.execPath, [path.join(__dirname, "..", "scripts", "eval-fill.mjs"), "--mock", "empty", "--runs", runs], { encoding: "utf8" });
    assert.equal(result.status, 2, runs);
    assert.match(result.stderr, /--runs/);
  }
});

// #224 评测脚本与语料：模拟模型下的打分要对，真实模式的请求只把 Key 放在请求头，
// 结果不带模型原文；语料本身不能含联系方式、证件号、网址或凭据。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const outline = require("../extension/page-outline.js");
const { env, sse, fakeOpenCode, KEY } = require("./helpers/fake-opencode.js");

const load = () => import("../scripts/eval-deep-analysis.mjs");

test("mock runs: perfect, empty, invented-ref and forbidden-button outputs score as they should", async () => {
  const evalApi = await load();
  const corpus = evalApi.loadCorpus();
  assert.ok(corpus.length >= 4);
  const perfect = await evalApi.evaluate(corpus, evalApi.mockModel("expected"));
  assert.deepEqual([perfect.total.fieldRecall, perfect.total.fieldPrecision, perfect.total.controlAccuracy, perfect.total.invalidRate],
    [1, 1, 1, 0], "every human annotation passes the plugin's own validation");
  const empty = await evalApi.evaluate(corpus, evalApi.mockModel("empty"));
  assert.equal(empty.total.fieldRecall, 0);
  assert.equal(empty.total.invalidRate, 0);
  const invented = await evalApi.evaluate(corpus, evalApi.mockModel("invalid"));
  assert.equal(invented.total.invalidRate, 1);
  const forbidden = await evalApi.evaluate(corpus, evalApi.mockModel("forbidden"));
  assert.equal(forbidden.total.invalidRate, 1);
  assert.ok(forbidden.total.touchedForbidden >= 1);
});

test("the real-model client streams the plugin's prompt like the desktop's strong tier and returns only counts", async () => {
  const evalApi = await load();
  const { createModelClient } = await import("../scripts/lib/model-client.mjs");
  const corpus = evalApi.loadCorpus().slice(0, 1);
  const expected = corpus[0].expected;
  const answer = JSON.stringify({ pageState: expected.pageState, fields: expected.fields.slice(0, 2) });
  const fake = fakeOpenCode({ reply: (kind, body, call) => sse([
    { choices: [{ delta: { reasoning_content: "先看大纲" } }] },
    { choices: [{ delta: { content: answer.slice(0, 20) } }] }, { choices: [{ delta: { content: answer.slice(20) } }] },
    { choices: [], usage: { prompt_tokens: 900, completion_tokens: 120, completion_tokens_details: { reasoning_tokens: 40 } } }
  ], { signal: call.signal }) });
  const client = createModelClient({ env: env(), fetchImpl: fake.fetch });
  const result = await evalApi.runBenchTask({ model: "chat-model", runs: 1, client, corpus });
  const post = fake.posts()[0];
  assert.equal(post.body.stream, true);
  assert.equal(post.body.temperature, 0);
  assert.equal(post.body.messages[0].content, require("../extension/deep-analysis.js").ANALYZE_SYSTEM_PROMPT);
  assert.equal(post.headers.authorization, `Bearer ${KEY}`);
  assert.ok(!post.rawBody.includes(KEY), "the key is never in the body");
  assert.equal(result.task, "deep-analysis");
  assert.equal(result.protocol, "chat-completions");
  assert.equal(result.score.details.fieldPrecision, 1);
  assert.ok(result.score.primary > 0 && result.score.primary <= 1);
  assert.deepEqual([result.requests[0].input, result.requests[0].output, result.requests[0].reasoning], [900, 120, 40]);
  assert.ok(Number.isFinite(result.requests[0].ttfbMs), "streamed requests record the first output");
  assert.ok(!JSON.stringify(result).includes(KEY) && !JSON.stringify(result).includes("pageState"), "no key and no model text in the result");
  // 请求失败不算格式错，只算失败。
  const failing = fakeOpenCode({ reply: () => new Response("{}", { status: 503 }) });
  const failed = await evalApi.runBenchTask({ model: "chat-model", runs: 1, client: createModelClient({ env: env(), fetchImpl: failing.fetch }), corpus });
  assert.equal(failed.score.details.failRate, 1);
  assert.equal(failed.score.details.badFormatRate, 0);
  assert.equal(failed.requests[0].errorCode, "http_503");
});

test("the corpus outlines carry no contact details, IDs, links, credentials or the synthetic resume values", () => {
  const dir = path.join(__dirname, "fixtures", "sites");
  for (const name of fs.readdirSync(dir).filter((entry) => fs.statSync(path.join(dir, entry)).isDirectory())) {
    const text = fs.readFileSync(path.join(dir, name, "outline.txt"), "utf8");
    for (const line of text.split(/\r?\n/)) {
      for (const quoted of line.match(/"[^"]*"|← .*$/g) || []) {
        assert.equal(outline.sensitiveShape(quoted.replace(/^← |"/g, "")), false, `${name}: ${line}`);
      }
    }
    for (const value of ["林测试", "13900001234", "lin.test@example.com", "示例理工大学"]) assert.ok(!text.includes(value), `${name} leaks ${value}`);
  }
});

test("outlines checked out with CRLF line endings (Windows) parse the same as LF", async () => {
  // PR #271 windows-x64：行尾的 \r 让每一行都解析失败，所有标注都被判为非法。
  const evalApi = await load();
  const lf = "[区块] 基本信息\n  e1 input[text] ← 姓名\n  e2 button \"添加 / Add\"\n";
  const crlf = lf.replace(/\n/g, "\r\n");
  assert.deepEqual([...evalApi.parseOutline(crlf).entries()], [...evalApi.parseOutline(lf).entries()]);
  assert.equal(evalApi.parseOutline(crlf).size, 2);
  const page = { name: "crlf", outline: crlf, expected: { pageState: "editing", fields: [{ ref: "e1", label: "姓名", group: "", control: "text" }] } };
  const result = await evalApi.evaluate([page], evalApi.mockModel("expected"));
  assert.deepEqual([result.total.fieldRecall, result.total.invalidRate], [1, 0]);
});

test("invalid output is counted among answered requests only; failed requests are counted on their own", async () => {
  const api = await load();
  const corpus = api.loadCorpus();
  const invalid = api.mockModel("invalid");
  const model = async (page, run) => (run === 0 ? { ok: false, errorCode: "timeout" } : invalid(page, run));
  const result = await api.evaluate(corpus, model, { runs: 2 });
  assert.equal(result.total.failedRequests, corpus.length);
  assert.equal(result.total.invalidRate, 1, "every answered request was invalid");
  assert.equal(result.total.badFormatRate, 0.5);
  const allFailed = await api.evaluate(corpus, async () => ({ ok: false, errorCode: "timeout" }), { runs: 1 });
  assert.equal(allFailed.total.invalidRate, null, "nothing answered, nothing to rate");
  const fine = await api.evaluate(corpus, async (page, run) => (run === 0 ? { ok: false, errorCode: "timeout" } : api.mockModel("expected")(page)), { runs: 2 });
  assert.equal(fine.total.invalidRate, 0, "failed requests no longer show up as invalid output");
});

test("a stream that ended without its end marker is scored and marked in the result rows", async () => {
  const api = await load();
  const corpus = api.loadCorpus().slice(0, 1);
  const expected = api.mockModel("expected");
  const result = await api.evaluate(corpus, async (page) => ({ ...(await expected(page)), streamIncomplete: true }), { runs: 1 });
  const output = api.benchOutput("m", result, { runs: 1, protocol: "chat-completions" });
  assert.equal(output.requests[0].ok, true);
  assert.equal(output.requests[0].streamIncomplete, true);
  assert.equal(output.score.primary, 1);
});

test("the command line refuses a fractional --runs", () => {
  const { spawnSync } = require("node:child_process");
  const result = spawnSync(process.execPath, [path.join(__dirname, "..", "scripts", "eval-deep-analysis.mjs"), "--mock", "expected", "--runs", "2.5"], { encoding: "utf8" });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /--runs/);
});

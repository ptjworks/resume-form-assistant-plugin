// 多模型跑分（scripts/bench-models.mjs）和榜单（scripts/bench-report.mjs）：用假的 model-client 和假的评测，
// 检查跳过已有结果、按遍数一轮一轮跑、并发上限、撞限额停模型 / 全部停、周用量到线就停、额度前后差、汇总的算法。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { env, fakeOpenCode, chatReply, KEY } = require("./helpers/fake-opencode.js");

const loadBench = () => import("../scripts/bench-models.mjs");
const loadReport = () => import("../scripts/bench-report.mjs");
const loadCommon = () => import("../scripts/lib/bench-common.mjs");

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bench-models-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const okReply = (model) => ({ ok: true, text: "[]", errorCode: null, httpStatus: 200, protocol: "chat-completions",
  usage: { input: 1000, output: 50, reasoning: null, cached: null }, timing: { ttfbMs: null, totalMs: 40 }, model });
const quotaReply = (limitName = null, errorDetail = "insufficient balance") => ({ ok: false, text: "", errorCode: "quota_exhausted", httpStatus: 429,
  protocol: "chat-completions", usage: { input: null, output: null, reasoning: null, cached: null }, timing: { ttfbMs: null, totalMs: 5 }, limitName, errorDetail });
const meter = (weekly, monthly = 53) => ({ ok: true, rolling: { percent: 0, status: "ok" }, weekly: { percent: weekly, status: "ok" }, monthly: { percent: monthly, status: "ok" } });

// 假的 model-client：reply(model, args) 决定回什么；delayMs 让请求在路上停一会儿（测并发）。
function fakeClient({ reply = (model) => okReply(model), usage = () => meter(50), delayMs = 0 } = {}) {
  const calls = [];
  const inFlight = { total: 0, maxTotal: 0, per: new Map(), maxPer: 0 };
  return {
    calls, inFlight,
    async complete(args) {
      calls.push({ model: args.model, user: args.user, signal: args.signal });
      inFlight.total += 1;
      inFlight.per.set(args.model, (inFlight.per.get(args.model) || 0) + 1);
      inFlight.maxTotal = Math.max(inFlight.maxTotal, inFlight.total);
      inFlight.maxPer = Math.max(inFlight.maxPer, inFlight.per.get(args.model));
      try {
        if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
        return reply(args.model, args);
      } finally {
        inFlight.total -= 1;
        inFlight.per.set(args.model, inFlight.per.get(args.model) - 1);
      }
    },
    usage: async () => usage(),
    describe: async (model) => ({ model, errorCode: null, protocol: "chat-completions", productUsable: true, name: null, training: false, monthlyUsage: 60 })
  };
}

// 假的评测：每个任务同时发 perTask 个请求，主指标是成功的比例。invocations 记下谁在第几轮被叫。
async function fakeRunners(tasks, { perTask = 2, invocations = [] } = {}) {
  const { requestRow, benchResult } = await loadCommon();
  const runner = async ({ task, model, client }) => {
    invocations.push({ task, model });
    const replies = await Promise.all(Array.from({ length: perTask }, (_, index) => client.complete({ system: "s", user: `${task}#${index}` })));
    return benchResult({ task, model, protocol: "chat-completions", runs: 1,
      score: { primary: replies.filter((reply) => reply.ok).length / replies.length, label: "成功比例", details: { pageRuns: perTask } },
      requests: replies.map((reply, index) => requestRow(`${task}#${index}`, 1, reply)) });
  };
  return Object.fromEntries(tasks.map((task) => [task, async () => runner]));
}

const quiet = () => {};

test("every model, task and pass gets its own result file; passes go breadth-first; existing files are skipped", async (t) => {
  const { runBench, resultFile } = await loadBench();
  const dir = tempDir(t);
  const tasks = ["fill-keys", "deep-analysis"];
  // a 的 fill-keys 第 1 遍已经有了（上次跑到一半）。
  fs.writeFileSync(resultFile(dir, "a", "fill-keys", 1), JSON.stringify({ task: "fill-keys", model: "a", marker: "old" }));
  const client = fakeClient();
  const invocations = [];
  const status = await runBench({ models: ["a", "b"], tasks, runs: 2, client, resultsDir: dir, runners: await fakeRunners(tasks, { invocations }), log: quiet, pollMs: 0 });
  assert.equal(status.stopped, null);
  assert.equal(status.skipped, 1);
  assert.equal(status.completed, 7);
  assert.deepEqual(status.incomplete, []);
  assert.equal(JSON.parse(fs.readFileSync(resultFile(dir, "a", "fill-keys", 1), "utf8")).marker, "old", "an existing result is not overwritten");
  for (const model of ["a", "b"]) for (const task of tasks) for (const run of [1, 2]) assert.ok(fs.existsSync(resultFile(dir, model, task, run)));
  const second = JSON.parse(fs.readFileSync(resultFile(dir, "b", "deep-analysis", 2), "utf8"));
  assert.equal(second.runs, 1);
  assert.ok(second.requests.every((request) => request.run === 2), "requests carry the pass number");
  // 先每个模型跑第 1 遍，再第 2 遍。
  const modelsInOrder = invocations.map((call) => call.model);
  assert.deepEqual(modelsInOrder, ["a", "b", "b", "a", "a", "b", "b"]);
  const models = JSON.parse(fs.readFileSync(path.join(dir, "_models.json"), "utf8"));
  assert.deepEqual(models.models.map((model) => model.model), ["a", "b"]);
  const saved = JSON.parse(fs.readFileSync(path.join(dir, "_status.json"), "utf8"));
  assert.equal(saved.completed, 7);
  // 同一个目录再跑别的模型，之前记下的模型还在。
  await runBench({ models: ["c"], tasks, runs: 1, client, resultsDir: dir, runners: await fakeRunners(tasks), log: quiet, pollMs: 0 });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "_models.json"), "utf8")).models.map((model) => model.model), ["a", "b", "c"]);
});

test("with versions given, only results from the same product, scorer and corpus are reused; a cut task leaves a .partial.json", async (t) => {
  const { runBench, resultFile, partialFile } = await loadBench();
  const dir = tempDir(t);
  const tasks = ["fill-keys"];
  const version = (product) => ({ product: { commit: product, dirty: false, dirtyHash: null, tree: "t", key: product }, scorer: { key: "s1" }, corpus: { name: "public", version: "repo", key: "c1" } });
  const versions = { "fill-keys": version("p2") };
  // a：同一个版本跑过 → 复用；b：别的产品提交跑的 → 不复用；c：没记版本（旧文件）→ 不复用。
  fs.writeFileSync(resultFile(dir, "a", "fill-keys", 1), JSON.stringify({ task: "fill-keys", model: "a", marker: "same", versions: version("p2") }));
  fs.writeFileSync(resultFile(dir, "b", "fill-keys", 1), JSON.stringify({ task: "fill-keys", model: "b", marker: "old", versions: version("p1") }));
  fs.writeFileSync(resultFile(dir, "c", "fill-keys", 1), JSON.stringify({ task: "fill-keys", model: "c", marker: "legacy" }));
  const client = fakeClient();
  const status = await runBench({ models: ["a", "b", "c"], tasks, runs: 1, client, resultsDir: dir, runners: await fakeRunners(tasks), log: quiet, pollMs: 0, versions });
  assert.equal(status.skipped, 1);
  assert.equal(status.stale, 2);
  assert.equal(status.completed, 2);
  assert.equal(JSON.parse(fs.readFileSync(resultFile(dir, "a", "fill-keys", 1), "utf8")).marker, "same");
  for (const model of ["b", "c"]) {
    const fresh = JSON.parse(fs.readFileSync(resultFile(dir, model, "fill-keys", 1), "utf8"));
    assert.equal(fresh.marker, undefined, `${model} is run again`);
    assert.deepEqual(fresh.versions, version("p2"), "a new result records its versions");
    assert.equal(fs.readdirSync(dir).filter((name) => name.startsWith(`${model}__fill-keys__r1.stale-`)).length, 1, "the old file is kept aside");
  }
  // 撞限额中途停下：不写正式结果，另存 .partial.json，标明停在中途。
  const cut = tempDir(t);
  const quota = fakeClient({ reply: (model, args) => (args.user.endsWith("#1") ? quotaReply() : okReply(model)) });
  const stopped = await runBench({ models: ["a"], tasks, runs: 1, client: quota, resultsDir: cut, runners: await fakeRunners(tasks), log: quiet, pollMs: 0, versions });
  assert.equal(stopped.incomplete.length, 1);
  assert.ok(!fs.existsSync(resultFile(cut, "a", "fill-keys", 1)));
  const partial = JSON.parse(fs.readFileSync(partialFile(cut, "a", "fill-keys", 1), "utf8"));
  assert.equal(partial.progress.stoppedEarly, true);
  assert.equal(partial.progress.stopReason, "quota_exhausted");
  assert.deepEqual(partial.versions, version("p2"));
});

test("versionedDir splits results by the hard corpus when one is given", async () => {
  const { versionedDir } = await loadBench();
  const { versionDirName } = await import("../scripts/lib/bench-version.mjs");
  const { PUBLIC_CORPUS } = await import("../scripts/lib/hard-corpus.mjs");
  const pub = { product: { key: "abc1234" }, scorer: { key: "s1" }, corpus: PUBLIC_CORPUS };
  const hard = { product: { key: "abc1234" }, scorer: { key: "s1" }, corpus: { name: "hard", version: "2026-12-05", key: "c0ffee" } };
  assert.equal(versionedDir("/r", { "fill-keys": pub }), path.join("/r", versionDirName(pub)));
  assert.equal(versionedDir("/r", { "fill-keys": pub, "fill-keys-hard": hard }), path.join("/r", versionDirName(hard)));
});

test("a resume-files run limited to some files gets its own corpus key, so a full run never reuses it", async () => {
  const { versionsByTask } = await loadBench();
  const { sameVersions } = await import("../scripts/lib/bench-version.mjs");
  const full = versionsByTask(["resume-parse-files", "fill-keys-hard"], "", {});
  const some = versionsByTask(["resume-parse-files", "fill-keys-hard"], "", { RESUME_FILES_ITEMS: "12, 01" });
  assert.equal(some["resume-parse-files"].corpus.subset, "01,12");
  assert.match(some["resume-parse-files"].corpus.key, new RegExp(`^${full["resume-parse-files"].corpus.key}-only-[0-9a-f]{12}$`));
  assert.equal(sameVersions(full["resume-parse-files"], some["resume-parse-files"]), false);
  assert.equal(sameVersions(full["fill-keys-hard"], some["fill-keys-hard"]), true, "other tasks are not affected");
  // 长清单只差最后一份也要分开（以前截到 40 个字会撞成同一个版本）。
  const list = (last) => [...Array.from({ length: 13 }, (_, i) => String(i + 1).padStart(2, "0")), last].join(",");
  const a = versionsByTask(["resume-parse-files"], "", { RESUME_FILES_ITEMS: list("14") });
  const b = versionsByTask(["resume-parse-files"], "", { RESUME_FILES_ITEMS: list("15") });
  assert.notEqual(a["resume-parse-files"].corpus.key, b["resume-parse-files"].corpus.key);
});

test("bench-rescore reads the versioned raw folder even when an old r1/ sits at the root", async (t) => {
  const { rawRoot } = await import("../scripts/bench-rescore.mjs");
  const raw = tempDir(t);
  const results = path.join(tempDir(t), "p-a__s-b__c-c");
  assert.equal(rawRoot(raw, results), raw, "no versioned folder: the root itself");
  fs.mkdirSync(path.join(raw, "r1"));
  fs.mkdirSync(path.join(raw, "p-a__s-b__c-c", "r1"), { recursive: true });
  assert.equal(rawRoot(raw, results), path.join(raw, "p-a__s-b__c-c"));
});

test("no more than 8 requests in flight in all and no more than 3 per model", async (t) => {
  const { runBench } = await loadBench();
  const dir = tempDir(t);
  const tasks = ["fill-keys", "fill-values", "deep-analysis", "control-recognition"];
  const client = fakeClient({ delayMs: 5 });
  await runBench({ models: ["a", "b", "c"], tasks, runs: 1, client, resultsDir: dir, runners: await fakeRunners(tasks, { perTask: 6 }),
    concurrency: 20, perModel: 9, parallelModels: 3, log: quiet, pollMs: 0 });
  assert.equal(client.calls.length, 3 * 4 * 6);
  assert.ok(client.inFlight.maxPer <= 3, `per model ${client.inFlight.maxPer}`);
  assert.ok(client.inFlight.maxTotal <= 8, `in all ${client.inFlight.maxTotal}`);
  assert.ok(client.inFlight.maxTotal > 3, "models do run side by side");
});

test("a model that runs out of quota stops its remaining tasks while the others go on", async (t) => {
  const { runBench, resultFile } = await loadBench();
  const dir = tempDir(t);
  const tasks = ["fill-keys", "deep-analysis"];
  const client = fakeClient({ reply: (model) => (model === "b" ? quotaReply() : okReply(model)) });
  const status = await runBench({ models: ["a", "b", "c"], tasks, runs: 2, client, resultsDir: dir, runners: await fakeRunners(tasks), log: quiet, pollMs: 0 });
  assert.equal(status.stopped, null, "one model's quota does not stop the bench");
  assert.deepEqual(Object.keys(status.exhausted), ["b"]);
  assert.ok(client.calls.filter((call) => call.model === "b").length <= 3, "b gets no new requests once it is out of quota");
  for (const model of ["a", "c"]) for (const task of tasks) for (const run of [1, 2]) assert.ok(fs.existsSync(resultFile(dir, model, task, run)));
  for (const task of tasks) for (const run of [1, 2]) assert.ok(!fs.existsSync(resultFile(dir, "b", task, run)), "a half-run task writes no result");
  assert.equal(status.incomplete.filter((entry) => entry.model === "b").length, 4);
  assert.ok(status.incomplete.every((entry) => entry.why === "quota_exhausted"));
});

test("three models out of quota stop everything", async (t) => {
  const { runBench } = await loadBench();
  const dir = tempDir(t);
  const tasks = ["fill-keys"];
  const client = fakeClient({ reply: (model) => (model === "e" ? okReply(model) : quotaReply()) });
  const status = await runBench({ models: ["a", "b", "c", "d", "e"], tasks, runs: 1, client, resultsDir: dir, runners: await fakeRunners(tasks), log: quiet, pollMs: 0 });
  assert.match(status.stopped, /3 个模型撞限额/);
  assert.deepEqual(Object.keys(status.exhausted), ["a", "b", "c"]);
  assert.equal(client.calls.filter((call) => ["d", "e"].includes(call.model)).length, 0);
});

test("the OpenCode Go weekly or monthly limit stops every real call at once and cancels the ones in flight", async (t) => {
  const { runBench } = await loadBench();
  const dir = tempDir(t);
  const tasks = ["fill-keys", "deep-analysis"];
  const client = fakeClient({ reply: (model) => (model === "b" ? quotaReply("weekly", '{"type":"GoUsageLimitError","limitName":"weekly"}') : okReply(model)) });
  const status = await runBench({ models: ["a", "b", "c"], tasks, runs: 3, client, resultsDir: dir, runners: await fakeRunners(tasks), log: quiet, pollMs: 0 });
  assert.match(status.stopped, /weekly/);
  assert.equal(client.calls.filter((call) => call.model === "c").length, 0, "no model after it is asked");
  assert.ok(client.calls.filter((call) => call.model === "b").every((call) => call.signal.aborted), "in-flight requests are cancelled");
  assert.ok(status.incomplete.some((entry) => entry.model === "c" && entry.run === 1));
  assert.ok(status.incomplete.some((entry) => entry.model === "a" && entry.run === 3), "later passes are listed as not run");
  // 没有标明是哪一档、但说是 GoUsageLimitError 的，也是整个账号的额度。
  const other = tempDir(t);
  const plain = fakeClient({ reply: (model) => (model === "a" ? quotaReply(null, "GoUsageLimitError: usage limit reached") : okReply(model)) });
  const stopped = await runBench({ models: ["a", "b"], tasks, runs: 1, client: plain, resultsDir: other, runners: await fakeRunners(tasks), log: quiet, pollMs: 0 });
  assert.ok(stopped.stopped);
  assert.equal(plain.calls.filter((call) => call.model === "b").length, 0);
  // 说是周额度的，就算说明里也提到 rolling，也是周额度：停下。
  const third = tempDir(t);
  const weekly = fakeClient({ reply: (model) => (model === "a" ? quotaReply("weekly", "GoUsageLimitError: weekly limit (rolling 5h fine)") : okReply(model)) });
  const weeklyStop = await runBench({ models: ["a", "b"], tasks, runs: 1, client: weekly, resultsDir: third, runners: await fakeRunners(tasks), log: quiet, pollMs: 0,
    sleep: async () => { throw new Error("no pause for a weekly limit"); } });
  assert.match(weeklyStop.stopped, /weekly/);
  assert.deepEqual(weeklyStop.pauses, []);
});

// 假的时钟：sleep 不真的等，让出一轮事件循环（别的模型先走到暂停门口）再把时钟往前拨。
function fakeClock(startIso = "2026-12-05T08:00:00Z") {
  let ms = Date.parse(startIso);
  const sleeps = [];
  return { sleeps, now: () => new Date(ms), sleep: async (wait) => { sleeps.push(wait); await new Promise((resolve) => setImmediate(resolve)); ms += wait; }, at: () => ms };
}
const rollingMeter = (rolling, resetsAt, weekly = 60) => ({ ok: true, rolling: { percent: rolling, status: "ok", resetsAt },
  weekly: { percent: weekly, status: "ok", resetsAt: "2026-12-07T00:00:00Z" }, monthly: { percent: 60, status: "ok", resetsAt: "2026-12-31T00:00:00Z" } });

test("the 5-hour rolling window pauses the bench until it resets, then the bench carries on", async (t) => {
  const { runBench, resultFile, PAUSE_MARGIN_MS, isRollingLimit } = await loadBench();
  const dir = tempDir(t);
  const tasks = ["fill-keys"];
  const clock = fakeClock();
  const resetsAt = "2026-12-05T09:30:00Z";
  // a 跑完以后 rolling 到了 92%；重置以后降到 5%。
  const client = fakeClient({ usage: () => (clock.at() < Date.parse(resetsAt) && client.calls.length >= 2 ? rollingMeter(92, resetsAt) : rollingMeter(5, "2026-12-05T14:30:00Z")) });
  const logs = [];
  const status = await runBench({ models: ["a", "b"], tasks, runs: 1, client, resultsDir: dir, runners: await fakeRunners(tasks), log: (line) => logs.push(line),
    pollMs: 0, now: clock.now, sleep: clock.sleep, stopWeekly: 80 });
  assert.equal(status.stopped, null);
  assert.equal(status.pauses.length, 1);
  assert.match(status.pauses[0].reason, /rolling 用量 92%/);
  assert.deepEqual(clock.sleeps, [Date.parse(resetsAt) - Date.parse("2026-12-05T08:00:00Z") + PAUSE_MARGIN_MS], "waits until the reset plus a margin");
  assert.ok(fs.existsSync(resultFile(dir, "b", "fill-keys", 1)), "b runs after the pause");
  const usage = fs.readFileSync(path.join(dir, "_usage.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(usage.map((entry) => entry.phase), ["before", "after", "before", "pause", "before", "after", "end"]);
  const quota = fs.readFileSync(path.join(dir, "_quota.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(quota.map((entry) => entry.model), ["a", "b"], "per-model deltas are still kept");
  const history = fs.readFileSync(path.join(dir, "_runs.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(history.length, 1);
  assert.equal(history[0].pauses.length, 1);
  assert.equal(history[0].stopWeekly, 80);

  assert.equal(isRollingLimit({ limitName: "rolling" }), true);
  assert.equal(isRollingLimit({ limitName: null, errorDetail: '{"type":"GoUsageLimitError","message":"5h usage limit reached"}' }), true);
  assert.equal(isRollingLimit({ limitName: null, errorDetail: "GoUsageLimitError: five-hour window" }), true);
  assert.equal(isRollingLimit({ limitName: "monthly", errorDetail: "rolling" }), false);
  assert.equal(isRollingLimit({ limitName: null, errorDetail: "GoUsageLimitError: usage limit reached" }), false);
});

test("a request that hits the rolling limit pauses everything, is sent again after the reset, and does not count as the model's quota", async (t) => {
  const { runBench, resultFile } = await loadBench();
  const dir = tempDir(t);
  const tasks = ["fill-keys", "deep-analysis"];
  const clock = fakeClock();
  let rollingHits = 0;
  const client = fakeClient({
    reply: (model) => {
      if (model === "a" && rollingHits === 0) { rollingHits++; return quotaReply(null, '{"type":"GoUsageLimitError","limitName":"rolling"}'); }
      return okReply(model);
    },
    usage: () => rollingMeter(rollingHits && clock.at() < Date.parse("2026-12-05T10:00:00Z") ? 100 : 40, "2026-12-05T10:00:00Z")
  });
  const status = await runBench({ models: ["a", "b"], tasks, runs: 1, client, resultsDir: dir, runners: await fakeRunners(tasks), log: quiet, pollMs: 0,
    now: clock.now, sleep: clock.sleep });
  assert.equal(status.stopped, null);
  assert.deepEqual(status.exhausted, {}, "the rolling window is not this model's quota");
  assert.equal(status.pauses.length, 1);
  assert.equal(status.completed, 4);
  const a = JSON.parse(fs.readFileSync(resultFile(dir, "a", "fill-keys", 1), "utf8"));
  const deep = JSON.parse(fs.readFileSync(resultFile(dir, "a", "deep-analysis", 1), "utf8"));
  assert.ok([...a.requests, ...deep.requests].every((request) => request.ok), "the request is sent again, not recorded as a failure");
  assert.equal(client.calls.filter((call) => call.model === "a").length, 5);

  // 重置以后还是撞：暂停 3 次后全部停下，不无限等。
  const other = tempDir(t);
  const stuckClock = fakeClock();
  const stuck = fakeClient({ reply: () => quotaReply("rolling", "GoUsageLimitError"), usage: () => rollingMeter(10, null) });
  const stuckStatus = await runBench({ models: ["a"], tasks: ["fill-keys"], runs: 1, client: stuck, resultsDir: other, runners: await fakeRunners(["fill-keys"], { perTask: 1 }),
    log: quiet, pollMs: 0, now: stuckClock.now, sleep: stuckClock.sleep });
  assert.match(stuckStatus.stopped, /rolling 限额暂停 3 次/);
  assert.equal(stuck.calls.length, 4);
});

test("usage is checked before and after each model; the weekly line stops the bench and the per-model difference is kept", async (t) => {
  const { runBench } = await loadBench();
  const dir = tempDir(t);
  const tasks = ["fill-keys"];
  const readings = [50, 60, 66];
  let index = 0;
  const client = fakeClient({ usage: () => meter(readings[Math.min(index++, readings.length - 1)], 53 + index) });
  const status = await runBench({ models: ["a", "b"], tasks, runs: 2, client, resultsDir: dir, runners: await fakeRunners(tasks), log: quiet, pollMs: 0, stopWeekly: 65 });
  assert.match(status.stopped, /66% 到了 65%/);
  assert.equal(client.calls.filter((call) => call.model === "b").length, 0, "b never starts");
  const usage = fs.readFileSync(path.join(dir, "_usage.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(usage.slice(0, 3).map((entry) => [entry.phase, entry.model, entry.weekly.percent]), [["before", "a", 50], ["after", "a", 60], ["before", "b", 66]]);
  const quota = fs.readFileSync(path.join(dir, "_quota.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(quota.length, 1);
  assert.equal(quota[0].model, "a");
  assert.equal(quota[0].weekly, 10);
  assert.equal(quota[0].monthly, 1);
  // 用量连续查不到就不跑：没有额度保护。
  const other = tempDir(t);
  const blind = fakeClient({ usage: () => ({ ok: false, errorCode: "http_500" }) });
  const blindStatus = await runBench({ models: ["a", "b", "c"], tasks, runs: 1, client: blind, resultsDir: other, runners: await fakeRunners(tasks), log: quiet, pollMs: 0 });
  assert.match(blindStatus.stopped, /查不到用量/);
  assert.ok(blind.calls.length <= 2);
});

test("the real evaluations plug in: fill-keys through a model client against a fake OpenCode, raw text only in the raw dir", async (t) => {
  const { runBench, resultFile } = await loadBench();
  const { createModelClient } = await import("../scripts/lib/model-client.mjs");
  const dir = tempDir(t);
  const raw = tempDir(t);
  const fake = fakeOpenCode({ reply: () => chatReply("[]", { prompt_tokens: 3000, completion_tokens: 20 }) });
  const client = createModelClient({ env: env(), fetchImpl: fake.fetch });
  const status = await runBench({ models: ["__DEFAULT__"], tasks: ["fill-keys"], runs: 2, client, resultsDir: dir, rawDir: raw, log: quiet, pollMs: 0 });
  assert.equal(status.completed, 2);
  const result = JSON.parse(fs.readFileSync(resultFile(dir, "__DEFAULT__", "fill-keys", 2), "utf8"));
  assert.equal(result.task, "fill-keys");
  assert.equal(result.model, "__DEFAULT__");
  assert.equal(result.protocol, "chat-completions");
  assert.ok(result.requests.length >= 5 && result.requests.every((request) => request.run === 2 && request.input === 3000));
  assert.equal(fake.posts()[0].body.model, "real-default-id");
  const written = fs.readdirSync(dir).map((name) => fs.readFileSync(path.join(dir, name), "utf8")).join("\n");
  assert.ok(!written.includes("real-default-id"), "the default model is only named by its alias");
  assert.ok(!written.includes(KEY));
  assert.ok(fs.existsSync(path.join(raw, "r1", "__DEFAULT____fill-keys.jsonl")) && fs.existsSync(path.join(raw, "r2", "__DEFAULT____fill-keys.jsonl")));
  assert.equal(fake.calls.filter((call) => call.url.endsWith("/usage")).length, 4 + 1, "before and after each model in each pass, and once at the end");
});

test("resume-parse plugs in: the product's streamed request (#651) through the bench client, scored, raw text in the pass's raw dir", async (t) => {
  const { runBench, resultFile } = await loadBench();
  const { createModelClient } = await import("../scripts/lib/model-client.mjs");
  const { loadCorpus, mockReply } = await import("../scripts/eval-resume-parse.mjs");
  const corpus = loadCorpus();
  const dir = tempDir(t);
  const raw = tempDir(t);
  const fake = fakeOpenCode({ reply: (kind, body) => {
    const item = corpus.find((c) => body.messages.at(-1).content.endsWith(c.text));
    return chatReply(mockReply("expected", item.expected), { prompt_tokens: 2500, completion_tokens: 900 });
  } });
  const client = createModelClient({ env: env(), fetchImpl: fake.fetch });
  const status = await runBench({ models: ["chat-model"], tasks: ["resume-parse"], runs: 1, client, resultsDir: dir, rawDir: raw, log: quiet, pollMs: 0 });
  assert.equal(status.completed, 1);
  const result = JSON.parse(fs.readFileSync(resultFile(dir, "chat-model", "resume-parse", 1), "utf8"));
  assert.equal(result.task, "resume-parse");
  assert.equal(result.score.primary, 1);
  assert.equal(result.score.details.wrongRate, 0);
  assert.equal(result.requests.length, corpus.length);
  assert.ok(result.requests.every((request) => request.ok && request.input === 2500 && request.output === 900));
  const posts = fake.posts();
  assert.equal(posts.length, corpus.length);
  assert.ok(posts.every((post) => post.body.stream === true && post.body.temperature === 0), "streamed with temperature 0, like the product since #651");
  const lines = fs.readFileSync(path.join(raw, "r1", "chat-model__resume-parse.jsonl"), "utf8").trim().split("\n");
  assert.equal(lines.length, corpus.length);
  assert.ok(!fs.readFileSync(resultFile(dir, "chat-model", "resume-parse", 1), "utf8").includes(corpus[0].expected.facts[0].value), "no resume text in the result");
});

test("the report averages the passes and works out failures, tokens, latency, cost per page and measured quota", async () => {
  const { buildReport, renderMarkdown, summarizeTask, percentile, requestCost } = await loadReport();
  const req = (run, ok, input, output, totalMs, extra = {}) => ({ item: "p", run, ok, errorCode: ok ? null : "timeout", httpStatus: ok ? 200 : null,
    input, output, reasoning: null, cached: null, ttfbMs: null, totalMs, ...extra });
  const fill = (model, run, primary, requests) => ({ task: "fill-keys", model, protocol: "chat-completions", runs: 1, at: "",
    score: { primary, label: "填对率（该填的题里填对的比例）", details: { wrongRate: 0.1, pageRuns: 2, badFormatRate: 0 } }, requests });
  const results = [
    fill("a", 1, 0.8, [req(1, true, 1000, 100, 1000), req(1, true, 3000, 100, 3000)]),
    fill("a", 2, 0.6, [req(2, true, 2000, 100, 2000), req(2, false, null, null, 120000)]),
    fill("b", 1, 0.9, [req(1, true, 500, 50, 500, { cached: 400 }), req(1, true, 500, 50, 700, { cached: 400 })]),
    { task: "deep-analysis", model: "b", protocol: "chat-completions", runs: 1, at: "", score: { primary: 0.5, label: "字段 F1", details: { wrongRate: 0.2, badFormatRate: 0.25 } },
      requests: [req(1, true, null, null, 9000, { ttfbMs: 800 }), req(1, true, null, null, 11000, { ttfbMs: 1200 })] }
  ];
  const prices = { models: {
    a: { training: false, monthlyUsage: 50, opencode: { input: 1, output: 2, cacheRead: 0.1 }, official: { input: null, output: null, cached: null } },
    b: { training: true, opencode: { input: 1, output: 2, cacheRead: 0.1 }, official: { input: 2, output: 4, cached: null } }
  } };
  const quota = [{ model: "a", run: 1, weekly: 1.5, monthly: 0.75, parallelModels: 1 }, { model: "a", run: 2, weekly: 0.5, monthly: 0.25, parallelModels: 1 },
    { model: "b", run: 1, weekly: 9, monthly: 4, parallelModels: 2 }];
  const status = { stopped: null, exhausted: {}, incomplete: [], models: ["a", "b"], runs: 2 };
  const report = buildReport({ results, prices, quota, status, usage: [{ ok: true, at: "t0", weekly: { percent: 50 }, monthly: { percent: 53 } }, { ok: true, at: "t1", weekly: { percent: 57 }, monthly: { percent: 56 } }] });

  assert.equal(percentile([5, 1, 3, 2, 4], 50), 3);
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 90), 9);
  assert.equal(requestCost({ input: 1000, output: 100, cached: 400 }, { input: 1, output: 2, cacheRead: 0.1 }), (600 * 1 + 400 * 0.1 + 100 * 2) / 1e6);
  assert.equal(requestCost({ input: 1000, output: 100, cached: 400 }, { input: 2, output: 4, cached: null }), (1000 * 2 + 100 * 4) / 1e6, "no cache price: cached tokens at the input price");

  const a = report.models.find((row) => row.model === "a");
  const b = report.models.find((row) => row.model === "b");
  assert.equal(a.tasks["fill-keys"].primary, 0.7);
  assert.deepEqual([a.tasks["fill-keys"].min, a.tasks["fill-keys"].max], [0.6, 0.8]);
  assert.equal(a.tasks["fill-keys"].failRate, 0.25);
  assert.deepEqual(a.tasks["fill-keys"].errors, { timeout: 1 });
  assert.equal(a.tasks["fill-keys"].tokens.input, 2000, "token averages are over successful requests");
  assert.equal(a.tasks["fill-keys"].latency.p50, 2000, "latency only over successful requests");
  assert.equal(a.tasks["fill-keys"].latency.ttfbP50, null, "first-output time only for the streamed task");
  assert.equal(b.tasks["deep-analysis"].latency.ttfbP50, 800);
  assert.equal(b.tasks["deep-analysis"].tokens.withUsage, 0);
  // a：有用量的 3 个请求平均 (1000+200 + 3000+200 + 2000+200)/3/1e6 美元，4 个请求填了 4 页。
  assert.equal(a.costPerPage.opencode, Math.round(((1200 + 3200 + 2200) / 3 / 1e6) * 1e6) / 1e6);
  assert.equal(a.costPerPage.officialMissing, true);
  assert.equal(b.costPerPage.official, Math.round(((500 * 2 + 50 * 4) / 1e6) * 1e6) / 1e6);
  assert.equal(a.quota.weekly, 2);
  assert.equal(a.quota.monthly, 1);
  assert.equal(a.quota.spentUsd, 0.0066, "all requests with usage at the OpenCode price");
  assert.equal(a.quota.estimatedMonthly, 0.013, "spent ÷ the model's monthly allowance");
  assert.equal(b.quota.weekly, null, "passes run side by side with other models are not counted");
  assert.equal(b.training, true);
  assert.equal(a.requests, 4);
  assert.equal(a.failed, 1);
  assert.equal(b.average, 0.7);
  assert.deepEqual(report.usage.first, { at: "t0", rolling: null, weekly: 50, monthly: 53 });
  assert.deepEqual([report.usage.estimatedMonthly, report.usage.measuredMonthly, report.usage.measuredWeekly], [0.01, 3, 7]);

  const markdown = renderMarkdown(report);
  assert.match(markdown, /## 总榜/);
  assert.match(markdown, /填表·字段名/);
  assert.match(markdown, /待补/);
  assert.match(markdown, /70%（60%–80%）/);
  assert.match(markdown, /`b`〔训练〕/);
  assert.match(markdown, /首字 p50/);
  assert.match(markdown, /timeout ×1/);
  assert.match(markdown, /周 50% \/ 月 53%/);
  assert.match(markdown, /0\.013%/);
  assert.equal(summarizeTask([results[0]]).runs, 1);
  assert.equal(b.totals.reasoning, null, "no reasoning count reported is not zero");
  // 简历解析一节：编造率、条数全对紧挨着字段 F1。
  const parse = (run, primary, details) => ({ task: "resume-parse", model: "a", protocol: "chat-completions", runs: 1, at: "",
    score: { primary, label: "字段F1", details: { wrongRate: details.fabricationRate, badFormatRate: details.jsonFailures / 8, runsScored: 8, emptyResults: 0, ...details } },
    requests: [req(run, true, 2000, 800, 30000)] });
  const withParse = buildReport({ results: [...results, parse(1, 0.9, { fabricationRate: 0.02, entryAccuracy: 0.8, jsonFailures: 0 }),
    parse(2, 0.8, { fabricationRate: 0.04, entryAccuracy: 0.6, jsonFailures: 1 })], prices, quota, status });
  const parsed = withParse.models.find((row) => row.model === "a").tasks["resume-parse"];
  assert.deepEqual([parsed.primary, parsed.wrongRate, parsed.entryAccuracy, parsed.badFormatRate, parsed.answers], [0.85, 0.03, 0.7, 0.063, 16]);
  const section = renderMarkdown(withParse).split("## 简历解析")[1];
  assert.match(section, /\| 模型 \| 遍数 \| 主指标 \| 编造率 \| 条数全对 \| 格式错 \| 空结果 \|/);
  assert.match(section, /\| `a` \| 2 \| 85%（80%–90%） \| 3% \| 70% \| 6\.3% \| 0\/16 \|/);
  // 强模型只跑了一部分任务、一遍：没跑的写「—」，遍数少的标出来，平均只算跑过的任务；没有标准价时用标了的参考价。
  const strong = { task: "fill-keys", model: "s", protocol: "chat-completions", runs: 1, at: "",
    score: { primary: 1, label: "填对率", details: { wrongRate: 0, pageRuns: 1, badFormatRate: 0 } }, requests: [req(1, true, 1000, 100, 5000)] };
  const mixedPrices = { models: { ...prices.models, s: { opencode: { input: 2, output: 10 }, official: { input: 2, output: 10, cached: null, kind: "参考价" } } } };
  const history = [{ startedAt: "t0", at: "t1", models: ["a", "b"], tasks: ["fill-keys"], runs: 2, stopWeekly: 65, completed: 4, skipped: 0, incomplete: [], pauses: [], exhausted: {}, stopped: null },
    { startedAt: "t2", at: "t3", models: ["s"], tasks: ["fill-keys"], runs: 1, stopWeekly: 80, completed: 1, skipped: 0, incomplete: 0,
      pauses: [{ from: "t2", to: "t3" }], exhausted: {}, stopped: "周用量 80% 到了 80% 的线" }];
  const mixed = buildReport({ results: [...results, strong], prices: mixedPrices, quota, status, history });
  const s = mixed.models.find((row) => row.model === "s");
  assert.deepEqual([s.average, s.taskCount, mixed.models.find((row) => row.model === "b").taskCount], [1, 1, 2]);
  assert.equal(mixed.fullRuns["fill-keys"], 2);
  const board = renderMarkdown(mixed).split("## 总榜")[1].split("\n## ")[0];
  assert.match(board, /\| `s` \| chat-completions \| 能 \| 100%（1 遍） \| — \| 100% \| 1 \| 0\/1 \| \$0\.0030 \| \$0\.0030（参考价） \|/);
  assert.match(board, /\| `a` \| [^|]+ \| [^|]+ \| 70% \| — \| 70% \| 1 \|/, "a ran both passes: no pass count shown");
  assert.match(board, /待补/);
  const log = renderMarkdown(mixed).split("## 跑分记录")[1];
  assert.match(log, /\| t2 \| t3 \| `s` \| fill-keys \| 1 \| 80% \| 1 \| 0 \| 0 \| 1 \|  \| 周用量 80% 到了 80% 的线 \|/);
  // 结果目录里默认模型的文件名以下划线开头，也要读进来。
  const { loadResults } = await loadReport();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bench-report-test-"));
  try {
    fs.writeFileSync(path.join(dir, "__DEFAULT____fill-keys__r1.json"), JSON.stringify(fill("__DEFAULT__", 1, 0.9, [])));
    fs.writeFileSync(path.join(dir, "_models.json"), JSON.stringify({ models: [{ model: "__DEFAULT__", protocol: "chat-completions" }] }));
    const loaded = loadResults(dir);
    assert.deepEqual(loaded.results.map((result) => result.model), ["__DEFAULT__"]);
    assert.equal(loaded.models.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the command line asks before spending quota and keeps the raw text outside the repository", () => {
  const { spawnSync } = require("node:child_process");
  const script = path.join(__dirname, "..", "scripts", "bench-models.mjs");
  const withKey = { OPENCODE_API_KEY: "sk-test-not-real", OPENCODE_BASE_URL: "https://opencode.example.test/v1" };
  const run = (args, extra = {}) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8",
    env: { ...process.env, OPENCODE_API_KEY: "", OPENCODE_BASE_URL: "", ...extra } });
  const base = ["--models", "a,b", "--tasks", "fill-keys", "--results-dir", path.join(os.tmpdir(), "bench-cli-never-written"), "--raw-dir", path.join(os.tmpdir(), "bench-cli-raw")];
  const noKey = run([...base, "--confirm-paid"]);
  assert.equal(noKey.status, 2);
  assert.match(noKey.stderr, /OPENCODE_API_KEY/);
  const unconfirmed = run(base, withKey);
  assert.equal(unconfirmed.status, 2);
  assert.match(unconfirmed.stderr, /--confirm-paid/);
  const badTask = run(["--models", "a", "--tasks", "nope", "--results-dir", "x", "--raw-dir", "y"], withKey);
  assert.equal(badTask.status, 2);
  assert.match(badTask.stderr, /nope/);
  const inRepo = run(["--models", "a", "--tasks", "fill-keys", "--results-dir", "x", "--raw-dir", path.join(__dirname, "raw"), "--confirm-paid"], withKey);
  assert.equal(inRepo.status, 2);
  assert.match(inRepo.stderr, /仓库外/);
  for (const result of [noKey, unconfirmed, badTask, inRepo]) assert.doesNotMatch(result.stdout + result.stderr, /sk-test-not-real/);
  assert.ok(!fs.existsSync(path.join(os.tmpdir(), "bench-cli-never-written")));
});

test("a usage answer without all three meters counts as a failed check, so three of them stop the bench", async (t) => {
  const { runBench } = await loadBench();
  const tasks = ["fill-keys"];
  for (const empty of [{ ok: true }, { ok: true, rolling: null, weekly: null, monthly: null }, { ok: true, ...meter(50), weekly: { percent: Number.NaN, status: "ok" } }]) {
    const dir = tempDir(t);
    const client = fakeClient({ usage: () => empty });
    const status = await runBench({ models: ["a", "b", "c"], tasks, runs: 1, client, resultsDir: dir, runners: await fakeRunners(tasks), log: quiet, pollMs: 0 });
    assert.match(status.stopped, /查不到用量/, JSON.stringify(empty));
    const usage = fs.readFileSync(path.join(dir, "_usage.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.ok(usage.every((entry) => entry.ok === false && entry.errorCode === "bad_usage"));
  }
});

test("two --models that map to the same file name are refused before anything runs", async (t) => {
  const { runBench } = await loadBench();
  const { safeNameClashes } = await loadCommon();
  assert.deepEqual(safeNameClashes(["a/b", "a_b", "c", "c"]), [["a/b", "a_b"], ["c", "c"]]);
  assert.deepEqual(safeNameClashes(["__DEFAULT__", "hy3", "deepseek-v4.1"]), []);
  const dir = path.join(tempDir(t), "results");
  const client = fakeClient();
  await assert.rejects(runBench({ models: ["vendor/m", "vendor_m"], tasks: ["fill-keys"], runs: 1, client, resultsDir: dir, runners: await fakeRunners(["fill-keys"]), log: quiet, pollMs: 0 }),
    /vendor\/m \/ vendor_m/);
  assert.equal(client.calls.length, 0);
  assert.ok(!fs.existsSync(dir));
});

test("the outside-the-repository check: names that start with two dots, the repository root, other folders and links that lead back in", async (t) => {
  const { insideRepo, ROOT } = await loadCommon();
  assert.equal(insideRepo(ROOT), true);
  assert.equal(insideRepo(path.resolve(ROOT, "..raw")), true, "a folder named ..raw inside the repository");
  assert.equal(insideRepo(path.join(ROOT, "tests", "new-raw-dir")), true, "not created yet");
  assert.equal(insideRepo(path.dirname(ROOT)), false);
  assert.equal(insideRepo(path.join(path.dirname(ROOT), `${path.basename(ROOT)}-raw`)), false, "a sibling whose name starts like the repository");
  assert.equal(insideRepo(tempDir(t)), false);
  // 仓库外的链接指回仓库：按真实位置算在仓库里（Windows 用目录联接，不要管理员权限）。
  const link = path.join(tempDir(t), "link-into-repo");
  fs.symlinkSync(path.join(ROOT, "tests"), link, "junction");
  assert.equal(insideRepo(link), true);
  assert.equal(insideRepo(path.join(link, "raw", "r1")), true, "a path under the link that does not exist yet");
});

test("--runs must be a whole number from 1 to the maximum", async () => {
  const { parseRuns } = await loadCommon();
  assert.equal(parseRuns(undefined, { fallback: 3 }), 3);
  assert.equal(parseRuns("", { fallback: 1 }), 1);
  assert.equal(parseRuns("2"), 2);
  for (const bad of ["1.5", "0", "-1", "abc", "11", "Infinity"]) assert.equal(parseRuns(bad, { max: 10 }), null, bad);
});

test("JSONL from an interrupted run: the half-written last record is dropped and trimmed, an earlier broken line is corruption", async (t) => {
  const { parseJsonl, readJsonl, repairJsonlTail, rawWriter } = await loadCommon();
  const good = `${JSON.stringify({ key: "a" })}\n${JSON.stringify({ key: "b" })}\n`;
  assert.deepEqual(parseJsonl(`${good}{"key":"c","rep`), { records: [{ key: "a" }, { key: "b" }], partial: true });
  assert.deepEqual(parseJsonl(`${good}{"key":"c"}`), { records: [{ key: "a" }, { key: "b" }, { key: "c" }], partial: false }, "complete but no newline yet");
  assert.deepEqual(parseJsonl(good.replace(/\n/g, "\r\n")).records, [{ key: "a" }, { key: "b" }]);
  assert.throws(() => parseJsonl(`{"key":"a"\n${good}`, { source: "raw.jsonl" }), /raw\.jsonl 第 1 行/);
  const dir = tempDir(t);
  const file = path.join(dir, "m__control-recognition.jsonl");
  fs.writeFileSync(file, `${good}{"key":"c","reply":{"text":"半`);
  assert.deepEqual(readJsonl(file).map((entry) => entry.key), ["a", "b"]);
  assert.equal(repairJsonlTail(file), true);
  assert.equal(fs.readFileSync(file, "utf8"), good);
  assert.deepEqual(readJsonl(path.join(dir, "missing.jsonl")), []);
  // 接着跑：rawWriter 先把半条截掉，新记录另起一行。
  fs.writeFileSync(file, `${good}{"key":"c","rep`);
  rawWriter(dir, "m", "control-recognition")({ key: "d" });
  assert.deepEqual(readJsonl(file).map((entry) => entry.key), ["a", "b", "d"]);
  fs.writeFileSync(file, `${good}{"key":"c"}`);
  rawWriter(dir, "m", "control-recognition")({ key: "d" });
  assert.deepEqual(readJsonl(file).map((entry) => entry.key), ["a", "b", "c", "d"]);
});

test("the report reads an interrupted _usage.jsonl and counts streams that ended without their end marker", async (t) => {
  const { loadResults, buildReport, renderMarkdown } = await loadReport();
  const dir = tempDir(t);
  const row = (extra = {}) => ({ item: "p", run: 1, ok: true, errorCode: null, httpStatus: 200, input: 10, output: 5, reasoning: null, cached: null, ttfbMs: 5, totalMs: 9, ...extra });
  fs.writeFileSync(path.join(dir, "a__deep-analysis__r1.json"), JSON.stringify({ task: "deep-analysis", model: "a", protocol: "chat-completions", runs: 1, at: "t",
    score: { primary: 0.5, label: "F1", details: {} }, requests: [row({ streamIncomplete: true }), row(), row({ ok: false, errorCode: "timeout" })] }));
  fs.writeFileSync(path.join(dir, "_usage.jsonl"), `${JSON.stringify({ ok: true, at: "t0", ...meter(50) })}\n{"ok":true,"at":"t1","wee`);
  const loaded = loadResults(dir);
  assert.equal(loaded.usage.length, 1);
  const report = buildReport({ ...loaded, prices: { models: {} } });
  assert.equal(report.models[0].tasks["deep-analysis"].streamIncomplete, 1);
  assert.equal(report.models[0].streamIncomplete, 1);
  assert.equal(report.models[0].failed, 1, "a stream that ended early still counts as answered");
  assert.match(renderMarkdown(report), /流没有正常结束 ×1（算成功）/);
});

test("bench-rescore reads raw files whose last record was cut off", async (t) => {
  const { rescoreDir } = await import("../scripts/bench-rescore.mjs");
  const api = await import("../scripts/eval-control-recognition.mjs");
  const resultsDir = tempDir(t);
  const rawDir = tempDir(t);
  const items = api.buildItems(api.loadCases());
  const lines = [];
  const first = await api.evaluate(items, api.mockModel("expected"), { runs: 1, onReply: (key, reply, meta) => lines.push(JSON.stringify({ key, ...meta, run: meta.run + 1, reply })) });
  const result = api.benchOutput("m", first, { runs: 1, protocol: "chat-completions" });
  fs.writeFileSync(path.join(resultsDir, "m__control-recognition__r1.json"), JSON.stringify(result));
  fs.mkdirSync(path.join(rawDir, "r1"));
  fs.writeFileSync(path.join(rawDir, "r1", "m__control-recognition.jsonl"), `${lines.join("\n")}\n${lines[0].slice(0, 25)}`);
  const summary = await rescoreDir({ resultsDir, rawDir, log: quiet });
  assert.equal(summary.rescored, 1);
  assert.equal(summary.missingReplies, 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(resultsDir, "m__control-recognition__r1.json"), "utf8")).score.primary, 1);
});

test("the command line refuses a fractional --runs and models that share a file name", () => {
  const { spawnSync } = require("node:child_process");
  const script = path.join(__dirname, "..", "scripts", "bench-models.mjs");
  const run = (args) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env: { ...process.env, OPENCODE_API_KEY: "", OPENCODE_BASE_URL: "" } });
  const base = ["--tasks", "fill-keys", "--results-dir", path.join(os.tmpdir(), "bench-cli-never-written"), "--raw-dir", path.join(os.tmpdir(), "bench-cli-raw")];
  const fractional = run(["--models", "a", ...base, "--runs", "1.5"]);
  assert.equal(fractional.status, 2);
  assert.match(fractional.stderr, /--runs/);
  const clash = run(["--models", "x/y,x_y", ...base]);
  assert.equal(clash.status, 2);
  assert.match(clash.stderr, /x\/y \/ x_y/);
  assert.ok(!fs.existsSync(path.join(os.tmpdir(), "bench-cli-never-written")));
});

test("exit codes: 3 when the bench stopped, 4 when a task errored or nothing finished, 0 otherwise", async () => {
  const { exitCodeOf } = await loadBench();
  assert.equal(exitCodeOf({ stopped: "周用量到线", completed: 2, skipped: 0, incomplete: [] }), 3);
  assert.equal(exitCodeOf({ stopped: null, completed: 3, skipped: 0, incomplete: [{ why: "error: boom" }] }), 4);
  assert.equal(exitCodeOf({ stopped: null, completed: 0, skipped: 0, incomplete: [{ why: "quota_exhausted" }] }), 4, "nothing finished at all");
  assert.equal(exitCodeOf({ stopped: null, completed: 0, skipped: 4, incomplete: [] }), 0, "everything was already there");
  assert.equal(exitCodeOf({ stopped: null, completed: 3, skipped: 0, incomplete: [{ why: "quota_exhausted" }] }), 0, "one model out of quota is not a failure");
});

test("the bench trims a half-written last line from its own JSONL logs before appending", async (t) => {
  const { runBench } = await loadBench();
  const { parseJsonl } = await loadCommon();
  const dir = tempDir(t);
  const tasks = ["fill-keys"];
  fs.writeFileSync(path.join(dir, "_usage.jsonl"), `${JSON.stringify({ ok: true, at: "t0", ...meter(40) })}\n{"ok":true,"at":"t1","wee`);
  fs.writeFileSync(path.join(dir, "_runs.jsonl"), JSON.stringify({ at: "earlier", completed: 1 }));
  await runBench({ models: ["a"], tasks, runs: 1, client: fakeClient(), resultsDir: dir, runners: await fakeRunners(tasks), log: quiet, pollMs: 0 });
  for (const name of ["_usage.jsonl", "_runs.jsonl", "_quota.jsonl"]) {
    const parsed = parseJsonl(fs.readFileSync(path.join(dir, name), "utf8"));
    assert.equal(parsed.partial, false, name);
  }
  const usage = parseJsonl(fs.readFileSync(path.join(dir, "_usage.jsonl"), "utf8")).records;
  assert.deepEqual(usage.map((entry) => entry.phase), [undefined, "before", "after", "end"]);
  const runsLog = parseJsonl(fs.readFileSync(path.join(dir, "_runs.jsonl"), "utf8")).records;
  assert.deepEqual(runsLog.map((entry) => entry.at === "earlier"), [true, false], "the complete record missing its newline is kept");
});

test("bench-rescore also rescores resume-parse from its raw replies", async (t) => {
  const { rescoreDir } = await import("../scripts/bench-rescore.mjs");
  const rp = await import("../scripts/eval-resume-parse.mjs");
  const resultsDir = tempDir(t);
  const rawDir = tempDir(t);
  const corpus = rp.loadCorpus();
  const client = { async complete(args) {
    const item = corpus.find((c) => args.user.endsWith(c.text));
    return { ok: true, text: rp.mockReply("expected", item.expected), errorCode: null, httpStatus: 200, protocol: "chat-completions", usage: null, timing: { ttfbMs: null, totalMs: 1 } };
  } };
  const result = await rp.runBenchTask({ model: "vendor/m", client, rawDir: path.join(rawDir, "r2"), corpus });
  const stored = { ...result, score: { ...result.score, primary: 0.5 } };
  fs.writeFileSync(path.join(resultsDir, "vendor_m__resume-parse__r2.json"), JSON.stringify(stored));
  const summary = await rescoreDir({ resultsDir, rawDir, log: quiet });
  assert.deepEqual([summary.rescored, summary.missingReplies], [1, 0]);
  const after = JSON.parse(fs.readFileSync(path.join(resultsDir, "vendor_m__resume-parse__r2.json"), "utf8"));
  assert.equal(after.score.primary, result.score.primary);
  assert.ok(after.rescoredAt);
});

test("a model that hits its quota keeps the tasks that already finished in that pass", async (t) => {
  const { runBench, resultFile } = await loadBench();
  const dir = tempDir(t);
  const tasks = ["fill-keys", "fill-values", "deep-analysis"];
  // fill-keys 马上答完；fill-values 晚一点撞限额；deep-analysis 在撞限额之后才发，被挡下。
  const client = fakeClient({ reply: (model, args) => {
    if (args.user.startsWith("fill-values")) return new Promise((resolve) => setTimeout(() => resolve(quotaReply(null, "insufficient balance")), 20));
    if (args.user.startsWith("deep-analysis")) return new Promise((resolve) => setTimeout(() => resolve(okReply(model)), 60));
    return okReply(model);
  } });
  const status = await runBench({ models: ["a"], tasks, runs: 1, client, resultsDir: dir, runners: await fakeRunners(tasks, { perTask: 2 }), log: quiet, pollMs: 0 });
  assert.ok(status.exhausted.a);
  assert.ok(fs.existsSync(resultFile(dir, "a", "fill-keys", 1)), "finished before the quota hit: kept");
  assert.ok(!fs.existsSync(resultFile(dir, "a", "fill-values", 1)));
  assert.deepEqual(status.incomplete.map((entry) => [entry.task, entry.why]).sort(), [["deep-analysis", "quota_exhausted"], ["fill-values", "quota_exhausted"]]);
  assert.equal(status.completed, 1);
});

test("the command line drops repeated --models and --tasks, keeping their order", () => {
  const { spawnSync } = require("node:child_process");
  const script = path.join(__dirname, "..", "scripts", "bench-models.mjs");
  const run = spawnSync(process.execPath, [script, "--models", "b,a,b", "--tasks", "fill-keys,fill-keys", "--results-dir", path.join(os.tmpdir(), "bench-cli-never-written"),
    "--raw-dir", path.join(os.tmpdir(), "bench-cli-raw")], { encoding: "utf8", env: { ...process.env, OPENCODE_API_KEY: "sk-test-not-real", OPENCODE_BASE_URL: "https://opencode.example.test/v1" } });
  assert.equal(run.status, 2);
  assert.doesNotMatch(run.stderr, /同一个结果文件名/, "a repeated name is dropped, not reported as a clash");
  assert.match(run.stderr, /2 个模型各跑 1 个任务/);
});

test("the report groups rescored results by the scorer that produced their scores", async () => {
  const { buildReport } = await loadReport();
  const versions = { product: { commit: "abc1234", key: "abc1234" }, scorer: { key: "s-old" }, corpus: { name: "repo", key: "c1" } };
  const result = (model, extra = {}) => ({ task: "fill-keys-hard", model, protocol: "chat-completions", runs: 1, at: "t", versions,
    score: { primary: 0.5, label: "AI 填对率", details: {} }, requests: [], ...extra });
  const same = buildReport({ results: [result("a"), result("b")], prices: { models: {} } });
  assert.equal(same.versions.length, 1);
  const mixed = buildReport({ results: [result("a", { scorerAtRescore: { key: "s-new" } }), result("b")], prices: { models: {} } });
  assert.equal(mixed.versions.length, 2, "rescored and not-rescored results are flagged as different versions");
  assert.ok(mixed.versions.some((v) => v.dir.includes("s-new") && v.text.includes("重新打过分")));
});

test("a corpus directory with a noncanonical name is versioned by its own contents", async (t) => {
  const { resolveCorpus } = await import("../scripts/lib/hard-corpus.mjs");
  const root = tempDir(t);
  fs.writeFileSync(path.join(root, "corpus.json"), JSON.stringify({ name: "holdout" }));
  const candidate = path.join(root, "candidate");
  fs.mkdirSync(candidate);
  fs.writeFileSync(path.join(candidate, "resume.json"), "{}");
  fs.writeFileSync(path.join(candidate, "pages.json"), '{"pages":[]}');
  const before = resolveCorpus(candidate, "fill");
  assert.equal(before.root, null);
  fs.writeFileSync(path.join(candidate, "pages.json"), '{"pages":[1]}');
  assert.notEqual(resolveCorpus(candidate, "fill").version.key, before.version.key);
});

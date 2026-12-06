// 填表评测交给 ai-worker 的时钟（scripts/lib/page-clock.mjs）：跑分排队等并发位、等暂停的时间不算进 #649 B 的 8 分钟上限。
// 时钟本身的算法；真实的 ai-worker.js 用它判断 8 分钟（假时间，不真等）；bench-models 排队那段确实停表、发请求那段照算。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const loadClock = () => import("../scripts/lib/page-clock.mjs");
const MINUTE = 60_000;

test("页面时钟：停着的时间不走，嵌套只停一次；外面没在停时 counted 不动表；不在 runWithClock 里什么都不做", async () => {
  const { createPageClock, runWithClock, notCounted, counted } = await loadClock();
  let t = 1000;
  const clock = createPageClock(() => t);
  assert.equal(clock.now(), 1000);
  clock.pause();
  clock.pause();
  t += 500;
  assert.equal(clock.now(), 1000, "停着的时候不走");
  assert.equal(clock.resume(), true);
  t += 100;
  assert.equal(clock.now(), 1000, "还有一段在停");
  clock.resume();
  t += 50;
  assert.equal(clock.now(), 1050);
  assert.equal(clock.pausedMs(), 600);
  assert.equal(clock.resume(), false, "没在停：不动");
  assert.equal(clock.now(), 1050);

  await runWithClock(clock, () => notCounted(async () => {
    t += 1000;
    await counted(async () => { t += 30; });
    t += 2000;
  }));
  assert.equal(clock.now(), 1080, "排队的 3000 不算，发请求的 30 算");
  assert.equal(clock.pausedMs(), 3600);

  await runWithClock(clock, () => counted(async () => { t += 20; }));
  t += 10;
  assert.equal(clock.now(), 1110, "外面没在停：counted 之后时钟照走，不会一直停着");

  assert.equal(await notCounted(async () => "no clock"), "no clock");
  assert.equal(await counted(async () => "no clock"), "no clock");
});

async function threeBatchPage() {
  const hard = await import("../scripts/eval-fill-hard.mjs");
  const full = hard.loadHardCorpusFrom(process.env.BENCH_CORPUS || "");
  const ref = await hard.references(full, "keys");
  const name = Object.keys(ref.batches).find((page) => ref.batches[page] >= 3 && ref.batches[page] <= 10);
  return { full, page: full.pages.find((p) => p.name === name), batches: ref.batches[name] };
}

test("真实的 worker：每批排队 10 分钟、发请求 1 秒，8 分钟上限不拦，批次全发；排队时间算进去时（改之前）第一批之后就停", async () => {
  const { runPage } = await import("../scripts/eval-fill.mjs");
  const { createPageClock, notCounted, counted } = await loadClock();
  const { full, page, batches } = await threeBatchPage();

  let t = 0;
  const queued = async () => notCounted(async () => {
    t += 10 * MINUTE;
    return counted(async () => { t += 1000; return { ok: true, text: "[]" }; });
  });
  const row = await runPage(page, full.resumeFields, { mode: "keys", complete: queued, clock: createPageClock(() => t) });
  assert.equal(row.requests.length, batches, "每批都发了");
  assert.equal(row.diagnostics.stopReason, undefined);
  assert.equal(row.queuedMs, batches * 10 * MINUTE);

  t = 0;
  const counting = async () => { t += 10 * MINUTE + 1000; return { ok: true, text: "[]" }; };
  const before = await runPage(page, full.resumeFields, { mode: "keys", complete: counting, clock: createPageClock(() => t) });
  assert.equal(before.requests.length, 1, "等待算进 8 分钟：第一批回来就到点了");
  assert.equal(before.diagnostics.stopReason, "time");
  assert.equal(before.queuedMs, 0);
});

test("bench-models：排在别的任务后面等并发位的时间不算进填表这一页的时钟，发请求的时间照算", async (t) => {
  const { runBench } = await import("../scripts/bench-models.mjs");
  const { requestRow, benchResult } = await import("../scripts/lib/bench-common.mjs");
  const { createPageClock, runWithClock } = await loadClock();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "page-clock-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // 假时间、固定先后，不靠真等：长任务先占住唯一的并发位；填表的请求排上队以后，长任务才「用掉」400 ms 回来；填表的请求自己用 20 ms。
  let now = 0;
  const signal = () => { let open; const promise = new Promise((resolve) => { open = resolve; }); return { promise, open }; };
  const longInFlight = signal();
  const fillQueued = signal();
  const client = {
    async complete(args) {
      if (args.user === "long") {
        longInFlight.open();
        await fillQueued.promise;
        now += 400;
      } else {
        now += 20;
      }
      return { ok: true, text: "[]", errorCode: null, httpStatus: 200, protocol: "chat-completions", usage: null, timing: { ttfbMs: null, totalMs: 1 } };
    },
    usage: async () => ({ ok: true, rolling: { percent: 0, status: "ok" }, weekly: { percent: 10, status: "ok" }, monthly: { percent: 10, status: "ok" } }),
    describe: async (model) => ({ model, errorCode: null, protocol: "chat-completions", productUsable: true, name: null, training: false, monthlyUsage: 0 })
  };
  const seen = {};
  const result = (task, model, reply) => benchResult({ task, model, protocol: "chat-completions", runs: 1,
    score: { primary: 1, label: "成功", details: { pageRuns: 1 } }, requests: [requestRow(task, 1, reply)] });
  const runners = {
    "deep-analysis-hard": async () => async ({ task, model, client: wrapped }) => result(task, model, await wrapped.complete({ system: "s", user: "long" })),
    "fill-keys-hard": async () => async ({ task, model, client: wrapped }) => {
      await longInFlight.promise;
      const clock = createPageClock(() => now);
      const start = clock.now();
      // 请求一交出去就排上队（排队那段从这一刻停表），再放长任务回来。
      const pending = runWithClock(clock, () => wrapped.complete({ system: "s", user: "fill" }));
      fillQueued.open();
      const reply = await pending;
      Object.assign(seen, { counted: clock.now() - start, queued: clock.pausedMs() });
      return result(task, model, reply);
    }
  };
  const status = await runBench({ models: ["a"], tasks: ["deep-analysis-hard", "fill-keys-hard"], runs: 1, client, resultsDir: dir, runners,
    perModel: 1, log: () => {}, pollMs: 0 });
  assert.equal(status.completed, 2);
  assert.deepEqual(seen, { counted: 20, queued: 400 }, "排队的 400 停表，发请求的 20 照算");
});

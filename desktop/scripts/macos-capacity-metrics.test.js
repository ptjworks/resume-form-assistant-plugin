import assert from "node:assert/strict";
import test from "node:test";
import { eligibleMetrics } from "./macos-capacity-metrics.js";

const ref = "b".repeat(40);
function candidate() {
  const run = {
    name: "Metrics Acceptance Packages", path: ".github/workflows/metrics-acceptance.yml",
    id: 71, event: "pull_request", run_attempt: 1, status: "completed", conclusion: "failure", head_sha: ref,
  };
  const base = { run_id: 71, run_attempt: 1, status: "completed", head_sha: ref };
  const mac = {
    ...base, name: "build (macos-15, macos-arm64, aarch64-apple-darwin)",
    labels: ["macos-15"], id: 81, conclusion: "cancelled", steps: [],
    runner_id: 0, runner_name: "", runner_group_id: 0, runner_group_name: "",
  };
  const win = {
    ...base, name: "build (windows-latest, windows-x64, x86_64-pc-windows-msvc)",
    labels: ["windows-latest"], id: 82, conclusion: "success", runner_id: 93,
    runner_name: "hosted", runner_group_id: null,
    steps: Array.from({length: 16}, () => ({status: "completed", conclusion: "success"})),
  };
  return { run, attempt: 1, workflowIdentical: true, jobs: [mac, win] };
}

test("Metrics selects only the cancelled arm64 child; never skip a Windows repack", async () => {
  const input = candidate();
  const [mac, win] = input.jobs;
  input.jobs.reverse();
  const result = await eligibleMetrics(input);
  assert.equal(result.mac, mac);
  assert.deepEqual(result.other, [win]);
  assert.equal(result.other[0], win);
  input.run.run_attempt = 2;
  input.attempt = 2;
  mac.run_attempt = 2;
  mac.id += 100;
  assert.equal((await eligibleMetrics(input)).mac, mac);
  win.runner_group_id = 0;
  assert.equal((await eligibleMetrics(input)).other[0], win);
});

for (const [label, mutate] of Object.entries({
  "workflow changed": x => x.workflowIdentical = false,
  "store workflow": x => x.run.path = ".github/workflows/release.yml",
  "other display name": x => x.run.name = "Desktop",
  "manual dispatch": x => x.run.event = "workflow_dispatch",
  "fork target event": x => x.run.event = "pull_request_target",
  "entire run cancelled": x => x.run.conclusion = "cancelled",
  "overall success": x => x.run.conclusion = "success",
  "not terminal": x => x.run.status = "in_progress",
  "budget exceeded": x => x.run.run_attempt = 3,
  "future attempt": x => x.attempt = 2,
  "missing Windows": x => x.jobs.pop(),
  "extra label sibling": x => x.jobs.push(x.jobs[0]),
  "duplicate windows": x => x.jobs[0] = x.jobs[1],
  "IDs reused": x => x.jobs[1].id = x.jobs[0].id,
  "unrelated run": x => x.jobs[0].run_id++,
  "Windows head different": x => x.jobs[1].head_sha = "d".repeat(40),
  "stale Mac on retry": x => x.run.run_attempt = x.attempt = 2,
  "Windows future": x => x.jobs[1].run_attempt++,
  "Windows failed": x => x.jobs[1].conclusion = "failure",
  "Windows skipped": x => x.jobs[1].conclusion = "skipped",
  "Windows nonterminal": x => x.jobs[1].status = "queued",
  "Windows empty steps": x => x.jobs[1].steps = [],
  "Windows step failed": x => x.jobs[1].steps[3].conclusion = "failure",
  "Windows unassigned": x => x.jobs[1].runner_id = 0,
  "Windows wrong pool": x => x.jobs[1].labels = ["windows-2025"],
  "Mac ordinary code failure": x => x.jobs[0].conclusion = "failure",
  "Mac skipped": x => x.jobs[0].conclusion = "skipped",
  "Mac assigned": x => x.jobs[0].runner_id = 87,
  "Mac group assigned": x => x.jobs[0].runner_group_name = "internal",
  "Mac nonempty step": x => x.jobs[0].steps = [{}],
  "Mac missing steps": x => delete x.jobs[0].steps,
  "Mac name drift": x => x.jobs[0].name += " ",
  "Mac additional label": x => x.jobs[0].labels.push("self-hosted"),
  "Mac unobserved platform": x => x.jobs[0].labels = ["macos-latest"],
})) {
  test("Metrics refuses " + label, async () => {
    const input = candidate();
    mutate(input);
    assert.equal(await eligibleMetrics(input), false);
  });
}

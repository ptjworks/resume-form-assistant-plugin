import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { retryCapacity } from "./macos-capacity-retry.js";

const owner = "org/repo";
const sha = "a".repeat(40);
const tip = "b".repeat(40);
const fileSha = "c".repeat(40);
const clock = Date.parse("2026-12-29T12:00:00Z");
const admin = { login: "maintainer", type: "User", id: 19 };
const bot = { login: "github-actions[bot]", type: "Bot", id: 41898282 };

// Hosted macos-15, no runner assigned (Desktop 52292113702, first two attempts).
const annotations = [
  { path: ".github", start_line: 1, annotation_level: "notice",
    message: "Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times." },
  { path: ".github", start_line: 1, annotation_level: "failure",
    message: "The job was not acquired by Runner of type hosted even after multiple attempts" },
];

function fixture(event = "push", attempt = 1, metrics = false) {
  const release = ["workflow_dispatch", "tag"].includes(event);
  const repository = { id: 10, full_name: owner, default_branch: "main" };
  const branch = event === "push" ? "main" : event === "tag" ? "desktop-v1.2.3-beta.1" : "user/fix";
  const run = {
    name: release ? "Release Desktop" : "Desktop",
    path: ".github/workflows/" + (release ? "desktop-release" : "desktop") + ".yml",
    id: 52292113702, run_number: 1701, check_suite_id: 8008, workflow_id: 123,
    head_sha: event === "push" ? sha : tip, head_branch: branch,
    status: "completed", conclusion: "failure", event: event === "tag" ? "push" : event,
    run_attempt: attempt, updated_at: new Date(clock - 20000).toISOString(),
    actor: admin, triggering_actor: attempt === 1 ? admin : bot, repository, head_repository: repository,
    pull_requests: [],
  };
  if (metrics) {
    run.name = "Metrics Acceptance Packages";
    run.path = ".github/workflows/metrics-acceptance.yml";
  }
  const pr = {
    number: 779, state: "open", draft: false, user: { type: "User", login: "author", id: 41 },
    head: { ref: branch, sha: run.head_sha, repo: repository },
    base: { ref: "main", sha, repo: repository },
    merge_commit_sha: "d".repeat(40),
  };
  if (event === "pull_request") run.pull_requests = [structuredClone(pr)];
  const eventBody = { action: "completed", workflow_run: structuredClone(run), repository };
  const data = new Map();
  const ids = [161717950072,161741432818];
  const url = n => `/actions/runs/${run.id}/attempts/${n}/jobs?per_page=100`;
  for (let n = 1; n <= Math.min(2,attempt); n++) {
    const base = { status: "completed", run_id: run.id, run_attempt: n, head_sha: run.head_sha };
    const mac = { ...base, name: "macos-arm64", id: ids[n-1], conclusion: "cancelled",
      labels: ["macos-15"], runner_id: 0, runner_name: "", runner_group_id: 0, runner_group_name: "", steps: [] };
    const jobs = [mac];
    if (n === 1) jobs.push({ ...base, name: "windows-x64", id: 161717949823, conclusion: "success",
      labels: ["windows-latest"], runner_id: 55, runner_name:"hosted", steps: [{ name: "build", status: "completed", conclusion: "success" }] });
    if (release) jobs.push({ ...base, name: "release", id: 400+n, conclusion: "skipped", steps: [] });
    if (metrics) {
      mac.name = "build (macos-15, macos-arm64, aarch64-apple-darwin)";
      if (n===1) jobs[1].name = "build (windows-latest, windows-x64, x86_64-pc-windows-msvc)";
    }
    data.set(url(n), { total_count: jobs.length, jobs });
    data.set("/check-runs/" + mac.id, {
      name: mac.name, id: mac.id, app: { slug: "github-actions" }, head_sha: run.head_sha,
      check_suite: { id: run.check_suite_id }, status: "completed", conclusion: "cancelled",
      output: { annotations_count: 2 },
    });
    data.set(`/check-runs/${mac.id}/annotations`, structuredClone(annotations));
  }
  data.set("/pulls/779",pr);
  data.set("/actions/runs/"+run.id,run);
  data.set("/git/ref/heads/main", { ref: "refs/heads/main", object: { type: "commit", sha } });
  data.set("/git/ref/heads/"+branch,{ref:"refs/heads/"+branch,object:{type:"commit",sha:run.head_sha}});
  for (const user of [admin,pr.user]) {
    data.set("/collaborators/"+user.login+"/permission", { permission: "write", user });
  }
  for (const rev of [sha,run.head_sha]) data.set(`/contents/${run.path}?ref=${rev}`,
    { type:"file", path:run.path, sha:fileSha });
  const latest = { workflow_runs: [structuredClone(run)] };
  data.set(`/actions/workflows/123/runs?branch=${encodeURIComponent(branch)}&per_page=1`,latest);
  const calls = [], sleeps = [], posts = [];
  async function get(path) {
    calls.push(path);
    if (!data.has(path)) throw Object.assign(Error("Missing route"), {status:404});
    return structuredClone(data.get(path));
  }
  const runIt = options => retryCapacity({ event:eventBody, repo:owner, sha, get,
    post:path => posts.push(path), wait:ms => sleeps.push(ms), now:()=>clock, ...options });
  return { runIt, data, eventBody, run, pr, latest, calls, posts, sleeps,
    first:data.get(url(1)), last:data.get(url(Math.min(attempt,2))),
    notices:data.get(`/check-runs/${ids[0]}/annotations`), check:data.get("/check-runs/"+ids[0]) };
}

for (const event of ["push","pull_request","workflow_dispatch"]) {
  test(event+" retries only this attempt's Mac, never the successful sibling",async()=>{
    for (const attempt of [1,2]) {
      const f=fixture(event,attempt);
      assert.equal(await f.runIt(),true);
      assert.deepEqual(f.posts, [`/actions/jobs/${attempt===1?161717950072:161741432818}/rerun`]);
      assert.deepEqual(f.sleeps,[attempt===1?120000:300000]);
      assert.equal(f.calls.filter(k=>k==="/actions/runs/52292113702").length,2);
    }
  });
}

test("missing evidence or a different cancellation never retries",async()=>{
  const cases = [
    f=>f.notices.pop(),f=>f.notices.push(f.notices[0]),f=>f.notices[0].path="desktop",
    f=>f.notices[1].message="Canceling since a higher priority waiting request for metrics-acceptance-758 exists",
    f=>f.notices[1].message="The operation was canceled.",
    f=>f.notices[0].message+=" extra",f=>f.check.app.slug="other",f=>f.check.head_sha=tip,
    f=>f.check.output.annotations_count=3, f=>f.check.check_suite.id++,
    f=>f.first.jobs[0].runner_id=55,f=>f.first.jobs[0].runner_group_name="hosted",
    f=>f.first.jobs[0].labels.push("self-hosted"),f=>f.first.jobs[0].steps.push({}),
    f=>f.first.jobs[0].conclusion="failure",f=>f.first.jobs[1].conclusion="failure",
    f=>f.first.jobs[1].conclusion="cancelled",f=>f.first.jobs[1].steps=[],f=>f.first.jobs[1].steps[0].conclusion="failure",
    f=>f.first.total_count++,f=>f.first.jobs.reverse() && f.first.jobs[0].run_attempt++,
    f=>f.run.conclusion="cancelled",f=>f.run.path=".github/workflows/other.yml",
    f=>f.run.updated_at=new Date(clock-3700000).toISOString(),
    f=>f.latest.workflow_runs[0].id++, f=>f.first.jobs[1].run_id++,
  ];
  for (const change of cases) {
    const f=fixture();
    change(f);
    assert.equal(await f.runIt(),false,change.toString());
    assert.deepEqual(f.posts,[]);
  }
});

test("PR head, owner and workflow are trusted and up to date",async()=>{
  for (const change of [
    f=>f.pr.state="closed",f=>f.pr.head.sha=sha,f=>f.pr.base.sha=tip,
    f=>f.pr.head.repo={id:11,full_name:"fork/repo"},f=>f.run.pull_requests=[],
    f=>f.data.get("/collaborators/author/permission").permission="read",
    f=>f.data.get("/collaborators/maintainer/permission").permission="triage",
    f=>f.data.get("/git/ref/heads/main").object.sha=tip,
    f=>f.data.get("/contents/"+f.run.path+"?ref="+tip).sha=tip,
    f=>f.eventBody.workflow_run.head_repository={id:11,full_name:"fork/repo"},
  ]) {
    const f=fixture("pull_request");change(f);
    assert.equal(await f.runIt(),false,change.toString());
    assert.deepEqual(f.posts,[]);
  }
});

test("newer attempts, PR updates, removed permissions and superseding runs win during backoff", async()=>{
  for (const change of [
    f=>f.run.run_attempt++,f=>f.pr.head.sha=sha,f=>f.run.conclusion="success",
    f=>f.latest.workflow_runs[0].id++,f=>f.run.status="in_progress",
    f=>f.data.get("/collaborators/author/permission").permission="read",
    f=>f.first.jobs[0].steps=[{}],f=>f.notices.pop(),f=>f.data.get("/git/ref/heads/user/fix").object.sha=sha,
  ]) {
    const f=fixture("pull_request");
    assert.equal(await f.runIt({wait:async()=>change(f)}),false,change.toString());
    assert.deepEqual(f.posts,[]);
  }
});

test("never reuse a job or replenish the budget after a human rerun, failed history or third attempt",async()=>{
  for (const change of [
    f=>f.run.triggering_actor=admin, f=>f.run.triggering_actor={...bot,id:12},
    f=>f.last.jobs[0].id=f.first.jobs[0].id,f=>f.first.jobs[1].conclusion="failure",
    f=>f.first.jobs[0].steps=[{number:1}],f=>f.last.jobs[0].run_attempt=1,
    f=>f.notices[0].annotation_level="warning",
  ]) {
    const f=fixture("push",2);change(f);
    assert.equal(await f.runIt(),false,change.toString());
    assert.deepEqual(f.posts,[]);
  }
  const last=fixture("push",3);
  assert.equal(await last.runIt(),false);
  assert.deepEqual(last.calls,[]);
});

test("dispatch disallows ambiguous tags, edited workflow and started release",async()=>{
  for (const change of [
    f=>f.data.set("/git/ref/tags/user/fix",{}),
    f=>f.data.get("/contents/"+f.run.path+"?ref="+tip).sha=tip,
    f=>f.first.jobs[2].conclusion="success",f=>f.first.jobs[2].steps=[{}],
  ]) {
    const f=fixture("workflow_dispatch");change(f);
    assert.equal(await f.runIt(),false);
    assert.deepEqual(f.posts,[]);
  }
});

test("only explicitly authorized new beta tags can reach the targeted POST",async()=>{
  const blocked=fixture("tag");
  assert.equal(await blocked.runIt({beta:async()=>false}),false);
  const approved=fixture("tag");
  let audits=0;
  assert.equal(await approved.runIt({beta:async({workflowIdentical})=>{audits++;return workflowIdentical;}}),true);
  assert.equal(audits,2);
  assert.deepEqual(approved.posts,["/actions/jobs/161717950072/rerun"]);
  const failed=fixture("tag");failed.first.jobs[1].conclusion="failure";
  assert.equal(await failed.runIt({beta:async()=>true}),false);
  const stable=fixture("tag");
  stable.eventBody.workflow_run.head_branch="desktop-v1.2.3";
  assert.equal(await stable.runIt({beta:async()=>true}),false);
  assert.deepEqual(stable.calls,[]);
});

test("ambiguous API response or network failure never starts another request",async()=>{
  const f=fixture();
  await assert.rejects(f.runIt({get:async()=>{throw Error("unavailable");}}));
  assert.deepEqual(f.posts,[]);
  let calls=0;
  await assert.rejects(f.runIt({post:async()=>{calls++;throw Error("unknown");}}));
  assert.equal(calls,1);
});

test("controller loads only its default commit, no artifacts, privileged repository write, input URL or execution",()=>{
  const wf=readFileSync(new URL("../../.github/workflows/desktop-macos-capacity-retry.yml",import.meta.url),"utf8");
  assert.match(wf,/ref: \$\{\{ github.sha \}\}/);
  assert.match(wf,/persist-credentials: false/);
  assert.match(wf,/actions: write[\s\S]*?checks: read[\s\S]*?contents: read[\s\S]*?pull-requests: read/);
  assert.doesNotMatch(wf,/head_sha|download-artifact|workflow_dispatch:|contents: write|npm (ci|install)|pull_request_target/);
  const code=readFileSync(new URL("./macos-capacity-retry.js",import.meta.url),"utf8");
  assert.doesNotMatch(code,/child_process|\.check_run_url|workflow_run\.url|process\.env\.PATH/);
});

test("Metrics uses the same trust and capacity checks, including supersession during delay", async () => {
  for (const n of [1, 2]) {
    const f = fixture("pull_request", n, true);
    assert.equal(await f.runIt(), true);
    assert.deepEqual(f.posts, ["/actions/jobs/" + f.last.jobs[0].id + "/rerun"]);
  }
  const f = fixture("pull_request", 1, true);
  assert.equal(await f.runIt({ wait: async () => f.latest.workflow_runs[0].id++ }), false);
  assert.deepEqual(f.posts, []);
  const superseded = fixture("pull_request", 1, true);
  superseded.notices[1].message =
    "Canceling since a higher priority waiting request for metrics-acceptance-758 exists";
  assert.equal(await superseded.runIt(), false);
  assert.deepEqual(superseded.sleeps, []);
});

test("a carried Windows success may be represented by a fresh job id in attempt 2", async () => {
  const f = fixture("push", 2);
  f.last.jobs.push({ ...f.first.jobs[1], run_attempt: 2, id: 161741435445 });
  f.last.total_count++;
  assert.equal(await f.runIt(), true);
  assert.deepEqual(f.posts, ["/actions/jobs/161741432818/rerun"]);
});

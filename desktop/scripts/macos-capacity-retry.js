// Run only from the trusted default-branch workflow_run controller. The source
// workflow is data. No workflow output, PR code or artifact is evaluated here.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { eligibleBeta } from "./macos-capacity-beta.js";
import { eligibleMetrics } from "./macos-capacity-metrics.js";

const workflows = new Map([
  ["Desktop", "desktop.yml"],
  ["Release Desktop", "desktop-release.yml"],
  ["Metrics Acceptance Packages", "metrics-acceptance.yml"],
]);
const retrySeconds = [120, 300];
const capacityMessages = {
  failure: "The job was not acquired by Runner of type hosted even after multiple attempts",
  notice: "Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times.",
};

const positive = id => Number.isSafeInteger(id) && id > 0;
const commit = sha => typeof sha === "string" && /^[0-9a-f]{40}$/.test(sha);
const validBranch = value => typeof value === "string" &&
  value.split("/").every(part => /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(part) && !part.endsWith("."));
const done = (job, conclusion) => job?.status === "completed" && job.conclusion === conclusion;
const sameRepo = (repo, source) =>
  repo?.full_name === source?.full_name && positive(repo?.id) && repo.id === source?.id;

async function writeMember(get, user) {
  if (user?.type !== "User" || !positive(user.id) || !/^[A-Za-z0-9-]+$/.test(user.login)) return false;
  const result = await get(`/collaborators/${user.login}/permission`);
  return result.user?.id === user.id && ["admin", "maintain", "write"].includes(result.permission);
}

async function currentBranch(get, run, repository, sha) {
  const branch = run.head_branch;
  if (!validBranch(branch)) return false;
  const head = await get(`/git/ref/heads/${branch}`);
  if (head.ref !== "refs/heads/" + branch || head.object?.type !== "commit" ||
      head.object.sha !== run.head_sha) return false;
  if (run.event === "workflow_dispatch") {
    // A workflow_dispatch can name a tag. A same-named branch is ambiguous.
    try {
      await get(`/git/ref/tags/${branch}`);
      return false;
    } catch (error) {
      if (error.status !== 404) throw error;
    }
    return true;
  }
  if (run.event === "push") return branch === repository.default_branch;
  if (run.pull_requests?.length !== 1) return false;
  const [link] = run.pull_requests;
  if (!positive(link.number) || link.head?.repo?.id !== repository.id ||
      link.base?.repo?.id !== repository.id || link.head.ref !== branch ||
      link.head.sha !== run.head_sha || link.base.ref !== repository.default_branch ||
      link.base.sha !== sha) return false;
  // Actions REST head_sha is the PR head commit, not refs/pull/N/merge.
  const pr = await get(`/pulls/${link.number}`);
  return pr.state === "open" && pr.number === link.number && !pr.draft &&
    sameRepo(repository, pr.head?.repo) && sameRepo(repository, pr.base?.repo) &&
    pr.head.ref === branch && pr.head.sha === run.head_sha &&
    pr.base.ref === repository.default_branch && pr.base.sha === sha &&
    await writeMember(get, pr.user);
}

async function capacity(get, run, job) {
  if (!done(job, "cancelled") || job.runner_id !== 0 || job.runner_name !== "" ||
      job.runner_group_id !== 0 || job.runner_group_name !== "" ||
      !Array.isArray(job.steps) || job.steps.length !== 0 ||
      job.labels?.length !== 1 || job.labels[0] !== "macos-15") return false;
  const check = await get(`/check-runs/${job.id}`);
  if (!done(check, "cancelled") || check.id !== job.id || check.name !== job.name ||
      check.app?.slug !== "github-actions" || check.check_suite?.id !== run.check_suite_id ||
      check.head_sha !== run.head_sha || check.output?.annotations_count !== 2) return false;
  const list = await get(`/check-runs/${job.id}/annotations`);
  return list.length === 2 && Object.entries(capacityMessages).every(([level, message]) =>
    list.some(a => a.path === ".github" && a.start_line === 1 &&
      a.annotation_level === level && a.message === message));
}

function desktopMatrix(run, jobs) {
  if (run.name === "Release Desktop") {
    if (jobs.length !== 3 || !jobs.some(j => j.name === "release" && done(j, "skipped") && Array.isArray(j.steps) && !j.steps.length)) return false;
  } else if (jobs.length !== 2) return false;
  const mac = jobs.find(j => j.name === "macos-arm64");
  const win = jobs.find(j => j.name === "windows-x64");
  return mac && done(win, "success") && win.labels?.length === 1 &&
    win.labels[0] === "windows-latest" && positive(win.runner_id) && Boolean(win.runner_name) &&
    Array.isArray(win.steps) && win.steps.length > 0 &&
    win.steps.every(step => step?.status === "completed" && ["success","skipped"].includes(step.conclusion)) &&
    win.steps.some(step => step.conclusion === "success") &&
    { mac };
}

// The per-attempt endpoint can omit an already successful sibling after a
// selective rerun. Only carry forward verified successes. Re-check each prior
// attempt and never reuse the previous attempt's Mac job ID.
async function target(context, beta, metrics) {
  const { get, run } = context;
  let siblings = [];
  const seen = new Set();
  let job;
  for (let attempt = 1; attempt <= run.run_attempt; attempt++) {
    const result = await get(`/actions/runs/${run.id}/attempts/${attempt}/jobs?per_page=100`);
    const actual = result.jobs;
    if (!Array.isArray(actual) || !actual.length || result.total_count !== actual.length) return;
    for (const j of actual) {
      if (!positive(j.id) || seen.has(j.id) || j.run_id !== run.id || j.run_attempt !== attempt ||
          j.head_sha !== run.head_sha || j.status !== "completed") return;
      seen.add(j.id);
    }
    const jobs = actual.concat(siblings.filter(j => !actual.some(v => v.name === j.name)));
    const params = { ...context, jobs, attempt };
    const selected = run.name === "Metrics Acceptance Packages"
      ? await metrics(params) : desktopMatrix(run, jobs);
    if (!selected || !actual.includes(selected.mac) ||
        !await capacity(get, run, selected.mac)) return;
    if (run.name === "Release Desktop" && run.event === "push" && !await beta(params)) return;
    job = selected.mac;
    siblings = jobs.filter(j => j !== job && (done(j, "success") || done(j, "skipped")));
  }
  return job?.id;
}

function kind(run) {
  if (run.name === "Desktop") return run.event === "push" || run.event === "pull_request";
  if (run.name === "Metrics Acceptance Packages") return run.event === "pull_request";
  return run.name === "Release Desktop" &&
    (run.event === "workflow_dispatch" || run.event === "push" && /^desktop-v\d+\.\d+\.\d+-beta\.[1-9]\d*$/.test(run.head_branch));
}

async function inspect(ctx) {
  const { get, event, sha, repo, beta, metrics, now } = ctx;
  const { repository, workflow_run: original } = event;
  const run = await get(`/actions/runs/${original.id}`);
  if (!done(run, "failure") || !kind(run) || !positive(run.run_number) ||
      !positive(run.check_suite_id) || !commit(run.head_sha) ||
      !sameRepo(repository, run.repository) || !sameRepo(repository, run.head_repository) ||
      !["id","run_attempt","head_sha","head_branch","workflow_id","event","name","path","check_suite_id","run_number"]
        .every(k => run[k] === original[k])) return;
  const age = now() - Date.parse(run.updated_at);
  if (!(age >= 0 && age <= 3600_000)) return;

  const official = run.triggering_actor;
  if (run.run_attempt === 1 && (run.actor?.id !== official?.id ||
      run.actor?.login !== official?.login || official?.type !== "User")) return;
  if (run.run_attempt === 2 && !(official?.id === 41898282 &&
      official.login === "github-actions[bot]" && official.type === "Bot")) return;
  if (!await writeMember(get, run.actor)) return;

  const main = await get("/git/ref/heads/main");
  if (main.ref !== "refs/heads/main" || main.object?.sha !== sha) return;
  if (!(run.event === "push" && run.name === "Release Desktop") &&
      !await currentBranch(get, run, repository, sha)) return;
  const expectedPath = ".github/workflows/" + workflows.get(run.name);
  if (run.path !== expectedPath) return;
  const source = await get(`/contents/${expectedPath}?ref=${run.head_sha}`);
  const trusted = await get(`/contents/${expectedPath}?ref=${sha}`);
  if (source.type !== "file" || trusted.type !== "file" || !commit(trusted.sha) ||
      source.sha !== trusted.sha || source.path !== expectedPath || trusted.path !== expectedPath) return;
  const job = await target({ get, run, repo, sha, workflowIdentical: true }, beta, metrics);
  if (!job) return;

  const branch = encodeURIComponent(run.head_branch);
  const latest = await get(`/actions/workflows/${run.workflow_id}/runs?branch=${branch}&per_page=1`);
  if (latest.workflow_runs?.length !== 1 || latest.workflow_runs[0].id !== run.id ||
      latest.workflow_runs[0].run_attempt !== run.run_attempt || !done(latest.workflow_runs[0], "failure")) return;
  return job;
}

export async function retryCapacity({ event, repo, sha, get, post, wait = sleep,
  now = Date.now, beta = eligibleBeta, metrics = eligibleMetrics }) {
  const { workflow_run: run, repository } = event;
  if (!commit(sha) || repository?.default_branch !== "main" || repository.full_name !== repo ||
      event.action !== "completed" || !done(run, "failure") || !kind(run) ||
      !sameRepo(repository, run.head_repository) || !positive(run.id) || !positive(run.workflow_id) ||
      ![1,2].includes(run.run_attempt)) return false;
  const ctx = { event, repo, sha, get, now, beta, metrics };
  const id = await inspect(ctx);
  if (!id) return false;
  await wait(retrySeconds[run.run_attempt - 1] * 1000);
  if (id !== await inspect(ctx)) return false;
  await post(`/actions/jobs/${id}/rerun`);
  return true;
}

function repositoryApi(repo, token) {
  return async (path, method = "GET") => {
    if (!path.startsWith("/") || path.startsWith("//") || /\\|#|[\r\n]/.test(path)) throw Error("Invalid repository path");
    const root = "https://api.github.com/repos/" + repo + "/";
    const url = new URL(root + path.slice(1));
    if (!url.href.startsWith(root)) throw Error("Refused foreign path");
    const res = await fetch(url, {
      method, redirect: "error", signal: AbortSignal.timeout(12000),
      headers: { Authorization: "Bearer " + token, Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28" },
    });
    if (method === "GET" ? res.status !== 200 : res.status !== 201) {
      throw Object.assign(Error("GitHub request failed"), { status: res.status });
    }
    return method === "GET" ? res.json() : undefined;
  };
}

async function main() {
  const { GITHUB_REPOSITORY: repo, GITHUB_SHA: sha, GH_TOKEN: token } = process.env;
  if (!token || !/^[\w.-]+\/[\w.-]+$/.test(repo) || process.env.GITHUB_EVENT_NAME !== "workflow_run" ||
      process.env.GITHUB_REF !== "refs/heads/main" || process.env.GITHUB_RUN_ATTEMPT !== "1") throw Error("Unexpected controller");
  const api = repositoryApi(repo, token);
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  const retried = await retryCapacity({ event, repo, sha, get: path => api(path), post: path => api(path, "POST") });
  console.log(retried ? "One capacity retry requested." : "No eligible unassigned macOS job.");
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error("Retry refused or unconfirmed; check the source run manually.", error.status || "");
    process.exitCode = 1;
  });
}

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { capacityApproval, eligibleBeta } from "./macos-capacity-beta.js";

const workflow = readFileSync(new URL("../../.github/workflows/desktop-release.yml", import.meta.url), "utf8");
const id = n => n.toString(16).padStart(40, "0");
const tag = "desktop-v0.6.0-beta.2";
const base = id(1);
const derived = id(2);
const note = id(3);

function fixture() {
  const run = { id: 123, head_branch: tag, head_sha: derived, event: "push", path: ".github/workflows/desktop-release.yml", created_at: "2026-12-29T00:01:00Z" };
  const jobs = [
    { name: "windows-x64", run_id: run.id, run_attempt: 1, conclusion: "success", steps: [{ name: "Initial beta tag " + note, conclusion: "success" }] },
    { name: "release", conclusion: "skipped", steps: [] },
  ];
  const original = [
    ["tauri.conf.json", '{\n  "version": "0.6.0"\n}\n'],
    ["Cargo.toml", '[package]\nname = "sample"\nversion = "0.6.0"\n'],
    ["Cargo.lock", '[[package]]\nname = "sample"\nversion = "0.6.0"\n'],
  ];
  const tree = [{ path: "other", sha: id(17), type: "blob", mode: "100644" }];
  const files = {};
  for (const [name, text] of original) {
    const sha = id(tree.length + 10);
    tree.push({ path: "desktop/src-tauri/" + name, sha, type: "blob", mode: "100644" });
    files["/git/blobs/" + sha] = { sha, encoding: "base64", content: Buffer.from(text).toString("base64") };
  }
  const next = tree.map((entry, i) => {
    if (!i) return { ...entry };
    const text = original[i-1][1].replace("0.6.0", "0.6.0-beta.2");
    return { ...entry, sha: createHash("sha1").update(`blob ${text.length}\0${text}`).digest("hex") };
  });
  const paths = {
    ...files,
    ["/git/ref/heads/main"]: { object: { sha: base } },
    ["/git/ref/tags/" + tag]: { ref: "refs/tags/" + tag, object: { sha: note, type: "tag" } },
    ["/git/tags/" + note]: { tag, sha: note, object: { type: "commit", sha: derived },
      tagger: { date: "2026-12-29T00:00:00Z" }, message: capacityApproval(base, tag, derived) + "\n" },
    ["/git/commits/" + derived]: { sha: derived, parents: [{ sha: base }], message: "chore(beta): 0.6.0-beta.2", tree: { sha: id(5) } },
    ["/git/commits/" + base]: { sha: base, tree: { sha: id(4) } },
    [`/git/trees/${id(4)}?recursive=1`]: { sha: id(4), truncated: false, tree },
    [`/git/trees/${id(5)}?recursive=1`]: { sha: id(5), truncated: false, tree: next },
  };
  const get = async path => {
    if (path in paths) return paths[path];
    throw Object.assign(new Error(path), { status:404 });
  };
  return { get, run, sha:base, jobs, attempt:1, workflowIdentical:true, paths,
    target:paths["/git/tags/" + note], candidate:paths["/git/commits/" + derived], next };
}

test("补跑要求维护者选择、原始标记、未进入发布且只有三个版本变化", async () => {
  assert.equal(await eligibleBeta(fixture()), true);
  for (const change of [
    f => { f.target.message = ""; },
    f => { f.target.object.sha = id(8); },
    f => { f.jobs[0].steps = []; },
    f => { f.jobs[0].steps.push(f.jobs[0].steps[0]); },
    f => { f.jobs[0].steps[0].name = "Initial beta tag " + id(8); },
    f => { f.jobs[0].run_attempt = 2; },
    f => { f.jobs[1].conclusion = "failure"; },
    f => { f.jobs[1].steps.push({name:"Create release"}); },
    f => { f.run.created_at = "2026-12-29T00:18:00Z"; },
    f => { f.candidate.parents.push({sha:base}); },
    f => { f.next[0].sha = id(19); },
    f => { f.next[2].mode = "100755"; },
    f => { f.next[3].sha = id(21); },
    f => { f.paths["/git/ref/heads/main"].object.sha = derived; },
    f => { f.paths["/git/ref/tags/" + tag].object.type = "commit"; },
    f => { f.paths["/git/ref/heads/" + tag] = {}; },
    f => { f.paths["/releases/tags/" + tag] = {}; },
  ]) {
    const ctx = fixture();
    change(ctx);
    assert.equal(await eligibleBeta(ctx), false, change.toString());
  }
});

test("第二轮 Windows 的 ID 可变，但授权只能来自首轮成功作业", async () => {
  const ctx = fixture();
  const first = ctx.jobs;
  ctx.attempt = 2;
  ctx.jobs = [{...first[0], id:99, run_attempt:2, steps:[]}, first[1]];
  ctx.paths["/actions/runs/123/attempts/1/jobs?per_page=100"] = { total_count:first.length, jobs:first };
  assert.equal(await eligibleBeta(ctx), true);
  ctx.jobs[0].conclusion = "failure";
  assert.equal(await eligibleBeta(ctx), false);
  ctx.jobs[0].conclusion = "success";
  first[0].steps = [];
  assert.equal(await eligibleBeta(ctx), false);
});

test("有推送权限的原作业在创建前检查所有草稿，分页、异常都不能绕过", () => {
  const create = workflow.slice(workflow.indexOf("- name: Create release"));
  const guard = create.slice(create.indexOf("gh api --paginate"), create.indexOf("gh release create")).trim();
  assert.match(guard, /--paginate --slurp/);
  assert.match(create, /set -euo pipefail/);
  assert.match(workflow, /name: Initial beta tag \$\{\{ steps.initial.outputs.oid \}\}/);
  for (const [pages, status, allowed] of [
    [[[], [{tag_name:"other"}]], 0, true],
    [[[], [{tag_name:tag, draft:true}]], 0, false],
    [[[{tag_name:tag, draft:false}]], 0, false],
    [[[]], 1, false],
    [[], 0, false],
    [[null], 0, false],
  ]) {
    const script = 'set -euo pipefail\ngh() { echo "$PAGES"; return "$STATUS"; }\n' + guard;
    const result = spawnSync("bash", ["-c", script], {
      env: { PATH:process.env.PATH, TAG:tag, GITHUB_REPOSITORY:"synthetic/test", PAGES:JSON.stringify(pages), STATUS:String(status) },
    });
    assert.equal(result.status === 0, allowed, result.stderr?.toString());
  }
});

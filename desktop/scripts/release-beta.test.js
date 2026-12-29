import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { policyFixture } from "./fixtures/policy-approval.mjs";
import { nextBetaVersion } from "./release-beta.js";

const here = dirname(fileURLToPath(import.meta.url));
const script = join(here, "release-beta.js");

test("还没有 beta 时从 beta.1 开始", () => {
  assert.equal(nextBetaVersion("0.1.0", []), "0.1.0-beta.1");
});

test("按数字而不是按字母顺序取下一个：beta.10 之后是 beta.11", () => {
  const tags = ["desktop-v0.1.0-beta.1", "desktop-v0.1.0-beta.2", "desktop-v0.1.0-beta.10"];
  assert.equal(nextBetaVersion("0.1.0", tags), "0.1.0-beta.11");
});

test("别的基础版本、插件的 tag、更早的正式版，都不影响这一版的编号", () => {
  const tags = ["desktop-v0.1.1-beta.7", "v0.4.0", "desktop-v0.0.9", "desktop-v0.1.0-beta.3"];
  assert.equal(nextBetaVersion("0.1.0", tags), "0.1.0-beta.4");
  assert.equal(nextBetaVersion("0.1.1", tags), "0.1.1-beta.8");
});

test("这一版已经正式发布过，就不再出它的 beta", () => {
  assert.throws(() => nextBetaVersion("0.1.0", ["desktop-v0.1.0"]), /已经正式发布/);
});

test("main 上的版本号本身要是正式版本号", () => {
  assert.throws(() => nextBetaVersion("0.1.0-beta.2", []), /1\.2\.3/);
});

// ---------- 下面用真实的 git 仓库走一遍：这个脚本会打 tag 并推送，不能只靠单测对字符串 ----------

const identity = {
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.com",
};

const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...identity } }).trim();

const CONF = '{\n  "productName": "X",\n  "version": "0.1.0"\n}\n';
const TOML = '[package]\nname = "resume-pro-desktop"\nversion = "0.1.0"\n';
const LOCK = '[[package]]\nname = "resume-pro-desktop"\nversion = "0.1.0"\n';

/** 造一个合成远端和工作副本，包含版本文件及政策门禁的虚构资料。 */
function makeRepos({ approved = true } = {}) {
  const base = mkdtempSync(join(tmpdir(), "release-beta-"));
  const origin = join(base, "origin.git");
  git(base, "init", "--bare", "-b", "main", origin);
  const work = join(base, "work");
  git(base, "clone", origin, work);
  git(work, "config", "core.autocrlf", "false");
  // 空仓库克隆下来，HEAD 停在哪个未出生的分支取决于 git 版本；-B 两种情况都成立。
  git(work, "checkout", "-B", "main");
  const dir = join(work, "desktop", "src-tauri");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "tauri.conf.json"), CONF);
  writeFileSync(join(dir, "Cargo.toml"), TOML);
  writeFileSync(join(dir, "Cargo.lock"), LOCK);
  const docs = join(work, "docs");
  mkdirSync(docs);
  const fixture = policyFixture();
  writeFileSync(join(docs, "platform-policy-review.json"), JSON.stringify(approved ? fixture.approved : fixture.draft));
  for (const [file, content] of Object.entries(fixture.contents)) writeFileSync(join(docs, file), content);
  git(work, "add", "-A");
  git(work, "commit", "-m", "init");
  git(work, "push", "-u", "origin", "main");
  return { base, origin, work };
}

function run(work, ...args) {
  try {
    const stdout = execFileSync("node", [script, ...args], {
      cwd: work,
      encoding: "utf8",
      stdio: "pipe",
      env: { ...process.env, ...identity },
    });
    return { code: 0, out: stdout };
  } catch (error) {
    return { code: error.status ?? 1, out: `${error.stdout ?? ""}${error.stderr ?? ""}` };
  }
}

const remoteTags = (origin) => git(origin, "tag", "-l");
const pushArgs = (sha, tag = "desktop-v0.1.0-beta.1") => ["--push", "--base-sha", sha, "--expected-tag", tag];

test("默认只演示：说清楚要打什么，但不改任何东西", () => {
  const { origin, work } = makeRepos();
  const result = run(work);
  assert.equal(result.code, 0, result.out);
  assert.match(result.out, /desktop-v0\.1\.0-beta\.1/);
  assert.match(result.out, /--push/);
  assert.ok(result.out.includes(`--base-sha ${git(origin, "rev-parse", "main")} --expected-tag desktop-v0.1.0-beta.1`));
  assert.equal(remoteTags(origin), "");
  assert.equal(git(work, "tag", "-l"), "");
  assert.equal(git(work, "status", "--porcelain"), "");
});

test("--push：tag 指向改过版本号的提交，main 原封不动，本地不留临时分支；再跑一次编号顺延", () => {
  const { origin, work } = makeRepos();
  const mainBefore = git(origin, "rev-parse", "main");

  const first = run(work, ...pushArgs(mainBefore));
  assert.equal(first.code, 0, first.out);
  assert.equal(remoteTags(origin), "desktop-v0.1.0-beta.1");
  assert.equal(git(origin, "cat-file", "-t", "desktop-v0.1.0-beta.1"), "commit");
  // tag 上的三个文件都是 beta 版本号，且这个提交就在 main 之上一步。
  const tagged = (file) => git(origin, "show", `desktop-v0.1.0-beta.1:desktop/src-tauri/${file}`);
  assert.match(tagged("tauri.conf.json"), /"version": "0\.1\.0-beta\.1"/);
  assert.match(tagged("Cargo.toml"), /version = "0\.1\.0-beta\.1"/);
  assert.match(tagged("Cargo.lock"), /version = "0\.1\.0-beta\.1"/);
  assert.equal(git(origin, "rev-parse", "desktop-v0.1.0-beta.1^"), mainBefore);
  // main 没有被动：远端的 main 还是原来那个提交，本地也回到了 main、工作区干净。
  assert.equal(git(origin, "rev-parse", "main"), mainBefore);
  assert.equal(git(work, "rev-parse", "--abbrev-ref", "HEAD"), "main");
  assert.equal(git(work, "rev-parse", "main"), mainBefore);
  assert.equal(git(work, "status", "--porcelain"), "");
  assert.equal(git(work, "branch", "--list", "beta/*"), "");
  assert.match(readFileSync(join(work, "desktop", "src-tauri", "tauri.conf.json"), "utf8"), /"version": "0\.1\.0"/);

  const staleTag = run(work, ...pushArgs(mainBefore));
  assert.notEqual(staleTag.code, 0);
  assert.match(staleTag.out, /下一枚 beta tag 已不是/);
  assert.equal(remoteTags(origin), "desktop-v0.1.0-beta.1");
  const second = run(work, ...pushArgs(mainBefore, "desktop-v0.1.0-beta.2"));
  assert.equal(second.code, 0, second.out);
  assert.equal(remoteTags(origin).split("\n").sort().join(","), "desktop-v0.1.0-beta.1,desktop-v0.1.0-beta.2");
});

test("工作区有没提交的改动时拒绝，而且什么都没打", () => {
  const { origin, work } = makeRepos();
  writeFileSync(join(work, "notes.txt"), "还没提交");
  const result = run(work, ...pushArgs(git(origin, "rev-parse", "main")));
  assert.notEqual(result.code, 0);
  assert.match(result.out, /未提交/);
  assert.equal(remoteTags(origin), "");
});

test("这一版已经正式发布过就拒绝，并提示先升 main 的版本号", () => {
  const { origin, work } = makeRepos();
  git(work, "tag", "desktop-v0.1.0");
  git(work, "push", "origin", "desktop-v0.1.0");
  const result = run(work, ...pushArgs(git(origin, "rev-parse", "main")));
  assert.notEqual(result.code, 0);
  assert.match(result.out, /已经正式发布/);
  assert.equal(remoteTags(origin), "desktop-v0.1.0");
});

test("本地 main 落后时，拒绝旧验收 SHA，只用明确验收的远端最新 SHA 出 beta", () => {
  const { base, origin, work } = makeRepos();
  // 另一个人往远端 main 推了一个新提交，本地这份没更新。
  const other = join(base, "other");
  git(base, "clone", origin, other);
  writeFileSync(join(other, "later.txt"), "别人后来加的");
  git(other, "add", "-A");
  git(other, "commit", "-m", "later");
  git(other, "push", "origin", "main");
  const latest = git(origin, "rev-parse", "main");
  const old = git(work, "rev-parse", "main");
  assert.notEqual(old, latest);

  const stale = run(work, ...pushArgs(old));
  assert.notEqual(stale.code, 0);
  assert.match(stale.out, /origin\/main 已不是/);
  assert.equal(remoteTags(origin), "");
  assert.equal(git(work, "branch", "--list", "beta/*"), "");

  const result = run(work, ...pushArgs(latest));
  assert.equal(result.code, 0, result.out);
  assert.equal(git(origin, "rev-parse", "desktop-v0.1.0-beta.1^"), latest);
});

test("--push 必须显式写出完整 SHA 和预期 beta tag", () => {
  const { origin, work } = makeRepos();
  const sha = git(origin, "rev-parse", "main");
  for (const args of [["--push"], ["--push", "--base-sha", sha], pushArgs(sha.slice(0, 7))]) {
    const result = run(work, ...args);
    assert.notEqual(result.code, 0);
    assert.match(result.out, /必须提供已验收 CI/);
  }
  assert.equal(remoteTags(origin), "");
  assert.equal(git(work, "branch", "--list", "beta/*"), "");
});

test("未批准的远端协议在打 tag 前拒绝，即使本地分支已批准", () => {
  const { origin, work } = makeRepos({ approved: false });
  const remoteSha = git(origin, "rev-parse", "main");
  writeFileSync(join(work, "docs", "platform-policy-review.json"), JSON.stringify(policyFixture().approved));
  git(work, "add", "docs/platform-policy-review.json");
  git(work, "commit", "-m", "local approval fixture");
  const localSha = git(work, "rev-parse", "HEAD");

  const result = run(work, ...pushArgs(remoteSha));
  assert.notEqual(result.code, 0);
  assert.match(result.out, /尚未由维护者确认/);
  assert.equal(remoteTags(origin), "");
  assert.equal(git(work, "tag", "-l"), "");
  assert.equal(git(work, "branch", "--list", "beta/*"), "");
  assert.equal(git(work, "rev-parse", "HEAD"), localSha);
});

test("远端协议字节和批准摘要不匹配时拒绝出 beta", () => {
  const { origin, work } = makeRepos();
  writeFileSync(join(work, "docs", "privacy-policy.md"), "Altered policy fixture\n");
  git(work, "add", "docs/privacy-policy.md");
  git(work, "commit", "-m", "alter policy fixture");
  git(work, "push", "origin", "main");

  const result = run(work, ...pushArgs(git(origin, "rev-parse", "main")));
  assert.notEqual(result.code, 0);
  assert.match(result.out, /摘要不一致/);
  assert.equal(remoteTags(origin), "");
  assert.equal(git(work, "tag", "-l"), "");
  assert.equal(git(work, "branch", "--list", "beta/*"), "");
});

test("提交钩子额外暂存文件时，beta 提交在打 tag 前拒绝", () => {
  const { origin, work } = makeRepos();
  const sha = git(origin, "rev-parse", "main");
  git(work, "config", "core.hooksPath", ".git/hooks");
  writeFileSync(join(work, ".git", "hooks", "pre-commit"), "#!/bin/sh\nprintf 'fixture' > extra.txt\ngit add extra.txt\n", { mode: 0o755 });
  const result = run(work, ...pushArgs(sha));
  assert.notEqual(result.code, 0);
  assert.match(result.out, /只包含预期的三个版本文件改动/);
  assert.equal(remoteTags(origin), "");
  assert.equal(git(work, "tag", "-l"), "");
  assert.equal(git(work, "branch", "--list", "beta/*"), "");
  assert.equal(git(work, "status", "--porcelain"), "");
});

// ---------- 工作流里的「正式 tag 必须来自 main」：把那一步的脚本原样取出来，在临时仓库里真跑 ----------

const workflow = readFileSync(join(here, "..", "..", ".github", "workflows", "desktop-release.yml"), "utf8")
  .split("\r\n")
  .join("\n");

/** 取出那一步的 shell 脚本：测的是工作流里真正跑的那几行，不是另抄一份。 */
function stableTagStep() {
  const at = workflow.indexOf("- name: Stable tags must come from main");
  assert.ok(at >= 0, "工作流里找不到「Stable tags must come from main」这一步");
  const rest = workflow.slice(at);
  const marker = "        run: |\n";
  const from = rest.indexOf(marker);
  assert.ok(from >= 0, "这一步没有 run 脚本");
  const lines = [];
  for (const line of rest.slice(from + marker.length).split("\n")) {
    if (line.startsWith("          ")) lines.push(line.slice(10));
    else if (line.trim() === "") lines.push("");
    else break;
  }
  return lines.join("\n");
}

/**
 * Windows 上 PATH 里的 bash 可能是没装发行版的 WSL 入口，所以用 Git 自带的：
 * `git --exec-path` 指向 <安装目录>/mingw64/libexec/git-core，往上三层就是安装目录。
 */
function findBash() {
  if (process.platform !== "win32") return "bash";
  const execPath = execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim();
  const candidate = join(resolve(execPath, "..", "..", ".."), "bin", "bash.exe");
  return existsSync(candidate) ? candidate : null;
}
const BASH = findBash();
const noBash = BASH === null;

test(
  "「正式 tag 必须来自 main」这一步会拦住只在 beta 临时分支上的提交，也不放过认不出的后缀",
  { skip: noBash ? "找不到 Git 自带的 bash" : false },
  () => {
    const { work } = makeRepos();
    cpSync(here, join(work, "desktop", "scripts"), { recursive: true });
    const onMain = git(work, "rev-parse", "HEAD");
    git(work, "switch", "-c", "beta/tmp");
    writeFileSync(join(work, "beta-only.txt"), "只在 beta 分支上");
    git(work, "add", "beta-only.txt");
    git(work, "commit", "-m", "beta only");
    const betaOnly = git(work, "rev-parse", "HEAD");
    git(work, "switch", "main");

    const script = stableTagStep();
    const step = (tag, sha) => {
      try {
        execFileSync(BASH, ["-c", script], {
          cwd: work,
          env: { ...process.env, TAG: tag, GITHUB_SHA: sha },
          stdio: "pipe",
        });
        return 0;
      } catch (error) {
        return error.status ?? 1;
      }
    };
    assert.equal(step("desktop-v0.4.0", onMain), 0, "正式 tag 指向 main 上的提交应该通过");
    assert.notEqual(step("desktop-v0.4.0", betaOnly), 0, "正式 tag 指向只在 beta 分支上的提交必须被拒");
    assert.equal(step("desktop-v0.4.0-beta.1", betaOnly), 0, "beta tag 本来就该指向临时提交");
    assert.notEqual(step("desktop-v0.4.0-rc.1", onMain), 0, "认不出的后缀不能通过");
  },
);

test("只有明确允许容量补跑和发布才推送绑定父提交、标签和提交的注记", () => {
  const { origin, work } = makeRepos();
  const tag = "desktop-v0.1.0-beta.1";
  const base = git(origin, "rev-parse", "main");
  const result = run(work, ...pushArgs(base), "--allow-capacity-retry-and-publish");
  assert.equal(result.code, 0, result.out);
  assert.equal(git(origin, "cat-file", "-t", tag), "tag");
  const target = git(origin, "rev-parse", tag + "^{commit}");
  assert.equal(git(origin, "rev-parse", target + "^"), base);
  assert.equal(git(origin, "tag", "-l", tag, "--format=%(contents)").trim(),
    `allow-macos-capacity-retry-and-publish-v1\nbase ${base}\ntag ${tag}\ncommit ${target}`);
});

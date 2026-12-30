import { createHash } from "node:crypto";
import { DESKTOP_TAG_PREFIX, desktopVersion, isBetaVersion, isStableVersion } from "./check-desktop-release.js";
import { packageName, setCargoLockVersion, setCargoTomlVersion, setTauriConfVersion } from "./set-version.js";

// 只授权一个父提交、标签和派生提交。补跑成功后，原发布作业可以自动公开。
export function capacityApproval(base, tag, commit) {
  return `allow-macos-capacity-retry-and-publish-v1\nbase ${base}\ntag ${tag}\ncommit ${commit}`;
}

const oid = /^[0-9a-f]{40}$/;
const folder = "desktop/src-tauri/";
const files = ["tauri.conf.json", "Cargo.toml", "Cargo.lock"].map(name => folder + name);

async function missing(get, path) {
  try {
    await get(path);
    return false;
  } catch (error) {
    if (error.status !== 404) throw error;
    return true;
  }
}

// 只从受信主线读取文件。对候选只读树元数据，不能执行或导入标签里的代码。
async function exactVersionChange(get, base, derived, version) {
  async function readTree(tree) {
    if (!oid.test(tree.sha)) throw new Error("缺少提交树");
    const data = await get(`/git/trees/${tree.sha}?recursive=1`);
    if (data.truncated !== false || data.sha !== tree.sha) throw new Error("提交树不完整");
    const entries = new Map(data.tree.map(entry => [entry.path, entry]));
    if (entries.size !== data.tree.length) throw new Error("重复的树路径");
    return entries;
  }
  const original = await readTree(base.tree);
  const actual = await readTree(derived.tree);
  if (actual.size !== original.size) return false;
  for (const [path, entry] of original) {
    const next = actual.get(path);
    if (!next || next.type !== entry.type || next.mode !== entry.mode) return false;
    if (entry.type === "tree" && (path === "desktop" || path === "desktop/src-tauri")) continue;
    if (!files.includes(path) && next.sha !== entry.sha) return false;
  }
  const [tauriConf, cargoToml, lock] = await Promise.all(files.map(async path => {
    const entry = original.get(path);
    if (entry.type !== "blob" || entry.mode !== "100644" || !oid.test(entry.sha)) throw new Error("版本文件不是普通文件");
    const blob = await get(`/git/blobs/${entry.sha}`);
    if (blob.sha !== entry.sha || blob.encoding !== "base64") throw new Error("无法核对原始文件");
    return Buffer.from(blob.content, "base64").toString("utf8");
  }));
  const stable = desktopVersion({ tauriConf, cargoToml });
  if (!isStableVersion(stable) || !version.startsWith(stable + "-beta.")) return false;
  const expected = [
    setTauriConfVersion(tauriConf, version),
    setCargoTomlVersion(cargoToml, version),
    setCargoLockVersion(lock, packageName(cargoToml), version),
  ];
  return files.every((path, i) => {
    const content = Buffer.from(expected[i]);
    const hash = createHash("sha1").update(`blob ${content.length}\0`).update(content).digest("hex");
    return hash === actual.get(path).sha && hash !== original.get(path).sha;
  });
}

// 公共层先核工作流身份、参与者权限、容量证据和本次作业。任一 REST 错误交给上层停下。
export async function eligibleBeta({ get, run, sha, jobs, attempt, workflowIdentical }) {
  const tag = run.head_branch;
  if (workflowIdentical !== true || run.event !== "push" || run.path !== ".github/workflows/desktop-release.yml"
      || !tag?.startsWith(DESKTOP_TAG_PREFIX) || !isBetaVersion(tag.slice(DESKTOP_TAG_PREFIX.length))
      || !oid.test(sha) || !oid.test(run.head_sha) || ![1, 2].includes(attempt)) return false;
  const version = tag.slice(DESKTOP_TAG_PREFIX.length);
  const ref = await get(`/git/ref/tags/${tag}`);
  if (ref.ref !== `refs/tags/${tag}` || ref.object.type !== "tag" || !oid.test(ref.object.sha)) return false;
  const note = await get(`/git/tags/${ref.object.sha}`);
  if (note.tag !== tag || note.sha !== ref.object.sha || note.object.type !== "commit" || note.object.sha !== run.head_sha
      || note.message.trimEnd() !== capacityApproval(sha, tag, run.head_sha)) return false;
  const age = Date.parse(run.created_at) - Date.parse(note.tagger.date);
  if (!(age >= 0 && age <= 10 * 60_000)) return false;
  const derived = await get(`/git/commits/${run.head_sha}`);
  if (derived.sha !== run.head_sha || derived.parents.length !== 1 || derived.parents[0].sha !== sha
      || derived.message.trimEnd() !== `chore(beta): ${version}`) return false;
  const base = await get(`/git/commits/${sha}`);
  if (base.sha !== sha || !await exactVersionChange(get, base, derived, version)) return false;

  // 用初次 Windows 步骤的名字绑定原标签对象。仅核剥离后的提交无法防同提交重打注记。
  function skipped(list) {
    const releases = list.filter(j => j.name === "release");
    return releases.length === 1 && releases[0].conclusion === "skipped" && releases[0].steps.length === 0;
  }
  if (!skipped(jobs) || !jobs.some(job => job.name === "windows-x64" && job.conclusion === "success")) return false;
  // GitHub 可复制已成功的作业并换 ID；只有初次 Windows 作业能证明最初的标签。
  let first = jobs;
  if (attempt === 2) {
    const page = await get(`/actions/runs/${run.id}/attempts/1/jobs?per_page=100`);
    if (page.total_count !== page.jobs.length || !skipped(page.jobs)) return false;
    first = page.jobs;
  }
  const win = first.filter(j => j.name === "windows-x64");
  if (win.length !== 1 || win[0].conclusion !== "success" || win[0].run_attempt !== 1 || win[0].run_id !== run.id) return false;
  const receipt = win[0].steps.filter(step => step.name.startsWith("Initial beta tag "));
  if (receipt.length !== 1 || receipt[0].name !== "Initial beta tag " + note.sha || receipt[0].conclusion !== "success") return false;
  return await missing(get, `/git/ref/heads/${tag}`) && await missing(get, `/releases/tags/${tag}`)
    && (await get("/git/ref/heads/main")).object.sha === sha
    && (await get(`/git/ref/tags/${tag}`)).object.sha === note.sha;
}

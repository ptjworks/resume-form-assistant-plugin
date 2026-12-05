// 跑分结果按三个版本分开（#649 第 0 步）：
//   product  产品提交：git HEAD，加上工作区有没有没提交的改动（有的话再记这些改动的散列，两份不同的改动不会混在一起）；
//   scorer   打分器：scripts/ 下评测脚本和 scripts/lib/ 的内容散列（改了打分规则、题目怎么发，散列就变）；
//   corpus   语料：难版语料（默认仓库里的 tests/fixtures，--corpus 可换）三个任务子目录的内容散列（不含 README）；普通版任务的语料跟着产品提交走。
// bench-models 把结果写到 <--results-dir>/<三个版本拼成的目录名>/，续跑前逐个结果文件核对 versions，对不上不复用。
// 另记 productTree：只看产品代码（extension/、desktop/src/、desktop 的依赖锁）的散列，提取、大纲的缓存按它分（只改了测评脚本时缓存照样能用）。
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { ROOT } from "./bench-common.mjs";

const sha = (data) => createHash("sha256").update(data).digest("hex");
const short = (hex, n = 12) => String(hex || "").slice(0, n);

function git(args, cwd = ROOT) {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 256 * 1024 * 1024 });
  } catch {
    return null;
  }
}

// 产品代码的范围：跑分加载的插件脚本、桌面端的简历提取和解析，以及桌面端依赖的版本。
export const PRODUCT_PATHS = ["extension", "desktop/src", "desktop/package-lock.json"];

// 没提交的改动（含没跟踪的新文件）：路径 + 内容散列。paths 给了就只看这些路径。
function dirtyHash(paths = []) {
  const status = git(["status", "--porcelain=v1", "-z", "--untracked-files=all", "--", ...paths]);
  if (status === null) return { dirty: null, hash: null };
  const entries = status.split("\0").filter(Boolean);
  if (!entries.length) return { dirty: false, hash: null };
  const diff = git(["diff", "HEAD", "--binary", "--", ...paths]) || "";
  const untracked = entries.filter((entry) => entry.startsWith("?? ")).map((entry) => entry.slice(3)).sort();
  const parts = [diff];
  for (const file of untracked) {
    const full = join(ROOT, file);
    parts.push(`\0${file}\0${existsSync(full) && statSync(full).isFile() ? sha(readFileSync(full)) : ""}`);
  }
  return { dirty: true, hash: sha(parts.join("")) };
}

// 一个文件或目录（整棵，跳过 node_modules）的内容散列；不存在给空串。
function contentHash(path) {
  if (!existsSync(path)) return "";
  if (statSync(path).isFile()) return sha(readFileSync(path));
  return dirHash(path, { skip: (rel) => /(^|\/)node_modules\//.test(rel) }).hash;
}

let productCache = null;
// 产品版本。commit 是 null 时（不在 git 里跑）只能靠 tree 区分。
export function productVersion({ refresh = false } = {}) {
  if (productCache && !refresh) return productCache;
  const commit = (git(["rev-parse", "HEAD"]) || "").trim() || null;
  const all = dirtyHash();
  const product = dirtyHash(PRODUCT_PATHS);
  // 不在 git 里（比如解压的源码包）拿不到 tree：直接按文件内容算，改了产品代码缓存就换一份。
  const trees = commit
    ? PRODUCT_PATHS.map((path) => `${path}:${(git(["rev-parse", `HEAD:${path}`]) || "").trim()}`).join("\n")
    : PRODUCT_PATHS.map((path) => `${path}:${contentHash(join(ROOT, path))}`).join("\n");
  const tree = short(sha(`${trees}\n${product.hash || ""}`), 16);
  productCache = {
    commit, dirty: all.dirty, dirtyHash: all.hash ? short(all.hash, 16) : null,
    // 只看产品代码的版本：测评脚本改了不变。缓存（简历提取、页面大纲）按它分。
    tree, productDirty: product.dirty,
    // key 只看产品代码的改动：仓库里别处没提交的文件（比如放在仓库里的结果目录）不换版本，不然每跑一次版本就变一次。
    key: commit ? `${short(commit)}${product.dirty ? `-dirty-${short(product.hash, 8)}` : ""}` : `nogit-${short(tree)}`
  };
  return productCache;
}

// 打分器：评测脚本（scripts/eval-*.mjs）和共用的库（scripts/lib/**）。跑分调度、榜单、重新打分的脚本不算在里面。
export function scorerFiles() {
  const out = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(mjs|js|json)$/.test(entry.name)) out.push(full);
    }
  };
  for (const name of readdirSync(join(ROOT, "scripts"))) if (/^eval-.*\.mjs$/.test(name)) out.push(join(ROOT, "scripts", name));
  walk(join(ROOT, "scripts", "lib"));
  return out.sort();
}

let scorerCache = null;
export function scorerVersion({ refresh = false } = {}) {
  if (scorerCache && !refresh) return scorerCache;
  const hash = createHash("sha256");
  for (const file of scorerFiles()) {
    // 换行统一成 LF：Windows 上签出成 CRLF 时散列不变。
    hash.update(`${relative(ROOT, file).replaceAll("\\", "/")}\0`).update(readFileSync(file, "utf8").replace(/\r\n?/g, "\n")).update("\0");
  }
  scorerCache = { key: short(hash.digest("hex")) };
  return scorerCache;
}

// 一个语料目录的内容散列：所有文件（按相对路径排序，内容按字节），跳过说明文档。
export function dirHash(dir, { skip = (rel) => /(^|\/)README\.md$/i.test(rel) } = {}) {
  const hash = createHash("sha256");
  const files = [];
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else files.push(full);
    }
  };
  walk(dir);
  let count = 0;
  for (const file of files.map((full) => ({ full, rel: relative(dir, full).replaceAll("\\", "/") })).sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))) {
    if (skip(file.rel)) continue;
    hash.update(`${file.rel}\0`).update(readFileSync(file.full)).update("\0");
    count += 1;
  }
  return { hash: hash.digest("hex"), files: count };
}

// 三个版本拼成结果目录名：p-<产品>__s-<打分器>__c-<语料>。
export function versionDirName(versions) {
  const clean = (text) => String(text || "none").replace(/[^\w.-]+/g, "_");
  return `p-${clean(versions.product?.key)}__s-${clean(versions.scorer?.key)}__c-${clean(versions.corpus?.key)}`;
}

// 两份 versions 是不是同一组（续跑能不能复用）：三个 key 都要一样。
export function sameVersions(a, b) {
  return Boolean(a && b) && ["product", "scorer", "corpus"].every((name) => a[name]?.key && a[name]?.key === b[name]?.key);
}

// 一次跑分的三个版本。corpus：hard-corpus.mjs 的 resolveCorpus().version；公开语料给 PUBLIC_CORPUS。
export function currentVersions(corpus) {
  const product = productVersion();
  return { product: { commit: product.commit, dirty: product.dirty, dirtyHash: product.dirtyHash, tree: product.tree, key: product.key },
    scorer: scorerVersion(), corpus: corpus ? { name: corpus.name, version: corpus.version ?? null, key: corpus.key, ...(corpus.subset ? { subset: corpus.subset } : {}) }
      : { name: "public", version: null, key: "public" } };
}

export function describeVersions(versions) {
  const p = versions.product || {};
  return `产品 ${p.commit ? short(p.commit) : "（不在 git 里）"}${p.dirty ? "（有没提交的改动）" : ""}，打分器 ${versions.scorer?.key || "—"}，语料 ${versions.corpus?.name || "公开语料"} ${versions.corpus?.key || ""}`.trim();
}

// 重新打分前核对语料：跑分时记的语料版本和这次给的要一样（只跑了几份的，比 -only- 前面那段）。两个入口（bench-rescore 和各任务的 --rescore）都走这里。
// 没记语料版本的旧结果不拦。
export function checkRescoreCorpus(result, version) {
  const recorded = result.versions?.corpus?.subset ? String(result.versions.corpus.key).replace(/-only-.*$/, "") : result.versions?.corpus?.key;
  if (recorded && version?.key && recorded !== version.key) {
    throw new Error(`${result.model} · ${result.task}：跑分时的语料版本 ${recorded}，这次给的是 ${version.key}。用跑分时的那份语料（--corpus）。`);
  }
}

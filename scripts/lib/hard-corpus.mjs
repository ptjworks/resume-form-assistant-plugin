// 难版语料在哪：默认读仓库里的 tests/fixtures（fill-hard/、deep-hard/、resume-files/，全部虚构，见各目录 README）。
// 要换一份语料（比如以后放在仓库外的留出集）用 --corpus <目录>（或环境变量 BENCH_CORPUS）。
//
// 目录可以是语料根目录，里面按任务分子目录：
//   fill-hard/      resume.json、pages.json                         fill-keys-hard、fill-values-hard、fill-hard-continuous
//   deep-hard/      resume.json、<页面>/page.html、<页面>/questions.json  deep-analysis-hard
//   resume-files/   <id>.pdf|.docx、<id>.expected.json                resume-parse-files
// 也可以直接给某个任务的子目录。根目录下可以有 corpus.json（{ name, version }），写进结果里的语料名字。
// 大纲、提取好的文字这类中间产物不算语料：跑分时用待测提交现生成（eval-deep-hard.mjs、eval-resume-files.mjs）。
//
// 语料版本 = 三个任务子目录里语料文件的内容散列（不含 README）：改了一个字，版本就变，bench-models 不会拿旧结果续跑。
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { dirHash } from "./bench-version.mjs";

export const CORPUS_ENV = "BENCH_CORPUS";
// 仓库里的难版语料（默认）。
export const REPO_CORPUS = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "tests", "fixtures");
export const CORPUS_KINDS = { fill: "fill-hard", deep: "deep-hard", files: "resume-files" };
export const TASK_KIND = { "fill-keys-hard": "fill", "fill-values-hard": "fill", "fill-hard-continuous": "fill", "deep-analysis-hard": "deep", "resume-parse-files": "files" };

// 直接给了某个任务的子目录时，按里面的文件认是哪一种。
const LOOKS_LIKE = {
  fill: (dir) => existsSync(join(dir, "pages.json")) && existsSync(join(dir, "resume.json")),
  deep: (dir) => existsSync(join(dir, "resume.json")) && !existsSync(join(dir, "pages.json")),
  files: (dir) => !existsSync(join(dir, "pages.json")) && !existsSync(join(dir, "resume.json"))
};

// 语料根目录的版本：三个任务子目录合在一起的散列。每次都按当前文件算（几 MB，几十毫秒），改了一个字版本就变。
export function corpusRootVersion(root) {
  const key = resolve(root);
  const manifest = existsSync(join(root, "corpus.json")) ? JSON.parse(readFileSync(join(root, "corpus.json"), "utf8")) : {};
  const parts = Object.values(CORPUS_KINDS).filter((sub) => existsSync(join(root, sub))).map((sub) => `${sub}:${dirHash(join(root, sub)).hash}`);
  const hash = createHash("sha256").update(parts.join("\n")).digest("hex");
  return { name: manifest.name || (key === REPO_CORPUS ? "repo" : basename(key)), version: manifest.version || null, key: hash.slice(0, 12) };
}

// 找到某一种任务的语料目录和版本。arg 没给时读环境变量 BENCH_CORPUS；都没有就用仓库里的 tests/fixtures。
export function resolveCorpus(arg, kind) {
  const path = resolve(arg || process.env[CORPUS_ENV] || REPO_CORPUS);
  if (!existsSync(path)) throw new Error(`语料目录不存在：${path}`);
  const sub = CORPUS_KINDS[kind];
  if (!sub) throw new Error(`不认识的语料种类：${kind}`);
  let root = null;
  let dir = null;
  if (existsSync(join(path, sub))) {
    root = path;
    dir = join(path, sub);
  } else if (basename(path) === sub || LOOKS_LIKE[kind](path)) {
    dir = path;
    // 子目录的上一级也是语料根目录（有 corpus.json，或就是仓库里的 tests/fixtures）、并且这个子目录就是根目录里那一份（名字是 ${sub}）时，
    // 版本按根目录算，和直接给根目录一样；名字不是 ${sub} 的（/holdout/candidate）根目录的版本管不到它，按它自己的内容算。
    root = basename(path) === sub && (existsSync(join(dirname(path), "corpus.json")) || resolve(dirname(path)) === REPO_CORPUS) ? dirname(path) : null;
  } else {
    throw new Error(`${path} 里没有 ${sub}/：给语料根目录或 ${sub} 子目录。`);
  }
  const version = root ? corpusRootVersion(root) : { name: basename(dir), version: null, key: dirHash(dir).hash.slice(0, 12) };
  return { dir, root, version };
}

// 普通版任务的语料（tests/fixtures 里的 fill-eval/ 等）。PUBLIC_CORPUS 是没指明任务时的占位；
// 跑分时用 publicCorpus(task)：按那个任务语料目录的内容算版本（不在 git 里、或者改了没提交，改了一个字版本也会变）。
export const PUBLIC_CORPUS = Object.freeze({ name: "public", version: null, key: "public" });
export const PUBLIC_DIRS = { "fill-keys": "fill-eval", "fill-values": "fill-eval", "deep-analysis": "sites", "control-recognition": "control-recognition",
  "resume-parse": "resume-parse" };
export function publicCorpus(task) {
  const sub = PUBLIC_DIRS[task];
  if (!sub) return PUBLIC_CORPUS;
  return { name: "public", version: null, key: `public-${dirHash(join(REPO_CORPUS, sub)).hash.slice(0, 12)}` };
}
export const isPublicCorpus = (corpus) => corpus?.name === "public";

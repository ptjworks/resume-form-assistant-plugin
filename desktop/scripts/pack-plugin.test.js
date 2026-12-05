import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PLUGIN_ARCHIVE_OPERANDS, PLUGIN_DIR, listPluginArchive, packPlugin, sourcePathOf } from "./pack-plugin.js";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..", "..");

test("清单覆盖插件运行文件，不含 desktop", () => {
  for (const required of ["manifest.json", "background.js", "content.js", "sidepanel.html", "sidepanel.css", "sidepanel.js", "sidepanel-mail.js", "webmail.js", "link", "icons"]) {
    assert.ok(PLUGIN_ARCHIVE_OPERANDS.includes(required), required);
  }
  assert.equal(
    PLUGIN_ARCHIVE_OPERANDS.some((entry) => entry === "desktop" || entry.startsWith("desktop/")),
    false,
  );
  const leaves = listPluginArchive(repo);
  assert.ok(leaves.includes("manifest.json"));
  assert.ok(leaves.some((name) => name.startsWith("link/")));
  assert.equal(
    leaves.some((name) => name === "desktop" || name.startsWith("desktop/")),
    false,
  );
});

test("打出来的是一份真正的 zip", () => {
  const dir = mkdtempSync(join(tmpdir(), "plugin-pack-"));
  const zip = join(dir, "resume-pro-plugin-0.4.0.zip");
  const packed = packPlugin(repo, zip);
  assert.equal(packed, zip);
  assert.ok(statSync(zip).size > 0);
  // PK\x03\x04：不依赖 unzip，Windows runner 上也过。
  assert.equal(readFileSync(zip).subarray(0, 2).toString("utf8"), "PK");
});

// 读中央目录里的文件名和 zip 注释，不依赖 unzip。
function readZipListing(file) {
  const zip = readFileSync(file);
  const eocd = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = zip.readUInt16LE(eocd + 10);
  const comment = zip.subarray(eocd + 22, eocd + 22 + zip.readUInt16LE(eocd + 20)).toString("utf8");
  const names = [];
  let at = zip.readUInt32LE(eocd + 16);
  for (let i = 0; i < count; i += 1) {
    const nameLength = zip.readUInt16LE(at + 28);
    names.push(zip.subarray(at + 46, at + 46 + nameLength).toString("utf8"));
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return { names, comment };
}

test("插件文件在 extension/ 里，包根目录仍直接是 manifest.json", () => {
  const dir = mkdtempSync(join(tmpdir(), "plugin-pack-"));
  try {
    const zip = packPlugin(repo, join(dir, "plugin.zip"));
    const { names, comment } = readZipListing(zip);
    const files = names.filter((name) => !name.endsWith("/"));
    assert.deepEqual(files.sort(), listPluginArchive(repo).sort());
    for (const name of ["manifest.json", "background.js", "boss-campus.js", "link/worker.mjs", "icons/icon16.png", "README.md", "LICENSE"]) {
      assert.ok(files.includes(name), name);
    }
    assert.equal(names.some((name) => name.startsWith(`${PLUGIN_DIR}/`)), false);
    assert.equal(comment, execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim());
    assert.equal(sourcePathOf("manifest.json"), "extension/manifest.json");
    assert.equal(sourcePathOf("README.md"), "README.md");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const git = (args, input) =>
    execFileSync("git", args, { cwd: repo, encoding: "utf8", input, env: {
      ...process.env,
      GIT_AUTHOR_NAME: "pack", GIT_AUTHOR_EMAIL: "pack@example.test",
      GIT_COMMITTER_NAME: "pack", GIT_COMMITTER_EMAIL: "pack@example.test",
    } }).trim();

test("挪目录之前的提交也能打出同样的包", () => {
  // 插件文件和 README、LICENSE 都放在根目录，就是挪目录前的布局。
  const entries = `${git(["ls-tree", `HEAD:${PLUGIN_DIR}`])}\n${git(["ls-tree", "HEAD", "--", "README.md", "LICENSE"])}\n`;
  const old = git(["commit-tree", git(["mktree"], entries), "-m", "old layout"]);
  assert.deepEqual(listPluginArchive(repo, old), listPluginArchive(repo));
});

test("旧提交无需评价脚本，引用该脚本的提交缺少文件时拒绝打包", () => {
  const files = git(["ls-tree", `HEAD:${PLUGIN_DIR}`]).split("\n").filter(row => !row.endsWith("\tstore-review.js"));
  const top = git(["ls-tree", "HEAD", "--", "README.md", "LICENSE"]);
  const commit = rows => {
    const tree = git(["mktree"], rows.join("\n") + "\n");
    return git(["commit-tree", git(["mktree"], `${top}\n040000 tree ${tree}\t${PLUGIN_DIR}\n`), "-m", "package fixture"]);
  };
  assert.throws(() => listPluginArchive(repo, commit(files)), /找不到.*store-review\.js/);
  const old = files.map(row => {
    const [, file] = row.split("\t");
    if (file !== "sidepanel.html" && file !== "background.js") return row;
    const content = git(["show", `HEAD:${PLUGIN_DIR}/${file}`]).split("\n").filter(line => !line.includes("store-review.js")).join("\n");
    return `100644 blob ${git(["hash-object", "-w", "--stdin"], content)}\t${file}`;
  });
  assert.deepEqual(listPluginArchive(repo, commit(old)), listPluginArchive(repo).filter(file => file !== "store-review.js"));
});

test("只从提交打包，树对象会被拒绝", () => {
  assert.throws(() => listPluginArchive(repo, "HEAD^{tree}"), /不是提交/);
});

test("输出不是 zip 就拒绝", () => {
  assert.throws(() => packPlugin(repo, join(tmpdir(), "plugin.tar")), /\.zip/);
});

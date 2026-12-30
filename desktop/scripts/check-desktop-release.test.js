import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { policyFixture } from "./fixtures/policy-approval.mjs";
import {
  DESKTOP_TAG_PREFIX,
  metricsReadyForRelease,
  assertDistIsClean,
  assertPlatformConfig,
  assertPolicyApproval,
  assertMacOsAdHocSigning,
  verifyChecksums,
  assertNothingExtraBundled,
  assertReleaseAssets,
  assertTagMatches,
  desktopVersion,
  isPluginZip,
  packageVersion,
  releaseInstallerName,
  releaseKind,
  sha256,
  tagIsPluginShaped,
  writeChecksums,
} from "./check-desktop-release.js";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..", "..");
const desktop = resolve(here, "..");
const script = join(here, "check-desktop-release.js");

test("production metrics work for both owners and stay off for forks, beta and dry runs", () => {
  for (const repository of ["TshyGO/resume-form-assistant-plugin", "ptjworks/resume-form-assistant-plugin"]) {
    for (const [tag, event, expected] of [
      ["desktop-v0.4.5", "push", true],
      ["desktop-v0.4.5-beta.1", "push", false],
      ["desktop-v0.4.5", "workflow_dispatch", false],
      ["", "workflow_dispatch", false],
      ["v0.4.5", "push", false],
      ["desktop-v0.4.5;echo injected", "push", false],
    ]) {
      assert.equal(metricsReadyForRelease(repository, tag, event), expected);
      assert.equal(execFileSync(process.execPath, [script, "--metrics-ready", repository, tag, event], { encoding: "utf8" }).trim(), expected ? "1" : "0");
    }
  }
  for (const repository of ["someone/resume-form-assistant-plugin", "ptjworks/resume-form-assistant-plugin-fork", "TshyGO/other"]) {
    assert.equal(metricsReadyForRelease(repository, "desktop-v0.4.5", "push"), false);
  }
});

/** Windows 上 checkout 会把换行变成 CRLF，正则里的换行符就对不上了。 */
const readText = (path) => readFileSync(path, "utf8").split("\r\n").join("\n");

test("D13 PowerShell 脚本带 UTF-8 BOM，Windows PowerShell 5.1 能读取中文安装目录", () => {
  const source = readFileSync(join(here, "d13_install_acceptance.ps1"));
  assert.equal(source.subarray(0, 3).toString("hex"), "efbbbf");
});

const conf = (version, overrides = {}) =>
  JSON.stringify({ version, build: { frontendDist: "../dist" }, bundle: {}, ...overrides });

test("版本号对不上就发不出去", () => {
  assert.equal(
    desktopVersion({ tauriConf: conf("0.2.0"), cargoToml: '[package]\nversion = "0.2.0"\n' }),
    "0.2.0",
  );
  assert.throws(
    () => desktopVersion({ tauriConf: conf("0.2.0"), cargoToml: '[package]\nversion = "0.1.0"\n' }),
    /对不上/,
  );
});

test("版本号只从 [package] 段取，依赖项排在前面也不会取错", () => {
  const cargo = [
    "[dependencies]",
    'serde = { version = "1", features = ["derive"] }',
    'regex = "1"',
    "",
    "[package]",
    'name = "resume-pro-desktop"',
    'version = "0.3.1"',
  ].join("\n");
  assert.equal(packageVersion(cargo), "0.3.1");
});

test("beta 版本号 1.2.3-beta.N 放行，其它预发布写法一律不放行", () => {
  const read = (version) =>
    desktopVersion({ tauriConf: conf(version), cargoToml: `[package]\nversion = "${version}"\n` });
  assert.equal(read("0.2.0-beta.1"), "0.2.0-beta.1");
  assert.equal(read("0.2.0-beta.12"), "0.2.0-beta.12");
  // 只认 beta：别的后缀多半是手滑，放行的话 rc/alpha 会被当成不同的发布类别。
  for (const bad of ["0.2.0-beta", "0.2.0-beta.0", "0.2.0-beta.01", "0.2.0-rc.1", "0.2.0-alpha.1", "0.2.0+build.5", "0.2"]) {
    assert.throws(() => read(bad), /1\.2\.3/, bad);
  }
});

test("beta 的 tag 也要和版本号逐字一致，正式 tag 和 beta 版本号不能混着用", () => {
  assertTagMatches("desktop-v0.2.0-beta.3", "0.2.0-beta.3");
  assert.throws(() => assertTagMatches("desktop-v0.2.0", "0.2.0-beta.3"), /但版本号是/);
  assert.throws(() => assertTagMatches("desktop-v0.2.0-beta.3", "0.2.0"), /但版本号是/);
});

test("beta 还是正式版，看 tag 里有没有 -beta.N；认不出的后缀不能默默当成正式版", () => {
  assert.equal(releaseKind("desktop-v0.2.0-beta.1"), "beta");
  assert.equal(releaseKind("desktop-v0.2.0"), "stable");
  // rc 这类没被放行的后缀，若被当成正式版，就会以「最新版」的身份发出去。
  assert.throws(() => releaseKind("desktop-v0.2.0-rc.1"), /rc/);
  assert.throws(() => releaseKind("v0.2.0"), /desktop-v/);
  // 工作流靠命令行问这个答案，不在 YAML 里自己判断。
  const out = execFileSync("node", [script, "--release-kind", "desktop-v0.2.0-beta.1"], { encoding: "utf8" });
  assert.equal(out.trim(), "beta");
  const stable = execFileSync("node", [script, "--release-kind", "desktop-v0.2.0"], { encoding: "utf8" });
  assert.equal(stable.trim(), "stable");
});

test("tag 必须是 desktop-v<版本号>", () => {
  assertTagMatches("desktop-v0.2.0", "0.2.0");
  assert.throws(() => assertTagMatches("v0.2.0", "0.2.0"), /desktop-v/);
  assert.throws(() => assertTagMatches("desktop-v0.2.1", "0.2.0"), /但版本号是/);
});

test("桌面的 tag 不能长成插件那个样子——一次发版不该顺手发两个包", () => {
  assert.equal(tagIsPluginShaped("v0.4.0"), true);
  assert.equal(tagIsPluginShaped("desktop-v0.1.0"), false);
});

test("打包配置里不许夹带文件，前端产物也得指向构建输出", () => {
  assertNothingExtraBundled(conf("0.1.0"));
  assert.throws(
    () => assertNothingExtraBundled(conf("0.1.0", { bundle: { resources: ["fixtures/"] } })),
    /额外文件/,
  );
  assert.throws(
    () => assertNothingExtraBundled(conf("0.1.0", { bundle: { externalBin: ["sidecar"] } })),
    /额外文件/,
  );
  assert.throws(
    () => assertNothingExtraBundled(conf("0.1.0", { build: { frontendDist: "../src" } })),
    /frontendDist/,
  );
});

test("没有 Developer ID 时 macOS 必须完整地 ad-hoc 签名", () => {
  assertMacOsAdHocSigning(
    conf("0.4.0", { bundle: { macOS: { signingIdentity: "-" } } }),
  );
  assert.throws(() => assertMacOsAdHocSigning(conf("0.4.0")), /signingIdentity/);
  assert.throws(
    () =>
      assertMacOsAdHocSigning(
        conf("0.4.0", { bundle: { macOS: { signingIdentity: "Developer ID Application" } } }),
      ),
    /signingIdentity/,
  );
});

test("上传的东西必须是安装包 + 一一配套的校验和", () => {
  assertReleaseAssets(["a_0.1.0_x64-setup.exe", "a_0.1.0_x64-setup.exe.sha256"]);
  assert.throws(() => assertReleaseAssets([]), /一个资产都没有/);
  assert.throws(() => assertReleaseAssets(["resume-pro-desktop.pdb"]), /不该作为 Release 资产/);
  assert.throws(() => assertReleaseAssets(["archive.db"]), /不该作为 Release 资产/);
  assert.throws(() => assertReleaseAssets(["payload.zip", "payload.zip.sha256"]), /不该作为 Release 资产/);
  // 少一个校验和，用户就没法核对下到的东西。
  assert.throws(() => assertReleaseAssets(["setup.exe"]), /没有配套的校验和/);
  // 校验和对不上任何安装包，多半是上一次构建留下的。
  assert.throws(
    () => assertReleaseAssets(["setup.exe", "setup.exe.sha256", "old.dmg.sha256"]),
    /没有对应的安装包或插件 zip/,
  );
});

test("安装包换成 ASCII 文件名：GitHub 上传时会删掉中文", () => {
  assert.equal(
    releaseInstallerName("网申快填_0.4.1_x64-setup.exe"),
    "wangshen-kuaitian_0.4.1_x64-setup.exe",
  );
  assert.equal(
    releaseInstallerName("网申快填_0.4.1-beta.2_aarch64.dmg"),
    "wangshen-kuaitian_0.4.1-beta.2_aarch64.dmg",
  );
  assert.throws(() => releaseInstallerName("setup.exe"), /认不出安装包文件名/);
  assert.throws(() => releaseInstallerName("网申快填_0.4.1_x64.zip"), /认不出安装包文件名/);
  assert.throws(() => releaseInstallerName("网申快填_0.4.1_x64 setup.exe"), /\[A-Za-z0-9\._-\] 以外的字符/);
  // 换名漏掉的话，上传前的门禁要拦住，而不是让 Release 里出现 `_0.4.1_x64-setup.exe`。
  assert.throws(
    () => assertReleaseAssets(["网申快填_0.4.1_x64-setup.exe", "网申快填_0.4.1_x64-setup.exe.sha256"]),
    /\[A-Za-z0-9\._-\] 以外的字符/,
  );
  // 改名后的正常名字要能通过门禁，免得将来收紧规则时把正式发布拦住。
  assertReleaseAssets([
    "wangshen-kuaitian_0.4.1_x64-setup.exe",
    "wangshen-kuaitian_0.4.1_x64-setup.exe.sha256",
    "wangshen-kuaitian_0.4.1_aarch64.dmg",
    "wangshen-kuaitian_0.4.1_aarch64.dmg.sha256",
  ]);
  assert.equal(
    execFileSync(process.execPath, [script, "--installer-name", "网申快填_0.4.1_x64-setup.exe"], {
      encoding: "utf8",
    }).trim(),
    "wangshen-kuaitian_0.4.1_x64-setup.exe",
  );
});

test("桌面 Release 可以带一份插件 zip，但名字必须对，而且要有校验和", () => {
  assert.equal(isPluginZip("wangshen-kuaitian-plugin-0.4.0.zip"), true);
  assert.equal(isPluginZip("wangshen-kuaitian-plugin-0.4.0-beta.3.zip"), true);
  assert.equal(isPluginZip("resume-pro-v0.4.0.zip"), false);
  assertReleaseAssets([
    "setup.exe",
    "setup.exe.sha256",
    "wangshen-kuaitian-plugin-0.4.0-beta.3.zip",
    "wangshen-kuaitian-plugin-0.4.0-beta.3.zip.sha256",
  ]);
  assert.throws(
    () =>
      assertReleaseAssets(
        ["setup.exe", "setup.exe.sha256"],
        { requirePluginZip: true },
      ),
    /必须带上/,
  );
  assert.throws(
    () =>
      assertReleaseAssets([
        "setup.exe",
        "setup.exe.sha256",
        "wangshen-kuaitian-plugin-0.4.0.zip",
        "wangshen-kuaitian-plugin-0.4.0.zip.sha256",
        "wangshen-kuaitian-plugin-0.4.1.zip",
        "wangshen-kuaitian-plugin-0.4.1.zip.sha256",
      ]),
    /只能有一份/,
  );
});

test("校验和由 Node 算出来，写完顺手把目录验一遍", () => {
  const dir = mkdtempSync(join(tmpdir(), "d13-assets-"));
  writeFileSync(join(dir, "setup.exe"), "安装包内容");
  const written = writeChecksums(dir);

  assert.equal(written.length, 1);
  const text = readFileSync(join(dir, "setup.exe.sha256"), "utf8");
  assert.match(text, new RegExp(`^${sha256(Buffer.from("安装包内容"))}  setup\\.exe`));
});

test("插件 zip 也会写校验和，但 require 时目录里必须真有那一份", () => {
  const dir = mkdtempSync(join(tmpdir(), "d13-assets-"));
  writeFileSync(join(dir, "setup.exe"), "x");
  writeFileSync(join(dir, "wangshen-kuaitian-plugin-0.4.0.zip"), "plugin");
  const written = writeChecksums(dir, undefined, { requirePluginZip: true });
  assert.equal(written.length, 2);
  assert.ok(written.some((item) => item.name === "wangshen-kuaitian-plugin-0.4.0.zip"));
});

test("目录里混进别的东西时，写校验和这一步就会拦住", () => {
  const dir = mkdtempSync(join(tmpdir(), "d13-assets-"));
  writeFileSync(join(dir, "setup.exe"), "x");
  writeFileSync(join(dir, "resume-pro-desktop.pdb"), "调试符号");
  assert.throws(() => writeChecksums(dir), /不该作为 Release 资产/);
});

test("空目录不会被当成成功", () => {
  const dir = mkdtempSync(join(tmpdir(), "d13-assets-"));
  assert.throws(() => writeChecksums(dir), /没有安装包/);
});

test("命令行真的会跑起来——入口判断错了的话这几条会静默通过", () => {
  // 版本号从仓库里读，别写死：升个版本不该让 CI 变红，报错还长得像管道坏了。
  const version = desktopVersion({
    tauriConf: readFileSync(join(desktop, "src-tauri", "tauri.conf.json"), "utf8"),
    cargoToml: readFileSync(join(desktop, "src-tauri", "Cargo.toml"), "utf8"),
  });
  const tag = `${DESKTOP_TAG_PREFIX}${version}`;
  const ok = execFileSync("node", [script, tag], { encoding: "utf8" });
  assert.match(ok, new RegExp(`tag ${tag.replace(/\./g, "\.")} 对得上`));

  const plain = execFileSync("node", [script], { encoding: "utf8" });
  assert.match(plain, /版本号一致/);

  assert.throws(
    () => execFileSync("node", [script, "v0.1.0"], { encoding: "utf8", stdio: "pipe" }),
    /Command failed/,
  );

  const dir = mkdtempSync(join(tmpdir(), "d13-assets-"));
  writeFileSync(join(dir, "setup.exe"), "x");
  const assets = execFileSync("node", [script, "--assets", dir, "--write-checksums"], {
    encoding: "utf8",
  });
  assert.match(assets, /只有安装包、插件 zip（如有）和配套校验和/);
  assert.deepEqual(readdirSync(dir).sort(), ["setup.exe", "setup.exe.sha256"]);

  const printed = execFileSync("node", [script, "--print-version"], { encoding: "utf8" });
  assert.equal(printed.trim(), version);
});

test("仓库现在的配置本身就是合规的", () => {
  const tauriConf = readFileSync(join(desktop, "src-tauri", "tauri.conf.json"), "utf8");
  const cargoToml = readFileSync(join(desktop, "src-tauri", "Cargo.toml"), "utf8");
  const version = desktopVersion({ tauriConf, cargoToml });
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assertNothingExtraBundled(tauriConf);
  assertMacOsAdHocSigning(tauriConf);
});

test("插件商店发布不由分支 push 触发，桌面 tag 也不会被当成插件 tag", () => {
  const plugin = readText(join(repo, ".github", "workflows", "release.yml"));
  const desktopFlow = readText(join(repo, ".github", "workflows", "desktop-release.yml"));
  assert.match(plugin, /release:\n\s+types:\s*\[published\]/);
  assert.doesNotMatch(plugin, /pull_request:/);
  assert.doesNotMatch(plugin, /\n {2}push:\n/);
  assert.match(desktopFlow, new RegExp(`tags:\\s*\\n\\s*-\\s*['"]${DESKTOP_TAG_PREFIX}\\*['"]`));
  assert.equal(tagIsPluginShaped(`${DESKTOP_TAG_PREFIX}0.1.0`), false);
  assert.equal(tagIsPluginShaped("v0.4.0"), true);
});

test("发版工作流自己也要跑这个检查，并且把该说的话说清楚", () => {
  const flow = readText(join(repo, ".github", "workflows", "desktop-release.yml"));
  // 资产校验必须真的接进流程，不能只活在单测里。
  assert.match(flow, /--assets dist-release --write-checksums/);
  assert.match(flow, /--assets dist-release\n/);
  assert.match(flow, /pack-plugin\.js/);
  assert.match(flow, /plugin_version=\$\(node -p 'require\("\.\/extension\/manifest\.json"\)\.version'\)/);
  assert.match(flow, /wangshen-kuaitian-plugin-\$\{plugin_version\}\.zip/);
  assert.match(flow, /--require-plugin-zip/);
  assert.match(flow, /wangshen-kuaitian-plugin/);
  assert.match(flow, /加载已解压的扩展程序/);
  assert.match(flow, /ad-hoc/);
  // tag 名要走 env，不能直接插值进 run：那等于把 ref 名当 shell 代码执行。
  assert.doesNotMatch(flow, /run: node desktop\/scripts\/check-desktop-release\.js "\$\{\{/);
  assert.match(flow, /TAG: \$\{\{ github\.ref_type/);
  // 使用统计只能进入正式标签包；手动试跑和 beta 不能因为都走 release workflow 就误连正式服务。
  assert.match(flow, /metrics_ready=0/);
  assert.match(flow, /metrics_endpoint=/);
  assert.match(flow, /REPOSITORY: \$\{\{ github\.repository \}\}/);
  assert.match(flow, /RELEASE_EVENT: \$\{\{ github\.event_name \}\}/);
  assert.match(flow, /--metrics-ready "\$REPOSITORY" "\$TAG" "\$RELEASE_EVENT"/);
  assert.match(flow, /RESUME_USAGE_METRICS_READY: \$\{\{ steps\.release-metadata\.outputs\.metrics_ready \}\}/);
  assert.match(flow, /RESUME_USAGE_METRICS_RELEASE_BUILD: \$\{\{ steps\.release-metadata\.outputs\.metrics_ready \}\}/);
  assert.match(flow, /RESUME_USAGE_METRICS_ENDPOINT: \$\{\{ steps\.release-metadata\.outputs\.metrics_endpoint \}\}/);
  // workers.dev 在国内被 DNS 污染，正式包发到绑在同一个 Worker 上的自定义域名。
  assert.match(flow, /metrics_endpoint=https:\/\/metrics\.19991107\.xyz\/v1\/activity$/m);
  assert.doesNotMatch(flow, /metrics_endpoint=\S*workers\.dev/);
  // 拿着 contents: write 的那一步不引第三方 action。
  assert.doesNotMatch(flow, /softprops\/action-gh-release/);
});

test("发布前复算校验和：名字对不代表内容没变", () => {
  const dir = mkdtempSync(join(tmpdir(), "d13-assets-"));
  writeFileSync(join(dir, "setup.exe"), "真正的安装包");
  writeChecksums(dir);
  assert.deepEqual(verifyChecksums(dir), ["setup.exe"]);

  // artifact 传输过程中被换掉的样子。
  writeFileSync(join(dir, "setup.exe"), "被换掉的内容");
  assert.throws(() => verifyChecksums(dir), /校验和对不上/);
});

test("最终 Release 必须恰好包含匹配版本的两个平台安装包及一份插件 ZIP", () => {
  const dir = mkdtempSync(join(tmpdir(), "release-complete-assets-"));
  const version = "0.5.3-beta.2";
  const extensionVersion = "0.8.0";
  const windows = `wangshen-kuaitian_${version}_x64-setup.exe`;
  const macos = `wangshen-kuaitian_${version}_aarch64.dmg`;
  const plugin = `wangshen-kuaitian-plugin-${extensionVersion}.zip`;
  const options = { completeRelease: { desktopVersion: version, extensionVersion } };
  const assets = (...binaries) => binaries.flatMap(name => [name, `${name}.sha256`]);
  const expected = assets(windows, macos, plugin);
  assert.doesNotThrow(() => assertReleaseAssets(expected, options));
  assert.throws(() => assertReleaseAssets(assets(windows, plugin), options), /完整 Release 资产不匹配.*aarch64\.dmg/);
  assert.throws(() => assertReleaseAssets(assets(macos, plugin), options), /完整 Release 资产不匹配.*x64-setup\.exe/);
  assert.throws(() => assertReleaseAssets(assets(windows, macos, "wangshen-kuaitian-plugin-0.8.1.zip"), options), /完整 Release 资产不匹配/);
  assert.throws(() => assertReleaseAssets(assets(windows, "wangshen-kuaitian_0.5.3_aarch64.dmg", plugin), options), /完整 Release 资产不匹配/);
  assert.throws(() => assertReleaseAssets([...expected, ...assets("other.exe")], options), /完整 Release 资产不匹配.*other\.exe/);
  assert.throws(() => assertReleaseAssets(expected.filter(name => name !== `${plugin}.sha256`), options), /没有配套的校验和/);
  for (const name of [windows, macos, plugin]) writeFileSync(join(dir, name), `synthetic ${name}`);
  writeChecksums(dir);
  assert.equal(verifyChecksums(dir, undefined, options).length, 3);
  writeFileSync(join(dir, macos), "tampered synthetic bytes");
  assert.throws(() => verifyChecksums(dir, undefined, options), /校验和对不上/);
});

test("完整 Release CLI 从当前桌面版本和插件 manifest 取得文件名，只复算校验和", () => {
  const dir = mkdtempSync(join(tmpdir(), "release-complete-cli-"));
  const desktopVersion = JSON.parse(readFileSync(join(desktop, "src-tauri", "tauri.conf.json"))).version;
  const extensionVersion = JSON.parse(readFileSync(join(repo, "extension", "manifest.json"))).version;
  const files = [`wangshen-kuaitian_${desktopVersion}_x64-setup.exe`, `wangshen-kuaitian_${desktopVersion}_aarch64.dmg`, `wangshen-kuaitian-plugin-${extensionVersion}.zip`];
  for (const name of files) writeFileSync(join(dir, name), `synthetic ${name}`);
  writeChecksums(dir);
  const cli = (...args) => execFileSync(process.execPath, [script, "--assets", dir, "--require-complete-release", ...args], { encoding: "utf8", stdio: "pipe" });
  assert.equal(cli().split("校验和对得上：").length - 1, 3);
  assert.throws(() => cli("--write-checksums"), /Command failed/);
  writeFileSync(join(dir, files[0]), "changed bytes");
  assert.throws(() => cli(), /Command failed/);
});

test("校验和文件里记的文件名必须就是旁边的资产名", () => {
  const dir = mkdtempSync(join(tmpdir(), "d13-assets-"));
  writeFileSync(join(dir, "setup.exe"), "安装包");
  const digest = sha256(readFileSync(join(dir, "setup.exe")));
  // 先生成校验和再改名的样子：内容对，名字不对，`shasum -c` 会找不到文件。
  writeFileSync(join(dir, "setup.exe.sha256"), `${digest}  网申快填_0.4.1_x64-setup.exe\n`);
  assert.throws(() => verifyChecksums(dir), /实际是：[0-9a-f]+ 网申快填_0\.4\.1_x64-setup\.exe/);
  writeFileSync(join(dir, "setup.exe.sha256"), `${digest}\n`);
  assert.throws(() => verifyChecksums(dir), /应只有一行/);
  // 名字后面多出字段也不是 `shasum` 写出来的格式。
  writeFileSync(join(dir, "setup.exe.sha256"), `${digest}  setup.exe extra\n`);
  assert.throws(() => verifyChecksums(dir), /应只有一行/);
  // `shasum -b` 的二进制模式会在名字前加 `*`，照样认。
  writeFileSync(join(dir, "setup.exe.sha256"), `${digest} *setup.exe\n`);
  assert.deepEqual(verifyChecksums(dir), ["setup.exe"]);
});

test("前端产物里不许有 sourcemap、.env 和测试夹具", () => {
  assertDistIsClean(["index.html", "assets/index-abc.js", "assets/index-abc.css"]);
  assert.throws(() => assertDistIsClean(["assets/index.js.map"]), /不该打进安装包/);
  assert.throws(() => assertDistIsClean([".env.production"]), /不该打进安装包/);
  assert.throws(() => assertDistIsClean(["fixtures/简历.docx"]), /不该打进安装包/);
  assert.throws(() => assertDistIsClean(["assets/app.test.js"]), /不该打进安装包/);
});

test("Release 说明不能同时用 --notes-file 和 --generate-notes", () => {
  // 两个一起给，要么命令失败，要么自动生成的内容把「未签名」那段盖掉。
  const flow = readText(join(repo, ".github", "workflows", "desktop-release.yml"));
  const createBlock = flow.slice(flow.indexOf("gh release create"));
  assert.doesNotMatch(createBlock, /--generate-notes/);
  assert.match(createBlock, /--notes-file release-notes\.md/);
  // 自动变更记录仍然要有，只是拼进同一个文件。
  assert.match(flow, /releases\/generate-notes/);
  assert.doesNotMatch(
    flow,
    /releases\/generate-notes[\s\S]*?\|\|\s*true/,
    "自动发布说明生成失败时必须阻止发布，不能静默吞掉错误",
  );
});

test("发版工作流会拦住过期的 Cargo.lock 和脏 dist", () => {
  const flow = readText(join(repo, ".github", "workflows", "desktop-release.yml"));
  assert.match(flow, /cargo fetch --locked/);
  assert.match(flow, /--dist desktop\/dist/);
  assert.match(flow, /d13_install_acceptance\.ps1[\s\S]*?-Installer/);
  assert.match(flow, /if: matrix\.name == 'windows-x64'/);
  assert.match(flow, /AllowElevatedDiagnostic/);
  assert.match(flow, /not acceptance/);
});

test("安装验收失败也会清理本轮安装，并给早退进程可操作的错误", () => {
  const acceptance = readText(join(desktop, "scripts", "d13_install_acceptance.ps1"));
  assert.match(acceptance, /\$installedThisRun = \$false/);
  assert.match(acceptance, /\$installedThisRun = \$true\s+\$install = Start-Process/);
  assert.match(acceptance, /exited before Native Messaging registration/);
  assert.match(acceptance, /Upgraded application exited before Native Messaging registration/);
  assert.match(acceptance, /if \(\$installedThisRun\)/);
  assert.match(acceptance, /\$cleanupUninstaller/);
  assert.match(acceptance, /Cleanup uninstaller failed/);
  assert.match(acceptance, /Remove-Item -Path \$key -Recurse -Force/);
  assert.match(acceptance, /Remove-Item -LiteralPath \$resolvedInstallDir -Recurse -Force/);
  assert.match(acceptance, /AcceptanceEligible = -not \$runningElevated/);
  assert.match(acceptance, /ELEVATED_DIAGNOSTIC/);
});

test("首次显式退出只有在持久标记存在时才允许慢启动清理宽限", () => {
  const acceptance = readText(join(desktop, "scripts", "d13_install_acceptance.ps1"));
  const firstQuit = acceptance.slice(
    acceptance.indexOf("Request-InstalledQuit $exe.FullName"),
    acceptance.indexOf('Write-Host "Verify delayed hidden launch'),
  );
  assert.match(firstQuit, /WaitForExit\(10000\)/);
  assert.match(firstQuit, /if \(\$CheckExplicitQuit\) \{/);
  assert.match(firstQuit, /Test-Path -LiteralPath \$marker -PathType Leaf/);
  assert.match(firstQuit, /WaitForExit\(20000\)/);
  assert.match(firstQuit, /within 30 seconds/);
  assert.ok(
    firstQuit.indexOf("if ($CheckExplicitQuit) {") < firstQuit.indexOf("Test-Path -LiteralPath $marker -PathType Leaf") &&
    firstQuit.indexOf("Test-Path -LiteralPath $marker -PathType Leaf") < firstQuit.indexOf("WaitForExit(20000)"),
    "额外宽限必须在显式退出模式和退出标记校验之后",
  );
  assert.match(firstQuit, /if \(\$CheckExplicitQuit\) \{[\s\S]*?Test-Path -LiteralPath \$marker -PathType Leaf/);
});

test("beta 的 tag 建成预发布并带上风险说明，正式 tag 必须来自 main", () => {
  const flow = readText(join(repo, ".github", "workflows", "desktop-release.yml"));
  // 类别由脚本给出，YAML 里不自己猜。
  assert.match(flow, /--release-kind/);
  // --prerelease 只能出现在「是 beta」的分支里，正式版不能被带上。
  assert.match(flow, /"\$kind" = "beta"[\s\S]*?--prerelease/);
  assert.equal(flow.split("--prerelease").length - 1, 1);
  // beta 说明里要把「数据库升级后回不到正式版」这件事讲清楚。
  assert.match(flow, /测试版/);
  assert.match(flow, /回不到正式版|无法回到正式版/);
  // 正式 tag 只能落在 main 的历史上：beta 提交在临时分支里，手滑打成正式 tag 就会发出去。
  assert.match(flow, /merge-base --is-ancestor/);
  assert.match(flow, /fetch-depth: 0/);
});

test("手动 dispatch（包括选中 tag）只能构建，完整资产复算在公开 Release 之前", () => {
  const flow = readText(join(repo, ".github", "workflows", "desktop-release.yml"));
  assert.match(flow, /workflow_dispatch:/);
  const job = flow.slice(flow.indexOf("\n  release:\n"));
  assert.match(job, /\n    if: github\.event_name == 'push' && github\.ref_type == 'tag'/);
  const pack = job.indexOf("--write-checksums --require-plugin-zip");
  const verify = job.indexOf("--assets dist-release --require-complete-release");
  const publish = job.indexOf("gh release create");
  assert.ok(pack >= 0 && verify > pack && publish > verify);
});

test("内置的正式项目配置：要么全空，要么三项都合规，别的不放行", () => {
  const url = "https://abcdefghij0123456789.supabase.co/";
  const key = "sb_publishable_" + "x".repeat(24);
  const ok = { url, publishable_key: key, region: "singapore" };
  const text = (value) => JSON.stringify(value);
  assert.equal(assertPlatformConfig(text({ url: "", publishable_key: "", region: "" })), "empty");
  assert.equal(assertPlatformConfig(text(ok)), "configured");
  for (const bad of [
    { ...ok, publishable_key: "sb_secret_" + "x".repeat(24) },
    { ...ok, publishable_key: "" },
    { ...ok, url: "" },
    { ...ok, url: "http://abcdefghij0123456789.supabase.co/" },
    { ...ok, url: "http://localhost:54321/" },
    { ...ok, url: "https://evil.example/" },
    { ...ok, url: url + "rest/v1/" },
    { ...ok, region: "" },
    { ...ok, region: "beijing" },
    { ...ok, extra: "service_role" },
    { url, publishable_key: key },
    { url: 1, publishable_key: key, region: "tokyo" },
    [],
    null,
  ]) {
    assert.throws(() => assertPlatformConfig(text(bad)), undefined, text(bad));
  }
  assert.throws(() => assertPlatformConfig("not json"));
  // 仓库里提交的那份必须过。
  assertPlatformConfig(readFileSync(join(desktop, "src-tauri", "platform-prod.json"), "utf8"));
});


test("public desktop release requires exact approved policy texts and new server consent versions", () => {
  assert.match(readFileSync(join(repo, ".github", "workflows", "desktop-release.yml"), "utf8"),
    /Require approved platform agreements[\s\S]*?--require-policy-approval/);

  const { approved, draft, contents } = policyFixture();
  assert.throws(() => assertPolicyApproval(JSON.stringify(draft), file => contents[file]), /尚未由维护者确认/);
  const checked = () => assertPolicyApproval(JSON.stringify(approved), file => contents[file]);
  assert.doesNotThrow(checked);
  delete approved.confirmedBy;
  assert.throws(checked, /尚未由维护者确认/);
  approved.confirmedBy = "maintainer";
  assert.throws(() => assertPolicyApproval(JSON.stringify({ ...draft, confirmedBy: "maintainer" }),
    file => contents[file]), /尚未确认完整的文案版本与摘要/);
  approved.registration.status = "pending";
  assert.throws(checked, /正式注册同意记录契约仍待接入/);
  approved.registration.status = "ready";
  approved.registration.consentVersion = "overseas-data-v1";
  assert.throws(checked, /沿用了演练版本/);
  approved.registration.consentVersion = "registration-2027-01";
  approved.community.rulesVersion = "unmatched-rules-version";
  assert.throws(checked, /正式社区规范版本仍待接入/);
  approved.community.rulesVersion = approved.documents.communityRules.version;
  const original = contents["privacy-policy.md"];
  contents["privacy-policy.md"] = Buffer.from("Changed text");
  assert.throws(checked, /摘要不一致/);
  contents["privacy-policy.md"] = Buffer.from("");
  approved.documents.privacyPolicy.sha256 = sha256(contents["privacy-policy.md"]);
  assert.throws(checked, /正式协议全文为空/);
  contents["privacy-policy.md"] = Buffer.from("【待确认：fixture】");
  approved.documents.privacyPolicy.sha256 = sha256(contents["privacy-policy.md"]);
  assert.throws(checked, /正式协议仍有审阅标记/);
  contents["privacy-policy.md"] = original;
});

test("repository policy manifest is fully draft or passes the public release gate", () => {
  const current = readFileSync(join(repo, "docs", "platform-policy-review.json"), "utf8");
  const manifest = JSON.parse(current);
  const { draft } = policyFixture();
  const checked = () => assertPolicyApproval(current, file => readFileSync(join(repo, "docs", file)));
  const cli = () => execFileSync(process.execPath, [script, "--require-policy-approval"], { encoding: "utf8", stdio: "pipe" });
  if (["confirmedBy", "documents", "registration", "community"].every(key => isDeepStrictEqual(manifest[key], draft[key]))) {
    assert.throws(checked, /尚未由维护者确认/);
    assert.throws(cli, /Command failed/);
  } else {
    assert.doesNotThrow(checked);
    assert.match(cli(), /门禁通过/);
  }
});

test("发布检查只读取目标平台的可执行文件，扫描失败不得收集或上传", () => {
  const flow = readText(join(repo, ".github", "workflows", "desktop-release.yml"));
  const steps = flow.split(/\n      - name: /);
  const [matrix] = steps;
  for (const [target, file] of [
    ["x86_64-pc-windows-msvc", "resume-pro-desktop.exe"],
    ["aarch64-apple-darwin", "resume-pro-desktop"],
  ]) {
    const entry = matrix.split("- name: ").find(block => block.includes("rust-target: " + target));
    assert.equal(entry?.match(/^ +executable: (.+)$/m)?.[1], file);
  }

  const scan = steps.find(step => step.includes("id: scan\n"));
  assert.ok(scan.includes('dir="desktop/src-tauri/target/${{ matrix.rust-target }}/release"'));
  assert.ok(scan.includes('node services/platform/check-client-keys.mjs "$dir/${{ matrix.executable }}"'));
  const collect = steps.find(step => step.startsWith("Collect artifacts and checksums"));
  const upload = steps.find(step => step.startsWith("Upload artifacts"));
  assert.match(collect, /id: collect\n/);
  for (const step of [collect, upload]) {
    assert.match(step, /if: \$\{\{ !cancelled\(\) && steps\.scan\.outcome == 'success'/);
  }
  assert.match(upload, /&& steps\.collect\.outcome == 'success' \}\}/);
});

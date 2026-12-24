// 桌面发版前的门禁：版本号一致、tag 归位、包里没有多余东西、上传的东西是对的。
//
// 逻辑放在这里而不是 YAML 里，是为了本地能跑、也能被测试盯住：
//
//   node desktop/scripts/check-desktop-release.js desktop-v0.1.0
//   node desktop/scripts/check-desktop-release.js --assets dist-release --write-checksums
//
// 校验和也由这里算：`sha256sum` 在 macOS runner 上不一定有，而 Node 到处都有。

import { createHash } from "node:crypto";
import { readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** 桌面的 tag 前缀。插件用的是 `v*.*.*`，两边不能撞。 */
export const DESKTOP_TAG_PREFIX = "desktop-v";

/** Production telemetry is limited to actual Stable tag pushes from either owner. */
export function metricsReadyForRelease(repository, tag, eventName) {
  if (eventName !== "push" || ![
    "TshyGO/resume-form-assistant-plugin",
    "ptjworks/resume-form-assistant-plugin",
  ].includes(repository) || !tag) return false;
  try { return releaseKind(tag) === "stable"; }
  catch { return false; }
}

/** 能作为安装包上传的后缀。以后加 `.msi` 之类改这里，配套校验和的规则自动跟上。 */
export const INSTALLER_SUFFIXES = [".exe", ".dmg", ".msi"];

/**
 * 桌面 Release 里那份插件 zip 的文件名。商店审核期间用户靠它加载已解压的扩展。
 * 不认别的 zip，免得把备份、夹具之类打进去。
 */
export const PLUGIN_ZIP_RE = /^wangshen-kuaitian-plugin-\d+\.\d+\.\d+(?:-beta\.[1-9]\d*)?\.zip$/;

/** 除了安装包和插件 zip，只允许它们的校验和。 */
export const CHECKSUM_SUFFIX = ".sha256";

/**
 * Release 里安装包的文件名前缀。Tauri 用 productName「网申快填」命名，
 * 但 GitHub 上传资产时会删掉非 ASCII 字符，只剩 `_0.4.1_x64-setup.exe`，
 * 而 `.sha256` 里记的仍是中文原名，`shasum -c` 对不上。所以上传前改成 ASCII 名。
 */
export const INSTALLER_ASSET_PREFIX = "wangshen-kuaitian";

/** GitHub 会原样保留的资产文件名字符。 */
const SAFE_ASSET_NAME_RE = /^[A-Za-z0-9._-]+$/;

/**
 * Tauri 产物 `<productName>_<版本>_<平台>.<后缀>` → `wangshen-kuaitian_<版本>_<平台>.<后缀>`。
 * 假设 productName 本身不含下划线（「网申快填」成立），换产品名时留意。
 * 形状对不上就报错，免得悄悄上传一个认不出来的名字。
 */
export function releaseInstallerName(bundleName) {
  const match = /^[^_]+_(\d+\.\d+\.\d+(?:-beta\.[1-9]\d*)?_.+)$/.exec(bundleName);
  if (!match || !isInstaller(bundleName)) {
    throw new Error(`认不出安装包文件名：${bundleName}（应为 <产品名>_<版本>_<平台>.exe/.dmg）`);
  }
  const renamed = `${INSTALLER_ASSET_PREFIX}_${match[1]}`;
  if (!SAFE_ASSET_NAME_RE.test(renamed)) {
    throw new Error(`改名后的 ${renamed} 含有 [A-Za-z0-9._-] 以外的字符（来自 ${bundleName}）`);
  }
  return renamed;
}

export function isInstaller(name) {
  return INSTALLER_SUFFIXES.some((suffix) => name.endsWith(suffix));
}

export function isPluginZip(name) {
  return PLUGIN_ZIP_RE.test(name);
}

/** 需要配套校验和的发布文件：安装包，以及可选的那一份插件 zip。 */
export function isReleaseBinary(name) {
  return isInstaller(name) || isPluginZip(name);
}

/** 正式版 1.2.3。 */
export const isStableVersion = (version) => /^\d+\.\d+\.\d+$/.test(version);

/**
 * 测试版 1.2.3-beta.N：N 从 1 起、不带前导零。
 * 只认 beta：别的后缀多半是手滑，放行的话会以一个没定义过的发布类别发出去。
 */
export const isBetaVersion = (version) => /^\d+\.\d+\.\d+-beta\.[1-9]\d*$/.test(version);

/**
 * 三处版本号必须一样：`tauri.conf.json` 决定安装包文件名和「关于」页，
 * `Cargo.toml` 决定二进制自己报的版本。对不上时用户看到的版本取决于他看哪里。
 */
export function desktopVersion({ tauriConf, cargoToml }) {
  const fromConf = JSON.parse(tauriConf).version;
  const fromCargo = packageVersion(cargoToml);
  if (!fromConf || !fromCargo) {
    throw new Error("读不出版本号：tauri.conf.json 或 Cargo.toml 里没有 version");
  }
  if (fromConf !== fromCargo) {
    throw new Error(`版本号对不上：tauri.conf.json 是 ${fromConf}，Cargo.toml 是 ${fromCargo}`);
  }
  if (!isStableVersion(fromConf) && !isBetaVersion(fromConf)) {
    throw new Error(`版本号要写成 1.2.3 或 1.2.3-beta.N 的样子，拿到的是 ${fromConf}。`);
  }
  return fromConf;
}

/**
 * 只认 `[package]` 段里的 `version`。整文件抓第一个 `version = "..."`，
 * 会在依赖项排在前面时取到别人的版本号。
 */
export function packageVersion(cargoToml) {
  let inPackage = false;
  for (const line of cargoToml.split(/\r?\n/)) {
    const section = /^\s*\[([^\]]+)\]/.exec(line);
    if (section) {
      inPackage = section[1].trim() === "package";
      continue;
    }
    if (!inPackage) continue;
    const match = /^\s*version\s*=\s*"([^"]+)"/.exec(line);
    if (match) return match[1];
  }
  return undefined;
}

/** tag 与版本号的对应关系。写错一个字就别发版，不然下载下来的文件名对不上。 */
export function assertTagMatches(tag, version) {
  if (!tag.startsWith(DESKTOP_TAG_PREFIX)) {
    throw new Error(`桌面的 tag 要以 ${DESKTOP_TAG_PREFIX} 开头，拿到的是 ${tag}`);
  }
  const tagged = tag.slice(DESKTOP_TAG_PREFIX.length);
  if (tagged !== version) {
    throw new Error(`tag 是 ${tag}，但版本号是 ${version}`);
  }
}

/**
 * 这个 tag 发的是测试版还是正式版。工作流靠它决定要不要建成预发布，
 * 不在 YAML 里自己猜：认不出的后缀（rc、alpha……）若被当成正式版，
 * 就会以「最新版」的身份发出去，所以直接报错。
 */
export function releaseKind(tag) {
  if (!tag.startsWith(DESKTOP_TAG_PREFIX)) {
    throw new Error(`桌面的 tag 要以 ${DESKTOP_TAG_PREFIX} 开头，拿到的是 ${tag}`);
  }
  const version = tag.slice(DESKTOP_TAG_PREFIX.length);
  if (isStableVersion(version)) return "stable";
  if (isBetaVersion(version)) return "beta";
  throw new Error(`认不出 ${tag} 的版本后缀：只有 1.2.3 和 1.2.3-beta.N 两种写法`);
}

/**
 * 插件正式 tag 的形状是 `v1.2.3`。桌面 tag 以 `desktop-v` 开头，
 * 不会是这个形状，所以桌面发版不会走进插件的商店发布。
 */
export function tagIsPluginShaped(tag) {
  return /^v\d+\.\d+\.\d+$/.test(tag);
}

/**
 * 打包配置里不许出现「顺手带上的文件」。`resources` / `externalBin` 一旦有值，
 * 安装包里就会多出仓库里的东西，而那正是「不含测试数据、调试 profile」这条验收
 * 最容易破的地方。前端产物目录也看一眼：指到源码或测试目录上同样是把不该发的
 * 东西打进包里。
 */
export function assertNothingExtraBundled(tauriConf) {
  const config = JSON.parse(tauriConf);
  const bundle = config.bundle ?? {};
  const extras = ["resources", "externalBin", "files"].filter((key) => {
    const value = bundle[key];
    return Array.isArray(value) ? value.length > 0 : value && Object.keys(value).length > 0;
  });
  if (extras.length > 0) {
    throw new Error(
      `bundle 里带了额外文件（${extras.join("、")}）。要加东西进安装包，先在 D13 的计划里写明白为什么。`,
    );
  }
  const frontend = config.build?.frontendDist;
  if (frontend !== "../dist") {
    throw new Error(`frontendDist 应该指向构建产物 ../dist，现在指向 ${frontend}`);
  }
}

/**
 * 没有 Apple Developer ID 时也必须完整地 ad-hoc 签整个 app bundle。
 * 只让 Apple Silicon 链接器给主二进制留下临时签名，会让从浏览器下载的 `.app`
 * 被 Gatekeeper 报成“已损坏”。Tauri 用伪 identity `-` 生成完整 bundle 签名。
 */
export function assertMacOsAdHocSigning(tauriConf) {
  const identity = JSON.parse(tauriConf).bundle?.macOS?.signingIdentity;
  if (identity !== "-") {
    throw new Error(
      `macOS 无 Developer ID 的构建必须设置 bundle.macOS.signingIdentity 为 "-"，现在是 ${String(identity)}`,
    );
  }
}

/**
 * 上传前的最后一道：目录里只能有安装包、至多一份插件 zip，以及它们各自的校验和，
 * 而且一一配对。少一个校验和，用户就没法核对自己下到的东西。
 */
export function assertReleaseAssets(names, { requirePluginZip = false, completeRelease } = {}) {
  if (names.length === 0) {
    throw new Error("一个资产都没有，构建多半失败了");
  }
  const installers = names.filter(isInstaller);
  const pluginZips = names.filter(isPluginZip);
  const binaries = names.filter(isReleaseBinary);
  const checksums = names.filter((name) => name.endsWith(CHECKSUM_SUFFIX));
  const strays = names.filter((name) => !binaries.includes(name) && !checksums.includes(name));
  if (strays.length > 0) {
    throw new Error(`这些文件不该作为 Release 资产上传：${strays.join("、")}`);
  }
  const unsafe = names.filter((name) => !SAFE_ASSET_NAME_RE.test(name));
  if (unsafe.length > 0) {
    throw new Error(
      `这些文件名含有 [A-Za-z0-9._-] 以外的字符，GitHub 上传时可能改写：${unsafe.join("、")}`,
    );
  }
  if (installers.length === 0) {
    throw new Error("只有校验和，没有安装包");
  }
  if (pluginZips.length > 1) {
    throw new Error(`插件 zip 只能有一份，现在有：${pluginZips.join("、")}`);
  }
  if (requirePluginZip && pluginZips.length === 0) {
    throw new Error("桌面 Release 必须带上 wangshen-kuaitian-plugin-*.zip，商店审核期间用户靠它装扩展");
  }
  if (completeRelease) {
    const { desktopVersion, extensionVersion } = completeRelease;
    if ((!isStableVersion(desktopVersion) && !isBetaVersion(desktopVersion)) || !isStableVersion(extensionVersion)) {
      throw new Error("完整 Release 的桌面或插件版本号不合规");
    }
    const expected = [
      `${INSTALLER_ASSET_PREFIX}_${desktopVersion}_x64-setup.exe`,
      `${INSTALLER_ASSET_PREFIX}_${desktopVersion}_aarch64.dmg`,
      `wangshen-kuaitian-plugin-${extensionVersion}.zip`,
    ];
    const absent = expected.filter(name => !binaries.includes(name));
    const unexpected = binaries.filter(name => !expected.includes(name));
    if (absent.length || unexpected.length) {
      throw new Error(`完整 Release 资产不匹配：缺少 ${absent.join("、") || "无"}；多出 ${unexpected.join("、") || "无"}`);
    }
  }
  const missing = binaries.filter((name) => !checksums.includes(`${name}${CHECKSUM_SUFFIX}`));
  if (missing.length > 0) {
    throw new Error(`这些文件没有配套的校验和：${missing.join("、")}`);
  }
  const orphan = checksums.filter(
    (name) => !binaries.includes(name.slice(0, -CHECKSUM_SUFFIX.length)),
  );
  if (orphan.length > 0) {
    throw new Error(`这些校验和没有对应的安装包或插件 zip：${orphan.join("、")}`);
  }
}

/**
 * 复算一遍校验和。构建机写的和发布机手里的是两份文件（中间过了一次 artifact），
 * 只比文件名对不对说明不了它们是同一个东西。
 */
export function verifyChecksums(dir, io = { readdirSync, readFileSync }, options = {}) {
  const names = io.readdirSync(dir);
  assertReleaseAssets(names, options);
  const checked = [];
  for (const name of names.filter((n) => n.endsWith(CHECKSUM_SUFFIX))) {
    const binary = name.slice(0, -CHECKSUM_SUFFIX.length);
    const fields = io.readFileSync(join(dir, name), "utf8").trim().split(/\s+/);
    const [recorded, recordedName] = fields;
    // `shasum -c` 按文件里记的名字找文件；名字和资产对不上，用户核对时只会看到「找不到文件」。
    if (fields.length !== 2 || recordedName.replace(/^\*/, "") !== binary) {
      throw new Error(`${name} 应只有一行「<哈希>  ${binary}」，实际是：${fields.join(" ") || "（空）"}`);
    }
    const actual = sha256(io.readFileSync(join(dir, binary)));
    if (recorded !== actual) {
      throw new Error(`${binary} 的校验和对不上：文件里写着 ${recorded}，实际是 ${actual}`);
    }
    checked.push(binary);
  }
  return checked;
}

/**
 * 前端产物里不该出现的东西。`resources`/`externalBin` 那道检查只看配置，
 * 真把 `.env`、sourcemap、测试夹具构建进 `dist` 的话它是看不见的。
 */
export const DIST_FORBIDDEN = [/\.map$/i, /^\.env/i, /fixture/i, /\.test\./i, /\.spec\./i];

export function assertDistIsClean(names) {
  const bad = names.filter((name) => DIST_FORBIDDEN.some((pattern) => pattern.test(name)));
  if (bad.length > 0) {
    throw new Error(`前端产物里有不该打进安装包的文件：${bad.join("、")}`);
  }
}

function listFiles(dir, io, prefix = "") {
  const entries = io.readdirSync(dir, { withFileTypes: true });
  const names = [];
  for (const entry of entries) {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      names.push(...listFiles(join(dir, entry.name), io, name));
    } else {
      names.push(name);
    }
  }
  return names;
}

export function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * 给目录里每个安装包写一份校验和，再把整个目录按上面的规则验一遍。
 * 用 Node 算而不是 `sha256sum`：后者在 macOS runner 上不一定存在。
 */
export function writeChecksums(
  dir,
  io = { readdirSync, readFileSync, writeFileSync },
  options = {},
) {
  const binaries = io.readdirSync(dir).filter(isReleaseBinary);
  if (!binaries.some(isInstaller)) {
    throw new Error(`${dir} 里没有安装包，构建多半失败了`);
  }
  const written = [];
  for (const name of binaries) {
    const digest = sha256(io.readFileSync(join(dir, name)));
    io.writeFileSync(join(dir, `${name}${CHECKSUM_SUFFIX}`), `${digest}  ${name}\n`);
    written.push({ name, digest });
  }
  assertReleaseAssets(io.readdirSync(dir), options);
  return written;
}

/**
 * 打进安装包的正式项目配置（`src-tauri/platform-prod.json`，#606）。
 * 要么三项都空（还没建正式项目，正式构建不挂载账号和社区），要么三项都合规：
 * 托管项目的 https 地址、publishable key、认得的区域。别的一概不放行——
 * 尤其是管理员密钥：这个文件会原样编进每个用户的安装包。
 */
export function assertPlatformConfig(text) {
  let config;
  try {
    config = JSON.parse(text);
  } catch {
    throw new Error("platform-prod.json 不是合法的 JSON");
  }
  const keys = ["url", "publishable_key", "region"];
  if (!config || typeof config !== "object" || Array.isArray(config)
    || Object.keys(config).sort().join() !== [...keys].sort().join()
    || keys.some((key) => typeof config[key] !== "string")) {
    throw new Error("platform-prod.json 只能有 url、publishable_key、region 三个字符串字段");
  }
  if (keys.every((key) => config[key] === "")) return "empty";
  if (!/^https:\/\/[a-z0-9]{20}\.supabase\.co\/$/.test(config.url)) {
    throw new Error("platform-prod.json 的 url 必须是托管项目的 https 地址（https://<20 位项目编号>.supabase.co/）");
  }
  if (!/^sb_publishable_[A-Za-z0-9_-]{8,}$/.test(config.publishable_key)) {
    throw new Error("platform-prod.json 的 publishable_key 必须是 sb_publishable_ 开头的公开密钥");
  }
  if (!["singapore", "tokyo", "seoul"].includes(config.region)) {
    throw new Error("platform-prod.json 的 region 只能是 singapore、tokyo 或 seoul");
  }
  return "configured";
}

/** The maintainer confirms the exact text shipped with this release. The
 * manifest records an editorial decision, not a legal certification. */
export function assertPolicyApproval(manifestText, readPolicy) {
  const manifest = JSON.parse(manifestText);
  const files = {
    userAgreement: "user-agreement.md",
    privacyPolicy: "privacy-policy.md",
    overseasNotice: "overseas-data-notice.md",
    communityRules: "community-rules.md",
  };
  if (manifest?.confirmedBy !== "maintainer") {
    throw new Error("账号与社区四份对外文案尚未由维护者确认");
  }
  for (const [key, file] of Object.entries(files)) {
    const document = manifest?.documents?.[key];
    if (document?.status !== "approved" || typeof document.version !== "string" || !document.version.trim()
      || !/^[a-f0-9]{64}$/.test(document.sha256 ?? "")) {
      throw new Error(`维护者尚未确认完整的文案版本与摘要：${file}`);
    }
    const contents = readPolicy(file);
    if (!String(contents).trim()) throw new Error(`正式协议全文为空：${file}`);
    if (/【(?:待填|待确认|草稿)|审阅稿|待法务确认|待合规确认|待维护者确认/.test(String(contents))) {
      throw new Error(`正式协议仍有审阅标记：${file}`);
    }
    if (sha256(contents) !== document.sha256) {
      throw new Error(`正式协议内容与已审阅版本的摘要不一致：${file}`);
    }
  }
  if (manifest.registration?.status !== "ready" || typeof manifest.registration.consentVersion !== "string"
    || !manifest.registration.consentVersion.trim()
    || ["overseas-data-v1", manifest.testVersions?.registration].includes(manifest.registration.consentVersion)) {
    throw new Error("正式注册同意记录契约仍待接入或沿用了演练版本");
  }
  if (manifest.community?.status !== "ready" || manifest.community.rulesVersion !== manifest.documents.communityRules.version
    || ["community-rules-v1", manifest.testVersions?.community].includes(manifest.community.rulesVersion)) {
    throw new Error("正式社区规范版本仍待接入或沿用了演练版本");
  }
}

function main(argv) {
  const metricsAt = argv.indexOf("--metrics-ready");
  if (metricsAt >= 0) {
    console.log(metricsReadyForRelease(argv[metricsAt + 1], argv[metricsAt + 2], argv[metricsAt + 3]) ? "1" : "0");
    return;
  }
  // 只看 tag 的形状，不读仓库里的版本号：工作流拿它决定发布类别。
  const kindAt = argv.indexOf("--release-kind");
  if (kindAt >= 0) {
    const kindTag = argv[kindAt + 1];
    if (!kindTag || kindTag.startsWith("--")) {
      throw new Error("--release-kind 后面要跟 tag");
    }
    console.log(releaseKind(kindTag));
    return;
  }

  // 同样只看参数：工作流收集安装包时用它换成 Release 里的 ASCII 文件名。
  const nameAt = argv.indexOf("--installer-name");
  if (nameAt >= 0) {
    const bundleName = argv[nameAt + 1];
    if (!bundleName || bundleName.startsWith("--")) {
      throw new Error("--installer-name 后面要跟安装包文件名");
    }
    console.log(releaseInstallerName(bundleName));
    return;
  }

  const here = dirname(fileURLToPath(import.meta.url));
  const root = resolve(here, "..");
  if (argv.includes("--require-policy-approval")) {
    const docs = resolve(root, "..", "docs");
    assertPolicyApproval(readFileSync(join(docs, "platform-policy-review.json"), "utf8"), file => readFileSync(join(docs, file)));
    console.log("维护者文案确认、全文摘要及正式版本门禁通过。");
    return;
  }
  const tauriConf = readFileSync(join(root, "src-tauri", "tauri.conf.json"), "utf8");
  const cargoToml = readFileSync(join(root, "src-tauri", "Cargo.toml"), "utf8");

  const version = desktopVersion({ tauriConf, cargoToml });
  assertNothingExtraBundled(tauriConf);
  assertMacOsAdHocSigning(tauriConf);

  if (argv.includes("--print-version")) {
    console.log(version);
    return;
  }

  const assetsAt = argv.indexOf("--assets");
  if (assetsAt >= 0) {
    const dir = argv[assetsAt + 1];
    if (!dir || dir.startsWith("--")) {
      throw new Error("--assets 后面要跟目录");
    }
    const complete = argv.includes("--require-complete-release");
    const assetOptions = { requirePluginZip: argv.includes("--require-plugin-zip") };
    if (complete) {
      if (argv.includes("--write-checksums")) {
        throw new Error("--require-complete-release 必须复算现有校验和，不能与 --write-checksums 同时使用");
      }
      const manifest = JSON.parse(readFileSync(resolve(root, "..", "extension", "manifest.json"), "utf8"));
      assetOptions.completeRelease = { desktopVersion: version, extensionVersion: manifest.version };
    }
    if (argv.includes("--write-checksums")) {
      for (const { name, digest } of writeChecksums(dir, undefined, assetOptions)) {
        console.log(`${digest}  ${name}`);
      }
    } else {
      // 发布前复算一遍：artifact 传过一次，名字对不代表内容没变。
      for (const name of verifyChecksums(dir, undefined, assetOptions)) {
        console.log(`校验和对得上：${name}`);
      }
    }
    console.log(`桌面 ${version}：${dir} 里只有安装包、插件 zip（如有）和配套校验和。`);
    return;
  }

  const distAt = argv.indexOf("--dist");
  if (distAt >= 0) {
    const dir = argv[distAt + 1];
    if (!dir || dir.startsWith("--")) {
      throw new Error("--dist 后面要跟目录");
    }
    assertDistIsClean(listFiles(dir, { readdirSync }));
    console.log(`桌面 ${version}：${dir} 里没有 sourcemap、.env、测试夹具。`);
    return;
  }

  assertPlatformConfig(readFileSync(join(here, "..", "src-tauri", "platform-prod.json"), "utf8"));
  const tag = argv.slice(2).find((arg) => !arg.startsWith("--"));
  if (tag) {
    if (tagIsPluginShaped(tag)) {
      throw new Error(`${tag} 是插件的 tag 形状，桌面要用 ${DESKTOP_TAG_PREFIX}${version}`);
    }
    assertTagMatches(tag, version);
    console.log(`桌面 ${version}：tag ${tag} 对得上，打包配置没有多余文件。`);
    return;
  }
  console.log(`桌面 ${version}：版本号一致，打包配置没有多余文件。`);
}

/**
 * 入口判断按 realpath 比：符号链接和相对路径都能对上。
 * 判断错了的后果是「什么都不做但 exit 0」，CI 照样绿——所以不能只靠字符串相等。
 */
function invokedDirectly() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return import.meta.url === pathToFileURL(entry).href;
  }
}

if (invokedDirectly()) {
  try {
    main(process.argv);
  } catch (error) {
    console.error(String(error instanceof Error ? error.message : error));
    process.exit(1);
  }
}

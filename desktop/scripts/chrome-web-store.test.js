import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateRawSync } from "node:zlib";
import { packPlugin } from "./pack-plugin.js";
import {
  ENV,
  StorePublishError,
  assertReleaseMatchesManifest,
  assertUploadAllowed,
  assertZipListing,
  buildServiceAccountAssertion,
  chromeZipName,
  credentialsFromEnv,
  extensionIdFromPublicKey,
  extensionVersion,
  listZip,
  parseUnzipListing,
  publicStatus,
  publishPackage,
  readZipManifest,
  redact,
  releaseStaged,
  verifyServiceAccountAssertion,
  main,
} from "./chrome-web-store.js";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..", "..");
const manifest = JSON.parse(readFileSync(join(repo, "extension", "manifest.json"), "utf8"));
const storeId = "diagjmploldedipjdenmecmjokckelkl";

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function keyPair() {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return {
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }),
    publicKeyPem: publicKey.export({ type: "spki", format: "pem" }),
  };
}

test("扩展版本和商店 ZIP 名字只接受三段数字", () => {
  assert.equal(extensionVersion({ version: "0.4.0" }), "0.4.0");
  assert.equal(chromeZipName("0.4.1"), "wangshen-kuaitian-v0.4.1-chrome.zip");
  assert.throws(() => extensionVersion({ version: "0.4.0-beta.1" }), StorePublishError);
  assert.throws(() => chromeZipName("v0.4.0"), StorePublishError);
});

test("manifest 公钥算出的 ID 就是商店那条", () => {
  assert.equal(extensionIdFromPublicKey(manifest.key), storeId);
});

test("正式 Release 的 tag 必须等于 v加扩展版本，预发布不送审", () => {
  assert.equal(assertReleaseMatchesManifest({ tag: "v0.4.0", manifest: { version: "0.4.0" } }), "0.4.0");
  assert.throws(() => assertReleaseMatchesManifest({ tag: "desktop-v0.4.0", manifest: { version: "0.4.0" } }), /v0\.4\.0/);
  assert.throws(() => assertReleaseMatchesManifest({ tag: "v0.4.1", manifest: { version: "0.4.0" } }), /v0\.4\.0/);
  assert.throws(
    () => assertReleaseMatchesManifest({ tag: "v0.4.0", manifest: { version: "0.4.0" }, prerelease: true }),
    /Pre-release/,
  );
});

test("同一版本已经在线上、审核中或上传中时拒绝再上传", () => {
  const published = {
    publishedItemRevisionStatus: { state: "PUBLISHED", distributionChannels: [{ crxVersion: "0.4.0" }] },
  };
  assert.throws(() => assertUploadAllowed(published, "0.4.0"), /线上版本/);
  assertUploadAllowed(published, "0.4.1");
  assert.throws(() => assertUploadAllowed({
    submittedItemRevisionStatus: { state: "PENDING_REVIEW", distributionChannels: [{ crxVersion: "0.4.1" }] },
  }, "0.4.1"), /PENDING_REVIEW/);
  assert.throws(() => assertUploadAllowed({
    submittedItemRevisionStatus: { state: "STAGED", distributionChannels: [{ crxVersion: "0.4.1" }] },
  }, "0.4.1"), /STAGED/);
  assert.throws(() => assertUploadAllowed({ lastAsyncUploadState: "IN_PROGRESS" }, "0.4.1"), /进行中/);
  assert.throws(() => assertUploadAllowed({ takenDown: true }, "0.4.1"), /下架/);
});

test("服务账号 JWT 用商店 scope 签名，refresh token 只在没有服务账号时使用", () => {
  const { privateKeyPem, publicKeyPem } = keyPair();
  const assertion = buildServiceAccountAssertion({
    client_email: "publisher@example.iam.gserviceaccount.com",
    private_key: privateKeyPem,
  }, 1_700_000_000);
  assert.equal(verifyServiceAccountAssertion(assertion, publicKeyPem), true);
  const payload = JSON.parse(Buffer.from(assertion.split(".")[1], "base64url").toString());
  assert.equal(payload.iss, "publisher@example.iam.gserviceaccount.com");
  assert.equal(payload.scope, "https://www.googleapis.com/auth/chromewebstore");
  assert.equal(payload.aud, "https://oauth2.googleapis.com/token");
  assert.equal(credentialsFromEnv({
    [ENV.extensionId]: storeId,
    [ENV.publisherId]: "pub-1",
    [ENV.serviceAccount]: JSON.stringify({ client_email: "a@b.c", private_key: privateKeyPem }),
    [ENV.refreshToken]: "should-not-be-used",
  }).kind, "service-account");
  assert.equal(credentialsFromEnv({
    [ENV.extensionId]: storeId,
    [ENV.publisherId]: "pub-1",
    [ENV.clientId]: "id",
    [ENV.clientSecret]: "secret",
    [ENV.refreshToken]: "refresh",
  }).kind, "refresh-token");
  assert.throws(() => credentialsFromEnv({ [ENV.extensionId]: storeId }), /CHROME_PUBLISHER_ID/);
  assert.throws(() => credentialsFromEnv({
    [ENV.extensionId]: storeId,
    [ENV.publisherId]: "pub-1",
  }), /缺少商店凭据/);
});

test("报错里不留下私钥、refresh token 或 access token", () => {
  const { privateKeyPem } = keyPair();
  const cleaned = redact(`token ya29.secret key ${privateKeyPem} refresh 1/refresh-token`, [
    "ya29.secret",
    privateKeyPem,
    "1/refresh-token",
  ]);
  assert.equal(cleaned.includes("ya29.secret"), false);
  assert.equal(cleaned.includes(privateKeyPem), false);
  assert.equal(cleaned.includes("1/refresh-token"), false);
});

test("ZIP 清单拒绝源码、依赖和凭据路径", () => {
  assertZipListing(["manifest.json", "background.js", "link/worker.mjs"]);
  for (const bad of ["desktop/README.md", "node_modules/leftpad/index.js", "../manifest.json", ".env", "secrets/key.pem"]) {
    assert.throws(() => assertZipListing(["manifest.json", bad]), StorePublishError);
  }
  const listing = parseUnzipListing("manifest.json\r\nlink/worker.mjs\r\n");
  assert.deepEqual(listing, ["manifest.json", "link/worker.mjs"]);
});

test("上传成功后只送审，不直接公开；版本对不上就不再 publish", async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, method: options.method, body: options.body });
    if (String(url).endsWith(":fetchStatus") && calls.filter((call) => call.url.endsWith(":fetchStatus")).length === 1) {
      return jsonResponse({
        publishedItemRevisionStatus: { state: "PUBLISHED", distributionChannels: [{ crxVersion: "0.3.1" }] },
      });
    }
    if (String(url).endsWith(":upload")) {
      return jsonResponse({ uploadState: "SUCCEEDED", crxVersion: "0.4.0", itemId: storeId });
    }
    if (String(url).endsWith(":publish")) {
      const body = JSON.parse(options.body);
      assert.equal(body.publishType, "STAGED_PUBLISH");
      assert.equal(body.skipReview, false);
      return jsonResponse({ state: "PENDING_REVIEW", itemId: storeId });
    }
    return jsonResponse({
      submittedItemRevisionStatus: { state: "PENDING_REVIEW", distributionChannels: [{ crxVersion: "0.4.0" }] },
    });
  };
  const result = await publishPackage({
    version: "0.4.0",
    extensionId: storeId,
    expectedExtensionId: storeId,
    publisherId: "pub-1",
    accessToken: "ya29.test-token",
    zipBytes: Buffer.from("zip"),
    listing: ["manifest.json"],
    fetchImpl,
    sleep: async () => {},
  });
  assert.equal(result.submissionState, "PENDING_REVIEW");
  assert.equal(calls.some((call) => String(call.url).endsWith(":publish")), true);
  assert.equal(calls.some((call) => String(call.body ?? "").includes("ya29.test-token")), false);

  const stopped = [];
  await assert.rejects(() => publishPackage({
    version: "0.4.0",
    extensionId: storeId,
    expectedExtensionId: storeId,
    publisherId: "pub-1",
    accessToken: "ya29.test-token",
    zipBytes: Buffer.from("zip"),
    listing: ["manifest.json"],
    fetchImpl: async (url) => {
      stopped.push(url);
      if (String(url).endsWith(":fetchStatus")) {
        return jsonResponse({ publishedItemRevisionStatus: { distributionChannels: [{ crxVersion: "0.3.1" }] } });
      }
      return jsonResponse({ uploadState: "SUCCEEDED", crxVersion: "0.3.9" });
    },
    sleep: async () => {},
  }), /不是 0\.4\.0/);
  assert.equal(stopped.some((url) => String(url).endsWith(":publish")), false);
});

test("上传还在处理时等到成功再送审；上传失败则不送审", async () => {
  let polls = 0;
  const calls = [];
  const result = await publishPackage({
    version: "0.4.0",
    extensionId: storeId,
    expectedExtensionId: storeId,
    publisherId: "pub_1",
    accessToken: "token-value",
    zipBytes: Buffer.from("zip"),
    listing: ["manifest.json"],
    poll: { attempts: 3, delayMs: 1 },
    sleep: async () => {},
    fetchImpl: async (url, options) => {
      calls.push(String(url));
      if (String(url).endsWith(":upload")) return jsonResponse({ uploadState: "IN_PROGRESS" });
      if (String(url).endsWith(":publish")) return jsonResponse({ state: "STAGED" });
      if (String(url).endsWith(":fetchStatus")) {
        polls += 1;
        if (polls === 1) return jsonResponse({});
        if (polls === 2) return jsonResponse({ lastAsyncUploadState: "IN_PROGRESS" });
        return jsonResponse({
          lastAsyncUploadState: polls === 3 ? "SUCCEEDED" : undefined,
          submittedItemRevisionStatus: { state: "STAGED", distributionChannels: [{ crxVersion: "0.4.0" }] },
        });
      }
      throw new Error(`unexpected ${url} ${options.method}`);
    },
  });
  assert.equal(result.submissionState, "STAGED");

  const failedCalls = [];
  await assert.rejects(() => publishPackage({
    version: "0.4.0",
    extensionId: storeId,
    expectedExtensionId: storeId,
    publisherId: "pub_1",
    accessToken: "token-value",
    zipBytes: Buffer.from("zip"),
    listing: ["manifest.json"],
    fetchImpl: async (url) => {
      failedCalls.push(String(url));
      if (String(url).endsWith(":fetchStatus")) return jsonResponse({});
      return jsonResponse({ error: { message: "bad zip" } }, 400);
    },
    sleep: async () => {},
  }), /HTTP 400/);
  assert.equal(failedCalls.some((url) => url.endsWith(":publish")), false);
});

test("上传失败即停止，不能把同版本的旧草稿当作本次 ZIP 送审", async () => {
  for (const message of ["version 0.4.0 already exists", "version 0.4.0 invalid ZIP: manifest mismatch"]) {
    const calls = [];
    await assert.rejects(() => publishPackage({
      version: "0.4.0",
      extensionId: storeId,
      expectedExtensionId: storeId,
      publisherId: "pub-1",
      accessToken: "token-value",
      zipBytes: Buffer.from("zip"),
      listing: ["manifest.json"],
      fetchImpl: async (url) => {
        calls.push(String(url));
        if (String(url).endsWith(":fetchStatus")) {
          return jsonResponse({ publishedItemRevisionStatus: { distributionChannels: [{ crxVersion: "0.3.1" }] } });
        }
        if (String(url).endsWith(":upload")) return jsonResponse({ error: { message } }, 400);
        throw new Error("不能继续送审");
      },
    }), /HTTP 400/);
    assert.equal(calls.filter((url) => url.endsWith(":upload")).length, 1);
    assert.equal(calls.some((url) => url.endsWith(":publish")), false);
  }
});

test("扩展 ID 不一致或直接公开时立刻停止", async () => {
  await assert.rejects(() => publishPackage({
    version: "0.4.0",
    extensionId: "a".repeat(32),
    expectedExtensionId: storeId,
    publisherId: "pub-1",
    accessToken: "token-value",
    zipBytes: Buffer.from("zip"),
    listing: ["manifest.json"],
    fetchImpl: async () => {
      throw new Error("should not be called");
    },
  }), /不一致/);
  await assert.rejects(() => publishPackage({
    version: "0.4.0",
    extensionId: storeId,
    expectedExtensionId: storeId,
    publisherId: "pub-1",
    accessToken: "token-value",
    zipBytes: Buffer.from("zip"),
    listing: ["manifest.json"],
    fetchImpl: async (url) => {
      if (String(url).endsWith(":fetchStatus")) {
        return jsonResponse({ publishedItemRevisionStatus: { distributionChannels: [{ crxVersion: "0.3.0" }] } });
      }
      if (String(url).endsWith(":upload")) return jsonResponse({ uploadState: "SUCCEEDED", crxVersion: "0.4.0" });
      return jsonResponse({ state: "PUBLISHED" });
    },
  }), /直接公开/);
});

test("只有 STAGED 且版本一致才允许维护者正式上线", async () => {
  const released = await releaseStaged({
    version: "0.4.0",
    extensionId: storeId,
    expectedExtensionId: storeId,
    publisherId: "pub-1",
    accessToken: "token-value",
    fetchImpl: async (url, options) => {
      if (String(url).endsWith(":fetchStatus")) {
        return jsonResponse({
          submittedItemRevisionStatus: { state: "STAGED", distributionChannels: [{ crxVersion: "0.4.0" }] },
        });
      }
      assert.equal(JSON.parse(options.body).publishType, "DEFAULT_PUBLISH");
      return jsonResponse({ state: "PUBLISHED" });
    },
  });
  assert.equal(released.state, "PUBLISHED");
  await assert.rejects(() => releaseStaged({
    version: "0.4.0",
    extensionId: storeId,
    expectedExtensionId: storeId,
    publisherId: "pub-1",
    accessToken: "token-value",
    fetchImpl: async () => jsonResponse({
      submittedItemRevisionStatus: { state: "PENDING_REVIEW", distributionChannels: [{ crxVersion: "0.4.0" }] },
    }),
  }), /不能上线/);
});

test("status 只打印版本和状态，不打印 token", async () => {
  const lines = [];
  await main(["status"], {
    [ENV.extensionId]: storeId,
    [ENV.publisherId]: "pub-1",
    [ENV.clientId]: "client",
    [ENV.clientSecret]: "super-secret-value",
    [ENV.refreshToken]: "refresh-token-value",
  }, {
    manifest,
    log: (line) => lines.push(line),
    fetchImpl: async (url, options) => {
      const raw = JSON.stringify(options.body ?? "");
      assert.equal(raw.includes("super-secret-value"), false);
      if (String(url).includes("oauth2.googleapis.com")) {
        return jsonResponse({ access_token: "ya29.status-token" });
      }
      return jsonResponse({
        publishedItemRevisionStatus: { state: "PUBLISHED", distributionChannels: [{ crxVersion: "0.3.1" }] },
        submittedItemRevisionStatus: { state: "STAGED", distributionChannels: [{ crxVersion: "0.4.0" }] },
        lastAsyncUploadState: "SUCCEEDED",
      });
    },
  });
  const printed = lines.join("\n");
  assert.match(printed, /0\.4\.0/);
  assert.equal(printed.includes("ya29.status-token"), false);
  assert.equal(printed.includes("super-secret-value"), false);
  assert.deepEqual(publicStatus({
    publishedItemRevisionStatus: { distributionChannels: [{ crxVersion: "0.3.1" }] },
    submittedItemRevisionStatus: { state: "STAGED", distributionChannels: [{ crxVersion: "0.4.0" }] },
  }).submittedState, "STAGED");
});

test("dry-run 不访问商店，真实 ZIP 能被本地校验", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cws-zip-"));
  const zip = packPlugin(repo, join(dir, chromeZipName(manifest.version)));
  let called = false;
  const lines = [];
  await main(["publish", "--zip", zip, "--dry-run"], {}, {
    manifest,
    log: (line) => lines.push(line),
    fetchImpl: async () => {
      called = true;
      throw new Error("dry-run must not fetch");
    },
  });
  assert.equal(called, false);
  assert.match(lines.join("\n"), /STAGED_PUBLISH/);
  await main(["verify-zip", "--zip", zip], {}, { manifest, log: () => {} });
  await main(["check-release", "--tag", `v${manifest.version}`], {}, { manifest, log: () => {} });
});

/** 按 ZIP 格式手写一份小包：可以混用存储（0）和 deflate（8），末尾可以带注释。 */
function buildZip(files, { comment = "" } = {}) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name, "utf8");
    const data = Buffer.from(file.data ?? "");
    const method = file.method ?? 8;
    const body = method === 8 ? deflateRawSync(data) : data;
    const crc = file.crc ?? crc32(data);
    const flags = (file.flags ?? 0) | (/[^\x20-\x7e]/.test(file.name) ? 0x800 : 0);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, body);
    centrals.push(central, name);
    offset += local.length + name.length + body.length;
  }
  const directory = Buffer.concat(centrals);
  const note = Buffer.from(comment, "utf8");
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(note.length, 20);
  return Buffer.concat([...locals, directory, end, note]);
}

/** 把 PATH 指到空目录：这期间谁去调外部 unzip 都会 ENOENT，和 12-11 之后的 Windows runner 一样。 */
function withoutExternalTools(dir, run) {
  const saved = process.env.PATH;
  process.env.PATH = join(dir, "no-tools-here");
  try {
    return run();
  } finally {
    if (saved === undefined) delete process.env.PATH;
    else process.env.PATH = saved;
  }
}

const sampleManifest = { manifest_version: 3, name: "网申快填", version: "1.2.3" };
const sampleFiles = [
  { name: "manifest.json", data: JSON.stringify(sampleManifest) },
  { name: "icons/", method: 0 },
  { name: "icons/icon16.png", data: Buffer.from([0x89, 0x50, 0x4e, 0x47]), method: 0 },
  { name: "link/worker.mjs", data: "export const ok = true;\n".repeat(50) },
];

test("PATH 里没有 unzip 也能列出 ZIP、读出 manifest", () => {
  const dir = mkdtempSync(join(tmpdir(), "cws-zip-"));
  try {
    const hand = join(dir, "hand.zip");
    writeFileSync(hand, buildZip([...sampleFiles, { name: "_locales/zh_CN/说明.txt", data: "中文文件名" }], {
      comment: "0123456789abcdef0123456789abcdef01234567",
    }));
    // git archive 打包要用 git，先打好再拿掉 PATH。
    const real = packPlugin(repo, join(dir, chromeZipName(manifest.version)));
    withoutExternalTools(dir, () => {
      assert.deepEqual(listZip(hand), [
        "manifest.json",
        "icons/",
        "icons/icon16.png",
        "link/worker.mjs",
        "_locales/zh_CN/说明.txt",
      ]);
      assert.deepEqual(readZipManifest(hand), sampleManifest);

      const names = listZip(real);
      assert.ok(names.includes("manifest.json"));
      assert.ok(names.includes("link/worker.mjs"));
      assertZipListing(names);
      assert.equal(readZipManifest(real).version, manifest.version);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ZIP 读不了时仍抛 StorePublishError，报错前缀不变", () => {
  const dir = mkdtempSync(join(tmpdir(), "cws-zip-"));
  const write = (name, bytes) => {
    const path = join(dir, name);
    writeFileSync(path, bytes);
    return path;
  };
  const listFails = (path, detail = /\S/) => assert.throws(
    () => listZip(path),
    (error) => error instanceof StorePublishError &&
      error.message.startsWith("无法列出 ZIP 内容：") &&
      detail.test(error.message.slice("无法列出 ZIP 内容：".length)),
  );
  const manifestFails = (path, detail = /\S/) => assert.throws(
    () => readZipManifest(path),
    (error) => error instanceof StorePublishError &&
      error.message.startsWith("无法从 ZIP 读出 manifest.json：") &&
      detail.test(error.message.slice("无法从 ZIP 读出 manifest.json：".length)),
  );
  try {
    withoutExternalTools(dir, () => {
      const notZip = write("not.zip", "this is not a zip file at all");
      listFails(notZip);
      manifestFails(notZip);

      listFails(join(dir, "missing.zip"));
      manifestFails(join(dir, "missing.zip"));

      const whole = buildZip(sampleFiles);
      const truncated = write("truncated.zip", whole.subarray(0, whole.length - 30));
      listFails(truncated);
      manifestFails(truncated);

      const noManifest = write("no-manifest.zip", buildZip([{ name: "sub/manifest.json", data: "{}" }]));
      assert.deepEqual(listZip(noManifest), ["sub/manifest.json"]);
      manifestFails(noManifest, /没有 manifest\.json/);

      const twice = write("twice.zip", buildZip([{ name: "manifest.json", data: "{}" }, { name: "manifest.json", data: "{}" }]));
      manifestFails(twice, /2 个 manifest\.json/);

      manifestFails(write("bad-crc.zip", buildZip([{ name: "manifest.json", data: "{}", crc: 1 }])));
      manifestFails(write("bzip2.zip", buildZip([{ name: "manifest.json", data: "{}", method: 12 }])), /12/);

      // 不支持的条目哪怕不是 manifest 也不放过，列清单时就停下。
      for (const [name, odd] of [
        ["encrypted-sibling.zip", { name: "secret.bin", data: "x", flags: 0x1 }],
        ["bzip2-sibling.zip", { name: "other.bin", data: "x", method: 12 }],
      ]) {
        const path = write(name, buildZip([...sampleFiles, odd]));
        listFails(path);
        manifestFails(path);
      }

      // 结尾记录说只有 1 项、中央目录里其实有 2 项：不能只列第一项就算数。
      const undercounted = buildZip(sampleFiles.slice(0, 2));
      undercounted.writeUInt16LE(1, undercounted.length - 22 + 8);
      undercounted.writeUInt16LE(1, undercounted.length - 22 + 10);
      listFails(write("undercounted.zip", undercounted));
      manifestFails(write("undercounted.zip", undercounted));

      // 条目数和目录大小一起改小，把第二条记录夹在中央目录和结尾记录之间。
      const hidden = buildZip([{ name: "manifest.json", data: "{}" }, { name: "desktop/secret.txt", data: "x" }]);
      hidden.writeUInt16LE(1, hidden.length - 22 + 8);
      hidden.writeUInt16LE(1, hidden.length - 22 + 10);
      hidden.writeUInt32LE(46 + "manifest.json".length, hidden.length - 22 + 12);
      listFails(write("hidden.zip", hidden), /条目数和大小对不上/);
      manifestFails(write("hidden.zip", hidden), /条目数和大小对不上/);

      // 单个条目带 ZIP64 标记或分卷号，也在列清单时停下。
      const directoryAt = (zip) => zip.readUInt32LE(zip.length - 22 + 16);
      for (const [field, value, detail] of [[20, 0xffffffff, /ZIP64/], [24, 0xffffffff, /ZIP64/], [42, 0xffffffff, /ZIP64/]]) {
        const zip = buildZip(sampleFiles);
        zip.writeUInt32LE(value, directoryAt(zip) + field);
        listFails(write("zip64-entry.zip", zip), detail);
      }
      const otherDisk = buildZip(sampleFiles);
      otherDisk.writeUInt16LE(1, directoryAt(otherDisk) + 34);
      listFails(write("other-disk.zip", otherDisk), /分卷/);

      // 本地文件头的标志位、压缩方式或文件名和中央目录对不上。
      const methodSwapped = buildZip([{ name: "manifest.json", data: "{}", method: 0 }]);
      methodSwapped.writeUInt16LE(8, 8);
      manifestFails(write("method-swapped.zip", methodSwapped), /本地文件头/);
      const flagSwapped = buildZip([{ name: "manifest.json", data: "{}", method: 0 }]);
      flagSwapped.writeUInt16LE(0x1, 6);
      manifestFails(write("flag-swapped.zip", flagSwapped), /本地文件头/);
      const renamed = buildZip([{ name: "manifest.json", data: "{}" }]);
      renamed.write("M", 30);
      manifestFails(write("renamed.zip", renamed), /本地文件头/);

      const notJson = write("not-json.zip", buildZip([{ name: "manifest.json", data: "{ version" }]));
      assert.throws(
        () => readZipManifest(notJson),
        (error) => error instanceof StorePublishError && error.message === "ZIP 里的 manifest.json 不是 JSON",
      );
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const hasUnzip = !spawnSync("unzip", ["-v"], { stdio: "ignore" }).error;

test("装了 unzip 的机器上，读出的结果和 unzip 一致", { skip: hasUnzip ? false : "这台机器没有 unzip" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "cws-zip-"));
  const unzip = (args) => {
    const result = spawnSync("unzip", args, { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  try {
    const hand = join(dir, "hand.zip");
    writeFileSync(hand, buildZip(sampleFiles, { comment: "comment" }));
    const real = packPlugin(repo, join(dir, "plugin.zip"));
    for (const zip of [hand, real]) {
      assert.deepEqual(listZip(zip), parseUnzipListing(unzip(["-Z", "-1", zip])));
      assert.deepEqual(readZipManifest(zip), JSON.parse(unzip(["-p", zip, "manifest.json"])));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("发布工作流只在正式 GitHub Release 时送审，并且复用 pack-plugin", () => {
  const workflow = readFileSync(join(repo, ".github", "workflows", "release.yml"), "utf8").split("\r\n").join("\n");
  const desktop = readFileSync(join(repo, ".github", "workflows", "desktop-release.yml"), "utf8");
  const testWorkflow = readFileSync(join(repo, ".github", "workflows", "test.yml"), "utf8");
  assert.match(workflow, /release:\n\s+types:\s*\[published\]/);
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /dry_run:/);
  assert.match(workflow, /release_staged:/);
  assert.match(workflow, /cancel-in-progress:\s*false/);
  assert.match(workflow, /queue:\s*max/);
  assert.match(workflow, /desktop\/scripts\/pack-plugin\.js/);
  assert.match(workflow, /desktop\/scripts\/chrome-web-store\.js publish/);
  assert.match(workflow, /desktop\/scripts\/chrome-web-store\.js release-staged/);
  assert.match(workflow, /npm run typecheck/);
  assert.match(workflow, /npm test/);
  assert.match(workflow, /check-plugin-release-allowlist\.js/);
  assert.match(workflow, /merge-base --is-ancestor/);
  assert.match(workflow, /CHROME_WEB_STORE_CREDENTIALS/);
  assert.match(workflow, /CHROME_PUBLISHER_ID/);
  assert.doesNotMatch(workflow, /pull_request:/);
  assert.doesNotMatch(workflow, /\n {2}push:\n/);
  assert.doesNotMatch(workflow, /private_key/);
  assert.doesNotMatch(workflow, /ya29\./);
  assert.match(testWorkflow, /pull_request:/);
  assert.match(testWorkflow, /push:/);
  assert.doesNotMatch(desktop, /chrome-web-store\.js/);
  assert.match(desktop, /desktop-v\*/);
});

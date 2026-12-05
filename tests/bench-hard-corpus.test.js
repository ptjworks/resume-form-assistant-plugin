// 难版跑分语料（#649）和生成器对得上：仓库里的语料就是生成器按固定种子生成的那一份，没有被手改。
// 填表的两份 JSON、深度分析的资料和 8 张网页、简历文件的 18 份标准答案都在这里一字不差地重算一遍（几秒，不用 Chromium、不用桌面端的依赖）。
// 深度分析的标准答案（questions.json）要在 jsdom 里把每张页生成一遍完整大纲，要五六分钟，不在这里重算：
// 改了网页的生成规则以后跑 node scripts/bench-hard/generate.mjs --gold --check。PDF、Word 每次打印的字节不同，也不在这里比。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");

test("填表语料、深度分析的资料和网页和生成器按固定种子生成的一字不差；没有多出来的页面目录", async () => {
  const { generate, DEFAULT_SEED, DEEP_DIR, DEEP_PAGE_FILES } = await import("../scripts/bench-hard/generate.mjs");
  const { DEEP_SPECS } = await import("../scripts/bench-hard/deep.mjs");
  const files = generate(DEFAULT_SEED, { deep: true });
  assert.equal(files.size, 2 + 1 + DEEP_SPECS.length);
  for (const [rel, content] of files) {
    const file = path.join(ROOT, rel);
    assert.ok(fs.existsSync(file), `${rel} 不在仓库里`);
    assert.ok(fs.readFileSync(file, "utf8") === content, `${rel} 和生成结果不一样：改生成器后重新跑 node scripts/bench-hard/generate.mjs，不要手改`);
  }
  const dirs = fs.readdirSync(DEEP_DIR, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  assert.deepEqual(dirs, DEEP_SPECS.map((spec) => spec.name).sort());
  for (const name of dirs) {
    assert.deepEqual(fs.readdirSync(path.join(DEEP_DIR, name)).sort(), [...DEEP_PAGE_FILES].sort(), `${name} 里只放网页和标准答案（大纲跑分时现生成）`);
    const gold = JSON.parse(fs.readFileSync(path.join(DEEP_DIR, name, "questions.json"), "utf8"));
    assert.equal(gold.page, name);
    assert.equal(gold.seed, DEFAULT_SEED);
    // 标准答案里的每个题号都在网页上（藏起来的题也在，只是看不见）。
    const html = fs.readFileSync(path.join(DEEP_DIR, name, "page.html"), "utf8");
    const onPage = new Set([...html.matchAll(/data-bq="([^"]+)"/g)].map((match) => match[1]));
    const missing = gold.questions.filter((q) => !onPage.has(q.id)).map((q) => q.id);
    assert.deepEqual(missing, [], `${name} 的标准答案里有网页上没有的题号`);
    // 反过来：网页上每个题号都有一条标准答案（一题一条，删掉一条再改 counts 也查得出来）。
    const inGold = new Set(gold.questions.map((q) => q.id));
    assert.equal(inGold.size, gold.questions.length, `${name} 的标准答案里有重复的题号`);
    assert.deepEqual([...onPage].filter((id) => !inGold.has(id)), [], `${name} 网页上有题号没进标准答案`);
    assert.deepEqual(gold.counts, Object.fromEntries(Object.keys(gold.counts).map((kind) => [kind, gold.questions.filter((q) => q.kind === kind).length])));
  }
});

test("简历文件的 18 份标准答案和生成器一字不差；每份都有对应的 PDF / Word", async () => {
  const { CORPUS } = await import("../scripts/lib/resume-files/corpus.mjs");
  const { expectedJson, FILES_DIR } = await import("../scripts/gen-resume-files.mjs");
  assert.equal(CORPUS.length, 18);
  for (const spec of CORPUS) {
    const file = path.join(FILES_DIR, `${spec.id}.expected.json`);
    assert.ok(fs.readFileSync(file, "utf8") === expectedJson(spec), `${spec.id}.expected.json 和生成结果不一样：改生成器后重新跑 node scripts/gen-resume-files.mjs`);
    assert.ok(fs.statSync(path.join(FILES_DIR, `${spec.id}.${spec.format}`)).size > 1000, `${spec.id}.${spec.format}`);
  }
  const names = fs.readdirSync(FILES_DIR).filter((name) => name !== "README.md").sort();
  assert.deepEqual(names, CORPUS.flatMap((spec) => [`${spec.id}.${spec.format}`, `${spec.id}.expected.json`]).sort(), "目录里只放文件和标准答案（提取文字跑分时现生成）");
});

// 语料全部虚构、公开放在仓库里：不能有真站的链接、图标，也不能有真实的个人信息。
test("三份难版语料只有虚构的信息：链接只指 example 域名，手机号 138 0000 00xx、邮箱 example.com、身份证号 000000 开头；网页没有图片图标，PDF / Word 没有外链", () => {
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)]));
  const files = ["fill-hard", "deep-hard", "resume-files"].flatMap((kind) => walk(path.join(ROOT, "tests", "fixtures", kind)));
  const rel = (file) => path.relative(ROOT, file).replaceAll("\\", "/");
  const fictionalHost = (host) => /(^|\.)example\.(com|org|net|test)$/.test(host);
  for (const file of files.filter((name) => /\.(json|html|md)$/.test(name))) {
    const text = fs.readFileSync(file, "utf8");
    for (const match of text.matchAll(/(?:https?:)?\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)/gi)) {
      if (file.endsWith(".md")) continue; // README 里的说明文字不算语料
      assert.ok(fictionalHost(match[1].toLowerCase()), `${rel(file)}：${match[0]} 不是虚构的域名`);
    }
    for (const match of text.matchAll(/(?<![\d.])(?:\+?86[\s-]?)?1[3-9]\d[\s-]?\d{4}[\s-]?\d{4}(?!\d)/g)) {
      assert.match(match[0].replace(/\D/g, "").replace(/^86(?=1)/, ""), /^138000000\d\d$/, `${rel(file)}：${match[0]} 不是 138 0000 00xx`);
    }
    for (const match of text.matchAll(/[\w.+-]+@([\w-]+(?:\.[\w-]+)+)/g)) assert.equal(match[1], "example.com", `${rel(file)}：${match[0]}`);
    for (const match of text.matchAll(/(?<![\dA-Za-z])\d{17}[\dXx](?!\d)/g)) assert.match(match[0], /^000000/, `${rel(file)}：身份证号 ${match[0]}`);
    if (file.endsWith(".html")) {
      assert.doesNotMatch(text, /<(img|svg|picture|link|iframe|object|embed|video|audio)\b/i, `${rel(file)} 不放图片、图标和外部资源`);
      assert.doesNotMatch(text, /<script\b[^>]*\bsrc=/i, `${rel(file)} 不引外部脚本`);
    }
  }
  for (const file of files.filter((name) => name.endsWith(".pdf"))) {
    assert.doesNotMatch(fs.readFileSync(file).toString("latin1"), /\/URI\s*\(/, `${rel(file)} 不带外链`);
  }
  // Word 是 zip：解开看里面的 XML 有没有外链（OOXML 的命名空间地址不是链接）、有没有图片，正文里的网址也只能是虚构域名。
  for (const file of files.filter((name) => name.endsWith(".docx"))) {
    const entries = unzip(fs.readFileSync(file));
    assert.ok(entries.has("word/document.xml"), rel(file));
    assert.deepEqual([...entries.keys()].filter((name) => /^word\/media\//.test(name)), [], `${rel(file)} 不放图片`);
    for (const [name, xml] of entries) {
      assert.doesNotMatch(xml, /TargetMode="External"/, `${rel(file)} ${name} 不带外链`);
      const text = xml.replace(/<[^>]*>/g, " ");
      for (const match of text.matchAll(/https?:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)/gi)) assert.ok(fictionalHost(match[1].toLowerCase()), `${rel(file)}：${match[0]}`);
    }
  }
});

// 读 zip（.docx）：按中央目录取每个文件，解压成文字。
function unzip(buffer) {
  const zlib = require("node:zlib");
  const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(end >= 0, "不是 zip");
  const count = buffer.readUInt16LE(end + 10);
  let at = buffer.readUInt32LE(end + 16);
  const out = new Map();
  for (let i = 0; i < count; i++) {
    const method = buffer.readUInt16LE(at + 10);
    const size = buffer.readUInt32LE(at + 20);
    const nameLength = buffer.readUInt16LE(at + 28);
    const extraLength = buffer.readUInt16LE(at + 30);
    const commentLength = buffer.readUInt16LE(at + 32);
    const local = buffer.readUInt32LE(at + 42);
    const name = buffer.subarray(at + 46, at + 46 + nameLength).toString("utf8");
    const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    const data = buffer.subarray(start, start + size);
    out.set(name, (method === 8 ? zlib.inflateRawSync(data) : data).toString("utf8"));
    at += 46 + nameLength + extraLength + commentLength;
  }
  return out;
}

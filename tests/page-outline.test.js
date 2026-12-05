// #224 页面大纲：用 jsdom 跑真实 DOM。重点是外发前的脱敏：输入值、密码、简历内容、联系方式、
// 凭据永远不进大纲；Shadow DOM、同源框架、长页面和编号只放内存这些边界也在这里验证。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const fieldScan = require("../extension/field-scan.js");
const outline = require("../extension/page-outline.js");

// jsdom 不排版：只把 hidden 和行内 display:none 当成看不见。
const isVisible = (el) => !el.closest("[hidden], [style*='display: none'], [style*='display:none']");

function load(html, url = "https://jobs.example.test/apply") {
  return new JSDOM(`<!doctype html><html><body>${html}</body></html>`, { url }).window.document;
}

function build(doc, options = {}) {
  return outline.build(doc, { isVisible, fieldScan, ...options });
}

const text = (result) => result.parts.map((part) => part.text).join("\n");

test("values typed into inputs, textareas and selects never reach the outline", () => {
  const doc = load(`
    <form>
      <label for="name">姓名</label><input id="name" value="王小明">
      <label for="school">毕业院校</label><input id="school">
      <label for="intro">自我评价</label><textarea id="intro">我热爱编程，曾获一等奖</textarea>
      <label for="degree">学历</label><select id="degree"><option>请选择</option><option selected>硕士研究生</option></select>
    </form>`);
  doc.getElementById("school").value = "清华大学";
  const result = build(doc);
  const all = text(result);
  for (const secret of ["王小明", "清华大学", "热爱编程", "一等奖", "硕士研究生"]) assert.ok(!all.includes(secret), secret);
  assert.match(all, /← 姓名/);
  assert.match(all, /← 毕业院校/);
  assert.match(all, /textarea ← 自我评价/);
  assert.match(all, /select ← 学历/);
});

test("password, captcha and one-time-code fields are skipped entirely, label included", () => {
  const doc = load(`
    <label for="u">用户名</label><input id="u">
    <label for="p">登录密码</label><input id="p" type="password" value="hunter2">
    <label for="c">图形验证码</label><input id="c">
    <label for="o">短信</label><input id="o" autocomplete="one-time-code">`);
  const result = build(doc);
  const all = text(result);
  assert.ok(!/密码|验证码|hunter2|短信/.test(all), all);
  assert.equal(result.stats.skippedSecret, 3);
  assert.equal(result.stats.controls, 1);
});

test("contact details, ID numbers, links and credentials in page text are replaced before sending", () => {
  const doc = load(`
    <h2>联系人：13812345678</h2>
    <label for="a">邮箱 hr@example.com 收简历</label><input id="a">
    <label for="b">身份证 11010519491231002X</label><input id="b">
    <label for="c">详见 https://example.com/x</label><input id="c">
    <label for="d">token: abcdef</label><input id="d">
    <label for="e">sk-abcdefghijklmnopqrstuvwxyz123456</label><input id="e">
    <dt>学号 2019 1234 56</dt>`);
  const all = text(build(doc));
  for (const leak of ["13812345678", "hr@example.com", "11010519491231002X", "https://", "abcdef", "sk-abc", "1234"]) {
    assert.ok(!all.includes(leak), `${leak} leaked:\n${all}`);
  }
  assert.ok(all.includes(outline.REDACTED));
});

test("a view-mode page that shows the saved resume as plain text redacts every overlap with resume values", () => {
  const doc = load(`
    <h2>王小明的简历</h2>
    <dl><dt>姓名</dt><dd>王小明</dd><dt>毕业院校</dt><dd>清华大学</dd></dl>
    <label>清华大学</label>
    <table><tr><th>北京市海淀区中关村大街1号</th></tr></table>
    <button type="button">编辑</button>`);
  const result = build(doc, { resumeValues: ["王小明", "清华大学", "北京市海淀区中关村大街1号"] });
  const all = text(result);
  assert.ok(!all.includes("王小明"), all);
  assert.ok(!all.includes("清华大学"), all);
  assert.ok(!all.includes("中关村"), all);
  assert.match(all, /文字 "姓名"/);
  assert.match(all, /button "编辑"/);
});

test("every text segment is at most 40 characters", () => {
  const long = "请详细描述你在校期间参与过的科研项目以及你在其中承担的具体职责和取得的成果，并说明对你的影响";
  const doc = load(`<label for="x">${long}</label><textarea id="x"></textarea><h3>${long}${long}</h3>`);
  const all = text(build(doc));
  const quoted = [...all.matchAll(/← (.+)$/gm)].map((m) => m[1]);
  assert.ok(quoted.length >= 1);
  for (const value of quoted) assert.ok(Array.from(value).length <= 40, value);
});

test("refs live only in memory: the page DOM is byte-for-byte unchanged", () => {
  const doc = load(`<label for="n">姓名</label><input id="n"><button type="button">编辑</button>`);
  const before = doc.documentElement.outerHTML;
  const result = build(doc);
  assert.equal(doc.documentElement.outerHTML, before);
  assert.ok(result.nodes.get("e1").element === doc.getElementById("n"));
  assert.equal(result.nodes.get("e2").type, "button");
  assert.ok(!doc.querySelector("[data-ref], [data-resume-pro-ref]"));
});

test("open Shadow DOM is walked in place; a closed one is not", () => {
  const doc = load(`<label for="top">手机号码</label><input id="top"><div id="host"></div><div id="closed"></div>`);
  const shadow = doc.getElementById("host").attachShadow({ mode: "open" });
  shadow.innerHTML = `<label for="inner">紧急联系人</label><input id="inner">`;
  const closed = doc.getElementById("closed").attachShadow({ mode: "closed" });
  closed.innerHTML = `<label for="hidden">私密字段</label><input id="hidden">`;
  const result = build(doc);
  const all = text(result);
  assert.match(all, /← 紧急联系人/);
  assert.ok(!all.includes("私密字段"));
  assert.equal(result.stats.shadowRoots, 1);
  const inner = [...result.nodes.values()].find((node) => node.element === shadow.getElementById("inner"));
  assert.ok(inner, "the shadow input is a ref target");
});

test("same-origin iframes are walked; cross-origin ones are counted, never read", () => {
  const doc = load(`<label for="a">姓名</label><input id="a"><iframe id="same"></iframe><iframe id="other"></iframe>`);
  const same = doc.getElementById("same").contentDocument;
  same.body.innerHTML = `<label for="b">现居城市</label><input id="b">`;
  Object.defineProperty(doc.getElementById("other"), "contentDocument", { get() { throw new Error("SecurityError"); } });
  const result = build(doc);
  const all = text(result);
  assert.match(all, /\[区块\] 同源框架 1/);
  assert.match(all, /← 现居城市/);
  assert.equal(result.stats.frames, 1);
  assert.equal(result.stats.crossOriginFrames, 1);
});

test("submit buttons and links that leave the page are marked so a spec can never use them", () => {
  const doc = load(`<form>
    <input id="n" aria-label="姓名">
    <button>保存</button>
    <button type="button">添加</button>
    <a href="/other">去完善</a>
    <a href="#more">展开</a>
  </form>`);
  const all = text(build(doc));
  assert.match(all, /button\[submit\] "保存"/);
  assert.match(all, /button "添加"/);
  assert.match(all, /link "去完善" 跨页/);
  assert.match(all, /link "展开"(?! 跨页)/);
});

test("one logical control is one line: an antd select's inner input is not listed again", () => {
  const html = fs.readFileSync(path.join(__dirname, "fixtures", "field-scan", "beisen-application.html"), "utf8");
  const doc = new JSDOM(html, { url: "https://jobs.example.test/apply" }).window.document;
  const scanned = fieldScan.scanPage(doc, { isVisible }).controls.length;
  const result = build(doc);
  const comboLines = text(result).split("\n").filter((line) => /← 面试站点$/.test(line));
  assert.equal(comboLines.length, 1);
  assert.ok(result.stats.controls >= scanned, "everything the scan found is in the outline");
});

test("repeated entry blocks collapse first when the page is over budget", () => {
  // 包在 label 里而不是 for=id：jsdom 对每个不同的 id 都要现编译一次选择器，几千个会把测试拖到分钟级。
  const block = (n) => `<section><h3>教育经历 ${n}</h3>${Array.from({ length: 30 }, (_, i) =>
    `<div><label>学校名称${i}<input placeholder="请输入学校名称"></label></div>`).join("")}</section>`;
  const doc = load(Array.from({ length: 20 }, (_, n) => block(n)).join(""));
  const result = build(doc, { maxChars: 4000 });
  assert.equal(result.parts.length, 1);
  assert.match(result.parts[0].text, /…同结构 19 组/);
  assert.ok(result.parts[0].text.length <= 4000);
  assert.ok(result.stats.collapsed > 0);
});

test("long pages split by block into at most three parts, each under the limit, with a clear truncation flag", () => {
  const block = (n) => `<section><h3>分组 ${n}</h3>${Array.from({ length: 30 }, (_, i) =>
    `<div><label>问题${n}之${i}<input placeholder="请输入"></label></div>`).join("")}</section>`;
  const doc = load(Array.from({ length: 30 }, (_, n) => block(n)).join(""));
  const result = build(doc, { maxChars: 4000 });
  assert.equal(result.parts.length, 3);
  for (const part of result.parts) assert.ok(part.text.length <= 4000, `part is ${part.text.length}`);
  assert.equal(result.stats.truncated, true);
  assert.ok(result.stats.droppedParts > 0);
  // Every ref in a part is a real candidate, and no ref is in two parts.
  const seen = new Set();
  for (const part of result.parts) for (const ref of part.refs) {
    assert.ok(result.nodes.has(ref));
    assert.ok(!seen.has(ref));
    seen.add(ref);
  }
});

test("the default budget is 40,000 characters per analysis and three analyses", () => {
  assert.equal(outline.MAX_CHARS, 40000);
  assert.equal(outline.MAX_PARTS, 3);
  assert.equal(outline.MAX_SEGMENT, 40);
});

test("a page that fits is one part and keeps every candidate", () => {
  const doc = load(`<h2>基本信息</h2><label for="a">姓名</label><input id="a"><label for="b">性别</label>
    <span role="radiogroup" aria-label="性别"><label><input type="radio" name="g">男</label><label><input type="radio" name="g">女</label></span>`);
  const result = build(doc);
  assert.equal(result.parts.length, 1);
  assert.equal(result.stats.truncated, false);
  assert.deepEqual(result.parts[0].refs, [...result.nodes.keys()]);
  assert.match(result.parts[0].text, /radio-group 选项="男\/女" ← 性别/);
});

test("the redactor used for spec labels follows the same rules", () => {
  const redact = outline.createRedactor(["王小明"]);
  assert.equal(redact("王小明"), outline.REDACTED);
  assert.equal(redact("联系电话 138 1234 5678"), outline.REDACTED);
  assert.equal(redact("最高学历"), "最高学历");
  assert.equal(Array.from(redact("一".repeat(80), 30)).length, 30);
});

test("a component dropdown with a plain input (Beisen phoenix-select) is listed as a dropdown with its library", () => {
  // 结构取自 2026-10-11 kingfa.zhiye.com 真机：输入框是普通 input，没有 role/aria，组件 class 是 phoenix-select。
  // #269 起字段扫描按类名就把它认成下拉，大纲直接写 combobox，组件根就是扫描找到的 phoenix-select。
  const doc = load(`<div class="item"><label>出生日期</label><div class="phoenix-select phoenix-select--editable">
      <ul class="phoenix-select__content"><li class="phoenix-select__inputWrapper"><input class="phoenix-select__input" placeholder=""></li></ul></div></div>
    <div class="item"><label>姓名</label><input class="phoenix-input__input" placeholder="请输入"></div>`);
  const result = build(doc);
  const all = text(result);
  assert.match(all, /combobox lib=beisen ← 出生日期/);
  assert.match(all, /input\[text\] lib=beisen ph="请输入" ← 姓名/);
  const node = [...result.nodes.values()].find((item) => item.control?.label === "出生日期");
  assert.equal(node.domKind, "custom-select");
  assert.ok(node.root.classList.contains("phoenix-select"), "the component root is kept for the operator");
});

test("autocomplete=new-password on an ordinary text box is the anti-autofill trick, not a password", () => {
  // #224 Moka 真机：姓名、邮箱、公司名称都带 autocomplete="new_password"，原来被当成密码框整体跳过。
  const doc = load(`
    <label for="n">姓名</label><input id="n" autocomplete="new_password">
    <label for="m">邮箱</label><input id="m" autocomplete="new-password">
    <label for="p">设置密码</label><input id="p" type="text" autocomplete="new-password">
    <label for="c">登录</label><input id="c" autocomplete="current-password">`);
  const result = build(doc);
  const all = text(result);
  assert.match(all, /← 姓名/);
  assert.match(all, /← 邮箱/);
  assert.ok(!/设置密码|登录/.test(all), all);
  assert.equal(result.stats.skippedSecret, 2);
});

test("what the user wrote in a rich-text editor never reaches the outline, headings, tables and buttons included", () => {
  // CodeRabbit（PR #271）：编辑框里的 h3、dt、th 曾被当成题目或区块标题收进大纲。
  const doc = load(`<label for="x">姓名</label><input id="x">
    <div contenteditable="true" aria-label="自我评价">
      <h3>我的优势在团队协作</h3><dl><dt>负责公司内部 CRM 系统</dt></dl>
      <table><tr><th>获奖经历一览表</th></tr></table><label>自己写的小标题</label><button type="button">编辑</button>
    </div>
    <div role="textbox" aria-label="求职信"><h4>致招聘经理的一封信</h4></div>`);
  const all = text(build(doc));
  for (const leak of ["我的优势", "CRM", "获奖经历一览表", "自己写的小标题", "致招聘经理"]) assert.ok(!all.includes(leak), `${leak} leaked:\n${all}`);
  assert.doesNotMatch(all, /button "编辑"/, "a button inside the editor is the user's content too");
  assert.match(all, /contenteditable ← 自我评价/, "the editor itself is still listed, by its own label only");
  assert.match(all, /← 姓名/);
});

test("javascript: links count as staying on the page only when they do nothing; anything else may navigate", () => {
  // PR #271 审查：javascript:location.href=… 点了会跳走，原来被当成本页链接。
  const doc = load(`<a href="javascript:void(0)">编辑1</a><a href="javascript:;">编辑2</a><a href="javascript:">编辑3</a>
    <a href="javascript:void 0">编辑4</a><a href="#edu">编辑5</a>
    <a href="javascript:location.href='/next'">编辑6</a><a href="javascript:editInfo()">编辑7</a><a href="/apply/step2">编辑8</a>
    <a href="https://other.example/edit">编辑9</a>`);
  const all = text(build(doc));
  for (const n of [1, 2, 3, 4, 5]) assert.match(all, new RegExp(`link "编辑${n}"$`, "m"), `编辑${n} stays on the page`);
  for (const n of [6, 7, 8]) assert.match(all, new RegExp(`link "编辑${n}" 跨页$`, "m"), `编辑${n} may leave the page`);
  assert.match(all, /link "编辑9" 跨站$/m, "a link to another site is marked as such");
});

test("an editor whose content lives in its own open Shadow DOM or a same-origin frame still sends nothing it contains", () => {
  // CodeRabbit（PR #271 第二轮）：进入编辑框宿主的 Shadow DOM 后，沿 parentElement 找不到外面的编辑框。
  const doc = load(`<label for="x">姓名</label><input id="x">
    <div id="host" contenteditable="true" aria-label="自我评价"></div>
    <div contenteditable="true" aria-label="求职信"><iframe id="frame"></iframe></div>`);
  doc.getElementById("host").attachShadow({ mode: "open" }).innerHTML = `<h3>我的优势在团队协作</h3><table><tr><th>获奖经历一览表</th></tr></table><button type="button">编辑</button>`;
  doc.getElementById("frame").contentDocument.body.innerHTML = `<h4>致招聘经理的一封信</h4><dl><dt>写给贵公司</dt></dl>`;
  const all = text(build(doc));
  for (const leak of ["我的优势", "获奖经历一览表", "致招聘经理", "写给贵公司"]) assert.ok(!all.includes(leak), `${leak} leaked:\n${all}`);
  assert.doesNotMatch(all, /button "编辑"/);
  assert.match(all, /contenteditable ← 自我评价/);
  assert.match(all, /← 姓名/);
});

// ---- #649 脱敏只对题目标签放行常见两字词；Cookie 只藏凭据写法 -------------------------------------------

test("#649 a two-character resume value that is a common question word passes only in a confirmed question label", () => {
  const redact = outline.createRedactor(["本科", "英语", "健康", "同意", "李娜"], { labelWords: true });
  // 不开 labelWords（默认，错误报告这些地方）：传了 LABEL 也照原来的规则遮。
  const strict = outline.createRedactor(["本科", "英语", "健康", "同意", "李娜"]);
  for (const label of ["本科毕业时间", "英语等级", "健康状况", "是否同意背景调查", "英语"]) {
    assert.equal(redact(label, 40, outline.LABEL), label, label);
    assert.equal(redact(label), outline.REDACTED, `${label} outside a label stays hidden`);
    assert.equal(strict(label, 40, outline.LABEL), outline.REDACTED, `${label}: the default redactor ignores LABEL`);
  }
  assert.equal(redact("李娜的紧急联系人", 40, outline.LABEL), outline.REDACTED, "a two-character name is still hidden in a label");
  assert.equal(redact("欢迎你，李娜", 40, outline.LABEL), outline.REDACTED);
  // 题目就是放行的词本身时，资料里更长的值（英语六级）不让它被遮；不是题目时照遮。
  const longer = outline.createRedactor(["英语六级"], { labelWords: true });
  assert.equal(longer("英语", 40, outline.LABEL), "英语");
  assert.equal(longer("英语"), outline.REDACTED);
  assert.equal(longer("英语六级成绩", 40, outline.LABEL), outline.REDACTED, "a longer value is never let through");
  for (const word of ["本科", "英语", "健康", "同意", "日语"]) assert.ok(outline.LABEL_WORDS.has(word), word);
  for (const name of ["李娜", "王芳", "张伟"]) assert.ok(!outline.LABEL_WORDS.has(name), name);
});

test("#649 in the outline only a control's own label from a reliable source is a question label; options, headings, hints and loose text stay hidden", () => {
  const doc = load(`<h3>本科阶段</h3>
    <label for="a">本科毕业时间</label><input id="a" placeholder="本科">
    <div class="form-item"><div class="form-item-label">英语等级</div><div><input id="b"></div></div>
    <div role="radiogroup" aria-label="是否同意背景调查"><label><input type="radio" name="r"> 同意</label><label><input type="radio" name="r"> 不同意</label></div>
    <table><tr><th>日语</th></tr><tr><td><input id="t"></td></tr></table>
    <div class="row"><span>英语成绩</span><input id="loose"></div>
    <label for="n">紧急联系人李娜</label><input id="n">
    <dl><dt>健康</dt></dl>
    <div class="q"><span>最高学历</span><label><input type="checkbox" name="d"> 本科</label><label><input type="checkbox" name="d"> 硕士</label></div>`);
  const values = ["本科", "硕士", "英语", "日语", "同意", "健康", "李娜"];
  const all = text(build(doc, { resumeValues: values, modelOutline: true }));
  // #653 评审 B4：每个选项各包一个 label 的勾选框，label 就是选项文字，照原来的规则遮。
  assert.ok(!/checkbox ← (本科|硕士)/.test(all), all);
  assert.match(all, /checkbox ← 〔内容〕\n\s+e\d+ checkbox ← 〔内容〕/);
  assert.match(all, /input\[text\] ph="〔内容〕" ← 本科毕业时间/, "the label passes, the placeholder does not");
  assert.match(all, /← 英语等级/);
  assert.match(all, /radio-group 选项="〔内容〕\/〔内容〕" ← 是否同意背景调查/, "options are not labels");
  assert.match(all, /← 日语$/m, "a table header is a reliable label");
  assert.match(all, /← 〔内容〕\n.*← 〔内容〕/, "text beside an input (a guess) and a name stay hidden");
  assert.ok(!/本科阶段|紧急联系人李娜|英语成绩|文字 "健康"/.test(all), all);
  // 不是发给模型的大纲（默认，配方在本机找字段用）：题目也照原来的规则遮。
  const local = text(build(doc, { resumeValues: values }));
  assert.ok(!/本科毕业时间|英语等级|← 日语$/m.test(local), local);
});

test("#649 the error report's page excerpt keeps the stricter rule", () => {
  const doc = load(`<label for="a">本科毕业时间</label><input id="a">`);
  const excerpt = outline.excerpt(doc, [doc.getElementById("a")], { isVisible, fieldScan, resumeValues: ["本科"] });
  assert.match(excerpt, /^> {1}e1 input\[text\] ← 〔内容〕$/m);
});

test("#649 in the model's outline Cookie wording passes, but any Cookie text that carries a value is hidden", () => {
  const model = { cookieWording: true };
  for (const shown of ["Cookie 设置", "分析类 Cookie", "接受所有 Cookies", "Cookie 偏好", "本站使用 Cookie 改善体验", "Cookie Settings", "Accept all cookies"]) {
    assert.equal(outline.sensitiveShape(shown, model), false, shown);
  }
  // #653 评审 B1：空格分隔、带引号的键、值没有分隔符但像会话编号的，都要藏。凭据全是假的。
  for (const hidden of ["Cookie: sessionid=FAKE", "cookie=FAKEsession", "Set-Cookie 头", "set-cookie", "cookie：abc", "Authorization: Bearer FAKE",
    "Cookie sessionid=FAKE", "Cookie 值：FAKE", "Cookie 值 FAKE; path=/", '{"cookie":"FAKEvalue"}', "'cookie': 'FAKE'", "cookie “FAKE”",
    "Cookie FAKEs3ss10n", "Cookie FAKEsessionvaluelong", "Cookies JSESSIONID FAKE1234",
    // #653 评审 C4：值以 cookie 开头、总长 16 个字符以上，不能因为去掉 cookie 子串就够不上长串。
    "Cookie cookieabcdefghijklmno", "cookies COOKIEFAKEsessionabc", "Cookie fakecookiesvaluelong",
    // #653 评审 A5：全角的等号和引号也算分隔符。
    "Cookie＝sessionid", "cookie ＂FAKE＂", "Cookie ＇FAKE＇"]) {
    assert.equal(outline.sensitiveShape(hidden, model), true, hidden);
  }
});

test("#649 the error report and site recipes keep the old Cookie rule: the word alone hides the text", () => {
  for (const word of ["Cookie 设置", "分析类 Cookie", "Cookie 偏好"]) {
    assert.equal(outline.sensitiveShape(word), true, word);
    assert.equal(outline.createRedactor([])(word), outline.REDACTED, word);
  }
  for (const hidden of ["Cookie sessionid=FAKE", '{"cookie":"FAKEvalue"}', "Cookies: FAKE"]) assert.equal(outline.sensitiveShape(hidden), true, hidden);
  const doc = load(`<label for="c">Cookie 偏好</label><input id="c">`);
  assert.match(outline.excerpt(doc, [doc.getElementById("c")], { isVisible, fieldScan }), /← 〔内容〕$/m);
});

test("#649 the outline sent to the model shows Cookie wording and hides Cookie values", () => {
  const doc = load(`<label><input type="checkbox"> 分析类 Cookie</label><button type="button">Cookie 设置</button>
    <label for="k">Cookie: sessionid=FAKEabc</label><input id="k">
    <label for="s">Cookie sessionid=FAKE</label><input id="s">
    <p>{"cookie":"FAKEquoted"}</p><label for="q">备注</label><input id="q">`);
  const all = text(build(doc, { modelOutline: true }));
  assert.match(all, /checkbox ← 分析类 Cookie/);
  assert.match(all, /button "Cookie 设置"/);
  assert.ok(!/sessionid|FAKE/.test(all), all);
  // 不传 modelOutline（默认）就是原来的规则：Cookie 一词就藏。
  const local = text(build(doc));
  assert.ok(!/Cookie/.test(local), local);
});

// ---- #649 大页面：先按区块拆最多 3 份，放不下才折叠；超长单个区块接着写进下一份；截断计数 ---------------------

const sameBlock = (title, n, lines = 10) => `<section><h3>${title}</h3>${Array.from({ length: lines }, (_, i) =>
  `<div><label>问题${i}<input placeholder="请输入"></label></div>`).join("")}</section>`;

test("#649 repeated entry blocks that fit in three parts are split, not folded", () => {
  const doc = load(Array.from({ length: 16 }, (_, n) => sameBlock(`教育经历 ${n + 1}`, n)).join(""));
  const result = build(doc, { maxChars: 4000 });
  assert.ok(result.parts.length > 1 && result.parts.length <= 3, `${result.parts.length} parts`);
  assert.equal(result.stats.collapsed, 0);
  assert.equal(result.stats.truncated, false);
  assert.doesNotMatch(text(result), /…同结构/);
  assert.deepEqual(result.parts.flatMap((part) => part.refs), [...result.nodes.keys()], "every control is in a part");
  for (const part of result.parts) assert.ok(part.text.length <= 4000);
});

test("#649 one block longer than a part goes on in the next part under the same title, nothing cut", () => {
  const doc = load(`<section><h3>职业性格测评</h3>${Array.from({ length: 150 }, (_, i) =>
    `<div><label>测评第${i}题的题目文字<input placeholder="请输入"></label></div>`).join("")}</section>`);
  const result = build(doc, { maxChars: 4000 });
  assert.ok(result.parts.length >= 2 && result.parts.length <= 3, `${result.parts.length} parts`);
  assert.match(result.parts[0].text, /^\[区块\] 职业性格测评\n/);
  assert.match(result.parts[1].text, /^\[区块\] 职业性格测评（续）\n/);
  assert.equal(result.stats.splitBlocks, 1);
  assert.equal(result.stats.truncated, false);
  assert.deepEqual(result.parts.flatMap((part) => part.refs), [...result.nodes.keys()]);
  for (const part of result.parts) assert.ok(part.text.length <= 4000, `part is ${part.text.length}`);
});

test("#649 a long block first fills what is left of the current part", () => {
  const block = (title, n) => `<section><h3>${title}</h3>${Array.from({ length: n }, (_, i) =>
    `<div><label>${title}第${i}题<input placeholder="请输入"></label></div>`).join("")}</section>`;
  const doc = load(block("基本信息", 5) + block("测评", 120));
  const result = build(doc, { maxChars: 3000 });
  assert.match(result.parts[0].text, /^\[区块\] 基本信息\n[\s\S]*\n\[区块\] 测评\n/, "the long block starts in the first part");
  assert.match(result.parts[1].text, /^\[区块\] 测评（续）\n/);
  assert.ok(result.parts[0].text.length > 2800 && result.parts[0].text.length <= 3000, `${result.parts[0].text.length}`);
  assert.equal(result.stats.truncated, false);
});

test("#649 past three parts the page is folded first, and the controls of the parts left out are counted", () => {
  const block = (n) => `<section><h3>分组 ${n}</h3>${Array.from({ length: 30 }, (_, i) =>
    `<div><label>问题${n}之${i}<input placeholder="请输入"></label></div>`).join("")}</section>`;
  const doc = load(Array.from({ length: 30 }, (_, n) => block(n)).join(""));
  const result = build(doc, { maxChars: 4000 });
  const kept = new Set(result.parts.flatMap((part) => part.refs));
  const lost = [...result.nodes].filter(([ref, node]) => node.type === "control" && !kept.has(ref)).length;
  assert.ok(lost > 0);
  assert.equal(result.stats.truncatedControls, lost);
});

// ---- #649 动作之后的第二轮：没变的整份沿用 ----------------------------------------------------------------

function threeSections() {
  return load(["基本信息", "教育经历", "实习经历"].map((title, s) => `<section id="s${s}"><h3>${title}</h3>${Array.from({ length: 30 }, (_, i) =>
    `<div><label>${title}问题${i}<input placeholder="请输入"></label></div>`).join("")}</section>`).join(""));
}

test("#649 after a click in one part, round two marks the untouched parts as the same, with a ref map to this round's refs", () => {
  const doc = threeSections();
  const first = build(doc, { maxChars: 2000 });
  assert.equal(first.parts.length, 3);
  // 点了第一份里的「编辑」：多出两道题，这一份的编号全部后移。
  doc.getElementById("s0").insertAdjacentHTML("beforeend", `<div><label>新出现的题目A<input></label></div><div><label>新出现的题目B<input></label></div>`);
  const second = build(doc, { maxChars: 2000, previous: first });
  assert.equal(second.parts.length, 3);
  assert.equal(second.parts[0].same, undefined, "the changed part is analysed again");
  assert.deepEqual(second.parts.slice(1).map((part) => part.same), [1, 2]);
  assert.equal(second.stats.reusedParts, 2);
  for (const part of second.parts.slice(1)) {
    for (const [oldRef, newRef] of part.refMap) {
      assert.equal(second.nodes.get(newRef).element, first.nodes.get(oldRef).element, `${oldRef} → ${newRef}`);
      assert.ok(part.refs.includes(newRef));
    }
    assert.equal(part.refMap.size, part.refs.length);
  }
  assert.notEqual(second.parts[1].refs[0], first.parts[1].refs[0], "the refs did move");
});

test("#649 round two does not reuse anything when round one was folded, or when the page grew past three parts", () => {
  const entries = load(Array.from({ length: 16 }, (_, n) => sameBlock(`教育经历 ${n + 1}`, n)).join(""));
  const folded = build(entries, { maxChars: 1000 });
  assert.ok(folded.stats.collapsed > 0);
  assert.ok(build(entries, { maxChars: 1000, previous: folded }).parts.every((part) => part.same === undefined));
  const doc = threeSections();
  const first = build(doc, { maxChars: 2000 });
  doc.getElementById("s2").insertAdjacentHTML("beforeend", Array.from({ length: 40 }, (_, i) => `<div><label>新增条目问题${i}<input></label></div>`).join(""));
  const grown = build(doc, { maxChars: 2000, previous: first });
  assert.ok(grown.parts.every((part) => part.same === undefined), "a regular build with every part sent");
  assert.equal(grown.stats.reusedParts, 0);
});

test("#649 every common question word that passes is listed in the privacy policy, and the policy lists no others", () => {
  const policy = fs.readFileSync(path.join(__dirname, "..", "docs", "privacy-policy.md"), "utf8");
  const listed = policy.match(/也照常发送，好让模型看懂「本科毕业时间」「英语等级」这类题目：([^。]+)。/)?.[1];
  assert.ok(listed, "the deep-analysis paragraph names the words");
  assert.deepEqual(listed.split("、").sort(), [...outline.LABEL_WORDS].sort());
});

test("#649 when whole blocks need more than three parts, each part is filled up before anything is folded", () => {
  // 四个约七成一份大的重复条目：整块装要四份，填满每一份三份就够，不该折叠。
  const doc = load(Array.from({ length: 4 }, (_, n) => sameBlock(`教育经历 ${n + 1}`, n, 20)).join(""));
  const result = build(doc, { maxChars: 1000 });
  assert.equal(result.parts.length, 3);
  assert.equal(result.stats.collapsed, 0);
  assert.equal(result.stats.truncated, false);
  assert.ok(result.stats.splitBlocks >= 1);
  assert.match(text(result), /\[区块\] 教育经历 \d（续）/);
  assert.deepEqual(result.parts.flatMap((part) => part.refs), [...result.nodes.keys()]);
  for (const part of result.parts) assert.ok(part.text.length <= 1000, `part is ${part.text.length}`);
});

test("#649 a continued title stays within 40 characters", () => {
  const long = "职业性格测评".repeat(10);
  const doc = load(`<section><h3>${long}</h3>${Array.from({ length: 150 }, (_, i) =>
    `<div><label>测评第${i}题的题目文字<input placeholder="请输入"></label></div>`).join("")}</section>`);
  const result = build(doc, { maxChars: 4000 });
  const titles = result.parts.flatMap((part) => part.text.split("\n").filter((line) => line.startsWith("[区块]")).map((line) => line.slice("[区块] ".length)));
  assert.ok(titles.some((title) => title.endsWith("（续）")), titles.join("|"));
  for (const title of titles) assert.ok(Array.from(title).length <= 40, `${title} is ${Array.from(title).length}`);
});

test("#649 a block that ran over two parts in round one is cut at the same place in round two, so both parts are reused", () => {
  // 一个长区块占第一、二份，第三份是另一个区块；点了第三份里的按钮，只有第三份变了。
  const doc = load(`<section id="big"><h3>职业性格测评</h3>${Array.from({ length: 135 }, (_, i) =>
    `<div><label>测评第${i}题的题目文字<input placeholder="请输入"></label></div>`).join("")}</section>
    <section id="tail"><h3>自我评价</h3>${Array.from({ length: 20 }, (_, i) => `<div><label>评价问题${i}<input></label></div>`).join("")}</section>`);
  const first = build(doc, { maxChars: 3000 });
  assert.equal(first.parts.length, 3);
  assert.match(first.parts[1].text, /^\[区块\] 职业性格测评（续）\n/);
  doc.getElementById("tail").insertAdjacentHTML("beforeend", `<div><label>新出现的题目<input></label></div>`);
  const second = build(doc, { maxChars: 3000, previous: first });
  assert.deepEqual(second.parts.map((part) => part.same), [0, 1, undefined]);
  assert.equal(second.stats.reusedParts, 2);
  for (const part of second.parts.slice(0, 2)) {
    for (const [oldRef, newRef] of part.refMap) assert.equal(second.nodes.get(newRef).element, first.nodes.get(oldRef).element);
  }
  // 长区块末尾多了一题（落在第二份）：第一份沿用，第二份重新分析；第三份这时也变了（多了上面那题），重新分析。
  doc.getElementById("big").insertAdjacentHTML("beforeend", `<div><label>新增测评题<input></label></div>`);
  const third = build(doc, { maxChars: 3000, previous: first });
  assert.deepEqual(third.parts.map((part) => part.same), [0, undefined, undefined]);
  // 只有长区块变了、第三份没动：第一、三份沿用。
  const fresh = load(doc.body.innerHTML.replace(/<div><label>新出现的题目<input><\/label><\/div>/, ""));
  const base = build(fresh, { maxChars: 3000 });
  fresh.getElementById("big").insertAdjacentHTML("beforeend", `<div><label>又一道测评题<input></label></div>`);
  assert.deepEqual(build(fresh, { maxChars: 3000, previous: base }).parts.map((part) => part.same), [0, undefined, 2]);
});

test("#649 a radio group's label is the group's question, never an option's own label", () => {
  // #653 评审 B4：单选框的选项各包一个 label 时，field-scan 不拿选项文字当整组的题目。
  for (const html of [`<label><input type="radio" name="x"> 本科</label><label><input type="radio" name="x"> 硕士</label>`,
    `<input type="radio" name="v" id="v1"><label for="v1">本科</label><input type="radio" name="v" id="v2"><label for="v2">硕士</label>`]) {
    const result = build(load(html), { resumeValues: ["本科", "硕士"], modelOutline: true });
    const [node] = [...result.nodes.values()];
    assert.equal(node.domKind, "radio");
    assert.equal(node.control.label, "");
    assert.match(text(result), /radio-group 选项="〔内容〕\/〔内容〕"$/m);
  }
});

test("#649 hand-made checkboxes, switches and options keep their aria-label on the strict path", () => {
  // #653 评审（CodeRabbit）：role=checkbox 这类自制选项 field-scan 记成「暂不支持」、label 来源 explicit，也要严格。
  const values = ["本科", "硕士", "英语"];
  for (const html of [`<div role="checkbox" aria-label="本科" tabindex="0"></div>`,
    `<div><div role="checkbox" aria-label="本科" tabindex="0"></div><div role="checkbox" aria-label="硕士" tabindex="0"></div></div>`,
    `<div role="switch" aria-label="本科" tabindex="0"></div>`]) {
    const all = text(build(load(html), { resumeValues: values, modelOutline: true }));
    assert.match(all, /暂不支持 ← 〔内容〕/, html);
    assert.doesNotMatch(all, /本科|硕士/, html);
  }
  // #653 评审 C10：菜单项（menuitem / menuitemradio / menuitemcheckbox）的 aria-label 也是选项文字。
  for (const role of ["menuitem", "menuitemradio", "menuitemcheckbox"]) {
    const all = text(build(load(`<input role="${role}" aria-label="本科">`), { resumeValues: values, modelOutline: true }));
    assert.match(all, /input\[text\] ← 〔内容〕$/m, role);
    assert.doesNotMatch(all, /本科/, role);
  }
  // 题目照常：自制单选组的整组题目、列表框的题目、可编辑区域的题目。
  const all = text(build(load(`<div class="phoenix-radio-group" role="radiogroup" aria-label="是否同意背景调查"><div role="radio">同意</div><div role="radio">不同意</div></div>
    <div role="listbox" aria-label="英语"><div role="option">四级</div></div>
    <div role="textbox" aria-label="英语" contenteditable="true"></div>`), { resumeValues: [...values, "同意"], modelOutline: true }));
  assert.match(all, /radio-group .*← 是否同意背景调查$/m);
  assert.match(all, /role=listbox 暂不支持 ← 英语$/m);
  assert.match(all, /contenteditable ← 英语$/m);
});

test("#649 a radio group with no group question never falls back to an option's own aria-label or data-label", () => {
  // #653 评审 C3：选项各自带 aria-label（或 data-label）、没有 radiogroup / legend / 表单项标题时，按严格规则遮。
  const values = ["本科", "硕士", "同意"];
  for (const html of [`<div><input type="radio" name="a" aria-label="本科"><input type="radio" name="a" aria-label="硕士"></div>`,
    `<div><label><input type="radio" name="b" aria-label="本科"> 本科</label><label><input type="radio" name="b" aria-label="硕士"> 硕士</label></div>`,
    `<div><input type="radio" name="c" data-label="本科"><input type="radio" name="c" data-label="硕士"></div>`]) {
    const all = text(build(load(html), { resumeValues: values, modelOutline: true }));
    assert.match(all, /radio-group.* ← 〔内容〕$/m, html);
    assert.doesNotMatch(all, /本科|硕士/, html);
  }
  // 整组的题目照常发送，选项自己带 aria-label 也一样。
  for (const [html, question] of [
    [`<div role="radiogroup" aria-label="是否同意背景调查"><input type="radio" name="d" aria-label="同意"><input type="radio" name="d" aria-label="不同意"></div>`, "是否同意背景调查"],
    [`<fieldset><legend>本科学历</legend><input type="radio" name="e" aria-label="是"><input type="radio" name="e" aria-label="否"></fieldset>`, "本科学历"],
    [`<span id="q">英语</span><div role="radiogroup" aria-labelledby="q"><input type="radio" name="f" aria-label="本科"><input type="radio" name="f" aria-label="硕士"></div>`, "英语"]]) {
    const all = text(build(load(html), { resumeValues: [...values, "英语"], modelOutline: true }));
    assert.match(all, new RegExp(`radio-group 选项="[^"]*" ← ${question}$`, "m"), all);
  }
});

test("#653 C9 a radio group's question that is only an option written another way is still treated as an option", () => {
  const values = ["本科", "硕士", "同意"];
  for (const html of [
    // 选项的字拆在几个子元素里，中间有空白。
    `<div role="radiogroup" aria-label="本科"><label><input type="radio" name="a"><span>本</span> <span>科</span></label><label><input type="radio" name="a">硕士</label></div>`,
    // 选项后面跟一段说明文字。
    `<div role="radiogroup" aria-label="本科"><label><input type="radio" name="b"><span>本科</span><small>（全日制）</small></label><label><input type="radio" name="b">硕士</label></div>`,
    // field-scan 去掉了末尾的冒号。
    `<div><input type="radio" name="c" data-label="本科："><input type="radio" name="c" data-label="硕士："></div>`]) {
    const all = text(build(load(html), { resumeValues: values, modelOutline: true }));
    assert.match(all, /radio-group.* ← 〔内容〕$/m, html);
    assert.doesNotMatch(all, /本科|硕士/, html);
  }
  // 选项带说明文字时，整组的题目照常发送。
  const html = `<div role="radiogroup" aria-label="是否同意背景调查"><label><input type="radio" name="d"><span>同意</span><small>（需签字）</small></label><label><input type="radio" name="d">不同意</label></div>`;
  assert.match(text(build(load(html), { resumeValues: values, modelOutline: true })), /radio-group 选项="[^"]*" ← 是否同意背景调查$/m);
});

test("#649 D follow-up B7: a cut-short line counts as clipped only if its part is sent; in a dropped part it counts as truncated only", () => {
  const long = `<label for="b">${"很长的题目".repeat(8)}</label><input id="b" placeholder="${"请输入".repeat(14)}" required>`;
  const short = `<label for="a">姓名</label><input id="a"><label for="c">城市</label><input id="c">`;
  // 长的那行在后面：只留 1 份时它落在丢掉的份里，只算截断，不算截短。
  const dropped = build(load(`<section><h3>基本信息</h3>${short}${long}</section>`), { maxChars: 100, maxParts: 1 });
  assert.equal(dropped.stats.truncated, true);
  assert.equal(dropped.stats.clippedControls, 0);
  assert.equal(dropped.stats.truncatedControls, 3 - dropped.parts.flatMap((part) => part.refs).length);
  // 长的那行在前面：留下来的那一份就是它，算截短；后面丢掉的两行算截断，两个数不重叠。
  const kept = build(load(`<section><h3>基本信息</h3>${long}${short}</section>`), { maxChars: 100, maxParts: 1 });
  assert.equal(kept.parts.length, 1);
  assert.equal(kept.parts[0].refs.length, 1);
  assert.equal(kept.stats.clippedControls, 1);
  assert.equal(kept.stats.truncatedControls, 2);
});

test("#653 C5 a line longer than a whole part is cut to fit, sits in a part of its own and is counted as clipped, not truncated", () => {
  // 网页写的 type 不进大纲：只写常见写法，再长也不会撑破一份。
  const huge = build(load(`<label for="t">题目</label><input id="t" type="${"x".repeat(50000)}">`));
  assert.match(text(huge), /input\[text\] ← 题目/);
  assert.ok(huge.parts.every((part) => part.text.length <= outline.MAX_CHARS));
  // 兜底：上限很小时，一行比一份还长就截到放得下，单独一份。
  const doc = load(`<section><h3>基本信息</h3><label for="a">姓名</label><input id="a">
    <label for="b">${"很长的题目".repeat(8)}</label><input id="b" placeholder="${"请输入".repeat(14)}" required>
    <label for="c">城市</label><input id="c"></section>`);
  const limit = 100;
  const result = build(doc, { maxChars: limit, maxParts: 5 });
  for (const part of result.parts) assert.ok(part.text.length <= limit, `part is ${part.text.length}, limit ${limit}`);
  const ref = [...result.nodes].find(([, node]) => node.element === doc.getElementById("b"))[0];
  const own = result.parts.find((part) => part.refs.includes(ref));
  assert.deepEqual(own.refs, [ref], "the long line sits alone");
  assert.match(own.text, new RegExp(`^  ${ref} input\\[text\\] .*…$`, "m"));
  // #653 评审 B6：截短了还会发出去，单独计数；truncatedControls 只算丢掉的份。
  assert.equal(result.stats.clippedControls, 1);
  assert.equal(result.stats.truncatedControls, 0);
  assert.equal(result.stats.truncated, false);
  assert.equal(result.parts.flatMap((part) => part.refs).length, 3, "every control is still in the outline");
});

test("#653 C6 a part is reused only when its ref map covers every ref of this round's part and of round one's part", () => {
  const doc = threeSections();
  const first = build(doc, { maxChars: 2000 });
  assert.deepEqual(build(doc, { maxChars: 2000, previous: first }).parts.map((part) => part.same), [0, 1, 2]);
  // 第一轮那一份多一个对不上元素的编号：文字一样也不沿用。
  const extraOld = { ...first, parts: first.parts.map((part, i) => (i === 2 ? { ...part, refs: [...part.refs, "e999"] } : part)) };
  assert.deepEqual(build(doc, { maxChars: 2000, previous: extraOld }).parts.map((part) => part.same), [0, 1, undefined]);
  // 这一轮那一份有一个编号在第一轮里找不到（第一轮的文字写成了 e0）：文字一样也不沿用。
  const last = first.parts[1].refs[first.parts[1].refs.length - 1];
  const missing = { ...first, parts: first.parts.map((part, i) => (i === 1
    ? { text: part.text.replace(new RegExp(`^(\\s*)${last} `, "m"), "$1e0 "), refs: part.refs.slice(0, -1) } : part)) };
  assert.match(missing.parts[1].text, /^\s*e0 /m);
  assert.deepEqual(build(doc, { maxChars: 2000, previous: missing }).parts.map((part) => part.same), [0, undefined, 2]);
});

test("#649 a part is reused only if it still fits this round's size limit", () => {
  // #653 评审（CodeRabbit）：上一轮的份比这一轮的上限大时，不能原样沿用，要重新装份。
  const doc = threeSections();
  const first = build(doc, { maxChars: 2000 });
  const biggest = Math.max(...first.parts.map((part) => part.text.length));
  const limit = biggest - 1;
  const again = build(doc, { maxChars: limit, maxParts: 5, previous: first });
  for (const part of again.parts) assert.ok(part.text.length <= limit, `part is ${part.text.length}, limit ${limit}`);
  const oversized = first.parts.findIndex((part) => part.text.length === biggest);
  assert.ok(!again.parts.some((part) => part.same === oversized), "the part that no longer fits is packed again");
  assert.ok(again.parts.some((part) => part.same !== undefined), "the parts that still fit are reused");
  assert.deepEqual(again.parts.flatMap((part) => part.refs).length, [...again.nodes.keys()].length);
});

const test = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");
const { loadControlStack } = require("./helpers/load-extension.js");

async function loadDirect() {
  return import("../src/controls/core/dom-skeleton.js");
}

function makeDom(t, html) {
  const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, {
    runScripts: "outside-only",
    pretendToBeVisual: true
  });
  t.after(() => dom.window.close());
  return dom.window;
}

const utf8Bytes = (text) => Buffer.byteLength(String(text), "utf8");

test("Element UI 2 empty state, loading state, and custom list collapse with zero exact option counts", async (t) => {
  const { serializeDomSkeleton } = await loadDirect();
  const w = makeDom(
    t,
    `<div id="empty-pop" class="el-select-dropdown el-popper">
      <div class="el-scrollbar">
        <div class="el-select-dropdown__wrap el-scrollbar__wrap">
          <ul class="el-scrollbar__view el-select-dropdown__list"></ul>
        </div>
      </div>
      <p class="el-select-dropdown__empty">无匹配数据</p>
    </div>
    <div id="loading-zh" class="el-select-dropdown"><p class="el-select-dropdown__empty">加载中</p></div>
    <div id="loading-en" class="el-select-dropdown"><p class="el-select-dropdown__empty">Loading...</p></div>
    <div id="list-2" class="el-select-dropdown">
      <ul class="el-select-dropdown__list">
        <li class="custom-item"><span>计算机科学与技术</span></li>
        <li class="custom-item"><span>软件工程</span></li>
      </ul>
    </div>
    <div id="list-12" class="el-select-dropdown">
      <ul class="el-select-dropdown__list">
        ${Array.from({ length: 12 }, (_, i) => `<li class="custom-item"><span>虚构专业方向${i}</span></li>`).join("")}
      </ul>
    </div>
    <div id="list-34" class="el-select-dropdown">
      <ul class="el-select-dropdown__list">
        ${Array.from({ length: 34 }, (_, i) => `<li class="custom-item"><span>虚构城市选项${i}</span></li>`).join("")}
      </ul>
    </div>`
  );
  const doc = w.document;

  const emptySkel = serializeDomSkeleton(doc.getElementById("empty-pop"));
  assert.match(emptySkel, /^div\.el-select-dropdown\.el-popper$/m);
  assert.match(emptySkel, /^  p\.el-select-dropdown__empty \[state:empty\]$/m);
  assert.doesNotMatch(emptySkel, /无匹配数据/);

  const loadZh = serializeDomSkeleton(doc.getElementById("loading-zh"));
  assert.match(loadZh, /^  p\.el-select-dropdown__empty \[state:loading\]$/m);
  assert.doesNotMatch(loadZh, /加载中/);

  const loadEn = serializeDomSkeleton(doc.getElementById("loading-en"));
  assert.match(loadEn, /^  p\.el-select-dropdown__empty \[state:loading\]$/m);
  assert.doesNotMatch(loadEn, /Loading\.\.\./);

  const s2 = serializeDomSkeleton(doc.getElementById("list-2"));
  const s12 = serializeDomSkeleton(doc.getElementById("list-12"));
  const s34 = serializeDomSkeleton(doc.getElementById("list-34"));
  assert.equal(s2, s12, "2 and 12 identical options must serialize identically (zero count oracle)");
  assert.equal(s12, s34, "12 and 34 identical options must serialize identically (zero count oracle)");
  assert.match(s12, /^    li\.custom-item \(×many\)$/m);
  assert.match(s12, /^      span \[text\]$/m);
  assert.doesNotMatch(s12, /×\d+|12|34|计算机|软件|虚构/);
});

test("empty/loading phrases require anchored match; arbitrary sentences collapse to [text]", async (t) => {
  const { serializeDomSkeleton } = await loadDirect();
  const w = makeDom(
    t,
    `<div id="box">
      <p class="a">暂无数据</p>
      <p class="b">No Matching Data</p>
      <p class="c">正在加载…</p>
      <p class="d">这里没有无匹配数据的情况，请确认姓名</p>
      <p class="e">This is not loading right now for alice</p>
    </div>`
  );
  const out = serializeDomSkeleton(w.document.getElementById("box"));
  assert.match(out, /^  p\.a \[state:empty\]$/m);
  assert.match(out, /^  p\.b \[state:empty\]$/m);
  assert.match(out, /^  p\.c \[state:loading\]$/m);
  assert.match(out, /^  p\.d \[text\]$/m);
  assert.match(out, /^  p\.e \[text\]$/m);
  assert.doesNotMatch(out, /alice|姓名|情况/);
});

test("adversarial PII, secrets, forbidden attributes, password/hidden/captcha inputs, script/svg, and length oracles never leak", async (t) => {
  const { serializeDomSkeleton } = await loadDirect();
  const w = makeDom(
    t,
    `<div id="user-13800138000"
          class="el-select user_13800138000 css-a1b2c3d4e5f6 sk-abcdef123456 valid-box"
          data-user-id="99887766"
          title="机密提示"
          aria-label="张三的手机号"
          aria-valuetext="13800138000"
          aria-placeholder="请输入手机号"
          aria-description="内部说明"
          style="background:url(https://secret.example/bg.png)"
          onclick="steal()">
      <input type="text"
             id="name-field"
             name="real_name"
             value="张三"
             placeholder="请输入姓名"
             readonly
             aria-expanded="true"
             aria-haspopup="listbox"
             aria-autocomplete="list"
             aria-live="polite"
             aria-busy="invalid-value">
      <input type="password" value="SuperSecret!" class="pwd-input">
      <input type="PASSWORD" value="SuperSecret2!" class="pwd-upper">
      <input type="hidden" name="csrf" value="tok_abc123" class="csrf-hidden">
      <input type="text" name="captcha_code" placeholder="请输入验证码" class="captcha-input">
      <input type="text" autocomplete="one-time-code" class="otp-input">
      <div class="captcha-box"><img src="https://secret.example/cap.png"><span>验证码</span></div>
      <textarea class="bio-area">张三的个人简介 13800138000</textarea>
      <div class="rich-box" contenteditable="true"><p>alice@example.test 110101199901011234</p></div>
      <a class="link-item" href="https://secret.example/u/123" title="机密提示">张三</a>
      <img class="avatar-img" src="https://cdn.example/avatar.png" alt="张三头像">
      <span class="phone-leaf">13800138000</span>
      <span class="id-leaf">110101199901011234</span>
      <span class="email-leaf">alice@example.test</span>
      <script>window.secret="xyz"</script>
      <style>.secret-rule { content: "xyz"; }</style>
      <template><div class="tpl-secret">secret-tpl</div></template>
      <noscript><p>no-script-secret</p></noscript>
      <iframe src="https://secret.example/frame"></iframe>
      <canvas class="canvas-secret">canvas-text</canvas>
      <video src="https://secret.example/v.mp4"></video>
      <audio src="https://secret.example/a.mp3"></audio>
      <svg class="is-loading"><g><path d="M0 0"></path><text>svg-secret</text></g></svg>
    </div>`
  );
  const root = w.document.getElementById("user-13800138000");
  // Also set runtime input.value different from attribute defaultValue
  root.querySelector("#name-field").value = "张三-runtime-val";

  const out = serializeDomSkeleton(root);
  assert.ok(out.length > 0);
  // Safe structural pieces preserved
  assert.match(out, /^div\.el-select\.valid-box$/m);
  assert.match(
    out,
    /^  input\[type=text\]\[readonly\]\[aria-expanded=true\]\[aria-haspopup=listbox\]\[aria-autocomplete=list\]\[aria-live=polite\]$/m
  );
  assert.match(out, /^  textarea\.bio-area$/m);
  assert.match(out, /^  div\.rich-box$/m);
  assert.match(out, /^  a\.link-item \[text\]$/m);
  assert.match(out, /^  img\.avatar-img$/m);
  assert.match(out, /^  span\.phone-leaf \[text\]$/m);
  assert.match(out, /^  span\.id-leaf \[text\]$/m);
  assert.match(out, /^  span\.email-leaf \[text\]$/m);
  assert.match(out, /^  svg\.is-loading$/m);

  // Forbidden / sensitive items completely absent
  for (const forbidden of [
    "张三",
    "13800138000",
    "alice@example.test",
    "110101199901011234",
    "SuperSecret",
    "tok_abc123",
    "csrf",
    "99887766",
    "secret.example",
    "cdn.example",
    "avatar.png",
    "请输入姓名",
    "机密提示",
    "user-13800138000",
    "user_13800138000",
    "css-a1b2c3d4e5f6",
    "sk-abcdef123456",
    "pwd-input",
    "pwd-upper",
    "csrf-hidden",
    "captcha-input",
    "otp-input",
    "captcha-box",
    "svg-secret",
    "window.secret",
    "tpl-secret",
    "no-script-secret",
    "canvas-secret",
    "invalid-value",
    "real_name",
    "name-field",
    "runtime-val",
    "onclick",
    "data-user-id",
    "aria-label",
    "aria-valuetext",
    "aria-placeholder",
    "aria-description",
    "href",
    "src",
    "style",
    "<script",
    "script",
    "iframe",
    "video",
    "audio",
    "path",
    // Ensure no length oracle like len=11 or len=18
    "11",
    "18"
  ]) {
    assert.ok(!out.includes(forbidden), `skeleton must not contain "${forbidden}":\n${out}`);
  }
});

test("strict bounds (maxDepth, maxNodes, maxBytes, maxClasses) and clean truncation on massive trees", async (t) => {
  const { serializeDomSkeleton } = await loadDirect();
  let nested = '<span class="leaf-node">最终叶子</span>';
  for (let d = 10; d >= 1; d -= 1) {
    nested = `<div class="lvl-${d} c1 c2 c3 c4 c5 c6">${nested}</div>`;
  }
  const siblings = Array.from(
    { length: 80 },
    (_, i) => `<div class="row-${i} alpha beta gamma delta epsilon"><span class="cell-${i}">值${i}</span></div>`
  ).join("");
  const w = makeDom(t, `<div id="deep">${nested}</div><div id="wide">${siblings}</div>`);

  // maxDepth & maxClasses
  const deepOut = serializeDomSkeleton(w.document.getElementById("deep"), {
    maxDepth: 5,
    maxNodes: 40,
    maxBytes: 700,
    maxClasses: 4
  });
  const deepLines = deepOut.split("\n");
  assert.ok(deepLines.length <= 6, deepOut);
  assert.match(deepLines.at(-1), / …$/);
  assert.ok(!deepOut.includes("c5") && !deepOut.includes("c6"), "maxClasses=4 drops extra classes");
  assert.ok(!deepOut.includes("leaf-node"), "nodes deeper than maxDepth=5 are not emitted");

  // maxNodes & maxBytes
  const wideOut = serializeDomSkeleton(w.document.getElementById("wide"), {
    maxDepth: 5,
    maxNodes: 12,
    maxBytes: 700
  });
  assert.ok(utf8Bytes(wideOut) <= 700);
  const wideNodeLines = wideOut.split("\n").filter((l) => !/^\s*…$/.test(l));
  assert.ok(wideNodeLines.length <= 12, `expected <= 12 node lines, got ${wideNodeLines.length}`);
  assert.equal(wideOut.split("\n").at(-1), "…");

  // Tight byte cap
  const tightOut = serializeDomSkeleton(w.document.getElementById("wide"), {
    maxDepth: 5,
    maxNodes: 40,
    maxBytes: 120
  });
  assert.ok(utf8Bytes(tightOut) <= 120, `bytes=${utf8Bytes(tightOut)}`);
  assert.equal(tightOut.split("\n").at(-1), "…");
});

test("exclude callback skips extension sidebar subtree and disconnected nodes return empty", async (t) => {
  const { serializeDomSkeleton } = await loadDirect();
  const w = makeDom(
    t,
    `<div id="wrap" class="picker-wrap">
      <input type="text" class="picker-input" readonly>
      <div id="resume-pro-sidebar-host" class="sidebar-root">
        <button type="button" class="sidebar-btn">一键 AI 填写</button>
      </div>
    </div>`
  );
  const wrap = w.document.getElementById("wrap");
  const out = serializeDomSkeleton(wrap, {
    exclude: (el) => Boolean(el.closest?.("#resume-pro-sidebar-host"))
  });
  assert.match(out, /^div\.picker-wrap$/m);
  assert.match(out, /^  input\.picker-input\[type=text\]\[readonly\]$/m);
  assert.ok(!out.includes("sidebar-root") && !out.includes("sidebar-btn"), out);

  // Disconnected node
  const detached = w.document.createElement("div");
  detached.className = "detached-box";
  detached.innerHTML = "<span>hello</span>";
  assert.equal(serializeDomSkeleton(detached), "");

  // Excluded root
  assert.equal(
    serializeDomSkeleton(w.document.getElementById("resume-pro-sidebar-host"), {
      exclude: (el) => el.id === "resume-pro-sidebar-host"
    }),
    ""
  );
});

test("controls-bundle exposes ResumeProControls.domSkeleton and captures control/popup pair", (t) => {
  const w = makeDom(
    t,
    `<div id="ctrl" class="custom-select"><input type="text" readonly></div>
     <div id="pop" class="custom-popup" role="listbox"><div role="option">A</div><div role="option">B</div></div>`
  );
  loadControlStack(w);
  assert.equal(typeof w.ResumeProControls?.domSkeleton?.serializeDomSkeleton, "function");
  assert.equal(typeof w.ResumeProControls?.domSkeleton?.captureControlSkeleton, "function");
  const captured = w.ResumeProControls.domSkeleton.captureControlSkeleton(
    w.document.getElementById("ctrl"),
    w.document.getElementById("pop")
  );
  assert.match(captured.control, /^div\.custom-select\n  input\[type=text\]\[readonly\]$/);
  assert.match(captured.popup, /^div\.custom-popup\[role=listbox\]\n  div\[role=option\] \[text\] \(×many\)$/);
});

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
    `<div id="ca"><p class="a">暂无数据</p></div>
    <div id="cb"><p class="b">No Matching Data</p></div>
    <div id="cc"><p class="c">正在加载…</p></div>
    <div id="cd"><p class="d">这里没有无匹配数据的情况，请确认姓名</p></div>
    <div id="ce"><p class="e">This is not loading right now for alice</p></div>`
  );
  assert.match(serializeDomSkeleton(w.document.getElementById("ca")), /^  p\.a \[state:empty\]$/m);
  assert.match(serializeDomSkeleton(w.document.getElementById("cb")), /^  p\.b \[state:empty\]$/m);
  assert.match(serializeDomSkeleton(w.document.getElementById("cc")), /^  p\.c \[state:loading\]$/m);
  const outD = serializeDomSkeleton(w.document.getElementById("cd"));
  const outE = serializeDomSkeleton(w.document.getElementById("ce"));
  assert.match(outD, /^  p\.d \[text\]$/m);
  assert.match(outE, /^  p\.e \[text\]$/m);
  assert.doesNotMatch(`${outD}\n${outE}`, /alice|姓名|情况/);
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
  assert.match(out, /^  span \[text\] \(×many\)$/m);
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
  const tags = ["div", "section", "article", "aside", "fieldset", "header", "footer", "nav"];
  const siblings = Array.from({ length: 40 }, (_, i) => {
    const tag = tags[i % tags.length];
    const extra = Array.from({ length: (i % 5) + 1 }, (__, j) => `<b class="b-${j}">x</b>`).join("");
    return `<${tag} class="row-${i} alpha beta gamma delta epsilon"><span class="cell-${i}">值${i}</span>${extra}</${tag}>`;
  }).join("");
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
  assert.equal(typeof w.ResumeProControls?.domSkeleton?.redactSkeleton, "function");
});

test("redactSkeleton strips class tokens containing resume values while preserving unrelated classes, attributes, markers, and lines", async () => {
  const { redactSkeleton } = await loadDirect();
  const sample = [
    "div.user-AliceExample.el-select[role=combobox][aria-expanded=true]",
    "  span.AliceExample [text]",
    "  div.profile_alice_example.safe-box [state:empty]",
    "  ul.el-select-dropdown__list",
    "    li.custom-item.tag-alice-example (×many)",
    "      span [text]",
    "…"
  ].join("\n");

  const redacted = redactSkeleton(sample, ["AliceExample", "Alice Example", "a"]);
  assert.equal(
    redacted,
    [
      "div.el-select[role=combobox][aria-expanded=true]",
      "  span [text]",
      "  div.safe-box [state:empty]",
      "  ul.el-select-dropdown__list",
      "    li.custom-item (×many)",
      "      span [text]",
      "…"
    ].join("\n")
  );
  assert.equal(redactSkeleton(sample, []), sample);
  assert.equal(redactSkeleton("", ["AliceExample"]), "");
});

test("17-20 allowlisted attributes on one element survive serializeDomSkeleton, cleanSkeleton, and privateReport", async (t) => {
  const { serializeDomSkeleton } = await loadDirect();
  const core = require("../extension/feedback-core.js");
  const w = makeDom(
    t,
    `<div id="wrap">
      <input id="all20" class="rich-input" type="search" role="combobox"
        readonly disabled multiple hidden
        aria-expanded="true" aria-busy="false" aria-multiselectable="true"
        aria-disabled="true" aria-hidden="false" aria-modal="false"
        aria-selected="mixed" aria-checked="false" aria-readonly="true"
        aria-required="true" aria-invalid="false"
        aria-haspopup="listbox" aria-autocomplete="both" aria-live="polite">
      <input id="attr17" class="mid-input" type="text" role="textbox"
        readonly disabled hidden
        aria-expanded="false" aria-busy="false" aria-multiselectable="false"
        aria-disabled="false" aria-hidden="false" aria-modal="false"
        aria-selected="false" aria-checked="false" aria-readonly="true"
        aria-required="true" aria-invalid="false" aria-haspopup="dialog">
    </div>`
  );
  const skel20 = serializeDomSkeleton(w.document.getElementById("all20"));
  assert.equal((skel20.match(/\[[^\]]+\]/g) || []).length, 20, skel20);
  const skel17 = serializeDomSkeleton(w.document.getElementById("attr17"));
  assert.equal((skel17.match(/\[[^\]]+\]/g) || []).length, 17, skel17);

  const report = core.privateReport({
    unfilled: [
      { label: "字段20", section: "测试", kind: "unknown", reasonCode: "operation_failed", controlSkeleton: skel20 },
      { label: "字段17", section: "测试", kind: "unknown", reasonCode: "operation_failed", controlSkeleton: skel17 }
    ]
  });
  assert.ok(report.includes(`  ${skel20}`), `20-attr header dropped from privateReport:\n${report}`);
  assert.ok(report.includes(`  ${skel17}`), `17-attr header dropped from privateReport:\n${report}`);
});

test("pickMultiple.fail() captures pre-dismissal popup_skeleton even when close() removes the popup from DOM", async (t) => {
  const scanner = require("../extension/field-scan.js");
  const visible = (el) => {
    for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
      if (node.hidden || node.getAttribute?.("aria-hidden") === "true") return false;
      const css = node.ownerDocument?.defaultView?.getComputedStyle?.(node);
      if (css && (css.display === "none" || css.visibility === "hidden")) return false;
    }
    return true;
  };
  const w = makeDom(
    t,
    `<form><div class="el-form-item"><label class="el-form-item__label">意向城市</label>
      <div class="el-form-item__content">
        <div class="el-select el-select--multiple">
          <div class="el-select__tags"><input type="text" class="el-select__input"></div>
          <div class="el-input el-input--suffix">
            <input type="text" readonly autocomplete="off" placeholder="请选择" class="el-input__inner">
          </div>
        </div>
      </div></div></form>`
  );
  const doc = w.document;
  loadControlStack(w);

  let activePopup = null;
  let removedOnClose = false;
  const root = doc.querySelector(".el-select");
  const trigger = root.querySelector(".el-input");
  const closePopup = () => {
    if (activePopup && activePopup.isConnected) {
      activePopup.remove();
      removedOnClose = true;
    }
    activePopup = null;
  };
  trigger.addEventListener("click", () => {
    if (activePopup?.isConnected) return;
    const pop = doc.createElement("div");
    pop.className = "el-select-dropdown el-popper is-multiple";
    pop.innerHTML =
      `<div class="el-scrollbar"><div class="el-select-dropdown__wrap"><ul class="el-select-dropdown__list">`
      + `<li class="el-select-dropdown__item custom-multi-opt"><span>甲城市</span></li>`
      + `<li class="el-select-dropdown__item custom-multi-opt"><span>乙城市</span></li>`
      + `</ul></div></div>`;
    doc.body.append(pop);
    activePopup = pop;
  });
  root.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") closePopup();
  });

  const api = w.ResumeProControls.create({ timeoutMs: 200, settleMs: 20, isVisible: visible });
  const scanned = scanner.scanPage(doc, { isVisible: visible }).controls.find((c) => c.label === "意向城市");
  assert.ok(scanned);
  const result = await api.operate(
    { kind: "element", element: scanned.element, elements: scanned.elements, root: scanned.root, controlKind: scanned.controlKind, hints: {}, binding: scanned },
    "丙城市"
  );
  assert.equal(result.ok, false);
  assert.equal(result.reason, "no_option_match");
  assert.equal(removedOnClose, true, "close() must have removed the popup during pickMultiple.fail()");
  assert.equal(doc.querySelector(".el-select-dropdown"), null, "popup is disconnected after fail()");
  const skel = result.observed?.shape?.domSkeleton;
  assert.ok(skel?.control, "control skeleton captured");
  assert.ok(skel?.popup, "pre-dismissal popup skeleton must survive popup removal in pickMultiple.fail()");
  assert.match(skel.popup, /^div\.el-select-dropdown\.el-popper\.is-multiple$/m);
  assert.match(skel.popup, /li\.el-select-dropdown__item\.custom-multi-opt \(×many\)\n          span \[text\]/);
  assert.doesNotMatch(skel.popup, /\[hidden\]|甲城市|乙城市|丙城市/);

  // captureSkeleton: false disables DOM skeleton capture entirely
  const optOutRes = await api.operate(
    { kind: "element", element: scanned.element, elements: scanned.elements, root: scanned.root, controlKind: scanned.controlKind, hints: {}, binding: scanned },
    "丙城市",
    { captureSkeleton: false }
  );
  assert.equal(optOutRes.ok, false);
  assert.equal(optOutRes.observed?.shape?.domSkeleton, undefined);
});

test("zero-option-count folding: lists of length 3 vs 19 with per-item classes, selection states, extra selected icons, and non-adjacent duplicates serialize identically", async (t) => {
  const { serializeDomSkeleton } = await loadDirect();
  const cities = [
    "beijing", "shanghai", "guangzhou", "shenzhen", "hangzhou", "nanjing", "chengdu",
    "wuhan", "xian", "suzhou", "tianjin", "chongqing", "changsha", "qingdao",
    "dalian", "xiamen", "ningbo", "hefei", "zhengzhou"
  ];
  const makeUl = (n, selectedIdx) =>
    `<ul class="el-select-dropdown__list">${Array.from({ length: n }, (_, i) => {
      const sel = i === selectedIdx;
      return `<li class="el-select-dropdown__item opt${i + 1} city-${cities[i]}${sel ? " is-selected" : ""}" role="option" aria-selected="${sel ? "true" : "false"}">`
        + `<span class="lbl-${cities[i]}">虚构城市${i}</span>${sel ? '<i class="check-icon"></i>' : ""}</li>`;
    }).join("")}</ul>`;
  const makeRoleListbox = (n, selectedIdx) =>
    `<div role="listbox" class="city-listbox">${Array.from({ length: n }, (_, i) => {
      const sel = i === selectedIdx;
      return `<div role="option" class="opt-item city-${cities[i]}${sel ? " is-active" : ""}" aria-selected="${sel ? "true" : "false"}">虚构城市${i}</div>`;
    }).join("")}</div>`;
  const makeGenericDivs = (n) =>
    `<div class="custom-popup">${Array.from({ length: n }, (_, i) =>
      `<div class="custom-row opt-${i + 1} city-${cities[i]}"><span class="txt-${i}">虚构项${i}</span></div>`
    ).join("")}</div>`;

  const w = makeDom(
    t,
    `<div id="ul-3">${makeUl(3, 1)}</div>
     <div id="ul-19">${makeUl(19, 11)}</div>
     <div id="lb-3">${makeRoleListbox(3, 0)}</div>
     <div id="lb-19">${makeRoleListbox(19, 14)}</div>
     <div id="gen-3">${makeGenericDivs(3)}</div>
     <div id="gen-19">${makeGenericDivs(19)}</div>
     <div id="non-adj"><span class="dup-tag">一</span><hr><span class="dup-tag">二</span></div>`
  );
  const doc = w.document;

  const ul3 = serializeDomSkeleton(doc.getElementById("ul-3"));
  const ul19 = serializeDomSkeleton(doc.getElementById("ul-19"));
  assert.equal(ul3, ul19, "3-item and 19-item lists with per-item classes and selection must be identical");
  assert.match(ul3, /^    li\.el-select-dropdown__item\[role=option\] \(×many\)\n      span \[text\]$/m);
  for (const leak of ["opt1", "opt2", "city-beijing", "city-shanghai", "is-selected", "aria-selected", "check-icon", "lbl-beijing", "3", "19"]) {
    assert.ok(!ul3.includes(leak), `must not leak "${leak}":\n${ul3}`);
  }

  const lb3 = serializeDomSkeleton(doc.getElementById("lb-3"));
  const lb19 = serializeDomSkeleton(doc.getElementById("lb-19"));
  assert.equal(lb3, lb19, "role=option listbox 3 vs 19 must be identical");
  assert.match(lb3, /^    div\.opt-item\[role=option\] \[text\] \(×many\)$/m);
  assert.doesNotMatch(lb3, /city-beijing|city-shanghai|city-guangzhou|is-active|aria-selected/);

  const gen3 = serializeDomSkeleton(doc.getElementById("gen-3"));
  const gen19 = serializeDomSkeleton(doc.getElementById("gen-19"));
  assert.equal(gen3, gen19, "same-tag/same-shape generic divs 3 vs 19 must be identical");
  assert.match(gen3, /^    div\.custom-row \(×many\)\n      span \[text\]$/m);
  assert.doesNotMatch(gen3, /opt-|city-|txt-/);

  const nonAdj = serializeDomSkeleton(doc.getElementById("non-adj"));
  assert.equal(nonAdj, "div\n  span.dup-tag [text] (×many)\n  hr");
});

test("closed standard WAI-ARIA role allowlist drops non-standard roles in both serializeDomSkeleton and cleanSkeleton", async (t) => {
  const { serializeDomSkeleton } = await loadDirect();
  const core = require("../extension/feedback-core.js");
  const w = makeDom(
    t,
    `<div id="box" role="dialog">
      <div class="bad" role="custom-user-slug">文本</div>
      <div class="good" role="combobox">文本</div>
      <div class="tree-node" role="treeitem">文本</div>
    </div>`
  );
  const out = serializeDomSkeleton(w.document.getElementById("box"));
  assert.match(out, /^div\[role=dialog\]$/m);
  assert.match(out, /^  div\.bad \[text\]$/m);
  assert.match(out, /^  div\.good\[role=combobox\] \[text\]$/m);
  assert.match(out, /^  div\.tree-node\[role=treeitem\] \[text\]$/m);
  assert.ok(!out.includes("custom-user-slug"), out);

  // feedback-core cleanSkeleton also rejects non-standard roles while keeping standard ARIA roles
  const report = core.privateReport({
    unfilled: [{
      label: "角色测试",
      section: "测试",
      kind: "unknown",
      reasonCode: "operation_failed",
      controlSkeleton: "div[role=combobox]\n  div[role=custom-user-slug]\n  span[role=alertdialog]"
    }]
  });
  assert.ok(report.includes("  div[role=combobox]"), report);
  assert.ok(report.includes("    span[role=alertdialog]"), report);
  assert.ok(!report.includes("custom-user-slug"), report);
});

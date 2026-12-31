// #256 #275 #296：内容脚本按 manifest 顺序注入真实 DOM（jsdom）后的启动。
// 覆盖页面上名为 module 的元素或框架、XML/SVG 文档、content.css 读取失败、侧栏状态读不到、
// 重复注入、辅助脚本缺失。夹具里没有任何简历内容或个人资料。
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const { EXTENSION_DIR, getContentScripts, getScriptSource, loadExtensionScripts } = require("./helpers/load-extension.js");

const SCRIPTS = getContentScripts();
const CORE_CJS_SCRIPTS = [
  "boss-campus.js",
  "feedback-core.js",
  "ai-helpers.js",
  "antd-prefix.js",
  "controls-bundle.js",
  "profile-fields.js",
  "resume-data.js",
  "form-agent.js",
  "fill-probe.js",
  "field-scan.js",
  "page-outline.js",
  "control-fallback.js",
  "deep-analysis.js",
  "page-actions.js",
  "page-recipe.js",
  "site-knowledge.js",
  "upload-slots.js",
  "sidebar-state.js",
  "webmail.js"
];
const EXTENSION_ID = "abcdefghijklmnopabcdefghijklmnop";
const ORIGIN = `chrome-extension://${EXTENSION_ID}/`;
// Every helper global content.js reads, taken from its own source.
const USED_GLOBALS = [...new Set(getScriptSource("content.js").match(/\bResumePro[A-Z][A-Za-z]*/g))]
  .filter((name) => name !== "ResumeProHighlightTest").sort();
const FORM_PAGE = '<!doctype html><html><head><title>申请</title></head><body><form><label>姓名 <input name="name"></label></form></body></html>';
const SIDEBAR_ID = "resume-pro-sidebar";

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// What a cross-origin frame named "module" is to a content script: any property access throws.
function crossOriginFrame(win) {
  const deny = () => {
    throw new win.DOMException("Blocked a frame from accessing a cross-origin frame.", "SecurityError");
  };
  return new Proxy({}, {
    get: deny, set: deny, has: deny, defineProperty: deny, deleteProperty: deny,
    getOwnPropertyDescriptor: deny, ownKeys: deny, getPrototypeOf: deny, setPrototypeOf: deny
  });
}

// Injects the content scripts the way Chrome does at document_idle: each file on its own, so one
// that throws does not stop the next.
async function openPage({ html = FORM_PAGE, contentType = "text/html", setup, scripts = SCRIPTS, runs = 1,
  storageGet = async () => ({}), cssFails = false, cssStatus = 200, reply = async () => null } = {}) {
  const dom = new JSDOM(html, { url: "https://jobs.example.test/apply", contentType, runScripts: "outside-only", pretendToBeVisual: true });
  const win = dom.window;
  for (let i = 0; win.document.readyState !== "complete" && i < 200; i += 1) await wait(1);
  const reports = [];
  const listeners = [];
  const rejections = [];
  const thrown = [];
  win.chrome = {
    runtime: {
      id: EXTENSION_ID,
      getURL: (name) => ORIGIN + name,
      sendMessage: async (message) => {
        if (message.type === "FEEDBACK_AUTO") {
          reports.push(message.report);
          return null;
        }
        return reply(message);
      },
      onMessage: { addListener: (listener) => listeners.push(listener) }
    },
    storage: {
      local: { get: storageGet, set: async () => {} },
      onChanged: { addListener() {} }
    }
  };
  win.fetch = async () => {
    if (cssFails) throw new win.TypeError("Failed to fetch");
    const ok = cssStatus >= 200 && cssStatus < 300;
    return { ok, status: cssStatus, text: async () => (ok ? ".resume-pro { display: none; }" : "<h1>Not Found</h1>") };
  };
  // jsdom has no constructable stylesheets.
  win.CSSStyleSheet = class { replaceSync(text) { this.text = text; } };
  setup?.(win);
  const onRejection = (reason) => rejections.push(reason);
  process.on("unhandledRejection", onRejection);
  try {
    for (let run = 0; run < runs; run += 1) {
      loadExtensionScripts(dom, {
        scripts,
        prefixOrigin: ORIGIN,
        onError: (file) => thrown.push(file)
      });
    }
    await wait(30);
  } finally {
    process.off("unhandledRejection", onRejection);
  }
  return {
    win,
    reports,
    rejections,
    thrown,
    listeners,
    hosts: () => win.document.querySelectorAll(`#${SIDEBAR_ID}`).length,
    missing: () => USED_GLOBALS.filter((name) => !win[name]),
    status: () => new Promise((resolve) => listeners[0]({ type: "RESUME_PANEL_STATUS" }, { id: EXTENSION_ID }, resolve)),
    panel: (message) => new Promise((resolve) => listeners[0](message, { id: EXTENSION_ID }, resolve))
  };
}

function assertStarted(page) {
  assert.deepEqual(page.thrown, [], "no content script throws at the top level");
  assert.deepEqual(page.missing(), [], "every helper global content.js reads is defined");
  assert.deepEqual(page.rejections, [], "no unhandled rejection");
  assert.equal(page.win.globalThis.ResumeProControls, page.win.self.ResumeProControls);
  assert.equal(page.win.globalThis.ResumeProCustomControls, page.win.self.ResumeProCustomControls);
  assert.equal(page.hosts(), 1);
}

test("an ordinary form page starts up and shows as connected", async () => {
  const page = await openPage();
  assertStarted(page);
  assert.equal((await page.status()).ready, true);
  assert.deepEqual(page.reports, []);
});

for (const [name, options] of [
  ["an element with id=module", { html: FORM_PAGE.replace("<body>", '<body><div id="module"></div>') }],
  ["a same-origin iframe named module", { html: FORM_PAGE.replace("</form>", '</form><iframe name="module"></iframe>') }],
  ["a cross-origin iframe named module", { setup: (win) => {
    Object.defineProperty(win, "module", { value: crossOriginFrame(win), configurable: true, writable: true });
  } }]
]) {
  test(`#275: ${name} does not keep any helper global from being defined`, async () => {
    const page = await openPage(options);
    assertStarted(page);
    assert.equal((await page.status()).ready, true);
    assert.deepEqual(page.reports, []);
  });
}

test("#275: the scripts with a CommonJS export still export their api under Node", () => {
  const exporting = SCRIPTS.filter((file) => getScriptSource(file).includes("module.exports ="));
  assert.ok(exporting.length > 0, "at least one content script exports a CommonJS api");
  for (const file of CORE_CJS_SCRIPTS) {
    assert.ok(exporting.includes(file), `${file} keeps its CommonJS export`);
  }
  for (const file of exporting) {
    const api = require(path.join(EXTENSION_DIR, file));
    assert.equal(typeof api, "object", `${file} exports an object`);
    assert.ok(api && Object.keys(api).length > 0, `${file} exports its api`);
  }
  const { controls, customControls } = require("../extension/controls-bundle.js");
  assert.equal(typeof controls.create, "function");
  assert.equal(typeof customControls.describe, "function");
  assert.equal(controls, globalThis.ResumeProControls);
  assert.equal(customControls, globalThis.ResumeProCustomControls);
  assert.equal(typeof require("../extension/sidebar-state.js").normalize, "function");
});

for (const [name, contentType, html] of [
  ["an RSS feed", "application/rss+xml", '<?xml version="1.0"?><rss version="2.0"><channel><title>t</title></channel></rss>'],
  ["an SVG image", "image/svg+xml", '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="5" height="5"/></svg>'],
  ["XHTML served as XML", "text/xml",
    '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title></head><body><form><input name="a"/></form></body></html>']
]) {
  test(`#296: ${name} gets no controller and sends no report`, async () => {
    const page = await openPage({ html, contentType });
    assert.deepEqual(page.thrown, []);
    assert.deepEqual(page.rejections, []);
    assert.equal(page.win.document.getElementById(SIDEBAR_ID), null);
    assert.equal((await page.status()).ready, false);
    assert.deepEqual(page.reports, []);
  });
}

test("#256: when content.css cannot be read the host is hidden and the page still works", async () => {
  const page = await openPage({ cssFails: true });
  assertStarted(page);
  assert.equal(page.win.document.getElementById(SIDEBAR_ID).style.display, "none");
  assert.equal((await page.status()).ready, true);
  assert.deepEqual(page.reports, []);
});

test("#256: an error page answered for content.css is no stylesheet either: the host is hidden", async () => {
  const page = await openPage({ cssStatus: 404 });
  assertStarted(page);
  assert.equal(page.win.document.getElementById(SIDEBAR_ID).style.display, "none");
  assert.equal((await page.status()).ready, true);
  assert.deepEqual(page.reports, []);
});

test("a storage read that never answers does not hold up startup", async () => {
  const page = await openPage({ storageGet: () => new Promise(() => {}) });
  assertStarted(page);
  assert.equal((await page.status()).ready, true);
});

test("a storage read that fails starts the controller in its default place", async () => {
  const page = await openPage({ storageGet: async () => { throw new Error("IO error"); } });
  assertStarted(page);
  const host = page.win.document.getElementById(SIDEBAR_ID);
  assert.equal(host.style.left, "");
  assert.equal(host.style.right, "24px");
  assert.equal((await page.status()).ready, true);
  assert.deepEqual(page.reports, []);
});

test("a saved place read after startup is applied to the controller", async () => {
  let answer;
  const page = await openPage({ storageGet: () => new Promise((resolve) => { answer = resolve; }) });
  assertStarted(page);
  const host = page.win.document.getElementById(SIDEBAR_ID);
  assert.equal(host.style.left, "");
  answer({ resumeProSidebarUiState: { collapsed: true, left: 100, top: 120 } });
  await wait(5);
  assert.equal(host.style.left, "100px");
  assert.equal(host.style.top, "120px");
  assert.equal(host.style.right, "auto");
});

test("running the scripts twice in one page builds one controller", async () => {
  const page = await openPage({ runs: 2 });
  assertStarted(page);
  assert.equal((await page.status()).ready, true);
});

test("running the scripts twice in one page adds no second listener", async () => {
  // A second message listener would answer the side panel from a run with no controller, and
  // second error handlers would send every report twice.
  const counted = async (runs) => {
    const counts = {};
    const page = await openPage({ runs, setup: (win) => {
      for (const [name, target] of [["window", win], ["document", win.document]]) {
        const add = target.addEventListener.bind(target);
        target.addEventListener = (type, ...rest) => {
          counts[`${name}:${type}`] = (counts[`${name}:${type}`] || 0) + 1;
          return add(type, ...rest);
        };
      }
    } });
    return { page, counts };
  };
  const once = await counted(1);
  const twice = await counted(2);
  assertStarted(twice.page);
  assert.equal(twice.page.listeners.length, 1, "one runtime message listener");
  assert.deepEqual(twice.counts, once.counts);
  assert.equal((await twice.page.status()).ready, true);
});

test("desktop data that cannot be read is reported as an error; a read with no answer is not", async () => {
  const resume = { profile: { values: { name: "测试" }, family: [], custom: [] }, profileRevision: 0 };
  const unreadable = await openPage({ reply: async (message) => message.type === "DESKTOP_RESUME_READ"
    ? { status: "ok", data: { ...resume, templates: [null], activeTemplate: null } } : null });
  assertStarted(unreadable);
  // The same data fails every read; the page reports it once.
  assert.equal((await unreadable.panel({ type: "RESUME_PANEL_FILL" })).ok, false);
  assert.equal((await unreadable.panel({ type: "RESUME_PANEL_FILL" })).ok, false);
  assert.equal(unreadable.reports.length, 1);
  const [report] = unreadable.reports;
  assert.equal(report.kind, "exception");
  assert.equal(report.name, "TypeError");
  assert.match(report.stack, /^resume-data\.js:\d+:\d+/);
  // #497 The message travels apart, for the private layer only: nothing that may be published has it.
  const { message, ...shown } = report;
  assert.doesNotMatch(JSON.stringify(shown), /测试|null/);
  assert.doesNotMatch(message, /测试/);

  const away = await openPage({ reply: async (message) => {
    if (message.type === "DESKTOP_RESUME_READ") throw new Error("Could not establish connection.");
    return null;
  } });
  assertStarted(away);
  assert.equal((await away.panel({ type: "RESUME_PANEL_FILL" })).ok, false);
  assert.deepEqual(away.reports, []);
});

test("a missing helper leaves the page not ready and is reported once, without its message", async () => {
  const page = await openPage({ scripts: SCRIPTS.filter((file) => file !== "field-scan.js") });
  assert.deepEqual(page.rejections, []);
  assert.equal(page.hosts(), 0);
  assert.equal((await page.status()).ready, false);
  assert.equal(page.reports.length, 1);
  const [report] = page.reports;
  assert.equal(report.kind, "exception");
  assert.equal(report.name, "TypeError");
  assert.match(report.stack, /^content\.js:\d+:\d+/);
  // #497 The message travels apart, for the private layer only.
  const { message, ...shown } = report;
  assert.doesNotMatch(JSON.stringify(shown), /ResumePro|not loaded/);
  assert.match(message, /not loaded/);
});

test("startup checks for every helper, not only the one #275 lost", async () => {
  // Mail has its own listener and is not a prerequisite of the filling controller. Upload boxes
  // (#429) are not one either: without them uploading is off and filling works (see below).
  for (const file of SCRIPTS.filter((name) => !["content.js", "webmail.js", "upload-slots.js"].includes(name))) {
    const page = await openPage({ scripts: SCRIPTS.filter((name) => name !== file) });
    assert.deepEqual(page.rejections, [], file);
    assert.equal(page.hosts(), 0, file);
    assert.equal((await page.status()).ready, false, file);
    // Without feedback-core.js there is nothing to report with.
    assert.equal(page.reports.length, file === "feedback-core.js" ? 0 : 1, file);
  }
  const withoutMail = await openPage({ scripts: SCRIPTS.filter((name) => name !== "webmail.js") });
  assertStarted(withoutMail);
  assert.equal((await withoutMail.status()).ready, true);
  const withoutUploads = await openPage({ scripts: SCRIPTS.filter((name) => name !== "upload-slots.js") });
  assert.deepEqual(withoutUploads.thrown, []);
  assert.deepEqual(withoutUploads.missing(), ["ResumeProUploadSlots"]);
  assert.deepEqual(withoutUploads.rejections, []);
  assert.equal(withoutUploads.hosts(), 1);
  assert.equal((await withoutUploads.status()).ready, true);
  assert.equal(withoutUploads.reports.length, 0, "nothing to report: only uploading is off");
});

test("a failure while the controller is being built hides what was already put on the page", async () => {
  const page = await openPage({ setup: (win) => {
    win.HTMLElement.prototype.attachShadow = function () { throw new win.TypeError("attachShadow refused"); };
  } });
  assert.deepEqual(page.rejections, []);
  assert.equal(page.hosts(), 1);
  assert.equal(page.win.document.getElementById(SIDEBAR_ID).style.display, "none");
  assert.equal((await page.status()).ready, false);
  assert.equal(page.reports.length, 1);
});

test("a failure after the controller is built never shows as connected", async () => {
  const page = await openPage({ setup: (win) => {
    const add = win.addEventListener.bind(win);
    win.addEventListener = (type, ...rest) => {
      if (type === "resize") throw new win.TypeError("resize listener refused");
      return add(type, ...rest);
    };
  } });
  assert.deepEqual(page.rejections, []);
  assert.equal(page.hosts(), 1);
  assert.equal(page.win.document.getElementById(SIDEBAR_ID).style.display, "none", "the half-built controller is hidden");
  assert.equal((await page.status()).ready, false);
  assert.equal(page.reports.length, 1);
  assert.match(page.reports[0].stack, /^content\.js:\d+:\d+/);
});

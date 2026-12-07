// #301 页面重画后找回字段（rebindFieldEntry、locateRecords）必须比对日期原题目：
// 两头都说了的日期题目（「合同开始和结束时间」「培训开始和结束时间」）扫描出的字段名都是「开始时间」「结束时间」，
// 题目换了就不能把旧答案写进新题；题目没变或没有原题目的普通字段照常找回。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { JSDOM } = require("jsdom");
const SLOTS = require("../extension/upload-slots.js");

const ROOT = path.join(__dirname, "..", "extension");
const SCRIPTS = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8")).content_scripts[0].js;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const within = (promise, ms = 10000) => Promise.race([promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error("still waiting")), ms).unref())]);

function layout(w) {
  const rectOf = (el) => {
    for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
      const css = w.getComputedStyle(node);
      if (node.hidden || css.display === "none" || css.visibility === "hidden") return null;
    }
    return { top: 10, left: 10, width: 300, height: 30, right: 310, bottom: 40, x: 10, y: 10, toJSON() { return this; } };
  };
  const empty = { top: 0, left: 0, width: 0, height: 0, right: 0, bottom: 0, x: 0, y: 0, toJSON() { return this; } };
  w.Element.prototype.getBoundingClientRect = function () { return rectOf(this) || empty; };
  w.Element.prototype.getClientRects = function () { const rect = rectOf(this); return rect ? [rect] : []; };
  w.Element.prototype.scrollIntoView = function () {};
  for (const side of ["Width", "Height"]) {
    Object.defineProperty(w.HTMLElement.prototype, `offset${side}`, {
      configurable: true,
      get() { return rectOf(this)?.[side.toLowerCase()] || 0; }
    });
  }
}

function selectHtml(unit, values, attrs = "") {
  const options = values.map((v) => `<option value="${v}">${v}</option>`).join("");
  return `<select ${attrs}><option value="">${unit}</option>${options}</select>`;
}

function dateFormHtml(question, { withIds = false } = {}) {
  const id = (name) => (withIds ? `id="${name}"` : "");
  return `<h3>工作经历</h3>
    <div class="el-form-item"><label class="el-form-item__label">公司名称</label>
      <div class="el-form-item__content"><input class="company" ${id("company-input")}></div></div>
    <div class="range" id="range-block">
      <div class="text" id="range-q">${question}</div>
      ${selectHtml("年", ["2022", "2023", "2024"], `class="sy" ${id("start-year")}`)}
      ${selectHtml("月", ["03", "06", "09"], `class="sm" ${id("start-month")}`)}
      <span>至</span>
      ${selectHtml("年", ["2022", "2023", "2024"], `class="ey" ${id("end-year")}`)}
      ${selectHtml("月", ["03", "06", "09"], `class="em" ${id("end-month")}`)}
    </div>
    <div class="el-form-item"><label class="el-form-item__label">项目名称</label>
      <div class="el-form-item__content"><input class="project" ${id("project-input")}></div></div>
    <div class="pair" id="pair-block">
      <div class="text" id="pair-q">${question}</div>
      <input type="date" class="ps" placeholder="开始时间" ${id("pair-start")}>
      <span>-</span>
      <input type="date" class="pe" placeholder="结束时间" ${id("pair-end")}>
    </div>`;
}

function fillPage(t, body, answers, options = {}) {
  const dom = new JSDOM(`<!doctype html><html><body><form id="apply">${body}</form></body></html>`,
    { runScripts: "outside-only", pretendToBeVisual: true, url: "https://forms.example.test/f/demo" });
  const w = dom.window;
  t.after(() => w.close());
  layout(w);
  Object.defineProperty(w.document, "readyState", { get: () => "loading", configurable: true });
  const listen = w.document.addEventListener.bind(w.document);
  w.document.addEventListener = (type, ...rest) => (type === "DOMContentLoaded" ? undefined : listen(type, ...rest));
  w.__RESUME_PRO_TEST__ = true;
  w.confirm = () => true;
  const resumeFields = Object.entries(answers).map(([key, value]) => ({ key, value }));
  const data = {
    templates: [{ id: "t", name: "虚构模板", fieldCount: resumeFields.length }],
    activeTemplate: { id: "t", name: "虚构模板", groups: [{ name: "工作经历", fields: resumeFields }] },
    profile: { values: {}, family: [], custom: [] },
    profileRevision: 0
  };
  const aiRequests = [];
  const reports = [];
  w.chrome = {
    runtime: {
      id: "test-extension",
      getURL: (file) => `chrome-extension://test-extension/${file}`,
      getManifest: () => ({ version: "0.5.0" }),
      onMessage: { addListener() {} },
      sendMessage: async (message) => {
        if (message.type === "FEEDBACK_AUTO") { reports.push(message.report); return null; }
        if (message.type === "DESKTOP_RESUME_READ") return { status: "ok", data };
        if (["ENSURE_AI_HOST", "AI_HOST_READY"].includes(message.type)) return { ready: true };
        if (message.type === "AI_FILL") {
          aiRequests.push(JSON.parse(JSON.stringify(message)));
          options.onMatch?.(w);
          const matches = message.formFields
            .filter((field) => answers[field.label] !== undefined)
            .map((field) => ({ fieldId: field.fieldId, value: answers[field.label] }));
          return {
            success: true,
            matches,
            diagnostics: { ruleMatches: 0, aiFields: message.formFields.length, aiMatches: matches.length, promptBytes: 100, errorCode: "none" }
          };
        }
        return {};
      }
    },
    storage: {
      local: { get: async () => ({}), set: async () => {} },
      session: { get: async () => ({}), set: async () => {} },
      onChanged: { addListener() {} }
    }
  };
  for (const file of SCRIPTS) w.eval(fs.readFileSync(path.join(ROOT, file), "utf8"));
  const helpers = w.ResumeProHighlightTest;
  helpers.setTextCommitWaitMs(0);
  const ui = {
    status: { textContent: "", className: "" },
    diag: { value: "" },
    cancel: { hidden: true, disabled: false, onclick: null },
    fill: { disabled: false, textContent: "" }
  };
  const parts = {
    "#resume-pro-status": ui.status,
    "#resume-pro-diagnostics": { hidden: true, open: false },
    "#resume-pro-diagnostics-text": ui.diag,
    "#resume-pro-cancel-fill": ui.cancel,
    "#resume-pro-ai-fill": ui.fill
  };
  helpers.setShadowRoot({ querySelectorAll: () => [], querySelector: (selector) => parts[selector] || null });
  return {
    w,
    doc: w.document,
    ui,
    aiRequests,
    reports,
    run: () => helpers.handleAiFillClick({ currentTarget: ui.fill })
  };
}

const ANSWERS = {
  "公司名称": "示例科技",
  "项目名称": "示例项目",
  "开始时间 - 年份": "2022",
  "开始时间 - 月份": "03",
  "结束时间 - 年份": "2024",
  "结束时间 - 月份": "06",
  "开始时间": "2022-03-01",
  "结束时间": "2024-06-30"
};

for (const withIds of [false, true]) {
  test(`#301 rebindFieldEntry rejects redrawn date controls whose shared question changed (withIds=${withIds})`, async (t) => {
    let redrawn = false;
    const p = fillPage(t, dateFormHtml("合同开始和结束时间", { withIds }), ANSWERS, {
      onMatch(w) {
        if (redrawn) return;
        redrawn = true;
        // 整张表单重画成新节点，同时把日期题目从「合同开始和结束时间」换成「培训开始和结束时间」。
        w.document.getElementById("apply").innerHTML = dateFormHtml("培训开始和结束时间", { withIds });
      }
    });
    const result = await p.run();
    assert.equal(redrawn, true);
    // 普通字段没有原题目，重画后照常找回并填写。
    assert.equal(p.doc.querySelector(".company").value, "示例科技");
    assert.equal(p.doc.querySelector(".project").value, "示例项目");
    // 换了题目的日期字段不能找回，旧答案不能写进新题。
    assert.deepEqual(
      [".sy", ".sm", ".ey", ".em", ".ps", ".pe"].map((sel) => p.doc.querySelector(sel).value),
      ["", "", "", "", "", ""]
    );
    assert.equal(result.filledCount, 2, JSON.stringify(result));
    // 原题目只给本地核对用，不能进入发给 AI 的消息、诊断或报告。
    assert.doesNotMatch(JSON.stringify(p.aiRequests), /合同开始和结束时间|培训开始和结束时间/);
    assert.doesNotMatch(p.ui.diag.value, /合同开始和结束时间|培训开始和结束时间/);
    assert.doesNotMatch(JSON.stringify(p.reports), /合同开始和结束时间|培训开始和结束时间/);
  });

  test(`#301 rebindFieldEntry still rebinds redrawn date controls when the shared question is unchanged (withIds=${withIds})`, async (t) => {
    let redrawn = false;
    const p = fillPage(t, dateFormHtml("合同开始和结束时间", { withIds }), ANSWERS, {
      onMatch(w) {
        if (redrawn) return;
        redrawn = true;
        // 整张表单重画成新节点，题目保持「合同开始和结束时间」不变。
        w.document.getElementById("apply").innerHTML = dateFormHtml("合同开始和结束时间", { withIds });
      }
    });
    const result = await p.run();
    assert.equal(redrawn, true);
    assert.equal(p.doc.querySelector(".company").value, "示例科技");
    assert.equal(p.doc.querySelector(".project").value, "示例项目");
    assert.deepEqual(
      [".sy", ".sm", ".ey", ".em", ".ps", ".pe"].map((sel) => p.doc.querySelector(sel).value),
      ["2022", "03", "2024", "06", "2022-03-01", "2024-06-30"]
    );
    assert.equal(result.filledCount, 8, JSON.stringify(result));
  });
}

// --- locateRecords（上传简历后网站解析重画表单时的改回流程） ---

const CONTENT = "%PDF-1.7\nRESUME-MARKER\n%%EOF";
const RESUME_FILE = {
  fileId: "66666666-6666-4666-8666-666666666611",
  kind: "resume",
  name: "简历.pdf",
  label: "",
  mime: "application/pdf",
  byteSize: Buffer.byteLength(CONTENT, "latin1"),
  sha256: crypto.createHash("sha256").update(Buffer.from(CONTENT, "latin1")).digest("hex"),
  isDefault: true,
  templateIds: [],
  updatedAt: "2026-11-03T08:00:00Z"
};

function fileInputs(w) {
  w.DataTransfer = class {
    constructor() { this.list = []; this.items = { add: (file) => this.list.push(file) }; }
    get files() { return Object.assign([...this.list], { item: (index) => this.list[index] }); }
  };
  const picked = new WeakMap();
  Object.defineProperty(w.HTMLInputElement.prototype, "files", {
    configurable: true,
    get() { return this.type === "file" ? picked.get(this) || [] : null; },
    set(value) { picked.set(this, value); }
  });
}

function uploadClock() {
  let time = 0;
  const tasks = [];
  return {
    now: () => time,
    sleep: async (ms) => {
      time += ms;
      for (const task of tasks.filter((item) => item.at <= time)) {
        tasks.splice(tasks.indexOf(task), 1);
        task.run();
      }
      await settle();
    },
    after: (delay, run) => tasks.push({ at: time + delay, run }),
    trusted: (event) => event.byUser === true
  };
}

const UPLOAD_HTML = `<div class="ant-form-item"><div class="ant-form-item-label"><label title="简历附件">简历附件</label></div>
  <div class="ant-form-item-control"><span class="ant-upload-wrapper">
    <div class="ant-upload ant-upload-select"><span class="ant-upload" role="button"><input id="resume" type="file" accept=".pdf" style="display:none"><button type="button">上传文件</button></span></div>
    <div class="ant-upload-list ant-upload-list-text"></div></span></div></div>`;

function uploadDateBody(question) {
  return `${UPLOAD_HTML}
    <div id="fields">
      <h3>工作经历</h3>
      <div class="el-form-item"><label class="el-form-item__label">公司名称</label>
        <div class="el-form-item__content"><input class="company" value=""></div></div>
      <div class="range">
        <div class="text">${question}</div>
        ${selectHtml("年", ["2022", "2023", "2024"], 'class="sy"')}
        ${selectHtml("月", ["03", "06", "09"], 'class="sm"')}
        <span>至</span>
        ${selectHtml("年", ["2022", "2023", "2024"], 'class="ey"')}
        ${selectHtml("月", ["03", "06", "09"], 'class="em"')}
      </div>
    </div>`;
}

async function uploadPage(t, body) {
  const { createUploadGrants, handleUploadMessage } = await import("../extension/link/upload-grants.mjs");
  const url = "https://jobs.example.test/apply";
  const dom = new JSDOM(`<!doctype html><html><body><form id="apply">${body}</form></body></html>`,
    { runScripts: "outside-only", pretendToBeVisual: true, url });
  const w = dom.window;
  t.after(() => w.close());
  layout(w);
  fileInputs(w);
  Object.defineProperty(w.document, "readyState", { get: () => "loading", configurable: true });
  const listen = w.document.addEventListener.bind(w.document);
  w.document.addEventListener = (type, ...rest) => (type === "DOMContentLoaded" ? undefined : listen(type, ...rest));
  w.__RESUME_PRO_TEST__ = true;
  w.confirm = () => true;
  const data = {
    templates: [{ id: "t", name: "虚构模板", fieldCount: 1 }],
    activeTemplate: { id: "t", name: "虚构模板", groups: [{ name: "工作经历", fields: [{ key: "公司名称", value: "示例科技" }] }] },
    profile: { values: {}, family: [], custom: [] },
    profileRevision: 0
  };
  const grants = createUploadGrants();
  const desktop = {
    list: async () => ({ status: "ok", files: [RESUME_FILE] }),
    fetch: async (file) => ({
      status: "ok",
      name: file.name,
      mime: file.mime,
      byteSize: file.byteSize,
      sha256: file.sha256,
      bytesBase64: Buffer.from(CONTENT, "latin1").toString("base64")
    })
  };
  const api = {
    runtime: { id: "test-extension", getURL: (file) => `chrome-extension://test-extension/${file}` },
    tabs: { get: async () => ({ url: w.location.href }), onUpdated: { addListener() {} } }
  };
  const background = (message) => new Promise((resolve) => {
    const kept = handleUploadMessage({ api, grants, files: desktop, slots: SLOTS }, message,
      { id: "test-extension", tab: { id: 9 }, frameId: 0, url }, resolve);
    if (kept === null) resolve({});
  });
  w.chrome = {
    runtime: {
      id: "test-extension",
      getURL: (file) => `chrome-extension://test-extension/${file}`,
      getManifest: () => ({ version: "0.5.0" }),
      onMessage: { addListener(listener) { w.__panel = listener; } },
      sendMessage: async (message) => {
        if (message.type === "DESKTOP_RESUME_READ") return { status: "ok", data };
        if (["ENSURE_AI_HOST", "AI_HOST_READY"].includes(message.type)) return { ready: true };
        if (message.type === "AI_FILL") return { success: true, matches: [] };
        if (String(message.type).startsWith("DESKTOP_RESUME_FILE")) return background(message);
        return {};
      }
    },
    storage: {
      local: { get: async () => ({}), set: async () => {} },
      session: { get: async () => ({}), set: async () => {} },
      onChanged: { addListener() {} }
    }
  };
  for (const file of SCRIPTS) w.eval(fs.readFileSync(path.join(ROOT, file), "utf8"));
  const ui = {
    status: { textContent: "", className: "" },
    diag: { value: "" },
    cancel: { hidden: true, disabled: false, onclick: null },
    hint: { hidden: true, textContent: "" },
    fill: { disabled: false, textContent: "" }
  };
  ui.status.classList = { contains: (name) => String(ui.status.className).split(/\s+/).includes(name) };
  const parts = {
    "#resume-pro-status": ui.status,
    "#resume-pro-diagnostics": { hidden: true, open: false, querySelector: () => ui.diag },
    "#resume-pro-diagnostics-text": ui.diag,
    "#resume-pro-cancel-fill": ui.cancel,
    "#resume-pro-wait-hint": ui.hint,
    "#resume-pro-ai-fill": ui.fill
  };
  const hooks = w.ResumeProHighlightTest;
  hooks.setShadowRoot({ querySelectorAll: () => [], querySelector: (selector) => parts[selector] || null });
  hooks.setTextCommitWaitMs(0);
  const fills = [];
  ui.fill.click = () => { fills.push(hooks.handleAiFillClick({ currentTarget: ui.fill })); };
  const time = uploadClock();
  hooks.setUploadClock(time);
  const send = (message) => new Promise((resolve) => {
    const keep = w.__panel(JSON.parse(JSON.stringify(message)), { id: "test-extension" },
      (reply) => resolve(reply === undefined ? undefined : JSON.parse(JSON.stringify(reply))));
    if (!keep) setImmediate(() => resolve(undefined));
  });
  const status = () => send({ type: "RESUME_PANEL_STATUS" });
  const confirm = async () => {
    const offer = (await status()).upload;
    assert.equal(offer?.phase, "offer");
    const chosen = offer.slots.filter((slot) => slot.fileId).map((slot) => ({ slot: slot.id, fileId: slot.fileId }));
    grants.grant(9, w.location.href, `${offer.epoch}:${offer.version}`, [{ fileId: RESUME_FILE.fileId, sha256: RESUME_FILE.sha256 }]);
    return send({ type: "RESUME_PANEL_UPLOAD", action: "confirm", version: offer.version, epoch: offer.epoch, choices: chosen });
  };
  const finished = async () => {
    for (let i = 0; i < 2000; i += 1) {
      const snap = await status();
      if (snap.upload?.phase !== "running" && !snap.busy) return snap;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error("upload did not finish");
  };
  return { w, doc: w.document, time, fills, send, status, confirm, finished };
}

for (const nextQuestion of ["培训开始和结束时间", "合同开始和结束时间"]) {
  test(`#301 locateRecords during upload parse redraw ${nextQuestion === "合同开始和结束时间" ? "restores unchanged" : "skips changed"} date question`, async (t) => {
    const p = await uploadPage(t, uploadDateBody("合同开始和结束时间"));
    // 传简历之前，用户已经填了普通字段「公司名称」和「合同开始和结束时间」的开始年月。
    p.doc.querySelector(".company").value = "用户原填公司";
    p.doc.querySelector(".sy").value = "2022";
    p.doc.querySelector(".sm").value = "03";
    p.doc.getElementById("resume").addEventListener("change", (event) => {
      const name = event.target.files?.[0]?.name || "";
      const list = event.target.closest(".ant-upload-wrapper")?.querySelector(".ant-upload-list");
      if (list) list.innerHTML = `<div class="ant-upload-list-item ant-upload-list-item-done">${name}</div>`;
      // 传上简历 0.6 秒后，网站把表单重画成新节点并清空内容；视用例保持或更换日期原题目。
      p.time.after(600, () => {
        p.doc.getElementById("fields").innerHTML = `<h3>工作经历</h3>
          <div class="el-form-item"><label class="el-form-item__label">公司名称</label>
            <div class="el-form-item__content"><input class="company" value=""></div></div>
          <div class="range">
            <div class="text">${nextQuestion}</div>
            ${selectHtml("年", ["2022", "2023", "2024"], 'class="sy"')}
            ${selectHtml("月", ["03", "06", "09"], 'class="sm"')}
            <span>至</span>
            ${selectHtml("年", ["2022", "2023", "2024"], 'class="ey"')}
            ${selectHtml("月", ["03", "06", "09"], 'class="em"')}
          </div>`;
      });
    });
    await p.send({ type: "RESUME_PANEL_FILL" });
    await p.confirm();
    const done = await within(p.finished(), 10000);
    await Promise.all(p.fills);
    // 普通字段「公司名称」没有原题目，两种情况下都照常找回并改回。
    assert.equal(p.doc.querySelector(".company").value, "用户原填公司");
    if (nextQuestion === "合同开始和结束时间") {
      // 题目没变：照常找回并改回原来选的 2022 / 03。
      assert.equal(p.doc.querySelector(".sy").value, "2022");
      assert.equal(p.doc.querySelector(".sm").value, "03");
    } else {
      // 题目换成了「培训开始和结束时间」：locateRecords 找不到，不能把旧答案写进新题。
      assert.equal(p.doc.querySelector(".sy").value, "");
      assert.equal(p.doc.querySelector(".sm").value, "");
      assert.ok(done.upload.lines.some((line) => line.includes("开始时间 - 年份")), done.upload.lines.join(" | "));
    }
  });
}

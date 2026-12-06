// #225 前置动作：真实的页面大纲 + 说明书校验 + page-actions 执行器，在 jsdom 合成页面上验证：
// 预览不点击；确认后逐个点击、等页面安静、核对确实出现新的输入框；目标被替换、文字变成禁止词、
// 没有变化、一直在变、页面改掉已有内容、停止和换页都立即停下，后面的动作一律不做。
const test = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");
const fieldScan = require("../extension/field-scan.js");
const outline = require("../extension/page-outline.js");
const deep = require("../extension/deep-analysis.js");
const agent = require("../extension/form-agent.js");
const actions = require("../extension/page-actions.js");

const isVisible = (el) => el.isConnected && !el.closest("[hidden], [style*='display: none'], [style*='display:none']");
const FAST = { quietMs: 40, maxMs: 400, pollMs: 5 };

function viewPage() {
  const dom = new JSDOM(`<!doctype html><body>
    <section id="basic"><h2>基本信息</h2><button type="button" id="edit-basic">编辑</button>
      <dl id="basic-view"><dt>姓名</dt><dd>林测试</dd><dt>现居城市</dt><dd>杭州</dd></dl></section>
    <section id="intent"><h2>求职意向</h2><button type="button" id="edit-intent">编辑</button>
      <label>期望城市<input id="city" value="上海"></label></section>
    <section id="more"><h2>自我评价</h2><a href="#" id="expand">展开</a><div id="more-body" hidden><textarea id="about"></textarea></div></section>
    <footer><a href="/resume/edit" id="leave">修改</a><button type="button" id="save">保存</button><button type="submit" id="submit">提交</button></footer>
  </body>`, { url: "https://jobs.example.test/resume" });
  const doc = dom.window.document;
  const clicks = [];
  doc.addEventListener("click", (event) => clicks.push(event.target.id || event.target.textContent), true);
  // 点「编辑」：查看态的文字换成输入框（网页常见的做法：整块重画）。
  doc.getElementById("edit-basic").addEventListener("click", () => {
    setTimeout(() => {
      doc.getElementById("basic-view").outerHTML = `<div id="basic-form"><label>姓名<input id="name"></label><label>现居城市<input id="home"></label></div>`;
    }, 20);
  });
  doc.getElementById("expand").addEventListener("click", () => { doc.getElementById("more-body").hidden = false; });
  return { dom, doc, clicks };
}

function analyse(doc, spec) {
  const built = outline.build(doc, { isVisible, fieldScan, resumeValues: ["林测试", "杭州"] });
  const refOf = (el) => [...built.nodes.entries()].find(([, node]) => node.element === el)?.[0];
  const resolve = (value) => (typeof value === "string" ? value : refOf(value));
  const raw = {
    pageState: spec.pageState || "viewing",
    preActions: (spec.preActions || []).map((action) => ({ ...action, ref: resolve(action.ref) })),
    sections: (spec.sections || []).map((section) => ({ ...section, addRef: resolve(section.addRef), rowRefs: (section.rowRefs || []).map(resolve) })),
    fields: []
  };
  const checked = deep.validateSpec(raw, { nodes: built.nodes, refs: new Set(built.parts.flatMap((part) => part.refs)), redact: built.redact });
  return { built, checked, refOf };
}

function plan(doc, built, spec, templateFields = [], extra = {}) {
  return actions.buildPlan({ spec, nodes: built.nodes, titles: built.titles, redact: built.redact, templateFields, formAgent: agent,
    deep, describe: outline.describeButton, isVisible, doc, timing: { add: { maxMs: 400, settleMs: 40, pollMs: 5 } }, ...extra });
}

function run(doc, built, planned, { stopped = () => "", onProgress } = {}) {
  return actions.executePlan(planned, { doc, deep, describe: outline.describeButton, isVisible, formAgent: agent, stopped, onProgress, timing: FAST });
}

function campusGroup(id, title) {
  return `<div id="${id}" class="group-part-container">
    <div class="group-part-title"><div class="text-part"><span class="label-text">${title}</span></div>
    <div class="op-text-wrapper"><div class="edit-part" style="cursor:pointer"><span>添加</span></div></div></div>
    </div>`;
}

test("BOSS empty work section shares the deep and assisted plan without relying on the model to list it", async t => {
  const dom = new JSDOM(`<form class="ui-form"><div class="render-map-container">
    ${campusGroup("work", "工作/实习经历")}${campusGroup("language", "语言能力")}</div>
    <section><h2>工作经历</h2><button type="button" id="other-work">新增工作经历</button></section></form>`,
  { url: "https://xiaoyuan.zhipin.com/volunteer/index" });
  t.after(() => dom.window.close());
  dom.window.HTMLElement.prototype.getClientRects = function () { return this.hidden ? [] : [{}]; };
  const doc = dom.window.document;
  const work = doc.getElementById("work");
  let clicks = 0;
  work.querySelector(".edit-part").addEventListener("click", () => {
    clicks++;
    const title = work.querySelector(".label-text");
    title.replaceWith(title.cloneNode(true));
    work.insertAdjacentHTML("beforeend", `<div class="group-part-item" data-group-id="WORK" data-part-id="${clicks}"><input></div>`);
  });
  doc.querySelector("#language .edit-part").addEventListener("click", () => assert.fail("must not add a language row"));
  const template = [
    { group: "工作经历", key: "工作1公司", value: "甲公司" },
    { group: "实习经历", key: "实习１－公司", value: "乙公司" }
  ];
  const { built, checked } = analyse(doc, { pageState: "editing" });
  assert.equal(checked.ok, true, checked.reason);
  assert.match(built.parts[0].text, /\[区块\] 工作\/实习经历\s+e\d+ button "添加"/);
  const planned = plan(doc, built, checked.spec, template);
  assert.equal(planned.items.length, 1);
  assert.equal(planned.items[0].element, work.querySelector(".edit-part"));
  assert.equal(planned.items[0].count, 2);
  assert.equal(clicks, 0);
  const initial = agent.collect(doc, template);
  assert.equal(initial.candidates.length, 1);
  assert.equal(initial.candidates[0].current, 0);
  assert.equal(initial.candidates[0].target, 2);
  assert.equal(initial.refs.get(initial.candidates[0].id).button, work.querySelector(".edit-part"));
  const result = await run(doc, built, planned);
  assert.equal(result.ok, true, result.message);
  assert.equal(result.done.add, 2);
  assert.deepEqual(result.scopes, Array.from(work.querySelectorAll(".group-part-item")));
  assert.equal(agent.collect(doc, template).candidates.length, 0);
  assert.equal(plan(doc, built, checked.spec, template).items.length, 0);
  const first = result.scopes[0];
  first.querySelector("input").value = "已填的工作单位";
  result.scopes[1].remove();
  const assisted = agent.collect(doc, template);
  assert.equal(assisted.candidates[0].current, 1);
  assisted.refs.get(assisted.candidates[0].id).timing = { settleMs: 30, pollMs: 5 };
  const again = await agent.execute([{ id: assisted.candidates[0].id, count: 1 }], assisted);
  assert.equal(again.added, 1);
  assert.equal(first.querySelector("input").value, "已填的工作单位");
  assert.equal(agent.collect(doc, template).candidates.length, 0);
  work.querySelector(".label-text").textContent = "工作经历";
  work.querySelectorAll(".group-part-item").forEach(row => row.remove());
  const internshipOnly = template.slice(1);
  assert.equal(agent.collect(doc, internshipOnly).candidates.length, 0);
  assert.equal(plan(doc, built, checked.spec, internshipOnly).items.length, 0);
});

test("BOSS plans separate work and internship sections, while duplicate internship sections are ambiguous", async t => {
  const dom = new JSDOM(`<form class="ui-form"><div class="render-map-container">
    ${campusGroup("work", "工作经历")}${campusGroup("internship", "实习经历")}</div></form>`,
  { url: "https://xiaoyuan.zhipin.com/volunteer/index" });
  t.after(() => dom.window.close());
  dom.window.HTMLElement.prototype.getClientRects = () => [{}];
  const doc = dom.window.document;
  const clicks = [];
  for (const id of ["work", "internship"]) {
    const section = doc.getElementById(id);
    section.querySelector(".edit-part").addEventListener("click", () => {
      clicks.push(id);
      section.insertAdjacentHTML("beforeend", `<div class="group-part-item" data-group-id="${id}" data-part-id="1"><input></div>`);
    });
  }
  const template = [
    { group: "工作经历", key: "工作1公司", value: "甲公司" },
    { group: "实习经历", key: "实习1公司", value: "乙公司" }
  ];
  const { built, checked } = analyse(doc, { pageState: "editing" });
  const expected = ["work", "internship"];
  assert.deepEqual(agent.collect(doc, template).candidates.map(item => item.domain), expected);
  const planned = plan(doc, built, checked.spec, template);
  assert.deepEqual(planned.items.map(item => item.domain), expected);
  assert.deepEqual(clicks, []);
  const result = await run(doc, built, planned);
  assert.equal(result.ok, true, result.message);
  assert.deepEqual(clicks, expected);
  assert.deepEqual(result.scopes.map(row => row.parentElement.id), expected);
  assert.equal(agent.collect(doc, template).candidates.length, 0);
  doc.querySelector(".render-map-container").insertAdjacentHTML("beforeend", campusGroup("duplicate", "实习经历"));
  const duplicate = agent.collect(doc, template);
  assert.equal(duplicate.candidates.length, 0);
  assert.deepEqual(duplicate.problems, [{ domain: "internship", reason: "ambiguous" }]);
});

test("the preview names each target as 区块：按钮 and clicks nothing; cross-page edits are only offered as manual steps", () => {
  const { doc, clicks } = viewPage();
  const { built, checked } = analyse(doc, { preActions: [
    { ref: doc.getElementById("edit-basic"), kind: "edit" },
    { ref: doc.getElementById("leave"), kind: "edit" }] });
  assert.equal(checked.ok, true, "a cross-page 修改 does not void the spec (#224 rule)");
  const planned = plan(doc, built, checked.spec);
  assert.deepEqual(planned.items.map((item) => item.label), ["基本信息：编辑"]);
  assert.equal(planned.manual.length, 1);
  assert.match(planned.manual[0], /可能会打开新页面，请手动点击/);
  assert.deepEqual(clicks, [], "building the preview never clicks");
});

test("forbidden words, submit buttons and cross-site links never reach a plan", () => {
  const { doc } = viewPage();
  doc.body.insertAdjacentHTML("beforeend", `<a href="https://elsewhere.example/edit" id="far">编辑</a>`);
  for (const id of ["save", "submit", "far"]) {
    const { checked } = analyse(doc, { preActions: [{ ref: doc.getElementById(id), kind: "edit" }] });
    assert.equal(checked.ok, false, id);
    assert.equal(checked.reason, "forbidden_action", id);
  }
});

test("the live check refuses targets that became unsafe: disabled, hidden, new window, forbidden text, submit", () => {
  const { doc } = viewPage();
  const ctx = { deep, describe: outline.describeButton, isVisible, doc };
  const edit = doc.getElementById("edit-basic");
  assert.equal(actions.targetAllowed(edit, "edit", ctx), true);
  edit.disabled = true;
  assert.equal(actions.targetAllowed(edit, "edit", ctx), false);
  edit.disabled = false;
  edit.setAttribute("aria-disabled", "true");
  assert.equal(actions.targetAllowed(edit, "edit", ctx), false);
  edit.removeAttribute("aria-disabled");
  edit.textContent = "删除";
  assert.equal(actions.targetAllowed(edit, "edit", ctx), false);
  edit.textContent = "编辑";
  edit.setAttribute("type", "submit");
  doc.getElementById("basic").insertAdjacentHTML("afterbegin", "<form id='f'></form>");
  doc.getElementById("f").append(edit);
  assert.equal(actions.targetAllowed(edit, "edit", ctx), false);
  const expand = doc.getElementById("expand");
  expand.setAttribute("target", "_blank");
  assert.equal(actions.targetAllowed(expand, "expand", ctx), false);
  expand.removeAttribute("target");
  doc.getElementById("more").hidden = true;
  assert.equal(actions.targetAllowed(expand, "expand", ctx), false);
  assert.equal(actions.targetAllowed(edit.cloneNode(true), "edit", ctx), false, "a detached copy is not the target");
});

test("confirmed edit: one click, wait until the page settles and new inputs exist, keep existing values", async () => {
  const { doc, clicks } = viewPage();
  const { built, checked } = analyse(doc, { preActions: [{ ref: doc.getElementById("edit-basic"), kind: "edit" }] });
  const planned = plan(doc, built, checked.spec);
  const progress = [];
  const result = await run(doc, built, planned, { onProgress: (step) => progress.push(step) });
  assert.equal(result.ok, true, result.code);
  assert.deepEqual(result.done, { edit: 1, expand: 0, add: 0 });
  assert.deepEqual(clicks, ["edit-basic"]);
  assert.ok(doc.getElementById("name"), "the edit form is there");
  assert.equal(doc.getElementById("city").value, "上海", "an existing value is untouched");
  assert.deepEqual(progress.map((step) => [step.index, step.total, step.label]), [[1, 1, "基本信息：编辑"]]);
});

test("expand reveals hidden inputs; a 「#」 link never changes the address", async () => {
  const { dom, doc } = viewPage();
  const { built, checked } = analyse(doc, { preActions: [{ ref: doc.getElementById("expand"), kind: "expand" }] });
  const planned = plan(doc, built, checked.spec);
  let prevented = null;
  doc.getElementById("expand").addEventListener("click", (event) => { prevented = event.defaultPrevented; });
  const result = await run(doc, built, planned);
  assert.equal(result.ok, true, result.code);
  assert.equal(prevented, true);
  assert.equal(dom.window.location.href, "https://jobs.example.test/resume");
});

test("a click that changes nothing stops the run; later actions are not clicked", async () => {
  const { doc, clicks } = viewPage();
  const { built, checked } = analyse(doc, { preActions: [
    { ref: doc.getElementById("edit-intent"), kind: "edit" },
    { ref: doc.getElementById("edit-basic"), kind: "edit" }] });
  const result = await run(doc, built, plan(doc, built, checked.spec));
  assert.equal(result.ok, false);
  assert.equal(result.code, "no_change");
  assert.deepEqual(clicks, ["edit-intent"], "no second click after a click that did nothing");
});

test("a page that keeps changing without new inputs times out and stops", async () => {
  const { doc, dom, clicks } = viewPage();
  const button = doc.getElementById("edit-intent");
  let timer = null;
  button.addEventListener("click", () => { timer = dom.window.setInterval(() => doc.body.toggleAttribute("data-busy"), 10); });
  const { built, checked } = analyse(doc, { preActions: [{ ref: button, kind: "edit" }, { ref: doc.getElementById("edit-basic"), kind: "edit" }] });
  const result = await run(doc, built, plan(doc, built, checked.spec));
  dom.window.clearInterval(timer);
  assert.equal(result.code, "timeout");
  assert.deepEqual(clicks, ["edit-intent"]);
});

test("a confirmed plan does not act on a replaced button or one whose text became a forbidden word", async () => {
  for (const change of ["replace", "rename"]) {
    const { doc, clicks } = viewPage();
    const button = doc.getElementById("edit-basic");
    const { built, checked } = analyse(doc, { preActions: [{ ref: button, kind: "edit" }] });
    const planned = plan(doc, built, checked.spec);
    if (change === "replace") button.replaceWith(button.cloneNode(true));
    else button.textContent = "删除";
    const result = await run(doc, built, planned);
    assert.equal(result.code, "target_changed", change);
    assert.deepEqual(clicks, [], `${change}: nothing is clicked`);
  }
});

test("a later target that changes after the first click stops before it is clicked", async () => {
  const { doc, clicks } = viewPage();
  const second = doc.getElementById("expand");
  doc.getElementById("edit-basic").addEventListener("click", () => setTimeout(() => { second.textContent = "提交"; }, 5));
  const { built, checked } = analyse(doc, { preActions: [{ ref: doc.getElementById("edit-basic"), kind: "edit" }, { ref: second, kind: "expand" }] });
  const result = await run(doc, built, plan(doc, built, checked.spec));
  assert.equal(result.code, "target_changed");
  assert.deepEqual(result.done, { edit: 1, expand: 0, add: 0 });
  assert.deepEqual(clicks, ["edit-basic"]);
});

test("stop and address changes end the run at once: during the wait and before the next click", async () => {
  for (const reason of ["stopped", "navigated"]) {
    const { doc, clicks } = viewPage();
    const { built, checked } = analyse(doc, { preActions: [{ ref: doc.getElementById("edit-basic"), kind: "edit" }, { ref: doc.getElementById("expand"), kind: "expand" }] });
    let flag = "";
    doc.getElementById("edit-basic").addEventListener("click", () => { flag = reason; });
    const result = await run(doc, built, plan(doc, built, checked.spec), { stopped: () => flag });
    assert.equal(result.code, reason);
    assert.deepEqual(clicks, ["edit-basic"], `${reason}: the second action is never clicked`);
  }
});

test("a click that rewrites a field the page already had stops the run", async () => {
  const { doc } = viewPage();
  doc.getElementById("edit-intent").addEventListener("click", () => {
    doc.getElementById("city").value = "北京";
    doc.getElementById("intent").insertAdjacentHTML("beforeend", "<input id='extra'>");
  });
  const { built, checked } = analyse(doc, { preActions: [{ ref: doc.getElementById("edit-intent"), kind: "edit" }] });
  const result = await run(doc, built, plan(doc, built, checked.spec));
  assert.equal(result.code, "values_changed");
});

test("actions run one at a time: the second click waits for the first one's inputs to settle", async () => {
  const { doc, clicks } = viewPage();
  const log = [];
  doc.getElementById("edit-basic").addEventListener("click", () => log.push("click basic"));
  const observer = new doc.defaultView.MutationObserver(() => { if (doc.getElementById("name") && !log.includes("form")) log.push("form"); });
  observer.observe(doc.body, { childList: true, subtree: true });
  doc.getElementById("expand").addEventListener("click", () => log.push("click expand"));
  const { built, checked } = analyse(doc, { preActions: [{ ref: doc.getElementById("edit-basic"), kind: "edit" }, { ref: doc.getElementById("expand"), kind: "expand" }] });
  const result = await run(doc, built, plan(doc, built, checked.spec));
  observer.disconnect();
  assert.equal(result.ok, true, result.code);
  assert.deepEqual(log, ["click basic", "form", "click expand"]);
  assert.deepEqual(clicks, ["edit-basic", "expand"]);
});

test("more than five pre-actions void the spec, so nothing beyond five can ever be planned", () => {
  const { doc } = viewPage();
  for (let i = 0; i < 6; i++) doc.body.insertAdjacentHTML("beforeend", `<button type="button" id="e${i}">编辑</button>`);
  const { checked } = analyse(doc, { preActions: [0, 1, 2, 3, 4, 5].map((i) => ({ ref: doc.getElementById(`e${i}`), kind: "edit" })) });
  assert.equal(checked.ok, false);
  assert.equal(checked.reason, "too_many_actions");
});

test("the hover highlight restores the element's own inline outline, even an !important one", () => {
  const { doc } = viewPage();
  const button = doc.getElementById("edit-basic");
  button.style.setProperty("outline", "1px dotted red", "important");
  const light = actions.createHighlighter();
  light.show(button);
  assert.match(button.style.getPropertyValue("outline"), /3px solid/);
  light.clear();
  assert.equal(button.style.getPropertyValue("outline"), "1px dotted red");
  assert.equal(button.style.getPropertyPriority("outline"), "important");
  assert.equal(button.style.getPropertyValue("outline-offset"), "");
  assert.equal(light.active(), false);
});

// --- 北森类经历分组（#195）：div 布局，条目不用 fieldset，「＋ 添加」是带手形光标的 div ----------------------

const ROW = (title, n) => `<div class="sc-entry kQx"><div class="sc-entry-head">${title} ${n}<span class="sc-del" style="cursor:pointer">删除</span></div>
  <div class="ux-standard-form"><div class="fields-col"><div class="form-item"><label class="form-item__text">名称</label><input type="text" placeholder="请输入"></div></div>
  <div class="fields-col"><div class="form-item"><label class="form-item__text">开始时间</label><div class="bs-date-picker"><input type="text" readonly placeholder="请选择日期"></div></div></div>
  <div class="fields-col"><div class="form-item"><label class="form-item__text">描述</label><textarea placeholder="请输入"></textarea></div></div></div></div>`;

function beisenPage({ education = 1, work = 2, papers = 0 } = {}) {
  const section = (id, title, count) => `<div class="sc-sec eSN" id="${id}"><div class="sc-sec-title">${title}</div>
    <div class="sc-sec-body"><div class="sc-list">${Array.from({ length: count }, (_, i) => ROW(title, i + 1)).join("")}</div>
    <div class="sc-add" style="cursor:pointer" id="${id}-add"><i class="icon-plus"></i><span>＋ 添加</span></div></div></div>`;
  const dom = new JSDOM(`<!doctype html><body><div id="app">
    ${section("edu", "教育经历", education)}${section("work", "实习经历", work)}${section("papers", "论文/专著", papers)}
    <button type="button" id="save">保存</button></div></body>`, { url: "https://example.zhiye.test/apply" });
  const doc = dom.window.document;
  const clicks = [];
  const behaviour = { edu: "add", work: "add", papers: "add" };
  for (const id of ["edu", "work", "papers"]) {
    const title = doc.querySelector(`#${id} .sc-sec-title`).textContent;
    doc.getElementById(`${id}-add`).addEventListener("click", () => {
      clicks.push(id);
      const list = doc.querySelector(`#${id} .sc-list`);
      const mode = behaviour[id];
      setTimeout(() => {
        if (mode === "add" || mode === "change") list.insertAdjacentHTML("beforeend", ROW(title, list.children.length + 1));
        if (mode === "many") list.insertAdjacentHTML("beforeend", ROW(title, 8) + ROW(title, 9));
        if (mode === "change") list.querySelector("input").value = "网页改写";
        if (mode === "outside") doc.body.insertAdjacentHTML("beforeend", ROW(title, 1));
      }, 10);
    });
  }
  return { dom, doc, clicks, behaviour };
}

const firstInputs = (doc, id) => Array.from(doc.querySelectorAll(`#${id} .sc-entry`)).map((row) => row.querySelector("input"));
const records = (group, count, col = "名称") => Array.from({ length: count }, (_, i) => ({ group, key: `${group}${i + 1}${col}`, value: `虚构${group}${i + 1}` }));

function beisenSpec(doc, ids = ["edu", "work", "papers"]) {
  const domainOf = { edu: "education", work: "work", papers: "papers" };
  return { pageState: "editing", sections: ids.map((id) => ({ domain: domainOf[id], addRef: doc.getElementById(`${id}-add`), rowRefs: firstInputs(doc, id) })) };
}

test("the outline lists a Beisen-style 「＋ 添加」 div as a button; plain text with the same word is not a button", () => {
  const { doc } = beisenPage();
  doc.body.insertAdjacentHTML("beforeend", "<p>添加</p>");
  const built = outline.build(doc, { isVisible, fieldScan });
  const buttons = [...built.nodes.values()].filter((node) => node.type === "button");
  assert.deepEqual(buttons.filter((node) => /添加/.test(node.text)).map((node) => node.element.id), ["edu-add", "work-add", "papers-add"]);
  assert.ok(buttons.every((node) => node.element.tagName !== "P"));
  assert.match(built.parts[0].text, /button "＋ 添加"/);
});

test("Beisen-style groups: the plugin counts rows itself and previews 教育经历：添加 ×1 without clicking", () => {
  const { doc, clicks } = beisenPage();
  const { built, checked } = analyse(doc, beisenSpec(doc));
  assert.equal(checked.ok, true, JSON.stringify(checked));
  const template = [...records("教育经历", 2), ...records("实习经历", 2), ...records("论文", 1, "标题")];
  const planned = plan(doc, built, checked.spec, template);
  assert.deepEqual(planned.items.map((item) => item.label), ["论文：添加 ×1", "教育经历：添加 ×1"]);
  assert.deepEqual(planned.blocked, []);
  assert.deepEqual(clicks, []);
});

test("one click adds exactly one row per step; existing rows keep their values; new rows become the fill scopes", async () => {
  const { doc, clicks } = beisenPage();
  firstInputs(doc, "edu")[0].value = "虚构大学";
  const { built, checked } = analyse(doc, beisenSpec(doc));
  const planned = plan(doc, built, checked.spec, [...records("教育经历", 2), ...records("论文", 2, "标题")]);
  assert.deepEqual(planned.items.map((item) => item.label), ["论文：添加 ×2", "教育经历：添加 ×1"]);
  const result = await run(doc, built, planned);
  assert.equal(result.ok, true, `${result.code} ${result.message}`);
  assert.deepEqual(result.done, { edit: 0, expand: 0, add: 3 });
  assert.deepEqual(clicks, ["papers", "papers", "edu"]);
  assert.equal(doc.querySelectorAll("#papers .sc-entry").length, 2);
  assert.equal(doc.querySelectorAll("#edu .sc-entry").length, 2);
  assert.equal(firstInputs(doc, "edu")[0].value, "虚构大学");
  assert.equal(result.scopes.length, 3);
  // 填写范围只含新条目：原有的输入框不在任何一个范围里。
  const original = firstInputs(doc, "edu")[0];
  assert.ok(result.scopes.every((scope) => scope.querySelector("input") && !scope.contains(original)));
});

test("a group that already has two rows is counted from its sibling rows", async () => {
  const { doc, clicks } = beisenPage({ work: 2 });
  const { built, checked } = analyse(doc, beisenSpec(doc, ["work"]));
  const planned = plan(doc, built, checked.spec, records("实习经历", 3));
  assert.deepEqual(planned.items.map((item) => item.label), ["工作经历：添加 ×1"]);
  const result = await run(doc, built, planned);
  assert.equal(result.ok, true, result.message);
  assert.deepEqual(clicks, ["work"]);
});

test("rows the model left out make the group uncountable: no add, the user is told", () => {
  const { doc, clicks } = beisenPage({ work: 2 });
  const spec = beisenSpec(doc, ["work"]);
  spec.sections[0].rowRefs = spec.sections[0].rowRefs.slice(0, 1);
  const { built, checked } = analyse(doc, spec);
  const planned = plan(doc, built, checked.spec, records("实习经历", 3));
  assert.deepEqual(planned.items, []);
  assert.match(planned.blocked.join(), /工作经历在网页上的已有条目无法可靠计数/);
  assert.deepEqual(clicks, []);
});

test("two rows at once, no row, a row outside the group, or a rewritten field: stop, never click again, report what was added", async () => {
  const cases = [
    ["many", /一次新增了多个条目/, 2],
    ["none", /未确认出现新条目/, 0],
    ["outside", /未确认出现新条目/, 0],
    ["change", /改变了已有字段/, 1]
  ];
  for (const [mode, message, added] of cases) {
    const { doc, clicks, behaviour } = beisenPage({ education: 1 });
    behaviour.edu = mode;
    const { built, checked } = analyse(doc, beisenSpec(doc, ["edu"]));
    const planned = plan(doc, built, checked.spec, records("教育经历", 3));
    const result = await run(doc, built, planned);
    assert.equal(result.ok, false, mode);
    assert.equal(result.code, "add_failed", mode);
    assert.match(result.message, message, mode);
    assert.equal(result.done.add, added, mode);
    assert.deepEqual(clicks, ["edu"], `${mode}: only one click`);
  }
});

test("more than five rows in total: nothing is added and nothing is silently cut", () => {
  const { doc, clicks } = beisenPage({ education: 1, papers: 0 });
  const { built, checked } = analyse(doc, beisenSpec(doc, ["edu", "papers"]));
  const planned = plan(doc, built, checked.spec, [...records("教育经历", 4), ...records("论文", 3, "标题")]);
  assert.deepEqual(planned.items, []);
  assert.match(planned.blocked.join(), /需要新增 6 条，超过每次 5 条的上限/);
  assert.deepEqual(clicks, []);
});

test("two groups claiming the same experience type are ambiguous; with an edit in the same round, adds wait for the next analysis", () => {
  const { doc } = beisenPage();
  const spec = beisenSpec(doc, ["edu", "work"]);
  spec.sections[1].domain = "education";
  const { built, checked } = analyse(doc, spec);
  const planned = plan(doc, built, checked.spec, records("教育经历", 4));
  assert.deepEqual(planned.items, []);
  assert.match(planned.blocked.join(), /教育经历在网页上对应不止一个分组/);

  const view = beisenPage();
  view.doc.body.insertAdjacentHTML("afterbegin", `<section><h2>基本信息</h2><button type="button" id="edit">编辑</button></section>`);
  const both = { ...beisenSpec(view.doc, ["edu"]), preActions: [{ ref: view.doc.getElementById("edit"), kind: "edit" }] };
  const analysed = analyse(view.doc, both);
  const deferred = plan(view.doc, analysed.built, analysed.checked.spec, records("教育经历", 2));
  assert.deepEqual(deferred.items.map((item) => item.kind), ["edit"]);
  // #674 没有单独的深度分析按钮了：说的是侧栏结果里一定有的「重新分析」，不靠一键填写是否接着做。
  assert.match(deferred.blocked.join(), /完成后在侧栏点「重新分析」来新增/);
});

test("a spec that reuses one add button for two groups, or one row for two groups, is void", () => {
  const { doc } = beisenPage();
  const shared = beisenSpec(doc, ["edu", "work"]);
  shared.sections[1].addRef = shared.sections[0].addRef;
  assert.equal(analyse(doc, shared).checked.reason, "duplicate_ref");
  const rows = beisenSpec(doc, ["edu", "work"]);
  rows.sections[1].rowRefs = [...rows.sections[1].rowRefs, rows.sections[0].rowRefs[0]];
  assert.equal(analyse(doc, rows).checked.reason, "duplicate_ref");
});

test("a stop right after an add click still reports the row the page added", async () => {
  const { doc, clicks } = beisenPage({ education: 1 });
  const { built, checked } = analyse(doc, beisenSpec(doc, ["edu"]));
  const planned = plan(doc, built, checked.spec, records("教育经历", 3));
  let flag = "";
  doc.getElementById("edu-add").addEventListener("click", () => setTimeout(() => { flag = "stopped"; }, 25));
  const result = await run(doc, built, planned, { stopped: () => flag });
  assert.equal(result.code, "stopped");
  assert.equal(result.done.add, 1, "the row that appeared is counted, not hidden");
  assert.deepEqual(clicks, ["edu"]);
});

test("a group without input rows but with entries shown as text is not counted as empty", () => {
  const { doc, clicks } = beisenPage({ papers: 0 });
  doc.querySelector("#papers .sc-list").insertAdjacentHTML("beforeend",
    "<div class='view-entry'>基于虚构数据的表单识别研究 · 示例学报 · 2025 年第 3 期</div>");
  const { built, checked } = analyse(doc, beisenSpec(doc, ["papers"]));
  const planned = plan(doc, built, checked.spec, records("论文", 2, "标题"));
  assert.deepEqual(planned.items, []);
  assert.match(planned.blocked.join(), /论文在网页上的已有条目无法可靠计数/);
  assert.deepEqual(clicks, []);
});

// --- 北森真机结构（2026-10-13 kingfa.zhiye.com 只读采集的骨架，不含文字）：分组 = 标题 / 提示 / 列表；
// 列表里每条记录是 sc-AjmGg，「添加」按钮在最后一条记录里面；最后一条的样式变体是 dyvPlo，前面的是 ebfZZH。
// 点「添加」后网页在列表末尾插入新记录，旧按钮被移除，新的最后一条里重新画一个按钮。
const REAL_ROW = (n, last) => `<div class="sc-AjmGg ${last ? "dyvPlo" : "ebfZZH"}"><div class="sc-khQegj iIjjOi">
  ${["学校名称", "专业", "学历", "入学时间"].map((label) => `<div class="fields-col"><div class="form-item form-item--phoenix">
    <div class="form-item__title"><label class="form-item__text">${label}</label></div>
    <div class="form-item__content"><input type="text" placeholder="请输入"></div></div></div>`).join("")}</div>${last
    ? `<div class="sc-lbhJGD cUSWND" style="cursor:pointer"><div class="sc-iNGGcK bbODky"><svg><path></path></svg></div><span class="sc-jeraig YMZQf">添加教育经历</span></div>` : ""}</div>`;

function beisenRealPage(rows = 1, { duplicate = false } = {}) {
  const dom = new JSDOM(`<!doctype html><body><div class="sc-caiLqq oRfpp">
    <div class="sc-iAKWXU eSNZXI" id="base"><div class="sc-efQSVx eAPYIl">基本信息</div><div class="sc-cTAqQK hiShHd">
      <label>姓名<input type="text"></label></div></div>
    <div class="sc-iAKWXU eSNZXI" id="edu"><div class="sc-efQSVx eAPYIl">教育经历</div><div class="sc-cNKqjZ iKcdox">请从最高学历开始填写</div>
      <div class="sc-cTAqQK hiShHd">${Array.from({ length: rows }, (_, i) => REAL_ROW(i + 1, i === rows - 1)).join("")}</div></div>
  </div></body>`, { url: "https://example.zhiye.test/form" });
  const doc = dom.window.document;
  const clicks = [];
  const list = doc.querySelector("#edu .sc-cTAqQK");
  const bind = () => {
    const button = list.querySelector(".sc-lbhJGD");
    button.addEventListener("click", () => {
      clicks.push("add");
      setTimeout(() => {
        // 像 React 重画：旧的最后一条换成普通变体、去掉按钮，再追加一条带新按钮的最后一条。
        const last = list.lastElementChild;
        last.className = "sc-AjmGg ebfZZH";
        last.querySelector(".sc-lbhJGD").remove();
        list.insertAdjacentHTML("beforeend", REAL_ROW(list.children.length + 1, true));
        if (duplicate) list.lastElementChild.insertAdjacentHTML("beforeend", list.lastElementChild.querySelector(".sc-lbhJGD").outerHTML);
        bind();
      }, 15);
    });
  };
  bind();
  return { doc, clicks, list };
}

test("北森真机结构：按钮在最后一条记录里也能数清条目，逐条新增两条，旧按钮被换掉后找回同组唯一的新按钮", async () => {
  const { doc, clicks, list } = beisenRealPage(1);
  list.querySelector("input").value = "我自己填的";
  const spec = { pageState: "editing", sections: [{ domain: "education", addRef: list.querySelector(".sc-lbhJGD"), rowRefs: [list.querySelector("input")] }] };
  const { built, checked } = analyse(doc, spec);
  assert.equal(checked.ok, true, JSON.stringify(checked));
  const planned = plan(doc, built, checked.spec, records("教育经历", 3));
  assert.deepEqual(planned.items.map((item) => item.label), ["教育经历：添加 ×2"]);
  assert.deepEqual(planned.blocked, []);
  const result = await run(doc, built, planned);
  assert.equal(result.ok, true, `${result.code} ${result.message}`);
  assert.deepEqual(result.done, { edit: 0, expand: 0, add: 2 });
  assert.deepEqual(clicks, ["add", "add"]);
  assert.equal(list.children.length, 3);
  assert.equal(list.querySelector("input").value, "我自己填的", "the existing row keeps its value");
  assert.ok(doc.querySelector("#base input"), "other groups are untouched");
});

test("北森真机结构：已有两条时同样数得清；找回按钮时同组冒出两个一样的按钮就停下，不猜", async () => {
  const two = beisenRealPage(2);
  const rows = Array.from(two.list.children).map((row) => row.querySelector("input"));
  const analysed = analyse(two.doc, { pageState: "editing", sections: [{ domain: "education", addRef: two.list.querySelector(".sc-lbhJGD"), rowRefs: rows }] });
  const planned = plan(two.doc, analysed.built, analysed.checked.spec, records("教育经历", 3));
  assert.deepEqual(planned.items.map((item) => item.label), ["教育经历：添加 ×1"]);

  const dup = beisenRealPage(1, { duplicate: true });
  const spec = { pageState: "editing", sections: [{ domain: "education", addRef: dup.list.querySelector(".sc-lbhJGD"), rowRefs: [dup.list.querySelector("input")] }] };
  const { built, checked } = analyse(dup.doc, spec);
  const result = await run(dup.doc, built, plan(dup.doc, built, checked.spec, records("教育经历", 3)));
  assert.equal(result.code, "add_failed");
  assert.match(result.message, /新增按钮或分组已变化/);
  assert.equal(result.done.add, 1);
  assert.deepEqual(dup.clicks, ["add"], "no second click when the button is ambiguous");
});

test("progress counts real clicks: 「论文：添加 ×2」「教育经历：添加 ×1」 shows 1/3, 2/3, 3/3 — never 2/2 while a click is still to come", async () => {
  const { doc } = beisenPage({ education: 1, papers: 0 });
  const { built, checked } = analyse(doc, beisenSpec(doc, ["edu", "papers"]));
  const planned = plan(doc, built, checked.spec, [...records("教育经历", 2), ...records("论文", 2, "标题")]);
  const steps = [];
  const result = await run(doc, built, planned, { onProgress: (step) => steps.push(`${step.index}/${step.total}`) });
  assert.equal(result.ok, true, result.message);
  assert.deepEqual(steps, ["1/3", "2/3", "3/3"]);
});

test("a hidden template row with the same structure is not an entry; a visible one still makes the group uncountable", () => {
  for (const [hidden, expected] of [[true, ["教育经历：添加 ×1"]], [false, []]]) {
    const { doc, list } = beisenRealPage(2);
    list.insertAdjacentHTML("afterbegin", REAL_ROW(0, false).replace('class="sc-AjmGg ebfZZH"', `class="sc-AjmGg ebfZZH"${hidden ? ' style="display:none"' : ""}`)
      .replace(/<input type="text" placeholder="请输入">/g, "<span>—</span>"));
    const rows = Array.from(list.children).slice(1).map((row) => row.querySelector("input"));
    const { built, checked } = analyse(doc, { pageState: "editing", sections: [{ domain: "education", addRef: list.querySelector(".sc-lbhJGD"), rowRefs: rows }] });
    const planned = plan(doc, built, checked.spec, records("教育经历", 3));
    assert.deepEqual(planned.items.map((item) => item.label), expected, `hidden=${hidden}`);
  }
});

// #301 飞书招聘：实习经历默认勾着「没有实习经历」。取消勾选只让那一组冒出输入框，同一轮里教育经历照常新增，
// 不再要用户先取消勾选、再点一次深度分析才加教育经历。
test("#301 unchecking a '没有实习经历' switch and adding education happen in the same confirmed plan", async () => {
  const { dom, doc, clicks } = beisenPage({ education: 1, work: 0 });
  doc.getElementById("work").outerHTML = `<div class="sc-sec" id="intern"><div class="sc-sec-title">实习经历</div>
    <label class="none"><input type="checkbox" checked><span>没有实习经历</span></label><div class="sc-list"></div></div>`;
  const box = doc.querySelector("#intern input");
  box.addEventListener("change", () => { if (!box.checked) doc.querySelector("#intern .sc-list").insertAdjacentHTML("beforeend", ROW("实习经历", 1)); });
  const { built, checked } = analyse(doc, beisenSpec(doc, ["edu"]));
  assert.equal(checked.ok, true, JSON.stringify(checked));
  const template = [...records("教育经历", 2), ...records("实习经历", 1, "公司")];
  const planned = plan(doc, built, checked.spec, template);
  assert.deepEqual(planned.items.map((item) => item.label), ["取消勾选「没有实习经历」", "教育经历：添加 ×1"]);
  assert.deepEqual(planned.blocked, []);
  const result = await run(doc, built, planned);
  assert.equal(result.ok, true, `${result.code} ${result.message}`);
  assert.deepEqual(result.done, { edit: 0, expand: 1, add: 1 });
  assert.equal(box.checked, false);
  assert.deepEqual(clicks, ["edu"]);
  assert.equal(doc.querySelectorAll("#edu .sc-entry").length, 2);
  dom.window.close();
});

// #301 实习经历两段：取消勾选后网页给出一张空白条目和「添加」，同一步里接着补到两条，不用再分析一次。
test("#301 after unchecking '没有实习经历' the group's own add button fills it up to the resume's count in the same step", async () => {
  const { dom, doc, clicks } = beisenPage({ education: 1, work: 0 });
  doc.getElementById("work").outerHTML = `<div class="sc-sec" id="intern"><div class="sc-sec-title">实习经历</div>
    <div class="sc-sec-body"><label class="none"><input type="checkbox" checked><span>没有实习经历</span></label><div class="sc-list"></div></div></div>`;
  const box = doc.querySelector("#intern input");
  const body = doc.querySelector("#intern .sc-sec-body");
  box.addEventListener("change", () => {
    if (box.checked) return;
    body.querySelector(".sc-list").insertAdjacentHTML("beforeend", ROW("实习经历", 1));
    body.insertAdjacentHTML("beforeend", `<div class="sc-add" style="cursor:pointer" id="intern-add"><span>＋ 添加</span></div>`);
    doc.getElementById("intern-add").addEventListener("click", () => {
      clicks.push("intern");
      setTimeout(() => body.querySelector(".sc-list").insertAdjacentHTML("beforeend", ROW("实习经历", 2)), 10);
    });
  });
  const { built, checked } = analyse(doc, beisenSpec(doc, ["edu"]));
  assert.equal(checked.ok, true, JSON.stringify(checked));
  const template = [...records("教育经历", 2), ...records("实习经历", 2, "公司")];
  const planned = plan(doc, built, checked.spec, template);
  assert.deepEqual(planned.items.map((item) => item.label), ["取消勾选「没有实习经历」，再把实习经历补到 2 条", "教育经历：添加 ×1"]);
  const result = await run(doc, built, planned);
  assert.equal(result.ok, true, `${result.code} ${result.message}`);
  // 两处新增都算上：取消勾选后补的实习一条、教育经历一条。
  assert.deepEqual(result.done, { edit: 0, expand: 1, add: 2 });
  assert.deepEqual(clicks, ["intern", "edu"]);
  assert.equal(doc.querySelectorAll("#intern .sc-entry").length, 2);
  assert.equal(doc.querySelectorAll("#edu .sc-entry").length, 2);
  assert.equal(result.scopes.length, 2);
  dom.window.close();
});

// #539 审查：取消勾选只是勾选状态变了，新卡片和「添加」可能等一会儿才画出来。补条目先多等一会儿，不能当成「没有」。
function internPage({ delay = 0, addButton = true, row = true, interns = 2 } = {}) {
  const page = beisenPage({ education: 1, work: 0 });
  const { doc, clicks } = page;
  doc.getElementById("work").outerHTML = `<div class="sc-sec" id="intern"><div class="sc-sec-title">实习经历</div>
    <div class="sc-sec-body"><label class="none"><input type="checkbox" checked><span>没有实习经历</span></label><div class="sc-list"></div></div></div>`;
  const box = doc.querySelector("#intern input");
  const body = doc.querySelector("#intern .sc-sec-body");
  box.addEventListener("change", () => {
    if (box.checked || !row) return;
    const render = () => {
      body.querySelector(".sc-list").insertAdjacentHTML("beforeend", ROW("实习经历", 1));
      if (!addButton) return;
      body.insertAdjacentHTML("beforeend", `<div class="sc-add" style="cursor:pointer" id="intern-add"><span>＋ 添加</span></div>`);
      doc.getElementById("intern-add").addEventListener("click", () => {
        clicks.push("intern");
        setTimeout(() => body.querySelector(".sc-list").insertAdjacentHTML("beforeend", ROW("实习经历", 2)), 10);
      });
    };
    if (delay) setTimeout(render, delay); else render();
  });
  const { built, checked } = analyse(doc, beisenSpec(doc, ["edu"]));
  assert.equal(checked.ok, true, JSON.stringify(checked));
  const template = [...records("教育经历", 2), ...records("实习经历", interns, "公司")];
  return { ...page, planned: plan(doc, built, checked.spec, template), built };
}

test("#539 the new card appears only after the toggle settled: the follow-up waits for it instead of giving up", async () => {
  const { dom, doc, clicks, planned, built } = internPage({ delay: 150 });
  const result = await run(doc, built, planned);
  assert.equal(result.ok, true, `${result.code} ${result.message}`);
  assert.deepEqual(result.notFollowed, []);
  assert.deepEqual(result.done, { edit: 0, expand: 1, add: 2 });
  assert.deepEqual(clicks, ["intern", "edu"]);
  assert.equal(doc.querySelectorAll("#intern .sc-entry").length, 2);
  dom.window.close();
});

test("#539 no single 添加 after unchecking: the result says which group was not filled up and why", async () => {
  const { dom, doc, planned, built } = internPage({ addButton: false });
  const result = await run(doc, built, planned);
  assert.equal(result.ok, true, `${result.code} ${result.message}`);
  assert.deepEqual(result.notFollowed, [{ label: "取消勾选「没有实习经历」，再把实习经历补到 2 条", reason: "no_add" }]);
  // 教育经历照常新增，没补的只是实习。
  assert.deepEqual(result.done, { edit: 0, expand: 1, add: 1 });
  dom.window.close();
});

test("#539 nothing new ever appears after unchecking: reported as no_inputs, not as a silent success", async () => {
  const { dom, doc, planned, built } = internPage({ row: false });
  const result = await run(doc, built, planned);
  assert.equal(result.ok, true, `${result.code} ${result.message}`);
  assert.deepEqual(result.notFollowed.map(entry => entry.reason), ["no_inputs"]);
  dom.window.close();
});

test("#539 the count is already enough after unchecking: that is not a skipped follow-up", async () => {
  const { dom, doc, planned, built } = internPage({ interns: 1 });
  const result = await run(doc, built, planned);
  assert.equal(result.ok, true, `${result.code} ${result.message}`);
  assert.deepEqual(result.notFollowed, []);
  dom.window.close();
});

// #301 小米：「添加」外面一层是带手形的区域，点击处理挂在里面那层；空的实习经历一栏里的「添加」不显示手形。
test("#301 a click on the outer area reaches the inner add handler, and an add without a hand cursor is still listed as a button", async () => {
  const dom = new JSDOM(`<!doctype html><body><form>
    <div class="sec" id="edu"><p class="title">教育经历</p><div class="item"><label>学校名称<input class="school"></label>
      <div class="formOperate" style="cursor:pointer"><div class="formOperate-addBtn-container" style="cursor:pointer"><div class="formOperate-addBtn" style="cursor:pointer"><i class="addMore-plus"></i><span class="addMore-add">添加</span></div></div><div></div></div></div></div>
    <div class="sec" id="intern"><p class="title">实习经历</p><div class="createFormSection-right"><div class="createFormSection-addBtn"><i class="anticon"></i><span>添加</span></div></div></div>
  </form></body>`, { url: "https://xiaomi.jobs.example.test/apply" });
  const doc = dom.window.document;
  const clicks = [];
  doc.querySelector(".formOperate-addBtn").addEventListener("click", () => clicks.push("edu"));
  doc.querySelector(".createFormSection-addBtn").addEventListener("click", () => clicks.push("intern"));
  const built = outline.build(doc, { isVisible, fieldScan });
  const buttons = [...built.nodes.values()].filter((node) => node.type === "button" && /添加/.test(node.text));
  assert.equal(buttons.length, 2, "both adds are listed");
  assert.ok(buttons.some((node) => doc.getElementById("intern").contains(node.element)));
  for (const node of buttons) assert.equal(actions.press(node.element), "");
  assert.deepEqual(clicks.sort(), ["edu", "intern"]);
  dom.window.close();
});

// PR #543 审查（A7/C5）：类名要正好是 add / btn / button / plus 那一段，以 add 开头的别的词（address、additional）不算按钮。
test("#543 an add-like text without a hand cursor counts only when its class names an add button, not address or additional", () => {
  const dom = new JSDOM(`<!doctype html><body><form><div class="sec"><p class="title">联系方式</p>
    <div class="address-item"><span>添加地址</span></div><div class="additional"><span>添加附加信息</span></div>
    <div class="add-btn"><span>添加</span></div><div class="plusIcon"><span>新增一条</span></div></div></form></body>`);
  const doc = dom.window.document;
  const built = outline.build(doc, { isVisible, fieldScan });
  const listed = [...built.nodes.values()].filter((node) => node.type === "button").map((node) => node.element.className).sort();
  assert.deepEqual(listed, ["add-btn", "plusIcon"]);
  dom.window.close();
});

test("#301 pressing a button whose text sits in an inner span still has its submit default blocked", () => {
  const dom = new JSDOM(`<!doctype html><body><form id="f"><button id="b"><span>添加</span></button></form></body>`);
  const doc = dom.window.document;
  let submitted = false, clicked = false;
  doc.getElementById("f").addEventListener("submit", (event) => { submitted = true; event.preventDefault(); });
  doc.getElementById("b").addEventListener("click", () => { clicked = true; });
  assert.equal(actions.press(doc.getElementById("b")), "");
  assert.equal(clicked, true);
  assert.equal(submitted, false);
  dom.window.close();
});

// #301 小米：空栏只有一个类名带 title 的短标题和一个「添加」。标题要写进大纲，模型才分得清每个「添加」属于哪一栏。
test("#301 the outline lists the short title of an empty section before its add button", () => {
  const dom = new JSDOM(`<!doctype html><body><form>
    <div class="sec"><div class="createFormSection-title"><p class="createFormSection-text">工作经历</p></div><label>公司名称<input></label></div>
    <div class="sec"><div class="createFormSection-title"><p class="createFormSection-text">实习经历</p></div>
      <div class="createFormSection-addBtn"><i class="anticon"></i><span>添加</span></div></div>
    <div class="sec"><div class="createFormSection-title"><p class="createFormSection-text">项目经历</p></div>
      <div class="createFormSection-addBtn"><i class="anticon"></i><span>添加</span></div></div>
    <div class="page-header"><a href="/jobs">返回岗位列表</a></div>
  </form></body>`, { url: "https://xiaomi.jobs.example.test/apply" });
  const built = outline.build(dom.window.document, { isVisible, fieldScan });
  const text = built.parts.map((part) => part.text).join("\n");
  const intern = text.indexOf("实习经历"), project = text.indexOf("项目经历");
  assert.ok(intern > 0 && project > intern, text);
  const firstAdd = text.indexOf('"添加"', intern);
  assert.ok(firstAdd > intern && firstAdd < project, "the internship title sits right before its own add button");
  assert.doesNotMatch(text, /标题.*返回岗位列表/, "a header holding a link is not taken as a title");
  dom.window.close();
});

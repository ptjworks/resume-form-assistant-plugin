// 按 Chromium 里 antd 3.26.20 和 4.24.16 的结构搭。3 的只读输入框一直是空的，选中的路径在旁边的标签里。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { JSDOM } = require("jsdom");

function form(t, { prefix = "ant", v4 = false } = {}) {
  const picker = v4
    ? `<div class="ant-select ant-cascader"><div class="ant-select-selector">
        <input id="home" type="search" role="combobox" aria-controls="home_list" readonly><span class="ant-select-selection-item"></span></div></div>`
    : `<span class="${prefix}-cascader-picker" tabindex="0"><span class="${prefix}-cascader-picker-label"></span>
        <input id="home" class="${prefix}-input ${prefix}-cascader-input" type="text" readonly tabindex="-1"></span>`;
  const { window: w } = new JSDOM(`<form>
    <div class="${prefix}-form-item"><label for="home">籍贯</label><div class="${prefix}-form-item-control">
      <span class="${prefix}-form-item-children">${picker}</span></div></div>
    <div class="${prefix}-form-item"><label for="degree">学历</label><div class="${prefix}-select">
      <div id="degree" class="${prefix}-select-selection" role="combobox" aria-haspopup="true" tabindex="0">
        <div class="${prefix}-select-selection__rendered"></div></div></div></div>
  </form>`, { runScripts: "outside-only" });
  t.after(() => w.close());
  for (const file of ["ai-helpers", "boss-campus", "antd-prefix", "region-data", "field-scan", "custom-controls", "control-adapters"]) {
    w.eval(fs.readFileSync(`extension/${file}.js`, "utf8"));
  }
  const doc = w.document, isVisible = el => !el.closest("[hidden]");
  const api = w.ResumeProControls.create({ timeoutMs: 250, settleMs: 35, isVisible });
  const [target, select] = w.ResumeProFieldScan.scanPage(doc, { isVisible }).controls;
  const label = doc.querySelector(v4 ? ".ant-select-selection-item" : `.${prefix}-cascader-picker-label`);
  const clicks = [];
  function wire(tree, commit = path => { label.textContent = path.join(" / "); }) {
    const menus = doc.createElement("div");
    menus.className = `${prefix}-cascader-menus`;
    const popup = v4 ? doc.createElement("div") : menus;
    if (v4) { popup.className = "ant-select-dropdown ant-cascader-dropdown"; popup.append(menus); }
    function column(branch) {
      const menu = doc.createElement("ul");
      menu.className = `${prefix}-cascader-menu`;
      for (const [name, children] of Object.entries(branch)) {
        const item = doc.createElement("li");
        item.className = `${prefix}-cascader-menu-item`;
        item.setAttribute("role", "menuitem");
        item.textContent = name;
        item.onclick = () => {
          clicks.push(name);
          if (children) return column(children);
          commit(clicks);
          popup.remove();
        };
        menu.append(item);
      }
      menus.append(menu);
    }
    target.element.onclick = () => { doc.body.append(popup); column(tree); };
  }
  return { target, select, label, clicks, api, wire, custom: w.ResumeProCustomControls };
}

const province = { 北京市: null, 广东省: { 广州市: null, 深圳市: { 福田区: null, 南山区: null } } };
const home = "广东省/深圳市/南山区";
const districts = { 东城区: null, 海淀区: null };
for (const [name, tree, value, path, options] of [
  ["three levels", province, home, ["广东省", "深圳市", "南山区"]],
  ["city leaf", { 广东省: { 广州市: null, 深圳市: null } }, home, ["广东省", "深圳市"]],
  ["municipality", { 北京市: { 市辖区: districts } }, "北京/北京市/海淀区", ["北京市", "市辖区", "海淀区"]],
  ["repeated city", { 北京市: { 北京市: districts } }, "北京/海淀", ["北京市", "北京市", "海淀区"]],
  ["custom prefix", { 北京市: districts }, "北京/北京市/海淀区", ["北京市", "海淀区"], { prefix: "sample" }],
  ["AntD 4", province, home, ["广东省", "深圳市", "南山区"], { v4: true }]
]) {
  test(`AntD Cascader follows the region path and verifies the label: ${name}`, async t => {
    const { target, label, clicks, api, wire, custom } = form(t, options);
    assert.equal(target.label, "籍贯");
    assert.equal(target.controlKind, "cascader");
    assert.equal(target.root, label.closest(options?.v4 ? ".ant-cascader" : "span[tabindex]"));
    const info = custom.describe(target.element);
    assert.equal(info.cascade, true);
    assert.equal(custom.libraryVersion(info), options?.v4 ? "antd4" : "antd3");
    wire(tree);
    const result = await api.operate(target, value);
    assert.equal(result.ok, true, result.reason);
    assert.deepEqual(clicks, path);
    assert.equal(target.element.value, "");
    assert.deepEqual(Array.from(custom.readSelection(target).texts), path);
    assert.equal(custom.hasExistingValue(target), true);
    assert.equal(api.check(target).ok, true);
    label.textContent = "";
    assert.equal(api.check(target).reason, "value_reverted");
  });
}

test("AntD 3 Cascader rejects a different committed district", async t => {
  const { target, label, clicks, api, wire } = form(t);
  wire(province, () => { label.textContent = "广东省 / 深圳市 / 福田区"; });
  assert.equal((await api.operate(target, home)).reason, "selection_not_committed");
  assert.deepEqual(clicks, ["广东省", "深圳市", "南山区"]);
});

test("a neighboring AntD 3 Select keeps a label with a slash as one option", t => {
  const { select, custom } = form(t);
  assert.equal(select.controlKind, "custom-select");
  assert.equal(custom.libraryVersion(custom.describe(select)), "antd3");
  select.root.querySelector(".ant-select-selection__rendered").innerHTML =
    '<div class="ant-select-selection-selected-value">本科 / 学士</div>';
  const selection = custom.readSelection(select);
  assert.equal(selection.cascade, false);
  assert.deepEqual(Array.from(selection.texts), ["本科 / 学士"]);
});

function modal(t, { select = false, confirm = false, display, tabs = false } = {}) {
  const h = form(t, { v4: true });
  const target = select ? h.select : h.target;
  const doc = target.element.ownerDocument;
  const label = select ? target.root.querySelector(".ant-select-selection__rendered").appendChild(doc.createElement("div")) : h.label;
  if (select) label.className = "ant-select-selection-selected-value";
  const wrap = doc.createElement("div");
  wrap.className = "ant-modal-wrap";
  wrap.innerHTML = `<div role="dialog" class="ant-modal">
    <button type="button" aria-label="Close"></button>
    <div role="tablist"><div role="tab" aria-selected="true">海外</div><div class="ant-tabs-tab"><div role="tab" aria-selected="false">国内</div></div></div>
    <aside></aside><main><div class="label-path"></div><section></section></main>
    <footer><button type="button">取消</button>${confirm ? '<button type="button"><span>确定</span></button>' : ''}</footer></div>`;
  const [close, cancel, ok] = wrap.querySelectorAll("button");
  close.onclick = () => { h.clicks.push("close"); wrap.remove(); };
  cancel.onclick = () => { h.clicks.push("cancel"); wrap.remove(); };
  let pending = [];
  const commit = () => { label.textContent = display ?? pending.join(" / "); wrap.remove(); };
  if (ok) ok.onclick = () => { h.clicks.push("ok"); commit(); };
  const render = (branch, path) => {
    const list = wrap.querySelector(path.length ? "section" : "aside");
    if (path.length) wrap.querySelector(".label-path").innerHTML =
      path.map(name => `<span class="path-item">${name}</span>`).join("<span>/</span>");
    list.replaceChildren();
    for (const [name, children] of Object.entries(branch)) {
      const item = doc.createElement("div");
      item.textContent = name;
      item.onclick = () => {
        h.clicks.push(name);
        pending = [...path, name];
        if (children) doc.defaultView.setTimeout(() => render(children, pending), 30);
        else if (!confirm) commit();
      };
      list.append(item);
    }
  };
  const mainland = () => {
    render({ ...province, 北京市: districts }, []);
    render(districts, ["北京市"]);
  };
  const [other, domestic] = wrap.querySelectorAll('[role="tab"]');
  if (tabs) {
    render({ 英国: null, 法国: null }, []);
    other.onclick = () => h.clicks.push("other");
    domestic.onclick = () => { h.clicks.push("国内"); doc.defaultView.setTimeout(mainland, 25); };
  } else {
    wrap.querySelector('[role="tablist"]').remove();
    mainland();
  }
  (select ? target.root : target.element).onclick = () => doc.body.append(wrap);
  return { ...h, target, label, wrap, doc };
}

for (const [name, value, options, expected] of [
  ["preselected province", "北京/海淀", {}, ["海淀区"]],
  ["short preselected province", "北京/海淀", { display: "国内 / 北京 / 海淀区" }, ["海淀区"]],
  ["short province and city", home, { display: "国内 / 广东 / 深圳 / 南山区" }, home.split("/")],
  ["switch province", home, { display: "国内 / 广东省 / 深圳市 / 南山区" }, home.split("/")],
  ["switch tab and confirm", home, { tabs: true, confirm: true, display: "中国大陆 / 广东省 / 深圳市 / 南山区" }, ["国内", ...home.split("/"), "ok"]],
  ["Select", home, { select: true }, home.split("/")]
]) {
  test(`modal region picker verifies the committed path after blur: ${name}`, async t => {
    const { api, target, clicks, label, wrap, doc } = modal(t, options);
    const result = await api.operate(target, value);
    assert.equal(result.ok, true, result.reason);
    assert.equal(result.observed.popupRole, "component");
    assert.deepEqual(clicks, expected);
    assert.equal(wrap.isConnected, false);
    doc.body.appendChild(doc.createElement("input")).focus();
    assert.equal(api.check(target).ok, true);
    label.textContent = "";
    assert.equal(api.check(target).reason, "value_reverted");
  });
}

test("modal region picker rejects a different district, merged levels and repeated country prefixes", async t => {
  for (const display of ["国内 / 广东省 / 深圳市 / 福田区", "国内 / 广东 / 深圳 / 福田区",
    "国内 / 中国 / 广东省 / 深圳市 / 南山区", "国内 / 广东省深圳市南山区"]) {
    const { api, target, clicks } = modal(t, { display });
    assert.equal((await api.operate(target, home)).reason, "selection_not_committed", display);
    assert.deepEqual(clicks, home.split("/"));
  }
});

test("a modal referenced by aria-controls still uses the region picker inside an existing dialog", async t => {
  const { api, target, doc, wrap, clicks } = modal(t);
  const formDialog = doc.querySelector("form");
  formDialog.setAttribute("role", "dialog");
  wrap.id = target.element.getAttribute("aria-controls");
  const result = await api.operate(target, "北京/海淀");
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(clicks, ["海淀区"]);
  assert.equal(formDialog.isConnected, true);
});

test("modal region picker waits for loading and ignores breadcrumb copies", async t => {
  const { api, target, clicks, wrap, doc } = modal(t);
  const panel = wrap.querySelector("main");
  panel.setAttribute("aria-busy", "true");
  panel.querySelector("section").replaceChildren();
  target.element.addEventListener("click", () => doc.defaultView.setTimeout(() => {
    panel.removeAttribute("aria-busy");
    const leaf = doc.createElement("div");
    leaf.textContent = "海淀区";
    leaf.onclick = () => { clicks.push("海淀区"); doc.querySelector(".ant-select-selection-item").textContent = "北京市 / 海淀区"; wrap.remove(); };
    panel.querySelector("section").append(leaf);
  }, 210));
  const result = await api.operate(target, "北京/海淀");
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(clicks, ["海淀区"]);
});

for (const [name, value, options, extra] of [
  ["unrecognized cascade", "甲/乙", {}, ""],
  ["unrecognized select", "甲", { select: true }, "<div>甲</div>"],
  ["multiple choices", home, { select: true }, '<input type="checkbox">'],
  ["multiple cascade", home, {}, '<div aria-multiselectable="true"></div>']
]) {
  test(`unsupported modal picker cancels only the new dialog: ${name}`, async t => {
    const { target, api, clicks, wrap, doc } = modal(t, options);
    const old = doc.createElement("div");
    old.setAttribute("role", "dialog");
    old.innerHTML = '<button type="button">取消</button>';
    old.querySelector("button").onclick = () => clicks.push("old");
    doc.body.append(old);
    wrap.querySelector("main").insertAdjacentHTML("beforeend", extra);
    const result = await api.operate(target, value);
    assert.equal(result.reason, "unsupported_control");
    assert.equal(result.observed.popupRole, "component");
    assert.deepEqual(clicks, ["cancel"]);
    assert.equal(wrap.isConnected, false);
  });
}

test("modal region picker with no matching tab uses the close button", async t => {
  const { api, target, clicks, wrap } = modal(t, { tabs: true });
  wrap.querySelector("footer").remove();
  assert.equal((await api.operate(target, "香港")).reason, "no_option_match");
  assert.deepEqual(clicks, ["close"]);
  assert.equal(wrap.isConnected, false);
});

test("a fixed dialog switches to the matching regional group", async t => {
  const { api, target, clicks, wrap, label } = modal(t, { tabs: true });
  wrap.className = "picker-dialog";
  wrap.style.position = "fixed";
  wrap.firstElementChild.removeAttribute("role");
  wrap.firstElementChild.removeAttribute("class");
  const tab = wrap.querySelector('[aria-selected="false"]');
  tab.textContent = "港澳台";
  tab.onclick = () => {
    clicks.push(tab.textContent);
    const list = wrap.querySelector("aside");
    list.innerHTML = "<div>香港</div><div>澳门</div>";
    list.firstElementChild.onclick = () => { clicks.push("香港"); label.textContent = "香港"; wrap.remove(); };
  };
  assert.equal((await api.operate(target, "香港")).ok, true);
  assert.deepEqual(clicks, ["港澳台", "香港"]);
});

test("a modal still loading at the deadline is cancelled without selecting stale options", async t => {
  const { api, target, clicks, wrap } = modal(t);
  wrap.querySelector("main").className = "ant-spin ant-spin-spinning";
  assert.equal((await api.operate(target, home)).reason, "options_timeout");
  assert.deepEqual(clicks, ["cancel"]);
  assert.equal(wrap.isConnected, false);
});

test("ambiguous confirmation cannot commit a modal selection", async t => {
  const { api, target, clicks, wrap, doc } = modal(t, { confirm: true });
  const extra = doc.createElement("button");
  extra.textContent = "确认";
  extra.onclick = () => clicks.push("extra");
  wrap.querySelector("footer").append(extra);
  assert.equal((await api.operate(target, "北京/海淀")).reason, "selection_not_committed");
  assert.deepEqual(clicks, ["海淀区", "cancel"]);
  assert.equal(wrap.isConnected, false);
});

test("cancellation during a modal selection prevents further clicks including cleanup", async t => {
  const { api, target, clicks, wrap } = modal(t, { confirm: true });
  const result = await api.operate(target, "北京/海淀", { isCurrent: () => !clicks.length });
  assert.equal(result.reason, "cancelled");
  assert.deepEqual(clicks, ["海淀区"]);
  assert.equal(wrap.isConnected, true);
});

test("two new dialogs are ambiguous and neither is touched", async t => {
  const { api, target, clicks, wrap, doc } = modal(t);
  const second = wrap.cloneNode(true);
  target.element.addEventListener("click", () => doc.body.append(second));
  assert.equal((await api.operate(target, home)).reason, "ambiguous_popup");
  assert.deepEqual(clicks, []);
  assert.ok(wrap.isConnected && second.isConnected);
});

test("a stock dropdown appearing shortly after a dialog takes precedence", async t => {
  const { api, target, clicks, wrap, doc, wire } = modal(t);
  wire(province);
  const openMenu = target.element.onclick;
  target.element.onclick = () => {
    doc.body.append(wrap);
    doc.defaultView.setTimeout(openMenu, 50);
  };
  assert.equal((await api.operate(target, home)).ok, true);
  assert.deepEqual(clicks, home.split("/"));
  assert.equal(wrap.isConnected, true);
});

test("idle ant-spin-nested-loading wrapper allows modal selection while active spinning still times out", async t => {
  const idle = modal(t);
  const idleBody = idle.wrap.querySelector("main");
  const idleSpin = idle.doc.createElement("div");
  idleSpin.className = "ant-spin-nested-loading";
  const idleContainer = idle.doc.createElement("div");
  idleContainer.className = "ant-spin-container";
  idleBody.replaceWith(idleSpin);
  idleSpin.append(idleContainer);
  idleContainer.append(idleBody);
  const idleResult = await idle.api.operate(idle.target, "北京/海淀");
  assert.equal(idleResult.ok, true, idleResult.reason);
  assert.deepEqual(idle.clicks, ["海淀区"]);

  const busy = modal(t);
  const busyBody = busy.wrap.querySelector("main");
  const busySpin = busy.doc.createElement("div");
  busySpin.className = "ant-spin-nested-loading";
  busySpin.innerHTML = '<div class="ant-spin ant-spin-spinning"></div><div class="ant-spin-container"></div>';
  busyBody.replaceWith(busySpin);
  busySpin.querySelector(".ant-spin-container").append(busyBody);
  assert.equal((await busy.api.operate(busy.target, home)).reason, "options_timeout");
  assert.deepEqual(busy.clicks, ["cancel"]);
  assert.equal(busy.wrap.isConnected, false);
});

test("modal region picker rejects a leaf-only commit when ancestors were skipped", async t => {
  const { api, target, clicks, wrap, label, doc } = modal(t);
  wrap.querySelector("aside").replaceChildren();
  wrap.querySelector(".label-path").replaceChildren();
  const leaf = doc.createElement("div");
  leaf.textContent = "朝阳区";
  leaf.onclick = () => { clicks.push("朝阳区"); label.textContent = "朝阳区"; wrap.remove(); };
  wrap.querySelector("section").replaceChildren(leaf);
  assert.equal((await api.operate(target, "吉林省/长春市/朝阳区")).reason, "selection_not_committed");
  assert.deepEqual(clicks, ["朝阳区"]);
});

test("modal region picker does not jump into a homonymous district under a different preselected province", async t => {
  const { api, target, clicks, wrap, label, doc } = modal(t);
  const jilin = { 长春市: { 朝阳区: null, 南关区: null } };
  const beijing = { 东城区: null, 海淀区: null, 朝阳区: null };
  const render = (branch, path) => {
    const list = wrap.querySelector(path.length ? "section" : "aside");
    if (path.length) wrap.querySelector(".label-path").innerHTML =
      path.map(name => `<span class="path-item">${name}</span>`).join("<span>/</span>");
    list.replaceChildren();
    for (const [name, children] of Object.entries(branch)) {
      const item = doc.createElement("div");
      item.textContent = name;
      item.onclick = () => {
        clicks.push(name);
        const nextPath = [...path, name];
        if (children) doc.defaultView.setTimeout(() => render(children, nextPath), 30);
        else { label.textContent = nextPath.join(" / "); wrap.remove(); }
      };
      list.append(item);
    }
  };
  render({ 北京市: beijing, 广东省: province.广东省, 吉林省: jilin }, []);
  render(beijing, ["北京市"]);
  const result = await api.operate(target, "吉林省/长春市/朝阳区");
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(clicks, ["吉林省", "长春市", "朝阳区"]);
  assert.equal(label.textContent, "吉林省 / 长春市 / 朝阳区");
});

test("reopening a reusable modal for another field does not mark an earlier committed value as reverted", async t => {
  const { api, target, wrap, doc } = modal(t);
  const result = await api.operate(target, "北京/海淀");
  assert.equal(result.ok, true, result.reason);
  assert.equal(wrap.isConnected, false);
  doc.body.append(wrap);
  assert.equal(api.check(target).ok, true);
});

test("modal with full current breadcrumb still selects a sibling district directly", async t => {
  const { api, target, clicks, wrap, label } = modal(t);
  wrap.querySelector(".label-path").innerHTML =
    '<span class="path-item">北京市</span><span>/</span><span class="path-item">海淀区</span>';
  const result = await api.operate(target, "北京/东城");
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(clicks, ["东城区"]);
  assert.equal(label.textContent, "北京市 / 东城区");
});

test("modal without breadcrumb allows jumping when matching province and sibling district are both selected", async t => {
  const { api, target, clicks, wrap, label } = modal(t);
  wrap.querySelector(".label-path").remove();
  for (const item of wrap.querySelectorAll("aside > div")) {
    if (item.textContent === "北京市") item.className = "item is-selected";
  }
  for (const item of wrap.querySelectorAll("section > div")) {
    if (item.textContent === "东城区") item.className = "item is-selected";
  }
  const result = await api.operate(target, "北京/海淀");
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(clicks, ["海淀区"]);
  assert.equal(label.textContent, "北京市 / 海淀区");
});

test("modal without breadcrumb does not jump to a homonymous district when another province is selected", async t => {
  const { api, target, clicks, wrap, label, doc } = modal(t);
  wrap.querySelector(".label-path").remove();
  const jilin = { 长春市: { 朝阳区: null, 南关区: null } };
  const beijing = { 东城区: null, 海淀区: null, 朝阳区: null };
  const render = (branch, path) => {
    const list = wrap.querySelector(path.length ? "section" : "aside");
    list.replaceChildren();
    for (const [name, children] of Object.entries(branch)) {
      const item = doc.createElement("div");
      item.textContent = name;
      if (!path.length && name === "北京市") item.className = "item is-selected";
      item.onclick = () => {
        clicks.push(name);
        const nextPath = [...path, name];
        if (children) doc.defaultView.setTimeout(() => render(children, nextPath), 30);
        else { label.textContent = nextPath.join(" / "); wrap.remove(); }
      };
      list.append(item);
    }
  };
  render({ 北京市: beijing, 广东省: province.广东省, 吉林省: jilin }, []);
  render(beijing, ["北京市"]);
  const result = await api.operate(target, "吉林省/长春市/朝阳区");
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(clicks, ["吉林省", "长春市", "朝阳区"]);
  assert.equal(label.textContent, "吉林省 / 长春市 / 朝阳区");
});

test("modal confirm button with AntD auto-inserted CJK spaces still commits cleanly", async t => {
  const { api, target, clicks, wrap, label } = modal(t, { confirm: true });
  wrap.querySelector("footer button:last-child span").textContent = "确 定";
  const result = await api.operate(target, "北京/海淀");
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(clicks, ["海淀区", "ok"]);
  assert.equal(wrap.isConnected, false);
  assert.equal(label.textContent, "北京市 / 海淀区");
});

test("tabbed modal waits for async options when the matching tab is already active without a spinner", async t => {
  const { api, target, clicks, wrap, label, doc } = modal(t, { tabs: true });
  const [other, domestic] = wrap.querySelectorAll('[role="tab"]');
  other.setAttribute("aria-selected", "false");
  domestic.setAttribute("aria-selected", "true");
  wrap.querySelector("aside").replaceChildren();
  wrap.querySelector("section").replaceChildren();
  wrap.querySelector(".label-path").replaceChildren();
  const render = (branch, path) => {
    const list = wrap.querySelector(path.length ? "section" : "aside");
    if (path.length) wrap.querySelector(".label-path").innerHTML =
      path.map(name => `<span class="path-item">${name}</span>`).join("<span>/</span>");
    list.replaceChildren();
    for (const [name, children] of Object.entries(branch)) {
      const item = doc.createElement("div");
      item.textContent = name;
      item.onclick = () => {
        clicks.push(name);
        const nextPath = [...path, name];
        if (children) doc.defaultView.setTimeout(() => render(children, nextPath), 30);
        else { label.textContent = nextPath.join(" / "); wrap.remove(); }
      };
      list.append(item);
    }
  };
  target.element.addEventListener("click", () => doc.defaultView.setTimeout(() => {
    render({ ...province, 北京市: districts }, []);
    render(districts, ["北京市"]);
  }, 100));
  const result = await api.operate(target, home);
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(clicks, home.split("/"));
  assert.equal(label.textContent, "广东省 / 深圳市 / 南山区");
});

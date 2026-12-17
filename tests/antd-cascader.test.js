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

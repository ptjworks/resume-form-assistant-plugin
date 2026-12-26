// #429 第三项：省市区数据（region-data.js）和按它逐级选的级联。
// - 数据：「深圳」「广东省深圳市南山区」「北京/海淀区」认成从省开始的路径；直辖市在统计用区划里多一级「市辖区」，
//   网站自己的数据可能写成「北京市」「北京城区」，也可能没有这一级，两种口径都要选得上。
// - 组件库的级联（Element 的 el-cascader，替身按它的类名写）：按路径一级一级点，网站只到市时点到市就算选上。
// - 通用路径：北森分类选择器（点名字进下一级、点圈选中、最后点「确定」，替身见 helpers/beisen-form.js 的 wireRegion），
//   和点了冒出新的一列的自制下拉（Moka 这类，没拿到真结构，替身按「点名字出下一列、点到底收起」写）。
// 只有虚构的页面，地名是真实的行政区划名。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { JSDOM } = require("jsdom");
const scanner = require("../extension/field-scan.js");
const { selectItem, wireSelect, wireRegion } = require("./helpers/beisen-form.js");

require("../extension/region-data.js");
const R = globalThis.ResumeProRegions;
const names = (value) => {
  const found = R.resolve(value);
  return found ? found.path.map((part) => part.name + (part.placeholder ? "*" : "")).join(" / ") : null;
};

test("region data: a city alone gets its province, and joined or separated names are split into levels", () => {
  for (const [value, path] of [
    ["深圳", "广东省 / 深圳市"], ["深圳市", "广东省 / 深圳市"], ["苏州", "江苏省 / 苏州市"],
    ["广东深圳", "广东省 / 深圳市"], ["广东省深圳市南山区", "广东省 / 深圳市 / 南山区"], ["广东/深圳", "广东省 / 深圳市"],
    ["广东省 深圳市 南山区", "广东省 / 深圳市 / 南山区"], ["中国/广东省/深圳市", "广东省 / 深圳市"], ["中国广东省深圳市", "广东省 / 深圳市"],
    ["中华人民共和国北京市海淀区", "北京市 / 市辖区* / 海淀区"], ["广州天河", "广东省 / 广州市 / 天河区"],
    ["内蒙古呼和浩特", "内蒙古自治区 / 呼和浩特市"], ["广西南宁", "广西壮族自治区 / 南宁市"], ["新疆乌鲁木齐", "新疆维吾尔自治区 / 乌鲁木齐市"],
    ["恩施", "湖北省 / 恩施土家族苗族自治州"], ["湖北恩施州", "湖北省 / 恩施土家族苗族自治州"], ["延边", "吉林省 / 延边朝鲜族自治州"],
    ["昆山", "江苏省 / 苏州市 / 昆山市"], ["江苏昆山", "江苏省 / 苏州市 / 昆山市"], ["河南南阳南召", "河南省 / 南阳市 / 南召县"],
    ["香港", "香港特别行政区"], ["台北", "台湾省 / 台北市"], ["广东省", "广东省"]
  ]) assert.equal(names(value), path, value);
});

test("region data: municipalities and province-administered counties carry the placeholder level of the statistics data", () => {
  for (const [value, path] of [
    ["北京", "北京市"], ["北京市海淀区", "北京市 / 市辖区* / 海淀区"], ["北京海淀", "北京市 / 市辖区* / 海淀区"],
    ["北京/北京/海淀区", "北京市 / 市辖区* / 海淀区"], ["北京市市辖区东城区", "北京市 / 市辖区* / 东城区"],
    ["上海浦东新区", "上海市 / 市辖区* / 浦东新区"], ["重庆城口", "重庆市 / 县* / 城口县"], ["石柱", "重庆市 / 县* / 石柱土家族自治县"],
    ["济源", "河南省 / 省直辖县级行政区划* / 济源市"], ["神农架", "湖北省 / 省直辖县级行政区划* / 神农架林区"]
  ]) assert.equal(names(value), path, value);
});

test("region data: names shared by two places, and words that are not places, are not guessed", () => {
  // 「南山区」深圳、鹤岗都有，「朝阳区」北京、长春都有，「西湖区」杭州、南昌都有；写上上级就认得出。
  for (const value of ["南山区", "朝阳区", "西湖区", "东乡", "北京大学", "中山大学", "长安大学", "汉族", "市场营销", "计算机", "本科", "", "市辖区"]) {
    assert.equal(names(value), null, value);
  }
  assert.equal(names("北京朝阳区"), "北京市 / 市辖区* / 朝阳区");
  assert.equal(names("长春朝阳区"), "吉林省 / 长春市 / 朝阳区");
  // 跳过的级数少的优先：「吉林」「海南」是省，不是吉林市、海南藏族自治州。
  assert.equal(names("吉林"), "吉林省");
  assert.equal(names("吉林市"), "吉林省 / 吉林市");
  assert.equal(names("海南"), "海南省");
  assert.equal(names("朝阳"), "辽宁省 / 朝阳市", "a city before a district of the same short name");
});

test("region data: option texts are compared by full name, short name, or the site's own way of writing the placeholder level", () => {
  const [province, city] = R.resolve("广东省深圳市").path;
  assert.equal(R.matches("广东", province), true);
  assert.equal(R.matches("广东省", province), true);
  assert.equal(R.matches("广西壮族自治区", province), false);
  assert.equal(R.matches("深圳", city), true);
  assert.equal(R.matches("吉林市", R.resolve("吉林").path[0]), false, "吉林市 is not 吉林省");
  const [, urban] = R.resolve("北京海淀").path;
  for (const text of ["市辖区", "北京城区", "城区"]) assert.equal(R.placeholderLike(text, urban), true, text);
  for (const text of ["东城区", "西城区", "北京市"]) assert.equal(R.placeholderLike(text, urban), false, text);
  const [, county] = R.resolve("重庆城口").path;
  for (const text of ["县", "重庆郊县"]) assert.equal(R.placeholderLike(text, county), true, text);
  assert.equal(R.placeholderLike("重庆城区", county), false);
});

test("region data: 34 provincial divisions, the statistics cities, and no towns or streets anywhere", () => {
  const source = fs.readFileSync(require.resolve("../extension/region-data.js"), "utf8");
  const data = JSON.parse(/^ {2}const DATA = (".*");$/m.exec(source)[1]);
  const provinces = data.split("|").map((chunk) => chunk.split(">"));
  assert.equal(provinces.length, 34);
  assert.deepEqual(provinces.slice(-3).map(([name]) => name), ["香港特别行政区", "澳门特别行政区", "台湾省"]);
  const mainland = provinces.slice(0, 31).flatMap(([, cities]) => cities.split(";"));
  assert.equal(mainland.length, 342);
  const countiesOf = (cities) => cities.flatMap((city) => (city.split(":")[1] || "").split(",").filter(Boolean));
  assert.ok(countiesOf(mainland).length > 2800, String(countiesOf(mainland).length));
  // 审查 B7：港澳台和大陆一样，乡、镇、街道不收（台湾县下的乡镇原来漏收进来了），括号里的别名去掉。
  const all = countiesOf(provinces.flatMap(([, cities]) => cities.split(";")));
  assert.deepEqual(all.filter((name) => /(?:镇|街道|乡)$/.test(name) || /[（）()]/.test(name)), []);
  assert.ok(all.includes("嘉模堂区") && all.includes("大安区"));
});

// ---- 组件库的级联（Element 的 el-cascader）----
// tree：{ 名字: 下级 }，没有下级的写 null。点有下级的出下一列，点到底在框里写上整条路径并收起。
function load(html) {
  const dom = new JSDOM(`<form>${html}</form>`, { runScripts: "outside-only" });
  const w = dom.window;
  for (const file of ["ai-helpers.js", "region-data.js", "boss-campus.js", "custom-controls.js", "control-adapters.js"]) w.eval(fs.readFileSync(`extension/${file}`, "utf8"));
  const api = w.ResumeProControls.create({ timeoutMs: 200, settleMs: 35, isVisible: (el) => !el.closest("[hidden]") });
  return { w, doc: w.document, api };
}
function elCascader(tree) {
  const h = load('<label id="q">籍贯</label><div class="el-cascader"><input role="combobox" readonly aria-labelledby="q" aria-controls="choices"></div>');
  const { doc } = h;
  const input = doc.querySelector("input"), root = doc.querySelector(".el-cascader");
  const clicks = [];
  root.addEventListener("click", () => {
    if (doc.getElementById("choices")) return;
    const popup = doc.createElement("div"); popup.id = "choices"; popup.className = "el-cascader__dropdown";
    const column = (branch, path, depth) => {
      popup.querySelectorAll(".el-cascader-menu").forEach((menu, index) => { if (index >= depth) menu.remove(); });
      const menu = doc.createElement("div"); menu.className = "el-cascader-menu";
      for (const [name, below] of Object.entries(branch)) {
        const node = doc.createElement("div"); node.className = "el-cascader-node";
        node.innerHTML = `<span class="el-cascader-node__label">${name}</span>`;
        node.addEventListener("click", () => {
          clicks.push(name);
          menu.querySelectorAll(".is-active").forEach((other) => other.classList.remove("is-active"));
          node.classList.add("is-active");
          if (below) { setTimeout(() => column(below, [...path, name], depth + 1), 10); return; }
          input.value = [...path, name].join(" / "); popup.remove();
        });
        menu.append(node);
      }
      popup.append(menu);
    };
    column(tree, [], 0);
    doc.body.append(popup);
  });
  return { ...h, input, clicks, target: { kind: "element", element: input, root, controlKind: "cascader", hints: {} } };
}
const GD = { 广东省: { 广州市: { 天河区: null, 越秀区: null }, 深圳市: { 福田区: null, 南山区: null } }, 江苏省: { 苏州市: { 昆山市: null } } };

test("a cascader gets a city alone as province / city", async () => {
  // 改前：「深圳」当成第一列的一项去找，报没有匹配的选项。
  const h = elCascader({ 广东省: { 广州市: null, 深圳市: null }, 浙江省: { 杭州市: null } });
  const result = await h.api.operate(h.target, "深圳");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.clicks, ["广东省", "深圳市"]);
  assert.equal(h.input.value, "广东省 / 深圳市");
});

test("a cascader gets province, city and district written together, and a county-level city by its own name", async () => {
  for (const [value, clicks] of [["广东省深圳市南山区", ["广东省", "深圳市", "南山区"]], ["昆山", ["江苏省", "苏州市", "昆山市"]]]) {
    const h = elCascader(GD);
    const result = await h.api.operate(h.target, value);
    assert.equal(result.ok, true, `${value} ${JSON.stringify(result)}`);
    assert.deepEqual(h.clicks, clicks, value);
  }
});

test("a municipality is picked whichever way the site writes its second level", async () => {
  // 统计用区划：北京市 / 市辖区 / 海淀区；有的数据第二级也叫北京市、或叫北京城区；有的没有这一级。
  for (const [tree, clicks] of [
    [{ 北京市: { 市辖区: { 东城区: null, 海淀区: null } }, 天津市: { 市辖区: { 和平区: null } } }, ["北京市", "市辖区", "海淀区"]],
    [{ 北京市: { 北京市: { 东城区: null, 海淀区: null } }, 天津市: { 天津市: { 和平区: null } } }, ["北京市", "北京市", "海淀区"]],
    [{ 北京市: { 北京城区: { 东城区: null, 海淀区: null } } }, ["北京市", "北京城区", "海淀区"]],
    [{ 北京市: { 东城区: null, 海淀区: null }, 天津市: { 和平区: null } }, ["北京市", "海淀区"]]
  ]) {
    for (const value of ["北京市海淀区", "北京/海淀"]) {
      const h = elCascader(tree);
      const result = await h.api.operate(h.target, value);
      assert.equal(result.ok, true, `${value} ${JSON.stringify(tree)} ${JSON.stringify(result)}`);
      assert.deepEqual(h.clicks, clicks, value);
    }
  }
});

test("Chongqing counties go under 县 or 重庆郊县, its districts under 市辖区 or 重庆城区", async () => {
  for (const [tree, value, clicks] of [
    [{ 重庆市: { 市辖区: { 渝中区: null }, 县: { 城口县: null } } }, "重庆城口县", ["重庆市", "县", "城口县"]],
    [{ 重庆市: { 重庆城区: { 渝中区: null }, 重庆郊县: { 城口县: null } } }, "重庆城口县", ["重庆市", "重庆郊县", "城口县"]],
    [{ 重庆市: { 重庆城区: { 渝中区: null }, 重庆郊县: { 城口县: null } } }, "重庆渝中区", ["重庆市", "重庆城区", "渝中区"]]
  ]) {
    const h = elCascader(tree);
    const result = await h.api.operate(h.target, value);
    assert.equal(result.ok, true, `${value} ${JSON.stringify(result)}`);
    assert.deepEqual(h.clicks, clicks, value);
  }
});

test("a site that only goes down to the city takes province / city for a value written to the district", async () => {
  // 改前：点了深圳市后一直等下一列，报等待下一级选项超时。
  const h = elCascader({ 广东省: { 广州市: null, 深圳市: null } });
  const result = await h.api.operate(h.target, "广东省深圳市南山区");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.clicks, ["广东省", "深圳市"]);
  assert.equal(h.input.value, "广东省 / 深圳市");
});

test("a value that stops above the site's last level is not completed by guessing", async () => {
  const h = elCascader(GD);
  const result = await h.api.operate(h.target, "广东省深圳市");
  assert.equal(result.ok, false);
  assert.deepEqual(h.clicks, ["广东省", "深圳市"], "no district is clicked");
  assert.equal(h.input.value, "");
});

test("a country column first, and short names without 省 or 市, are followed", async () => {
  for (const [tree, value, clicks] of [
    [{ 中国: { 广东省: { 深圳市: null } }, 美国: { 加利福尼亚州: null } }, "深圳", ["中国", "广东省", "深圳市"]],
    [{ 广东: { 广州: null, 深圳: null }, 广西: { 南宁: null } }, "广东省深圳市", ["广东", "深圳"]],
    // 网站把名字写得和统计用区划不一样，只要正好一项包含它就照原来认。
    [{ 新疆维吾尔族自治区: { 乌鲁木齐市: null }, 西藏自治区: { 拉萨市: null } }, "新疆/乌鲁木齐", ["新疆维吾尔族自治区", "乌鲁木齐市"]]
  ]) {
    const h = elCascader(tree);
    const result = await h.api.operate(h.target, value);
    assert.equal(result.ok, true, `${value} ${JSON.stringify(result)}`);
    assert.deepEqual(h.clicks, clicks, value);
  }
});

test("cascaders that are not about places keep the old splitting, and a district name shared by two cities is not guessed", async () => {
  const majors = elCascader({ 工学: { 计算机类: { 软件工程: null } }, 理学: { 数学类: null } });
  assert.equal((await majors.api.operate(majors.target, "工学/计算机类/软件工程")).ok, true);
  assert.deepEqual(majors.clicks, ["工学", "计算机类", "软件工程"]);
  const shared = elCascader({ 广东省: { 深圳市: { 南山区: null } }, 黑龙江省: { 鹤岗市: { 南山区: null } } });
  const result = await shared.api.operate(shared.target, "南山区");
  assert.equal(result.reason, "no_option_match");
  assert.deepEqual(shared.clicks, []);
});

// Element UI 2 和 Element Plus：悬停展开的菜单多一个 hover-zone。严格模式点行只展开，选单选框才改值，改完仍然展开。
function elementRegion({ tree = { 广东省: { 深圳市: null } }, plus, strict, hover, editable, display, reject } = {}) {
  const field = '<input class="el-input__inner" aria-labelledby="q" aria-controls="choices">';
  const h = load(`<label id="q">现居住地区</label><div class="el-cascader">${plus
    ? `<div class="el-input"><div class="el-input__wrapper">${field}</div></div>` : field}</div>`);
  const { doc } = h, input = doc.querySelector("input"), root = input.closest(".el-cascader");
  input.readOnly = !editable;
  const popup = doc.createElement("div"), changes = [];
  popup.className = "el-popper el-cascader__dropdown"; popup.id = "choices"; popup.hidden = true;
  doc.body.append(popup);
  root.onclick = () => { popup.hidden = false; input.setAttribute("aria-expanded", "true"); };
  const close = () => { popup.hidden = true; input.setAttribute("aria-expanded", "false"); };
  input.onkeydown = event => { if (["Tab", "Escape"].includes(event.key)) close(); };
  const column = (branch, path) => {
    const menu = doc.createElement("ul"); menu.className = plus ? "el-cascader-menu__list" : "el-cascader-menu";
    for (const [name, children] of Object.entries(branch)) {
      const node = doc.createElement("li"); node.className = "el-cascader-node";
      node.innerHTML = `<span class="el-cascader-node__label">${name}</span>`;
      const next = [...path, name];
      const select = () => {
        changes.push(next);
        input.value = display ?? next.join(" / ");
        node.classList.add("is-active");
        if (!strict) {
          if (!reject) node.insertAdjacentHTML("afterbegin", plus
            ? '<i class="el-icon el-cascader-node__prefix"><svg></svg></i>'
            : '<i class="el-icon-check el-cascader-node__prefix"></i>');
          close();
        }
      };
      if (strict) {
        node.classList.add("is-selectable");
        node.insertAdjacentHTML("afterbegin", '<label role="radio" class="el-radio"><span class="el-radio__input"><input type="radio" class="el-radio__original"></span></label>');
        node.querySelector("label").onclick = event => event.stopPropagation();
        node.querySelector("input").onchange = select;
      }
      if (children) {
        node.setAttribute("aria-haspopup", "true");
        node.insertAdjacentHTML("beforeend", plus
          ? '<i class="el-icon arrow-right el-cascader-node__postfix"><svg></svg></i>'
          : '<i class="el-icon-arrow-right el-cascader-node__postfix"></i>');
        node.addEventListener(hover ? "mouseenter" : "click", () => setTimeout(() => column(children, next), 10));
      } else if (!strict) node.onclick = select;
      menu.append(node);
    }
    if (hover) menu.insertAdjacentHTML("beforeend", '<svg class="el-cascader-menu__hover-zone"></svg>');
    if (plus) {
      const column = doc.createElement("div"); column.className = "el-scrollbar el-cascader-menu";
      column.append(menu); popup.append(column);
    } else popup.append(menu);
  };
  column(tree, []);
  return { ...h, input, popup, changes, target: { kind: "element", element: input, root, controlKind: "cascader" } };
}

for (const [name, options, value = "深圳"] of [
  ["leaf only", { display: "深圳市" }],
  ["editable leaf only", { editable: true, display: "深圳市" }],
  ["custom separator", { display: "广东省 - 深圳市" }],
  ["editable custom separator", { editable: true, display: "广东省 · 深圳市" }],
  ["district beyond a leaf-only city", { display: "深圳市" }, "广东深圳南山"],
  ["hover", { hover: true }],
  ["strict", { strict: true }],
  ["strict hover with a leaf label", { strict: true, hover: true, editable: true, display: "深圳市" }],
  ["strict city with selectable districts", { strict: true, tree: GD }],
  ["strict city with no district column", { strict: true }, "广东深圳南山"]
]) test(`Element UI region cascader commits only the requested city: ${name}`, async () => {
  const h = elementRegion(options);
  const result = await h.api.operate(h.target, value);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.changes, [["广东省", "深圳市"]]);
  assert.equal(h.popup.hidden, true);
  assert.equal(h.api.check(h.target).ok, true);
  h.input.value = "江苏省 / 深圳市";
  assert.equal(h.api.check(h.target).reason, "value_reverted");
});

test("Element UI follows a repeated municipality name but never guesses a district", async () => {
  for (const city of ["北京", "北京市"]) {
    const h = elementRegion({ tree: { 北京市: { [city]: null } } });
    assert.equal((await h.api.operate(h.target, "北京")).ok, true);
    assert.deepEqual(h.changes, [["北京市", city]]);
  }
  const h = elementRegion({ tree: { 北京市: { 海淀区: null } } });
  assert.equal((await h.api.operate(h.target, "北京市")).ok, false);
  assert.deepEqual(h.changes, []);
});

test("Element Plus hover follows the repeated municipality name and checks the selected SVG leaf", async (t) => {
  const h = elementRegion({ plus: true, hover: true, editable: true, tree: { 北京市: { 北京市: null, 海淀区: null } }, display: "北京市" });
  t.after(() => h.w.close());
  const result = await h.api.operate(h.target, "北京");
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(h.changes, [["北京市", "北京市"]]);
  assert.equal(h.api.check(h.target).ok, true);
  const leaf = h.popup.querySelector(".is-active");
  leaf.classList.remove("is-active");
  assert.equal(h.api.check(h.target).reason, "value_reverted");
  leaf.classList.add("is-active");
  leaf.querySelector(".el-cascader-node__prefix").remove();
  assert.equal(h.api.check(h.target).reason, "value_reverted");
});

test("Element Plus strict hover checks only the requested city's radio and closes the menu", async (t) => {
  const h = elementRegion({ plus: true, strict: true, hover: true, tree: GD, display: "深圳市" });
  t.after(() => h.w.close());
  const result = await h.api.operate(h.target, "深圳");
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(h.changes, [["广东省", "深圳市"]]);
  assert.equal(h.popup.hidden, true);
  const radio = h.popup.querySelector(".el-radio input.el-radio__original:checked");
  const city = radio.closest(".el-cascader-node");
  assert.equal(city.textContent, "深圳市");
  radio.checked = false;
  city.setAttribute("aria-checked", "true");
  assert.equal(h.api.check(h.target).ok, true);
  city.setAttribute("aria-checked", "false");
  assert.equal(h.api.check(h.target).reason, "value_reverted");
});

test("Element UI rejects a wrong path, a parent label or a leaf without a check", async () => {
  for (const options of [{ display: "广西 - 深圳市" }, { display: "广东省" },
    { display: "深圳市", reject: true }, { editable: true, display: "深圳市", reject: true }]) {
    const h = elementRegion(options);
    assert.equal((await h.api.operate(h.target, "深圳")).reason, "selection_not_committed");
  }
});

test("a strict Element UI radio that changes type on click cannot submit the form", async () => {
  const h = elementRegion({ strict: true, tree: { 北京市: null } });
  let submitted = false;
  h.input.form.id = "application";
  h.input.form.onsubmit = event => { event.preventDefault(); submitted = true; };
  h.popup.querySelector("input").onclick = event => {
    event.target.type = "submit";
    event.target.setAttribute("form", "application");
  };
  assert.equal((await h.api.operate(h.target, "北京")).ok, false);
  assert.equal(submitted, false);
});

// ---- 通用路径：北森分类选择器 ----
function scanned(doc, label) {
  const control = scanner.scanPage(doc, { isVisible: () => true }).controls.find((item) => item.label === label);
  assert.ok(control, `scanned ${label}`);
  return { kind: "element", element: control.element, elements: control.elements, root: control.root, controlKind: control.controlKind, hints: {} };
}
function beisenRegion(options) {
  const h = load(selectItem("f1", "期望工作城市", 100));
  return { ...h, ...wireRegion(h.doc, "f1", options), target: scanned(h.doc, "期望工作城市") };
}
const SZ = { 福田区: null, 南山区: null, 罗湖区: null };
const BEISEN = { 北京市: { 东城区: null, 海淀区: null }, 广东省: { 广州市: { 天河区: null }, 深圳市: SZ }, 黑龙江省: { 鹤岗市: { 南山区: null, 向阳区: null } } };

test("Beisen region picker: names are clicked to go down, only the last level's radio is clicked, then 确定", async () => {
  // 改前：整段「广东省深圳市南山区」拿去搜索，搜不到，报没有匹配的选项。
  const h = beisenRegion({ tree: BEISEN, display: "path" });
  const result = await h.api.operate(h.target, "广东省深圳市南山区");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.events, ["drill:广东省", "drill:深圳市", "radio:广东省/深圳市/南山区", "ok"]);
  assert.equal(h.shown(), "广东省/深圳市/南山区");
  assert.deepEqual(h.searches, []);
});

test("Beisen region picker: a city alone, a municipality's district, and a component that shows only the last name", async () => {
  for (const [value, events, shown] of [
    ["深圳", ["drill:广东省", "radio:广东省/深圳市", "ok"], "深圳市"],
    ["北京市海淀区", ["drill:北京市", "radio:北京市/海淀区", "ok"], "海淀区"]
  ]) {
    const h = beisenRegion({ tree: BEISEN });
    const result = await h.api.operate(h.target, value);
    assert.equal(result.ok, true, `${value} ${JSON.stringify(result)}`);
    assert.deepEqual(h.events, events, value);
    assert.equal(h.shown(), shown, value);
  }
});

test("Beisen region picker that only goes down to the city: the city's radio is clicked once its name opens nothing", async () => {
  const h = beisenRegion({ tree: { 广东省: { 广州市: null, 深圳市: null }, 浙江省: { 杭州市: null } }, display: "path" });
  const result = await h.api.operate(h.target, "广东省深圳市南山区");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.events, ["drill:广东省", "radio:广东省/深圳市", "ok"]);
  assert.equal(h.shown(), "广东省/深圳市");
});

test("Beisen region picker whose next level is slow to load: the province is not taken as the answer", async () => {
  // 点了省以后城市过了等待时间才画出来，期间没有加载图标：省带着下级箭头，不能当成网站只到省，把省选上。
  const h = beisenRegion({ tree: BEISEN, drillMs: 600 });
  const result = await h.api.operate(h.target, "广东省深圳市");
  assert.equal(result.reason, "cascade_timeout");
  assert.deepEqual(h.events, ["drill:广东省"], "no radio is clicked");
  assert.equal(h.shown(), "");
});

test("Beisen region picker with the province below the first screen: the district is searched, and the row naming 广东省/深圳市 is taken", async () => {
  // 一屏只画 9 个省，广东省在后面。搜「南山」出来深圳、鹤岗两个南山区，按名字下面的上级选深圳的。
  const filler = Object.fromEntries(["河北省", "山西省", "辽宁省", "吉林省", "江苏省", "浙江省", "安徽省", "福建省", "江西省", "山东省"].map((name) => [name, { 示例市: null }]));
  const h = beisenRegion({ tree: { ...filler, ...BEISEN }, rows: 9 });
  const result = await h.api.operate(h.target, "广东省深圳市南山区");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.searches, ["南山"], "the district is searched by its short name");
  assert.deepEqual(h.events, ["radio:广东省/深圳市/南山区", "ok"]);
  assert.equal(h.shown(), "南山区");
});

test("Beisen region picker: a district shared by two cities with no upper level written is not guessed", async () => {
  const filler = Object.fromEntries(["河北省", "山西省", "辽宁省", "吉林省", "江苏省", "浙江省", "安徽省", "福建省", "江西省", "山东省"].map((name) => [name, { 示例市: null }]));
  const h = beisenRegion({ tree: { ...filler, ...BEISEN }, rows: 9 });
  const result = await h.api.operate(h.target, "南山区");
  assert.equal(result.ok, false);
  assert.deepEqual(h.events, [], "no radio is clicked");
});

test("a generic list whose option is the whole value keeps picking it whole, on the first screen or by searching", async () => {
  // 审查 B1：选项本身写着「广东省深圳市南山区」时照原来整段选，不按地区拆。
  const first = load(selectItem("f1", "工作地点", 100));
  const pick = wireSelect(first.doc, "f1", { choices: ["北京市海淀区", "广东省深圳市南山区"] });
  const result = await first.api.operate(scanned(first.doc, "工作地点"), "广东省深圳市南山区");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(pick.events, ["radio:广东省深圳市南山区", "ok"]);
  const later = load(selectItem("f1", "工作地点", 100));
  const choices = [...Array.from({ length: 12 }, (_, i) => `示例地点${i + 1}`), "深圳市南山区"];
  const searched = wireSelect(later.doc, "f1", { choices, rows: 9 });
  const found = await later.api.operate(scanned(later.doc, "工作地点"), "深圳市南山区");
  assert.equal(found.ok, true, JSON.stringify(found));
  assert.deepEqual(searched.searches, ["南山"], "the district search already lists the whole option");
  assert.deepEqual(searched.events, ["radio:深圳市南山区", "ok"]);
});

test("a flat Beisen list of provinces only takes the province for a value written to the city", async () => {
  // 只列省、没有下级箭头：点了名字等不到下一级，就是网站只到省，选上省（和改前一样）。
  const h = load(selectItem("f1", "籍贯", 100));
  const pick = wireSelect(h.doc, "f1", { choices: ["北京市", "河北省", "河南省", "湖北省"] });
  const result = await h.api.operate(scanned(h.doc, "籍贯"), "河南省南阳市");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(pick.events, ["radio:河南省", "ok"]);
  assert.equal(pick.shown(), "河南省");
});

test("a flat list with both provinces and cities takes the city, not its province", async () => {
  // 审查 C4：平铺列表里「广东省」「深圳市」都有，要填「深圳」时选深圳市。原来先找到省，点了名字等不到下一级，就把省选上了。
  const h = load(selectItem("f1", "期望工作城市", 100));
  const pick = wireSelect(h.doc, "f1", { choices: ["北京市", "广东省", "广州市", "深圳市"] });
  const result = await h.api.operate(scanned(h.doc, "期望工作城市"), "深圳");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(pick.events, ["radio:深圳市", "ok"]);
  assert.equal(pick.shown(), "深圳市");
});

test("a generic control marked as a cascader still picks an option that is the whole value", async () => {
  // 审查 A16：标成级联时整段相同的一项（选项就写着「广东省/深圳市/南山区」）也直接选，不按「/」拆开去找。
  const h = load(selectItem("f1", "工作地点", 100));
  const pick = wireSelect(h.doc, "f1", { choices: ["北京市/海淀区", "广东省/深圳市/南山区"] });
  const result = await h.api.operate({ ...scanned(h.doc, "工作地点"), controlKind: "cascader" }, "广东省/深圳市/南山区");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(pick.events, ["radio:广东省/深圳市/南山区", "ok"]);
});

test("bilingual options are matched by their Chinese part and accepted when the component shows the whole text", async () => {
  // 审查 B10：选项写成「深圳市 / Shenzhen」，组件上显示整段。
  const h = load(selectItem("f1", "期望工作城市", 100));
  const pick = wireSelect(h.doc, "f1", { choices: ["广州市 / Guangzhou", "深圳市 / Shenzhen"] });
  const result = await h.api.operate(scanned(h.doc, "期望工作城市"), "深圳");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(pick.events, ["radio:深圳市 / Shenzhen", "ok"]);
});

test("a district the site writes without 区 is found by searching its short name, not replaced by its city", async () => {
  // 审查 B9：网站写「南山」。原来搜「南山区」搜不到，退去搜「深圳市」，把市选上了。
  const filler = Object.fromEntries(["河北省", "山西省", "辽宁省", "吉林省", "江苏省", "浙江省", "安徽省", "福建省", "江西省", "山东省"].map((name) => [name, { 示例市: null }]));
  const h = beisenRegion({ tree: { ...filler, 广东省: { 深圳市: { 南山: null, 福田: null } } }, rows: 9 });
  const result = await h.api.operate(h.target, "广东省深圳市南山区");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.searches, ["南山"]);
  assert.deepEqual(h.events, ["radio:广东省/深圳市/南山", "ok"]);
});

test("a municipality's district not found by search falls back to the municipality when the site only lists 北京市", async () => {
  // 审查 A19：「北京市海淀区」搜「海淀」搜不到，网站只到「北京市」这一级时搜「北京」选上北京市。
  const filler = Object.fromEntries(["河北省", "山西省", "辽宁省", "吉林省", "江苏省", "浙江省", "安徽省", "福建省", "江西省", "山东省"].map((name) => [name, { 示例市: null }]));
  const h = beisenRegion({ tree: { ...filler, 北京市: null, 广东省: { 深圳市: SZ } }, rows: 9 });
  const result = await h.api.operate(h.target, "北京市海淀区");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.searches, ["海淀", "北京市海淀区", "北京"]);
  assert.deepEqual(h.events, ["radio:北京市", "ok"]);
});

test("search results that show the whole path in one line are matched as the same place", async () => {
  // 98b091a 上 Lane C 未核实的一条：搜索结果一行写着「广东省/深圳市/南山区」。
  const h = load(selectItem("f1", "工作地点", 100));
  const choices = [...Array.from({ length: 12 }, (_, i) => `示例省/示例市${i + 1}`), "广东省/深圳市/南山区", "黑龙江省/鹤岗市/南山区"];
  const pick = wireSelect(h.doc, "f1", { choices, rows: 9 });
  const result = await h.api.operate(scanned(h.doc, "工作地点"), "深圳市南山区");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(pick.searches, ["南山"]);
  assert.deepEqual(pick.events, ["radio:广东省/深圳市/南山区", "ok"]);
});

test("same-name districts whose rows do not name the city are reported as ambiguous, not replaced by the city", async () => {
  // 审查 B14：搜出两个「南山区」，行里只写着省，分不清哪个是深圳的。原来退去搜「深圳」，把深圳市选上了。
  const filler = Object.fromEntries(["河北省", "山西省", "辽宁省", "吉林省", "江苏省", "浙江省", "安徽省", "福建省", "江西省", "山东省"].map((name) => [name, ["示例学院"]]));
  const h = load(selectItem("f1", "意向城市", 100));
  const pick = wireSelect(h.doc, "f1", { tree: { ...filler, 广东省: ["南山区", "深圳市"], 黑龙江省: ["南山区"] }, rows: 9 });
  const result = await h.api.operate(scanned(h.doc, "意向城市"), "广东省深圳市南山区");
  assert.equal(result.reason, "ambiguous_option", JSON.stringify(result));
  assert.deepEqual(pick.events, [], "nothing is picked");
});

// 每行一个单选圈加名字，点名字进下一级（reuse：按位置复用原来的行，只换文字），点圈选中，点「确定」后显示。
function rowsPicker(tree, { rowClass = "", reuse = false } = {}) {
  const h = load(selectItem("f1", "籍贯", 100));
  const { doc } = h;
  const root = doc.querySelector(".phoenix-select"), shown = root.querySelector(".phoenix-select__selected");
  const events = [];
  root.addEventListener("click", () => {
    if (doc.querySelector(".rows-layer")) return;
    const layer = doc.createElement("div"); layer.className = "rows-layer";
    layer.innerHTML = `<div class="rows"></div><div class="footer"><button type="button" class="ok">确定</button></div>`;
    const rows = layer.querySelector(".rows");
    let path = [], picked = null;
    const render = () => {
      const branch = path.reduce((at, name) => at[name], tree), names = Object.keys(branch);
      if (!reuse) rows.innerHTML = "";
      while (rows.children.length > names.length) rows.lastElementChild.remove();
      names.forEach((name, index) => {
        let row = rows.children[index];
        if (!row) { row = doc.createElement("div"); row.innerHTML = `<svg class="RadioUnchecked"></svg><span class="name"></span>`; rows.append(row); }
        row.className = `row ${rowClass}`.trim();
        row.querySelector(".name").textContent = name;
      });
    };
    rows.addEventListener("click", (event) => {
      const row = event.target.closest(".row"), name = row?.querySelector(".name").textContent;
      if (!row) return;
      if (event.target.closest("svg")) { picked = [...path, name]; events.push(`radio:${picked.join("/")}`); return; }
      const below = path.reduce((at, part) => at[part], tree)[name];
      if (below) { path = [...path, name]; events.push(`drill:${name}`); render(); }
    });
    layer.querySelector(".ok").addEventListener("click", () => { events.push("ok"); shown.textContent = picked ? picked.join("/") : ""; layer.remove(); });
    render();
    doc.body.append(layer);
    doc.addEventListener("mousedown", (event) => { if (!layer.contains(event.target) && !root.contains(event.target)) layer.remove(); }, true);
  });
  return { ...h, events, shown: () => shown.textContent, target: scanned(doc, "籍贯") };
}

test("a list that redraws the next level into the same rows is still followed", async () => {
  // fc35daf 上 Lane C 未核实的一条：按位置复用节点重画的列表，节点没换、文字换了，也是新冒出来的下一级。
  const h = rowsPicker({ 河南省: { 郑州市: null, 南阳市: null }, 湖北省: { 武汉市: null } }, { reuse: true });
  const result = await h.api.operate(h.target, "河南省南阳市");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.events, ["drill:河南省", "radio:河南省/南阳市", "ok"]);
});

test("a list that redraws into the same rows where the next level repeats the name (北京市 → 北京市) is still followed", async () => {
  // ee0f8d8 上 Lane C 的 C5（回归锁）：同名的下一级只剩一项时，条目往上取到了另一层，算新冒出来的，照样往下走。
  const h = rowsPicker({ 北京市: { 北京市: { 东城区: null, 海淀区: null } }, 天津市: { 天津市: { 和平区: null } } }, { reuse: true });
  const result = await h.api.operate(h.target, "北京市海淀区");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.events, ["drill:北京市", "drill:北京市", "radio:北京市/北京市/海淀区", "ok"]);
});

test("a class name that merely contains arrow (is-narrow) is not taken as a sign of a next level", async () => {
  // 审查 B11：只列省、每行带 is-narrow 的列表收到「河南省南阳市」，照样当网站只到省，选上河南省。
  const h = rowsPicker({ 北京市: null, 河南省: null, 湖北省: null }, { rowClass: "is-narrow" });
  const result = await h.api.operate(h.target, "河南省南阳市");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.events, ["radio:河南省", "ok"]);
});

// ---- 通用路径：点了冒出新的一列的自制下拉（Moka 这类）----
function columnsPicker(tree) {
  const h = load(`<div class="item"><label class="title">现居住城市</label>
    <label class="sd-Input-container-3Fx sd-Select-container-9Qa select"><input class="sd-Input-input-7Kd" readonly placeholder="请选择"></label></div>`);
  const { doc } = h;
  const input = doc.querySelector("input");
  const clicks = [];
  input.addEventListener("click", () => {
    if (doc.querySelector(".sd-Cascader-menus")) return;
    const popup = doc.createElement("div"); popup.className = "sd-Cascader-menus";
    const column = (branch, path, depth) => {
      Array.from(popup.children).forEach((menu, index) => { if (index >= depth) menu.remove(); });
      const menu = doc.createElement("div"); menu.className = "sd-Cascader-menu";
      for (const [name, below] of Object.entries(branch)) {
        const item = doc.createElement("div"); item.className = "sd-Cascader-item";
        item.innerHTML = `<span class="sd-Cascader-label">${name}</span>`;
        item.addEventListener("click", () => {
          clicks.push(name);
          if (below) { column(below, [...path, name], depth + 1); return; }
          input.value = [...path, name].join("/"); popup.remove();
        });
        menu.append(item);
      }
      popup.append(menu);
    };
    column(tree, [], 0);
    doc.body.append(popup);
    // 在外面按下就收起。
    doc.addEventListener("mousedown", (event) => { if (!popup.contains(event.target) && event.target !== input) popup.remove(); }, true);
  });
  return { ...h, input, clicks, target: scanned(doc, "现居住城市") };
}

test("a dropdown that opens a new column per level is clicked down the path, also when the site stops at the city", async () => {
  for (const [tree, clicks, shown] of [
    [GD, ["广东省", "深圳市", "南山区"], "广东省/深圳市/南山区"],
    [{ 广东省: { 广州市: null, 深圳市: null }, 浙江省: { 杭州市: null } }, ["广东省", "深圳市"], "广东省/深圳市"]
  ]) {
    const h = columnsPicker(tree);
    const result = await h.api.operate(h.target, "广东省深圳市南山区");
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(h.clicks, clicks);
    assert.equal(h.input.value, shown);
  }
});

test("a generic control marked as a cascader follows a slash-separated region path, not just its first part", async () => {
  // 审查 A11：整段比对用的是整个值，不是按「/」拆开后的第一段「广东省」。
  const h = columnsPicker(GD);
  const result = await h.api.operate({ ...h.target, controlKind: "cascader" }, "广东省/深圳市/南山区");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.clicks, ["广东省", "深圳市", "南山区"]);
  assert.equal(h.input.value, "广东省/深圳市/南山区");
});

test("a generic cascader that already shows only the province still goes on down the path", async () => {
  // 审查 B15：框里已经是「江苏省」，要填「江苏省/苏州市/昆山市」。原来只拿「/」前的第一段比，当成已经填好了。
  const h = columnsPicker(GD);
  h.input.value = "江苏省";
  const result = await h.api.operate({ ...h.target, controlKind: "cascader" }, "江苏省/苏州市/昆山市");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.clicks, ["江苏省", "苏州市", "昆山市"]);
  assert.equal(h.input.value, "江苏省/苏州市/昆山市");
});

test("a column dropdown whose last wanted level still opens another column stops: cascade_unsupported, and the layer is closed", async () => {
  const h = columnsPicker(GD);
  const result = await h.api.operate(h.target, "广东省深圳市");
  assert.equal(result.reason, "cascade_unsupported");
  assert.deepEqual(h.clicks, ["广东省", "深圳市"]);
  assert.equal(h.input.value, "");
  assert.equal(h.doc.querySelector(".sd-Cascader-menus"), null);
});

// ---- 通用路径：禁选上级单选圈、隐藏单选圈或上级不画单选圈的地区弹层 ----
// minLevel：从第几级开始允许选中（1 开始，2 表示省一级禁选/不画圈，3 表示省市都禁选）。
// mode："disabled" 用带 -disabled 的单选图标（点它无效，点名字可下钻），"hidden" 把上级图标设成 visibility:hidden，
// "none" 上级不画单选图标，只画名字和下钻。counter：右侧计数标题（「已选地区 0 /1」）。
function restrictedAreaPicker(tree, { minLevel = 2, mode = "disabled", display = "path", loadMs = 0, counter = "已选地区" } = {}) {
  const h = load(selectItem("f1", "籍贯", 100));
  const { doc } = h;
  const root = doc.querySelector(".phoenix-select"), shown = root.querySelector(".phoenix-select__selected");
  const events = [];
  const all = [];
  const walk = (branch, path) => {
    for (const [name, below] of Object.entries(branch)) {
      all.push({ name, path: [...path, name], below });
      if (below) walk(below, [...path, name]);
    }
  };
  walk(tree, []);
  let loaded = !loadMs;
  root.addEventListener("click", () => {
    if (doc.querySelector(".region-dialog")) return;
    let stack = [], picked = null;
    const layer = doc.createElement("div");
    layer.className = "region-dialog";
    layer.innerHTML = `<div class="region-search"><input type="text"></div>
      <div class="region-body">
        <div class="region-left"></div>
        <div class="region-right">
          <div class="region-header"><span class="region-count"><span>${counter}</span><span class="count-num">0</span><span>/1</span></span><span class="clear-btn">清空已选</span></div>
          <div class="region-selected"><div class="region-empty">请在左侧选择地区</div></div>
        </div>
      </div>
      <div class="region-footer"><button type="button" class="cancel">取消</button><button type="button" class="ok">确定</button></div>`;
    const left = layer.querySelector(".region-left"), right = layer.querySelector(".region-selected");
    const key = (path) => path.join("/");
    const renderLeft = () => {
      if (!loaded) {
        left.innerHTML = `<div class="demo-loading"><svg class="spin-icon"></svg></div>`;
        return;
      }
      const branch = stack.reduce((at, name) => at[name], tree);
      const list = Object.entries(branch).map(([name, below]) => ({ name, path: [...stack, name], below }));
      const crumb = `<div class="region-breadcrumb"><span>全部省市</span>${stack.map((name) => `<span>${name}</span>`).join("")}</div>`;
      left.innerHTML = `${crumb}<div class="region-list">${list.map((node) => {
        const selectable = node.path.length >= minLevel;
        const checked = picked && key(picked) === key(node.path);
        const icon = !selectable && mode === "none" ? ""
          : `<span class="mark-wrap"${!selectable && mode === "hidden" ? ' style="visibility: hidden"' : ""}>`
            + `<svg class="radio-icon-${checked ? "checked" : "unchecked"}${!selectable && mode === "disabled" ? "-disabled" : ""}" data-path="${key(node.path)}" data-selectable="${selectable ? "1" : "0"}"></svg></span>`;
        return `<div class="region-item" data-path="${key(node.path)}">${icon}<span class="region-label">${node.name}</span>${node.below ? `<svg class="arrow-right"></svg>` : ""}</div>`;
      }).join("")}</div>`;
    };
    const renderRight = () => {
      layer.querySelector(".count-num").textContent = picked ? "1" : "0";
      right.innerHTML = picked ? `<div class="picked-item"><span>${display === "path" ? key(picked) : picked[picked.length - 1]}</span></div>`
        : `<div class="region-empty">请在左侧选择地区</div>`;
    };
    left.addEventListener("click", (event) => {
      const radio = event.target.closest?.("svg[data-path]");
      if (radio) {
        events.push(`radio-click:${radio.getAttribute("data-path")}:${radio.getAttribute("data-selectable")}`);
        if (radio.getAttribute("data-selectable") !== "1") return;
        picked = radio.getAttribute("data-path").split("/");
        renderLeft(); renderRight();
        return;
      }
      const label = event.target.closest?.(".region-label");
      const node = label && all.find((one) => key(one.path) === label.closest(".region-item").getAttribute("data-path"));
      if (!node?.below) return;
      events.push(`drill:${node.name}`);
      stack = node.path;
      renderLeft();
    });
    layer.querySelector(".ok").addEventListener("click", () => {
      events.push("ok");
      shown.textContent = picked ? (display === "path" ? key(picked) : picked[picked.length - 1]) : "";
      close();
    });
    layer.querySelector(".cancel").addEventListener("click", () => { events.push("cancel"); close(); });
    const outside = (event) => { if (!layer.contains(event.target) && !root.contains(event.target)) close(); };
    const close = () => { layer.remove(); doc.removeEventListener("mousedown", outside, true); };
    doc.addEventListener("mousedown", outside, true);
    renderLeft(); renderRight();
    doc.body.append(layer);
    if (!loaded) doc.defaultView.setTimeout(() => { loaded = true; if (layer.isConnected) renderLeft(); }, loadMs);
  });
  return { ...h, events, shown: () => shown.textContent, target: scanned(doc, "籍贯") };
}

const RESTRICTED_AREAS = {
  北京市: { 北京市: { 东城区: null, 海淀区: null } },
  上海市: { 市辖区: { 浦东新区: null } },
  天津市: { 和平区: null, 河西区: null },
  安徽省: { 合肥市: { 蜀山区: null }, 芜湖市: null },
  广东省: { 广州市: null, 深圳市: { 南山区: null } }
};

test("region picker with disabled level-1 radios: municipality, province+city, city-only succeed and unselectable levels stop cleanly", async () => {
  for (const [value, expectedShown, expectedEvents] of [
    ["北京市", "北京市/北京市", ["drill:北京市", "radio-click:北京市/北京市:1", "ok"]],
    ["北京市/北京市", "北京市/北京市", ["drill:北京市", "radio-click:北京市/北京市:1", "ok"]],
    ["上海市", "上海市/市辖区", ["drill:上海市", "radio-click:上海市/市辖区:1", "ok"]],
    ["上海市/市辖区", "上海市/市辖区", ["drill:上海市", "radio-click:上海市/市辖区:1", "ok"]],
    ["安徽省合肥市", "安徽省/合肥市", ["drill:安徽省", "radio-click:安徽省/合肥市:1", "ok"]],
    ["安徽省/合肥市", "安徽省/合肥市", ["drill:安徽省", "radio-click:安徽省/合肥市:1", "ok"]],
    ["合肥市", "安徽省/合肥市", ["drill:安徽省", "radio-click:安徽省/合肥市:1", "ok"]]
  ]) {
    const h = restrictedAreaPicker(RESTRICTED_AREAS, { minLevel: 2, mode: "disabled", display: "path" });
    const result = await h.api.operate(h.target, value);
    assert.equal(result.ok, true, `${value} ${JSON.stringify(result)}`);
    assert.equal(h.shown(), expectedShown, value);
    assert.deepEqual(h.events, expectedEvents, value);
  }
  // 只有省、省一级又禁选：不点禁用单选圈，也不点确定。
  const provOnly = restrictedAreaPicker(RESTRICTED_AREAS, { minLevel: 2, mode: "disabled" });
  const provRes = await provOnly.api.operate(provOnly.target, "安徽省");
  assert.equal(provRes.ok, false);
  assert.equal(provRes.reason, "no_option_match");
  assert.equal(provOnly.shown(), "");
  assert.deepEqual(provOnly.events, []);
  // 直辖市下一级直接是区县、没有同名或市辖区节点：不猜区县。
  const tj = restrictedAreaPicker(RESTRICTED_AREAS, { minLevel: 2, mode: "disabled" });
  const tjRes = await tj.api.operate(tj.target, "天津市");
  assert.equal(tjRes.ok, false);
  assert.equal(tjRes.reason, "no_option_match");
  assert.equal(tj.shown(), "");
  assert.deepEqual(tj.events, ["drill:天津市"]);
  // 仅允许选区县（minLevel=3），简历只到市：不点市一级的禁用单选圈。
  const distOnly = restrictedAreaPicker(RESTRICTED_AREAS, { minLevel: 3, mode: "disabled" });
  const distRes = await distOnly.api.operate(distOnly.target, "广东省深圳市");
  assert.equal(distRes.ok, false);
  assert.equal(distRes.reason, "no_option_match");
  assert.equal(distOnly.shown(), "");
  assert.deepEqual(distOnly.events, ["drill:广东省"]);
});

test("region picker with hidden or omitted level-1 radios drills municipalities to level 2", async () => {
  for (const [mode, value, display, expectedShown] of [
    ["hidden", "北京市", "path", "北京市/北京市"],
    ["hidden", "上海市", "path", "上海市/市辖区"],
    ["none", "北京市", "leaf", "北京市"],
    ["none", "上海市", "leaf", "市辖区"],
    ["none", "合肥市", "leaf", "合肥市"]
  ]) {
    const h = restrictedAreaPicker(RESTRICTED_AREAS, { minLevel: 2, mode, display });
    const result = await h.api.operate(h.target, value);
    assert.equal(result.ok, true, `${mode}:${value} ${JSON.stringify(result)}`);
    assert.equal(h.shown(), expectedShown, `${mode}:${value}`);
  }
  const hiddenProv = restrictedAreaPicker(RESTRICTED_AREAS, { minLevel: 2, mode: "hidden" });
  const hiddenRes = await hiddenProv.api.operate(hiddenProv.target, "安徽省");
  assert.equal(hiddenRes.ok, false);
  assert.equal(hiddenRes.reason, "cascade_unsupported");
  assert.equal(hiddenProv.shown(), "");
  assert.deepEqual(hiddenProv.events, ["drill:安徽省"]);
});

test("flat province list that remounts rows on click still commits the province for a composed province/city value", async () => {
  // 回归 1：只列省的平铺弹层带单选圈和「确定」，点行或圈后重画整张列表（换成新节点、文字不变并移动选中态）。
  for (const [label, choices, value, expected, withSummary] of [
    ["籍贯", ["北京市", "广东省", "浙江省", "江苏省"], "广东省/深圳市", "广东省", false],
    ["户口所在地", ["北京市", "广东省", "浙江省", "江苏省"], "浙江省/杭州市", "浙江省", false],
    ["籍贯", ["北京市", "广东省", "浙江省", "江苏省"], "广东省/深圳市", "广东省", true]
  ]) {
    const h = load(`<div class="item"><label class="title">${label}</label>
      <div class="plain-select"><input type="text" readonly placeholder="请选择"></div></div>`);
    const { doc } = h;
    const input = doc.querySelector("input");
    const clicks = [];
    input.addEventListener("click", () => {
      if (doc.querySelector(".flat-redraw-popup")) return;
      let picked = "";
      const popup = doc.createElement("div");
      popup.className = "flat-redraw-popup";
      popup.innerHTML = `<ul class="opts"></ul>${withSummary ? '<div class="picked-box"></div>' : ""}<div class="foot"><button type="button" class="ok">确定</button></div>`;
      const ul = popup.querySelector(".opts");
      const summary = popup.querySelector(".picked-box");
      const render = () => {
        ul.innerHTML = choices.map((name) => `<li class="row"><i class="radio${picked === name ? " checked" : ""}"></i><span>${name}</span></li>`).join("");
        if (summary) summary.innerHTML = picked ? `<span class="picked-tag">${picked}</span>` : "";
      };
      ul.addEventListener("click", (event) => {
        const li = event.target.closest("li.row");
        if (!li) return;
        const name = li.querySelector("span").textContent;
        clicks.push(name);
        picked = name;
        render();
      });
      popup.querySelector(".ok").addEventListener("click", () => {
        clicks.push("ok");
        input.value = picked;
        popup.remove();
      });
      render();
      doc.body.append(popup);
    });
    const result = await h.api.operate(scanned(doc, label), value);
    assert.equal(result.ok, true, `${label}:${value} ${JSON.stringify(result)}`);
    assert.equal(input.value, expected, `${label}:${value}`);
    assert.deepEqual(clicks, [expected, "ok"], `${label}:${value}`);
  }
});

test("flat region lists with hidden decorative checked marks commit normally, including remounting municipalities", async () => {
  // 回归 2（地区项）：行里带平时隐藏、选中后才显示的装饰勾，不能把行当成禁用。
  for (const [label, choices, value, expected, hideAttr, withConfirm, remount] of [
    ["现居住地", ["北京市", "上海市", "南京市", "杭州市"], "南京市", "南京市", 'style="display:none"', false, false],
    ["籍贯", ["广州市", "深圳市", "杭州市", "南京市"], "深圳市", "深圳市", 'style="visibility:hidden"', false, false],
    ["现居住地", ["北京市", "上海市", "南京市"], "北京市", "北京市", "hidden", true, true]
  ]) {
    const h = load(`<div class="item"><label class="title">${label}</label>
      <div class="plain-select"><input type="text" readonly placeholder="请选择"></div></div>`);
    const { doc } = h;
    const input = doc.querySelector("input");
    const clicks = [];
    input.addEventListener("click", () => {
      if (doc.querySelector(".hidden-mark-popup")) return;
      let picked = "";
      const popup = doc.createElement("div");
      popup.className = "hidden-mark-popup";
      popup.innerHTML = `<ul class="opts"></ul>${withConfirm ? '<div class="foot"><button type="button" class="ok">确定</button></div>' : ""}`;
      const ul = popup.querySelector(".opts");
      const render = () => {
        ul.innerHTML = choices.map((name) => `<li class="row"><i class="checked" ${picked === name ? "" : hideAttr}></i><span>${name}</span></li>`).join("");
      };
      ul.addEventListener("click", (event) => {
        const li = event.target.closest("li.row");
        if (!li) return;
        const name = li.querySelector("span").textContent;
        clicks.push(name);
        picked = name;
        if (withConfirm) {
          if (remount) render();
        } else {
          input.value = name;
          popup.remove();
        }
      });
      popup.querySelector(".ok")?.addEventListener("click", () => {
        clicks.push("ok");
        input.value = picked;
        popup.remove();
      });
      render();
      doc.body.append(popup);
    });
    const result = await h.api.operate(scanned(doc, label), value);
    assert.equal(result.ok, true, `${label}:${value} ${JSON.stringify(result)}`);
    assert.equal(input.value, expected, `${label}:${value}`);
    assert.deepEqual(clicks, withConfirm ? [expected, "ok"] : [expected], `${label}:${value}`);
  }
});

test("region picker with native radio inside a disabled wrapper drills municipalities and blocks unselectable provinces", async () => {
  // 审查 A1：原生 input[type=radio] 自身没写 disabled、但外层包装带 -disabled 或 aria-disabled="true" 时，仍按禁选处理。
  const makePicker = (wrapperMode) => {
    const h = load(selectItem("f1", "籍贯", 100));
    const { doc } = h;
    const root = doc.querySelector(".phoenix-select"), shown = root.querySelector(".phoenix-select__selected");
    const events = [];
    root.addEventListener("click", () => {
      if (doc.querySelector(".native-wrap-dialog")) return;
      let stack = [], picked = null;
      const layer = doc.createElement("div");
      layer.className = "native-wrap-dialog";
      layer.style.position = "absolute";
      layer.innerHTML = `<div class="left"></div><div class="foot"><button type="button" class="ok">确定</button></div>`;
      const left = layer.querySelector(".left");
      const render = () => {
        const branch = stack.reduce((at, name) => at[name], RESTRICTED_AREAS);
        left.innerHTML = Object.entries(branch).map(([name, below]) => {
          const path = [...stack, name].join("/");
          const selectable = stack.length >= 1;
          const wrapAttr = selectable ? 'class="item-radio"'
            : wrapperMode === "aria" ? 'class="item-radio" aria-disabled="true"' : 'class="item-radio-disabled"';
          return `<div class="row" role="option" data-path="${path}"><label ${wrapAttr}><input type="radio" name="r" data-path="${path}" data-ok="${selectable ? "1" : "0"}"></label><span class="label">${name}</span>${below ? '<i class="arrow-icon"></i>' : ""}</div>`;
        }).join("");
      };
      left.addEventListener("click", (event) => {
        const input = event.target.closest?.("input[type=radio]");
        if (input) {
          events.push(`radio:${input.getAttribute("data-path")}:${input.getAttribute("data-ok")}`);
          if (input.getAttribute("data-ok") === "1") picked = input.getAttribute("data-path");
          return;
        }
        const label = event.target.closest?.(".label");
        if (!label) return;
        const name = label.textContent;
        const branch = stack.reduce((at, part) => at[part], RESTRICTED_AREAS);
        if (branch[name]) { events.push(`drill:${name}`); stack = [...stack, name]; render(); }
      });
      layer.querySelector(".ok").addEventListener("click", () => { events.push("ok"); shown.textContent = picked || ""; layer.remove(); });
      render();
      doc.body.append(layer);
    });
    return { ...h, events, shown: () => shown.textContent, target: scanned(doc, "籍贯") };
  };
  for (const mode of ["class", "aria"]) {
    const bj = makePicker(mode);
    const bjRes = await bj.api.operate(bj.target, "北京市");
    assert.equal(bjRes.ok, true, `${mode}:北京市 ${JSON.stringify(bjRes)}`);
    assert.equal(bj.shown(), "北京市/北京市");
    assert.deepEqual(bj.events, ["drill:北京市", "radio:北京市/北京市:1", "ok"]);

    const ah = makePicker(mode);
    const ahRes = await ah.api.operate(ah.target, "安徽省");
    assert.equal(ahRes.ok, false, `${mode}:安徽省`);
    assert.equal(ahRes.reason, "no_option_match");
    assert.deepEqual(ah.events, []);
  }
});

test("region picker with 已选地区 0 /1 header waits for async left list and excludes counter from options", async () => {
  const h = restrictedAreaPicker(RESTRICTED_AREAS, { minLevel: 2, mode: "disabled", loadMs: 80 });
  const result = await h.api.operate(h.target, "安徽省合肥市");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(h.shown(), "安徽省/合肥市");
  assert.equal(result.observed.shape.remote, true);
  assert.ok(!result.observed.shape.options.some((text) => text.includes("已选地区")), JSON.stringify(result.observed.shape.options));
});

test("region picker with enabled level-1 radios and flat generic dropdown keep single-step municipality and province selection", async () => {
  for (const value of ["北京市", "安徽省"]) {
    const h = restrictedAreaPicker(RESTRICTED_AREAS, { minLevel: 1, mode: "disabled", display: "path" });
    const result = await h.api.operate(h.target, value);
    assert.equal(result.ok, true, `${value} ${JSON.stringify(result)}`);
    assert.equal(h.shown(), value, value);
    assert.deepEqual(h.events, [`radio-click:${value}:1`, "ok"], value);
  }
  // 普通平铺自研下拉：没有单选圈，点一项立刻提交收起。
  const flat = load(`<div class="item"><label class="title">籍贯</label>
    <div class="plain-select"><input type="text" readonly placeholder="请选择"></div></div>`);
  const input = flat.doc.querySelector("input");
  const clicks = [];
  input.addEventListener("click", () => {
    if (flat.doc.querySelector(".plain-menu")) return;
    const menu = flat.doc.createElement("div"); menu.className = "plain-menu";
    for (const name of ["北京市", "上海市", "安徽省", "广东省"]) {
      const opt = flat.doc.createElement("div"); opt.className = "plain-opt"; opt.textContent = name;
      opt.addEventListener("click", () => { clicks.push(name); input.value = name; menu.remove(); });
      menu.append(opt);
    }
    flat.doc.body.append(menu);
  });
  const target = scanned(flat.doc, "籍贯");
  const res = await flat.api.operate(target, "北京市");
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(input.value, "北京市");
  assert.deepEqual(clicks, ["北京市"]);
});

test("column-style generic region picker that keeps earlier columns drills appended same-name municipality and city columns", async () => {
  // 分列自研地区选择器：点省份后保留省份列并在右侧追加新列；直辖市第二列与省同名（「北京市」→「北京市」→「海淀区」），不能误判成原地重绘。
  const tree = {
    北京市: { 北京市: { 东城区: null, 海淀区: null } },
    上海市: { 市辖区: { 浦东新区: null } },
    安徽省: { 合肥市: null, 芜湖市: null }
  };
  for (const [value, expected, expectedClicks] of [
    ["北京市/海淀区", "北京市/北京市/海淀区", ["0:北京市", "1:北京市", "2:海淀区"]],
    ["安徽省/合肥市", "安徽省/合肥市", ["0:安徽省", "1:合肥市"]]
  ]) {
    const h = load(`<div class="item"><label class="title">籍贯</label>
      <div class="plain-select"><input type="text" readonly placeholder="请选择"></div></div>`);
    const { doc } = h;
    const input = doc.querySelector("input");
    const clicks = [];
    input.addEventListener("click", () => {
      if (doc.querySelector(".col-picker")) return;
      const popup = doc.createElement("div");
      popup.className = "col-picker";
      const path = [];
      const appendCol = (depth, branch) => {
        while (popup.children.length > depth) popup.lastElementChild.remove();
        const col = doc.createElement("ul");
        col.className = "col";
        for (const [name, below] of Object.entries(branch)) {
          const li = doc.createElement("li");
          li.className = "col-item";
          if (below) li.setAttribute("aria-expanded", "false");
          li.textContent = name;
          li.addEventListener("click", () => {
            clicks.push(`${depth}:${name}`);
            path.length = depth;
            path.push(name);
            if (below) {
              li.setAttribute("aria-expanded", "true");
              appendCol(depth + 1, below);
            } else {
              input.value = path.join("/");
              popup.remove();
            }
          });
          col.append(li);
        }
        popup.append(col);
      };
      appendCol(0, tree);
      doc.body.append(popup);
    });
    const result = await h.api.operate(scanned(doc, "籍贯"), value);
    assert.equal(result.ok, true, `${value} ${JSON.stringify(result)}`);
    assert.equal(input.value, expected, value);
    assert.deepEqual(clicks, expectedClicks, value);
  }
  // 顺便核对不重画整列、保持原节点挂载并切换隐藏勾 + 「确定」的平铺省份列表也能照常提交。
  const h = load(`<div class="item"><label class="title">籍贯</label>
    <div class="plain-select"><input type="text" readonly placeholder="请选择"></div></div>`);
  const { doc } = h;
  const input = doc.querySelector("input");
  const clicks = [];
  input.addEventListener("click", () => {
    if (doc.querySelector(".flat-keep-popup")) return;
    let picked = "";
    const popup = doc.createElement("div");
    popup.className = "flat-keep-popup";
    popup.innerHTML = `<ul class="opts">${["北京市", "广东省", "浙江省"].map((name) => `<li class="row"><i class="checked" style="display:none"></i><span>${name}</span></li>`).join("")}</ul><div class="foot"><button type="button" class="ok">确定</button></div>`;
    for (const li of popup.querySelectorAll("li.row")) {
      li.addEventListener("click", () => {
        const name = li.querySelector("span").textContent;
        clicks.push(name);
        picked = name;
        for (const row of popup.querySelectorAll("li.row")) row.querySelector("i").style.display = row === li ? "inline-block" : "none";
      });
    }
    popup.querySelector(".ok").addEventListener("click", () => {
      clicks.push("ok");
      input.value = picked;
      popup.remove();
    });
    doc.body.append(popup);
  });
  const keepRes = await h.api.operate(scanned(doc, "籍贯"), "广东省/深圳市");
  assert.equal(keepRes.ok, true, JSON.stringify(keepRes));
  assert.equal(input.value, "广东省");
  assert.deepEqual(clicks, ["广东省", "ok"]);
});

test("flat province picker that keeps rows mounted and appends a selected summary still commits via 确定", async () => {
  // 保持原有选项节点不重画，只在已选区追加与刚点选项同名的汇总标签 + 「确定」：非直辖市不能把同名汇总当成下一级。
  for (const [label, value, expected] of [
    ["籍贯", "广东省/深圳市", "广东省"],
    ["户口所在地", "浙江省/杭州市", "浙江省"]
  ]) {
    const h = load(`<div class="item"><label class="title">${label}</label>
      <div class="plain-select"><input type="text" readonly placeholder="请选择"></div></div>`);
    const { doc } = h;
    const input = doc.querySelector("input");
    const clicks = [];
    input.addEventListener("click", () => {
      if (doc.querySelector(".keep-summary-popup")) return;
      let picked = "";
      const popup = doc.createElement("div");
      popup.className = "keep-summary-popup";
      popup.innerHTML = `<ul class="opts">${["北京市", "广东省", "浙江省", "江苏省"].map((name) =>
        `<li class="row"><i class="radio"></i><span>${name}</span></li>`).join("")}</ul>`
        + `<div class="picked-box"></div><div class="foot"><button type="button" class="ok">确定</button></div>`;
      const summary = popup.querySelector(".picked-box");
      for (const li of popup.querySelectorAll("li.row")) {
        li.addEventListener("click", () => {
          const name = li.querySelector("span").textContent;
          clicks.push(name);
          picked = name;
          for (const row of popup.querySelectorAll("li.row")) {
            row.querySelector("i").classList.toggle("checked", row === li);
          }
          summary.innerHTML = `<span class="picked-tag">${name}</span>`;
        });
      }
      popup.querySelector(".ok").addEventListener("click", () => {
        clicks.push("ok");
        input.value = picked;
        popup.remove();
      });
      doc.body.append(popup);
    });
    const res = await h.api.operate(scanned(doc, label), value);
    assert.equal(res.ok, true, `${label}:${value} ${JSON.stringify(res)}`);
    assert.equal(input.value, expected, `${label}:${value}`);
    assert.deepEqual(clicks, [expected, "ok"], `${label}:${value}`);
  }
});

test("municipality with a disabled level-1 mark whose name commits and closes the popup still succeeds", async () => {
  // 直辖市一级单选圈带显式禁用类名，但点名字后页面直接收起并提交（平铺列表）：应交给常规提交核对，不能误报 no_option_match。
  const h = load(`<div class="item"><label class="title">籍贯</label>
    <div class="plain-select"><input type="text" readonly placeholder="请选择"></div></div>`);
  const { doc } = h;
  const input = doc.querySelector("input");
  const clicks = [];
  input.addEventListener("click", () => {
    if (doc.querySelector(".flat-disabled-mark-popup")) return;
    const popup = doc.createElement("div");
    popup.className = "flat-disabled-mark-popup";
    popup.innerHTML = `<ul class="opts">${["北京市", "上海市", "广东省"].map((name) =>
      `<li class="row"><i class="radio-disabled"></i><span class="lbl">${name}</span></li>`).join("")}</ul>`;
    for (const li of popup.querySelectorAll("li.row")) {
      li.querySelector(".lbl").addEventListener("click", () => {
        const name = li.querySelector(".lbl").textContent;
        clicks.push(name);
        input.value = name;
        popup.remove();
      });
    }
    doc.body.append(popup);
  });
  const res = await h.api.operate(scanned(doc, "籍贯"), "北京市");
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(input.value, "北京市");
  assert.deepEqual(clicks, ["北京市"]);
});

test("drilled second-level municipality that is already checked is not clicked again", async () => {
  // 下钻到二级同名直辖市时若这一项已是选中态（如重填），不再重复点勾选（免得把已选值点掉），直接点「确定」提交。
  const h = load(selectItem("f1", "籍贯", 100));
  const { doc } = h;
  const root = doc.querySelector(".phoenix-select"), shown = root.querySelector(".phoenix-select__selected");
  const events = [];
  root.addEventListener("click", () => {
    if (doc.querySelector(".checked-muni-dialog")) return;
    let level = 1;
    let picked = "北京市/北京市";
    const layer = doc.createElement("div");
    layer.className = "checked-muni-dialog";
    layer.innerHTML = `<div class="left"></div><div class="foot"><button type="button" class="ok">确定</button></div>`;
    const left = layer.querySelector(".left");
    const render = () => {
      left.innerHTML = level === 1
        ? `<div class="row"><i class="radio-disabled"></i><span class="lbl">北京市</span></div><div class="row"><i class="radio-disabled"></i><span class="lbl">安徽省</span></div>`
        : `<div class="row"><i class="radio${picked ? " radio-checked" : ""}" aria-checked="${picked ? "true" : "false"}"></i><span class="lbl">北京市</span></div>`;
    };
    left.addEventListener("click", (event) => {
      const radio = event.target.closest?.(".radio");
      if (radio) {
        events.push("toggle-radio");
        picked = picked ? "" : "北京市/北京市";
        render();
        return;
      }
      const lbl = event.target.closest?.(".lbl");
      if (lbl && level === 1 && lbl.textContent === "北京市") {
        events.push("drill:北京市");
        level = 2;
        render();
      }
    });
    layer.querySelector(".ok").addEventListener("click", () => {
      events.push("ok");
      shown.textContent = picked;
      layer.remove();
    });
    render();
    doc.body.append(layer);
  });
  const res = await h.api.operate(scanned(doc, "籍贯"), "北京市");
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(shown.textContent, "北京市/北京市");
  assert.deepEqual(events, ["drill:北京市", "ok"]);
});

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { JSDOM } = require("jsdom");
const { loadControlStack } = require("./helpers/load-extension.js");

const html = fs.readFileSync(require.resolve("./browser/fixtures/stress-control-drivers.html"), "utf8");
const visible = (el) => !el.closest("[hidden]");

function setup(t, id, timeoutMs = 400) {
  const { window: w } = new JSDOM(html, { runScripts: "outside-only" });
  t.after(() => w.close());
  loadControlStack(w);
  w.eval(w.document.getElementById("tree-fixture").textContent);
  const api = w.ResumeProControls.create({ isVisible: visible, timeoutMs, settleMs: 20 });
  const target = w.treeTarget(id);
  const { root, element: input } = target;
  const selected = () => Array.from(w.ResumeProCustomControls.readSelection(target).texts);
  return { w, doc: w.document, api, target, root, input, selected, events: w.treeEvents };
}

function search(input, query) {
  input.click();
  input.value = query;
  input.dispatchEvent(new input.ownerDocument.defaultView.Event("input", { bubbles: true }));
}

test("AntD tree titles and selected values ignore hidden copies and preserve split highlights", async (t) => {
  const { antdTreeOptions, antdTreeOptionNodes, antdSelectedValues } = await import("../src/controls/drivers/antd.js");
  const { doc, root, input } = setup(t, "multi");
  search(input, "深圳");
  const popup = doc.querySelector(".atsx-select-dropdown");
  const options = () => antdTreeOptions(popup, antdTreeOptionNodes(popup), { visible });
  assert.deepEqual(options().map((item) => item.text), ["广东", "深圳"]);
  const split = '<span>深</span>圳<span aria-hidden="true">深圳</span><span style="visibility:hidden">深圳</span><span hidden>深圳</span>';
  popup.querySelector(".atsx-clamp-content").innerHTML = split;
  assert.equal(options()[1].text, "深圳");
  options()[1].target.click();
  root.querySelector(".atsx-select-selection__choice__content").innerHTML = split;
  assert.deepEqual(antdSelectedValues(root, input, { multiple: true }), ["深圳"]);
  const single = doc.getElementById("single");
  single.insertAdjacentHTML("beforeend", `<span class="atsx-select-selection-selected-value">${split}</span>`);
  assert.deepEqual(antdSelectedValues(single, null), ["深圳"]);
});

test("AntD tree search commits and verifies the chip with one checkbox click", async (t) => {
  const { api, target, events, selected } = setup(t, "multi");
  const result = await api.operate(target, "深圳");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual([...events.queries], ["深圳"]);
  assert.deepEqual([...events.clicks], ["深圳"]);
  assert.deepEqual(selected(), ["深圳"]);
  assert.equal(api.check(target).ok, true);
});

test("UD tree search expands the parent, selects exact leaves and removes an extra tag", async (t) => {
  const { api, target, events, selected, input } = setup(t, "ud");
  const result = await api.operate(target, "深圳、广州");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(Array.from(result.observed.shape.options), ["广东"]);
  assert.deepEqual([...events.queries], ["深圳", "广州"]);
  assert.deepEqual([...events.clicks], ["深圳", "广州"]);
  assert.equal(events.expands, 0);
  assert.equal(input.value, "");
  assert.deepEqual(selected(), ["深圳", "广州"]);
  assert.equal(api.check(target).ok, true);
  assert.equal((await api.operate(target, "深圳")).ok, true);
  assert.deepEqual(selected(), ["深圳"]);
  assert.equal(events.clicks.length, 2);
});

test("UD tree disabled leaves cannot be toggled", async (t) => {
  const { api, target, events, selected } = setup(t, "ud");
  const result = await api.operate(target, "珠海");
  assert.equal(result.reason, "no_option_match", JSON.stringify(result));
  assert.equal(events.clicks.length, 0);
  assert.equal(events.expands, 0);
  assert.deepEqual(selected(), []);
});

test("UD virtual rows choose the deeper 北京 leaf even with a hidden row in between", async (t) => {
  const { api, target, input, doc, events, selected } = setup(t, "ud");
  const clicks = [];
  input.addEventListener("input", () => {
    if (!input.value) return;
    const [parent, leaf] = doc.querySelectorAll(".ud__tree__node");
    parent.after(Object.assign(doc.createElement("div"), { className: "ud__tree__node", hidden: true }));
    parent.addEventListener("click", () => clicks.push("parent"));
    leaf.addEventListener("click", () => clicks.push("leaf"));
  });
  const result = await api.operate(target, "北京");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(clicks, ["leaf"]);
  assert.deepEqual(selected(), ["北京"]);
  assert.equal(events.expands, 0);
});

test("UD branch indicators work at equal depth and ignore disabled expand buttons", async (t) => {
  const { udOptions } = await import("../src/controls/drivers/ud.js");
  const { doc, input } = setup(t, "ud");
  search(input, "北京");
  const popup = doc.querySelector(".ud__select__dropdown");
  assert.equal(popup.querySelector("[aria-expanded]"), null);
  const [parent, leaf] = popup.querySelectorAll(".ud__tree__node");
  leaf.querySelector(".ud__tree__node__indent").remove();
  const leafButton = leaf.querySelector("button");
  leafButton.disabled = true;
  leafButton.setAttribute("aria-expanded", "false");
  parent.parentElement.setAttribute("role", "treeitem");
  const read = () => udOptions(popup, { visible }).map((option) => option.leaf);
  assert.deepEqual(read(), [true, true]);
  leafButton.disabled = false;
  leafButton.classList.add("ud__tree__node__expandIcon-leaf");
  assert.deepEqual(read(), [true, true]);
  for (const indicator of [parent, parent.parentElement, parent.querySelector("button")]) {
    indicator.setAttribute("aria-expanded", "false");
    assert.deepEqual(read(), [false, true]);
    indicator.removeAttribute("aria-expanded");
  }
});

test("UD hidden tree rows leave the visible option available to the generic fallback", async (t) => {
  const { api, target, root, doc, input, selected } = setup(t, "ud");
  input.readOnly = true;
  root.addEventListener("click", () => {
    const popup = doc.querySelector(".ud__select__dropdown");
    popup.querySelector(".ud__tree").hidden = true;
    popup.insertAdjacentHTML("beforeend", '<div role="option">深圳</div>');
    popup.lastElementChild.onclick = () => {
      root.querySelector(".ud__select__selector").insertAdjacentHTML("afterbegin", '<span class="ud__tag">深圳</span>');
    };
  });
  const result = await api.operate(target, "深圳");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(selected(), ["深圳"]);
});

test("UD tree marks, disabled states and checkbox-free labels stay scoped to their row and dropdown", async (t) => {
  const { udOptions, isUdOption } = await import("../src/controls/drivers/ud.js");
  const { doc, input, root } = setup(t, "ud");
  search(input, "深圳");
  const popup = doc.querySelector(".ud__select__dropdown");
  const read = () => udOptions(popup, { visible });
  const label = popup.querySelectorAll(".ud__tree__node__label")[1];
  assert.deepEqual(Array.from(label.querySelectorAll("span > span"), (part) => part.textContent), ["深", "圳"]);
  assert.deepEqual(read().map((item) => item.full), ["广东", "深圳"]);
  const leaf = read()[1];
  assert.equal(isUdOption({ root }, leaf, { visible }), true);
  const box = leaf.node.querySelector("input");
  assert.equal(leaf.mark, box);
  assert.equal(leaf.target, box);
  for (const [node, attribute, value] of [
    [leaf.node, "aria-disabled", "true"],
    [leaf.node, "class", "ud__tree__node ud__tree__node-disabled"],
    [box.parentElement, "class", "ud__checkbox ud__checkbox-disabled"],
    [box, "disabled", ""]
  ]) {
    const before = node.getAttribute(attribute);
    node.setAttribute(attribute, value);
    assert.equal(read()[1].disabled, true, value);
    if (before === null) node.removeAttribute(attribute);
    else node.setAttribute(attribute, before);
  }
  popup.querySelector(".ud__tree__node__label").textContent = "深圳";
  assert.deepEqual(read().map((item) => item.disabled), [true, false], "prefer the matching leaf over its parent");
  const wrapper = box.closest("label");
  box.remove();
  assert.equal(read()[1].target, wrapper);
  wrapper.firstElementChild.classList.add("ud__checkbox-disabled");
  assert.equal(read()[1].disabled, true);
  popup.querySelectorAll("label").forEach((node) => node.remove());
  assert.equal(read()[1].mark, null);
  assert.equal(read()[1].target, leaf.node.querySelector(".ud__tree__node__label"));
  doc.body.append(leaf.node);
  assert.equal(isUdOption({ root }, leaf, { visible }), false);
});

test("UD tree does not toggle an already marked leaf while its tag is pending", async (t) => {
  const { api, target, input, doc, events } = setup(t, "ud");
  input.addEventListener("input", () => {
    if (!input.value) return;
    const boxes = doc.querySelectorAll(".ud__tree__node input");
    boxes[1].setAttribute("aria-checked", "true");
  });
  const result = await api.operate(target, "深圳");
  assert.equal(result.reason, "selection_not_committed");
  assert.equal(events.clicks.length, 0);
});

test("AntD empty markers must be visible, without options or a visible spinner", async (t) => {
  const { antdNotFound } = await import("../src/controls/drivers/antd.js");
  const { doc, input } = setup(t, "single");
  search(input, "深圳");
  const popup = doc.querySelector(".atsx-select-dropdown");
  const empty = () => antdNotFound(popup, []);
  assert.equal(empty(), true);
  assert.equal(antdNotFound(popup, [doc.createElement("li")]), false);
  popup.firstElementChild.style.display = "none";
  assert.equal(empty(), false);
  popup.innerHTML = '<span class="atsx-empty"></span><span class="atsx-spin-spinning">加载中</span>';
  assert.equal(empty(), false);
  popup.lastElementChild.hidden = true;
  assert.equal(empty(), true);
  popup.innerHTML = '<ul class="atsx-select-tree-empty"></ul>';
  assert.equal(empty(), true);
});

test("AntD filtered tree settles after the debounce window and before the polling timeout", async (t) => {
  const { api, target, input, events } = setup(t, "single", 2000);
  let started, cleared;
  input.addEventListener("input", () => {
    if (input.value) started = Date.now();
    else cleared = Date.now();
  });
  const result = await api.operate(target, "深圳");
  assert.equal(result.reason, "no_option_match", JSON.stringify(result));
  assert.equal(input.value, "");
  assert.deepEqual([...events.queries], ["深圳"]);
  assert.ok(cleared - started >= 400 && cleared - started < 1500, `query lasted ${cleared - started} ms`);
});

test("AntD marker alone confirms no match when the timeout is shorter than the quiet window", async (t) => {
  const { api, target, input, doc } = setup(t, "single", 120);
  input.addEventListener("input", () => {
    if (input.value) doc.querySelector(".atsx-empty").textContent = "";
  });
  const result = await api.operate(target, "深圳");
  assert.equal(result.reason, "no_option_match", JSON.stringify(result));
  assert.equal(input.value, "");
});

function renderCity(popup, root, input) {
  popup.innerHTML = '<div role="option">深圳</div>';
  popup.firstElementChild.onclick = () => {
    root.insertAdjacentHTML("beforeend", '<span class="atsx-select-selection-selected-value">深圳</span>');
    input.value = "";
    popup.remove();
  };
}

test("AntD waits for spinner-less initial options in a non-searchable select", async (t) => {
  const { api, target, input, root, doc, w } = setup(t, "single", 1000);
  input.readOnly = true;
  root.addEventListener("click", () => {
    const popup = doc.querySelector(".atsx-select-dropdown");
    popup.innerHTML = '<span class="atsx-empty">暂无数据</span>';
    w.setTimeout(() => renderCity(popup, root, input), 180);
  });
  const result = await api.operate(target, "深圳");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(api.check(target).ok, true);
});

for (const state of ["retained marker", "remounted marker", "popup spinner", "trigger spinner", "busy root"]) {
  test(`AntD tree waits for the filtered option with a ${state}`, async (t) => {
    const { api, target, input, root, doc, w } = setup(t, "single", 1200);
    root.addEventListener("click", () => {
      doc.querySelector(".atsx-select-dropdown").innerHTML = '<span class="atsx-empty">暂无数据</span>';
    });
    if (state === "retained marker") input.oninput = null;
    input.addEventListener("input", () => {
      if (!input.value) return;
      const popup = doc.querySelector(".atsx-select-dropdown");
      if (state === "busy root") root.setAttribute("aria-busy", "true");
      if (state.endsWith("spinner")) {
        const container = state === "popup spinner" ? popup : root;
        container.insertAdjacentHTML("beforeend", '<span class="atsx-spin-spinning">加载中</span>');
      }
      if (state.endsWith("marker")) {
        w.setTimeout(() => renderCity(popup, root, input), 180);
      } else {
        // A spinner can disappear one render before the new options arrive.
        w.setTimeout(() => {
          root.removeAttribute("aria-busy");
          doc.querySelector(".atsx-spin-spinning")?.remove();
          w.setTimeout(() => renderCity(popup, root, input), 30);
        }, 470);
      }
    });
    const result = await api.operate(target, "深圳");
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(api.check(target).ok, true);
  });
}

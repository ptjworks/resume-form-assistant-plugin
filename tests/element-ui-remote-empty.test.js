const test = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");
const scanner = require("../extension/field-scan.js");
const helpers = require("../extension/ai-helpers.js");
const { loadControlStack } = require("./helpers/load-extension.js");

function visible(el) {
  for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
    if (node.hidden || node.getAttribute?.("aria-hidden") === "true") return false;
    const css = node.ownerDocument?.defaultView?.getComputedStyle?.(node);
    if (css && (css.display === "none" || css.visibility === "hidden")) return false;
  }
  return true;
}

/**
 * Element UI 2 `filterable remote` select fixture modeled on real production markup
 * (`q.yingjiesheng.com`, Element UI 2.x):
 * - Closed input is `readonly`; clicking `.el-input` removes `readonly` without opening
 *   `.el-select-dropdown` while `options = []` and query is empty.
 * - Typing into the unlocked input triggers `onSearch(query, dropdown)` which controls
 *   the `.el-select-dropdown` popper visibility, `.el-select-dropdown__empty` loading/empty
 *   notices, and option list items.
 */
function elementUi2Remote(t, {
  label = "专业",
  placeholder = "请输入/选择",
  timeoutMs = 300,
  settleMs = 30,
  onSearch
}) {
  const dom = new JSDOM(
    `<form><div class="el-form-item"><label class="el-form-item__label">${label}</label>
      <div class="el-form-item__content"><div class="el-select">
        <div class="el-input el-input--suffix">
          <input type="text" readonly autocomplete="off" placeholder="${placeholder}" class="el-input__inner">
        </div>
      </div></div></div></form>`,
    { runScripts: "outside-only", pretendToBeVisual: true }
  );
  t.after(() => dom.window.close());
  const w = dom.window;
  const doc = w.document;
  loadControlStack(w);

  const api = w.ResumeProControls.create({
    timeoutMs,
    settleMs,
    isVisible: visible
  });
  const scanned = scanner.scanPage(doc, { isVisible: visible }).controls.find((c) => c.label === label);
  assert.ok(scanned, `expected scanned control for ${label}`);
  const target = {
    kind: "element",
    element: scanned.element,
    elements: scanned.elements,
    root: scanned.root,
    controlKind: scanned.controlKind,
    hints: {},
    binding: scanned
  };

  const root = doc.querySelector(".el-select");
  const input = root.querySelector("input");
  const trigger = root.querySelector(".el-input");
  const dropdown = doc.createElement("div");
  dropdown.className = "el-select-dropdown el-popper";
  dropdown.style.display = "none";
  dropdown.innerHTML =
    `<div class="el-scrollbar" style="display: none;">`
    + `<div class="el-select-dropdown__wrap el-scrollbar__wrap">`
    + `<ul class="el-scrollbar__view el-select-dropdown__list"></ul>`
    + `</div></div>`
    + `<p class="el-select-dropdown__empty" style="display: none;"></p>`;
  doc.body.append(dropdown);

  const scrollbar = dropdown.querySelector(".el-scrollbar");
  const listEl = dropdown.querySelector(".el-select-dropdown__list");
  const emptyEl = dropdown.querySelector(".el-select-dropdown__empty");

  const state = {
    model: "",
    open: false,
    queries: [],
    picks: [],
    timers: []
  };

  const schedule = (fn, ms) => {
    const id = setTimeout(fn, ms);
    state.timers.push(id);
    return id;
  };
  t.after(() => {
    for (const id of state.timers) clearTimeout(id);
  });

  const close = () => {
    state.open = false;
    dropdown.style.display = "none";
    input.readOnly = true;
    input.value = state.model;
  };

  const showEmpty = (text) => {
    dropdown.style.display = "";
    scrollbar.style.display = "none";
    listEl.innerHTML = "";
    emptyEl.textContent = text;
    emptyEl.style.display = "";
  };

  const showBlank = () => {
    dropdown.style.display = "";
    scrollbar.style.display = "";
    listEl.innerHTML = "";
    emptyEl.textContent = "";
    emptyEl.style.display = "none";
  };

  const showItems = (items, { customMarkup = false } = {}) => {
    dropdown.style.display = "";
    emptyEl.style.display = "none";
    emptyEl.textContent = "";
    scrollbar.style.display = "";
    listEl.innerHTML = "";
    for (const entry of items) {
      const text = typeof entry === "string" ? entry : entry.text;
      const disabled = Boolean(typeof entry === "object" && entry.disabled);
      const node = doc.createElement(customMarkup ? (entry.tag || "li") : "li");
      if (customMarkup) {
        node.className = entry.className || "major-row";
        if (disabled) node.classList.add("is-disabled");
        node.innerHTML = `<span>${text}</span>`;
      } else {
        node.className = `el-select-dropdown__item${disabled ? " is-disabled" : ""}`;
        node.innerHTML = `<span>${text}</span>`;
      }
      if (!disabled) {
        node.addEventListener("click", () => {
          state.model = text;
          state.picks.push(text);
          close();
        });
      }
      listEl.append(node);
    }
  };

  trigger.addEventListener("click", () => {
    state.open = true;
    input.readOnly = false;
    input.focus();
  });

  input.addEventListener("keydown", (event) => {
    if (event.key === "Escape") close();
  });

  input.addEventListener("input", () => {
    if (!state.open) return;
    const query = input.value;
    state.queries.push(query);
    onSearch?.(query, {
      dropdown,
      scrollbar,
      listEl,
      emptyEl,
      schedule,
      showEmpty,
      showBlank,
      showItems,
      close
    });
  });

  return { w, doc, api, target, root, input, dropdown, state };
}

test("Element UI 2 filterable remote: hidden on click, opens after typing with 加载中 (remote=yes), then selects rendered item", async (t) => {
  const h = elementUi2Remote(t, {
    timeoutMs: 350,
    onSearch(query, ui) {
      if (!query) return;
      ui.schedule(() => ui.showEmpty("加载中"), 25);
      ui.schedule(() => ui.showItems(["计算机科学与技术", "软件工程"]), 110);
    }
  });

  const result = await h.api.operate(h.target, "计算机科学与技术");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(h.state.model, "计算机科学与技术");
  assert.deepEqual(h.state.picks, ["计算机科学与技术"]);
  assert.deepEqual(h.state.queries, ["计算机科学与技术"]);
  assert.equal(result.observed.shape.remote, true);
  assert.equal(result.observed.shape.search, true);
  assert.equal(result.observed.shape.version, "element-ui");
  assert.equal(h.dropdown.style.display, "none");
  assert.equal(h.api.check(h.target).ok, true);
});

test("Element UI 2 filterable remote: slow 加载中 that never finishes reports options_timeout (not options_not_rendered) and remote=yes", async (t) => {
  const h = elementUi2Remote(t, {
    timeoutMs: 180,
    onSearch(query, ui) {
      if (!query) return;
      ui.schedule(() => ui.showEmpty("加载中"), 20);
    }
  });

  const result = await h.api.operate(h.target, "计算机科学与技术");
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.equal(result.reason, "options_timeout");
  assert.equal(result.observed.hasOptions, false);
  assert.equal(result.observed.shape.remote, true);
  assert.equal(result.observed.shape.search, true);
  assert.equal(result.observed.shape.spinner, true);
  assert.deepEqual(h.state.picks, []);
});

test("Element UI 2 filterable remote: slow loading exceeding single timeoutMs gets extended remainingLoadingWait and commits", async (t) => {
  const h = elementUi2Remote(t, {
    timeoutMs: 180,
    onSearch(query, ui) {
      if (!query) return;
      ui.schedule(() => ui.showEmpty("正在加载，请稍候"), 20);
      ui.schedule(() => ui.showItems(["计算机科学与技术"]), 320);
    }
  });

  const result = await h.api.operate(h.target, "计算机科学与技术");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(h.state.model, "计算机科学与技术");
  assert.equal(result.observed.shape.remote, true);
  assert.equal(h.api.check(h.target).ok, true);
});

test("Element UI 2 filterable remote: query-loop slow loading exceeding single timeoutMs gets extended remainingLoadingWait and commits", async (t) => {
  const h = elementUi2Remote(t, {
    timeoutMs: 180,
    onSearch(query, ui) {
      if (!query) return;
      ui.showEmpty("正在加载，请稍候");
      ui.schedule(() => ui.showItems(["计算机科学与技术"]), 320);
    }
  });
  // Open immediately on click with unrelated initial options so search runs in the queries loop
  h.root.querySelector(".el-input").addEventListener("click", () => {
    h.dropdown.style.display = "";
    h.dropdown.querySelector(".el-select-dropdown__empty").style.display = "none";
    h.dropdown.querySelector(".el-scrollbar").style.display = "";
    h.dropdown.querySelector(".el-select-dropdown__list").innerHTML =
      '<li class="el-select-dropdown__item"><span>哲学</span></li>';
  });

  const result = await h.api.operate(h.target, "计算机科学与技术");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(h.state.model, "计算机科学与技术");
  assert.equal(result.observed.shape.remote, true);
  assert.equal(h.api.check(h.target).ok, true);
});

test("Element UI 2 filterable remote: Loading... and .el-icon-loading spinner both trigger options_timeout with remote=yes", async (t) => {
  for (const mode of ["text", "icon"]) {
    await t.test(mode, async (t2) => {
      const h = elementUi2Remote(t2, {
        timeoutMs: 180,
        onSearch(query, ui) {
          if (!query) return;
          if (mode === "text") {
            ui.schedule(() => ui.showEmpty("Loading..."), 20);
          } else {
            ui.schedule(() => {
              ui.dropdown.style.display = "";
              ui.scrollbar.style.display = "none";
              ui.emptyEl.style.display = "";
              ui.emptyEl.innerHTML = '<i class="el-icon-loading"></i>';
            }, 20);
          }
        }
      });

      const result = await h.api.operate(h.target, "计算机科学与技术");
      assert.equal(result.ok, false, JSON.stringify(result));
      assert.equal(result.reason, "options_timeout");
      assert.equal(result.observed.hasOptions, false);
      assert.equal(result.observed.shape.remote, true);
    });
  }
});

test("Element UI 2 filterable remote: 无匹配数据 on annotated major falls back to stripped root query and commits exact standard major", async (t) => {
  const catalog = ["计算机科学与技术", "计算机科学与技术（师范）", "软件工程", "电子信息工程", "机械工程"];
  const cases = [
    ["计算机科学与技术（人工智能）", "计算机科学与技术"],
    ["软件工程(嵌入式)", "软件工程"],
    ["电子信息工程 - 通信方向", "电子信息工程"],
    ["机械工程-智能制造", "机械工程"]
  ];

  for (const [resumeMajor, expected] of cases) {
    await t.test(`${resumeMajor} -> ${expected}`, async (t2) => {
      const h = elementUi2Remote(t2, {
        timeoutMs: 350,
        onSearch(query, ui) {
          if (!query) return;
          ui.showEmpty("加载中");
          ui.schedule(() => {
            const hits = catalog.filter((item) => item.includes(query));
            if (hits.length) ui.showItems(hits);
            else ui.showEmpty("无匹配数据");
          }, 25);
        }
      });

      const result = await h.api.operate(h.target, resumeMajor);
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(h.state.model, expected);
      assert.deepEqual(h.state.picks, [expected]);
      assert.deepEqual(h.state.queries, [resumeMajor, expected]);
      assert.equal(h.api.check(h.target).ok, true);
    });
  }
});

test("Element UI 2 filterable remote: major root fallback never picks an unrelated direction when exact base option is absent", async (t) => {
  const h = elementUi2Remote(t, {
    timeoutMs: 350,
    onSearch(query, ui) {
      if (!query) return;
      ui.showEmpty("加载中");
      ui.schedule(() => {
        const catalog = ["计算机科学与技术（物联网）", "计算机科学与技术（网络安全）"];
        const hits = catalog.filter((item) => item.includes(query));
        if (hits.length) ui.showItems(hits);
        else ui.showEmpty("无匹配数据");
      }, 25);
    }
  });

  const result = await h.api.operate(h.target, "计算机科学与技术（人工智能）");
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.equal(result.reason, "no_option_match");
  assert.deepEqual(h.state.picks, []);
  assert.deepEqual(h.state.queries.filter(Boolean), ["计算机科学与技术（人工智能）", "计算机科学与技术"]);
});

test("Element UI 2 filterable remote: loading -> 无匹配数据 promptly reports no_option_match well under timeoutMs with hasOptions=false", async (t) => {
  const timeoutMs = 1200;
  let popupOpenedAt = 0;
  const h = elementUi2Remote(t, {
    timeoutMs,
    onSearch(query, ui) {
      if (!query) return;
      ui.schedule(() => {
        popupOpenedAt = Date.now();
        ui.showEmpty("加载中");
      }, 20);
      ui.schedule(() => ui.showEmpty("无匹配数据"), 80);
    }
  });

  const result = await h.api.operate(h.target, "量子计算工程");
  const afterOpenMs = Date.now() - popupOpenedAt;
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.equal(result.reason, "no_option_match");
  assert.equal(result.observed.hasOptions, false);
  assert.equal(result.observed.shape.remote, true);
  assert.ok(popupOpenedAt > 0, "expected popup to open");
  assert.ok(afterOpenMs < timeoutMs - 200, `expected prompt empty resolution after loading well under ${timeoutMs}ms, took ${afterOpenMs}ms`);
});

test("Element UI 2 filterable remote without :loading: idle 无数据/无匹配数据 waits for 650ms delayed result on typedFirst", async (t) => {
  const h = elementUi2Remote(t, {
    timeoutMs: 1200,
    onSearch(query, ui) {
      if (!query) return;
      ui.schedule(() => ui.showEmpty("无数据"), 20);
      ui.schedule(() => ui.showItems(["计算机科学与技术", "软件工程"]), 650);
    }
  });

  const result = await h.api.operate(h.target, "计算机科学与技术");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(h.state.model, "计算机科学与技术");
  assert.deepEqual(h.state.picks, ["计算机科学与技术"]);
  assert.equal(h.api.check(h.target).ok, true);
});

test("Element UI 2 filterable remote without :loading: clearing initial options to 无数据 waits for 650ms delayed query result", async (t) => {
  const h = elementUi2Remote(t, {
    timeoutMs: 1200,
    onSearch(query, ui) {
      if (!query) return;
      // Site clears initial options to [] before fetch() without binding :loading
      ui.showEmpty("无数据");
      ui.schedule(() => ui.showItems(["计算机科学与技术"]), 650);
    }
  });
  // Clicking the trigger opens immediately with unrelated initial options (so search runs in queries loop)
  h.root.querySelector(".el-input").addEventListener("click", () => {
    h.dropdown.style.display = "";
    h.dropdown.querySelector(".el-select-dropdown__empty").style.display = "none";
    h.dropdown.querySelector(".el-scrollbar").style.display = "";
    h.dropdown.querySelector(".el-select-dropdown__list").innerHTML =
      '<li class="el-select-dropdown__item"><span>哲学</span></li><li class="el-select-dropdown__item"><span>历史学</span></li>';
  });

  const result = await h.api.operate(h.target, "计算机科学与技术");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(h.state.model, "计算机科学与技术");
  assert.deepEqual(h.state.picks, ["计算机科学与技术"]);
  assert.equal(h.api.check(h.target).ok, true);
});

test("Element UI 2 filterable remote without :loading: persistent 无匹配数据 cleanly reports no_option_match with hasOptions=false", async (t) => {
  const h = elementUi2Remote(t, {
    timeoutMs: 260,
    onSearch(query, ui) {
      if (!query) return;
      ui.schedule(() => ui.showEmpty("无匹配数据"), 20);
    }
  });

  const result = await h.api.operate(h.target, "量子计算工程");
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.equal(result.reason, "no_option_match");
  assert.equal(result.observed.hasOptions, false);
  assert.deepEqual(h.state.picks, []);
});

test("Element UI 2 filterable remote: genuinely blank dropdown without empty/loading notice still reports options_not_rendered", async (t) => {
  const h = elementUi2Remote(t, {
    timeoutMs: 220,
    onSearch(query, ui) {
      if (!query) return;
      ui.schedule(() => ui.showBlank(), 20);
    }
  });

  const result = await h.api.operate(h.target, "量子计算工程");
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.equal(result.reason, "options_not_rendered");
});

test("Element UI 2 custom list items inside .el-select-dropdown__list are read safely without ever treating empty notices as options", async (t) => {
  const h = elementUi2Remote(t, {
    timeoutMs: 350,
    onSearch(query, ui) {
      if (!query) return;
      ui.schedule(() => {
        ui.showItems(
          [
            { text: "禁用提示项", className: "custom-item", disabled: true },
            { text: "计算机科学与技术", className: "major-row" },
            { text: "软件工程", tag: "div", className: "custom-item" }
          ],
          { customMarkup: true }
        );
      }, 25);
    }
  });

  const result = await h.api.operate(h.target, "软件工程");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(h.state.model, "软件工程");
  assert.deepEqual(h.state.picks, ["软件工程"]);
  assert.equal(h.api.check(h.target).ok, true);
});

test("Element UI 2 custom list items: non-option ARIA roles like li.group-header[role='heading'] are never clicked or falsely accepted", async (t) => {
  let headingClicks = 0;
  const h = elementUi2Remote(t, {
    timeoutMs: 260,
    onSearch(query, ui) {
      if (!query) return;
      ui.schedule(() => {
        ui.dropdown.style.display = "";
        ui.emptyEl.style.display = "none";
        ui.scrollbar.style.display = "";
        ui.listEl.innerHTML =
          '<li class="group-header" role="heading">计算机科学与技术</li>'
          + '<li class="sep" role="separator">---</li>'
          + '<li class="hint" role="status">计算机科学与技术</li>';
        ui.listEl.querySelector('[role="heading"]').addEventListener("click", () => {
          headingClicks += 1;
        });
      }, 20);
    }
  });

  const result = await h.api.operate(h.target, "计算机科学与技术");
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.equal(headingClicks, 0, "group heading must never be clicked as an option");
  assert.equal(h.state.model, "");
  assert.equal(h.input.value, "");
});

test("elementSelectLoading, elementSelectEmpty, and elementSelectOptionNodes unit invariants and foreign-popup isolation", async (t) => {
  const {
    elementSelectEmpty,
    elementSelectLoading,
    elementSelectOptionNodes
  } = await import("../src/controls/drivers/element.js");

  const dom = new JSDOM(`<!doctype html><body>
    <div id="el-loading" class="el-select-dropdown"><p class="el-select-dropdown__empty">加载中</p></div>
    <div id="el-loading-custom" class="el-select-dropdown"><p class="el-select-dropdown__empty">正在加载，请稍候</p></div>
    <div id="el-plus-loading" class="el-select__popper"><div class="el-select-dropdown"><div class="el-select-dropdown__empty"><span>Loading</span></div></div></div>
    <div id="el-slot-loading" class="el-select-dropdown"><div class="el-select-dropdown__loading"><svg class="is-loading"></svg></div></div>
    <div id="el-empty" class="el-select-dropdown">
      <div class="el-scrollbar" style="display: none;"><ul class="el-select-dropdown__list"><li class="el-select-dropdown__item">旧选项</li></ul></div>
      <p class="el-select-dropdown__empty">无匹配数据</p>
    </div>
    <div id="el-empty-in-list" class="el-select-dropdown">
      <ul class="el-select-dropdown__list"><li class="el-select-dropdown__empty">暂无数据</li></ul>
    </div>
    <div id="el-unknown-empty" class="el-select-dropdown">
      <p class="el-select-dropdown__empty">请稍候</p>
    </div>
    <div id="el-custom-items" class="el-select-dropdown">
      <ul class="el-select-dropdown__list">
        <li class="el-select-group__title">热门专业</li>
        <div class="item-header">热门专业</div>
        <li class="item-footer">共 10 项</li>
        <li class="custom-item-title">工学分类</li>
        <li class="list-divider">---</li>
        <li class="group-header" role="heading">计算机科学与技术</li>
        <li class="sep" role="separator">---</li>
        <li class="pres" role="presentation">软件工程</li>
        <li class="grp" role="group">工学</li>
        <li class="st" role="status">共 2 项</li>
        <li class="al" role="alert">提示</li>
        <li class="pb" role="progressbar">50%</li>
        <li class="custom-row is-disabled">已停招</li>
        <li class="custom-row">暂无数据</li>
        <li class="custom-row">计算机科学与技术</li>
        <div class="major-item" role="menuitem">软件工程</div>
      </ul>
    </div>
    <div id="ant-foreign" class="ant-select-dropdown"><div class="ant-empty">暂无数据</div></div>
    <div id="ivu-foreign" class="ivu-select-dropdown"><ul class="ivu-select-not-found"><li>无匹配数据</li></ul></div>
    <div id="fusion-foreign" class="next-overlay-wrapper"><ul class="next-menu"><li>软件工程</li></ul></div>
    <div id="arco-foreign" class="arco-select-popup"><ul class="arco-select-popup-inner"><li>软件工程</li></ul></div>
  </body>`, { pretendToBeVisual: true });
  t.after(() => dom.window.close());
  const doc = dom.window.document;
  const h = { visible };

  for (const id of ["el-loading", "el-loading-custom", "el-plus-loading", "el-slot-loading"]) {
    const popup = doc.getElementById(id);
    assert.equal(elementSelectLoading(popup, h), true, `${id} must be loading`);
    assert.equal(elementSelectEmpty(popup, h), false, `${id} must not be confirmed empty while loading`);
    assert.deepEqual(elementSelectOptionNodes(popup, h), [], `${id} must yield 0 options`);
  }

  for (const id of ["el-empty", "el-empty-in-list"]) {
    const popup = doc.getElementById(id);
    assert.equal(elementSelectLoading(popup, h), false, `${id} must not be loading`);
    assert.equal(elementSelectEmpty(popup, h), true, `${id} must be confirmed empty`);
    assert.deepEqual(elementSelectOptionNodes(popup, h), [], `${id} must never treat empty notice as option`);
  }

  // Unknown .el-select-dropdown__empty text must NOT be misclassified as confirmed empty or option
  const unknownEmpty = doc.getElementById("el-unknown-empty");
  assert.equal(elementSelectLoading(unknownEmpty, h), false);
  assert.equal(elementSelectEmpty(unknownEmpty, h), false);
  assert.deepEqual(elementSelectOptionNodes(unknownEmpty, h), []);

  const customPopup = doc.getElementById("el-custom-items");
  assert.equal(elementSelectLoading(customPopup, h), false);
  assert.equal(elementSelectEmpty(customPopup, h), false);
  assert.deepEqual(
    elementSelectOptionNodes(customPopup, h).map((n) => n.textContent.trim()),
    ["计算机科学与技术", "软件工程"]
  );

  // Foreign library popups must never match Element loading/empty/list fallbacks
  for (const id of ["ant-foreign", "ivu-foreign", "fusion-foreign", "arco-foreign"]) {
    const foreign = doc.getElementById(id);
    assert.equal(elementSelectLoading(foreign, h), false, `${id} must not match elementSelectLoading`);
    assert.equal(elementSelectEmpty(foreign, h), false, `${id} must not match elementSelectEmpty`);
    assert.deepEqual(elementSelectOptionNodes(foreign, h), [], `${id} must not match elementSelectOptionNodes`);
  }
});

test("optionSearchPlan conservative base-term fallback preserves education/english/short/hyphenated negatives", async () => {
  const { optionSearchPlan, searchBaseTerm } = await import("../src/controls/core/options.js");

  // Positive major / annotated cases
  assert.deepEqual(
    optionSearchPlan(helpers, "计算机科学与技术（人工智能方向）", "专业", false).queries,
    ["计算机科学与技术（人工智能方向）", "计算机科学与技术"]
  );
  assert.deepEqual(
    optionSearchPlan(helpers, "软件工程(嵌入式)", "专业", false).queries,
    ["软件工程(嵌入式)", "软件工程"]
  );
  assert.deepEqual(
    optionSearchPlan(helpers, "电子信息工程 - 通信方向", "专业", false).queries,
    ["电子信息工程 - 通信方向", "电子信息工程"]
  );
  assert.deepEqual(
    optionSearchPlan(helpers, "Computer Science (AI Track)", "Major", false).queries,
    ["Computer Science (AI Track)", "Computer Science"]
  );

  // Negative cases: education level must NOT strip unfinished qualifiers
  assert.deepEqual(
    optionSearchPlan(helpers, "本科（未毕业）", "学历", false).queries,
    ["本科（未毕业）"]
  );
  // Negative cases: English level keeps English-level alternatives untouched, including case/whitespace variants
  assert.deepEqual(
    optionSearchPlan(helpers, "CET6", "英语等级", true).queries,
    ["CET6", "六级"]
  );
  assert.deepEqual(
    optionSearchPlan(
      { ...helpers, optionSearchText: (v) => v, englishLevelSearchAlternative: () => "CET6" },
      "cet6",
      "英语等级",
      true
    ).queries,
    ["cet6", "CET6"]
  );
  assert.deepEqual(
    optionSearchPlan(
      { ...helpers, optionSearchText: (v) => v, englishLevelSearchAlternative: () => "CET 6" },
      "CET-6",
      "英语等级",
      true
    ).queries,
    ["CET-6", "CET 6"]
  );
  // Negative cases: too-short bases, dates, and hyphenated ASCII compounds are never stripped
  for (const unchanged of [
    "AI（深度学习）",
    "C++(后端)",
    "法(民商)",
    "2024-06",
    "2024 (Spring)",
    "Full-Time",
    "Self-Employed",
    "Computer-Science",
    "Data-Science"
  ]) {
    assert.equal(searchBaseTerm(unchanged), "", `must not strip ${unchanged}`);
    assert.deepEqual(optionSearchPlan(helpers, unchanged, "专业", false).queries, [unchanged]);
  }
});

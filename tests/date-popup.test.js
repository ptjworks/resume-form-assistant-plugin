// #301 日期框和残留弹层（#418 南航、#417 智联、北森、hotjob 的上报）：
// - ant-design-vue 1.x 的日历过一拍才把框里打的字交给日历，同一拍回车提交的是今天。
// - 上一个下拉、联想框、日历没收起或正在退场，下一个控件点开时不能把它当成自己的弹层。
// - 库下拉失败后收起自己的弹层：AntD 可搜索的下拉焦点在搜索框里；Element 的下拉失焦不收。
// - 日期写法：分隔符两边带空格的单个日期，一段起止按题目取开始或结束。
// 页面组件按排查时在真组件上看到的行为写替身。只有虚构的值。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const scanner = require("../extension/field-scan.js");
const helpers = require("../extension/ai-helpers.js");
const core = require("../extension/feedback-core.js");

const visible = (el) => !el.closest("[hidden]");
function load(html, options = {}) {
  const dom = new JSDOM(`<form>${html}</form>`, { runScripts: "outside-only" });
  const w = dom.window;
  for (const file of ["ai-helpers.js", "boss-campus.js", "custom-controls.js", "control-adapters.js"]) w.eval(fs.readFileSync(`extension/${file}`, "utf8"));
  const api = w.ResumeProControls.create({ timeoutMs: 300, settleMs: 35, isVisible: visible, ...options });
  return { w, doc: w.document, api };
}
function scanned(doc, label) {
  const control = scanner.scanPage(doc, { isVisible: () => true }).controls.find((item) => item.label === label);
  assert.ok(control, `scanned ${label}`);
  return { kind: "element", element: control.element, elements: control.elements, root: control.root, controlKind: control.controlKind, binding: control, hints: {} };
}
const pad = (n) => String(n).padStart(2, "0");

function genericDate(t) {
  const h = load('<label>出生日期<span class="custom-date-picker"><input readonly placeholder="请选择日期"></span></label>');
  t.after(() => h.w.close());
  const target = scanner.scanPage(h.doc, { isVisible: visible }).controls[0];
  assert.equal(target.pickerType, "generic");
  const input = target.element;
  let layer;
  const show = (html, className = "custom-calendar") => {
    layer?.remove();
    layer = h.doc.createElement("div");
    layer.className = className;
    layer.innerHTML = html;
    h.doc.body.append(layer);
    return layer;
  };
  input.addEventListener("keydown", (event) => { if (event.key === "Escape") layer?.remove(); });
  return { ...h, input, target: { ...target, controlKind: "date" }, show };
}

const divCells = (count, label) => Array.from({ length: count }, (_, i) => `<div><span>${label(i + 1)}</span></div>`).join("");

function divCalendar(t) {
  const h = genericDate(t), clicks = [];
  let y = 2026, m = 10;
  const render = (mode) => {
    const html = mode === "year" ? `<span>2020-2029</span>${divCells(10, i => 2019 + i)}`
      : mode === "month" ? `<span>${y}年</span>${divCells(12, i => i + "月")}`
      : `<span>${y}年</span><span>${m}月</span><div class="prev-month"><span>29</span></div>${divCells(new Date(y, m, 0).getDate(), String)}`;
    const layer = h.show(html);
    layer.addEventListener("click", (event) => {
      const text = event.target.textContent;
      clicks.push(text);
      if (text.endsWith("年")) return render("year");
      if (mode === "day" && text.endsWith("月")) return render("month");
      if (mode === "year") { y = Number(text); return render("month"); }
      if (mode === "month") { m = parseInt(text, 10); return render("day"); }
      if (event.target.closest(".prev-month")) return;
      h.input.value = `${y}-${pad(m)}-${pad(text)}`;
      layer.remove();
    });
  };
  h.input.addEventListener("focus", () => render("day"));
  return { ...h, clicks };
}

test("#744 a read-only calendar with div/span cells can replace the whole panel between year, month and day", async (t) => {
  const h = divCalendar(t);
  const result = await h.api.operate(h.target, "2024-02-29");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.clicks, ["2026年", "2024", "2月", "29"]);
  assert.equal(h.input.value, "2024-02-29");
});

test("#744 a prev-month day is not a navigation button when switching months", async (t) => {
  const h = divCalendar(t);
  const result = await h.api.operate(h.target, "2026-09-05");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(h.clicks, ["10月", "9月", "5"]);
});

test("#744 the focus fallback finds a nested div calendar without scanning a distant date section", async (t) => {
  const h = genericDate(t);
  const far = h.doc.createElement("div");
  far.className = "date-archive";
  far.innerHTML = divCells(100, i => `记录${i}`);
  far.getBoundingClientRect = () => new h.w.DOMRect(0, 800, 300, 600);
  h.doc.body.append(far);
  const queries = t.mock.method(far, "querySelectorAll");
  // 聚焦就打开，点击时没有新节点，必须从附近的面板里找。外壳有日期类名但还有许多无关文字。
  h.input.addEventListener("focus", () => {
    const layer = h.show(`${divCells(10, i => `说明${i}`)}
      <div class="inner-calendar"><span>2020-2029</span>${divCells(10, i => 2019 + i)}</div>`, "date-section");
    layer.querySelector(".inner-calendar").addEventListener("click", (event) => {
      h.input.value = event.target.textContent;
      layer.remove();
    });
  });
  const result = await h.api.operate(h.target, "2026");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(h.input.value, "2026");
  assert.equal(queries.mock.calls.length, 0);
});

function yearPanel(t, header, cells = divCells(10, i => 2019 + i)) {
  const h = genericDate(t);
  h.input.addEventListener("click", () => {
    const layer = h.show(`${header}<div class="years">${cells}</div>`);
    layer.querySelector(".years").addEventListener("click", (event) => {
      h.input.value = event.target.textContent;
      layer.remove();
    });
  });
  return h;
}

test("#744 a single year heading does not compete with the same year in the grid", async (t) => {
  const h = yearPanel(t, "<span>2026年</span>");
  const result = await h.api.operate(h.target, "2026");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(h.input.value, "2026");
});

test("#744 a separately grouped year before the displayed decade remains selectable", async (t) => {
  const cells = `<div><span>2019</span></div><div>${divCells(10, i => 2019 + i)}</div>`;
  const h = yearPanel(t, "<span>2020-2029</span>", cells);
  const result = await h.api.operate(h.target, "2019");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(h.input.value, "2019");
});

test("#744 a separately grouped year inside the decade remains selectable when absent from the grid", async (t) => {
  const others = divCells(5, i => 2019 + i) + divCells(4, i => 2025 + i);
  const cells = `<div><span>2025</span></div><div>${others}</div>`;
  const h = yearPanel(t, "<span>2020-2029</span>", cells);
  const result = await h.api.operate(h.target, "2025");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(h.input.value, "2025");
});

for (const [name, cells] of [
  ["sibling", Array.from({ length: 10 }, (_, i) => `<div>${2020 + i}</div>`).join("")],
  ["wrapped", divCells(10, i => 2019 + i)],
]) {
  test(`#744 a numeric year heading identifies a grid of ${name} cells without navigation`, async (t) => {
    const h = yearPanel(t, "<span>2026</span>", cells);
    const result = await h.api.operate(h.target, "2026");
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(h.input.value, "2026");
  });
}

test("#744 with year navigation only the cell matching the numeric heading is clicked once", async (t) => {
  const h = yearPanel(t, '<button type="button" class="prev-year"></button><span>2026</span>');
  const clicks = [];
  h.doc.addEventListener("click", (event) => {
    if (event.target.closest(".custom-calendar")) clicks.push(event.target.closest(".years") ? event.target.textContent : "header");
  }, true);
  const result = await h.api.operate(h.target, "2026");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(clicks, ["2026"]);
});

test("#744 a list of ten years without a heading or navigation still rejects a year-only value", async (t) => {
  const h = yearPanel(t, "");
  const result = await h.api.operate(h.target, "2026");
  assert.equal(result.reason, "unsupported_control");
  assert.equal(h.input.value, "");
});

test("#744 a repeated year in the same group is not a numeric heading", async (t) => {
  const h = yearPanel(t, "", divCells(11, i => i === 1 ? 2026 : 2018 + i));
  const result = await h.api.operate(h.target, "2024");
  assert.equal(result.reason, "unsupported_control");
  assert.equal(h.input.value, "");
});

test("#744 six copies of the same year do not make a year grid even with a range heading", async (t) => {
  const h = yearPanel(t, "<span>2020-2029</span>", divCells(6, () => 2024));
  const result = await h.api.operate(h.target, "2024");
  assert.equal(result.reason, "unsupported_control");
});

test("#744 a plain list of years cannot commit just the year of a full date", async (t) => {
  const h = yearPanel(t, "");
  const result = await h.api.operate(h.target, "2024-02-29");
  assert.equal(h.input.value, "");
  assert.equal(result.reason, "unsupported_control");
});

test("#744 a spaced year range or a year navigation button identifies a div year grid", async (t) => {
  for (const header of ['<span>2020 - 2029</span>', '<button type="button" class="prev-decade"></button>']) {
    const h = yearPanel(t, header);
    const result = await h.api.operate(h.target, "2024");
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(h.input.value, "2024");
  }
});

test("#744 year range headings accept 年 and common separators", async (t) => {
  for (const range of ["2020 年 - 2029 年", "2020年-2029年", "2020年–2029", "2020~2029年", "2020年至2029年"]) {
    const h = yearPanel(t, `<span>${range}</span>`);
    const result = await h.api.operate(h.target, "2024");
    assert.equal(result.ok, true, `${range}: ${JSON.stringify(result)}`);
    assert.equal(h.input.value, "2024");
  }
});

test("#744 marked year cells need no heading or navigation button", async (t) => {
  const h = yearPanel(t, "", Array.from({ length: 6 }, (_, i) => `<span role="gridcell">${2020 + i}</span>`).join(""));
  const result = await h.api.operate(h.target, "2024");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(h.input.value, "2024");
});

function monthPanel(t, header, cells = divCells(12, i => i + "月")) {
  const h = genericDate(t);
  h.input.addEventListener("click", () => {
    const layer = h.show(`${header}<div class="months">${cells}</div>`);
    layer.querySelector(".months").addEventListener("click", (event) => {
      h.input.value = `2026-${pad(parseInt(event.target.textContent, 10))}`;
      layer.remove();
    });
  });
  return h;
}

test("#744 a calendar class alone does not make a list of months a month picker", async (t) => {
  const h = monthPanel(t, "");
  const result = await h.api.operate(h.target, "2026-07");
  assert.equal(h.input.value, "");
  assert.equal(result.reason, "unsupported_control");
});

test("#744 a year heading or year navigation identifies a div month picker", async (t) => {
  for (const header of ["<span>2026年</span>", "<span>2026</span>", '<button type="button" class="prev-year"></button>']) {
    const h = monthPanel(t, header);
    const result = await h.api.operate(h.target, "2026-07");
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(h.input.value, "2026-07");
  }
});

test("#744 a combined year and month heading identifies a div month picker", async (t) => {
  const h = monthPanel(t, "<span>2026年7月</span>");
  const result = await h.api.operate(h.target, "2026-11");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(h.input.value, "2026-11");
});

test("#744 marked month cells need no year heading or navigation button", async (t) => {
  const h = monthPanel(t, "", Array.from({ length: 12 }, (_, i) => `<span role="gridcell">${i + 1}月</span>`).join(""));
  const result = await h.api.operate(h.target, "2026-07");
  assert.equal(result.ok, true, JSON.stringify(result));
});

test("#744 time columns do not compete with the same day inside a datetime panel", async (t) => {
  const h = genericDate(t);
  h.input.addEventListener("click", () => {
    const layer = h.show(`<div class="datetime">
      <div class="days"><span>2026年3月</span>${divCells(31, String)}</div>
      <div class="ant-picker-time-panel">${divCells(24, i => pad(i - 1))}</div>
      <div class="spinner minute">${divCells(60, i => pad(i - 1))}</div>
    </div>`, "custom-calendar-time");
    layer.querySelector(".days").addEventListener("click", (event) => {
      h.input.value = `2026-03-${pad(event.target.textContent)}`;
      layer.remove();
    });
  });
  const result = await h.api.operate(h.target, "2026-03-12");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(h.input.value, "2026-03-12");
});

for (const [name, wrapper, time] of [
  ["time classes on the leaves", "days", '<span class="minute">12</span><span class="hour">12</span>'],
  ["a date-time wrapper", "date-time-body", '<div class="time"><span class="day-time">12</span></div>'],
]) {
  test(`#744 the day remains selectable with ${name}`, async (t) => {
    const h = genericDate(t);
    h.input.addEventListener("click", () => {
      const layer = h.show(`<div class="${wrapper}"><span>2026年3月</span>${divCells(31, String)}</div>${time}`);
      layer.firstElementChild.addEventListener("click", (event) => {
        h.input.value = `2026-03-${pad(event.target.textContent)}`;
        layer.remove();
      });
    });
    const result = await h.api.operate(h.target, "2026-03-12");
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(h.input.value, "2026-03-12");
  });
}

test("#744 a numeric dropdown without a calendar title is never used to pick a date", async (t) => {
  const h = genericDate(t), clicks = [];
  h.input.addEventListener("click", () => {
    h.show(divCells(31, String), "rank-dropdown").addEventListener("click", (event) => clicks.push(event.target.textContent));
  });
  const result = await h.api.operate(h.target, "2024-02-12");
  assert.equal(result.reason, "unsupported_control");
  assert.equal(result.observed.popupRole, "component");
  assert.deepEqual(clicks, []);
});

test("#744 a calendar recognized by content still respects a disabled day wrapper", async (t) => {
  const h = genericDate(t), clicks = [];
  h.input.addEventListener("click", () => {
    const layer = h.show(`<span>2024年2月</span>${divCells(28, String)}<div aria-disabled="true"><span>29</span></div>`, "popup");
    layer.addEventListener("click", (event) => clicks.push(event.target.textContent));
  });
  const result = await h.api.operate(h.target, "2024-02-29");
  assert.equal(result.reason, "no_option_match");
  assert.deepEqual(clicks, []);
});

test("#744 a calendar class alone does not spend the full mode wait on an unrecognizable popup", async (t) => {
  const h = genericDate(t);
  h.input.addEventListener("click", () => h.show(divCells(31, String)));
  const result = await h.api.operate(h.target, "2024-02-12");
  assert.equal(result.reason, "unsupported_control");
  assert.equal(result.observed.popupRole, "calendar");
  const { waitMs, openMs } = result.observed.shape;
  assert.ok(waitMs - openMs >= 400, `waited ${waitMs - openMs}ms for the mode`);
  assert.ok(waitMs - openMs < 1400, `waited ${waitMs - openMs}ms for the mode`);
});

test("#744 a calendar can go blank for over half a second after showing its title", async (t) => {
  const h = genericDate(t);
  h.input.addEventListener("click", () => {
    const title = "<span>2024年</span><span>2月</span>";
    const layer = h.show(title);
    h.w.setTimeout(() => layer.replaceChildren(), 200);
    h.w.setTimeout(() => { layer.innerHTML = title + divCells(29, String); }, 900);
    layer.addEventListener("click", (event) => {
      h.input.value = `2024-02-${pad(event.target.textContent)}`;
      layer.remove();
    });
  });
  const result = await h.api.operate(h.target, "2024-02-12");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(h.input.value, "2024-02-12");
});

test("#744 a year range and arrows keep the calendar open for late year cells", async (t) => {
  const h = genericDate(t);
  h.input.addEventListener("click", () => {
    const layer = h.show(`<span class="prev-year">‹</span><span>2020年–2029年</span>
      <span class="next-year">›</span><div class="years"></div>`);
    const years = layer.querySelector(".years");
    h.w.setTimeout(() => { years.innerHTML = divCells(10, i => 2019 + i); }, 900);
    years.addEventListener("click", (event) => {
      h.input.value = event.target.textContent;
      layer.remove();
    });
  });
  const result = await h.api.operate(h.target, "2026");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(h.input.value, "2026");
});

test("#744 the opening animation can reveal the title first and the cells later", async (t) => {
  const h = genericDate(t);
  h.input.addEventListener("click", () => {
    const layer = h.show("<span>一</span><span>二</span>");
    h.w.setTimeout(() => { layer.innerHTML = "<span>2024 年 2 月</span>"; }, 200);
    h.w.setTimeout(() => { layer.insertAdjacentHTML("beforeend", divCells(29, String)); }, 800);
    layer.addEventListener("click", (event) => {
      h.input.value = `2024-02-${pad(event.target.textContent)}`;
      layer.remove();
    });
  });
  const result = await h.api.operate(h.target, "2024-02-12");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(h.input.value, "2024-02-12");
});

// ant-design-vue 1.x / antd 3 的 DatePicker（span.ant-calendar-picker，扫描时是通用下拉）：点框打开挂在 body 下的日历，
// 日历上面有能打字的日期框。今天固定为 2026-10-22。
// lag：打的字过多久才交给日历（Vue 2 要过一拍，antd 3 的 React 是同步的，给 null）。
// 回车提交的是日历当前的日子，没选过是今天。english：年月标题是 Oct 2026，插件认不出。
// prefix：日历弹层用的 antd 类名前缀（ConfigProvider prefixCls），默认 ant。
function antCalendar({ label = "出生日期", lag = 0, english = false, value = "", prefix = "ant" } = {}) {
  const P = (html) => prefix === "ant" ? html : html.replaceAll("ant-calendar", `${prefix}-calendar`);
  const h = load(`<div class="ant-form-item"><div class="ant-form-item-label"><label title="${label}">${label}</label></div>
    <div class="ant-form-item-control"><span class="ant-calendar-picker"><div><input readonly placeholder="请选择日期" class="ant-calendar-picker-input ant-input" value="${value}"></div></span></div></div>`);
  const { doc } = h;
  const field = doc.querySelector(".ant-calendar-picker-input");
  let layer = null, year = 2026, month = 10, picked = value || null;
  const enters = [], times = {};
  const draw = () => {
    const days = new Date(year, month, 0).getDate();
    const sel = picked && picked.startsWith(`${year}-${pad(month)}`) ? Number(picked.slice(8)) : 0;
    layer.querySelector(P(".ant-calendar-header")).innerHTML = P(english
      ? `<span class="ant-calendar-my-select">${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][month - 1]} ${year}</span>`
      : `<a class="ant-calendar-prev-year-btn"></a><a class="ant-calendar-prev-month-btn"></a><span class="ant-calendar-my-select"><a class="ant-calendar-year-select">${year}年</a><a class="ant-calendar-month-select">${month}月</a></span><a class="ant-calendar-next-month-btn"></a><a class="ant-calendar-next-year-btn"></a>`);
    layer.querySelector("tbody").innerHTML = P(`<tr>${Array.from({ length: days }, (_, i) => `<td class="ant-calendar-cell${i + 1 === sel ? " ant-calendar-selected-day" : ""}"><div class="ant-calendar-date">${i + 1}</div></td>`).join("")}</tr>`);
  };
  const take = (text) => {
    const hit = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
    if (!hit || !layer) return;
    picked = text; year = Number(hit[1]); month = Number(hit[2]); draw();
  };
  field.addEventListener("click", () => {
    if (layer) return;
    if (picked) { year = Number(picked.slice(0, 4)); month = Number(picked.slice(5, 7)); }
    layer = doc.createElement("div");
    layer.innerHTML = P(`<div class="ant-calendar-picker-container"><div class="ant-calendar"><div class="ant-calendar-panel">
      <div class="ant-calendar-input-wrap"><div class="ant-calendar-date-input-wrap"><input class="ant-calendar-input" placeholder="请选择日期" value="${picked || ""}"></div></div>
      <div class="ant-calendar-date-panel"><div class="ant-calendar-header"></div><div class="ant-calendar-body"><table><tbody></tbody></table></div></div></div></div></div>`);
    const input = layer.querySelector(P(".ant-calendar-input"));
    input.addEventListener("input", () => { times.typed = Date.now(); const text = input.value; if (lag === null) take(text); else setTimeout(() => take(text), lag); });
    input.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      times.enter = Date.now();
      const chosen = picked || "2026-10-22";
      enters.push(chosen);
      field.value = chosen; layer.remove(); layer = null;
    });
    layer.addEventListener("click", (event) => {
      const cell = event.target.closest("td");
      if (!cell) return;
      field.value = `${year}-${pad(month)}-${pad(cell.textContent.trim())}`; layer.remove(); layer = null;
    });
    doc.body.append(layer);
    draw();
  });
  return { ...h, field, enters, times, layer: () => layer, target: scanned(doc, label) };
}

test("ant-design-vue 1.x: Enter waits until the calendar has taken the typed date, so the form gets it and not today", async () => {
  for (const lag of [0, 40]) {
    const h = antCalendar({ lag });
    assert.equal(h.target.controlKind, "custom-select");
    const result = await h.api.operate(h.target, "2002-05-12");
    assert.equal(result.ok, true, `lag ${lag}: ${JSON.stringify(result)}`);
    assert.equal(h.field.value, "2002-05-12", `lag ${lag}`);
    assert.deepEqual(h.enters, ["2002-05-12"], `lag ${lag}`);
  }
});

test("ant-design-vue 1.x: a date in the month the calendar already shows still waits for the typed day", async () => {
  const h = antCalendar({ lag: 40 });
  const result = await h.api.operate(h.target, "2026-10-15");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(h.field.value, "2026-10-15");
});

// 页面很忙，日历过了等待上限（约 0.3 秒）还没接住打的字：这时回车交出的是日历原来指着的日子，不回车，改在日历里逐级点。
test("ant-design-vue 1.x: a calendar that has not taken the typed date by the end of the wait gets no Enter", async () => {
  const h = antCalendar({ lag: 450 });
  const result = await h.api.operate(h.target, "2002-05-12");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(h.field.value, "2002-05-12");
  assert.deepEqual(h.enters, [], "没有回车");
});

// 英文标题（Oct 2026）认不出年月、日历又过一拍才接住打的字：不马上回车，等日历上的字变了（换成 May 2026、选中 12 日）再回车。
test("ant-design-vue 1.x with a header the plugin cannot read still waits for the calendar before Enter", async () => {
  for (const date of ["2026-05-12", "2002-05-12"]) {
    const h = antCalendar({ lag: 40, english: true });
    const result = await h.api.operate(h.target, date);
    assert.equal(result.ok, true, `${date}: ${JSON.stringify(result)}`);
    assert.equal(h.field.value, date);
    assert.deepEqual(h.enters, [date]);
  }
});

// 网页把所有弹层都放进一个一直在、自己有大小、浮在页面上的空外壳里：点开前记浮层时不算它，里面新画的日历照样认。
test("a calendar drawn into an empty floating container that is always there is still the field's own", async () => {
  const h = antCalendar({ lag: 0 });
  const host = h.doc.createElement("div");
  host.className = "app-popup-container";
  host.style.position = "absolute";
  h.doc.body.append(host);
  h.doc.body.append = (node) => host.append(node);
  const result = await h.api.operate(h.target, "2002-05-12");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(h.field.value, "2002-05-12");
});

// 标题认不出、日历原来选着同一天（1 月 12 日）：选中的日子没变不算跟上，等标题也换了再回车。
test("ant-design-vue 1.x with an unreadable header and the same day already chosen waits for the header to change", async () => {
  const h = antCalendar({ lag: 40, english: true, value: "2001-01-12" });
  const result = await h.api.operate(h.target, "2002-05-12");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(h.field.value, "2002-05-12");
});

// 外壳里已经装着上一题留下的下拉（有字），这次的日历也画进同一个外壳：旧下拉那一支算旧的，新画进来的日历是自己的。
test("a calendar drawn into a floating container that still holds the last field's dropdown is still the field's own", async () => {
  const h = antCalendar({ lag: 0 });
  const host = h.doc.createElement("div");
  host.className = "app-popup-container";
  host.style.position = "absolute";
  h.doc.body.append(host);
  host.append(leavingDropdown(h.doc));
  h.doc.body.append = (node) => host.append(node);
  const result = await h.api.operate(h.target, "2002-05-12");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(h.field.value, "2002-05-12");
});

// 外壳里还有一层常驻的包装节点，上一题的下拉和这次的日历都放在它下面：新画的日历照样是自己的。
test("a calendar drawn under a wrapper that also holds the last field's dropdown is still the field's own", async () => {
  const h = antCalendar({ lag: 0 });
  const host = h.doc.createElement("div");
  host.className = "app-popup-container";
  host.style.position = "absolute";
  const wrapper = h.doc.createElement("div");
  wrapper.className = "popup-wrapper";
  host.append(wrapper);
  h.doc.body.append(host);
  wrapper.append(leavingDropdown(h.doc));
  h.doc.body.append = (node) => wrapper.append(node);
  const result = await h.api.operate(h.target, "2002-05-12");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(h.field.value, "2002-05-12");
});

// 换了类名前缀的 ant-design-vue 1.x（atsx-calendar-input）也等日历接住打的字再回车。
test("ant-design-vue 1.x with its own class prefix still waits for the calendar before Enter", async () => {
  const h = antCalendar({ lag: 40, prefix: "atsx" });
  const result = await h.api.operate(h.target, "2002-05-12");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(h.field.value, "2002-05-12");
});

test("antd 3 (React) takes the typed date at once and is not slowed down", async () => {
  const h = antCalendar({ lag: null });
  const result = await h.api.operate(h.target, "2002-05-12");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(h.field.value, "2002-05-12");
  // 等日历跟上最多 0.3 秒；同步更新的不用等满。
  // 比等满（0.3 秒）短就算没等满；留出机器忙时的余量。
  assert.ok(h.times.enter - h.times.typed < 250, `Enter ${h.times.enter - h.times.typed}ms after typing`);
});

test("a calendar that commits another date on Enter is reported as having changed the field, not as merely not chosen", async () => {
  // 标题认不出（Oct 2026），日历过 0.5 秒才收下打的字，等满了也没变：只好回车，回车交出的是今天。
  const h = antCalendar({ lag: 500, english: true });
  const result = await h.api.operate(h.target, "2002-05-12");
  assert.equal(result.ok, false);
  assert.equal(result.reason, "selection_not_committed");
  assert.equal(h.field.value, "2026-10-22");
  assert.equal(result.observed.after, "other");
  assert.equal(result.observed.popupRole, "calendar");
});

test("a calendar that leaves the original date in place is not reported as changed", async () => {
  // 日历过 0.5 秒才收下打的字，等不到：回车交出的是原来的日子。
  const h = antCalendar({ lag: 500, english: true, value: "2001-01-01" });
  const result = await h.api.operate(h.target, "2002-05-12");
  assert.equal(result.ok, false);
  assert.equal(h.field.value, "2001-01-01");
  assert.equal(result.observed.after, undefined);
});

// ---- 残留弹层 ----

// 上一个下拉选不上，弹层还开着；点开日期时它开始退场（改 class），和日历同时在变。
function leavingDropdown(doc, classes = "ant-select-dropdown ant-select-dropdown--single") {
  const stale = doc.createElement("div");
  stale.className = classes;
  stale.innerHTML = `<div><ul role="listbox" class="ant-select-dropdown-menu"><li role="option" class="ant-select-dropdown-menu-item">是</li><li role="option" class="ant-select-dropdown-menu-item">否</li></ul></div>`;
  doc.body.append(stale);
  return stale;
}

test("a date picker opened while the last field's dropdown is still leaving picks its own calendar", async () => {
  const h = antCalendar({ label: "可到岗日期", lag: null });
  const stale = leavingDropdown(h.doc);
  h.field.addEventListener("click", () => setTimeout(() => stale.classList.add("slide-up-leave"), 10));
  const result = await h.api.operate(h.target, "2026-07-01");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(h.field.value, "2026-07-01");
});

// Element UI 2 只读日期框：聚焦就打开日历（挂在 body 下，按年 → 月 → 日点）。
function elementDate(label = "入学时间", { inside = null } = {}) {
  const h = load(`<div class="el-form-item"><label class="el-form-item__label">${label}</label><div class="el-form-item__content">
    <div class="el-date-editor el-input"><input class="el-input__inner" readonly placeholder="选择日期"></div></div></div>`);
  const { doc } = h;
  const input = doc.querySelector(".el-input__inner");
  let panel = null, year = 2026, month = 10, view = "date";
  const months = ["一", "二", "三", "四", "五", "六", "七", "八", "九", "十", "十一", "十二"];
  const draw = () => {
    const days = new Date(year, month, 0).getDate();
    panel.innerHTML = `<div class="el-date-picker__header"><span class="el-date-picker__header-label year">${view === "year" ? `${Math.floor(year / 10) * 10} 年 - ${Math.floor(year / 10) * 10 + 9} 年` : `${year} 年`}</span>
      ${view === "date" ? `<span class="el-date-picker__header-label month">${month} 月</span>` : ""}</div>
      ${view === "date" ? `<table class="el-date-table"><tr>${Array.from({ length: days }, (_, i) => `<td class="available"><span>${i + 1}</span></td>`).join("")}</tr></table>` : ""}
      ${view === "year" ? `<table class="el-year-table"><tr>${Array.from({ length: 10 }, (_, i) => `<td><a class="cell">${Math.floor(year / 10) * 10 + i}</a></td>`).join("")}</tr></table>` : ""}
      ${view === "month" ? `<table class="el-month-table"><tr>${months.map((m) => `<td><a class="cell">${m}月</a></td>`).join("")}</tr></table>` : ""}`;
  };
  input.addEventListener("focus", () => {
    if (panel) return;
    panel = doc.createElement("div"); panel.className = "el-picker-panel el-date-picker el-popper";
    panel.addEventListener("click", (event) => {
      const el = event.target;
      if (el.matches(".year")) view = "year";
      else if (el.closest(".el-year-table")) { year = Number(el.textContent); view = "month"; }
      else if (el.closest(".el-month-table")) { month = months.indexOf(el.textContent.replace("月", "")) + 1; view = "date"; }
      else if (el.closest(".el-date-table")) { input.value = `${year}-${pad(month)}-${pad(el.textContent)}`; panel.remove(); panel = null; return; }
      else return;
      draw();
    });
    (inside ? doc.querySelector(inside) : doc.body).append(panel); draw();
  });
  const control = scanner.scanPage(doc, { isVisible: () => true }).controls.find((item) => item.label === label);
  return { ...h, input, panel: () => panel, target: { kind: "element", element: control.element, root: control.root, controlKind: "date", pickerType: "element", binding: control, hints: {} } };
}

test("a read-only Element date ignores a select dropdown the field before left open", async () => {
  // #417 智联：上一个可搜下拉没选成、下拉没收，Element 的定位脚本随后改它的 style。原来把它当成日期的弹层，报 unsupported_control。
  const h = elementDate();
  const stale = leavingDropdown(h.doc, "el-select-dropdown el-popper");
  stale.querySelectorAll("li").forEach((li) => { li.className = "el-select-dropdown__item"; });
  h.input.addEventListener("focus", () => setTimeout(() => { stale.style.top = "120px"; }, 10));
  const result = await h.api.operate(h.target, "2021-09-01");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(h.input.value, "2021-09-01");
});

test("#744 a nearby div calendar does not compete with the date picker's td grid", async (t) => {
  const h = elementDate();
  t.after(() => h.w.close());
  const filter = h.doc.createElement("div");
  filter.className = "filter-calendar";
  filter.innerHTML = `<span>2026年</span><span>10月</span>${divCells(31, String)}`;
  let filterClicks = 0;
  filter.addEventListener("click", () => { filterClicks += 1; });
  h.doc.body.append(filter);
  const result = await h.api.operate(h.target, "2026-10-12");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(h.input.value, "2026-10-12");
  assert.equal(filterClicks, 0);
});

test("a read-only Element date ignores another date's calendar still open next to it", async () => {
  const h = elementDate();
  const stale = h.doc.createElement("div");
  stale.className = "el-picker-panel el-date-picker el-popper";
  stale.innerHTML = `<div class="el-date-picker__header"><span class="el-date-picker__header-label">2026 年</span><span class="el-date-picker__header-label">10 月</span></div>
    <table class="el-date-table"><tr>${Array.from({ length: 31 }, (_, i) => `<td class="available"><span>${i + 1}</span></td>`).join("")}</tr></table>`;
  let staleClicks = 0;
  stale.addEventListener("click", () => { staleClicks += 1; });
  h.doc.body.append(stale);
  const result = await h.api.operate(h.target, "2021-09-01");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(h.input.value, "2021-09-01");
  assert.equal(staleClicks, 0, "nothing is clicked in the other calendar");
});

test("a page section marked as a listbox around the form does not hide the calendar opened inside it", async () => {
  const h = elementDate("入学时间", { inside: ".shell" });
  const form = h.doc.querySelector("form");
  const shell = h.doc.createElement("div");
  shell.className = "shell"; shell.setAttribute("role", "listbox");
  form.replaceWith(shell); shell.append(form);
  const result = await h.api.operate(h.target, "2021-09-01");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(h.input.value, "2021-09-01");
});

test("a text box retried through its suggestions ignores a list the field before left open", async () => {
  // hotjob 学校库：普通文本框，打字后贴着它冒出建议框。上一题的下拉还开着、这时开始退场。
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  const h = load(`<div class="ant-form-item"><div class="ant-form-item-label"><label title="毕业院校">毕业院校</label></div>
    <div class="ant-form-item-control"><input class="ant-input" type="text"></div></div>`, {
    normalizeText: (el, value) => String(value ?? ""),
    runTextLifecycle: async (el, value, sequential, guard, didWrite) => {
      el.focus(); await tick(); if (!guard()) return false;
      didWrite(); el.value = value; el.dispatchEvent(new h.w.Event("input", { bubbles: true })); await tick();
      el.blur(); return true;
    },
    waitTextCommit: () => new Promise((resolve) => setTimeout(resolve, 10)),
    inspectText: (el, expected, committed) => el.value === expected ? { ok: true, reason: "" } : { ok: false, reason: committed ? "value_reverted" : "value_not_committed" },
    replayFocusBlur: async () => {}, prefersSequential: () => false, dispatchTextInput: () => {}
  });
  const { doc } = h;
  const input = doc.querySelector("input");
  let model = "", box = null;
  input.addEventListener("input", () => {
    const query = input.value;
    setTimeout(() => {
      box?.remove(); box = null;
      if (!query || doc.activeElement !== input) return;
      box = doc.createElement("div"); box.className = "school-suggest";
      box.innerHTML = `<div class="row"><span>北京大学</span></div><div class="row"><span>北京大学医学部</span></div>`;
      box.querySelectorAll(".row").forEach((row) => row.addEventListener("click", () => { model = row.textContent; input.value = model; box.remove(); box = null; }));
      doc.body.append(box);
    }, 20);
  });
  input.addEventListener("blur", () => { box?.remove(); box = null; input.value = model; });
  const stale = leavingDropdown(doc);
  stale.querySelector("li").textContent = "北京大学";
  // 打字的同时它开始退场（class 变了），比建议框先动：插件不能把它当成建议框点。
  input.addEventListener("keydown", () => stale.classList.add("slide-up-leave"));
  const result = await h.api.operate(scanned(doc, "毕业院校"), "北京大学");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(input.value, "北京大学");
});

// ---- 库下拉失败后收起自己的弹层 ----

// AntD 3 / ant-design-vue 1.x 可搜索的下拉：点开后焦点在搜索框里；搜索框失焦 10ms 后收起（rc-select 的失焦计时器）。
function antdSearchable() {
  const h = load(`<div class="ant-form-item"><div class="ant-form-item-label"><label title="是否服从调剂">是否服从调剂</label></div>
    <div class="ant-form-item-control"><div class="ant-select ant-select-enabled ant-select-show-search"><div class="ant-select-selection ant-select-selection--single" role="combobox"
    aria-autocomplete="list" aria-haspopup="true" aria-controls="menu-9" aria-expanded="false" tabindex="0"><div class="ant-select-selection__rendered">
    <div class="ant-select-selection__placeholder">请选择</div><div class="ant-select-search ant-select-search--inline"><div class="ant-select-search__field__wrap">
    <input autocomplete="off" class="ant-select-search__field" value=""></div></div></div></div></div></div></div>`);
  const { doc } = h;
  const root = doc.querySelector(".ant-select"), combo = root.querySelector("[role=combobox]"), search = root.querySelector("input");
  const dropdown = doc.createElement("div");
  dropdown.className = "ant-select-dropdown ant-select-dropdown--single"; dropdown.hidden = true;
  dropdown.innerHTML = `<div id="menu-9"><ul role="listbox" class="ant-select-dropdown-menu"></ul></div>`;
  doc.body.append(dropdown);
  const draw = () => {
    const query = search.value;
    dropdown.querySelector("ul").innerHTML = ["是", "否"].filter((text) => !query || text.includes(query))
      .map((text) => `<li role="option" class="ant-select-dropdown-menu-item">${text}</li>`).join("")
      || `<li role="option" aria-disabled="true" class="ant-select-dropdown-menu-item ant-select-dropdown-menu-item-disabled">暂无数据</li>`;
  };
  root.addEventListener("click", () => { dropdown.hidden = false; combo.setAttribute("aria-expanded", "true"); draw(); search.focus(); });
  search.addEventListener("input", draw);
  search.addEventListener("blur", () => setTimeout(() => { dropdown.hidden = true; combo.setAttribute("aria-expanded", "false"); }, 10));
  return { ...h, dropdown, search, target: scanned(doc, "是否服从调剂") };
}

test("a failed searchable AntD 3 select loses focus from its search box, so its dropdown closes before the next field", async () => {
  const h = antdSearchable();
  const result = await h.api.operate(h.target, "服从");
  assert.equal(result.ok, false);
  assert.notEqual(h.doc.activeElement, h.search, "the search box is left");
  assert.equal(h.dropdown.hidden, true, "the dropdown has closed");
});

// Element UI 2：el-select 失焦不收，点外面（document 上按下、松开）收；它自己输入框外层的 Esc 收起并不再往外传。
// el-cascader 的 Esc 往外传到 window（对话框在那里收 Esc）。
function elementSelect({ cascader = false, dialog = false } = {}) {
  const control = cascader
    ? `<div class="el-cascader"><div class="el-input"><input class="el-input__inner" readonly placeholder="请选择"></div></div>`
    : `<div class="el-select"><div class="el-input"><input class="el-input__inner" readonly placeholder="请选择"></div></div>`;
  const field = `<div class="el-form-item"><label class="el-form-item__label">年级排名</label><div class="el-form-item__content">${control}</div></div>`;
  const h = load(dialog ? `<div class="el-dialog__wrapper"><div role="dialog" aria-modal="true" class="el-dialog"><div class="el-dialog__body">${field}</div></div></div>` : field);
  const { doc, w } = h;
  const root = doc.querySelector(cascader ? ".el-cascader" : ".el-select"), wrap = root.querySelector(".el-input");
  const dropdown = doc.createElement("div");
  dropdown.className = cascader ? "el-popper el-cascader__dropdown" : "el-select-dropdown el-popper"; dropdown.hidden = true;
  dropdown.innerHTML = cascader
    ? `<div class="el-cascader-panel"><div class="el-cascader-menu"><ul class="el-cascader-menu__list"><li class="el-cascader-node"><span class="el-cascader-node__label">前10%</span></li><li class="el-cascader-node"><span class="el-cascader-node__label">前30%</span></li></ul></div></div>`
    : `<ul class="el-select-dropdown__list"><li class="el-select-dropdown__item"><span>前10%</span></li><li class="el-select-dropdown__item"><span>前30%</span></li></ul>`;
  doc.body.append(dropdown);
  const seen = { escapes: 0, dialogClosed: 0 };
  w.addEventListener("keydown", (event) => { if (event.key === "Escape") { seen.escapes += 1; if (dialog) seen.dialogClosed += 1; } });
  (cascader ? root : wrap).addEventListener("click", () => { dropdown.hidden = false; });
  (cascader ? root : wrap).addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    dropdown.hidden = true;
    if (!cascader) event.stopPropagation();
  });
  let down = null;
  doc.addEventListener("mousedown", (event) => { down = event.target; });
  doc.addEventListener("mouseup", (event) => {
    const inside = (el) => root.contains(el) || dropdown.contains(el);
    if (down && !inside(down) && !inside(event.target)) dropdown.hidden = true;
  });
  const scan = scanner.scanPage(doc, { isVisible: () => true }).controls.find((item) => item.label === "年级排名");
  return { ...h, dropdown, seen, target: { kind: "element", element: scan.element, elements: scan.elements, root: scan.root, controlKind: scan.controlKind, binding: scan, hints: {} } };
}

test("a failed Element UI el-select closes its dropdown with Esc on its own box", async () => {
  const h = elementSelect();
  const result = await h.api.operate(h.target, "前15%");
  assert.equal(result.reason, "no_option_match");
  assert.equal(h.dropdown.hidden, true, "the dropdown has closed");
  assert.equal(h.seen.escapes, 0, "the Esc did not go past the select");
});

test("a failed Element UI el-select inside a dialog sends no Esc and is closed with a press next to it", async () => {
  const h = elementSelect({ dialog: true });
  const result = await h.api.operate(h.target, "前15%");
  assert.equal(result.reason, "no_option_match");
  assert.equal(h.dropdown.hidden, true, "the dropdown has closed");
  assert.equal(h.seen.escapes, 0);
  assert.equal(h.seen.dialogClosed, 0);
});

test("a failed Element UI el-cascader inside a dialog keeps the dialog open and closes its dropdown", async () => {
  const h = elementSelect({ cascader: true, dialog: true });
  const result = await h.api.operate(h.target, "前15%");
  assert.equal(result.ok, false);
  assert.equal(h.seen.dialogClosed, 0, "the dialog is still open");
  assert.equal(h.dropdown.hidden, true, "the dropdown has closed");
});

// ---- 日期写法 ----

// 北森日期题：phoenix-select 当触发框，点开日历，按年 → 月 → 日点。
function beisenDate(label, mode = "date", { format } = {}) {
  const written = (...parts) => format ? format(...parts) : parts.map((part, i) => (i ? pad(part) : part)).join("-");
  const h = load(`<div class="form-item"><label class="form-item__text">${label}</label><div class="form-item__control">
    <div class="phoenix-select phoenix-select--editable"><ul class="phoenix-select__content"><li class="phoenix-select__selected"></li><li class="phoenix-select__inputWrapper"><input class="phoenix-select__input"></li></ul></div></div></div>`);
  const { doc } = h;
  const root = doc.querySelector(".phoenix-select"), shown = root.querySelector(".phoenix-select__selected");
  let layer = null, year = 2026, month = 10, panel = mode;
  const draw = () => {
    const days = new Date(year, month, 0).getDate();
    const body = panel === "date" ? `<table><tbody><tr>${Array.from({ length: days }, (_, i) => `<td class="phoenix-calendar-cell" data-day="${i + 1}"><div class="phoenix-calendar-date">${i + 1}</div></td>`).join("")}</tr></tbody></table>`
      : panel === "month" ? `<table><tbody><tr>${Array.from({ length: 12 }, (_, i) => `<td data-month="${i + 1}"><a>${i + 1}月</a></td>`).join("")}</tr></tbody></table>`
      : `<table><tbody><tr>${Array.from({ length: 10 }, (_, i) => `<td data-year="${Math.floor(year / 10) * 10 + i}"><a>${Math.floor(year / 10) * 10 + i}</a></td>`).join("")}</tr></tbody></table>`;
    layer.innerHTML = `<div class="phoenix-date-picker"><div class="phoenix-calendar-header"><a class="phoenix-calendar-prev-year-btn"></a><span class="phoenix-calendar-year-select">${year}年</span>${panel === "date" ? `<span class="phoenix-calendar-month-select">${month}月</span>` : ""}<a class="phoenix-calendar-next-year-btn"></a></div>${body}</div>`;
  };
  root.addEventListener("click", () => {
    if (layer) return;
    layer = doc.createElement("div"); layer.className = "phoenix-unmodeled-layer";
    layer.addEventListener("click", (event) => {
      const el = event.target, cls = String(el.className || "");
      if (/prev-year/.test(cls)) year -= panel === "year" ? 10 : 1;
      else if (/next-year/.test(cls)) year += panel === "year" ? 10 : 1;
      else if (/year-select/.test(cls)) panel = "year";
      else if (/month-select/.test(cls)) panel = "month";
      else if (el.closest("td[data-year]")) { year = Number(el.closest("td").dataset.year); panel = "month"; }
      else if (el.closest("td[data-month]")) {
        month = Number(el.closest("td").dataset.month);
        if (mode === "month") { shown.textContent = written(year, month); layer.remove(); layer = null; return; }
        panel = "date";
      }
      else if (el.closest("td[data-day]")) { shown.textContent = written(year, month, Number(el.closest("td").dataset.day)); layer.remove(); layer = null; return; }
      else return;
      draw();
    });
    doc.body.append(layer); draw();
  });
  return { ...h, shown, target: scanned(doc, label) };
}

test("a date value the calendar cannot use is reported with the calendar it opened", async () => {
  const h = beisenDate("在校时间");
  const result = await h.api.operate(h.target, "2019.09-2023.06");
  assert.equal(result.reason, "invalid_date");
  assert.equal(result.observed.popupRole, "calendar");
});

test("a single date with spaces around its separators is read as that date", () => {
  assert.equal(helpers.normalizeDateValue("2019 - 09", "month"), "2019-09");
  assert.equal(helpers.normalizeDateValue("2019. 09", "month"), "2019-09");
  assert.equal(helpers.normalizeDateValue("2019 / 9 / 1", "date"), "2019-09-01");
  assert.equal(helpers.normalizeDateValue("2019 . 09 . 01 08:30", "datetime-local"), "2019-09-01T08:30");
  // 两个日期仍然不是一个日期。
  assert.equal(helpers.normalizeDateValue("2019 - 09 - 2023 - 06", "month"), "2019 - 09 - 2023 - 06");
});

test("a Beisen date given as 2019 - 09 is chosen", async () => {
  const h = beisenDate("开始时间");
  const result = await h.api.operate(h.target, "2019 - 09");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(h.shown.textContent, "2019-09-01");
  assert.equal(result.observed.dayDefaulted, true);
});

test("a Beisen date given with an English month name is chosen", async () => {
  for (const [value, shown] of [["Sept. 2019", "2019-09-01"], ["Sep 5, 2019", "2019-09-05"], ["Sep 2023", "2023-09-01"], ["Sep 2019 – Present", "2019-09-01"]]) {
    const h = beisenDate("开始时间");
    const result = await h.api.operate(h.target, value);
    assert.equal(result.ok, true, `${value}: ${JSON.stringify(result)}`);
    assert.equal(h.shown.textContent, shown, value);
    assert.equal(result.observed.popupRole, "calendar", value);
  }
});

// PR #645 审查：选完以后组件按英文月份名显示（「Sep 2023」），回读要认得出是同一天；数字写法的回读照旧。
const MONTH_ABBR = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const englishShown = (year, month, day) => (day ? `${MONTH_ABBR[month - 1]} ${day}, ${year}` : `${MONTH_ABBR[month - 1]} ${year}`);

test("a calendar that shows an English month-name date after the pick counts as committed", async () => {
  for (const [mode, value, shown] of [["month", "Sep 2023", "Sep 2023"], ["month", "2023-09", "Sep 2023"], ["date", "Sep 5, 2023", "Sep 5, 2023"]]) {
    const h = beisenDate("开始时间", mode, { format: englishShown });
    const result = await h.api.operate(h.target, value);
    assert.equal(result.ok, true, `${value}: ${JSON.stringify(result)}`);
    assert.equal(h.shown.textContent, shown, value);
  }
});

test("a numeric read-back still commits an English month-name value", async () => {
  const h = beisenDate("开始时间", "month");
  const result = await h.api.operate(h.target, "Sep 2023");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(h.shown.textContent, "2023-09");
});

test("a calendar that shows another English month after the pick is not committed", async () => {
  const h = beisenDate("开始时间", "month", { format: () => "Jan 2020" });
  const result = await h.api.operate(h.target, "Sep 2023");
  assert.equal(result.reason, "selection_not_committed", JSON.stringify(result));
  assert.equal(result.observed.after, "other");
});

test("a span of two dates gives the start or the end only when the question says which", () => {
  const pick = helpers.rangeDateValue;
  assert.equal(pick("2019.09-2023.06", "开始时间"), "2019.09");
  assert.equal(pick("2019.09 - 2023.06", "入学时间"), "2019.09");
  assert.equal(pick("2019年09月至2023年06月", "入职时间"), "2019年09月");
  assert.equal(pick("2019.09-2023.06", "结束时间"), "2023.06");
  assert.equal(pick("2019.09~2023.06", "毕业时间"), "2023.06");
  assert.equal(pick("2019-09-01 至 2023-06-30", "截止日期"), "2023-06-30");
  assert.equal(pick("2019-2023", "离职年份"), "2023");
  assert.equal(pick("2019.09-2023.06", "在校时间（开始）"), "2019.09");
  assert.equal(pick("2019.09-2023.06", "Start date"), "2019.09");
  assert.equal(pick("2019.09-2023.06", "Enrollment Date"), "2019.09");
  assert.equal(pick("2019.09-2023.06", "Graduation Date (Master)"), "2023.06");
  // 没写、两样都写了：原样交回，由日期控件报日期不对。
  assert.equal(pick("2019.09-2023.06", "在校时间"), "2019.09-2023.06");
  assert.equal(pick("2019.09-2023.06", "起止时间"), "2019.09-2023.06");
  // 「起」「止」单独成词才算（「（起）」「止：」），别的词里带的不算。
  assert.equal(pick("2019.09-2023.06", "在校时间（起）"), "2019.09");
  assert.equal(pick("2019.09-2023.06", "在校时间 止"), "2023.06");
  assert.equal(pick("2019.09-2023.06", "在校时间：止"), "2023.06");
  assert.equal(pick("2019.09-2023.06", "工作时间:起"), "2019.09");
  assert.equal(pick("2019.09-2023.06", "起始日期"), "2019.09");
  assert.equal(pick("2019.09-2023.06", "发起时间"), "2019.09-2023.06");
  assert.equal(pick("2019.09-2023.06", "起薪日期"), "2019.09-2023.06");
  assert.equal(pick("2019.09-2023.06", "出生日期 请选择日期，禁止填写未来日期"), "2019.09-2023.06");
  // #429 一个日期后面跟着至今：开始取日期，结束取「至今」（原来整段交回，结束题被当成 2019-09）。
  assert.equal(pick("2019.09-至今", "开始时间"), "2019.09");
  assert.equal(pick("2019.09-至今", "结束时间"), "至今");
  assert.equal(pick("2019.09至今", "在校时间（结束）"), "至今");
  assert.equal(pick("2019年9月 ~ 现在", "离职时间"), "现在");
  assert.equal(pick("2019.09-至今", "在校时间"), "2019.09-至今");
  // 别的不是一段起止的不动。
  assert.equal(pick("2019.09", "开始时间"), "2019.09");
  assert.equal(pick("北京 2019.09-至今", "开始时间"), "北京 2019.09-至今");
  assert.equal(pick("2019.09-现在在职", "结束时间"), "2019.09-现在在职");
  assert.equal(pick("2019.09-2023.06（全日制）", "开始时间"), "2019.09-2023.06（全日制）");
  assert.equal(pick("2019.09-2021.06-2023.06", "开始时间"), "2019.09-2021.06-2023.06");
  assert.equal(pick("", "开始时间"), "");
});

test("#481 Beisen education month pickers take the right end of an annotated span", async (t) => {
  const span = "2021.09 - 2026.06（预计毕业）";
  for (const [label, expected] of [["开始时间", "2021-09"], ["结束时间", "2026-06"]]) {
    const h = beisenDate(label, "month");
    t.after(() => h.w.close());
    const result = await h.api.operate(h.target, span);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(h.shown.textContent, expected);
  }
});

test("a Beisen start or end date given a span takes the start or the end; an unnamed one stays invalid", async () => {
  const start = beisenDate("开始时间");
  const first = await start.api.operate(start.target, "2019.09-2023.06");
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(start.shown.textContent, "2019-09-01");
  const end = beisenDate("结束时间");
  const second = await end.api.operate(end.target, "2019.09-2023.06");
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.equal(end.shown.textContent, "2023-06-01");
  const both = beisenDate("起止时间");
  assert.equal((await both.api.operate(both.target, "2019.09-2023.06")).reason, "invalid_date");
});

test("an Element read-only date and a native month box given a span take the side their question names", async () => {
  const h = elementDate("毕业时间");
  const result = await h.api.operate(h.target, "2019.09.01-2023.06.30");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(h.input.value, "2023-06-30");
  const native = load(`<label for="m">入学年月</label><input id="m" type="month">`);
  const box = native.doc.querySelector("input");
  const done = await native.api.operate({ kind: "element", element: box, root: box, controlKind: "text", binding: { label: "入学年月" }, hints: {} }, "2019.09-2023.06");
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.equal(box.value, "2019-09");
});

// ---- 一键填写里：回车写成了别的日期 ----

test("the fill report and the side panel say a date picker left another date in the field", async (t) => {
  const ROOT = path.join(__dirname, "..", "extension");
  const SCRIPTS = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8")).content_scripts[0].js;
  const dom = new JSDOM(`<!doctype html><html><body><form><div class="ant-form-item"><div class="ant-form-item-label"><label title="毕业时间">毕业时间</label></div>
    <div class="ant-form-item-control"><span class="ant-calendar-picker"><div><input readonly placeholder="请选择日期" class="ant-calendar-picker-input ant-input"></div></span></div></div></form></body></html>`,
  { runScripts: "outside-only", pretendToBeVisual: true, url: "https://forms.example.test/apply" });
  const w = dom.window, doc = w.document;
  t.after(() => w.close());
  const box = { top: 10, left: 10, width: 300, height: 30, right: 310, bottom: 40, x: 10, y: 10, toJSON() { return this; } };
  const none = { top: 0, left: 0, width: 0, height: 0, right: 0, bottom: 0, x: 0, y: 0, toJSON() { return this; } };
  const shownNode = (el) => { for (let node = el; node && node.nodeType === 1; node = node.parentElement) if (node.hidden) return false; return true; };
  w.Element.prototype.getBoundingClientRect = function () { return shownNode(this) ? box : none; };
  w.Element.prototype.getClientRects = function () { return shownNode(this) ? [box] : []; };
  w.Element.prototype.scrollIntoView = function () {};
  Object.defineProperty(doc, "readyState", { get: () => "loading", configurable: true });
  const listen = doc.addEventListener.bind(doc);
  doc.addEventListener = (type, ...rest) => (type === "DOMContentLoaded" ? undefined : listen(type, ...rest));
  w.__RESUME_PRO_TEST__ = true;
  w.confirm = () => true;
  const reports = [];
  const data = { templates: [{ id: "t", name: "虚构模板", fieldCount: 1 }],
    activeTemplate: { id: "t", name: "虚构模板", groups: [{ name: "基本信息", fields: [{ key: "毕业时间", value: "2024-07-01" }] }] },
    profile: { values: {}, family: [], custom: [] }, profileRevision: 0 };
  w.chrome = {
    runtime: { id: "test-extension", getURL: (file) => `chrome-extension://test-extension/${file}`, getManifest: () => ({ version: "0.4.4" }), onMessage: { addListener() {} },
      sendMessage: async (message) => {
        if (message.type === "FEEDBACK_AUTO") { reports.push(message.report.diagnostics); return null; }
        if (message.type === "DESKTOP_RESUME_READ") return { status: "ok", data };
        if (["ENSURE_AI_HOST", "AI_HOST_READY"].includes(message.type)) return { ready: true };
        if (message.type !== "AI_FILL") return {};
        const matches = message.formFields.filter((field) => field.label === "毕业时间").map((field) => ({ fieldId: field.fieldId, value: "2024-07-01" }));
        return { success: true, matches, diagnostics: { ruleMatches: 0, aiFields: message.formFields.length, aiMatches: matches.length, promptBytes: 100, errorCode: "none" } };
      } },
    storage: { local: { get: async () => ({}), set: async () => {} }, session: { get: async () => ({}), set: async () => {} }, onChanged: { addListener() {} } }
  };
  for (const file of SCRIPTS) w.eval(fs.readFileSync(path.join(ROOT, file), "utf8"));
  // 和上面 antCalendar 的 english 一样：标题认不出，回车交出今天。
  const field = doc.querySelector(".ant-calendar-picker-input");
  let layer = null;
  field.addEventListener("click", () => {
    if (layer) return;
    layer = doc.createElement("div");
    layer.innerHTML = `<div class="ant-calendar-picker-container"><div class="ant-calendar"><div class="ant-calendar-input-wrap"><input class="ant-calendar-input" value=""></div>
      <div class="ant-calendar-header"><span class="ant-calendar-my-select">Oct 2026</span></div>
      <table><tbody><tr>${Array.from({ length: 31 }, (_, i) => `<td><div class="ant-calendar-date">${i + 1}</div></td>`).join("")}</tr></tbody></table></div></div>`;
    layer.querySelector("input").addEventListener("keydown", (event) => { if (event.key === "Enter") { field.value = "2026-10-22"; layer.remove(); layer = null; } });
    doc.body.append(layer);
  });
  const helpersOf = w.ResumeProHighlightTest;
  helpersOf.setTextCommitWaitMs(10);
  const ui = { status: { textContent: "", className: "" }, diag: { value: "" }, cancel: { hidden: true, disabled: false, onclick: null }, fill: { disabled: false, textContent: "" } };
  const parts = { "#resume-pro-status": ui.status, "#resume-pro-diagnostics": { hidden: true, open: false }, "#resume-pro-diagnostics-text": ui.diag,
    "#resume-pro-cancel-fill": ui.cancel, "#resume-pro-ai-fill": ui.fill };
  helpersOf.setShadowRoot({ querySelectorAll: () => [], querySelector: (selector) => parts[selector] || null });
  const result = await helpersOf.handleAiFillClick({ currentTarget: ui.fill });
  assert.equal(result.filledCount, 0);
  assert.equal(field.value, "2026-10-22");
  // #497 等待的毫秒数每次不同，只看有没有。
  const lines = (reports.at(-1) || "").split("\n").filter((line) => line.startsWith("- "));
  assert.match(lines[0] || "", / open_ms=\d+ wait_ms=\d+ /);
  assert.deepEqual(lines.map((line) => line.replace(/ (?:open|wait)_ms=\d+/g, "")),
    ["- 毕业时间: input[text] readonly lib=antd opened=calendar after=other form=date spinner=no reason=selection_not_committed"]);
  assert.equal(core.diagnostics(reports.at(-1)), reports.at(-1));
  assert.match(`${ui.status.textContent}\n${ui.diag.value}`, /毕业时间（选成了别的日期）/);
});

test("#366 Beisen calendar whose input only previews on Enter or reverts on blur falls back to clicking year, month and day", async () => {
  for (const mode of ["preview-stays-open", "reverts-on-blur"]) {
    const h = load(`<div class="form-item"><label class="form-item__text">出生日期</label><div class="form-item__control">
      <div class="phoenix-select phoenix-select--editable"><ul class="phoenix-select__content"><li class="phoenix-select__selected"></li><li class="phoenix-select__inputWrapper"><input class="phoenix-select__input"></li></ul></div></div></div>`);
    const { doc } = h;
    const root = doc.querySelector(".phoenix-select"), shown = root.querySelector(".phoenix-select__selected"), triggerInput = root.querySelector(".phoenix-select__input");
    let layer = null, year = 2026, month = 10, panel = "date", cellCommitted = false;
    const draw = () => {
      const days = new Date(year, month, 0).getDate();
      const body = panel === "date" ? `<table><tbody><tr>${Array.from({ length: days }, (_, i) => `<td class="phoenix-calendar-cell" data-day="${i + 1}"><div class="phoenix-calendar-date">${i + 1}</div></td>`).join("")}</tr></tbody></table>`
        : panel === "month" ? `<table><tbody><tr>${Array.from({ length: 12 }, (_, i) => `<td data-month="${i + 1}"><a>${i + 1}月</a></td>`).join("")}</tr></tbody></table>`
        : `<table><tbody><tr>${Array.from({ length: 10 }, (_, i) => `<td data-year="${Math.floor(year / 10) * 10 + i}"><a>${Math.floor(year / 10) * 10 + i}</a></td>`).join("")}</tr></tbody></table>`;
      layer.innerHTML = `<div class="phoenix-date-picker"><input class="phoenix-calendar-input" value="${year}-${pad(month)}-01"><div class="phoenix-calendar-header"><a class="phoenix-calendar-prev-year-btn"></a><span class="phoenix-calendar-year-select">${year}年</span>${panel === "date" ? `<span class="phoenix-calendar-month-select">${month}月</span>` : ""}<a class="phoenix-calendar-next-year-btn"></a></div>${body}</div>`;
    };
    root.addEventListener("click", () => {
      if (layer) return;
      panel = "date";
      layer = doc.createElement("div"); layer.className = "common-unmodeled-layer";
      layer.addEventListener("keydown", (event) => {
        if (event.key !== "Enter") return;
        const val = layer.querySelector(".phoenix-calendar-input")?.value || "";
        shown.textContent = val;
        if (mode === "reverts-on-blur") { layer.remove(); layer = null; }
      });
      layer.addEventListener("click", (event) => {
        const el = event.target, cls = String(el.className || "");
        if (/prev-year/.test(cls)) year -= panel === "year" ? 10 : 1;
        else if (/next-year/.test(cls)) year += panel === "year" ? 10 : 1;
        else if (/year-select/.test(cls)) panel = "year";
        else if (/month-select/.test(cls)) panel = "month";
        else if (el.closest("td[data-year]")) { year = Number(el.closest("td").dataset.year); panel = "month"; }
        else if (el.closest("td[data-month]")) { month = Number(el.closest("td").dataset.month); panel = "date"; }
        else if (el.closest("td[data-day]")) {
          cellCommitted = true;
          shown.textContent = `${year}-${pad(month)}-${pad(el.closest("td").dataset.day)}`;
          layer.remove(); layer = null; return;
        } else return;
        draw();
      });
      doc.body.append(layer); draw();
    });
    triggerInput.addEventListener("blur", () => {
      if (!cellCommitted) { shown.textContent = ""; layer?.remove(); layer = null; }
    });
    const result = await h.api.operate(scanned(doc, "出生日期"), "2001-05-12");
    assert.equal(result.ok, true, `${mode}: ${JSON.stringify(result)}`);
    assert.equal(shown.textContent, "2001-05-12", mode);
    assert.equal(cellCommitted, true, mode);
  }
});

test("#407 hotjob slow suggestions (>1.5s) are waited for and picked without premature timeout", async () => {
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  const h = load(`<div class="ant-form-item"><div class="ant-form-item-label"><label title="专业">专业</label></div>
    <div class="ant-form-item-control"><input class="ant-input" type="text"></div></div>`, {
    timeoutMs: 2000,
    normalizeText: (el, value) => String(value ?? ""),
    runTextLifecycle: async (el, value, sequential, guard, didWrite) => {
      el.focus(); await tick(); if (!guard()) return false;
      didWrite(); el.value = value; el.dispatchEvent(new h.w.Event("input", { bubbles: true })); await tick();
      el.blur(); return true;
    },
    waitTextCommit: () => new Promise((resolve) => setTimeout(resolve, 10)),
    inspectText: (el, expected, committed) => el.value === expected ? { ok: true, reason: "" } : { ok: false, reason: committed ? "value_reverted" : "value_not_committed" },
    replayFocusBlur: async () => {}, prefersSequential: () => false, dispatchTextInput: () => {}
  });
  const { doc } = h;
  const input = doc.querySelector("input");
  let model = "", box = null, timer = null;
  input.addEventListener("input", () => {
    const query = input.value;
    clearTimeout(timer);
    timer = setTimeout(() => {
      box?.remove(); box = null;
      if (!query || doc.activeElement !== input) return;
      box = doc.createElement("div"); box.className = "major-suggest";
      box.innerHTML = `<div class="row"><span>计算机科学与技术</span></div><div class="row"><span>软件工程</span></div>`;
      box.querySelectorAll(".row").forEach((row) => row.addEventListener("click", () => { model = row.textContent; input.value = model; box.remove(); box = null; }));
      doc.body.append(box);
    }, 1700);
  });
  input.addEventListener("blur", () => { clearTimeout(timer); box?.remove(); box = null; input.value = model; });
  const result = await h.api.operate(scanned(doc, "专业"), "计算机科学与技术");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(input.value, "计算机科学与技术");
});

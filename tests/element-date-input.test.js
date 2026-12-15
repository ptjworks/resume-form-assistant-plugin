// #717、#718 可输入的 Element 单框：change 按组件格式解析，失焦收起时只留下收下的日期。
const test = require("node:test");
const assert = require("node:assert/strict");
const { openFramedPage } = require("./helpers/frame-page.js");

function editor(mode, id = "record", label = "登记日期") {
  return `<div class="el-form-item"><label for="${id}">${label}</label>
    <div class="el-date-editor el-input ${mode ? `el-date-editor--${mode}` : ""}">
      <input id="${id}" class="el-input__inner" placeholder="记录起始时间">
    </div></div>`;
}

function mount(input, format, display = value => value, tabOnly = false) {
  const log = { writes: [], days: [], opens: 0, panelWrites: 0, tabs: 0 };
  let model = "", panel;
  input.addEventListener("focus", () => {
    log.opens++;
    if (format !== "calendar") return;
    const doc = input.ownerDocument;
    panel = doc.createElement("div");
    panel.className = "el-picker-panel el-date-picker el-popper";
    panel.innerHTML = `<div class="el-date-picker__header"><span>2022 年</span><span>4 月</span></div>
      <input class="date-input"><table class="el-date-table"><tr>
      ${Array.from({ length: 30 }, (_, i) => `<td class="available"><span>${i + 1}</span></td>`).join("")}
      </tr></table>`;
    panel.addEventListener("input", () => log.panelWrites++);
    panel.addEventListener("click", event => {
      const day = event.target.closest("td")?.textContent;
      if (!day) return;
      log.days.push(Number(day));
      input.value = model = `2022/04/${day.padStart(2, "0")}`;
      panel.remove();
    });
    doc.body.append(panel);
  });
  input.addEventListener("input", () => log.writes.push(input.value));
  input.addEventListener("change", () => {
    const pattern = {
      date: /^\d{4}-\d{2}-\d{2}$/, month: /^\d{4}-\d{2}$/, year: /^\d{4}$/,
      datetime: /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/
    }[format];
    if (pattern?.test(input.value)) model = display(input.value);
  });
  const close = () => {
    panel?.remove();
    input.value = model;
  };
  // #717 Element UI 2 的单框按 Tab 收起，单独失焦时可能还留着未提交的字。
  if (!tabOnly) input.addEventListener("blur", close);
  input.parentElement.addEventListener("keydown", event => {
    if (event.keyCode !== 9) return;
    log.tabs++;
    if (tabOnly) close();
  });
  return log;
}

async function picker(t, mode, format, display, tabOnly) {
  const p = await openFramedPage({ top: `<form>${editor(mode)}</form>` });
  t.after(() => p.win.close());
  const input = p.find("record");
  const log = mount(input, format, display, tabOnly);
  const entry = { kind: "element", element: input, root: input.parentElement, controlKind: "date",
    pickerType: "element", pickerInputType: mode };
  return { ...p, input, log, entry, fillDate: raw => p.hooks.operateControl(entry, raw, { prepare: true }) };
}

test("#717 一键填写先读 Element 类名，含时间的占位不改变精度，未知精度先保留年月", async t => {
  const modes = ["date", "month", "year", "datetime", "time", "time-select", ""];
  const top = `<form>${modes.map((mode, i) => editor(mode, `slot${i}`, `记录日期${i}`)).join("")}</form>`;
  const p = await openFramedPage({ top, values: {
    记录日期0: "2022-04", 记录日期1: "2022-04", 记录日期2: "2022-04", 记录日期3: "2022-04-17T13:35", 记录日期6: "2022-04"
  } });
  t.after(() => p.win.close());
  const indices = [0, 1, 2, 3, 6];
  const logs = indices.map(i => mount(p.find(`slot${i}`), modes[i] || "month", undefined, true));
  await p.fill();
  assert.deepEqual(Array.from(p.aiRequests[0].formFields, field => field.pickerInputType),
    ["date", "month", "year", "datetime-local", "time", "time", ""]);
  const expected = ["2022-04-01", "2022-04", "2022", "2022-04-17 13:35:00", "2022-04"];
  assert.deepEqual(logs.map(log => log.writes), expected.map(value => [value]));
  assert.deepEqual(indices.map(i => p.find(`slot${i}`).value), expected);
  assert.match((await p.status()).status, /1 项日期资料里只有年月/);
});

test("#717 起止各用一个日框，取开始月份补 1 日，组件更换分隔符后仍算写上", async t => {
  const p = await picker(t, "date", "date", value => value.replaceAll("-", "/"));
  p.entry.binding = { label: "研习周期（开始）", rangePart: "开始" };
  const result = await p.fillDate("2022.04 - 2024.08");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.observed.dayDefaulted, true);
  assert.equal(p.input.value, "2022/04/01");
  assert.deepEqual(p.log.writes, ["2022-04-01"]);
});

test("#717 通用区间只填一头时，里面的 Element 日框补 1 日，退回后换精度再提交", async t => {
  const top = `<form><div class="row"><label class="row-label">研习周期</label>
    <div class="study-date-range-picker">
      <div class="el-date-editor el-date-editor--date"><input id="from" placeholder="研习开始时间"></div>
      <span>至</span>
      <div class="el-date-editor el-date-editor--date"><input id="to" placeholder="研习结束时间"></div>
    </div></div></form>`;
  for (const format of ["date", "month"]) {
    const p = await openFramedPage({ top, values: { "研习周期（开始）": "2022-04" } });
    t.after(() => p.win.close());
    const start = mount(p.find("from"), format, undefined, true);
    const end = mount(p.find("to"), "date");
    await p.fill();
    assert.deepEqual(Array.from(p.aiRequests[0].formFields, field => [field.pickerType, field.pickerInputType]),
      [["generic", "date"], ["generic", "date"]]);
    const expected = format === "date" ? ["2022-04-01"] : ["2022-04-01", "2022-04"];
    assert.deepEqual(start.writes, expected);
    assert.equal(start.tabs, expected.length);
    assert.equal(p.find("from").value, expected.at(-1));
    assert.equal(end.opens, 0);
    assert.deepEqual(end.writes, []);
    const { status } = await p.status();
    assert.match(status, /已填写 1 个字段/);
    assert.equal(status.includes("1 项日期资料里只有年月"), format === "date");
  }
});

test("#717 Element 区间两头按组件类型识别精度，不受日期或时间占位影响", async t => {
  const ranges = [
    ["monthrange", "研习周期", "日期", "month"],
    ["daterange", "筹备周期", "时间", "date"],
    ["datetimerange", "展示时段", "时间", "datetime-local"],
    ["timerange", "值班时段", "时间", "time"]
  ];
  const top = `<form>${ranges.map(([mode, label, unit]) => `
    <div class="row"><label class="row-label">${label}</label>
      <div class="el-date-editor el-range-editor el-date-editor--${mode}">
        <input class="el-range-input" placeholder="计划开始${unit}"><span>至</span>
        <input class="el-range-input" placeholder="计划结束${unit}">
      </div></div>`).join("")}</form>`;
  const p = await openFramedPage({ top });
  t.after(() => p.win.close());
  await p.fill();
  assert.deepEqual(Array.from(p.aiRequests[0].formFields, field => [field.pickerType, field.pickerInputType]),
    ranges.flatMap(([, , , type]) => [["element", type], ["element", type]]));
});

test("#718 月框按年月核对，日框只显示到月也不重写", async t => {
  for (const mode of ["month", "date"]) {
    const p = await picker(t, mode, mode, () => "2022年4月");
    const result = await p.fillDate("2022-04-17");
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.ok(!result.observed.dayDefaulted);
    assert.deepEqual(p.log.writes, [mode === "month" ? "2022-04" : "2022-04-17"]);
  }
});

test("#717 退回后只换一次精度，按最终显示决定是否补了 1 日", async t => {
  for (const [mode, format, writes] of [
    ["", "date", ["2022-04", "2022-04-01"]],
    ["date", "month", ["2022-04-01", "2022-04"]]
  ]) {
    const p = await picker(t, mode, format);
    const result = await p.fillDate("2022-04");
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(Boolean(result.observed.dayDefaulted), format === "date");
    assert.deepEqual(p.log.writes, writes);
    assert.equal(p.input.value, writes[1]);
  }
});

test("#717 单独失焦仍留着输入的字，等日历收起后再核对", async t => {
  const p = await picker(t, "date", "month", value => value.replace("-", "/"), true);
  const result = await p.fillDate("2022-04");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(p.log.tabs, 2);
  assert.deepEqual(p.log.writes, ["2022-04-01", "2022-04"]);
  assert.equal(p.input.value, "2022/04");
  assert.ok(!result.observed.dayDefaulted);
});

test("#718 月份被组件补成日时只接受 1 日，不能把资料中已有的日覆盖掉", async t => {
  for (const [raw, shown, ok] of [
    ["2022-04", "2022/4/1", true], ["2022-04", "2022/4/2", false], ["2022-04-17", "2022/4/1", false]
  ]) {
    const p = await picker(t, "month", "month", () => shown);
    p.input.addEventListener("blur", () => { p.input.readOnly = true; });
    const result = await p.fillDate(raw);
    assert.equal(result.ok, ok, JSON.stringify(result));
    if (ok) assert.equal(result.observed.dayDefaulted, true);
    else assert.equal(result.reason, "value_reverted");
    assert.deepEqual(p.log.writes, ["2022-04"]);
  }
});

test("#717 change 同步拒收时也能改按日写，页面还有校验提示时不再重试", async t => {
  const p = await picker(t, "", "date");
  p.input.addEventListener("change", () => {
    if (p.input.value === "2022-04") p.input.value = "";
    else p.input.setAttribute("aria-invalid", "true");
  });
  const result = await p.fillDate("2022-04");
  assert.equal(result.reason, "validation_not_cleared");
  assert.equal(result.observed.dayDefaulted, true);
  assert.deepEqual(p.log.writes, ["2022-04", "2022-04-01"]);
  assert.equal(p.log.opens, 2);
});

test("#717 两种精度都被退回后只点日期格，按原始日期复核", async t => {
  for (const day of ["", "-17"]) {
    const p = await picker(t, "date", "calendar");
    const api = p.win.ResumeProControls.create({ timeoutMs: 100, settleMs: 0, isVisible: el => !el.hidden });
    const result = await api.operate(p.entry, `2022-04${day}`, { prepare: true });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(Boolean(result.observed.dayDefaulted), !day);
    assert.deepEqual(p.log.writes, [`2022-04${day || "-01"}`, "2022-04"]);
    assert.deepEqual(p.log.days, [day ? 17 : 1]);
    assert.equal(p.log.panelWrites, 0);
    assert.equal(api.check(p.entry).ok, true);
    p.input.value = "2022/04/02";
    assert.equal(api.check(p.entry).reason, "value_reverted");
  }
});

test("#717 结束值为至今时不打开、不写入", async t => {
  const p = await picker(t, "date", "date");
  p.input.placeholder = "记录结束时间";
  for (const raw of ["至今", "2022.04 - present"]) {
    assert.equal((await p.fillDate(raw)).reason, "no_option_match");
  }
  assert.equal(p.log.opens, 0);
  assert.deepEqual(p.log.writes, []);
});

test("#717 手动替换按原值写一次，退回后不换精度也不点日历", async t => {
  const p = await picker(t, "date", "calendar");
  const result = await p.hooks.operateControl(p.entry, "2022-04");
  assert.equal(result.reason, "value_reverted");
  assert.deepEqual(p.log.writes, ["2022-04"]);
  assert.equal(p.log.tabs, 0);
  assert.deepEqual(p.log.days, []);
});

test("#718 通用组件只有包着 Element 单框才换精度", async t => {
  for (const element of [true, false]) {
    const p = await picker(t, "", "date");
    p.entry.pickerType = "generic";
    if (!element) p.entry.root.className = "date-picker";
    const result = await p.fillDate("2022-04");
    assert.equal(result.ok, element, JSON.stringify(result));
    assert.deepEqual(p.log.writes, element ? ["2022-04", "2022-04-01"] : ["2022-04"]);
    if (!element) assert.equal(p.log.tabs, 0);
  }
});

test("#717 重试聚焦后用户改了值，停止打字或点日历", async t => {
  for (const stopAt of [2, 3]) {
    const p = await picker(t, "date", "calendar");
    // jsdom 不能派发可信事件，直接调用控件层在输入框上注册的监听。
    const listen = p.input.addEventListener.bind(p.input);
    let edit;
    p.input.addEventListener = (type, handler, capture) => {
      if (type === "input" && capture === true) edit = handler;
      listen(type, handler, capture);
    };
    listen("focus", () => {
      if (p.log.opens !== stopAt) return;
      p.input.value = "2022-04-22";
      edit({ isTrusted: true });
    });
    const result = await p.fillDate("2022-04");
    assert.equal(result.reason, "value_changed");
    assert.equal(p.input.value, "2022-04-22");
    assert.equal(p.log.writes.length, stopAt - 1);
    assert.deepEqual(p.log.days, []);
  }
});

test("#717 换精度等弹层时用户点了日历，组件直接改值也要保留", async t => {
  const p = await picker(t, "date", "calendar");
  p.input.addEventListener("click", () => {
    if (p.log.opens !== 2) return;
    // #717 日历挂在表单外，点格子只更新组件的值，输入框上没有可信事件。
    const day = p.win.document.querySelector(".el-date-table td:nth-child(22)");
    p.win.setTimeout(() => day.click(), 10);
  });
  const edits = [];
  const result = await p.hooks.operateControl(p.entry, "2022-04", {
    prepare: true, beforeWrite: edited => { if (edited) edits.push(edited); return !edited; }
  });
  assert.equal(result.reason, "value_changed");
  assert.deepEqual(edits, [true]);
  assert.equal(p.input.value, "2022/04/22");
  assert.deepEqual(p.log.writes, ["2022-04-01"]);
  assert.deepEqual(p.log.days, [22]);
  assert.equal(p.log.opens, 2);
});

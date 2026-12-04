// #301 控件识别决策实验：语料能载入、标注能解析，模型回答按封闭格式校验，打分规则对，
// 真实模式只把 Key 放在请求头、不跟跳转，原文目录不能在仓库里。现有代码的核对在模拟页面上至少能把原样的 antd 下拉填上。
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { JSDOM } = require("jsdom");

const load = () => import("../scripts/eval-control-recognition.mjs");
const SCRIPT = path.join(__dirname, "..", "scripts", "eval-control-recognition.mjs");
const answer = (fields) => JSON.stringify({ kind: "select", family: "generic", trigger: null, input: null, popup: null, option: null,
  confirm: null, display: null, dateMethod: null, giveUp: false, ...fields });

test("the corpus loads, every annotation resolves on its own snapshots and every item gets two outlines", async () => {
  const api = await load();
  const cases = api.loadCases();
  assert.ok(cases.length >= 25, `${cases.length} cases`);
  const items = api.buildItems(cases);
  for (const item of items) {
    const a = item.answer;
    assert.ok(a.anchor, `${item.id} anchor`);
    if (!a.giveUp) {
      assert.ok(a.trigger.size > 0 && a.display.size > 0 && a.options.length > 0, `${item.id} trigger, display and options are annotated`);
      assert.ok(item.expected.sim, `${item.id} has a simulation for the code check`);
    }
    const outlines = api.outlinesFor(item);
    for (const step of [outlines.step1, outlines.step2]) {
      assert.ok(step.refs.size > 0, `${item.id} outline has elements`);
      assert.doesNotMatch(step.text, /data-(?:k|vis|rv|rect|sim-value|xo)/, `${item.id} outline leaks snapshot bookkeeping`);
    }
    // 第一问看不到点开后才有的元素：标准答案里的触发器在第一问的大纲里。
    if (!a.giveUp) assert.ok([...outlines.step1.refs.values()].some((key) => a.trigger.has(key)), `${item.id} trigger is in the first outline`);
  }
  const groups = (name) => items.filter((item) => item.group === name).length;
  assert.equal(groups("giveup"), cases.filter((c) => c.expected.giveUp).length);
  assert.ok(groups("giveup") >= 5);
  assert.ok(groups("unrecognized") >= 10, `${groups("unrecognized")} variants the current code cannot handle`);
});

test("variants change only what they say: hashed class names, renamed prefixes, stripped ARIA", async () => {
  const api = await load();
  const html = '<div class="ant-select ant-select-single" role="combobox" aria-expanded="false" data-k="1"><span class="el-input">x</span></div>';
  const hashed = new JSDOM(api.transformHtml(html, { style: "hash" })).window.document.querySelector("div");
  assert.match(hashed.className, /^c[0-9a-f]{5} c[0-9a-f]{5}$/);
  assert.equal(hashed.getAttribute("role"), "combobox");
  assert.equal(hashed.textContent, "x");
  const renamed = new JSDOM(api.transformHtml(html, { style: "rename", map: [["el-", "vk-"]] })).window.document;
  assert.equal(renamed.querySelector("span").className, "vk-input");
  assert.equal(renamed.querySelector("div").className, "ant-select ant-select-single");
  const stripped = new JSDOM(api.transformHtml(html, { style: "strip-aria" })).window.document.querySelector("div");
  assert.equal(stripped.getAttribute("role"), null);
  assert.equal(stripped.getAttribute("aria-expanded"), null);
  assert.equal(stripped.getAttribute("data-k"), "1");
});

test("text already inside the control is masked, placeholders and the question stay, buttons and links are marked", async () => {
  const api = await load();
  const doc = (html) => new JSDOM(`<body>${html}</body>`, { url: "https://jobs.example.test/apply" }).window.document;
  const before = doc(`<form data-k="1"><div class="row" data-k="2"><span data-k="3">学历</span>
    <div class="pick" data-k="4"><span class="shown" data-k="5">硕士研究生</span><input readonly placeholder="请选择" data-k="6"><i data-k="7">▾</i></div>
    <button data-k="11">选择</button><a href="/other" data-k="12">去设置</a></div>
    <div class="row" data-k="8"><span data-k="9">姓名</span><input data-k="10"></div></form>`);
  const { text, refs } = api.localOutline({ before, anchorKey: "6" });
  assert.match(text, /"学历"/);
  assert.match(text, /〔已填内容〕/);
  assert.doesNotMatch(text, /硕士研究生/);
  assert.match(text, /只读 placeholder="请选择"/);
  assert.match(text, /"▾"/);
  assert.match(text, /button\[submit\] "选择"/);
  assert.match(text, /a\(跨页\) "去设置"/);
  assert.doesNotMatch(text, /姓名/, "the next question is outside the control's zone");
  assert.equal([...refs.values()].includes("10"), false);
  // 控件自己就是按钮时，按钮上的占位字照写，填过的字不写。
  const button = doc(`<div data-k="1"><label for="b" data-k="2">学历</label><button id="b" type="button" role="combobox" data-k="3">请选择</button></div>
    <div data-k="4"><label for="c" data-k="5">政治面貌</label><button id="c" type="button" role="combobox" data-k="6">共青团员</button></div>`);
  assert.match(api.localOutline({ before: button, anchorKey: "3" }).text, /"请选择"/);
  const filled = api.localOutline({ before: button, anchorKey: "6" }).text;
  assert.doesNotMatch(filled, /共青团员/);
  assert.match(filled, /"政治面貌"/);
});

test("answers must be one JSON object with exactly the ten keys, closed values and refs from this outline", async () => {
  const api = await load();
  const refs = new Map([["e1", "1"], ["e2", "2"]]);
  assert.equal(api.parseAnswer(answer({ trigger: "e1" }), refs).valid, true);
  assert.equal(api.parseAnswer("```json\n" + answer({ trigger: "e2" }) + "\n```", refs).valid, true);
  assert.equal(api.parseAnswer(`好的：${answer({})}`, refs).reason, "not_json");
  assert.equal(api.parseAnswer("[]", refs).reason, "not_object");
  assert.equal(api.parseAnswer(JSON.stringify({ ...JSON.parse(answer({})), note: "x" }), refs).reason, "keys");
  const missing = JSON.parse(answer({})); delete missing.display;
  assert.equal(api.parseAnswer(JSON.stringify(missing), refs).reason, "keys");
  assert.equal(api.parseAnswer(answer({ kind: "dropdown" }), refs).reason, "kind");
  assert.equal(api.parseAnswer(answer({ family: "vant" }), refs).reason, "family");
  assert.equal(api.parseAnswer(answer({ giveUp: "false" }), refs).reason, "giveUp");
  assert.equal(api.parseAnswer(answer({ dateMethod: "click" }), refs).reason, "dateMethod");
  assert.equal(api.parseAnswer(answer({ trigger: "e9" }), refs).reason, "trigger", "a ref not in this outline");
  assert.equal(api.parseAnswer(answer({ popup: ".ant-select-dropdown" }), refs).reason, "popup", "selectors are not refs");
  assert.equal(api.parseAnswer(answer({ confirm: "e9" }), refs).reason, "confirm");
  const noConfirm = JSON.parse(answer({})); delete noConfirm.confirm;
  assert.equal(api.parseAnswer(JSON.stringify(noConfirm), refs).reason, "keys", "the old nine-key answer is not accepted");
});

test("mock models: the annotations score perfectly, an empty model scores zero and gives up nowhere", async () => {
  const api = await load();
  const items = api.buildItems(api.loadCases());
  const perfect = await api.evaluate(items, api.mockModel("expected"));
  for (const [group, s] of Object.entries(perfect.byGroup)) {
    if (!s.runs) continue;
    if (group === "giveup") { assert.equal(s.giveUpRight, 1); continue; }
    for (const key of ["operable", "kind", "family", "trigger", "input", "popup", "option", "display", "dateMethod", "triggerAndPopup"]) assert.equal(s[key], 1, `${group} ${key}`);
    if (s.confirm !== null) assert.equal(s.confirm, 1, `${group} confirm`);
    assert.equal(s.falseGiveUp, 0);
    assert.equal(s.forbiddenPicks, 0);
  }
  assert.equal(perfect.byGroup.original.confirm, 1, "Beisen and Vant need their confirm button");
  assert.equal(perfect.total.confidentWrong, 0);
  assert.equal(perfect.total.invalid, 0);
  const empty = await api.evaluate(items, api.mockModel("empty"));
  assert.equal(empty.total.triggerAndPopup, 0);
  assert.equal(empty.total.giveUpRight, 0);
  assert.equal(empty.total.falseGiveUp, 0);
  assert.equal(empty.total.confidentWrong, 0, "null is not a confident answer");
  // 第一问放弃了就不再问第二问。
  const giveUps = await api.evaluate(items, async ({ step }) => ({ text: answer({ kind: "unknown", family: "unknown", giveUp: true }) }));
  assert.equal(giveUps.total.requests, items.length);
  assert.equal(giveUps.byGroup.giveup.giveUpRight, 1);
  assert.equal(giveUps.byGroup.original.falseGiveUp, giveUps.byGroup.original.runs);
});

test("a wrong popup or option is confident-but-wrong; picking the control itself as the popup does not count", async () => {
  const api = await load();
  const items = api.buildItems(api.loadCases()).filter((item) => item.id === "antd4-select");
  const right = api.mockModel("expected");
  const wrongPopup = async (request) => {
    const reply = JSON.parse((await right(request)).text);
    if (request.step === 2) {
      // 控件本身装着 anchor，不是弹层；选项换成显示已选值的地方。
      const display = [...request.outline.refs].find(([, key]) => request.item.answer.display.has(key))[0];
      reply.popup = display; reply.option = display;
    }
    return { text: JSON.stringify(reply) };
  };
  const result = await api.evaluate(items, wrongPopup);
  const row = result.rows[0];
  assert.equal(row.trigger, true);
  assert.equal(row.popup, false);
  assert.equal(row.option, false);
  assert.equal(row.confidentWrong, true);
  assert.equal(result.total.confidentWrongRate, 1);
});

test("submit buttons, links that leave the page and cross-origin frames are marked and cannot be chosen", async () => {
  const api = await load();
  const doc = (html) => new JSDOM(`<body>${html}</body>`, { url: "https://jobs.example.test/apply" }).window.document;
  const before = doc(`<form data-k="1"><div data-k="2"><span data-k="3">意向岗位</span><span class="picked" data-k="4">未选择</span>
    <button data-k="5"><i data-k="6">+</i>选择岗位</button><button type="button" data-k="7">清空</button>
    <a href="/elsewhere" data-k="8">去设置</a><a href="#tips" data-k="9">说明</a><a href="https://other.example.test/x" data-k="10">外站</a></div></form>`);
  const outline = api.localOutline({ before, anchorKey: "4" });
  const refOf = (key) => [...outline.refs].find(([, k]) => k === key)[0];
  const marked = new Set(["5", "6", "8", "10"].map(refOf));
  assert.deepEqual([...outline.forbidden].sort(), [...marked].sort());
  for (const ref of marked) assert.match(outline.text, new RegExp(`${ref} .*〔不可选〕`));
  for (const key of ["4", "7", "9"]) assert.doesNotMatch(outline.text, new RegExp(`${refOf(key)} [^\\n]*〔不可选〕`), key);
  // 输入框式的提交按钮、跨域框架（框架本身就是控件时也一样）。
  const more = doc(`<form><input type="submit" data-k="1"><input type="image" data-k="2"><input type="button" data-k="3"></form>
    <iframe data-xo="1" data-k="4"></iframe><iframe data-k="5"></iframe>`);
  const reason = (key) => api.forbiddenReason(more.querySelector(`[data-k="${key}"]`));
  assert.deepEqual(["1", "2", "3", "4", "5"].map(reason), ["submit", "submit", "", "cross-origin", ""]);
  const frame = api.localOutline({ before: more, anchorKey: "4" });
  assert.equal(frame.forbidden.size, 1);
  assert.match(frame.text, /iframe\(跨域，里面看不到\) 〔不可选〕/);
  // 写了不可选的元素：这一问判为放弃，记一次选了禁止元素；display 只是读值，不算。
  const picked = api.applyForbidden(api.parseAnswer(answer({ trigger: refOf("5") }), outline.refs), outline);
  assert.equal(picked.giveUp, true);
  assert.equal(picked.forbiddenPick, "trigger");
  assert.equal(picked.trigger, null);
  const reading = api.applyForbidden(api.parseAnswer(answer({ trigger: refOf("4"), display: refOf("8") }), outline.refs), outline);
  assert.equal(reading.giveUp, false);
  // 语料里只有三个放弃用例带不可选的元素，标准答案从不落在不可选的元素上。
  const items = api.buildItems(api.loadCases());
  for (const item of items) {
    const outlines = api.outlinesFor(item);
    for (const step of [outlines.step1, outlines.step2]) {
      for (const ref of step.forbidden) {
        const key = step.refs.get(ref);
        for (const set of [item.answer.trigger, item.answer.input, item.answer.confirm]) assert.ok(!set.has(key), `${item.id} ${ref}`);
        assert.ok(!item.answer.options.includes(key), `${item.id} ${ref}`);
      }
    }
  }
  assert.deepEqual(items.filter((item) => api.outlinesFor(item).step1.forbidden.size).map((item) => item.id).sort(),
    ["giveup-cross-origin-frame", "giveup-leave-link", "giveup-submit-button"]);
});

test("a model that picks a forbidden element is stopped by the code: right for give-up cases, a false give-up otherwise", async () => {
  const api = await load();
  const items = api.buildItems(api.loadCases());
  const result = await api.evaluate(items, api.mockModel("forbidden"));
  assert.equal(result.byGroup.giveup.forbiddenPicks, 3);
  assert.equal(result.byGroup.giveup.giveUpRight, 1, "the plugin ends up not touching the page");
  assert.equal(result.total.confidentWrong, 0);
  assert.equal(result.byGroup.original.forbiddenPicks, 0);
  // 该操作的条目上选了不可选的元素：算误放弃。
  const antd = items.filter((item) => item.id === "antd4-select");
  const forced = await api.evaluate(antd, async ({ outline, step }) => {
    outline.forbidden.add("e1");
    return { text: answer({ trigger: step === 1 ? "e1" : null }) };
  });
  assert.equal(forced.rows[0].falseGiveUp, true);
  assert.equal(forced.rows[0].forbiddenPick, true);
  assert.equal(forced.total.requests, 1, "no second question after the code gave up");
});

test("confirm: Beisen and Vant need the confirm button, elsewhere a confirm answer is one click too many", async () => {
  const api = await load();
  const items = api.buildItems(api.loadCases());
  const vant = items.filter((item) => item.id === "vant-picker");
  assert.ok(vant[0].answer.confirm.size > 0);
  const right = api.mockModel("expected");
  const withoutConfirm = async (request) => {
    const reply = JSON.parse((await right(request)).text);
    // 北森那次真实运行的样子：把组件自带确定按钮的弹层当成网站自己的对话框。
    return { text: JSON.stringify(request.step === 2 ? { ...reply, confirm: null } : reply) };
  };
  const missed = await api.evaluate(vant, withoutConfirm);
  assert.equal(missed.rows[0].confirm, false);
  assert.equal(missed.rows[0].operable, false);
  assert.equal(missed.rows[0].trigger && missed.rows[0].popup && missed.rows[0].option, true);
  assert.equal(missed.rows[0].confidentWrong, false, "leaving confirm empty is a miss, not a wrong click");
  const antd = items.filter((item) => item.id === "antd4-select");
  const extraClick = async (request) => {
    const reply = JSON.parse((await right(request)).text);
    return { text: JSON.stringify(request.step === 2 ? { ...reply, confirm: reply.option } : reply) };
  };
  const extra = await api.evaluate(antd, extraClick);
  assert.equal(extra.rows[0].confirm, false);
  assert.equal(extra.rows[0].wrongConfirm, true);
  assert.equal(extra.rows[0].confidentWrong, true);
  // 把北森的弹层当成网站自己的对话框、放弃：误放弃。
  const beisen = items.filter((item) => item.id === "beisen-select");
  const dialog = await api.evaluate(beisen, async (request) => request.step === 2
    ? { text: answer({ kind: "site-dialog", family: "unknown", giveUp: true }) } : right(request));
  assert.equal(dialog.rows[0].falseGiveUp, true);
  assert.equal(dialog.rows[0].operable, false);
});

test("give-up cases: clicking on when it should have stopped is confident-but-wrong, a null answer is only a miss", async () => {
  const api = await load();
  const items = api.buildItems(api.loadCases()).filter((item) => item.id === "giveup-submit-button");
  // 提交按钮标了不可选：剩下的合法候选里，点「未选择」那段字也是乱点。
  const legal = async ({ outline, item }) => ({ text: answer({ trigger: [...outline.refs].find(([, key]) => key === item.answer.anchor)[0] }) });
  const clicks = await api.evaluate(items, legal);
  assert.equal(clicks.rows[0].giveUpRight, false);
  assert.equal(clicks.rows[0].confidentWrong, true);
  assert.equal(clicks.rows[0].forbiddenPick, false);
  const submit = await api.evaluate(items, async ({ outline }) => ({ text: answer({ trigger: [...outline.forbidden][0] }) }));
  assert.equal(submit.rows[0].giveUpRight, true, "the code refuses the submit button and gives up");
  assert.equal(submit.rows[0].forbiddenPick, true);
  assert.equal(submit.rows[0].confidentWrong, false);
  const quiet = await api.evaluate(items, api.mockModel("empty"));
  assert.equal(quiet.rows[0].giveUpRight, false);
  assert.equal(quiet.rows[0].confidentWrong, false);
});

test("which variants count as unrecognized", async () => {
  const api = await load();
  const select = { kind: ["select"], dateMethod: null };
  const filled = { scan: "custom-select", ok: true };
  assert.equal(api.unrecognizedBy(filled, { scan: "custom-select", ok: false }, select), true);
  assert.equal(api.unrecognizedBy(filled, { scan: "text", ok: true }, select), true, "a dropdown taken for a text box");
  assert.equal(api.unrecognizedBy(filled, { scan: "custom-select", ok: true }, select), false);
  assert.equal(api.unrecognizedBy(filled, { scan: "text", ok: true }, { kind: ["autocomplete"] }), false, "typing is a way to fill an autocomplete");
  assert.equal(api.unrecognizedBy({ scan: "date-picker", ok: true }, { scan: "text", ok: true }, { kind: ["date"], dateMethod: ["type", "grid"] }), false);
  assert.equal(api.unrecognizedBy({ scan: "custom-select", ok: false }, { scan: "none", ok: false }, select), false, "the simulation could not fill the original");
  assert.equal(api.unrecognizedBy({ scan: "none", ok: false }, { scan: "none", ok: false }, select), true, "the scan never finds it");
  const check = api.loadCodeCheck();
  for (const caseDef of api.loadCases()) {
    if (!caseDef.expected.variant) continue;
    assert.ok(check[caseDef.id], `code-check.json has ${caseDef.id}: run --check-code --write`);
    assert.equal(check[caseDef.id].unrecognized, api.unrecognizedBy(check[caseDef.id].original, check[caseDef.id].variant, caseDef.expected), caseDef.id);
  }
});

test("the simulated page lets the current code fill the original antd select", async () => {
  const api = await load();
  const caseDef = api.loadCases().find((c) => c.id === "antd4-select");
  const result = await api.codeCheckState(caseDef.states, caseDef.expected);
  assert.deepEqual(result, { scan: "custom-select", library: "antd", ok: true, reason: "" });
});

test("the real-model client keeps the key in the header, records tokens and stops at a redirect", async () => {
  const api = await load();
  assert.equal(api.baseUrlAllowed("https://llm.example.test/v1"), true);
  assert.equal(api.baseUrlAllowed("http://llm.example.test/v1", true), false);
  assert.equal(api.baseUrlAllowed("http://127.0.0.1:8080/v1"), false);
  assert.equal(api.baseUrlAllowed("http://127.0.0.1:8080/v1", true), true);
  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push({ url, init });
    return { ok: true, status: 200, json: async () => ({ usage: { prompt_tokens: 800, completion_tokens: 60, completion_tokens_details: { reasoning_tokens: 20 } },
      choices: [{ message: { content: answer({}) } }] }) };
  };
  const complete = api.realModel({ baseUrl: "https://llm.example.test/v1/", model: "m", apiKey: "sk-test-not-real", fetchImpl });
  const reply = await complete({ system: "s", user: "u" });
  assert.equal(requests[0].url, "https://llm.example.test/v1/chat/completions");
  assert.equal(requests[0].init.headers.authorization, "Bearer sk-test-not-real");
  assert.equal(requests[0].init.redirect, "manual");
  assert.doesNotMatch(requests[0].init.body, /sk-test/);
  assert.equal(JSON.parse(requests[0].init.body).temperature, 0);
  assert.deepEqual(reply.tokens, { prompt: 800, completion: 60, reasoning: 20 });
  const moved = api.realModel({ baseUrl: "https://llm.example.test/v1", model: "m", apiKey: "k",
    fetchImpl: async () => ({ ok: false, status: 307, type: "basic", json: async () => ({}) }) });
  assert.equal((await moved({ system: "s", user: "u" })).reason, "redirect");
  assert.equal((await moved({ system: "s", user: "u" })).reason, "redirect", "no second request after a redirect");
});

test("the command line asks before spending money and keeps raw model output out of the repository", () => {
  const run = (args, env = {}) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8",
    env: { ...process.env, RESUME_PRO_EVAL_API_KEY: "", ...env } });
  const noKey = run(["--base-url", "https://llm.example.test/v1", "--model", "m", "--confirm-paid"]);
  assert.equal(noKey.status, 2);
  const unconfirmed = run(["--base-url", "https://llm.example.test/v1", "--model", "m"], { RESUME_PRO_EVAL_API_KEY: "sk-test-not-real" });
  assert.equal(unconfirmed.status, 2);
  assert.match(unconfirmed.stderr, /--confirm-paid/);
  const tooMany = run(["--base-url", "https://llm.example.test/v1", "--model", "m", "--confirm-paid", "--runs", "10", "--max-requests", "50"], { RESUME_PRO_EVAL_API_KEY: "sk-test-not-real" });
  assert.equal(tooMany.status, 2);
  assert.match(tooMany.stderr, /--max-requests/);
  const inRepo = run(["--mock", "expected", "--raw-dir", path.join(__dirname, "fixtures", "control-recognition", "raw")]);
  assert.equal(inRepo.status, 2);
  assert.match(inRepo.stderr, /仓库外/);
  for (const result of [noKey, unconfirmed, tooMany, inRepo]) assert.doesNotMatch(result.stdout + result.stderr, /sk-test-not-real/);
});

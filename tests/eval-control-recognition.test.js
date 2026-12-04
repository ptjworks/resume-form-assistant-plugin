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
  display: null, dateMethod: null, giveUp: false, ...fields });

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

test("answers must be one JSON object with exactly the nine keys, closed values and refs from this outline", async () => {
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
});

test("mock models: the annotations score perfectly, an empty model scores zero and gives up nowhere", async () => {
  const api = await load();
  const items = api.buildItems(api.loadCases());
  const perfect = await api.evaluate(items, api.mockModel("expected"));
  for (const [group, s] of Object.entries(perfect.byGroup)) {
    if (!s.runs) continue;
    if (group === "giveup") { assert.equal(s.giveUpRight, 1); continue; }
    for (const key of ["kind", "family", "trigger", "input", "popup", "option", "display", "dateMethod", "triggerAndPopup"]) assert.equal(s[key], 1, `${group} ${key}`);
    assert.equal(s.falseGiveUp, 0);
  }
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

test("give-up cases: clicking on when it should have stopped is confident-but-wrong, a null answer is only a miss", async () => {
  const api = await load();
  const items = api.buildItems(api.loadCases()).filter((item) => item.id === "giveup-submit-button");
  const clicks = await api.evaluate(items, async ({ outline }) => ({ text: answer({ trigger: [...outline.refs.keys()].pop() }) }));
  assert.equal(clicks.rows[0].giveUpRight, false);
  assert.equal(clicks.rows[0].confidentWrong, true);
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

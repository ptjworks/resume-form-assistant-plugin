const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const helpers = require('../extension/ai-helpers.js');

function harness(options = {}) {
  class Element {
    constructor() { this.type = 'text'; this.value = ''; this.isConnected = true; this.listeners = new Map(); this.events = []; }
    addEventListener(type, fn) { if (!this.listeners.has(type)) this.listeners.set(type, new Set()); this.listeners.get(type).add(fn); }
    removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
    dispatchEvent(event) { this.events.push(event.type); for (const fn of this.listeners.get(event.type) || []) fn(event); return true; }
    focus() { this.dispatchEvent({ type: 'focus' }); }
    blur() { this.dispatchEvent({ type: 'blur' }); }
    getAttribute(name) { return this[name] ?? null; }
    closest() { return null; }
    click() { if (['checkbox', 'radio'].includes(this.type)) this.checked = this.type === 'radio' || !this.checked; this.dispatchEvent({ type: 'click' }); }
  }
  class Input extends Element {}
  class Select extends Element {}
  class TextArea extends Element {}
  const scope = { ResumeProAIHelpers: helpers };
  const context = { self: scope, HTMLInputElement: Input, HTMLSelectElement: Select, HTMLTextAreaElement: TextArea,
    HTMLElement: Element, Event: class { constructor(type) { this.type = type; } },
    MouseEvent: class { constructor(type) { this.type = type; } }, FocusEvent: class { constructor(type) { this.type = type; } },
    setTimeout, clearTimeout, performance, console };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'extension', 'boss-campus.js'), 'utf8'), context);
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'extension', 'control-adapters.js'), 'utf8'), context);
  const operator = scope.ResumeProControls.create({ helpers, settleMs: 70, timeoutMs: 150, ...options });
  return { ...operator, Input, Select, Element, api: scope.ResumeProControls };
}

// #429 英文表单的性别下拉只写 M、F，选项填写时才读到：worker 给的是「男」，按这时的选项换成 M。尺码下拉里的 M 不算。
test('a gender select read only at fill time takes 男 as M, and a size select does not', async () => {
  const h = harness();
  const select = new h.Select(); select.tagName = 'SELECT';
  select.options = [{value:'',text:'请选择'}, {value:'M',text:'M'}, {value:'F',text:'F'}]; select.selectedIndex = 0;
  const result = await h.operate({ kind: 'element', element: select, binding: { label: 'Sex' } }, '男');
  assert.equal(result.ok, true, result.reason); assert.equal(select.selectedIndex, 1);
  const size = new h.Select(); size.tagName = 'SELECT';
  size.options = [{value:'',text:'请选择'}, {value:'S',text:'S'}, {value:'M',text:'M'}]; size.selectedIndex = 0;
  assert.equal((await h.operate({ kind: 'element', element: size, binding: { label: 'T恤尺码' } }, '男')).reason, 'no_option_match');
  assert.equal(size.selectedIndex, 0);
});

test('a gender select named only by its name attribute takes 男 as M', async () => {
  const h = harness();
  const select = new h.Select(); select.tagName = 'SELECT'; select.name = 'gender';
  select.options = [{value:'',text:'请选择'}, {value:'M',text:'M'}, {value:'F',text:'F'}]; select.selectedIndex = 0;
  const result = await h.operate({ kind: 'element', element: select, binding: { label: 'Choose one', element: select } }, '男');
  assert.equal(result.ok, true, result.reason); assert.equal(select.selectedIndex, 1);
});

test('a native date-time box keeps the hours and minutes it is given', async () => {
  const h = harness(); const input = new h.Input(); input.type = 'datetime-local';
  const result = await h.operate(input, '2026-07-15T14:30');
  assert.equal(result.ok, true, result.reason); assert.equal(input.value, '2026-07-15T14:30');
  const day = new h.Input(); day.type = 'datetime-local';
  assert.equal((await h.operate(day, '2026-07-16')).ok, true); assert.equal(day.value, '2026-07-16T00:00');
});

test('native date rollback after blur fails without retry or leaking the requested value', async () => {
  const h = harness(); const input = new h.Input(); input.type = 'month';
  let writes = 0;
  input.addEventListener('input', () => writes++);
  input.addEventListener('blur', () => setTimeout(() => { input.value = ''; }, 30));
  const result = await h.operate(input, '1998-06');
  assert.equal(result.ok, false); assert.equal(result.reason, 'value_reverted');
  assert.equal(input.value, ''); assert.equal(writes, 1);
  assert.equal(result.observed.rolledBack, true);
  assert.ok(!JSON.stringify(result).includes('1998'));
});

test('native month is actually focused and blurred, then verified', async () => {
  const h = harness(); const input = new h.Input(); input.type = 'month';
  const result = await h.operate(input, '1998年6月');
  assert.equal(result.ok, true); assert.equal(input.value, '1998-06');
  assert.ok(input.events.indexOf('focus') < input.events.indexOf('input'));
  assert.ok(input.events.indexOf('input') < input.events.indexOf('blur'));
});

test('readonly native date is refused before focus or any value change', async () => {
  const h = harness(); const input = new h.Input(); input.type = 'month'; input.readOnly = true;
  input.value = '2001-02';
  assert.equal((await h.operate(input, '1998-06')).reason, 'unsupported_control');
  assert.equal(input.value, '2001-02'); assert.deepEqual(input.events, []);
});

test('user edits during verification are preserved and not counted as success', async () => {
  const h = harness(); const input = new h.Input(); input.type = 'month';
  input.addEventListener('blur', () => setTimeout(() => {
    input.value = '2001-02'; input.dispatchEvent({ type: 'input', isTrusted: true });
  }, 20));
  const result = await h.operate(input, '1998-06');
  assert.equal(result.ok, false); assert.equal(result.reason, 'value_changed');
  assert.equal(input.value, '2001-02');
  assert.ok([...input.listeners.values()].every(list => list.size === 0 || list.size === 1));
});

test('a detached target during verification cannot succeed', async () => {
  const h = harness(); const input = new h.Input(); input.type = 'date';
  input.addEventListener('blur', () => setTimeout(() => { input.isConnected = false; }, 20));
  assert.equal((await h.operate(input, '2000-01-02')).reason, 'element_disconnected');
});

test('cancellation after focus prevents the first write', async () => {
  const h = harness(); const input = new h.Input(); input.type = 'month';
  let active = true; input.addEventListener('focus', () => { active = false; });
  const result = await h.operate(input, '1998-06', { isCurrent: () => active });
  assert.equal(result.ok, false); assert.equal(result.reason, 'cancelled'); assert.equal(input.value, '');
});

test('generic date waits for popup rendering and rechecks replacement before writing', async () => {
  const h = harness(); const input = new h.Input(); let ready = false;
  input.click = () => setTimeout(() => { ready = true; }, 50);
  input.addEventListener('input', () => assert.equal(ready, true));
  assert.equal((await h.operate({kind:'element', element:input, pickerType:'generic'}, '1998-06-17')).ok, true);
  input.value = '';
  input.click = () => setTimeout(() => { input.isConnected = false; }, 50);
  const result = await h.operate({kind:'element', element:input, pickerType:'generic'}, '1998-06-17');
  assert.equal(result.reason, 'element_disconnected'); assert.equal(input.value, '');
});

test('native select uses existing resolver and detects rollback', async () => {
  const h = harness(); const select = new h.Select(); select.tagName = 'SELECT';
  select.options = [{value:'',text:'请选择'}, {value:'A',text:'全日制'}, {value:'B',text:'非全日制'}];
  select.selectedIndex = 0;
  const good = await h.operate(select, '非全日制');
  assert.equal(good.ok, true); assert.equal(select.selectedIndex, 2);
  select.addEventListener('blur', () => setTimeout(() => { select.selectedIndex = 0; select.value = ''; }, 20));
  assert.equal((await h.operate(select, '全日制')).ok, false);
});

test('radio and checkbox verify the final checked state', async () => {
  const h = harness({ radioLabel: el => el.label });
  const first = new h.Input(); first.type = 'radio'; first.value = 'A'; first.label = '男';
  const second = new h.Input(); second.type = 'radio'; second.value = 'B'; second.label = '女';
  assert.equal((await h.operate({kind:'radio',elements:[first,second]}, '女')).ok, true);
  const check = new h.Input(); check.type = 'checkbox'; check.checked = false;
  assert.equal((await h.operate(check, 'true')).ok, true); assert.equal(check.checked, true);
  assert.equal((await h.operate(check, 'false')).ok, true); assert.equal(check.checked, false);
  assert.equal((await h.operate(check, 'maybe')).ok, false);
});

test('native activation trusted change is distinguished from subsequent user edits', async () => {
  const h = harness(); const input = new h.Input(); input.type = 'checkbox';
  input.click = () => { input.checked = !input.checked; input.dispatchEvent({type:'change',isTrusted:true}); };
  assert.equal((await h.operate(input, true)).ok, true);
  input.addEventListener('blur', () => setTimeout(() => {
    input.checked = false; input.dispatchEvent({type:'change',isTrusted:true});
  }, 20));
  assert.equal((await h.operate(input, true)).reason, 'value_changed');
  assert.equal(input.checked, false);
});

test('a controlled radio rejection is not forcibly checked or counted as success', async () => {
  const h = harness(); const input = new h.Input(); input.type = 'radio'; input.value = 'B';
  input.click = () => { input.checked = false; };
  const result = await h.operate(input, 'B');
  assert.equal(result.ok, false); assert.equal(result.reason, 'value_not_committed');
  assert.equal(input.checked, false); assert.ok(!input.events.includes('input'));
});

test('the closed control and hints sets reject unsupported controls and strip unknown hints', async () => {
  const h = harness(); const input = new h.Input();
  assert.equal((await h.operate({kind:'element',element:input,controlKind:'custom-select'}, 'A')).reason, 'unsupported_control');
  assert.equal((await h.operate({kind:'element',element:input,controlKind:'invented'}, 'A')).reason, 'unsupported_control');
  assert.deepEqual(JSON.parse(JSON.stringify(h.api.cleanHints({searchable:true,popup:'portal',dateFormat:'YYYY-MM',multiple:false,code:'evil',selector:'body'}))),
    {searchable:true,popup:'portal',dateFormat:'YYYY-MM',multiple:false});
});

test('a refused guard never mutates a target', async () => {
  const h = harness(); const input = new h.Input(); input.type = 'month'; input.value = '2001-01';
  assert.equal((await h.operate(input, '1998-06', {beforeWrite: () => false})).ok, false);
  assert.equal(input.value, '2001-01'); assert.deepEqual(input.events, []);
});

test('native sensitive input types cannot be overridden by metadata', async () => {
  const h = harness();
  for (const type of ['password', 'file', 'hidden', 'submit']) {
    const input = new h.Input(); input.type = type;
    const result = await h.operate({kind:'element',element:input,controlKind:'text'}, 'secret');
    assert.equal(result.ok, false); assert.equal(input.value, '');
    assert.ok(!JSON.stringify(result).includes('secret'));
  }
});

test('a disabled radio option does not disable the rest of its group', async () => {
  const h = harness();
  const first = new h.Input(); Object.assign(first, {type:'radio',value:'A',disabled:true});
  const second = new h.Input(); Object.assign(second, {type:'radio',value:'B'});
  assert.equal((await h.operate({kind:'radio',elements:[first,second]}, 'B')).ok, true);
  assert.equal((await h.operate({kind:'radio',elements:[first,second]}, 'A')).reason, 'no_option_match');
  assert.equal(Boolean(first.checked), false);
});

for (const eventType of ['mousedown', 'mouseup']) test(`a radio disabled by ${eventType} is not activated`, async () => {
  const h = harness(); const input = new h.Input(); input.type = 'radio'; input.value = 'B';
  input.addEventListener(eventType, () => { input.disabled = true; });
  assert.equal((await h.operate(input, 'B')).reason, 'control_disabled');
  assert.equal(Boolean(input.checked), false); assert.ok(!input.events.includes('click'));
});

test('cancellation during settlement preserves the written value and removes temporary listeners', async () => {
  const h = harness(); const input = new h.Input(); input.type = 'month'; let active = true;
  input.addEventListener('blur', () => setTimeout(() => { active = false; }, 20));
  const result = await h.operate(input, '1998-06', {isCurrent: () => active});
  assert.equal(result.ok, false); assert.equal(result.reason, 'cancelled'); assert.equal(input.value, '1998-06');
  for (const type of ['input','change','keydown','pointerdown']) assert.equal(input.listeners.get(type).size, 0);
});

test('final read catches an earlier successful control rolled back by a later field', async () => {
  const h = harness(); const input = new h.Input(); input.type = 'month';
  assert.equal((await h.operate(input, '1998-06')).ok, true);
  input.value = '';
  assert.equal(h.check(input).ok, false); assert.equal(h.check(input).reason, 'value_reverted');
  assert.equal(input.value, '');
});

test('read-only final verification preserves completed evidence after cancellation', async () => {
  const h = harness(); const input = new h.Input(); input.type = 'month'; let active = true;
  assert.equal((await h.operate(input, '1998-06', {isCurrent:()=>active})).ok, true);
  active = false; const before = input.events.length;
  assert.equal(h.check(input).ok, true); assert.equal(input.events.length, before);
  input.isConnected = false; assert.equal(h.check(input).reason, 'element_disconnected');
});

test('a text box the page still marks invalid keeps its final read: once the page clears the error it reads as filled', async () => {
  // #301 北森开始 / 结束时间：先填的开始时间被页面标错，结束时间填完后才清掉；结束前的复核只读不写。
  let pageError = true;
  const h = harness({
    normalizeText: (el, value) => String(value), prefersSequential: () => false, dispatchTextInput: () => {},
    runTextLifecycle: async (el, value, sequential, guard, didWrite) => {
      if (!guard()) return false;
      didWrite(); el.value = value; return true;
    },
    waitTextCommit: async () => {}, replayFocusBlur: async () => {},
    inspectText: (el, expected) => el.value !== expected ? { ok: false, reason: 'value_reverted' }
      : pageError ? { ok: false, reason: 'validation_not_cleared' } : { ok: true, reason: '' }
  });
  const input = new h.Input();
  assert.equal((await h.operate(input, '2019/09')).reason, 'validation_not_cleared');
  const writes = input.events.length;
  assert.equal(h.check(input)?.reason, 'validation_not_cleared');
  pageError = false;
  assert.equal(h.check(input)?.ok, true);
  input.value = '';
  assert.equal(h.check(input)?.reason, 'value_reverted');
  assert.equal(input.events.length, writes);
});

test('write accounting distinguishes a refused guard from an interrupted attempted write', async () => {
  const h = harness(); const input = new h.Input(); input.type = 'month';
  let writes = 0, active = true;
  const onWrite = () => writes++;
  await h.operate(input, '1998-06', {beforeWrite:()=>false, onWrite});
  assert.equal(writes, 0);
  input.addEventListener('blur', () => { active = false; });
  const result = await h.operate(input, '1998-06', {isCurrent:()=>active, onWrite});
  assert.equal(result.reason, 'cancelled'); assert.equal(writes, 1);
  assert.equal(input.value, '1998-06');
  assert.ok(!JSON.stringify(result).includes('1998'));
});

test('a phone box showing the same number in its own format is never put back to its old value', async () => {
  // #229：逐字重试后核对仍不认，但框里是同一个号码（页面加了空格）：不恢复成写之前的号码。
  const h = harness({
    normalizeText: (el, value) => String(value), prefersSequential: () => true, dispatchTextInput: () => {},
    runTextLifecycle: async (el, value, sequential, guard, didWrite) => {
      if (!guard()) return false;
      didWrite(); el.value = value.replace(/^(\d{3})(\d{4})(\d{4})$/, '$1 $2 $3'); return true;
    },
    waitTextCommit: async () => {}, replayFocusBlur: async () => {},
    inspectText: (el, expected, committed) => el.value === expected ? { ok: true, reason: '' } : { ok: false, reason: committed ? 'value_reverted' : 'value_not_committed' },
    sameTextValue: (el, current, expected) => current.replace(/\s/g, '') === expected
  });
  const input = new h.Input(); input.type = 'tel'; input.value = '13900000000';
  await h.operate(input, '13800138000');
  assert.equal(input.value, '138 0013 8000');
});

test('guard callbacks are evaluated once at each stop point', async () => {
  const h = harness(); const input = new h.Input(); input.type = 'month';
  let guardCalls = 0;
  const result = await h.operate(input, '1998-06', {beforeWrite:()=> ++guardCalls === 1});
  assert.equal(result.reason, 'value_changed'); assert.equal(guardCalls, 2);
  assert.equal(input.value, '');
});

test('#518 native date, month and datetime-local inputs reject month-only, present and impossible calendar dates before writing', async () => {
  const h = harness();
  for (const [type, bad] of [
    ['date', '2001.05'],
    ['date', '至今'],
    ['date', '2021-02-31'],
    ['month', '至今'],
    ['month', '2021-13'],
    ['datetime-local', '2001.05'],
    ['datetime-local', '2021-02-29T10:00'],
    ['time', '25:00'],
    ['week', '2021-W53'],
    ['week', '2026-W54']
  ]) {
    const input = new h.Input();
    input.type = type;
    let writes = 0;
    const result = await h.operate(input, bad, { onWrite: () => writes++ });
    assert.equal(result.ok, false, `${type}: ${bad}`);
    assert.equal(result.reason, 'invalid_date', `${type}: ${bad}`);
    assert.equal(writes, 0, `${type}: ${bad} should not write`);
    assert.equal(input.value, '');
  }
});

function antdRadioHarness(html, options = {}) {
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM(`<!doctype html><html><body><form>${html}</form></body></html>`, { runScripts: 'outside-only' });
  const w = dom.window;
  for (const file of ['ai-helpers.js', 'antd-prefix.js', 'boss-campus.js', 'control-adapters.js']) {
    w.eval(fs.readFileSync(path.join(__dirname, '..', 'extension', file), 'utf8'));
  }
  const radioLabel = el => {
    const label = el.closest('label');
    return label ? label.textContent.replace(/\s+/g, ' ').trim() : el.value;
  };
  const api = w.ResumeProControls.create({
    helpers,
    radioLabel,
    settleMs: 35,
    timeoutMs: 300,
    antdRadioWaitMs: 120,
    isVisible: el => !el.hidden && !el.closest('[hidden]'),
    ...options
  });
  const doc = w.document;
  const inputs = Array.from(doc.querySelectorAll('input[type="radio"]'));
  const target = { kind: 'radio', elements: inputs, root: inputs[0]?.closest('[class*="radio-group"]') || doc.body };
  return { w, doc, api, inputs, target, close: () => w.close() };
}

function antdRadioMarkup(prefix = 'ant', variant = 'radio', items = [['1', '男'], ['2', '女']], checkedValue = '') {
  const cls = variant === 'button' ? `${prefix}-radio-button` : `${prefix}-radio`;
  return `<div class="${prefix}-radio-group">${items.map(([value, text]) => {
    const checked = value === checkedValue;
    return `<label class="${cls}-wrapper${checked ? ` ${cls}-wrapper-checked` : ''}">`
      + `<span class="${cls}${checked ? ` ${cls}-checked` : ''}">`
      + `<input type="radio" class="${cls}-input" name="choice" value="${value}"${checked ? ' checked' : ''}>`
      + `<span class="${cls}-inner"></span></span><span>${text}</span></label>`;
  }).join('')}</div>`;
}

test('antd radio skips clicking when already selected by checked input or sole checked wrapper', async (t) => {
  const byInput = antdRadioHarness(antdRadioMarkup('ant', 'radio', [['1', '男'], ['2', '女']], '2'));
  t.after(() => byInput.close());
  let clicks = 0;
  byInput.doc.addEventListener('click', () => { clicks += 1; }, true);
  const r1 = await byInput.api.operate(byInput.target, '女');
  assert.equal(r1.ok, true);
  assert.equal(clicks, 0);

  // Sole checked wrapper class without input.checked (controlled visual sync)
  const byWrapper = antdRadioHarness(antdRadioMarkup('ant', 'radio', [['1', '男'], ['2', '女']]));
  t.after(() => byWrapper.close());
  byWrapper.inputs[1].closest('label').classList.add('ant-radio-wrapper-checked');
  let wrapperClicks = 0;
  byWrapper.doc.addEventListener('click', () => { wrapperClicks += 1; }, true);
  const r2 = await byWrapper.api.operate(byWrapper.target, '女');
  assert.equal(r2.ok, true);
  assert.equal(wrapperClicks, 0);
});

test('antd radio fast sync commit exits after settle window with one input click and no span fallback', async (t) => {
  for (const [prefix, variant] of [['ant', 'radio'], ['ant', 'button'], ['atsx', 'radio']]) {
    const h = antdRadioHarness(antdRadioMarkup(prefix, variant), { antdRadioWaitMs: 900, settleMs: 35 });
    t.after(() => h.close());
    const clickedTags = [];
    h.doc.addEventListener('click', (event) => { clickedTags.push(event.target.tagName); }, true);
    const started = performance.now();
    const res = await h.api.operate(h.target, '女');
    const elapsed = performance.now() - started;
    assert.equal(res.ok, true, `${prefix}/${variant}: ${JSON.stringify(res)}`);
    assert.equal(h.inputs[1].checked, true);
    assert.deepEqual(clickedTags, ['INPUT'], `${prefix}/${variant}`);
    assert.ok(elapsed < 400, `fast commit should exit early, took ${elapsed}ms`);
  }
});

test('antd radio waits past normal settle window for slow async controlled React commit without double-clicking', async (t) => {
  const h = antdRadioHarness(antdRadioMarkup('ant', 'radio'), { settleMs: 40, antdRadioWaitMs: 700 });
  t.after(() => h.close());
  let inputClicks = 0;
  let spanClicks = 0;
  const chosen = h.inputs[1];
  const label = chosen.closest('label');
  const textSpan = label.children[1];
  chosen.addEventListener('click', () => {
    inputClicks += 1;
    // Controlled component resets native toggle immediately, then commits asynchronously after 300ms.
    chosen.checked = false;
    setTimeout(() => {
      chosen.checked = true;
      label.classList.add('ant-radio-wrapper-checked');
    }, 300);
  });
  textSpan.addEventListener('click', () => { spanClicks += 1; });

  const res = await h.api.operate(h.target, '女');
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(chosen.checked, true);
  assert.equal(inputClicks, 1);
  assert.equal(spanClicks, 0, 'slow async commit must not trigger span fallback');
});

test('antd radio wrapper-checked class is accepted only when it is the sole checked wrapper and no sibling input is checked', async (t) => {
  // Two wrappers marked checked -> rejected
  const dual = antdRadioHarness(antdRadioMarkup('ant', 'radio'), { settleMs: 30, antdRadioWaitMs: 80 });
  t.after(() => dual.close());
  dual.inputs[0].closest('label').classList.add('ant-radio-wrapper-checked');
  dual.inputs[1].addEventListener('click', () => {
    dual.inputs[1].checked = false;
    dual.inputs[1].closest('label').classList.add('ant-radio-wrapper-checked');
  });
  const rDual = await dual.api.operate(dual.target, '女');
  assert.equal(rDual.ok, false);
  assert.equal(rDual.reason, 'value_not_committed');

  // Sibling input still checked while chosen wrapper has -checked class -> rejected
  const sibChecked = antdRadioHarness(antdRadioMarkup('ant', 'radio', [['1', '男'], ['2', '女']], '1'), { settleMs: 30, antdRadioWaitMs: 80 });
  t.after(() => sibChecked.close());
  sibChecked.inputs[1].addEventListener('click', (event) => {
    event.preventDefault();
    sibChecked.inputs[0].checked = true;
    sibChecked.inputs[1].checked = false;
    sibChecked.inputs[0].closest('label').classList.remove('ant-radio-wrapper-checked');
    sibChecked.inputs[1].closest('label').classList.add('ant-radio-wrapper-checked');
  });
  const rSib = await sibChecked.api.operate(sibChecked.target, '女');
  assert.equal(rSib.ok, false);
  assert.equal(rSib.reason, 'value_not_committed');
});

test('antd radio falls back once to inner non-input text span when input click does not commit (default and custom prefix)', async (t) => {
  for (const [prefix, variant] of [['ant', 'radio'], ['atsx', 'button']]) {
    const h = antdRadioHarness(antdRadioMarkup(prefix, variant), { settleMs: 30, antdRadioWaitMs: 80 });
    t.after(() => h.close());
    const chosen = h.inputs[1];
    const label = chosen.closest('label');
    const textSpan = label.children[1];
    let selected = '';
    let directInputClicks = 0;
    let spanClicks = 0;
    chosen.addEventListener('click', () => {
      // Controlled radio restores DOM checked to React state; only the inner span handler updates state.
      if (!selected) directInputClicks += 1;
      chosen.checked = selected === chosen.value;
    });
    textSpan.addEventListener('click', () => {
      spanClicks += 1;
      selected = chosen.value;
      chosen.checked = true;
      label.classList.add(`${prefix}-radio${variant === 'button' ? '-button' : ''}-wrapper-checked`);
    });

    const res = await h.api.operate(h.target, '女');
    assert.equal(res.ok, true, `${prefix}/${variant}: ${JSON.stringify(res)}`);
    assert.equal(directInputClicks, 1);
    assert.equal(spanClicks, 1);
    assert.equal(chosen.checked, true);
  }
});

test('antd radio skips inner-span fallback when sibling state changed, a new modal appeared, or label owns extra inputs', async (t) => {
  // 1. Sibling changed after first click
  const hSib = antdRadioHarness(antdRadioMarkup('ant', 'radio'), { settleMs: 30, antdRadioWaitMs: 80 });
  t.after(() => hSib.close());
  let sibSpanClicks = 0;
  hSib.inputs[1].addEventListener('click', (event) => {
    event.preventDefault();
    hSib.inputs[1].checked = false;
    hSib.inputs[0].checked = true;
  });
  hSib.inputs[1].closest('label').children[1].addEventListener('click', () => { sibSpanClicks += 1; });
  const rSib = await hSib.api.operate(hSib.target, '女');
  assert.equal(rSib.ok, false);
  assert.equal(sibSpanClicks, 0);

  // 2. New modal appeared after first click
  const hModal = antdRadioHarness(antdRadioMarkup('ant', 'radio'), { settleMs: 30, antdRadioWaitMs: 80 });
  t.after(() => hModal.close());
  let modalSpanClicks = 0;
  hModal.inputs[1].addEventListener('click', (event) => {
    event.preventDefault();
    hModal.inputs[1].checked = false;
    const modal = hModal.doc.createElement('div');
    modal.className = 'ant-modal';
    modal.setAttribute('role', 'dialog');
    modal.textContent = '确认修改';
    hModal.doc.body.append(modal);
  });
  hModal.inputs[1].closest('label').children[1].addEventListener('click', () => { modalSpanClicks += 1; });
  const rModal = await hModal.api.operate(hModal.target, '女');
  assert.equal(rModal.ok, false);
  assert.equal(modalSpanClicks, 0);

  // 3. Label owns another input -> never click span
  const extraInputHtml = `<div class="ant-radio-group">`
    + `<label class="ant-radio-wrapper"><span class="ant-radio"><input type="radio" class="ant-radio-input" name="c" value="1"></span><span>男</span></label>`
    + `<label class="ant-radio-wrapper"><span class="ant-radio"><input type="radio" class="ant-radio-input" name="c" value="2"></span><span>女</span><input type="text" class="extra"></label>`
    + `</div>`;
  const hExtra = antdRadioHarness(extraInputHtml, { settleMs: 30, antdRadioWaitMs: 80 });
  t.after(() => hExtra.close());
  let extraSpanClicks = 0;
  hExtra.inputs[1].addEventListener('click', (event) => {
    event.preventDefault();
    hExtra.inputs[1].checked = false;
  });
  hExtra.inputs[1].closest('label').children[1].addEventListener('click', () => { extraSpanClicks += 1; });
  const rExtra = await hExtra.api.operate(hExtra.target, '女');
  assert.equal(rExtra.ok, false);
  assert.equal(extraSpanClicks, 0);
});

test('antd radio controlled rejection never forces checked and records defaultPrevented when cancelled', async (t) => {
  const h = antdRadioHarness(antdRadioMarkup('ant', 'radio'), { settleMs: 30, antdRadioWaitMs: 80 });
  t.after(() => h.close());
  const chosen = h.inputs[1];
  const textSpan = chosen.closest('label').children[1];
  let spanClicks = 0;
  chosen.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    chosen.checked = false;
  });
  textSpan.addEventListener('click', (event) => {
    spanClicks += 1;
    event.preventDefault();
    chosen.checked = false;
  });

  const res = await h.api.operate(h.target, '女');
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'value_not_committed');
  assert.equal(chosen.checked, false, 'must never forcibly set checked = true');
  assert.equal(spanClicks, 1);
  assert.equal(res.observed.defaultPrevented, true);
});

test('antd radio skips label/span fallback when label for= targets another control (#791 review)', async (t) => {
  const html = `<input type="checkbox" id="other">`
    + `<div class="ant-radio-group">`
    + `<label class="ant-radio-wrapper"><span class="ant-radio"><input type="radio" class="ant-radio-input" name="g" value="1"></span><span>男</span></label>`
    + `<label for="other" class="ant-radio-wrapper"><span class="ant-radio"><input type="radio" class="ant-radio-input" name="g" value="2"></span><span>女</span></label>`
    + `</div>`;
  const h = antdRadioHarness(html, { settleMs: 30, antdRadioWaitMs: 80 });
  t.after(() => h.close());
  const other = h.doc.getElementById('other');
  const chosen = h.inputs[1];
  const textSpan = chosen.closest('label').children[1];
  let spanClicks = 0;
  chosen.addEventListener('click', (event) => {
    event.preventDefault();
    chosen.checked = false;
  });
  textSpan.addEventListener('click', () => { spanClicks += 1; });

  const res = await h.api.operate(h.target, '女');
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'value_not_committed');
  assert.equal(spanClicks, 0, 'must not click span inside <label for="other">');
  assert.equal(other.checked, false, 'must not toggle #other');
});

test('antd radio blocks fallback when a new confirmation dialog appears nested inside an existing visible dialog (#791 review)', async (t) => {
  // Existing sibling dialog is already visible before click; clicking radio mounts a confirmation dialog inside it.
  const html = `<div class="ant-modal-wrap" id="existing-dialog" role="dialog"><div class="existing-body">已有弹层</div></div>`
    + antdRadioMarkup('ant', 'radio');
  const h = antdRadioHarness(html, { settleMs: 30, antdRadioWaitMs: 80 });
  t.after(() => h.close());
  const existing = h.doc.getElementById('existing-dialog');
  const chosen = h.inputs[1];
  const textSpan = chosen.closest('label').children[1];
  let spanClicks = 0;
  chosen.addEventListener('click', (event) => {
    event.preventDefault();
    chosen.checked = false;
    const confirm = h.doc.createElement('div');
    confirm.className = 'ant-modal-confirm';
    confirm.setAttribute('role', 'alertdialog');
    confirm.textContent = '确认更改';
    existing.append(confirm);
  });
  textSpan.addEventListener('click', () => { spanClicks += 1; });

  const res = await h.api.operate(h.target, '女');
  assert.equal(res.ok, false);
  assert.equal(spanClicks, 0, 'nested newly mounted confirmation dialog must block fallback');

  // Unchanged pre-existing dialog does not block a legitimate fallback.
  const hUnchanged = antdRadioHarness(html, { settleMs: 30, antdRadioWaitMs: 80 });
  t.after(() => hUnchanged.close());
  const c2 = hUnchanged.inputs[1];
  const l2 = c2.closest('label');
  const s2 = l2.children[1];
  let selected = '';
  let s2Clicks = 0;
  c2.addEventListener('click', () => { c2.checked = selected === c2.value; });
  s2.addEventListener('click', () => {
    s2Clicks += 1;
    selected = c2.value;
    c2.checked = true;
    l2.classList.add('ant-radio-wrapper-checked');
  });
  const r2 = await hUnchanged.api.operate(hUnchanged.target, '女');
  assert.equal(r2.ok, true);
  assert.equal(s2Clicks, 1);
});

test('antd Radio.Button with direct text node under label falls back to label once (#791 review)', async (t) => {
  const html = `<div class="ant-radio-group">`
    + `<label class="ant-radio-button-wrapper"><span class="ant-radio-button"><input type="radio" class="ant-radio-button-input" name="m" value="1"><span class="ant-radio-button-inner"></span></span>未婚</label>`
    + `<label class="ant-radio-button-wrapper"><span class="ant-radio-button"><input type="radio" class="ant-radio-button-input" name="m" value="2"><span class="ant-radio-button-inner"></span></span>已婚</label>`
    + `</div>`;
  const h = antdRadioHarness(html, { settleMs: 30, antdRadioWaitMs: 80 });
  t.after(() => h.close());
  const chosen = h.inputs[1];
  const label = chosen.closest('label');
  let selected = '';
  let labelDirectClicks = 0;
  chosen.addEventListener('click', () => {
    chosen.checked = selected === chosen.value;
  });
  label.addEventListener('click', (event) => {
    if (event.target === label) {
      labelDirectClicks += 1;
      selected = chosen.value;
      chosen.checked = true;
      label.classList.add('ant-radio-button-wrapper-checked');
    }
  });

  const res = await h.api.operate(h.target, '已婚');
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(labelDirectClicks, 1);
  assert.equal(chosen.checked, true);

  // If the direct-text label contains an anchor link, fallback must not click label.
  const htmlWithLink = `<div class="ant-radio-group">`
    + `<label class="ant-radio-button-wrapper"><span class="ant-radio-button"><input type="radio" class="ant-radio-button-input" name="m" value="1"></span><a href="/info">说明</a>已婚</label>`
    + `</div>`;
  const hLink = antdRadioHarness(htmlWithLink, { settleMs: 30, antdRadioWaitMs: 80 });
  t.after(() => hLink.close());
  let linkLabelClicks = 0;
  hLink.inputs[0].addEventListener('click', (event) => { event.preventDefault(); hLink.inputs[0].checked = false; });
  hLink.inputs[0].closest('label').addEventListener('click', (event) => { if (event.target === event.currentTarget) linkLabelClicks += 1; });
  const rLink = await hLink.api.operate(hLink.target, '说明已婚');
  assert.equal(rLink.ok, false);
  assert.equal(linkLabelClicks, 0);
});

test('antd radio default budget partitions initial and fallback waits cleanly and handles >=450ms async commits (#791 review)', async (t) => {
  // Default antdRadioWaitMs (800ms) with default 2000ms timeout handles a 450ms async commit cleanly.
  const hAsync = antdRadioHarness(antdRadioMarkup('ant', 'radio'), { settleMs: 40, timeoutMs: 2000, antdRadioWaitMs: undefined });
  t.after(() => hAsync.close());
  const chosen = hAsync.inputs[1];
  const label = chosen.closest('label');
  chosen.addEventListener('click', () => {
    chosen.checked = false;
    setTimeout(() => {
      chosen.checked = true;
      label.classList.add('ant-radio-wrapper-checked');
    }, 450);
  });
  const rAsync = await hAsync.api.operate(hAsync.target, '女');
  assert.equal(rAsync.ok, true, JSON.stringify(rAsync));
  assert.equal(chosen.checked, true);

  // Non-radio Element date picker retry does not leak ctx.acceptedOnce from attempt 1 into attempt 2.
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM(`<!doctype html><html><body><div class="el-date-editor el-date-editor--date"><input class="el-input__inner" type="text"></div></body></html>`, { runScripts: 'outside-only' });
  const w = dom.window;
  t.after(() => w.close());
  for (const file of ['ai-helpers.js', 'antd-prefix.js', 'boss-campus.js', 'control-adapters.js']) {
    w.eval(fs.readFileSync(path.join(__dirname, '..', 'extension', file), 'utf8'));
  }
  const api = w.ResumeProControls.create({ helpers, settleMs: 35, timeoutMs: 300, isVisible: () => true });
  const input = w.document.querySelector('input');
  let blurCount = 0;
  // Attempt 1 (YYYY-MM-DD): value stays until blur, then clears -> value_reverted.
  // Attempt 2 (alternate YYYY-MM): rejected synchronously on change -> must report value_not_committed (not sticky value_reverted).
  input.addEventListener('change', () => {
    if (blurCount >= 1) input.value = '';
  });
  input.addEventListener('blur', () => {
    blurCount += 1;
    if (blurCount === 1) setTimeout(() => { input.value = ''; }, 5);
  });
  const res = await api.operate({ kind: 'element', element: input, root: input.parentElement, pickerType: 'element', controlKind: 'date' }, '2026-07', { prepare: true });
  assert.equal(blurCount, 2, 'retry must have executed a second verification');
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'value_not_committed', 'attempt 2 must not inherit acceptedOnce from attempt 1');
});

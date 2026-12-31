const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const scanner = require('../extension/field-scan.js');

function harness(html, options = {}) {
  const dom = new JSDOM(`<form>${html}</form>`, { runScripts: 'outside-only' });
  const w = dom.window;
  for (const file of ['ai-helpers.js', 'boss-campus.js', 'custom-controls.js', 'control-adapters.js']) {
    if (fs.existsSync(`extension/${file}`)) w.eval(fs.readFileSync(`extension/${file}`, 'utf8'));
  }
  const api = w.ResumeProControls.create({ timeoutMs: 160, settleMs: 35,
    isVisible: el => !el.closest('[hidden]'), ...options });
  const el = w.document.querySelector('[role="combobox"]');
  return { w, el, api, target: { kind: 'element', element: el, root: el, controlKind: 'custom-select' } };
}
function addOptions(h, choices = ['本科', '硕士']) {
  const list = h.w.document.createElement('div');
  list.id = 'choices'; list.setAttribute('role', 'listbox');
  for (const text of choices) {
    const item = h.w.document.createElement('div'); item.setAttribute('role', 'option');
    item.textContent = text;
    item.onclick = () => { h.el.textContent = text; h.el.setAttribute('aria-expanded', 'false'); item.setAttribute('aria-selected', 'true'); list.hidden = true; };
    list.append(item);
  }
  h.w.document.body.append(list);
  return list;
}
const button = '<label id="question">学历</label><button type="button" role="combobox" aria-labelledby="question" aria-controls="choices" aria-expanded="false">请选择</button>';

for (const [title, values, regions, expected] of [
  ['resident ID', { idType: '居民身份证' }, [], '中国大陆'],
  ['resident ID with +0086', { idType: '居民身份证', phone: '+0086 13800138000' }, [], '中国大陆'],
  ['resident ID with +00852', { idType: '居民身份证', phone: '+00852 51234567' }, [], ''],
  ['resident ID with separate regions', { idType: '居民身份证' }, ['中国香港', '中国澳门', '中国台湾'], '中国大陆'],
  ['no ID', {}, [], ''],
  ['no ID with separate regions', {}, ['中国香港', '中国澳门', '中国台湾'], ''],
  ['conflicting phone', { idType: '居民身份证', phone: '+852 51234567' }, [], ''],
  ['standalone China', { idType: '居民身份证' }, ['中国'], '中国']
]) {
  test(`saved nationality in a native select: ${title}`, async (t) => {
    const profile = require('../extension/profile-fields.js');
    const resume = profile.profileToResumeFields({ values, custom: [{ key: '国籍', value: '中国' }] });
    const options = ['中国大陆', ...regions, '美国'];
    const field = { fieldId: 'nation', label: '国籍', group: '基本信息', inputType: 'select', options };
    const h = harness('<select role="combobox"><option value="">请选择</option>'
      + options.map((text, i) => `<option value="v${i}">${text}</option>`).join('') + '</select>');
    t.after(() => h.w.close());
    const matches = h.w.ResumeProAIHelpers.localRuleMatches([field], resume, profile);
    assert.equal(matches.length, expected ? 1 : 0);
    if (expected) {
      assert.equal(matches[0].value, expected);
      assert.equal((await h.api.operate(h.el, matches[0].value)).ok, true);
    }
    assert.equal(h.el.selectedOptions[0].text, expected || '请选择');
  });
}

test('scanner keeps a button ARIA combobox as one logical titled field', () => {
  const h = harness(button);
  const result = scanner.scanPage(h.w.document, { isVisible: () => true });
  assert.equal(result.controls.length, 1);
  assert.equal(result.controls[0].controlKind, 'custom-select');
  assert.equal(result.controls[0].label, '学历');
  assert.equal(scanner.isBindingCurrent(result.controls[0], h.w.document), true);
});
test('ARIA portal delayed options commit through clicks and survive final check', async () => {
  const h = harness(button);
  h.el.onclick = () => { h.el.setAttribute('aria-expanded', 'true'); setTimeout(() => addOptions(h), 25); };
  const result = await h.api.operate(h.target, '硕士');
  assert.equal(result.ok, true); assert.equal(h.el.textContent, '硕士');
  assert.equal(h.api.check(h.target).ok, true);
  h.el.textContent = '请选择'; assert.equal(h.api.check(h.target).reason, 'value_reverted');
});
test('an ARIA combobox reads a chosen value inside a label with its hidden list still mounted', async (t) => {
  const h = harness('<div role="combobox" tabindex="0" aria-haspopup="true" aria-controls="choices"><label>请选择</label><div id="choices" role="listbox" hidden><div role="option">本科</div><div role="option">硕士</div></div></div>');
  t.after(() => h.w.close());
  const list = h.w.document.getElementById('choices');
  const label = h.el.querySelector('label');
  h.el.onclick = (event) => { if (!list.contains(event.target)) list.hidden = false; };
  list.lastElementChild.onclick = () => { label.textContent = '硕士'; list.hidden = true; };
  const outcome = await h.api.operate(h.target, '硕士');
  assert.equal(outcome.ok, true, outcome.reason);
  assert.deepEqual(Array.from(h.w.ResumeProCustomControls.readSelection(h.target).texts), ['硕士']);
  assert.equal(h.api.check(h.target).ok, true);
});
test('an ARIA combobox does not read its only visible menu option as a committed selection', async (t) => {
  const h = harness('<div role="combobox" tabindex="0" aria-haspopup="true" aria-controls="choices"><div id="choices" role="listbox" hidden><div role="option">硕士</div></div></div>');
  t.after(() => h.w.close());
  const list = h.w.document.getElementById('choices');
  h.el.onclick = () => { list.hidden = false; };
  const outcome = await h.api.operate(h.target, '硕士');
  assert.equal(outcome.reason, 'selection_not_committed');
  assert.equal(h.w.ResumeProCustomControls.hasExistingValue(h.target), false);
});
test('ARIA owns locates its popup despite another visible portal', async () => {
  const h = harness(button.replace('aria-controls', 'aria-owns'));
  const other = h.w.document.createElement('div'); other.setAttribute('role', 'listbox'); other.innerHTML = '<div role="option">硕士</div>'; h.w.document.body.append(other);
  let unrelated = 0; other.onclick = () => unrelated++;
  h.el.onclick = () => addOptions(h);
  assert.equal((await h.api.operate(h.target, '硕士')).ok, true); assert.equal(unrelated, 0);
});
test('duplicate exact custom options fail closed without changing native resolver', async () => {
  const h = harness(button); let clicked = 0;
  h.el.onclick = () => { const list = addOptions(h, ['硕士', '硕士']); list.onclick = () => clicked++; };
  const result = await h.api.operate(h.target, '硕士');
  assert.equal(result.reason, 'ambiguous_option'); assert.equal(clicked, 0);
  assert.equal(h.w.ResumeProAIHelpers.findSelectOptionIndex(['硕士', '硕士'], '硕士'), 0);
});
test('disabled and placeholder entries are ignored; negation protection remains', async () => {
  const h = harness(button);
  h.el.onclick = () => { const list = addOptions(h, ['请选择', '硕士', '非全日制']); list.children[1].setAttribute('aria-disabled', 'true'); };
  assert.equal((await h.api.operate(h.target, '全日制')).reason, 'no_option_match');
  assert.equal(h.el.textContent, '请选择');
});
test('custom selection reverted by blur cannot report success', async () => {
  const h = harness(button); h.el.onclick = () => addOptions(h);
  h.el.onblur = () => setTimeout(() => { h.el.textContent = '请选择'; }, 10);
  const result = await h.api.operate(h.target, '硕士');
  assert.equal(result.ok, false); assert.equal(result.reason, 'value_reverted');
});
test('cancellation during option wait leaves the selection untouched', async () => {
  let current = true; const h = harness(button);
  h.el.onclick = () => { setTimeout(() => { current = false; }, 10); setTimeout(() => addOptions(h), 40); };
  const result = await h.api.operate(h.target, '硕士', { isCurrent: () => current });
  assert.equal(result.reason, 'cancelled'); assert.equal(h.el.textContent, '请选择');
});
test('missing options has a bounded and distinct failure', async () => {
  const h = harness(button); const start = Date.now();
  assert.equal((await h.api.operate(h.target, '硕士')).reason, 'options_not_rendered');
  assert.ok(Date.now() - start < 1500);
});

test('search waits for the updated live options rather than treating the query as selection', async () => {
  const h = harness('<label for="search">学校</label><input id="search" role="combobox" aria-controls="choices" aria-autocomplete="list" aria-expanded="false">', { timeoutMs: 500 });
  const list = h.w.document.createElement('div'); list.id = 'choices'; list.setAttribute('role', 'listbox'); list.hidden = true;
  h.w.document.body.append(list);
  h.el.onclick = () => { list.hidden = false; h.el.setAttribute('aria-expanded', 'true'); };
  h.el.oninput = () => setTimeout(() => {
    list.innerHTML = '<div role="option">北京大学</div>';
    list.firstChild.onclick = () => { h.el.value = '北京大学'; h.el.setAttribute('aria-valuetext','北京大学'); list.firstChild.setAttribute('aria-selected', 'true'); h.el.setAttribute('aria-expanded', 'false'); list.hidden = true; };
  }, 35);
  assert.equal((await h.api.operate(h.target, '北京大学')).ok, true);
  assert.equal(h.el.getAttribute('aria-expanded'), 'false');
});
test('a linked ARIA autocomplete can open after typing, and selects only an exact suggestion', async (t) => {
  for (const suggestion of ['北京大学', '北京大学医学部']) {
    await t.test(suggestion, async (t) => {
      const h = harness('<input role="combobox" aria-controls="choices" aria-autocomplete="list">', { timeoutMs: 300 });
      t.after(() => h.w.close());
      let clicked = 0;
      h.el.onkeyup = () => {
        if (h.el.value !== '北京大学' || h.w.document.getElementById('choices')) return;
        const list = h.w.document.createElement('div');
        list.id = 'choices';
        list.setAttribute('role', 'listbox');
        const option = h.w.document.createElement('div');
        option.setAttribute('role', 'option');
        option.textContent = suggestion;
        option.onclick = () => { clicked += 1; h.el.setAttribute('aria-valuetext', suggestion); list.remove(); };
        list.append(option);
        h.w.document.body.append(list);
      };
      const result = await h.api.operate(h.target, '北京大学');
      assert.equal(result.ok, suggestion === '北京大学', result.reason);
      assert.equal(clicked, result.ok ? 1 : 0);
      if (!result.ok) {
        assert.equal(result.reason, 'no_option_match');
        assert.equal(h.el.value, '');
      }
    });
  }
});
test('linked ARIA autocomplete both can search an already open empty listbox', async (t) => {
  for (const suggestion of ['北京大学', '北京大学医学部']) {
    await t.test(suggestion, async (t) => {
      const h = harness('<input role="combobox" aria-controls="choices" aria-autocomplete="both">', { timeoutMs: 250 });
      t.after(() => h.w.close());
      let clicked = 0;
      const list = h.w.document.createElement('div');
      list.id = 'choices';
      list.setAttribute('role', 'listbox');
      h.el.onclick = () => h.w.document.body.append(list);
      h.el.onkeyup = () => {
        if (h.el.value !== '北京大学' || !list.isConnected || list.firstChild) return;
        const option = h.w.document.createElement('div');
        option.setAttribute('role', 'option');
        option.textContent = suggestion;
        option.onclick = () => { clicked += 1; h.el.setAttribute('aria-valuetext', suggestion); list.remove(); };
        list.append(option);
      };
      const result = await h.api.operate(h.target, '北京大学');
      assert.equal(result.ok, suggestion === '北京大学', result.reason);
      assert.equal(clicked, result.ok ? 1 : 0);
      if (!result.ok) {
        assert.equal(result.reason, 'no_option_match');
        assert.equal(h.el.value, '');
      }
    });
  }
});
test('linked ARIA autocomplete gives slow click-triggered options the usual time before typing', async (t) => {
  const h = harness('<input role="combobox" aria-controls="choices" aria-autocomplete="list">', { timeoutMs: 1500 });
  t.after(() => h.w.close());
  let typing = 0;
  let timer;
  t.after(() => clearTimeout(timer));
  h.el.onclick = () => {
    timer = setTimeout(() => {
      const list = addOptions(h, ['复旦大学', '北京大学']);
      list.lastElementChild.onclick = () => {
        h.el.value = '北京大学';
        h.el.setAttribute('aria-valuetext', '北京大学');
        list.remove();
      };
    }, 850);
  };
  h.el.oninput = () => { typing += 1; };
  assert.equal((await h.api.operate(h.target, '北京大学')).ok, true);
  assert.equal(typing, 0);
});
test('#481 English level search tries the alternate spelling once and restores the query on failure', async (t) => {
  const h = harness('<input role="combobox" aria-controls="choices" aria-autocomplete="list" value="原搜索词">');
  t.after(() => h.w.close());
  const list = h.w.document.createElement('div');
  list.id = 'choices';
  list.setAttribute('role', 'listbox');
  h.w.document.body.append(list);
  const searches = [];
  h.el.oninput = () => {
    searches.push(h.el.value);
    list.innerHTML = h.el.value === '六级' ? '<div class="empty">无匹配数据</div>' : '';
  };
  const target = { ...h.target, binding: { label: '英语等级' } };
  assert.equal((await h.api.operate(target, 'CET6')).reason, 'no_option_match');
  assert.deepEqual(searches, ['CET6', '六级', '原搜索词']);
  assert.equal(h.el.value, '原搜索词');
});

test('a rejected searchable option is not accepted merely because the query matches', async () => {
  const h = harness('<input role="combobox" aria-controls="choices" aria-autocomplete="list" aria-expanded="false">', { timeoutMs: 250 });
  const list = h.w.document.createElement('div'); list.id = 'choices'; list.setAttribute('role', 'listbox'); list.hidden = true; h.w.document.body.append(list);
  h.el.onclick = () => { list.hidden = false; h.el.setAttribute('aria-expanded', 'true'); };
  h.el.oninput = () => { list.innerHTML = '<div role="option">北京大学</div>'; };
  assert.equal((await h.api.operate(h.target, '北京大学')).reason, 'selection_not_committed');
});
test('scanner deduplicates framework container and combobox, distinguishes cascaders', () => {
  const h = harness('<label id="q">籍贯</label><div class="el-cascader" role="combobox"><input role="combobox" aria-labelledby="q"></div>');
  const result = scanner.scanPage(h.w.document, { isVisible: () => true });
  assert.equal(result.controls.length, 1); assert.equal(result.controls[0].controlKind, 'cascader');
});
test('a cascader waits for each child column and commits only the complete path', async () => {
  const h = harness('<label id="q">籍贯</label><div class="el-cascader"><input role="combobox" aria-labelledby="q" aria-controls="choices"></div>', { timeoutMs: 250 });
  h.el = h.w.document.querySelector('input'); h.target.element = h.el; h.target.controlKind = 'cascader'; h.target.root = h.el.parentElement;
  h.target.root.onclick = () => {
    const popup = h.w.document.createElement('div'); popup.id = 'choices'; popup.className = 'el-cascader__dropdown';
    popup.innerHTML = '<div class="el-cascader-menu"><div class="el-cascader-node"><span class="el-cascader-node__label">广东省</span></div></div>';
    popup.firstChild.firstChild.onclick = () => setTimeout(() => {
      const column = h.w.document.createElement('div'); column.className = 'el-cascader-menu'; column.innerHTML = '<div class="el-cascader-node"><span class="el-cascader-node__label">深圳市</span></div>';
      column.firstChild.onclick = () => { h.el.value = '广东省 / 深圳市'; column.firstChild.classList.add('is-checked'); popup.hidden = true; };
      popup.append(column);
    }, 25);
    h.w.document.body.append(popup);
  };
  assert.equal((await h.api.operate(h.target, '广东省 / 深圳市')).ok, true);
});
test('a failed cascader parent never clicks a child', async () => {
  const h = harness('<div class="el-cascader"><input role="combobox" aria-controls="choices"></div>');
  h.target.controlKind = 'cascader'; h.target.root = h.el.parentElement; let childClicks = 0;
  h.target.root.onclick = () => {
    const popup = h.w.document.createElement('div'); popup.id = 'choices'; popup.className = 'el-cascader__dropdown';
    popup.innerHTML = '<div class="el-cascader-menu"><div class="el-cascader-node">北京市</div></div><div class="el-cascader-menu"><div class="el-cascader-node">深圳市</div></div>';
    popup.lastChild.onclick = () => childClicks++; h.w.document.body.append(popup);
  };
  assert.equal((await h.api.operate(h.target, '广东省 / 深圳市')).reason, 'no_option_match');
  assert.equal(childClicks, 0);
});

test('a rejected parent click cannot reuse a stale child column', async () => {
  const h = harness('<div class="el-cascader"><input role="combobox" aria-controls="choices"></div>');
  h.target.controlKind = 'cascader'; h.target.root = h.el.parentElement; let childClicks = 0;
  h.target.root.onclick = () => {
    const popup = h.w.document.createElement('div'); popup.id = 'choices'; popup.className = 'el-cascader__dropdown';
    popup.innerHTML = '<div class="el-cascader-menu"><div class="el-cascader-node">广东省</div></div><div class="el-cascader-menu"><div class="el-cascader-node">深圳市</div></div>';
    popup.lastChild.onclick = () => childClicks++; h.w.document.body.append(popup);
  };
  assert.equal((await h.api.operate(h.target, '广东省 / 深圳市')).reason, 'cascade_timeout');
  assert.equal(childClicks, 0);
});

// #301 诊断只记弹层里有没有选项，不记项数，而且只看网页自己先给出的第一层。下一级有几项由简历里选的上一级决定
// （江苏 13 个市、宁夏 5 个），搜索后的列表由插件输入的值决定，都会带出简历内容。
test('a cascader that fails below the first level says whether the first column had options, with no count', async () => {
  const h = harness('<div class="el-cascader"><input role="combobox" readonly aria-controls="choices"></div>', { timeoutMs: 250 });
  h.target.controlKind = 'cascader'; h.target.root = h.el.parentElement;
  const node = text => `<div class="el-cascader-node"><span class="el-cascader-node__label">${text}</span></div>`;
  h.target.root.onclick = () => {
    const popup = h.w.document.createElement('div'); popup.id = 'choices'; popup.className = 'el-cascader__dropdown';
    popup.innerHTML = `<div class="el-cascader-menu">${['北京市', '江苏省', '宁夏回族自治区'].map(node).join('')}</div>`;
    popup.querySelectorAll('.el-cascader-node')[1].onclick = () => setTimeout(() => {
      const column = h.w.document.createElement('div'); column.className = 'el-cascader-menu';
      column.innerHTML = Array.from({ length: 13 }, (_, i) => node(`第${i + 1}市`)).join('');
      popup.append(column);
    }, 20);
    h.w.document.body.append(popup);
  };
  const result = await h.api.operate(h.target, '江苏省 / 示例市');
  assert.equal(result.reason, 'no_option_match');
  assert.equal(result.observed.hasOptions, true, 'the provinces the page listed');
  assert.equal('optionCount' in result.observed, false, JSON.stringify(result.observed));
});
test('a searchable list says what the page listed before the plugin typed, not what the typed value brought up', async () => {
  for (const [before, hasOptions] of [[['其他学院', '某某学院'], true], [[], false]]) {
    const h = harness('<input role="combobox" aria-controls="choices" aria-autocomplete="list">', { timeoutMs: 250 });
    const list = h.w.document.createElement('div'); list.id = 'choices'; list.setAttribute('role', 'listbox');
    list.innerHTML = before.map(text => `<div role="option">${text}</div>`).join('');
    h.w.document.body.append(list);
    h.el.oninput = () => { list.innerHTML = ['甲学院', '乙学院', '丙学院'].map(text => `<div role="option">${text}</div>`).join(''); };
    const result = await h.api.operate(h.target, '示例大学');
    assert.equal(result.reason, 'no_option_match');
    assert.equal(result.observed.hasOptions, hasOptions, JSON.stringify(before));
    assert.equal('optionCount' in result.observed, false, JSON.stringify(result.observed));
  }
});

test('combobox semantics never authorize a submit button', async () => {
  const h = harness(button.replace('type="button"', 'type="submit"')); let submitted = 0;
  h.el.form.onsubmit = event => { submitted++; event.preventDefault(); };
  assert.equal((await h.api.operate(h.target, '硕士')).reason, 'unsupported_control');
  assert.equal(submitted, 0);
});
test('Element committed display is read independently of its empty search input', () => {
  const h = harness('<div class="el-select"><input role="combobox" readonly><div class="el-select__selected-item el-select__input-wrapper is-hidden"></div><div class="el-select__selected-item el-select__placeholder">硕士</div></div>');
  h.target.root = h.el.parentElement;
  assert.deepEqual(JSON.parse(h.w.ResumeProCustomControls.snapshot(h.target)).selection, ['硕士']);
  h.el.value = 'search'; assert.deepEqual(JSON.parse(h.w.ResumeProCustomControls.snapshot(h.target)).selection, ['硕士']);
});

test('an open Element Plus select distinguishes its current option from an empty prompt or a hovered option', (t) => {
  const h = harness('<div class="el-select"><div class="el-select__wrapper"><input role="combobox" readonly aria-controls="choices" aria-expanded="true">'
    + '<div class="el-select__selected-item el-select__placeholder is-transparent">请选择学历</div></div></div>');
  t.after(() => h.w.close());
  const selection = () => JSON.parse(h.w.ResumeProCustomControls.snapshot(h.target)).selection;
  const list = addOptions(h);
  const option = list.lastElementChild;
  option.className = 'el-select-dropdown__item is-hovering';
  assert.deepEqual(selection(), []);
  const label = h.w.document.querySelector('.el-select__placeholder');
  label.textContent = '硕士';
  assert.deepEqual(selection(), []);
  option.classList.add('is-selected');
  option.setAttribute('aria-selected', 'true');
  assert.deepEqual(selection(), ['硕士']);
  label.textContent = '本科';
  assert.deepEqual(selection(), []);
});

test('Element filterable remote options are searched without a model hint', async () => {
  const h = harness('<div class="el-select"><div class="el-select__wrapper is-filterable"><input role="combobox" aria-controls="choices" aria-autocomplete="none"></div></div>', { timeoutMs: 500 });
  h.target.root = h.el.closest('.el-select');
  const list = h.w.document.createElement('div'); list.id = 'choices'; list.setAttribute('role', 'listbox'); list.hidden = true; h.w.document.body.append(list);
  h.target.root.onclick = () => { list.hidden = false; };
  h.el.oninput = () => setTimeout(() => {
    list.innerHTML = '<div role="option">北京大学</div>';
    list.firstChild.onclick = () => {
      const label = h.w.document.createElement('span'); label.className = 'el-select__selected-item'; label.textContent = '北京大学';
      h.target.root.append(label); h.el.value = ''; list.hidden = true;
    };
  }, 35);
  assert.equal((await h.api.operate(h.target, '北京大学')).ok, true);
  assert.deepEqual(JSON.parse(h.w.ResumeProCustomControls.snapshot(h.target)).selection, ['北京大学']);
});

test('ordinary failed search restores only its temporary query and blurs its own input', async () => {
  const h = harness('<input role="combobox" aria-controls="choices" aria-autocomplete="list">', { timeoutMs: 250 });
  const list = h.w.document.createElement('div'); list.id = 'choices'; list.setAttribute('role', 'listbox'); list.hidden = true; h.w.document.body.append(list);
  h.el.onclick = () => { list.hidden = false; };
  h.el.oninput = () => { list.innerHTML = '<div role="option">其他大学</div>'; };
  h.el.onblur = () => { list.hidden = true; };
  assert.equal((await h.api.operate(h.target, '北京大学')).reason, 'no_option_match');
  assert.equal(h.el.value, ''); assert.equal(list.hidden, true);
});
test('a search that ends on an empty-state text is no matching option; a loading text keeps the timeout', async () => {
  // #301：搜完弹层只写着「无匹配数据」时是没有这一项；到时还写着「加载中」仍按超时报。
  for (const [shown, reason] of [['无匹配数据', 'no_option_match'], ['加载中', 'options_timeout']]) {
    const h = harness('<input role="combobox" aria-controls="choices" aria-autocomplete="list">', { timeoutMs: 200 });
    const list = h.w.document.createElement('div'); list.id = 'choices'; list.setAttribute('role', 'listbox'); h.w.document.body.append(list);
    h.el.oninput = () => { list.innerHTML = `<div class="empty">${shown}</div>`; };
    assert.equal((await h.api.operate(h.target, '北京大学')).reason, reason, shown);
    assert.equal(h.el.value, '', 'the query is put back');
  }
});
test('cancelled search does not revert the query or steal focus for cleanup', async () => {
  let current = true; const h = harness('<input role="combobox" aria-controls="choices" aria-autocomplete="list">');
  const list = h.w.document.createElement('div'); list.id = 'choices'; list.setAttribute('role', 'listbox'); h.w.document.body.append(list);
  h.el.oninput = () => { current = false; }; let blurs = 0; h.el.onblur = () => blurs++;
  assert.equal((await h.api.operate(h.target, '北京大学', { isCurrent: () => current })).reason, 'cancelled');
  assert.equal(h.el.value, '北京大学'); assert.equal(blurs, 0);
});

test('committed custom display does not hide a validation error after blur', async () => {
  const h = harness(button, { inspectText: el => el.getAttribute('aria-invalid') === 'true'
    ? { ok: false, reason: 'validation_not_cleared' } : { ok: true } });
  h.el.onclick = () => addOptions(h); h.el.onblur = () => h.el.setAttribute('aria-invalid', 'true');
  assert.equal((await h.api.operate(h.target, '硕士')).reason, 'validation_not_cleared');
  assert.equal(h.el.textContent, '硕士');
});

test('duplicate visible popup ids are refused instead of selecting the first row', async () => {
  const h = harness(button); let writes = 0;
  h.el.onclick = () => { addOptions(h); addOptions(h); };
  assert.equal((await h.api.operate(h.target, '硕士', { onWrite: () => writes++ })).reason, 'ambiguous_popup');
  assert.equal(writes, 0); assert.equal(h.el.textContent, '请选择');
});
test('a referenced popup layer that contains the referenced list is one popup', async () => {
  // Element Plus el-autocomplete: aria-controls names the outer layer, aria-owns the list inside it.
  const h = harness(button.replace('aria-controls="choices"', 'aria-controls="layer" aria-owns="choices"'));
  h.el.onclick = () => { const layer = h.w.document.createElement('div'); layer.id = 'layer'; h.w.document.body.append(layer); layer.append(addOptions(h)); };
  assert.equal((await h.api.operate(h.target, '硕士')).ok, true); assert.equal(h.el.textContent, '硕士');
});
test('a referenced section that holds the combobox itself does not swallow its list', async () => {
  const h = harness(`<div id="section">${button.replace('aria-controls="choices"', 'aria-controls="section" aria-owns="choices"')}</div>`);
  let clicked = 0;
  h.el.onclick = () => { const list = addOptions(h); h.w.document.getElementById('section').append(list); list.onclick = () => clicked++; };
  assert.equal((await h.api.operate(h.target, '硕士')).reason, 'ambiguous_popup'); assert.equal(clicked, 0);
});
test('custom option commitment on mousedown is accounted before a simultaneous cancel', async () => {
  let current = true, writes = 0; const h = harness(button);
  h.el.onclick = () => { const list = addOptions(h); list.lastChild.onmousedown = () => { h.el.textContent = '硕士'; current = false; }; };
  assert.equal((await h.api.operate(h.target, '硕士', { isCurrent: () => current, onWrite: () => writes++ })).reason, 'cancelled');
  assert.equal(writes, 1); assert.equal(h.el.textContent, '硕士');
});

test('closing a popup after clicking cannot turn a query into a committed selection', async () => {
  const h = harness('<input role="combobox" aria-controls="choices" aria-autocomplete="list" aria-expanded="false">', { timeoutMs: 250 });
  const list = h.w.document.createElement('div'); list.id = 'choices'; list.setAttribute('role', 'listbox'); list.hidden = true; h.w.document.body.append(list);
  h.el.onclick = () => { list.hidden = false; h.el.setAttribute('aria-expanded', 'true'); };
  h.el.oninput = () => { list.innerHTML = '<div role="option" aria-selected="false">北京大学</div>'; list.firstChild.onclick = () => { list.hidden = true; h.el.setAttribute('aria-expanded', 'false'); }; };
  assert.equal((await h.api.operate(h.target, '北京大学')).reason, 'selection_not_committed');
  const state = JSON.parse(h.w.ResumeProCustomControls.snapshot(h.target));
  assert.equal(state.selection, null); assert.equal(state.query, '北京大学');
  assert.equal(h.w.ResumeProCustomControls.hasExistingValue(h.target), true, 'protect user-visible input without calling it a selection');
});

test('editable ARIA commitment can be proved by an owned hidden value after popup removal', async () => {
  const h = harness('<div class="custom-select"><input role="combobox" aria-controls="choices" aria-autocomplete="list"><input type="hidden" value=""></div>', { timeoutMs: 300 });
  h.target.root = h.el.parentElement; const hidden = h.target.root.querySelector('input[type="hidden"]');
  const list = h.w.document.createElement('div'); list.id = 'choices'; list.setAttribute('role', 'listbox'); list.hidden = true; h.w.document.body.append(list);
  h.target.root.onclick = () => { list.hidden = false; };
  h.el.oninput = () => { list.innerHTML = '<div role="option" data-value="master">硕士</div>'; list.firstChild.onclick = () => { hidden.value = 'master'; list.remove(); }; };
  assert.equal((await h.api.operate(h.target, '硕士')).ok, true);
  assert.deepEqual(JSON.parse(h.w.ResumeProCustomControls.snapshot(h.target)).selection, ['master']);
  assert.equal(h.api.check(h.target).ok, true);
});

test('scanner recognizes a readonly ARIA tree combobox as a cascader', () => {
  const h = harness('<label id="q">籍贯</label><input role="combobox" readonly aria-labelledby="q" aria-haspopup="tree" aria-controls="choices">');
  const result = scanner.scanPage(h.w.document);
  assert.equal(result.controls.length, 1); assert.equal(result.controls[0].controlKind, 'cascader');
});
test('ARIA tree cascader waits for nested groups without treating child names as parent labels', async () => {
  const h = harness('<input role="combobox" readonly aria-haspopup="tree" aria-controls="choices">', { timeoutMs: 250 });
  h.target.controlKind = 'cascader';
  const doc = h.w.document;
  const item = (text, next) => {
    const node = doc.createElement('div'); node.setAttribute('role', 'treeitem'); node.textContent = text;
    node.onclick = event => { event.stopPropagation(); if (next) setTimeout(() => {
      node.setAttribute('aria-expanded', 'true'); const group = doc.createElement('div'); group.setAttribute('role', 'group'); group.append(next()); node.append(group);
    }, 25); else { h.el.value = '广东省 / 深圳市 / 南山区'; node.setAttribute('aria-selected', 'true'); node.closest('[role="tree"]').hidden = true; } };
    return node;
  };
  h.el.onclick = () => { const popup = doc.createElement('div'); popup.id = 'choices'; popup.setAttribute('role', 'tree'); popup.append(item('广东省', () => item('深圳市', () => item('南山区')))); doc.body.append(popup); };
  assert.equal((await h.api.operate(h.target, '广东省 / 深圳市 / 南山区')).ok, true);
  assert.equal(h.api.check(h.target).ok, true);
});

test('an ARIA button with only a hidden value remains a single scanned control', () => {
  const h = harness('<label id="q">学历</label><button type="button" role="combobox" aria-labelledby="q" aria-controls="choices">请选择<input type="hidden" value=""></button>');
  const result = scanner.scanPage(h.w.document);
  assert.equal(result.controls.length, 1); assert.equal(result.controls[0].controlKind, 'custom-select');
  assert.equal(result.controls[0].label, '学历');
});

test('a visible ARIA container survives an invisible internal input', () => {
  const h = harness('<label id="q">学历</label><div role="combobox" tabindex="0" aria-labelledby="q" aria-controls="choices">请选择<input style="display:none"></div>');
  const result = scanner.scanPage(h.w.document, { isVisible: el => !el.matches('[style="display:none"]') });
  assert.equal(result.controls.length, 1); assert.equal(result.controls[0].controlKind, 'custom-select');
  assert.equal(result.controls[0].element.tagName, 'DIV');
});

test('independent library selects under a select-group are not merged', () => {
  const h = harness('<div class="select-group"><label id="q1">学历</label><div class="ant-select"><input role="combobox" aria-labelledby="q1"></div><label id="q2">学校</label><div class="ant-select"><input role="combobox" aria-labelledby="q2"></div></div>');
  const result = scanner.scanPage(h.w.document);
  assert.deepEqual(result.controls.map(item => item.label), ['学历', '学校']);
});
test('plain ARIA siblings under a select-group stay independent', () => {
  const h = harness('<div class="select-group"><input role="combobox" aria-label="学历"><input role="combobox" aria-label="学校"></div>');
  assert.equal(scanner.scanPage(h.w.document).controls.length, 2);
});
test('multi-select declared on the popup is refused before choosing an option', async () => {
  const h = harness(button); let writes = 0;
  h.el.onclick = () => { addOptions(h).setAttribute('aria-multiselectable', 'true'); };
  assert.equal((await h.api.operate(h.target, '硕士', { onWrite: () => writes++ })).reason, 'unsupported_control');
  assert.equal(writes, 0); assert.equal(h.el.textContent, '请选择');
});
test('a target becoming a password on focus is not written', async () => {
  const h = harness('<input role="combobox" aria-controls="choices">'); let writes = 0;
  h.el.onfocus = () => { h.el.type = 'password'; h.el.value = 'existing-fictitious-value'; };
  assert.equal((await h.api.operate(h.target, '硕士', { onWrite: () => writes++ })).reason, 'unsupported_control');
  assert.equal(writes, 0); assert.equal(h.el.value, 'existing-fictitious-value');
});
test('a searched input becoming readonly still needs actual commitment', async () => {
  const h = harness('<input role="combobox" aria-controls="choices" aria-autocomplete="list">', { timeoutMs: 250 });
  const popup = h.w.document.createElement('div'); popup.id = 'choices'; popup.setAttribute('role','listbox'); h.w.document.body.append(popup);
  h.el.oninput = () => { popup.innerHTML='<div role="option" aria-selected="false">硕士</div>'; popup.firstChild.onclick=()=>{h.el.readOnly=true;popup.hidden=true;}; };
  assert.equal((await h.api.operate(h.target, '硕士')).reason, 'selection_not_committed');
});
test('busy old options are not treated as the final option set', async () => {
  const h = harness(button, { timeoutMs: 250 });
  h.el.onclick = () => { const popup=addOptions(h,['本科']);popup.setAttribute('aria-busy','true');setTimeout(()=>{popup.remove();addOptions(h);},60); };
  assert.equal((await h.api.operate(h.target,'硕士')).ok, true);
});

test('opaque displayed state guards exclude popup choices and detect selection changes', () => {
  const h=harness('<label id="q">学历</label><div class="custom-select"><span id="chosen">本科</span><input readonly role="combobox" aria-labelledby="q"><div role="listbox"><div role="option">硕士</div></div></div>');
  const control=scanner.scanPage(h.w.document).controls[0];
  assert.deepEqual(scanner.displayedStateForGuard(control),['本科']);
  h.w.document.getElementById('chosen').textContent='硕士';
  assert.deepEqual(scanner.displayedStateForGuard(control),['硕士']);
});

test('modified placeholder captions are not existing selections', () => {
  for(const placeholder of ['请选择学历','请选择…','Please select an option','Select a degree']){
    const h=harness(button.replace('请选择',placeholder));
    assert.equal(h.w.ResumeProCustomControls.hasExistingValue(h.target),false,placeholder);
  }
});
test('an explicit ARIA label is compared as a label even when a hidden value also exists',async()=>{
  const h=harness('<div class="custom-select"><input role="combobox" aria-controls="choices" aria-autocomplete="list"><input type="hidden" value=""></div>',{timeoutMs:300});
  h.target.root=h.el.parentElement;const hidden=h.target.root.querySelector('input[type="hidden"]');
  const popup=h.w.document.createElement('div');popup.id='choices';popup.setAttribute('role','listbox');h.w.document.body.append(popup);
  h.el.oninput=()=>{popup.innerHTML='<div role="option" data-value="master">硕士</div>';popup.firstChild.onclick=()=>{hidden.value='master';h.el.setAttribute('aria-valuetext','硕士');popup.hidden=true;};};
  assert.equal((await h.api.operate(h.target,'硕士')).ok,true);
});
test('editable Element cascader query plus rejected leaf is not commitment',async()=>{
  const h=harness('<div class="el-cascader"><input role="combobox" aria-controls="choices"></div>',{timeoutMs:200});
  h.target.controlKind='cascader';h.target.root=h.el.parentElement;h.el.value='广东省';
  h.target.root.onclick=()=>{const popup=h.w.document.createElement('div');popup.id='choices';popup.className='el-cascader__dropdown';popup.innerHTML='<div class="el-cascader-menu"><div class="el-cascader-node">广东省</div></div>';popup.firstChild.firstChild.onclick=()=>{popup.hidden=true;};h.w.document.body.append(popup);};
  assert.equal((await h.api.operate(h.target,'广东省')).reason,'selection_not_committed');
});
// #301 #417 element-ui 2.15.14 可搜索的 el-cascader：选中的叶子是 li.el-cascader-node.is-active，前面多一个 i.el-icon-check.el-cascader-node__prefix，
// 没有 aria-checked、is-checked（2026-10-31 在 Chromium 里跑真组件看到的）。上一级只加 in-active-path。
function elementCascader(onLeaf) {
  const h = harness('<div class="el-cascader"><div class="el-input el-input--suffix"><input type="text" role="combobox" aria-controls="choices" class="el-input__inner" placeholder="请选择户口所在地"></div></div>', { timeoutMs: 250 });
  h.target.controlKind = 'cascader'; h.target.root = h.el.closest('.el-cascader');
  const node = (text, leaf) => `<li role="menuitem" tabindex="-1" class="el-cascader-node"${leaf ? '' : ' aria-haspopup="true"'}><span class="el-cascader-node__label">${text}</span>${leaf ? '' : '<i class="el-icon-arrow-right el-cascader-node__postfix"></i>'}</li>`;
  h.el.onclick = () => {
    const popup = h.w.document.createElement('div'); popup.id = 'choices'; popup.className = 'el-popper el-cascader__dropdown';
    popup.innerHTML = `<div class="el-cascader-panel"><div class="el-scrollbar el-cascader-menu" role="menu"><ul class="el-cascader-menu__list">${node('北京市')}${node('上海市')}</ul></div></div>`;
    popup.querySelectorAll('.el-cascader-node')[1].onclick = event => {
      const parent = event.currentTarget; parent.classList.add('in-active-path'); parent.setAttribute('aria-expanded', 'true');
      popup.firstChild.insertAdjacentHTML('beforeend', `<div class="el-scrollbar el-cascader-menu" role="menu"><ul class="el-cascader-menu__list">${node('浦东新区', true)}${node('徐汇区', true)}</ul></div>`);
      popup.querySelector('.el-cascader-menu:last-child .el-cascader-node').onclick = leafEvent => onLeaf(leafEvent.currentTarget, popup, h);
    };
    h.w.document.body.append(popup);
  };
  return h;
}
test('a searchable Element UI 2 cascader counts its checked leaf as the selection', async () => {
  const h = elementCascader((leaf, popup, h) => {
    leaf.classList.add('is-active'); leaf.insertAdjacentHTML('afterbegin', '<i class="el-icon-check el-cascader-node__prefix"></i>');
    h.el.value = '上海市 / 浦东新区'; h.el.setAttribute('aria-expanded', 'false'); popup.hidden = true;
  });
  const result = await h.api.operate(h.target, '上海市 / 浦东新区');
  assert.equal(result.ok, true, result.reason);
});
test('a searchable Element cascader leaf marked active without the check is not a selection', async () => {
  const h = elementCascader((leaf, popup, h) => { leaf.classList.add('is-active'); h.el.value = '上海市 / 浦东新区'; popup.hidden = true; });
  assert.equal((await h.api.operate(h.target, '上海市 / 浦东新区')).reason, 'selection_not_committed');
  // 前面只有一个空的占位、不是那个勾（el-icon-check）的，也不算。
  const empty = elementCascader((leaf, popup, h) => {
    leaf.classList.add('is-active'); leaf.insertAdjacentHTML('afterbegin', '<span class="el-cascader-node__prefix"></span>');
    h.el.value = '上海市 / 浦东新区'; popup.hidden = true;
  });
  assert.equal((await empty.api.operate(empty.target, '上海市 / 浦东新区')).reason, 'selection_not_committed');
});

test('cascade child wait follows a remounted owned popup and its busy state',async()=>{
  const h=harness('<div class="el-cascader"><input role="combobox" readonly aria-controls="choices"></div>',{timeoutMs:300});
  h.target.root=h.el.parentElement;h.target.controlKind='cascader';
  const create=()=>{const popup=h.w.document.createElement('div');popup.id='choices';popup.className='el-cascader__dropdown';popup.innerHTML='<div class="el-cascader-menu"><div class="el-cascader-node">广东省</div></div>';return popup;};
  h.el.onclick=()=>{const popup=create();h.w.document.body.append(popup);popup.firstChild.firstChild.onclick=()=>setTimeout(()=>{
    popup.remove();const fresh=create();fresh.setAttribute('aria-busy','true');fresh.insertAdjacentHTML('beforeend','<div class="el-cascader-menu"><div class="el-cascader-node">深圳市</div></div>');
    fresh.lastChild.firstChild.onclick=()=>{h.el.value='广东省 / 深圳市';fresh.hidden=true;};h.w.document.body.append(fresh);setTimeout(()=>fresh.removeAttribute('aria-busy'),30);
  },30);};
  assert.equal((await h.api.operate(h.target,'广东省 / 深圳市')).ok,true);
});

test('hidden stale aria-selected plus the typed query does not prove commitment',async()=>{
  const h=harness('<input role="combobox" aria-controls="choices" aria-autocomplete="list">',{timeoutMs:250});
  const popup=h.w.document.createElement('div');popup.id='choices';popup.setAttribute('role','listbox');h.w.document.body.append(popup);
  h.el.oninput=()=>{popup.innerHTML='<div role="option" aria-selected="true">硕士</div>';popup.firstChild.onclick=()=>{popup.hidden=true;};};
  assert.equal((await h.api.operate(h.target,'硕士')).reason,'selection_not_committed');
});

test('implicit button combobox outside a form is safely operable',async()=>{
  const h=harness(button.replace('type="button"',''));h.w.document.body.append(h.el);
  h.el.onclick=()=>addOptions(h);
  assert.equal((await h.api.operate(h.target,'硕士')).ok,true);
});
test('implicit button acquiring a form on mousedown is refused before activation',async()=>{
  const h=harness(button.replace('type="button"',''));h.w.document.body.append(h.el);
  let clicked=0,submitted=0;const form=h.w.document.querySelector('form');form.id='target-form';form.onsubmit=e=>{submitted++;e.preventDefault();};
  h.el.onmousedown=()=>h.el.setAttribute('form',form.id);h.el.onclick=()=>clicked++;
  assert.equal((await h.api.operate(h.target,'硕士')).reason,'unsupported_control');
  assert.equal(clicked,0);assert.equal(submitted,0);
});

test('implicit button acquiring a form during click still selects without submitting',async()=>{
  const h=harness(button.replace('type="button"',''));h.w.document.body.append(h.el);
  let submitted=0;const form=h.w.document.querySelector('form');form.id='target-form';form.onsubmit=e=>{submitted++;e.preventDefault();};
  h.el.onclick=()=>{h.el.setAttribute('form',form.id);addOptions(h);};
  assert.equal((await h.api.operate(h.target,'硕士')).ok,true);assert.equal(submitted,0);
  // The temporary listener must not suppress later user-owned activations.
  h.el.onclick=null;h.el.click();assert.equal(submitted,1);
});
test('button option changing its type during click commits without submitting',async()=>{
  const h=harness(button);let submitted=0;const form=h.w.document.querySelector('form');form.id='target-form';form.onsubmit=e=>{submitted++;e.preventDefault();};
  h.el.onclick=()=>{const popup=addOptions(h);popup.innerHTML='<button type="button" role="option">硕士</button>';
    popup.firstChild.onclick=()=>{popup.firstChild.type='submit';popup.firstChild.setAttribute('form',form.id);h.el.textContent='硕士';popup.hidden=true;};};
  assert.equal((await h.api.operate(h.target,'硕士')).ok,true);assert.equal(submitted,0);
});

// #429 Element Plus 的多选没选东西时看不出是多选，点开后弹层带 is-multiple：按多选选，选上的成了标签才算。
test('Element Plus empty multiple select found from its owned dropdown class is picked as a multiple select',async()=>{
  const h=harness('<div class="el-select"><div class="el-select__selection"><input role="combobox" readonly aria-controls="choices"></div></div>');
  h.target.root=h.el.closest('.el-select');let chosen=0;
  h.target.root.onclick=()=>{if(h.w.document.getElementById('choices'))return;const popup=addOptions(h);popup.className='el-select__popper';popup.innerHTML='<div class="el-select-dropdown is-multiple"><div class="el-select-dropdown__item">硕士</div></div>';
    popup.querySelector('.el-select-dropdown__item').onclick=()=>{chosen++;h.el.insertAdjacentHTML('beforebegin','<span class="el-tag"><span class="el-select__tags-text">硕士</span><i class="el-tag__close"></i></span>');};};
  const result=await h.api.operate(h.target,'硕士');assert.equal(result.ok,true,result.reason);assert.equal(chosen,1);
});
test('Element Plus empty multiple select whose click shows no tag is not taken as selected',async()=>{
  const h=harness('<div class="el-select"><input role="combobox" readonly aria-controls="choices"></div>');
  h.target.root=h.el.parentElement;let chosen=0;
  h.target.root.onclick=()=>{if(h.w.document.getElementById('choices'))return;const popup=addOptions(h);popup.className='el-select__popper';popup.innerHTML='<div class="el-select-dropdown is-multiple"><div class="el-select-dropdown__item">硕士</div></div>';popup.querySelector('.el-select-dropdown__item').onclick=()=>chosen++;};
  assert.equal((await h.api.operate(h.target,'硕士')).reason,'selection_not_committed');assert.equal(chosen,1);
});

test('a link masquerading as an option is not activated',async()=>{
  const h=harness(button);let clicked=0;
  h.el.onclick=()=>{const popup=addOptions(h);popup.innerHTML='<a role="option" href="https://example.test/side-effect">硕士</a>';popup.firstChild.onclick=e=>{clicked++;e.preventDefault();};};
  assert.equal((await h.api.operate(h.target,'硕士')).reason,'unsupported_control');assert.equal(clicked,0);
});
test('popup lookup targets escaped declared ids without scanning all document ids',async()=>{
  const h=harness(button);const id='choices"\\特殊';h.el.setAttribute('aria-controls',id);
  const query=h.w.document.querySelectorAll.bind(h.w.document);let scans=0;
  h.w.document.querySelectorAll=selector=>{if(selector==='[id]')scans++;return query(selector);};
  h.el.onclick=()=>{const popup=addOptions(h);popup.id=id;};
  assert.equal((await h.api.operate(h.target,'硕士')).ok,true);assert.equal(scans,0);
});

test('a visible highlighted ARIA option after blur is not a persistent commitment',async()=>{
  const h=harness('<input role="combobox" aria-controls="choices" aria-autocomplete="list">',{timeoutMs:250});
  h.el.onclick=()=>{const popup=addOptions(h);popup.firstChild.textContent='硕士';popup.lastChild.remove();popup.firstChild.onclick=()=>{popup.firstChild.setAttribute('aria-selected','true');};};
  const outcome=await h.api.operate(h.target,'硕士');assert.equal(outcome.reason,'selection_not_committed');
});
test('an INPUT option changing type during click cannot submit',async()=>{
  const h=harness(button);let submitted=0;const form=h.w.document.querySelector('form');form.id='input-click-form';form.onsubmit=e=>{submitted++;e.preventDefault();};
  h.el.onclick=()=>{const popup=addOptions(h);popup.innerHTML='<input type="button" role="option" value="硕士">';popup.firstChild.onclick=()=>{popup.firstChild.type='submit';popup.firstChild.setAttribute('form',form.id);h.el.textContent='硕士';popup.hidden=true;};};
  const outcome=await h.api.operate(h.target,'硕士');assert.equal(outcome.reason,'selection_not_committed');assert.equal(submitted,0);
});
test('an anchor option gaining href during click has its default navigation canceled',async()=>{
  const h=harness(button);let event;
  h.el.onclick=()=>{const popup=addOptions(h);popup.innerHTML='<a role="option">硕士</a>';popup.firstChild.onclick=e=>{event=e;popup.firstChild.href='https://example.test/side-effect';h.el.textContent='硕士';popup.hidden=true;};};
  assert.equal((await h.api.operate(h.target,'硕士')).ok,true);assert.equal(event.defaultPrevented,true);
});

// #785 Fusion (@alifd/next) single/searchable select, Esc cleanup, virtual list scrolling & diagnostics.
function fusionSelect(t, label, choices, { searchable = false, virtual = false, binding = {} } = {}) {
  const h = harness(`<div class="next-form-item"><div class="next-form-item-label"><label>${label}</label></div>
    <div class="next-form-item-control"><span class="next-select next-select-trigger next-select-single next-medium ${searchable ? 'next-has-search' : 'next-no-search'}" aria-haspopup="true" aria-expanded="false">
      <span class="next-input next-medium next-select-inner">
        <span class="next-select-values next-input-text-field">
          <span class="next-select-placeholder">请选择</span>
          <span class="next-select-trigger-search"><input role="combobox" autocomplete="off"${searchable ? '' : ' readonly'} value=""></span>
        </span>
      </span>
      <span class="next-sr-only" aria-live="polite"></span>
    </span></div></div>`, { timeoutMs: 250 });
  t.after(() => h.w.close());
  const doc = h.w.document;
  const root = doc.querySelector('.next-select');
  const input = root.querySelector('input');
  const valuesBox = root.querySelector('.next-select-values');
  const srOnly = root.querySelector('.next-sr-only');
  const target = { kind: 'element', element: input, elements: [input], root, controlKind: 'custom-select', binding: { label, ...binding } };
  const state = { selected: '', open: false, escapes: 0, searches: [], scrolls: 0 };
  let overlay = null;
  let scrollTop = 0;
  const ROW = 32, VIEW_ROWS = 6, VIEW_H = ROW * VIEW_ROWS;

  const commit = (text) => {
    state.selected = text;
    valuesBox.querySelector('.next-select-placeholder')?.remove();
    valuesBox.querySelector(':scope > em')?.remove();
    const em = doc.createElement('em');
    em.textContent = text;
    valuesBox.prepend(em);
    srOnly.textContent = `当前选中：${text}`;
    // Fusion keeps search input empty after committing.
    input.value = '';
    close();
  };
  const close = () => {
    state.open = false;
    root.setAttribute('aria-expanded', 'false');
    if (overlay) overlay.hidden = true;
  };
  const renderList = () => {
    if (!overlay) return;
    const ul = overlay.querySelector('ul[role="listbox"]');
    const query = searchable ? input.value.trim() : '';
    const filtered = query ? choices.filter(c => c.includes(query)) : choices;
    ul.innerHTML = '';
    const start = virtual ? Math.max(0, Math.min(Math.floor(scrollTop / ROW), Math.max(0, filtered.length - VIEW_ROWS))) : 0;
    const slice = virtual ? filtered.slice(start, start + VIEW_ROWS) : filtered;
    for (let i = 0; i < slice.length; i += 1) {
      const text = slice[i];
      const li = doc.createElement('li');
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', String(text === state.selected));
      li.className = `next-menu-item next-select-menu-item${text === state.selected ? ' next-selected' : ''}`;
      li.dataset.rowIndex = String(start + i);
      li.innerHTML = `<div class="next-menu-item-inner"><span class="next-menu-item-text">${text}</span></div>`;
      li.addEventListener('click', () => commit(text));
      ul.append(li);
    }
    if (virtual) {
      ul.dataset.totalHeight = String(filtered.length * ROW);
    }
  };
  const open = () => {
    if (state.open) return;
    state.open = true;
    root.setAttribute('aria-expanded', 'true');
    if (!overlay) {
      overlay = doc.createElement('div');
      overlay.className = 'next-overlay-wrapper opened';
      overlay.innerHTML = `<div class="next-overlay-inner next-select-popup-wrap">
        <div class="next-select-menu-wrapper" style="overflow-y: auto; max-height: ${VIEW_H}px;">
          <ul role="listbox" aria-multiselectable="false" class="next-menu next-select-menu"></ul>
        </div></div>`;
      doc.body.append(overlay);
      if (virtual) {
        const wrapper = overlay.querySelector('.next-select-menu-wrapper');
        const ul = overlay.querySelector('ul[role="listbox"]');
        Object.defineProperty(wrapper, 'scrollTop', {
          get: () => scrollTop,
          set: (val) => {
            const max = Math.max(0, (Number(ul.dataset.totalHeight) || 0) - VIEW_H);
            scrollTop = Math.max(0, Math.min(Number(val) || 0, max));
            state.scrolls += 1;
            renderList();
          },
          configurable: true
        });
        Object.defineProperty(wrapper, 'clientHeight', { get: () => VIEW_H, configurable: true });
        Object.defineProperty(wrapper, 'scrollHeight', { get: () => Number(ul.dataset.totalHeight) || 0, configurable: true });
        Object.defineProperty(wrapper, 'offsetHeight', { get: () => VIEW_H, configurable: true });
        Object.defineProperty(wrapper, 'offsetTop', { get: () => 0, configurable: true });
        Object.defineProperty(h.w.HTMLElement.prototype, 'offsetHeight', {
          configurable: true,
          get() { return this.matches?.('li[role="option"]') ? ROW : this === wrapper ? VIEW_H : 0; }
        });
        Object.defineProperty(h.w.HTMLElement.prototype, 'offsetTop', {
          configurable: true,
          get() { return this.matches?.('li[role="option"]') ? Number(this.dataset.rowIndex || 0) * ROW : 0; }
        });
      }
    }
    overlay.hidden = false;
    renderList();
  };
  root.querySelector('.next-select-inner').addEventListener('click', open);
  input.addEventListener('input', () => { state.searches.push(input.value); setTimeout(renderList, 10); });
  // Fusion closes on Esc or outside click, NOT on blur.
  doc.addEventListener('keydown', (event) => { if (event.key === 'Escape' && state.open) { state.escapes += 1; close(); } });
  return { ...h, doc, root, input, target, state };
}

test('#785 Fusion readonly single select commits via .next-select-values > em and ignores .next-sr-only', async (t) => {
  const f = fusionSelect(t, '学历', ['大专', '本科', '硕士', '博士']);
  assert.equal(f.w.ResumeProCustomControls.describe(f.target).library, 'fusion');
  assert.equal(f.w.ResumeProCustomControls.hasExistingValue(f.target), false);
  const result = await f.api.operate(f.target, '硕士');
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(f.state.selected, '硕士');
  assert.equal(f.input.value, '', 'Fusion leaves input value empty');
  assert.deepEqual(Array.from(f.w.ResumeProCustomControls.readSelection(f.target).texts), ['硕士']);
  assert.equal(f.api.check(f.target).ok, true);
});

test('#785 Fusion searchable single select commits without selection_not_committed when input clears to empty', async (t) => {
  const f = fusionSelect(t, '毕业院校', ['清华大学', '复旦大学', '北京大学', '浙江大学'], { searchable: true });
  const result = await f.api.operate(f.target, '北京大学');
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(f.state.selected, '北京大学');
  assert.equal(f.input.value, '');
  assert.deepEqual(Array.from(f.w.ResumeProCustomControls.readSelection(f.target).texts), ['北京大学']);
  assert.equal(f.api.check(f.target).ok, true);
});

test('#785 Fusion popup closes on Escape on failure so a later select does not hit ambiguous_popup', async (t) => {
  const f = fusionSelect(t, '专业', ['计算机科学', '软件工程']);
  const fail = await f.api.operate(f.target, '天文学');
  assert.equal(fail.reason, 'no_option_match');
  assert.equal(f.state.open, false, 'popup closed via Escape after failure');
  assert.ok(f.state.escapes >= 1);
  // Opening and picking again succeeds cleanly with no stale popup conflict.
  const ok = await f.api.operate(f.target, '软件工程');
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.equal(f.state.selected, '软件工程');
});

test('#785 Fusion virtual-list select scrolls .next-select-menu-wrapper and supports countryOption (#738)', async (t) => {
  const countries = Array.from({ length: 30 }, (_, i) => i === 24 ? '中国大陆' : i === 25 ? '中国香港' : `示例国家${String(i + 1).padStart(2, '0')}`);
  const f = fusionSelect(t, '国家/地区', countries, { virtual: true, binding: { mainlandChina: true } });
  const result = await f.api.operate(f.target, '中国');
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(f.state.selected, '中国大陆');
  assert.ok(f.state.scrolls > 0, 'scrolled .next-select-menu-wrapper');
  assert.equal(f.api.check(f.target).ok, true);
});

test('#785 fill-probe and feedback-core recognize fusion library and picker tokens', (t) => {
  const probe = require('../extension/fill-probe.js');
  const core = require('../extension/feedback-core.js');
  const dom = new JSDOM(`<form>
    <span class="next-select next-select-single"><input id="s" role="combobox" readonly></span>
    <div class="next-range-picker"><input id="d" placeholder="开始日期"></div>
    <div class="next-range-picker2"><input id="d2" placeholder="开始日期"></div>
  </form>`);
  t.after(() => dom.window.close());
  const doc = dom.window.document;
  assert.equal(probe.describeControl({ kind: 'element', element: doc.getElementById('s') }).library, 'fusion');
  assert.equal(probe.describeControl({ kind: 'element', element: doc.getElementById('d'), pickerType: 'fusion' }).picker, 'fusion');
  assert.equal(probe.describeControl({ kind: 'element', element: doc.getElementById('d2'), pickerType: 'fusion' }).library, 'fusion');
  const report = core.fillReport({
    fieldCount: 2,
    probe: { host: 'example.test', frames: { total: 0, crossOrigin: 0, frameInputs: 0 },
      custom: { total: 1, byLibrary: { fusion: 1 } }, editButtons: 0, locked: 0, shadowHosts: 0, elements: 10 },
    unfilledControls: [{ label: '起止时间', reasonCode: 'range_incomplete',
      control: { tag: 'input', type: 'text', picker: 'fusion', library: 'fusion' } }]
  });
  assert.match(report, /^custom_libraries: fusion=1$/m);
  assert.match(report, /^- 起止时间: input\[text\] picker=fusion lib=fusion reason=range_incomplete$/m);
  assert.equal(core.diagnostics(report), report);
});

test('#785 Fusion .next-sr-only without CSS/aria-hidden is ignored, and hidden outer containers still read :scope > em', (t) => {
  const dom = new JSDOM(`<form>
    <span class="next-select next-select-single" id="empty-select">
      <span class="next-input next-select-inner">
        <span class="next-select-values">
          <span class="next-select-placeholder">请选择</span>
          <span class="next-sr-only">屏幕阅读器提示</span>
          <span class="next-select-trigger-search"><input role="combobox" readonly value=""></span>
        </span>
      </span>
      <span class="next-sr-only">未选择任何项</span>
    </span>
    <div style="display: none" id="collapsed-section">
      <span class="next-select next-select-single" id="hidden-selected">
        <span class="next-input next-select-inner">
          <span class="next-select-values">
            <em>博士</em>
            <span class="next-select-trigger-search"><input role="combobox" readonly value=""></span>
          </span>
        </span>
        <span class="next-sr-only">当前选中：博士</span>
      </span>
    </div>
  </form>`, { runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const w = dom.window;
  for (const file of ['ai-helpers.js', 'boss-campus.js', 'custom-controls.js']) {
    w.eval(fs.readFileSync(`extension/${file}`, 'utf8'));
  }
  const emptyRoot = w.document.getElementById('empty-select');
  const emptyTarget = { kind: 'element', element: emptyRoot.querySelector('input'), root: emptyRoot, controlKind: 'custom-select' };
  assert.equal(w.ResumeProCustomControls.hasExistingValue(emptyTarget), false);
  assert.deepEqual(Array.from(w.ResumeProCustomControls.readSelection(emptyTarget).texts), []);

  const hiddenRoot = w.document.getElementById('hidden-selected');
  const hiddenTarget = { kind: 'element', element: hiddenRoot.querySelector('input'), root: hiddenRoot, controlKind: 'custom-select' };
  assert.equal(w.ResumeProCustomControls.hasExistingValue(hiddenTarget), true);
  assert.deepEqual(Array.from(w.ResumeProCustomControls.readSelection(hiddenTarget).texts), ['博士']);
});

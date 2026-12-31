// #301 AntD 下拉。替身按 2026-10-29 在 Chromium 里跑真 antd 3.26.20、ant-design-vue 1.7.8、antd 4.24.16 / 5.21.6 看到的结构写。
// 大易 hotjob、B 站、兴业是 3.x 结构：div.ant-select-selection 带 role=combobox，已选文字在 selection-selected-value 里；
// 没有选项（还在加载）时弹层带 --empty，里面是一个禁用的 li[role=option]；多选的选择框带 selection--multiple。
// 边输边搜的下拉（filterOption=false、notFoundContent=null）不输入就没有弹层，3.x 的输入框点开后才显示。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const scanner = require('../extension/field-scan.js');
const antd6 = require('./helpers/antd6-select.js');

const visible = el => !el.closest('[hidden]');
function load(label, control) {
  const dom = new JSDOM(`<form><div class="ant-form-item"><div class="ant-form-item-label"><label title="${label}">${label}</label></div>
    <div class="ant-form-item-control">${control}</div></div></form>`, { runScripts: 'outside-only' });
  const w = dom.window;
  for (const file of ['ai-helpers.js', 'boss-campus.js', 'custom-controls.js', 'control-adapters.js']) w.eval(fs.readFileSync(`extension/${file}`, 'utf8'));
  const api = w.ResumeProControls.create({ timeoutMs: 200, settleMs: 35, isVisible: visible });
  const found = scanner.scanPage(w.document, { isVisible: visible }).controls.find(item => item.label === label);
  assert.ok(found, `scanned ${label}`);
  const target = { kind: 'element', element: found.element, elements: found.elements, root: found.root, controlKind: found.controlKind, hints: {} };
  return { w, doc: w.document, api, target, found };
}

// AntD 3（rc-select 9）/ ant-design-vue 1.x：点组件根展开，弹层挂在 body 下；选中后占位隐藏，出现 selection-selected-value。
// loadAfter：点开后过一会儿才有选项。没有选项时弹层里是一个禁用条目（加载圈、「暂无数据」或一段文字），
// 弹层带 --empty；emptyClass=false 时不带。remote：输入前没有弹层，输入后按搜索词给选项。
// stale：输入前发出的请求晚到，先显示这份旧列表，再显示搜索结果。combobox：mode=combobox（AutoComplete 也是），输入框一直显示。
// searchField：单选下拉自带一个藏着的行内搜索框（小米 antd 3，showSearch 时一样），选项点开就有。
function antd3(choices, { label = '学历', loadAfter = 0, multiple = false, selected = '', remote = false, emptyClass = true, notFound = 'spin', stale = null, combobox = false, initialOptions, searchField = false } = {}) {
  const mode = multiple ? 'multiple' : 'single';
  const field = '<div class="ant-select-search__field__wrap"><input autocomplete="off" class="ant-select-search__field" value=""></div>';
  const search = multiple ? `<ul><li class="ant-select-search ant-select-search--inline">${field}</li></ul>`
    : remote || combobox || searchField ? `<div class="ant-select-search ant-select-search--inline"${combobox ? '' : searchField ? ' style="display: none;"' : ' hidden'}>${field}</div>` : '';
  const shown = selected ? `<div class="ant-select-selection-selected-value" title="${selected}">${selected}</div>` : '';
  const h = load(label, `<div class="ant-select${combobox ? ' ant-select-combobox' : ''} ant-select-enabled"><div class="ant-select-selection ant-select-selection--${mode}" role="combobox"
    aria-autocomplete="list" aria-haspopup="true" aria-controls="menu-1" aria-expanded="false" tabindex="0"><div class="ant-select-selection__rendered">
    <div class="ant-select-selection__placeholder"${selected ? ' hidden' : ''}>请选择</div>${shown}${search}</div></div></div>`);
  const { doc } = h;
  const root = doc.querySelector('.ant-select'), combo = root.querySelector('[role="combobox"]'), input = root.querySelector('input');
  const picked = [], searches = [];
  let dropdown = null, open = false, items = initialOptions ?? (loadAfter || remote || combobox ? [] : choices);
  const close = () => {
    open = false; if (dropdown) dropdown.hidden = true; combo.setAttribute('aria-expanded', 'false');
    if (remote) { input.value = ''; input.closest('.ant-select-search').hidden = true; }
  };
  const choose = text => {
    picked.push(text);
    // 多选（#429）：已选的放成一个个 choice 标签，弹层开着。
    if (multiple) {
      root.querySelector('.ant-select-selection__placeholder').hidden = true;
      const tag = doc.createElement('li'); tag.className = 'ant-select-selection__choice'; tag.title = text;
      tag.innerHTML = `<div class="ant-select-selection__choice__content">${text}</div><span class="ant-select-selection__choice__remove"><i></i></span>`;
      root.querySelector('.ant-select-search').before(tag);
      dropdown.querySelectorAll('li').forEach(li => { if (li.textContent === text) li.classList.add('ant-select-dropdown-menu-item-selected'); });
      return;
    }
    root.querySelector('.ant-select-selection__placeholder').hidden = true;
    let value = root.querySelector('.ant-select-selection-selected-value');
    if (!value) { value = doc.createElement('div'); value.className = 'ant-select-selection-selected-value'; root.querySelector('.ant-select-selection__rendered').append(value); }
    value.title = text; value.textContent = text;
    close();
  };
  const NOT_FOUND = {
    spin: '<div class="ant-spin ant-spin-sm ant-spin-spinning"><span class="ant-spin-dot ant-spin-dot-spin"><i class="ant-spin-dot-item"></i></span></div>',
    empty: '<div class="ant-empty ant-empty-small"><p class="ant-empty-description">暂无数据</p></div>',
    text: '暂无数据'
  };
  const render = () => {
    // notFoundContent=null：没有选项时不渲染弹层。
    if ((remote || combobox) && !items.length) { if (dropdown) dropdown.hidden = true; return; }
    if (!dropdown) {
      dropdown = doc.createElement('div');
      dropdown.innerHTML = '<div id="menu-1"><ul role="listbox" class="ant-select-dropdown-menu"></ul></div>';
      doc.body.append(dropdown);
    }
    dropdown.hidden = false;
    dropdown.className = `ant-select-dropdown ant-select-dropdown--${mode}${items.length || !emptyClass ? '' : ' ant-select-dropdown--empty'}`;
    const list = dropdown.querySelector('ul');
    list.innerHTML = '';
    for (const text of items.length ? items : [null]) {
      const li = doc.createElement('li');
      li.setAttribute('role', 'option'); li.setAttribute('unselectable', 'on'); li.setAttribute('aria-disabled', String(!text));
      li.className = text ? 'ant-select-dropdown-menu-item' : 'ant-select-dropdown-menu-item ant-select-dropdown-menu-item-disabled';
      if (text) { li.textContent = text; li.addEventListener('click', () => choose(text)); } else li.innerHTML = NOT_FOUND[notFound];
      list.append(li);
    }
  };
  root.addEventListener('click', () => {
    if (open) return;
    open = true; combo.setAttribute('aria-expanded', 'true');
    if (remote) input.closest('.ant-select-search').hidden = false;
    render();
    if (loadAfter && !items.length) setTimeout(() => { items = choices; if (open) render(); }, loadAfter);
  });
  input?.addEventListener('input', () => {
    if (!remote && !combobox && !searchField) return;
    const query = input.value;
    searches.push(query);
    if (stale) setTimeout(() => { items = stale; if (open) render(); }, 10);
    // 带搜索框的普通下拉（searchField）：按输入的字筛选已有的选项，清空就是全部（antd 默认的 filterOption）。
    setTimeout(() => { items = query ? choices.filter(text => text.includes(query)) : searchField ? choices : []; if (open) render(); }, stale ? 80 : 30);
  });
  return { ...h, root, input, picked, searches };
}

// AntD 4/5（rc-select 14）：input[type=search][role=combobox] 在组件根里，真选项是 .ant-select-item-option（虚拟列表只渲染第一屏）。
// remote：边输边搜，输入前没有弹层。autoComplete：AutoComplete 组件，输入框里的字就是字段的值。
function antd4(choices, { label = '专业', remote = false, autoComplete = false, matchesQuery = (text, query) => text.includes(query), optionValues } = {}) {
  const typing = remote || autoComplete;
  const h = load(label, `<div class="ant-select${autoComplete ? ' ant-select-auto-complete' : ''} ant-select-single${typing ? ' ant-select-show-search' : ''}">
    <div class="ant-select-selector"><span class="ant-select-selection-search"><input type="search" autocomplete="off" class="ant-select-selection-search-input"
      role="combobox" aria-haspopup="listbox" aria-owns="rc_select_0_list" aria-autocomplete="list" aria-controls="rc_select_0_list" aria-expanded="false"${typing ? '' : ' readonly'}></span>
    <span class="ant-select-selection-placeholder">请选择</span></div></div>`);
  const { doc } = h;
  const root = doc.querySelector('.ant-select'), input = root.querySelector('input');
  const picked = [], searches = [];
  let dropdown = null, items = typing ? [] : choices;
  // AutoComplete 选中的建议写进输入框，没有 selection-item（2026-10-31 在真 antd 4.24.16 / 5.21.6 上看到）。
  const choose = text => {
    picked.push(text);
    root.querySelector('.ant-select-selection-placeholder')?.remove();
    if (autoComplete) input.value = text;
    else {
      const item = doc.createElement('span'); item.className = 'ant-select-selection-item'; item.title = text; item.textContent = text;
      root.querySelector('.ant-select-selector').append(item);
      input.value = '';
    }
    dropdown.hidden = true; input.setAttribute('aria-expanded', 'false');
  };
  const render = () => {
    if (!items.length) { if (dropdown) dropdown.hidden = true; return; }
    if (!dropdown) {
      dropdown = doc.createElement('div'); dropdown.className = 'ant-select-dropdown';
      dropdown.innerHTML = '<div><div role="listbox" id="rc_select_0_list"></div><div class="rc-virtual-list"><div class="rc-virtual-list-holder"><div><div class="rc-virtual-list-holder-inner"></div></div></div></div></div>';
      doc.body.append(dropdown);
    }
    dropdown.hidden = false; input.setAttribute('aria-expanded', 'true');
    // 0×0 的辅助列表只放当前项前后两条，文字是选项的值。
    dropdown.querySelector('[role="listbox"]').innerHTML = items.slice(0, 2).map((text, index) => `<div role="option" aria-label="${text}" id="rc_select_0_list_${index}">v${index}</div>`).join('');
    const inner = dropdown.querySelector('.rc-virtual-list-holder-inner');
    inner.innerHTML = '';
    inner.parentElement.classList.toggle('rc-virtual-list-scrollbar', remote && items.length > 10);
    for (const text of items.slice(0, 10)) {
      const item = doc.createElement('div'); item.className = 'ant-select-item ant-select-item-option'; item.title = text;
      if (optionValues?.[text]) item.dataset.value = optionValues[text];
      item.innerHTML = `<div class="ant-select-item-option-content">${text}</div>`;
      item.addEventListener('click', () => choose(text));
      inner.append(item);
    }
  };
  root.querySelector('.ant-select-selector').addEventListener('click', () => { input.setAttribute('aria-expanded', 'true'); render(); });
  input.addEventListener('input', () => {
    searches.push(input.value);
    if (!typing) return;
    const query = input.value;
    setTimeout(() => { items = query ? choices.filter(text => matchesQuery(text, query)) : []; render(); }, 30);
  });
  return { ...h, root, input, picked, searches };
}

test('AntD 3 single selection is verified from its selected-value text', async () => {
  const h = antd3(['本科', '硕士', '博士']);
  assert.equal(h.target.element.getAttribute('role'), 'combobox');
  const result = await h.api.operate(h.target, '硕士');
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(h.picked, ['硕士']);
  assert.equal(h.api.check(h.target).ok, true);
  h.root.querySelector('.ant-select-selection-selected-value').remove();
  assert.equal(h.api.check(h.target).reason, 'value_reverted');
});

// #301 #418 南航（ant-design-vue 1.7.8）的证件类型：资料写「居民身份证」，选项里有「身份证」「香港居民身份证」「澳门居民身份证」。
test('an ID type from the profile selects the site option that is another name for it', async () => {
  const ids = ['身份证', '护照', '回乡证', '港澳通行证', '香港居民身份证', '澳门居民身份证', '台胞证'];
  for (const [value, wanted] of [['居民身份证', '身份证'], ['港澳居民来往内地通行证', '回乡证'], ['台湾居民来往大陆通行证', '台胞证']]) {
    const h = antd3(ids, { label: '证件类型' });
    const result = await h.api.operate(h.target, value);
    assert.equal(result.ok, true, `${value}: ${result.reason}`);
    assert.deepEqual(h.picked, [wanted]);
  }
});

// #429 英文表单的性别下拉只写 M、F，点开过一会儿才有选项：worker 拿不到选项，给的是「男」，按点开的列表换成 M。
// 只在问性别的字段上换：尺码下拉里的 M 不算。
test('a gender select whose M and F options appear only when opened takes 男 as M', async () => {
  const h = antd3(['M', 'F'], { label: 'Gender', loadAfter: 20 });
  h.target.binding = h.found;
  const result = await h.api.operate(h.target, '男');
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(h.picked, ['M']);
  const size = antd3(['S', 'M', 'L'], { label: '尺码', loadAfter: 20 });
  size.target.binding = size.found;
  assert.equal((await size.api.operate(size.target, '男')).reason, 'no_option_match');
  assert.deepEqual(size.picked, []);
});

for (const [title, query, choices, mainlandChina, expected, reason, optionValues] of [
  ['without ID', '中国', ['中国大陆', '美国', '日本'], false, [], 'no_option_match'],
  ['English without ID', 'China', ['Mainland China'], false, [], 'no_option_match'],
  ['with ID', '中国', ['中国大陆'], true, ['中国大陆']],
  ['standalone China', '中国', ['中国大陆', '中国'], false, ['中国']],
  ['ambiguous with ID', '中国', ['中国大陆', '中国内地'], true, [], 'ambiguous_option'],
  ['virtual results without ID', '中国', ['中国大陆', ...Array.from({ length: 10 }, (_, i) => '其他' + i)],
    false, [], 'no_option_match', { 中国大陆: '中国' }],
  ['standalone label before internal value', '中国', ['中国大陆', '中国'], false, ['中国'], undefined, { 中国大陆: '中国', 中国: 'CN' }]
]) {
  test(`remote country: ${title}`, async (t) => {
    const h = antd4(choices, { label: '国籍', remote: true, matchesQuery: () => true, optionValues });
    t.after(() => h.w.close());
    const result = await h.api.operate({ ...h.target, binding: { ...h.found, mainlandChina } }, query);
    assert.equal(h.searches[0], query);
    assert.deepEqual(h.picked, expected);
    assert.equal(result.ok, !reason, result.reason);
    if (reason) assert.equal(result.reason, reason);
  });
}

test('mainland choice: a remote nationality select can search across languages', async (t) => {
  const h = antd4(['Mainland China', 'Hong Kong'], { label: '国籍', remote: true });
  t.after(() => h.w.close());
  const result = await h.api.operate({ ...h.target, binding: { ...h.found, mainlandChina: true } }, '中国');
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(h.picked, ['Mainland China']);
});

test('#481 an education select preserves an unfinished degree status', async (t) => {
  const value = '本科（未毕业）';
  for (const choices of [['本科'], ['本科', value]]) {
    const h = antd3(choices, { label: '学历' });
    t.after(() => h.w.close());
    const result = await h.api.operate({ ...h.target, binding: h.found }, value);
    assert.equal(result.ok, choices.includes(value), result.reason);
    assert.deepEqual(h.picked, choices.includes(value) ? [value] : []);
  }
});

test('#481 a searchable education-level select falls back to the level if the original query has no result', async (t) => {
  const h = antd4(['硕士研究生', '博士研究生'], { label: '学历', remote: true });
  t.after(() => h.w.close());
  const result = await h.api.operate({ ...h.target, binding: h.found }, '博士研究生（直博）');
  assert.equal(result.ok, true, result.reason);
  // #301 学历先搜原文，没有再搜层次词「博士」（旧的是「博士研究生」，带附注的和纯层次的写法都含「博士」）。
  assert.deepEqual(h.searches, ['博士研究生（直博）', '博士']);
  assert.deepEqual(h.picked, ['博士研究生']);
});

test('#481 a prefix-filtered education select prefers the full original option', async (t) => {
  const value = '全日制硕士研究生';
  const h = antd4(['硕士研究生', value], { label: '学历', remote: true, matchesQuery: (text, query) => text.startsWith(query) });
  t.after(() => h.w.close());
  const result = await h.api.operate({ ...h.target, binding: h.found }, value);
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(h.searches, [value]);
  assert.deepEqual(h.picked, [value]);
});

test('#481 a searchable education multi-select also tries the original query before the level', async (t) => {
  const value = '博士研究生（直博）';
  const h = antd3(['博士研究生'], { label: '学历', multiple: true, remote: true, initialOptions: ['本科'] });
  t.after(() => h.w.close());
  const result = await h.api.operate({ ...h.target, binding: h.found }, value);
  assert.equal(result.ok, true, result.reason);
  // #301 同上：先搜原文，再搜层次词「博士」。
  assert.deepEqual(h.searches.filter(Boolean), [value, '博士']);
  assert.deepEqual(h.picked, ['博士研究生']);
});

// 英文性别题的题目只写在控件的 aria-label 上（字段名看不出是性别）：按扫描时的完整上下文认出是性别题，「男」选上 M。
// 选项写成 Male、Female 的，「男」选上 Male。
test('a gender select named only by its aria-label takes 男 as M, and Male, Female options take 男 as Male', async () => {
  const h = antd3(['M', 'F'], { label: 'Choose one', loadAfter: 20 });
  h.found.element.setAttribute('aria-label', 'Sex');
  h.target.binding = h.found;
  const result = await h.api.operate(h.target, '男');
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(h.picked, ['M']);
  const words = antd3(['Male', 'Female'], { label: 'Gender', loadAfter: 20 });
  words.target.binding = words.found;
  assert.equal((await words.api.operate(words.target, '男')).ok, true);
  assert.deepEqual(words.picked, ['Male']);
});

test('AntD 3 existing selection is read as the displayed choice', () => {
  const h = antd3(['CET4', 'CET6'], { label: '外语等级', selected: 'CET4' });
  assert.deepEqual(Array.from(h.w.ResumeProCustomControls.readSelection(h.target).texts), ['CET4']);
  assert.equal(h.w.ResumeProCustomControls.hasExistingValue(h.target), true);
});

test('AntD 3 options loaded after opening are waited for instead of matching the empty placeholder', async () => {
  const h = antd3(['汉族', '回族', '满族'], { label: '民族', loadAfter: 60 });
  const result = await h.api.operate(h.target, '回族');
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(h.picked, ['回族']);
});

test('an AntD 3 popup holding only a disabled no-data entry is waited on without the --empty class', async () => {
  for (const notFound of ['empty', 'text']) {
    const h = antd3(['汉族', '回族', '满族'], { label: '民族', loadAfter: 60, emptyClass: false, notFound });
    const result = await h.api.operate(h.target, '回族');
    assert.equal(result.ok, true, `${notFound}: ${result.reason}`);
    assert.deepEqual(h.picked, ['回族']);
  }
});

// #429 ant-design-vue 1.x 的 maxTagCount 把多出来的折成一个「+ 2 ...」choice（没有删除按钮）：读不全，不猜。
test('AntD 3 multiple select with a folded + N choice is not taken as fully read', async () => {
  const h = antd3(['英语', '日语', '韩语'], { label: '技能', multiple: true });
  h.root.querySelector('.ant-select-search').insertAdjacentHTML('beforebegin', '<li class="ant-select-selection__choice" title="英语"><div class="ant-select-selection__choice__content">英语</div><span class="ant-select-selection__choice__remove"><i></i></span></li>'
    + '<li class="ant-select-selection__choice ant-select-selection__choice__disabled" title="+ 2 ..."><div class="ant-select-selection__choice__content">+ 2 ...</div></li>');
  assert.equal(h.w.ResumeProCustomControls.readSelection(h.target), null);
  const result = await h.api.operate(h.target, '英语、日语');
  assert.equal(result.reason, 'unsupported_control');
  assert.deepEqual(h.picked, []);
});

// #429 多选不再一律拒绝：一项一项点，标签正好是这几项才算选上（更多用例见 multi-select.test.js）。
test('AntD 3 multiple select picks each value as a tag', async () => {
  const h = antd3(['英语', '日语', '韩语'], { label: '技能', multiple: true });
  const result = await h.api.operate(h.target, '日语、英语');
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(h.picked, ['日语', '英语']);
});

test('AntD 3 search select without a popup before typing is searched in its own input', async () => {
  const h = antd3(['北京大学', '北京师范大学', '清华大学'], { label: '毕业院校', remote: true });
  const result = await h.api.operate(h.target, '北京大学');
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(h.picked, ['北京大学']);
  assert.deepEqual(h.searches, ['北京大学']);
  assert.equal(h.input.value, '');
});

test('a failed AntD 3 search without results puts the typed query back', async () => {
  const h = antd3(['北京大学', '北京师范大学', '清华大学'], { label: '毕业院校', remote: true });
  const result = await h.api.operate(h.target, '某某大学');
  assert.equal(result.reason, 'options_not_rendered');
  assert.deepEqual(h.picked, []);
  assert.deepEqual(h.searches, ['某某大学', '']);
  assert.equal(h.input.value, '');
});

test('an AntD 3 search waits past a stale list that arrives after typing', async () => {
  const h = antd3(['北京大学', '北京师范大学', '清华大学'], { label: '毕业院校', remote: true, stale: ['北京大学医学部'] });
  const result = await h.api.operate(h.target, '北京大学');
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(h.picked, ['北京大学']);
});

test('an AntD 3 search whose results hold only a longer name still picks it after the wait', async () => {
  const h = antd3(['北京大学（本部）', '清华大学'], { label: '毕业院校', remote: true });
  const result = await h.api.operate(h.target, '北京大学');
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(h.picked, ['北京大学（本部）']);
});

// #301 小米的学校名称：antd 3 combobox 模式（框里的字就是值，下面只是建议），按联想框填：打字，有同名建议就点它。
test('AntD 3 combobox mode is typed like an autocomplete and picks the same-name suggestion', async () => {
  const h = antd3(['北京大学', '北京大学医学部', '清华大学'], { label: '毕业院校', combobox: true });
  assert.equal(h.w.ResumeProCustomControls.acceptsFreeText({ kind: 'custom-select', el: h.input, entry: h.target }), true);
  const result = await h.api.operate(h.target, '北京大学');
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(h.searches, ['北京大学']);
  assert.deepEqual(h.picked, ['北京大学'], 'the exact name, not the longer one');
});

test('#481 an English level select can choose the only matching grade on its list', async (t) => {
  const h = antd3(['四级', '其他'], { label: '英语等级' });
  const other = antd3(['四级', '其他'], { label: '计算机等级' });
  t.after(() => { h.w.close(); other.w.close(); });
  const result = await h.api.operate({ ...h.target, binding: h.found }, 'CET4');
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(h.picked, ['四级']);
  assert.equal((await other.api.operate({ ...other.target, binding: other.found }, 'CET4')).reason, 'no_option_match');
  assert.deepEqual(other.picked, []);
});

test('#481 an English level select searches again when only the other spelling renders options', async (t) => {
  const h = antd4(['大学英语六级', '其他'], { label: '英语等级', remote: true });
  t.after(() => h.w.close());
  const result = await h.api.operate({ ...h.target, binding: h.found }, 'CET6（587 分）');
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(h.searches, ['CET6', '六级']);
  assert.deepEqual(h.picked, ['大学英语六级']);
});

test('AntD 4/5 search select without a popup before typing is searched in its own input', async () => {
  const h = antd4(['北京大学', '北京师范大学', '清华大学'], { label: '毕业院校', remote: true });
  const result = await h.api.operate(h.target, '北京大学');
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(h.picked, ['北京大学']);
  assert.equal(h.input.value, '');
});

// #429 边输边搜的政治面貌，选项是国标全称：打「共青团员」搜不到「中国共产主义青年团团员」，打共有的「团员」。
test('AntD 4/5 search select types the part every way of writing shares when the value is written another way', async () => {
  const h = antd4(['中国共产党党员', '中国共产党预备党员', '中国共产主义青年团团员', '群众'], { label: '政治面貌', remote: true });
  const result = await h.api.operate(h.target, '共青团员');
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(h.searches, ['团员']);
  assert.deepEqual(h.picked, ['中国共产主义青年团团员']);
  assert.equal(h.input.value, '');
});

test('AntD 4/5 select picks from its rendered options as before', async () => {
  const majors = Array.from({ length: 120 }, (_, index) => `专业${String(index + 1).padStart(3, '0')}`);
  const h = antd4(majors);
  const result = await h.api.operate(h.target, '专业003');
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(h.picked, ['专业003']);
  assert.deepEqual(h.searches, []);
});

// AutoComplete 是联想输入框：框里的字就是值，也能填建议里没有的字。点开没有建议时和别的联想框一样打字，再选同名的建议。
test('AntD AutoComplete without suggestions on opening is typed into like other suggestion boxes', async () => {
  const h = antd4(['北京大学', '清华大学'], { label: '毕业院校', autoComplete: true });
  assert.equal(h.target.controlKind, 'custom-select');
  const result = await h.api.operate(h.target, '北京大学');
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(h.picked, ['北京大学']);
  assert.deepEqual(h.searches, ['北京大学']);
  assert.equal(h.input.value, '北京大学');
  assert.deepEqual(Array.from(h.w.ResumeProCustomControls.readSelection(h.target).texts), ['北京大学']);
});

// #429 antd 6（@rc-component/select 1.x）：没有 .ant-select-selector，单选的已选文字直接写在 .ant-select-content 里。
// 替身见 helpers/antd6-select.js（按真 antd 6.6.8 的结构写）。
function antd6Select(choices, { label = '学历', ...options } = {}) {
  const h = load(label, antd6.selectHtml('ant', options));
  const root = h.doc.querySelector('.ant-select');
  return { ...h, root, input: root.querySelector('input'), state: antd6.wire(h.doc, root, choices, options) };
}

test('AntD 6 single selection is verified from the text in its content', async () => {
  const h = antd6Select(['大专', '本科', '硕士', '博士']);
  const result = await h.api.operate(h.target, '硕士');
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(h.state.picked, ['硕士']);
  assert.equal(h.state.open, false);
  assert.equal(h.api.check(h.target).ok, true);
  const content = h.root.querySelector('.ant-select-content');
  Array.from(content.childNodes).filter(node => node.nodeType === 3).forEach(node => node.remove());
  assert.equal(h.api.check(h.target).reason, 'value_reverted');
});

test('AntD 6 shows the choice as plain text: read back, while the placeholder and a typed query are not the choice', () => {
  const shown = antd6Select(['本科', '硕士'], { selected: '本科', search: true });
  assert.deepEqual(Array.from(shown.w.ResumeProCustomControls.readSelection(shown.target).texts), ['本科']);
  assert.equal(shown.w.ResumeProCustomControls.hasExistingValue(shown.target), true);
  // 搜索时打的字只在输入框里，已选的还是本科。
  shown.input.value = '硕';
  assert.deepEqual(Array.from(shown.w.ResumeProCustomControls.readSelection(shown.target).texts), ['本科']);
  // 选项带 className 时套一层 .ant-select-content-value。
  const styled = antd6Select(['学士', '硕士'], { label: '学位', selected: '学士', styled: true });
  assert.deepEqual(Array.from(styled.w.ResumeProCustomControls.readSelection(styled.target).texts), ['学士']);
  const empty = antd6Select(['本科', '硕士']);
  assert.deepEqual(Array.from(empty.w.ResumeProCustomControls.readSelection(empty.target).texts), []);
  assert.equal(empty.w.ResumeProCustomControls.hasExistingValue(empty.target), false);
});

test('AntD 6 search select without a popup before typing is searched in its own input', async () => {
  const h = antd6Select(['北京大学', '北京师范大学', '清华大学'], { label: '毕业院校', search: true, remote: true });
  const result = await h.api.operate(h.target, '北京大学');
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(h.state.picked, ['北京大学']);
  assert.deepEqual(h.state.searches, ['北京大学']);
  assert.equal(h.input.value, '');
});

test('AntD 6 Cascader is picked column by column and its path is read back', async () => {
  const region = { 广东省: { 深圳市: ['南山区', '福田区'], 广州市: ['天河区'] }, 江苏省: { 苏州市: ['昆山市'] } };
  const h = antd6Select(region, { label: '现居住地', cascader: true });
  assert.equal(h.target.controlKind, 'cascader');
  const result = await h.api.operate(h.target, '广东省/深圳市/南山区');
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(h.state.picked, ['广东省/深圳市/南山区']);
  assert.deepEqual(JSON.parse(JSON.stringify(h.w.ResumeProCustomControls.readSelection(h.target))), { texts: ['广东省', '深圳市', '南山区'], cascade: true });
});

test('#475 hidden parked selected labels do not invalidate the visible AntD selection', async (t) => {
  const h = antd3(['本科', '硕士'], { selected: '本科' });
  t.after(() => h.w.close());
  const parked = h.doc.createElement('div');
  parked.hidden = true;
  parked.innerHTML = '<span class="ant-select-selection-selected-value">旧值</span>';
  h.root.append(parked);
  const result = await h.api.operate(h.target, '硕士');
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(Array.from(h.w.ResumeProCustomControls.readSelection(h.target).texts), ['硕士']);
  assert.deepEqual(h.picked, ['硕士']);
});

test('#477 Element remote select without an initial popup is searched before reading options', async (t) => {
  // The public Ningbo Bank bundle uses filterable + remote el-select with remote-method.
  const h = load('学校', '<div class="el-select"><div class="el-input"><input class="el-input__inner" placeholder="请选择" readonly></div></div>');
  t.after(() => h.w.close());
  const input = h.doc.querySelector('input');
  const searches = [];
  h.doc.querySelector('.el-input').addEventListener('click', () => { input.readOnly = false; });
  input.addEventListener('input', () => {
    searches.push(input.value);
    if (input.value !== '虚构大学') return;
    const popup = h.doc.createElement('div');
    popup.className = 'el-select-dropdown';
    popup.innerHTML = '<ul role="listbox"><li class="el-select-dropdown__item">虚构大学</li></ul>';
    popup.querySelector('li').addEventListener('click', () => {
      input.value = '虚构大学'; input.readOnly = true; popup.hidden = true;
    });
    h.doc.body.append(popup);
  });
  const result = await h.api.operate(h.target, '虚构大学');
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(searches, ['虚构大学']);
  assert.equal(input.value, '虚构大学');
});

test('#475 selected values outside the viewport are not treated as parked hidden labels', (t) => {
  const h = antd3(['本科', '硕士'], { selected: '本科' });
  t.after(() => h.w.close());
  h.root.style.cssText = 'position:fixed;left:-10000px;opacity:0';
  assert.deepEqual(Array.from(h.w.ResumeProCustomControls.readSelection(h.target).texts), ['本科']);
});

test('#495 Element UI 2 filterable select whose dropdown opens empty on click is searched via its unlocked input', async (t) => {
  const h = load('专业名称', '<div class="el-select"><div class="el-input"><input class="el-input__inner" placeholder="请选择" readonly></div></div>'
    + '<div class="el-select-dropdown" hidden><ul class="el-select-dropdown__list"></ul></div>');
  t.after(() => h.w.close());
  const input = h.doc.querySelector('input');
  const popup = h.doc.querySelector('.el-select-dropdown');
  const list = popup.querySelector('ul');
  const searches = [];
  h.doc.querySelector('.el-input').addEventListener('click', () => {
    input.readOnly = false;
    popup.hidden = false;
  });
  input.addEventListener('input', () => {
    searches.push(input.value);
    list.innerHTML = input.value === '计算机科学与技术'
      ? '<li class="el-select-dropdown__item"><span>计算机科学与技术</span></li>' : '';
    list.querySelector('li')?.addEventListener('click', (e) => {
      e.currentTarget.classList.add('selected');
      input.value = '计算机科学与技术';
      input.readOnly = true;
      popup.hidden = true;
    });
  });
  const result = await h.api.operate(h.target, '计算机科学与技术');
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(searches, ['计算机科学与技术']);
  assert.equal(input.value, '计算机科学与技术');
});

test('#495 Element UI 2 automatic-dropdown select that opens on focus is not toggled closed by a duplicate trigger click', async (t) => {
  const h = load('学历', '<div class="el-select"><div class="el-input"><input class="el-input__inner" placeholder="请选择" readonly></div></div>'
    + '<div class="el-select-dropdown" hidden><ul class="el-select-dropdown__list">'
    + '<li class="el-select-dropdown__item"><span>本科</span></li><li class="el-select-dropdown__item"><span>硕士研究生</span></li></ul></div>');
  t.after(() => h.w.close());
  const input = h.doc.querySelector('input');
  const popup = h.doc.querySelector('.el-select-dropdown');
  let open = false;
  const sync = () => { popup.hidden = !open; };
  input.addEventListener('focus', () => { open = true; sync(); });
  h.doc.querySelector('.el-input').addEventListener('click', () => { open = !open; sync(); });
  for (const li of popup.querySelectorAll('li')) {
    li.addEventListener('click', () => {
      li.classList.add('selected');
      input.value = li.textContent.trim();
      open = false;
      sync();
    });
  }
  const result = await h.api.operate(h.target, '硕士');
  assert.equal(result.ok, true, result.reason);
  assert.equal(input.value, '硕士研究生');

  // If focus only opened an unrelated non-Element listbox, the Element select still clicks its trigger to open its own dropdown.
  const h2 = load('学历', '<div class="el-select"><div class="el-input"><input class="el-input__inner" placeholder="请选择" readonly></div></div>'
    + '<div class="el-select-dropdown" hidden><ul class="el-select-dropdown__list">'
    + '<li class="el-select-dropdown__item"><span>本科</span></li></ul></div><div id="unrelated-listbox" role="listbox" hidden></div>');
  t.after(() => h2.w.close());
  const input2 = h2.doc.querySelector('input');
  const popup2 = h2.doc.querySelector('.el-select-dropdown');
  const unrelated = h2.doc.getElementById('unrelated-listbox');
  input2.addEventListener('focus', () => { unrelated.hidden = false; });
  h2.doc.querySelector('.el-input').addEventListener('click', () => { unrelated.hidden = true; popup2.hidden = false; });
  popup2.querySelector('li').addEventListener('click', (e) => {
    e.currentTarget.classList.add('selected');
    input2.value = '本科';
    popup2.hidden = true;
  });
  const result2 = await h2.api.operate(h2.target, '本科');
  assert.equal(result2.ok, true, result2.reason);
  assert.equal(input2.value, '本科');
});

test('#783 AntD 3 searchField nationality combobox with custom atsx- prefix searches and selects mainland option', async (t) => {
  const build = (choices, { mainlandChina = true, initialOptions = choices } = {}) => {
    const dom = new JSDOM(`<form><div class="atsx-form-item"><div class="atsx-form-item-label"><label title="国籍(地区)">国籍(地区)</label></div>
      <div class="atsx-form-item-control"><div class="atsx-select atsx-select-enabled atsx-select-show-search">
        <div class="atsx-select-selection atsx-select-selection--single" role="combobox" aria-autocomplete="list" aria-haspopup="true" aria-controls="nat-menu" aria-expanded="false" tabindex="0">
          <div class="atsx-select-selection__rendered">
            <div class="atsx-select-selection__placeholder">请选择</div>
            <div class="atsx-select-search atsx-select-search--inline" style="display: none;">
              <div class="atsx-select-search__field__wrap"><input autocomplete="off" class="atsx-select-search__field" value=""></div>
            </div>
          </div>
        </div>
      </div></div></div></form>`, { runScripts: 'outside-only' });
    const w = dom.window;
    for (const file of ['antd-prefix.js', 'ai-helpers.js', 'boss-campus.js', 'custom-controls.js', 'control-adapters.js', 'field-scan.js']) {
      w.eval(fs.readFileSync(`extension/${file}`, 'utf8'));
    }
    const doc = w.document;
    const isShown = (el) => {
      for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
        if (node.hidden || w.getComputedStyle(node).display === 'none') return false;
      }
      return true;
    };
    const api = w.ResumeProControls.create({ timeoutMs: 200, settleMs: 35, isVisible: isShown });
    const found = w.ResumeProFieldScan.scanPage(doc, { isVisible: isShown }).controls.find(item => item.label === '国籍(地区)');
    assert.ok(found, 'scanned 国籍(地区)');
    const root = doc.querySelector('.atsx-select');
    const combo = root.querySelector('[role="combobox"]');
    const searchWrap = root.querySelector('.atsx-select-search');
    const input = root.querySelector('input');
    const picked = [], searches = [];
    let dropdown = null, open = false, items = initialOptions;
    const close = () => {
      open = false;
      if (dropdown) dropdown.hidden = true;
      combo.setAttribute('aria-expanded', 'false');
      searchWrap.style.display = 'none';
      input.value = '';
    };
    const render = () => {
      if (!dropdown) {
        dropdown = doc.createElement('div');
        dropdown.className = 'atsx-select-dropdown atsx-select-dropdown--single';
        dropdown.innerHTML = '<div id="nat-menu"><ul role="listbox" class="atsx-select-dropdown-menu"></ul></div>';
        doc.body.append(dropdown);
      }
      dropdown.hidden = false;
      dropdown.classList.toggle('atsx-select-dropdown--empty', items.length === 0);
      const ul = dropdown.querySelector('ul');
      ul.innerHTML = '';
      for (const text of items) {
        const li = doc.createElement('li');
        li.setAttribute('role', 'option');
        li.className = 'atsx-select-dropdown-menu-item';
        li.textContent = text;
        li.addEventListener('click', () => {
          picked.push(text);
          root.querySelector('.atsx-select-selection__placeholder').hidden = true;
          let value = root.querySelector('.atsx-select-selection-selected-value');
          if (!value) { value = doc.createElement('div'); value.className = 'atsx-select-selection-selected-value'; root.querySelector('.atsx-select-selection__rendered').append(value); }
          value.textContent = text;
          close();
        });
        ul.append(li);
      }
    };
    combo.addEventListener('click', () => {
      if (open) return;
      open = true;
      combo.setAttribute('aria-expanded', 'true');
      searchWrap.style.display = 'block';
      render();
    });
    input.addEventListener('input', () => {
      const q = input.value;
      searches.push(q);
      setTimeout(() => { items = q ? choices.filter(text => text.toLowerCase().includes(q.toLowerCase())) : initialOptions; if (open) render(); }, 15);
    });
    const target = { kind: 'element', element: found.element, elements: found.elements, root: found.root, controlKind: found.controlKind, binding: { ...found, mainlandChina }, hints: {} };
    return { w, api, target, picked, searches };
  };

  // 搜索框初始隐藏（display:none），展开后通过行内搜索框跨语言搜出 Mainland China。
  const searched = build(['Mainland China', 'United States', 'Japan'], { mainlandChina: true, initialOptions: ['United States', 'Japan'] });
  t.after(() => searched.w.close());
  assert.equal(searched.w.ResumeProCustomControls.describe(searched.target).library, 'antd');
  const ok = await searched.api.operate(searched.target, '中国');
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.deepEqual(searched.picked, ['Mainland China']);
  assert.deepEqual(searched.searches, ['中国', 'China']);

  const withoutId = build(['中国大陆', '美国', '日本'], { mainlandChina: false });
  t.after(() => withoutId.w.close());
  const blocked = await withoutId.api.operate(withoutId.target, '中国');
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, 'no_option_match');
  assert.deepEqual(withoutId.picked, []);
});

test('AntD 4 readonly rank selector maps the resume fraction after opening and verifies the bucket', async t => {
  const h = antd4(['前5%', '前10%', '5%-10%', '10%-20%', '其他'], { label: '专业排名' });
  t.after(() => h.w.close());
  h.target.binding = h.found;
  const result = await h.api.operate(h.target, '8/100');
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(h.picked, ['5%-10%']);
  assert.equal(h.api.check(h.target).ok, true);
});

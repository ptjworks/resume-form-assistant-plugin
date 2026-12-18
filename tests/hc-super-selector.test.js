// #710 中建的下拉只有显示文字和图标，搜索框在挂到 body 的弹层里。
const test = require('node:test');
const assert = require('node:assert/strict');
const { openFramedPage } = require('./helpers/frame-page.js');

const wanted = '共青团员';
const field = (label, control, classes = '') => `<hc-form-component class="hc-form-field ${classes}">
  <label class="hc-form-label"><span class="label">${label}</span><span class="required">*</span></label>
  ${control}</hc-form-component>`;
const selector = (label, value = '', attrs = '') => `<hc-super-selector class="hc-form-control" ${attrs}>
  <div class="component-container">
    <div class="component-input-inner ellipsis-text ${value ? '' : 'placeholder'}"
      ng-class="{placeholder: model == null || (options.multi && model.length === 0)}">${value || '请选择' + label}</div>
    <div class="input-icon ${value ? 'icon-hcm-delete' : 'icon-hcm-screening'}"></div>
  </div></hc-super-selector>`;

async function form(t, html) {
  const page = await openFramedPage({ url: 'https://recruit.cscec.com/', values: { 政治面貌: wanted },
    top: `<style>.ng-hide { display:none }</style><form>${html}</form>` });
  t.after(() => page.win.close());
  return page;
}

test('中建按标签和直属容器识别下拉，普通输入和日期仍只取 input，跳过只读、多选及弹层搜索框', async t => {
  const { win } = await form(t,
    field('姓名', '<hc-input><div class="component-container"><input class="component-input-inner" placeholder="请输入姓名"></div></hc-input>')
    + field('政治面貌', selector('政治面貌'))
    + field('学历', selector('学历', '本科'))
    + field('毕业时间', '<hc-input-datetime><div class="component-container"><input class="component-input-inner" placeholder="毕业时间"></div></hc-input-datetime>')
    + field('只读', selector('只读'), 'read-only')
    + field('只读图标', selector('只读图标').replace('input-icon', 'input-icon ng-hide'))
    + field('多选', selector('多选', '', 'options="{multi: true}"'))
    + field('同名类', '<div class="component-container"><div class="component-input-inner"></div></div>')
    + field('嵌套容器', '<hc-super-selector><div><div class="component-container"></div></div></hc-super-selector>')
    + '<hc-dialog name="hc-super-selector"><label>搜索<input type="search"></label></hc-dialog>');
  const scan = win.ResumeProFieldScan;
  const { controls, skipped } = scan.scanPage(win.document);
  assert.deepEqual(Array.from(controls, c => [c.label, c.controlKind, c.element.tagName]), [
    ['姓名', 'text', 'INPUT'], ['政治面貌', 'custom-select', 'HC-SUPER-SELECTOR'],
    ['学历', 'custom-select', 'HC-SUPER-SELECTOR'], ['毕业时间', 'text', 'INPUT']
  ]);
  assert.equal(skipped.popup, 1);
  for (const c of controls) {
    assert.equal(scan.labelForElement(c.element), c.label);
    assert.ok(scan.isBindingCurrent(c, win.document));
  }
});

async function fixture(t, { previous = '', choices = ['中共党员', wanted, '群众'], initial = choices,
  search = 'shown', multi = false, settle = true, onSearch, writeBack = {} } = {}) {
  const page = await form(t, field('政治面貌', selector('政治面貌', previous, 'options="options"')));
  const { win, hooks } = page, doc = win.document;
  const root = doc.querySelector('hc-super-selector'), inner = root.querySelector('.component-input-inner');
  const events = [];
  root.querySelector('.input-icon').onclick = () => events.push('delete');
  root.querySelector('.component-container').onclick = event => {
    events.push(event.target === inner ? 'open' : 'wrong target');
    const dialog = doc.createElement('hc-dialog');
    dialog.setAttribute('name', 'hc-super-selector');
    dialog.innerHTML = `<div class="hc-dialog-mask mask_close"></div>
      <div class="hc-dialog-window anchor">
        <div class="hc-dialog-content">
          <div class="selector-panel">
            ${search === 'absent' ? '' : `<div class="selector-search ${search === 'hidden' ? 'ng-hide' : ''}"><input type="search"></div>`}
            <div class="selector-list"></div>
          </div>
          <div class="selector-panel ng-hide" id="child-list">
            <div class="selector-search"><input type="search"></div><div class="selector-list"></div>
          </div>
        </div>
      </div>`;
    doc.body.append(dialog);
    dialog.querySelector('.hc-dialog-mask').onclick = () => { events.push('mask'); dialog.remove(); };
    const list = dialog.querySelector('.selector-list');
    // #710 中建按下标复用节点，过滤掉末尾几项时，留下的选项可以完全没变。
    function render(names) {
      while (list.children.length > names.length) list.lastChild.remove();
      names.forEach((name, i) => {
        const item = list.children[i] || list.appendChild(doc.createElement('div'));
        item.className = 'selector-item';
        if (!item.firstChild) item.innerHTML = '<span class="ellipsis-text"></span>';
        item.firstChild.textContent = name;
        item.onclick = () => {
          events.push('pick:' + name);
          if (multi) return;
          inner.textContent = writeBack.text ?? name;
          inner.classList.toggle('placeholder', Boolean(writeBack.placeholder));
          if (!writeBack.stayOpen) dialog.remove();
        };
      });
    }
    render(initial);
    // #710 中建先画列表，单选的 no-footer 和多选的操作栏都稍后才出现。
    const content = dialog.querySelector('.hc-dialog-content');
    const showFooter = () => {
      multi = true;
      content.classList.remove('no-footer');
      dialog.querySelector('.hc-dialog-window').insertAdjacentHTML('beforeend', '<footer><hc-list-btn>反选 全选 确定</hc-list-btn></footer>');
    };
    if (settle) win.setTimeout(() => {
      if (multi) showFooter();
      else content.classList.add('no-footer');
    }, 20);
    const input = dialog.querySelector('.selector-panel input');
    input.oninput = () => {
      events.push('search:' + input.value);
      onSearch?.(win, root, showFooter);
      win.setTimeout(() => {
        events.push('filtered');
        render(choices.filter(name => name.includes(input.value)));
      }, 500);
    };
  };
  const operate = options => hooks.operateControl({ kind: 'element', controlKind: 'custom-select', element: root, root }, wanted, options);
  const closed = () => assert.equal(doc.querySelector('hc-dialog[name="hc-super-selector"]'), null);
  return { ...page, root, inner, events, operate, closed };
}

test('一键填等搜索过滤后才点同名项，选好后核对显示文字', async t => {
  const p = await fixture(t, { choices: [wanted, '群众'] });
  p.win.confirm = () => { p.events.push('prompt'); return false; };
  const result = await p.fill();
  assert.equal(result.filledCount, 1);
  assert.deepEqual(p.events, ['open', 'search:' + wanted, 'filtered', 'pick:' + wanted]);
  assert.equal(p.inner.textContent, wanted);
  p.closed();
});

test('防抖前有完全同名的默认项，过滤后只剩带括号的选项，按实际选项名核对', async t => {
  const name = wanted + '（在校）';
  const p = await fixture(t, { initial: [wanted], choices: [name] });
  const result = await p.operate();
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(p.events, ['open', 'search:' + wanted, 'filtered', 'pick:' + name]);
  assert.equal(p.inner.textContent, name);
  p.closed();
});

test('过了防抖时间列表仍未变化，不点同名默认项', async t => {
  const p = await fixture(t, { choices: [wanted] });
  assert.equal((await p.operate()).reason, 'options_not_rendered');
  assert.deepEqual(p.events, ['open', 'search:' + wanted, 'filtered', 'mask']);
  p.closed();
});

for (const [choices, reason] of [
  [['群众'], 'no_option_match'],
  [['群众', wanted + '（在校）', wanted + '(其他)'], 'ambiguous_option']
]) {
  test(reason + ' 时不点选，点遮罩关掉本次弹层', async t => {
    const p = await fixture(t, { choices, previous: '群众' });
    assert.equal((await p.operate()).reason, reason);
    assert.deepEqual(p.events, ['open', 'search:' + wanted, 'filtered', 'mask']);
    assert.equal(p.inner.textContent, '群众');
    p.closed();
  });
}

for (const search of ['absent', 'hidden']) {
  test('搜索框' + (search === 'absent' ? '不存在' : '隐藏') + '时直接从可见列表选择', async t => {
    const p = await fixture(t, { search });
    assert.equal((await p.operate()).ok, true);
    assert.deepEqual(p.events, ['open', 'pick:' + wanted]);
    p.closed();
  });
}

test('已有同名或带括号的值不确认覆盖也不打开，其他值按确认结果处理', async t => {
  for (const previous of [wanted, wanted + '（在校）', '群众']) {
    const p = await fixture(t, { previous, search: 'hidden' });
    p.win.confirm = () => { p.events.push('prompt'); return false; };
    const result = await p.fill();
    assert.equal(result.filledCount, previous === '群众' ? 0 : 1);
    assert.deepEqual(p.events, previous === '群众' ? ['prompt'] : []);
    assert.equal(p.inner.textContent, previous);
  }
  const p = await fixture(t, { previous: '群众', search: 'hidden' });
  p.win.confirm = () => { p.events.push('prompt'); return true; };
  assert.equal((await p.fill()).filledCount, 1);
  assert.deepEqual(p.events, ['prompt', 'open', 'pick:' + wanted]);
});

test('多选只在弹层露出操作栏时也不搜索、不点选', async t => {
  const p = await fixture(t, { multi: true });
  assert.equal((await p.operate()).reason, 'unsupported_control');
  assert.deepEqual(p.events, ['open', 'mask']);
  p.closed();
});

test('多选操作栏比列表晚出现，搜索后不点选项并点遮罩关窗', async t => {
  // #710 模拟搜索期间才转为多选，覆盖点选前的复查。
  const p = await fixture(t, { onSearch: (win, _, showFooter) => win.setTimeout(showFooter, 100) });
  const result = await p.operate();
  assert.deepEqual(p.events, ['open', 'search:' + wanted, 'filtered', 'mask']);
  assert.equal(result.reason, 'unsupported_control');
  p.closed();
});

for (const search of ['absent', 'hidden']) {
  test('多选操作栏晚出现，搜索框' + (search === 'absent' ? '不存在' : '隐藏') + '时也不点选项', async t => {
    const p = await fixture(t, { search, multi: true });
    const result = await p.operate();
    assert.deepEqual(p.events, ['open', 'mask']);
    assert.equal(result.reason, 'unsupported_control');
    p.closed();
  });
}

test('列表出现后一直没有操作栏或 no-footer，超时关窗', async t => {
  const p = await fixture(t, { search: 'absent', settle: false });
  assert.equal((await p.operate()).reason, 'options_not_rendered');
  assert.deepEqual(p.events, ['open', 'mask']);
  p.closed();
});

test('搜索期间转为只读，保留原值并收起弹层', async t => {
  const p = await fixture(t, { previous: '群众', onSearch: (_, root) => root.closest('hc-form-component').classList.add('read-only') });
  assert.equal((await p.operate()).reason, 'control_disabled');
  assert.deepEqual(p.events, ['open', 'search:' + wanted, 'mask']);
  assert.equal(p.inner.textContent, '群众');
  p.closed();
});

test('搜索期间用户停止，只关闭本次打开的弹层', async t => {
  let current = true;
  const p = await fixture(t, { onSearch: win => win.setTimeout(() => { current = false; }, 30) });
  const old = p.win.document.createElement('hc-dialog');
  old.setAttribute('name', 'hc-super-selector');
  old.innerHTML = '<div class="hc-dialog-mask mask_close"></div>';
  old.onclick = () => p.events.push('old');
  p.win.document.body.append(old);
  assert.equal((await p.operate({ isCurrent: () => current })).reason, 'cancelled');
  assert.deepEqual(p.events, ['open', 'search:' + wanted, 'mask']);
  assert.deepEqual([...p.win.document.querySelectorAll('hc-dialog')], [old]);
});

for (const [title, writeBack] of [['仍是占位', { placeholder: true }], ['文字不符', { text: '其他' }], ['弹层还在', { stayOpen: true }]]) {
  test('点选后' + title + '不能算成功', async t => {
    const p = await fixture(t, { search: 'hidden', writeBack });
    assert.equal((await p.operate()).reason, 'selection_not_committed');
    assert.ok(p.events.includes('pick:' + wanted));
    p.closed();
  });
}

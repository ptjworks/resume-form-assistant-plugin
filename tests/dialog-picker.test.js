// #693 大易的学校和专业是受控文本框。只有弹窗确定后才会把选中的名称和编码写回表单。
const test = require('node:test');
const assert = require('node:assert/strict');
const { openFramedPage } = require('./helpers/frame-page.js');

const major = '机械工程';
async function fixture(t, { label = '专业', wanted = major, previous = '', rows = [wanted], delay = 200,
  generic = false, noSelection = false, noDialog = false, onSearch, writeBack, closeOnly = false, bareEmpty = false } = {}) {
  const page = await openFramedPage({ values: { [label]: wanted }, top: `<form>
    <div class="ant-row ant-form-item"><label for="field">${label}</label>
      <input id="field" class="ant-input" placeholder="请选择${label}"></div>
    <div class="ant-form-item" style="display:none"><label>${label}</label><input id="code"></div>
  </form>` });
  const { win, hooks } = page, doc = win.document;
  t.after(() => win.close());
  hooks.setTextCommitWaitMs(10);
  hooks.setOverlayWindowMs(50);
  // 缩短普通联想框没有建议时的等待。
  const create = win.ResumeProControls.create;
  win.ResumeProControls.create = deps => create({ ...deps, timeoutMs: 250 });
  const field = page.find('field'), code = page.find('code');
  const events = [];
  let value = previous;
  field.value = previous;
  code.value = previous ? 'old' : '';
  field.oninput = () => {
    events.push('write');
    win.setTimeout(() => { field.value = value; }, 0);
  };
  field.onclick = () => {
    events.push('open');
    if (noDialog) return;
    const portal = doc.createElement('div');
    portal.innerHTML = `<div class="ant-modal-root"><div class="ant-modal-mask"></div>
      <div role="dialog" class="ant-modal-wrap school-wrap ant-modal-centered">
      <div class="ant-modal" role="document"><div class="ant-modal-content">
        <button class="ant-modal-close" aria-label="Close">×</button>
        <div class="ant-modal-body"><div class="school-form"><div class="tit">请选择${label}：</div>
          <div class="search-bar"><input class="ant-input" placeholder="请输入${label}名称"></div>
          <div id="results">${label === '学校'
            ? '<div class="province"></div><div class="school-list"><span class="school-item">默认学校</span></div>'
            : '<div class="subject-wrap"><span class="subject-item">工学</span></div>'}</div>
        </div></div>
        <div class="ant-modal-footer"><div>${closeOnly ? '' : '<button class="ant-btn">取 消</button>'}
          <button class="ant-btn ant-btn-primary"><span>确 定</span></button></div></div>
      </div></div></div></div>`;
    if (generic) {
      portal.innerHTML = '<div role="dialog"><input type="search"><div id="results"></div>'
        + '<button>取消</button><button>确定</button></div>';
    }
    doc.body.append(portal);
    let selected;
    const search = portal.querySelector('input');
    search.oninput = () => {
      events.push('search:' + search.value);
      onSearch?.(win);
      if (!rows) return;
      win.setTimeout(() => {
        const list = doc.createElement('div');
        if (generic) list.setAttribute('role', 'listbox');
        else list.className = 'school-list';
        if (!rows.length && !bareEmpty) list.innerHTML = '<div class="ant-empty">暂无数据</div>';
        for (const name of rows) {
          const item = doc.createElement('span');
          if (generic) item.setAttribute('role', 'option');
          else item.className = 'school-item';
          item.textContent = name;
          item.onclick = () => {
            events.push('pick:' + name);
            if (noSelection) return;
            selected = name;
            if (generic) item.setAttribute('aria-selected', 'true');
            else item.classList.add('active');
          };
          list.append(item);
        }
        portal.querySelector('#results').replaceChildren(list);
      }, delay);
    };
    const buttons = [...portal.querySelectorAll('button')];
    buttons.pop().onclick = () => {
      events.push('ok');
      if (!selected) return;
      field.value = value = writeBack ?? selected;
      code.value = 'new';
      win.setTimeout(() => portal.remove(), 40);
    };
    for (const button of buttons) button.onclick = () => {
      events.push('cancel');
      win.setTimeout(() => portal.remove(), 40);
    };
  };
  const target = { kind: 'element', element: field, controlKind: 'text' };
  const operate = options => hooks.operateControl(target, wanted, { prepare: true, ...options });
  const closed = () => assert.equal(doc.querySelector('.ant-modal-root, #results'), null);
  return { ...page, field, code, events, operate, closed };
}

for (const [title, options, selected] of [
  ['专业优先完全同名', { rows: [major + '（本科）', major] }, major],
  ['专业唯一的括号说明', { rows: [major + '（本科）', major + '及自动化'] }, major + '（本科）'],
  ['等防抖 800ms 再选学校，忽略默认列表', { label: '学校', wanted: '示例大学', delay: 800 }, '示例大学'],
  ['通用搜索弹窗，无大易类名', { generic: true, rows: [major + ' (海外)'] }, major + ' (海外)']
]) {
  test(title, async t => {
    const p = await fixture(t, options);
    const result = await p.operate();
    assert.equal(result.ok, true, result.reason);
    assert.equal(result.observed.controlKind, 'text');
    assert.deepEqual(p.events.filter(e => e !== 'write'), ['open', 'search:' + (options.wanted || major), 'pick:' + selected, 'ok']);
    assert.equal(p.field.value, selected);
    assert.equal(p.code.value, 'new');
    p.closed();
  });
}

for (const [title, options, reason] of [
  ['空结果', { rows: [] }, 'no_option_match'],
  ['只有空列表，没有空状态文案', { rows: [], bareEmpty: true }, 'no_option_match'],
  ['只有包含或多段括号，只有关闭按钮', { rows: [major + '技术', major + '(本科)(海外)'], closeOnly: true }, 'no_option_match'],
  ['两个层次', { rows: [major + '（本科）', major + '(硕士)'] }, 'ambiguous_option'],
  ['两个完全同名', { rows: [major, major] }, 'ambiguous_option'],
  ['未变为选中态', { noSelection: true }, 'selection_not_committed'],
  ['按下确定时选中态已丢失', { onSearch(win) {
    win.document.querySelector('.ant-btn-primary').onmousedown = () => {
      win.document.querySelector('.school-item').classList.remove('active');
    };
  } }, 'selection_not_committed'],
  ['未渲染搜索结果', { rows: null }, 'options_not_rendered']
]) {
  test(title + '时不点确定、关窗并保留原值', async t => {
    const p = await fixture(t, { previous: '原专业', ...options });
    const result = await p.operate();
    assert.equal(result.reason, reason);
    assert.equal(p.events.includes('ok'), false);
    assert.equal(p.events.at(-1), 'cancel');
    if (reason !== 'selection_not_committed') assert.equal(p.events.some(e => e.startsWith('pick:')), false);
    assert.equal(p.field.value, '原专业');
    assert.equal(p.code.value, 'old');
    p.closed();
  });
}

test('确定后显示的不是选中项，不能算成功', async t => {
  const p = await fixture(t, { writeBack: '其他专业' });
  const result = await p.operate();
  assert.equal(result.ok, false);
  assert.ok(p.events.includes('ok'));
  p.closed();
});

test('搜索期间停止也会关窗，不等满三秒', async t => {
  let current = true;
  const p = await fixture(t, { delay: 800, onSearch: win => win.setTimeout(() => { current = false; }, 40) });
  const start = Date.now();
  assert.equal((await p.operate({ isCurrent: () => current })).reason, 'cancelled');
  assert.ok(Date.now() - start < 2000);
  assert.equal(p.events.at(-1), 'cancel');
  assert.equal(p.field.value, '');
  p.closed();
});

test('原框在按下时就开窗，用户随即停止也会关窗', async t => {
  const p = await fixture(t);
  let current = true;
  p.field.onmousedown = () => { p.field.onclick(); current = false; };
  assert.equal((await p.operate({ isCurrent: () => current })).reason, 'cancelled');
  assert.equal(p.events.at(-1), 'cancel');
  p.closed();
});

test('只操作点击后新出现的弹窗，保留表单所在的对话框', async t => {
  const p = await fixture(t);
  const form = p.field.form;
  form.setAttribute('role', 'dialog');
  form.insertAdjacentHTML('beforeend', '<button type="button">取消</button><button type="button">确定</button>');
  for (const button of form.querySelectorAll('button')) button.onclick = () => p.events.push('outer');
  assert.equal((await p.operate()).ok, true);
  assert.equal(p.events.includes('outer'), false);
  p.closed();
});

test('同时打开两个弹窗时报 ambiguous_popup，等两个弹窗都关闭并保留原值', async t => {
  const p = await fixture(t, { previous: '原专业' });
  const other = p.win.document.createElement('div');
  other.setAttribute('role', 'dialog');
  other.innerHTML = '<button>关 闭</button>';
  other.firstChild.onclick = () => {
    p.events.push('close');
    p.win.setTimeout(() => other.remove(), 60);
  };
  p.field.addEventListener('click', () => p.win.document.body.append(other));
  assert.equal((await p.operate()).reason, 'ambiguous_popup');
  assert.deepEqual(p.events.filter(e => e !== 'write').sort(), ['cancel', 'close', 'open']);
  assert.equal(other.isConnected, false);
  p.closed();
  assert.equal(p.field.value, '原专业');
  assert.equal(p.code.value, 'old');
});

test('同时打开多个弹窗时停止仍会清理，找不到唯一取消或关闭按钮的弹窗不动', async t => {
  const p = await fixture(t);
  const other = p.win.document.createElement('div');
  other.setAttribute('role', 'dialog');
  other.innerHTML = '<button>取消</button><button>取 消</button><button>确定</button>';
  other.onclick = () => p.events.push('unexpected');
  let current = true;
  p.field.addEventListener('click', () => { p.win.document.body.append(other); current = false; });
  assert.equal((await p.operate({ isCurrent: () => current })).reason, 'cancelled');
  assert.equal(p.events.includes('unexpected'), false);
  assert.equal(other.isConnected, true);
  p.closed();
});

test('一键填允许覆盖后保存带说明的名称，结束复核仍通过', async t => {
  const p = await fixture(t, { previous: '原专业', rows: [major + '(本科)'] });
  let prompts = 0;
  p.win.confirm = () => { prompts++; return true; };
  await p.fill();
  assert.equal(prompts, 1);
  assert.equal(p.field.value, major + '(本科)');
  assert.equal(p.hooks.textFillFailureReason(p.field), '');
  assert.doesNotMatch(p.reports.at(-1)?.diagnostics || '', /reason=value_reverted/);
  p.closed();
});

test('已有同名值不写、不点开，拒绝覆盖时也不写', async t => {
  const same = await fixture(t, { previous: major });
  assert.equal((await same.operate()).ok, true);
  same.win.confirm = () => { same.events.push('prompt'); return false; };
  await same.fill();
  assert.deepEqual(same.events, []);
  const other = await fixture(t, { previous: '原专业' });
  other.win.confirm = () => false;
  await other.fill();
  assert.deepEqual(other.events, []);
  assert.equal(other.field.value, '原专业');
});

test('一键填遇到同名带一段括号说明的专业，不问覆盖也不打开弹窗', async t => {
  const p = await fixture(t, { wanted: '计算机科学与技术', previous: '计算机科学与技术（本科）' });
  p.win.confirm = () => { p.events.push('prompt'); return true; };
  await p.fill();
  assert.deepEqual(p.events, []);
  assert.equal(p.field.value, '计算机科学与技术（本科）');
  assert.equal(p.code.value, 'old');
});

for (const [title, invalid] of [
  ['校验通过时计入已填', ''],
  ['已有校验错误时计入未填', 'initial'],
  ['结束同步时才报错也能复核出来', 'blur']
]) {
  test('同名专业保留显示值和编码，' + title, async t => {
    const previous = '计算机科学与技术（本科）';
    const p = await fixture(t, { wanted: '计算机科学与技术', previous });
    p.win.confirm = () => { p.events.push('prompt'); return true; };
    const markInvalid = () => p.field.setAttribute('aria-invalid', 'true');
    if (invalid === 'initial') markInvalid();
    if (invalid === 'blur') p.field.addEventListener('blur', markInvalid);
    // 连不派发 input、写后又恢复的赋值也要能发现。
    const proto = p.win.HTMLInputElement.prototype;
    const value = Object.getOwnPropertyDescriptor(proto, 'value');
    Object.defineProperty(proto, 'value', { ...value, set(next) {
      if (this === p.field || this === p.code) p.events.push('set:' + this.id);
      value.set.call(this, next);
    } });

    const result = await p.fill();
    assert.deepEqual(p.events, []);
    assert.equal(p.field.value, previous);
    assert.equal(p.code.value, 'old');
    assert.equal(result.outcome, invalid ? 'partial' : 'success');
    assert.equal(result.filledCount, invalid ? 0 : 1);
    assert.equal(result.unfilledCount, invalid ? 1 : 0);
    assert.equal(p.hooks.textFillFailureReason(p.field), invalid ? 'validation_not_cleared' : '');
    if (invalid) assert.match(p.reports.at(-1)?.diagnostics || '', /专业: .*reason=validation_not_cleared/);
  });
}

test('直接操作同名带一段括号说明的专业，按原显示值核对且不写入', async t => {
  const p = await fixture(t, { wanted: '计算机科学与技术', previous: '计算机科学与技术 (本科)' });
  const result = await p.operate();
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(p.events, []);
  assert.equal(p.field.value, '计算机科学与技术 (本科)');
  assert.equal(p.code.value, 'old');
});

for (const previous of ['软件工程（本科）', '计算机科学与技术（本科）(海外)']) {
  test('一键填遇到' + previous + '仍须确认覆盖，拒绝后保留原值', async t => {
    const p = await fixture(t, { wanted: '计算机科学与技术', previous });
    p.win.confirm = () => { p.events.push('prompt'); return false; };
    await p.fill();
    assert.deepEqual(p.events, ['prompt']);
    assert.equal(p.field.value, previous);
    assert.equal(p.code.value, 'old');
  });
}

test('普通文本框正常收字和拒收都不点击，没弹窗时保留原诊断', async t => {
  const p = await fixture(t, { noDialog: true });
  p.field.placeholder = '请输入专业';
  assert.equal((await p.operate()).reason, 'value_not_committed');
  assert.equal(p.events.includes('open'), false);
  p.field.placeholder = '请选择专业';
  assert.equal((await p.operate()).reason, 'value_not_committed');
  p.field.oninput = null;
  p.events.length = 0;
  assert.equal((await p.operate()).ok, true);
  assert.deepEqual(p.events, []);
});

test('只读自制选择框仍然提示手选', async t => {
  const p = await fixture(t);
  p.field.readOnly = true;
  assert.equal((await p.operate()).reason, 'readonly_picker');
  assert.equal(p.events.includes('open'), false);
});

test('打字出建议的普通联想框仍然点列表，不点表单框', async t => {
  const p = await fixture(t);
  const { field, win } = p;
  field.placeholder = '请输入专业';
  let chosen = '';
  field.onblur = () => { field.value = chosen; };
  field.oninput = () => {
    win.setTimeout(() => {
      if (win.document.activeElement !== field) return;
      const list = win.document.createElement('ul');
      list.className = 'suggest';
      list.style.position = 'absolute';
      list.dataset.top = '42';
      list.innerHTML = '<li>' + major + '</li>';
      list.firstChild.onclick = () => { chosen = field.value = major; list.remove(); };
      win.document.body.append(list);
    }, 35);
  };
  assert.equal((await p.operate()).ok, true);
  assert.equal(chosen, major);
  assert.equal(p.events.includes('open'), false);
});

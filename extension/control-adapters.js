(function attachControls(scope) {
  const isBossCampus = typeof require === 'function' ? require('./boss-campus.js').isBossCampus : scope.ResumeProIsBossCampus;
  // These are the shared #219 types. Component libraries are implementation details,
  // never new control kinds or instructions supplied by a model.
  const KINDS = new Set(['text', 'textarea', 'native-select', 'radio', 'checkbox', 'date', 'custom-select', 'cascader', 'contenteditable']);
  // #710 自研日期文本框重试时的默认防抖等待（长于常见的 800ms ng-model-options 防抖），可通过 deps 注入缩短。
  const DATE_DEBOUNCE_WAIT_MS = 1000;
  // #786 AntD 受控单选异步提交等待上限（命中后立刻按正常 settleMs 退出，快速提交不额外等待；留足回退重试预算）。
  const ANTD_RADIO_WAIT_MS = 800;
  const ANTD_RADIO_WRAPPER_SELECTOR = 'label.ant-radio-wrapper, label.ant-radio-button-wrapper';
  const MODAL_DIALOG_SELECTOR = [
    'dialog[open]', '[aria-modal="true"]', '[role="dialog"]', '[role="alertdialog"]',
    '.ant-modal-wrap', '.ant-modal', '.ant-modal-confirm', '.ant-drawer-open',
    '.el-dialog__wrapper', '.el-overlay-dialog', '.el-message-box__wrapper'
  ].join(', ');
  // #301 与 field-scan.js 一致的「至今」复选框词表及查找上限：结束时间日历不支持「至今」时自动联动同组唯一复选框。
  const PRESENT_TOGGLE = /^(?:至今|至今在读|至今在职|现在|今|在读|在职|仍在职|present|current|till now|until now|to date)$/i;
  const MAX_PRESENT_SCOPE_DEPTH = 8;
  const PRESENT_DATE_PICKER_SELECTOR = ".ant-picker, .el-date-editor, [class*='date-picker'], [class*='datepicker'], [class*='DatePicker'], [class*='date-editor'], [class*='date-range-picker'], .fx-form-datetime .x-datetime, .next-month-picker, .next-year-picker, .next-range-picker, .next-range-picker-trigger, .next-range-picker2, .next-range-picker2-trigger";
  const PRESENT_EXTRA_DATE_SELECTOR = ".ui-date-editor-date, .ui-date-editor-month, .ivu-date-picker, .ant-calendar-picker, .ant-date-picker-period-month";
  const PRESENT_CONTROL_SELECTOR = "input, textarea, select, [role='combobox'], button[aria-haspopup='listbox']";
  const PRESENT_DATE_TYPES = new Set(['date', 'month', 'datetime-local', 'time', 'week']);
  const PRESENT_NON_CONTROL_TYPES = new Set(['hidden', 'button', 'submit', 'reset', 'image']);
  const PRESENT_DATE_HINT = /时间|日期|年月|起止|期间|开始|起始|入学|入职|结束|截止|毕业|离职|\b(?:date|month|year|start|end|from|until)\b/i;
  const PRESENT_NON_DATE_HINT = /时长|年限|年龄|薪资|工资|手机|电话|邮箱|姓名|公司|学校|专业|学历|职位|岗位|地址|城市|籍贯|民族|性别|证件|身份证|绩点|gpa|salary|phone|email|name|company|school|major/i;
  const squashText = text => String(text ?? '').replace(/\s+/g, ' ').trim();
  function cleanHints(hints) {
    const clean = {};
    if (!hints || typeof hints !== 'object') return clean;
    for (const key of ['searchable', 'multiple']) if (typeof hints[key] === 'boolean') clean[key] = hints[key];
    if (['inline', 'portal'].includes(hints.popup)) clean.popup = hints.popup;
    if (['YYYY-MM-DD', 'YYYY-MM', 'YYYY'].includes(hints.dateFormat)) clean.dateFormat = hints.dateFormat;
    return clean;
  }

  // #400 同源框架里的元素属于框架自己的 window：对这里的 HTMLInputElement 做 instanceof 是 false。
  // 先按当前 window 的构造函数判断，再按元素所在 window 的。全局构造函数用到时才读（测试会在加载后换掉）。
  function localType(name) {
    if (name === 'HTMLInputElement') return typeof HTMLInputElement === 'function' ? HTMLInputElement : null;
    if (name === 'HTMLSelectElement') return typeof HTMLSelectElement === 'function' ? HTMLSelectElement : null;
    return typeof HTMLTextAreaElement === 'function' ? HTMLTextAreaElement : null;
  }
  function isA(node, name) {
    if (!node || typeof node !== 'object') return false;
    const Local = localType(name);
    if (Local && node instanceof Local) return true;
    const Own = node.ownerDocument?.defaultView?.[name];
    return typeof Own === 'function' && Own !== Local && node instanceof Own;
  }
  const isInput = node => isA(node, 'HTMLInputElement');
  // #301 antd 换了类名前缀（飞书招聘 atsx-，见 antd-prefix.js）：选择器里的 .ant- 按节点所在文档的前缀展开，
  // 查类名时换了前缀的也算。
  const antd = (node, selector) => scope.ResumeProAntdPrefix?.css(node, selector) ?? selector;
  const antdHas = (el, name) => scope.ResumeProAntdPrefix?.has(el, name) ?? Boolean(el?.classList?.contains(name));

  function create(deps = {}) {
    const helpers = deps.helpers || scope.ResumeProAIHelpers;
    // #429 问性别的题，英文表单的选项只写 M、F：选项要等页面加载、点开才看得到时，worker 拿不到选项，给的是「男」「女」。
    // 按这时读到的选项再换一次（ai-helpers.js 的 controlChoiceValue：题目上下文取扫描时的对应关系 binding，只在问性别的字段上换）。
    const choiceIn = (ctx, options, value) => helpers?.controlChoiceValue ? helpers.controlChoiceValue(ctx.entry?.binding, options, value) : value;
    const isEnglishLevel = ctx => helpers?.isEnglishLevelLabel?.(ctx.entry?.binding?.label);
    const choiceIndex = (ctx, options, value) =>
      helpers?.findSelectOptionIndex?.(options, choiceIn(ctx, options, value), isEnglishLevel(ctx)) ?? -1;
    const now = () => typeof performance !== 'undefined' ? performance.now() : Date.now();
    const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
    const settleMs = () => deps.getSettleMs ? deps.getSettleMs() : deps.settleMs ?? 250;
    const dateDebounceMs = () => (deps.getDateDebounceMs ? deps.getDateDebounceMs() : deps.dateDebounceMs) ?? DATE_DEBOUNCE_WAIT_MS;
    const customAntdRadioWaitMs = () => (deps.getAntdRadioWaitMs ? deps.getAntdRadioWaitMs() : deps.antdRadioWaitMs);
    const antdRadioWaitMs = () => customAntdRadioWaitMs() ?? ANTD_RADIO_WAIT_MS;
    const checks = new WeakMap();
    const timeoutMs = deps.timeoutMs ?? 2000;
    const visible = el => {
      if (!el || el.isConnected === false || el.hidden || antdHas(el, 'ant-picker-dropdown-hidden')) return false;
      if (deps.isVisible ? deps.isVisible(el) : !el.getBoundingClientRect || el.getBoundingClientRect().height > 0) return true;
      // Liepin's opening motion starts at scale(0): the rendered rect is empty,
      // while the mounted calendar already has layout and can commit selection.
      // Hidden/unmounted parked popups still fail the style/layout checks.
      const css = el.ownerDocument?.defaultView?.getComputedStyle?.(el);
      return Boolean(css && css.display !== 'none' && css.visibility !== 'hidden'
        && el.offsetHeight > 0 && el.offsetWidth > 0);
    };
    const result = (ok, reason, ctx, extra = {}) => ({ ok, reason, observed: {
      ...(KINDS.has(ctx.kind) ? { controlKind: ctx.kind } : {}), connected: ctx.nodes.every(el => el.isConnected !== false),
      rolledBack: reason === 'value_reverted', ...ctx.observed, ...extra
    } });
    function kindOf(entry, el) {
      if (entry?.kind === 'radio') return 'radio';
      if (isA(el, 'HTMLSelectElement')) return 'native-select';
      if (isInput(el)) {
        if (['file', 'submit', 'button', 'reset', 'image', 'hidden', 'password'].includes(el.type)) return 'unsupported';
        if (['checkbox', 'radio'].includes(el.type)) return el.type;
        if (['date', 'month', 'datetime-local', 'time', 'week'].includes(el.type)) return 'date';
      }
      if (isA(el, 'HTMLTextAreaElement')) return 'textarea';
      if (entry?.controlKind && !KINDS.has(entry.controlKind)) return 'unsupported';
      if (entry?.controlKind) return entry.controlKind;
      if (entry?.pickerType) return 'date';
      if (isInput(el)) return 'text';
      return el?.isContentEditable ? 'contenteditable' : 'unsupported';
    }
    function stop(ctx, writing = false) {
      if (ctx.presentCheckbox) {
        const box = ctx.presentCheckbox;
        if (!box.isConnected || !isInput(box) || String(box.type || '').toLowerCase() !== 'checkbox') return 'element_disconnected';
        if (box.disabled || box.matches?.(':disabled') || Boolean(box.closest?.('[aria-disabled="true"]'))) return 'control_disabled';
        if (ctx.options.isCurrent && !ctx.options.isCurrent()) return 'cancelled';
        if (ctx.userEdited) { ctx.options.beforeWrite?.(true); return 'value_changed'; }
        if (writing && !ctx.wrote && ctx.options.beforeWrite && !ctx.options.beforeWrite()) return 'value_changed';
        return '';
      }
      if (!ctx.nodes.length || ctx.nodes.some(el => el.isConnected === false)) return 'element_disconnected';
      if (ctx.nodes.some(el => isInput(el) && ['file', 'password', 'hidden', 'submit', 'reset', 'button', 'image'].includes(el.type))) return 'unsupported_control';
      if (ctx.kind === 'checkbox' && ctx.el.type !== 'checkbox') return 'unsupported_control';
      if (ctx.kind === 'radio' && ctx.nodes.some(el => ctx.customRadio ? isInput(el) : el.type !== 'radio')) return 'unsupported_control';
      if (ctx.kind !== 'radio' && ctx.nodes.some(el => el.disabled)) return 'control_disabled';
      if (isBossCampus(ctx.el.ownerDocument?.location?.hostname)
        && ctx.el.closest('form.ui-form .form-item.lock')) return 'control_disabled';
      if (['custom-select', 'cascader'].includes(ctx.kind)) {
        const info = scope.ResumeProCustomControls?.describe(ctx.entry);
        const root = info?.root;
        if (!(ctx.fallback && !scope.ResumeProCustomControls)) {
          if (!root?.isConnected || !root.contains(ctx.el)) return 'element_disconnected';
          if (root.getAttribute('aria-disabled') === 'true' || root.matches(antd(root, '.ant-select-disabled, .ant-cascader-disabled, .is-disabled, .arco-select-disabled, .arco-cascader-disabled, .layui-select-disabled, .next-disabled, .ud__select-disabled'))) return 'control_disabled';
          if (root.matches('.ud__select') && root.querySelector(':scope > .ud__select__selector-disabled')) return 'control_disabled';
          if (info.library === 'boss' && root.classList.contains('ui-select-disabled')) return 'control_disabled';
          if (info.library === 'hc') {
            const reason = scope.ResumeProFieldScan?.hcSelectorBlockReason(root);
            if (reason) return reason;
          }
        }
      }
      if (ctx.kind === 'date' && ['date', 'month', 'datetime-local', 'time', 'week'].includes(ctx.el.type) && ctx.el.readOnly) return 'unsupported_control';
      if (ctx.options.isCurrent && !ctx.options.isCurrent()) return 'cancelled';
      if (ctx.userEdited) { ctx.options.beforeWrite?.(true); return 'value_changed'; }
      if (writing && !ctx.wrote && ctx.options.beforeWrite && !ctx.options.beforeWrite()) return 'value_changed';
      return '';
    }
    function markWrite(ctx) {
      if (!ctx.wrote) ctx.options.onWrite?.();
      ctx.wrote = true;
    }
    function write(el, value, ctx) {
      if (ctx) markWrite(ctx);
      if (deps.writeValue) return deps.writeValue(el, value);
      const descriptor = Object.getOwnPropertyDescriptor(el.constructor.prototype, 'value');
      if (descriptor?.set) descriptor.set.call(el, value); else el.value = value;
    }
    function input(el) {
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    // 像打字一样写进联想框（#301）：keydown、写值、input、keyup，不派发 change（真打字要到失焦才有）。
    // 只在 keyup 后才去查建议的（YUI）也收得到。一次写整段字。键码只给字母和数字，别的给 0：
    // 回车、Tab、Esc、方向键的键码会被联想框当成选中或收起。
    function type(el, value, ctx) {
      const View = el.ownerDocument?.defaultView;
      const ViewKeyboardEvent = View?.KeyboardEvent || (typeof KeyboardEvent === 'function' ? KeyboardEvent : null);
      const last = Array.from(String(value ?? '')).pop() || '';
      const code = /^[0-9a-z]$/i.test(last) ? last.toUpperCase().charCodeAt(0) : 0;
      const key = name => ViewKeyboardEvent && el.dispatchEvent(new ViewKeyboardEvent(name, { key: last || 'Unidentified', keyCode: code, which: code, bubbles: true, cancelable: true }));
      key('keydown');
      write(el, value, ctx);
      const ViewInputEvent = View?.InputEvent || (typeof InputEvent === 'function' ? InputEvent : null);
      el.dispatchEvent(ViewInputEvent ? new ViewInputEvent('input', { bubbles: true, inputType: 'insertText', data: String(value ?? '') })
        : new (View?.Event || Event)('input', { bubbles: true }));
      key('keyup');
    }
    function focus(el) { if (deps.focus) deps.focus(el); else el.focus?.(); }
    function blur(el) { if (deps.blur) deps.blur(el); else el.blur?.(); }
    function click(el, ctx, committing = false, stillSelected) {
      const reason = stop(ctx, true);
      if (reason) return reason;
      const disabled = () => {
        const treeNode = el.closest?.(antd(el, 'li[role="treeitem"], .ant-select-tree-treenode'));
        const ariaDisabled = () => {
          if (!treeNode) return Boolean(el.closest?.('[aria-disabled="true"]'));
          for (let current = el; current; current = current.parentElement) {
            if (current.getAttribute?.('aria-disabled') === 'true') return true;
            if (current === treeNode) break;
          }
          return false;
        };
        return el.disabled || ariaDisabled()
          || Boolean(el.closest?.(antd(el, '.ant-select-item-option-disabled, .ant-cascader-menu-item-disabled, .ant-select-tree-checkbox-disabled, .is-disabled, .arco-select-option-disabled, .arco-cascader-list-item-disabled, .next-disabled')))
          || Boolean(treeNode && antdHas(treeNode, 'ant-select-tree-treenode-disabled'))
          || (Boolean(el.closest?.('.ui-select-item-disabled')) && scope.ResumeProCustomControls?.describe(ctx.entry).library === 'boss');
      };
      if (disabled()) return 'control_disabled';
      // ARIA/component markup does not authorize form submission or reset.
      const submits = () => ['BUTTON', 'INPUT'].includes(el.tagName) && ['submit', 'reset', 'image'].includes(el.type)
        && !(el.tagName === 'BUTTON' && !el.hasAttribute('type') && !el.form);
      const navigates = () => Boolean(el.closest?.('a[href], area[href]'));
      if (submits() || navigates()) return 'unsupported_control';
      const ViewMouseEvent = el.ownerDocument?.defaultView?.MouseEvent || (typeof MouseEvent === 'function' ? MouseEvent : null);
      const ViewPointerEvent = el.ownerDocument?.defaultView?.PointerEvent || (typeof PointerEvent === 'function' ? PointerEvent : null);
      // Framework options may commit on pointerdown/mousedown, before click.
      // Account for that attempt before dispatching, preserving native activation.
      const presentBox = Boolean(ctx.presentCheckbox && el === ctx.presentCheckbox);
      if (committing && (ctx.fallback || presentBox || ['custom-select', 'cascader'].includes(ctx.kind))) markWrite(ctx);
      const dispatch = event => {
        const previous = ctx.activating;
        if (committing && (ctx.fallback || ['custom-select', 'cascader'].includes(ctx.kind))) ctx.activating = true;
        try { el.dispatchEvent(event); } finally { ctx.activating = previous; }
      };
      if (ViewPointerEvent) dispatch(new ViewPointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' }));
      if (ViewMouseEvent) dispatch(new ViewMouseEvent('mousedown', { bubbles: true }));
      // A page handler can replace the target, or a cancellation can happen on mousedown.
      const afterPress = stop(ctx, true);
      if (afterPress || el.isConnected === false) return afterPress || 'element_disconnected';
      if (submits() || navigates()) return 'unsupported_control';
      if (disabled()) return 'control_disabled';
      if (ViewPointerEvent) dispatch(new ViewPointerEvent('pointerup', { bubbles: true, pointerType: 'mouse' }));
      if (ViewMouseEvent) dispatch(new ViewMouseEvent('mouseup', { bubbles: true }));
      const beforeActivation = stop(ctx, true);
      if (beforeActivation || el.isConnected === false) return beforeActivation || 'element_disconnected';
      if (stillSelected && !stillSelected()) return 'selection_not_committed';
      if (submits() || navigates()) return 'unsupported_control';
      if (disabled()) return 'control_disabled';
      // Native activation emits trusted input/change even when .click() itself is
      // synthetic. Exclude only this synchronous activation from user-edit tracking.
      // Custom option handlers can change type/form/href during click dispatch.
      // Cancel default activation while still letting selection handlers run.
      // Native checkbox/radio activation keeps its normal toggle behavior.
      // Element UI 2 严格级联靠原生单选框的 change 提交。只给这个单选框保留默认动作，点时换了类型仍拦下。
      const elementRadio = committing && ctx.kind === 'cascader' && ctx.observed?.library === 'element'
        && el.matches('.el-cascader-node.is-selectable > .el-radio input.el-radio__original[type="radio"]');
      const preventDefaultActivation = event => { if (!elementRadio || el.type !== 'radio') event.preventDefault(); };
      const cancelDefault = !presentBox && (el.tagName === 'BUTTON' || ctx.fallback || ['custom-select', 'cascader'].includes(ctx.kind));
      if (cancelDefault) el.addEventListener('click', preventDefaultActivation, { capture: !elementRadio });
      ctx.activating = true;
      // SVG icons (#269 北森的单选圈) have no click(); dispatch the same activation event instead.
      try {
        if (committing) markWrite(ctx);
        if (typeof el.click === 'function') el.click();
        else if (ViewMouseEvent) el.dispatchEvent(new ViewMouseEvent('click', { bubbles: true, cancelable: true }));
      } finally {
        if (cancelDefault) el.removeEventListener('click', preventDefaultActivation, !elementRadio);
        ctx.activating = false;
      }
      return '';
    }
    // Observe the relevant subtree and also sample properties: .value/.checked changes
    // do not necessarily produce DOM mutations. Both waits have a hard deadline.
    function waitUntil(ctx, root, read, ready, limit = timeoutMs) {
      return new Promise(resolve => {
        const start = now(); let timer, observer, finished = false;
        const done = answer => { if (finished) return; finished = true; clearTimeout(timer); observer?.disconnect(); resolve(answer); };
        const check = () => { try {
          const reason = stop(ctx);
          if (reason) return done({ reason });
          const value = read();
          if (ready(value)) return done({ value });
          if (now() - start >= limit) return done({ reason: 'verification_timeout' });
          clearTimeout(timer); timer = setTimeout(check, 20);
        } catch { done({ reason: 'operation_failed' }); }
        };
        const Observer = root?.ownerDocument?.defaultView?.MutationObserver || (typeof MutationObserver === 'function' ? MutationObserver : null);
        if (Observer && root) { observer = new Observer(check); observer.observe(root, { subtree: true, childList: true, attributes: true, characterData: true }); }
        check();
      });
    }
    async function verify(ctx, accepted, inspect) {
      let stableStart = now(); let previous = null;
      const anchor = ctx.presentCheckbox || ctx.el;
      const answer = await waitUntil(ctx, anchor.parentElement || anchor, () => {
        const same = accepted();
        const verdict = same && inspect ? inspect() : null;
        const signature = `${same}:${verdict?.reason || ''}`;
        if (signature !== previous) { stableStart = now(); previous = signature; }
        return { same, verdict };
      }, () => now() - stableStart >= settleMs(), Math.max(timeoutMs, settleMs() + 100));
      if (answer.reason) return result(false, answer.reason, ctx);
      if (!answer.value.same) return result(false, ctx.acceptedOnce ? 'value_reverted' : 'value_not_committed', ctx);
      if (answer.value.verdict && !answer.value.verdict.ok) return result(false, answer.value.verdict.reason, ctx);
      return result(true, '', ctx);
    }

    function antdRadioPrefix(wrapper) {
      const classes = String(wrapper?.getAttribute?.('class') || '').split(/\s+/);
      const token = classes.find(cls => /^[A-Za-z][\w-]*-radio(?:-button)?-wrapper$/.test(cls));
      return token ? token.slice(0, token.indexOf('-radio')) : '';
    }

    function antdRadioWrapper(node) {
      if (!isInput(node) || node.type !== 'radio' || typeof node.closest !== 'function') return null;
      const matched = node.closest(antd(node, ANTD_RADIO_WRAPPER_SELECTOR));
      if (matched) return matched;
      const label = node.closest('label');
      const prefix = antdRadioPrefix(label);
      if (!label || !prefix) return null;
      const hasInputMarker = node.classList?.contains(`${prefix}-radio-input`)
        || node.classList?.contains(`${prefix}-radio-button-input`)
        || Boolean(node.closest(`.${prefix}-radio, .${prefix}-radio-button`));
      return hasInputMarker ? label : null;
    }

    function isAntdRadioWrapperChecked(wrapper) {
      if (!wrapper) return false;
      if (antdHas(wrapper, 'ant-radio-wrapper-checked') || antdHas(wrapper, 'ant-radio-button-wrapper-checked')) return true;
      return String(wrapper.getAttribute?.('class') || '').split(/\s+/)
        .some(cls => /^[A-Za-z][\w-]*-radio(?:-button)?-wrapper-checked$/.test(cls));
    }

    function isAntdRadioWrapperDisabled(wrapper) {
      if (!wrapper) return false;
      if (antdHas(wrapper, 'ant-radio-wrapper-disabled') || antdHas(wrapper, 'ant-radio-button-wrapper-disabled')) return true;
      return String(wrapper.getAttribute?.('class') || '').split(/\s+/)
        .some(cls => /^[A-Za-z][\w-]*-radio(?:-button)?-wrapper-disabled$/.test(cls));
    }

    function findAntdRadioFallbackTarget(wrapper, chosen) {
      if (!wrapper || wrapper.tagName !== 'LABEL' || !wrapper.isConnected || !wrapper.contains(chosen)) return null;
      if (wrapper.control !== chosen) return null;
      const inputs = Array.from(wrapper.querySelectorAll('input'));
      if (inputs.length !== 1 || inputs[0] !== chosen) return null;
      const candidates = Array.from(wrapper.children).filter(child =>
        child.tagName === 'SPAN'
        && !child.contains(chosen)
        && !antdHas(child, 'ant-radio') && !antdHas(child, 'ant-radio-button')
        && !String(child.getAttribute?.('class') || '').split(/\s+/).some(cls => /^[A-Za-z][\w-]*-radio(?:-button)?$/.test(cls))
        && !child.querySelector('input, select, textarea, button, a[href]')
        && squashText(child.textContent).length > 0
      );
      if (candidates.length === 1) {
        let target = candidates[0];
        while (target.children.length === 1 && target.firstElementChild?.tagName === 'SPAN'
          && !Array.from(target.childNodes).some(node => node.nodeType === 3 && squashText(node.data))
          && squashText(target.firstElementChild.textContent).length > 0) {
          target = target.firstElementChild;
        }
        return target;
      }
      // AntD Radio.Button 等结构可能把文字直接放在 <label> 的文本节点下而不包额外 <span>。
      if (!wrapper.querySelector('select, textarea, button, a[href]')
        && Array.from(wrapper.childNodes).some(node => node.nodeType === 3 && squashText(node.data).length > 0)) {
        return wrapper;
      }
      return null;
    }

    function visibleModalDialogs(doc, target, extraPrefix = '') {
      if (!doc?.querySelectorAll) return new Set();
      let selector = antd(doc, MODAL_DIALOG_SELECTOR);
      if (extraPrefix && extraPrefix !== 'ant' && /^[A-Za-z][\w-]*$/.test(extraPrefix)) {
        selector += `, .${extraPrefix}-modal-wrap, .${extraPrefix}-modal, .${extraPrefix}-modal-confirm, .${extraPrefix}-drawer-open`;
      }
      const out = new Set();
      for (const node of doc.querySelectorAll(selector)) {
        if ((!target || !node.contains(target)) && !node.closest?.('#resume-pro-sidebar-host') && visible(node)) out.add(node);
      }
      return out;
    }

    function hasNewModalDialog(doc, before, target, extraPrefix = '') {
      for (const node of visibleModalDialogs(doc, target, extraPrefix)) {
        if (!before.has(node)) return true;
      }
      return false;
    }

    function clickWithPreventedCheck(el, ctx, committing = false) {
      const clickEvents = [];
      const observeClick = event => { clickEvents.push(event); };
      const hostTarget = el.ownerDocument || el;
      hostTarget?.addEventListener?.('click', observeClick, true);
      if (hostTarget !== el && !hostTarget?.contains?.(el)) el.addEventListener?.('click', observeClick, true);
      try {
        const reason = click(el, ctx, committing);
        return { reason, defaultPrevented: clickEvents.some(event => Boolean(event?.defaultPrevented)) };
      } finally {
        hostTarget?.removeEventListener?.('click', observeClick, true);
        if (hostTarget !== el && !hostTarget?.contains?.(el)) el.removeEventListener?.('click', observeClick, true);
      }
    }

    async function verifyAntdRadio(ctx, accepted, root, waitLimit) {
      const commitDuration = Math.max(0, Number(waitLimit) || 0);
      const start = now();
      const commitDeadline = start + commitDuration;
      let sawAccepted = Boolean(accepted());
      let acceptedSince = null;
      let settled = false;
      let gaveUp = false;
      const answer = await waitUntil(ctx, root, () => {
        const same = accepted();
        const t = now();
        if (same) {
          sawAccepted = true;
          if (acceptedSince === null) acceptedSince = t;
          if (t - acceptedSince >= settleMs()) settled = true;
        } else {
          acceptedSince = null;
          if (t >= commitDeadline) gaveUp = true;
        }
        return { same, settled, gaveUp };
      }, state => state.settled || state.gaveUp, commitDuration + settleMs() + 100);
      if (answer.reason) return result(false, answer.reason, ctx);
      if (answer.value.settled && answer.value.same) return result(true, '', ctx);
      return result(false, sawAccepted ? 'value_reverted' : 'value_not_committed', ctx);
    }

    // 框里的字和要填的一样：逐字相同，或宿主认可的同一个值（电话框自己加了空格、短横）。
    function shows(el, expected) {
      const current = String(el.value ?? '');
      return current === expected || Boolean(deps.sameTextValue?.(el, current, expected));
    }

    const RETRY_OVERLAY_SELECTOR = [
      '[role="listbox"]', '[role="menu"]', '[role="tree"]', '[role="dialog"]', '[role="alertdialog"]',
      '[class*="dropdown" i]', '[class*="popper" i]', '[class*="popover" i]', '[class*="popup" i]',
      '[class*="suggest" i]', '[class*="autocomplete" i]', '[class*="picker" i]', '[class*="calendar" i]',
      '[class*="laydate" i]', '[class*="modal" i]'
    ].join(', ');

    function visibleRetryOverlays(el) {
      const doc = el?.ownerDocument;
      if (!doc?.querySelectorAll) return new Set();
      const out = new Set();
      for (const node of doc.querySelectorAll(antd(doc, RETRY_OVERLAY_SELECTOR))) {
        if (!node.contains(el) && !node.closest?.('#resume-pro-sidebar-host')
          && !node.closest?.('[role="alert"], [aria-live]') && visible(node)) out.add(node);
      }
      return out;
    }

    // 仅用于日期重试核对及复核：字面等于重写串或按资料原值（rawValue）做日期比对，不改共用 sameTextValue。
    function matchesRetriedDate(el, dateExpected, rawValue) {
      const shownNow = String(el.value ?? '');
      if (shownNow === dateExpected) return true;
      if (deps.sameDateText) return Boolean(deps.sameDateText(shownNow, rawValue));
      return shows(el, dateExpected);
    }

    async function waitWhileActive(ctx, ms) {
      if (ms <= 0) return stop(ctx);
      const start = now();
      while (true) {
        const reason = stop(ctx);
        if (reason) return reason;
        const left = ms - (now() - start);
        if (left <= 0) return '';
        await delay(Math.min(20, left));
      }
    }

    // #710 自研日期文本框慢提交重试：聚焦、原生 setter 写纯数字日期、派发 input、等过防抖、
    // 检查弹层和只读/禁用后派发 change（bubbles: true）、再检查弹层后失焦并等提交，按资料日期核对。
    async function retryDateCommit(ctx, dateText, rawValue) {
      let stopped = stop(ctx, true);
      if (stopped) return { stopped };
      if (ctx.el.readOnly || ctx.el.disabled) return { ok: false, overlayOpened: false, locked: true };
      const overlaysBefore = visibleRetryOverlays(ctx.el);
      const hasFreshOverlay = () => {
        for (const node of visibleRetryOverlays(ctx.el)) {
          if (!overlaysBefore.has(node)) return true;
        }
        return false;
      };
      focus(ctx.el);
      await delay(0);
      stopped = stop(ctx, true);
      if (stopped) return { stopped };
      if (ctx.el.readOnly || ctx.el.disabled) {
        blur(ctx.el);
        stopped = stop(ctx);
        return stopped ? { stopped } : { ok: false, overlayOpened: false, locked: true };
      }
      write(ctx.el, dateText, ctx);
      if (deps.dispatchTextInput) deps.dispatchTextInput(ctx.el, dateText);
      else ctx.el.dispatchEvent(new (ctx.el.ownerDocument?.defaultView?.Event || Event)('input', { bubbles: true }));
      stopped = await waitWhileActive(ctx, Math.max(0, Number(dateDebounceMs()) || 0));
      if (stopped) return { stopped };
      ctx.options.beforeDismiss?.();
      let overlayOpened = Boolean(ctx.options.sawOverlay?.()) || hasFreshOverlay();
      const locked = Boolean(ctx.el.readOnly || ctx.el.disabled);
      if (!overlayOpened && !locked) {
        stopped = stop(ctx);
        if (stopped) return { stopped };
        ctx.el.dispatchEvent(new (ctx.el.ownerDocument?.defaultView?.Event || Event)('change', { bubbles: true }));
        stopped = stop(ctx);
        if (stopped) return { stopped };
        ctx.options.beforeDismiss?.();
        overlayOpened = Boolean(ctx.options.sawOverlay?.()) || hasFreshOverlay();
      }
      blur(ctx.el);
      stopped = stop(ctx);
      if (stopped) return { stopped };
      if (overlayOpened || locked) {
        await deps.waitTextCommit();
        stopped = stop(ctx);
        return stopped ? { stopped } : { ok: false, overlayOpened, locked };
      }
      const dateExpected = deps.normalizeText(ctx.el, dateText);
      const committed = matchesRetriedDate(ctx.el, dateExpected, rawValue);
      await deps.waitTextCommit();
      stopped = stop(ctx);
      if (stopped) return { stopped };
      const overlayAfter = Boolean(ctx.options.sawOverlay?.()) || hasFreshOverlay();
      const lockedAfter = Boolean(ctx.el.readOnly || ctx.el.disabled);
      if (overlayAfter) {
        return { ok: false, matched: false, overlayOpened: true, locked: lockedAfter };
      }
      const shownNow = String(ctx.el.value ?? '');
      if (!matchesRetriedDate(ctx.el, dateExpected, rawValue)) {
        return {
          ok: false, matched: false, overlayOpened: false, locked: lockedAfter,
          verdict: { ok: false, reason: committed ? 'value_reverted' : 'value_not_committed' },
          expected: dateExpected, committed
        };
      }
      const verdict = deps.inspectText(ctx.el, shownNow, committed);
      return { ok: verdict.ok, matched: true, overlayOpened: false, locked: lockedAfter, verdict, expected: dateExpected, committed };
    }

    // 写入被拒时框里剩下的是什么（#399 #405）：空、写之前的值或别的值。只给这三个词，不带值本身。
    const rejected = reason => ['value_not_committed', 'value_reverted'].includes(reason);
    function leftover(el, previous) {
      const now = String(el.value ?? '');
      return !now.trim() ? 'empty' : now === previous ? 'previous' : 'other';
    }
    // 页面把数字以外的字滤掉了（10k-15k 剩 1015，面议剩空）：剩下的只有数字、小数点和短横，是写进去的字按顺序去掉一些得到的。
    // 写进去的有数字、却被整段清空的，是页面不收这种写法，不算。
    function droppedNonDigits(left, typed) {
      if (left === typed || !/^[\d.-]*$/.test(left) || (!left && /\d/.test(typed))) return false;
      let index = 0;
      for (const char of typed) if (char === left[index]) index += 1;
      return index === left.length;
    }

    // shown：联想框点了建议、框里已经是要填的字，只是组件没有标出选中状态（#299 51job）：不再写，按文本框核对。
    async function text(ctx, value, shown = false) {
      if (!deps.runTextLifecycle) return result(false, 'unsupported_control', ctx);
      const previous = String(ctx.el.value ?? '');
      // #399 #405 一键填写时，写之前由宿主按框的要求整理：日期框按占位提示的格式换写法，type=number 只写能放心取出的数字，取不出就不写。
      const prepared = shown || !ctx.options.prepare || !deps.prepareText ? { value } : deps.prepareText(ctx.el, value);
      if (prepared.reason) return result(false, prepared.reason, ctx);
      if (prepared.dayDefaulted) ctx.observed = { ...ctx.observed, dayDefaulted: true };
      let typed = String(prepared.value ?? '');
      let expected = deps.normalizeText(ctx.el, typed);
      const guard = () => !stop(ctx, true);
      const didWrite = () => markWrite(ctx);
      // #301 #417 只读的框：聚焦之前记下看得见的对话框、浮层，写不上时收起聚焦后网页打开的那一块（见末尾）。
      const readonly = !shown && ctx.el.readOnly === true;
      const layersBefore = readonly ? scope.ResumeProCustomControls?.openLayers?.(ctx.el.ownerDocument, visible) || null : null;
      const dialogCandidate = !shown && ctx.kind === 'text' && expected.trim()
        && scope.ResumeProCustomControls?.dialogTrigger?.(ctx.el);
      if (dialogCandidate && scope.ResumeProCustomControls.dialogValueMatches(previous, expected)) {
        shown = true;
        expected = previous;
      }
      if (!shown && !await deps.runTextLifecycle(ctx.el, typed, false, guard, didWrite, {
        beforeBlur: ctx.options.beforeDismiss
      })) return result(false, stop(ctx) || 'value_changed', ctx);
      ctx.acceptedOnce = shows(ctx.el, expected);
      await deps.waitTextCommit();
      let stopped = stop(ctx);
      if (stopped) return result(false, stopped, ctx);
      let verdict = deps.inspectText(ctx.el, expected, ctx.acceptedOnce);
      if (!verdict.ok && ['validation_not_cleared', 'framework_state_unsynced'].includes(verdict.reason)) {
        stopped = stop(ctx);
        if (stopped) return result(false, stopped, ctx);
        await deps.replayFocusBlur(ctx.el);
        await deps.waitTextCommit();
        stopped = stop(ctx);
        if (stopped) return result(false, stopped, ctx);
        verdict = deps.inspectText(ctx.el, expected, String(ctx.el.value ?? '') === expected);
      }
      const plainInput = ctx.kind === 'text' && isInput(ctx.el) && ['text', 'search'].includes(ctx.el.type) && !readonly;
      const sequential = Boolean(deps.prefersSequential?.(ctx.el));
      let current = String(ctx.el.value ?? '');
      // #301 写不进的普通文本框（大易 hotjob 的学校、专业，51job）：可能是只认从建议里选的联想框，框上没有任何下拉标记。
      // 保持焦点、带按键再打一次字，等贴着它新冒出来的建议，只点和要填的字相同的一项；点了或者没有建议框，都失焦再核对。
      // #577 有的框先显示了输入的字，再把它清空。写入时冒出过弹层才重试；选项仍须来自这次打字的新列表。
      let afterRollback = verdict.reason === 'value_reverted' && ctx.options.sawOverlay?.()
        && (current === previous || !current.trim());
      let refusedText = verdict.reason === 'value_not_committed' && current === previous && !sequential;
      // #710 打字后有防抖、失焦才提交的自研日期文本框：只在一键填写（prepare）时重试一次，先于 suggest；
      // 手动加值/替换/删除不带 prepare，照原样写；首次写入已冒出弹层、超字数上限或已变只读/禁用时不试；
      // 重试成功，或值已按日期对上仅剩校验未清/状态未同步时采用重试判定（供宿主延后复核）；
      // 值未对上时完整恢复原有判定和 suggest 资格；重试本身冒出弹层或锁定时阻止 #528，否则按当时弹层状态判 #528。
      let dateRetried = false;
      let dateRetryBlocked = false;
      let failedDateRetry = null;
      const dateRejected = !verdict.ok && (verdict.reason === 'value_not_committed'
        || (verdict.reason === 'value_reverted' && (!current.trim() || current === previous)));
      const dateCandidate = !shown && ctx.options.prepare && plainInput && !sequential && dateRejected
        && !ctx.el.readOnly && !ctx.el.disabled ? deps.retryDateText?.(ctx.el, value) : null;
      if (dateCandidate?.value) ctx.options.beforeDismiss?.();
      const dateRetry = dateCandidate?.value && !ctx.options.sawOverlay?.() ? dateCandidate : null;
      if (dateRetry?.value) {
        const saved = { verdict, current, afterRollback, refusedText };
        const retried = await retryDateCommit(ctx, dateRetry.value, value);
        if (retried.stopped) return result(false, retried.stopped, ctx);
        const keepRetried = retried.ok || (retried.matched
          && ['validation_not_cleared', 'framework_state_unsynced'].includes(retried.verdict?.reason));
        if (keepRetried) {
          dateRetried = true;
          typed = dateRetry.value;
          expected = retried.expected;
          ctx.acceptedOnce = retried.committed;
          verdict = retried.verdict;
          current = String(ctx.el.value ?? '');
          afterRollback = false;
          refusedText = false;
          let defaultedDay;
          if (current === retried.expected) {
            defaultedDay = Boolean(dateRetry.dayDefaulted);
          } else if (deps.parseDateText) {
            const sourceDate = deps.parseDateText(value);
            const shownDate = deps.parseDateText(current);
            defaultedDay = Boolean(sourceDate && !sourceDate.d && shownDate?.d);
          } else {
            defaultedDay = Boolean(dateRetry.dayDefaulted && dateParts(current)?.d);
          }
          if (defaultedDay) {
            ctx.observed = { ...ctx.observed, dayDefaulted: true };
          } else if (ctx.observed?.dayDefaulted) {
            const { dayDefaulted: _drop, ...rest } = ctx.observed;
            ctx.observed = rest;
          }
        } else {
          verdict = saved.verdict;
          current = saved.current;
          afterRollback = saved.afterRollback;
          refusedText = saved.refusedText;
          dateRetryBlocked = Boolean(retried.overlayOpened || retried.locked || ctx.el.readOnly || ctx.el.disabled);
          failedDateRetry = {
            typed: dateRetry.value,
            normalized: deps.normalizeText(ctx.el, dateRetry.value),
            savedCurrent: saved.current
          };
        }
      }
      // #693 有选择提示、整段退回且没出建议的框，点一次看是否打开搜索弹窗。没弹窗仍按原来的联想框处理。
      if (!shown && dialogCandidate && rejected(verdict.reason) && !sequential && !dateCandidate
        && current === previous && !ctx.options.sawOverlay?.() && !ctx.el.readOnly && !ctx.el.disabled) {
        const picked = await scope.ResumeProCustomControls.pickDialog(ctx, typed, host);
        stopped = stop(ctx);
        if (stopped || picked?.reason) return result(false, stopped || picked.reason, ctx);
        if (picked) {
          expected = picked.text;
          await deps.waitTextCommit();
          stopped = stop(ctx);
          if (stopped) return result(false, stopped, ctx);
          verdict = deps.inspectText(ctx.el, expected, true);
          afterRollback = refusedText = false;
        }
      }
      if (!shown && plainInput && (afterRollback || refusedText) && scope.ResumeProCustomControls?.suggest) {
        const picked = await scope.ResumeProCustomControls.suggest(ctx, typed, host, { afterRollback });
        stopped = stop(ctx);
        if (stopped) return result(false, stopped, ctx);
        if (picked.accepted || picked.typed) {
          failedDateRetry = null;
          // 建议里的字和要填的只差大小写、空格、括号时，框里显示的是建议的写法。
          const current = String(ctx.el.value ?? '');
          if (helpers?.normalizeText?.(current) === helpers?.normalizeText?.(expected)) expected = current;
          // 本来就没写上的，第二次只打了字、没点成建议时保留原来的诊断口径。
          const committed = Boolean(picked.accepted || afterRollback) && shows(ctx.el, expected);
          blur(ctx.el);
          await deps.waitTextCommit();
          stopped = stop(ctx);
          if (stopped) return result(false, stopped, ctx);
          ctx.acceptedOnce = committed;
          verdict = deps.inspectText(ctx.el, expected, committed);
        } else if (picked.reason) verdict = { ok: false, reason: picked.reason };
      }
      let left = String(ctx.el.value ?? '');
      // 日期重试失败但框里仍留着重试自己写的字时，按重试前保存的值计算 left 和 after，避免挡掉 #528 或把 after 误记成 other。
      if (failedDateRetry && (left === failedDateRetry.typed
        || left === failedDateRetry.normalized
        || deps.normalizeText(ctx.el, left) === failedDateRetry.normalized)) {
        left = failedDateRetry.savedCurrent;
      }
      let after = rejected(verdict.reason)
        ? (!left.trim() ? 'empty' : left === previous ? 'previous' : 'other') : '';
      // #528 单行纯文本写后被清空，且没有弹层时，给页面一次在 change 前接收 input 的机会。
      const deferChange = ctx.options.prepare && plainInput && verdict.reason === 'value_reverted'
        && !left && !previous && !dateRetryBlocked && !ctx.el.readOnly && !ctx.el.disabled && !stop(ctx)
        && !ctx.options.sawOverlay?.();
      if (!verdict.ok && !shown && rejected(verdict.reason) && (sequential || deferChange)) {
        if (!await deps.runTextLifecycle(ctx.el, typed, sequential, guard, didWrite, {
          beforeBlur: ctx.options.beforeDismiss,
          deferChange
        })) {
          return result(false, stop(ctx) || 'value_changed', ctx);
        }
        const committed = shows(ctx.el, expected);
        await deps.waitTextCommit();
        stopped = stop(ctx);
        if (stopped) return result(false, stopped, ctx);
        verdict = deps.inspectText(ctx.el, expected, committed);
        // 恢复原值之前记下页面留下的。
        after = rejected(verdict.reason) ? leftover(ctx.el, previous) : '';
        left = String(ctx.el.value ?? '');
        // 框里显示的是同一个号码（页面改了格式）时不恢复原值。
        if (!verdict.ok && ['value_not_committed', 'value_reverted'].includes(verdict.reason) && !shows(ctx.el, expected) && guard()) {
          write(ctx.el, previous); deps.dispatchTextInput(ctx.el, previous);
          ctx.el.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }
      // #405 inputmode 是数字的框照原样写了，页面没收下：改写能放心取出的数字（175cm → 175）；
      // 取不出的（10k-15k）只在页面滤掉了数字以外的字时不留滤剩的字（1015），恢复原值，报只能填数字。
      // 页面没有滤字、是别的原因不收的（自己改了格式、整段清空），照原来的原因报，框里的不动。
      // #301 飞书招聘的手机号框：带空格的号码整段不收（框里还是原来的字），也不出提示。整段被退回的手机号框照样改写连续 11 位再试。
      // #717 #718 普通绩点文本框收到「3.8/4.0」后被页面过滤改坏（after=other）或无弹层拒收/报错时，改写绩点部分再试；原样收下时不拆。
      const refused = rejected(verdict.reason) && String(ctx.el.value ?? '') === previous;
      const mobile = !shown && ctx.options.prepare && (verdict.reason === 'validation_not_cleared' || refused)
        ? deps.retryMobile?.(ctx.el, typed, refused) : '';
      const retryNumeric = rejected(verdict.reason) && 'numeric' in prepared
        && (prepared.numeric !== null || droppedNonDigits(left, typed));
      if (!verdict.ok && !shown && ctx.options.prepare && plainInput && prepared.gpaRetry) ctx.options.beforeDismiss?.();
      const retryGpa = !shown && ctx.options.prepare && plainInput && !ctx.el.readOnly && !ctx.el.disabled
        && Boolean(prepared.gpaRetry)
        && ((rejected(verdict.reason) && (after === 'other' || !ctx.options.sawOverlay?.()))
          || (verdict.reason === 'validation_not_cleared' && !ctx.options.sawOverlay?.()));
      const retryValue = mobile || (retryNumeric ? prepared.numeric : retryGpa ? prepared.gpaRetry : undefined);
      if (!verdict.ok && (mobile || retryNumeric || retryGpa) && guard()) {
        if (retryValue === null) {
          if (String(ctx.el.value ?? '') !== previous) {
            write(ctx.el, previous); deps.dispatchTextInput(ctx.el, previous);
            ctx.el.dispatchEvent(new Event('change', { bubbles: true }));
          }
          return result(false, 'format_mismatch', ctx);
        }
        typed = retryValue;
        expected = deps.normalizeText(ctx.el, typed);
        if (!await deps.runTextLifecycle(ctx.el, typed, false, guard, didWrite)) return result(false, stop(ctx) || 'value_changed', ctx);
        const committed = shows(ctx.el, expected);
        await deps.waitTextCommit();
        stopped = stop(ctx);
        if (stopped) return result(false, stopped, ctx);
        verdict = deps.inspectText(ctx.el, expected, committed);
        after = rejected(verdict.reason) ? leftover(ctx.el, previous) : '';
        // 数字也没收下：和逐字重写那条一样恢复原值，不留这次写的。
        if (!verdict.ok && rejected(verdict.reason) && !shows(ctx.el, expected) && String(ctx.el.value ?? '') !== previous && guard()) {
          write(ctx.el, previous); deps.dispatchTextInput(ctx.el, previous);
          ctx.el.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }
      // #301 #417 只读的框写不上：多半是网页自己的选择框（智联的城市、学校、专业，点开是对话框、el-popover 或自制浮层），要在网页里选。
      // 照样先写过了（v-model 绑定的只读框、读输入框值的组件写得上）；写不上的单独报，聚焦时网页打开的收起来。
      if (readonly && !verdict.ok && rejected(verdict.reason)) {
        // 收起之前让宿主记下冒出过弹层（诊断的 overlay=），收起以后它就看不到了。
        if (layersBefore) { ctx.options.beforeDismiss?.(); await scope.ResumeProCustomControls.dismissOpened?.(ctx, layersBefore, host); }
        return result(false, 'readonly_picker', ctx, after ? { after } : {});
      }
      // 页面还提示无效的也留着复核：提示可能要等后面的字段填完才消（开始 / 结束时间）。
      if (verdict.ok || verdict.reason === 'validation_not_cleared') checks.set(ctx.el, { ctx, previous,
        accepted: () => dateRetried ? matchesRetriedDate(ctx.el, expected, value) : shows(ctx.el, expected),
        inspect: () => {
          if (!dateRetried) return deps.inspectText(ctx.el, expected, true);
          const shownNow = String(ctx.el.value ?? '');
          if (!matchesRetriedDate(ctx.el, expected, value)) return { ok: false, reason: 'value_reverted' };
          return deps.inspectText(ctx.el, shownNow, true);
        } });
      return result(verdict.ok, verdict.reason, ctx, after ? { after } : {});
    }

    // 联想框按文本框填完：建议框常常还开着，或打字后稍后才弹出（#299 51job），会挡住后面的字段。
    // 给这个框发一个 Tab 键收起它（不点页面，焦点也不动），再按文本框核对一次。
    // Element's autocomplete closes its suggestions on Tab (Element UI 2 and Element Plus alike).
    // The key starts at the box being filled and bubbles like a real one: Element UI 2 listens on the
    // wrapper around the box. Unlike a real Tab it moves no focus and types nothing.
    function pressTab(el) {
      const ViewKeyboardEvent = el.ownerDocument?.defaultView?.KeyboardEvent || (typeof KeyboardEvent === 'function' ? KeyboardEvent : null);
      if (!ViewKeyboardEvent) return;
      el.dispatchEvent(new ViewKeyboardEvent('keydown', { key: 'Tab', code: 'Tab', keyCode: 9, which: 9, bubbles: true, cancelable: true }));
    }
    // rc-picker closes when its input loses focus to somewhere outside the picker, and commits
    // nothing when the text did not change. Not Esc: it bubbles to an AntD Modal around the
    // form, which closes on Esc and drops whatever was typed in it. When the page has no focus
    // (一键填写 clicked in the side panel) blur() moves focus without any event, so the
    // focusout React listens for is sent here.
    function leavePicker(el) {
      let left = false;
      const seen = () => { left = true; };
      el.addEventListener('focusout', seen, true);
      try { blur(el); } finally { el.removeEventListener('focusout', seen, true); }
      const View = el.ownerDocument?.defaultView;
      if (!left && View?.FocusEvent && el.ownerDocument.activeElement !== el) el.dispatchEvent(new View.FocusEvent('focusout', { bubbles: true }));
    }

    async function freeText(ctx, value, shown) {
      const typed = await text(ctx, value, shown);
      // Only a filled box gets its suggestions closed; after a failure the page is left alone.
      if (!typed.ok || !ctx.el?.isConnected || stop(ctx)) return typed;
      pressTab(ctx.el);
      const saved = checks.get(ctx.el);
      if (!saved) return typed;
      const again = await verify(ctx, saved.accepted, saved.inspect);
      if (!again.ok && again.reason !== 'validation_not_cleared') checks.delete(ctx.el);
      return again;
    }

    async function operate(target, desiredValue, options = {}) {
      if (target?.recipeOp && !options.skipRecipeOp && scope.ResumeProControlFallback) {
        const el = target?.kind === 'element' ? target.element : target;
        const preValue = isInput(el) || isA(el, 'HTMLTextAreaElement') ? String(el.value ?? '') : null;
        const preText = preValue === null && el && typeof el.textContent === 'string' ? String(el.textContent) : null;
        let replayWrote = false;
        const replayed = await operateFallback(target, desiredValue, {
          ...options,
          recipeOp: target.recipeOp,
          onWrite: () => { replayWrote = true; }
        });
        // 配方回放遇到 validation_not_cleared（例如开始/结束时间联动校验尚未消掉）时，有意与普通填写
        // （text()/operate() 保留已写值并挂入 content.js 的 invalidControls）保持一致：不撤回也不退回普通填写，
        // 留给结束前 recheckVerifiedControls() 复查；复查仍不通过再照实报 validation_not_cleared。
        if (replayed.ok || ['cancelled', 'value_changed', 'validation_not_cleared'].includes(replayed.reason)) {
          if (replayWrote) options.onWrite?.();
          return replayed;
        }
        // #677 CodeRabbit 2：只有回放干净恢复到操作前状态、没有遗留已提交变动时，才退回普通填写；否则如实报失败。
        const connected = Boolean(el && el.isConnected !== false);
        const restored = connected && (preValue !== null ? String(el.value ?? '') === preValue
          : preText !== null ? String(el.textContent ?? '') === preText : true);
        if (!restored || replayed.observed?.unrecoveredWrite || replayed.observed?.partialCommit) {
          if (replayWrote) options.onWrite?.();
          return { ...replayed, observed: { ...replayed.observed, replayUnrecovered: true } };
        }
        return operate(target, desiredValue, { ...options, skipRecipeOp: true });
      }
      const el = target?.kind === 'element' ? target.element : target;
      const nodes = target?.kind === 'radio' ? target.elements || [] : el ? [el] : [];
      // PR1 accepts the shared hint contract for future adapters. Native types and
      // the actual AntD panel remain authoritative; hints cannot prescribe actions.
      const ctx = { el: nodes[0], nodes, entry: target, options, hints: cleanHints(options.hints), kind: kindOf(target, el), wrote: false, userEdited: false };
      // #301 换了前缀的 antd：操作开始时按页面现在的样子重看前缀，见 antd-prefix.js。
      scope.ResumeProAntdPrefix?.prefixes(ctx.el, { fresh: true });
      // #269 自制单选组：选项是 div（北森 phoenix-radio），没有 input。
      ctx.customRadio = ctx.kind === 'radio' && nodes.length > 0 && nodes.every(node => !isInput(node));
      if (ctx.customRadio && !scope.ResumeProCustomControls) return result(false, 'unsupported_control', ctx);
      ctx.startedEditable = isInput(ctx.el) && !ctx.el.readOnly;
      const custom = ['custom-select', 'cascader'].includes(ctx.kind);
      if (!KINDS.has(ctx.kind) || (custom && !scope.ResumeProCustomControls)) return result(false, 'unsupported_control', ctx);
      if (custom) ctx.nodes = Array.from(new Set([...nodes, scope.ResumeProCustomControls.describe(ctx.entry).root].filter(Boolean)));
      if (ctx.el && typeof ctx.el === 'object') checks.delete(ctx.el);
      const refused = stop(ctx, true);
      if (refused) return result(false, refused, ctx);
      const track = event => {
        if (!event.isTrusted || ctx.activating) return;
        if (custom && event.currentTarget === ctx.el.ownerDocument
          && !ctx.entry.root?.contains(event.target) && !ctx.el.contains(event.target) && !ctx.popup?.contains(event.target)) return;
        ctx.userEdited = true;
      };
      const watched = custom ? Array.from(new Set([...nodes, ctx.entry.root].filter(Boolean))) : nodes;
      if (custom && ctx.el.ownerDocument) watched.push(ctx.el.ownerDocument);
      for (const node of watched) for (const type of ['input', 'change', 'keydown', 'pointerdown']) node.addEventListener?.(type, track, true);
      try {
        const scrollControl = ctx.entry?.pickerType === 'boss' || custom;
        if (scrollControl) {
          const anchor = (custom ? scope.ResumeProCustomControls.describe(ctx.entry)?.root : null) || ctx.el;
          const elRect = ctx.el.getBoundingClientRect?.();
          const anchorRect = anchor && anchor !== ctx.el ? anchor.getBoundingClientRect?.() : null;
          const hasBox = r => Boolean(r && r.width > 2 && r.height > 2);
          const hasAnyRect = r => Boolean(r && (r.width > 0 || r.height > 0 || r.top !== 0 || r.bottom !== 0 || r.left !== 0 || r.right !== 0));
          const preferAnchor = !hasBox(elRect) && hasBox(anchorRect);
          const rect = preferAnchor ? anchorRect : (hasAnyRect(elRect) ? elRect : anchorRect);
          const view = ctx.el.ownerDocument?.defaultView;
          if (rect && view && (rect.top < 0 || rect.bottom > view.innerHeight || rect.left < 0 || rect.right > view.innerWidth)) {
            const offscreen = r => Boolean(r && (r.top < 0 || r.bottom > view.innerHeight || r.left < 0 || r.right > view.innerWidth));
            const scrollTarget = preferAnchor
              ? (typeof anchor.scrollIntoView === 'function' ? anchor : ctx.el)
              : (offscreen(elRect) && typeof ctx.el.scrollIntoView === 'function' ? ctx.el
                : typeof anchor?.scrollIntoView === 'function' ? anchor : ctx.el);
            scrollTarget?.scrollIntoView?.({ block: 'center', inline: 'nearest', behavior: 'instant' });
            await delay(0);
          }
        }
        if (['text', 'textarea'].includes(ctx.kind) && !['range', 'color'].includes(ctx.el.type)) return await text(ctx, desiredValue);
        const direct = ['week', 'range', 'color'].includes(ctx.el.type);
        if (ctx.kind === 'date' && ctx.entry.pickerType === 'antd' && ctx.el.ownerDocument) {
          const doc = ctx.el.ownerDocument;
          ctx.popupsBefore = new Set(Array.from(doc.querySelectorAll(antd(doc, '.ant-picker-dropdown'))).filter(visible));
          ctx.alreadyOpen = doc.activeElement === ctx.el && ctx.popupsBefore.size === 1;
        }
        // 聚焦之前记下看得见的弹层（见 custom-controls.js 的 shownLayers）：有的下拉、日历一聚焦就展开，聚焦后再记就把它算成了原有的。
        // 只读日期框、iView 与 Fusion 日期选择器也走 custom-controls 的弹层路径，弹层可能在聚焦时就打开。
        if (custom || (ctx.kind === 'date' && (ctx.el?.readOnly || ['iview', 'fusion'].includes(ctx.entry.pickerType)))) ctx.popupsBeforeFocus = scope.ResumeProCustomControls?.visiblePopups?.(ctx.entry, visible) || null;
        // #717 可输入的单框和 #429 区间一样，确定要写才聚焦，免得遇到「至今」也打开日历。
        if (!direct && !(ctx.kind === 'date' && (editablePicker(ctx) || rangeBoxes(ctx) || ['boss', 'period', 'fusion'].includes(ctx.entry.pickerType)))) focus(ctx.el);
        await delay(0);
        const afterFocus = stop(ctx, true);
        if (afterFocus) return result(false, afterFocus, ctx);
        let accepted, typedDate = false, picker, antdRadio = null;
        if (custom) {
          const outcome = await scope.ResumeProCustomControls.run(ctx, desiredValue, host);
          const linked = outcome.reason === 'no_option_match' && ctx.observed?.popupRole === 'calendar'
            && isPresentTarget(ctx, desiredValue) ? activatePresentCheckbox(ctx, watched, track) : null;
          if (linked?.reason) return result(false, linked.reason, ctx);
          if (linked?.accepted) {
            accepted = linked.accepted;
          } else {
            // #269 联想输入框（智联学校名称 el-autocomplete）：本来就允许直接输入，建议里没有时按文本框填写并核对。
            // 点了建议、组件没标出选中状态，但框里已经是要填的字（#299）：不算没选上，按文本框核对。
            if (outcome.reason && scope.ResumeProCustomControls.acceptsFreeText(ctx) && !stop(ctx)) {
              const shown = outcome.reason === 'selection_not_committed' && Boolean(deps.normalizeText)
                && String(ctx.el.value ?? '') === deps.normalizeText(ctx.el, desiredValue);
              if (shown || ['no_option_match', 'options_not_rendered', 'options_timeout'].includes(outcome.reason)) return await freeText(ctx, desiredValue, shown);
            }
            if (outcome.reason) return result(false, outcome.reason, ctx);
            accepted = outcome.accepted;
            typedDate = Boolean(outcome.typedDate);
            // 联想框里打过字：随后才到的建议会再弹出来挡住后面的字段，发一个 Tab 收起（Element 收到后不再显示建议）。
            if (outcome.closeSuggestions) pressTab(ctx.el);
            if (outcome.dayDefaulted) ctx.observed = { ...ctx.observed, dayDefaulted: true };
          }
        } else if (ctx.kind === 'radio' && ctx.customRadio) {
          const custom = scope.ResumeProCustomControls;
          const text = node => String(node.textContent || '').replace(/\s+/g, ' ').trim();
          const disabled = node => node.getAttribute('aria-disabled') === 'true' || /(?:^|[-_])disabled$/i.test(String(node.className || ''))
            || Boolean(node.querySelector('[aria-disabled="true"]'));
          const list = nodes.map(node => ({ value: text(node), text: text(node), disabled: disabled(node) }));
          const index = choiceIndex(ctx, list, desiredValue);
          const chosen = nodes[index];
          if (!chosen) return result(false, 'no_option_match', ctx);
          if (!custom.isChecked(chosen)) { const reason = click(custom.optionTarget(chosen), ctx, true); if (reason) return result(false, reason, ctx); }
          // 只认组件自己标出的选中状态（--checked、aria-checked），并且组里只有这一项选中。
          accepted = () => chosen.isConnected && custom.isChecked(chosen) && nodes.every(node => node === chosen || !custom.isChecked(node));
        } else if (ctx.kind === 'radio') {
          const list = nodes.map(node => ({value:node.value,text:deps.radioLabel?.(node) || node.value,disabled:node.disabled}));
          const index = choiceIndex(ctx, list, desiredValue);
          const chosen = nodes[index];
          if (!chosen) return result(false, 'no_option_match', ctx);
          const chosenWrapper = antdRadioWrapper(chosen);
          if (chosenWrapper) {
            const siblings = nodes.filter(node => node !== chosen);
            const wrappers = nodes.map(node => antdRadioWrapper(node));
            const siblingChecked = () => siblings.some(node => Boolean(node.checked));
            const soleWrapperChecked = () => isAntdRadioWrapperChecked(chosenWrapper)
              && !siblingChecked()
              && wrappers.every((wrapper, idx) => nodes[idx] === chosen || !wrapper || !isAntdRadioWrapperChecked(wrapper));
            accepted = () => chosen.isConnected && ((chosen.checked === true && !siblingChecked()) || soleWrapperChecked());
            if (!accepted()) {
              const siblingsBefore = siblings.map(node => {
                const wrapper = antdRadioWrapper(node);
                return { checked: Boolean(node.checked), wrapperChecked: Boolean(wrapper && isAntdRadioWrapperChecked(wrapper)) };
              });
              const doc = chosen.ownerDocument;
              const prefix = antdRadioPrefix(chosenWrapper);
              const dialogsBefore = visibleModalDialogs(doc, chosen, prefix);
              const first = clickWithPreventedCheck(chosen, ctx, true);
              if (first.reason) return result(false, first.reason, ctx);
              if (first.defaultPrevented) ctx.observed = { ...ctx.observed, defaultPrevented: true };
              const groupRoot = chosenWrapper.closest(antd(chosenWrapper, '.ant-radio-group')) || chosenWrapper.parentElement || chosen.parentElement || chosen;
              antdRadio = { chosen, chosenWrapper, siblings, siblingsBefore, doc, dialogsBefore, prefix, groupRoot, startedAt: now() };
            }
          } else {
            const reason = click(chosen, ctx, true); if (reason) return result(false, reason, ctx);
            // A controlled component may reject activation. Never force checked after
            // its handler restored state: DOM assignment would create a false success.
            accepted = () => chosen.checked === true;
          }
        } else if (ctx.kind === 'checkbox') {
          const value = String(desiredValue).trim().toLowerCase();
          if (!['true', 'false', '1', '0', '是', '否'].includes(value)) return result(false, 'no_option_match', ctx);
          const checked = ['true', '1', '是'].includes(value);
          if (Boolean(ctx.el.checked) !== checked) { const reason = click(ctx.el, ctx, true); if (reason) return result(false, reason, ctx); }
          accepted = () => Boolean(ctx.el.checked) === checked;
        } else if (ctx.kind === 'native-select' && ctx.el.multiple) {
          // #429 原生多选：要选的几项（splitMultipleValues，整段正好是一个选项时不拆）各对一项，有一项对不上就都不动；选中的正好是这几项。
          const options = Array.from(ctx.el.options).map(option => ({ value: option.value, text: option.text, disabled: option.disabled }));
          const parts = helpers?.splitMultipleValues?.(desiredValue, options) ?? [String(desiredValue ?? '').trim()].filter(Boolean);
          const indexes = parts.map(part => helpers?.findSelectOptionIndex?.(options, part, isEnglishLevel(ctx)) ?? -1);
          if (!parts.length || indexes.some(index => index < 0)) return result(false, 'no_option_match', ctx);
          const wanted = new Set(indexes);
          markWrite(ctx);
          Array.from(ctx.el.options).forEach((option, index) => { option.selected = wanted.has(index); });
          input(ctx.el);
          const texts = Array.from(wanted, index => ctx.el.options[index].text);
          accepted = () => Array.from(ctx.el.options).every((option, index) => option.selected === wanted.has(index))
            && Array.from(wanted).every((index, at) => ctx.el.options[index]?.text === texts[at]);
        } else if (ctx.kind === 'native-select') {
          const list = Array.from(ctx.el.options).map(option => ({value:option.value,text:option.text,disabled:option.disabled}));
          const index = choiceIndex(ctx, list, desiredValue);
          if (index < 0) return result(false, 'no_option_match', ctx);
          const chosenValue = ctx.el.options[index].value;
          const chosenText = ctx.el.options[index].text;
          write(ctx.el, chosenValue, ctx); ctx.el.selectedIndex = index; input(ctx.el);
          accepted = () => ctx.el.selectedIndex === index && ctx.el.options[index]?.value === chosenValue && ctx.el.options[index]?.text === chosenText;
        } else if (ctx.kind === 'date') {
          const date = await operateDate(ctx, desiredValue);
          if (date.typeText) return await text(ctx, desiredValue);
          const linked = date.reason === 'no_option_match' && isPresentTarget(ctx, desiredValue)
            ? activatePresentCheckbox(ctx, watched, track) : null;
          if (linked?.reason) return result(false, linked.reason, ctx);
          if (linked?.accepted) {
            accepted = linked.accepted;
          } else {
            if (date.reason) return result(false, date.reason, ctx, date.observed);
            typedDate = Boolean(date.typedDate);
            picker = date.picker;
            if (date.dayDefaulted) ctx.observed = { ...ctx.observed, dayDefaulted: true };
            accepted = date.accepted || (() => {
              const display = String(ctx.el.value ?? '');
              // The real Liepin picker displays YYYY年MM月 after calendar commit.
              // Compare the actual panel's date precision, preserving its display format.
              const canonical = date.mode === 'year' ? display.match(/^\s*(\d{4})(?:年)?\s*$/)?.[1]
                : date.mode ? helpers?.normalizeDateValue?.(display, date.mode) : display;
              return canonical === date.expected;
            });
          }
        } else if (ctx.kind === 'contenteditable') {
          const expected = String(desiredValue ?? ''); markWrite(ctx); ctx.el.textContent = expected;
          ctx.el.dispatchEvent(new Event('input', { bubbles: true })); accepted = () => ctx.el.textContent === expected;
        } else {
          const expected = String(desiredValue ?? ''); write(ctx.el, expected, ctx); input(ctx.el);
          accepted = () => ctx.el.value === expected;
        }
        const inspect = ctx.presentCheckbox && deps.inspectText
          ? () => {
              const hostEl = ctx.el?.isConnected && !ctx.el.disabled ? ctx.el : ctx.presentCheckbox;
              return deps.inspectText(hostEl, String(hostEl.value ?? ''), true);
            }
          : ['date', 'custom-select', 'cascader'].includes(ctx.kind) && !direct && deps.inspectText
            ? () => deps.inspectText(ctx.el, String(ctx.el.value ?? ''), true) : null;
        const antdRadioPhaseWait = (isFallback = false) => {
          const configured = customAntdRadioWaitMs();
          if (configured != null) return Math.max(0, Number(configured) || 0);
          const budget = Math.max(timeoutMs, settleMs() + 100);
          if (!isFallback) return Math.min(ANTD_RADIO_WAIT_MS, Math.max(settleMs(), Math.floor((budget - settleMs()) / 2)));
          const elapsed = now() - antdRadio.startedAt;
          return Math.min(ANTD_RADIO_WAIT_MS, Math.max(0, budget - elapsed - settleMs()));
        };
        const verifyWritten = (isRadioFallback = false) => {
          ctx.acceptedOnce = Boolean(accepted());
          // #717 Element UI 2 单框按 Tab 才会提交并收起，单独失焦可能还显示着没收下的字。
          if (picker && !ctx.noCalendarTyping && editablePicker(ctx)) {
            const stopped = stop(ctx, true);
            if (stopped) return result(false, stopped, ctx);
            pressTab(ctx.el);
          }
          if (!direct) {
            if (ctx.presentCheckbox) {
              if (ctx.el?.isConnected && !ctx.el.disabled) blur(ctx.el);
              if (ctx.presentCheckbox.isConnected) blur(ctx.presentCheckbox);
            } else if (antdRadio) {
              if (ctx.el?.isConnected) blur(ctx.el);
              if (antdRadio.chosen !== ctx.el && antdRadio.chosen?.isConnected) blur(antdRadio.chosen);
            } else {
              blur(ctx.el);
            }
          }
          return antdRadio ? verifyAntdRadio(ctx, accepted, antdRadio.groupRoot, antdRadioPhaseWait(isRadioFallback)) : verify(ctx, accepted, inspect);
        };
        let verified = await verifyWritten();
        // #786 AntD 受控单选：首次点 input 后若在等待窗口内未提交，且同组其余选项无变化、页面未弹出新对话框，
        // 仅在 label 唯一绑定该 input 时补点一次内层文本 span（或 Radio.Button 文本直出时的 label 自身）。绝不直接写 chosen.checked。
        if (antdRadio && !verified.ok && ['value_not_committed', 'value_reverted'].includes(verified.reason)
          && !stop(ctx, true) && !antdRadio.chosen.disabled && !isAntdRadioWrapperDisabled(antdRadio.chosenWrapper)) {
          const siblingsUnchanged = antdRadio.siblings.every((node, idx) => {
            const wrapper = antdRadioWrapper(node);
            return Boolean(node.checked) === antdRadio.siblingsBefore[idx].checked
              && Boolean(wrapper && isAntdRadioWrapperChecked(wrapper)) === antdRadio.siblingsBefore[idx].wrapperChecked;
          });
          const noNewDialog = !hasNewModalDialog(antdRadio.doc, antdRadio.dialogsBefore, antdRadio.chosen, antdRadio.prefix);
          const fallbackTarget = siblingsUnchanged && noNewDialog ? findAntdRadioFallbackTarget(antdRadio.chosenWrapper, antdRadio.chosen) : null;
          if (fallbackTarget) {
            const fallback = clickWithPreventedCheck(fallbackTarget, ctx, true);
            if (fallback.reason) return result(false, fallback.reason, ctx);
            if (fallback.defaultPrevented) ctx.observed = { ...ctx.observed, defaultPrevented: true };
            verified = await verifyWritten(true);
          }
        }
        // #717 组件在 change 时就清空，或失焦才退回：换一次年月 / 年月日，仍不收就点日历格子。
        const rejected = () => picker?.alternate && editablePicker(ctx)
          && ['value_reverted', 'value_not_committed'].includes(verified.reason);
        if (rejected()) {
          const reason = await typePickerDate(ctx, picker.alternate);
          if (reason) return result(false, reason, ctx);
          verified = await verifyWritten();
        }
        // 日历自带输入框回车后失焦又把值改回（#366 北森）：改按逐级点选年、月、日再试一次。
        const calendarReverted = typedDate && verified.reason === 'value_reverted' && ctx.observed?.popupRole === 'calendar';
        if ((calendarReverted || rejected()) && !ctx.noCalendarTyping && scope.ResumeProCustomControls?.run) {
          const before = stop(ctx, true);
          if (before) return result(false, before, ctx);
          ctx.noCalendarTyping = true;
          ctx.popupsBeforeFocus = scope.ResumeProCustomControls?.visiblePopups?.(ctx.entry, visible) || null;
          focus(ctx.el);
          await delay(0);
          const stopped = stop(ctx, true);
          if (stopped) return result(false, stopped, ctx);
          if (picker && !editablePicker(ctx)) return verified;
          const retry = await scope.ResumeProCustomControls.run(ctx, picker?.raw ?? desiredValue, host);
          const afterRetry = stop(ctx, true);
          if (afterRetry) return result(false, afterRetry, ctx);
          if (retry.reason) return verified;
          if (!picker) {
            accepted = retry.accepted;
            if (retry.dayDefaulted) ctx.observed = { ...ctx.observed, dayDefaulted: true };
          }
          verified = await verifyWritten();
        }
        if (verified.ok || verified.reason === 'validation_not_cleared') {
          if (picker?.monthOnly && dateParts(ctx.el.value)?.d) {
            ctx.observed = { ...ctx.observed, dayDefaulted: true };
            verified.observed.dayDefaulted = true;
          }
          if (ctx.presentCheckbox) {
            ctx.observed = { ...ctx.observed, presentCheckbox: true };
            verified.observed.presentCheckbox = true;
          }
          checks.set(ctx.el, { ctx, accepted, inspect });
        }
        return verified;
      } catch {
        // Page exceptions are untrusted and can contain resume data. Only a fixed code escapes.
        return result(false, stop(ctx) || 'operation_failed', ctx);
      } finally {
        for (const node of watched) for (const type of ['input', 'change', 'keydown', 'pointerdown']) node.removeEventListener?.(type, track, true);
      }
    }

    // 题目和占位提示：一段起止取哪一头看它们（见 ai-helpers.js 的 rangeDateValue）。
    const dateHint = ctx => [ctx.entry?.binding?.label, ctx.el?.getAttribute?.('placeholder'), ctx.el?.getAttribute?.('aria-label')].filter(Boolean).join(' ');
    const presentHint = ctx => {
      const base = dateHint(ctx);
      if (helpers?.spanSide?.(base)) return base;
      const part = ctx.entry?.binding?.rangePart || ctx.entry?.rangePart || '';
      return part ? `${base} ${part}`.trim() : base;
    };
    const isEndDateTarget = ctx => {
      const rangePart = ctx.entry?.binding?.rangePart || ctx.entry?.rangePart || '';
      if (rangePart === '开始') return false;
      if (rangePart === '结束') return true;
      const field = {
        label: ctx.entry?.binding?.label || '',
        placeholder: ctx.el?.getAttribute?.('placeholder') || '',
        ariaLabel: ctx.el?.getAttribute?.('aria-label') || '',
        name: ctx.el?.getAttribute?.('name') || '',
        idAttr: ctx.el?.getAttribute?.('id') || ''
      };
      if (helpers?.askedSpanSide) return helpers.askedSpanSide(field) === 'end';
      return helpers?.spanSide?.(dateHint(ctx)) === 'end';
    };
    const isPresentTarget = (ctx, raw) => {
      const value = helpers?.rangeDateValue?.(raw, presentHint(ctx)) ?? raw;
      return Boolean(helpers?.isPresentDate?.(value));
    };
    function checkboxVisible(el) {
      if (visible(el)) return true;
      if (!el || el.hidden || el.isConnected === false) return false;
      const css = el.ownerDocument?.defaultView?.getComputedStyle?.(el);
      if (css && (css.display === 'none' || css.visibility === 'hidden')) return false;
      const label = el.closest?.('label');
      return Boolean(label && visible(label)
        && !Array.from(label.querySelectorAll?.('input, select, textarea') || []).some(other => other !== el));
    }
    function isDisabledCheckbox(el) {
      return Boolean(el.disabled || el.matches?.(':disabled') || el.closest?.('[aria-disabled="true"]'));
    }
    function isRelevantControl(el) {
      if (!el || el.isConnected === false) return false;
      if (isInput(el)) {
        const type = String(el.type || 'text').toLowerCase();
        if (PRESENT_NON_CONTROL_TYPES.has(type)) return false;
        if (type === 'checkbox') return checkboxVisible(el);
      }
      return visible(el);
    }
    function isPresentCheckbox(el, scopeNode) {
      if (!isInput(el) || String(el.type || '').toLowerCase() !== 'checkbox') return false;
      if ([el.getAttribute?.('aria-label'), el.getAttribute?.('title')].some(t => PRESENT_TOGGLE.test(squashText(t)))) return true;
      const wrapping = el.closest?.('label');
      if (wrapping) {
        const others = Array.from(wrapping.querySelectorAll?.(PRESENT_CONTROL_SELECTOR) || []).filter(c => c !== el && isRelevantControl(c));
        if (!others.length) {
          const labelText = squashText(wrapping.textContent);
          if (labelText) return PRESENT_TOGGLE.test(labelText);
        }
      }
      const explicitLabels = Array.from(el.labels || []).filter(lbl => lbl !== wrapping);
      if (explicitLabels.length) {
        const texts = explicitLabels.map(lbl => squashText(lbl.textContent)).filter(Boolean);
        if (texts.length) return texts.some(text => PRESENT_TOGGLE.test(text));
      }
      let node = el.parentElement;
      for (let d = 0; node && node !== scopeNode?.parentElement && d < 2; d += 1, node = node.parentElement) {
        if (['FORM', 'BODY', 'HTML'].includes(node.tagName)) break;
        const others = Array.from(node.querySelectorAll?.(PRESENT_CONTROL_SELECTOR) || []).filter(c => c !== el && isRelevantControl(c));
        if (others.length) break;
        const holderText = squashText(node.textContent);
        if (holderText) return PRESENT_TOGGLE.test(holderText);
      }
      for (const sib of [el.nextSibling, el.nextElementSibling]) {
        if (!sib) continue;
        if (sib.nodeType === 3) {
          const text = squashText(sib.data);
          if (text) return PRESENT_TOGGLE.test(text);
        } else if (sib.nodeType === 1) {
          if (sib.matches?.(PRESENT_CONTROL_SELECTOR) || sib.querySelector?.(PRESENT_CONTROL_SELECTOR)) break;
          const text = squashText(sib.textContent);
          if (text) return PRESENT_TOGGLE.test(text);
        }
      }
      return false;
    }
    function isDateLikeControl(el, ctx) {
      if (el === ctx.el || ctx.nodes.includes(el) || ctx.entry?.root?.contains?.(el)) return true;
      if (!isInput(el) && el.getAttribute?.('role') !== 'combobox') return false;
      if (isInput(el)) {
        const type = String(el.type || 'text').toLowerCase();
        if (PRESENT_DATE_TYPES.has(type)) return true;
        if (!['text', 'search'].includes(type)) return false;
      }
      if (el.closest?.(antd(el, PRESENT_DATE_PICKER_SELECTOR))
        || el.closest?.(antd(el, PRESENT_EXTRA_DATE_SELECTOR))) return true;
      const ownHint = [el.getAttribute?.('placeholder'), el.getAttribute?.('aria-label'), el.getAttribute?.('name'), el.getAttribute?.('id')].filter(Boolean).join(' ');
      if (ownHint && PRESENT_DATE_HINT.test(ownHint) && !PRESENT_NON_DATE_HINT.test(ownHint)) return true;
      const item = el.closest?.('.form-item, .el-form-item, .ant-form-item, label');
      if (item && !item.contains(ctx.el)) {
        const titleEl = item.querySelector?.('.form-item__title, .el-form-item__label, .ant-form-item-label, label');
        const title = squashText(titleEl ? titleEl.textContent : item.textContent);
        if (title && title.length <= 40 && PRESENT_DATE_HINT.test(title) && !PRESENT_NON_DATE_HINT.test(title)) return true;
      }
      return false;
    }
    function isOtherEndDate(el, ctx) {
      if (el === ctx.el || ctx.nodes.includes(el) || ctx.entry?.root?.contains?.(el)) return false;
      const item = el.closest?.('.form-item, .el-form-item, .ant-form-item, label');
      const titleEl = item && !item.contains(ctx.el)
        ? item.querySelector?.('.form-item__title, .el-form-item__label, .ant-form-item-label, label') || item
        : null;
      const field = {
        label: titleEl ? squashText(titleEl.textContent) : '',
        placeholder: el.getAttribute?.('placeholder') || '',
        ariaLabel: el.getAttribute?.('aria-label') || '',
        name: el.getAttribute?.('name') || '',
        idAttr: el.getAttribute?.('id') || ''
      };
      return helpers?.askedSpanSide ? helpers.askedSpanSide(field) === 'end'
        : helpers?.spanSide?.(Object.values(field).join(' ')) === 'end';
    }
    // #301 向上查找同组唯一可见且未禁用的「至今」复选框：最多 8 层，不越过 form/body，
    // 容器内仅含日期控件与「至今」复选框、不含其他无关非日期控件。
    function findPresentCheckbox(ctx) {
      const el = ctx.el;
      if (!el?.parentElement) return null;
      const ownForm = el.form || el.closest?.('form') || null;
      for (let node = el.parentElement, depth = 0;
        node && depth < MAX_PRESENT_SCOPE_DEPTH && !['BODY', 'HTML'].includes(node.tagName);
        node = node.parentElement, depth += 1) {
        if (ownForm && !ownForm.contains(node)) break;
        if (node.querySelector?.('[role="radiogroup"]')) break;
        const inside = Array.from(node.querySelectorAll?.(PRESENT_CONTROL_SELECTOR) || []).filter(isRelevantControl);
        let valid = true;
        const present = [];
        const dateRoots = new Set();
        for (const control of inside) {
          const controlForm = control.form || control.closest?.('form') || null;
          if (controlForm !== ownForm) { valid = false; break; }
          if (isPresentCheckbox(control, node)) {
            present.push(control);
            continue;
          }
          if (!isDateLikeControl(control, ctx) || isOtherEndDate(control, ctx)) {
            valid = false;
            break;
          }
          const root = control.closest?.(antd(control, PRESENT_DATE_PICKER_SELECTOR))
            || control.closest?.(antd(control, PRESENT_EXTRA_DATE_SELECTOR))
            || control.closest?.('.phoenix-select')
            || (ctx.entry?.root?.contains?.(control) ? ctx.entry.root : control);
          dateRoots.add(root);
        }
        if (!valid || dateRoots.size > 2) break;
        if (present.length > 0) return present.length === 1 && !isDisabledCheckbox(present[0]) ? present[0] : null;
        if (node.tagName === 'FORM') break;
      }
      return null;
    }
    function activatePresentCheckbox(ctx, watched, track) {
      if (!isEndDateTarget(ctx)) return null;
      const checkbox = findPresentCheckbox(ctx);
      if (!checkbox) return null;
      if (!checkbox.isConnected) return { reason: 'element_disconnected' };
      if (isDisabledCheckbox(checkbox)) return { reason: 'control_disabled' };
      const before = stop(ctx, true);
      if (before) return { reason: before };
      if (checkbox.checked) {
        const shown = String(ctx.el.value ?? '').trim();
        const selectedTexts = ctx.kind === 'custom-select' ? scope.ResumeProCustomControls?.readSelection?.(ctx.entry)?.texts || [] : [];
        if ((shown && !helpers?.isPresentDate?.(shown))
          || selectedTexts.some(t => String(t ?? '').trim() && !helpers?.isPresentDate?.(t))) {
          return { reason: 'no_option_match' };
        }
      }
      if (!watched.includes(checkbox)) {
        watched.push(checkbox);
        for (const type of ['input', 'change', 'keydown', 'pointerdown']) checkbox.addEventListener?.(type, track, true);
      }
      ctx.presentCheckbox = checkbox;
      ctx.options.onPresentCheckbox?.(checkbox);
      if (!checkbox.checked) {
        const reason = click(checkbox, ctx, true);
        if (reason) return { reason };
      }
      return { accepted: () => Boolean(checkbox.isConnected && checkbox.checked === true) };
    }
    const editablePicker = ctx => ctx.startedEditable && !ctx.el.readOnly && ['text', 'search'].includes(ctx.el.type)
      && ['element', 'generic'].includes(ctx.entry.pickerType);
    async function operateDate(ctx, raw) {
      if (ctx.entry.pickerType === 'boss') return await scope.ResumeProCustomControls?.pickBossDate?.(ctx, raw, host)
        || { reason: 'unsupported_control' };
      // #301 小米的年月区间（标签 + 年份 / 月份两列面板），见 custom-controls.js 的 pickPeriod。
      if (ctx.entry.pickerType === 'period') return await scope.ResumeProCustomControls?.pickPeriod?.(ctx, raw, host)
        || { reason: 'unsupported_control' };
      const boxes = rangeBoxes(ctx);
      const ranged = boxes ? await operateRange(ctx, raw, boxes) : null;
      if (ranged && !ranged.single) return ranged;
      // 照原来只填这一个框：和原来一样先聚焦（区间的框进来时没有聚焦，见 operate）。
      if (ranged?.single && !editablePicker(ctx)) focus(ctx.el);
      // #301 日期题收到一段起止（「2019.09-2023.06」）：题目写明开始还是结束时取那一头，各种日期控件都一样。
      raw = helpers?.rangeDateValue?.(raw, dateHint(ctx)) ?? raw;
      if (['date', 'month', 'datetime-local', 'time', 'week'].includes(ctx.el.type)) {
        const expected = helpers?.normalizeDateValue?.(raw, ctx.el.type) ?? String(raw ?? '');
        const ok = ctx.el.type === 'date' ? /^\d{4}-\d{2}-\d{2}$/.test(expected) && Boolean(dateParts(expected)?.d)
          : ctx.el.type === 'month' ? /^\d{4}-\d{2}$/.test(expected) && Boolean(dateParts(expected))
          : ctx.el.type === 'datetime-local' ? /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(expected) && Boolean(dateParts(expected.slice(0, 10))?.d)
          : ctx.el.type === 'time' ? /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(expected)
          : validIsoWeek(expected);
        if (!ok) return { reason: 'invalid_date' };
        write(ctx.el, expected, ctx); input(ctx.el); return { expected };
      }
      // An AntD picker often starts readonly, then opens an editable input. Writing
      // that input does not commit rc-picker state; choose an actual calendar cell.
      if (ctx.entry.pickerType === 'antd') {
        if (isPresentTarget(ctx, raw) && isEndDateTarget(ctx) && findPresentCheckbox(ctx)) return { reason: 'no_option_match' };
        return await antDate(ctx, raw);
      }
      if (ctx.entry.pickerType === 'jiandaoyun') {
        if (isPresentTarget(ctx, raw) && isEndDateTarget(ctx) && findPresentCheckbox(ctx)) return { reason: 'no_option_match' };
        return await jdyDate(ctx, raw);
      }
      if (ctx.entry.pickerType === 'fusion') {
        if (isPresentTarget(ctx, raw) && isEndDateTarget(ctx) && findPresentCheckbox(ctx)) return { reason: 'no_option_match' };
        return await scope.ResumeProCustomControls?.pickFusionDate?.(ctx, raw, host)
          || { reason: 'unsupported_control' };
      }
      // #269 只读的日期框（智联 Element 日期选择器）：不能打字，按日历逐级点，和北森的日历共用一套。
      if ((ctx.el.readOnly || ctx.entry.pickerType === 'iview' && helpers?.rangeDateParts?.(raw)) && scope.ResumeProCustomControls?.run) {
        return await scope.ResumeProCustomControls.run(ctx, raw, host);
      }
      if (ctx.el.readOnly) return { reason: 'unsupported_control' };
      if (helpers?.isPresentDate?.(raw)) return { reason: 'no_option_match' };
      // #717 真正的区间已在上面处理完，退回 single 的这一头也按单框填写。
      const typed = pickerDateInput(ctx, raw);
      const reason = await typePickerDate(ctx, typed.expected);
      return reason ? { reason } : typed;
    }

    // #717、#718 单框只有一键填写才换精度。认不出精度先照资料打，外层按通用组件扫描的也看框自己的类名。
    function pickerDateInput(ctx, raw) {
      const mode = ctx.entry.pickerInputType;
      const expected = helpers?.normalizeDateValue?.(raw, mode || 'date') ?? String(raw ?? '');
      if (!editablePicker(ctx) || !ctx.options.prepare) return { expected };
      const element = ctx.entry.pickerType === 'element' || ctx.el.closest?.('.el-date-editor');
      if (element && mode === 'year') return { expected: helpers?.datePart?.(raw, 'year') || expected, mode, picker: { raw } };
      if (element && mode === 'datetime-local' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(expected)) {
        // #717 Element 默认用空格分隔日期和时间，核对时保留时分。
        return { expected: expected.replace('T', ' ') + ':00', picker: { raw },
          accepted: () => helpers.normalizeDateValue(ctx.el.value, mode) === expected };
      }
      const want = (!mode || mode === 'month' || mode === 'date') && dateParts(raw);
      if (!want) return { expected };
      // 核对和复核都看页面显示到哪一位；换成月再试也不能把同月的另一天算成写上。
      const month = dateInputValue(want, 'month'), day = dateInputValue(want, 'date');
      const target = { ...want, d: want.d || 1 };
      const accepted = () => deps.sameDateText ? deps.sameDateText(ctx.el.value, day) : showsDate(ctx.el, target);
      if (!element) return { expected, accepted };
      const monthFirst = mode === 'month' || (!mode && !want.d);
      return { expected: monthFirst ? month : day, accepted, picker: { raw, monthOnly: !want.d, alternate: monthFirst ? day : month } };
    }

    async function typePickerDate(ctx, expected) {
      // #717 重试时用户可能在弹层点了日期，组件直接改值，输入框上没有可信事件。
      const beforeRetry = ctx.wrote ? ctx.el.value : null;
      if (editablePicker(ctx)) {
        const stopped = stop(ctx, true);
        if (stopped) return stopped;
        focus(ctx.el);
        await delay(0);
      }
      if (typeof ctx.el.click === 'function') {
        const reason = click(ctx.el, ctx); if (reason) return reason;
      }
      // #717 每次点开都等页面画出弹层，写入前再看用户有没有改过。
      await delay(150);
      if (beforeRetry !== null && ctx.el.value !== beforeRetry) ctx.userEdited = true;
      const afterOpening = stop(ctx, true);
      if (afterOpening) return afterOpening;
      if (ctx.el.readOnly) return 'unsupported_control';
      write(ctx.el, expected, ctx); input(ctx.el);
      return stop(ctx, true);
    }

    async function antDate(ctx, raw) {
      const doc = ctx.el.ownerDocument;
      if (!doc?.querySelectorAll) return { reason: 'unsupported_control' };
      const before = ctx.popupsBefore || new Set(Array.from(doc.querySelectorAll(antd(doc, '.ant-picker-dropdown'))).filter(visible));
      const reason = click(ctx.el, ctx); if (reason) return { reason };
      const opened = await waitUntil(ctx, doc.documentElement, () => {
        const all = Array.from(doc.querySelectorAll(antd(doc, '.ant-picker-dropdown'))).filter(visible);
        const added = all.filter(node => !before.has(node));
        return added.length === 1 ? added[0] : ctx.alreadyOpen && all.length === 1 ? all[0] : null;
      }, popup => Boolean(popup));
      if (opened.reason) return { reason: opened.reason };
      const popup = opened.value;
      ctx.observed = { library: 'antd', popupRole: 'calendar' };
      // 带时间的面板（TimePicker、showTime 的日期框）这里只会点年、月、日：收起日历，框能打字就按文本框打字，
      // 和没认出 antd 时一样（#301 换了前缀的 antd 5 这样能填上；antd 4 失焦时不收打的字，照样报没写上）；框只读的报控件暂不支持。
      // 带时间的区间日期（RangePicker showTime）不打字：一次只写得进开始或结束一个框，填不成一个区间，
      // 和不带时间的区间日期一样报控件暂不支持。
      const timed = Boolean(popup.querySelector(antd(popup, '.ant-picker-time-panel')));
      const range = Boolean(ctx.el.closest?.(antd(ctx.el, '.ant-picker-range')));
      // 页面异常也按失败收尾；只把固定的原因码交出去。
      const picked = timed ? { reason: 'unsupported_control', typeText: !range }
        : await antDatePick(ctx, raw, popup).catch(() => ({ reason: 'operation_failed' }));
      // 选不成时收起自己点开的日历，免得挡住后面的字段：让输入框失焦（见 leavePicker），组件里的值不变。
      // 不按键、不点页面别处；原本就开着的、用户停下或改了内容的不动。
      // 刚在日历里按下过鼠标时，rc-picker 到下一帧才认失焦，这一次它不收：0.1 秒内没开始收起就再失焦一次。
      // 收起有约 0.2 秒的动画，最多等 0.6 秒它走完再交还，免得再点开同一个日历时把还在淡出的它当成原本就开着的。
      if (picked.reason && !before.has(popup) && !stop(ctx) && popup.isConnected && visible(popup)) {
        const gone = () => !popup.isConnected || !visible(popup);
        leavePicker(ctx.el);
        const leaving = await waitUntil(ctx, doc.documentElement, () => gone() || Array.from(popup.classList).some(token => /-leave$/.test(token)), Boolean, 100);
        if (leaving.reason === 'verification_timeout' && !stop(ctx)) leavePicker(ctx.el);
        await waitUntil(ctx, doc.documentElement, gone, Boolean, 600);
      }
      // 用户停下、改了内容的，或框是只读的，不打字。
      if (picked.typeText && (stop(ctx) || ctx.el.readOnly)) return { reason: stop(ctx) || picked.reason };
      return picked;
    }
    // range：区间日期的弹层（#429），并排两个面板，年、月按钮用左边那个（见 antRange）。
    async function antDatePick(ctx, raw, popup, range = false) {
      const find = (node, selector) => node.querySelector(antd(node, selector));
      if (popup.querySelectorAll(antd(popup, '.ant-picker-panel')).length !== (range ? 2 : 1)) return { reason: 'unsupported_control' };
      const mode = find(popup, '.ant-picker-month-panel') ? 'month' : find(popup, '.ant-picker-year-panel') ? 'year' : 'date';
      const expected = mode === 'year' ? String(helpers?.numericDateText?.(raw) ?? raw).match(/^\s*(\d{4})(?:年|\b)/)?.[1]
        : helpers?.normalizeDateValue?.(raw, mode);
      if (!expected || !(mode === 'year' ? /^\d{4}$/ : mode === 'month' ? /^\d{4}-\d{2}$/ : /^\d{4}-\d{2}-\d{2}$/).test(expected)) return { reason: 'invalid_date' };
      const year = Number(expected.slice(0, 4));
      if (year < 1900 || year > 2100) return { reason: 'invalid_date' };
      const take = async (node, committing = false) => {
        if (!node || node.disabled || node.closest?.(antd(node, '.ant-picker-cell-disabled'))) return 'no_option_match';
        return click(node.querySelector?.(antd(node, '.ant-picker-cell-inner')) || node, ctx, committing);
      };
      if (mode !== 'year') {
        const why = await take(find(popup, '.ant-picker-year-btn')); if (why) return { reason: why };
        const panel = await waitUntil(ctx, popup, () => find(popup, '.ant-picker-year-panel'), Boolean);
        if (panel.reason) return { reason: panel.reason };
      }
      let selected = false;
      const started = now();
      for (let step = 0; step < 24 && now() - started < timeoutMs; step++) {
        const panel = find(popup, '.ant-picker-year-panel');
        if (!panel) return { reason: 'selection_not_committed' };
        const cell = panel.querySelector(`td[title="${year}"]`);
        if (cell) { const why = await take(cell, mode === 'year'); if (why) return { reason: why }; selected = true; break; }
        const years = Array.from(panel.querySelectorAll('td[title]')).map(node => Number(node.title)).filter(Number.isFinite);
        if (!years.length) return { reason: 'selection_not_committed' };
        const previous = panel.textContent;
        const why = await take(find(panel, year < Math.min(...years) ? '.ant-picker-header-super-prev-btn' : '.ant-picker-header-super-next-btn'));
        if (why) return { reason: why };
        const changed = await waitUntil(ctx, popup, () => panel.textContent, text => text !== previous);
        if (changed.reason) return { reason: changed.reason };
      }
      if (!selected) return { reason: 'verification_timeout' };
      if (mode === 'year') return { expected, mode };
      const leftYear = await waitUntil(ctx, popup, () => find(popup, '.ant-picker-year-panel'), panel => !panel);
      if (leftYear.reason) return { reason: leftYear.reason };
      if (mode === 'date' && !find(popup, '.ant-picker-month-panel')) {
        const why = await take(find(popup, '.ant-picker-month-btn')); if (why) return { reason: why };
        const month = await waitUntil(ctx, popup, () => find(popup, '.ant-picker-month-panel'), Boolean);
        if (month.reason) return { reason: month.reason };
      }
      const monthCell = find(popup, `.ant-picker-month-panel td[title="${expected.slice(0, 7)}"]`);
      const monthWhy = await take(monthCell, mode === 'month'); if (monthWhy) return { reason: monthWhy };
      if (mode === 'date') {
        // 区间的两个面板里，前一个月、后一个月露出的日子也带同样的 title：先找本月的那格。
        const day = await waitUntil(ctx, popup, () => find(popup, `.ant-picker-date-panel td.ant-picker-cell-in-view[title="${expected}"]`)
          || find(popup, `.ant-picker-date-panel td[title="${expected}"]`), Boolean);
        if (day.reason) return { reason: day.reason };
        const why = await take(day.value, true); if (why) return { reason: why };
      }
      return { expected, mode };
    }

    // #429 区间日期（RangePicker、daterange）：扫描时拆成开始、结束两个框，各是一题。组件要两头都选了才收下：
    // antd 3/4/5、Element 只选一头，弹层一收就丢了（真组件上看过）。宿主把另一头这次要填的值（options.range）一起交来，
    // 一次点开把两头填完，再分别核对两个框。轮到另一头时它的框已经是要填的值、弹层也收了，只核对。
    // 另一头没有能填的日期（没有值、写的是至今）：它的框里原来有日期的，连同那个日期一起选。框也是空的：
    // - antd 4/5 只选这一头，收起弹层看组件留没留下（网站允许只填一头，allowEmpty；antd 4 选完就收下，antd 5 收起时收下）；
    //   没留下就是要两头都有，报起止日期缺一头，组件里的值不变。
    // - 侧栏、字段卡片里手动填 Element 能打字的区间：写进这一个框，弹层开着等另一头，组件还没收下，报起止日期缺一头；
    //   再手动填另一头时开始框里已经有字，两头一起提交，那一题报填上。一键填写里另一头不会再来，Element 不收单独一头，不写。
    // - 认不出是哪家组件、框能打字的：可能一个框自己就收下，照原来只填这一个框（single），按框里的字核对。
    // - 别的不动，报起止日期缺一头。
    // 这一头写的是至今：区间日历里没有这一项，和单个日期一样报没有匹配的选项。
    function rangeBoxes(ctx) {
      const root = ctx.entry?.root;
      if (!ctx.entry?.binding?.rangePart || typeof root?.contains !== 'function' || !root.contains(ctx.el)) return null;
      const boxes = Array.from(root.querySelectorAll('input')).filter(box => !['hidden', 'checkbox', 'radio'].includes(box.type) && visible(box));
      return boxes.length === 2 && boxes.includes(ctx.el) ? boxes : null;
    }
    const pad2 = value => String(value).padStart(2, '0');
    const dateInputValue = (date, mode) => mode === 'month' ? `${date.y}-${pad2(date.m)}` : `${date.y}-${pad2(date.m)}-${pad2(date.d || 1)}`;
    // 拆成年、月、日，只到月的 d 是 0。认不出、年份不在 1900～2100、没有这一天的给 null。
    function dateParts(value) {
      const text = String(value ?? '').trim();
      const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(helpers?.normalizeDateValue?.(text, 'date') ?? text);
      const hit = day || /^(\d{4})-(\d{2})$/.exec(helpers?.normalizeDateValue?.(text, 'month') ?? text);
      if (!hit) return null;
      const parts = { y: Number(hit[1]), m: Number(hit[2]), d: day ? Number(day[3]) : 0 };
      const real = new Date(parts.y, parts.m - 1, parts.d || 1);
      return parts.y >= 1900 && parts.y <= 2100 && real.getMonth() === parts.m - 1 && real.getDate() === (parts.d || 1) ? parts : null;
    }
    function validIsoWeek(value) {
      const hit = /^(\d{4})-W(0[1-9]|[1-4]\d|5[0-3])$/.exec(String(value ?? ''));
      if (!hit) return false;
      const y = Number(hit[1]), w = Number(hit[2]);
      return y >= 1900 && y <= 2100 && (w < 53 || new Date(y, 0, 1).getDay() === 4 || new Date(y, 11, 31).getDay() === 4);
    }
    // 框里显示的是不是这一天：只到月的不看日子，月份框显示的没有日子也算。
    function showsDate(box, want) {
      const shown = dateParts(box?.value);
      return Boolean(shown && want) && shown.y === want.y && shown.m === want.m && (!want.d || !shown.d || shown.d === want.d);
    }
    // 页面上开着的日期弹层（antd 4/5、antd 3、Element、Fusion）：开着时框里的字可能还没提交。
    const CALENDAR_LAYERS = '.ant-picker-dropdown, .ant-calendar-picker-container, .el-picker-panel, .next-date-picker-body, .next-month-picker-body, .next-year-picker-body, .next-range-picker-body, .next-date-picker-panel, .next-month-picker-panel, .next-year-picker-panel, .next-range-picker-panel, .next-date-picker2-wrapper, .next-date-picker2-panel, .next-date-picker2-body, .next-range-picker2-wrapper, .next-range-picker2-panel, .next-range-picker2-body';
    const isFusionClosing = node => Boolean(node?.closest?.('.next-overlay-wrapper:not(.opened)')
      || /(?:^|\s)(?:fadeOut|zoomOut|slideOut)/.test(String((node?.matches?.('.next-overlay-inner') ? node : node?.closest?.('.next-overlay-inner'))?.getAttribute?.('class') || '')));
    async function operateRange(ctx, raw, boxes) {
      const own = boxes.indexOf(ctx.el), other = 1 - own;
      const hint = (entry, box) => [entry?.binding?.label, box.getAttribute('placeholder'), box.getAttribute('aria-label')].filter(Boolean).join(' ');
      const end = (value, entry, box) => String(helpers?.rangeDateValue?.(value ?? '', hint(entry, box)) ?? value ?? '').trim();
      const ownValue = end(raw, ctx.entry, ctx.el);
      if (helpers?.isPresentDate?.(ownValue)) return { reason: 'no_option_match' };
      const want = [];
      want[own] = dateParts(ownValue);
      if (!want[own]) return { reason: 'invalid_date' };
      // 另一头自己没有值时，这一头收到的一段起止（「2019.09-2023.06」）里的另一个日期就是它的。
      const partner = ctx.options.range?.entry?.element === boxes[other] ? ctx.options.range : null;
      want[other] = dateParts(partner?.value != null ? end(partner.value, partner.entry, boxes[other]) : '')
        || dateParts(helpers?.rangeDateParts?.(raw)?.[other]) || dateParts(boxes[other].value);
      if (!want[other]) {
        const typing = !boxes.some(box => box.readOnly);
        if (typing && ctx.entry.pickerType === 'generic') return { single: true };
        if (typing && ctx.entry.pickerType === 'element' && !ctx.options.prepare) {
          const typed = await typedRange(ctx, want, boxes, own);
          return { reason: typed.reason || 'range_incomplete' };
        }
        if (ctx.entry.pickerType !== 'antd') return { reason: 'range_incomplete' };
      }
      const order = date => (date.y * 12 + date.m) * 32 + (date.d || 1);
      if (want[other] && order(want[0]) > order(want[1])) return { reason: 'invalid_date' };
      const accepted = () => showsDate(ctx.el, want[own]);
      // 资料只到月、框里显示到日：选的是 1 号，结果里写明。
      const finished = () => ({ accepted, dayDefaulted: !want[own].d && Boolean(dateParts(ctx.el.value)?.d) });
      const doc = ctx.el.ownerDocument;
      const calendarOpen = () => Array.from(doc.querySelectorAll(antd(doc, CALENDAR_LAYERS))).some(node => visible(node) && !isFusionClosing(node));
      // 只有一头的（antd）：另一个框空着才算已经填好。
      const settled = index => (want[index] ? showsDate(boxes[index], want[index]) : !String(boxes[index].value ?? '').trim());
      if (settled(0) && settled(1) && !calendarOpen()) return finished();
      const custom = scope.ResumeProCustomControls;
      // #301 认不出是哪家组件的区间、资料又只到月（飞书招聘的区间月份框没有占位文字和 month 类名）：先按资料的精度打「年-月」，
      // 没收下再按「年-月-日」打，还不收再去点日历格子。按「年-月-日」先打、被退回后再改，月份框会留下半截状态，第二次也收不下。
      const monthFirst = ctx.entry.pickerType === 'generic' && ctx.entry.pickerInputType !== 'month' && want.every(date => !date || !date.d);
      let done = ctx.entry.pickerType === 'antd' ? await antRange(ctx, want, boxes)
        : ctx.entry.pickerType === 'fusion' ? (custom?.pickFusionRange ? await custom.pickFusionRange(ctx, want, boxes, host) : { reason: 'unsupported_control' })
        : boxes.some(box => box.readOnly) ? (custom?.pickRange ? await custom.pickRange(ctx, want, boxes, host) : { reason: 'unsupported_control' })
          : await typedRange(ctx, want, boxes, -1, monthFirst ? 'month' : '');
      if (done.retype && monthFirst && !stop(ctx, true)) done = await typedRange(ctx, want, boxes, -1, 'date');
      // 按组件的格式打字没收下（网站改了显示格式）：收起弹层，改点日历格子。
      if (done.retype && custom?.pickRange && !stop(ctx, true)) done = await custom.pickRange(ctx, want, boxes, host);
      if (done.reason) return { reason: done.reason };
      // 两头分别核对：组件收下的是不是要填的那两天。只有一头的（antd）：这次打开的弹层收起了、组件留下了它才算；
      // 没留下就是网站要两头都有。页面上别的日期弹层开着不相干。
      if (!want[other]) return settled(0) && settled(1) && !done.open ? finished() : { reason: 'range_incomplete' };
      if (!showsDate(boxes[0], want[0]) || !showsDate(boxes[1], want[1])) return { reason: 'selection_not_committed' };
      return finished();
    }
    // antd 4/5 的 RangePicker：弹层里并排两个面板。点开始框打开，按单个日期的做法（antDatePick）点年、月、日选开始；
    // 选完 rc-picker 把焦点交给结束框、弹层不收，再同样点出结束日，两头都有了才一起提交、收起。
    // 只有一头（want 里另一头是空的）：选完让框失焦收起弹层，留没留下由 operateRange 核对；交回这次打开的弹层还开着没有（open）。
    async function antRange(ctx, want, boxes) {
      const doc = ctx.el.ownerDocument;
      const dropdowns = () => Array.from(doc.querySelectorAll(antd(doc, '.ant-picker-dropdown'))).filter(visible);
      const before = ctx.popupsBefore || new Set(dropdowns());
      const active = box => doc.activeElement === box || antdHas(box.parentElement, 'ant-picker-input-active');
      let popup = null;
      const picked = await (async () => {
        for (const index of [0, 1]) {
          if (!want[index]) continue;
          // 结束框原来就是要的日子，选完开始就一起提交、收起了：不再点开。
          if (index && popup && !visible(popup) && showsDate(boxes[index], want[index])) continue;
          // 弹层开着、轮到的正是这个框（选完开始，焦点交给了结束框）就接着选；不然点这个框。
          if (!popup || !visible(popup) || !active(boxes[index])) {
            focus(boxes[index]);
            const reason = click(boxes[index], ctx); if (reason) return { reason };
            const opened = await waitUntil(ctx, doc.documentElement, () => {
              const all = dropdowns(), added = all.filter(node => !before.has(node));
              const shown = popup && visible(popup) ? popup : added.length === 1 ? added[0] : ctx.alreadyOpen && all.length === 1 ? all[0] : null;
              return shown && active(boxes[index]) ? shown : null;
            }, Boolean);
            if (opened.reason) return { reason: opened.reason };
            popup = opened.value;
            ctx.observed = { library: 'antd', popupRole: 'calendar' };
          }
          // 带时间的区间（showTime）要点「确定」，这里不处理。
          if (popup.querySelector(antd(popup, '.ant-picker-time-panel'))) return { reason: 'unsupported_control' };
          const one = await antDatePick(ctx, `${want[index].y}-${pad2(want[index].m)}-${pad2(want[index].d || 1)}`, popup, true);
          if (one.reason) return one;
          if (index === 0 && want[1]) {
            const turned = await waitUntil(ctx, doc.documentElement, () => !visible(popup) || active(boxes[1]), Boolean);
            if (turned.reason) return { reason: turned.reason === 'verification_timeout' ? 'selection_not_committed' : turned.reason };
          }
        }
        if (!(want[0] && want[1]) && visible(popup)) {
          // 等 rc-picker 把焦点交给另一个框（antd 4 过一会儿才交）再失焦，不然失焦的是开始框，弹层跟着焦点又开着。
          await waitUntil(ctx, doc.documentElement, () => !visible(popup) || boxes.some(box => box !== ctx.el && active(box)), Boolean, 300);
          return { leave: true };
        }
        const closed = await waitUntil(ctx, doc.documentElement, () => !popup.isConnected || !visible(popup), Boolean);
        return closed.reason ? { reason: closed.reason === 'verification_timeout' ? 'selection_not_committed' : closed.reason } : {};
      })().catch(() => ({ reason: 'operation_failed' }));
      // 选不成时收起自己点开的弹层，同 antDate：已经选的那一头不算，组件里的值不变。只选一头的也这样收起（leave）。
      if ((picked.reason || picked.leave) && popup && !before.has(popup) && !stop(ctx) && popup.isConnected && visible(popup)) {
        // 失焦有焦点的那个框；没收起时再失焦一次，这时焦点已经不在框里，还是对着它（焦点又回到哪个框就对着那个）。
        let focused = boxes.find(box => doc.activeElement === box) || ctx.el;
        const gone = () => !popup.isConnected || !visible(popup);
        leavePicker(focused);
        const leaving = await waitUntil(ctx, doc.documentElement, () => gone() || Array.from(popup.classList).some(token => /-leave$/.test(token)), Boolean, 100);
        if (leaving.reason === 'verification_timeout' && !stop(ctx)) {
          focused = boxes.find(box => doc.activeElement === box) || focused;
          leavePicker(focused);
        }
        await waitUntil(ctx, doc.documentElement, gone, Boolean, 600);
      }
      return picked.reason ? picked : { open: Boolean(popup?.isConnected && visible(popup)) };
    }
    // 能打字的区间（Element UI、Element Plus 的 daterange、monthrange）：两个框按组件默认的格式（YYYY-MM-DD、YYYY-MM）各写各的，
    // 再在结束框上回车。两头都收下时组件提交并收起弹层；不收（网站改了显示格式）弹层还开着，交回去改点格子（retype）。
    // only：手动只填一头时只写这一个框，不回车，弹层开着等另一头（见 operateRange）。
    async function typedRange(ctx, want, boxes, only = -1, forced = '') {
      const mode = forced || (ctx.entry.pickerInputType === 'month' ? 'month' : 'date');
      const doc = ctx.el.ownerDocument, View = doc.defaultView;
      // 只看这次打开的日历：上一个日期框的日历可能还在退场。
      const layers = () => Array.from(doc.querySelectorAll(antd(doc, CALENDAR_LAYERS))).filter(visible);
      const before = new Set(layers());
      const calendarOpen = () => layers().some(layer => !before.has(layer));
      for (const index of only < 0 ? [0, 1] : [only]) {
        focus(boxes[index]);
        const reason = click(boxes[index], ctx); if (reason) return { reason };
        // 和单个日期一样，先给页面留出画弹层的时间。
        if (index === 0 || only >= 0) await delay(150);
        // 点开以后没有新冒出来的日历：这个区间的日历可能早就开着（手动先填了一头，日历一直开着等另一头），开着的都要看。
        if (index === 0 && !layers().some(layer => !before.has(layer))) before.clear();
        const stopped = stop(ctx, true); if (stopped) return { reason: stopped };
        write(boxes[index], dateInputValue(want[index], mode), ctx); input(boxes[index]);
        // 让一拍：Element UI 要等 Vue 处理完这次改动，紧跟着回车不收起弹层。
        await delay(0);
        // #301 认不出是哪家组件的区间（飞书招聘）：每个框各自回车才收下，焦点一离开开始框，没回车的字就被换回原来的。
        // Element 两头打完只在结束框回车一次（见下面），不在这里回车。
        if (ctx.entry.pickerType === 'generic' && only < 0 && index === 0 && View?.KeyboardEvent) {
          boxes[0].dispatchEvent(new View.KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
          await delay(0);
        }
      }
      if (only >= 0) return {};
      const stopped = stop(ctx, true); if (stopped) return { reason: stopped };
      if (View?.KeyboardEvent) boxes[1].dispatchEvent(new View.KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
      const taken = await waitUntil(ctx, doc.documentElement, () => showsDate(boxes[0], want[0]) && showsDate(boxes[1], want[1]) && !calendarOpen(), Boolean);
      if (!taken.reason) return {};
      if (taken.reason !== 'verification_timeout') return { reason: taken.reason };
      // 没收下：收起日历，框里打的字随之撤掉（对话框里不按 Esc，见 custom-controls.js 的 leaveCalendar）。
      const open = await scope.ResumeProCustomControls?.leaveRange?.(ctx, boxes, host, before);
      return open || calendarOpen() ? { reason: 'selection_not_committed' } : { retype: true };
    }

    // #301 简道云日期框（.fx-form-datetime .x-datetime）：框里能打字，日历跟着跳到打的日子；可它要等日历收起
    // （点日子、点框外面）才把日历指着的日子交给表单。只打字再失焦（#399），日历一直开着，表单里要等用户下次点别处才有值，
    // 框里又改成了组件自己的格式（出生年月 1999-05-12 → 1999-05），按字面核对就报 value_reverted。
    // 做法：点开日历，看它选日、选月还是选年（带时间的不处理）；按资料的精度打 YYYY-MM-DD / YYYY-MM / YYYY，
    // 日历的年、月和选中的格子对上了，再点那一格：日历自己收起并提交。
    // 选不成时收起自己点开的日历，表单里留原来的值，见 jdyRestore。
    // 填写不按键：Esc 收起日历但不提交，框里留着打的字，表单里没有。只在选不成、原来为空又清不掉时用它收起。
    function jdyDateParts(raw) {
      const text = String(raw ?? '').trim();
      const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(helpers?.normalizeDateValue?.(text, 'date') || '');
      const month = /^(\d{4})-(\d{2})$/.exec(helpers?.normalizeDateValue?.(text, 'month') || '');
      const year = /^(\d{4})(?:年)?$/.exec(text);
      const parts = day ? { year: day[1], month: day[2], day: day[3] } : month ? { year: month[1], month: month[2], day: '' }
        : year ? { year: year[1], month: '', day: '' } : null;
      if (!parts) return null;
      const y = Number(parts.year), m = Number(parts.month || 1), d = Number(parts.day || 1);
      const date = new Date(y, m - 1, d);
      if (y < 1900 || y > 2100 || date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) return null;
      return parts;
    }
    const JDY_MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
    function jdyMonthOf(text) {
      const value = String(text || '').trim().toLowerCase();
      const digits = /^(\d{1,2})/.exec(value);
      if (digits) return Number(digits[1]);
      const index = JDY_MONTHS.findIndex(name => value.startsWith(name));
      return index >= 0 ? index + 1 : 0;
    }
    async function jdyDate(ctx, raw) {
      const doc = ctx.el.ownerDocument;
      const root = ctx.el.closest?.('.fx-form-datetime .x-datetime');
      if (!doc?.querySelectorAll || !root) return { reason: 'unsupported_control' };
      const want = jdyDateParts(raw);
      if (!want) return { reason: 'invalid_date' };
      const popups = () => Array.from(doc.querySelectorAll('.x-popup.x-datetime-content')).filter(visible);
      const before = new Set(popups());
      const original = ctx.el.value;
      const reason = click(ctx.el, ctx); if (reason) return { reason };
      const opened = await waitUntil(ctx, doc.documentElement, () => {
        const added = popups().filter(node => !before.has(node));
        return added.length === 1 ? added[0] : null;
      }, Boolean);
      if (opened.reason) return { reason: opened.reason };
      const popup = opened.value;
      ctx.observed = { library: 'jiandaoyun', popupRole: 'calendar' };
      const picked = await jdyPick(ctx, want, popup).catch(() => ({ reason: 'operation_failed' }));
      if (picked.reason && !stop(ctx) && popup.isConnected && visible(popup)) await jdyRestore(ctx, root, popup, original);
      return picked;
    }
    // 选不成时收起自己点开的日历，表单里留原来的值。框失焦再点框能收起日历，但会把日历指着的日子交给表单，
    // 打过字就是打的那天（#301 评审在真组件上看到）。所以先把日历拨回原来的值再收：框里原来有字就写回去；
    // 原来是空的就点框里的清除按钮，真组件上它收起日历、表单里还是空的（写回空字会被读成 1901-01-01）。
    // 没有清除按钮，或点了没收起：在框上按 Esc，收起、不交给表单，框里留着打的字。
    // 这样还开着才照旧失焦、点框收起：日历开着，下次点别处也会把它指着的日子交出去。
    async function jdyRestore(ctx, root, popup, original) {
      const doc = ctx.el.ownerDocument;
      const gone = () => !popup.isConnected || !visible(popup);
      const settle = () => waitUntil(ctx, doc.documentElement, gone, Boolean, 600);
      if (ctx.el.value !== original) {
        if (original) { write(ctx.el, original, ctx); input(ctx.el); }
        else {
          const clear = root.querySelector('.clear-icon');
          if (clear && !click(clear, ctx)) await settle();
          const View = doc.defaultView;
          if (!gone() && !stop(ctx) && View?.KeyboardEvent) {
            ctx.el.dispatchEvent(new View.KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true }));
            await settle();
          }
        }
      }
      if (!gone() && !stop(ctx)) {
        blur(ctx.el);
        await delay(0);
        if (!stop(ctx) && !click(root, ctx)) await settle();
      }
      // 点清除按钮、按 Esc 后框还有焦点，让它失焦；点了清除按钮的，框里的字要等失焦才清掉。
      if (!stop(ctx) && doc.activeElement === ctx.el) blur(ctx.el);
    }
    async function jdyPick(ctx, want, popup) {
      const mode = popup.querySelector('.date-time-picker, .time-body, .week-cell') ? ''
        : popup.querySelector('.date-body .day') ? 'date' : popup.querySelector('.date-month') ? 'month' : popup.querySelector('.date-year') ? 'year' : '';
      if (!mode) return { reason: 'unsupported_control' };
      // 资料只有年份，日历要选到月或日：不替用户编月份。
      if (mode !== 'year' && !want.month) return { reason: 'invalid_date' };
      const text = want.day ? `${want.year}-${want.month}-${want.day}` : want.month ? `${want.year}-${want.month}` : want.year;
      const stopped = stop(ctx, true); if (stopped) return { reason: stopped };
      write(ctx.el, text, ctx); input(ctx.el);
      const year = () => (popup.querySelector('.date-head .btn-year')?.textContent || '').trim();
      const usable = cell => cell && !cell.matches('.disabled, .oday') && !cell.querySelector('.disabled');
      const target = () => {
        if (mode === 'year') {
          const cells = Array.from(popup.querySelectorAll('.date-year .item-cell')).filter(cell => cell.querySelector('.cell-btn.select'));
          return cells.length === 1 && usable(cells[0]) && cells[0].textContent.trim() === want.year ? cells[0] : null;
        }
        if (year() !== want.year) return null;
        if (mode === 'month') {
          const cells = Array.from(popup.querySelectorAll('.date-month .item-cell'));
          const chosen = cells.filter(cell => cell.querySelector('.cell-btn.select'));
          return cells.length === 12 && chosen.length === 1 && cells.indexOf(chosen[0]) === Number(want.month) - 1 && usable(chosen[0]) ? chosen[0] : null;
        }
        if (jdyMonthOf(popup.querySelector('.date-head .btn-month')?.textContent) !== Number(want.month)) return null;
        const days = Array.from(popup.querySelectorAll('.date-body .day.selected'));
        return days.length === 1 && usable(days[0]) && days[0].textContent.trim() === String(Number(want.day || 1)) ? days[0] : null;
      };
      const found = await waitUntil(ctx, popup, target, Boolean);
      // 日历没跳到这一天：多半是超出了表单允许的日期范围。
      if (found.reason) return { reason: found.reason === 'verification_timeout' ? 'no_option_match' : found.reason };
      const why = click(found.value, ctx, true); if (why) return { reason: why };
      const closed = await waitUntil(ctx, popup, () => !popup.isConnected || !visible(popup), Boolean);
      if (closed.reason) return { reason: closed.reason === 'verification_timeout' ? 'selection_not_committed' : closed.reason };
      const expected = mode === 'year' ? want.year : mode === 'month' ? `${want.year}-${want.month}` : `${want.year}-${want.month}-${want.day || '01'}`;
      return { expected, mode, dayDefaulted: mode === 'date' && !want.day };
    }
    function check(target) {
      const el = target?.kind === 'radio' ? target.elements?.[0] : target?.kind === 'element' ? target.element : target;
      const saved = checks.get(el);
      if (!saved) return null;
      // Cancellation gates new actions, not evidence from a completed operation.
      // This path only reads the final DOM and never invokes write/stop callbacks.
      try {
        if (saved.ctx.presentCheckbox) {
          const box = saved.ctx.presentCheckbox;
          if (!box.isConnected || !isInput(box) || String(box.type || '').toLowerCase() !== 'checkbox') {
            return result(false, 'element_disconnected', saved.ctx);
          }
          if (!saved.accepted()) return result(false, 'value_reverted', saved.ctx);
          const verdict = saved.inspect?.();
          return result(verdict ? verdict.ok : true, verdict?.reason || '', saved.ctx);
        }
        if (saved.ctx.nodes.some(node => node.isConnected === false)) return result(false, 'element_disconnected', saved.ctx);
        if (saved.ctx.nodes.some(node => isInput(node) && ['file', 'password', 'hidden', 'submit', 'reset', 'button', 'image'].includes(node.type))) return result(false, 'element_disconnected', saved.ctx);
        if (saved.ctx.kind === 'radio' && saved.ctx.nodes.some(node => saved.ctx.customRadio ? isInput(node) : node.type !== 'radio')) return result(false, 'element_disconnected', saved.ctx);
        if (saved.ctx.kind === 'checkbox' && saved.ctx.el.type !== 'checkbox') return result(false, 'element_disconnected', saved.ctx);
        if (kindOf(saved.ctx.entry, saved.ctx.el) !== saved.ctx.kind) return result(false, 'element_disconnected', saved.ctx);
        if (!saved.accepted()) return result(false, 'value_reverted', saved.ctx, typeof saved.previous === 'string' ? { after: leftover(saved.ctx.el, saved.previous) } : {});
        const verdict = saved.inspect?.();
        const ok = verdict ? verdict.ok : true;
        return result(ok, verdict?.reason || '', saved.ctx,
          ok && saved.ctx.fallback && saved.ctx.options?.recipeOp ? { recipeOpReplayed: true } : {});
      } catch {
        return result(false, 'operation_failed', saved.ctx);
      }
    }
    function buildFallbackCtx(target, options) {
      const el = target?.kind === 'element' ? target.element : target;
      const nodes = target?.kind === 'radio' ? target.elements || [] : el ? [el] : [];
      const ctx = { el: nodes[0], nodes, entry: target, options, hints: cleanHints(options.hints), kind: kindOf(target, el), wrote: false, userEdited: false, fallback: true };
      ctx.startedEditable = isInput(ctx.el) && !ctx.el.readOnly;
      return ctx;
    }
    function watchFallback(ctx) {
      const track = event => {
        if (!event.isTrusted || ctx.activating) return;
        if (event.currentTarget === ctx.el.ownerDocument
          && !ctx.entry?.root?.contains(event.target) && !ctx.el.contains(event.target) && !ctx.popup?.contains(event.target)) return;
        ctx.userEdited = true;
      };
      const watched = Array.from(new Set([...ctx.nodes, ctx.entry?.root].filter(Boolean)));
      if (ctx.el?.ownerDocument) watched.push(ctx.el.ownerDocument);
      for (const node of watched) for (const type of ['input', 'change', 'keydown', 'pointerdown']) node.addEventListener?.(type, track, true);
      return () => {
        for (const node of watched) for (const type of ['input', 'change', 'keydown', 'pointerdown']) node.removeEventListener?.(type, track, true);
      };
    }
    async function openFallbackControl(target, options = {}) {
      const ctx = buildFallbackCtx(target, options);
      const fb = scope.ResumeProControlFallback;
      if (!fb || !ctx.el) return result(false, 'unsupported_control', ctx);
      const refused = stop(ctx, true);
      if (refused) return result(false, refused, ctx);
      const unwatch = watchFallback(ctx);
      try {
        const opened = await fb.openForStep2(ctx, host, options);
        if (opened?.ok && ctx.userEdited) {
          opened.dispose?.();
          stop(ctx, true);
          return result(false, 'value_changed', ctx);
        }
        if (!opened?.ok) return result(false, opened?.reason || 'operation_failed', ctx);
        return {
          ...result(true, '', ctx),
          beforeSnapshot: opened.beforeSnapshot, freshLayer: opened.freshLayer,
          savedValues: opened.savedValues, dispose: opened.dispose, dismiss: opened.dismiss, restore: opened.restore
        };
      } catch {
        return result(false, 'operation_failed', ctx);
      } finally {
        unwatch();
      }
    }
    async function operateFallback(target, desiredValue, options = {}) {
      const ctx = buildFallbackCtx(target, options);
      const fb = scope.ResumeProControlFallback;
      if (!fb || !ctx.el) return result(false, 'unsupported_control', ctx);
      if (ctx.el && typeof ctx.el === 'object') checks.delete(ctx.el);
      const refused = stop(ctx, true);
      if (refused) {
        fb.restoreSavedValues?.(options.savedValues, host, { userEdited: ctx.userEdited, reason: refused });
        return result(false, refused, ctx);
      }
      const unwatch = watchFallback(ctx);
      let outcome = null;
      const inspect = () => {
        if (deps.inspectText) {
          const verdict = deps.inspectText(ctx.el, String(ctx.el.value ?? ''), true);
          if (verdict && !verdict.ok) return verdict;
        }
        if (ctx.el.getAttribute?.('aria-invalid') === 'true' || ctx.entry?.root?.getAttribute?.('aria-invalid') === 'true') {
          return { ok: false, reason: 'validation_not_cleared' };
        }
        return { ok: true, reason: '' };
      };
      try {
        outcome = await fb.execute(ctx, desiredValue, host, options);
        if (outcome?.reason) {
          return result(false, outcome.reason, ctx, {
            ...(outcome.unrecoveredWrite ? { unrecoveredWrite: true } : {}),
            ...(outcome.partialCommit ? { partialCommit: true } : {}),
            ...(outcome.userEdited ? { userEdited: true } : {})
          });
        }
        if (outcome?.dayDefaulted) ctx.observed = { ...ctx.observed, dayDefaulted: true };
        ctx.acceptedOnce = outcome.accepted();
        const verified = await verify(ctx, outcome.accepted, inspect);
        if (!verified.ok) {
          // 配方回放遇到 validation_not_cleared 时有意保留已选值、只收起弹层并登记复核，与普通填写
          // （text() / freeText() / operate() -> content.js 的 invalidControls + recheckVerifiedControls()）一致，
          // 以便后续联动字段（如结束时间）填完后校验能消掉；结束前复查仍不过再照实报失败。
          if (verified.reason === 'validation_not_cleared' && options.recipeOp) {
            checks.set(ctx.el, { ctx, accepted: outcome.accepted, inspect });
            await outcome.dismissOnly?.();
            return verified;
          }
          const cleaned = await outcome.cleanup?.(verified.reason);
          return result(false, verified.reason, ctx, {
            ...(cleaned?.unrecovered ? { unrecoveredWrite: true } : {}),
            ...(cleaned?.skippedUserEdit ? { userEdited: true } : {})
          });
        }
        outcome.dispose?.();
        checks.set(ctx.el, { ctx, accepted: outcome.accepted, inspect });
        return verified;
      } catch {
        const cleaned = await outcome?.cleanup?.('operation_failed');
        return result(false, 'operation_failed', ctx, {
          ...(cleaned?.unrecovered ? { unrecoveredWrite: true } : {}),
          ...(cleaned?.skippedUserEdit ? { userEdited: true } : {})
        });
      } finally {
        unwatch();
      }
    }
    // 交给 custom-controls.js 的宿主操作：写值、派发事件、等待和核对都在这里。
    const host = { helpers, visible, click, stop, write, input, type, waitUntil, blur, focus, timeoutMs };
    return { operate, check, openFallbackControl, operateFallback };
  }
  scope.ResumeProControls = { create, cleanHints, controlKinds: Object.freeze(Array.from(KINDS)), DATE_DEBOUNCE_WAIT_MS };
})(typeof self !== 'undefined' ? self : globalThis);

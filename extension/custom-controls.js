// DOM-only custom controls. No model-provided selectors, framework internals or
// page code are executed. The host owns write guards, events, waits and verification.
(function attachCustomControls(scope) {
  const isBossCampus = typeof require === 'function' ? require('./boss-campus.js').isBossCampus : scope.ResumeProIsBossCampus;
  const ANTD_CASCADERS = '.ant-cascader, .ant-cascader-picker';
  const ANTD_ROOTS = `.ant-select, ${ANTD_CASCADERS}`;
  const ROOTS = `${ANTD_ROOTS}, .el-select, .el-cascader, .arco-select, .arco-cascader, .layui-form-select, .next-select`;
  const SHELLS = '.ant-select-dropdown, .ant-select-tree-dropdown, .ant-cascader-dropdown, .el-select__popper, .el-select-dropdown, .el-cascader__dropdown, .arco-select-popup, .arco-cascader-popup, .arco-trigger-popup, .next-select-popup-wrap';
  // antd 3 的弹层就是 menus，4 起外面还有 dropdown，交给 outerPopup 取外层。
  const POPUPS = `${SHELLS}, .ant-cascader-menus, [role="listbox"], [role="tree"]`;
  const BOSS_POPUP = '.ui-select-dropdown';
  const BOSS_CALENDAR = '.ui-picker-panel.ui-date-picker.ui-popper';
  const BOSS_CASCADE = '.ui-cascader2__dropdown';
  const HC_INNER = ':scope > .component-container > .component-input-inner';
  const IVIEW_DATE_PICKER = '.ivu-date-picker';
  const IVIEW_DATE_TRANSFER = '.ivu-date-picker-transfer[data-transfer="true"]';
  const MOKA_MENU = '.sd-Dropdown-dropdown, [class*="sd-Dropdown-dropdown-"]';
  const UD_ROOT = '.ud__select';
  const UD_DROPDOWN = '.ud__select__dropdown';
  const UD_ITEM = '.ud__select__list__item';
  // #301 antd 换了类名前缀（飞书招聘 atsx-，见 antd-prefix.js）：选择器里的 .ant- 按节点所在文档的前缀展开。
  const antd = (node, selector) => scope.ResumeProAntdPrefix?.css(node, selector) ?? selector;
  const antdHas = (el, name) => scope.ResumeProAntdPrefix?.has(el, name) ?? Boolean(el?.classList?.contains(name));
  const isUdSelect = info => Boolean(info?.root?.matches?.(UD_ROOT) || info?.el?.closest?.(UD_ROOT));
  function isAntdTreePopup(popup, info) {
    if (!popup || info?.library !== 'antd') return false;
    const selector = antd(popup, '.ant-select-tree-dropdown, .ant-select-tree');
    return Boolean(popup.matches?.(selector) || popup.querySelector?.(selector));
  }
  const trim = value => String(value ?? '').replace(/\s+/g, ' ').trim();
  function shown(node) {
    for(let current=node;current;current=current.parentElement){
      if(current.hidden || current.getAttribute('aria-hidden')==='true' || current.classList?.contains('next-sr-only')) return false;
      const css=current.ownerDocument.defaultView.getComputedStyle(current);
      if(css.display==='none' || css.visibility==='hidden') return false;
    }
    return true;
  }
  // 组件根里看得见的文字。组件根取大了（外层类名带 select 的整行）时会装进题目和占位提示，这些不是已选值：
  // 不装着输入框的 <label>、类名以 title / placeholder 结尾的元素里的字都跳过。
  const NOT_VALUE_TOKEN = /(?:^|[-_])(?:title|placeholder)$/i;
  const ARIA_POPUP_CONTENT = '[role="listbox"], [role="tree"], [role="menu"], [role="option"], [role="treeitem"], [role="menuitem"]';
  // #301 弹层画在组件根里（Moka sd-Dropdown 不挂到 body 时）：在包着输入框的 <label> 外框旁边的槽位里，fixed 定位。
  // 组件根里、外框外面、自己或往上到根之间有一层 fixed 定位的一块才算；外框里是组件显示的已选值。
  // absolute 定位的一块可能是组件浮着显示的已选值，不算。
  function innerPopup(node, root, el) {
    const frame = el?.closest?.('label');
    if (!frame || !root.contains(frame) || node === root || !root.contains(node) || node.contains(frame) || frame.contains(node)) return false;
    for (let current = node; current && current !== root; current = current.parentElement) {
      if (current.ownerDocument.defaultView.getComputedStyle(current).position === 'fixed') return true;
    }
    return false;
  }
  function shownText(root, el, ariaSelection = false) {
    const parts = [];
    const notValue = node => {
      for (let current = node; current && current !== root.parentElement; current = current.parentElement) {
        // ARIA 触发器里的 label 也可能显示已选值。通用控件才用 label 边界排除相邻题目。
        if (!ariaSelection && current.tagName === 'LABEL' && !(el && current.contains(el))) return true;
        if (ariaSelection && current.matches(ARIA_POPUP_CONTENT)) return true;
        if (String(current.getAttribute?.('class') || '').split(/\s+/).some(token => NOT_VALUE_TOKEN.test(token))) return true;
        if (current.matches?.(UD_DROPDOWN)) return true;
        // 根里展开的弹层：里面是选项，不是已选值。
        if (innerPopup(current, root, el)) return true;
      }
      return false;
    };
    const walker = root.ownerDocument.createTreeWalker(root, 4);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (parent && !['SCRIPT', 'STYLE', 'TEMPLATE'].includes(parent.tagName) && trim(node.data) && shown(parent) && !notValue(parent)) parts.push(trim(node.data));
    }
    return trim(parts.join(' '));
  }
  // #269 通用路径：不是已适配的组件库、整个组件上也没有任何 ARIA 标记的下拉（北森 phoenix、Moka sd 等自研组件）。
  // 不靠类名认弹层：点开后看页面上新冒出来、贴着这个控件的那一块；选项是里面只含一段短文字的条目；
  // 选完读组件上显示的文字核验。拿不准（两块并存、没有匹配、被回滚）一律不选或不算成功。
  const ARIA_SIGNALS = '[role="combobox"], [aria-haspopup]:not([aria-haspopup="false"]), [aria-controls], [aria-owns], [aria-autocomplete]';
  const ARIA_WIRING = '[aria-haspopup]:not([aria-haspopup="false"]), [aria-controls], [aria-owns], [aria-expanded]';
  // 北森的空列表写「这里什么都没有...」。
  const GENERIC_EMPTY = /^(?:暂无数据|无匹配数据|没有数据|无数据|这里什么都没有|暂无搜索结果|加载中|搜索中|no data|no results?|loading)/i;
  const GENERIC_LOADING = /^(?:加载中|搜索中|loading)/i;
  // 弹层里的操作文字（北森「勾选 + 确定」式底部按钮、已选计数）不是选项。
  const GENERIC_ACTION = /^(?:确定|确认|完成|取消|关闭|清空|清空已选|重置|全选|已选\s*\d+\s*\/\s*\d+|ok|cancel|confirm|done|clear|reset)$/i;
  const GENERIC_NOISE = /(?:^|[-_])(?:error|message|tip|tips|tooltip|help|hint|feedback)(?:$|[-_])/i;
  // 北森「勾选 + 确定」式弹层里列表周围的字：左侧的「全部」面包屑，右侧拆成几段的「已选 0/1」「已选地区 0 /1」计数，没选时的「请在左侧选择内容」。
  const GENERIC_COUNTER = /^已选[\u4e00-\u9fff]{0,4}\s*\d+\s*\/\s*\d+$/;
  const GENERIC_PROMPT = /^请(?:在|从)左(?:侧|边)选择/;
  // 搜索时列表上面的「搜索结果3个」。后台搜索（北森学校名称）的结果回来之前是「搜索结果0个」。
  const GENERIC_RESULT_COUNT = /^搜索结果\s*\d+\s*个$/;
  const BREADCRUMB_CLASS = /breadcrumb|(?:^|[\s_-])(?:label[-_]path|path[-_]item)(?:$|[\s_-])/i;
  const REGION_TABS = '[role="tab"], .ant-tabs-tab';
  const DIALOG_SETTLE_MS = 150;
  // 加载图标：类名以 loading 结尾（北森 psd_page-loading），自己不带文字。lazyloading、loading-done 不算。
  const LOADING_TOKEN = /(?:^|[-_])loading$/i;
  // 带月份的日期：通用路径分不清日历格子，交给日期操作或不填。
  const DATE_VALUE = /^\s*\d{4}\s*[-./年]\s*\d{1,2}/;
  // 通用路径交还前等自己的弹层退场的上限。
  const POPUP_LEAVE_MS = 1000;
  // 通用路径弹层里持续显示加载图标：没有新选项时最多等到平常的这么多倍（正式 8 秒）。
  const GENERIC_LOADING_WAITS = 4;
  // 失败收尾按了 Esc 以后等弹层退场的上限，过了还在才在页面空白处按一下。
  const ESC_LEAVE_MS = 600;
  // #301 对话框、抽屉、模态层。控件在这里面时失败收尾不按 Esc：它会冒泡到对话框（AntD Modal 在外层的 keydown 上关，
  // Element 在 document、window 上听 Esc），对话框一关，里面没保存的内容就没了。
  const DIALOGS = 'dialog, [role="dialog"], [role="alertdialog"], [aria-modal="true"], .ant-modal-wrap, .ant-modal, .ant-drawer, '
    + '.el-dialog__wrapper, .el-dialog, .el-overlay, .el-drawer__wrapper, .el-drawer, .el-message-box__wrapper, .arco-modal-wrapper, .arco-modal, '
    + '.arco-drawer-wrapper, .arco-drawer, .layui-layer, .ivu-modal-wrap, .ivu-drawer-wrap, .modal';
  // 自研组件的对话框按类名认：有一段是 modal、dialog、drawer（也认 MuiDialog 这样带前缀的），后面没有了，
  // 或者紧跟着 wrap、body 这类结构词、CSS Modules 的哈希（sd-Modal-container-2S_vM）。modal-open、modal-isOpen 这类页面状态不算。
  // drawer 也常是页面骨架（daisyUI 的 drawer、drawer-content，Angular Material 的 mat-drawer-container），
  // 只认浮在页面上的：它自己或外面有一层是 position:fixed。
  const DIALOG_WORD = /^(?:modal|dialog|drawer)$/i;
  const PREFIXED_DIALOG = /^[A-Z][a-z]*(?:Modal|Dialog|Drawer)$/;
  const DIALOG_PART = /^(?:wrap|wrapper|container|root|mask|content|body|box|panel|paper|inner|main|layer|popup)$/i;
  // 哈希：带数字，或第二个字符起有大写；isOpen、navBar 这样的驼峰词不算。
  const HASH_PART = /^(?=.*\d|.[^A-Z]*[A-Z])(?![A-Za-z][a-z]+(?:[A-Z][a-z]+)+$)[A-Za-z0-9]{1,10}$/;
  function dialogWord(token) {
    const parts = token.split(/[-_]+/).filter(Boolean);
    const at = parts.findIndex(part => DIALOG_WORD.test(part) || PREFIXED_DIALOG.test(part));
    const next = parts[at + 1];
    return at >= 0 && (next === undefined || DIALOG_PART.test(next) || HASH_PART.test(next)) ? parts[at] : '';
  }
  function dialogOf(node) {
    const body = node?.ownerDocument?.body, View = node?.ownerDocument?.defaultView;
    const floating = el => {
      for (let current = el; current && current !== body; current = current.parentElement) if (View.getComputedStyle(current).position === 'fixed') return true;
      return false;
    };
    for (let current = node?.parentElement; current && current !== body; current = current.parentElement) {
      if (current.matches(antd(current, DIALOGS))) return current;
      const words = String(current.getAttribute('class') || '').split(/\s+/).map(dialogWord).filter(Boolean);
      if (words.some(word => !/drawer$/i.test(word)) || (words.length && floating(current))) return current;
    }
    return null;
  }
  function visibleDialogs(info, h) {
    const doc = info.el.ownerDocument, selector = antd(doc, DIALOGS);
    const candidates = doc.querySelectorAll(`${selector}, [class*="modal" i], [class*="dialog" i], [class*="drawer" i]`);
    return Array.from(candidates).filter(node => !node.contains(info.root)
      && (node.matches(selector) || (node.firstElementChild && doc.defaultView.getComputedStyle(node).position === 'fixed'
        && dialogOf(node.firstElementChild) === node)) && h.visible(node));
  }
  // 在对话框里、控件旁边按一下：控件外面最近的一层，不是输入框、按钮、链接这类会响应的元素。
  function pressSpot(root, dialog) {
    for (let current = root.parentElement; current && dialog.contains(current); current = current.parentElement) {
      if (!current.matches('input, textarea, select, button, a[href], label, summary, [role="button"], [role="link"], [contenteditable="true"]')) return current;
    }
    return null;
  }
  // 按下、松开，不派发 click：网页可能把点了外面当成要保存。
  function press(target) {
    const View = target?.ownerDocument?.defaultView;
    if (!View) return;
    for (const [type, Event] of [['pointerdown', View.PointerEvent], ['mousedown', View.MouseEvent], ['pointerup', View.PointerEvent], ['mouseup', View.MouseEvent]]) {
      if (Event) target.dispatchEvent(new Event(type, { bubbles: true }));
    }
  }
  // 点选后冒出的下一级选项要一直在、组件也一直没显示所选，满这么久才算两级选择。
  const NEXT_LEVEL_MS = 300;
  // #429 地区路径：显示文字里的分隔符（核对时去掉），最前面可以有的国家一级。
  const PATH_SEPARATORS = /[\s\u3000/／>＞→\-－—·•,，、|｜]+/g;
  const COUNTRY_NAMES = /^(?:中国|中国大陆|中华人民共和国)$/;
  const domesticGroup = text => text === '国内' || COUNTRY_NAMES.test(text);
  function dialogRegionMatches(values, chosen, reached, regions) {
    // 已展开的上级可能没点过。跳过上级时必须核对完整层级，不能只凭末级同名放行；允许最前面带一个分组名。
    const parts = values.join('/').split(PATH_SEPARATORS).filter(Boolean);
    if (domesticGroup(parts[0])) parts.shift();
    const named = reached.filter(part => !part.placeholder);
    if (!parts.length || !named.length) return false;
    const labels = chosen.join('/').split(PATH_SEPARATORS).filter(Boolean);
    if (domesticGroup(labels[0])) labels.shift();
    if (labels.length >= named.length && parts.length === labels.length && parts.every((part, index) => part === labels[index])) return true;
    const matches = path => parts.length === path.length && parts.every((part, index) => regions.matches(part, path[index]));
    return matches(reached) || matches(named);
  }
  // 通用路径点了名字以后，新冒出来的下一级要这么久不变才算画好了（一项一项往上加的列表不能只读到前几项）。
  const DRILL_STEADY_MS = 120;
  // arrow、caret 只认在词头的（arrow-icon、el-icon-arrow-right、iconArrow），「narrow」这类不算。
  const EXPAND_CLASS = /(?:^|[-_\s])(?:arrow|caret)|(?:^|[-_\s])(?:expand|expandable|has-?children|submenu|postfix)(?:$|[-_\s])/i;
  const EXPAND_CAMEL = /[a-z](?:Arrow|Caret|Expand)/;
  // 联想框（#404 51job）聚焦后多半不弹建议，要打了字才有：只等这么久，没有就先打字。
  const FREE_TEXT_OPEN_MS = 600;
  // 打字后的建议里没有同名的一项：列表这么久没变、离打字也过了 FREE_TEXT_SETTLE_MS，才认定没有，
  // 免得把聚焦时那次请求晚到的列表当成打字后的结果。
  const FREE_TEXT_STEADY_MS = 500;
  const FREE_TEXT_SETTLE_MS = 1000;
  // 联想框打字后等它自己的建议框出来的上限。Element 防抖后取建议时就先弹出加载中的建议框。
  const FREE_TEXT_TYPED_MS = 1500;
  // 普通文本框写不进时再打一次字，等建议的上限（见 suggest）。
  const SUGGEST_MS = 2000;
  // #377 YUI 2 AutoComplete（SuccessFactors 的 juic.SFLegacyAutoComplete 改自它）：输入框带 yui-ac-input，
  // 外层 div.yui-ac 里的 .yui-ac-container 是建议框，正好一个才认。
  // 原版 YUI 不带 ARIA，扫描时仍是文本框（默认允许直接输入）；开了 forceSelection 写不进的，由 suggest 从建议里选。
  function yuiBox(el, tag = el?.tagName) {
    if (tag !== 'INPUT' || !el.classList?.contains('yui-ac-input')) return null;
    const boxes = el.closest('.yui-ac')?.querySelectorAll('.yui-ac-container') || [];
    return boxes.length === 1 ? boxes[0] : null;
  }
  function describe(target) {
    const el = target?.element || target;
    const tag = el?.tagName;
    // #710 中建有值时右侧图标会变成删除按钮，只点显示文字。
    if (tag === 'HC-SUPER-SELECTOR') return { el, root: el, combo: el.querySelector(HC_INNER), library: 'hc', cascade: false, multiple: false };
    if (yuiBox(el, tag)) return { el, root: target?.root || el, combo: el, library: 'yui', cascade: false, multiple: false };
    const cascadeRoot = isBossCampus(el?.ownerDocument?.location?.hostname) ? el.closest?.('form.ui-form .form-item .ui-cascader2') : null;
    if (cascadeRoot) return { el, root: cascadeRoot, combo: el, library: 'boss', cascade: true,
      multiple: Boolean(cascadeRoot.querySelector('.ui-cascader2__tags')) };
    const rootCandidate = target?.root || el?.closest?.('.ui-select');
    const boss = rootCandidate?.matches?.('.ui-select') && rootCandidate.contains(el) ? rootCandidate : null;
    const triggers = boss?.querySelectorAll(':scope > .ui-select-selection');
    const bossTrigger = triggers?.length === 1 ? triggers[0] : null;
    if (bossTrigger) return { el, root: boss, combo: bossTrigger, library: 'boss', cascade: false,
      multiple: boss.classList.contains('ui-select-multiple') };
    const udRoot = el?.closest?.(UD_ROOT);
    const root = el?.closest?.(antd(el, ROOTS))
      || (udRoot && (!target?.root || target.root === udRoot || udRoot.contains(target.root)
        || (target.root.contains(udRoot) && !target.root.matches?.(antd(target.root, `${ROOTS}, ${ARIA_WIRING}`))))
        ? udRoot : target?.root) || el;
    let library = root?.matches?.(antd(root, ANTD_ROOTS)) ? 'antd'
      : root?.matches?.('.el-select, .el-cascader') ? 'element'
      : root?.matches?.('.arco-select, .arco-cascader') ? 'arco'
      : root?.matches?.('.layui-form-select') ? 'layui'
      : root?.matches?.('.next-select') ? 'fusion' : 'aria';
    if (library === 'aria' && root && !root.matches?.(ARIA_SIGNALS) && !el?.matches?.(ARIA_SIGNALS) && !root.querySelector?.(ARIA_SIGNALS)) library = 'generic';
    // #301 只贴了 role=combobox、没有任何接线（aria-controls、aria-owns、aria-expanded、aria-haspopup）的下拉（飞书 Universe Design 的 .ud__select）：
    // 顺着 ARIA 找不到弹层，选项也没有 role=option。这样的标记不足以按 ARIA 操作，和没有标记一样走通用路径。
    if (library === 'aria' && root && !root.matches?.(ARIA_WIRING) && !el?.matches?.(ARIA_WIRING) && !root.querySelector?.(ARIA_WIRING)) library = 'generic';
    const udMultiple = Boolean(root?.matches?.(UD_ROOT)
      && (root.matches('.ud__select-multiple') || root.querySelector('.ud__select__selector-multiple')));
    if (library === 'generic') {
      return { el, root, combo: el, library, cascade: target?.controlKind === 'cascader', multiple: udMultiple };
    }
    const cascade = target?.controlKind === 'cascader' || root?.matches?.(antd(root, `${ANTD_CASCADERS}, .el-cascader, .arco-cascader, .next-cascader-select`));
    const combo = root?.matches?.('[role="combobox"]') ? root : root?.querySelector?.('[role="combobox"]') || el;
    const multiple = udMultiple || combo?.getAttribute?.('aria-multiselectable') === 'true'
      || root?.matches?.(antd(root, '.ant-select-multiple, .el-select--multiple, .arco-select-multiple, .next-select-multiple, .next-select-tag'))
      || Boolean(root?.querySelector?.(antd(root, '.ant-select-selection-overflow, .ant-select-selection--multiple, .el-select__tags, .el-select__selection .el-tag, .arco-select-view-tag, .next-select-values .next-tag')));
    return { el, root, combo, library, cascade: Boolean(cascade), multiple: Boolean(multiple) };
  }

  function bossValueInput(info) {
    return info.combo.querySelector(':scope > input[type="hidden"]');
  }

  function bossSchoolRegion(info) {
    if (!info.root.matches('.combo-input-container > .content > .ui-select')) return null;
    return trim(info.root.parentElement.parentElement.querySelector(':scope > .ui-dropmenu > .ui-dropmenu-label')?.textContent);
  }
  // #269 联想输入框（智联学校名称、#299 51job 的 el-autocomplete）：本来就允许直接输入。
  // 只认组件类名写明是联想输入框的；单有 aria-autocomplete 的可能是只能从列表里选的下拉。
  // 宿主（control-adapters.js）据此在建议里没有时按文本框填写，这里据此只选同名的建议（见 sameOption）。
  // antd 的 AutoComplete（ant-select-auto-complete，换了前缀的也算）也是：框里的字就是值，没有选中项的标记。
  const AUTOCOMPLETE_TOKEN = /(?:^|[-_])auto-?complete$/i;
  // #301 小米的学校名称是 antd 3 的 combobox 模式（ant-select-combobox）：框里的字就是值，下面只是建议，和 AutoComplete 一样按联想框填。
  const antdAutoComplete = info => info.library === 'antd' && !info.cascade && Boolean(info.root?.matches?.(antd(info.root, '.ant-select-auto-complete, .ant-select-combobox')));
  const fusionAutoComplete = info => info.library === 'fusion' && !info.cascade && Boolean(info.root?.matches?.('.next-select-auto-complete'));
  function acceptsFreeText(ctx) {
    const el = ctx.el, info = describe(ctx.entry);
    if (ctx.kind !== 'custom-select' || el?.tagName !== 'INPUT' || el.readOnly || el.disabled) return false;
    if (!['text', 'search'].includes(el.type)) return false;
    if (antdAutoComplete(info) || fusionAutoComplete(info)) return true;
    if (!['aria', 'generic'].includes(info.library)) return false;
    // #781 飞书 Universe Design 的学校等可编辑联想框：.ud__select 直接包着 .ud__input，不带 .ud__select__selector。
    if (isUdSelect(info) && !info.multiple && !info.cascade && el.closest('.ud__input')
      && !info.root.querySelector('.ud__select__selector')
      && info.root.querySelectorAll('input:not([type="hidden"])').length <= 1) return true;
    // Element Plus 在 el-input 里还套了一层 el-input__wrapper，扫描到的根可能只是输入框。
    // 只认单个输入框自己的外层，不能借同一行其他控件的类名放开自由输入。
    const autocomplete = node => String(node?.className || '').split(/\s+/).some(token => AUTOCOMPLETE_TOKEN.test(token))
      && node.querySelectorAll('input:not([type="hidden"])').length <= 1;
    if (autocomplete(info.root)) return true;
    let node = el.parentElement;
    for (let depth = 0; node && depth < 4; depth++, node = node.parentElement) {
      if (autocomplete(node)) return true;
    }
    return false;
  }
  // #429 多选下拉的已选标签：文字和标签上的删除按钮。按 2026-10-31 在 Chromium 里跑的 antd 5.21.6、ant-design-vue 1.7.8、
  // Element UI 2.15.14、Element Plus 2.8.8 看到的结构：antd 4/5 是 .ant-select-selection-item（在 overflow 的条目里），
  // antd 3 和 ant-design-vue 1.x 是 .ant-select-selection__choice，Element 是 .el-tag（文字在 .el-select__tags-text 里）。
  // antd 6（@rc-component/select 1.x，2026-11-02 在 antd 6.6.8 上看到）的条目外层换成了 .ant-select-content-item，
  // 折起来的一格是 .ant-select-content-item-rest，标签本身还是 .ant-select-selection-item。
  // 折起来的标签（antd 的 maxTagCount 留下「+ 2 ...」，Element 的 collapse-tags 留下「+ 2」）读不全，返回 null。
  // 折起来的那一格：写着「+ 2」「+ 2 ...」「+2…」，没有删除按钮（真组件上都是这样）。选项本身叫「+86」的标签带删除按钮，不算。
  const COLLAPSED_TAG = /^\+\s*\d+\s*(?:\.\.\.|…)?$/;
  const FUSION_COLLAPSED_TAG = /^(?:已选(?:择)?\s*\d+\s*\/\s*\d+\s*项?|\d+\s*\/\s*\d+\s*项?)$/;
  const collapsedTag = tag => !tag.remove && (COLLAPSED_TAG.test(tag.text) || FUSION_COLLAPSED_TAG.test(tag.text));
  function fusionTagText(node) {
    const body = node.querySelector('.next-tag-body');
    if (body) return trim(body.textContent);
    const parts = [];
    const walker = node.ownerDocument.createTreeWalker(node, 4);
    for (let textNode = walker.nextNode(); textNode; textNode = walker.nextNode()) {
      const parent = textNode.parentElement;
      if (parent && !parent.closest('.next-tag-close-btn, .next-sr-only, .next-icon') && shown(parent)) {
        const chunk = trim(textNode.data);
        if (chunk) parts.push(chunk);
      }
    }
    return trim(parts.join(' '));
  }
  function fusionSingleValues(root, el) {
    const box = root.querySelector('.next-select-values');
    if (!box) {
      const value = el?.tagName === 'INPUT' && el.readOnly ? trim(el.value) : '';
      return value && !scope.ResumeProAIHelpers?.isPlaceholderOption(value) ? [value] : [];
    }
    // 外层容器临时折叠或隐藏时，组件根内未被自身隐藏的已选值（:scope > em 等）仍应读出，避免误判为空。
    const locallyShown = node => {
      for (let current = node; current && current !== root.parentElement; current = current.parentElement) {
        if (current.hidden || current.getAttribute?.('aria-hidden') === 'true' || current.classList?.contains('next-sr-only')) return false;
        const css = current.ownerDocument?.defaultView?.getComputedStyle?.(current);
        if (css && (css.display === 'none' || css.visibility === 'hidden')) return false;
      }
      return true;
    };
    if (!locallyShown(box)) return [];
    const skip = '.next-sr-only, .next-select-placeholder, .next-select-trigger-search, input';
    const ems = Array.from(box.querySelectorAll(':scope > em'))
      .filter(node => locallyShown(node) && !node.closest(skip))
      .map(node => trim(node.textContent)).filter(Boolean);
    if (ems.length) return ems;
    const parts = [];
    for (const child of Array.from(box.childNodes)) {
      if (child.nodeType === 3) {
        const chunk = trim(child.data);
        if (chunk) parts.push(chunk);
      } else if (child.nodeType === 1 && !child.matches(`${skip}, .next-icon`) && locallyShown(child)) {
        const walker = box.ownerDocument.createTreeWalker(child, 4);
        for (let textNode = walker.nextNode(); textNode; textNode = walker.nextNode()) {
          const parent = textNode.parentElement;
          if (parent && !parent.closest(`${skip}, .next-icon`) && locallyShown(parent)) {
            const chunk = trim(textNode.data);
            if (chunk) parts.push(chunk);
          }
        }
      }
    }
    const text = trim(parts.join(' '));
    return text && !scope.ResumeProAIHelpers?.isPlaceholderOption(text) ? [text] : [];
  }
  function multiTags(info) {
    const { root, library } = info;
    if (!root?.isConnected) return null;
    if (library === 'antd') {
      // 不折起来的时候 antd 也可能留着这一格，只是看不见（rc-overflow 给 opacity: 0）：看得见、写着「+ N」才算折起来。
      const rest = root.querySelector(antd(root, '.ant-select-selection-overflow-item-rest, .ant-select-content-item-rest'));
      const css = rest?.ownerDocument?.defaultView?.getComputedStyle?.(rest);
      if (rest && !rest.hidden && css?.display !== 'none' && css?.visibility !== 'hidden' && parseFloat(css?.opacity ?? '1') !== 0
        && /^\+\s*\d/.test(trim(rest.textContent))) return null;
      // antd 3 和 ant-design-vue 1.x 的 maxTagCount 把多出来的折成一个写着「+ 2 ...」的 choice（2026-11-01 在 ant-design-vue 1.7.8 上看到）。
      const tags = Array.from(root.querySelectorAll(antd(root, '.ant-select-selection-overflow-item:not(.ant-select-selection-overflow-item-suffix):not(.ant-select-selection-overflow-item-rest) .ant-select-selection-item, '
        + '.ant-select-content-item:not(.ant-select-content-item-suffix):not(.ant-select-content-item-rest) .ant-select-selection-item, .ant-select-selection__choice')), node => ({
        node, text: trim((node.querySelector(antd(node, '.ant-select-selection-item-content, .ant-select-selection__choice__content')) || node).textContent),
        remove: node.querySelector(antd(node, '.ant-select-selection-item-remove, .ant-select-selection__choice__remove')) })).filter(tag => tag.text);
      return tags.some(collapsedTag) ? null : tags;
    }
    if (library === 'element') {
      // 只看选择框自己的标签区（Element UI 2 的 .el-select__tags、Element Plus 的 .el-select__selection）。
      const tags = Array.from(root.querySelectorAll('.el-select__tags .el-tag, .el-select__selection .el-tag'), node => ({ node, text: trim((node.querySelector('.el-select__tags-text') || node).textContent),
        remove: node.querySelector('.el-tag__close') })).filter(tag => tag.text);
      return tags.some(collapsedTag) ? null : tags;
    }
    if (library === 'fusion') {
      const compact = root.querySelector('.next-select-tag-compact');
      const css = compact?.ownerDocument?.defaultView?.getComputedStyle?.(compact);
      if (compact && !compact.hidden && css?.display !== 'none' && css?.visibility !== 'hidden' && parseFloat(css?.opacity ?? '1') !== 0
        && trim(compact.textContent)) return null;
      const tags = Array.from(root.querySelectorAll('.next-select-values .next-tag'))
        .filter(node => shown(node) && !node.closest('.next-sr-only'))
        .map(node => ({ node, text: fusionTagText(node), remove: node.querySelector('.next-tag-close-btn') }))
        .filter(tag => tag.text);
      if (tags.some(collapsedTag)) return null;
      if (!tags.length) {
        const summary = Array.from(root.querySelectorAll('.next-select-values > em'))
          .filter(node => shown(node) && !node.closest('.next-sr-only'))
          .map(node => trim(node.textContent));
        if (summary.some(text => FUSION_COLLAPSED_TAG.test(text) || COLLAPSED_TAG.test(text))) return null;
      }
      return tags;
    }
    if (isUdSelect(info)) {
      const holder = root.querySelector('.ud__select__selector') || root;
      const rest = holder.querySelector('.ud__overflow__rest, .ud__select__selector__rest');
      if (rest && shown(rest) && parseFloat(rest.ownerDocument?.defaultView?.getComputedStyle?.(rest)?.opacity ?? '1') !== 0
        && /^\+\s*\d/.test(trim(rest.textContent))) return null;
      const found = Array.from(holder.querySelectorAll('.ud__tag, .ud__select__selector__tag, .ud__select__selector__selectItem'))
        .filter(node => !node.closest(UD_DROPDOWN) && shown(node));
      const outer = found.filter(node => !found.some(other => other !== node && other.contains(node)));
      const tags = outer.map(node => {
        const remove = node.querySelector('.ud__tag__close, .ud__select__selector__tag__close, .ud__tag__close-icon, [class*="close" i]');
        const textEl = node.querySelector('.ud__tag__content, .ud__tag__text, .ud__select__selector__tag__content, .ud__textOverflow');
        const text = trim(textEl ? textEl.textContent : Array.from(node.childNodes)
          .filter(child => !remove || (child !== remove && !child.contains?.(remove)))
          .map(child => child.textContent).join(''));
        return { node, text, remove };
      }).filter(tag => tag.text);
      return tags.some(collapsedTag) ? null : tags;
    }
    return null;
  }
  function elementCascadeChecked(info) {
    // Element Plus 更新表单时可能重画所有选项。收起后仍可核对原弹层，只认原列唯一的同名项。
    if (!info.lastChoice?.isConnected) {
      if (!info.popup?.isConnected || !info.lastChoiceLabel) return false;
      const column = info.popup.querySelectorAll('.el-cascader-menu')[info.lastChoiceLevel];
      if (!column) return false;
      const matches = Array.from(column.querySelectorAll('.el-cascader-node')).filter(node =>
        trim((node.querySelector(':scope > .el-cascader-node__label') || node).textContent) === info.lastChoiceLabel);
      if (matches.length !== 1) return false;
      info.lastChoice = matches[0];
    }
    const leaf = info.lastChoice;
    if (leaf.getAttribute('aria-checked') === 'true' || leaf.classList.contains('is-checked')
      || leaf.querySelector('input[type="radio"]:checked, .el-radio.is-checked')) return true;
    // 选中的叶子在行首有勾：Element UI 2 用 el-icon-check，Element Plus 用 SVG。加载图标和空占位不算。
    if (!leaf.classList.contains('is-active')) return false;
    const prefix = leaf.querySelector(':scope > .el-cascader-node__prefix');
    if (!prefix || prefix.classList.contains('is-loading') || prefix.querySelector('.is-loading')) return false;
    return prefix.classList.contains('el-icon-check') || prefix.matches('svg') || Boolean(prefix.querySelector('svg'));
  }
  // Element UI（Vue 2）可搜索的下拉：收起时输入框只读、显示已选文字；展开时输入框清空，已选文字挪到占位提示里。
  // 记下收起时的占位提示，展开时占位提示和它不同，就是已选文字（#269 智联）。
  const closedPlaceholder = new WeakMap();
  function selectedTexts(info) {
    const { root, el, library, cascade } = info;
    if (!root?.isConnected) return null;
    if (library === 'hc') return [hcValue(root)].filter(Boolean);
    if (library === 'boss') {
      if (cascade) return trim(el.value).split(/\s*[/／>→]\s*/).filter(Boolean);
      const labels = Array.from(info.combo.querySelectorAll('.ui-select-selected-value')).filter(shown).map(node => trim(node.textContent)).filter(Boolean);
      if (labels.length) return labels;
      const input = info.combo.querySelector('input.ui-select-input');
      return input && trim(input.value) && bossValueInput(info)?.value ? [trim(input.value)] : [];
    }
    // 多选（#429 #785 #781）：一个标签一项；读不全（「+ 2」「已选择 n/m 项」这类折起来的）时返回 null。
    if (info.multiple && !cascade && (['antd', 'element', 'fusion'].includes(library) || isUdSelect(info))) {
      const tags = multiTags(info);
      return tags ? tags.map(tag => tag.text) : null;
    }
    if (library === 'element' && !cascade && el.tagName === 'INPUT' && !root.querySelector('.el-select__wrapper')) {
      if (el.readOnly) closedPlaceholder.set(el, el.placeholder);
      else if (!el.value && closedPlaceholder.has(el) && trim(el.placeholder) && el.placeholder !== closedPlaceholder.get(el)) return [trim(el.placeholder)];
    }
    if (antdAutoComplete(info) || fusionAutoComplete(info)) {
      const text = trim(el.tagName === 'INPUT' ? el.value : '');
      return text ? [text] : [];
    }
    if (library === 'fusion' && !cascade) return fusionSingleValues(root, el);
    if (library === 'generic') {
      // 组件上显示的文字：输入框的值，没有就取组件根里看得见的文字；占位提示不算。
      const text = trim(el.tagName === 'INPUT' ? el.value : '') || shownText(root, el);
      if (!text || scope.ResumeProAIHelpers?.isPlaceholderOption(text) || text === trim(el.getAttribute?.('placeholder'))) return [];
      return [text];
    }
    if (library === 'aria') {
      const explicit = trim(info.combo.getAttribute('aria-valuetext'));
      if (explicit) return [explicit];
    }
    if (library === 'aria' && el.tagName === 'INPUT' && (!el.readOnly || info.requireCommitSignal)) {
      const hidden = root.querySelectorAll('input[type="hidden"]');
      if (hidden.length === 1) return hidden[0].value ? [String(hidden[0].value)] : [];
      // aria-selected in an open popup can describe visual focus rather than a
      // committed value. Editable controls always need a persistent signal.
      // The input may contain a query even after Escape/blur closed the popup.
      // Without an independent selected-state signal, commitment is unknown.
      return el.value ? null : [];
    }
    // AntD 3 和 ant-design-vue 1.x（大易 hotjob、B 站）把已选文字放在 selection-selected-value 里。
    // antd 3 级联的输入框只用于搜索，选中的整条路径写在旁边的 picker-label 里。
    const selector = library === 'antd' ? antd(root, '.ant-select-selection-item, .ant-select-selection-selected-value'
      + (cascade ? ', .ant-cascader-picker-label' : ''))
      : library === 'element' ? '.el-select__selected-item:not(.el-select__input-wrapper):not(.is-transparent), .el-select__tags-text'
      : library === 'arco' ? '.arco-select-view-value, .arco-select-view-tag, .arco-cascader-view-value' : '';
    if (library === 'element' && cascade && (info.requireCascadeSignal || !el.readOnly) && !elementCascadeChecked(info)) return [];
    if (selector) {
      const values = Array.from(root.querySelectorAll(selector)).filter(shown).map(node => trim(node.textContent)).filter(Boolean);
      // Element Plus 展开时会给已选文字也加上 is-transparent。只有自己的列表里有同名的唯一选中项，才不是空框提示。
      if (library === 'element' && !cascade && !values.length && info.combo.getAttribute('aria-expanded') === 'true') {
        const label = root.querySelector('.el-select__selected-item.el-select__placeholder.is-transparent');
        const text = label && shown(label) && trim(label.textContent);
        const selected = text && ownedPopup(info, shown).popup?.querySelectorAll('.el-select-dropdown__item.is-selected[aria-selected="true"]');
        if (selected?.length === 1 && trim(selected[0].textContent) === text) values.push(text);
      }
      // antd 6（@rc-component/select 1.x，2026-11-02 在 antd 6.6.8 上看到）的单选和级联不再套 selection-item：
      // 已选文字直接写在根下面的 .ant-select-content 里（选项带样式时套一层 .ant-select-content-value），旁边是输入框，
      // 搜索时打的字在输入框里；没选时是 .ant-select-placeholder。
      const content = library === 'antd' && !info.multiple && !values.length ? root.querySelector(antd(root, ':scope > .ant-select-content')) : null;
      const contentText = content && shown(content) ? trim(Array.from(content.childNodes).filter(node => node.nodeType === 3
        || (node.nodeType === 1 && !node.matches(antd(node, 'input, .ant-select-placeholder')))).map(node => node.textContent).join('')) : '';
      if (contentText) values.push(contentText);
      if (values.length) return cascade ? values.join(' / ').split(/\s*(?:\/|>|→)\s*/).filter(Boolean) : values;
      // Element UI (Vue 2) stores the committed label directly in its input. Its readonly flag
      // flips while the dropdown opens (#269 智联), so only Element Plus (wrapper markup) stops here.
      if (library !== 'element' || (!cascade && root.querySelector('.el-select__wrapper'))) return [];
    }
    // role=combobox 的外壳里可能一直挂着选项。只读触发器当前显示的标签。
    const value = el.tagName === 'INPUT' ? trim(el.value)
      : el.getAttribute('role') === 'combobox' ? shownText(el, el, true) : '';
    if (!value || scope.ResumeProAIHelpers?.isPlaceholderOption(value)) return [];
    return cascade ? value.split(/\s*(?:\/|>|→)\s*/).filter(Boolean) : [value];
  }
  function queryInput(info) {
    if (info.el?.tagName === 'INPUT') return info.el;
    if (info.library !== 'aria' || !info.root) return null;
    const inputs = Array.from(info.root.querySelectorAll('input[aria-autocomplete="list"], input[aria-autocomplete="both"], input[role="searchbox"], input[type="search"], .ui-select-selection input.ui-select-input'))
      .filter(input => !input.readOnly && !input.disabled && shown(input));
    return inputs.length === 1 ? inputs[0] : null;
  }
  function snapshot(target) {
    const info = describe(target);
    if (!info.root?.isConnected || !info.el?.isConnected) return null;
    // 不记只读状态：有的组件点开下拉时会切换 readonly（#269 智联 Element UI），
    // 那是插件自己的操作，不能被写入前复查当成用户改了字段。
    // Element 的输入框里就是已选文字（展开时清空），已经由 selection 表示。
    return JSON.stringify({ selection: selectedTexts(info),
      ...(info.library === 'boss' && !info.cascade ? { committed: bossValueInput(info)?.value ?? null, region: bossSchoolRegion(info) } : {}),
      query: info.library !== 'element' ? queryInput(info)?.value ?? null : null });
  }
  function hasExistingValue(target) {
    const info = describe(target), values = selectedTexts(info);
    // A query is existing user input which needs overwrite protection, not
    // evidence of a committed selection. The snapshot tracks it separately.
    const query = queryInput(info);
    return values === null || values.length > 0 || Boolean(query && !query.readOnly && query.value);
  }
  // 用户眼前显示的已选文字（#189 保存到「我的信息」用）。读不准就返回 null，不猜；没选返回空数组。
  function readSelection(target) {
    const info = describe(target), texts = selectedTexts(info);
    return texts === null ? null : { texts, cascade: info.cascade };
  }
  // #785 Fusion（@alifd/next）关闭弹层后会去掉 .opened 并给 .next-overlay-inner 加上 fadeOutDown / fadeOutUp，
  // 动画期间或 cache 模式下节点会短暂/持续留在 DOM 里；这类退场中的浮层不算打开，也算已关闭。
  const FUSION_FADE_OUT = /(?:^|\s)(?:fadeOut|zoomOut|slideOut)/;
  function fusionOverlayClosing(node) {
    if (!node) return false;
    const wrapper = node.closest?.('.next-overlay-wrapper');
    if (wrapper && !wrapper.classList.contains('opened')) return true;
    const inner = node.matches?.('.next-overlay-inner') ? node : node.closest?.('.next-overlay-inner');
    return Boolean(inner && FUSION_FADE_OUT.test(String(inner.getAttribute('class') || '')));
  }
  const fusionLayerClosed = (layer, h) => !layer?.isConnected || !h.visible(layer) || fusionOverlayClosing(layer);
  function outerPopup(node) { return node?.closest?.(antd(node, SHELLS)) || node; }
  function popups(doc, visible) {
    const all = Array.from(new Set(Array.from(doc.querySelectorAll(antd(doc, POPUPS)), outerPopup)))
      .filter(node => visible(node) && !fusionOverlayClosing(node));
    return all.filter(node => !all.some(other => other !== node && other.contains(node)));
  }
  // #301 点开之前就看得见的浮层：上一个下拉、联想框、日历没收起或正在退场的那一块（#417 智联、hotjob）。
  // 下一个控件认弹层时跳过它们（见 staleLayer）。组件库的弹层外壳按类名认；别的按类名里的词认，并且自己浮在页面上、里面有字
  // （网页放所有弹层的空外壳不算，不然里面新画的弹层也会被跳过）。
  const FLOATING = '.el-popper, .el-picker-panel, .el-autocomplete-suggestion, .ant-calendar-picker-container, .ant-cascader-menus, .ant-picker-dropdown'
    + `, ${IVIEW_DATE_TRANSFER}, ${MOKA_MENU}, ${UD_DROPDOWN}, .next-select-popup-wrap, .next-date-picker-body, .next-month-picker-body, .next-year-picker-body, .next-range-picker-body, .next-date-picker-panel, .next-month-picker-panel, .next-year-picker-panel, .next-range-picker-panel, .next-date-picker2-wrapper, .next-date-picker2-panel, .next-date-picker2-body, .next-range-picker2-wrapper, .next-range-picker2-panel, .next-range-picker2-body`;
  const FLOATING_WORDS = ['popper', 'popover', 'popup', 'dropdown', 'picker-panel', 'suggest', 'calendar', 'datepicker', 'date-picker']
    .map(word => `[class*="${word}" i]`).join(', ');
  // 只按类名里的词认出的浮层，记下时里面有哪些元素（见 staleLayer）。一块里超过这么多的不记，按装着就算旧的。
  const layerNodes = new WeakMap();
  const LAYER_NODES_MAX = 5000;
  function shownLayers(doc, visible, structuredSelect = false) {
    const View = doc.defaultView;
    const floating = node => ['absolute', 'fixed'].includes(View?.getComputedStyle(node).position);
    const shells = new Set([...popups(doc, visible), ...Array.from(doc.querySelectorAll(antd(doc, FLOATING))).filter(visible)]);
    if (structuredSelect || isBossCampus(doc?.location?.hostname)) doc.querySelectorAll(`${BOSS_POPUP}, ${BOSS_CALENDAR}, ${BOSS_CASCADE}`).forEach(node => { if (visible(node)) shells.add(node); });
    const worded = Array.from(doc.querySelectorAll(FLOATING_WORDS)).filter(node => !shells.has(node) && trim(node.textContent) && visible(node) && floating(node));
    // 组件库的弹层外壳一块只装一个弹层，里面重画了也还是旧的；只按类名里的词认出的可能是网页放弹层的常驻外壳，记下里面原有的元素。
    for (const layer of worded) {
      const nodes = layer.querySelectorAll('*');
      if (nodes.length <= LAYER_NODES_MAX) layerNodes.set(layer, new WeakSet(nodes));
    }
    return new Set([...shells, ...worded]);
  }
  function bossPopup(info, h) {
    if (info.cascade ? info.combo.getAttribute('aria-expanded') !== 'true' : !info.root.classList.contains('ui-select-visible')) return null;
    const selector = info.cascade ? BOSS_CASCADE : BOSS_POPUP;
    const owner = info.cascade ? '.ui-cascader2' : '.ui-select';
    const local = Array.from(info.root.querySelectorAll(selector))
      .filter(node => node.closest(owner) === info.root && h.visible(node));
    const nearby = node => {
      const a = info.combo.getBoundingClientRect(), b = node.getBoundingClientRect();
      return a.width > 0 && b.width > 0 && a.left < b.right && a.right > b.left
        && Math.min(Math.abs(a.bottom - b.top), Math.abs(a.top - b.bottom)) <= 24;
    };
    const transferred = info.cascade ? selector : '.ui-select-dropdown-transfer[data-transfer="true"]';
    const layers = local.length ? local : Array.from(info.el.ownerDocument.querySelectorAll(transferred))
      .filter(node => !node.closest(owner) && h.visible(node) && !staleLayer(node, info) && nearby(node));
    return layers.length > 1 ? { reason: 'ambiguous_popup' } : layers.length === 1 ? { popup: layers[0] } : null;
  }
  // 被点开前就开着的浮层装着、或装着它的一块不是这次点开的。装着这个控件的不算：页面上常驻的大块 listbox、tree。
  // 旧浮层装着它时：组件库的外壳算旧的；只按类名里的词认出的，只有它自己点开前就在这块里才算旧的——
  // 网页放弹层的常驻外壳（或外壳里常驻的包装节点）装着上一题留下的下拉，这次新放进去的日历、下拉不算。
  function staleLayer(node, info) {
    return Array.from(info.before || []).some(old => {
      if (!old.isConnected || old.contains(info.root)) return false;
      if (node === old || node.contains(old)) return true;
      if (!old.contains(node)) return false;
      const known = layerNodes.get(old);
      return !known || known.has(node);
    });
  }
  function ownedPopup(info, visible) {
    const sources = [info.combo, info.el, info.root, ...info.root.querySelectorAll('[aria-controls], [aria-owns]')];
    const ids = new Set(sources.flatMap(node => `${node.getAttribute('aria-controls') || ''} ${node.getAttribute('aria-owns') || ''}`.split(/\s+/).filter(Boolean)));
    // Duplicate ids are invalid HTML but occur in repeated application rows.
    // getElementById would silently pick the first popup and could select a
    // different row's option. Only one visible referenced popup is acceptable.
    // Resolve only declared ids. Attribute-string CSS escaping also works where
    // CSS.escape is unavailable; no page value becomes an executable selector.
    const escaped = id => id.replace(/[\u0000-\u001f\u007f"\\]/g, character => `\\${character.codePointAt(0).toString(16)} `);
    const referenced = Array.from(ids).flatMap(id => Array.from(info.el.ownerDocument.querySelectorAll(`[id="${escaped(id)}"]`)));
    const layers = Array.from(new Set(referenced.map(outerPopup).filter(visible)));
    // Element Plus el-autocomplete: aria-controls names the suggestion layer and aria-owns the list
    // inside it. A referenced layer holding another counts once, unless it also holds the control:
    // that is a page section rather than a popup, and both stay ambiguous.
    const owned = layers.filter(node => !layers.some(other => other !== node && other.contains(node) && !other.contains(info.root)));
    return { hasIds: ids.size > 0, popup: owned.length === 1 ? owned[0] : null, ambiguous: owned.length > 1 };
  }
  function optionNodes(popup, info, level) {
    if (info.cascade) {
      if (info.library === 'boss') {
        const column = Array.from(popup.querySelectorAll('.ui-cascader2-menu__list'))[level];
        return column ? Array.from(column.querySelectorAll('.ui-cascader2-node')) : [];
      }
      if (info.library === 'aria' && popup.getAttribute('role') === 'tree') {
        const parent = level === 0 ? popup : info.pathNodes?.[level - 1];
        if (!parent?.isConnected) return [];
        return Array.from(parent.querySelectorAll('[role="treeitem"]')).filter(node => {
          const ancestor = node.parentElement.closest('[role="treeitem"]');
          return level === 0 ? !ancestor : ancestor === parent;
        });
      }
      const columns = popup.querySelectorAll(antd(popup, '.ant-cascader-menu, .el-cascader-menu, .arco-cascader-list, [role="group"]'));
      const column = columns[level];
      return column ? Array.from(column.querySelectorAll(antd(popup, '.ant-cascader-menu-item, .el-cascader-node, .arco-cascader-list-item, [role="treeitem"], [role="option"]'))) : [];
    }
    if (info.library === 'antd' && isAntdTreePopup(popup, info)) {
      return Array.from(popup.querySelectorAll(antd(popup, 'li[role="treeitem"], .ant-select-tree-treenode')));
    }
    const realSelector = info.library === 'antd' ? antd(popup, '.ant-select-item-option')
      : info.library === 'element' ? '.el-select-dropdown__item'
      : info.library === 'arco' ? '.arco-select-option'
      : info.library === 'layui' ? 'dd:not(.layui-select-tips)'
      : info.library === 'fusion' ? '.next-select-menu-item, .next-menu-item[role="option"]'
      : info.library === 'boss' ? '.ui-dropdown-list .ui-select-item' : '';
    const real = realSelector ? Array.from(popup.querySelectorAll(realSelector)) : [];
    return real.length ? real : Array.from(popup.querySelectorAll('[role="option"]'));
  }
  // 搜索词高亮（北森 react-highlight-words）：「大专及以上」拆成 <mark>大专</mark><span>及以上</span>。
  // 子元素里有 <mark>、并且都是不再往下分的行内元素时，整段文字算一个条目；只在类名上标了 highlighted 的不算。
  const INLINE_TAGS = new Set(['MARK', 'SPAN', 'B', 'EM', 'STRONG', 'I']);
  function highlightedText(node) {
    const children = Array.from(node.children);
    return children.some(child => child.tagName === 'MARK') && children.every(child => INLINE_TAGS.has(child.tagName) && !child.children.length);
  }
  // 只拆「硕士 / Master」这样的双语标签。C/C++、N/A 等纯 ASCII 选项不可截断。
  function splitBilingualSlashLabel(full) {
    if (!full.includes('/')) return { text: full };
    if (/^[\x20-\x7e]+$/.test(full)) return { text: full, asciiSlash: true };
    const [first, ...rest] = full.split(/\s*\/\s*/);
    const translation = rest.join('/');
    return /[^\x00-\x7f]/.test(first) && /^[\x20-\x7e]+$/.test(translation)
      ? { text: first, translation } : { text: full };
  }
  // 有些组件显示原文，有些只显示其中一种语言。data-value 可能是内部编号，不是标签。
  function bilingualAlternatives(option) {
    return option.translation ? [option.full, option.translation] : [];
  }
  // 弹层里的条目：每个只含一段短文字的叶子，往上取到「只装着这一段文字」的最高一层当作可点的条目。
  function genericOptions(popup, h) {
    const hasText = node => Boolean(trim(node.textContent));
    // 弹层自己标了 role=option 就用它；否则按「只含一段短文字」找条目。
    const marked = Array.from(popup.querySelectorAll('[role="option"]')).filter(node => h.visible(node) && hasText(node));
    const leaves = marked.length ? [] : Array.from(popup.querySelectorAll('*')).filter(node => h.visible(node) && hasText(node)
      && (!Array.from(node.children).some(hasText) || highlightedText(node)) && !(node.parentElement && highlightedText(node.parentElement))
      && trim(node.textContent).length <= 40
      && !node.closest('input, textarea, select, button[type="submit"]'));
    const items = marked.slice();
    // 弹层里根本没有单选圈、勾选框时，不去条目旁边找（见 markBeside），大列表每次读都要扫一遍。
    const beside = Boolean(popup.querySelector(`${MARK_INPUTS}, [class*="radio" i], [class*="check" i]`)) ? items : null;
    for (const leaf of leaves) {
      let item = leaf;
      while (item.parentElement && item.parentElement !== popup
        && leaves.filter(other => item.parentElement.contains(other)).length === 1) item = item.parentElement;
      if (!items.includes(item) && !item.querySelector('input, textarea, select')) items.push(item);
    }
    return items.map(node => {
      const full = trim(node.textContent);
      const disabled = node.getAttribute('aria-disabled') === 'true' || DISABLED_CLASS.test(String(node.getAttribute('class') || ''));
      const mark = optionMark(node, hasText, beside, popup);
      return { node, target: mark || clickTarget(node, hasText), mark, ...splitBilingualSlashLabel(full), value: full, full, disabled };
    }).filter(option => !GENERIC_EMPTY.test(option.full) && !GENERIC_ACTION.test(option.full)
      && !option.node.closest('button, [role="button"], [class*="footer" i]'));
  }
  const CALENDAR_CLASS = /(?:^|[-_])(?:date|calendar|datepicker|daterange)(?:$|[-_])|date-?picker/i;
  function looksCalendar(layer, popup, h) {
    const nodes = [popup, layer, ...layer.querySelectorAll('[class]')];
    if (nodes.some(node => CALENDAR_CLASS.test(String(node.className || '')))) return true;
    // 没有类名线索时看内容：一屏里大半是 1～31 的数字，并且有「xxxx年」「x月」这样的标题，才是日期格子
    // （班级排名 1～30 这类数字下拉没有年月标题，不算）。
    const list = genericOptions(popup, h);
    if (!(list.length >= 20 && list.filter(option => /^\d{1,2}$/.test(option.full)).length >= list.length * 0.6)) return false;
    const view = calendarView(layer, h);
    return Boolean(view.headYear || view.headMonth);
  }
  // 点哪里：条目带单选圈、勾选框时点它（北森「勾选 + 确定」式选择框只认圆圈，点文字不算选中）；
  // 否则点文字所在的最里层，事件向外冒泡，网站把点击处理挂在哪一层都收得到。
  const MARK_CLASS = /radio|checkbox|check-?box|checked|unchecked/i;
  const MARK_INPUTS = 'input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"]';
  // 单独一个 disabled 类（class="radio disabled"）和带前后缀的（is-disabled、radio--disabled）都算。
  const DISABLED_CLASS = /(?:^|[\s_-])disabled(?:$|[\s_-])/i;
  // items、popup：通用路径弹层里的全部条目和弹层，给了才在条目旁边找（见 markBeside）。
  function optionMark(node, hasText, items, popup) {
    const marks = Array.from(node.querySelectorAll('input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"], [class]'))
      .filter(el => el.matches('input, [role="radio"], [role="checkbox"]') || (!hasText(el) && MARK_CLASS.test(String(el.getAttribute('class') || ''))));
    const outer = marks.filter(el => !marks.some(other => other !== el && other.contains(el)));
    const picked = outer.length === 1 ? outer[0] : (!outer.length && items ? markBeside(node, hasText, items, popup) : null);
    if (!picked || picked.matches('input')) return picked;
    const inputs = picked.querySelectorAll('input[type="radio"], input[type="checkbox"]');
    return inputs.length === 1 ? inputs[0] : picked;
  }
  // 只有显式禁用信号（disabled 属性、aria-disabled="true"、disabled 类名）才算禁选；
  // 挂在图标自身或外层包装（含原生 radio/checkbox 的外层包装）上都算，不能点这种图标当选中。
  function disabledMark(mark, limit) {
    if (!mark) return false;
    for (let current = mark; current && current !== limit; current = current.parentElement) {
      if (current.disabled || current.getAttribute('aria-disabled') === 'true'
        || DISABLED_CLASS.test(String(current.getAttribute('class') || ''))) return true;
    }
    return false;
  }
  // 非原生输入控件的单选/勾选图标被隐藏（visibility:hidden、display:none、hidden）时不算禁用：
  // 既可能是平时藏着、选中后才显示的装饰勾，也可能是按层级隐藏的单选圈（北森 selectedLevel）。
  // 跳过隐藏图标改点行文字，由下钻或提交核对决定。
  function hiddenMark(mark, limit) {
    if (!mark || mark.matches('input')) return false;
    for (let current = mark; current && current !== limit; current = current.parentElement) {
      if (current.hidden) return true;
      const css = current.ownerDocument?.defaultView?.getComputedStyle?.(current);
      if (css && (css.display === 'none' || css.visibility === 'hidden')) return true;
    }
    return false;
  }
  const markLimit = (option, popup) => option?.node && option.mark && option.node.contains(option.mark) ? option.node.parentElement : popup;
  const activeMark = (option, popup) => option?.mark && !hiddenMark(option.mark, markLimit(option, popup)) ? option.mark : null;
  const activationTarget = (option, popup) => {
    const mark = activeMark(option, popup);
    if (mark) return mark;
    return option.mark ? clickTarget(option.node, el => Boolean(trim(el.textContent))) : (option.target || option.node);
  };
  function clickTarget(node, hasText) {
    let target = node;
    for (let inner = target.firstElementChild; inner; inner = target.firstElementChild) {
      const texty = Array.from(target.children).filter(hasText);
      if (texty.length !== 1 || Array.from(target.childNodes).some(child => child.nodeType === 3 && trim(child.data))) break;
      target = texty[0];
    }
    return target;
  }
  // #301 条目里没有单选圈：北森两级字典的搜索结果在名字后面多一行上级名称（item-text-fullname），条目只取到名字那层，圈在旁边。
  // 往上最多两层、不到弹层，只在不带字的旁支（图标）里找单选、勾选框，正好一个才点，有几个就不猜。
  // 这一层里前面还有别的条目时，圈算前面那一项的：上级名称那行正好是要填的值时，不能点了学校的圈。
  // 圈在条目后面、圈后面还有别的条目时，圈算后面那一项的（圈多半在自己的名字前面），也不借。
  function markBeside(node, hasText, items, popup) {
    const follows = (a, b) => Boolean(a.compareDocumentPosition(b) & 4);
    for (let up = node.parentElement, depth = 0; up && up !== popup && depth < 2; up = up.parentElement, depth += 1) {
      const others = items.filter(other => other !== node && up.contains(other));
      if (others.some(other => follows(other, node))) return null;
      const marks = Array.from(up.children).filter(child => !child.contains(node) && !hasText(child))
        .flatMap(child => [child, ...child.querySelectorAll('*')])
        .filter(el => el.matches(MARK_INPUTS) || MARK_CLASS.test(String(el.getAttribute('class') || '')))
        .filter(el => !(follows(node, el) && others.some(other => follows(el, other))));
      const outer = marks.filter(el => !marks.some(other => other !== el && other.contains(el)));
      if (outer.length) return outer.length === 1 ? outer[0] : null;
    }
    return null;
  }
  // 选择框底部的「确定」：弹层里只有一个看得见的这类按钮时才点；表单的提交、跳转由 click 自己拦下。
  const CONFIRM_TEXT = /^(?:确定|确认|完成|ok|confirm|done)$/i;
  const confirmText = el => trim(el.textContent).replace(/([\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])/g, '$1');
  function confirmButton(layer, h) {
    const found = Array.from(layer.querySelectorAll('*')).filter(el => h.visible(el) && CONFIRM_TEXT.test(confirmText(el))
      && !Array.from(el.children).some(child => CONFIRM_TEXT.test(confirmText(child))));
    return found.length === 1 ? found[0] : null;
  }
  // minOptions：只是点开时至少 2 条，免得把页面的校验提示当成弹层；已经输入了搜索词时 1 条建议也算。
  // 装着单选、勾选的区域多半是旁边的另一道题（点开下拉时它可能因为校验样式变化被记下）：
  // 只有浮在页面上的层（自己或外层是 absolute / fixed 定位，真正的弹层、日历都是）才可能是弹层。
  const CHOICE_SELECTOR = 'input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"], [role="radiogroup"], [class*="radio-group" i], [class*="radiogroup" i], [class*="checkbox-group" i]';
  const MOKA_TRIGGER = '.sd-Select-container, [class*="sd-Select-container-"]';
  const MOKA_ITEM = '.sd-Menu-content-item, [class*="sd-Menu-content-item-"]';
  function isMokaOption(info, option, h) {
    if (!info.el.closest(MOKA_TRIGGER)) return false;
    const row = option.node.closest(MOKA_ITEM) || option.node.querySelector(MOKA_ITEM);
    return Boolean(row?.closest(MOKA_MENU) && h.visible(row) && trim(row.textContent) === option.full);
  }
  function isUdOption(info, option, h) {
    if (!isUdSelect(info)) return false;
    const row = option.node.closest(UD_ITEM) || option.node.querySelector(UD_ITEM);
    return Boolean(row?.closest(UD_DROPDOWN) && h.visible(row) && trim(row.textContent) === option.full);
  }
  function udPopup(info, h) {
    if (!isUdSelect(info)) return null;
    const doc = info.el.ownerDocument;
    const local = Array.from(info.root.querySelectorAll(UD_DROPDOWN))
      .filter(node => node.closest(UD_ROOT) === info.root && h.visible(node) && !staleLayer(node, info));
    if (local.length) {
      const outer = local.filter(node => !local.some(other => other !== node && other.contains(node)));
      return outer.length > 1 ? { reason: 'ambiguous_popup' } : outer.length === 1 ? { popup: outer[0], layer: outer[0] } : null;
    }
    const c = info.root.getBoundingClientRect();
    const near = node => {
      const r = node.getBoundingClientRect();
      return r.right > c.left - 16 && r.left < c.right + 16 && r.top <= c.bottom + 60 && r.bottom >= c.top - 60;
    };
    const fresh = Array.from(doc.querySelectorAll(UD_DROPDOWN))
      .filter(node => !node.closest(UD_ROOT) && h.visible(node) && !info.before?.has(node) && !staleLayer(node, info));
    const outer = fresh.filter(node => !fresh.some(other => other !== node && other.contains(node)));
    if (!outer.length) return null;
    const nearby = outer.filter(near);
    const picked = nearby.length ? nearby : outer;
    return picked.length > 1 ? { reason: 'ambiguous_popup' } : picked.length === 1 ? { popup: picked[0], layer: picked[0] } : null;
  }
  function udOptions(popup, h) {
    const items = Array.from(popup.querySelectorAll(UD_ITEM)).filter(node => h.visible(node) && trim(node.textContent));
    return items.map(node => {
      const full = trim(node.textContent);
      const disabled = node.getAttribute('aria-disabled') === 'true'
        || DISABLED_CLASS.test(String(node.getAttribute('class') || ''))
        || Boolean(node.querySelector('input[disabled]'));
      const label = node.querySelector('.ud__textOverflow') || node;
      return {
        node,
        target: clickTarget(label, el => Boolean(trim(el.textContent))),
        mark: null,
        ...splitBilingualSlashLabel(full),
        value: node.getAttribute('data-value') ?? full,
        full,
        disabled
      };
    }).filter(option => !GENERIC_EMPTY.test(option.full) && !GENERIC_ACTION.test(option.full));
  }
  function neighbourQuestion(node, h) {
    if (!Array.from(node.querySelectorAll(CHOICE_SELECTOR)).some(el => h.visible(el) || el.closest('label, [class*="radio" i], [class*="checkbox" i]'))) return false;
    for (let current = node; current && current.nodeType === 1; current = current.parentElement) {
      const position = current.ownerDocument.defaultView.getComputedStyle(current).position;
      if (position === 'absolute' || position === 'fixed') return false;
    }
    return true;
  }
  function genericPopupFrom(node, info, h, minOptions = 2) {
    if (!node?.isConnected || node.nodeType !== 1 || !h.visible(node) || node.contains(info.root)
      || (info.root.contains(node) && !innerPopup(node, info.root, info.el))) return null;
    if (node.getAttribute('role') === 'alert' || GENERIC_NOISE.test(String(node.className || ''))) return null;
    if (neighbourQuestion(node, h)) return null;
    const list = genericOptions(node, h);
    // Moka / Universe Design 的菜单和条目都能从组件结构确认。只有一个正式选项时也能认出弹层。
    if (list.length < minOptions && !(list.length === 1 && (isMokaOption(info, list[0], h) || isUdOption(info, list[0], h)))) return null;
    // 整页大小的外壳里只取装着全部条目的最小容器，再看它是不是贴着控件。
    let box = list[0].node.parentElement;
    while (box && box !== node && !list.every(option => box.contains(option.node))) box = box.parentElement;
    box = box || node;
    // 贴着控件：弹层外壳或条目列表任意一个与控件左右有重叠、上下重叠或相距 60px 以内。
    // 北森的弹层有时盖住输入框（搜索框占了原位置），有时在下方、列表上面还隔着搜索框。
    const c = info.root.getBoundingClientRect();
    const near = el => {
      const r = el.getBoundingClientRect();
      return r.right > c.left - 16 && r.left < c.right + 16 && r.top <= c.bottom + 60 && r.bottom >= c.top - 60;
    };
    return near(box) || near(node) ? box : null;
  }
  // AntD 3 / ant-design-vue 1.x 没有选项（还在加载）时把加载圈或「暂无数据」做成一个禁用的 role=option 条目，弹层带 --empty。
  function antdNotFound(popup, nodes) {
    if (popup.matches(antd(popup, '.ant-select-dropdown--empty'))) return true;
    const only = nodes.length === 1 ? nodes[0] : null, text = trim(only?.textContent);
    return Boolean(only?.matches(antd(only, '[aria-disabled="true"], .ant-select-dropdown-menu-item-disabled'))
      && (only.querySelector(antd(only, '.ant-empty, .ant-spin')) || !text || GENERIC_EMPTY.test(text)));
  }
  // 列表周围的字（见 GENERIC_COUNTER）认弹层时照样算上：左侧还在加载时，点开后只看得到右侧这一栏。
  // 比对和诊断里的「有没有选项」不算它们，免得空列表算成有选项、和同名的真选项撞成歧义。
  function layerWord(option, popup) {
    if (GENERIC_PROMPT.test(option.full) || GENERIC_RESULT_COUNT.test(option.full) || /^[/／>＞→]+$/.test(option.full)) return true;
    // 列表为空时左侧一栏只剩面包屑，条目往上合并会把它整个装进来：条目里的字全是面包屑的也算。
    const crumb = Array.from(option.node.querySelectorAll('[class]')).find(node => BREADCRUMB_CLASS.test(node.getAttribute('class') || ''));
    if (crumb && trim(crumb.textContent) === option.full) return true;
    for (let node = option.mark ? option.node : option.target; node && node !== popup; node = node.parentElement) {
      if (BREADCRUMB_CLASS.test(node.getAttribute('class') || '') || GENERIC_COUNTER.test(trim(node.textContent))) return true;
    }
    return false;
  }
  function options(popup, info, level, h) {
    if (info.library === 'generic') {
      if (isUdSelect(info) && (popup.matches?.(UD_DROPDOWN) || popup.querySelector?.(UD_ITEM))) {
        const ud = udOptions(popup, h);
        if (ud.length) return ud;
      }
      return genericOptions(popup, h).filter(option => !layerWord(option, popup));
    }
    if (info.library === 'aria' && !info.cascade && isUdSelect(info)
      && (popup.matches?.(UD_DROPDOWN) || popup.querySelector?.(UD_ITEM)) && !popup.querySelector?.('[role="option"]')) {
      const ud = udOptions(popup, h);
      if (ud.length) return ud;
    }
    const nodes = optionNodes(popup, info, level).filter(h.visible);
    // 这样的弹层还不是选项列表：按没有选项接着等。
    if (info.library === 'antd' && !info.cascade && antdNotFound(popup, nodes)) return [];
    if (info.library === 'antd' && !info.cascade && isAntdTreePopup(popup, info)) {
      const treeItemSel = antd(popup, 'li[role="treeitem"], .ant-select-tree-treenode');
      const ownPart = (node, sel) => Array.from(node.querySelectorAll(antd(node, sel)))
        .find(el => el.closest(treeItemSel) === node) || null;
      const hasCheckboxes = Boolean(popup.querySelector(antd(popup, '.ant-select-tree-checkbox')));
      const mapped = [];
      for (const node of nodes) {
        const title = ownPart(node, '.ant-select-tree-title');
        const wrapper = ownPart(node, '.ant-select-tree-node-content-wrapper');
        const labelEl = title || wrapper;
        if (!labelEl || !h.visible(labelEl)) continue;
        const text = trim(labelEl.textContent);
        if (!text) continue;
        const checkbox = ownPart(node, '.ant-select-tree-checkbox');
        const switcher = ownPart(node, '.ant-select-tree-switcher');
        const childTree = ownPart(node, '.ant-select-tree-child-tree, [role="group"]');
        const isBranch = Boolean(childTree || (switcher
          && !antdHas(switcher, 'ant-select-tree-switcher-noop')
          && !antdHas(node, 'ant-select-tree-treenode-switcher-noop')));
        const checkboxVisible = Boolean(checkbox && h.visible(checkbox));
        const checkboxDisabled = Boolean(checkbox && (checkbox.getAttribute('aria-disabled') === 'true'
          || antdHas(checkbox, 'ant-select-tree-checkbox-disabled')));
        const nodeDisabled = node.getAttribute('aria-disabled') === 'true'
          || antdHas(node, 'ant-select-tree-treenode-disabled')
          || antdHas(node, 'ant-select-tree-treenode-checkbox-disabled')
          || Boolean(wrapper && (wrapper.getAttribute('aria-disabled') === 'true'
            || antdHas(wrapper, 'ant-select-tree-node-content-wrapper-disabled')))
          || Boolean(node.disabled);
        const disabled = nodeDisabled || checkboxDisabled
          || (isBranch && ((hasCheckboxes && !checkboxVisible) || (!wrapper && !checkboxVisible)));
        const target = checkboxVisible && !checkboxDisabled ? checkbox : (wrapper || title || node);
        mapped.push({
          node, target, checkbox: checkbox || null, wrapper, text,
          value: node.getAttribute('data-value') ?? node.getAttribute('value') ?? text,
          disabled, leaf: !isBranch, tree: true
        });
      }
      const leafTexts = new Set(mapped.filter(item => item.leaf && !item.disabled).map(item => trim(item.text)));
      return mapped.map(item => !item.leaf && !item.disabled && leafTexts.has(trim(item.text))
        ? { ...item, disabled: true } : item);
    }
    return nodes.map(node => {
      const label = node.querySelector(antd(node, '.ant-select-item-option-content, .el-cascader-node__label, .arco-cascader-list-item-label, .ui-cascader2-node__label, .next-menu-item-text')) || node;
      const text = info.library === 'aria' && info.cascade ? trim(node.getAttribute('aria-label') || Array.from(node.childNodes)
        .filter(child => child.nodeType !== 1 || !child.matches('[role="group"]')).map(child => child.textContent).join(' ')) : trim(label.textContent);
      return { node, text, value: node.getAttribute('data-value') ?? node.getAttribute('value') ?? text,
        disabled: node.getAttribute('aria-disabled') === 'true' || node.matches(antd(node, '.ant-select-item-option-disabled, .ant-cascader-menu-item-disabled, .is-disabled, .arco-select-option-disabled, .arco-cascader-list-item-disabled, .layui-disabled, .next-disabled'))
          || (info.library === 'boss' && node.classList.contains('ui-select-item-disabled')) || Boolean(node.disabled) };
    });
  }
  // #301 虚拟列表（antd 4/5/6 默认、Element Plus el-select-v2）只画出看得见的十来项，同名的一项可能还在屏外。
  // 装着选项、能滚动的那一层，内容比画出来的选项和文字高出大半行以上，就算列表不全；里面画全了的（短的、不虚拟的长列表）不算。
  // 量不出高度（没有排版，jsdom）时只看虚拟列表的类名；真浏览器里画出的选项都有高度，走不到这里。
  // antd 不管长短都套着 rc-virtual-list，只有滚动条说明在虚拟滚动。
  const VIRTUAL_MARKS = '[class*="virtual" i]:not(.rc-virtual-list):not(.rc-virtual-list-holder):not(.rc-virtual-list-holder-inner), .el-vl__wrapper, [class*="recycle-scroller" i]';
  // 装着这些选项、能滚动的那一层：从装着全部选项的最小一层往上找，到 limit 为止。没有就返回 null。
  function listScroller(nodes, limit) {
    const View = limit.ownerDocument.defaultView;
    let box = nodes[0].parentElement;
    while (box && box !== limit && !nodes.every(node => box.contains(node))) box = box.parentElement;
    for (let node = limit.contains(box) ? box : null; node; node = node === limit ? null : node.parentElement) {
      const overflow = View.getComputedStyle(node).overflowY;
      if (!overflow || overflow === 'visible') continue;
      if (node.scrollHeight > node.clientHeight + 1) return node;
      // 先碰到原生滚动区（auto、scroll）而它自己不用滚：选项在里面画全了。外面 overflow:hidden 的一层多出来的
      // 可能只是被推到外面的滚动条（Element UI 2 的 el-scrollbar 用负外边距藏原生滚动条，Windows 上多出 15px 左右）。
      if (/^(?:auto|scroll|overlay)$/.test(overflow)) return null;
    }
    return null;
  }
  // 滚动层里元素的排版位置：按排版位置量（offsetTop），弹层打开动画从 scale(0) 起（antd 刚画出选项时就是），
  // 看到的大小是 0，排版位置不受影响。滚动层里面各层自己的平移也算上：TanStack Virtual、vue-virtual-scroller 每项都在 top:0，
  // 靠 transform 排开；rc-virtual-list 整屏一起 translateY。滚动层外面的变换（打开动画）对每一项都一样，不用管。
  // 同一项滚到哪里量都一样（2026-11-03 在 antd 4.24.16、6.6.8 和 Element Plus 2.8.8 的 el-select-v2 上看到）。
  function layoutTops(scroller) {
    const View = scroller.ownerDocument.defaultView;
    const shifts = new Map();
    const shift = node => {
      if (!node || node === scroller) return 0;
      if (!shifts.has(node)) {
        const matrix = /^matrix(3d)?\(([^)]*)\)/.exec(View.getComputedStyle(node).transform || '');
        const values = matrix ? matrix[2].split(',').map(Number) : [];
        shifts.set(node, (values[matrix?.[1] ? 13 : 5] || 0) + shift(node.parentElement));
      }
      return shifts.get(node);
    };
    return el => { let y = shift(el); for (let node = el; node; node = node.offsetParent) y += node.offsetTop || 0; return y; };
  }
  const listLimit = (popup, layer) => {
    const base = layer?.isConnected && layer.contains(popup) ? layer : popup;
    return base?.closest?.('.next-select-menu-wrapper') || base;
  };
  function partialList(list, popup, layer) {
    const nodes = list.map(option => option.node).filter(node => node?.isConnected);
    if (!nodes.length || !popup?.isConnected) return false;
    const marked = [popup, layer].some(node => node?.isConnected && (node.matches(VIRTUAL_MARKS) || Boolean(node.querySelector(VIRTUAL_MARKS))));
    const rows = nodes.map(node => node.offsetHeight).filter(height => height > 0).sort((a, b) => a - b);
    if (!rows.length) return marked;
    const scroller = listScroller(nodes, listLimit(popup, layer));
    if (!scroller) return false;
    // 画出来的一段：选项，加上里面的文字（分组标题）和输入框。
    const parts = [...nodes, ...Array.from(scroller.querySelectorAll('*')).filter(el => el.matches('input, textarea, select')
      || (trim(el.textContent) && !Array.from(el.children).some(child => trim(child.textContent))))];
    const layoutTop = layoutTops(scroller);
    let top = Infinity, bottom = -Infinity;
    for (const el of parts) {
      if (!(el.offsetHeight > 0)) continue;
      const y = layoutTop(el);
      top = Math.min(top, y); bottom = Math.max(bottom, y + el.offsetHeight);
    }
    if (!(bottom > top)) return marked;
    // 滚动层自己的上下内边距不算没画出来。没画出来的选项按整行留位置，比一行略少的空白（底部的加载图标位）也不算。
    const css = scroller.ownerDocument.defaultView.getComputedStyle(scroller);
    const padding = (parseFloat(css.paddingTop) || 0) + (parseFloat(css.paddingBottom) || 0);
    return scroller.scrollHeight - padding - (bottom - top) > Math.max(rows[Math.floor(rows.length / 2)] * 0.8, 20);
  }
  // #429 不能搜索的虚拟列表（antd 4/5/6 的 rc-virtual-list、Element Plus 的 el-select-v2）只画出一屏，屏外的选项不在页面上。
  // 把装着选项的滚动层从头往下一屏一屏地滚（每次少滚一行，前后两屏叠着一行），每滚一次等画出来的选项停住 SCAN_STEADY_MS，
  // 按排版位置记下见过的每一项（文字相同、位置差不到半行的算同一项）。滚到底以后再等 SCAN_TAIL_MS，列表变长了就接着滚。
  // 滚完了也说不准看全了没有：懒加载的下一页可能过了 SCAN_TAIL_MS 才接上，到底时也没有靠得住的结束标记
  // （rc-select、el-select-v2 的选项都没有 aria-setsize，onPopupScroll 懒加载不留痕迹，加载圈也不一定有）。
  // 所以和列表不全时一样（见 match 的 partial）：只认完全相同、归一化相同或同一个意思的另一种写法的一项，
  // 不靠「包含」去猜（要「北京大学」，不选先看到的「北京大学医学部」），几项都对得上也不选。
  // 对上的一项滚回它那一屏，按文字和位置认出来交回去；点之前用 again() 按同样的办法再认一次（滚动后重画换了节点也认得出），
  // 当场认不出就等列表停住再认，还认不出报 options_not_rendered、滚回原处。
  // 找到以后这两次等列表停住各自最多等 SCAN_SETTLE_MS，不受 SCAN_MS 限制：扫描可能刚好把时间用完。
  // 一开始量不出行高、找不到滚动层（列表刚画出来），也先等列表停住再量一次。
  // 下面这些都按没有匹配的选项报：滚了以后画出来的选项盖不住看得见的这一段（列表不跟着滚动重画）、滚不动、
  // 滚了 SCAN_SCREENS 屏或 SCAN_MS 还没到底（越滚越长的懒加载、一直在变的列表；等列表停住的时间也算在里面）。
  // 滚着滚着这个滚动层里没有画出来的选项了（弹层中途收起、换了一个），按 options_not_rendered 报。
  // 没找到、出错时都滚回原处。
  // read 读弹层里当前画出来的选项。
  const SCAN_SCREENS = 50, SCAN_STEADY_MS = 80, SCAN_MS = 8000, SCAN_TAIL_MS = 500, SCAN_SETTLE_MS = 400;
  async function scanList(ctx, h, read, popup, layer, value, englishLevel) {
    if (!popup?.isConnected) return { reason: 'no_option_match' };
    const started = Date.now();
    const left = () => SCAN_MS - (Date.now() - started);
    const keyOf = option => `${option.value}\u0000${option.text}`;
    // 等画出来的选项停住 SCAN_STEADY_MS，最多等 limit。
    const settle = limit => {
      let last = null, since = Date.now();
      return h.waitUntil(ctx, popup.ownerDocument.documentElement, () => {
        const list = read(), key = list.map(keyOf).join('\n');
        if (key !== last) { last = key; since = Date.now(); }
        return list;
      }, () => Date.now() - since >= SCAN_STEADY_MS, Math.max(0, limit));
    };
    // 装着选项的滚动层，和一行的高度（画出来的选项取中间的高度）。
    const measure = list => {
      const nodes = list.map(option => option.node).filter(node => node?.isConnected);
      const heights = nodes.map(node => node.offsetHeight).filter(height => height > 0).sort((a, b) => a - b);
      return { scroller: nodes.length ? listScroller(nodes, listLimit(popup, layer)) : null, row: heights[Math.floor(heights.length / 2)] || 0 };
    };
    let { scroller, row } = measure(read());
    if (!scroller || !row) {
      const settled = await settle(SCAN_SETTLE_MS);
      if (settled.reason && settled.reason !== 'verification_timeout') return { reason: settled.reason };
      ({ scroller, row } = measure(read()));
      if (!scroller || !row) return { reason: 'no_option_match' };
    }
    const home = scroller.scrollTop;
    // 画出来的选项和它们在滚动内容里的位置。
    const placed = list => {
      const top = layoutTops(scroller), base = top(scroller);
      return list.filter(option => option.node?.isConnected && scroller.contains(option.node)).map(option => ({ option, at: top(option.node) - base }));
    };
    let found = null;
    try {
      const seen = [];
      let previous = -1;
      for (let screen = 0, target = 0; ; screen++) {
        // 剩下的时间不够等列表停住一次，也算滚满了上限。
        if (screen >= SCAN_SCREENS || left() < SCAN_STEADY_MS) return { reason: 'no_option_match' };
        scroller.scrollTop = target;
        const settled = await settle(Math.min(h.timeoutMs ?? 2000, left()));
        if (settled.reason) return { reason: settled.reason === 'verification_timeout' ? 'no_option_match' : settled.reason };
        // 这个滚动层里没有画出来的选项了：弹层中途收起或换了一个，不再滚。
        const shown = placed(settled.value);
        if (!shown.length) return { reason: 'options_not_rendered' };
        const view = scroller.scrollTop, bottom = Math.min(view + scroller.clientHeight, scroller.scrollHeight);
        if (view <= previous) return { reason: 'no_option_match' };
        previous = view;
        // 看得见的这一段从上到下都有画出来的选项（两头各差不到一行，留给分组标题这类不是选项的一行）。
        if (Math.min(...shown.map(item => item.at)) > view + row
          || Math.max(...shown.map(item => item.at + (item.option.node.offsetHeight || row))) < bottom - row) return { reason: 'no_option_match' };
        for (const { option, at } of shown) {
          if (!seen.some(entry => entry.key === keyOf(option) && Math.abs(entry.at - at) < row / 2)) {
            seen.push({ key: keyOf(option), at, text: option.text, value: option.value, full: option.full, disabled: option.disabled });
          }
        }
        target = view + Math.max(scroller.clientHeight - row, row);
        if (bottom < scroller.scrollHeight - 1) continue;
        // 到底了：再等 SCAN_TAIL_MS 看列表还变不变长（懒加载接上了下一页），变长了接着往下滚。
        const height = scroller.scrollHeight;
        const tail = await h.waitUntil(ctx, scroller.ownerDocument.documentElement, () => scroller.scrollHeight, now => now > height, Math.max(0, Math.min(SCAN_TAIL_MS, left())));
        if (tail.reason && tail.reason !== 'verification_timeout') return { reason: tail.reason };
        if (tail.value > height) continue;
        break;
      }
      const list = seen.sort((a, b) => a.at - b.at);
      const matched = ctx.entry?.binding?.mainlandChina !== undefined
        ? countryOption(list, value, ctx.entry.binding, h.helpers)
        : match(list, value, h.helpers, true, englishLevel, true);
      if (!matched.option) return { reason: matched.reason };
      const wanted = matched.option;
      const locate = list => placed(list).find(({ option, at }) => keyOf(option) === wanted.key && Math.abs(at - wanted.at) < row / 2)?.option || null;
      // 等列表停住再认这一项；等满了还在变，就按当时画出来的认。
      const settledHit = async () => {
        const settled = await settle(SCAN_SETTLE_MS);
        if (settled.reason && settled.reason !== 'verification_timeout') return { reason: settled.reason };
        const hit = locate(settled.value || read());
        return hit ? { option: hit } : { reason: 'options_not_rendered' };
      };
      // 滚回这一项所在的一屏（放在中间），按文字和位置认出它。
      scroller.scrollTop = Math.max(0, wanted.at - (scroller.clientHeight - row) / 2);
      const shown = await settledHit();
      if (!shown.option) return shown;
      found = { option: shown.option, again: async () => {
        const now = locate(read());
        const checked = now ? { option: now } : await settledHit();
        if (!checked.option) scroller.scrollTop = home;
        return checked;
      } };
      return found;
    } finally {
      if (!found) scroller.scrollTop = home;
    }
  }
  // 国家/地区核对过证件后，包含关系只能解释为什么没选，不能用来另选一项。
  function unmatchedOptionReason(list, value, helpers, partial) {
    if (partial) return 'no_option_match';
    const target = helpers.normalizeText(value);
    const possible = list.filter(option => {
      if (helpers.isPlaceholderOption(option)) return false;
      const text = helpers.normalizeText(option.text);
      return text.includes(target) || target.includes(text);
    });
    return possible.length > 1 ? 'ambiguous_option' : 'no_option_match';
  }
  function countryOption(list, value, binding, helpers, partial = false) {
    const wanted = helpers.controlChoiceValue(binding, list, value);
    // 首屏之外可能还有单列的「中国」，看全之前只选原文。
    if (wanted === null || (partial && !helpers.isSameOptionText(wanted, value))) return { reason: 'no_option_match' };
    if (wanted === '') return { reason: 'ambiguous_option' };
    // 「中国大陆」的内部值也可能是「中国」，不能让它盖过已经核对过证件的选项文字。
    const hits = list.filter(option => !helpers.isPlaceholderOption(option) && helpers.isSameOptionText(option.text, wanted));
    if (!hits.length) return { reason: unmatchedOptionReason(list, wanted, helpers, partial) };
    return hits.length === 1 ? { option: hits[0] } : { reason: 'ambiguous_option' };
  }
  // partial：列表不全（见 partialList），或滚着看过、说不准看全了没有（见 scanList）。只认完全相同、归一化相同或同一个意思的
  // 另一种写法（#429，ai-helpers.js 的 OPTION_SYNONYMS）的一项，不靠「包含」去猜，几项都沾边也按没有匹配，好去搜索或滚着往下找。
  // 英语等级的同义项要读完当前列表或滚到底再核对，免得第一屏看不到另一个同义项。联想框见 sameOption。
  function match(list, value, helpers, partial = false, englishLevel = false, scanned = false) {
    // 英文译名只按整段匹配，仍由同一套禁用、重名和不完整列表规则判定。点击和回读保留原选项。
    const original = list;
    if (list.some(option => option.translation)) {
      const target = trim(value).toLowerCase();
      list = list.map(option => option.translation?.toLowerCase() === target ? { ...option, text: option.translation } : option);
    }
    const allowEnglishSynonyms = englishLevel && (!partial || scanned);
    const same = option => [option.value, option.text].some(text => trim(text) === trim(value)
      || (helpers.isSameOptionText ? helpers.isSameOptionText(text, value, allowEnglishSynonyms) : helpers.normalizeText(text) === helpers.normalizeText(value)));
    const index = helpers.findSelectOptionIndex(list, value, englishLevel);
    // 列表完整时也不能靠包含匹配把 C 选成 C/C++。
    if (index >= 0 && (partial || list[index].asciiSlash) && !same(list[index])) return { reason: 'no_option_match' };
    if (index < 0) {
      if (allowEnglishSynonyms && list.filter(option => !helpers.isPlaceholderOption(option) && same(option)).length > 1) {
        return { reason: 'ambiguous_option' };
      }
      return { reason: unmatchedOptionReason(list, value, helpers, partial) };
    }
    // Preserve native first-exact semantics, but never guess between indistinguishable
    // custom choices. Re-running the same resolver without the winner exposes ties.
    const remaining = list.map((option, at) => at === index ? { ...option, disabled: true } : option);
    const another = helpers.findSelectOptionIndex(remaining, value, englishLevel);
    if (another >= 0) {
      const exact = option => [trim(option.value), trim(option.text)].includes(trim(value));
      const normalized = option => [option.value, option.text].some(text => helpers.normalizeText(text) === helpers.normalizeText(value));
      if ((exact(list[index]) && exact(list[another])) || (!exact(list[index]) && normalized(list[index]) && normalized(list[another]))) return { reason: 'ambiguous_option' };
    }
    return { option: original[index] };
  }
  // 联想框的建议（#301，网页先给出的和插件打字后的都是）：只认和要填的字相同的一项。逐字相同（去掉首尾空白）优先，
  // 没有再看归一化后相同（大小写、空格、括号）；包含、被包含都不算（要填「北京大学」，不选「北京大学医学部」）。
  function sameOption(list, value, helpers) {
    const usable = list.filter(option => !option.disabled);
    const texts = option => [option.text, option.value, option.full, option.translation].filter(text => text != null).map(String);
    const exact = usable.filter(option => texts(option).some(text => trim(text) === trim(value)));
    const pool = exact.length ? exact : usable.filter(option => texts(option).some(text => helpers.normalizeText(text) === helpers.normalizeText(value)));
    return pool.length === 1 ? { option: pool[0] } : { reason: pool.length > 1 ? 'ambiguous_option' : 'no_option_match' };
  }
  function bossOption(list, value, label, helpers) {
    const exact = sameOption(list, value, helpers);
    if (exact.reason !== 'no_option_match') return exact;
    const education = list.filter(option => !option.disabled && helpers.bossEducationOptionMatches(option.text, value, label));
    if (education.length) return education.length === 1 ? { option: education[0] } : { reason: 'ambiguous_option' };
    if (/^英语(?:能力)?等级$/.test(label)) {
      const level = helpers.cetLevel(trim(value).replace(/\s*[（(]\s*\d+(?:\.\d+)?\s*分?\s*[）)]$/, ''));
      if (level) {
        const hits = list.filter(option => !option.disabled && helpers.cetLevel(option.text) === level);
        if (hits.length) return hits.length === 1 ? { option: hits[0] } : { reason: 'ambiguous_option' };
      }
    }
    return exact;
  }
  // #269 日历（北森 phoenix-date-picker、Element el-date-picker 等）：认弹层里写着「2026年」「10月」的年月标题、
  // 年/月/日格子和左右翻页按钮，按 年 → 月 → 日 逐级点；日历自带能打字的日期框时先直接输入。
  // 资料只有年月、日历要选到日时选 1 号，并告诉宿主（dayDefaulted），结果里写明。
  function isPresentDate(text) {
    const value = trim(text);
    // 隔离加载时也要认出日历自带的「至今」，与 ai-helpers.js 的日期值词表一致。
    return scope.ResumeProAIHelpers?.isPresentDate?.(value) ?? /^(?:至今|至今在读|今|现在|present|now|till now|to date)$/i.test(value);
  }
  const CN_MONTHS = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二'];
  const YEAR_RANGE = /^\d{4}(?:\s*年)?\s*[-–~至]\s*\d{4}(?:\s*年)?$/;
  const OTHER_MONTH = /(?:prev|last|next|other|pre)[-_]?month|disabled|outside|out-of/i;
  // iView 的日期格是 span > em。周数的格子和日期用同一个基类，不能当成具体某天。
  const CALENDAR_CELL = 'td, [role="gridcell"], .ivu-date-picker-cells-cell:not(.ivu-date-picker-cells-cell-week-label)';
  const TIME_COLUMN_TOKEN = /(?:^|[\s_-])(?:time|hour|minute|second)(?:$|[\s_-])/i;
  const DATE_TOKEN = /(?:^|[\s_-])(?:date|calendar|day)(?:$|[\s_-])/i;
  // 标成选中的日子（ant-calendar-selected-day、is-selected、aria-selected）。unselected 不算。
  const SELECTED_TOKEN = /(?:^|[-_])selected(?:$|[-_])/i;
  // 日历自带的日期框打了字以后，等日历跟上的上限（见 pickDate）。
  const TYPED_DATE_MS = 300;
  const pad2 = value => String(value).padStart(2, '0');
  function yearOf(text) { const hit = /^(\d{4})\s*年?$/.exec(trim(text)); return hit ? Number(hit[1]) : 0; }
  function monthOf(text) {
    const value = trim(text), number = /^(\d{1,2})\s*月$/.exec(value), chinese = /^(十一|十二|[一二三四五六七八九十])月$/.exec(value);
    return number ? Number(number[1]) : chinese ? CN_MONTHS.indexOf(chinese[1]) + 1 : 0;
  }
  // 年月写在一起的标题（#429 Element 区间日历的「2026 年 11 月」）。
  function yearMonthOf(text) {
    const hit = /^(\d{4})\s*年\s*(\d{1,2})\s*月$/.exec(trim(text));
    return hit && Number(hit[2]) >= 1 && Number(hit[2]) <= 12 ? { y: Number(hit[1]), m: Number(hit[2]) } : null;
  }
  // 显示文字里第一段日期（组件可能把同一个值显示两遍），按日历精度比。
  function shownDate(text, mode) {
    const hit = /(\d{4})\s*(?:[-/.年]\s*(\d{1,2})\s*(?:[-/.月]\s*(\d{1,2}))?)?/.exec(String(text || ''));
    if (!hit) return '';
    if (mode === 'year') return hit[1];
    if (!hit[2]) return '';
    if (mode === 'month') return `${hit[1]}-${pad2(hit[2])}`;
    return hit[3] ? `${hit[1]}-${pad2(hit[2])}-${pad2(hit[3])}` : '';
  }
  // 题目和占位提示：一段起止取哪一头看它们（见 ai-helpers.js 的 rangeDateValue）。
  function dateHint(ctx) {
    return [ctx.entry?.binding?.label, ctx.el?.getAttribute?.('placeholder'), ctx.el?.getAttribute?.('aria-label')].filter(Boolean).join(' ');
  }
  function dateTarget(raw, helpers) {
    const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(helpers.normalizeDateValue(raw, 'date'));
    if (day) return { y: Number(day[1]), m: Number(day[2]), d: Number(day[3]) };
    const month = /^(\d{4})-(\d{2})$/.exec(helpers.normalizeDateValue(raw, 'month'));
    if (month) return { y: Number(month[1]), m: Number(month[2]), d: null };
    const year = yearOf(raw);
    return year ? { y: year, m: null, d: null } : null;
  }
  function calendarGrid(nodes, infer = false) {
    const days = nodes.filter(el => /^(?:0?[1-9]|[12]\d|3[01])$/.test(trim(el.textContent)));
    const months = nodes.filter(el => monthOf(el.textContent));
    let years = nodes.filter(el => yearOf(el.textContent));
    // 年份表里只有标题带「年」时，保留下面的纯数字格，避免同一年命中两次。
    if (infer && years.length >= 6) {
      const numbers = years.filter(el => !trim(el.textContent).endsWith('年'));
      if (numbers.length === years.length - 1) years = numbers;
      else if (years.length > 6) {
        // 用第二个年份定位格子组。首尾的组外年份只有与格子重复才算标题，避免漏选单独渲染的年份。
        const parent = years[1].parentElement;
        const group = parent.childElementCount === 1 ? parent.parentElement : parent;
        const cells = years.filter(el => group.contains(el));
        const edge = [years[0], years.at(-1)].find(el => !group.contains(el));
        if (edge && cells.length === years.length - 1) {
          const year = yearOf(edge.textContent);
          if (cells.some(el => yearOf(el.textContent) === year)) years = cells;
        }
      }
    }
    const mode = days.length >= 28 ? 'date' : months.length >= 12 ? 'month' : years.length >= 6 ? 'year' : '';
    if (!infer) return { days, months, years, mode };
    // #744 自绘日历只有 div/span。只取成组的同类数字，日期还要有年月标题，避免误点排名下拉。
    if (mode === 'date' && days.length >= nodes.length * 0.6 && new Set(days.map(el => Number(el.textContent))).size >= 28
      && ((years.length === 1 && months.length === 1) || nodes.some(el => yearMonthOf(el.textContent)))) {
      return { days, months: [], years: [], mode };
    }
    if (mode === 'month' && new Set(months.map(el => monthOf(el.textContent))).size === 12) return { days: [], months, years: [], mode };
    if (mode === 'year' && years.length >= nodes.length * 0.6 && new Set(years.map(el => yearOf(el.textContent))).size >= 6
      && years.every(el => /^(?:19|20|21)/.test(trim(el.textContent)))) {
      return { days: [], months: [], years, mode };
    }
    return null;
  }
  function calendarView(layer, h) {
    const hasText = el => Boolean(trim(el.textContent));
    const leaves = Array.from(layer.querySelectorAll('*')).filter(el => h.visible(el) && hasText(el) && !Array.from(el.children).some(hasText));
    const inCell = el => {
      const cell = el.closest(CALENDAR_CELL);
      return cell !== layer && layer.contains(cell);
    };
    // 时间标记可能就在数字上。跳过 date-time-body 这类外壳，继续往上找时间列。
    const inTimeColumn = el => {
      for (let node = el; node && node !== layer; node = node.parentElement) {
        const cls = node.getAttribute('class') || '';
        if (TIME_COLUMN_TOKEN.test(cls) && !DATE_TOKEN.test(cls)) return true;
      }
      return false;
    };
    const otherMonth = el => {
      for (let node = el; node && node !== layer; node = node.parentElement) {
        if (OTHER_MONTH.test(String(node.getAttribute?.('class') || ''))) return true;
        if (node.matches?.(CALENDAR_CELL)) return false;
      }
      return false;
    };
    const inside = [], outside = [];
    for (const el of leaves) (inCell(el) ? inside : outside).push(el);
    const marked = calendarGrid(inside);
    const candidates = marked.mode ? outside : outside.filter(el => !inTimeColumn(el));
    const inferred = !marked.mode && calendarGrid(candidates, true);
    const inferredCells = inferred ? [...inferred.days, ...inferred.months, ...inferred.years] : [];
    const headings = candidates.filter(el => !inferredCells.includes(el));
    const headYear = headings.find(el => yearOf(el.textContent));
    const headMonth = headings.find(el => monthOf(el.textContent));
    const headBoth = headYear || headMonth ? null : yearMonthOf(headings.find(el => yearMonthOf(el.textContent))?.textContent);
    const disabledCell = el => {
      for (let node = el; node && node !== layer; node = node.parentElement) {
        if (node.getAttribute?.('aria-disabled') === 'true' || node.hasAttribute?.('disabled')
          || node.matches('.disabled, .ivu-date-picker-cells-cell-disabled, .next-disabled, .next-calendar-cell-disabled')) return true;
        if (node.matches?.(CALENDAR_CELL)) return false;
      }
      return false;
    };
    const cells = (nodes, read) => nodes.map(el => ({ value: read(el.textContent), node: el, disabled: disabledCell(el) }));
    const pickedCell = el => {
      for (let node = el; node && node !== layer; node = node.parentElement) {
        if (node.getAttribute?.('aria-selected') === 'true' || String(node.getAttribute?.('class') || '').split(/\s+/).some(token => SELECTED_TOKEN.test(token))) return true;
        if (node.matches?.(CALENDAR_CELL)) return false;
      }
      return false;
    };
    const buttons = Array.from(layer.querySelectorAll('[class]')).filter(el => h.visible(el) && !inCell(el)).map(el => {
      // #785 Fusion 组件类名前缀都是 next-（next-calendar-panel-header-year-btn、next-calendar2-header-prev-btn、next-month-picker-panel），先去掉词首组件前缀再认翻页方向；
      // 不能用 \b，否则会把 ivu-date-picker-next-btn-arrow 里中间的 -next-btn 误删。
      const cls = String(el.getAttribute('class')).toLowerCase()
        .replace(/(?:^|\s)next-(?=(?:calendar2?|date(?:-picker2?)?|month-picker|year-picker|range-picker2?|overlay|btn|icon|input|panel)\b)/g, ' ');
      const dir = /prev|last|left/.test(cls) ? -1 : /next|right/.test(cls) ? 1 : 0;
      const level = /year|decade|super|d-arrow|double/.test(cls) ? 'year' : /month|arrow/.test(cls) ? 'month' : '';
      // 上下月的灰格也常叫 prev-month / next-month，不是翻页按钮。
      if (!dir || !level || inferredCells.some(cell => el.contains(cell))) return null;
      return { el, dir, level };
    }).filter(Boolean);
    // 年、月下拉也可能带日历类名。推断面板还要有年份标题或翻年按钮，只有年份表接受范围标题。
    const noYear = !headYear && !headBoth?.y && !buttons.some(button => button.level === 'year');
    const hasYearRange = headings.some(el => YEAR_RANGE.test(trim(el.textContent)));
    const plainMonths = inferred?.mode === 'month' && noYear;
    const plainYears = inferred?.mode === 'year' && noYear && !hasYearRange;
    const grid = inferred && !plainMonths && !plainYears ? inferred : marked;
    const input = Array.from(layer.querySelectorAll('input')).find(el => h.visible(el) && !el.readOnly && !el.disabled
      && (/(^|[-_])(?:calendar|date)[-_]?input/i.test(String(el.className || '')) || /^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}$/.test(trim(el.value))));
    const days = cells(grid.days.filter(el => !otherMonth(el)), Number);
    return {
      mode: grid.mode, years: cells(grid.years, yearOf), months: cells(grid.months, monthOf),
      // 判断是不是日期表看全部格子（今天以后、上下月的灰格也算）；能点的只有本月可选的。
      dayCells: grid.days.length,
      // 8. 用 aria-disabled / disabled 属性标出的不可选日期也不点。
      days: days.filter(cell => !cell.disabled),
      // 本月标成选中的日子。
      picked: days.filter(cell => pickedCell(cell.node)).map(cell => cell.value),
      headYear: headYear ? yearOf(headYear.textContent) : headBoth?.y || 0, headYearNode: headYear || null,
      hasYearRange,
      headMonth: headMonth ? monthOf(headMonth.textContent) : headBoth?.m || 0, headMonthNode: headMonth || null,
      // 格子以外的字（标题、按钮）：年月认不出时，拿它看日历有没有动。
      head: headings.map(el => trim(el.textContent)).join('|'),
      button: (level, dir) => buttons.find(button => button.level === level && button.dir === dir)?.el || null,
      input
    };
  }
  // 输入框被同一道题里的遮罩盖住（#269 智联「离职时间」）：像真人一样点盖在最上面的那个。页面别处的浮层不点。
  function coverOf(trigger, info) {
    const doc = trigger.ownerDocument;
    if (typeof doc.elementFromPoint !== 'function') return null;
    const r = trigger.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    const top = doc.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    if (!top || top === trigger || trigger.contains(top) || top.contains(trigger)) return null;
    let scope = info.root;
    for (let depth = 0; depth < 3 && scope.parentElement; depth += 1) scope = scope.parentElement;
    // 遮罩只是一层透明的东西：有字的、按钮样的都不点（可能是「提交」「删除」之类）。
    if (!scope.contains(top) || top.closest('input, textarea, select, button, a[href], [role="button"]') || trim(top.textContent)) return null;
    return top;
  }
  function calendarNear(info, h) {
    const doc = info.el.ownerDocument, c = info.root.getBoundingClientRect();
    const near = r => r.right > c.left - 16 && r.left < c.right + 16 && r.top <= c.bottom + 60 && r.bottom >= c.top - 60;
    if (info.library === 'iview') {
      const shownPanel = node => h.visible(node) && Boolean(node.querySelector('.ivu-picker-panel-body-wrapper .ivu-date-picker-header'));
      const local = Array.from(info.root.querySelectorAll('.ivu-select-dropdown')).filter(node =>
        node.closest(IVIEW_DATE_PICKER) === info.root && shownPanel(node));
      if (local.length) return local.length === 1 ? local[0] : null;
      const transferred = Array.from(doc.querySelectorAll(IVIEW_DATE_TRANSFER)).filter(node => {
        if (node.closest(IVIEW_DATE_PICKER) || !shownPanel(node) || staleLayer(node, info)) return false;
        const rect = node.getBoundingClientRect();
        return c.width > 0 && rect.width > 0 && near(rect);
      });
      return transferred.length === 1 ? transferred[0] : null;
    }
    const found = Array.from(doc.querySelectorAll('[class]')).filter(el => CALENDAR_CLASS.test(String(el.getAttribute('class')))
      && h.visible(el) && !el.contains(info.root) && (!info.root.contains(el) || innerPopup(el, info.root, info.el))
      && !staleLayer(el, info));
    const outermost = panels => panels.filter(el => !panels.some(other => other !== el && other.contains(el)));
    const isNear = el => near(el.getBoundingClientRect());
    // 附近没有带标记格子的面板时才推断，避免页面上的日期筛选表干扰已识别的日历。
    const marked = [], unmarked = [];
    for (const el of found) (el.querySelector(CALENDAR_CELL) ? marked : unmarked).push(el);
    const known = outermost(marked).filter(isNear);
    const nearby = known.length ? known : outermost(unmarked.filter(el => isNear(el) && calendarView(el, h).mode));
    return nearby.length === 1 ? nearby[0] : null;
  }
  async function pickIviewDate(ctx, raw, h, info, state) {
    const doc = info.el.ownerDocument;
    info.before = ctx.popupsBeforeFocus || shownLayers(doc, h.visible);
    ctx.observed = { ...ctx.observed, library: 'iview' };
    const started = Date.now(), alreadyOpen = calendarNear(info, h);
    if (!alreadyOpen) {
      const reason = h.click(info.el, ctx); if (reason) return { reason };
    }
    const opened = await h.waitUntil(ctx, doc.documentElement, () => calendarNear(info, h), Boolean);
    if (opened.reason) return { reason: opened.reason === 'verification_timeout' ? 'options_not_rendered' : opened.reason };
    const layer = opened.value;
    state.openMs = alreadyOpen ? 0 : Date.now() - started;
    ctx.observed.popupRole = 'calendar';
    const range = layer.querySelector('.ivu-date-picker-with-range');
    // 已经打开的区间可能正在等用户点第二头，不能接着点日期，也不收起它。
    if (range && info.before.has(layer)) return { reason: 'ambiguous_popup' };
    ctx.popup = layer; info.popup = layer;
    // 带确认按钮的日期时间或多选日历不按普通日期提交。
    if (layer.querySelector('.ivu-picker-confirm, .ivu-picker-panel-body-time')) return { reason: 'unsupported_control' };
    if (!range) {
      const date = h.helpers.rangeDateValue(raw, dateHint(ctx));
      if (h.helpers.rangeDateParts(date)) return { reason: 'unsupported_control' };
      return await pickDate(ctx, date, h, layer, info);
    }
    const outcome = await pickIviewRange(ctx, raw, h, layer, info);
    // iView 只会在面板关闭后的失焦事件中重置还没提交的半段。
    if (outcome.reason && !h.stop(ctx)) await leaveCalendar(ctx, info.el, info.root, layer, h);
    return outcome;
  }
  async function pickIviewRange(ctx, raw, h, layer, info) {
    const parts = h.helpers.rangeDateParts(raw);
    if (!parts) return { reason: 'unsupported_control' };
    const want = parts.map(part => dateTarget(part, h.helpers));
    if (want.some(part => !part?.m || part.y < 1900 || part.y > 2100
      || new Date(part.y, part.m - 1, part.d ?? 1).getMonth() !== part.m - 1)) return { reason: 'invalid_date' };
    const expected = want.map(({ y, m, d }) => `${y}-${pad2(m)}-${pad2(d || 1)}`);
    if (expected[0] > expected[1]) return { reason: 'invalid_date' };
    // ViewUI 的日期区间有一个输入框和两个日期面板，点完日期才收起并提交。
    const panelsOf = (popup, host) => {
      const range = popup.querySelector('.ivu-picker-panel-body-wrapper.ivu-date-picker-with-range');
      const panels = Array.from(range?.querySelectorAll('.ivu-picker-panel-content-left, .ivu-picker-panel-content-right') || []).filter(host.visible);
      return panels.length === 2 && panels[0].matches('.ivu-picker-panel-content-left') && panels[1].matches('.ivu-picker-panel-content-right') ? panels : null;
    };
    const chosen = await clickRange(ctx, want, h, layer, { panelsOf, dateOnly: true });
    if (chosen.reason) return chosen;
    const accepted = () => {
      const displayed = h.helpers.rangeDateParts(info.el.value);
      return displayed?.every((value, index) => shownDate(value, 'date') === expected[index]) && !calendarNear(info, h);
    };
    const done = await h.waitUntil(ctx, info.el.ownerDocument.documentElement, accepted, Boolean);
    return done.reason ? { reason: done.reason === 'verification_timeout' ? 'selection_not_committed' : done.reason }
      : { accepted, dayDefaulted: want.some(date => !date.d) };
  }
  function bossCalendar(info, h) {
    const local = Array.from(info.root.querySelectorAll(BOSS_CALENDAR)).filter(h.visible);
    if (local.length) return local.length === 1 ? local[0] : null;
    // Popper 可以把面板移到 body。只接本次打开、紧贴该输入框且唯一的面板。
    const a = info.el.getBoundingClientRect();
    const near = Array.from(info.el.ownerDocument.querySelectorAll(BOSS_CALENDAR)).filter(node => {
      if (!h.visible(node) || staleLayer(node, info) || node.closest('.ui-date-editor')) return false;
      const b = node.getBoundingClientRect();
      if (a.width <= 0 || b.width <= 0) return false;
      const alignedX = a.left < b.right && a.right > b.left;
      const alignedY = a.top < b.bottom && a.bottom > b.top;
      return (alignedX && Math.min(Math.abs(a.bottom - b.top), Math.abs(a.top - b.bottom)) <= 24)
        || (alignedY && Math.min(Math.abs(a.right - b.left), Math.abs(a.left - b.right)) <= 24);
    });
    return near.length === 1 ? near[0] : null;
  }

  async function pickBossDate(ctx, raw, h) {
    const el = ctx.el;
    const root = isBossCampus(el.ownerDocument?.location?.hostname) ? el.closest('.ui-date-editor-date, .ui-date-editor-month') : null;
    if (!root) return { reason: 'unsupported_control' };
    const info = { el, root, library: 'boss-date', before: ctx.popupsBeforeFocus || shownLayers(el.ownerDocument, h.visible) };
    if (!bossCalendar(info, h)) {
      const reason = h.click(el, ctx); if (reason) return { reason };
      // BOSS opens the picker from its input focus event as well as click.
      const stopped = h.stop(ctx, true); if (stopped) return { reason: stopped };
      h.focus(el);
    }
    const opened = await h.waitUntil(ctx, el.ownerDocument.documentElement, () => bossCalendar(info, h), Boolean, 1500);
    if (opened.reason) return { reason: opened.reason === 'verification_timeout' ? 'options_not_rendered' : opened.reason };
    const layer = opened.value;
    const outcome = await pickDate(ctx, raw, h, layer, info);
    if (outcome.reason && !h.stop(ctx)) await leaveCalendar(ctx, el, root, layer, h);
    return outcome;
  }

  // #301 小米（飞书招聘旧版 atsx 组件）的年月区间 .ant-date-picker-period-month：两个「YYYY-MM」标签，点开是「年份列 | 月份列」的面板，
  // 点年份、再点月份就选好；选完开始的月份，网站自动打开结束的面板。背后的隐藏输入框不存值，填没填上只看标签上的字。
  const PERIOD_ROOT = '.ant-date-picker-period-month';
  const periodLabels = root => Array.from(root?.querySelectorAll?.(antd(root, '.ant-date-picker-period-month-label')) || [])
    .filter(label => label.parentElement === root);
  const periodText = label => { const text = trim(label?.textContent).replace(/\s+/g, ''); return /^\d{4}-\d{2}$/.test(text) ? text : ''; };
  function periodRoot(entry) {
    const root = entry?.root;
    return root?.matches?.(antd(root, PERIOD_ROOT)) && periodLabels(root).length === 2 ? root : null;
  }
  // 这一头标签上显示的年月（没选时显示「YYYY-MM」占位，算空）。
  function periodShown(entry) {
    const root = periodRoot(entry);
    return root ? periodText(periodLabels(root)[(entry?.binding?.rangePart || entry?.rangePart) === '结束' ? 1 : 0]) : '';
  }
  async function pickPeriod(ctx, raw, h) {
    const root = periodRoot(ctx.entry);
    if (!root) return { reason: 'unsupported_control' };
    const doc = root.ownerDocument;
    // 每次都重新取标签（PR #543 审查）：组件选完一头可能重画标签，开头拿到的旧节点脱离页面后一直显示占位，会把选上了的当成没收下。
    const label = index => periodLabels(periodRoot(ctx.entry) || root)[index];
    const own = (ctx.entry.binding?.rangePart || ctx.entry.rangePart) === '结束' ? 1 : 0, other = 1 - own;
    const part = index => (index ? '结束' : '开始');
    const month = (text, index) => {
      // 只用「开始 / 结束」取一头：题目本身已经带着这一头的名字（「起止时间（开始）」），拼上另一头会两头都像。
      const one = h.helpers.rangeDateValue?.(String(text ?? ''), part(index)) ?? text;
      const value = h.helpers.normalizeDateValue?.(String(one ?? '').trim(), 'month') ?? '';
      return /^\d{4}-\d{2}$/.test(value) ? value : '';
    };
    const want = [];
    want[own] = month(raw, own);
    if (!want[own]) return { reason: isPresentDate(h.helpers.rangeDateValue?.(String(raw ?? ''), part(own)) ?? raw) ? 'no_option_match' : 'invalid_date' };
    // 另一头这次也要填（宿主把它的值一起交来）就接着选；网站选完开始会自动打开结束的面板。
    const partner = ctx.options.range?.entry?.root === root ? ctx.options.range : null;
    want[other] = partner?.value != null ? month(partner.value, other) : month(raw, other) !== want[own] ? month(raw, other) : '';
    if (want[0] && want[1] && want[0] > want[1]) return { reason: 'invalid_date' };
    const panels = () => Array.from(doc.querySelectorAll(antd(doc, '.ant-date-picker-dropdown')))
      .filter(layer => h.visible(layer) && layer.querySelector(antd(layer, '.ant-date-picker-period-month-panel')));
    const lists = layer => Array.from(layer.querySelectorAll(antd(layer, '.ant-date-picker-period-month-panel-list')));
    const itemIn = (list, text) => Array.from(list?.querySelectorAll(antd(list, '.ant-date-picker-period-month-panel-list-item')) || [])
      .filter(item => trim(item.textContent) === text);
    ctx.observed = { ...ctx.observed, popupRole: 'calendar' };
    // 点开过面板以后失败：把还开着的期间面板都收起来，不留在页面上挡住、干扰后面的字段（PR #543 审查）。用户停止时不再动页面。
    const failWith = async reason => {
      if (!h.stop(ctx)) for (const layer of panels()) await leaveCalendar(ctx, ctx.el, root, layer, h);
      return { reason };
    };
    let autoOpened = null, pickedStart = false;
    for (const index of [0, 1]) {
      if (!want[index] || periodText(label(index)) === want[index]) { autoOpened = null; continue; }
      let layer = autoOpened && autoOpened.isConnected && h.visible(autoOpened) ? autoOpened : null;
      // 刚选完开始：网站会自动打开结束的面板，只是可能比上面等的时间慢一点才画出来。这时页面上正好开着一块就是它，直接用；
      // 再去点结束的标签，标签是开关，会把它点关。
      if (!layer && index === 1 && pickedStart && panels().length === 1) layer = panels()[0];
      if (!layer) {
        const before = new Set(panels());
        const reason = h.click(label(index), ctx); if (reason) return { reason };
        const opened = await h.waitUntil(ctx, doc.documentElement, () => { const fresh = panels().filter(item => !before.has(item)); return fresh.length === 1 ? fresh[0] : null; }, Boolean, 1500);
        if (opened.reason) return await failWith(opened.reason === 'verification_timeout' ? 'options_not_rendered' : opened.reason);
        layer = opened.value;
      }
      ctx.popup = layer;
      const [year, mm] = want[index].split('-');
      const years = itemIn(lists(layer)[0], year);
      if (years.length !== 1) { await leaveCalendar(ctx, ctx.el, root, layer, h); return { reason: 'no_option_match' }; }
      years[0].scrollIntoView?.({ block: 'nearest' });
      let reason = h.click(years[0], ctx, true); if (reason) return await failWith(reason);
      const months = await h.waitUntil(ctx, doc.documentElement, () => { const found = itemIn(lists(layer)[1], mm); return found.length === 1 ? found[0] : null; }, Boolean, 1500);
      if (months.reason) { await leaveCalendar(ctx, ctx.el, root, layer, h); return { reason: months.reason === 'verification_timeout' ? 'no_option_match' : months.reason }; }
      months.value.scrollIntoView?.({ block: 'nearest' });
      reason = h.click(months.value, ctx, true); if (reason) return await failWith(reason);
      const shown = await h.waitUntil(ctx, doc.documentElement, () => periodText(label(index)) === want[index], Boolean, 1500);
      if (shown.reason) return await failWith(shown.reason === 'verification_timeout' ? 'selection_not_committed' : shown.reason);
      if (index === 0) pickedStart = true;
      // 选完开始，网站自动打开结束的面板（可能就是同一块换了内容）：要接着选结束就用它，不要再去点结束的标签（再点会收起）。
      // 等开始的面板退场（200ms）再看：那时开着的唯一一块就是结束的面板。
      const pickedAt = Date.now();
      const next = index === 0 ? await h.waitUntil(ctx, doc.documentElement, () => { const open = panels(); return Date.now() - pickedAt >= 200 && open.length === 1 ? open[0] : null; }, Boolean, 600) : { reason: 'none' };
      autoOpened = next.reason ? null : next.value;
    }
    // 只填了一头、网站自己打开的另一头面板还开着：收起它，不留半开的面板。
    for (const layer of panels()) await leaveCalendar(ctx, ctx.el, root, layer, h);
    return { accepted: () => periodText(label(own)) === want[own] };
  }

  async function pickPresent(ctx, h, layer, info) {
    // 日历里自带「至今」选项（勾选框或按钮）才点；没有就交还，由页面上单独的「至今」勾选题去填。
    const marks = Array.from(layer.querySelectorAll('*')).filter(el => h.visible(el) && isPresentDate(el.textContent)
      && !Array.from(el.children).some(child => isPresentDate(child.textContent)));
    if (marks.length !== 1) return { reason: 'no_option_match' };
    const target = marks[0].closest('label') || marks[0];
    const reason = h.click(optionTarget(target), ctx, true); if (reason) return { reason };
    const accepted = () => info.library === 'boss-date' ? isPresentDate(info.el.value) && (!layer.isConnected || !h.visible(layer))
      : (selectedTexts(info) || []).some(isPresentDate) || isChecked(target);
    const done = await h.waitUntil(ctx, info.el.ownerDocument.documentElement, accepted, Boolean);
    return done.reason ? { reason: done.reason === 'verification_timeout' ? 'selection_not_committed' : done.reason } : { accepted };
  }
  async function pickDate(ctx, raw, h, layer, info) {
    const doc = info.el.ownerDocument;
    // 点开的是日历：日期不对、选不成也照实报日历（诊断 opened=calendar）。
    ctx.observed = { ...ctx.observed, popupRole: 'calendar' };
    info.popup = layer; ctx.popup = layer;
    // 日历切换年/月时整块重建的：旧面板不在了就在控件旁边重新找一次。
    const current = () => {
      if (info.library !== 'boss-date' && layer.isConnected && h.visible(layer)) return layer;
      const again = info.library === 'boss-date' ? bossCalendar(info, h)
      : info.library === 'fusion' ? fusionDatePanel(info, h) : calendarNear(info, h);
      if (again) { layer = again; info.popup = again; ctx.popup = again; }
      return again;
    };
    // 一段起止（「2019.09-2023.06」）：题目写明开始还是结束时取那一头，别的照旧按日期不对报。
    raw = h.helpers.rangeDateValue?.(raw, dateHint(ctx)) ?? raw;
    if (isPresentDate(raw)) return pickPresent(ctx, h, layer, info);
    const target = dateTarget(raw, h.helpers);
    if (!target || target.y < 1900 || target.y > 2100) return { reason: 'invalid_date' };
    // 日历打开有动画（Element 从 0 放大）：格子显示出来才看得出是选日、选月还是选年。
    // 只有从未显示标题或格子的通用弹层才半秒退出，避免日历重绘时短暂空白被误判。
    let emptySince, sawContent = false;
    const ready = view => {
      if (view?.mode) return true;
      if (info.library !== 'generic' || sawContent) return false;
      if (!view) {
        emptySince = undefined;
        return false;
      }
      if (view.headYear || view.headMonth || view.hasYearRange || view.dayCells || view.months.length || view.years.length) {
        sawContent = true;
        return false;
      }
      emptySince ??= Date.now();
      return Date.now() - emptySince >= 500;
    };
    const shown = await h.waitUntil(ctx, doc.documentElement, () => current() && calendarView(layer, h), ready, 1500);
    if (shown.reason) return { reason: shown.reason === 'verification_timeout' ? 'unsupported_control' : shown.reason };
    let view = shown.value;
    const mode = view.mode;
    if (!mode) return { reason: 'unsupported_control' };
    if (mode !== 'year' && !target.m) return { reason: 'invalid_date' };
    const dayDefaulted = mode === 'date' && !target.d;
    const want = { ...target, d: target.d || 1 };
    const expected = mode === 'date' ? `${want.y}-${pad2(want.m)}-${pad2(want.d)}` : mode === 'month' ? `${want.y}-${pad2(want.m)}` : String(want.y);
    const preciseCells = info.library === 'boss-date' || info.library === 'iview';
    // 有的组件选完按英文月份名显示（「Sep 2023」），先换成数字写法再读（PR #645 审查）。
    const numeric = text => h.helpers.numericDateText?.(text) ?? text;
    const read = text => shownDate(numeric(text), mode);
    const accepted = () => info.library === 'boss-date' ? read(info.el.value) === expected && (!layer.isConnected || !h.visible(layer))
      : info.library === 'iview' ? read(info.el.value) === expected && !current()
      : info.library === 'fusion' ? read(info.el.value) === expected && fusionLayerClosed(layer, h)
      : (selectedTexts(info) || []).some(text => read(text) === expected)
        || (info.el.tagName === 'INPUT' && read(info.el.value) === expected);
    ctx.observed = { ...ctx.observed, calendarMode: mode };
    // 没选上时框里换成了别的日子（既不是要填的，也不是点开前的）：回车交出了日历原来指着的日子（#418 是今天）。
    // 照没选上报，诊断里写明框里是别的（after=other），侧栏也不说成只是没选上。
    const shownNow = () => info.library === 'boss-date' ? info.el.value
      : [...(selectedTexts(info) || []), info.el.tagName === 'INPUT' ? info.el.value : ''].map(numeric).join(' ');
    const original = read(shownNow());
    const missed = () => {
      const now = read(shownNow());
      if (now && now !== expected && now !== original) ctx.observed = { ...ctx.observed, after: 'other' };
      return { reason: 'selection_not_committed' };
    };
    // 1. 日历自带的日期框：按它现有的格式输入，等日历跟上再回车。ant-design-vue 1.x（Vue 2，#418 南航）过一拍
    // 才把框里的字交给日历，同一拍回车交出的是日历原来的日子（没选过是今天）。让一拍，再等日历跟上，最多约 0.3 秒：
    // 标题是要填的年月，标成选中的是要填的那天；没有标成选中的日子，就等日历上的字（标题、按钮）和打字前不一样，
    // 标题认不出（英文 Oct 2026）的也这样等。
    if (mode === 'date' && view.input && !ctx.noCalendarTyping) {
      const input = view.input, sep = input.value.includes('/') ? '/' : '-';
      const reason = h.stop(ctx, true); if (reason) return { reason };
      const face = seen => `${seen.head}|${seen.picked.join(',')}`, untyped = face(view);
      h.write(input, [want.y, pad2(want.m), pad2(want.d)].join(sep), ctx); h.input(input);
      await new Promise(resolve => setTimeout(resolve, 0));
      const caughtUp = seen => {
        // 一时取不到日历（正在重画）不算跟上，接着等。
        if (!seen) return false;
        if ((seen.headYear && seen.headYear !== want.y) || (seen.headMonth && seen.headMonth !== want.m)) return false;
        // 标题认不出年月时，选中的日子没变不算跟上（原来选着的可能正好是同一天），要等日历上的字也变了。
        if (seen.picked.length && seen.headYear && seen.headMonth) return seen.picked.includes(want.d);
        return face(seen) !== untyped && (!seen.picked.length || seen.picked.includes(want.d));
      };
      // 只有 antd 3 / ant-design-vue 1.x 的日历（.ant-calendar-input，换了前缀的 .X-calendar-input 也算，要在 .X-calendar 里）
      // 自己接打的字；北森、Element 这类要回车才收，不等，过一拍就回车。
      const followsTyping = Array.from(input.classList).some(token => {
        const prefix = /^([A-Za-z][\w-]*)-calendar-input$/.exec(token)?.[1];
        // 前缀只收字母开头的字母、数字、横线、下划线，拼进选择器不会变成别的写法。
        return Boolean(prefix && input.closest(`.${prefix}-calendar`));
      });
      const caught = followsTyping ? await h.waitUntil(ctx, doc.documentElement, () => current() && calendarView(layer, h), caughtUp, TYPED_DATE_MS) : {};
      if (caught.reason && caught.reason !== 'verification_timeout') return { reason: caught.reason };
      const stopped = h.stop(ctx, true); if (stopped) return { reason: stopped };
      // 等满了日历还没跟上（页面很忙）：看得出它还指着别的年月、别的日子时，回车交出的就是那一天，不回车，下面逐级点。
      // 标题认不出、也没有选中日子的，看不出指着哪天，等满后照旧回车。
      const still = caught.reason ? current() && calendarView(layer, h) : null;
      if (!caught.reason || !(still && ((still.headYear && still.headMonth) || still.picked.length))) {
        const View = doc.defaultView;
        if (input.isConnected) for (const type of ['keydown', 'keypress', 'keyup']) input.dispatchEvent(new View.KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
        const typed = await h.waitUntil(ctx, doc.documentElement, () => accepted() && !current(), Boolean, 600);
        if (!typed.reason) return { accepted, dayDefaulted, typedDate: true };
        if (typed.reason !== 'verification_timeout') return { reason: typed.reason };
      }
      if (!current()) return missed();
    }
    // 2. 逐级点：日期表 → 年份标题 → 年份表 → 月份表 → 日期表。
    for (let step = 0; step < 40; step++) {
      if (!current()) return missed();
      view = calendarView(layer, h);
      let node = null, last = false;
      if (view.mode === 'date') {
        if (view.headYear === want.y && view.headMonth === want.m) {
          const hits = view.days.filter(cell => cell.value === want.d);
          node = hits.length === 1 ? hits[0].node : null; last = true;
        } else if (view.headYearNode && view.headYear !== want.y) node = view.headYearNode;
        // 同年不同月：有「上/下一月」就点；没有就点月份标题进月份表，再没有就点年份标题从头走。
        else node = view.button('month', want.y * 12 + want.m < view.headYear * 12 + view.headMonth ? -1 : 1)
          || view.headMonthNode || view.headYearNode;
      } else if (view.mode === 'month') {
        if (!view.headYear || view.headYear === want.y) {
          const hits = view.months.filter(cell => cell.value === want.m && (!preciseCells || !cell.disabled));
          node = hits.length === 1 ? hits[0].node : null; last = mode === 'month';
        } else node = view.button('year', want.y < view.headYear ? -1 : 1) || view.headYearNode;
      } else if (view.mode === 'year') {
        const hits = view.years.filter(cell => cell.value === want.y);
        if (hits.length === 1 && (!preciseCells || !hits[0].disabled)) { node = hits[0].node; last = mode === 'year'; }
        else if (!hits.length) node = view.button('year', want.y < Math.min(...view.years.map(cell => cell.value)) ? -1 : 1);
      }
      if (!node) return { reason: 'no_option_match' };
      // 日历的年/月/日表常常都在页面里、只切换显示（Element）：按看得见的内容判断有没有翻过去，不看整块文字。
      const looks = () => {
        if (!current()) return null;
        const seen = calendarView(layer, h);
        return [seen.dayCells, seen.months.length, seen.years.length, seen.headYear, seen.headMonth,
          seen.days.map(cell => cell.value).join(','), seen.years.map(cell => cell.value).join(',')].join('|');
      };
      const before = looks();
      const reason = h.click(node, ctx, last); if (reason) return { reason };
      if (last) break;
      const moved = await h.waitUntil(ctx, doc.documentElement, looks, seen => seen !== null && seen !== before, 1000);
      if (moved.reason) return moved.reason === 'verification_timeout' ? missed() : { reason: moved.reason };
    }
    if (info.library === 'fusion' && !fusionLayerClosed(layer, h)) {
      const readyConfirm = await h.waitUntil(ctx, doc.documentElement, () => accepted() || fusionConfirmButton(layer, h), Boolean, 200);
      if (readyConfirm.reason && readyConfirm.reason !== 'verification_timeout') return { reason: readyConfirm.reason };
      const confirm = !accepted() && !fusionLayerClosed(layer, h) ? fusionConfirmButton(layer, h) : null;
      if (confirm) {
        const why = h.click(confirm, ctx, true);
        if (why) return { reason: why };
      }
    }
    const done = await h.waitUntil(ctx, doc.documentElement, accepted, Boolean);
    if (done.reason) return done.reason === 'verification_timeout' ? missed() : { reason: done.reason };
    return { accepted, dayDefaulted };
  }
  // #785 Fusion（@alifd/next）日期/月/年与区间日期选择器。
  const FUSION_DATE_PANELS = '.next-date-picker-body, .next-month-picker-body, .next-year-picker-body, .next-range-picker-body, .next-date-picker-panel, .next-month-picker-panel, .next-year-picker-panel, .next-range-picker-panel, .next-date-picker2-wrapper, .next-date-picker2-panel, .next-date-picker2-body, .next-range-picker2-wrapper, .next-range-picker2-panel, .next-range-picker2-body';
  function fusionDatePanel(info, h) {
    const doc = info.el.ownerDocument;
    const layers = Array.from(doc.querySelectorAll(FUSION_DATE_PANELS))
      .filter(node => h.visible(node) && !fusionOverlayClosing(node) && !staleLayer(node, info));
    const outer = layers.filter(node => !layers.some(other => other !== node && other.contains(node)));
    if (outer.length === 1) return outer[0];
    if (outer.length > 1) return null;
    const overlays = Array.from(doc.querySelectorAll('.next-overlay-inner, .next-overlay-wrapper')).filter(node =>
      h.visible(node) && !fusionOverlayClosing(node) && !staleLayer(node, info) && !node.contains(info.root)
      && Boolean(node.querySelector('.next-calendar, .next-calendar2, .next-date-picker-panel-input, .next-month-picker-panel-input, .next-year-picker-panel-input, .next-range-picker-panel-input, .next-date-picker2-panel-input, .next-range-picker2-panel-input')));
    const outerOverlays = overlays.filter(node => !overlays.some(other => other !== node && other.contains(node)));
    return outerOverlays.length === 1 ? outerOverlays[0] : null;
  }
  function fusionConfirmButton(layer, h) {
    const footer = layer.querySelector('.next-date-picker-panel-footer, .next-range-picker-panel-footer, .next-date-picker2-footer, .next-range-picker2-footer');
    if (!footer || !h.visible(footer)) return null;
    const buttons = Array.from(footer.querySelectorAll('button, [role="button"]')).filter(btn =>
      h.visible(btn) && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true'
      && CONFIRM_TEXT.test(trim(btn.textContent).replace(/\s/g, '')));
    return buttons.length === 1 ? buttons[0] : null;
  }
  function fusionDateMode(root, layer, placeholder = '', hintMode = '') {
    const ph = String(placeholder || '').trim();
    if (/^y{4}\s*[-/.]\s*m{1,2}\s*[-/.]\s*d{1,2}$/i.test(ph)) return 'date';
    if (/^y{4}\s*[-/.]\s*m{1,2}$/i.test(ph)) return 'month';
    if (/^y{4}$/i.test(ph)) return 'year';
    const hasShown = selector => Boolean(layer && Array.from(layer.querySelectorAll(selector)).some(shown));
    if (hintMode === 'year'
      || root?.matches?.('.next-year-picker, .next-date-picker2-year')
      || layer?.matches?.('.next-year-picker-body, .next-year-picker-panel')
      || hasShown('.next-calendar2-panel-year')) return 'year';
    if (hintMode === 'month'
      || root?.matches?.('.next-month-picker, .next-date-picker2-month')
      || layer?.matches?.('.next-month-picker-body, .next-month-picker-panel')
      || hasShown('.next-calendar2-panel-month')) return 'month';
    if (/选择?年(?:份)?$|^\s*year\s*$/i.test(ph)) return 'year';
    if (/选择?月(?:份)?$|年月|^\s*month\s*$/i.test(ph)) return 'month';
    return 'date';
  }
  function formatFusionDate(date, mode, placeholder = '') {
    const ph = String(placeholder || '');
    const sep = ph.includes('/') ? '/' : ph.includes('.') ? '.' : '-';
    if (mode === 'year') return String(date.y);
    if (mode === 'month') return `${date.y}${sep}${pad2(date.m)}`;
    return `${date.y}${sep}${pad2(date.m)}${sep}${pad2(date.d || 1)}`;
  }
  function pressEnter(input) {
    const View = input?.ownerDocument?.defaultView;
    if (!View?.KeyboardEvent) return;
    for (const type of ['keydown', 'keypress', 'keyup']) {
      input.dispatchEvent(new View.KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
    }
  }
  function ensureFocus(el, h) {
    let entered = false;
    const seen = () => { entered = true; };
    el.addEventListener('focusin', seen, true);
    try { h.focus(el); } finally { el.removeEventListener('focusin', seen, true); }
    const View = el.ownerDocument?.defaultView;
    if (!entered && View?.FocusEvent) {
      el.dispatchEvent(new View.FocusEvent('focus'));
      el.dispatchEvent(new View.FocusEvent('focusin', { bubbles: true }));
    }
  }
  function ensureBlur(el, h) {
    let left = false;
    const seen = () => { left = true; };
    el.addEventListener('focusout', seen, true);
    try { h.blur(el); } finally { el.removeEventListener('focusout', seen, true); }
    const View = el.ownerDocument?.defaultView;
    if (!left && View?.FocusEvent) {
      el.dispatchEvent(new View.FocusEvent('blur'));
      el.dispatchEvent(new View.FocusEvent('focusout', { bubbles: true }));
    }
  }
  const fusionYield = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms));
  async function typeFusionPanelInput(ctx, input, formatted, h, { clickFirst = true, blurAfter = true } = {}) {
    const stopped = h.stop(ctx, true); if (stopped) return stopped;
    if (clickFirst) {
      const clicked = h.click(input, ctx); if (clicked) return clicked;
    }
    if (!input.isConnected) return 'element_disconnected';
    // @alifd/next RangePicker 靠 onFocus / onClick 切换 state.inputing（startDate / endDate）；
    // 先聚焦并让一拍等 React 刷新 inputing 状态，再写值并派发 input/Enter/blur，避免写到旧一头或被忽略。
    ensureFocus(input, h);
    await fusionYield(30);
    const afterFocus = h.stop(ctx, true); if (afterFocus) return afterFocus;
    if (!input.isConnected) return 'element_disconnected';
    h.write(input, formatted, ctx); h.input(input);
    await fusionYield(30);
    const afterWrite = h.stop(ctx, true); if (afterWrite) return afterWrite;
    if (input.isConnected && !fusionOverlayClosing(input) && trim(input.value) !== trim(formatted)) {
      ensureFocus(input, h);
      await fusionYield(30);
      const afterRetryFocus = h.stop(ctx, true); if (afterRetryFocus) return afterRetryFocus;
      if (!input.isConnected) return 'element_disconnected';
      h.write(input, formatted, ctx); h.input(input);
      await fusionYield(30);
      const afterRetryWrite = h.stop(ctx, true); if (afterRetryWrite) return afterRetryWrite;
    }
    if (input.isConnected && !fusionOverlayClosing(input)) {
      pressEnter(input);
      await fusionYield(30);
    }
    const afterEnter = h.stop(ctx, true); if (afterEnter) return afterEnter;
    if (blurAfter && input.isConnected && h.visible(input) && !fusionOverlayClosing(input)) {
      const active = input.ownerDocument.activeElement;
      const movedToSibling = active && active !== input && Boolean(active.closest?.('.next-range-picker-panel-input'));
      if (!movedToSibling) {
        ensureBlur(input, h);
        await fusionYield(30);
      }
    }
    return h.stop(ctx, true);
  }
  async function pickFusionDate(ctx, raw, h) {
    const el = ctx.el, doc = el.ownerDocument, root = ctx.entry.root;
    raw = h.helpers.rangeDateValue?.(raw, dateHint(ctx)) ?? raw;
    if (isPresentDate(raw)) return { reason: 'no_option_match' };
    const target = dateTarget(raw, h.helpers);
    if (!target || target.y < 1900 || target.y > 2100) return { reason: 'invalid_date' };
    const info = { el, root, library: 'fusion', before: ctx.popupsBeforeFocus || shownLayers(doc, h.visible) };
    let layer = fusionDatePanel(info, h);
    if (!layer) {
      const reason = h.click(el, ctx); if (reason) return { reason };
      const opened = await h.waitUntil(ctx, doc.documentElement, () => fusionDatePanel(info, h), Boolean, 1500);
      if (opened.reason) return { reason: opened.reason === 'verification_timeout' ? 'options_not_rendered' : opened.reason };
      layer = opened.value;
    }
    ctx.observed = { ...ctx.observed, library: 'fusion', popupRole: 'calendar' };
    ctx.popup = layer; info.popup = layer;
    const closed = () => fusionLayerClosed(layer, h);
    const cleanup = async outcome => {
      if (outcome.reason && !h.stop(ctx) && !closed()) await leaveCalendar(ctx, el, root, layer, h);
      return outcome;
    };
    if (Array.from(layer.querySelectorAll('.next-time-picker-panel, .next-date-picker-panel-input-time')).some(h.visible)) {
      return cleanup({ reason: 'unsupported_control' });
    }
    const panelInput = Array.from(layer.querySelectorAll('.next-date-picker-panel-input input, .next-month-picker-panel-input input, .next-year-picker-panel-input input'))
      .find(node => h.visible(node) && !node.readOnly && !node.disabled);
    if (panelInput) {
      const ph = panelInput.getAttribute('placeholder') || '';
      const mode = fusionDateMode(root, layer, ph, ctx.entry.pickerInputType);
      if (mode !== 'year' && !target.m) return cleanup({ reason: 'invalid_date' });
      const formatted = formatFusionDate(target, mode, ph);
      const expected = mode === 'year' ? String(target.y) : mode === 'month' ? `${target.y}-${pad2(target.m)}` : `${target.y}-${pad2(target.m)}-${pad2(target.d || 1)}`;
      const dayDefaulted = mode === 'date' && !target.d;
      const err = await typeFusionPanelInput(ctx, panelInput, formatted, h);
      if (err) return cleanup({ reason: err });
      const read = text => shownDate(h.helpers.numericDateText?.(text) ?? text, mode);
      const ready = await h.waitUntil(ctx, doc.documentElement, () => closed() || fusionConfirmButton(layer, h) || read(el.value) === expected, Boolean, 300);
      if (ready.reason && ready.reason !== 'verification_timeout') return cleanup({ reason: ready.reason });
      if (!closed()) {
        const confirm = fusionConfirmButton(layer, h);
        if (confirm) {
          const why = h.click(confirm, ctx, true);
          if (why) return cleanup({ reason: why });
        } else if (read(el.value) === expected) {
          // @alifd/next MonthPicker / 无底部确认按钮的面板：回车或失焦已同步触发框和 React 状态，但弹层仍停在屏幕上，需要按 Esc/点外部收起。
          await leaveCalendar(ctx, panelInput.isConnected ? panelInput : el, root, layer, h);
        }
      }
      const done = await h.waitUntil(ctx, doc.documentElement, () => read(el.value) === expected && closed(), Boolean);
      if (done.reason) return cleanup({ reason: done.reason === 'verification_timeout' ? 'selection_not_committed' : done.reason });
      return { accepted: () => read(el.value) === expected, expected, mode, dayDefaulted };
    }
    const outcome = await pickDate(ctx, raw, h, layer, info);
    return cleanup(outcome);
  }
  async function pickFusionRange(ctx, want, boxes, h) {
    const doc = ctx.el.ownerDocument, root = ctx.entry.root;
    const info = { el: boxes[0], root, library: 'fusion', before: ctx.popupsBeforeFocus || shownLayers(doc, h.visible) };
    let layer = fusionDatePanel(info, h);
    if (!layer) {
      const reason = h.click(boxes[0], ctx); if (reason) return { reason };
      const opened = await h.waitUntil(ctx, doc.documentElement, () => fusionDatePanel(info, h), Boolean, 1500);
      if (opened.reason) return { reason: opened.reason === 'verification_timeout' ? 'options_not_rendered' : opened.reason };
      layer = opened.value;
    }
    ctx.observed = { ...ctx.observed, library: 'fusion', popupRole: 'calendar' };
    ctx.popup = layer; info.popup = layer;
    const closed = () => fusionLayerClosed(layer, h);
    const cleanup = async outcome => {
      if (outcome.reason && !h.stop(ctx) && !closed()) await leaveCalendar(ctx, boxes[0], root, layer, h);
      return outcome;
    };
    if (Array.from(layer.querySelectorAll('.next-time-picker-panel, .next-range-picker-panel-input-start-time, .next-range-picker-panel-input-end-time')).some(h.visible)) {
      return cleanup({ reason: 'unsupported_control' });
    }
    const rangePanelInput = index => {
      const specific = layer.querySelector(index === 0 ? '.next-range-picker-panel-input-start-date input' : '.next-range-picker-panel-input-end-date input');
      if (specific && h.visible(specific) && !specific.readOnly && !specific.disabled) return specific;
      const inputs = Array.from(layer.querySelectorAll('.next-range-picker-panel-input input')).filter(node => h.visible(node) && !node.readOnly && !node.disabled);
      return inputs.length === 2 ? inputs[index] : null;
    };
    if (rangePanelInput(0) && rangePanelInput(1)) {
      const modes = ['date', 'date'];
      for (let i = 0; i < 2; i += 1) {
        const panelInput = rangePanelInput(i);
        if (!panelInput) return cleanup({ reason: 'element_disconnected' });
        const ph = panelInput.getAttribute('placeholder') || '';
        const mode = fusionDateMode(root, layer, ph, ctx.entry.pickerInputType);
        modes[i] = mode;
        const formatted = formatFusionDate(want[i], mode, ph);
        const err = await typeFusionPanelInput(ctx, panelInput, formatted, h);
        if (err) return cleanup({ reason: err });
      }
      const matchesEnd = index => {
        const mode = modes[index];
        const date = want[index];
        const expected = mode === 'year' ? String(date.y) : mode === 'month' ? `${date.y}-${pad2(date.m)}` : `${date.y}-${pad2(date.m)}-${pad2(date.d || 1)}`;
        return shownDate(h.helpers.numericDateText?.(boxes[index].value) ?? boxes[index].value, mode) === expected;
      };
      const ready = await h.waitUntil(ctx, doc.documentElement, () => closed() || fusionConfirmButton(layer, h), Boolean, 400);
      if (ready.reason && ready.reason !== 'verification_timeout') return cleanup({ reason: ready.reason });
      if (!closed()) {
        const confirm = fusionConfirmButton(layer, h);
        if (confirm) {
          const why = h.click(confirm, ctx, true);
          if (why) return cleanup({ reason: why });
        } else if (matchesEnd(0) && matchesEnd(1)) {
          await leaveCalendar(ctx, boxes[0], root, layer, h);
        }
      }
      const done = await h.waitUntil(ctx, doc.documentElement, closed, Boolean);
      if (done.reason) return cleanup({ reason: done.reason === 'verification_timeout' ? 'selection_not_committed' : done.reason });
      if (!matchesEnd(0) || !matchesEnd(1)) {
        const settled = await h.waitUntil(ctx, doc.documentElement, () => matchesEnd(0) && matchesEnd(1), Boolean, 100);
        if (settled.reason) return cleanup({ reason: settled.reason === 'verification_timeout' ? 'selection_not_committed' : settled.reason });
      }
      return {};
    }
    let outcome;
    try { outcome = await clickRange(ctx, want, h, layer, { confirmOf: fusionConfirmButton }); } catch { outcome = { reason: 'operation_failed' }; }
    return cleanup(outcome);
  }
  // #429 区间日期的日历（antd 3、ant-design-vue 1.x 的 RangePicker，editable=false 的 Element daterange、monthrange，
  // 以及打字没收下的 Element 区间）：并排两个面板。点开始框打开日历，用翻年、翻月按钮把左边面板翻到开始那个月（选月的翻到那一年），
  // 点那一天，再翻到结束那个月点结束那天；组件拿到两头才提交、收起。只点了一头就收起，点的那头不算（真组件上看过）。
  // 不在日历的框里打字：antd 3.26 的区间日历在结束框打字会把开始清掉。带时间的（要点「确定」）不处理。
  // want：开始、结束的 { y, m, d }，d 为 0 时选 1 号（宿主在结果里写明）。由 control-adapters.js 的 operateRange 调用并核对两个框。
  function rangePanels(layer, h) {
    const tables = Array.from(layer.querySelectorAll('table')).filter(table => h.visible(table));
    if (tables.length !== 2) return null;
    // 每个面板取装着自己的表格、不装着另一个表格的最外层。
    const panelOf = (table, other) => {
      let node = table;
      while (node.parentElement && node.parentElement !== layer && !node.parentElement.contains(other)) node = node.parentElement;
      return node;
    };
    return [panelOf(tables[0], tables[1]), panelOf(tables[1], tables[0])];
  }
  async function pickRange(ctx, want, boxes, h) {
    const doc = ctx.el.ownerDocument;
    const info = { el: boxes[0], root: ctx.entry.root, before: ctx.popupsBeforeFocus || shownLayers(doc, h.visible) };
    const reason = h.click(boxes[0], ctx); if (reason) return { reason };
    const opened = await h.waitUntil(ctx, doc.documentElement, () => calendarNear(info, h), Boolean, 1500);
    if (opened.reason) return { reason: opened.reason === 'verification_timeout' ? 'options_not_rendered' : opened.reason };
    const layer = opened.value;
    ctx.observed = { ...ctx.observed, library: 'generic', popupRole: 'calendar' };
    let outcome;
    try { outcome = await clickRange(ctx, want, h, layer); } catch { outcome = { reason: 'operation_failed' }; }
    // 选不成时收起点开的日历：点了的那一头不算，组件里的值不变。
    if (outcome.reason && !h.stop(ctx)) await leaveCalendar(ctx, boxes[0], ctx.entry.root, layer, h);
    return outcome;
  }
  async function clickRange(ctx, want, h, layer, { panelsOf = rangePanels, dateOnly = false, confirmOf = null } = {}) {
    const doc = ctx.el.ownerDocument;
    const panels = () => (layer.isConnected && h.visible(layer) ? panelsOf(layer, h) : null);
    const views = () => panels()?.map(panel => ({ panel, view: calendarView(panel, h) })) || null;
    if (Array.from(layer.querySelectorAll('[class*="time-picker" i], [class*="time-header" i]')).some(h.visible)) return { reason: 'unsupported_control' };
    // 日历打开有动画：格子显示出来才看得出是选日还是选月。
    const ready = seen => Boolean(seen && (dateOnly ? seen.every(({ view }) => view.dayCells >= 28)
      : seen[0].view.dayCells >= 28 || seen[0].view.months.length >= 12));
    const shown = await h.waitUntil(ctx, doc.documentElement, views, ready, 1500);
    if (shown.reason) return { reason: shown.reason === 'verification_timeout' ? 'unsupported_control' : shown.reason };
    const mode = shown.value[0].view.dayCells >= 28 ? 'date' : 'month';
    // 面板显示的月份（选月的是年份），按月数比先后。
    const at = view => (view?.headYear && (mode === 'month' || view.headMonth) ? view.headYear * 12 + (mode === 'month' ? 0 : view.headMonth) : 0);
    const signature = () => (views() || []).map(({ view }) => at(view)).join('|');
    for (const date of want) {
      const goal = date.y * 12 + (mode === 'month' ? 0 : date.m);
      let target = null;
      for (let step = 0; !target; step += 1) {
        const seen = views();
        if (!seen || seen.some(({ view }) => !at(view))) return { reason: 'unsupported_control' };
        target = seen.find(({ view }) => at(view) === goal) || null;
        if (target) break;
        if (step >= 60) return { reason: 'no_option_match' };
        // 往前翻用左边面板的按钮，往后翻用右边面板的；两个面板各翻各的（antd 3 已有值时左边停在开始月、右边停在结束月），
        // 要的月份夹在中间的翻左边。差一年以上翻年，不到一年翻月；先用这个面板自己的按钮（有翻月没翻年的就一直翻月），
        // 面板上一个都没有才用日历里别处的，免得各翻各的时翻了另一个面板。
        const [left, right] = seen;
        const dir = goal < at(left.view) ? -1 : 1;
        const moving = dir < 0 || goal < at(right.view) ? left : right;
        const diff = Math.abs(goal - at(moving.view));
        const levels = mode === 'month' ? ['year'] : diff >= 12 ? ['year', 'month'] : ['month'];
        const pick = view => levels.map(level => view.button(level, dir)).find(Boolean);
        const button = pick(moving.view) || pick(calendarView(layer, h));
        if (!button) return { reason: 'no_option_match' };
        const before = signature();
        const reason = h.click(button, ctx); if (reason) return { reason };
        const moved = await h.waitUntil(ctx, doc.documentElement, signature, now => Boolean(now) && now !== before, 1000);
        if (moved.reason) return { reason: moved.reason === 'verification_timeout' ? 'selection_not_committed' : moved.reason };
      }
      const hits = mode === 'date' ? target.view.days.filter(cell => cell.value === (date.d || 1)) : target.view.months.filter(cell => cell.value === date.m);
      if (hits.length !== 1) return { reason: 'no_option_match' };
      const reason = h.click(hits[0].node, ctx, true); if (reason) return { reason };
    }
    if (confirmOf && !fusionLayerClosed(layer, h)) {
      const ready = await h.waitUntil(ctx, doc.documentElement, () => fusionLayerClosed(layer, h) || confirmOf(layer, h), Boolean, 200);
      if (ready.reason && ready.reason !== 'verification_timeout') return { reason: ready.reason };
      const confirm = !fusionLayerClosed(layer, h) ? confirmOf(layer, h) : null;
      if (confirm) {
        const why = h.click(confirm, ctx, true); if (why) return { reason: why };
      }
    }
    const closed = await h.waitUntil(ctx, doc.documentElement, () => fusionLayerClosed(layer, h), Boolean);
    return closed.reason ? { reason: closed.reason === 'verification_timeout' ? 'selection_not_committed' : closed.reason } : {};
  }
  // 打字没收下时收起这个区间的日历（见 control-adapters.js 的 typedRange），收法同 leaveCalendar。交回日历还开着没有。
  // before：打字之前就开着的弹层（上一个日期框的日历可能还在退场），不当成这次打开的。
  async function leaveRange(ctx, boxes, h, before = new Set()) {
    const layer = calendarNear({ el: boxes[0], root: ctx.entry.root, before }, h);
    if (layer && !h.stop(ctx)) await leaveCalendar(ctx, boxes[1], ctx.entry.root, layer, h);
    return Boolean(layer?.isConnected && h.visible(layer));
  }
  // 收起日历：在框上按 Esc（Element 收到后不往外传），没收再在页面空白处按下、松开（不派发 click）。
  // 框在对话框、抽屉里：不按 Esc，只在对话框里、框旁边按下、松开，和 run 失败时收起弹层一样。
  async function leaveCalendar(ctx, el, root, layer, h) {
    const doc = el.ownerDocument, gone = () => fusionLayerClosed(layer, h);
    if (gone()) return;
    const dialog = dialogOf(root);
    if (dialog) {
      const spot = pressSpot(root, dialog);
      if (spot) press(spot);
    } else {
      el.dispatchEvent(new doc.defaultView.KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true }));
      const left = await h.waitUntil(ctx, doc.documentElement, gone, Boolean, ESC_LEAVE_MS);
      if (left.reason === 'verification_timeout' && !gone() && !h.stop(ctx)) press(doc.body);
    }
    if (!h.stop(ctx)) await h.waitUntil(ctx, doc.documentElement, gone, Boolean, POPUP_LEAVE_MS);
  }
  function optionSearchPlan(helpers, value, label, englishLevel) {
    // 学历：资料原文和层次词（terms[0]）写法不一样（带附注、大学专科、硕士在读……）时先搜原文（前缀筛选的站点只有原文搜得到整项，只认同名），
    // 再搜层次词（博士）交 educationChoice 选；资料就是层次词本身只搜层次词（#301）。queries 是搜索队列，original 是其中要按原文同名认的那一个。
    // 问学历的题（含推不出层次的：理学硕士、本科（未毕业））education 一律为 true，多选也由此走 educationChoice 的判断。
    const terms = label && helpers.educationSearchTerms?.(label, value);
    const education = Boolean(terms) || Boolean(label && helpers.isEducationLevelLabel?.(label));
    if (terms) {
      const text = String(value).trim();
      const original = helpers.normalizeText(text.normalize('NFKC')) !== helpers.normalizeText(terms[0]) ? text : undefined;
      return { queries: original ? [original, ...terms] : terms, original, education };
    }
    const first = helpers.optionSearchText?.(value) ?? value;
    const alternate = englishLevel && helpers.englishLevelSearchAlternative?.(value);
    return { queries: [first, alternate].filter(Boolean), education };
  }

  function hasOpenPopup(ctx, info, h, owned = ownedPopup(info, h.visible)) {
    if (info.combo.getAttribute('aria-expanded') === 'true' && (owned.popup || info.library === 'boss')) return true;
    if (info.library !== 'element' || !ctx.popupsBeforeFocus) return false;
    const added = popups(info.el.ownerDocument, h.visible).filter(node => !ctx.popupsBeforeFocus.has(node) && !staleLayer(node, info));
    return added.length === 1 && added[0].matches('.el-select__popper, .el-select-dropdown, .el-cascader__dropdown');
  }

  function clickTrigger(ctx, info, h) {
    const trigger = info.cascade ? info.el : info.library === 'antd' ? info.root.querySelector(antd(info.root, '.ant-select-selector, .ant-select-content, .ant-select-selection')) || info.root
      : info.library === 'element' ? info.root.querySelector('.el-select__wrapper, .el-input') || info.root
      : info.library === 'fusion' ? info.root.querySelector('.next-select-inner, .next-input') || info.root
      : info.library === 'arco' ? info.root.querySelector('.arco-select-view') || info.root : info.combo;
    // Element Plus 2.3/2.4 的 el-select 只有在鼠标移入后才响应展开点击。
    if (info.library === 'element' && !info.cascade) {
      const MouseEventCtor = info.el.ownerDocument.defaultView?.MouseEvent;
      if (typeof MouseEventCtor !== 'function') return h.click(trigger, ctx);
      for (const node of new Set([info.root, trigger])) {
        for (const type of ['mouseenter', 'mouseover']) {
          const reason = h.stop(ctx, true); if (reason) return reason;
          node.dispatchEvent(new MouseEventCtor(type, { bubbles: type === 'mouseover' }));
        }
      }
      if (hasOpenPopup(ctx, info, h)) return '';
    }
    return h.click(info.library === 'generic' ? coverOf(trigger, info) || trigger : trigger, ctx);
  }

  async function perform(ctx, raw, h, state) {
    const info = describe(ctx.entry);
    state.info = info;
    const iviewPicker = ctx.kind === 'date' && info.el?.closest(IVIEW_DATE_PICKER);
    if (iviewPicker) {
      info.root = iviewPicker;
      info.library = 'iview';
      return await pickIviewDate(ctx, raw, h, info, state);
    }
    info.requireCommitSignal = info.library === 'aria' && ctx.startedEditable;
    info.requireCascadeSignal = info.library === 'element' && info.cascade && ctx.startedEditable;
    info.freeText = acceptsFreeText(ctx);
    if (!info.root) return { reason: 'unsupported_control' };
    const englishLevel = !info.cascade && !info.freeText && h.helpers.isEnglishLevelLabel?.(ctx.entry?.binding?.label);
    if (englishLevel && h.helpers.controlChoiceValue) raw = h.helpers.controlChoiceValue(ctx.entry.binding, [], raw);
    // #429 #785 #781 多选：antd、Element、Fusion 和飞书 Universe Design 的多选/标签下拉一项一项选（见 pickMultiple），别的多选照旧不支持。
    if (info.multiple || ctx.hints.multiple === true) {
      return info.multiple && !info.cascade && (['antd', 'element', 'fusion'].includes(info.library) || isUdSelect(info))
        ? await pickMultiple(ctx, raw, h, info, state) : { reason: 'unsupported_control' };
    }
    // #429 地区（region-data.js）：「深圳」「广东省深圳市南山区」「北京/海淀区」认成从省开始的一条路径（含直辖市的「市辖区」这类占位的一级），
    // 级联按它一级一级选（见 regionStep）。通用路径（北森分类选择器、Moka）只在至少到市时这样选，只有省的照原来整段选。认不出就照原来的写法拆。
    const regions = scope.ResumeProRegions;
    // 整段要填的值（级联按「/」拆开以前的）：地区路径从它认，通用路径的整段比对、整段搜索也用它。
    const wholeValue = Array.isArray(raw) ? raw.map(trim).join('/') : trim(raw);
    let region = (info.cascade || info.library === 'generic') && regions?.resolve ? regions.resolve(wholeValue) : null;
    // 直辖市只写到省一级（「北京市」「北京市/北京市」「上海市/市辖区」）时，通用地区弹层可能禁选一级，需要留着 region 以便下钻到二级同名/市辖区项。
    const namedParts = region ? region.path.filter(part => !part.placeholder) : [];
    const municipalityOnly = !info.cascade && namedParts.length === 1 && namedParts[0].level === 0
      && Boolean(regions.resolve(`${namedParts[0].name}/市辖区`)) ? namedParts[0] : null;
    if (region && !info.cascade && !municipalityOnly && namedParts.length < 2) region = null;
    const elementRegion = region && info.cascade && info.library === 'element';
    // 通用路径的别的级联不做：分不清每一列，宁可不填。
    if (info.library === 'generic' && info.cascade && !region) return { reason: 'unsupported_control' };
    const desired = info.cascade ? (Array.isArray(raw) ? raw.map(trim) : trim(raw).split(/\s*(?:\/|>|→)\s*/)) : [trim(raw)];
    // 搜索框里打的字：有别的写法时打各种写法共有的一段（「土家族」打「土家」），见 ai-helpers.js 的 optionSearchText。
    const searchLabel = !info.cascade && !info.freeText ? ctx.entry?.binding?.label : undefined;
    const mainland = !info.cascade && !info.freeText ? ctx.entry?.binding?.mainlandChina : undefined;
    const searchPlan = text => {
      if (info.freeText) return { queries: [text] };
      // 远程下拉不输入就没有选项，搜「中国」也找不到英文和只写「大陆」的项。
      if (mainland) return { queries: [...new Set([text, 'China', '中国', '大陆', '内地', 'Mainland'])] };
      return optionSearchPlan(h.helpers, text, searchLabel, englishLevel);
    };
    // 选项文字和要填的值算不算同一项：归一化后相同，或是同一个意思的另一种写法（#429）。
    const sameText = (text, value) => h.helpers.isSameOptionText ? h.helpers.isSameOptionText(text, value, englishLevel)
      : h.helpers.normalizeText(text) === h.helpers.normalizeText(value);
    // #429 问性别的题，英文表单的选项只写 M、F，要点开才看得到：worker 拿不到选项，给的是「男」「女」。按点开的列表再换一次
    // （ai-helpers.js 的 controlChoiceValue：题目上下文取扫描时的对应关系 binding，只在问性别的字段上换）。级联不换。
    const wantedIn = (list, level) => info.cascade || !h.helpers.controlChoiceValue ? desired[level]
      : h.helpers.controlChoiceValue(ctx.entry?.binding, list, desired[level]);
    if (!desired.length || desired.length > 8 || desired.some(value => !value)) return { reason: 'no_option_match' };
    const safeSearch = input => input?.tagName === 'INPUT' && !input.readOnly && !input.disabled
      && ['text', 'search', 'email', 'tel', 'url'].includes(input.type);
    state.safeSearch = safeSearch;
    if (info.library === 'hc') return pickHcSelector(ctx, desired[0], h, info, state);
    if (info.library === 'yui') return await pickYui(ctx, desired[0], h, info, state);
    // 日期（带月份的值、「至今」，或宿主按日期控件交来的）：只在点开的是日历时操作，见 pickDate。
    const dateWanted = info.library === 'generic' && !info.cascade
      && (ctx.kind === 'date' || DATE_VALUE.test(desired[0]) || isPresentDate(desired[0]));
    // 英文月份名的日期（「Sep 2023」，一段起止看开头那个）也可能就是列表里的一项，所以不算进 dateWanted（PR #645 审查）：
    // 只用来找日历、点开的确实是日历时交给 pickDate；已显示的核对、打字搜索、按文字匹配列表照旧。
    const firstDate = h.helpers.rangeDateParts?.(desired[0])?.[0] ?? desired[0];
    const calendarWanted = dateWanted || (info.library === 'generic' && !info.cascade
      && DATE_VALUE.test(h.helpers.numericDateText?.(firstDate) ?? firstDate));
    // 通用路线：组件上显示的已经就是要填的值（整段或中文部分完全相同），不再点开。
    // 「勾选 + 确定」式弹层右侧的「已选」栏会把已选项再列一遍，点开反而分不清两个同名选项（金发民族）。
    const bossLabel = String(ctx.entry?.binding?.label || '').trim();
    if (info.library === 'boss' && !info.cascade && !info.root.classList.contains('ui-select-visible')) {
      const accepted = () => {
        const selected = selectedTexts(info);
        return !info.root.classList.contains('ui-select-visible') && selected?.length === 1
          && Boolean(bossOption([{ text: selected[0] }], desired[0], bossLabel, h.helpers).option);
      };
      if (accepted()) return { accepted };
    }
    if (info.library === 'generic' && !dateWanted) {
      const sameAsWanted = text => {
        const full = trim(text), [first, ...rest] = full.split(/\s*\/\s*/);
        const primary = rest.length && /^[\x20-\x7e]+$/.test(rest.join('/')) ? first : full;
        // 地区：显示的认得出是同一个地方（「广东省/深圳市」对「深圳」）也算。
        const shownRegion = region && regions.resolve(full);
        const names = path => path.filter(part => !part.placeholder).map(part => part.name).join('/');
        // 比的是整段要填的值（标成级联时 desired 按「/」拆开了，desired[0] 只是省）。
        return [full, primary].some(value => sameText(value, wholeValue)) || Boolean(shownRegion && names(shownRegion.path) === names(region.path));
      };
      const shownNow = selectedTexts(info);
      if (shownNow?.length === 1 && sameAsWanted(shownNow[0])) return { accepted: () => (selectedTexts(info) || []).length === 1 && sameAsWanted(selectedTexts(info)[0]) };
    }
    const doc = info.el.ownerDocument;
    // 宿主在聚焦之前记下的弹层：有的下拉一聚焦就展开（#269 智联 Element UI），聚焦后再记就把它算成了原有的。
    const before = ctx.popupsBeforeFocus || shownLayers(doc, h.visible, info.library === 'boss');
    info.before = before;
    // 通用路径：从点开之前开始记下新加或改了 class/style 的元素，弹层只在这些里找。
    const touched = new Set();
    const View = doc.defaultView || (typeof window !== 'undefined' ? window : null);
    if (info.library === 'generic' && View?.MutationObserver) {
      state.watch = new View.MutationObserver(records => {
        for (const record of records) {
          if (record.type === 'attributes') touched.add(record.target);
          else record.addedNodes.forEach(node => { if (node.nodeType === 1) touched.add(node); });
        }
      });
      state.watch.observe(doc.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
    }
    const genericOpened = (minOptions = 2) => {
      const layers = new Map();
      for (const node of touched) {
        const box = genericPopupFrom(node, info, h, minOptions);
        if (box && !staleLayer(box, info) && (!layers.has(box) || node.contains(layers.get(box)))) layers.set(box, node);
      }
      const found = Array.from(layers.keys());
      const outer = found.filter(node => !found.some(other => other !== node && other.contains(node)));
      if (outer.length !== 1) return outer.length > 1 ? { reason: 'ambiguous_popup' } : null;
      // 弹层外壳（北森的搜索框和条目列表是兄弟）：只装着一个输入框时才当作这个下拉的一部分。
      const layer = layers.get(outer[0]);
      const inputs = Array.from(layer.querySelectorAll('input')).filter(input => state.safeSearch(input) && h.visible(input));
      return { popup: outer[0], layer: inputs.length <= 1 ? layer : outer[0] };
    };
    // #301 layui 的选项列表是组件根里的 dl，点输入框时显示（隐藏的原生 select 由它点选项时同步）；
    // 已经展开时再点输入框会收起，所以不再点。
    const layuiList = () => {
      const list = info.library === 'layui' ? info.root.querySelector(':scope > dl') : null;
      return list && h.visible(list) ? list : null;
    };
    const initiallyOwned = ownedPopup(info, h.visible);
    const ariaInput = info.library === 'aria' && !info.cascade && initiallyOwned.hasIds ? queryInput(info) : null;
    const ariaTypeAhead = ariaInput && [info.combo, ariaInput].some(node => ['list', 'both'].includes(node.getAttribute('aria-autocomplete'))) ? ariaInput : null;
    const alreadyOpen = hasOpenPopup(ctx, info, h, initiallyOwned) || layuiList()
      || (info.library === 'boss' && info.root.classList.contains('ui-select-visible'));
    const beforeDialogs = !alreadyOpen && !calendarWanted && !info.freeText ? new Set(visibleDialogs(info, h)) : null;
    state.clickedAt = Date.now();
    if (!alreadyOpen) {
      const reason = clickTrigger(ctx, info, h);
      if (reason) return { reason };
    }
    const findOpened = () => {
      if (info.library === 'boss') return bossPopup(info, h);
      if (info.library === 'generic') {
        if (isUdSelect(info)) {
          const ud = udPopup(info, h);
          if (ud) return ud;
        }
        // 新出现的弹层自己带 role=listbox 一类标记时直接用它，否则按位置和条目认。
        const marked = popups(doc, h.visible).filter(node => !before.has(node) && !node.contains(info.root) && node.querySelector('[role="option"]'));
        return marked.length > 1 ? { reason: 'ambiguous_popup' } : marked.length === 1 ? { popup: marked[0] } : genericOpened();
      }
      if (info.library === 'layui') { const list = layuiList(); return list ? { popup: list } : null; }
      const owned = ownedPopup(info, h.visible);
      if (owned.ambiguous) return { reason: 'ambiguous_popup' };
      if (owned.popup) return { popup: owned.popup };
      // AntD Cascader 4 advertises an aria-controls id that is never mounted.
      // A library adapter may associate one newly opened shell; generic ARIA
      // controls with explicit ids must never fall through to another popup.
      if (owned.hasIds && info.library === 'aria') return null;
      const added = popups(doc, h.visible).filter(node => !before.has(node)
        && (!['element', 'fusion', 'aria'].includes(info.library) || !staleLayer(node, info)));
      return added.length > 1 ? { reason: 'ambiguous_popup' } : added.length === 1 ? { popup: added[0] } : null;
    };
    // 下拉优先。对话框的外壳和内容算同一层，等一小段时间，免得抢在异步下拉前面。
    let pendingDialog = null, dialogSince = 0;
    const findLayer = () => {
      const opened = findOpened();
      // aria-controls 有时指向对话框本身。仅靠位置认出的通用列表也可能只是对话框里的一栏。
      if (!beforeDialogs || opened?.reason || (opened && !opened.layer && !opened.popup.matches(antd(doc, DIALOGS)))) return opened;
      const added = visibleDialogs(info, h).filter(node => !beforeDialogs.has(node));
      if (opened && !added.some(node => node.contains(opened.popup))) return opened;
      const outer = added.filter(node => !added.some(other => other !== node && other.contains(node)));
      const candidate = outer.length > 1 ? { reason: 'ambiguous_popup' } : outer.length ? { popup: outer[0], dialog: true } : null;
      if (candidate?.popup !== pendingDialog?.popup || candidate?.reason !== pendingDialog?.reason) dialogSince = Date.now();
      pendingDialog = candidate;
      return Date.now() - dialogSince >= DIALOG_SETTLE_MS ? candidate : null;
    };
    // ARIA 联想框也可能在点击后异步加载列表。等完通常的打开时间，再试输入查询词。
    let opened = await h.waitUntil(ctx, doc.documentElement, findLayer, Boolean,
      info.freeText ? Math.min(FREE_TEXT_OPEN_MS, h.timeoutMs ?? FREE_TEXT_OPEN_MS) : undefined);
    if (opened.reason === 'verification_timeout' && pendingDialog) opened = { value: pendingDialog };
    // 通用路径和 AntD：点开后没有弹层、输入框又能打字（学校、专业这类边输边搜的下拉）：输入要找的值再等弹层。
    // AntD 的输入框在组件根里（3.x 点开后才显示）；AntD 的 combobox 模式输入就是改值，不这样做（AutoComplete 按联想框打字）。
    // 联想框（#404 51job 的 el-autocomplete）聚焦后没弹建议：像打字一样输入要填的字，再等它自己的建议框。
    // 一聚焦才展开的日历（Element 日期选择器）：浏览器窗口不在前台时 focus() 不派发事件，补一次 focus 再等。
    // 聚焦时就已经打开的日历不算「新出现」：找贴着这个框、带日期格子的日历面板，正好一个才用。
    if (calendarWanted && opened.reason === 'verification_timeout') {
      const open = calendarNear(info, h);
      if (open) opened = { value: { popup: open, layer: open } };
    }
    if (calendarWanted && opened.reason === 'verification_timeout' && !h.stop(ctx, true)) {
      const View = doc.defaultView;
      info.el.dispatchEvent(new View.FocusEvent('focus'));
      info.el.dispatchEvent(new View.FocusEvent('focusin', { bubbles: true }));
      opened = await h.waitUntil(ctx, doc.documentElement, () => genericOpened(), Boolean);
    }
    let typedFirst = false, typedAt = 0;
    const typeSearch = (input, query) => {
      if (state.searchInput !== input) state.searchBefore = input.value;
      state.searchInput = input;
      state.query = query;
      state.searchable = true;
      // 自研学校、专业框可能在 keyup 后才取建议，打字时也不提前派发 change。
      if (info.freeText || info.library === 'generic' || input === ariaTypeAhead) h.type(input, query, ctx);
      else { h.write(input, query, ctx); h.input(input); }
      typedAt = Date.now();
    };
    const typeInto = info.library === 'boss' ? info.combo.querySelector('input.ui-select-input')
      : info.library === 'generic' || info.freeText ? info.el
      : ariaTypeAhead ? ariaTypeAhead
      : ['antd', 'element', 'fusion'].includes(info.library) && !info.cascade
        && !info.root.matches(antd(info.root, '.ant-select-auto-complete, .ant-select-combobox, .next-select-auto-complete'))
        ? Array.from(info.root.querySelectorAll('input')).find(input => safeSearch(input) && h.visible(input)) : null;
    if (typeInto && !dateWanted && opened.reason === 'verification_timeout' && safeSearch(typeInto) && h.visible(typeInto)) {
      for (const query of searchPlan(desired[0]).queries) {
        if (opened.reason !== 'verification_timeout' || !typeInto.isConnected || !safeSearch(typeInto) || !h.visible(typeInto)) break;
        const reason = h.stop(ctx, true); if (reason) return { reason };
        typeSearch(typeInto, query);
        typedFirst = true;
        opened = await h.waitUntil(ctx, doc.documentElement, info.library === 'generic'
          ? () => (isUdSelect(info) && udPopup(info, h)) || genericOpened(1) : findOpened, Boolean,
          info.freeText ? Math.min(FREE_TEXT_TYPED_MS, h.timeoutMs ?? FREE_TEXT_TYPED_MS) : undefined);
      }
    }
    if (opened.reason) return { reason: opened.reason === 'verification_timeout' ? 'options_not_rendered' : opened.reason };
    if (opened.value.reason) return opened.value;
    let popup = opened.value.popup; ctx.popup = opened.value.layer || popup;
    info.popup = popup;
    // #497 诊断：点开（或先输入）到认出弹层用了多久。
    state.openMs = alreadyOpen ? 0 : Date.now() - state.clickedAt;
    const dialog = opened.value.dialog ? popup : null;
    const role = dialog ? 'component' : popup.getAttribute('role');
    // hasOptions（#301 诊断）在下面读第一层列表时才写，见那里的说明；没读到列表就不写。
    ctx.observed = { library: info.library, popupRole: ['listbox', 'tree', 'menu'].includes(role) ? role : 'component' };
    if (dialog) {
      state.openedDialog = dialog;
      if (!region) region = regions?.resolve?.(wholeValue);
    }
    const multiplePopup = () => popup.getAttribute('aria-multiselectable') === 'true'
      || Boolean(popup.querySelector('[aria-multiselectable="true"]'))
      || (info.library === 'element' && (popup.matches('.el-select-dropdown.is-multiple')
        || Boolean(popup.querySelector('.el-select-dropdown.is-multiple'))));
    // Element Plus / Fusion 的多选没选东西时组件上可能看不出是多选，点开才看得出（弹层带 is-multiple 或 aria-multiselectable）：交给 pickMultiple，弹层已经开着。
    if (!dialog && multiplePopup()) {
      if (!info.cascade && !typedFirst && ['antd', 'element', 'fusion'].includes(info.library)) {
        info.multiple = true;
        return await pickMultiple(ctx, raw, h, info, state, popup);
      }
      return { reason: 'unsupported_control' };
    }
    // 通用路径点开的是日历（如自研日期选择器或旧版日历弹层）：格子分不清年月日，不当成选项列表去匹配。
    if (!dialog && info.library === 'generic' && looksCalendar(ctx.popup, popup, h)) {
      if (calendarWanted) return await pickDate(ctx, desired[0], h, ctx.popup, info);
      ctx.observed.popupRole = 'calendar';
      const meta = ctx.entry?.binding || ctx.entry;
      const el = info.el || ctx.el;
      const arrivalField = meta || el ? {
        ...(meta && typeof meta === 'object' ? meta : {}),
        name: meta?.name || meta?.anchorName || el?.getAttribute?.('name') || '',
        idAttr: meta?.idAttr || meta?.anchorId || el?.id || '',
        ariaLabel: meta?.ariaLabel || el?.getAttribute?.('aria-label') || '',
        placeholder: meta?.placeholder || meta?.inferredPlaceholder || el?.getAttribute?.('placeholder') || ''
      } : null;
      return { reason: h.helpers?.isRelativeArrival?.(arrivalField, desired[0]) ? 'relative_date' : 'unsupported_control' };
    }
    // 要填日期，点开的却不是日历：不按文字去匹配列表。
    if (dateWanted) return { reason: 'unsupported_control' };
    // 通用路径先用弹层自带的搜索框（北森），没有才在下拉自己的输入框里输入（Moka 学校、专业）。
    const candidates = info.library === 'generic' ? [...ctx.popup.querySelectorAll('input'), info.combo, ...info.root.querySelectorAll('input')]
      : [info.combo, ...info.root.querySelectorAll('input'), ...popup.querySelectorAll('input')];
    const linkedSearch = ariaTypeAhead && safeSearch(ariaTypeAhead) && h.visible(ariaTypeAhead) ? ariaTypeAhead : null;
    const searchInput = linkedSearch || candidates.find(input => safeSearch(input) && h.visible(input) && (info.library !== 'boss'
      || input.matches('input.ui-select-input, .select-dropdown-search input')));
    const searchable = !dialog && !info.cascade && searchInput && (linkedSearch || ctx.hints.searchable === true || info.library === 'generic' || info.library === 'boss'
      || (info.library === 'element' && info.root.contains(searchInput) && safeSearch(searchInput))
      || (info.library === 'fusion' && info.root.contains(searchInput) && safeSearch(searchInput)
        && (info.root.matches('.next-has-search, .next-select-auto-complete, .next-select-tag') || !info.root.matches('.next-no-search')))
      || info.combo.getAttribute('aria-autocomplete') === 'list' || searchInput.getAttribute('aria-autocomplete') === 'list'
      || searchInput.getAttribute('role') === 'searchbox' || searchInput.type === 'search'
      || searchInput.matches('.ui-select-selection input.ui-select-input')
      || info.root.matches(antd(info.root, '.ant-select-show-search')) || Boolean(info.root.querySelector('.el-select__wrapper.is-filterable')));
    let searchDone = typedFirst;
    state.searchable = Boolean(searchable || typedFirst);
    // 点选之前在弹层里见过的所有选项（搜索前后都算），两级选择的判断要用。
    const optionKey = option => option.full ?? option.text;
    const seenOptions = new Set();
    const readOptions = level => {
      if (info.library === 'boss') {
        const current = bossPopup(info, h)?.popup;
        if (!current) return [];
        popup = current; ctx.popup = current; info.popup = current;
      }
      if (info.library === 'generic' && (!popup.isConnected || (isUdSelect(info) && !h.visible(popup)))) {
        const again = (isUdSelect(info) && udPopup(info, h)) || genericOpened(searchDone ? 1 : 2);
        if (again?.popup) { popup = again.popup; ctx.popup = again.layer || popup; info.popup = popup; }
      }
      if (!popup.isConnected) {
        const linked = ownedPopup(info, h.visible);
        if (linked.popup && !linked.ambiguous) { popup = linked.popup; ctx.popup = popup; info.popup = popup; }
      }
      // 北森：右侧「已选」栏先画出来，左侧列表还在加载，点开时认到的只是已选栏。
      // 同一个弹层里后来出现了更多条目，就换成装着全部条目的那一层。
      if (info.library === 'generic' && ctx.popup !== popup && ctx.popup?.isConnected && ctx.popup.contains(popup)) {
        const grown = genericPopupFrom(ctx.popup, info, h, searchDone ? 1 : 2);
        if (grown && grown !== popup && grown.contains(popup)) { popup = grown; info.popup = popup; }
      }
      const list = options(popup, info, level, h);
      if (!info.cascade) list.forEach(option => seenOptions.add(optionKey(option)));
      // #497 诊断：第一层一开始是空的、后来才有选项，算后台加载的。
      if (level === 0 && !searchDone) {
        if (state.firstEmpty === undefined) state.firstEmpty = list.length === 0;
        else if (state.firstEmpty && list.length) state.lateOptions = true;
      }
      return list;
    };
    // 通用路径：弹层里还显示着加载图标时，列表还没好。靠 opacity: 0 淡出、没有卸载的不算。
    const faded = node => {
      for (let el = node; el && ctx.popup.contains(el); el = el.parentElement) {
        if (parseFloat(el.ownerDocument.defaultView.getComputedStyle(el).opacity) === 0) return true;
      }
      return false;
    };
    const spinnerShown = () => info.library === 'generic' && Boolean(ctx.popup?.isConnected)
      && Array.from(ctx.popup.querySelectorAll('[class]')).some(node => !trim(node.textContent)
        && String(node.getAttribute('class')).split(/\s+/).some(token => LOADING_TOKEN.test(token)) && h.visible(node) && !faded(node));
    const ACTIVE_SPINNER_TOKEN = /(?:^|[-_])(?:spinner|spinning)$/i;
    const IDLE_SPIN_WRAPPER = /(?:^|[-_])nested[-_]loading$/i;
    const PASSIVE_LOADING_TOKEN = /(?:^|[-_])(?:loading|spin)$/i;
    const dialogLoading = () => dialog?.isConnected && Array.from(dialog.querySelectorAll('[aria-busy="true"], [class*="spin" i], [class*="loading" i]'))
      .some(node => {
        const busy = node.getAttribute('aria-busy') === 'true';
        if (!busy) {
          const tokens = Array.from(node.classList);
          if (!tokens.some(token => ACTIVE_SPINNER_TOKEN.test(token))) {
            if (tokens.some(token => IDLE_SPIN_WRAPPER.test(token)) || !tokens.some(token => PASSIVE_LOADING_TOKEN.test(token))) return false;
            const text = trim(node.textContent);
            if (text && !GENERIC_LOADING.test(text)) return false;
          }
        }
        return h.visible(node) && !faded(node);
      });
    const loading = () => {
      const now = info.combo.getAttribute('aria-busy') === 'true' || popup.getAttribute('aria-busy') === 'true' || spinnerShown()
        || dialogLoading()
        || (info.library === 'boss' && Array.from(popup.querySelectorAll('.ui-dropdown-loading')).some(h.visible));
      // #497 诊断：等选项时见过加载的样子，也算后台加载。
      if (now) state.sawLoading = true;
      return now;
    };
    const remainingLoadingWait = from => Math.max(0, (h.timeoutMs ?? 2000) * GENERIC_LOADING_WAITS - (Date.now() - from));
    // 弹层里显示着「暂无数据」一类的空状态；「加载中」还在等，不算。
    const emptyShown = () => [popup, ctx.popup].some(layer => layer?.isConnected && Array.from(layer.querySelectorAll('*')).some(node => {
      const text = trim(node.textContent);
      return GENERIC_EMPTY.test(text) && !GENERIC_LOADING.test(text) && !Array.from(node.children).some(child => trim(child.textContent)) && h.visible(node);
    }));
    // 两级选择（省 → 市，#301）：点了一项后弹层还开着，里面冒出了之前没见过的选项（换成下一级，或多出一列）。
    // 不再往下点，按失败收起弹层，报两级选择不支持。至少多出两项才算，免得把选中后出现的勾、计数当成下一级；
    // 和见过的选项同在一个列表里的不算（搜索框清空后列表回到第一屏或整张列表，「已选」栏的标题和删除）。
    // 要持续 NEXT_LEVEL_MS：收起前重画一下列表、随后显示所选的，不算。联想输入框不是两级选择。
    const layerOptions = () => {
      if (!ctx.popup?.isConnected || !h.visible(ctx.popup)) return null;
      if (!dialog) return options(ctx.popup, info, 0, h);
      const excluded = antd(dialog, `${REGION_TABS}, [role="tablist"], header, footer, [role="heading"], .ant-modal-title, button, [role="button"]`);
      return genericOptions(dialog, h).filter(option => !layerWord(option, dialog) && !option.target.closest(excluded));
    };
    let shownBefore = null, freshSince = 0;
    const freshLevel = () => {
      if (!shownBefore) return false;
      const list = layerOptions() || [];
      const seen = list.filter(option => shownBefore.has(optionKey(option)));
      return list.filter(option => !shownBefore.has(optionKey(option))
        && !seen.some(other => option.node.parentElement?.contains(other.node))).length >= 2;
    };
    const nextLevel = () => {
      if (!freshLevel()) { freshSince = 0; return false; }
      freshSince = freshSince || Date.now();
      return Date.now() - freshSince >= NEXT_LEVEL_MS;
    };
    // 联想框（#299、#404 51job）不标出选中状态，看框里的字和建议框收没收起（aria-expanded）。
    const collapsed = () => ![info.combo, info.el].some(node => node.getAttribute('aria-expanded') === 'true');
    // 联想框打字后建议框收起、列表是空的，离打字也过了一阵（加载中时建议框开着）：打的字没有建议，不用等满。
    const noSuggestions = list => info.freeText && !list.length && collapsed() && (!popup.isConnected || !h.visible(popup))
      && Date.now() - typedAt >= FREE_TEXT_SETTLE_MS;
    const chosenLabels = [], chosenValues = [];
    let singleAlternatives = [];
    const bossBefore = info.library === 'boss' && !info.cascade ? bossValueInput(info)?.value : null;
    // 联想框（#299、#404 51job）不标出选中状态：点了建议（只会是同名的一项，见 pick）、框里换成这一项、建议框也收起了就算选上。
    // 之后的核对只看框里的字：插件打字引起的建议晚到时建议框会再弹出来。失焦后留不留得住由宿主核对，页面没收下的失焦时会还原。
    const accepted = (picking = true) => {
      if (info.library === 'boss' && info.cascade && info.combo.getAttribute('aria-expanded') === 'true') return false;
      if (info.library === 'boss' && (info.root.classList.contains('ui-select-visible')
        || (state.searchInput && info.combo.contains(state.searchInput)
          && (!bossValueInput(info)?.value || bossValueInput(info).value === bossBefore)))) return false;
      const values = selectedTexts(info);
      if (dialog) {
        if ((picking && dialog.isConnected && h.visible(dialog)) || !values?.length || !chosenLabels.length) return false;
        return dialogRegionMatches(values, chosenLabels, region.path.slice(0, regionAt), regions);
      }
      if (values === null && info.freeText && info.library === 'aria') {
        return chosenLabels.length === 1 && (!picking || collapsed()) && h.helpers.normalizeText(info.el.value) === h.helpers.normalizeText(chosenLabels[0]);
      }
      // Element 可以自定分隔符，也可以只显示末级。只看末级分不清同名地区，还要看到点过的那一项打了勾。
      if (elementRegion && values?.length === 1 && chosenLabels.length > 1) {
        const flat = text => h.helpers.normalizeText(text.replace(PATH_SEPARATORS, ''));
        const shown = flat(values[0]);
        return shown === flat(chosenLabels.join('')) || (shown === flat(chosenLabels.at(-1)) && elementCascadeChecked(info));
      }
      // #429 通用路径的地区：组件上可能只显示最后一级，也可能显示整条路径（分隔符各家不同）。去掉分隔符后对得上点过的几级、
      // 或路径走到的这几级（带不带「市辖区」这类占位的一级），或最后一级的别的写法，都算。
      if (region && ['generic', 'boss'].includes(info.library) && (info.cascade || info.library === 'generic')) {
        if (!values?.length || !chosenLabels.length) return false;
        const flat = text => h.helpers.normalizeText(String(text ?? '').replace(PATH_SEPARATORS, ''));
        const shown = flat(values.join(''));
        const reached = region.path.slice(0, regionAt), named = reached.filter(part => !part.placeholder);
        // 选项写成「深圳市 / Shenzhen」这类双语时，组件上可能显示整段：点过的选项的整段文字也算。
        const forms = [chosenLabels[chosenLabels.length - 1], chosenLabels.join(''), chosenValues[chosenValues.length - 1], chosenValues.join(''),
          named.map(part => part.name).join(''), reached.map(part => part.name).join('')];
        if (!forms.some(form => flat(form) === shown) && !(named.length && regions.matches(values.join(''), named[named.length - 1]))) return false;
        return !(state.searchInput && info.root.contains(state.searchInput) && popup.isConnected && h.visible(popup));
      }
      if (!values || values.length !== chosenLabels.length) return false;
      const hidden = info.library === 'aria' && info.el.tagName === 'INPUT' && (!info.el.readOnly || info.requireCommitSignal)
        ? info.root.querySelectorAll('input[type="hidden"]') : [];
      const explicitLabel = trim(info.combo.getAttribute('aria-valuetext'));
      // 只在核对显示文字时接受双语标签，隐藏框仍须与选项值一致。
      const same = (value, index) => {
        const expected = hidden.length === 1 && !explicitLabel
          ? [chosenValues[index]] : [chosenLabels[index], ...singleAlternatives];
        if (info.library === 'generic') expected.push(chosenValues[index]);
        return expected.some(text => h.helpers.normalizeText(value) === h.helpers.normalizeText(text));
      };
      if (!values.every(same)) return false;
      // 在下拉自己的输入框里打过字：框里的字可能只是搜索词。弹层收起来了才算真选上。
      if (info.library === 'generic' && state.searchInput && info.root.contains(state.searchInput)
        && popup.isConnected && h.visible(popup)) return false;
      return true;
    };
    // #429 地区路径（region.path 的下标 k）上的这一级在这一列里是哪一项。占位的一级（直辖市的「市辖区」、重庆的「县」）：
    // 网站的选项里有对应写法（「北京城区」「重庆郊县」）就点它，没有就当网站没有这一级。网站多出来的一级（和上一级同名的
    // 「北京市 / 北京市」，最前面的「中国」）点过去接着找。几项都对得上不猜。next：选了这一项以后路径走到哪一级。
    let regionAt = 0, repeatMunicipality = false, elementRadio = null;
    const regionStep = (list, k, level) => {
      const usable = list.filter(option => !option.disabled && !h.helpers.isPlaceholderOption(option));
      const one = test => {
        const hits = usable.filter(option => [option.text, option.value].some(text => text != null && test(String(text))));
        return hits.length === 1 ? { option: hits[0] } : hits.length ? { reason: 'ambiguous_option' } : null;
      };
      const parts = region.path;
      if (repeatMunicipality) {
        const hit = one(text => regions.matches(text, parts[0]));
        return hit?.option ? { option: hit.option, next: 1 } : hit || { reason: 'no_option_match' };
      }
      let at = k;
      for (; at < parts.length && parts[at].placeholder; at++) {
        const hit = one(text => regions.placeholderLike(text, parts[at]) || regions.matches(text, parts[at]));
        if (hit) return hit.option ? { option: hit.option, next: at + 1 } : hit;
      }
      if (at >= parts.length) return { reason: 'no_option_match' };
      const hit = one(text => regions.matches(text, parts[at]) || sameText(text, parts[at].name));
      if (hit) return hit.option ? { option: hit.option, next: at + 1 } : hit;
      // 网站的写法和全名、简称都不一样（「新疆维吾尔族自治区」）：和原来一样，正好一项包含它或被它包含才算。
      // 哪一种写法对上了几项，就报几项都对得上，不再换一种写法去试。
      for (const name of [parts[at].name, ...parts[at].aliases]) {
        const loose = match(usable, name, h.helpers, Boolean(dialog));
        if (loose.option) return { option: loose.option, next: at + 1 };
        if (loose.reason === 'ambiguous_option') return loose;
      }
      const above = parts.slice(0, at).reverse().find(part => !part.placeholder);
      const pass = one(text => Boolean(above && regions.matches(text, above)) || (level === 0 && at === 0 && COUNTRY_NAMES.test(trim(text))));
      if (pass) return pass.option ? { option: pass.option, next: k, pass: true } : pass;
      return { reason: 'no_option_match' };
    };
    // 圆圈或条目已经是选中的（点名字时就选上了）不再点，免得又点掉。
    const checkedNode = el => Boolean(el) && (el.getAttribute('aria-checked') === 'true' || el.getAttribute('aria-selected') === 'true'
      || el.checked === true
      || String(el.getAttribute('class') || '').split(/\s+/).some(token => /(?:checked|selected)$/i.test(token) && !/un-?(?:checked|selected)$/i.test(token)));
    const markChecked = (mark, node) => checkedNode(mark) || checkedNode(node);
    const dialogBreadcrumb = () => {
      if (!dialog?.isConnected) return [];
      const nodes = Array.from(dialog.querySelectorAll('[class]'))
        .filter(node => BREADCRUMB_CLASS.test(node.getAttribute('class') || '') && h.visible(node));
      const outer = nodes.filter(node => !nodes.some(other => other !== node && other.contains(node)));
      const textOf = root => {
        const chunks = [];
        const walker = root.ownerDocument.createTreeWalker(root, 4);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const parent = node.parentElement;
          if (parent && !['SCRIPT', 'STYLE', 'TEMPLATE'].includes(parent.tagName) && trim(node.data) && h.visible(parent)) chunks.push(trim(node.data));
        }
        return chunks.join(' ');
      };
      const parts = outer.flatMap(node => textOf(node).split(PATH_SEPARATORS)).filter(Boolean);
      if (parts[0] === '全部') parts.shift();
      if (domesticGroup(parts[0])) parts.shift();
      return parts;
    };
    // 第一列：从路径最下面一级往上找，先对上的那一级就从它开始（平铺的列表里省、市都有时选「深圳市」，不选「广东省」；
    // 省份列表里只对得上省）。同一项对得上两级的不算。都没有再按最上面一级找（含网站多出来的「中国」、写法不一样的省名）。
    const regionStart = list => {
      const usable = list.filter(option => !option.disabled && !h.helpers.isPlaceholderOption(option));
      const named = region.path.map((part, at) => ({ part, at })).filter(item => !item.part.placeholder);
      const fits = (option, part) => [option.text, option.value].some(text => text != null && regions.matches(String(text), part));
      const crumb = dialog ? dialogBreadcrumb() : [];
      const active = dialog ? usable.filter(option => markChecked(option.mark, option.node)) : [];
      const optionLevel = option => {
        for (const text of [option.text, option.value]) {
          if (text == null) continue;
          const resolved = regions.resolve(String(text));
          const last = resolved?.path?.filter(part => !part.placeholder).at(-1);
          if (last) return last.level;
        }
        return null;
      };
      const canJump = (part, at) => {
        if (!dialog) return true;
        const namedBefore = named.filter(item => item.at < at);
        if (!namedBefore.length) return true;
        if (crumb.length) {
          return crumb.length >= namedBefore.length && crumb.length <= named.length
            && namedBefore.every((item, i) => regions.matches(crumb[i], item.part));
        }
        if (active.length) {
          if (namedBefore.some(item => usable.some(option => fits(option, item.part))
            && !active.some(option => fits(option, item.part)))) return false;
          if (active.some(option => {
            if (namedBefore.some(item => fits(option, item.part))) return false;
            const level = optionLevel(option);
            return level !== null && level < part.level;
          })) return false;
        }
        return true;
      };
      for (const { part, at } of named.slice().reverse()) {
        if (!canJump(part, at)) continue;
        const hits = usable.filter(option => fits(option, part) && !named.some(other => other.part !== part && fits(option, other.part)));
        if (hits.length) return hits.length === 1 ? { option: hits[0], next: at + 1 } : { reason: 'ambiguous_option' };
      }
      return regionStep(list, 0, 0);
    };
    // 通用路径的地区级联（北森分类选择器：点名字进下一级，点圆圈才选中，最后点「确定」；Moka 这类：点了冒出新的一列）。
    // 不是最后一级的点名字，等新冒出来的选项（下一级）；等不到就是网站只到这一级，把这一项当最后一级选。
    // 最后一级点圆圈（没有圆圈的点名字）。第一列里找不到（列表不全）时在弹层的搜索框里搜，见 searchRegion。
    const layerList = () => layerOptions() || [];
    const nameTarget = option => {
      let target = option.node;
      for (;;) {
        const texty = Array.from(target.children).filter(child => trim(child.textContent));
        if (texty.length !== 1 || Array.from(target.childNodes).some(child => child.nodeType === 3 && trim(child.data))) return target;
        target = texty[0];
      }
    };
    // 条目带着有下级的样子：展开箭头（北森 arrow-icon、antd 的 -expand、Element 的 postfix 这类类名）或 aria-expanded、aria-haspopup。
    const expandable = option => [option.node, ...option.node.querySelectorAll('[class], [aria-expanded], [aria-haspopup]')].some(el =>
      el.hasAttribute('aria-expanded') || (el.hasAttribute('aria-haspopup') && el.getAttribute('aria-haspopup') !== 'false')
      || EXPAND_CLASS.test(String(el.getAttribute('class') || '')) || EXPAND_CAMEL.test(String(el.getAttribute('class') || '')));
    // 搜最后一级；最后一级是区县、搜不到时再搜市（网站可能只到市，搜到的市当最后一级选）。
    // 搜出来几项同名（「南山区」深圳、鹤岗都有）时，看哪一行里写着上面几级的名字，正好一行才选。
    const searchRegion = async () => {
      if (!safeSearch(searchInput) || !searchInput.isConnected) return { reason: 'no_option_match' };
      const named = region.path.map((part, at) => ({ part, at })).filter(item => !item.part.placeholder);
      // 最后一级搜不到时再搜一次整段（选项可能就写着整段「深圳市南山区」，在第一屏以外），这一项不按地区拆。
      const whole = wholeValue, leaf = named[named.length - 1];
      // 退去搜市：上一级是市，或是直辖市本身（北京市 / 市辖区 / 海淀区：网站只到「北京市」）。省直辖县（济源）不退到省。
      const upper = named[named.length - 2];
      const municipality = region.path[1]?.placeholder && ['市辖区', '县'].includes(region.path[1].name);
      const cityTerm = leaf.part.level === 2 && upper && (upper.part.level === 1 || municipality) ? [upper] : [];
      const terms = [leaf, ...(named.some(item => item.part.name === whole) ? [] : [{ whole }]), ...cityTerm];
      for (const [index, term] of terms.entries()) {
        const { part, at } = term;
        const stopped = h.stop(ctx, true); if (stopped) return { reason: stopped };
        const signature = layerList().map(option => option.full).join('\n');
        // 搜简称（「南山」）：网站写成「南山」「南山区」都搜得到，搜出来的再按全名、简称比。
        state.searchInput = searchInput; state.searchBefore = searchInput.value;
        state.query = term.whole ?? (regions.shortName(part.name).length >= 2 ? regions.shortName(part.name) : part.name);
        h.write(searchInput, state.query, ctx); h.input(searchInput);
        searchDone = true;
        let lastSignature = signature, stableSince = Date.now();
        const updated = await h.waitUntil(ctx, doc.documentElement, () => {
          const list = layerList(), next = list.map(option => option.full).join('\n');
          if (next !== lastSignature) { lastSignature = next; stableSince = Date.now(); }
          return list;
        }, list => !loading() && lastSignature !== signature && list.length > 0 && Date.now() - stableSince >= 80);
        if (updated.reason && updated.reason !== 'verification_timeout') return { reason: updated.reason };
        const list = updated.value || layerList();
        const same = list.filter(option => !option.disabled && !disabledMark(option.mark, markLimit(option, ctx.popup)) && [option.text, option.value].some(text => text != null && sameText(String(text), whole)));
        if (same.length === 1) return { option: same[0], next: region.path.length, final: true };
        if (same.length > 1) return { reason: 'ambiguous_option' };
        if (term.whole) continue;
        // 搜索结果可能一行写着整条路径（「广东省/深圳市/南山区」）：认出来是路径上到这一级为止的同一个地方也算。
        const upTo = named.filter(item => item.at <= at).map(item => item.part.name).join('/');
        const samePlace = text => { const found = regions.resolve(text); return Boolean(found) && found.path.filter(one => !one.placeholder).map(one => one.name).join('/') === upTo; };
        let hits = list.filter(option => !option.disabled && !disabledMark(option.mark, markLimit(option, ctx.popup)) && [option.text, option.value].some(text => text != null && (regions.matches(String(text), part) || samePlace(String(text)))));
        if (hits.length > 1) {
          const above = named.filter(item => item.at < at).map(item => item.part);
          const row = option => {
            let node = option.node;
            while (node.parentElement && node.parentElement !== ctx.popup && !hits.some(other => other !== option && node.parentElement.contains(other.node))) node = node.parentElement;
            return String(node.textContent || '').replace(/\s+/g, '');
          };
          hits = hits.filter(option => above.every(upper => upper.aliases.some(alias => row(option).includes(alias))));
          // 网站有这一级、只是分不清是哪一个：报几项都对得上，不退去选上一级。
          if (!hits.length) return { reason: 'ambiguous_option' };
        }
        if (hits.length === 1) return { option: hits[0], next: at + 1, final: index > 0 };
        if (hits.length > 1) return { reason: 'ambiguous_option' };
      }
      return { reason: 'no_option_match' };
    };
    const startDrill = first => {
      // 列表里正好有一项就是要填的整段（选项写着「广东省深圳市南山区」）：直接选它，不按地区拆。
      const whole = first.filter(option => !option.disabled && [option.text, option.value].some(text => text != null && sameText(String(text), wholeValue)));
      return whole.length === 1 ? { option: whole[0], next: region.path.length, final: true } : whole.length ? { reason: 'ambiguous_option' } : regionStart(first);
    };
    const unsupportedDialog = () => !region || multiplePopup() || dialog.matches('[role="alertdialog"]')
      || dialog.querySelector('[role="alertdialog"], input[type="checkbox"], [role="checkbox"], select[multiple]');
    const switchableRegionTabs = () => {
      const selector = antd(dialog, REGION_TABS);
      const province = region.path[0];
      const special = /^(?:香港|澳门|台湾)/.test(province.name);
      return Array.from(dialog.querySelectorAll(selector)).filter(tab => {
        if (!h.visible(tab) || tab.querySelector(selector) || tab.closest(antd(tab, '[aria-selected="true"], .ant-tabs-tab-active, [aria-disabled="true"], .ant-tabs-tab-disabled'))) return false;
        const label = trim(tab.textContent);
        return regions.matches(label, province) || (special ? label === '港澳台' : domesticGroup(label));
      });
    };
    const switchRegionTab = async first => {
      const tabs = switchableRegionTabs();
      if (tabs.length !== 1) return { reason: tabs.length ? 'ambiguous_option' : 'no_option_match' };
      const before = first.map(optionKey).join('\n');
      const reason = h.click(tabs[0], ctx);
      if (reason) return { reason };
      const next = await h.waitUntil(ctx, doc.documentElement, () => {
        if (loading()) return null;
        if (unsupportedDialog()) return { reason: 'unsupported_control' };
        const list = layerList();
        if (!list.length || list.map(optionKey).join('\n') === before) return null;
        const step = startDrill(list);
        return step.reason === 'no_option_match' ? null : step;
      }, Boolean);
      return next.reason === 'verification_timeout' ? { reason: 'no_option_match' } : next.value || next;
    };
    const drillGeneric = async first => {
      let step = startDrill(first);
      if (dialog && step.reason === 'no_option_match') step = await switchRegionTab(first);
      if (!step.option && step.reason !== 'ambiguous_option' && searchable && !searchDone) step = await searchRegion();
      if (!step.option) return { reason: step.reason || 'no_option_match' };
      const itemSig = item => `${item.full}\0${Boolean(activeMark(item, ctx.popup))}\0${disabledMark(item.mark, markLimit(item, ctx.popup))}`;
      // 重画整张列表（原有节点未全部保留、文字集合与点之前相同，最多多出右侧已选汇总）算原地重绘，不算新冒出下一级；
      // 原有节点全部还在、又追加了新节点时：如果新增条目全都是刚点选项的同名拷贝，只在下一级允许直辖市同名/市辖区下钻时算下一级，
      // 否则（已选汇总标签）不算下一级；新增了别的名字（真正的下一级列）照常算下一级；
      // 列表本来只有一项且图标状态变了（单项直辖市禁选/隐藏变可选）仍算下一级。
      const freshList = (beforeItems, before, beforeTexts, beforeSigs, clickedOption, allowSameNameChild) => {
        const all = layerList();
        const allNodes = new Set(all.map(item => item.node));
        const keptAll = beforeItems.length > 0 && beforeItems.every(item => allNodes.has(item.node));
        const added = all.filter(item => !before.has(item.node));
        if (keptAll && added.length) {
          const changed = all.filter(item => !before.has(item.node) || before.get(item.node).full !== item.full);
          const copiesOnly = Boolean(clickedOption) && changed.every(item => optionKey(item) === optionKey(clickedOption));
          if (copiesOnly && !allowSameNameChild) return [];
          return changed;
        }
        const allTexts = new Set(all.map(optionKey));
        const sameTexts = all.length >= beforeItems.length
          && all.every(item => beforeTexts.has(optionKey(item)))
          && beforeItems.every(item => allTexts.has(optionKey(item)));
        if (sameTexts && (beforeItems.length > 1 || all.every(item => beforeSigs.has(itemSig(item))))) return [];
        return all.filter(item => before.get(item.node)?.sig !== itemSig(item));
      };
      const targetEnd = municipalityOnly ? 1 : region.path.length;
      for (let clicks = 0; !step.final && step.next < targetEnd; clicks++) {
        if (clicks >= 8) return { reason: 'cascade_unsupported' };
        // 点之前每个条目的文字：换成新节点的、或同一个节点换了文字的（按位置复用节点重画的列表）都算新冒出来的。
        const option = step.option, beforeItems = layerList();
        const before = new Map(beforeItems.map(item => [item.node, { full: item.full, sig: itemSig(item) }]));
        const beforeTexts = new Set(beforeItems.map(optionKey));
        const beforeSigs = new Set(beforeItems.map(itemSig));
        const clickedPart = !step.pass ? region.path[step.next - 1] : null;
        const nextPart = !step.pass ? region.path[step.next] : null;
        const allowSameName = Boolean(clickedPart && (
          Boolean(regions.resolve(`${clickedPart.name}/市辖区`))
          || (nextPart && (sameText(nextPart.name, clickedPart.name)
            || (nextPart.placeholder && ['市辖区', '县'].includes(nextPart.name))))
        ));
        state.activated = true; info.lastChoice = option.node;
        const reason = h.click(nameTarget(option), ctx, true);
        if (reason) return { reason };
        chosenLabels.push(option.text); chosenValues.push(String(option.value));
        regionAt = step.next;
        let lastKey = null, steadySince = 0;
        const fresh = () => {
          if (!ctx.popup?.isConnected || !h.visible(ctx.popup)) return null;
          const list = freshList(beforeItems, before, beforeTexts, beforeSigs, option, allowSameName), key = list.map(item => item.full).join('\n');
          if (key !== lastKey) { lastKey = key; steadySince = Date.now(); }
          return list;
        };
        const next = await h.waitUntil(ctx, doc.documentElement, fresh, list => list === null || (!loading() && list.length > 0 && Date.now() - steadySince >= DRILL_STEADY_MS),
          Math.max(h.timeoutMs ?? 2000, DRILL_STEADY_MS * 3));
        if (next.reason && next.reason !== 'verification_timeout') return { reason: next.reason };
        if (next.reason || next.value === null) {
          // 没有下一级：网站只到这一级（还在加载的不算）。有圆圈的还要点圆圈；没有圆圈的点名字就选上了。
          // 弹层一直开着、只是等不到新选项时，可能是下一级加载得慢：这一项带着有下级的样子（展开箭头这类）就照等待下一级选项超时报，
          // 不把它当成要填的选上；不带的（只列省的平铺列表）当网站只到这一级。点了名字弹层就收起的，是网站自己收下了，照下面核对。
          if (loading() || (next.reason && (dialog || expandable(option)))) return { reason: 'cascade_timeout' };
          const current = option.node.isConnected ? option : layerList().find(item => optionKey(item) === optionKey(option));
          const leaf = current || option;
          if (step.pass || disabledMark(leaf.mark, markLimit(leaf, ctx.popup))) return { reason: 'no_option_match' };
          const mark = activeMark(leaf, ctx.popup);
          if (mark && mark.isConnected && !markChecked(mark, leaf.node)) {
            shownBefore = new Set(layerList().map(optionKey));
            const clicked = h.click(mark, ctx, true);
            if (clicked) return { reason: clicked };
          }
          return {};
        }
        if (dialog && unsupportedDialog()) return { reason: 'unsupported_control' };
        step = regionStep(next.value, regionAt, 1);
        if (!step.option) return { reason: step.reason };
      }
      const option = step.option;
      const mark = activeMark(option, ctx.popup);
      const markOff = disabledMark(option.mark, markLimit(option, ctx.popup));
      // 直辖市一级禁选（显式禁用单选圈）或一级没有可见单选圈（北森 selectLevel / 隐藏装饰图标）：
      // 点名字看能否下钻到二级的同名直辖市或「市辖区」；点完立刻收起、已选中或只是原地重绘说明是平铺列表，照常提交；下钻后只剩区县的不猜。
      if (municipalityOnly && !searchDone && (markOff || !mark)) {
        const beforeItems = layerList();
        const before = new Map(beforeItems.map(item => [item.node, { full: item.full, sig: itemSig(item) }]));
        const beforeTexts = new Set(beforeItems.map(optionKey));
        const beforeSigs = new Set(beforeItems.map(itemSig));
        state.activated = true; info.lastChoice = option.node;
        const reason = h.click(nameTarget(option), ctx, true);
        if (reason) return { reason };
        chosenLabels.push(option.text); chosenValues.push(String(option.value));
        regionAt = step.next;
        let lastKey = null, steadySince = 0;
        const fresh = () => {
          if (!ctx.popup?.isConnected || !h.visible(ctx.popup) || accepted()) return null;
          const list = freshList(beforeItems, before, beforeTexts, beforeSigs, option, true), key = list.map(item => item.full).join('\n');
          if (key !== lastKey) { lastKey = key; steadySince = Date.now(); }
          return list;
        };
        const next = await h.waitUntil(ctx, doc.documentElement, fresh, list => list === null || (!loading() && list.length > 0 && Date.now() - steadySince >= DRILL_STEADY_MS),
          Math.max(h.timeoutMs ?? 2000, DRILL_STEADY_MS * 3));
        if (next.reason && next.reason !== 'verification_timeout') return { reason: next.reason };
        if (next.value === null) return {};
        if (next.reason) {
          return markOff ? { reason: loading() ? 'cascade_timeout' : 'no_option_match' } : {};
        }
        const placeholder = { name: '市辖区', placeholder: true };
        const hits = next.value.filter(item => !item.disabled && !disabledMark(item.mark, markLimit(item, ctx.popup))
          && [item.text, item.value].some(text => text != null && (regions.matches(String(text), municipalityOnly) || regions.placeholderLike(String(text), placeholder))));
        if (hits.length !== 1) return { reason: hits.length > 1 ? 'ambiguous_option' : 'no_option_match' };
        const leaf = hits[0];
        if (!markChecked(activeMark(leaf, ctx.popup), leaf.node)) {
          shownBefore = new Set(layerList().map(optionKey));
          state.activated = true; info.lastChoice = leaf.node;
          const clicked = h.click(activationTarget(leaf, ctx.popup), ctx, true);
          if (clicked) return { reason: clicked };
        }
        chosenLabels.push(leaf.text); chosenValues.push(String(leaf.value));
        regionAt = region.path.length;
        return {};
      }
      if (markOff) return { reason: 'no_option_match' };
      shownBefore = new Set(layerList().map(optionKey));
      state.activated = true; info.lastChoice = option.node;
      const reason = h.click(activationTarget(option, ctx.popup), ctx, true);
      if (reason) return { reason };
      chosenLabels.push(option.text); chosenValues.push(String(option.value));
      regionAt = step.next;
      return {};
    };
    for (let level = 0; region ? regionAt < region.path.length && level < 8 : level < desired.length; level++) {
      if (dialog) {
        const ready = await h.waitUntil(ctx, doc.documentElement, () => {
          if (loading()) return null;
          if (unsupportedDialog()) return { reason: 'unsupported_control' };
          const list = layerList();
          return list.length || switchableRegionTabs().length ? { list } : null;
        }, Boolean);
        if (ready.reason) return { reason: ready.reason === 'verification_timeout' ? 'options_timeout' : ready.reason };
        if (ready.value.reason) return ready.value;
        ctx.observed.hasOptions = ready.value.list.length > 0;
        const drilled = await drillGeneric(ready.value.list);
        if (drilled.reason) return drilled;
        break;
      }
      // 通用路线：第一次点开时选项常常还在从网站后台加载（金发民族：左侧只有加载图标，右侧「已选」栏已经画出来），
      // 等加载图标消失、列表连续 300ms 不变再判断有没有要的选项；一直在变或一直为空，等满后再改用搜索框。
      const generic = info.library === 'generic';
      const eagerSearch = searchable && !searchDone && !generic;
      let lastSeen = null, steadySince = Date.now();
      const watchOptions = () => {
        const list = readOptions(level), seen = list.map(option => option.full ?? option.text).join('\n');
        if (seen !== lastSeen) { lastSeen = seen; steadySince = Date.now(); }
        return list;
      };
      // AntD 先输入了要找的值：先到的列表可能是输入前的请求晚到的结果。列表里有同名的一项才马上选，否则等满再用最后的列表。
      const typedAntd = typedFirst && !generic;
      const typedGeneric = typedFirst && generic;
      const { queries: planned, original, education } = searchPlan(desired[level]);
      const laterQueries = searchable ? planned.slice(1).filter(query => query !== state.query) : [];
      const canTryAlternate = laterQueries.length > 0;
      const partial = current => partialList(current, popup, ctx.popup);
      // 学历：列表是全的就交 educationChoice 选（选项只写层次也行）；列表不全只认同名，不猜，搜出来再选。
      const insistOriginal = items => education && (partial(items) || Boolean(original) && state.query === original);
      const country = items => countryOption(items, desired[level], ctx.entry.binding, h.helpers, partial(items));
      const wanted = items => insistOriginal(items) ? desired[level] : wantedIn(items, level);
      const sameName = list => {
        if (mainland !== undefined) return Boolean(country(list).option);
        const value = wanted(list);
        return list.some(option => !option.disabled && [option.text, option.value, option.translation].some(text => text != null && sameText(text, value)));
      };
      // 联想框打字后的建议里没有同名的一项：停住一阵再算没有（见 FREE_TEXT_STEADY_MS），不用等满。
      const typedSettled = since => info.freeText && Date.now() - since >= FREE_TEXT_STEADY_MS && Date.now() - typedAt >= FREE_TEXT_SETTLE_MS;
      // 列表不全时只认同名的一项（见 partialList），没有就先搜索，搜完照样看列表全不全。
      // 联想框只选同名的一项（见 sameOption）：网页先给出的建议里没有，就打字再找；打字后还没有，交宿主按文本框写。
      const pick = items => {
        if (info.freeText) return sameOption(items, desired[level], h.helpers);
        if (mainland !== undefined) return country(items);
        const value = wanted(items);
        if (value === null) return { reason: 'no_option_match' };
        if (!value) return { reason: 'ambiguous_option' };
        // 显式联想框和只有一条的 Moka 菜单，只选确认同名的那一项。
        if ((ariaTypeAhead && state.searchInput === ariaTypeAhead)
          || (generic && items.length === 1 && isMokaOption(info, items[0], h))) return sameOption(items, value, h.helpers);
        if (info.library === 'boss') return insistOriginal(items)
          ? sameOption(items, value, h.helpers) : bossOption(items, value, bossLabel, h.helpers);
        // 搜索后才出现的通用菜单也可能只展示部分条目，不能用包含关系猜测。
        return match(items, value, h.helpers, typedGeneric || insistOriginal(items) || partial(items), englishLevel);
      };
      const listReady = list => (!loading() && list.length > 0 && (!generic || Date.now() - steadySince >= 300)
        && (!typedAntd || sameName(list) || typedSettled(steadySince)) && (!typedGeneric || sameName(list)))
        || (eagerSearch && list.length === 0) || (typedAntd && noSuggestions(list));
      const waitedFrom = Date.now();
      let ready = await h.waitUntil(ctx, doc.documentElement, generic || typedAntd ? watchOptions : () => readOptions(level), listReady);
      // 通用路径等到点时还显示着加载图标（#301 北森字典大、网络慢）：接着等，见 GENERIC_LOADING_WAITS。
      // 还在加载就不去搜索，按等待选项超时报。
      // 列表已经出来了、只是旁边留着一个不走的加载标记（底部的懒加载）的，不延长，照下面用已经看到的列表。
      if (generic && ready.reason === 'verification_timeout' && loading() && !readOptions(level).length) {
        ready = await h.waitUntil(ctx, doc.documentElement, watchOptions, listReady, remainingLoadingWait(waitedFrom));
        if (ready.reason === 'verification_timeout' && loading() && !readOptions(level).length) {
          if (level === 0 && !searchDone) { ctx.observed.hasOptions = false; state.firstList = []; state.firstTotal = 0; }
          return { reason: info.cascade ? 'cascade_timeout' : 'options_timeout' };
        }
      }
      if (ready.reason === 'verification_timeout' && (generic && (searchable && !searchDone || lastSeen)
        || typedAntd && lastSeen || canTryAlternate && !loading())) ready = { value: readOptions(level) };
      if (ready.reason) return { reason: ready.reason === 'verification_timeout' ? info.cascade ? 'cascade_timeout' : 'options_not_rendered' : ready.reason };
      let list = ready.value;
      // 诊断（#301）只记列表里有没有选项，不记项数：省、市分成两个下拉时，市的第一层就是网页按简历里的省加载的
      // （江苏 13 个市、宁夏 5 个）；下面没有市的省（港澳台）列表是空的，这一位照报。
      // 也只看第一层：插件输入过要找的值（含点开前先输入的）、或级联点了上一列之后，列表由简历的值决定。
      if (level === 0 && !searchDone) {
        ctx.observed.hasOptions = list.length > 0;
        // #497 私有诊断的选项列表：同样只取第一层、插件输入过之前的，不标出要选哪一项。
        state.firstList = list.slice(0, 40).map(option => trim(option.text)); state.firstTotal = list.length;
      }
      if (generic && region) {
        const drilled = await drillGeneric(list);
        if (drilled.reason) return drilled;
        break;
      }
      const regionPick = items => level === 0 ? regionStart(items) : regionStep(items, regionAt, level);
      let found = region ? regionPick(list) : pick(list);
      const queries = searchable ? [!searchDone && planned[0], ...laterQueries].filter(Boolean) : [];
      for (const query of queries) {
        if (found.option || found.reason === 'ambiguous_option') break;
        const reason = h.stop(ctx, true); if (reason) return { reason };
        if (!safeSearch(searchInput)) return { reason: 'unsupported_control' };
        if (!searchInput.isConnected || (!info.root.contains(searchInput) && !popup.contains(searchInput) && !ctx.popup.contains(searchInput))) return { reason: 'element_disconnected' };
        const signature = list.map(option => `${option.value}:${option.text}`).join('\n');
        info.requireCommitSignal = info.library === 'aria';
        typeSearch(searchInput, query);
        searchDone = true;
        let lastSignature = signature, stableSince = Date.now();
        const readUpdated = () => {
          const current = readOptions(level);
          const next = current.map(option => `${option.value}:${option.text}`).join('\n');
          if (next !== lastSignature) { stableSince = Date.now(); lastSignature = next; }
          return current;
        };
        const updatedReady = current => !loading() && lastSignature !== signature && current.length > 0
          && (info.freeText ? sameName(current) || typedSettled(stableSince) : Date.now() - stableSince >= 80) || noSuggestions(current);
        let updated = await h.waitUntil(ctx, doc.documentElement, readUpdated, updatedReady);
        // 搜索后仍在加载且还没出现新结果时，沿用初次打开弹层的等待上限。
        if (generic && updated.reason === 'verification_timeout' && (!lastSignature || lastSignature === signature) && loading()) {
          updated = await h.waitUntil(ctx, doc.documentElement, readUpdated, updatedReady, remainingLoadingWait(typedAt));
        }
        // 列表空了或显示「暂无数据」就是没有这一项。有另一种写法时，空列表也可以再搜一次。
        if (updated.reason === 'verification_timeout' && !loading() && !readOptions(level).length
          && (signature || emptyShown() || canTryAlternate && query !== queries[queries.length - 1])) {
          list = [];
          found = { reason: 'no_option_match' };
          continue;
        }
        if (updated.reason === 'verification_timeout' && (education || mainland !== undefined) && !loading()) {
          list = readOptions(level);
          found = pick(list);
          continue;
        }
        if (updated.reason) return { reason: updated.reason === 'verification_timeout' ? 'options_timeout' : updated.reason };
        list = updated.value; found = pick(list);
      }
      // #429 #785 不能搜索的虚拟列表：第一屏里没有同名的一项时滚着看完整张列表（见 scanList）。
      let scanned = false;
      if (!searchable && !region && !info.cascade && !info.freeText && ['antd', 'element', 'fusion'].includes(info.library)
        && found.reason === 'no_option_match' && partial(list)) {
        found = await scanList(ctx, h, () => readOptions(level), popup, ctx.popup, desired[level], englishLevel);
        scanned = Boolean(found.option);
      }
      if (found.reason) return found;
      // Re-read immediately before activation: async renders can replace an option.
      // 滚着找到的一项按文字和位置再认一次（scanList 的 again，认不出时它滚回原处）：它可能是按「包含」对上的，当前这一屏又不全，按 pick 比只认同名。
      const latest = scanned ? await found.again()
        : region ? regionPick(readOptions(level)) : pick(readOptions(level));
      if (multiplePopup()) return { reason: 'unsupported_control' };
      if (latest.reason) return latest;
      if (!info.pathNodes) info.pathNodes = [];
      info.pathNodes[level] = latest.option.node;
      const previousChildren = info.cascade ? readOptions(level + 1) : [];
      const parentActive = latest.option.node.getAttribute('aria-expanded') === 'true'
        || latest.option.node.matches(antd(latest.option.node, '.ant-cascader-menu-item-active, .el-cascader-node.is-active, .arco-cascader-list-item-active'));
      // Some cascaders commit parent selections (changeOnSelect/checkStrictly).
      // Every path activation can change component state, even before the leaf.
      const activation = info.library === 'arco' && info.cascade
        ? latest.option.node.querySelector('.arco-cascader-list-item-label') || latest.option.node
        : info.library === 'generic' ? activationTarget(latest.option, ctx.popup) : (latest.option.target || latest.option.node);
      if (info.library === 'generic' && disabledMark(latest.option.mark, markLimit(latest.option, ctx.popup))) return { reason: 'no_option_match' };
      if (!info.cascade && !info.freeText) shownBefore = new Set([...seenOptions, ...(layerOptions() || []).map(optionKey)]);
      state.activated = true;
      info.lastChoice = latest.option.node;
      if (info.library === 'element' && info.cascade) {
        info.lastChoiceLevel = level;
        info.lastChoiceLabel = latest.option.text;
      }
      if (elementRegion) {
        // checkStrictly 点行只展开。走到要填的一级，或网站已没有下级时，才点这一行的单选框。
        const node = info.lastChoice;
        const branch = node.getAttribute('aria-haspopup') === 'true' || Boolean(node.querySelector(':scope > .el-cascader-node__postfix'));
        if (node.classList.contains('is-selectable') && (latest.next === region.path.length || !branch)) {
          elementRadio = node.querySelector(':scope > .el-radio input.el-radio__original[type="radio"]');
          if (elementRadio) info.requireCascadeSignal = true;
        }
        // 简历只写了直辖市，网站还要选一遍「北京市 / 北京市」：下一列只找同名项，不猜区县。
        repeatMunicipality = level === 0 && branch && !elementRadio && latest.next === 1 && region.path.length === 1
          && ['北京市', '天津市', '上海市', '重庆市'].includes(region.path[0].name);
      }
      const reason = h.click(elementRadio || activation, ctx, true);
      if (reason) return { reason };
      chosenLabels.push(latest.option.text);
      chosenValues.push(String(latest.option.value));
      if (!info.cascade) singleAlternatives = bilingualAlternatives(latest.option);
      if (elementRadio) break;
      if (region) regionAt = repeatMunicipality ? 0 : latest.next;
      if (info.cascade && (region ? regionAt < region.path.length : level < desired.length - 1)) {
        // expandTrigger 为 hover 时，菜单多一块悬停区，父项只在鼠标移入时展开。
        if (elementRegion && activation.isConnected && activation.parentElement.querySelector(':scope > .el-cascader-menu__hover-zone')) {
          const stopped = h.stop(ctx, true); if (stopped) return { reason: stopped };
          activation.dispatchEvent(new doc.defaultView.MouseEvent('mouseenter'));
        }
        // 地区：网站只到这一级（只有省、市两级，要填的写到了区县）时，点的这一项就是最后一级：弹层收起、组件上显示的正是点过的几级，就算选上。
        const leafCommitted = () => Boolean(region) && (!popup.isConnected || !h.visible(popup)) && accepted();
        const next = await h.waitUntil(ctx, doc.documentElement, () => leafCommitted() ? null : readOptions(level + 1), children => children === null || (!loading() && children.length > 0 && (parentActive
          || children.length !== previousChildren.length || children.some((child, index) => child.node !== previousChildren[index]?.node || child.value !== previousChildren[index]?.value || child.text !== previousChildren[index]?.text))));
        if (next.reason) return { reason: next.reason === 'verification_timeout' ? 'cascade_timeout' : next.reason };
        if (next.value === null) break;
      }
    }
    const settled = () => accepted() ? 'accepted' : nextLevel() ? 'next' : '';
    // 「勾选 + 确定」式选择框：点了选项、组件上还没显示出来，就点弹层里唯一的「确定」。
    if (dialog || info.library === 'generic') {
      const quick = await h.waitUntil(ctx, doc.documentElement, settled, Boolean, 400);
      if (quick.reason && quick.reason !== 'verification_timeout') return { reason: quick.reason };
      if (quick.value === 'next') return { reason: 'cascade_unsupported' };
      const layer = ctx.popup?.isConnected ? ctx.popup : popup;
      // 已经冒出下一级选项时不点「确定」：只选了第一级就确定，页面会收下半截的值。
      if (dialog?.isConnected && h.visible(dialog) && unsupportedDialog()) return { reason: 'unsupported_control' };
      const confirm = quick.reason && !freshLevel() && layer?.isConnected && h.visible(layer) && !(dialog && loading()) ? confirmButton(layer, h) : null;
      if (confirm) { const reason = h.click(confirm, ctx, true); if (reason) return { reason }; }
    }
    const committed = await h.waitUntil(ctx, doc.documentElement, settled, Boolean);
    if (committed.reason) return { reason: committed.reason === 'verification_timeout' ? 'selection_not_committed' : committed.reason };
    if (committed.value === 'next') return { reason: 'cascade_unsupported' };
    // 联想框里插件打过字：之后才到的建议会再弹出来，由宿主发 Tab 收起（closeSuggestions）。
    // Element 严格模式选完仍展开时，和联想框一样按 Tab 收起。
    return { accepted: () => accepted(false), closeSuggestions: Boolean(info.freeText && searchDone || elementRadio && !collapsed()) };
  }
  // #429 antd（4/5/6、3 和 ant-design-vue 1.x）、Element（UI 2、Plus）的多选下拉。要选的几项按 splitMultipleValues 拆开
  // （整段正好是一个标签或选项时不拆），标签和要选的项对不对得上和选项一样按 findSelectOptionIndex 认。
  // 点开下拉一项一项找：列表不全或没有时在组件自己的搜索框里搜，没选上的点一下，等它成了标签再找下一项。
  // 有一项找不到就停下报那一项的原因，已经点了的不撤回（和单选一样），原来的标签不动。都选上了再点删除去掉这次不要的标签
  // （要删的标签没有删除按钮时一开始就什么都不做，报控件暂不支持）。最后收起下拉：antd 让输入框失焦；
  // Element 失焦不收，不在对话框里时在框上按 Esc，在对话框里只在框旁边按下、松开（#409）。标签正好是这几项才算选上。
  // openedPopup：点开以后才看出是多选的（Element Plus 没选东西时），弹层已经开着。
  async function pickMultiple(ctx, raw, h, info, state, openedPopup = null) {
    const doc = info.el.ownerDocument, helpers = h.helpers;
    const norm = text => helpers.normalizeText(text);
    // 要选的几项：拆的是要填的值 raw。传进来的文字（已选标签、列表里的选项）只用来判断整段是不是正好是其中一项，是的话不拆。
    const wantedFrom = knownTexts => helpers.splitMultipleValues ? helpers.splitMultipleValues(raw, knownTexts) : [trim(raw)].filter(Boolean);
    const searchLabel = ctx.entry?.binding?.label;
    const englishLevel = helpers.isEnglishLevelLabel?.(ctx.entry?.binding?.label);
    const safeSearch = input => input?.tagName === 'INPUT' && !input.readOnly && !input.disabled && ['text', 'search'].includes(input.type);
    state.safeSearch = safeSearch;
    let popup = openedPopup;
    // 插件在搜索框里打的字：选上一项以后、或没选成要交还时清掉。点过别的项以后 run 收尾不再管搜索框（不撤销已经做出的选择）。
    const clearSearch = () => {
      const searched = state.searchInput;
      if (searched?.isConnected && searched.value && searched.value === state.query && safeSearch(searched) && !h.stop(ctx)) { h.write(searched, '', ctx); h.input(searched); }
      state.searchInput = null;
    };
    // 收起下拉：antd 普通下拉让输入框失焦；antd TreeSelect（rc-tree-select 忽略单独失焦）、Element 和 Universe Design
    // 不在对话框里时在框上按 Esc，在对话框里只在框旁边按下、松开（#409）。
    // 选完、没选成都在这里收（run 收尾时看到已经收了就不再动）。
    const gone = () => fusionLayerClosed(popup, h);
    const close = async () => {
      if (!popup || gone() || h.stop(ctx)) return;
      const dialog = dialogOf(info.root);
      const treePopup = isAntdTreePopup(popup, info);
      let left = { reason: 'verification_timeout' };
      if (info.library === 'antd' && !treePopup) {
        const active = doc.activeElement;
        if (info.root.contains(active)) h.blur(active);
        left = await h.waitUntil(ctx, doc.documentElement, gone, Boolean, ESC_LEAVE_MS);
      }
      if (left.reason === 'verification_timeout' && !gone() && !h.stop(ctx)) {
        if (dialog) {
          const active = doc.activeElement;
          if (info.root.contains(active)) h.blur(active);
          const spot = pressSpot(info.root, dialog);
          if (spot) press(spot);
        } else {
          const active = doc.activeElement;
          const escTarget = treePopup ? ((active && info.root.contains(active) ? active : searchInput()) || info.el) : info.el;
          escTarget.dispatchEvent(new doc.defaultView.KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true }));
          if (info.root.contains(active)) h.blur(active);
        }
        left = await h.waitUntil(ctx, doc.documentElement, gone, Boolean, ESC_LEAVE_MS);
        if (left.reason === 'verification_timeout' && !dialog && !gone() && !h.stop(ctx)) press(doc.body);
      }
    };
    const fail = async outcome => { clearSearch(); await close(); return outcome; };
    const tagOf = (tags, value) => {
      const index = helpers.findSelectOptionIndex(tags.map(tag => ({ value: tag.text, text: tag.text })), value, englishLevel);
      return index >= 0 ? tags[index] : null;
    };
    const tags = multiTags(info);
    if (!tags) return fail({ reason: 'unsupported_control' });
    // 已选标签里哪些留着（kept）、哪些项还要点（pending）。这次不要的标签最后才删：要选的有一项找不到时，原来选的都还在。
    // 最后要删的标签都得有删除按钮，没有就什么都不做。
    let wanted, kept, pending;
    const plan = values => {
      wanted = values;
      kept = new Set(wanted.map(value => tagOf(tags, value)).filter(Boolean));
      pending = wanted.filter(value => !tagOf(Array.from(kept), value));
      return !tags.some(tag => !kept.has(tag) && !tag.remove);
    };
    if (!plan(wantedFrom(tags.map(tag => tag.text)))) return fail({ reason: 'unsupported_control' });
    if (!wanted.length) return fail({ reason: 'no_option_match' });
    // 点开以后才交过来的（openedPopup）：用点开之前记下的。
    const before = info.before || ctx.popupsBeforeFocus || shownLayers(doc, h.visible);
    info.before = before;
    const findPopup = () => {
      if (isUdSelect(info)) return udPopup(info, h);
      const owned = ownedPopup(info, h.visible);
      if (owned.ambiguous) return { reason: 'ambiguous_popup' };
      if (owned.popup) return { popup: owned.popup };
      const added = popups(doc, h.visible).filter(node => !before.has(node) && !staleLayer(node, info));
      return added.length > 1 ? { reason: 'ambiguous_popup' } : added.length === 1 ? { popup: added[0] } : null;
    };
    const isFusionTag = info.library === 'fusion' && info.root.matches('.next-select-tag');
    const searchInput = () => [...info.root.querySelectorAll('input'), ...(popup?.querySelectorAll('input') || [])]
      .find(node => safeSearch(node) && h.visible(node));
    const openPopup = async (initialQuery = '') => {
      const clickedAt = Date.now();
      const alreadyOpen = info.library === 'element' && hasOpenPopup(ctx, info, h);
      if (!alreadyOpen) {
        const reason = clickTrigger(ctx, info, h); if (reason) return { reason };
      }
      let opened = await h.waitUntil(ctx, doc.documentElement, findPopup, Boolean);
      if (isFusionTag && opened.reason === 'verification_timeout' && initialQuery) {
        const input = [...info.root.querySelectorAll('input')].find(node => safeSearch(node) && h.visible(node));
        if (input) {
          const stopped = h.stop(ctx, true); if (stopped) return { reason: stopped };
          state.searchInput = input; state.searchBefore = input.value; state.query = initialQuery;
          state.searchable = true;
          h.write(input, initialQuery, ctx); h.input(input);
          opened = await h.waitUntil(ctx, doc.documentElement, findPopup, Boolean);
        }
      }
      if (opened.reason) return { reason: opened.reason === 'verification_timeout' ? 'options_not_rendered' : opened.reason };
      if (opened.value.reason) return opened.value;
      popup = opened.value.popup;
      if (!Number.isInteger(state.openMs)) state.openMs = alreadyOpen ? 0 : Date.now() - clickedAt;
      ctx.popup = popup; info.popup = popup;
      const role = popup.getAttribute('role');
      ctx.observed = { ...(ctx.observed || {}), library: info.library, popupRole: ['listbox', 'tree', 'menu'].includes(role) ? role : 'component' };
      if (searchInput()) state.searchable = true;
      return {};
    };
    if (pending.length && !popup) {
      const opened = await openPopup(pending[0]);
      if (opened.reason) return fail(opened);
    }
    if (popup) {
      ctx.popup = popup; info.popup = popup;
      const role = popup.getAttribute('role');
      ctx.observed = { ...(ctx.observed || {}), library: info.library, popupRole: ['listbox', 'tree', 'menu'].includes(role) ? role : 'component' };
      if (searchInput()) state.searchable = true;
    }
    // 弹层重画、换了一块时按归属重新找。
    const listOf = () => {
      if (fusionLayerClosed(popup, h)) {
        const again = findPopup();
        if (again?.popup) {
          popup = again.popup; ctx.popup = popup; info.popup = popup;
          if (searchInput()) state.searchable = true;
        }
      }
      return !fusionLayerClosed(popup, h) ? options(popup, info, 0, h) : [];
    };
    let firstRecorded = false;
    const recordFirstList = list => {
      if (firstRecorded || !ctx.observed) return;
      firstRecorded = true;
      ctx.observed.hasOptions = list.length > 0;
      state.firstList = list.slice(0, 40).map(option => trim(option.text));
      state.firstTotal = list.length;
    };
    const emptyShown = () => Boolean(popup?.isConnected && (
      (info.library === 'antd' && popup.matches(antd(popup, '.ant-select-dropdown--empty')))
      || Array.from(popup.querySelectorAll('*')).some(node => {
        const text = trim(node.textContent);
        return GENERIC_EMPTY.test(text) && !GENERIC_LOADING.test(text)
          && !Array.from(node.children).some(child => trim(child.textContent)) && h.visible(node);
      })
    ));
    const signature = list => list.map(option => `${option.value}:${option.text}`).join('\n');
    // 在组件自己的搜索框里打字，等列表换成这次的结果、停住 80ms。没有能打字的搜索框时返回 { none: true }。
    const search = async (text, list) => {
      const input = searchInput();
      if (!input) return { none: true };
      const reason = h.stop(ctx, true); if (reason) return { reason };
      const before = signature(list);
      let last = before, since = Date.now();
      if (state.searchInput !== input) state.searchBefore = input.value;
      state.searchInput = input; state.query = text;
      state.searchable = true;
      if (info.library === 'generic') h.type(input, text, ctx);
      else { h.write(input, text, ctx); h.input(input); }
      const updated = await h.waitUntil(ctx, doc.documentElement, () => {
        const current = listOf(), next = signature(current);
        if (next !== last) { last = next; since = Date.now(); }
        return current;
      }, current => last !== before && Date.now() - since >= 80);
      if (updated.reason && updated.reason !== 'verification_timeout') return { reason: updated.reason };
      return { list: listOf() };
    };
    // 整段正好是列表里的一项（选项文字里本来就带顿号）：当这一项，不拆。列表不全时整段可能在屏外，先在搜索框里搜一次整段。
    const emptyTagWait = isFusionTag && Boolean(searchInput()) ? Math.min(300, h.timeoutMs ?? 300) : undefined;
    let initialList = null;
    if (popup && wanted.length > 1) {
      const first = await h.waitUntil(ctx, doc.documentElement, listOf, list => list.length > 0, emptyTagWait);
      if (first.reason && first.reason !== 'verification_timeout') return fail({ reason: first.reason });
      if (first.value) {
        initialList = first.value;
        recordFirstList(first.value);
        if (!plan(wantedFrom(first.value.map(option => option.text)))) return fail({ reason: 'unsupported_control' });
        if (wanted.length > 1 && partialList(first.value, popup, ctx.popup)) {
          const whole = await search(trim(raw), first.value);
          if (whole.reason) return fail(whole);
          if (whole.list && !plan(wantedFrom(whole.list.map(option => option.text)))) return fail({ reason: 'unsupported_control' });
          clearSearch();
          initialList = null;
        }
      } else if (first.reason === 'verification_timeout') {
        recordFirstList([]);
        if (searchInput()) initialList = [];
        else return fail({ reason: 'options_not_rendered' });
      }
    }
    const marked = option => {
      const node = option.node;
      if (node.getAttribute('aria-selected') === 'true' || node.getAttribute('aria-checked') === 'true') return true;
      if (String(node.getAttribute('class') || '').split(/\s+/).some(token => SELECTED_TOKEN.test(token))) return true;
      if (info.library === 'antd') {
        if (antdHas(node, 'ant-select-tree-treenode-checkbox-checked') || antdHas(node, 'ant-select-tree-treenode-selected')) return true;
        if (option.checkbox && (option.checkbox.getAttribute('aria-checked') === 'true' || antdHas(option.checkbox, 'ant-select-tree-checkbox-checked'))) return true;
        if (option.wrapper && (option.wrapper.getAttribute('aria-selected') === 'true' || antdHas(option.wrapper, 'ant-select-tree-node-selected'))) return true;
      } else if (!option.tree && Boolean(node.querySelector('input[type="checkbox"]:checked'))) return true;
      return false;
    };
    const regions = scope.ResumeProRegions;
    const chosen = Array.from(kept, tag => tag.text);
    for (const value of pending) {
      // 选完一项后弹层若被组件主动收起或卸载，重新打开弹层而不是在已断开的节点上空等。
      if (fusionLayerClosed(popup, h)) {
        initialList = null;
        const again = findPopup();
        if (again?.reason) return fail(again);
        if (again?.popup) {
          popup = again.popup; ctx.popup = popup; info.popup = popup;
          if (searchInput()) state.searchable = true;
        } else {
          const reopened = await openPopup(value);
          if (reopened.reason) return fail(reopened);
        }
      }
      const { queries: planned, original, education } = optionSearchPlan(helpers, value, searchLabel, englishLevel);
      const shortRegion = regions?.shortName ? regions.shortName(value) : '';
      const queries = [...planned];
      if (shortRegion && shortRegion.length >= 2 && shortRegion !== trim(value) && !queries.includes(shortRegion)) queries.push(shortRegion);
      const hasSearch = Boolean(searchInput());
      if (hasSearch) state.searchable = true;
      const tagSearch = isFusionTag && hasSearch;
      const reuseInitial = initialList;
      initialList = null;
      const ready = reuseInitial !== null
        ? (reuseInitial.length > 0 ? { value: reuseInitial } : { reason: 'verification_timeout' })
        : await h.waitUntil(ctx, doc.documentElement, listOf, list => list.length > 0, tagSearch ? emptyTagWait : undefined);
      if (ready.reason && !(hasSearch && ready.reason === 'verification_timeout')) {
        if (ready.reason === 'verification_timeout') recordFirstList([]);
        return fail({ reason: ready.reason === 'verification_timeout' ? 'options_not_rendered' : ready.reason });
      }
      const hadInitialOptions = !ready.reason && Boolean(ready.value?.length);
      recordFirstList(ready.value || []);
      // 学历：列表是全的交 controlChoiceValue 选，列表不全只认同名（与单选一致）。
      const pick = (items, exact) => {
        const partial = exact || partialList(items, popup, ctx.popup);
        const wanted = !partial && education && helpers.controlChoiceValue
          ? helpers.controlChoiceValue(ctx.entry?.binding, items, value) : value;
        return wanted ? match(items, wanted, helpers, partial, englishLevel)
          : { reason: 'ambiguous_option' };
      };
      let list = ready.value ?? listOf();
      let found = pick(list);
      for (const query of queries) {
        if (found.option || found.reason === 'ambiguous_option') break;
        const searched = await search(query, list);
        if (searched.reason) return fail(searched);
        if (searched.list) {
          list = searched.list;
          found = pick(list, query === original);
        } else {
          // 没有能打字的搜索框：滚着看完整张列表（见 scanList），点之前按文字和位置再认一次。
          if (['antd', 'element', 'fusion'].includes(info.library) && partialList(list, popup, ctx.popup)) {
            found = await scanList(ctx, h, listOf, popup, ctx.popup, value, englishLevel);
            if (found.option) found = await found.again();
          }
          break;
        }
      }
      if (found.reason) {
        if (!hadInitialOptions && !list.length && !emptyShown()) return fail({ reason: 'options_not_rendered' });
        return fail(found);
      }
      const option = found.option;
      if (!marked(option)) {
        const reason = h.click(option.target || option.node, ctx, true); if (reason) return fail({ reason });
        state.activated = true;
      }
      const labels = [option.text, ...bilingualAlternatives(option)].map(norm);
      // 选上以后标签折起来了（maxTagCount、collapse-tags）：读不全，没法核对，按控件暂不支持报。
      const shown = await h.waitUntil(ctx, doc.documentElement, () => {
        const list = multiTags(info);
        return list && list.find(tag => labels.includes(norm(tag.text)));
      }, tag => tag !== undefined);
      if (shown.reason) return fail({ reason: shown.reason === 'verification_timeout' ? 'selection_not_committed' : shown.reason });
      if (shown.value === null) return fail({ reason: 'unsupported_control' });
      // 保留实际提交的标签，避免清理多余项时误删双语标签。
      if (!chosen.some(label => norm(label) === norm(shown.value.text))) chosen.push(shown.value.text);
      // 搜过的：下一项从整张列表找。
      clearSearch();
    }
    // 要选的都选上了：再删这次不要的标签。
    for (;;) {
      const now = multiTags(info);
      if (!now) return fail({ reason: 'unsupported_control' });
      const extra = now.find(tag => !chosen.some(label => norm(label) === norm(tag.text)));
      if (!extra) break;
      if (!extra.remove) return fail({ reason: 'unsupported_control' });
      const reason = h.click(extra.remove, ctx, true); if (reason) return fail({ reason });
      state.activated = true;
      const removed = await h.waitUntil(ctx, doc.documentElement, () => multiTags(info), list => Boolean(list) && !list.some(tag => norm(tag.text) === norm(extra.text)));
      if (removed.reason) return fail({ reason: removed.reason === 'verification_timeout' ? 'selection_not_committed' : removed.reason });
    }
    const accepted = () => {
      const now = multiTags(info);
      return Boolean(now) && now.length === chosen.length && chosen.every(label => now.some(tag => norm(tag.text) === norm(label)));
    };
    await close();
    // 收起以后标签折起来读不全：和选的时候一样报控件暂不支持。
    const done = await h.waitUntil(ctx, doc.documentElement, accepted, Boolean);
    if (done.reason) return { reason: done.reason !== 'verification_timeout' ? done.reason : multiTags(info) === null ? 'unsupported_control' : 'selection_not_committed' };
    return { accepted };
  }
  // #377 YUI 联想框（见 yuiBox）：聚焦、点击都不打开，只在 keyup 后按框里的字查询（SF 停 0.2 秒再查），最多列 10 条；
  // 点 li 才算选中，选中后框里换成这一项、建议框收起（SF 还把 aria-expanded 改回 false）。
  // 只认和要填的字相同的一项，没有就报没有匹配的选项；没点成时由 run 收尾恢复原来的字、失焦收起建议框。
  // 框里已经是要填的字也照样打字再选一次：开了 forceSelection 的，这次没选过就失焦会清空框里的字。
  async function pickYui(ctx, wanted, h, info, state) {
    const el = info.el, doc = el.ownerDocument, View = doc.defaultView;
    const content = yuiBox(el).querySelector('.yui-ac-content') || yuiBox(el);
    const items = () => content.isConnected && h.visible(content)
      ? Array.from(content.querySelectorAll('li')).filter(li => h.visible(li) && trim(li.textContent)) : [];
    const collapsed = () => el.getAttribute('aria-expanded') !== 'true' && !items().length;
    // 浏览器窗口不在前台时 focus() 不派发 focus 事件，YUI 没记下聚焦就不显示查询结果：补一个。
    if (!doc.hasFocus?.()) el.dispatchEvent(new View.FocusEvent('focus'));
    // 打字查询，等列表换成这次的结果，出现同名的一项或停住 0.2 秒，再找同名的一项。
    // 打字前还开着的是上一次查询的列表（SF 停 0.2 秒再查，结果还要从网站取回）：没换掉之前不算。
    const lookup = async text => {
      const reason = h.stop(ctx, true); if (reason) return { reason };
      const same = li => h.helpers.normalizeText(li.textContent) === h.helpers.normalizeText(text);
      const texts = list => list.map(li => trim(li.textContent)).join('\n');
      const stale = texts(items());
      h.type(el, text, ctx);
      let lastSeen = '', steadySince = Date.now();
      const read = () => {
        const list = items(), seen = texts(list);
        if (seen !== lastSeen) { lastSeen = seen; steadySince = Date.now(); }
        return list;
      };
      const shown = await h.waitUntil(ctx, doc.documentElement, read,
        list => list.length > 0 && lastSeen !== stale && (list.some(same) || Date.now() - steadySince >= 200));
      if (shown.reason && !(shown.reason === 'verification_timeout' && lastSeen)) {
        return { reason: shown.reason === 'verification_timeout' ? 'options_not_rendered' : shown.reason };
      }
      const list = content.querySelector('ul');
      ctx.observed = { library: 'yui', popupRole: list?.getAttribute('role') === 'listbox' ? 'listbox' : 'component' };
      return sameOption(items().map(li => ({ node: li, text: trim(li.textContent), value: trim(li.textContent), disabled: false })), text, h.helpers);
    };
    const choose = async option => {
      const clicked = h.click(option.node, ctx, true); if (clicked) return { reason: clicked };
      const accepted = () => h.helpers.normalizeText(el.value) === h.helpers.normalizeText(option.text) && collapsed();
      const done = await h.waitUntil(ctx, doc.documentElement, accepted, Boolean);
      return done.reason ? { reason: done.reason === 'verification_timeout' ? 'selection_not_committed' : done.reason } : { accepted };
    };
    const reason = h.stop(ctx, true); if (reason) return { reason };
    const before = String(el.value ?? '');
    state.searchInput = el; state.searchBefore = before; state.query = wanted;
    ctx.popup = content;
    const found = await lookup(wanted);
    if (found.option) { state.activated = true; return await choose(found.option); }
    // 没选成：打过字，YUI 就当框里原来那项没选过，开了 forceSelection 的失焦时会清空（用户自己选好的也一样）。
    // 框里原来是别的字的，打回原来的字、再点它那一项；查不到同名的一项就照旧由 run 恢复原来的字。
    if (trim(before) && trim(before) !== trim(wanted) && !h.stop(ctx)) {
      const back = await lookup(before);
      if (back.option) await choose(back.option);
    }
    return { reason: found.reason };
  }
  // 校验提示、浮动提示（antd 的 form-item-explain、Element 的 form-item__error、role=alert / tooltip）不是建议框。
  // 只看这一块自己和它往上、还没装进输入框的几层：整张表单项标红（ant-form-item-has-error）时里面的建议框照样算。
  const HINT_ROLES = new Set(['alert', 'alertdialog', 'tooltip', 'status', 'log']);
  const HINT_TOKEN = /(?:^|[-_])(?:explain|error|errors|invalid|validate|validation|warning|tooltip|tip|tips|message|help|hint|feedback)(?:$|[-_])/i;
  function hintLayer(node, el) {
    if (node.querySelector('[role="alert"], [role="tooltip"]')) return true;
    for (let current = node; current && current.nodeType === 1 && !current.contains(el); current = current.parentElement) {
      if (HINT_ROLES.has(current.getAttribute('role')) || current.hasAttribute('aria-live')) return true;
      if (String(current.getAttribute('class') || '').split(/\s+/).some(token => HINT_TOKEN.test(token))) return true;
    }
    return false;
  }
  // #301 普通文本框写不进时再打一次字（control-adapters.js 的 text 调用）：大易 hotjob 的学校库、专业库是 antd 输入框加自研的建议框，
  // 框上没有任何下拉标记；打字只是搜索，失焦时没从建议里选就还原。保持焦点、像打字一样输入，等打字后新出现、
  // 贴着这个框的一块（认法同通用下拉，见 genericPopupFrom；校验提示不算），只点和要填的字相同的一项。
  // 点了返回 accepted；没有这样的一块（有的框要有按键才收下）、点不成或点了没换成这一项返回 typed。宿主都随后失焦、按文本框核对。
  // 有建议框但没有这一项报没有匹配的选项：恢复打字前的字，失焦收起建议框。不按 Esc：会冒泡到外层对话框（#395）。
  async function suggest(ctx, raw, h, { afterRollback = false } = {}) {
    const el = ctx.el, doc = el?.ownerDocument, View = doc?.defaultView;
    const wanted = trim(raw);
    if (el?.tagName !== 'INPUT' || el.readOnly || el.disabled || !['text', 'search'].includes(el.type) || !wanted || !View?.MutationObserver) return {};
    const info = { el, root: el, combo: el, library: 'generic', cascade: false, multiple: false, before: shownLayers(doc, h.visible) };
    const listSelector = 'ul, ol, [role="listbox"]';
    if (afterRollback) doc.querySelectorAll(listSelector).forEach(node => { if (h.visible(node)) info.before.add(node); });
    const touched = new Set();
    const watch = new View.MutationObserver(records => {
      for (const record of records) {
        if (record.type === 'attributes') touched.add(record.target);
        else record.addedNodes.forEach(node => { if (node.nodeType === 1) touched.add(node); });
      }
    });
    watch.observe(doc.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
    const before = String(el.value ?? '');
    const dialog = dialogOf(el);
    let layer = null, undo = false;
    try {
      h.focus(el);
      await new Promise(resolve => setTimeout(resolve, 0));
      const reason = h.stop(ctx, true); if (reason) return { reason };
      h.type(el, wanted, ctx);
      let lastSeen = null, steadySince = Date.now();
      const look = () => {
        const layers = new Map();
        const foreignDialog = node => {
          const owner = dialogOf(node);
          return node.matches(antd(node, DIALOGS)) || (owner && owner !== dialog);
        };
        for (const node of touched) {
          if (!node.isConnected || hintLayer(node, el) || foreignDialog(node)) continue;
          const box = genericPopupFrom(node, info, h, 1);
          if (!box || hintLayer(box, el) || staleLayer(box, info) || foreignDialog(box) || looksCalendar(node, box, h)) continue;
          // 写后回滚也可能是校验或网页提示。只在有列表/选项结构、浮层内有重复候选项，或明确弹层容器里出现唯一精确匹配项时点选。
          if (afterRollback && !box.matches(listSelector) && !box.querySelector('[role="option"]')) {
            const positioned = el => ['absolute', 'fixed'].includes(View.getComputedStyle(el).position);
            if (!positioned(node) && !positioned(box)) continue;
            const list = genericOptions(box, h).filter(option => !layerWord(option, box));
            const repeated = list.some((item, index) => index > 0 && item.node.parentElement === list[index - 1].node.parentElement
              && item.node.tagName === list[index - 1].node.tagName);
            const popupWord = el => /(?:popup|popper|popover|dropdown|suggest|autocomplete|menu|listbox|option|select)/i
              .test(String(el?.getAttribute?.('class') || ''));
            const singleExact = list.length === 1 && Boolean(sameOption(list, wanted, h.helpers).option)
              && (popupWord(box) || popupWord(node) || popupWord(list[0].node));
            if (!repeated && !singleExact) continue;
          }
          if (!layers.has(box) || node.contains(layers.get(box))) layers.set(box, node);
        }
        const found = Array.from(layers.keys());
        const outer = found.filter(node => !found.some(other => other !== node && other.contains(node)));
        if (outer.length !== 1) { lastSeen = null; return outer.length > 1 ? { reason: 'ambiguous_popup' } : null; }
        const list = genericOptions(outer[0], h).filter(option => !layerWord(option, outer[0]));
        const seen = list.map(option => option.full).join('\n');
        if (seen !== lastSeen) { lastSeen = seen; steadySince = Date.now(); }
        return { popup: outer[0], layer: layers.get(outer[0]), list };
      };
      const sameIn = list => Boolean(sameOption(list, wanted, h.helpers).option);
      const settled = await h.waitUntil(ctx, doc.documentElement, look,
        seen => Boolean(seen?.popup && seen.list.length && (sameIn(seen.list) || Date.now() - steadySince >= 300)), Math.min(SUGGEST_MS, h.timeoutMs ?? SUGGEST_MS));
      if (settled.reason && settled.reason !== 'verification_timeout') return { reason: settled.reason };
      const seen = settled.value || look();
      if (!seen) return { typed: true };
      ctx.options?.beforeDismiss?.();
      undo = true;
      if (seen.reason) return seen;
      layer = seen.layer || seen.popup;
      const found = sameOption(seen.list, wanted, h.helpers);
      if (!found.option) return { reason: found.reason };
      // 点过（或点到一半）就不恢复原来的字：网页可能按下时就选上了，随后移除建议项（React 17 在按下事件里同步更新）。
      // 点不成、点了框里没换成这一项，都交宿主失焦后按文本框核对，不留焦点和建议框。
      undo = false;
      if (h.click(activationTarget(found.option, layer), ctx, true)) { const reason = h.stop(ctx); return reason ? { reason } : { typed: true }; }
      // 点完框里换成这一项（组件可能下一拍才写）。
      const shown = await h.waitUntil(ctx, doc.documentElement, () => String(el.value ?? ''),
        value => h.helpers.normalizeText(value) === h.helpers.normalizeText(found.option.text), POPUP_LEAVE_MS);
      if (shown.reason && shown.reason !== 'verification_timeout') return { reason: shown.reason };
      return shown.reason ? { typed: true } : { accepted: true };
    } finally {
      watch.disconnect();
      if (undo && !h.stop(ctx)) {
        if (el.isConnected && String(el.value ?? '') === wanted && before !== wanted) { h.write(el, before); h.input(el); }
        h.blur(el);
        const gone = () => !layer?.isConnected || !h.visible(layer);
        if (layer && !gone()) await h.waitUntil(ctx, doc.documentElement, gone, Boolean, ESC_LEAVE_MS);
      }
    }
  }
  // #693 大易的专业和学校是普通受控输入框，只有在弹窗里选中并确定才会提交名称和编码。
  function dialogTrigger(el) {
    return el?.tagName === 'INPUT' && el.type === 'text' && !el.readOnly && !el.disabled
      && (el.getAttribute?.('aria-haspopup') === 'dialog' || /选择|选取|\b(?:choose|select|pick)\b/i.test(el.placeholder))
      && !el.closest(antd(el, ROOTS + ', .el-autocomplete, [role="combobox"], [aria-autocomplete]'));
  }
  function dialogButton(dialog, action, h) {
    const buttons = Array.from(dialog.querySelectorAll('button, [role="button"]')).filter(node => {
      const label = (trim(node.textContent) || node.getAttribute('aria-label') || '').replace(/\s/g, '');
      if (action === 'close') return (node.matches(antd(node, '.ant-modal-close, .el-dialog__headerbtn'))
        || /^(?:关闭|close|×)$/i.test(label)) && h.visible(node);
      return (action === 'ok' ? CONFIRM_TEXT : /^(?:取消|cancel)$/i).test(label) && h.visible(node);
    });
    return buttons.length === 1 ? buttons[0] : null;
  }
  async function dismissPickerDialog(dialog, ctx, h) {
    const gone = () => !dialog.isConnected || !h.visible(dialog);
    for (const action of ['cancel', 'close']) {
      if (gone() || h.stop(ctx)) break;
      const dismiss = dialogButton(dialog, action, h);
      if (dismiss && !h.click(dismiss, ctx)) await h.waitUntil(ctx, dialog.ownerDocument.documentElement, gone, Boolean, POPUP_LEAVE_MS);
    }
  }
  function dialogOptions(dialog, h) {
    const rows = dialog.querySelectorAll('[role="option"], .school-list > .school-item, ul > li, ol > li, .search-results > .item, .result-list > .item');
    return Array.from(rows).filter(node => h.visible(node) && !node.closest('a[href], button, [role="button"]'))
      .map(node => ({ node, text: node.textContent.trim() }))
      .filter(item => item.text && !GENERIC_EMPTY.test(item.text));
  }
  function dialogValueMatches(text, wanted) {
    const name = String(wanted ?? '').trim();
    const shown = text.trim();
    if (!name || !shown.startsWith(name)) return false;
    if (shown === name) return true;
    const suffix = shown.slice(name.length).trim();
    return Boolean(suffix.slice(1, -1).trim()) && /^(?:\([^()（）]+\)|（[^()（）]+）)$/.test(suffix);
  }
  function dialogMatch(rows, wanted) {
    const exact = rows.filter(row => row.text === wanted);
    const matches = exact.length ? exact : rows.filter(row => dialogValueMatches(row.text, wanted));
    return matches.length === 1 ? matches[0] : { reason: matches.length ? 'ambiguous_option' : 'no_option_match' };
  }
  // #693 大易和 #710 中建都只回收本次点击打开的弹窗。按下时就开窗、随后停止或原控件卸载也能收尾。
  async function openPickerDialog(ctx, h, trigger, opened) {
    const page = trigger.ownerDocument.documentElement;
    const cleanup = { el: page, nodes: [page], options: {} };
    const reason = h.click(trigger, ctx);
    const opening = await h.waitUntil(cleanup, page, opened, list => list.length || reason, POPUP_LEAVE_MS);
    const until = (read, limit, failure = 'options_not_rendered') => h.waitUntil(ctx, opening.value[0], read, Boolean, limit)
      .then(answer => answer.reason === 'verification_timeout' ? { reason: failure } : answer);
    return { cleanup, reason, opening, until };
  }
  function hcValue(root) {
    return root.querySelector(HC_INNER + ':not(.placeholder)')?.textContent.trim() || '';
  }
  function hcAlreadySelected(el, wanted) {
    return el?.tagName === 'HC-SUPER-SELECTOR' && dialogValueMatches(hcValue(el), wanted);
  }
  function hcDialogVisible(dialog, visible) {
    return dialog.isConnected && !dialog.classList.contains('ng-hide') && visible(dialog.querySelector('.hc-dialog-window') || dialog);
  }
  function hcDialogs(doc, visible) {
    return Array.from(doc.querySelectorAll('hc-dialog[name="hc-super-selector"]')).filter(dialog => hcDialogVisible(dialog, visible));
  }
  // #710 中建单选点选即提交。只操作这次点开的弹层，失败或停止时用它自己的遮罩关闭。
  async function pickHcSelector(ctx, wanted, h, info, state) {
    const { root, combo } = info, doc = root.ownerDocument;
    if (!combo) return { reason: 'unsupported_control' };
    const previous = hcValue(root);
    if (dialogValueMatches(previous, wanted)) return { accepted: () => hcValue(root) === previous };
    const opened = () => hcDialogs(doc, h.visible).filter(dialog => !ctx.popupsBeforeFocus.has(dialog));
    const { cleanup, reason, opening, until } = await openPickerDialog(ctx, h, combo, opened);
    if (opening.reason) return { reason: opening.reason === 'verification_timeout' ? 'options_not_rendered' : opening.reason };
    const gone = layer => !hcDialogVisible(layer, h.visible);
    try {
      if (reason) return { reason };
      if (opening.value.length !== 1) return { reason: 'ambiguous_popup' };
      const dialog = opening.value[0];
      ctx.popup = dialog;
      ctx.observed = { library: info.library, popupRole: 'component' };
      // #710 中建先画列表，等多选挂上操作栏或单选标出 no-footer，避免无搜索框时误点。
      const hasFooter = () => dialog.querySelector('.hc-dialog-window > footer');
      const ready = await until(() => {
        const panel = dialog.querySelector('.selector-panel:not(.ng-hide):not(#child-list)');
        if (!panel?.querySelector('.selector-list') || !h.visible(panel) || panel.querySelector('.wait')) return null;
        return (hasFooter() || dialog.querySelector('.hc-dialog-content.no-footer')) && panel;
      }, POPUP_LEAVE_MS);
      if (ready.reason) return ready;
      if (hasFooter()) return { reason: 'unsupported_control' };
      const panel = ready.value;
      const rows = () => Array.from(panel.querySelectorAll('.selector-list > .selector-item:not(.is_disabled)'))
        .filter(h.visible).map(node => ({ node, text: node.querySelector('span.ellipsis-text')?.textContent.trim() }))
        .filter(row => row.text);
      const inputs = Array.from(panel.querySelectorAll('.selector-search:not(.ng-hide) input[type="search"]')).filter(h.visible);
      if (inputs.length > 1) return { reason: 'ambiguous_popup' };
      const search = inputs[0];
      let options = rows();
      if (search) {
        if (!state.safeSearch(search)) return { reason: 'control_disabled' };
        state.searchable = true;
        h.focus(search);
        const stopped = h.stop(ctx, true);
        if (stopped) return { reason: stopped };
        h.type(search, wanted);
        // #710 中建搜索防抖 500ms，按下标复用节点。只删掉列表末尾的选项也算过滤完成。
        const typedAt = Date.now();
        const results = await until(() => {
          if (Date.now() - typedAt < 500 || search.value !== wanted || panel.querySelector('.wait')) return null;
          const current = rows();
          const changed = current.length !== options.length || current.some(({ node, text }, i) => node !== options[i].node || text !== options[i].text);
          return changed ? current : null;
        }, 2000);
        if (results.reason) return results;
        options = results.value;
      }
      if (hasFooter()) return { reason: 'unsupported_control' };
      const match = dialogMatch(options, wanted);
      if (match.reason) return match;
      if (hcValue(root) !== previous) return { reason: 'value_changed' };
      const pick = h.click(match.node, ctx, true, () => {
        const current = dialogMatch(rows(), wanted);
        return !gone(dialog) && hcValue(root) === previous && current.node === match.node && current.text === match.text;
      });
      if (pick) return { reason: pick };
      const accepted = () => gone(dialog) && hcValue(root) === match.text;
      const saved = await until(accepted, POPUP_LEAVE_MS, 'selection_not_committed');
      return saved.reason ? saved : { accepted };
    } finally {
      for (const layer of opening.value) {
        if (gone(layer)) continue;
        const mask = layer.querySelector('.hc-dialog-mask.mask_close');
        if (mask && !h.click(mask, cleanup)) await h.waitUntil(cleanup, doc.documentElement, () => gone(layer), Boolean, POPUP_LEAVE_MS);
      }
    }
  }
  async function pickDialog(ctx, raw, h) {
    const el = ctx.el, doc = el.ownerDocument, previous = el.value, wanted = raw.trim();
    const selector = antd(doc, 'dialog[open], [role="dialog"], [aria-modal="true"], .ant-modal-wrap, .el-dialog, .modal');
    const dialogs = () => Array.from(doc.querySelectorAll(selector)).filter(h.visible);
    const before = new Set(dialogs());
    const opened = () => {
      const fresh = dialogs().filter(node => !before.has(node) && !node.contains(el));
      return fresh.filter(node => !fresh.some(other => other !== node && other.contains(node)));
    };
    const { cleanup, reason, opening, until } = await openPickerDialog(ctx, h, el, opened);
    if (reason && !opening.value?.length) return { reason };
    if (opening.reason) return opening.reason === 'verification_timeout' ? null : opening;
    const dialog = opening.value[0];
    const gone = (layer = dialog) => !layer.isConnected || !h.visible(layer);
    const button = action => dialogButton(dialog, action, h);
    try {
      if (opening.value.length !== 1) return { reason: 'ambiguous_popup' };
      if (reason) return { reason };
      const ready = await until(() => {
        const inputs = Array.from(dialog.querySelectorAll('input')).filter(input => ['text', 'search'].includes(input.type)
          && !input.readOnly && !input.disabled && h.visible(input));
        const search = inputs[0];
        if (inputs.length !== 1 || !(search.matches('input[type="search"], [role="searchbox"]')
          || search.closest('.search-bar, [role="search"], .school-wrap') || /搜索|查询|search/i.test(search.placeholder))) return null;
        return button('ok') && (button('cancel') || button('close')) && search;
      }, POPUP_LEAVE_MS, 'options_not_rendered');
      if (ready.reason) return ready;
      const search = ready.value;
      // 学校页初始已有按省份浏览的列表，搜索后必须看到新结果，不能在防抖期间选中默认项。
      const initial = new Map(dialogOptions(dialog, h).map(row => [row.node, row.text]));
      const lists = () => Array.from(dialog.querySelectorAll('.school-list, [role="listbox"], .search-results, .result-list, ul, ol')).filter(h.visible);
      const beforeSearch = new Set(lists());
      h.focus(search);
      const stopped = h.stop(ctx);
      if (stopped || el.value !== previous) return { reason: stopped || 'value_changed' };
      h.type(search, wanted, ctx);
      let emptyList = false;
      const results = await until(() => {
        emptyList = false;
        if (gone() || search.value !== wanted || Array.from(dialog.querySelectorAll(antd(dialog,
          '[aria-busy="true"], .ant-spin-spinning'))).some(h.visible)) return null;
        const rows = dialogOptions(dialog, h);
        if (rows.some(row => initial.get(row.node) !== row.text)) return rows;
        // 空壳可能比数据先到。明确的空状态可直接返回，否则等到截止再区分空列表和未渲染。
        emptyList = !rows.length && lists().some(node => !beforeSearch.has(node));
        if (emptyList && Array.from(dialog.querySelectorAll(antd(dialog, '.ant-empty, .empty, [role="status"]')))
          .some(node => h.visible(node) && (node.matches(antd(node, '.ant-empty')) || GENERIC_EMPTY.test(trim(node.textContent))))) return [];
        return null;
      }, 3000, 'options_not_rendered');
      if (results.reason === 'options_not_rendered' && emptyList) return { reason: 'no_option_match' };
      if (results.reason) return results;
      const match = dialogMatch(results.value, wanted);
      if (match.reason) return match;
      const marked = node => node.matches('[aria-selected="true"], [aria-checked="true"]')
        || (!node.hasAttribute('aria-selected') && !node.hasAttribute('aria-checked') && node.matches('.active, .selected, .is-selected'));
      if (marked(match.node)) return { reason: 'selection_not_committed' };
      const pick = h.click(match.node, ctx);
      if (pick) return { reason: pick };
      // 选项可能随 React 重绘；重新读取，不能把其他条目的选中态当作这次选择。
      const selected = () => {
        const rows = dialogOptions(dialog, h);
        const active = rows.filter(row => marked(row.node));
        return !gone() && active.length === 1 && active[0].text === match.text && dialogMatch(rows, wanted) === active[0];
      };
      const checked = await until(selected, POPUP_LEAVE_MS, 'selection_not_committed');
      if (checked.reason) return checked;
      const ok = button('ok');
      if (!ok || el.value !== previous) return { reason: ok ? 'value_changed' : 'selection_not_committed' };
      ctx.options.beforeDismiss?.();
      const commit = h.click(ok, ctx, true, () => el.value === previous && selected());
      if (commit) return { reason: commit };
      const saved = await until(() => gone() && el.value === match.text, POPUP_LEAVE_MS, 'selection_not_committed');
      return saved.reason ? saved : { text: match.text };
    } finally {
      if (opening.value.some(layer => !gone(layer))) ctx.options.beforeDismiss?.();
      for (const layer of opening.value) await dismissPickerDialog(layer, cleanup, h);
    }
  }
  // #301 #417 只读文本框写不上（智联 Element 的 el-input 配网页自己的选择器）时，收起聚焦它时网页打开的对话框或浮层。
  // before 是聚焦前看得见的（见 openLayers）：只收之后新冒出来、不装着这个框的一块；冒出几块、拿不准就不动。
  // 框在对话框、抽屉里时不按 Esc（见 DIALOGS），只在那层里、框旁边按下、松开一次；不在的在框上按 Esc
  // （Element 的对话框在 window 上听 Esc，只关最上面一层），还开着就在页面空白处按下、松开。关不掉就让它开着。
  const LAYERS = `${DIALOGS}, ${POPUPS}, [class*="popover" i], [class*="popper" i], [class*="popup" i], [class*="dropdown" i], [class*="picker-panel" i]`;
  function openLayers(doc, visible) {
    return doc?.querySelectorAll ? new Set(Array.from(doc.querySelectorAll(antd(doc, LAYERS))).filter(visible)) : null;
  }
  async function dismissOpened(ctx, before, h) {
    const el = ctx.el, doc = el?.ownerDocument;
    if (!before || !doc || h.stop(ctx)) return;
    const fresh = Array.from(openLayers(doc, h.visible) || []).filter(node => !before.has(node) && !node.contains(el));
    const outer = fresh.filter(node => !fresh.some(other => other !== node && other.contains(node)));
    if (outer.length !== 1) return;
    const layer = outer[0], gone = () => !layer.isConnected || !h.visible(layer);
    const dialog = dialogOf(el);
    // 聚焦之前页面上就开着别的对话框、又不装着这个框：Esc 可能关掉它，在页面上按也可能算点了它外面，都不做。
    if (!dialog && Array.from(before).some(node => node.isConnected && h.visible(node) && node.matches(antd(node, DIALOGS)) && !node.contains(el))) return;
    if (dialog) {
      // 浮层就画在框旁边（和框在同一个组件里）时，在装着两者的那一层外面按，组件才算点了外面。
      let near = el;
      while (!near.contains(layer) && near.parentElement && dialog.contains(near.parentElement)) near = near.parentElement;
      const spot = pressSpot(near.contains(layer) ? near : el, dialog);
      if (spot) press(spot);
      return;
    }
    el.dispatchEvent(new doc.defaultView.KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
    const left = await h.waitUntil(ctx, doc.documentElement, gone, Boolean, ESC_LEAVE_MS);
    if (left.reason === 'verification_timeout' && !gone() && !h.stop(ctx)) press(doc.body);
  }
  // #497 组件库的大版本，只看类名：antd 3 是 .ant-select-selection，4 起是 .ant-select-selector，5 起根上带 cssinjs 的
  // css-xxxx 类，6 换成 .ant-select-content；Element Plus 有 .el-select__wrapper 或 .el-input__wrapper，Element UI 2 没有。
  const CSSINJS_TOKEN = /^css-(?:dev-only-do-not-override-|var-)?[a-z0-9]{3,}$/i;
  function libraryVersion(info) {
    const root = info?.root;
    if (!root?.matches) return '';
    const has = selector => { try { return root.matches(selector) || Boolean(root.querySelector(selector)); } catch { return false; } };
    if (info.library === 'antd') {
      if (has(antd(root, '.ant-select-content'))) return 'antd6';
      if (has(antd(root, '.ant-select-selector'))) {
        const tokens = [root, ...root.querySelectorAll('[class]')].slice(0, 20).flatMap(node => String(node.getAttribute('class') || '').split(/\s+/));
        return tokens.some(token => CSSINJS_TOKEN.test(token)) ? 'antd5' : 'antd4';
      }
      return has(antd(root, '.ant-select-selection, .ant-cascader-picker-label')) || root.matches(antd(root, '.ant-cascader-picker')) ? 'antd3' : '';
    }
    if (info.library === 'element') return has('.el-select__wrapper, .el-input__wrapper') ? 'element-plus' : 'element-ui';
    return '';
  }
  // #497 结束时弹层里还显示着加载图标、加载中的字或 aria-busy：只看弹层自己和组件，不读选项。
  const SPINNER_TOKEN = /(?:^|[-_])(?:loading|spin|spinner|spinning)$/i;
  function spinnerShowing(state, ctx, h) {
    const info = state.info;
    if (info?.combo?.getAttribute?.('aria-busy') === 'true') return true;
    return [info?.popup, ctx.popup].some(layer => layer?.isConnected && h.visible(layer) && (layer.getAttribute('aria-busy') === 'true'
      || Array.from(layer.querySelectorAll('[class], [aria-busy]')).slice(0, 500).some(node => h.visible(node)
        && (node.getAttribute('aria-busy') === 'true' || String(node.getAttribute('class') || '').split(/\s+/).some(token => SPINNER_TOKEN.test(token))
          || (node.children.length === 0 && GENERIC_LOADING.test(trim(node.textContent)))))));
  }
  async function run(ctx, raw, h) {
    const state = { startedAt: Date.now() }; let outcome;
    // 页面异常也按失败收尾（收起弹层、恢复搜索词）；只把固定的原因码交出去。
    try { outcome = await perform(ctx, raw, h, state); } catch { outcome = { reason: 'operation_failed' }; }
    // #497 诊断：控件的样子和等了多久。都是固定的是否和毫秒数；第一层的选项文字只在插件没输入过时记下，
    // 只给私有诊断用（content.js 再按规则筛），不进公开报告。收起弹层之前看加载图标。
    try {
      const info = state.info;
      if (info) {
        ctx.observed = { ...(ctx.observed || {}), shape: {
          search: Boolean(state.searchable), remote: Boolean(state.sawLoading || state.lateOptions), multi: Boolean(info.multiple),
          freeText: Boolean(info.freeText), version: libraryVersion(info), waitMs: Date.now() - state.startedAt,
          ...(Number.isInteger(state.openMs) ? { openMs: state.openMs } : {}),
          spinner: outcome?.reason ? spinnerShowing(state, ctx, h) : false,
          ...(Array.isArray(state.firstList) ? { options: state.firstList, optionTotal: state.firstTotal } : {})
        } };
      }
    } catch { /* diagnostics never change the outcome */ }
    try { return outcome; }
    finally {
      state.watch?.disconnect();
      // Cancellation, user edits and stale bindings forbid further actions,
      // including cleanup. Never undo an attempted semantic selection.
      if (outcome?.reason && !h.stop(ctx)) {
        const input = state.searchInput;
        if (!state.activated && input?.isConnected && state.safeSearch?.(input)
          && (state.info.root.contains(input) || ctx.popup?.contains(input)) && input.value === state.query) {
          h.write(input, state.searchBefore); h.input(input);
        }
        const info = state.info;
        // 让组件里有焦点的那个元素失焦：AntD 3、ant-design-vue 1.x 可搜索的下拉焦点在搜索框里，只让选择框失焦等于没失焦，
        // 下拉一直开着，下一个控件点开时会把它当成自己的弹层（#301 hotjob）。
        const active = info?.el?.ownerDocument?.activeElement;
        if (info?.root?.contains(active) && !h.stop(ctx)) h.blur(active);
        // 通用路径失败时收起自己点开的弹层，免得挡住、干扰后面的字段（北森的弹层不关会一直开着）；
        // 两级选择停在第一级时也收起。Element UI 2 的 el-select、el-cascader 失焦也不收（#417 智联），一样收起。
        // 先在控件自己的输入框上按 Esc（#301 Moka 的弹层只认这里的 Esc，失焦后也认；el-select 收到后不再往外传）。
        // Esc 后弹层可能还要淡出一会儿（Moka 约 500ms 才移除），先等它走，最多约 0.6 秒；
        // 过了还开着就在页面空白处按下、松开，不派发 click：网页可能把点了外面当成要保存。关不掉就让它开着。只派发事件，不改页面状态。
        // 控件在对话框、抽屉里（见 DIALOGS）：不按 Esc，也不在页面上按（点外面就关的抽屉会当成点了外面），
        // 只在对话框里、控件旁边按下、松开一次。el-cascader 的 Esc 会传到对话框，也是这样收。
        // YUI 联想框没选成：失焦时它自己收起建议框；窗口不在前台时 blur() 不派发事件，就补一个 blur 给它。
        // 不按 Esc：会冒泡到外层对话框（#395）。
        if (info?.library === 'yui' && ctx.popup?.isConnected && h.visible(ctx.popup) && !h.stop(ctx)) info.el.dispatchEvent(new info.el.ownerDocument.defaultView.FocusEvent('blur'));
        if (state.openedDialog) {
          const dialog = state.openedDialog;
          if (dialog.isConnected && h.visible(dialog) && !h.stop(ctx)) {
            ctx.options.beforeDismiss?.();
            await dismissPickerDialog(dialog, ctx, h);
          }
        } else if ((['generic', 'element', 'boss', 'iview', 'fusion', 'aria'].includes(info?.library) || isAntdTreePopup(ctx.popup, info) || outcome.reason === 'cascade_unsupported') && !fusionLayerClosed(ctx.popup, h) && !h.stop(ctx)) {
          const doc = info.el.ownerDocument, View = doc.defaultView, layer = ctx.popup;
          const dialog = dialogOf(info.root);
          const leaveLimit = info?.library === 'aria' ? Math.min(ESC_LEAVE_MS, h.timeoutMs ?? ESC_LEAVE_MS) : ESC_LEAVE_MS;
          if (dialog) {
            const spot = pressSpot(info.root, dialog);
            if (spot) press(spot);
          } else {
            (info.library === 'boss' ? info.combo : info.el).dispatchEvent(new View.KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true }));
            const left = await h.waitUntil(ctx, doc.documentElement, () => fusionLayerClosed(layer, h), Boolean, leaveLimit);
            if (left.reason === 'verification_timeout' && !fusionLayerClosed(layer, h) && !h.stop(ctx)) press(doc.body);
          }
        }
      }
      // 通用路径成功、失败都先等自己点开的弹层移除或隐藏（最多约 1 秒）再交还：弹层带退场动画时
      // 一边改 class 一边淡出，下一个相邻的下拉会把它也当成新出现的弹层，报「无法确定控件弹层」（#301 北森）。
      // 看装着选项的那一块：它不见了，外壳就算还在页面上也不会再被认成弹层。
      // AntD、Element、Fusion 的下拉失败时也等：AntD 失焦后过一会儿才开始收（#301 hotjob），收起还有动画。
      const own = ['generic', 'boss', 'iview', 'fusion'].includes(state.info?.library)
        || (outcome?.reason && ['antd', 'element'].includes(state.info?.library)) ? state.info.popup : null;
      const gone = () => fusionLayerClosed(own, h);
      if (!state.openedDialog && own && !gone()) await h.waitUntil(ctx, state.info.el.ownerDocument.documentElement, gone, Boolean, POPUP_LEAVE_MS);
    }
  }
  function visiblePopups(target, visible) {
    const info = describe(target);
    const doc = info.el?.ownerDocument;
    if (info.library === 'hc') return new Set(hcDialogs(doc, visible));
    return doc?.querySelectorAll ? shownLayers(doc, visible, info.library === 'boss') : null;
  }
  // 自制单选（#269 北森 phoenix-radio）和通用路线共用：选项怎么点、选中了没有。
  const CHECKED_TOKEN = /(?:^|[-_])checked$/i;
  // 条目里正好一个单选圈、勾选框时点它（日历里的「至今」勾选框），否则点文字。
  function optionTarget(node) { const hasText = el => Boolean(trim(el.textContent)); return optionMark(node, hasText) || clickTarget(node, hasText); }
  function isChecked(node) {
    if (node instanceof node.ownerDocument.defaultView.HTMLInputElement) return node.checked;
    return [node, ...node.querySelectorAll('[aria-checked], [class]')].some(el => el.getAttribute('aria-checked') === 'true'
      || String(el.getAttribute('class') || '').split(/\s+/).some(token => CHECKED_TOKEN.test(token)));
  }
  scope.ResumeProCustomControls = { describe, acceptsFreeText, snapshot, hasExistingValue, pickPeriod, periodShown, readSelection, visiblePopups, optionTarget, isChecked, run, suggest, libraryVersion,
    openLayers, dismissOpened, dialogTrigger, dialogValueMatches, hcAlreadySelected, pickDialog, pickRange, leaveRange, pickBossDate, pickFusionDate, pickFusionRange,
    matchOption: match, sameOption, dismissLayer: leaveCalendar, shownDate, dateTarget, yearOf, monthOf, yearMonthOf };
})(typeof self !== 'undefined' ? self : globalThis);

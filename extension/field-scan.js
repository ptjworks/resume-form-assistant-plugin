// #228 网页字段扫描：一键填写和「加到我的信息」共用。
// 不读输入值。已保存经历的展示文字只在本机判定条目号。先把控件归并成逻辑控件（自定义下拉连同内部输入算一个），
// 再找每个控件所在的最小表单项，题目只从明确关联或这一项里取，不跨到别的题目借字。
// 占位文字、字数计数器、帮助说明、校验错误都不能当字段名；对不上题目的控件直接跳过。
(function attachResumeProFieldScan(globalScope) {
  const isBossCampus = typeof require === "function" ? require("./boss-campus.js").isBossCampus : globalScope.ResumeProIsBossCampus;
  const COMBO_TRIGGER = "[role='combobox'], button[aria-haspopup='listbox']";
  const STANDARD_CONTROL = `input, textarea, select, ${COMBO_TRIGGER}`;
  const STRUCTURED_SELECT = ".ui-select:has(> .ui-select-selection), .ivu-select:has(> .ivu-select-selection)";
  // #710 中建的下拉没有 input，普通输入和日期也用 component-container，只认这个标签的直属容器。
  const HC_SELECT = "hc-super-selector:has(> .component-container)";
  const CONTROL_SELECTOR = `${STANDARD_CONTROL}, ${STRUCTURED_SELECT}, ${HC_SELECT}`;
  const NON_CONTROL_TYPES = new Set(["hidden", "button", "submit", "reset", "image"]);
  const DATE_TYPES = new Set(["date", "month", "time", "datetime-local", "week"]);
  // 这几类控件的自带文字是选项本身，不能当题目。
  const CHOICE_TYPES = new Set(["radio", "checkbox"]);

  const MAX_LABEL_CHARS = 200;
  // 超过这个长度的整段文字已经不像题目，宁可跳过。
  const MAX_LOOSE_TEXT_CHARS = 400;
  const MAX_SECTION_CHARS = 40;
  const MAX_OFFER_CHARS = 120;

  const LANDMARK_SELECTOR = "nav, [role='navigation'], [role='banner'], [role='search'], [role='menubar'], [role='toolbar'], [role='contentinfo']";
  // header/footer 只有不在这些内容区块里时才是页头页脚。
  const CONTENT_SCOPE_SELECTOR = "form, [role='form'], main, [role='main'], article, section, dialog, [role='dialog']";
  const CHROME_TOKENS = new Set(["header", "navbar", "nav", "navigation", "topbar", "top-bar", "site-header", "site-nav",
    "page-header", "global-header", "app-header", "main-header", "layout-header", "ant-layout-header", "el-header",
    "top-nav", "main-nav", "menu-bar"]);
  // layui 的选项列表 dl 在组件根 .layui-form-select 里面（#301）。
  const POPUP_SELECTOR = "[role='listbox'], [role='tree'], [role='menu'], [role='option'], .layui-form-select > dl, hc-dialog[name='hc-super-selector']";
  const POPUP_TOKEN = /[-_](?:dropdown|popper|popover|popup)(?:[-_]?(?:menu|panel|content|wrapper|list|inner))?$|^(?:dropdown-menu|popper|popover)$/i;
  // 单独加载扫描器时，ai-helpers.js / controls-bundle.js 可能在首次扫描后才就绪。
  function getHelpers() {
    return globalScope.ResumeProAIHelpers || (typeof require === "function" ? require("./ai-helpers.js") : null);
  }
  function getControlRegistry() {
    return globalScope.ResumeProControlRegistry || (typeof require === "function" ? require("./controls-bundle.js").registry : null);
  }
  function registryDetect(node, env) {
    const reg = getControlRegistry()?.defaultRegistry;
    if (!reg) return null;
    const outcome = reg.detect(node, { includeDisabled: true, antdPrefix: globalScope.ResumeProAntdPrefix, ...(env || {}) });
    return outcome?.status === "matched" ? outcome : null;
  }
  function dateDetectEnv() {
    const helpers = getHelpers();
    // Preserve P0-2 late-loading contract (tests/semantic-negative.test.js):
    // do not classify Fusion date pickers before ai-helpers.js loads; once loaded,
    // fall back to fusionDriver's built-in selector if FUSION_DATE_PICKER_SELECTOR is unset.
    if (!helpers) return { fusionDateSelector: "" };
    return helpers.FUSION_DATE_PICKER_SELECTOR
      ? { fusionDateSelector: helpers.FUSION_DATE_PICKER_SELECTOR }
      : {};
  }
  const datePickerSelector = () => getHelpers()?.DATE_PICKER_SELECTOR ?? ".ant-picker, .el-date-editor, [class*='date-picker']";
  const SELECT_TOKEN = /(?:^|[-_])(?:select|selector|cascader|combobox|combo|dropdown|autocomplete|treeselect|multiselect|picker)(?:$|[-_])/i;
  // #269 只有类名、没有别的信号时，只认明确是选择框的词（北森 phoenix-select、Moka sd-Select）；
  // autocomplete、combo 这类可能允许自由输入，picker 可能是日期；Tailwind 的 select-none 之类不是组件。
  const PLAIN_SELECT_TOKEN = /(?:^|[-_])(?:select|selector|dropdown|treeselect|multiselect)(?:$|[-_])/i;
  const NOT_SELECT_TOKEN = /^(?:user-)?select-(?:none|text|all|auto)$|(?:^|[-_])number-?picker(?:$|[-_])/i;
  // #269 自制单选组（北森 phoenix-radio-group）：选项是 div，组里没有 input。容器带 radio-group 类名或 role=radiogroup 才算。
  const RADIO_GROUP_TOKEN = /(?:^|[-_])radio-?group(?:$|[-_])/i;
  const MAX_RADIO_OPTION_CHARS = 40;
  const LIBRARY_SELECT_TOKENS = new Set(["ant-select", "ant-cascader", "ant-cascader-picker", "el-select", "el-cascader", "arco-select", "arco-cascader",
    "ivu-select", "ivu-cascader", "n-select", "n-cascader", "t-select", "t-cascader", "v-select", "next-select", "next-cascader-select", "select2-container", "chosen-container"]);
  const NOISE_TOKEN = /^(?:error|err|invalid|explain|help|helper|tip|tips|hint|extra|count|counter|wordcount|limit|message|msg|feedback|warning|validate|validation|suffix|prefix|placeholder|unit|desc|description)$/i;
  const LABEL_TOKEN = /^(?:label|title|question|caption|subject|stem|tit|head|heading)$/i;
  const HEADING_TOKEN = /^(?:title|header|heading|head|caption|subtitle|tit)$/i;
  const SKIPPED_TEXT_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "SVG", "BUTTON", "SELECT", "TEXTAREA", "INPUT", "OPTION", "DATALIST"]);
  const SKIPPED_TEXT_ROLES = new Set(["button", "alert", "status", "tooltip", "log", "timer", "progressbar"]);

  const COUNTER_WORDS = /^(?:已输入|已填写?|还可(?:以)?输入|还能输入|剩余|最多(?:输入)?|限)\s*\d*\s*(?:[\/／]\s*\d+)?\s*个?(?:字|字符|词)?$/;
  const GENERIC_PROMPT = /^(?:请)?(?:选择|输入|填写|上传|搜索|选取|点击选择)(?:日期|时间|内容|文件)?$|^(?:请选择日期|请选择时间|全部|暂无数据|无匹配数据|加载中|no data|loading|select|please select|search|choose)$/i;
  const PLACEHOLDER_PROMPT_PREFIX = /^(?:请(?:输入|选择|填写|上传)|输入|选择|填写)/;
  const EXAMPLE_PROMPT = /^(?:示例|例如|例|如|格式)(?:\s*[:：]|$)/;
  const PLACEHOLDER_EXAMPLE = /^(?:[dmyhs]{1,4}(?:[-./: ]+[dmyhs]{1,4})+|[^\s@]+@[^\s@]+\.[^\s@]+|男\s*[/／]\s*女|女\s*[/／]\s*男)$/i;
  const ERROR_TAIL = /(?:不能为空|不可为空|不能为空白|为必填项?|是必填项|必须填写|必填项|格式不正确|格式错误|不合法|超出字数限制|超过最大长度)[!！。.]?$/;
  const MARKER = /^(?:必填|选填|可选|非必填|optional|required)$/i;
  const NO_WORDS = /^[\d\s\/／\\|.,，。、:：;；*＊()（）\[\]【】<>《》+\-_~#%·…!！?？'"“”‘’]+$/;
  const SEARCH_HINT = /搜索|查找|检索|关键词|关键字|search|keyword/i;
  const CJK = /[　-鿿＀-￯]/;

  function classTokens(el) {
    return String(el?.getAttribute?.("class") || "").split(/\s+/).filter(Boolean);
  }

  // #301 antd 换了类名前缀（飞书招聘 atsx-，见 antd-prefix.js）：选择器里的 .ant- 按节点所在文档的前缀展开；
  // 按类名比对时，换了前缀的类名再补一份 ant- 的写法，原来的类名照样比（app-header 这类网站自己的类名不受前缀影响）。
  function antdCss(node, selector) {
    return globalScope.ResumeProAntdPrefix?.css(node, selector) ?? selector;
  }

  // 扫描开始时按页面现在的样子重看前缀：表单常在一键填写点下去之后才出来。
  function antdRefresh(node) {
    globalScope.ResumeProAntdPrefix?.prefixes(node, { fresh: true });
  }

  function antdTokens(node, tokens) {
    const antd = globalScope.ResumeProAntdPrefix;
    if (!antd) return tokens;
    const renamed = tokens.map((token) => antd.token(node, token)).filter((token, index) => token !== tokens[index]);
    return renamed.length ? [...tokens, ...renamed] : tokens;
  }

  function attr(el, name) {
    return String(el?.getAttribute?.(name) || "");
  }

  function inputType(el) {
    return el.tagName === "INPUT" ? String(el.getAttribute("type") || "text").toLowerCase() : "";
  }

  // #466 BOSS 校招：地区和电话区号只辅助同一题，不作为可从简历匹配的字段。
  function bossItem(el, ctx) {
    return ctx.bossCampus ? el.closest("form.ui-form .form-item") : null;
  }

  function structuredSelect(el) {
    const root = el.closest(STRUCTURED_SELECT);
    if (!root) return null;
    const matched = registryDetect(root, { fusionDateSelector: "" });
    if ((matched?.driver.id === "boss" || matched?.driver.id === "iview") && matched.detection.kind === "custom-select") {
      return matched.detection.root;
    }
    return null;
  }

  // 外层有明确的下拉触发器，且没有别的题目，就沿用外层。
  function outerCombo(root, ctx) {
    const outer = root.parentElement?.closest(COMBO_TRIGGER);
    if (!outer || !ctx.isVisible(outer) || ctx.excluded(outer)) return null;
    const otherControl = Array.from(outer.querySelectorAll(CONTROL_SELECTOR)).some(child =>
      !root.contains(child) && ctx.isVisible(child) && !ctx.excluded(child)
      && !NON_CONTROL_TYPES.has(inputType(child)));
    return otherControl ? null : outer;
  }

  function isControlElement(el, ctx) {
    if (!el) return false;
    if (bossItem(el, ctx) && el.closest(".combo-input-container > .ui-dropmenu")) return false;
    const select = structuredSelect(el);
    if (!select && el.matches(STRUCTURED_SELECT) && !el.matches(STANDARD_CONTROL)) return false;
    if (ctx.bossCampus && select?.matches(".phone-combine .area-code-select")) return false;
    if (select === el) {
      if (outerCombo(select, ctx)) return false;
      const trigger = select.querySelector(":scope > .ui-select-selection, :scope > .ivu-select-selection");
      // 可搜索版用真实输入框，普通版只有 div；两个形态只保留一个扫描入口。
      return Boolean(trigger) && !Array.from(trigger.querySelectorAll("input.ui-select-input, input.ivu-select-input"))
        .some(input => ctx.isVisible(input) && !ctx.excluded(input));
    }
    const tag = el.tagName;
    if (tag === "HC-SUPER-SELECTOR") {
      if (!el.matches(HC_SELECT)) return false;
      ctx.hcRoots.add(el);
      return true;
    }
    if (!["INPUT", "TEXTAREA", "SELECT"].includes(tag)) {
      return hasComboSignal(el) && !Array.from(el.querySelectorAll(STANDARD_CONTROL)).some(child => {
        if (ctx && !ctx.isVisible(child)) return false;
        const inner = structuredSelect(child);
        if (inner && el.contains(inner) && outerCombo(inner, ctx) === el) return false;
        if (["INPUT", "TEXTAREA", "SELECT"].includes(child.tagName)) return !NON_CONTROL_TYPES.has(inputType(child));
        return hasComboSignal(child);
      });
    }
    return !NON_CONTROL_TYPES.has(inputType(el));
  }

  function hasComboSignal(el) {
    const role = attr(el, "role").toLowerCase();
    const popup = attr(el, "aria-haspopup").toLowerCase();
    const autocomplete = attr(el, "aria-autocomplete").toLowerCase();
    return role === "combobox" || (popup && popup !== "false") || autocomplete === "list" || autocomplete === "both";
  }

  function looksSearchLike(el) {
    if (inputType(el) === "search" || attr(el, "role").toLowerCase() === "searchbox") return true;
    return SEARCH_HINT.test([attr(el, "placeholder"), attr(el, "aria-label"), attr(el, "name"), el.id || "", attr(el, "title"), attr(el, "class")].join(" "));
  }

  // --- 文字清理 ---------------------------------------------------------------

  function squash(text) {
    return String(text ?? "").replace(/\s+/g, " ").trim();
  }

  function isNoiseText(text, placeholders = []) {
    const value = squash(text);
    if (!value) return true;
    if (NO_WORDS.test(value)) return true;
    if (COUNTER_WORDS.test(value) || GENERIC_PROMPT.test(value) || ERROR_TAIL.test(value) || MARKER.test(value)) return true;
    return placeholders.some((placeholder) => placeholder && squash(placeholder) === value);
  }

  function cleanLabel(text, placeholders = []) {
    let value = squash(text)
      .replace(/[（(]\s*(?:必填|选填|可选|非必填|optional|required)\s*[)）]/gi, "")
      .replace(/^[*＊\s]+|[*＊\s]+$/g, "")
      .replace(/[:：]\s*$/, "")
      .replace(/^[*＊\s]+|[*＊\s]+$/g, "")
      .trim();
    if (isNoiseText(value, placeholders)) return "";
    if (value.length > MAX_LABEL_CHARS) value = `${value.slice(0, MAX_LABEL_CHARS - 1)}…`;
    return value;
  }

  function joinSegments(segments) {
    let out = "";
    for (const { text } of segments) {
      if (out && !CJK.test(out.slice(-1)) && !CJK.test(text[0])) out += " ";
      out += text;
    }
    return out;
  }

  // --- 页面结构 ---------------------------------------------------------------

  function makeContext(doc, options = {}) {
    const visibility = new Map();
    const isVisible = (el) => {
      if (!el || el.nodeType !== 1) return false;
      if (!visibility.has(el)) {
        let visible = true;
        try {
          // #301 小米的年月区间：存值的隐藏输入框是 0×0，看不看得见按组件本身（两个「YYYY-MM」标签）算。
          visible = options.isVisible ? Boolean(options.isVisible(periodCarrierRoot(el) || el)) : true;
        } catch {
          visible = false;
        }
        visibility.set(el, visible);
      }
      return visibility.get(el);
    };
    const excluded = (el) => {
      try {
        return Boolean(options.exclude?.(el));
      } catch {
        return false;
      }
    };
    // doc 也可以是开放的 ShadowRoot（#224 页面大纲）：它没有 body，查询都在这个根里做。
    const bossCampus = isBossCampus((doc.ownerDocument || doc).location?.hostname);
    return { doc, body: doc.body || null, isVisible, excluded, boundaries: null, bossCampus, hcRoots: new Set() };
  }

  // 最小表单项的边界：页面上所有可见的真实控件（含禁用、文件、单选、勾选）。
  function boundaryControls(ctx) {
    if (!ctx.boundaries) {
      ctx.boundaries = new Set(Array.from(ctx.doc.querySelectorAll(CONTROL_SELECTOR))
        .filter((el) => isControlElement(el, ctx) && !ctx.excluded(el) && ctx.isVisible(el) && !isPopupInternal(el, ctx) && !isOverlayInput(el, ctx)));
    }
    return ctx.boundaries;
  }

  // #269 智联「离职时间」：只读的显示框和真正的日期框叠在同一个位置（上面盖着遮罩）。叠在日期组件
  // 输入框正上方的只读框只是显示层，不算单独的字段，也不把题目切开。目前只见过日期这一种，下拉不处理。
  // 没有布局（尺寸为 0）时不判断。
  function isOverlayInput(el, ctx) {
    if (el.tagName !== "INPUT" || !el.readOnly || !["text", "search"].includes(inputType(el))) return false;
    const selector = datePickerSelector();
    if (el.closest(antdCss(el, selector))) return false;
    const r = el.getBoundingClientRect?.();
    if (!r || r.width <= 0 || r.height <= 0) return false;
    let container = el.parentElement;
    for (let depth = 0; container && depth < 3; depth += 1) container = container.parentElement;
    if (!container) return false;
    return Array.from(container.querySelectorAll("input")).some((other) => {
      if (other === el || !ctx.isVisible(other) || !other.closest(antdCss(other, selector))) return false;
      const o = other.getBoundingClientRect();
      return Math.abs(o.left - r.left) <= 4 && Math.abs(o.top - r.top) <= 4 && Math.abs(o.width - r.width) <= 6 && Math.abs(o.height - r.height) <= 6;
    });
  }

  function hasForeignControl(container, root, ctx) {
    const boundaries = boundaryControls(ctx);
    for (const el of container.querySelectorAll(CONTROL_SELECTOR)) {
      if (boundaries.has(el) && !root.contains(el)) return true;
    }
    // 自制单选组没有 input，也要当作一道题的边界，免得别的题目跨过它借字。
    return customRadioGroups(ctx).some(({ group }) => container.contains(group) && !root.contains(group) && !group.contains(root));
  }

  function containsBoundary(container, ctx) {
    const boundaries = boundaryControls(ctx);
    if (boundaries.has(container)) return true;
    for (const el of container.querySelectorAll?.(CONTROL_SELECTOR) || []) {
      if (boundaries.has(el)) return true;
    }
    return customRadioGroups(ctx).some(({ group }) => container.contains(group));
  }

  // 选项：role=radio 的元素；没有的话，每段短文字往上取到「只装着这一段文字」的最高一层。
  function customRadioItems(group, ctx) {
    const hasText = (node) => Boolean(squash(node.textContent));
    const marked = Array.from(group.querySelectorAll("[role='radio']")).filter((node) => ctx.isVisible(node) && hasText(node));
    if (marked.length) return marked;
    const leaves = Array.from(group.querySelectorAll("*")).filter((node) => ctx.isVisible(node) && hasText(node)
      && !Array.from(node.children).some(hasText));
    const items = [];
    for (const leaf of leaves) {
      let item = leaf;
      while (item.parentElement && item.parentElement !== group
        && leaves.filter((other) => item.parentElement.contains(other)).length === 1) item = item.parentElement;
      if (!items.includes(item)) items.push(item);
    }
    return items.every((item) => squash(item.textContent).length <= MAX_RADIO_OPTION_CHARS) ? items : [];
  }

  function customRadioGroups(ctx) {
    if (ctx.customRadios) return ctx.customRadios;
    ctx.customRadios = [];
    for (const group of ctx.doc.querySelectorAll("[class*='radio' i], [role='radiogroup']")) {
      const named = attr(group, "role").toLowerCase() === "radiogroup" || classTokens(group).some((token) => RADIO_GROUP_TOKEN.test(token));
      if (!named || group.querySelector("input, select, textarea")) continue;
      if (ctx.excluded(group) || !ctx.isVisible(group) || group.closest(POPUP_SELECTOR)) continue;
      if (ctx.customRadios.some((found) => found.group.contains(group))) continue;
      const items = customRadioItems(group, ctx);
      if (items.length >= 2 && items.length <= 20) ctx.customRadios.push({ group, items });
    }
    return ctx.customRadios;
  }

  function isPageChrome(el) {
    if (el.closest(LANDMARK_SELECTOR)) return true;
    const pageEdge = el.closest("header, footer");
    if (pageEdge && !pageEdge.parentElement?.closest(CONTENT_SCOPE_SELECTOR)) return true;
    for (let node = el.parentElement; node && node.tagName !== "BODY"; node = node.parentElement) {
      // #408 id 要读属性：表单里有 name 或 id 叫 id 的控件时，form.id 是那个控件（antd 把字段名写进 id）。
      const tokens = [...antdTokens(node, classTokens(node)), attr(node, "id")].map((token) => token.toLowerCase());
      if (tokens.some((token) => CHROME_TOKENS.has(token)) && !node.querySelector("form, [role='form']")) return true;
    }
    return false;
  }

  function popupHosts(ctx) {
    if (!ctx.popupHosts) {
      ctx.popupHosts = new Set();
      ctx.doc.querySelectorAll("[aria-controls], [aria-owns]").forEach((owner) => {
        if (!hasComboSignal(owner)) return;
        `${attr(owner, "aria-controls")} ${attr(owner, "aria-owns")}`.split(/\s+/).filter(Boolean).forEach((id) => {
          const popup = ctx.doc.getElementById(id);
          if (popup && !popup.contains(owner)) ctx.popupHosts.add(popup);
        });
      });
    }
    return ctx.popupHosts;
  }

  // 下拉弹层里的搜索框：属于那个下拉，不是独立题目。触发下拉的那个输入本身不算。
  function isPopupInternal(el, ctx) {
    if (el.tagName !== "INPUT" || hasComboSignal(el) || el.readOnly) return false;
    if (el.closest(POPUP_SELECTOR)) return true;
    const hosts = popupHosts(ctx);
    for (let node = el.parentElement; node && node.tagName !== "BODY"; node = node.parentElement) {
      if (hosts.has(node) || classTokens(node).some((token) => POPUP_TOKEN.test(token))) return true;
    }
    return false;
  }

  // 组件根只能装同一个控件的几个文字输入框，装了别的题目就说明走过头了。
  function componentInputs(node, ctx, maxInputs) {
    const boundaries = boundaryControls(ctx);
    const inputs = [];
    for (const el of node.querySelectorAll(CONTROL_SELECTOR)) {
      if (!boundaries.has(el)) continue;
      if (inputs.length === maxInputs || (el.tagName !== "INPUT" && !hasComboSignal(el))
        || CHOICE_TYPES.has(inputType(el)) || inputType(el) === "file") return null;
      inputs.push(el);
    }
    return inputs;
  }

  // 取 5 层以内最外层的日期组件容器：range picker 的两个输入框共用一个根。
  function datePickerRoot(el, ctx, includeCalendarSingle = false) {
    const selector = datePickerSelector();
    const driverMatch = registryDetect(el, { ...dateDetectEnv(), bossCampus: ctx.bossCampus });
    let best = null;
    if (driverMatch?.driver.tier === "owned-structure" && driverMatch.detection.kind === "date") {
      if (driverMatch.driver.id === "boss") {
        if (bossItem(el, ctx)) {
          const boss = driverMatch.detection.root;
          const pair = boss.closest(".date-picker-range-wrapper");
          return pair && componentInputs(pair, ctx, 2) ? pair : boss;
        }
      } else if (includeCalendarSingle || !(driverMatch.driver.id === "antd" && driverMatch.detection.calendarVariant === "calendar-single")) {
        // #429 antd 3、ant-design-vue 1.x 单个日期（.ant-calendar-picker-input）照旧按下拉认，走 custom-controls.js 的日历；
        // 区间日期（.ant-calendar-range-picker-input）拆成开始、结束两个框。
        const maxInputs = driverMatch.driver.id === "iview" ? 1 : 2;
        const candidate = driverMatch.detection.root;
        const inputs = candidate !== ctx.body ? componentInputs(candidate, ctx, maxInputs) : null;
        if (inputs) {
          if (driverMatch.driver.id !== "element" || inputs.length > 1) return candidate;
          best = candidate;
        }
      }
    }
    let node = best ? best.parentElement : el.parentElement;
    for (let depth = best ? 1 : 0; node && node !== ctx.body && depth < 5; depth += 1, node = node.parentElement) {
      if (!node.matches(antdCss(node, selector))) continue;
      const outerInputs = componentInputs(node, ctx, 2);
      if (!outerInputs) break;
      if (!best || outerInputs.length > 1) best = node;
    }
    return best;
  }

  // 组件里唯一的输入框（只存值、不显示）：返回组件根，别的元素返回 null。
  function periodCarrierRoot(el) {
    if (el?.tagName !== "INPUT") return null;
    const probe = String(el.type || "").toLowerCase() === "hidden" ? el.parentElement : el;
    const match = registryDetect(probe, { fusionDateSelector: "" });
    if (match?.driver.id !== "antd" || match.detection.pickerType !== "period") return null;
    const root = match.detection.root;
    return root !== el && root.querySelectorAll("input").length === 1 ? root : null;
  }
  function pickerTypeOf(root, ctx) {
    const bossDates = ".ui-date-editor-date, .ui-date-editor-month";
    const driverMatch = registryDetect(root, { ...dateDetectEnv(), bossCampus: ctx.bossCampus });
    if (driverMatch?.driver.tier === "owned-structure" && driverMatch.detection.kind === "date") {
      if (driverMatch.driver.id === "boss") {
        if (bossItem(root, ctx)) return "boss";
      } else if (
        driverMatch.driver.id === "arco"
        || (driverMatch.driver.id === "antd" && ["calendar-single", "calendar-range"].includes(driverMatch.detection.calendarVariant))
      ) {
        return "generic";
      } else if (driverMatch.detection.pickerType) {
        return driverMatch.detection.pickerType;
      }
    }
    if (bossItem(root, ctx) && root.matches(".date-picker-range-wrapper") && root.querySelector(bossDates)) return "boss";
    if (root.matches(".fx-form-datetime .x-datetime")) return "jiandaoyun";
    return "generic";
  }

  // 下拉的内联搜索框有时只是面板里的普通输入框，没有 search 类型或搜索占位。
  const SELECT_FILTER_TOKEN = /(?:^|[-_])(?:search|filter)(?:$|[-_])|^(?:(?:select|dropdown|option|list)[-_])?panel$/i;
  function isSelectFilter(el, root) {
    if (el.readOnly || !["text", "search"].includes(inputType(el))) return false;
    if (looksSearchLike(el) || /^(?:list|both)$/i.test(attr(el, "aria-autocomplete"))) return true;
    for (let node = el.parentElement; node && node !== root; node = node.parentElement) {
      if (classTokens(node).some(token => SELECT_FILTER_TOKEN.test(token))) return true;
    }
    return false;
  }

  // aria-haspopup 也可能标在包住输入框的 div 上，只沿输入框自己的分支查找。
  function hasComboAncestor(el, root) {
    for (let node = el.parentElement; node && node !== root; node = node.parentElement) {
      if (hasComboSignal(node)) return true;
    }
    return false;
  }

  // 自定义下拉、级联、自动完成：取最外层像组件根、又只装着这个控件的祖先。
  function customSelectRoot(el, ctx) {
    if (ctx.hcRoots.has(el)) return el;
    const regMatch = registryDetect(el, { fusionDateSelector: "", bossCampus: ctx.bossCampus });
    if (regMatch?.driver.id === "boss" && regMatch.detection.kind === "cascader"
      && el.matches("input:not(.ui-cascader2__search-input)")) {
      return regMatch.detection.root;
    }
    const select = structuredSelect(el);
    if (select === el || (select && el.matches("input.ui-select-input, input.ivu-select-input"))) return outerCombo(select, ctx) || select;
    if (regMatch?.driver.id === "ud" && regMatch.detection.kind === "custom-select" && regMatch.detection.root !== ctx.body) {
      const udSelect = regMatch.detection.root;
      const inputs = componentInputs(udSelect, ctx, 3);
      if (inputs && (inputs.length === 1 || (inputs.length === 2 && inputs.filter(input => !isSelectFilter(input, udSelect)).length === 1))) {
        return udSelect;
      }
    }
    if (regMatch?.driver.id === "layui" && regMatch.detection.kind === "custom-select" && regMatch.detection.root !== ctx.body) {
      const layuiRoot = regMatch.detection.root;
      const inputs = componentInputs(layuiRoot, ctx, 3);
      if (inputs) return layuiRoot;
    }
    const ownSignal = hasComboSignal(el);
    let best = attr(el, 'role') === 'combobox' ? el : null;
    let node = el.parentElement;
    for (let depth = 0; node && node !== ctx.body && depth < 5; depth += 1, node = node.parentElement) {
      const tokens = classTokens(node);
      const tokenMatch = tokens.some((token) => SELECT_TOKEN.test(token) && !NOT_SELECT_TOKEN.test(token));
      const plainMatch = tokens.some((token) => PLAIN_SELECT_TOKEN.test(token) && !NOT_SELECT_TOKEN.test(token));
      const ariaMatch = hasComboSignal(node);
      if (!tokenMatch && !ariaMatch) continue;
      const inputs = componentInputs(node, ctx, 3);
      if (!inputs) break;
      const library = antdTokens(node, tokens).some((token) => LIBRARY_SELECT_TOKENS.has(token.toLowerCase()));
      if (library) return node;
      // #756 下拉旁还有独立的可编辑框时，共同祖先的 select 类名和兄弟控件的信号都不能用来扩展根。
      let displayWithFilter = false;
      if (inputs.length > 1) {
        const fields = inputs.filter(input => !isSelectFilter(input, node));
        // 区号下拉本身也可能可搜索，旁边独立的手机号框仍要保留。
        const editable = fields.some(input => isTextBox(input) && !input.readOnly);
        if (editable && (fields.length > 1 || inputs.some(hasComboSignal))) {
          if (!best && el.readOnly) best = el;
          break;
        }
        // 只读显示框和内联搜索框都可能标成 combobox，两个独立的可搜索下拉仍要分开。
        displayWithFilter = inputs.length === 2 && fields.length === 1 && fields[0].readOnly;
      }
      // 普通包装层上的弹出信号可以继续向外找到 picker 组件根。
      if (ariaMatch && (tokenMatch || node.matches(COMBO_TRIGGER))) return node;
      if (best && !displayWithFilter && Array.from(node.querySelectorAll('[role="combobox"]')).some(other => !best.contains(other))) break;
      // #301 Moka 整行（apply-field 带 select_info-*、Select-* 类名）也像下拉，可它装着题目：根不能把题目包进去。
      // 题目是排在装输入框那一支前面、有字的 title / label 类元素；类名里带 select 的（my-select__label）
      // 和排在后面的（value-label）是组件自己显示已选值的地方，不算题目。
      const branch = Array.from(node.children).find((child) => child.contains(el));
      if (best && branch && Array.from(node.children).some((child) => child !== branch && isLabelLike(child)
        && (child.compareDocumentPosition(branch) & 4) && squash(child.textContent)
        && !classTokens(child).some((token) => SELECT_TOKEN.test(token)))) break;
      if (plainMatch || ariaMatch || ownSignal || el.readOnly || inputType(el) === "search" || hasComboAncestor(el, node)
        || inputs.some(input => hasComboSignal(input) || input.readOnly)) {
        best = node;
      }
    }
    if (!best && ownSignal) best = el;
    return best;
  }

  function primaryInput(inputs) {
    return inputs.find(hasComboSignal) || inputs.find((input) => input.readOnly) || inputs[0];
  }

  function lowestCommonAncestor(elements) {
    if (!elements.length) return null;
    let candidate = elements[0].parentElement;
    while (candidate && !elements.every((el) => candidate.contains(el))) candidate = candidate.parentElement;
    return candidate;
  }

  // 把可见控件归并成逻辑控件。
  function collectLogicalControls(ctx) {
    const boundaries = boundaryControls(ctx);
    const controls = [];
    const customByRoot = new Map();
    const radiosByName = new Map();
    const pickerInputs = new Map();
    // 上一个没有 name、也没有组容器的单选：{ el, key }。
    let lone = null;

    for (const el of boundaries) {
      const type = inputType(el);
      if (type === "radio") {
        const scope = el.form || el.closest("[role='radiogroup'], fieldset") || null;
        const key = el.name ? `name:${el.name}` : null;
        // #301 #418 antd 的 Radio.Group 不传 name 时，input 没有 name，组上也没有 role（ant-design-vue 1.x、antd 3～5 都是）：按组容器分。
        // 换了前缀的 antd（atsx-radio-group）也算。
        let groupKey = key || el.closest(antdCss(el, "[role='radiogroup'], fieldset, .ant-radio-group"));
        if (!groupKey) {
          // #698 都没有：和紧挨着的上一个这样的单选同组（见 joinsLoneRadio），不然自成一组。
          groupKey = lone && joinsLoneRadio(lone.el, el, ctx) ? lone.key : el;
          lone = { el, key: groupKey };
        }
        if (!radiosByName.has(groupKey)) radiosByName.set(groupKey, []);
        radiosByName.get(groupKey).push({ el, scope });
        continue;
      }
      if (el.tagName === "SELECT") {
        controls.push({ kind: "element", controlKind: "select", element: el, elements: [el], root: el });
        continue;
      }
      if (el.tagName === "TEXTAREA") {
        controls.push({ kind: "element", controlKind: "textarea", element: el, elements: [el], root: el });
        continue;
      }
      if (type === "checkbox" || type === "file") {
        controls.push({ kind: "element", controlKind: type, element: el, elements: [el], root: el });
        continue;
      }
      if (DATE_TYPES.has(type)) {
        controls.push({ kind: "element", controlKind: "date", element: el, elements: [el], root: el });
        continue;
      }
      const picker = datePickerRoot(el, ctx);
      if (picker) {
        if (!pickerInputs.has(picker)) pickerInputs.set(picker, []);
        pickerInputs.get(picker).push(el);
        continue;
      }
      const selectRoot = customSelectRoot(el, ctx);
      if (selectRoot) {
        if (!customByRoot.has(selectRoot)) customByRoot.set(selectRoot, []);
        customByRoot.get(selectRoot).push(el);
        continue;
      }
      controls.push({ kind: "element", controlKind: "text", element: el, elements: [el], root: el });
    }

    customByRoot.forEach((inputs, root) => {
      const primary = primaryInput(inputs);
      const matched = registryDetect(primary, { fusionDateSelector: "", bossCampus: ctx.bossCampus });
      const cascade = (matched?.driver.tier !== "generic" && matched?.detection?.kind === "cascader")
        || root.getAttribute('aria-haspopup') === 'tree' || primary.getAttribute('aria-haspopup') === 'tree';
      controls.push({ kind: "element", controlKind: cascade ? "cascader" : "custom-select", element: primary, elements: inputs, root, merged: inputs.length - 1 });
    });

    pickerInputs.forEach((inputs, root) => {
      const pickerType = pickerTypeOf(root, ctx);
      // #301 小米的年月区间：只有一个隐藏输入框，开始、结束是两个标签，拆成两道题（填法见 custom-controls.js 的 pickPeriod）。
      if (pickerType === "period" && inputs.length === 1) {
        for (const part of ["开始", "结束"]) controls.push({ kind: "element", controlKind: "date-picker", element: inputs[0], elements: [inputs[0]], root, pickerType, rangePart: part });
        return;
      }
      inputs.forEach((input, index) => {
        controls.push({ kind: "element", controlKind: "date-picker", element: input, elements: [input], root, pickerType,
          rangePart: inputs.length > 1 ? rangePart(input, index) : "" });
      });
    });

    customRadioGroups(ctx).forEach(({ group, items }) => {
      controls.push({ kind: "radio", controlKind: "radio", element: items[0], elements: items, root: group, custom: true });
    });

    radiosByName.forEach((entries) => {
      splitRadioGroup(entries.map((entry) => entry.el), ctx).forEach((radios) => {
        const group = radios[0].closest("[role='radiogroup']");
        const lca = radios.length > 1 ? lowestCommonAncestor(radios) : radios[0];
        const root = group && group.contains(lca) && !hasForeignControl(group, group, ctx) ? group : lca;
        const members = new Set(radios);
        // 选项和别的控件挤在同一个容器里：题目只能从容器内、第一个选项前面取。
        const mixed = Array.from(root.querySelectorAll(CONTROL_SELECTOR)).some((el) => boundaryControls(ctx).has(el) && !members.has(el));
        controls.push({ kind: "radio", controlKind: "radio", element: radios[0], elements: radios, root, mixed });
      });
    });

    // 页面顺序：后面的一键填写按这个顺序从上往下填。
    controls.sort((a, b) => compareOrder(a.element, b.element));
    return controls;
  }

  function rangePart(input, index) {
    const hint = `${attr(input, "placeholder")} ${attr(input, "aria-label")}`;
    if (/开始|起始|start|from/i.test(hint)) return "开始";
    if (/结束|截止|end|to\b/i.test(hint)) return "结束";
    return index === 0 ? "开始" : "结束";
  }

  // #698 Element 的 el-radio 单独用（不包 el-radio-group，几个 el-radio 绑同一个 v-model）：input 没有 name，外面也没有组容器，
  // 原来每个选项自成一题，题目也读不到。两个这样的单选在下面几条都成立时算同一题：
  //  · 选项的外框（包着 input 的 label；没有就是 input 自己。不看 for 指过来的 label：表单项的题目 label 也可能用 for 指着第一个选项）
  //    是同一个父元素下的兄弟，中间没有字、没有别的控件；
  //  · 父元素在一个表单项里（类名带 form-item / field-item，el-form-item__content、ant-form-item-control 这类都算）。
  // 不同表单项、中间夹着别的题目或控件的不合并；没有表单项类名的也不合并。
  function radioHolder(el) {
    return el.closest("label") || el;
  }

  function joinsLoneRadio(prev, el, ctx) {
    const a = radioHolder(prev);
    const b = radioHolder(el);
    if (a === b || !a.parentElement || a.parentElement !== b.parentElement) return false;
    let item = null;
    for (let node = a.parentElement, depth = 0; node && node !== ctx.body && depth < 4 && !item; node = node.parentElement, depth += 1) {
      if (FORM_ITEM_CLASS.test(attr(node, "class"))) item = node;
    }
    if (!item) return false;
    for (let node = a.nextSibling; node && node !== b; node = node.nextSibling) {
      if (node.nodeType === 3 && !isNoiseText(node.data)) return false;
      if (node.nodeType === 1 && (containsBoundary(node, ctx) || usefulSegments(textSegments(node, ctx, new Set()), []).length)) return false;
    }
    return true;
  }

  // 同名单选框散在不同条目里（重复区块常见）：从装着另一个同组选项的最小祖先开始，
  // 一直扩到再往上就会装进别的控件为止，按这个祖先分组。
  function splitRadioGroup(radios, ctx) {
    if (radios.length < 2) return [radios];
    const boundaries = boundaryControls(ctx);
    const memberSet = new Set(radios);
    const hasForeign = (node) => Array.from(node.querySelectorAll(CONTROL_SELECTOR)).some((el) => boundaries.has(el) && !memberSet.has(el));
    const lca = lowestCommonAncestor(radios);
    if (lca && !hasForeign(lca)) return [radios];
    const groups = new Map();
    radios.forEach((radio) => {
      let top = radio.parentElement;
      while (top && top !== ctx.body && !radios.some((other) => other !== radio && top.contains(other))) top = top.parentElement;
      if (!top || top === ctx.body) top = radio;
      while (top.parentElement && top.parentElement !== ctx.body && !hasForeign(top.parentElement)) top = top.parentElement;
      if (!groups.has(top)) groups.set(top, []);
      groups.get(top).push(radio);
    });
    return [...groups.values()];
  }

  function compareOrder(a, b) {
    if (a === b) return 0;
    // DOCUMENT_POSITION_FOLLOWING = 4
    return a.compareDocumentPosition(b) & 4 ? -1 : 1;
  }

  // 控件所在的最小表单项：从控件（组件根）往上，直到再往上一层就会装进别的控件为止。
  function findItem(root, ctx) {
    const boss = bossItem(root, ctx);
    let current = root;
    for (;;) {
      if (current === boss) return current;
      const parent = current.parentElement;
      if (!parent || parent === ctx.body || parent.tagName === "HTML") return current;
      if (hasForeignControl(parent, root, ctx)) return current;
      current = parent;
    }
  }

  function bossLabel(control, item, ctx) {
    if (item !== bossItem(control.root, ctx)) return null;
    const titles = Array.from(item.querySelectorAll(":scope > .item-label .form-label-tips .label-text"));
    const content = item.querySelector(":scope > .item-content");
    if (!content?.contains(control.root)) return null;
    // 表单把真正题目包在 form-label-tips 中。只读标题节点，不把提示或必填图标当成题目。
    const candidates = titles.length ? titles : Array.from(content.querySelectorAll(".label-prefix"))
      .filter(node => node.closest(".form-item") === item && (control.root.contains(node) || isBefore(node, control.root)));
    const visible = candidates.filter(node => ctx.isVisible(node) && !node.closest('[aria-hidden="true"]'));
    if (visible.length !== 1) return null;
    const [labelEl] = visible;
    const text = cleanLabel(labelEl.textContent);
    return text ? { text, source: "item", labelEl } : null;
  }

  // --- 文字收集 ---------------------------------------------------------------

  function skipTextElement(el, ctx, skip) {
    if (skip.has(el)) return true;
    if (SKIPPED_TEXT_TAGS.has(el.tagName)) return true;
    const role = attr(el, "role").toLowerCase();
    if (SKIPPED_TEXT_ROLES.has(role)) return true;
    if (attr(el, "aria-hidden") === "true" || el.hasAttribute?.("aria-live") || el.classList?.contains("next-sr-only")) return true;
    // 富文本编辑区里是用户自己写的内容，不能当题目读出来。
    if (el.isContentEditable || /^(?:true|plaintext-only|)$/i.test(el.getAttribute?.("contenteditable") ?? "x")) return true;
    // 错误、帮助、计数这类提示不会包着控件；装着控件的是题目容器（#269 金发校验后给整行加 first-error-field），照常读。
    if (classTokens(el).some((token) => token.split(/[-_]+/).some((part) => NOISE_TOKEN.test(part))) && !containsBoundary(el, ctx)) return true;
    return !ctx.isVisible(el);
  }

  function textSegments(container, ctx, skip) {
    const out = [];
    const walk = (node) => {
      for (let child = node.firstChild; child; child = child.nextSibling) {
        if (child.nodeType === 3) {
          const text = squash(child.data);
          if (text) out.push({ text, el: node, node: child });
        } else if (child.nodeType === 1 && !skipTextElement(child, ctx, skip)) {
          walk(child);
        }
      }
    };
    if (container.nodeType === 1 && !skipTextElement(container, ctx, skip)) walk(container);
    return out;
  }

  function usefulSegments(segments, placeholders) {
    return segments.filter((segment) => !isNoiseText(segment.text, placeholders));
  }

  function isLabelLike(el) {
    if (["LABEL", "LEGEND", "TH", "DT", "CAPTION", "H1", "H2", "H3", "H4", "H5", "H6"].includes(el.tagName)) return true;
    if (attr(el, "role").toLowerCase() === "heading") return true;
    return classTokens(el).some((token) => token.split(/[-_]+/).some((part) => LABEL_TOKEN.test(part)));
  }

  function isHeadingLike(el) {
    if (["H1", "H2", "H3", "H4", "H5", "H6", "LEGEND", "CAPTION"].includes(el.tagName)) return true;
    if (attr(el, "role").toLowerCase() === "heading") return true;
    return classTokens(el).some(token => token.replace(/([a-z])([A-Z])/g, "$1-$2").split(/[-_]+/).some(part => HEADING_TOKEN.test(part)));
  }

  function labelLikeAncestor(el, item) {
    for (let node = el; node && node !== item; node = node.parentElement) {
      if (isLabelLike(node)) return node;
    }
    return null;
  }

  function isBefore(node, reference) {
    // DOCUMENT_POSITION_FOLLOWING = 4：reference 在 node 之后。
    return Boolean(node.compareDocumentPosition(reference) & 4) && !reference.contains(node);
  }

  function placeholdersOf(control) {
    return control.elements.map((el) => attr(el, "placeholder")).filter(Boolean);
  }

  function optionLabelElements(control) {
    const set = new Set();
    if (control.kind === "radio") {
      control.elements.forEach((el) => Array.from(el.labels || []).forEach((label) => set.add(label)));
    }
    return set;
  }

  function elementText(el, ctx, control, explicit = false) {
    const skip = new Set([control.root, ...optionLabelElements(control)]);
    // 包着控件的 label：去掉控件本身再取字。
    skip.delete(el);
    const placeholders = explicit ? [] : placeholdersOf(control);
    return cleanLabel(joinSegments(usefulSegments(textSegments(el, ctx, skip), placeholders)), placeholders);
  }

  function explicitLabel(control, ctx) {
    const primary = control.element;
    const check = (text, source, labelEl = null) => {
      const value = cleanLabel(text);
      return value ? { text: value, source, labelEl } : null;
    };

    const dataLabel = check(attr(primary, "data-label"), "explicit");
    if (dataLabel) return dataLabel;

    if (control.kind === "radio") {
      const group = control.root.closest("[role='radiogroup']") || (control.root.matches?.("[role='radiogroup']") ? control.root : null);
      if (group) {
        const byId = labelledByText(group, ctx, control);
        if (byId) return byId;
        const aria = check(attr(group, "aria-label"), "explicit");
        if (aria) return aria;
      }
      const fieldset = control.root.closest("fieldset");
      const legend = fieldset && !hasForeignControl(fieldset, control.root, ctx) ? fieldset.querySelector("legend") : null;
      if (legend) {
        const text = elementText(legend, ctx, control, true);
        if (text) return { text, source: "explicit", labelEl: legend };
      }
      return null;
    }

    // #301 Moka 下拉的外框（label.sd-Select-container）包着输入框，里面显示的是已选值，不是题目。
    // 外框在组件根里面；label 自己就是组件根时，里面写的是题目。
    const ownFrame = (label, el) => ["custom-select", "cascader"].includes(control.controlKind) && label !== control.root
      && control.root.contains(label) && label.contains(el)
      && classTokens(label).some((token) => SELECT_TOKEN.test(token) && !NOT_SELECT_TOKEN.test(token));
    for (const el of control.elements) {
      for (const label of Array.from(el.labels || [])) {
        if (ownFrame(label, el) || isClusterSharedLabel(control, label, ctx)) continue;
        const text = elementText(label, ctx, control, true);
        if (text) return { text, source: "explicit", labelEl: label };
      }
    }

    for (const el of [primary, control.root]) {
      const byId = labelledByText(el, ctx, control);
      if (byId && !(byId.labelEl && isClusterSharedLabel(control, byId.labelEl, ctx))) return byId;
    }

    for (const el of [primary, control.root]) {
      // #301 组件库自带的英文 aria-label（rc-select 搜索框的「filter select」）说的是控件类型，不是题目。
      const own = attr(el, "aria-label");
      if (COMPONENT_ARIA.test(squash(own))) continue;
      const aria = check(own, "explicit");
      if (aria) return aria;
    }

    const wrapping = primary.closest("label");
    if (wrapping && !ownFrame(wrapping, primary)) {
      const text = elementText(wrapping, ctx, control, true);
      if (text) return { text, source: "explicit", labelEl: wrapping };
    }
    return null;
  }

  const COMPONENT_ARIA = /^(?:filter\s*select|select|search|search\s*input|input|combobox|listbox|textbox|date\s*picker|picker|number\s*picker)$/i;
  function labelledByText(el, ctx, control) {
    const ids = attr(el, "aria-labelledby").split(/\s+/).filter(Boolean);
    if (!ids.length) return null;
    const parts = ids.map((id) => ctx.doc.getElementById(id)).filter(Boolean)
      .map((target) => elementText(target, ctx, control, true)).filter(Boolean);
    const text = cleanLabel(parts.join(" "));
    return text ? { text, source: "explicit", labelEl: ctx.doc.getElementById(ids[0]) } : null;
  }

  function itemLabel(control, item, ctx) {
    if (item === control.root) return null;
    const placeholders = placeholdersOf(control);
    const skip = new Set([control.root, ...optionLabelElements(control)]);
    const segments = usefulSegments(textSegments(item, ctx, skip), []);
    const before = segments.filter((segment) => isBefore(segment.node, control.root));
    const pool = before.length ? before
      : (control.controlKind === "checkbox" ? segments : []);
    if (!pool.length) return null;

    let repeatedTitle = null;
    for (let index = pool.length - 1; index >= 0; index -= 1) {
      let labelEl = labelLikeAncestor(pool[index].el, item);
      if (!labelEl) continue;
      // #301 小米：题目一栏里除了 <label>，还有一行不带类名的说明（「无准确的毕业时间可填写预计毕业时间」）。
      // 一栏里正好有一个带字的 <label>，就只取它的字，说明不算题目。
      if (labelEl.tagName !== "LABEL") {
        const inner = Array.from(labelEl.querySelectorAll("label")).filter((label) => pool.some((segment) => label.contains(segment.node)));
        if (inner.length === 1 && pool.some((segment) => labelEl.contains(segment.node) && !inner[0].contains(segment.node))) labelEl = inner[0];
      }
      const marked = pool.filter((segment) => labelEl.contains(segment.node));
      const text = cleanLabel(joinSegments(usefulSegments(marked, placeholders)), placeholders);
      if (text) return { text, source: "item", labelEl };
      // Moka 会把明确标记的题目（如「姓名」）也用作占位。只保留整段重复的题目，优先取其他可靠题目。
      if (!repeatedTitle) {
        const repeated = cleanLabel(joinSegments(marked));
        const isHint = PLACEHOLDER_PROMPT_PREFIX.test(repeated) || EXAMPLE_PROMPT.test(repeated)
          || PLACEHOLDER_EXAMPLE.test(repeated) || SEARCH_HINT.test(repeated);
        if (repeated && !isHint && placeholders.some(value => cleanLabel(value) === repeated)) {
          repeatedTitle = { text: repeated, source: "item", labelEl };
        }
      }
    }
    if (repeatedTitle) return repeatedTitle;

    const looseBefore = usefulSegments(before, placeholders);
    const loosePool = looseBefore.length ? looseBefore
      : (control.controlKind === "checkbox" ? usefulSegments(segments, placeholders) : []);
    // 单字段区块的标题可能拆成多段。只有整个标题与独立的行名相同时才去重。
    const last = loosePool.at(-1);
    const loose = loosePool.length >= 2 && last.el !== loosePool[0].el && last.text.length <= MAX_LABEL_CHARS
      && cleanLabel(joinSegments(loosePool.slice(0, -1))) === cleanLabel(last.text) ? last.text : joinSegments(loosePool);
    if (loose.length > MAX_LOOSE_TEXT_CHARS) return null;
    const text = cleanLabel(loose, placeholders);
    return text ? { text, source: "item-text", labelEl: null } : null;
  }

  function cellColumn(cell) {
    let column = 0;
    for (let prev = cell.previousElementSibling; prev; prev = prev.previousElementSibling) {
      column += Number(prev.colSpan) || 1;
    }
    return column;
  }

  function cellAtColumn(row, column) {
    let position = 0;
    for (const cell of Array.from(row.cells || [])) {
      const span = Number(cell.colSpan) || 1;
      if (column >= position && column < position + span) return cell;
      position += span;
    }
    return null;
  }

  // 表格布局：同一行紧挨着的前一格，或者表头同一列。
  function tableLabel(control, item, ctx) {
    const cell = control.root.closest("td, th");
    if (!cell || !(cell.contains(item) || item.contains(cell))) return null;
    const placeholders = placeholdersOf(control);
    const prev = cell.previousElementSibling;
    if (prev && !containsBoundary(prev, ctx)) {
      const text = cleanLabel(joinSegments(usefulSegments(textSegments(prev, ctx, new Set()), placeholders)), placeholders);
      if (text) return { text, source: "table", labelEl: prev };
    }
    const row = cell.parentElement;
    const table = cell.closest("table");
    if (!row || !table) return null;
    const headerRow = table.tHead?.rows?.[0]
      || Array.from(table.rows || []).find((candidate) => candidate !== row && candidate.cells.length
        && Array.from(candidate.cells).every((c) => c.tagName === "TH"));
    if (!headerRow || headerRow === row) return null;
    const header = cellAtColumn(headerRow, cellColumn(cell));
    if (!header || containsBoundary(header, ctx)) return null;
    const text = cleanLabel(joinSegments(usefulSegments(textSegments(header, ctx, new Set()), placeholders)), placeholders);
    return text ? { text, source: "table-header", labelEl: header, row } : null;
  }

  // #301 div 画的表格（简道云子表单）：格子按这一行里同类格子的位置，对上表头那一行同一列。
  // 只认类名以 cell 结尾、不在 td / th 里的格子（Element、vxe 这类表格 td 里的 div.cell 归 tableLabel）。
  // 表头那一行在同一个表格容器里（往上最多 4 层）、它或它外层带 head / header 类名（简道云 .subform-head）、
  // 排在这一行前面、和这一行长得不一样（不是另一条明细）、同类格子一样多、里面没有控件。
  // 对不上就不取，免得读错列：题目格和填写格交替的 div 网格、Vant 的 cell 列表都没有表头。
  const CELL_TOKEN = /(?:^|[-_])cell$/i;
  const HEAD_TOKEN = /(?:^|[-_])(?:head|header|thead)(?:$|[-_])/i;
  function gridLabel(control, item, ctx) {
    let cell = null;
    let key = "";
    for (let node = control.root.parentElement, depth = 0; node && node !== ctx.body && depth < 8; node = node.parentElement, depth += 1) {
      key = classTokens(node).find((token) => CELL_TOKEN.test(token)) || "";
      if (key) {
        cell = node;
        break;
      }
    }
    if (!cell || cell.closest("td, th") || !(cell.contains(item) || item.contains(cell))) return null;
    const row = cell.parentElement;
    const cellsOf = (node) => Array.from(node.children).filter((child) => classTokens(child).includes(key));
    const cells = row && attr(row, "class") ? cellsOf(row) : [];
    const column = cells.indexOf(cell);
    if (column < 0) return null;
    for (let scope = row.parentElement, depth = 0; scope && scope !== ctx.body && depth < 4; scope = scope.parentElement, depth += 1) {
      const rows = new Set();
      for (const other of Array.from(scope.getElementsByClassName(key))) {
        const parent = other.parentElement;
        if (parent && parent !== row && !parent.contains(row) && isBefore(parent, row)) rows.add(parent);
      }
      const headed = (candidate) => {
        for (let node = candidate; node && node !== scope; node = node.parentElement) {
          if (classTokens(node).some((token) => HEAD_TOKEN.test(token))) return true;
        }
        return false;
      };
      const header = Array.from(rows).filter((candidate) => !sameShape(candidate, row) && headed(candidate)
        && cellsOf(candidate).length === cells.length && !containsBoundary(candidate, ctx)).pop();
      if (!header) continue;
      const head = cellsOf(header)[column];
      const placeholders = placeholdersOf(control);
      const text = cleanLabel(joinSegments(usefulSegments(textSegments(head, ctx, new Set()), placeholders)), placeholders);
      return text ? { text, source: "table-header", labelEl: head, row } : null;
    }
    return null;
  }

  // #301 一题多框（简道云手机号带短信验证码、分开的省 / 市 / 区）：控件自己的表单项里没有题目时，往上（最多 4 层）
  // 找装着这几个框的题目容器：只装 2–4 个文字框、没有别的控件，题目是排在所有框前面的 label / title 类元素，
  // 框和框之间没有别的题目。每个框按 aria-label 或占位文字取子项，叫「题目 - 子项」。子项重复、或别的框没有子项，就不取。
  // 排第一的框没有子项时，只在别的框都是验证码时把它当成这道题本身（手机号 + 短信验证码）；
  // 区号框（+86）、证件类型旁的号码框这类，第一个框不是题目本身，叫成整道题会把手机号填进区号框。
  const MAX_PART_BOXES = 4;
  const MAX_PART_CHARS = 20;
  const CODE_PART = /验证码|校验码|动态码|captcha|verif|sms|\botp\b/i;
  function isTextBox(el) {
    if (el.tagName === "TEXTAREA") return true;
    const type = inputType(el);
    return el.tagName === "INPUT" && !CHOICE_TYPES.has(type) && !DATE_TYPES.has(type) && type !== "file" && !hasComboSignal(el);
  }

  function partName(el) {
    for (const value of [attr(el, "aria-label"), attr(el, "placeholder")]) {
      if (COMPONENT_ARIA.test(squash(value))) continue;
      const rest = squash(value).replace(/^(?:请(?:输入|选择|填写)|输入|选择|填写)/, "").replace(/[.。…:：]+$/, "").trim();
      if (rest && rest.length <= MAX_PART_CHARS && !isNoiseText(value) && !isNoiseText(rest)) return rest;
    }
    return "";
  }

  function partLabel(control, item, ctx) {
    if (!["text", "textarea"].includes(control.controlKind)) return null;
    const boundaries = boundaryControls(ctx);
    for (let scope = item.parentElement, depth = 0; scope && scope !== ctx.body && depth < 4; scope = scope.parentElement, depth += 1) {
      const boxes = Array.from(scope.querySelectorAll(CONTROL_SELECTOR)).filter((el) => boundaries.has(el));
      if (boxes.length > MAX_PART_BOXES || !boxes.every(isTextBox) || customRadioGroups(ctx).some(({ group }) => scope.contains(group))) return null;
      if (boxes.length < 2) continue;
      const segments = usefulSegments(textSegments(scope, ctx, new Set()), []);
      const before = segments.filter((segment) => isBefore(segment.node, boxes[0]));
      let title = null;
      for (let index = before.length - 1; index >= 0 && !title; index -= 1) {
        const labelEl = labelLikeAncestor(before[index].el, scope);
        if (!labelEl || containsBoundary(labelEl, ctx)) continue;
        const text = cleanLabel(joinSegments(before.filter((segment) => labelEl.contains(segment.node))), []);
        if (text) title = { text, labelEl };
      }
      if (!title) continue;
      // 题目在某个框自己的表单项里：那是这个框单独的题目，别的框是另一道题（只有占位文字的下一行）。
      if (boxes.some((box) => findItem(box, ctx).contains(title.labelEl))) return null;
      // 题目那一块里还有题目以外的字：是「应聘岗位 护士」这类只读的信息行（Vant 的 cell），不是这几个框的题目。
      let block = title.labelEl;
      while (block.parentElement && block.parentElement !== scope) block = block.parentElement;
      if (segments.some((segment) => block.contains(segment.node) && !title.labelEl.contains(segment.node))) return null;
      // 框和框之间又出现题目：是几道题挨在一起，不是一题多框。
      const last = boxes[boxes.length - 1];
      if (segments.some((segment) => isBefore(boxes[0], segment.node) && isBefore(segment.node, last) && labelLikeAncestor(segment.el, scope))) return null;
      const names = boxes.map(partName);
      const named = names.filter(Boolean);
      if (new Set(named).size !== named.length || names.slice(1).some((name) => !name)) return null;
      if (!names[0] && !names.slice(1).every((name) => CODE_PART.test(name))) return null;
      const name = names[boxes.indexOf(control.element)];
      return { text: name ? `${title.text} - ${name}` : title.text, source: "item-part", labelEl: title.labelEl, question: scope };
    }
    return null;
  }

  // #301 一格多个控件（飞书招聘的「区号下拉 + 手机号」「证件类型下拉 + 证件号」、薪资数字 + 单位下拉）：
  // 控件自己的表单项里没有题目，因为同一格里还有别的控件，往上一层就碰到了「别的控件」。
  // 这样的几个控件自己没有任何题目文字（带字的只有控件组件里面显示的已选值、占位文字），
  // 就把它们当成一个整体，从整体往上找题目。整体里只有一个文字框：题目属于它；
  // 其余的下拉是它的前缀或后缀（区号、单位），不单独填，也不重复用同一个题目；证件类型下拉另外成题，见 asksIdType。
  // 整体里有两个以上文字框（手机号 + 验证码）、有单选勾选上传、超过 4 个控件、或者自己带着文字的，不在这里处理。
  function controlCluster(control, ctx) {
    if (control.kind !== "element" || !["text", "custom-select", "select"].includes(control.controlKind)) return null;
    const boundaries = boundaryControls(ctx);
    let box = null;
    for (let node = control.root.parentElement, depth = 0; node && node !== ctx.body && node.tagName !== "HTML" && depth < 6; node = node.parentElement, depth += 1) {
      if (hasForeignControl(node, control.root, ctx)) { box = node; break; }
    }
    if (!box) return null;
    const members = Array.from(box.querySelectorAll(CONTROL_SELECTOR)).filter((el) => boundaries.has(el));
    if (members.length < 2 || members.length > MAX_PART_BOXES) return null;
    if (members.some((el) => CHOICE_TYPES.has(inputType(el)) || inputType(el) === "file")
      || customRadioGroups(ctx).some(({ group }) => box.contains(group))) return null;
    // 组件里面的字（已选值「+86」）不算：往上到整体之间有装着控件的祖先，就是控件组件的一部分。
    const placeholders = members.map((el) => attr(el, "placeholder")).filter(Boolean);
    const inside = (segment) => {
      for (let node = segment.el; node && node !== box; node = node.parentElement) {
        if (containsBoundary(node, ctx)) return true;
      }
      return false;
    };
    const own = usefulSegments(textSegments(box, ctx, new Set()), placeholders).filter((segment) => !inside(segment));
    if (own.length) return null;
    // 各框都有子项名时沿用 partLabel。否则排除下拉里的只读框、role 写在外框上的输入框。
    let texts = members.filter(isTextBox);
    if (texts.length > 1 && !texts.every(partName)) texts = texts.filter((el) => !customSelectRoot(el, ctx));
    if (texts.length === 1) return { box, members, main: texts[0] };
    // #301 中铁「生源地」：省、市、县三个下拉并排，题目只写一次。各取下拉自己的占位（「省级」「请选择市」），
    // 叫「题目 - 省级」；有一个说不出、或说法重复，就不取（同名的三个框会被当成三条重复记录）。
    if (texts.length || !members.every((el) => el.tagName === "SELECT" || hasComboSignal(el))) return null;
    const names = members.map(selectPartName);
    // valid：每个下拉都说得出自己是什么、而且互不相同。扫描时不满足就不取；填写前核对时看控件扫描时记下的名字（clusterPart），见 clusterLabel。
    return { box, members, main: null, names, valid: names.every(Boolean) && new Set(names).size === names.length };
  }

  // 下拉的选项会跟着上一级重新生成（中铁选了省以后，市的提示项从「市级」变成「请选择」）：先看不会变的 name、id，
  // 认得出是省、市、区县就用它；认不出才看提示项。名字变了，填写前核对题目时会当成页面已变化，所以认出的名字要记在控件上（clusterPart）。
  // name、id 按词拆开再对整词（province、cityId、area_code），不按子串：approver 里有 prov、capacity 里有 city、textarea 里有 area 都不算。
  // 中文的省、市、区、县在 name、id 里本来就少见，照旧按字认。
  const REGION_WORDS = [[/^(?:prov|province)$/, "省"], [/^(?:city|cities)$/, "市"], [/^(?:county|district|area|town)$/, "区县"]];
  const REGION_CHARS = [[/省/, "省"], [/市/, "市"], [/区|县/, "区县"]];
  function regionOfNames(own) {
    const words = own.replace(/([a-z\d])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z\d]+/).filter(Boolean);
    const level = REGION_WORDS.find(([pattern]) => words.some((word) => pattern.test(word))) || REGION_CHARS.find(([pattern]) => pattern.test(own));
    return level ? level[1] : "";
  }
  function selectPartName(el) {
    const level = regionOfNames(`${attr(el, "name")} ${attr(el, "id")}`);
    if (level) return level;
    if (el.tagName !== "SELECT") return partName(el);
    const empty = Array.from(el.options || []).find((option) => !String(option.value ?? "").trim());
    const text = squash(empty?.textContent).replace(/^(?:请(?:选择)?|选择)/, "").replace(/[-—.。…:：\s]+$/, "").trim();
    return text && text.length <= MAX_PART_CHARS ? text : "";
  }

  // #718 「证件号码」一题里的证件种类下拉问的是另一件事，不是号码的前缀：当成前缀跳过，证件种类就一直空着，也没有提示。
  // 认法和填写时是同一套（ai-helpers.js 的 inferFieldSemantic）：下拉自己的占位、name、id 提到证件类型，或者题目是证件号码、
  // 原生下拉的选项里有证件名称。占位不只看 placeholder 属性：Element Plus、antd 把提示字画在框里，原生下拉写在空值的选项里。
  // 组件下拉框里已经显示着别的字（飞书默认的「中国 - 居民身份证」、签发国家），是选好的值或别的题：照旧跟着文字框走。
  // 题目自己写着证件类型（「证件类型及号码」）时，只有一个下拉才算数；有几个就分不清说的是哪一个，只看下拉自己。
  const ID_TYPE_PART = "证件类型";
  function asksIdType(control, title, cluster, ctx) {
    const helpers = getHelpers();
    if (!helpers) return false;
    // 独立表单项只补充「证件号码」下拉的提示，别的下拉不读框内文字。
    if (!cluster && helpers.inferFieldSemantic({ inputType: "select", label: title }) !== "id_number") return false;
    const isIdType = (field) => helpers.inferFieldSemantic({ inputType: "select", ...field }) === "id_type";
    const textsOf = (nodes) => nodes.map((node) => squash(node.textContent)).filter((text) => /[\p{L}\p{N}]/u.test(text));
    const el = control.element;
    const options = el.tagName === "SELECT" ? Array.from(el.options || []) : null;
    const hints = textsOf(options ? options.filter((option) => !String(option.value ?? "").trim())
      : [control.root, ...control.root.querySelectorAll("*")].filter((node) => !node.children.length && ctx.isVisible(node)));
    // 独立下拉只有「请选择」时按证件种类试选；推断只给填写用，不改扫描到的占位文字。
    if (!cluster && !el.value && title.includes("证件号")) {
      const prompts = [attr(el, "placeholder"), ...hints].filter(Boolean);
      if (prompts.length && prompts.every(text => /^(?:请?(?:点击)?选择|please select|select|choose)[.。…\s]*$/i.test(text))) {
        control.inferredPlaceholder = ID_TYPE_PART;
      }
    }
    if (!options && hints.some((text) => !isNoiseText(text) && !isIdType({ label: text }))) return false;
    if (!cluster) return hints.some(text => isIdType({ label: text }));
    const label = cluster.members.length > 2 && isIdType({ label: title }) ? "证件号码" : title;
    return isIdType({ label, placeholder: [attr(el, "placeholder"), ...hints].join(" "), name: attr(el, "name"), idAttr: attr(el, "id"),
      options: textsOf(options || []) });
  }

  function clusterHost(control, ctx) {
    const cluster = controlCluster(control, ctx);
    if (!cluster || !cluster.members.some((el) => control.elements.includes(el))) return null;
    let item = cluster.box;
    while (item.parentElement && item.parentElement !== ctx.body && item.parentElement.tagName !== "HTML"
      && !hasForeignControl(item.parentElement, cluster.box, ctx)) item = item.parentElement;
    const whole = { kind: "element", controlKind: "text", element: cluster.main || cluster.members[0], elements: cluster.members, root: cluster.box };
    const found = itemLabel(whole, item, ctx) || tableLabel(whole, item, ctx) || siblingLabel(whole, item, ctx);
    return { cluster, item, found };
  }

  // #785 Fusion Form.Item 会把整项的 <label for> 指到第一个有 id 的子控件（常见是区号前缀下拉）。
  // 该下拉与同一格里唯一的文本/数字输入框构成前缀簇，且主输入框自己没有 <label for> 时，把整项题目让给 clusterLabel。
  function isClusterSharedLabel(control, label, ctx) {
    if (!label || !["custom-select", "select"].includes(control.controlKind)) return false;
    if (control.elements.some((el) => label.contains(el))) return false;
    const host = clusterHost(control, ctx);
    if (!host?.cluster.main || control.elements.includes(host.cluster.main)) return false;
    if (host.cluster.box.contains(label) || host.cluster.main.labels?.length) return false;
    const target = host.found?.labelEl;
    return Boolean(target && (target === label || target.contains(label) || label.contains(target)));
  }

  function clusterLabel(control, ctx) {
    const host = clusterHost(control, ctx);
    if (!host) return null;
    const { cluster, item, found } = host;
    if (cluster.main && !control.elements.includes(cluster.main)) {
      // 选好以后提示字会换成已选的值，所以扫描时认出来的记在控件上（clusterPart），填写前后核对时不重认。
      if (control.clusterPart === ID_TYPE_PART || asksIdType(control, found?.text || "", cluster, ctx)) {
        // 整道题没有题目：和号码框一样只有占位可依，来源按占位算。
        return found ? { ...found, text: `${found.text} - ${ID_TYPE_PART}`, question: item, part: ID_TYPE_PART }
          : { text: ID_TYPE_PART, source: "placeholder", labelEl: null, part: ID_TYPE_PART };
      }
      // 前缀、后缀下拉：认出来、不填，也不算「对不上题目」。
      return { text: "", source: "affix", labelEl: null, affix: true };
    }
    if (!found) return null;
    if (cluster.main) return { ...found, question: item };
    const index = cluster.members.findIndex((el) => control.elements.includes(el));
    if (index < 0) return null;
    // 扫描时认出来的名字就是这个下拉的身份：之后网站重新生成选项、提示项换了说法（「市级」→「请选择」），题目也不变。
    // 没有记下的（这次扫描才第一次认）要求整簇都说得出、互不相同。
    const part = control.clusterPart || (cluster.valid ? cluster.names[index] : "");
    return part ? { ...found, text: `${found.text} - ${part}`, question: item, part } : null;
  }

  // 控件和题目是同一层的兄弟：只看紧挨着的前文，碰到别的控件就停。
  function siblingLabel(control, item, ctx) {
    const placeholders = placeholdersOf(control);
    const pick = (node) => {
      if (node.nodeType === 3) return cleanLabel(node.data, placeholders);
      if (node.nodeType !== 1 || skipTextElement(node, ctx, new Set())) return "";
      if (node.tagName === "LABEL" && placeholders.some(asksDate) && singleDateRoot(control.element, ctx)) return elementText(node, ctx, control, true);
      return cleanLabel(joinSegments(usefulSegments(textSegments(node, ctx, new Set()), placeholders)), placeholders);
    };
    for (let node = item.previousSibling; node; node = node.previousSibling) {
      if (node.nodeType === 1 && containsBoundary(node, ctx)) break;
      const text = pick(node);
      if (text) return { text, source: "sibling", labelEl: node.nodeType === 1 ? node : null };
    }
    if (control.controlKind === "checkbox") {
      for (let node = item.nextSibling; node; node = node.nextSibling) {
        if (node.nodeType === 1 && containsBoundary(node, ctx)) break;
        const text = pick(node);
        if (text) return { text, source: "sibling", labelEl: node.nodeType === 1 ? node : null };
      }
    }
    return null;
  }

  // #301 起止时间这类日期题，题目常常不挨着控件，每个控件自己的表单项里读不到：
  //  · 年、月分开的下拉（占位「年」「月」，原生下拉看提示项）：一组是一个日期，起止就是两组。题目是每组前面的字
  //    （「开始时间」「结束时间」各管一组），或者整块前面的「起止时间」「就读时间」，这时第一组是开始、第二组是结束。
  //    叫「开始时间 - 年份」「起止时间（开始） - 月份」：填写时按题目取一段起止的哪一头（ai-helpers.js 的 spanSide），
  //    「年份」「月份」让没有选项可读的下拉也能只收年或月（ai-worker.js 的 asksPartOnly）。
  //  · 开始、结束两个单独的日期框（占位写着开始时间、结束时间）：题目是两个框前面的「项目时间」「起止时间」，
  //    和区间日期组件一样叫「项目时间（开始）」，记下是哪一头（rangePart）。
  // 范围：从控件往上，只装着这几个日期控件（和「至今」勾选）的最大一层；题目从这一层里控件前面的字找，没有再看这一层前面紧挨着的兄弟。
  // 题目要像在问时间（带时间、日期、起止这类字）：卡片标题「工作经历 1」不能被当成题目、把所在区块抢走。
  const DATE_QUESTION = /时间|日期|年月|起止|期间|时段|\b(?:date|period|time|duration)\b/i;
  // 题目只说了一段起止的一头（「开始时间」）：两头都说了（「开始和结束时间」）、都没说（「起止时间」）的不算。
  // 和填写时取哪一头（ai-helpers.js 的 SPAN_START / SPAN_END）认同一批字：这里当成没说哪一头、加上「（开始）」的题目，
  // 填写时不能又认出另一头（「Graduation date」），不然两头都有，取不出值。
  const START_WORDS = /开始|起始|入学|入职|(?:^|[\s(（【\[:：])起(?=$|[\s)）】\]:：])|\b(?:start|from|begin|enrol|admission)/i;
  const END_WORDS = /结束|截止|终止|毕业|离职|(?:^|[\s(（【\[:：])止(?=$|[\s)）】\]:：])|\b(?:end|until)\b|\bgraduat/i;
  function oneSided(text) {
    return START_WORDS.test(text) !== END_WORDS.test(text);
  }
  // 说了开始、结束里的任意一头（含两头都说了的）。
  function namesEnd(text) {
    return START_WORDS.test(text) || END_WORDS.test(text);
  }

  // 题目是 label / title / 标题类元素里的字，和表单项里明确标出的题目一样可靠（STRONG_SOURCES）；
  // 只是一段普通文字、或拿占位文字当题目的，按松散文字算。
  function dateSource(kind, labelEl) {
    return labelEl && (isLabelLike(labelEl) || isHeadingLike(labelEl)) ? kind : `${kind}-text`;
  }
  const RANGE_SEPARATOR = /^(?:至|到|~|～|-|—|–|―|－|to)$/i;
  // 年、月、日三档：认法、题目里的叫法。
  const DATE_UNITS = [[/^(?:年|年份|year)$/i, "年份"], [/^(?:月|月份|month)$/i, "月份"], [/^(?:日|号|day)$/i, "日"]];
  const MAX_DATE_SCOPE_DEPTH = 8;

  // 只问年、月或日的下拉、框：返回 0（年）、1（月）、2（日），别的返回 -1。
  function dateUnitOf(el) {
    const texts = [attr(el, "placeholder"), attr(el, "aria-label")];
    if (el.tagName === "SELECT") texts.push(Array.from(el.options || []).find((option) => !String(option.value ?? "").trim())?.textContent);
    for (const value of texts) {
      const text = squash(value).replace(/^(?:请(?:选择)?|选择)/, "").replace(/[-—.。…:：\s]+$/, "").trim();
      const unit = DATE_UNITS.findIndex(([pattern]) => pattern.test(text));
      if (unit >= 0) return unit;
    }
    return -1;
  }

  // 「至今」勾选：返回装着它和那两个字的外框（读题目时跳过），别的返回 null。
  function presentToggle(el) {
    if (inputType(el) !== "checkbox") return null;
    const isPresentToggleText = getHelpers()?.isPresentToggleText;
    if (!isPresentToggleText) return null;
    const holder = el.closest("label") || el.labels?.[0] || el.parentElement;
    if (holder && isPresentToggleText(holder.textContent)) return holder;
    // 「至今」只写在勾选自己的 aria-label / title 上（外面没有字，或外框里还有题目）：只跳过勾选本身。
    return [attr(el, "aria-label"), attr(el, "title")].some(isPresentToggleText) ? el : null;
  }

  // 往上找只装着日期和「至今」的最大一层。两个单日期框已有题目时停在该行，避免合并相邻的纯日期条目。
  function dateScope(control, ctx, isMember, pair = false) {
    const boundaries = boundaryControls(ctx);
    let found = null;
    for (let node = control.root.parentElement, depth = 0; node && node !== ctx.body && node.tagName !== "HTML" && depth < MAX_DATE_SCOPE_DEPTH;
      node = node.parentElement, depth += 1) {
      const inside = Array.from(node.querySelectorAll(CONTROL_SELECTOR)).filter((el) => boundaries.has(el));
      const toggles = inside.map(presentToggle);
      if (inside.some((el, index) => !toggles[index] && !found?.members.includes(el) && !isMember(el))) break;
      if (customRadioGroups(ctx).some(({ group }) => node.contains(group))) break;
      found = { node, members: inside.filter((el, index) => !toggles[index]), toggles: toggles.filter(Boolean) };
      if (pair && found.members.length === 2) {
        const lead = textSegments(node, ctx, new Set(found.toggles)).filter(s => isBefore(s.node, found.members[0]) && labelLikeAncestor(s.el, node));
        if (dateQuestion(usefulSegments(lead, []), node)) break;
      }
    }
    return found;
  }

  // 一段字里的题目：最后一段字所在的 label / title 类元素（没有就是它所在的元素）里的字，要像在问时间。连接字「至」「-」不算。
  // 题目本身在问时间：只看末尾括号说明以外的字。「教育背景(按时间倒序,从最高学历填至高中)」是区块标题，不是日期题。
  function asksDate(text) {
    return DATE_QUESTION.test(String(text).replace(/[(（【\[][^()（）【】\[\]]*[)）】\]]$/, ""));
  }

  function dateQuestion(segments, scope) {
    const kept = segments.filter((segment) => !RANGE_SEPARATOR.test(segment.text));
    if (!kept.length) return null;
    const last = kept[kept.length - 1];
    const holder = labelLikeAncestor(last.el, scope) || last.el;
    const text = cleanLabel(joinSegments(kept.filter((segment) => holder.contains(segment.node))));
    if (!text || text.length > MAX_SECTION_CHARS || !asksDate(text)) return null;
    return { text, labelEl: holder === scope ? null : holder };
  }

  // 这一层前面紧挨着的兄弟（Moka 把「起止时间」单独放一行，下面才是两个日期框）。碰到控件、或第一段字不像在问时间就不取。
  function scopeSiblingQuestion(scope, ctx) {
    for (let node = scope.previousSibling; node; node = node.previousSibling) {
      if (node.nodeType === 1 && containsBoundary(node, ctx)) return null;
      const segments = node.nodeType === 3 ? (squash(node.data) ? [{ text: squash(node.data), el: scope.parentElement, node }] : [])
        : node.nodeType === 1 && !skipTextElement(node, ctx, new Set()) ? usefulSegments(textSegments(node, ctx, new Set()), []) : [];
      if (!segments.length) continue;
      const text = cleanLabel(joinSegments(segments));
      return text && text.length <= MAX_SECTION_CHARS && asksDate(text) ? { text, labelEl: node.nodeType === 1 ? node : null } : null;
    }
    return null;
  }

  function unitRoot(el, ctx) {
    return el.tagName === "SELECT" ? el : customSelectRoot(el, ctx) || el;
  }

  // 扫描结果里每个年月下拉认出的那一组（页面节点）：按交出去的控件对象存在这里，不放在控件对象上，
  // 字段描述、消息、报告怎么拼都碰不到它。只给填写前核对（isBindingCurrent）用，控件对象没人引用了就跟着回收。
  const DATE_GROUPS = new WeakMap();
  // 起止日期的题目没写进字段名时（两头都说了的「入学至毕业时间」改叫「开始时间」「结束时间」，或改用占位），
  // 原来的题目记在这里，同样只给填写前核对和重画后找回用：题目换了，字段名一样也不认。
  const DATE_QUESTIONS = new WeakMap();
  // 同一组的几个下拉之间只能有单位、连接字（「[年]年[月]月」，一段字里也可能是「年 /」）：夹着别的字，是挨在一起的几道题。
  const UNIT_TEXT = /^(?:[年月日号]|至|到|~|～|-|—|–|\/|／|\.)(?:\s*(?:[年月日号]|至|到|~|～|-|—|–|\/|／|\.))*$/;

  // 年、月分开的下拉。扫描时记下这一层、几个下拉和各自是年还是月（dateGroup）：有的下拉选好值以后占位文字就没了，
  // 填写前核对时按记下的认，只要这一层里还是这几个下拉；题目文字照样重读。
  function dateUnitLabel(control, ctx) {
    if (control.kind !== "element" || !["select", "custom-select", "text"].includes(control.controlKind)) return null;
    let scope, roots, units, toggles;
    const recorded = DATE_GROUPS.get(control);
    if (recorded) {
      if (!recorded.scope?.isConnected || !recorded.scope.contains(control.root)) return null;
      const boundaries = boundaryControls(ctx);
      const inside = Array.from(recorded.scope.querySelectorAll(CONTROL_SELECTOR)).filter((el) => boundaries.has(el));
      toggles = inside.map(presentToggle).filter(Boolean);
      const now = [...new Set(inside.filter((el) => !presentToggle(el)).map((el) => unitRoot(el, ctx)))];
      if (now.length !== recorded.roots.length || now.some((root, index) => root !== recorded.roots[index])) return null;
      // 选好值以后占位可能没了（读不出单位）照样认；读得出、却和记下的不是同一个单位，就不是原来那一组了。
      const unitNow = (root) => inside.filter((el) => root === el || root.contains(el)).map(dateUnitOf).find((unit) => unit >= 0);
      if (now.some((root, index) => { const unit = unitNow(root); return unit !== undefined && unit !== recorded.units[index]; })) return null;
      ({ scope, roots, units } = recorded);
    } else {
      if (!control.elements.some((el) => dateUnitOf(el) >= 0)) return null;
      const found = dateScope(control, ctx, (el) => dateUnitOf(el) >= 0);
      if (!found) return null;
      scope = found.node;
      toggles = found.toggles;
      roots = [...new Set(found.members.map((el) => unitRoot(el, ctx)))];
      units = roots.map((root) => found.members.filter((el) => root === el || root.contains(el)).map(dateUnitOf).find((unit) => unit >= 0));
    }
    const index = roots.indexOf(control.root);
    if (index < 0 || roots.length < 2) return null;
    // 按年、月、日的顺序分组：又从年（或不比上一个更细的）开始就是下一组。最多两组（开始、结束），两组要一样。
    const groups = [];
    units.forEach((unit, at) => {
      const current = groups[groups.length - 1];
      if (!current || unit <= units[current[current.length - 1]]) groups.push([at]);
      else current.push(at);
    });
    if (groups.length > 2 || (groups.length === 2 && groups[0].map((at) => units[at]).join() !== groups[1].map((at) => units[at]).join())) return null;
    const skip = [...roots, ...toggles];
    const first = (group) => roots[groups[group][0]];
    const last = (group) => roots[groups[group][groups[group].length - 1]];
    const segments = usefulSegments(textSegments(scope, ctx, new Set(skip)), []);
    if (groups.some((list, at) => segments.some((segment) => isBefore(first(at), segment.node) && isBefore(segment.node, last(at))
      && !UNIT_TEXT.test(segment.text)))) return null;
    const lead = segments.filter((segment) => isBefore(segment.node, first(0)));
    const mid = groups.length === 2 ? segments.filter((segment) => isBefore(last(0), segment.node) && isBefore(segment.node, first(1))) : [];
    const group = groups.findIndex((list) => list.includes(index));
    // 两组中间除了连接字、单位字还有别的字：要么是第二组自己的题目（「结束时间」），要么是另一道题
    // （「到岗时间 年 月 实习时长 年 月」）。两组各有像时间的题目才各用各的，不然两组都不在这里取。
    const midText = mid.filter((segment) => !RANGE_SEPARATOR.test(segment.text) && !UNIT_TEXT.test(segment.text));
    const own = midText.length ? [dateQuestion(lead, scope), dateQuestion(mid, scope)] : [];
    if (midText.length && !(own[0] && own[1])) return null;
    let question = own.length ? own[group] : null;
    let side = "";
    let questionText = "";
    if (!question) {
      question = dateQuestion(lead, scope) || scopeSiblingQuestion(scope, ctx);
      // 只有一组年月、后面是「至今」勾选（结束那头只能勾至今）：这一组是开始。题目说了哪一头的照旧用题目。
      if (groups.length === 1 && toggles.length && question && !namesEnd(question.text)) side = "开始";
      if (groups.length === 2 && question) {
        // 两组共用的题目只说了一头（「开始时间」年 月 至 年 月）：结束那组说不清是什么，两组都不在这里取。
        if (oneSided(question.text)) return null;
        side = group === 0 ? "开始" : "结束";
        // 两头都说了（「开始和结束时间」「入学至毕业时间」）：再加「（结束）」，题目里开始、结束都有，填写时（spanSide）
        // 取不出哪一头。这两组就叫「开始时间」「结束时间」；题目元素照样认领，不当区块标题。
        // 原来的题目另外记下（questionText），填写前核对时题目换了（「合同开始和结束时间」变成「培训……」）就不认。
        if (namesEnd(question.text)) {
          questionText = question.text;
          question = { ...question, text: `${side}时间` };
          side = "";
        }
      }
    }
    if (!question) return null;
    return { text: `${question.text}${side ? `（${side}）` : ""} - ${DATE_UNITS[units[index]][1]}`, source: dateSource("date-part", question.labelEl),
      labelEl: question.labelEl, question: scope, dateGroup: { scope, roots, units }, questionText };
  }

  // 单个日期框（不是区间组件的一半）：返回组件根，别的返回 null。
  function singleDateRoot(el, ctx) {
    if (el.tagName !== "INPUT") return null;
    if (DATE_TYPES.has(inputType(el))) return el;
    // AntD 3 单日期仍按下拉填写，只有识别起止题目时把它当作日期框。
    const root = datePickerRoot(el, ctx, true);
    if (!root || pickerTypeOf(root, ctx) === "period") return null;
    const boundaries = boundaryControls(ctx);
    return Array.from(root.querySelectorAll("input")).filter((input) => boundaries.has(input)).length === 1 ? root : null;
  }

  function pickerSide(el) {
    const hint = `${attr(el, "placeholder")} ${attr(el, "aria-label")}`;
    if (/开始|起始|\b(?:start|from)\b/i.test(hint)) return "开始";
    if (/结束|截止|\b(?:end|to)\b/i.test(hint)) return "结束";
    return "";
  }

  // 题目问的是一段时间（「起止时间」「在校时间」「实习时间」「项目时间」），不是某一天（「出生日期」「到岗时间」「可面试日期」）。
  const SPAN_QUESTION = /起止|起讫|始末|期间|时段|时间段|区间|(?:在校|在读|就读|学习|实习|工作|任职|在职|项目|服役|培训|活动|经历)(?:时间|日期|年月)|\b(?:period|duration)\b/i;
  const SHORT_DATE_QUESTION = /^(?:时间|日期|年月)$/;
  const EXPERIENCE_SECTION = /^(?:添加|新增|编辑|修改)?(?:工作|任职|实习|实习[/／及与]工作|工作[/／及与]实习|教育|在校|校园|项目|培训|社会实践)(?:经历|经验|背景)?(?:[-－_]?\d+)?$/;
  // 日期框是哪一种：AntD 的 mode 属性或 Element 的 el-date-editor--month、--date、--time 这类修饰类名。
  const PICKER_MODE = /--(?:dates?|datetime|time|time-select|months?|years?|week|quarter)$/i;
  function pickerMode(root) {
    return [attr(root, "mode").toLowerCase(), ...classTokens(root).filter(token => PICKER_MODE.test(token)).sort()].filter(Boolean).join(" ");
  }

  // 按位置认出哪一头的起止两个日期框（#698）：填写前核对时照样按位置重新认，不拿记下的哪一头兜底。
  // 和 DATE_QUESTIONS 一样按交出去的控件对象记，不放在控件对象上。
  const POSITIONAL_PAIRS = new WeakSet();

  // #698 两个框的占位都不说哪一头（Element 默认的「选择日期」）时，下面几条都成立才按位置认第一个是开始、第二个是结束：
  //  · 题目问的是一段时间、又不说哪一头，或是经历区块里的「时间」「日期」「年月」（#709）；
  //  · 两个框是同一种：同一种输入、同一种日期框，占位一样（选好值后占位没了的那个不比）。日期框配时间框的「活动时间」不算；
  //  · 框自己的占位、aria-label、name、id 不说另一头：填写时这几样和题目一起读（ai-helpers.js 的 questionHint），
  //    两个框占位都是「入学日期」时，第二个就成了「起止时间（结束） 入学日期」，两头都有，取不出值。
  function positionalPairScope(control, found, roots, question, ctx) {
    if (!question || namesEnd(question.text)) return null;
    const [first, second] = found.members;
    if (pickerSide(first) || pickerSide(second)) return null;
    const hint = (el) => ["placeholder", "aria-label", "name", "id"].map((name) => attr(el, name)).join(" ");
    if (END_WORDS.test(hint(first)) || START_WORDS.test(hint(second))) return null;
    const [one, two] = [attr(first, "placeholder"), attr(second, "placeholder")];
    if (inputType(first) !== inputType(second) || pickerMode(roots[0]) !== pickerMode(roots[1]) || (one && two && one !== two)) return null;
    if (SPAN_QUESTION.test(question.text)) return found.node;

    // #709 短题目本身看不出起止。初次配对要求占位相同或都没有，核对时允许选好值的一头丢了占位。
    if (!SHORT_DATE_QUESTION.test(question.text) || (one !== two && !POSITIONAL_PAIRS.has(control))) return null;
    // 只有这两格时 dateScope 可能连区块标题也包进去了。两格都从第一格往外找区块，跳过它们共用的题目。
    const section = findSection({ question: roots[0] }, ctx, new Set([question.labelEl])).text;
    return EXPERIENCE_SECTION.test(recordSection({ section })) ? roots[0] : null;
  }

  // 开始、结束两个单独的日期框。填写前核对时（控件上已经记着是哪一头）占位文字没了的那一个按位置算。
  function datePairLabel(control, ctx) {
    if (control.kind !== "element" || !["date-picker", "date", "custom-select"].includes(control.controlKind)) return null;
    if (singleDateRoot(control.element, ctx) !== control.root) return null;
    const found = dateScope(control, ctx, el => singleDateRoot(el, ctx), true);
    if (!found || found.members.length !== 2) return null;
    const roots = found.members.map(el => singleDateRoot(el, ctx));
    const index = roots.indexOf(control.root);
    if (index < 0 || roots[0] === roots[1]) return null;
    const segments = usefulSegments(textSegments(found.node, ctx, new Set([...roots, ...found.toggles])), []);
    const question = dateQuestion(segments.filter(s => isBefore(s.node, roots[0])), found.node) || scopeSiblingQuestion(found.node, ctx);
    const sides = found.members.map(pickerSide);
    // 两框之间不能出现另一道题。两端的行内文字重复各自的起止占位时仍是同一道题。
    const repeatsSides = sides[0] && sides[1] && question?.text === attr(found.members[0], "placeholder");
    if (segments.some(s => isBefore(roots[0], s.node) && isBefore(s.node, roots[1]) && !RANGE_SEPARATOR.test(s.text)
      && !(repeatsSides && !labelLikeAncestor(s.el, found.node) && s.text === attr(found.members[1], "placeholder")))) return null;
    const pairScope = positionalPairScope(control, found, roots, question, ctx);
    if (pairScope) {
      sides[0] = "开始";
      sides[1] = "结束";
    } else if (control.rangePart && !POSITIONAL_PAIRS.has(control)) {
      // 占位说过是哪一头、选好值后占位没了：按记下的哪一头认。
      sides.forEach((side, at) => { if (!side) sides[at] = at === 0 ? "开始" : "结束"; });
    }
    if (sides[0] !== "开始" || sides[1] !== "结束" || (control.rangePart && control.rangePart !== sides[index])) return null;
    // 只有「项目时间」「起止时间」这类不说哪一头的才两格共用，题目后面加「（开始）」「（结束）」。
    if (question && !namesEnd(question.text)) {
      return { text: question.text, source: dateSource("date-range", question.labelEl), labelEl: question.labelEl, question: pairScope || found.node,
        rangePart: sides[index], byPosition: Boolean(pairScope) };
    }
    // 题目说了开始或结束：再加「（结束）」，题目里两头都有，填写时（spanSide）取不出哪一头。题目元素照样认领（labelEl），
    // 不让它被当成后面字段的区块标题；原来的题目另外记下（questionText），填写前核对时题目换了就不认。
    const anchor = question ? { labelEl: question.labelEl, questionText: question.text } : { labelEl: null };
    // 两头都说了（「开始和结束时间」「入学至毕业时间」）：和年月下拉一样，两格叫「开始时间」「结束时间」。
    if (question && !oneSided(question.text)) {
      return { ...anchor, text: `${sides[index]}时间`, source: dateSource("date-range", question.labelEl), question: found.node, rangePart: sides[index], sideInText: true };
    }
    // 只说了一头（「开始时间 [框] 至 结束时间 [框]」），或前面没有题目：占位「开始时间」「结束时间」本身说得清，就用它当题目，
    // 好让这两格跟着所在经历分组。题目里已经说了是哪一头（sideInText），不再加「（开始）」。照样记下 rangePart：
    // 选好值后占位文字没了，填写前核对时按位置认出是哪一头，题目用扫描时记下的。
    const placeholder = cleanLabel(squash(attr(control.element, "placeholder")).replace(PLACEHOLDER_PROMPT_PREFIX, ""));
    const own = placeholder || (control.rangePart && control.rangeInLabel ? control.label : "");
    return own && DATE_QUESTION.test(own)
      ? { ...anchor, text: own, source: "date-range-text", question: found.node, rangePart: sides[index], sideInText: true } : null;
  }

  // 占位文字只用来判断能不能填，不当字段名，也不进「加到我的信息」。
  function placeholderHint(control) {
    for (const value of placeholdersOf(control)) {
      const rest = squash(value).replace(PLACEHOLDER_PROMPT_PREFIX, "").replace(/[.。…:：]+$/, "").trim();
      if (rest.length >= 2 && !isNoiseText(value)) return { text: "", source: "placeholder", labelEl: null };
    }
    return null;
  }

  function mixedRadioLabel(control, ctx) {
    const first = control.elements[0];
    const boundaries = boundaryControls(ctx);
    const members = new Set(control.elements);
    let fence = null;
    for (const el of control.root.querySelectorAll(CONTROL_SELECTOR)) {
      if (boundaries.has(el) && !members.has(el) && isBefore(el, first)) fence = el;
    }
    const placeholders = placeholdersOf(control);
    const pool = usefulSegments(textSegments(control.root, ctx, optionLabelElements(control)), placeholders)
      .filter((segment) => isBefore(segment.node, first) && (!fence || isBefore(fence, segment.node)));
    if (!pool.length) return null;
    const nearest = labelLikeAncestor(pool[pool.length - 1].el, control.root);
    const text = cleanLabel(joinSegments(nearest ? pool.filter((segment) => nearest.contains(segment.node)) : pool), placeholders);
    return text ? { text, source: nearest ? "item" : "item-text", labelEl: nearest } : null;
  }

  function resolveLabel(control, item, ctx) {
    if (control.mixed) {
      return explicitLabel(control, ctx) || mixedRadioLabel(control, ctx) || { text: "", source: "none", labelEl: null };
    }
    return explicitLabel(control, ctx)
      || bossLabel(control, item, ctx)
      || itemLabel(control, item, ctx)
      || dateUnitLabel(control, ctx)
      || datePairLabel(control, ctx)
      || tableLabel(control, item, ctx)
      || gridLabel(control, item, ctx)
      || siblingLabel(control, item, ctx)
      || partLabel(control, item, ctx)
      || clusterLabel(control, ctx)
      || placeholderHint(control)
      || { text: "", source: "none", labelEl: null };
  }

  // 把读到的题目记到控件上。起止两个日期框的题目带着是哪一头（rangePart），题目后面加「（开始）」「（结束）」，和区间日期组件一样。
  function applyResolved(control, resolved) {
    if (resolved.rangePart) control.rangePart = resolved.rangePart;
    control.rangeInLabel = Boolean(resolved.sideInText);
    control.label = resolved.text && control.rangePart && !control.rangeInLabel ? `${resolved.text}（${control.rangePart}）` : resolved.text;
    control.labelSource = resolved.source;
    control.labelEl = resolved.labelEl;
    control.tableRow = resolved.row || null;
    control.question = resolved.question || null;
    control.clusterPart = resolved.part || "";
    // 认出的那一组只记在 DATE_GROUPS 里，控件对象上不放（交出去的控件、大纲条目都不带它）。
    if (resolved.dateGroup) DATE_GROUPS.set(control, resolved.dateGroup);
    else DATE_GROUPS.delete(control);
    if (resolved.questionText) DATE_QUESTIONS.set(control, resolved.questionText);
    else DATE_QUESTIONS.delete(control);
    if (resolved.byPosition) POSITIONAL_PAIRS.add(control);
    else POSITIONAL_PAIRS.delete(control);
    return resolved;
  }

  // date-part、date-range：年月分开的下拉、开始结束两个日期框，题目是 label / 标题类元素里的字（见 dateSource）。
  // 以前这类题目经一题多框（clusterLabel）读到时来源是 item，照样算可靠，不因为换了读法被当成表单外的控件。
  const STRONG_SOURCES = new Set(["explicit", "item", "table", "table-header", "date-part", "date-range"]);
  const OFFERABLE_SOURCES = new Set(["explicit", "item", "item-text", "table", "table-header", "sibling"]);
  // #408 判断「控件一个都没读出来」时不算数的跳过原因：读出错，以及本来就不填的页头、站内搜索、表单外和文件框。
  const UNREADABLE_REASONS = new Set(["scanError", "pageChrome", "siteSearch", "outsideForm", "file"]);

  // --- 区块与重复条目 ---------------------------------------------------------

  // 所属区块：从字段所在的表单项往外一层层找。
  // 1) 标签或 class 明说是标题的（h1–h6、legend、class 带 title/header 等词）：前面装着控件的兄弟跳过，继续往前找。
  // 2) 标题行只有自动生成的 class（北森的 sc-xxxx）：只在“装着一组字段”的容器前面，
  //    取紧挨着的那几行纯文字里最上面一行——标题在上，说明文字在下。单个字段旁边的纯文字不算区块标题。
  function findSection(control, ctx, claimed) {
    // 一题多框的框按整道题找区块：同一题里的另一个框不算别的字段。
    const start = control.question || control.item;
    const own = control.question || control.root;
    // 有年份的普通标题仍可用；只有找到外层经历标题时才跳过疑似展示卡片。
    let depth = 0, fallback;
    const useHeading = (text, el) => {
      if (!text) return false;
      if (experienceHeading(recordSection({ section: text })) || !fallback && !viewCardText(el, ctx)) return true;
      fallback ||= { text, root: el.parentElement };
      return false;
    };
    for (let node = start; node && node !== ctx.body && node.tagName !== "HTML" && depth < 14; node = node.parentElement, depth += 1) {
      if (node.tagName === "FIELDSET" && node !== start) {
        const legend = node.querySelector("legend");
        const text = legend && !claimed.has(legend) ? headingText(legend, ctx, control) : "";
        if (text) return { text, root: node };
      }
      for (let prev = node.previousElementSibling; prev; prev = prev.previousElementSibling) {
        if (!ctx.isVisible(prev) || containsBoundary(prev, ctx) || claimed.has(prev)) continue;
        if (Array.from(claimed).some((el) => el && prev.contains(el))) continue;
        const heading = isHeadingLike(prev) ? prev : prev.querySelector("h1, h2, h3, h4, h5, h6, legend, [role='heading']");
        if (!heading) continue;
        const text = headingText(heading, ctx, control);
        if (useHeading(text, prev)) return { text, root: node.parentElement };
      }
      if (!hasForeignControl(node, own, ctx)) continue;
      const run = [];
      for (let prev = node.previousElementSibling; prev; prev = prev.previousElementSibling) {
        // 已经当了别的字段题目的（比如表头那一行）不是区块标题。
        if (!ctx.isVisible(prev) || claimed.has(prev) || Array.from(claimed).some((el) => el && prev.contains(el))) continue;
        if (containsBoundary(prev, ctx)) {
          // 前面一条结构相同的重复条目：跳过它，接着找它前面的标题。
          if (sameShape(prev, node)) continue;
          break;
        }
        run.push(prev);
        // 带字的分割线是这一块的开头，再往前的字属于上一块。只取它的题目（简道云的 .field-name / .sep-label），
        // 不带下面的说明（#301 简道云没写题目的子表单前面是【工作经历】分割线，带一段长说明；
        // 再往前是下面没有题的「规培经历」分割线，原来取最上面一行会归到「规培经历」）。
        if (hasDivider(prev)) {
          const title = [prev, ...prev.querySelectorAll("*")].find((el) => isLabelLike(el) && headingText(el, ctx, control));
          const text = headingText(title || prev, ctx, control);
          if (text) return { text, root: node.parentElement };
        }
      }
      for (const candidate of run.reverse()) {
        const text = headingText(candidate, ctx, control);
        if (useHeading(text, candidate)) return { text, root: node.parentElement };
      }
    }
    return fallback || { text: "", root: null };
  }

  function sameShape(a, b) {
    const cls = attr(a, "class");
    return Boolean(cls) && a.tagName === b.tagName && cls === attr(b, "class");
  }

  const WORK_TITLE_SECTION = /^(?:(?:工作|任职|实习)(?:经历|经验)?|employment|workexperience|internships?)\d*$/;
  const WORK_TITLE_COMPANY = /^(?:(?:实习|工作|任职)?(?:公司|单位|机构)(?:名称)?|雇主|employer|company(?:name)?)$/;
  const WORK_TITLE_POSITION = /^(?:(?:实习|工作|担任)?(?:职位|岗位|职务|角色)(?:名称)?|jobtitle|position|role)$/;
  const RECORD_SECTION = /^(?:家庭(?:主要)?成员(?:信息|情况)?|家属(?:信息|情况)?|familymembers?|(?:教育|工作|任职|实习|实习[/／及与]工作|工作[/／及与]实习|项目)(?:经历|经验|背景)|(?:work|project|education)experience|internships?)$/;
  const RECORD_CLASS = /(?:^|[-_\s])(?:row|record|entry|card|item)(?:$|[-_\s])/i;
  const FORM_ITEM_CLASS = /(?:^|[-_\s])(?:form|field)[-_]?item(?:$|[-_\s])/i;

  const experienceHeading = key => !/^(?:家|family)/.test(key) && (RECORD_SECTION.test(key) || /^(?:education|work|projects?)$/.test(key));
  function viewCardText(node, ctx) {
    const segments = textSegments(node, ctx, new Set());
    const text = joinSegments(segments);
    const key = normalizeKey(text).replace(/(?:编辑|修改|删除)+$/, "");
    // 带删除按钮的「教育经历 1」仍是条目标题，保留它自己的分组。
    if (!key || ADD_ENTRY.test(key) || experienceHeading(recordSection({ section: key.replace(/\d+$/, "") }))) return "";
    if (/^[*＊\s]*(?:请|提示|注意|说明|备注|例如|如\s*[:：]|tips?\b|note\b|please\b)/i.test(text)) return "";
    const action = Array.from(node.querySelectorAll("button,a,[role=button],[onclick],span,i,div"))
      .some(el => /^(?:编辑|修改|删除)$/.test(squash(el.textContent) || attr(el, "aria-label")) && ctx.isVisible(el));
    if (key.length + (action ? 2 : 0) < 6) return "";
    const form = "input,select,textarea";
    const hiddenForm = el => el && !ctx.isVisible(el) && (el.matches(form) || el.querySelector(form));
    // 单个年份也可能是填写说明。只认起止区间，或单列、紧跟学历的年份。
    const period = /(?:19|20)\d{2}(?:[./年-]\d{1,2}(?:[./月-]\d{1,2}日?)?)?[年月]?(?:[-–—~～至到/](?:19|20)\d{2}|[-–—~～/]?(?:至今|present))/.test(key);
    const last = segments.at(-1);
    const yearColumn = /^(?:19|20)\d{2}年?$/.test(last.text)
      && segments.some(({ el }) => el !== last.el && !el.contains(last.el) && !last.el.contains(el));
    const degreeYear = /(?:大专|专科|本科|学士|硕士|博士)[\s|｜·]+(?:19|20)\d{2}年?$/.test(text);
    return action || period || yearColumn || degreeYear || Array.from(node.querySelectorAll(form)).some(input => !ctx.isVisible(input))
      || hiddenForm(node.nextElementSibling) || hiddenForm(node.previousElementSibling) ? text : "";
  }

  // 展示文字只留在按区块根节点索引的本地 Map，控件、字段描述和诊断均不带它。
  function collectSingleCardViewContext(controls, ctx, viewRoots) {
    const sections = new Map(), contexts = new Map();
    for (const control of controls) {
      const root = control.sectionRoot;
      if (!root || !experienceHeading(recordSection(control))) continue;
      if (!sections.has(root)) sections.set(root, []);
      sections.get(root).push(control);
    }
    for (const [root, list] of sections) {
      const section = list[0].section;
      if (list.some(c => c.recordIndex || c.section !== section) || new Set(list.map(c => normalizeKey(c.label))).size !== list.length) continue;
      const edit = lowestCommonAncestor(list.map(c => c.root));
      if (!edit || edit === root || !root.contains(edit)) continue;
      const visit = node => {
        if (node === edit || !ctx.isVisible(node) || ctx.excluded(node)) return [];
        if (node.contains(edit)) return Array.from(node.children).flatMap(visit);
        if (containsBoundary(node, ctx)) return [];
        const text = viewCardText(node, ctx);
        if (!text) return [];
        // 多张卡片共用一层列表容器时分开数；一张卡片里的日期、操作栏不重复计数。
        const nested = Array.from(node.children).flatMap(visit);
        return nested.length > 1 && nested.every(card => /[a-z\u4e00-\u9fff]/i.test(card.text)) ? nested : [{ node, text }];
      };
      const cards = Array.from(root.children).flatMap(visit).map(({ node, text }) => {
        viewRoots?.add(node);
        return { text, beforeEditCard: isBefore(node, edit) };
      });
      if (cards.length) contexts.set(root, { section, cards, priorCount: cards.filter(card => card.beforeEditCard).length });
    }
    return contexts;
  }

  // 同一真实条目里的字段共用条目号。每道题各自数第几次出现，会让缺「职位」或「联系电话」的那一行把后面的字段错位。
  function markRecordRows(controls) {
    const containers = new Map();
    for (const control of controls) {
      const section = recordSection(control);
      if (!control.sectionRoot || !RECORD_SECTION.test(section)) continue;
      for (let row = control.root.parentElement; row && row !== control.sectionRoot; row = row.parentElement) {
        const cls = attr(row, "class");
        if (row.tagName !== "TR" && (!RECORD_CLASS.test(cls) || FORM_ITEM_CLASS.test(cls))) continue;
        const parent = row.parentElement;
        if (!containers.has(parent)) containers.set(parent, new Map());
        const shapes = containers.get(parent);
        const shape = JSON.stringify([section, row.tagName, cls]);
        if (!shapes.has(shape)) shapes.set(shape, new Map());
        const rows = shapes.get(shape);
        if (!rows.has(row)) rows.set(row, []);
        rows.get(row).push(control);
      }
    }
    const assigned = new Map();
    for (const [parent, shapes] of containers) {
      for (const rows of shapes.values()) {
        if (rows.size < 2) continue;
        const ordered = Array.from(parent.children).filter(row => rows.has(row));
        if (ordered.length < 2) continue;
        const rowLabels = ordered.map(row => new Set(rows.get(row).map(field => normalizeKey(field.label)).filter(Boolean)));
        if (!rowLabels.some(labels => labels.size > 1)) continue;
        const adjacentShared = rowLabels.every((labels, index) => index === 0
          || [...labels].some(label => rowLabels[index - 1].has(label)));
        if (!adjacentShared) continue;
        ordered.forEach((row, index) => rows.get(row).forEach(control => {
          // 同时认出了内外两层时，选离字段更近的条目。
          const other = assigned.get(control);
          if (other && !other.contains(row)) return;
          control.recordIndex = index + 1;
          assigned.set(control, row);
        }));
      }
    }
  }

  // 区块标题后面带的括号说明（「教育背景(按时间倒序,从最高学历填至高中)」）不影响认是哪类经历。
  function recordSection(control) {
    return normalizeKey(control.section).replace(/[(（【\[][^()（）【】\[\]]*[)）】\]]$/, "");
  }

  // #301 表格里一行一个字段（学历、毕业院校……一行一题，几段经历依次往下排）：按行认不出条目（markRecordRows 要一行里有几道题）。
  // 同一区块里的字段都各占表格的一行（tr 里只有它一题），按页面顺序题目一轮一轮重复（每轮至少两题、至少两轮、
  // 每轮题目和顺序都一样）时，一轮就是一条。有的条目少一题、顺序不同的不认，照旧只按题目各自数第几次出现（repeatIndex）。
  // 不是表格行的（div 块里两三题一排，#581）不按题目顺序猜条目：那里的条目号只认实际的行容器。区块里已经按行认出条目的不再管。
  function markRecordRuns(controls) {
    const rowOf = (control) => control.root.closest("tr");
    const perRow = new Map();
    for (const control of controls) {
      const row = rowOf(control);
      if (row) perRow.set(row, (perRow.get(row) || 0) + 1);
    }
    const sections = new Map();
    for (const control of controls) {
      if (!control.sectionRoot || !control.label || !RECORD_SECTION.test(recordSection(control))) continue;
      if (!sections.has(control.sectionRoot)) sections.set(control.sectionRoot, new Map());
      const byText = sections.get(control.sectionRoot);
      if (!byText.has(control.section)) byText.set(control.section, []);
      byText.get(control.section).push(control);
    }
    for (const byText of sections.values()) {
      for (const list of byText.values()) {
        if (list.some((control) => control.recordIndex)) continue;
        if (!list.every((control) => perRow.get(rowOf(control)) === 1 && control.sectionRoot.contains(rowOf(control)))) continue;
        const keys = list.map((control) => normalizeKey(control.label));
        const width = keys.indexOf(keys[0], 1);
        if (width < 2 || keys.length % width !== 0 || new Set(keys.slice(0, width)).size !== width) continue;
        if (!keys.every((key, index) => key === keys[index % width])) continue;
        list.forEach((control, index) => { control.recordIndex = Math.floor(index / width) + 1; });
      }
    }
  }

  function markWorkTitleRows(controls) {
    const scopes = new Map();
    for (const control of controls) {
      if (control.controlKind !== "text" || !control.sectionRoot || !STRONG_SOURCES.has(control.labelSource)) continue;
      const section = normalizeKey(control.section);
      if (!WORK_TITLE_SECTION.test(section)) continue;
      const label = normalizeKey(control.label);
      const role = WORK_TITLE_COMPANY.test(label) ? "company" : WORK_TITLE_POSITION.test(label) ? "position" : "";
      if (!role) continue;
      if (!scopes.has(control.sectionRoot)) scopes.set(control.sectionRoot, []);
      scopes.get(control.sectionRoot).push({ control, section, role });
    }
    for (const [scope, fields] of scopes) {
      for (const { control: position, role, section } of fields) {
        if (role !== "position") continue;
        for (let row = position.root.parentElement; row && scope.contains(row); row = row.parentElement) {
          const inside = fields.filter(field => row.contains(field.control.root));
          const positions = inside.filter(field => field.role === "position");
          const companies = inside.filter(field => field.role === "company");
          if (positions.length > 1 || companies.length > 1) break;
          if (companies.length !== 1 || companies[0].section !== section) continue;
          // 只有同一个实际行容器才配对。按题目各自计的 repeatIndex 遇到缺字段的条目会错位。
          const explicit = row.matches("tr, [role='row']") || (row === scope && row.tagName === "FIELDSET" && /\d$/.test(section));
          const repeated = row !== scope && Array.from(row.parentElement.children).some(other => other !== row
            && sameShape(row, other) && fields.some(field => field.section === section && other.contains(field.control.root)));
          if (!explicit && !repeated) continue;
          const company = companies[0].control;
          position.workTitleRow = row;
          position.workTitleRole = "position";
          company.workTitleRow = row;
          company.workTitleRole = "company";
          break;
        }
      }
    }
  }

  // 分割线：<hr>，或类名以 separator / divider 结尾（简道云 .fx-form-separator、Element / antd 的 divider）。
  const DIVIDER_TOKEN = /(?:^|[-_])(?:separator|divider)$/i;
  function hasDivider(el) {
    return [el, ...el.querySelectorAll("*")].some((node) => node.tagName === "HR" || classTokens(node).some((token) => DIVIDER_TOKEN.test(token)));
  }

  // 区块里有「添加」「新增」这类按钮：能加多条，是经历类列表。
  const ADD_ENTRY = /^[+＋]?\s*(?:添加|新增|增加|继续添加|再添加)[\u4e00-\u9fa5/／]{0,10}$/;
  function hasAddEntry(root, ctx) {
    if (!root) return false;
    if (!ctx.addEntry) ctx.addEntry = new Map();
    if (!ctx.addEntry.has(root)) {
      const walker = (ctx.doc.createTreeWalker ? ctx.doc : root.ownerDocument).createTreeWalker(root, 4);
      let found = false;
      for (let node = walker.nextNode(); node && !found; node = walker.nextNode()) {
        if (node.parentElement?.tagName === "OPTION") continue;
        found = ADD_ENTRY.test(squash(node.data)) && ctx.isVisible(node.parentElement);
      }
      ctx.addEntry.set(root, found);
    }
    return ctx.addEntry.get(root);
  }

  function headingText(el, ctx, control) {
    const segments = usefulSegments(textSegments(el, ctx, new Set()), []);
    if (/^[（(]?[一二三四五六七八九十百〇零]+[、.．)）]$/.test(segments[0]?.text)) segments.shift();
    // 标题容器里另起一行的说明不属于标题；保留同一行拆成多个 span 的标题。
    const subtitle = segments.length > 1 && isHeadingLike(el) && Array.from(el.children).find(child =>
      child.matches("div, p, small, .muted, .subtitle") && isBefore(segments[0].node, child) && segments.some(s => child.contains(s.node)));
    const lead = subtitle && cleanLabel(joinSegments(segments.filter(s => isBefore(s.node, subtitle))));
    const text = lead && lead.match(/[a-z\u3400-\u9fff]/gi)?.length >= 2 ? lead : cleanLabel(joinSegments(segments));
    if (!text || text.length > MAX_SECTION_CHARS || text === control.label) return "";
    if (/(?:完成度|完整度|填写进度|完成进度|^进度)\s*[:：]?\s*(?:\d+(?:\.\d+)?\s*[%％])?$/.test(text)) return "";
    return text;
  }

  function normalizeKey(value) {
    return squash(value).toLowerCase().replace(/[\s:：*＊]/g, "");
  }

  function truncate(text, max) {
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
  }

  function regionRoot(controls) {
    const strong = controls.filter((control) => control.fillable && STRONG_SOURCES.has(control.labelSource) && !control.searchLike);
    if (strong.length < 3) return null;
    const region = lowestCommonAncestor(strong.map((control) => control.root));
    if (!region) return null;
    // #528 页面上只有一张子表格（如家庭成员、工作经历表）用了 table / th，或区域外还有成片带明确文字标签的可填字段（≥3 个）时，
    // 那个最小公共祖先只是表单里的一个局部区块，只把区域扩到这些有标签的字段，不纳入无标签/仅占位符的外部输入框。
    const outsideLabeled = controls.filter((control) => control.fillable && !control.searchLike
      && OFFERABLE_SOURCES.has(control.labelSource) && !region.contains(control.root));
    if (outsideLabeled.length >= 3 || (outsideLabeled.length > 0 && Boolean(region.closest?.("table")))) {
      return lowestCommonAncestor([...strong, ...outsideLabeled].map((control) => control.root));
    }
    return region;
  }

  // --- 对外入口 ---------------------------------------------------------------

  function scanPage(doc, options = {}) {
    antdRefresh(doc);
    const ctx = makeContext(doc, options);
    const skipped = { pageChrome: 0, popup: 0, merged: 0, siteSearch: 0, outsideForm: 0, noLabel: 0, scanError: 0, ambiguous: 0 };
    const allControls = Array.from(doc.querySelectorAll(CONTROL_SELECTOR))
      .filter((el) => isControlElement(el, ctx) && !ctx.excluded(el) && ctx.isVisible(el));
    skipped.popup = allControls.filter((el) => isPopupInternal(el, ctx)).length;

    const controls = collectLogicalControls(ctx);
    const itemByRoot = new Map();
    // #408 逐项跳过时第一个出错的原因：交给 content.js 按代码异常上报，不进诊断。
    let fault = null;
    for (const control of controls) {
      skipped.merged += control.merged || 0;
      try {
        if (!itemByRoot.has(control.root)) itemByRoot.set(control.root, findItem(control.root, ctx));
        control.item = itemByRoot.get(control.root);
        const resolved = applyResolved(control, resolveLabel(control, control.item, ctx));
        // 只记扫描时认出的种类，选好后提示会消失，核对仍用原题目。
        if (control.controlKind === "custom-select" && !control.clusterPart && !resolved.affix) {
          control.idTypeHint = asksIdType(control, control.label, null, ctx);
        }
        control.searchLike = control.controlKind === "text" && control.elements.some(looksSearchLike);
        control.chrome = isPageChrome(control.root);
        // 禁用的控件和文件框只用来划分表单项边界，不填写。
        const disabled = isDisabledControl(control, ctx);
        // #301 前缀、后缀下拉（区号、单位）跟着旁边的文字框走，不单独填，也不算对不上题目。
        const affix = Boolean(resolved.affix);
        control.fillable = control.controlKind !== "file" && !disabled && !affix && control.labelSource !== "none";
        control.skipReason = control.controlKind === "file" ? "file" : disabled ? "disabled" : affix ? "affix" : control.labelSource === "none" ? "noLabel" : "";
      } catch (error) {
        // #408 读这一项的题目时出错：只跳过它并计数，别的照常扫描。
        if (!fault) fault = error;
        Object.assign(control, { fillable: false, skipReason: "scanError", labelEl: null });
      }
    }

    for (const control of controls) {
      if (!control.fillable) continue;
      if (control.chrome) {
        control.fillable = false;
        control.skipReason = "pageChrome";
      } else if (control.searchLike && !STRONG_SOURCES.has(control.labelSource)) {
        control.fillable = false;
        control.skipReason = "siteSearch";
      }
    }

    const region = regionRoot(controls);
    if (region) {
      for (const control of controls) {
        if (control.fillable && !region.contains(control.root) && (!STRONG_SOURCES.has(control.labelSource) || control.searchLike)) {
          control.fillable = false;
          control.skipReason = "outsideForm";
        }
      }
    }

    controls.forEach((control) => {
      const reason = control.skipReason === "affix" ? "merged" : control.skipReason;
      if (reason && skipped[reason] !== undefined) skipped[reason] += 1;
    });

    const claimed = new Set(controls.filter((control) => control.fillable).map((control) => control.labelEl).filter(Boolean));
    controls.forEach((control) => {
      if (!control.fillable) return;
      try {
        const found = control.label ? findSection(control, ctx, claimed) : { text: "", root: null };
        control.section = found.text;
        control.sectionRoot = found.root;
      } catch (error) {
        // #408 找这一项所属区块时出错：同样只跳过它。题目已经读出来了，留在 claimed 里，别的项不会拿它当区块标题。
        if (!fault) fault = error;
        control.fillable = false;
        control.skipReason = "scanError";
        skipped.scanError += 1;
      }
    });
    const kept = controls.filter((control) => control.fillable);
    markWorkTitleRows(kept);
    markRecordRows(kept);
    markRecordRuns(kept);
    const viewCards = collectSingleCardViewContext(kept, ctx);
    // #408 控件一个都没读出来：出错的之外，只剩页头导航、站内搜索、表单外的控件和文件框（这些本来就不填）。
    // 有读出来、只是禁用或对不上题目的控件时不算，没填的原因在它们身上。
    const unreadable = Boolean(fault) && !kept.length
      && controls.every((control) => UNREADABLE_REASONS.has(control.skipReason));

    // 同一区块里同名的题目（重复条目、表格多行）按页面顺序编号。
    const sameSlot = new Map();
    const sameLabel = new Map();
    kept.forEach((control) => {
      if (!control.label) return;
      const slot = `${normalizeKey(control.section)}\u0000${normalizeKey(control.label)}`;
      if (!sameSlot.has(slot)) sameSlot.set(slot, []);
      sameSlot.get(slot).push(control);
      const key = normalizeKey(control.label);
      sameLabel.set(key, (sameLabel.get(key) || 0) + 1);
    });
    const sectionsWithRepeats = new Set();
    sameSlot.forEach((list) => list.forEach((control, index) => {
      control.repeatIndex = list.length > 1 ? index + 1 : 0;
      control.repeatCount = list.length;
      if (list.length > 1 && control.section) sectionsWithRepeats.add(normalizeKey(control.section));
    }));
    kept.forEach((control) => {
      control.sectionRepeatable = Boolean(control.section)
        && (sectionsWithRepeats.has(normalizeKey(control.section)) || hasAddEntry(control.sectionRoot, ctx));
    });

    let ambiguousSkipped = 0;
    kept.forEach((control) => {
      const ordinal = control.recordIndex || control.repeatIndex;
      control.group = control.section
        ? (ordinal ? `${control.section} ${ordinal}` : control.section)
        : "";
      control.offerable = Boolean(control.label) && OFFERABLE_SOURCES.has(control.labelSource);
      if (!control.offerable) {
        control.offerLabel = "";
        return;
      }
      const ambiguous = (sameLabel.get(normalizeKey(control.label)) || 0) > 1;
      let offer = control.label;
      if (ambiguous) {
        // 同名题目只有找到所属区块才能说清是哪一个；光加个序号（「名称2」）用户看不懂，不如不问。
        if (!control.section) {
          control.offerable = false;
          control.offerLabel = "";
          ambiguousSkipped += 1;
          return;
        }
        offer = `${control.section}-${control.label}`;
      }
      control.offerLabel = truncate(offer, MAX_OFFER_CHARS);
    });

    const sources = {};
    kept.forEach((control) => {
      sources[control.labelSource] = (sources[control.labelSource] || 0) + 1;
    });

    skipped.ambiguous = ambiguousSkipped;
    const idCounts = new Map();
    const bossRoots = ctx.bossCampus ? allControls.filter(el => structuredSelect(el) === el) : [];
    const droppedNodes = controls
      .filter((control) => ["noLabel", "outsideForm", "scanError"].includes(control.skipReason))
      .slice(0, 15)
      .map((control) => control.root || control.element)
      .filter(Boolean);
    return {
      controls: kept.map((control) => publicControl(control, idCounts)),
      viewCards,
      droppedNodes,
      skipped,
      sources,
      bossRoots,
      hcRoots: ctx.hcRoots.size ? allControls.filter(el => ctx.hcRoots.has(el)) : [],
      fault,
      unreadable
    };
  }

  // #710 中建单选的 ng-class 也含 options.multi，只认明确的多选配置。绑定变量的要等弹层打开再看操作栏。
  function hcSelectorBlockReason(el) {
    if (el.closest("hc-form-component.read-only") || el.matches("[disabled], [aria-disabled='true']")
      || el.querySelector(":scope > .component-container > .input-icon.ng-hide")) return "control_disabled";
    if (el.matches("[multiple], [multi]:not([multi='false'])")
      || /(?:^|[{,])\s*["']?multi["']?\s*:\s*true\b/.test(attr(el, "options"))) return "unsupported_control";
    return "";
  }

  function isDisabledControl(control, ctx) {
    return control.elements.every((el) => el.disabled)
      || (["custom-select", "cascader"].includes(control.controlKind)
        && Boolean(registryDetect(control.element, { fusionDateSelector: "", bossCampus: ctx.bossCampus })?.detection?.disabled))
      || (control.controlKind === "date-picker"
        && Boolean(registryDetect(control.root, { ...dateDetectEnv(), bossCampus: ctx.bossCampus })?.detection?.disabled))
      || (ctx.hcRoots.has(control.root) && Boolean(hcSelectorBlockReason(control.root)))
      || bossItem(control.root, ctx)?.classList.contains("lock");
  }

  // 重画后找回字段用的 id 锚点（#479）：只认扫描时在所在文档里只出现一次的 id。
  // 页面本来就有重复 id，或控件在 shadow root 里时不记锚点，重绑仍按同名题目的序号和总数找。
  function anchorIdOf(element, idCounts) {
    const id = attr(element, "id");
    const doc = element?.ownerDocument;
    if (!id || !doc || element.getRootNode?.() !== doc) return "";
    let counts = idCounts.get(doc);
    if (!counts) {
      counts = new Map();
      try {
        for (const node of doc.querySelectorAll("[id]")) counts.set(node.id, (counts.get(node.id) || 0) + 1);
      } catch {
        // 数不了就当没有唯一 id。
      }
      idCounts.set(doc, counts);
    }
    return counts.get(id) === 1 ? id : "";
  }

  function publicControl(control, idCounts = new Map()) {
    const published = {
      kind: control.kind,
      controlKind: control.controlKind,
      element: control.element,
      elements: control.elements,
      root: control.root,
      item: control.item,
      label: control.label,
      labelSource: control.labelSource,
      section: control.section || "",
      group: control.group || "",
      workTitleRow: control.workTitleRow || null,
      workTitleRole: control.workTitleRole || "",
      recordIndex: control.recordIndex || 0,
      repeatIndex: control.repeatIndex || 0,
      repeatCount: control.repeatCount || 0,
      custom: Boolean(control.custom),
      sectionRepeatable: Boolean(control.sectionRepeatable),
      offerable: control.offerable,
      offerLabel: control.offerLabel || "",
      pickerType: control.pickerType || "",
      rangePart: control.rangePart || "",
      clusterPart: control.clusterPart || "",
      rangeInLabel: Boolean(control.rangeInLabel),
      mixed: Boolean(control.mixed),
      placeholder: control.idTypeHint ? ID_TYPE_PART : attr(control.element, "placeholder"),
      ...(control.inferredPlaceholder ? { inferredPlaceholder: control.inferredPlaceholder } : {}),
      // Local-only anchors: field descriptors and reports do not include these.
      anchorId: anchorIdOf(control.element, idCounts), anchorName: attr(control.element, "name")
    };
    const dateGroup = DATE_GROUPS.get(control);
    if (dateGroup) DATE_GROUPS.set(published, dateGroup);
    if (DATE_QUESTIONS.has(control)) DATE_QUESTIONS.set(published, DATE_QUESTIONS.get(control));
    if (POSITIONAL_PAIRS.has(control)) POSITIONAL_PAIRS.add(published);
    return published;
  }

  // 取扫描时记下的日期原题目；只给本地核对与重画后找回用，不放进字段描述、消息、诊断或报告。
  function bindingQuestion(control) {
    return (control && DATE_QUESTIONS.get(control)) || "";
  }

  // 用之前再确认一次：控件还在、还在原来的表单项里、表单项没混进别的控件、题目没变。
  function isBindingCurrent(control, doc, options = {}) {
    if (!control?.root || !control.item || !Array.isArray(control.elements)) return false;
    if (!control.item.isConnected || !control.root.isConnected) return false;
    if (!control.elements.every((el) => el.isConnected && control.root.contains(el))) return false;
    if (!control.item.contains(control.root)) return false;
    const ctx = makeContext(doc || control.item.ownerDocument, options);
    if (hasForeignControl(control.item, control.root, ctx)) return false;
    const resolved = resolveLabel(control, control.item, ctx);
    // 不能把单独读到的同名题目（如区块改名后第一格旁的「时间」）和旧的哪一头拼回去。
    if (["date-range", "date-range-text"].includes(control.labelSource) && !resolved.rangePart) return false;
    // 只靠占位文字的下拉选好值后占位文字会消失（#301 Moka 年 / 月）：没冒出别的题目就还是同一个。文本框不放宽。
    if (control.labelSource === "placeholder") return resolved.source === "placeholder"
      || (["custom-select", "cascader"].includes(control.controlKind) && resolved.source === "none");
    const label = resolved.text && control.rangePart && !resolved.sideInText ? `${resolved.text}（${control.rangePart}）` : resolved.text;
    if ((resolved.questionText || "") !== (DATE_QUESTIONS.get(control) || "")) return false;
    return Boolean(label) && label === control.label;
  }

  // Only the fill's in-memory write guard reads this UI state. It is not included
  // in scan descriptors, diagnostics, AI requests or persisted fill records.
  function displayedStateForGuard(control, options = {}) {
    if (!control?.root?.isConnected) return [];
    const ctx = makeContext(control.root.ownerDocument, options);
    // BOSS 下拉的标题、图标和选项都可能在根里，已选值和搜索词由控件适配器单独读。
    if (structuredSelect(control.root) === control.root) return [];
    const placeholders = placeholdersOf(control);
    const skip = new Set();
    const segments = [];
    // #301 Moka 下拉不挂到 body 时，弹层画在组件根里、包着输入框的 <label> 外框旁边，自己是 fixed 定位：
    // 外框外面这一块是展开的选项，不是显示的值（真机上槽位宽 0 看不见，这里不靠它）。absolute 的可能是浮着显示的已选值，照旧读。
    const label = control.element?.closest?.("label");
    const frame = label && control.root.contains(label) ? label : null;
    const floatsOutside = (node) => {
      if (!frame || node.contains(frame) || frame.contains(node)) return false;
      return node.ownerDocument?.defaultView?.getComputedStyle?.(node)?.position === "fixed";
    };
    const walk = (node) => {
      for (let child = node.firstChild; child; child = child.nextSibling) {
        if (child.nodeType === 3) {
          const text = squash(child.data);
          if (text) segments.push(text);
        } else if (child.nodeType === 1 && !child.matches(POPUP_SELECTOR) && !floatsOutside(child)
          && !classTokens(child).some(token => POPUP_TOKEN.test(token)) && !skipTextElement(child, ctx, skip)) {
          walk(child);
        }
      }
    };
    walk(control.root);
    return segments.filter((text) => !isNoiseText(text, placeholders));
  }
  function hasDisplayedValue(control, options = {}) {
    return displayedStateForGuard(control, options).length > 0;
  }

  // 单个控件的题目：焦点、敏感字段判断用。没有可靠题目就返回空字符串。
  function labelForElement(element, options = {}) {
    if (!element?.ownerDocument) return "";
    const doc = element.ownerDocument;
    const ctx = makeContext(doc, { ...options, isVisible: options.isVisible || (() => true) });
    if (!isControlElement(element, ctx)) return "";
    ctx.boundaries = new Set(Array.from(doc.querySelectorAll(CONTROL_SELECTOR)).filter((el) => isControlElement(el, ctx) && (el === element || !ctx.excluded(el))));
    const type = inputType(element);
    let control;
    if (type === "radio") {
      control = { kind: "radio", controlKind: "radio", element, elements: [element], root: element.closest("[role='radiogroup']") || element };
    } else {
      const picker = element.tagName === "INPUT" && !DATE_TYPES.has(type) && !CHOICE_TYPES.has(type) ? datePickerRoot(element, ctx) : null;
      const selectRoot = !picker && (element.tagName === "INPUT" || ctx.hcRoots.has(element) || structuredSelect(element) === element)
        && !DATE_TYPES.has(type) && !CHOICE_TYPES.has(type) ? customSelectRoot(element, ctx) : null;
      const controlKind = element.tagName === "SELECT" ? "select" : element.tagName === "TEXTAREA" ? "textarea"
        : CHOICE_TYPES.has(type) ? type : picker ? "date-picker" : selectRoot ? "custom-select" : "text";
      control = { kind: "element", controlKind, element, elements: [element], root: picker || selectRoot || element };
    }
    const item = findItem(control.root, ctx);
    const resolved = resolveLabel(control, item, ctx);
    return resolved.text;
  }

  // #429 上传框所在的表单项和题目。file 框常常藏着（组件画自己的按钮），按上传组件的根（root）找表单项，题目的找法和别的控件一样。
  // 页面上别的 file 框（uploads）也算边界：两个上传框挨在一起时不会读到另一个的题目。上传组件里的按钮、提示不算题目
  // （包着 file 框的 label 自己就是「选择文件」按钮时也不算）。
  function uploadItem(input, root, options = {}) {
    const doc = input?.ownerDocument;
    if (!doc || !root) return { title: "", item: root || null };
    const ctx = makeContext(doc, { ...options, isVisible: options.isVisible || (() => true) });
    const uploads = Array.isArray(options.uploads) ? options.uploads : Array.from(doc.querySelectorAll("input[type='file' i]"));
    ctx.boundaries = new Set([...boundaryControls(ctx), ...uploads.filter((other) => other !== input && !root.contains(other))]);
    const control = { kind: "element", controlKind: "file", element: input, elements: [input], root };
    const item = findItem(root, ctx);
    const explicit = explicitLabel(control, ctx);
    const resolved = (explicit && !(explicit.labelEl && root.contains(explicit.labelEl)) ? explicit : null)
      || itemLabel(control, item, ctx) || tableLabel(control, item, ctx) || gridLabel(control, item, ctx) || siblingLabel(control, item, ctx);
    return { title: resolved?.text || "", item };
  }

  function unlabeledClue(control, ctx) {
    if (control.label) return "";
    try {
      const boundaries = boundaryControls(ctx);
      const placeholders = placeholdersOf(control);
      const skip = new Set([control.root, ...optionLabelElements(control)]);
      for (let scope = control.item || control.root, depth = 0; scope && scope !== ctx.body && scope.tagName !== "HTML" && depth < 4; scope = scope.parentElement, depth += 1) {
        const boxes = Array.from(scope.querySelectorAll(CONTROL_SELECTOR)).filter((el) => boundaries.has(el));
        if (boxes.length > MAX_PART_BOXES) break;
        const segments = usefulSegments(textSegments(scope, ctx, skip), placeholders)
          .filter((segment) => isBefore(segment.node, control.root) && !containsBoundary(segment.el, ctx));
        if (!segments.length) continue;
        for (let i = segments.length - 1; i >= 0; i -= 1) {
          const labelEl = labelLikeAncestor(segments[i].el, scope);
          if (!labelEl || containsBoundary(labelEl, ctx)) continue;
          const text = cleanLabel(joinSegments(segments.filter((s) => labelEl.contains(s.node))), placeholders);
          if (text) return truncate(text, MAX_LABEL_CHARS);
        }
        const tail = cleanLabel(joinSegments(segments.slice(-3)), placeholders);
        if (tail) return truncate(tail, MAX_LABEL_CHARS);
      }
    } catch {
      // Best-effort diagnostic clue only.
    }
    return "";
  }

  // #224 页面大纲：同一套逻辑控件归并和题目判断，但不按「能不能一键填写」筛掉控件——
  // 对不上题目、在页头或像站内搜索的也列出来，由大纲自己决定写不写。只读结构，不读值。
  // root 是 Document 或开放的 ShadowRoot。
  function outlineControls(root, options = {}) {
    antdRefresh(root);
    const ctx = makeContext(root, options);
    const itemByRoot = new Map();
    // #408 和 scanPage 一样：哪一项读不出来就不列这一项，大纲照常生成。
    const controls = collectLogicalControls(ctx).filter((control) => {
      try {
        if (!itemByRoot.has(control.root)) itemByRoot.set(control.root, findItem(control.root, ctx));
        control.item = itemByRoot.get(control.root);
        const resolved = applyResolved(control, resolveLabel(control, control.item, ctx));
        control.disabled = isDisabledControl(control, ctx) || Boolean(resolved.affix);
        control.chrome = isPageChrome(control.root);
        control.searchLike = control.controlKind === "text" && control.elements.some(looksSearchLike);
        control.fillable = control.controlKind !== "file" && !control.disabled && control.labelSource !== "none"
          && !control.chrome && !(control.searchLike && !STRONG_SOURCES.has(control.labelSource));
        return true;
      } catch {
        return false;
      }
    });
    const region = regionRoot(controls);
    const claimed = new Set(controls.map((control) => control.labelEl).filter(Boolean));
    const outlined = controls.flatMap((control) => {
      let found;
      try {
        found = control.label ? findSection(control, ctx, claimed) : { text: "", root: null };
        Object.assign(control, { section: found.text, sectionRoot: found.root });
      } catch {
        return [];
      }
      const outsideForm = Boolean(region && control.fillable && !region.contains(control.root)
        && (!STRONG_SOURCES.has(control.labelSource) || control.searchLike));
      const nearbyText = unlabeledClue(control, ctx);
      return [{
        kind: control.kind,
        controlKind: control.controlKind,
        element: control.element,
        elements: control.elements,
        root: control.root,
        item: control.item,
        label: control.label,
        labelSource: control.labelSource,
        section: found.text,
        disabled: control.disabled,
        chrome: control.chrome,
        searchLike: control.searchLike,
        outsideForm,
        nearbyText,
        pickerType: control.pickerType || "",
        rangePart: control.rangePart || "",
        mixed: Boolean(control.mixed),
        placeholder: attr(control.element, "placeholder")
      }];
    });
    if (options.viewCardRoots) collectSingleCardViewContext(controls.filter(c => c.fillable), ctx, options.viewCardRoots);
    return outlined;
  }

  // --- 同源框架 ---------------------------------------------------------------

  // #400 表单在同源 iframe 里（人事考试网、标签页式后台）：一键填写要进去扫。只进看得见、够大（和 fill-probe.js
  // 一样至少 100×50）、横向在视口里的框架，最多往下两层。标签页式后台没切到的页签是 display:none，或者挪到视口
  // 左右两侧之外；在下面、要往下滚才看到的照样进。跨域的、还没有文档的跳过。只读结构，按文档顺序返回，
  // 外层在前；parent 是装着这个框架的文档。
  const FRAME_SELECTOR = "iframe, frame";
  const MIN_FRAME_WIDTH = 100;
  const MIN_FRAME_HEIGHT = 50;
  const MAX_FRAME_DEPTH = 2;

  function frameInView(frame, rect) {
    const view = frame.ownerDocument?.defaultView;
    const width = Number(view?.innerWidth) || 0;
    if (width > 0 && (rect.right <= 0 || rect.left >= width)) return false;
    // 页面上方之外（top 是很大的负数）也算挪走了；只是往下滚过了头的还在页面里。
    return rect.bottom + (Number(view?.scrollY) || 0) > 0;
  }

  function frameDocuments(doc, options = {}, depth = 1) {
    const ctx = makeContext(doc, options);
    const found = [];
    let frames = [];
    try {
      frames = Array.from(doc.querySelectorAll(FRAME_SELECTOR));
    } catch {
      return found;
    }
    for (const frame of frames) {
      if (ctx.excluded(frame) || !ctx.isVisible(frame)) continue;
      let rect = null;
      let inner = null;
      try {
        rect = frame.getBoundingClientRect();
        inner = frame.contentDocument;
      } catch {
        continue;
      }
      if (!rect || rect.width < MIN_FRAME_WIDTH || rect.height < MIN_FRAME_HEIGHT || !frameInView(frame, rect)) continue;
      if (!inner?.documentElement) continue;
      found.push({ frame, doc: inner, depth, parent: doc });
      if (depth < MAX_FRAME_DEPTH) found.push(...frameDocuments(inner, options, depth + 1));
    }
    return found;
  }

  const api = {
    MAX_OFFER_CHARS,
    bindingQuestion,
    cleanLabel,
    displayedStateForGuard,
    frameDocuments,
    hasDisplayedValue,
    hcSelectorBlockReason,
    isBindingCurrent,
    isNoiseText,
    labelForElement,
    outlineControls,
    scanPage,
    uploadItem
  };

  globalScope.ResumeProFieldScan = api;

  try {
    if (typeof module === "object" && module && typeof module.exports === "object") {
      module.exports = api;
    }
  } catch {
    // A page element or frame named "module" (#275).
  }
})(typeof self !== "undefined" ? self : globalThis);

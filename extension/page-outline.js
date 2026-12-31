// #224 页面大纲：深度分析发给强模型的只有这份文字大纲。
// 遍历主文档、开放的 Shadow DOM 和同源 iframe 里看得见的控件、短按钮和题目/分组文字，
// 给每个候选分配临时编号（e1、e2…）。编号和元素的对应只放在返回值的内存里，不写进网页 DOM。
// 从不读取输入框的值；密码框、文件框、验证码一类整体跳过；所有文字都过同一套脱敏。
(function attachResumeProPageOutline(scope) {
  const isBossCampus = typeof require === "function" ? require("./boss-campus.js").isBossCampus : scope.ResumeProIsBossCampus;
  const MAX_SEGMENT = 40;
  const MAX_CHARS = 40000;
  const MAX_PARTS = 3;
  const MAX_BUTTON_TEXT = 12;
  const MAX_OPTIONS = 6;
  const MAX_OPTION_TEXT = 12;
  const MAX_ELEMENTS = 30000;
  const MAX_SCOPE_DEPTH = 6;
  const REDACTED = "〔内容〕";

  const LIBRARIES = [["antd", /^ant-/], ["element", /^el-/], ["arco", /^arco-/], ["iview", /^ivu-/],
    ["semi", /^semi-/], ["vant", /^van-/], ["layui", /^layui-/], ["beisen", /^phoenix-/]];
  // 组件外观（#224 真机：北森 phoenix-select 的输入框是普通 input，没有 ARIA）：输入框或它上面几层的
  // class 词说明它是下拉、级联或日期组件时，大纲写出来，让模型能判断控件类型。只看 class 词，不读内容。
  const SHAPES = [["级联", /(?:^|[-_])cascader(?:$|[-_])/i], ["日期", /(?:^|[-_])(?:date|datepicker|date-picker|calendar|time-picker)(?:$|[-_])/i],
    ["下拉", /(?:^|[-_])(?:select|selector|dropdown|combobox|combo|picker)(?:$|[-_])/i]];
  const SHAPE_DEPTH = 4;
  const BUTTON_SELECTOR = "button, a[href], [role='button'], [role='link'], input[type='button'], input[type='submit'], input[type='reset']";
  // #225/#195：不少网申页（北森等）的「＋ 添加」「编辑」是带点击样式的 div / span，不是按钮。只收文字很短、
  // 像「编辑 / 展开 / 添加」、并且看得出能点（手形光标、onclick、可聚焦）的元素；别的文字不会因此变成按钮。
  const ACTION_TEXT = /^(?:编辑|修改|完善|展开|收起|更多|查看更多|新增|添加|增加|继续添加|edit|modify|add|more|expand)/i;
  const MAX_TEXT_CLIMB = 3;
  // 类名里以 title / header / heading 为一段的短标题（见下面空栏标题那一段）。
  const TITLE_CLASS = /(?:^|[\s_-])(?:title|header|heading)(?:$|[\s_-])/i;
  const MAX_TITLE_CHARS = 12;
  const ARIA_CONTROL_SELECTOR = "[contenteditable]:not([contenteditable='false']), [role='textbox'], [role='listbox'], [role='radiogroup'], [role='switch'], [role='spinbutton'], [role='checkbox']";
  const TEXT_CLUE_SELECTOR = "label, legend, th, dt, [role='heading'], h1, h2, h3, h4, h5, h6, caption";
  const HEADING_SELECTOR = "h1, h2, h3, h4, h5, h6, legend, caption, [role='heading']";
  // 富文本编辑框里是用户自己写的内容：里面的标题、表格、按钮一律不进大纲（和 field-scan 跳过 contenteditable 一致）。
  const EDITABLE_SELECTOR = "[contenteditable]:not([contenteditable='false']), [role='textbox']";
  const insideEditable = el => Boolean(el.parentElement?.closest?.(EDITABLE_SELECTOR));
  // 和 profile-fields.js、协议的密钥检查一致：像凭据的文字一律不外发。
  const SECRET_LABEL = /密码|口令|验证码|校验码|授权码|密钥|私钥|令牌|password|passwd|captcha|token|secret/i;
  // 只有这些自动填充值说明是密码、验证码或银行卡。普通文本框上的 new-password / new_password 是网站
  // 关掉浏览器自动填充的写法（#224 Moka 真机：姓名、邮箱都带它），不算敏感；真正的密码框是 type=password，
  // 题目里带「密码」「验证码」的照样按 SECRET_LABEL 跳过。
  const SENSITIVE_AUTOCOMPLETE = /one-time-code|cc-|current-password/i;
  const CREDENTIAL_TEXT = /(?:^|[^a-z0-9])(?:sk-[a-z0-9_-]{8,}|bearer\s|apikey|api[_-]key|authorization|set-cookie|password|passwd|pwd|otp|token|secret)\b/i;
  // Cookie：原来的规则是单独一个 Cookie 词就整段藏，错误报告私有层和站点配方仍这样（cookieWording 不开）。
  // #649 发给模型的大纲（cookieWording 开）：「Cookie 设置」「分析类 Cookie」这类设置文案照常发送；
  // 带 Cookie 的文字里有 = : ； 引号（全角的＝、＂、＇也算，#653 评审 A5），或者有像会话编号的长串（16 位以上，或 8 位以上夹着数字）的，整段藏。
  const COOKIE_WORD = /(?:^|[^a-z0-9])cookie\b/i;
  const COOKIE_VALUE = /[=＝:：;；"'`“”‘’＂＇]|[a-z0-9_%.+/-]{16,}|(?=[a-z_%.+/-]*\d)[a-z0-9_%.+/-]{8,}/i;
  function cookieCredential(value, wording) {
    if (!/cookie/i.test(value)) return false;
    // 只去掉单独成词的 Cookie / Cookies：值里夹着的 cookie 子串要留着算长度（#653 评审 C4）。
    const valueLike = COOKIE_VALUE.test(value.replace(/(?<![a-z0-9_%.+/-])cookies?(?![a-z0-9_%.+/-])/gi, " "));
    return wording ? valueLike : valueLike || COOKIE_WORD.test(value);
  }
  const SECRET_VALUE = /(密码|口令|验证码|校验码|授权码|密钥|令牌|password|passwd|pwd|token|secret)\s*[:=：]\s*\S/i;
  // #649 两个字的简历值（本科、英语、健康……）常常就是题目里的词：确认是题目标签的文字里出现这些词时不遮。
  // 只放行这张表里的词，两字姓名和别的两字值照遮；题目以外的文字（选项、提示、标题、按钮）照遮。
  // 隐私政策（docs/privacy-policy.md「扩展的深度分析」）逐个列出了这些词，改这张表要同时改那里。
  const LABEL_WORDS = new Set([
    "本科", "硕士", "博士", "专科", "大专", "高中", "中专", "学士", "学历", "学位",
    "英语", "日语", "韩语", "法语", "德语", "俄语", "粤语",
    "健康", "良好", "党员", "团员", "群众", "汉族", "未婚", "已婚",
    "熟练", "精通", "掌握", "了解", "一般",
    "全职", "兼职", "实习", "应届", "在读", "毕业", "在职", "离职",
    "同意", "接受", "服从",
    "父亲", "母亲", "配偶"
  ]);

  const squash = text => String(text ?? "").replace(/\s+/g, " ").trim();
  const normalizeForOverlap = text => String(text ?? "").normalize("NFKC").replace(/\s+/g, "").toLowerCase();
  const chars = text => Array.from(String(text ?? ""));
  const clip = (text, max) => {
    const list = chars(text);
    return list.length > max ? `${list.slice(0, max - 1).join("")}…` : list.join("");
  };

  // 同一套脱敏：大纲里的标签和文字、说明书里的 label/group 都用它。
  // 命中联系方式、证件号、网址、凭据，或者和任意一条简历值重叠，整段换成「〔内容〕」。
  // kind：调用方确认这段文字是控件的题目（控件自己的 label / aria-label、模型给的字段题目）时传 LABEL，
  // 这时 LABEL_WORDS 里的两字值不算重叠（「本科毕业时间」不因为资料里有「本科」被遮）；其余文字不传，照旧。
  const LABEL = "label";
  const labelWord = text => chars(text).length === 2 && LABEL_WORDS.has(text);
  // options（#649，都只给发给模型的大纲用，默认不开：错误报告、配方等其余地方按原来的规则）：
  // labelWords：认 kind = LABEL；cookieWording：Cookie 设置这类文案不藏，见 cookieCredential。
  function createRedactor(resumeValues = [], options = {}) {
    const values = Array.from(new Set((resumeValues || []).map(normalizeForOverlap).filter(value => value.length >= 2)));
    const outsideLabels = values.filter(value => !labelWord(value));
    const shape = { cookieWording: options.cookieWording === true };
    const labelWords = options.labelWords === true;
    return function redact(text, max = MAX_SEGMENT, kind = "") {
      const value = squash(text);
      if (!value) return "";
      if (sensitiveShape(value, shape)) return REDACTED;
      const normalized = normalizeForOverlap(value);
      const label = labelWords && kind === LABEL;
      // 题目本身就是一个放行的词（「英语」）时，也不按「被资料值包含」遮（资料是「英语六级」）。
      const list = label ? outsideLabels : values;
      const contained = !(label && labelWord(normalized));
      if (list.some(item => normalized.includes(item))
        || (contained && normalized.length >= 2 && values.some(item => item.includes(normalized) && normalized.length >= item.length / 2))) {
        return REDACTED;
      }
      return clip(value, max);
    };
  }

  function sensitiveShape(value, { cookieWording = false } = {}) {
    if (cookieCredential(value, cookieWording)) return true;
    if (/[@＠]|(?:https?|wss?|ftp):\/\/|www\./i.test(value)) return true;
    // 去掉空白和标点后连着 5 位以上数字（手机号、证件号、学号、银行卡），全角数字也算。
    if (/[0-9０-９]{5,}/.test(value.replace(/[\s\p{P}\p{S}]/gu, ""))) return true;
    // 18 位身份证末位的 X，和 5 位以上数字已经覆盖；再挡一次夹着字母的长串（像令牌或密钥）。
    if (/[A-Za-z0-9_-]{24,}/.test(value) && /\d/.test(value) && /[A-Za-z]/.test(value)) return true;
    return SECRET_VALUE.test(value) || CREDENTIAL_TEXT.test(value);
  }

  function attr(el, name) {
    return String(el?.getAttribute?.(name) ?? "");
  }

  // #301 antd 换了类名前缀（飞书招聘 atsx-，见 antd-prefix.js）：类名换回 ant- 再认组件库。
  function libraryOf(el) {
    for (let current = el, depth = 0; current && depth <= 4; current = current.parentElement, depth += 1) {
      const tokens = typeof current.className === "string" ? current.className.split(/\s+/) : [];
      for (const token of tokens) {
        const name = scope.ResumeProAntdPrefix?.token(current, token) ?? token;
        const hit = LIBRARIES.find(([, pattern]) => pattern.test(name));
        if (hit) return hit[0];
      }
    }
    return "";
  }

  // 返回 { shape, root }：外观取最近一层能说明它的（含自身）；root 取这个范围内最外层的组件祖先，
  // 交给控件操作器当组件根（北森的输入框自己就带 phoenix-select__input，组件根在外面几层）。
  function shapeOf(el) {
    let shape = "";
    let root = null;
    for (let node = el, depth = 0; node && depth <= SHAPE_DEPTH; node = node.parentElement, depth += 1) {
      // 再往上就是别的题目：这一层装着不止一个输入框时停下。
      if (node !== el && node.querySelectorAll?.("input, select, textarea").length > 1) break;
      const tokens = typeof node.className === "string" ? node.className.split(/\s+/).filter(Boolean) : [];
      const hit = SHAPES.find(([, pattern]) => tokens.some(token => pattern.test(token)));
      if (!hit) continue;
      if (!shape) shape = hit[0];
      if (node !== el) root = node;
    }
    return { shape, root };
  }

  function defaultVisible(el) {
    if (!el?.getClientRects || !el.getClientRects().length) return false;
    const view = el.ownerDocument?.defaultView;
    const css = view?.getComputedStyle?.(el);
    return !css || (css.display !== "none" && css.visibility !== "hidden");
  }

  function isSecretControl(control) {
    return control.elements.some(el => {
      const type = String(el.getAttribute?.("type") || "").toLowerCase();
      return type === "password" || SENSITIVE_AUTOCOMPLETE.test(attr(el, "autocomplete"));
    }) || SECRET_LABEL.test([control.label, attr(control.element, "name"), attr(control.element, "placeholder"),
      attr(control.element, "aria-label")].join(" "));
  }

  // 只看结构的控件类型。原生控件以 DOM 为准，模型给的说法不能改它。
  function domKindOf(control) {
    const el = control.element;
    if (control.kind === "radio") return "radio";
    const tag = String(el?.tagName || "").toUpperCase();
    if (tag === "SELECT") return "native-select";
    if (tag === "TEXTAREA") return "textarea";
    const type = tag === "INPUT" ? String(el.getAttribute("type") || "text").toLowerCase() : "";
    if (type === "checkbox") return "checkbox";
    if (["date", "month", "datetime-local", "time", "week"].includes(type)) return "date";
    if (control.controlKind === "date-picker") return "date";
    if (control.controlKind === "custom-select" || control.controlKind === "cascader") return control.controlKind;
    if (control.controlKind === "contenteditable") return "contenteditable";
    return tag === "INPUT" ? "text" : "unsupported";
  }

  // input 的 type 是网页写的，不脱敏也不截断：只写常见的写法（字母和连字符，最多 20 个），别的按默认写（#653 评审 C5）。
  function inputType(el, fallback) {
    const type = String(el.getAttribute("type") || "").toLowerCase();
    return /^[a-z-]{1,20}$/.test(type) ? type : fallback;
  }

  function describeKind(entry) {
    const el = entry.element;
    switch (entry.domKind) {
      case "radio": return "radio-group";
      case "native-select": return el.multiple ? "select[multiple]" : "select";
      case "textarea": return "textarea";
      case "checkbox": return "checkbox";
      case "date": return entry.pickerType ? "date-picker" : `input[${inputType(el, "date")}]`;
      case "custom-select": return "combobox";
      case "cascader": return "cascader";
      case "contenteditable": return "contenteditable";
      case "text": return `input[${inputType(el, "text")}]`;
      default: return `role=${attr(el, "role") || el.tagName.toLowerCase()}`;
    }
  }

  function radioOptionText(radio) {
    const label = radio.labels?.[0] || radio.closest?.("label");
    const text = squash(label ? label.textContent : radio.nextSibling?.textContent);
    return text || squash(radio.getAttribute("aria-label"));
  }

  function buttonText(el) {
    if (el.tagName === "INPUT") return squash(el.getAttribute("value") || el.getAttribute("aria-label"));
    return squash(el.textContent) || squash(el.getAttribute("aria-label")) || squash(el.getAttribute("title"));
  }

  // 链接是否会离开当前页面：同页锚点和 javascript: 不算。
  function leavesPage(el) {
    const anchor = el.closest?.("a[href], area[href]");
    if (!anchor) return false;
    const raw = String(anchor.getAttribute("href") || "").trim();
    if (!raw || raw.startsWith("#")) return false;
    // javascript: 链接只有「什么都不做、交给页面脚本」的写法（void(0)、;、空）算留在本页；
    // 其他写法（location.href=…、调用页面函数）看不出会不会跳走，按跨页处理（PR #271 审查）。
    if (/^javascript:/i.test(raw)) return !/^javascript:\s*(?:void\s*\(?\s*0\s*\)?\s*;?|;|\/\/.*)?\s*$/i.test(raw);
    try {
      const doc = anchor.ownerDocument;
      const target = new URL(raw, doc.baseURI);
      const here = new URL(doc.URL);
      return target.origin !== here.origin || target.pathname !== here.pathname || target.search !== here.search;
    } catch {
      return true;
    }
  }

  // 链接指向别的网站（不同源）：深度分析绝不让用户去点它（PR #271 审查：恶意页面放一个「编辑」链接指向外站）。
  // javascript: 是页面自己的脚本，看不出去向，不算外站；解析不了的网址按外站处理。
  function leavesSite(el) {
    const anchor = el.closest?.("a[href], area[href]");
    if (!anchor) return false;
    const raw = String(anchor.getAttribute("href") || "").trim();
    if (!raw || raw.startsWith("#") || /^javascript:/i.test(raw)) return false;
    try {
      return new URL(raw, anchor.ownerDocument.baseURI).origin !== new URL(anchor.ownerDocument.URL).origin;
    } catch {
      return true;
    }
  }

  function isSubmitLike(el) {
    if (!["BUTTON", "INPUT"].includes(el.tagName)) return false;
    const type = String(el.getAttribute("type") || (el.tagName === "BUTTON" ? "submit" : "")).toLowerCase();
    // 不写 type 的 <button> 只有在 form 里才会提交。
    if (el.tagName === "BUTTON" && !el.hasAttribute("type")) return Boolean(el.closest("form"));
    return ["submit", "reset", "image"].includes(type);
  }

  const bare = text => String(text ?? "").replace(/[\s\p{P}\p{S}]/gu, "");
  function pointerLike(el) {
    if (el.hasAttribute?.("onclick") || (el.hasAttribute?.("tabindex") && el.getAttribute("tabindex") !== "-1")) return true;
    try {
      return el.ownerDocument?.defaultView?.getComputedStyle?.(el)?.cursor === "pointer";
    } catch {
      return false;
    }
  }
  // #301 小米空栏里的「添加」：鼠标移上去之前不显示手形，按光标认不出。写着「添加 / 新增」、类名带 add / btn / button / plus
  // 或者里面有图标的，也算看得出能点。只给新增类的字用，「编辑」「展开」照旧按光标认。
  const ADD_WORD = /^(?:新增|添加|增加|继续添加|add)/i;
  function addLike(el) {
    if (!ADD_WORD.test(bare(el.textContent))) return false;
    const cls = String(el.getAttribute?.("class") || "");
    // 类名里正好是 add / btn / button / plus 的一段（createFormSection-addBtn、addMore、add-btn）：后面要么结束、要么是分隔符或大写字母。
    // padding（夹在中间）、address、additional（以 add 开头的别的词）都不认（PR #543 审查）。
    return /(?:^|[\s_-])(?:[Aa]dd|[Bb]tn|[Bb]utton|[Pp]lus)(?=$|[\s_\-A-Z\d])/.test(cls) || Boolean(el.querySelector?.(":scope > i, :scope > svg, :scope > [class*='icon' i]"));
  }


  // 按钮的结构描述：大纲生成时用它，#225 点击前也用它按网页当前的样子重新判断一次（文字、提交、跨页、跨站）。
  function describeButton(el) {
    return { text: buttonText(el), submit: isSubmitLike(el), leaves: leavesPage(el), crossSite: leavesSite(el),
      link: el.tagName === "A" || attr(el, "role") === "link" };
  }

  // 一个作用域（文档或开放 Shadow root）里的候选，按出现顺序排好。嵌套的作用域在它的宿主位置展开。
  // inEditable：这个作用域整个在富文本编辑框里（编辑框宿主带开放 Shadow DOM，或编辑框里嵌着同源框架）。
  // 进入内层后沿 parentElement 找不到外面的编辑框，所以把状态一路往下传（PR #271 审查）。
  function collectScope(root, ctx, depth, inEditable = false) {
    const editableHere = el => inEditable || insideEditable(el);
    const fieldScan = ctx.fieldScan;
    const items = [];
    const anchor = new Map();
    // #798 展示卡片里的标题、标签和按钮文字都不进入深度分析大纲。
    const viewCardRoots = new Set();
    const add = (el, item) => {
      for (const card of viewCardRoots) if (card.contains(el) || el.contains(card)) return;
      if (!anchor.has(el)) anchor.set(el, []);
      anchor.get(el).push(item);
    };
    const claimedControls = new Set();
    // 已经归进某个控件的节点（控件本身、组件根）：按祖先链查，避免大页面上两两比较。
    const insideClaimed = el => {
      for (let node = el, depth = 0; node && depth < 12; node = node.parentElement, depth += 1) {
        if (claimedControls.has(node)) return true;
      }
      return false;
    };

    let controls = [];
    try {
      controls = fieldScan?.outlineControls ? fieldScan.outlineControls(root, { isVisible: ctx.isVisible, exclude: ctx.exclude, viewCardRoots }) : [];
    } catch {
      controls = [];
    }
    for (const control of controls) {
      control.elements.forEach(el => claimedControls.add(el));
      claimedControls.add(control.root);
      if (control.controlKind === "file") { ctx.stats.skippedFile += 1; continue; }
      if (isSecretControl(control)) { ctx.stats.skippedSecret += 1; continue; }
      const entry = { type: "control", control, element: control.element, elements: control.elements, root: control.root,
        pickerType: control.pickerType, domKind: domKindOf(control), frame: ctx.frame };
      if (entry.domKind === "text") {
        const found = shapeOf(control.element);
        if (found.shape) Object.assign(entry, { shape: found.shape, shapeRoot: found.root });
      }
      add(control.root, entry);
    }

    // 网页自己写的富文本框、ARIA 控件：field-scan 不收它们，这里作为结构线索列出。
    for (const el of Array.from(root.querySelectorAll(ARIA_CONTROL_SELECTOR))) {
      if (insideClaimed(el) || el.querySelector?.("input, select, textarea")) continue;
      if (ctx.exclude(el) || !ctx.isVisible(el)) continue;
      if (el.parentElement?.closest?.(ARIA_CONTROL_SELECTOR)) continue;
      const editable = el.isContentEditable || el.matches(EDITABLE_SELECTOR);
      const control = { kind: "element", controlKind: editable ? "contenteditable" : "aria", element: el, elements: [el], root: el,
        label: squash(attr(el, "aria-label")), labelSource: "explicit", section: "", disabled: attr(el, "aria-disabled") === "true" };
      if (isSecretControl(control)) { ctx.stats.skippedSecret += 1; continue; }
      add(el, { type: "control", control, element: el, elements: [el], root: el, pickerType: "",
        domKind: editable ? "contenteditable" : "unsupported", frame: ctx.frame });
    }

    for (const el of Array.from(root.querySelectorAll(BUTTON_SELECTOR))) {
      if (ctx.exclude(el) || !ctx.isVisible(el)) continue;
      if (insideClaimed(el) || editableHere(el)) continue;
      const described = describeButton(el);
      if (!described.text || chars(described.text).length > MAX_BUTTON_TEXT) continue;
      add(el, { type: "button", element: el, ...described, frame: ctx.frame });
    }

    // 带点击样式的短文字（见 ACTION_TEXT）：取文字相同的最外层元素，一个元素只列一次。
    const seenClickable = new Set();
    const ownerDoc = root.ownerDocument || root;
    const walker = typeof ownerDoc.createTreeWalker === "function" ? ownerDoc.createTreeWalker(root, 4) : null;
    for (let node = walker?.nextNode(); node; node = walker.nextNode()) {
      const text = squash(node.data);
      if (!text || chars(text).length > MAX_BUTTON_TEXT) continue;
      const start = node.parentElement;
      if (!start || start.closest?.(BUTTON_SELECTOR) || start.closest?.("label, select, option, textarea")) continue;
      // 先按文字筛掉不像「编辑 / 展开 / 添加」的，再去算样式（getComputedStyle 很贵，长页面短文字很多）。
      const startText = bare(start.textContent);
      if (!ACTION_TEXT.test(startText)) continue;
      // 文字相同的祖先链（「＋」图标和文字常分在几层里）里，取最外层看得出能点的那个。
      let el = null, added = null;
      for (let current = start, depth = 0; current && depth <= MAX_TEXT_CLIMB; current = current.parentElement, depth += 1) {
        if (current !== start && bare(current.textContent) !== startText) break;
        if (pointerLike(current)) el = current;
        else if (!el && !added && addLike(current)) added = current;
      }
      // 整条链上都看不出手形时，才用最里面那个像「添加」按钮的。
      el = el || added;
      if (!el) continue;
      const label = squash(el.textContent);
      if (seenClickable.has(el) || chars(label).length > MAX_BUTTON_TEXT || !ACTION_TEXT.test(bare(label))) continue;
      if (ctx.exclude(el) || !ctx.isVisible(el) || insideClaimed(el) || editableHere(el) || el.querySelector?.("input, select, textarea, button, a[href]")) continue;
      seenClickable.add(el);
      add(el, { type: "button", element: el, ...describeButton(el), frame: ctx.frame });
    }

    const campusTitle = isBossCampus((root.ownerDocument || root).location?.hostname)
      ? "form.ui-form .render-map-container > .group-part-container > .group-part-title > .text-part .label-text" : "";
    const clueSelector = campusTitle ? `${TEXT_CLUE_SELECTOR}, ${campusTitle}` : TEXT_CLUE_SELECTOR;
    for (const el of Array.from(root.querySelectorAll(clueSelector))) {
      if (ctx.exclude(el) || !ctx.isVisible(el)) continue;
      // 和控件连着的 label 已经是那个控件的题目，不再单列。
      if (el.querySelector?.("input, select, textarea, [role='combobox']") || (el.tagName === "LABEL" && el.htmlFor)) continue;
      if (insideClaimed(el) || editableHere(el) || el.matches(EDITABLE_SELECTOR)) continue;
      const text = squash(el.textContent);
      if (!text || chars(text).length > MAX_SEGMENT * 2) continue;
      const heading = el.matches(HEADING_SELECTOR) || Boolean(campusTitle && el.matches(campusTitle));
      add(el, { type: heading ? "heading" : "text", element: el, text });
    }
    // #301 小米：还没有输入框的空栏（实习经历、项目经历……）只有一个类名带 title 的短标题和一个「添加」，
    // 不写进来，模型看到的是一串分不清属于哪一栏的「添加」。类名里有 title / header / heading 一段、字很短、
    // 里面没有输入框和按钮的，按标题列出（已经列过的不重复）。
    const listed = new Set(Array.from(root.querySelectorAll(clueSelector)));
    for (const el of Array.from(root.querySelectorAll("[class*='title' i], [class*='header' i], [class*='heading' i]"))) {
      if (listed.has(el) || !TITLE_CLASS.test(String(el.getAttribute("class") || ""))) continue;
      if (Array.from(listed).some(other => other.contains(el) || el.contains(other))) continue;
      if (ctx.exclude(el) || !ctx.isVisible(el) || insideClaimed(el) || editableHere(el)) continue;
      if (el.querySelector?.("input, select, textarea, button, a[href], [role='combobox'], [role='button']")) continue;
      const text = squash(el.textContent);
      if (!text || chars(text).length > MAX_TITLE_CHARS) continue;
      listed.add(el);
      add(el, { type: "heading", element: el, text });
    }

    // 文档顺序：querySelectorAll("*") 本身就按顺序；宿主元素后面接着展开它的 Shadow root 或框架。
    const all = Array.from(root.querySelectorAll("*"));
    for (const el of all) {
      if (ctx.items >= MAX_ELEMENTS) { ctx.stats.elementCapped = true; break; }
      ctx.items += 1;
      for (const item of anchor.get(el) || []) items.push(item);
      if (depth >= MAX_SCOPE_DEPTH) continue;
      if (el.shadowRoot && !ctx.exclude(el)) {
        ctx.stats.shadowRoots += 1;
        items.push(...collectScope(el.shadowRoot, ctx, depth + 1, editableHere(el) || el.matches(EDITABLE_SELECTOR)));
      }
      if ((el.tagName === "IFRAME" || el.tagName === "FRAME") && !ctx.exclude(el)) {
        let inner = null;
        try { inner = el.contentDocument; } catch { inner = null; }
        if (!inner || !inner.documentElement) { ctx.stats.crossOriginFrames += 1; continue; }
        if (!ctx.isVisible(el)) continue;
        ctx.stats.frames += 1;
        const frameNo = ctx.stats.frames;
        const outer = ctx.frame;
        ctx.frame = frameNo;
        items.push({ type: "frame", frame: frameNo });
        items.push(...collectScope(inner, ctx, depth + 1, editableHere(el)));
        items.push({ type: "frame-end", frame: frameNo });
        ctx.frame = outer;
      }
    }
    return items;
  }

  // #649 确认是题目标签的：field-scan 从 <label>、aria-label、表单项标题、表头读到的题目（它自己也算「可靠来源」的那几种），
  // 没有题目时网页写的 aria-label。挨着控件的零散文字、按位置猜的题目不算。
  // 勾选框的 label 常常就是选项文字（「□本科 □硕士」各包一个 label，field-scan 记成 explicit）：一律不算（#653 评审 B4）。
  // 单选框的题目只认整组来源（radiogroup 的 aria-label / aria-labelledby、legend、表单项标题、表头），选项单独列在「选项=」里、
  // 照原来的规则遮。整组来源找不到时不退回第一个选项自己的 aria-label；和某个选项自己的文字、aria-label、data-label
  // 一样的也不算（#653 评审 C3）。
  // 自制的勾选框、开关、单个选项（role=checkbox / switch / option 这些，field-scan 记成「暂不支持」）同理，
  // aria-label 就是选项文字（#653 评审，CodeRabbit）。
  const CONFIRMED_LABEL_SOURCES = new Set(["explicit", "item", "table", "table-header"]);
  const OPTION_ROLES = new Set(["checkbox", "switch", "radio", "option", "menuitem", "menuitemcheckbox", "menuitemradio"]);
  const optionRole = el => attr(el, "role").toLowerCase().split(/\s+/).some(role => OPTION_ROLES.has(role));
  // 单选组的题目和选项比较时（#653 评审 C9）：按 normalizeForOverlap 比（空白、全半角、大小写不算），
  // 也像 field-scan 的 cleanLabel 一样不算首尾的星号和末尾的冒号。
  const optionKey = text => normalizeForOverlap(text).replace(/^\*+|[*:]+$/g, "");
  // 一个选项的各种写法：整段文字、label 里每个子元素自己的文字（「本科」加一段「（全日制）」说明）、aria-label、data-label。
  function radioOptionTexts(radio) {
    const label = radio.labels?.[0] || radio.closest?.("label");
    const pieces = label ? Array.from(label.children).filter(child => !child.contains(radio)).map(child => child.textContent) : [];
    return [radioOptionText(radio), ...pieces, attr(radio, "aria-label"), attr(radio, "data-label")];
  }
  function confirmedLabel(item) {
    const control = item.control;
    if (item.domKind === "checkbox") return false;
    if (item.domKind === "radio") {
      if (!control.label || !CONFIRMED_LABEL_SOURCES.has(control.labelSource)) return false;
      const label = optionKey(control.label);
      return !(control.elements || [control.element]).some(radio => radioOptionTexts(radio).some(text => optionKey(text) === label));
    }
    if (optionRole(item.element || control.element)) return false;
    return control.label ? CONFIRMED_LABEL_SOURCES.has(control.labelSource) : Boolean(attr(control.element, "aria-label"));
  }

  // 一个候选写成一行。所有来自网页的文字都先脱敏、截断到 40 字。
  // labelRedact：确认是题目标签的文字用它（放行常见两字题目词），见 createRedactor。
  // labels：编号 → 按题目规则发出去的那段题目文字（没被遮的才记），validateSpec 只对和它一样的模型题目用题目规则。
  function lineFor(item, redact, labelRedact = null, labels = null) {
    if (item.type === "button") {
      const kind = item.link ? "link" : item.submit ? "button[submit]" : "button";
      return `${item.ref} ${kind} "${redact(item.text, MAX_BUTTON_TEXT)}"${item.crossSite ? " 跨站" : item.leaves ? " 跨页" : ""}`;
    }
    const control = item.control;
    const el = item.element;
    const parts = [item.ref, describeKind(item)];
    const library = libraryOf(item.root || el);
    if (library) parts.push(`lib=${library}`);
    if (item.shape) parts.push(`外观=${item.shape}`);
    const placeholder = attr(el, "placeholder");
    if (placeholder) parts.push(`ph="${redact(placeholder, MAX_SEGMENT)}"`);
    if (item.domKind === "radio") {
      const options = control.elements.map(radioOptionText).filter(Boolean).slice(0, MAX_OPTIONS)
        .map(text => redact(text, MAX_OPTION_TEXT));
      if (options.length) parts.push(`选项="${options.join("/")}"`);
    }
    if (item.domKind === "checkbox") {
      const own = radioOptionText(el);
      if (own && own !== control.label) parts.push(`"${redact(own, MAX_SEGMENT)}"`);
    }
    if (control.disabled) parts.push("禁用");
    else if (el.readOnly && !["custom-select", "cascader", "date"].includes(item.domKind)) parts.push("只读");
    if (el.getAttribute?.("aria-required") === "true" || el.required) parts.push("必填");
    if (control.chrome) parts.push("页头");
    if (item.domKind === "unsupported") parts.push("暂不支持");
    const label = control.label || attr(el, "aria-label");
    if (!label) return parts.join(" ");
    const confirmed = Boolean(labelRedact) && confirmedLabel(item);
    const shown = confirmed ? labelRedact(label, MAX_SEGMENT) : redact(label, MAX_SEGMENT);
    if (confirmed && labels && shown && shown !== REDACTED) labels.set(item.ref, shown);
    return `${parts.join(" ")} ← ${shown}`;
  }

  // 把候选排成区块。区块标题取最近的标题文字，字段自己的区块（field-scan 判断的）优先。
  // 题目一类的文字先暂存，跟着下一个控件进同一个区块；和某个控件题目相同的不再重复列出。
  // clues（#226 站点配方）：控件前面紧挨着的那段题目文字（已脱敏），没有题目的输入框靠它在下次重新找到。
  // shownLabels：见 lineFor 的 labels。
  function toBlocks(items, redact, titles = new Map(), clues = new Map(), labelRedact = null, shownLabels = null) {
    const blocks = [];
    let current = null;
    let pending = [];
    const labels = new Set(items.filter(item => item.type === "control" && item.control?.label)
      .map(item => normalizeForOverlap(item.control.label)));
    const open = (title, frame = null) => {
      current = { title, frame, lines: [], refs: [] };
      blocks.push(current);
    };
    const flush = () => {
      if (!pending.length) return;
      if (!current) open("", null);
      current.lines.push(...pending);
      pending = [];
    };
    for (const item of items) {
      if (item.type === "frame") { flush(); open(`同源框架 ${item.frame}`, item.frame); continue; }
      if (item.type === "frame-end") { flush(); open("", null); continue; }
      if (item.type === "heading") {
        const title = redact(item.text);
        if (title && title !== current?.title) { flush(); open(title, current?.frame ?? null); }
        continue;
      }
      if (item.type === "text") {
        if (labels.has(normalizeForOverlap(item.text))) continue;
        const text = redact(item.text);
        if (text) pending.push({ text: `文字 "${text}"`, clue: true, shape: "text", raw: text });
        continue;
      }
      if (!current) open("", null);
      const section = item.control?.section ? redact(item.control.section) : "";
      if (section && section !== current.title && current.lines.some(line => !line.clue)) open(section, current.frame);
      else if (section && !current.title) current.title = section;
      const clue = pending.length ? pending[pending.length - 1].raw || "" : "";
      flush();
      if (clue && item.type === "control") clues.set(item.ref, clue);
      const text = lineFor(item, redact, labelRedact, shownLabels);
      current.lines.push({ text, ref: item.ref, shape: text.replace(/^e\d+\s/, ""), clue: false, control: item.type === "control" });
      current.refs.push(item.ref);
      titles.set(item.ref, current.title || "");
    }
    flush();
    return blocks.filter(block => block.lines.length);
  }

  function blockText(block) {
    const header = block.title ? `[区块] ${block.title}` : "[区块]";
    return [header, ...block.lines.map(line => `  ${line.text}`)].join("\n");
  }

  // 单个区块就超过一份的上限：按行切成几段，后面几段的标题加「（续）」，各自当一个区块装份（不截断）。
  // room：当前这一份还剩的地方，第一段先把它填满；连第一行都放不下就从下一份开始。
  // 续写的标题连「（续）」也不超过 40 字。
  const continued = title => `${clip(title, MAX_SEGMENT - 3)}（续）`;
  function splitBlock(block, maxChars, room = maxChars) {
    const pieces = [];
    let lines = [];
    let length = 0;
    let limit = room;
    const title = () => (pieces.length ? continued(block.title) : block.title);
    const header = () => blockText({ title: title(), lines: [] }).length + 1;
    const close = () => {
      pieces.push({ ...block, title: title(), lines, refs: lines.filter(item => item.ref).map(item => item.ref) });
      lines = [];
      length = 0;
    };
    for (const line of block.lines) {
      if (header() + length + line.text.length + 3 > limit) {
        if (lines.length) close();
        limit = maxChars;
      }
      lines.push(line);
      length += line.text.length + 3;
    }
    if (lines.length) close();
    return pieces;
  }

  // 按区块依次装份，一份不超过 maxChars。返回每份的区块列表和切开的区块数。
  // fill：整块装不进当前这一份剩下的地方时也切开，先填满这一份（整块装份超过份数上限时才这样，见 fitBlocks）。
  function packBlocks(blocks, maxChars, fill = false) {
    const parts = [];
    let current = [];
    let size = 0;
    let split = 0;
    for (const original of blocks) {
      const whole = blockText(original).length + 1;
      const pieces = whole > maxChars || (fill && current.length && size + whole > maxChars)
        ? splitBlock(original, maxChars, maxChars - size) : [original];
      if (pieces.length > 1) split += 1;
      for (const block of pieces) {
        const length = blockText(block).length + 1;
        if (size + length > maxChars && current.length) {
          parts.push(current);
          current = [];
          size = 0;
        }
        current.push(block);
        size += length;
      }
    }
    if (current.length) parts.push(current);
    return { parts, split };
  }

  const partOf = list => ({ text: list.map(blockText).join("\n"), refs: list.flatMap(block => block.refs) });

  // 一行就比一份的上限还长（#653 评审 C5）：截到一份正好放得下，装份时它就单独占一份。截过的控件还会发出去，
  // 单独计进 clippedControls（#653 评审 B6）；truncatedControls 只算丢掉的份里没发出去的。
  // 现在每一行里网页写的文字都截过（每段 40 字、选项最多 6 个），这里只是兜底。返回截过的控件编号，
  // build 装完份以后只数留下来的份里的（#649 D 跟进 B7）：落在丢掉的份、折叠掉的行里的，已经算进 truncatedControls / collapsed。
  function clipLongLines(blocks, maxChars) {
    const clipped = new Set();
    for (const block of blocks) {
      const header = Math.max(blockText({ title: block.title, lines: [] }).length, blockText({ title: continued(block.title), lines: [] }).length) + 1;
      const room = maxChars - header - 3;
      for (const line of block.lines) {
        if (line.text.length <= room) continue;
        line.text = `${line.text.slice(0, Math.max(0, room - 1)).replace(/[\uD800-\uDBFF]$/, "")}…`;
        if (line.control && line.ref) clipped.add(line.ref);
      }
    }
    return clipped;
  }

  // #649 先按区块拆成最多 maxParts 份；整块装超过份数时把每一份填满（区块可以接着写进下一份）；
  // 还放不下才依次：去掉离控件远的文字 → 折叠重复的行 → 折叠重复的条目区块。
  // 每一步之后重新装份，装得下就停。仍超过 maxParts 份时只留前面几份，后面的控件数记进 truncatedControls。
  function fitBlocks(blocks, maxChars, maxParts, stats) {
    const pack = list => {
      const whole = packBlocks(list, maxChars);
      return whole.parts.length > maxParts ? packBlocks(list, maxChars, true) : whole;
    };
    let working = blocks.map(block => ({ ...block, lines: [...block.lines], refs: [...block.refs] }));
    let packed = pack(working);
    if (packed.parts.length > maxParts) {
      for (const block of working) {
        const before = block.lines.length;
        block.lines = block.lines.filter(line => !line.clue);
        stats.droppedText += before - block.lines.length;
      }
      working = working.filter(block => block.lines.length);
      packed = pack(working);
    }
    if (packed.parts.length > maxParts) {
      // 同一区块里连续 3 行以上结构相同（表格的每一行、一长串勾选框）：保留前 3 行。
      for (const block of working) {
        const kept = [];
        for (let i = 0; i < block.lines.length;) {
          let j = i + 1;
          while (j < block.lines.length && block.lines[j].shape === block.lines[i].shape) j += 1;
          const run = block.lines.slice(i, j);
          if (run.length > 3) {
            kept.push(...run.slice(0, 3), { text: `…同结构 ${run.length - 3} 行`, clue: true, shape: "collapsed" });
            stats.collapsed += run.length - 3;
          } else kept.push(...run);
          i = j;
        }
        block.lines = kept;
        block.refs = kept.filter(line => line.ref).map(line => line.ref);
      }
      packed = pack(working);
    }
    if (packed.parts.length > maxParts) {
      // 标题和行结构都跟前一个区块一样的重复条目区块（教育经历 1、2、3…）：只留第一个。
      const kept = [];
      for (const block of working) {
        const previous = kept[kept.length - 1];
        const key = b => `${String(b.title).replace(/[0-9０-９一二三四五六七八九十]+/g, "#")}\n${b.lines.map(l => l.shape).join("\n")}`;
        if (previous && key(previous) === key(block)) {
          previous.repeats = (previous.repeats || 0) + 1;
          stats.collapsed += block.refs.length;
          continue;
        }
        kept.push(block);
      }
      for (const block of kept) {
        if (block.repeats) block.lines.push({ text: `…同结构 ${block.repeats} 组`, clue: true, shape: "collapsed" });
      }
      working = kept;
      packed = pack(working);
    }
    stats.splitBlocks = packed.split;
    if (packed.parts.length > maxParts) {
      const dropped = packed.parts.slice(maxParts);
      stats.truncated = true;
      stats.droppedParts = dropped.length;
      stats.truncatedControls = dropped.flat().reduce((sum, block) => sum + block.lines.filter(line => line.control).length, 0);
    }
    return packed.parts.slice(0, maxParts).map(partOf);
  }

  // #649 动作之后的第二轮：第一轮的每一份里，元素和文字都没变的整份沿用第一轮的分析，只有变了的要重新分析。
  // 按第一轮的份分组：每一行跟着它的元素在第一轮所在的那一份走，新出现的行跟着前一行；第一轮被拆到几份里的区块
  // 在同样的地方切开，后面几段的标题加「（续）」，和第一轮一样。
  // 每组和第一轮那一份逐字相同（编号换回第一轮的）就标 same 和编号对照 refMap，否则这一组单独装份。
  // 第一轮去掉过文字、折叠过或丢过份时，两轮的内容对不上，不这样做；分组后超过 maxParts 份也不这样做（返回 null）。
  function anchoredParts(blocks, previous, nodes, maxChars, maxParts, stats) {
    const before = previous?.stats;
    if (!before || !Array.isArray(previous.parts) || !previous.nodes || before.droppedText || before.collapsed || before.droppedParts) return null;
    const oldPart = new Map();
    const oldRef = new Map();
    previous.parts.forEach((part, index) => part.refs.forEach(ref => {
      const element = previous.nodes.get(ref)?.element;
      if (!element) return;
      // 一个元素在第一轮出现两次：对不上，这个元素当新的算。
      if (oldRef.has(element)) { oldRef.set(element, ""); return; }
      oldPart.set(element, index);
      oldRef.set(element, ref);
    }));
    const elementOf = ref => nodes.get(ref)?.element;
    const groups = previous.parts.map(() => []);
    let group = 0;
    for (const block of blocks) {
      let piece = null;
      let pieces = 0;
      for (const line of block.lines) {
        const hit = line.ref ? oldPart.get(elementOf(line.ref)) : undefined;
        if (hit !== undefined && hit > group) {
          // 这一段已经有第一轮前一份的元素：从这一行起是下一段。还没有的（只有题目文字）整段跟过去。
          if (piece?.refs.length) piece = null;
          group = hit;
        }
        if (!piece) {
          piece = { ...block, title: pieces ? continued(block.title) : block.title, lines: [], refs: [] };
          pieces += 1;
          groups[group].push(piece);
        } else if (!piece.refs.length && piece.group !== group) {
          groups[piece.group].splice(groups[piece.group].indexOf(piece), 1);
          groups[group].push(piece);
        }
        piece.group = group;
        piece.lines.push(line);
        if (line.ref) piece.refs.push(line.ref);
      }
    }
    const parts = [];
    let split = 0;
    groups.forEach((list, index) => {
      if (!list.length) return;
      const signature = list.map(block => blockText({ ...block, lines: block.lines.map(line => (line.ref
        ? { ...line, text: line.text.replace(/^e\d+/, oldRef.get(elementOf(line.ref)) || "e0") } : line)) })).join("\n");
      // 沿用的份也要放得下这一轮的上限（两轮上限一样时总是成立；#653 评审，CodeRabbit），放不下就重新装份。
      const whole = partOf(list);
      // refMap 要一一盖住这一轮这一份的每个编号和第一轮那一份的每个编号（#653 评审 C6），盖不全就重新发。
      const oldRefs = previous.parts[index].refs;
      const refMap = new Map(whole.refs.map(ref => [oldRef.get(elementOf(ref)), ref]).filter(([old]) => old && oldRefs.includes(old)));
      const covered = refMap.size === whole.refs.length && refMap.size === oldRefs.length;
      if (signature === previous.parts[index].text && whole.text.length <= maxChars && covered) {
        parts.push({ ...whole, same: index, refMap });
        return;
      }
      const packed = packBlocks(list, maxChars);
      split += packed.split;
      parts.push(...packed.parts.map(partOf));
    });
    if (parts.length > maxParts) return null;
    stats.splitBlocks = split;
    stats.reusedParts = parts.filter(part => part.same !== undefined).length;
    return parts;
  }

  // 生成大纲。options：isVisible、exclude（跳过插件自己的界面）、resumeValues（脱敏用）、
  // fieldScan（content 里是 self.ResumeProFieldScan）、maxChars、maxParts；
  // modelOutline（默认关，#649）：这份大纲要发给模型（content.js 深度分析的 buildOutline 传）。开了才放行题目里的
  // 常见两字题目词、Cookie 设置这类文案（见 createRedactor、cookieCredential）；不开就是原来的规则（配方、错误报告）。
  // previous：动作之前那一轮的大纲（#649），没变的整份标 same，见 anchoredParts。
  function build(doc, options = {}) {
    const model = options.modelOutline === true;
    const redact = createRedactor(options.resumeValues || [], { labelWords: model, cookieWording: model });
    const labelRedact = model ? (text, max) => redact(text, max, LABEL) : null;
    const stats = { candidates: 0, controls: 0, buttons: 0, frames: 0, crossOriginFrames: 0, shadowRoots: 0,
      skippedSecret: 0, skippedFile: 0, droppedText: 0, collapsed: 0, droppedParts: 0, truncated: false, truncatedControls: 0, clippedControls: 0,
      splitBlocks: 0, reusedParts: 0, elementCapped: false, chars: 0, parts: 0 };
    const isVisible = el => {
      try { return Boolean((options.isVisible || defaultVisible)(el)); } catch { return false; }
    };
    const exclude = el => {
      try { return Boolean(options.exclude?.(el)); } catch { return false; }
    };
    const ctx = { fieldScan: options.fieldScan || scope.ResumeProFieldScan, isVisible, exclude, stats, items: 0, frame: null };
    const items = collectScope(doc, ctx, 0);
    const nodes = new Map();
    let next = 1;
    for (const item of items) {
      if (item.type !== "control" && item.type !== "button") continue;
      item.ref = `e${next++}`;
      nodes.set(item.ref, item);
      if (item.type === "control") stats.controls += 1;
      else stats.buttons += 1;
    }
    stats.candidates = nodes.size;
    // titles：编号 → 所在区块的标题（已脱敏），#225 预览「基本信息：编辑」时用。
    const titles = new Map();
    const clues = new Map();
    // labels（#653 评审 A3）：编号 → 大纲里按题目规则发出去的题目文字，模型回来的题目和它一样才放行两字题目词。
    const labels = new Map();
    const blocks = toBlocks(items, redact, titles, clues, labelRedact, labels);
    const maxChars = options.maxChars || MAX_CHARS;
    const maxParts = options.maxParts || MAX_PARTS;
    const clipped = clipLongLines(blocks, maxChars);
    const parts = (options.previous && anchoredParts(blocks, options.previous, nodes, maxChars, maxParts, stats))
      || fitBlocks(blocks, maxChars, maxParts, stats);
    stats.clippedControls = parts.reduce((sum, part) => sum + part.refs.filter(ref => clipped.has(ref)).length, 0);
    stats.parts = parts.length;
    stats.chars = parts.reduce((sum, part) => sum + part.text.length, 0);
    return { parts, nodes, stats, redact, titles, clues, labels };
  }

  // #497 错误报告私有层里的页面大纲：只取出错字段（targets 里的元素）所在区块的标题和它们前后各 EXCERPT_AROUND 行，
  // 出错的那一行行首写「>」。和 build 同一套控件、同一套脱敏。选项有一项被藏成「〔内容〕」时，藏起来的那项多半就是
  // 资料里的值，等于标出了要选哪一项：这种选项列表整段换成「（略）」；复选框自己的文字一律不带。
  const EXCERPT_AROUND = 3;
  const EXCERPT_CHARS = 2500;
  const CLASS_HINT_TOKEN = /^(?:[a-z][a-z0-9]{0,15}[-_]{1,2})+(?:select|selector|dropdown|combobox|combo|picker|cascader|date|datepicker|calendar|input|textarea|radio|checkbox|switch)(?:[-_]{1,2}[a-z0-9]+)?$/i;
  const GENERIC_CLASS_HINT = /^(?:form[-_](?:control|input|select|field|item)|input[-_](?:box|wrap|wrapper|group|inner|field)|select[-_](?:box|wrap|wrapper|input)|field[-_](?:input|control|select)|text[-_]?input|custom[-_]?select|css-[-a-z0-9]+|sc-[-a-z0-9]+)$/i;
  function customClassHint(el) {
    if (libraryOf(el)) return "";
    for (let current = el, depth = 0; current && depth <= 4; current = current.parentElement, depth += 1) {
      const tokens = typeof current.className === "string" ? current.className.split(/\s+/) : [];
      for (const token of tokens) {
        if (token.length <= 36 && CLASS_HINT_TOKEN.test(token) && !GENERIC_CLASS_HINT.test(token)) {
          return token;
        }
      }
    }
    return "";
  }

  function excerptMeta(item, redact) {
    if (!item || item.type !== "control") return [];
    const extra = [];
    const cls = customClassHint(item.root || item.element);
    if (cls && !sensitiveShape(cls) && redact(cls, 40) === cls) extra.push(`cls=${cls}`);
    if (item.control?.outsideForm) extra.push("区域外");
    const label = item.control?.label || attr(item.element, "aria-label");
    if (!label) {
      const rawName = attr(item.element, "name");
      if (/^[A-Za-z][A-Za-z0-9_.-]{0,39}$/.test(rawName) && !sensitiveShape(rawName) && redact(rawName, 40) === rawName) {
        extra.push(`name=${rawName}`);
      }
      const nearby = item.control?.nearbyText ? redact(item.control.nearbyText, MAX_SEGMENT) : "";
      if (nearby) extra.push(`邻近="${nearby}"`);
    }
    return extra;
  }

  function excerpt(doc, targets, options = {}) {
    const wanted = new Set(Array.from(targets || []).filter(Boolean));
    if (!wanted.size) return "";
    // 错误报告不放行题目里的两字词（#649 只放开深度分析发给模型的大纲），也不沿用上一轮。
    const built = build(doc, { ...options, maxChars: Number.MAX_SAFE_INTEGER, maxParts: 1, modelOutline: false, previous: null });
    const refs = new Set();
    for (const [ref, item] of built.nodes) {
      if (item.type !== "control") continue;
      if ([item.element, ...(item.elements || []), item.root].some(el => el && wanted.has(el))) refs.add(ref);
    }
    if (!refs.size) return "";
    const lines = built.parts.map(part => part.text).join("\n").split("\n");
    const keep = new Set();
    let header = -1;
    lines.forEach((line, at) => {
      if (line.startsWith("[区块]")) { header = at; return; }
      const ref = /^ {2}(e\d+) /.exec(line)?.[1];
      if (!ref || !refs.has(ref)) return;
      if (header >= 0) keep.add(header);
      for (let near = Math.max(header + 1, at - EXCERPT_AROUND); near <= Math.min(lines.length - 1, at + EXCERPT_AROUND); near += 1) {
        if (lines[near].startsWith("[区块]")) break;
        keep.add(near);
      }
    });
    const out = [];
    let last = -1;
    for (const at of [...keep].sort((a, b) => a - b)) {
      if (last >= 0 && at > last + 1) out.push("  …");
      let line = lines[at].replace(/ 选项="[^"]*"/, match => (match.includes(REDACTED) ? " 选项=（略）" : match));
      // 复选框自己的文字是 lineFor 里前面带空格的那一段引号（ph="…" 的引号前是等号）。
      if (/^ {2}e\d+ checkbox\b/.test(line)) line = line.replace(/ "[^"]*"/, "");
      const ref = /^ {2}(e\d+) /.exec(line)?.[1];
      if (ref && refs.has(ref)) {
        const extra = excerptMeta(built.nodes.get(ref), built.redact);
        if (extra.length) {
          const arrow = line.indexOf(" ← ");
          line = arrow >= 0 ? `${line.slice(0, arrow)} ${extra.join(" ")}${line.slice(arrow)}` : `${line} ${extra.join(" ")}`;
        }
        line = `>${line.slice(1)}`;
      }
      out.push(line);
      last = at;
    }
    const text = out.join("\n");
    return text.length > EXCERPT_CHARS ? text.slice(0, Math.max(0, text.lastIndexOf("\n", EXCERPT_CHARS))) : text;
  }

  const api = { MAX_SEGMENT, MAX_CHARS, MAX_PARTS, MAX_BUTTON_TEXT, REDACTED, LABEL, LABEL_WORDS, build, createRedactor, sensitiveShape, domKindOf,
    describeButton, libraryOf, normalizeForOverlap, excerpt };
  scope.ResumeProPageOutline = api;
  try { if (typeof module === "object" && module && typeof module.exports === "object") module.exports = api; } catch { /* a page element or frame named "module" (#275) */ }
})(typeof self !== "undefined" ? self : globalThis);

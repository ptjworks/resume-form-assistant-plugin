import {
  CALENDAR_CLASS,
  DEFAULT_CALENDAR_CELL,
  SELECTED_TOKEN,
  dateHint,
  dateTarget,
  isPresentDate as coreIsPresentDate,
  monthOf,
  pad2,
  parseCalendarView,
  rangePanels,
  shownDate,
  yearMonthOf,
  yearOf
} from "../core/calendar.js";
import {
  COUNTRY_NAMES,
  PATH_SEPARATORS,
  defaultShown,
  dialogOf as coreDialogOf,
  dialogRegionMatches,
  domesticGroup,
  innerPopup,
  press,
  pressSpot,
  shownText as coreShownText,
  trim,
  visibleDialogs as coreVisibleDialogs
} from "../core/dom.js";
import {
  activationTarget,
  activeMark,
  bilingualAlternatives,
  clickTarget,
  confirmButton,
  countryOption,
  createEmptyStateTracker,
  disabledMark,
  hasGenericEmptyText,
  isChecked,
  isCheckedNode,
  isExpandableOption,
  markLimit,
  matchOption as match,
  optionSearchPlan,
  optionTarget,
  sameOption
} from "../core/options.js";
import {
  BASE_VIRTUAL_MARKS,
  partialList as corePartialList,
  scanList as coreScanList
} from "../core/virtual-list.js";
import { captureControlSkeleton } from "../core/dom-skeleton.js";

// DOM-only custom controls orchestrator. All library-specific drivers are
// injected via `{ drivers }` from `src/controls/index.js` with null-safe defaults.
export function initCustomControls(scope, { drivers = {} } = {}) {
  const F = {
    FUSION_COLLAPSED_TAG: /(?!)/,
    FUSION_FLOATING_LAYERS: "",
    FUSION_OPTION_LABEL_SELECTOR: "",
    FUSION_OPTION_SELECTOR: "",
    FUSION_POPUP_SHELL: "",
    FUSION_DISABLED_CLASS: "",
    dismissFusionLayer: async () => {},
    fusionAutoComplete: () => false,
    fusionConfirmButton: () => null,
    fusionDatePanel: () => null,
    fusionDriver: null,
    fusionIsSearchable: () => false,
    fusionIsTagMode: () => false,
    fusionLayerClosed: (layer, h) => !layer?.isConnected || !h.visible(layer),
    fusionListLimit: (base) => base,
    fusionMultiTags: () => null,
    fusionOverlayClosing: () => false,
    fusionSingleValues: () => [],
    fusionTrigger: (info) => info.root,
    isFusionSrOnly: () => false,
    parseFusionCalendarView: parseCalendarView,
    pickFusionDate: async () => ({ reason: "unsupported_control" }),
    pickFusionRange: async () => ({ reason: "unsupported_control" }),
    ...(drivers.fusion || {})
  };
  const I = {
    IVIEW_CALENDAR_CELL: "",
    IVIEW_DATE_PICKER: "",
    IVIEW_DIALOG_SELECTORS: "",
    IVIEW_FLOATING_LAYERS: "",
    iviewCalendarNear: () => null,
    iviewDriver: null,
    iviewFilterInput: () => null,
    iviewHiddenInput: () => null,
    iviewSelectLoading: () => false,
    iviewSelectOpen: () => false,
    iviewSelectOptionDisabled: () => false,
    iviewSelectOptionNodes: () => [],
    iviewSelectPopup: () => null,
    iviewSelectTrigger: (info) => info.combo || info.root,
    iviewSelectedTexts: () => [],
    iviewSelection: () => null,
    parseIviewCalendarView: parseCalendarView,
    pickIviewDate: async () => ({ reason: "unsupported_control" }),
    ...(drivers.iview || {})
  };
  const A = {
    ANTD_CASCADER_ITEM_SELECTOR: "",
    ANTD_CASCADER_MENU_SELECTOR: "",
    ANTD_CASCADERS: "",
    ANTD_DIALOG_CLOSE_SELECTOR: "",
    ANTD_DIALOG_SELECTORS: "",
    ANTD_DISABLED_OPTION_SELECTOR: "",
    ANTD_EMPTY_SELECTOR: "",
    ANTD_FLOATING_LAYERS: "",
    ANTD_MODAL_TITLE_SELECTOR: "",
    ANTD_OPTION_LABEL_SELECTOR: "",
    ANTD_OPTION_SELECTOR: "",
    ANTD_POPUPS: "",
    ANTD_POPUP_SHELLS: "",
    ANTD_ROOTS: "",
    ANTD_SPIN_SELECTOR: "",
    ANTD_TABS_ACTIVE_DISABLED_SELECTOR: "",
    ANTD_TABS_TAB_SELECTOR: "",
    antdAutoComplete: () => false,
    antdCascaderActive: () => false,
    antdCss: (node, selector) => scope.ResumeProAntdPrefix?.css(node, selector) ?? selector,
    antdDriver: null,
    antdEmptyMarker: () => null,
    createAntdEmptyWait: (tracker) => tracker.settledAfterLoading,
    antdIsEmptyPopup: () => false,
    antdSelectLoading: () => false,
    antdIsSearchableRoot: () => false,
    antdLibraryVersion: () => "",
    antdMultiTags: () => null,
    antdNotFound: () => false,
    antdPeriodShown: () => "",
    antdSelectTrigger: (info) => info.combo || info.root,
    antdSelectedValues: () => [],
    antdTreeOptionMarked: () => false,
    antdTreeOptionNodes: () => [],
    antdTreeOptions: () => [],
    isAntdCalendarFollowsTyping: () => false,
    isAntdTreePopup: () => false,
    pickAntdPeriod: async () => ({ reason: "unsupported_control" }),
    ...(drivers.antd || {})
  };
  const E = {
    ELEMENT_AUTOCOMPLETE_ROOT: "",
    ELEMENT_CASCADER_LABEL_SELECTOR: "",
    ELEMENT_CASCADER_MENU_SELECTOR: "",
    ELEMENT_CASCADER_NODE_SELECTOR: "",
    ELEMENT_CASCADER_ROOT: "",
    ELEMENT_DIALOG_CLOSE_SELECTOR: "",
    ELEMENT_DIALOG_SELECTORS: "",
    ELEMENT_FLOATING_LAYERS: "",
    ELEMENT_POPUP_SHELLS: "",
    ELEMENT_ROOTS: "",
    ELEMENT_VIRTUAL_LIST_SELECTOR: "",
    elementCascadeChecked: () => false,
    elementCascaderActive: () => false,
    elementCascaderStrictRadio: () => null,
    elementDriver: null,
    elementIsSearchable: () => false,
    elementLibraryVersion: () => "",
    elementMultiTags: () => null,
    elementSelectEmpty: () => false,
    elementSelectLoading: () => false,
    elementSelectOptionNodes: (popup) => Array.from(popup.querySelectorAll('[role="option"]')),
    elementSelectTrigger: (info) => info.combo || info.root,
    elementSelectedValues: () => [],
    hasElementCascaderHoverZone: () => false,
    hasOpenElementPopup: () => false,
    hoverElementTrigger: () => null,
    isElementCascaderBranch: () => false,
    isElementMultiplePopup: () => false,
    ...(drivers.element || {})
  };
  const R = {
    ARCO_CASCADER_LABEL_SELECTOR: "",
    ARCO_CASCADER_MENU_SELECTOR: "",
    ARCO_CASCADER_NODE_SELECTOR: "",
    ARCO_CASCADER_ROOT: "",
    ARCO_DIALOG_SELECTORS: "",
    ARCO_DISABLED_OPTION_SELECTOR: "",
    ARCO_OPTION_SELECTOR: "",
    ARCO_POPUP_SHELLS: "",
    ARCO_ROOTS: "",
    arcoCascaderActivation: (node) => node,
    arcoCascaderActive: () => false,
    arcoDriver: null,
    arcoSelectTrigger: (info) => info.combo || info.root,
    arcoSelectedValues: () => [],
    ...(drivers.arco || {})
  };
  const L = {
    LAYUI_DIALOG_SELECTORS: "",
    LAYUI_DISABLED_OPTION_SELECTOR: "",
    LAYUI_SELECT_ROOT: "",
    layuiDriver: null,
    layuiOptionNodes: () => [],
    layuiPopup: () => null,
    layuiSelectedTexts: () => [],
    ...(drivers.layui || {})
  };
  const B = {
    BOSS_CASCADER_LABEL_SELECTOR: "",
    BOSS_FLOATING_LAYERS: "",
    BOSS_SEARCH_INPUT_SELECTOR: "",
    BOSS_SELECT_ROOT: "",
    BOSS_SELECTION_INPUT_SELECTOR: "",
    bossCalendar: () => null,
    bossDriver: null,
    bossOption: (list, value, _label, helpers) => sameOption(list, value, helpers),
    bossOptionNodes: () => [],
    bossPopup: () => null,
    bossSchoolRegion: () => null,
    bossSelectLoading: () => false,
    bossSelectedTexts: () => [],
    bossSelection: () => null,
    bossValueInput: () => null,
    isBossOptionDisabled: () => false,
    isBossSelectOpen: () => false,
    pickBossDate: async () => ({ reason: "unsupported_control" }),
    ...(drivers.boss || {})
  };
  const U = {
    UD_DROPDOWN: "",
    UD_ITEM: "",
    UD_TREE_NODE: "",
    isUdFreeText: () => false,
    isUdMultiple: () => false,
    isUdOption: () => false,
    isUdSelect: () => false,
    udDriver: null,
    udMultiTags: () => null,
    udOptions: () => [],
    udPopup: () => null,
    ...(drivers.ud || {})
  };
  const AR = {
    ARIA_POPUP_ROLES: '[role="listbox"], [role="tree"]',
    ARIA_WIRING: '[aria-haspopup]:not([aria-haspopup="false"]), [aria-controls], [aria-owns], [aria-expanded]',
    ariaOwnedPopup: () => ({ hasIds: false, popup: null, ambiguous: false }),
    ariaQueryInput: (info) => (info?.el?.tagName === "INPUT" ? info.el : null),
    ariaSelectedTexts: () => [],
    ariaTreeOptionNodes: () => [],
    ariaTypeAheadInput: () => null,
    hasAriaSignals: () => false,
    hasAriaWiring: () => false,
    ...(drivers.aria || {})
  };
  const G = {
    AUTOCOMPLETE_TOKEN: /(?:^|[-_])auto-?complete$/i,
    BREADCRUMB_CLASS: /breadcrumb|(?:^|[\s_-])(?:label[-_]path|path[-_]item)(?:$|[\s_-])/i,
    DATE_VALUE: /^\s*\d{4}\s*[-./年]\s*\d{1,2}/,
    EXPAND_CAMEL: /[a-z](?:Arrow|Caret|Expand)/,
    EXPAND_CLASS: /(?:^|[-_\s])(?:arrow|caret)|(?:^|[-_\s])(?:expand|expandable|has-?children|submenu|postfix)(?:$|[-_\s])/i,
    FLOATING_WORDS: "",
    GENERIC_EMPTY: /^(?:暂无数据|无匹配数据|没有数据|无数据|这里什么都没有|暂无搜索结果|加载中|搜索中|no data|no results?|loading)/i,
    GENERIC_LOADING: /^(?:加载中|搜索中|loading)/i,
    HC_INNER: ":scope > .component-container > .component-input-inner",
    LOADING_TOKEN: /(?:^|[-_])loading$/i,
    coverOf: () => null,
    dialogTrigger: () => false,
    dialogValueMatches: () => false,
    dismissPickerDialog: async () => {},
    genericOptions: () => [],
    genericPopupFrom: () => null,
    hcAlreadySelected: () => false,
    hcDialogs: () => [],
    hcValue: () => "",
    hintLayer: () => false,
    layerWord: () => false,
    looksCalendar: () => false,
    pickDialog: async () => null,
    pickHcSelector: async () => ({ reason: "unsupported_control" }),
    pickYui: async () => ({ reason: "unsupported_control" }),
    yuiBox: () => null,
    ...(drivers.generic || {})
  };

  const joinSelectors = (...parts) => parts.filter(Boolean).join(", ");
  const isBossCampus =
    typeof require === "function" ? require("./boss-campus.js").isBossCampus : scope.ResumeProIsBossCampus;

  const ROOTS = joinSelectors(A.ANTD_ROOTS, E.ELEMENT_ROOTS, R.ARCO_ROOTS, L.LAYUI_SELECT_ROOT);
  const SHELLS = joinSelectors(A.ANTD_POPUP_SHELLS, E.ELEMENT_POPUP_SHELLS, R.ARCO_POPUP_SHELLS, F.FUSION_POPUP_SHELL);
  const POPUPS = joinSelectors(SHELLS, A.ANTD_POPUPS, AR.ARIA_POPUP_ROLES);
  const MOKA_MENU = '.sd-Dropdown-dropdown, [class*="sd-Dropdown-dropdown-"]';
  const MOKA_TRIGGER = '.sd-Select-container, [class*="sd-Select-container-"]';
  const MOKA_ITEM = '.sd-Menu-content-item, [class*="sd-Menu-content-item-"]';
  const CALENDAR_CELL = joinSelectors(DEFAULT_CALENDAR_CELL, I.IVIEW_CALENDAR_CELL);
  const DIALOGS = joinSelectors(
    'dialog, [role="dialog"], [role="alertdialog"], [aria-modal="true"]',
    A.ANTD_DIALOG_SELECTORS,
    E.ELEMENT_DIALOG_SELECTORS,
    R.ARCO_DIALOG_SELECTORS,
    L.LAYUI_DIALOG_SELECTORS,
    I.IVIEW_DIALOG_SELECTORS,
    ".modal"
  );
  const REGION_TABS = joinSelectors('[role="tab"]', A.ANTD_TABS_TAB_SELECTOR);
  const VIRTUAL_MARKS = joinSelectors(BASE_VIRTUAL_MARKS, E.ELEMENT_VIRTUAL_LIST_SELECTOR);
  const FLOATING = joinSelectors(
    E.ELEMENT_FLOATING_LAYERS,
    A.ANTD_FLOATING_LAYERS,
    I.IVIEW_FLOATING_LAYERS,
    MOKA_MENU,
    U.UD_DROPDOWN,
    F.FUSION_FLOATING_LAYERS
  );
  const LAYERS = joinSelectors(
    DIALOGS,
    POPUPS,
    '[class*="popover" i], [class*="popper" i], [class*="popup" i], [class*="dropdown" i], [class*="picker-panel" i]'
  );

  const DIALOG_SETTLE_MS = 150;
  const POPUP_LEAVE_MS = 1000;
  const GENERIC_LOADING_WAITS = 4;
  const ESC_LEAVE_MS = 600;
  const NEXT_LEVEL_MS = 300;
  const DRILL_STEADY_MS = 120;
  const FREE_TEXT_OPEN_MS = 600;
  const FREE_TEXT_STEADY_MS = 500;
  const FREE_TEXT_SETTLE_MS = 1000;
  const FREE_TEXT_TYPED_MS = 1500;
  const SUGGEST_MS = 2000;
  const TYPED_DATE_MS = 300;
  const LAYER_NODES_MAX = 5000;
  const COLLAPSED_TAG = /^\+\s*\d+\s*(?:\.\.\.|…)?$/;
  const SPINNER_TOKEN = /(?:^|[-_])(?:loading|spin|spinner|spinning)$/i;

  const antdEnv = () => ({ antdPrefix: scope.ResumeProAntdPrefix });
  const antd = (node, selector) => (selector ? A.antdCss(node, selector, antdEnv()) : "");
  const isUdSelect = (info) => U.isUdSelect(info);
  const isAntdTreePopup = (popup, info) => A.isAntdTreePopup(popup, info, antdEnv());
  const antdAutoComplete = (info) => A.antdAutoComplete(info, antdEnv());
  const shown = (node) => defaultShown(node, F.isFusionSrOnly);
  const shownText = (root, el, ariaSelection = false) =>
    coreShownText(root, el, { ariaSelection, shown, extraSkipSelector: U.UD_DROPDOWN });
  const dialogOf = (node) => coreDialogOf(node, { dialogSelector: DIALOGS, expandSelector: antd });
  const visibleDialogs = (info, h) => coreVisibleDialogs(info, h, { dialogSelector: DIALOGS, expandSelector: antd });
  const isPresentDate = (text) => coreIsPresentDate(text, scope.ResumeProAIHelpers);
  const collapsedTag = (tag) => !tag.remove && (COLLAPSED_TAG.test(tag.text) || F.FUSION_COLLAPSED_TAG.test(tag.text));
  const outerPopup = (node) => (SHELLS && node?.closest?.(antd(node, SHELLS))) || node;
  const ownedPopup = (info, visible) => AR.ariaOwnedPopup(info, visible, outerPopup);
  const queryInput = (info) => AR.ariaQueryInput(info, shown, B.BOSS_SELECTION_INPUT_SELECTOR);
  const listLimit = (popup, layer) => F.fusionListLimit(layer?.isConnected && layer.contains(popup) ? layer : popup);
  const partialList = (list, popup, layer) => corePartialList(list, popup, layer, { virtualMarks: VIRTUAL_MARKS, listLimit });
  const scanList = (ctx, h, read, popup, layer, value, englishLevel) =>
    coreScanList(ctx, h, read, popup, layer, value, englishLevel, { listLimit });

  function isMokaOption(info, option, h) {
    if (!info.el.closest(MOKA_TRIGGER)) return false;
    const row = option.node.closest(MOKA_ITEM) || option.node.querySelector(MOKA_ITEM);
    return Boolean(row?.closest(MOKA_MENU) && h.visible(row) && trim(row.textContent) === option.full);
  }
  const isStructuredSingleOption = (info, option, h) => isMokaOption(info, option, h) || U.isUdOption(info, option, h);
  const genericPopupFrom = (node, info, h, minOptions = 2) =>
    G.genericPopupFrom(node, info, h, minOptions, isStructuredSingleOption);

  function describe(target) {
    const el = target?.element || target;
    const tag = el?.tagName;
    if (tag === "HC-SUPER-SELECTOR") {
      return { el, root: el, combo: el.querySelector(G.HC_INNER), library: "hc", cascade: false, multiple: false };
    }
    if (G.yuiBox(el, tag)) {
      return { el, root: target?.root || el, combo: el, library: "yui", cascade: false, multiple: false };
    }
    const bossEnv = { includeDisabled: true, isBossCampus };
    const bossDet = el ? B.bossDriver?.detect?.(el, bossEnv) : null;
    if (bossDet && bossDet.kind === "cascader") {
      return { el, root: bossDet.root, combo: el, library: "boss", cascade: true, multiple: bossDet.multiple };
    }
    const bossNode = target?.root
      ? B.BOSS_SELECT_ROOT && target.root.matches?.(B.BOSS_SELECT_ROOT) ? target.root : null
      : el;
    const bossSelectDet = bossNode ? B.bossDriver?.detect?.(bossNode, bossEnv) : null;
    if (bossSelectDet && bossSelectDet.kind === "custom-select" && bossSelectDet.root.contains(el)) {
      return {
        el,
        root: bossSelectDet.root,
        combo: B.bossSelection(bossSelectDet.root) || el,
        library: "boss",
        cascade: false,
        multiple: bossSelectDet.multiple
      };
    }
    const iviewDet = el ? I.iviewDriver?.detect?.(el, { includeDisabled: true }) : null;
    if (iviewDet && iviewDet.kind !== "date") {
      return {
        el,
        root: iviewDet.root,
        combo: I.iviewSelection(iviewDet.root) || el,
        library: "iview",
        cascade: iviewDet.kind === "cascader" || target?.controlKind === "cascader",
        multiple: iviewDet.multiple
      };
    }
    const ownedSelectDrivers = [F.fusionDriver, A.antdDriver, E.elementDriver, R.arcoDriver, L.layuiDriver].filter(Boolean);
    const detectEnv = { includeDisabled: true, fusionDateSelector: "", antdPrefix: scope.ResumeProAntdPrefix };
    for (const driver of el ? ownedSelectDrivers : []) {
      const det = driver.detect?.(el, detectEnv);
      if (det && (det.kind === "custom-select" || det.kind === "cascader")) {
        const dRoot = det.root;
        const dCombo = dRoot.matches('[role="combobox"]') ? dRoot : dRoot.querySelector('[role="combobox"]') || el;
        return {
          el,
          root: dRoot,
          combo: dCombo,
          library: driver.id,
          cascade: det.kind === "cascader" || target?.controlKind === "cascader",
          multiple: det.multiple
        };
      }
    }
    const udDet = el ? U.udDriver?.detect?.(el, { includeDisabled: true }) : null;
    const udRoot = udDet?.root || null;
    const outerGuardSel = joinSelectors(ROOTS, AR.ARIA_WIRING);
    const root =
      (udRoot
        && (!target?.root
          || target.root === udRoot
          || udRoot.contains(target.root)
          || (target.root.contains(udRoot) && !(outerGuardSel && target.root.matches?.(antd(target.root, outerGuardSel)))))
        ? udRoot
        : target?.root)
      || el;
    let library = "aria";
    if (root && (!AR.hasAriaSignals(root, el) || !AR.hasAriaWiring(root, el))) library = "generic";
    const udMultiple = Boolean(udRoot && U.isUdMultiple(root));
    if (library === "generic") {
      return { el, root, combo: el, library, cascade: target?.controlKind === "cascader", multiple: udMultiple };
    }
    const cascade = target?.controlKind === "cascader";
    const combo = root?.matches?.('[role="combobox"]') ? root : root?.querySelector?.('[role="combobox"]') || el;
    const multiple = udMultiple || combo?.getAttribute?.("aria-multiselectable") === "true";
    return { el, root, combo, library, cascade: Boolean(cascade), multiple: Boolean(multiple) };
  }

  function acceptsFreeText(ctx) {
    const el = ctx.el;
    const info = describe(ctx.entry);
    if (ctx.kind !== "custom-select" || el?.tagName !== "INPUT" || el.readOnly || el.disabled) return false;
    if (!["text", "search"].includes(el.type)) return false;
    if (antdAutoComplete(info) || F.fusionAutoComplete(info)) return true;
    if (!["aria", "generic"].includes(info.library)) return false;
    if (U.isUdFreeText(info, el)) return true;
    const autocomplete = (node) =>
      String(node?.className || "").split(/\s+/).some((token) => G.AUTOCOMPLETE_TOKEN.test(token))
      && node.querySelectorAll('input:not([type="hidden"])').length <= 1;
    if (autocomplete(info.root)) return true;
    let node = el.parentElement;
    for (let depth = 0; node && depth < 4; depth += 1, node = node.parentElement) {
      if (autocomplete(node)) return true;
    }
    return false;
  }

  function multiTags(info) {
    const { root, library } = info;
    if (!root?.isConnected) return null;
    if (library === "antd") return A.antdMultiTags(root, collapsedTag, antdEnv());
    if (library === "element") return E.elementMultiTags(root, collapsedTag);
    if (library === "fusion") return F.fusionMultiTags(root, shown, collapsedTag);
    if (isUdSelect(info)) return U.udMultiTags(root, shown, collapsedTag);
    return null;
  }

  function selectedTexts(info) {
    const { root, el, library, cascade } = info;
    if (!root?.isConnected) return null;
    if (library === "hc") return [G.hcValue(root)].filter(Boolean);
    if (library === "iview") return I.iviewSelectedTexts(root, el, shown);
    if (library === "element") {
      return E.elementSelectedValues(info, { shown, ownedPopup, collapsedTag, shownText, helpers: scope.ResumeProAIHelpers });
    }
    if (library === "arco") return R.arcoSelectedValues(root, { cascade, shown });
    if (library === "boss") return B.bossSelectedTexts(info, shown);
    if (library === "layui") return L.layuiSelectedTexts(root, el, scope.ResumeProAIHelpers);
    if (info.multiple && !cascade && (["antd", "fusion"].includes(library) || isUdSelect(info))) {
      const tags = multiTags(info);
      return tags ? tags.map((tag) => tag.text) : null;
    }
    if (library === "antd") return A.antdSelectedValues(root, el, { cascade, multiple: info.multiple, shown, collapsedTag }, antdEnv());
    if (F.fusionAutoComplete(info)) {
      const text = trim(el.tagName === "INPUT" ? el.value : "");
      return text ? [text] : [];
    }
    if (library === "fusion" && !cascade) return F.fusionSingleValues(root, el, scope.ResumeProAIHelpers);
    if (library === "generic") {
      const text = trim(el.tagName === "INPUT" ? el.value : "") || shownText(root, el);
      if (!text || scope.ResumeProAIHelpers?.isPlaceholderOption(text) || text === trim(el.getAttribute?.("placeholder"))) return [];
      return [text];
    }
    if (library === "aria") {
      return AR.ariaSelectedTexts(info, { shown, helpers: scope.ResumeProAIHelpers, extraSkipSelector: U.UD_DROPDOWN });
    }
    const value = el.tagName === "INPUT" ? trim(el.value) : el.getAttribute("role") === "combobox" ? shownText(el, el, true) : "";
    if (!value || scope.ResumeProAIHelpers?.isPlaceholderOption(value)) return [];
    return cascade ? value.split(/\s*(?:\/|>|→)\s*/).filter(Boolean) : [value];
  }

  function snapshot(target) {
    const info = describe(target);
    if (!info.root?.isConnected || !info.el?.isConnected) return null;
    return JSON.stringify({
      selection: selectedTexts(info),
      ...(info.library === "boss" && !info.cascade
        ? { committed: B.bossValueInput(info)?.value ?? null, region: B.bossSchoolRegion(info) }
        : {}),
      ...(info.library === "iview" && !info.cascade ? { committed: I.iviewHiddenInput(info.root)?.value ?? null } : {}),
      query: info.library !== "element" ? queryInput(info)?.value ?? null : null
    });
  }

  function hasExistingValue(target) {
    const info = describe(target);
    const values = selectedTexts(info);
    const query = queryInput(info);
    return values === null || values.length > 0 || Boolean(query && !query.readOnly && query.value);
  }

  function readSelection(target) {
    const info = describe(target);
    const texts = selectedTexts(info);
    return texts === null ? null : { texts, cascade: info.cascade };
  }

  function popups(doc, visible) {
    if (!POPUPS) return [];
    const all = Array.from(new Set(Array.from(doc.querySelectorAll(antd(doc, POPUPS)), outerPopup))).filter(
      (node) => visible(node) && !F.fusionOverlayClosing(node)
    );
    return all.filter((node) => !all.some((other) => other !== node && other.contains(node)));
  }

  const layerNodes = new WeakMap();
  function shownLayers(doc, visible, structuredSelect = false) {
    const View = doc.defaultView;
    const floating = (node) => ["absolute", "fixed"].includes(View?.getComputedStyle(node).position);
    const shells = new Set([
      ...popups(doc, visible),
      ...(FLOATING ? Array.from(doc.querySelectorAll(antd(doc, FLOATING))).filter(visible) : [])
    ]);
    if ((structuredSelect || isBossCampus?.(doc?.location?.hostname)) && B.BOSS_FLOATING_LAYERS) {
      doc.querySelectorAll(B.BOSS_FLOATING_LAYERS).forEach((node) => {
        if (visible(node)) shells.add(node);
      });
    }
    const worded = G.FLOATING_WORDS
      ? Array.from(doc.querySelectorAll(G.FLOATING_WORDS)).filter(
          (node) => !shells.has(node) && trim(node.textContent) && visible(node) && floating(node)
        )
      : [];
    for (const layer of worded) {
      const nodes = layer.querySelectorAll("*");
      if (nodes.length <= LAYER_NODES_MAX) layerNodes.set(layer, new WeakSet(nodes));
    }
    return new Set([...shells, ...worded]);
  }

  function staleLayer(node, info) {
    return Array.from(info.before || []).some((old) => {
      if (!old.isConnected || old.contains(info.root)) return false;
      if (node === old || node.contains(old)) return true;
      if (!old.contains(node)) return false;
      const known = layerNodes.get(old);
      return !known || known.has(node);
    });
  }

  const CASCADE_MENU_SELECTOR = joinSelectors(
    A.ANTD_CASCADER_MENU_SELECTOR,
    E.ELEMENT_CASCADER_MENU_SELECTOR,
    R.ARCO_CASCADER_MENU_SELECTOR,
    '[role="group"]'
  );
  const CASCADE_ITEM_SELECTOR = joinSelectors(
    A.ANTD_CASCADER_ITEM_SELECTOR,
    E.ELEMENT_CASCADER_NODE_SELECTOR,
    R.ARCO_CASCADER_NODE_SELECTOR,
    '[role="treeitem"]',
    '[role="option"]'
  );
  const OPTION_LABEL_SELECTOR = joinSelectors(
    A.ANTD_OPTION_LABEL_SELECTOR,
    E.ELEMENT_CASCADER_LABEL_SELECTOR,
    R.ARCO_CASCADER_LABEL_SELECTOR,
    B.BOSS_CASCADER_LABEL_SELECTOR,
    F.FUSION_OPTION_LABEL_SELECTOR
  );
  const DISABLED_OPTION_SELECTOR = joinSelectors(
    A.ANTD_DISABLED_OPTION_SELECTOR,
    ".is-disabled",
    R.ARCO_DISABLED_OPTION_SELECTOR,
    L.LAYUI_DISABLED_OPTION_SELECTOR,
    F.FUSION_DISABLED_CLASS
  );

  function optionNodes(popup, info, level, h) {
    if (info.cascade) {
      if (info.library === "boss") return B.bossOptionNodes(popup, info, level);
      if (info.library === "aria" && popup.getAttribute("role") === "tree") return AR.ariaTreeOptionNodes(popup, info, level);
      const columns = popup.querySelectorAll(antd(popup, CASCADE_MENU_SELECTOR));
      const column = columns[level];
      return column ? Array.from(column.querySelectorAll(antd(popup, CASCADE_ITEM_SELECTOR))) : [];
    }
    if (info.library === "antd" && isAntdTreePopup(popup, info)) return A.antdTreeOptionNodes(popup, antdEnv());
    if (info.library === "element") return E.elementSelectOptionNodes(popup, h);
    if (info.library === "iview") return I.iviewSelectOptionNodes(popup);
    if (info.library === "layui") return L.layuiOptionNodes(popup);
    if (info.library === "boss") return B.bossOptionNodes(popup, info, level);
    const realSelector =
      info.library === "antd"
        ? antd(popup, A.ANTD_OPTION_SELECTOR)
        : info.library === "arco"
          ? R.ARCO_OPTION_SELECTOR
          : info.library === "fusion"
            ? F.FUSION_OPTION_SELECTOR
            : "";
    const real = realSelector ? Array.from(popup.querySelectorAll(realSelector)) : [];
    return real.length ? real : Array.from(popup.querySelectorAll('[role="option"]'));
  }

  function options(popup, info, level, h) {
    if (
      (info.library === "generic" || (info.library === "aria" && !info.cascade && !popup.querySelector?.('[role="option"]')))
      && isUdSelect(info)
      && ((U.UD_DROPDOWN && popup.matches?.(U.UD_DROPDOWN)) || (U.UD_ITEM && popup.querySelector?.(U.UD_ITEM)))
    ) {
      const ud = U.udOptions(popup, h);
      if (ud.length || (U.UD_TREE_NODE && Array.from(popup.querySelectorAll(U.UD_TREE_NODE)).some(h.visible))) return ud;
    }
    if (info.library === "generic") return G.genericOptions(popup, h).filter((option) => !G.layerWord(option, popup));
    const nodes = optionNodes(popup, info, level, h).filter(h.visible);
    if (info.library === "antd" && !info.cascade && A.antdNotFound(popup, nodes, G.GENERIC_EMPTY, antdEnv())) return [];
    if (info.library === "antd" && !info.cascade && isAntdTreePopup(popup, info)) {
      return A.antdTreeOptions(popup, nodes, h, antdEnv());
    }
    return nodes.map((node) => {
      const label = (OPTION_LABEL_SELECTOR && node.querySelector(antd(node, OPTION_LABEL_SELECTOR))) || node;
      const text =
        info.library === "aria" && info.cascade
          ? trim(
              node.getAttribute("aria-label")
                || Array.from(node.childNodes)
                  .filter((child) => child.nodeType !== 1 || !child.matches('[role="group"]'))
                  .map((child) => child.textContent)
                  .join(" ")
            )
          : trim(label.textContent);
      return {
        node,
        text,
        value: node.getAttribute("data-value") ?? node.getAttribute("value") ?? text,
        disabled:
          node.getAttribute("aria-disabled") === "true"
          || Boolean(DISABLED_OPTION_SELECTOR && node.matches(antd(node, DISABLED_OPTION_SELECTOR)))
          || (info.library === "boss" && B.isBossOptionDisabled(node))
          || (info.library === "iview" && I.iviewSelectOptionDisabled(node))
          || Boolean(node.disabled)
      };
    });
  }

  function calendarView(layer, h, info = null) {
    if (info?.library === "fusion") return F.parseFusionCalendarView(layer, h);
    if (info?.library === "iview") return I.parseIviewCalendarView(layer, h);
    return parseCalendarView(layer, h);
  }

  function calendarNear(info, h) {
    if (info.library === "iview") return I.iviewCalendarNear(info, h, staleLayer);
    const doc = info.el.ownerDocument;
    const c = info.root.getBoundingClientRect();
    const near = (r) => r.right > c.left - 16 && r.left < c.right + 16 && r.top <= c.bottom + 60 && r.bottom >= c.top - 60;
    const found = Array.from(doc.querySelectorAll("[class]")).filter(
      (el) =>
        CALENDAR_CLASS.test(String(el.getAttribute("class")))
        && h.visible(el)
        && !el.contains(info.root)
        && (!info.root.contains(el) || innerPopup(el, info.root, info.el))
        && !staleLayer(el, info)
    );
    const outermost = (panels) => panels.filter((el) => !panels.some((other) => other !== el && other.contains(el)));
    const isNear = (el) => near(el.getBoundingClientRect());
    const marked = [];
    const unmarked = [];
    for (const el of found) (el.querySelector(CALENDAR_CELL) ? marked : unmarked).push(el);
    const known = outermost(marked).filter(isNear);
    const nearby = known.length ? known : outermost(unmarked.filter((el) => isNear(el) && calendarView(el, h, info).mode));
    return nearby.length === 1 ? nearby[0] : null;
  }

  const driverDeps = () => ({
    shown,
    shownLayers,
    staleLayer,
    pickDate,
    clickRange,
    leaveCalendar,
    dialogOf,
    pressSpot,
    press,
    isBossCampus,
    escLeaveMs: ESC_LEAVE_MS,
    popupLeaveMs: POPUP_LEAVE_MS
  });

  const pickIviewDate = (ctx, raw, h, info, state) => I.pickIviewDate(ctx, raw, h, info, state, driverDeps());
  const pickBossDate = (ctx, raw, h) => B.pickBossDate(ctx, raw, h, driverDeps());
  const pickFusionDate = (ctx, raw, h) => F.pickFusionDate(ctx, raw, h, driverDeps());
  const pickFusionRange = (ctx, want, boxes, h) => F.pickFusionRange(ctx, want, boxes, h, driverDeps());
  const periodShown = (entry) => A.antdPeriodShown(entry, antdEnv());
  const pickPeriod = (ctx, raw, h) => A.pickAntdPeriod(ctx, raw, h, { leaveCalendar }, antdEnv());

  async function pickPresent(ctx, h, layer, info) {
    const marks = Array.from(layer.querySelectorAll("*")).filter(
      (el) => h.visible(el) && isPresentDate(el.textContent) && !Array.from(el.children).some((child) => isPresentDate(child.textContent))
    );
    if (marks.length !== 1) return { reason: "no_option_match" };
    const target = marks[0].closest("label") || marks[0];
    const reason = h.click(optionTarget(target), ctx, true);
    if (reason) return { reason };
    const accepted = () =>
      info.library === "boss-date"
        ? isPresentDate(info.el.value) && (!layer.isConnected || !h.visible(layer))
        : (selectedTexts(info) || []).some(isPresentDate) || isChecked(target);
    const done = await h.waitUntil(ctx, info.el.ownerDocument.documentElement, accepted, Boolean);
    return done.reason ? { reason: done.reason === "verification_timeout" ? "selection_not_committed" : done.reason } : { accepted };
  }

  async function pickDate(ctx, raw, h, layer, info) {
    const doc = info.el.ownerDocument;
    ctx.observed = { ...ctx.observed, popupRole: "calendar" };
    info.popup = layer;
    ctx.popup = layer;
    const current = () => {
      if (info.library !== "boss-date" && layer.isConnected && h.visible(layer)) return layer;
      const again =
        info.library === "boss-date"
          ? B.bossCalendar(info, h, staleLayer)
          : info.library === "fusion"
            ? F.fusionDatePanel(info, h, staleLayer)
            : calendarNear(info, h);
      if (again) {
        layer = again;
        info.popup = again;
        ctx.popup = again;
      }
      return again;
    };
    raw = h.helpers.rangeDateValue?.(raw, dateHint(ctx)) ?? raw;
    if (isPresentDate(raw)) return pickPresent(ctx, h, layer, info);
    const target = dateTarget(raw, h.helpers);
    if (!target || target.y < 1900 || target.y > 2100) return { reason: "invalid_date" };
    let emptySince;
    let sawContent = false;
    const ready = (view) => {
      if (view?.mode) return true;
      if (info.library !== "generic" || sawContent) return false;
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
    const shownView = await h.waitUntil(ctx, doc.documentElement, () => current() && calendarView(layer, h, info), ready, 1500);
    if (shownView.reason) return { reason: shownView.reason === "verification_timeout" ? "unsupported_control" : shownView.reason };
    let view = shownView.value;
    const mode = view.mode;
    if (!mode) return { reason: "unsupported_control" };
    if (mode !== "year" && !target.m) return { reason: "invalid_date" };
    const dayDefaulted = mode === "date" && !target.d;
    const want = { ...target, d: target.d || 1 };
    const expected =
      mode === "date" ? `${want.y}-${pad2(want.m)}-${pad2(want.d)}` : mode === "month" ? `${want.y}-${pad2(want.m)}` : String(want.y);
    const preciseCells = info.library === "boss-date" || info.library === "iview";
    const numeric = (text) => h.helpers.numericDateText?.(text) ?? text;
    const read = (text) => shownDate(numeric(text), mode);
    const accepted = () =>
      info.library === "boss-date"
        ? read(info.el.value) === expected && (!layer.isConnected || !h.visible(layer))
        : info.library === "iview"
          ? read(info.el.value) === expected && !current()
          : info.library === "fusion"
            ? read(info.el.value) === expected && F.fusionLayerClosed(layer, h)
            : (selectedTexts(info) || []).some((text) => read(text) === expected) || (info.el.tagName === "INPUT" && read(info.el.value) === expected);
    ctx.observed = { ...ctx.observed, calendarMode: mode };
    const shownNow = () =>
      info.library === "boss-date"
        ? info.el.value
        : [...(selectedTexts(info) || []), info.el.tagName === "INPUT" ? info.el.value : ""].map(numeric).join(" ");
    const original = read(shownNow());
    const missed = () => {
      const now = read(shownNow());
      if (now && now !== expected && now !== original) ctx.observed = { ...ctx.observed, after: "other" };
      return { reason: "selection_not_committed" };
    };
    if (mode === "date" && view.input && !ctx.noCalendarTyping) {
      const input = view.input;
      const sep = input.value.includes("/") ? "/" : "-";
      const reason = h.stop(ctx, true);
      if (reason) return { reason };
      const face = (seen) => `${seen.head}|${seen.picked.join(",")}`;
      const untyped = face(view);
      h.write(input, [want.y, pad2(want.m), pad2(want.d)].join(sep), ctx);
      h.input(input);
      await new Promise((resolve) => setTimeout(resolve, 0));
      const caughtUp = (seen) => {
        if (!seen) return false;
        if ((seen.headYear && seen.headYear !== want.y) || (seen.headMonth && seen.headMonth !== want.m)) return false;
        if (seen.picked.length && seen.headYear && seen.headMonth) return seen.picked.includes(want.d);
        return face(seen) !== untyped && (!seen.picked.length || seen.picked.includes(want.d));
      };
      const followsTyping = A.isAntdCalendarFollowsTyping(input);
      const caught = followsTyping
        ? await h.waitUntil(ctx, doc.documentElement, () => current() && calendarView(layer, h, info), caughtUp, TYPED_DATE_MS)
        : {};
      if (caught.reason && caught.reason !== "verification_timeout") return { reason: caught.reason };
      const stopped = h.stop(ctx, true);
      if (stopped) return { reason: stopped };
      const still = caught.reason ? current() && calendarView(layer, h, info) : null;
      if (!caught.reason || !(still && ((still.headYear && still.headMonth) || still.picked.length))) {
        const View = doc.defaultView;
        if (input.isConnected) {
          for (const type of ["keydown", "keypress", "keyup"]) {
            input.dispatchEvent(new View.KeyboardEvent(type, { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true }));
          }
        }
        const typed = await h.waitUntil(ctx, doc.documentElement, () => accepted() && !current(), Boolean, 600);
        if (!typed.reason) return { accepted, dayDefaulted, typedDate: true };
        if (typed.reason !== "verification_timeout") return { reason: typed.reason };
      }
      if (!current()) return missed();
    }
    for (let step = 0; step < 40; step += 1) {
      if (!current()) return missed();
      view = calendarView(layer, h, info);
      let node = null;
      let last = false;
      if (view.mode === "date") {
        if (view.headYear === want.y && view.headMonth === want.m) {
          const hits = view.days.filter((cell) => cell.value === want.d);
          node = hits.length === 1 ? hits[0].node : null;
          last = true;
        } else if (view.headYearNode && view.headYear !== want.y) {
          node = view.headYearNode;
        } else {
          node =
            view.button("month", want.y * 12 + want.m < view.headYear * 12 + view.headMonth ? -1 : 1)
            || view.headMonthNode
            || view.headYearNode;
        }
      } else if (view.mode === "month") {
        if (!view.headYear || view.headYear === want.y) {
          const hits = view.months.filter((cell) => cell.value === want.m && (!preciseCells || !cell.disabled));
          node = hits.length === 1 ? hits[0].node : null;
          last = mode === "month";
        } else {
          node = view.button("year", want.y < view.headYear ? -1 : 1) || view.headYearNode;
        }
      } else if (view.mode === "year") {
        const hits = view.years.filter((cell) => cell.value === want.y);
        if (hits.length === 1 && (!preciseCells || !hits[0].disabled)) {
          node = hits[0].node;
          last = mode === "year";
        } else if (!hits.length) {
          node = view.button("year", want.y < Math.min(...view.years.map((cell) => cell.value)) ? -1 : 1);
        }
      }
      if (!node) return { reason: "no_option_match" };
      const looks = () => {
        if (!current()) return null;
        const seen = calendarView(layer, h, info);
        return [
          seen.dayCells,
          seen.months.length,
          seen.years.length,
          seen.headYear,
          seen.headMonth,
          seen.days.map((cell) => cell.value).join(","),
          seen.years.map((cell) => cell.value).join(",")
        ].join("|");
      };
      const before = looks();
      const reason = h.click(node, ctx, last);
      if (reason) return { reason };
      if (last) break;
      const moved = await h.waitUntil(ctx, doc.documentElement, looks, (seen) => seen !== null && seen !== before, 1000);
      if (moved.reason) return moved.reason === "verification_timeout" ? missed() : { reason: moved.reason };
    }
    if (info.library === "fusion" && !F.fusionLayerClosed(layer, h)) {
      const readyConfirm = await h.waitUntil(ctx, doc.documentElement, () => accepted() || F.fusionConfirmButton(layer, h), Boolean, 200);
      if (readyConfirm.reason && readyConfirm.reason !== "verification_timeout") return { reason: readyConfirm.reason };
      const confirm = !accepted() && !F.fusionLayerClosed(layer, h) ? F.fusionConfirmButton(layer, h) : null;
      if (confirm) {
        const why = h.click(confirm, ctx, true);
        if (why) return { reason: why };
      }
    }
    const done = await h.waitUntil(ctx, doc.documentElement, accepted, Boolean);
    if (done.reason) return done.reason === "verification_timeout" ? missed() : { reason: done.reason };
    return { accepted, dayDefaulted };
  }

  async function pickRange(ctx, want, boxes, h) {
    const doc = ctx.el.ownerDocument;
    const info = { el: boxes[0], root: ctx.entry.root, before: ctx.popupsBeforeFocus || shownLayers(doc, h.visible) };
    const reason = h.click(boxes[0], ctx);
    if (reason) return { reason };
    const opened = await h.waitUntil(ctx, doc.documentElement, () => calendarNear(info, h), Boolean, 1500);
    if (opened.reason) return { reason: opened.reason === "verification_timeout" ? "options_not_rendered" : opened.reason };
    const layer = opened.value;
    ctx.observed = { ...ctx.observed, library: "generic", popupRole: "calendar" };
    let outcome;
    try {
      outcome = await clickRange(ctx, want, h, layer);
    } catch {
      outcome = { reason: "operation_failed" };
    }
    if (outcome.reason && !h.stop(ctx)) await leaveCalendar(ctx, boxes[0], ctx.entry.root, layer, h);
    return outcome;
  }

  async function clickRange(ctx, want, h, layer, { panelsOf = rangePanels, dateOnly = false, confirmOf = null, parseView = calendarView } = {}) {
    const doc = ctx.el.ownerDocument;
    const panels = () => (layer.isConnected && h.visible(layer) ? panelsOf(layer, h) : null);
    const views = () => panels()?.map((panel) => ({ panel, view: parseView(panel, h) })) || null;
    if (Array.from(layer.querySelectorAll('[class*="time-picker" i], [class*="time-header" i]')).some(h.visible)) {
      return { reason: "unsupported_control" };
    }
    const ready = (seen) =>
      Boolean(seen && (dateOnly ? seen.every(({ view }) => view.dayCells >= 28) : seen[0].view.dayCells >= 28 || seen[0].view.months.length >= 12));
    const shownRange = await h.waitUntil(ctx, doc.documentElement, views, ready, 1500);
    if (shownRange.reason) return { reason: shownRange.reason === "verification_timeout" ? "unsupported_control" : shownRange.reason };
    const mode = shownRange.value[0].view.dayCells >= 28 ? "date" : "month";
    const at = (view) => (view?.headYear && (mode === "month" || view.headMonth) ? view.headYear * 12 + (mode === "month" ? 0 : view.headMonth) : 0);
    const signature = () => (views() || []).map(({ view }) => at(view)).join("|");
    for (const date of want) {
      const goal = date.y * 12 + (mode === "month" ? 0 : date.m);
      let target = null;
      for (let step = 0; !target; step += 1) {
        const seen = views();
        if (!seen || seen.some(({ view }) => !at(view))) return { reason: "unsupported_control" };
        target = seen.find(({ view }) => at(view) === goal) || null;
        if (target) break;
        if (step >= 60) return { reason: "no_option_match" };
        const [left, right] = seen;
        const dir = goal < at(left.view) ? -1 : 1;
        const moving = dir < 0 || goal < at(right.view) ? left : right;
        const diff = Math.abs(goal - at(moving.view));
        const levels = mode === "month" ? ["year"] : diff >= 12 ? ["year", "month"] : ["month"];
        const pick = (view) => levels.map((level) => view.button(level, dir)).find(Boolean);
        const button = pick(moving.view) || pick(parseView(layer, h));
        if (!button) return { reason: "no_option_match" };
        const before = signature();
        const reason = h.click(button, ctx);
        if (reason) return { reason };
        const moved = await h.waitUntil(ctx, doc.documentElement, signature, (now) => Boolean(now) && now !== before, 1000);
        if (moved.reason) return { reason: moved.reason === "verification_timeout" ? "selection_not_committed" : moved.reason };
      }
      const hits =
        mode === "date"
          ? target.view.days.filter((cell) => cell.value === (date.d || 1))
          : target.view.months.filter((cell) => cell.value === date.m);
      if (hits.length !== 1) return { reason: "no_option_match" };
      const reason = h.click(hits[0].node, ctx, true);
      if (reason) return { reason };
    }
    if (confirmOf && !F.fusionLayerClosed(layer, h)) {
      const readyConfirm = await h.waitUntil(ctx, doc.documentElement, () => F.fusionLayerClosed(layer, h) || confirmOf(layer, h), Boolean, 200);
      if (readyConfirm.reason && readyConfirm.reason !== "verification_timeout") return { reason: readyConfirm.reason };
      const confirm = !F.fusionLayerClosed(layer, h) ? confirmOf(layer, h) : null;
      if (confirm) {
        const why = h.click(confirm, ctx, true);
        if (why) return { reason: why };
      }
    }
    const closed = await h.waitUntil(ctx, doc.documentElement, () => F.fusionLayerClosed(layer, h), Boolean);
    return closed.reason ? { reason: closed.reason === "verification_timeout" ? "selection_not_committed" : closed.reason } : {};
  }

  async function leaveRange(ctx, boxes, h, before = new Set()) {
    const layer = calendarNear({ el: boxes[0], root: ctx.entry.root, before }, h);
    if (layer && !h.stop(ctx)) await leaveCalendar(ctx, boxes[1], ctx.entry.root, layer, h);
    return Boolean(layer?.isConnected && h.visible(layer));
  }

  async function leaveCalendar(ctx, el, root, layer, h) {
    if (F.fusionDriver?.matchesPopup?.(layer) || F.fusionDriver?.detect?.(root, { includeDisabled: true })) {
      return await F.dismissFusionLayer(ctx, el, root, layer, h, driverDeps());
    }
    const doc = el.ownerDocument;
    const gone = () => F.fusionLayerClosed(layer, h);
    if (gone()) return;
    const dialog = dialogOf(root);
    if (dialog) {
      const spot = pressSpot(root, dialog);
      if (spot) press(spot);
    } else {
      el.dispatchEvent(new doc.defaultView.KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, which: 27, bubbles: true }));
      const left = await h.waitUntil(ctx, doc.documentElement, gone, Boolean, ESC_LEAVE_MS);
      if (left.reason === "verification_timeout" && !gone() && !h.stop(ctx)) press(doc.body);
    }
    if (!h.stop(ctx)) await h.waitUntil(ctx, doc.documentElement, gone, Boolean, POPUP_LEAVE_MS);
  }

  function hasOpenPopup(ctx, info, h, owned = ownedPopup(info, h.visible)) {
    if (info.combo.getAttribute("aria-expanded") === "true" && (owned.popup || info.library === "boss")) return true;
    return E.hasOpenElementPopup(ctx, info, h, { popups, staleLayer });
  }

  function clickTrigger(ctx, info, h) {
    const trigger = info.cascade
      ? info.el
      : info.library === "antd"
        ? A.antdSelectTrigger(info, antdEnv())
        : info.library === "element"
          ? E.elementSelectTrigger(info)
          : info.library === "fusion"
            ? F.fusionTrigger(info)
            : info.library === "iview"
              ? I.iviewSelectTrigger(info)
              : info.library === "arco"
                ? R.arcoSelectTrigger(info)
                : info.combo;
    const hovered = E.hoverElementTrigger(ctx, info, trigger, h, () => hasOpenPopup(ctx, info, h));
    if (hovered !== null) return hovered;
    return h.click(info.library === "generic" ? G.coverOf(trigger, info) || trigger : trigger, ctx);
  }

  async function perform(ctx, raw, h, state) {
    const info = describe(ctx.entry);
    state.info = info;
    const iviewPicker = ctx.kind === "date" && I.IVIEW_DATE_PICKER && info.el?.closest(I.IVIEW_DATE_PICKER);
    if (iviewPicker) {
      info.root = iviewPicker;
      info.library = "iview";
      return await pickIviewDate(ctx, raw, h, info, state);
    }
    info.requireCommitSignal = info.library === "aria" && ctx.startedEditable;
    info.requireCascadeSignal = info.library === "element" && info.cascade && ctx.startedEditable;
    info.freeText = acceptsFreeText(ctx);
    if (!info.root) return { reason: "unsupported_control" };
    const englishLevel = !info.cascade && !info.freeText && h.helpers.isEnglishLevelLabel?.(ctx.entry?.binding?.label);
    if (englishLevel && h.helpers.controlChoiceValue) raw = h.helpers.controlChoiceValue(ctx.entry.binding, [], raw);
    if (info.multiple || ctx.hints.multiple === true) {
      return info.multiple && !info.cascade && (["antd", "element", "fusion"].includes(info.library) || isUdSelect(info))
        ? await pickMultiple(ctx, raw, h, info, state)
        : { reason: "unsupported_control" };
    }
    const regions = scope.ResumeProRegions;
    const wholeValue = Array.isArray(raw) ? raw.map(trim).join("/") : trim(raw);
    let region = (info.cascade || info.library === "generic") && regions?.resolve ? regions.resolve(wholeValue) : null;
    const namedParts = region ? region.path.filter((part) => !part.placeholder) : [];
    const municipalityOnly =
      !info.cascade && namedParts.length === 1 && namedParts[0].level === 0 && Boolean(regions.resolve(`${namedParts[0].name}/市辖区`))
        ? namedParts[0]
        : null;
    if (region && !info.cascade && !municipalityOnly && namedParts.length < 2) region = null;
    const elementRegion = region && info.cascade && info.library === "element";
    if (info.library === "generic" && info.cascade && !region) return { reason: "unsupported_control" };
    const desired = info.cascade
      ? Array.isArray(raw)
        ? raw.map(trim)
        : trim(raw).split(/\s*(?:\/|>|→)\s*/)
      : [trim(raw)];
    const searchLabel = !info.cascade && !info.freeText ? ctx.entry?.binding?.label : undefined;
    const mainland = !info.cascade && !info.freeText ? ctx.entry?.binding?.mainlandChina : undefined;
    const searchPlan = (text) => {
      if (info.freeText) return { queries: [text] };
      if (mainland) return { queries: [...new Set([text, "China", "中国", "大陆", "内地", "Mainland"])] };
      return optionSearchPlan(h.helpers, text, searchLabel, englishLevel);
    };
    const sameText = (text, value) =>
      h.helpers.isSameOptionText
        ? h.helpers.isSameOptionText(text, value, englishLevel)
        : h.helpers.normalizeText(text) === h.helpers.normalizeText(value);
    const wantedIn = (list, level) =>
      info.cascade || !h.helpers.controlChoiceValue ? desired[level] : h.helpers.controlChoiceValue(ctx.entry?.binding, list, desired[level]);
    if (!desired.length || desired.length > 8 || desired.some((value) => !value)) return { reason: "no_option_match" };
    const safeSearch = (input) =>
      input?.tagName === "INPUT" && !input.readOnly && !input.disabled && ["text", "search", "email", "tel", "url"].includes(input.type);
    state.safeSearch = safeSearch;
    if (info.library === "hc") return G.pickHcSelector(ctx, desired[0], h, info, state);
    if (info.library === "yui") return await G.pickYui(ctx, desired[0], h, info, state);
    const dateWanted =
      info.library === "generic" && !info.cascade && (ctx.kind === "date" || G.DATE_VALUE.test(desired[0]) || isPresentDate(desired[0]));
    const firstDate = h.helpers.rangeDateParts?.(desired[0])?.[0] ?? desired[0];
    const calendarWanted =
      dateWanted
      || (info.library === "generic" && !info.cascade && G.DATE_VALUE.test(h.helpers.numericDateText?.(firstDate) ?? firstDate));
    const bossLabel = String(ctx.entry?.binding?.label || "").trim();
    if (info.library === "boss" && !info.cascade && !B.isBossSelectOpen(info.root)) {
      const accepted = () => {
        const selected = selectedTexts(info);
        return (
          !B.isBossSelectOpen(info.root)
          && selected?.length === 1
          && Boolean(B.bossOption([{ text: selected[0] }], desired[0], bossLabel, h.helpers).option)
        );
      };
      if (accepted()) return { accepted };
    }
    if (info.library === "generic" && !dateWanted) {
      const sameAsWanted = (text) => {
        const full = trim(text);
        const [first, ...rest] = full.split(/\s*\/\s*/);
        const primary = rest.length && /^[\x20-\x7e]+$/.test(rest.join("/")) ? first : full;
        const shownRegion = region && regions.resolve(full);
        const names = (path) => path.filter((part) => !part.placeholder).map((part) => part.name).join("/");
        return (
          [full, primary].some((value) => sameText(value, wholeValue))
          || Boolean(shownRegion && names(shownRegion.path) === names(region.path))
        );
      };
      const shownNow = selectedTexts(info);
      if (shownNow?.length === 1 && sameAsWanted(shownNow[0])) {
        return { accepted: () => (selectedTexts(info) || []).length === 1 && sameAsWanted(selectedTexts(info)[0]) };
      }
    }
    const doc = info.el.ownerDocument;
    const before = ctx.popupsBeforeFocus || shownLayers(doc, h.visible, info.library === "boss");
    info.before = before;
    const touched = new Set();
    const View = doc.defaultView || (typeof window !== "undefined" ? window : null);
    if (info.library === "generic" && View?.MutationObserver) {
      state.watch = new View.MutationObserver((records) => {
        for (const record of records) {
          if (record.type === "attributes") touched.add(record.target);
          else record.addedNodes.forEach((node) => { if (node.nodeType === 1) touched.add(node); });
        }
      });
      state.watch.observe(doc.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ["class", "style", "hidden"] });
    }
    const genericOpened = (minOptions = 2) => {
      const layers = new Map();
      for (const node of touched) {
        const box = genericPopupFrom(node, info, h, minOptions);
        if (box && !staleLayer(box, info) && (!layers.has(box) || node.contains(layers.get(box)))) layers.set(box, node);
      }
      const found = Array.from(layers.keys());
      const outer = found.filter((node) => !found.some((other) => other !== node && other.contains(node)));
      if (outer.length !== 1) return outer.length > 1 ? { reason: "ambiguous_popup" } : null;
      const layer = layers.get(outer[0]);
      const inputs = Array.from(layer.querySelectorAll("input")).filter((input) => state.safeSearch(input) && h.visible(input));
      return { popup: outer[0], layer: inputs.length <= 1 ? layer : outer[0] };
    };
    const layuiList = () => (info.library === "layui" ? L.layuiPopup(info.root, h.visible) : null);
    const initiallyOwned = ownedPopup(info, h.visible);
    const ariaTypeAhead = AR.ariaTypeAheadInput(info, initiallyOwned, queryInput);
    const alreadyOpen =
      hasOpenPopup(ctx, info, h, initiallyOwned)
      || layuiList()
      || (info.library === "boss" && B.isBossSelectOpen(info.root))
      || (info.library === "iview" && I.iviewSelectOpen(info.root));
    const beforeDialogs = !alreadyOpen && !calendarWanted && !info.freeText ? new Set(visibleDialogs(info, h)) : null;
    state.clickedAt = Date.now();
    if (!alreadyOpen) {
      const reason = clickTrigger(ctx, info, h);
      if (reason) return { reason };
    }
    const findOpened = () => {
      if (info.library === "boss") return B.bossPopup(info, h, staleLayer);
      if (info.library === "iview") return I.iviewSelectPopup(info, h, staleLayer);
      if (info.library === "generic") {
        if (isUdSelect(info)) {
          const ud = U.udPopup(info, h, staleLayer);
          if (ud) return ud;
        }
        const marked = popups(doc, h.visible).filter(
          (node) => !before.has(node) && !node.contains(info.root) && node.querySelector('[role="option"]')
        );
        return marked.length > 1 ? { reason: "ambiguous_popup" } : marked.length === 1 ? { popup: marked[0] } : genericOpened();
      }
      if (info.library === "layui") {
        const list = layuiList();
        return list ? { popup: list } : null;
      }
      const owned = ownedPopup(info, h.visible);
      if (owned.ambiguous) return { reason: "ambiguous_popup" };
      if (owned.popup) return { popup: owned.popup };
      if (owned.hasIds && info.library === "aria") return null;
      const added = popups(doc, h.visible).filter(
        (node) => !before.has(node) && (!["element", "fusion", "aria"].includes(info.library) || !staleLayer(node, info))
      );
      return added.length > 1 ? { reason: "ambiguous_popup" } : added.length === 1 ? { popup: added[0] } : null;
    };
    let pendingDialog = null;
    let dialogSince = 0;
    const findLayer = () => {
      const opened = findOpened();
      if (!beforeDialogs || opened?.reason || (opened && !opened.layer && !opened.popup.matches(antd(doc, DIALOGS)))) return opened;
      const added = visibleDialogs(info, h).filter((node) => !beforeDialogs.has(node));
      if (opened && !added.some((node) => node.contains(opened.popup))) return opened;
      const outer = added.filter((node) => !added.some((other) => other !== node && other.contains(node)));
      const candidate = outer.length > 1 ? { reason: "ambiguous_popup" } : outer.length ? { popup: outer[0], dialog: true } : null;
      if (candidate?.popup !== pendingDialog?.popup || candidate?.reason !== pendingDialog?.reason) dialogSince = Date.now();
      pendingDialog = candidate;
      return Date.now() - dialogSince >= DIALOG_SETTLE_MS ? candidate : null;
    };
    let opened = await h.waitUntil(
      ctx,
      doc.documentElement,
      findLayer,
      Boolean,
      info.freeText ? Math.min(FREE_TEXT_OPEN_MS, h.timeoutMs ?? FREE_TEXT_OPEN_MS) : undefined
    );
    if (opened.reason === "verification_timeout" && pendingDialog) opened = { value: pendingDialog };
    if (calendarWanted && opened.reason === "verification_timeout") {
      const open = calendarNear(info, h);
      if (open) opened = { value: { popup: open, layer: open } };
    }
    if (calendarWanted && opened.reason === "verification_timeout" && !h.stop(ctx, true)) {
      info.el.dispatchEvent(new doc.defaultView.FocusEvent("focus"));
      info.el.dispatchEvent(new doc.defaultView.FocusEvent("focusin", { bubbles: true }));
      opened = await h.waitUntil(ctx, doc.documentElement, () => genericOpened(), Boolean);
    }
    let typedFirst = false;
    let typedAt = 0;
    const typeSearch = (input, query) => {
      if (state.searchInput !== input) state.searchBefore = input.value;
      state.searchInput = input;
      state.query = query;
      state.searchable = true;
      if (info.freeText || info.library === "generic" || input === ariaTypeAhead) h.type(input, query, ctx);
      else {
        h.write(input, query, ctx);
        h.input(input);
      }
      typedAt = Date.now();
    };
    const typeInto =
      info.library === "boss"
        ? (B.BOSS_SELECTION_INPUT_SELECTOR && info.combo.querySelector(B.BOSS_SELECTION_INPUT_SELECTOR)) || info.combo.querySelector("input")
        : info.library === "generic" || info.freeText
          ? info.el
          : ariaTypeAhead
            ? ariaTypeAhead
            : ["antd", "element", "fusion"].includes(info.library) && !info.cascade && !antdAutoComplete(info) && !F.fusionAutoComplete(info)
              ? Array.from(info.root.querySelectorAll("input")).find((input) => safeSearch(input) && h.visible(input))
              : null;
    if (typeInto && !dateWanted && opened.reason === "verification_timeout" && safeSearch(typeInto) && h.visible(typeInto)) {
      for (const query of searchPlan(desired[0]).queries) {
        if (opened.reason !== "verification_timeout" || !typeInto.isConnected || !safeSearch(typeInto) || !h.visible(typeInto)) break;
        const reason = h.stop(ctx, true);
        if (reason) return { reason };
        typeSearch(typeInto, query);
        typedFirst = true;
        opened = await h.waitUntil(
          ctx,
          doc.documentElement,
          info.library === "generic" ? () => (isUdSelect(info) && U.udPopup(info, h, staleLayer)) || genericOpened(1) : findOpened,
          Boolean,
          info.freeText ? Math.min(FREE_TEXT_TYPED_MS, h.timeoutMs ?? FREE_TEXT_TYPED_MS) : undefined
        );
      }
    }
    if (opened.reason) return { reason: opened.reason === "verification_timeout" ? "options_not_rendered" : opened.reason };
    if (opened.value.reason) return opened.value;
    let popup = opened.value.popup;
    ctx.popup = opened.value.layer || popup;
    info.popup = popup;
    state.openMs = alreadyOpen ? 0 : Date.now() - state.clickedAt;
    const dialog = opened.value.dialog ? popup : null;
    const role = dialog ? "component" : popup.getAttribute("role");
    ctx.observed = { library: info.library, popupRole: ["listbox", "tree", "menu"].includes(role) ? role : "component" };
    if (dialog) {
      state.openedDialog = dialog;
      if (!region) region = regions?.resolve?.(wholeValue);
    }
    const multiplePopup = () =>
      popup.getAttribute("aria-multiselectable") === "true"
      || Boolean(popup.querySelector('[aria-multiselectable="true"]'))
      || (info.library === "element" && E.isElementMultiplePopup(popup));
    if (!dialog && multiplePopup()) {
      if (!info.cascade && !typedFirst && ["antd", "element", "fusion"].includes(info.library)) {
        info.multiple = true;
        return await pickMultiple(ctx, raw, h, info, state, popup);
      }
      return { reason: "unsupported_control" };
    }
    if (!dialog && info.library === "generic" && G.looksCalendar(ctx.popup, popup, h, calendarView)) {
      if (calendarWanted) return await pickDate(ctx, desired[0], h, ctx.popup, info);
      ctx.observed.popupRole = "calendar";
      const meta = ctx.entry?.binding || ctx.entry;
      const el = info.el || ctx.el;
      const arrivalField =
        meta || el
          ? {
              ...(meta && typeof meta === "object" ? meta : {}),
              name: meta?.name || meta?.anchorName || el?.getAttribute?.("name") || "",
              idAttr: meta?.idAttr || meta?.anchorId || el?.id || "",
              ariaLabel: meta?.ariaLabel || el?.getAttribute?.("aria-label") || "",
              placeholder: meta?.placeholder || meta?.inferredPlaceholder || el?.getAttribute?.("placeholder") || ""
            }
          : null;
      return { reason: h.helpers?.isRelativeArrival?.(arrivalField, desired[0]) ? "relative_date" : "unsupported_control" };
    }
    if (dateWanted) return { reason: "unsupported_control" };
    const candidates =
      info.library === "generic"
        ? [...ctx.popup.querySelectorAll("input"), info.combo, ...info.root.querySelectorAll("input")]
        : [info.combo, ...info.root.querySelectorAll("input"), ...popup.querySelectorAll("input")];
    const linkedSearch = ariaTypeAhead && safeSearch(ariaTypeAhead) && h.visible(ariaTypeAhead) ? ariaTypeAhead : null;
    const searchInput =
      linkedSearch
      || candidates.find(
        (input) => safeSearch(input) && h.visible(input) && (info.library !== "boss" || (B.BOSS_SEARCH_INPUT_SELECTOR && input.matches(B.BOSS_SEARCH_INPUT_SELECTOR)))
      );
    const searchable =
      !dialog
      && !info.cascade
      && searchInput
      && (linkedSearch
        || ctx.hints.searchable === true
        || info.library === "generic"
        || info.library === "boss"
        || (E.elementIsSearchable(info, searchInput) && safeSearch(searchInput))
        || (F.fusionIsSearchable(info, searchInput) && safeSearch(searchInput))
        || (info.library === "iview" && info.root.contains(searchInput) && safeSearch(searchInput) && I.iviewFilterInput(info.root, h.visible) === searchInput)
        || info.combo.getAttribute("aria-autocomplete") === "list"
        || searchInput.getAttribute("aria-autocomplete") === "list"
        || searchInput.getAttribute("role") === "searchbox"
        || searchInput.type === "search"
        || Boolean(B.BOSS_SELECTION_INPUT_SELECTOR && searchInput.matches(B.BOSS_SELECTION_INPUT_SELECTOR))
        || A.antdIsSearchableRoot(info.root, antdEnv()));
    let searchDone = typedFirst;
    state.searchable = Boolean(searchable || typedFirst);
    const optionKey = (option) => option.full ?? option.text;
    const seenOptions = new Set();
    const readOptions = (level) => {
      if (info.library === "boss") {
        const current = B.bossPopup(info, h, staleLayer)?.popup;
        if (!current) return [];
        popup = current;
        ctx.popup = current;
        info.popup = current;
      }
      if (info.library === "iview") {
        const current = I.iviewSelectPopup(info, h, staleLayer)?.popup;
        if (!current) return [];
        popup = current;
        ctx.popup = current;
        info.popup = current;
      }
      if (info.library === "generic" && (!popup.isConnected || (isUdSelect(info) && !h.visible(popup)))) {
        const again = (isUdSelect(info) && U.udPopup(info, h, staleLayer)) || genericOpened(searchDone ? 1 : 2);
        if (again?.popup) {
          popup = again.popup;
          ctx.popup = again.layer || popup;
          info.popup = popup;
        }
      }
      if (!popup.isConnected) {
        const linked = ownedPopup(info, h.visible);
        if (linked.popup && !linked.ambiguous) {
          popup = linked.popup;
          ctx.popup = popup;
          info.popup = popup;
        }
      }
      if (info.library === "generic" && ctx.popup !== popup && ctx.popup?.isConnected && ctx.popup.contains(popup)) {
        const grown = genericPopupFrom(ctx.popup, info, h, searchDone ? 1 : 2);
        if (grown && grown !== popup && grown.contains(popup)) {
          popup = grown;
          info.popup = popup;
        }
      }
      const list = options(popup, info, level, h);
      if (!info.cascade) list.forEach((option) => seenOptions.add(optionKey(option)));
      if (level === 0 && !searchDone) {
        if (state.firstEmpty === undefined) state.firstEmpty = list.length === 0;
        else if (state.firstEmpty && list.length) state.lateOptions = true;
      }
      return list;
    };
    const faded = (node) => {
      for (let el = node; el && ctx.popup.contains(el); el = el.parentElement) {
        if (parseFloat(el.ownerDocument.defaultView.getComputedStyle(el).opacity) === 0) return true;
      }
      return false;
    };
    const spinnerShown = () =>
      info.library === "generic"
      && Boolean(ctx.popup?.isConnected)
      && Array.from(ctx.popup.querySelectorAll("[class]")).some(
        (node) =>
          !trim(node.textContent)
          && String(node.getAttribute("class")).split(/\s+/).some((token) => G.LOADING_TOKEN.test(token))
          && h.visible(node)
          && !faded(node)
      );
    const ACTIVE_SPINNER_TOKEN = /(?:^|[-_])(?:spinner|spinning)$/i;
    const IDLE_SPIN_WRAPPER = /(?:^|[-_])nested[-_]loading$/i;
    const PASSIVE_LOADING_TOKEN = /(?:^|[-_])(?:loading|spin)$/i;
    const dialogLoading = () =>
      dialog?.isConnected
      && Array.from(dialog.querySelectorAll('[aria-busy="true"], [class*="spin" i], [class*="loading" i]')).some((node) => {
        const busy = node.getAttribute("aria-busy") === "true";
        if (!busy) {
          const tokens = Array.from(node.classList);
          if (!tokens.some((token) => ACTIVE_SPINNER_TOKEN.test(token))) {
            if (tokens.some((token) => IDLE_SPIN_WRAPPER.test(token)) || !tokens.some((token) => PASSIVE_LOADING_TOKEN.test(token))) {
              return false;
            }
            const text = trim(node.textContent);
            if (text && !G.GENERIC_LOADING.test(text)) return false;
          }
        }
        return h.visible(node) && !faded(node);
      });
    const loading = () => {
      const now =
        info.combo.getAttribute("aria-busy") === "true"
        || popup.getAttribute("aria-busy") === "true"
        || spinnerShown()
        || dialogLoading()
        || (info.library === "antd" && A.antdSelectLoading(popup, antdEnv(), info.root))
        || (info.library === "element" && E.elementSelectLoading(popup, h))
        || (info.library === "iview" && I.iviewSelectLoading(popup, h))
        || (info.library === "boss" && B.bossSelectLoading(popup, h));
      if (now) state.sawLoading = true;
      return now;
    };
    const remainingLoadingWait = (from) => Math.max(0, (h.timeoutMs ?? 2000) * GENERIC_LOADING_WAITS - (Date.now() - from));
    const emptyMarker = () => info.library === "antd" && !info.cascade && !info.freeText && A.antdEmptyMarker(popup, antdEnv());
    const componentEmpty = () => emptyMarker() || (info.library === "element" && E.elementSelectEmpty(popup, h));
    const confirmedEmpty = () => !loading() && (componentEmpty()
      || hasGenericEmptyText([popup, ctx.popup], { visible: h.visible, emptyRe: G.GENERIC_EMPTY, loadingRe: G.GENERIC_LOADING }));
    const emptyWait = (tracker) => info.library === "antd" ? A.createAntdEmptyWait(tracker) : tracker.settledAfterLoading;
    const layerOptions = () => {
      if (!ctx.popup?.isConnected || !h.visible(ctx.popup)) return null;
      if (!dialog) return options(ctx.popup, info, 0, h);
      const excluded = antd(
        dialog,
        joinSelectors(REGION_TABS, '[role="tablist"], header, footer, [role="heading"]', A.ANTD_MODAL_TITLE_SELECTOR, 'button, [role="button"]')
      );
      return G.genericOptions(dialog, h).filter((option) => !G.layerWord(option, dialog) && !option.target.closest(excluded));
    };
    let shownBefore = null;
    let freshSince = 0;
    const freshLevel = () => {
      if (!shownBefore) return false;
      const list = layerOptions() || [];
      const seen = list.filter((option) => shownBefore.has(optionKey(option)));
      return list.filter((option) => !shownBefore.has(optionKey(option)) && !seen.some((other) => option.node.parentElement?.contains(other.node))).length >= 2;
    };
    const nextLevel = () => {
      if (!freshLevel()) {
        freshSince = 0;
        return false;
      }
      freshSince = freshSince || Date.now();
      return Date.now() - freshSince >= NEXT_LEVEL_MS;
    };
    const collapsed = () => ![info.combo, info.el].some((node) => node.getAttribute("aria-expanded") === "true");
    const noSuggestions = (list) =>
      info.freeText && !list.length && collapsed() && (!popup.isConnected || !h.visible(popup)) && Date.now() - typedAt >= FREE_TEXT_SETTLE_MS;
    const chosenLabels = [];
    const chosenValues = [];
    let singleAlternatives = [];
    const bossBefore = info.library === "boss" && !info.cascade ? B.bossValueInput(info)?.value : null;
    const accepted = (picking = true) => {
      if (info.library === "boss" && info.cascade && info.combo.getAttribute("aria-expanded") === "true") return false;
      if (
        info.library === "boss"
        && (B.isBossSelectOpen(info.root)
          || (state.searchInput && info.combo.contains(state.searchInput) && (!B.bossValueInput(info)?.value || B.bossValueInput(info).value === bossBefore)))
      ) {
        return false;
      }
      if (
        info.library === "iview"
        && !info.cascade
        && (I.iviewSelectOpen(info.root)
          || (state.searchInput && info.combo.contains(state.searchInput) && I.iviewHiddenInput(info.root) && !I.iviewHiddenInput(info.root).value))
      ) {
        return false;
      }
      const values = selectedTexts(info);
      if (dialog) {
        if ((picking && dialog.isConnected && h.visible(dialog)) || !values?.length || !chosenLabels.length) return false;
        return dialogRegionMatches(values, chosenLabels, region.path.slice(0, regionAt), regions);
      }
      if (values === null && info.freeText && info.library === "aria") {
        return (
          chosenLabels.length === 1
          && (!picking || collapsed())
          && h.helpers.normalizeText(info.el.value) === h.helpers.normalizeText(chosenLabels[0])
        );
      }
      if (elementRegion && values?.length === 1 && chosenLabels.length > 1) {
        const flat = (text) => h.helpers.normalizeText(text.replace(PATH_SEPARATORS, ""));
        const shownStr = flat(values[0]);
        return shownStr === flat(chosenLabels.join("")) || (shownStr === flat(chosenLabels.at(-1)) && E.elementCascadeChecked(info));
      }
      if (region && ["generic", "boss"].includes(info.library) && (info.cascade || info.library === "generic")) {
        if (!values?.length || !chosenLabels.length) return false;
        const flat = (text) => h.helpers.normalizeText(String(text ?? "").replace(PATH_SEPARATORS, ""));
        const shownStr = flat(values.join(""));
        const reached = region.path.slice(0, regionAt);
        const named = reached.filter((part) => !part.placeholder);
        const forms = [
          chosenLabels[chosenLabels.length - 1],
          chosenLabels.join(""),
          chosenValues[chosenValues.length - 1],
          chosenValues.join(""),
          named.map((part) => part.name).join(""),
          reached.map((part) => part.name).join("")
        ];
        if (!forms.some((form) => flat(form) === shownStr) && !(named.length && regions.matches(values.join(""), named[named.length - 1]))) {
          return false;
        }
        return !(state.searchInput && info.root.contains(state.searchInput) && popup.isConnected && h.visible(popup));
      }
      if (!values || values.length !== chosenLabels.length) return false;
      const hidden =
        info.library === "aria" && info.el.tagName === "INPUT" && (!info.el.readOnly || info.requireCommitSignal)
          ? info.root.querySelectorAll('input[type="hidden"]')
          : [];
      const explicitLabel = trim(info.combo.getAttribute("aria-valuetext"));
      const same = (value, index) => {
        const expected =
          hidden.length === 1 && !explicitLabel ? [chosenValues[index]] : [chosenLabels[index], ...singleAlternatives];
        if (info.library === "generic") expected.push(chosenValues[index]);
        return expected.some((text) => h.helpers.normalizeText(value) === h.helpers.normalizeText(text));
      };
      if (!values.every(same)) return false;
      if (info.library === "generic" && state.searchInput && info.root.contains(state.searchInput) && popup.isConnected && h.visible(popup)) {
        return false;
      }
      return true;
    };
    let regionAt = 0;
    let repeatMunicipality = false;
    let elementRadio = null;
    const regionStep = (list, k, level) => {
      const usable = list.filter((option) => !option.disabled && !h.helpers.isPlaceholderOption(option));
      const one = (test) => {
        const hits = usable.filter((option) => [option.text, option.value].some((text) => text != null && test(String(text))));
        return hits.length === 1 ? { option: hits[0] } : hits.length ? { reason: "ambiguous_option" } : null;
      };
      const parts = region.path;
      if (repeatMunicipality) {
        const hit = one((text) => regions.matches(text, parts[0]));
        return hit?.option ? { option: hit.option, next: 1 } : hit || { reason: "no_option_match" };
      }
      let at = k;
      for (; at < parts.length && parts[at].placeholder; at += 1) {
        const hit = one((text) => regions.placeholderLike(text, parts[at]) || regions.matches(text, parts[at]));
        if (hit) return hit.option ? { option: hit.option, next: at + 1 } : hit;
      }
      if (at >= parts.length) return { reason: "no_option_match" };
      const hit = one((text) => regions.matches(text, parts[at]) || sameText(text, parts[at].name));
      if (hit) return hit.option ? { option: hit.option, next: at + 1 } : hit;
      for (const name of [parts[at].name, ...parts[at].aliases]) {
        const loose = match(usable, name, h.helpers, Boolean(dialog));
        if (loose.option) return { option: loose.option, next: at + 1 };
        if (loose.reason === "ambiguous_option") return loose;
      }
      const above = parts.slice(0, at).reverse().find((part) => !part.placeholder);
      const pass = one((text) => Boolean(above && regions.matches(text, above)) || (level === 0 && at === 0 && COUNTRY_NAMES.test(trim(text))));
      if (pass) return pass.option ? { option: pass.option, next: k, pass: true } : pass;
      return { reason: "no_option_match" };
    };
    const markChecked = (mark, node) => isCheckedNode(mark) || isCheckedNode(node);
    const dialogBreadcrumb = () => {
      if (!dialog?.isConnected) return [];
      const nodes = Array.from(dialog.querySelectorAll("[class]")).filter(
        (node) => G.BREADCRUMB_CLASS.test(node.getAttribute("class") || "") && h.visible(node)
      );
      const outer = nodes.filter((node) => !nodes.some((other) => other !== node && other.contains(node)));
      const textOf = (root) => {
        const chunks = [];
        const walker = root.ownerDocument.createTreeWalker(root, 4);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const parent = node.parentElement;
          if (parent && !["SCRIPT", "STYLE", "TEMPLATE"].includes(parent.tagName) && trim(node.data) && h.visible(parent)) {
            chunks.push(trim(node.data));
          }
        }
        return chunks.join(" ");
      };
      const parts = outer.flatMap((node) => textOf(node).split(PATH_SEPARATORS)).filter(Boolean);
      if (parts[0] === "全部") parts.shift();
      if (domesticGroup(parts[0])) parts.shift();
      return parts;
    };
    const regionStart = (list) => {
      const usable = list.filter((option) => !option.disabled && !h.helpers.isPlaceholderOption(option));
      const named = region.path.map((part, at) => ({ part, at })).filter((item) => !item.part.placeholder);
      const fits = (option, part) => [option.text, option.value].some((text) => text != null && regions.matches(String(text), part));
      const crumb = dialog ? dialogBreadcrumb() : [];
      const active = dialog ? usable.filter((option) => markChecked(option.mark, option.node)) : [];
      const optionLevel = (option) => {
        for (const text of [option.text, option.value]) {
          if (text == null) continue;
          const resolved = regions.resolve(String(text));
          const last = resolved?.path?.filter((part) => !part.placeholder).at(-1);
          if (last) return last.level;
        }
        return null;
      };
      const canJump = (part, at) => {
        if (!dialog) return true;
        const namedBefore = named.filter((item) => item.at < at);
        if (!namedBefore.length) return true;
        if (crumb.length) {
          return (
            crumb.length >= namedBefore.length
            && crumb.length <= named.length
            && namedBefore.every((item, i) => regions.matches(crumb[i], item.part))
          );
        }
        if (active.length) {
          if (namedBefore.some((item) => usable.some((option) => fits(option, item.part)) && !active.some((option) => fits(option, item.part)))) {
            return false;
          }
          if (
            active.some((option) => {
              if (namedBefore.some((item) => fits(option, item.part))) return false;
              const level = optionLevel(option);
              return level !== null && level < part.level;
            })
          ) {
            return false;
          }
        }
        return true;
      };
      for (const { part, at } of named.slice().reverse()) {
        if (!canJump(part, at)) continue;
        const hits = usable.filter((option) => fits(option, part) && !named.some((other) => other.part !== part && fits(option, other.part)));
        if (hits.length) return hits.length === 1 ? { option: hits[0], next: at + 1 } : { reason: "ambiguous_option" };
      }
      return regionStep(list, 0, 0);
    };
    const layerList = () => layerOptions() || [];
    const nameTarget = (option) => clickTarget(option.node, (child) => Boolean(trim(child.textContent)));
    const expandable = (option) =>
      isExpandableOption(option.node, { expandClass: G.EXPAND_CLASS, expandCamel: G.EXPAND_CAMEL });
    const searchRegion = async () => {
      if (!safeSearch(searchInput) || !searchInput.isConnected) return { reason: "no_option_match" };
      const named = region.path.map((part, at) => ({ part, at })).filter((item) => !item.part.placeholder);
      const whole = wholeValue;
      const leaf = named[named.length - 1];
      const upper = named[named.length - 2];
      const municipality = region.path[1]?.placeholder && ["市辖区", "县"].includes(region.path[1].name);
      const cityTerm = leaf.part.level === 2 && upper && (upper.part.level === 1 || municipality) ? [upper] : [];
      const terms = [leaf, ...(named.some((item) => item.part.name === whole) ? [] : [{ whole }]), ...cityTerm];
      for (const [index, term] of terms.entries()) {
        const { part, at } = term;
        const stopped = h.stop(ctx, true);
        if (stopped) return { reason: stopped };
        const signature = layerList().map((option) => option.full).join("\n");
        state.searchInput = searchInput;
        state.searchBefore = searchInput.value;
        state.query = term.whole ?? (regions.shortName(part.name).length >= 2 ? regions.shortName(part.name) : part.name);
        h.write(searchInput, state.query, ctx);
        h.input(searchInput);
        searchDone = true;
        let lastSignature = signature;
        let stableSince = Date.now();
        const updated = await h.waitUntil(
          ctx,
          doc.documentElement,
          () => {
            const list = layerList();
            const next = list.map((option) => option.full).join("\n");
            if (next !== lastSignature) {
              lastSignature = next;
              stableSince = Date.now();
            }
            return list;
          },
          (list) => !loading() && lastSignature !== signature && list.length > 0 && Date.now() - stableSince >= 80
        );
        if (updated.reason && updated.reason !== "verification_timeout") return { reason: updated.reason };
        const list = updated.value || layerList();
        const same = list.filter(
          (option) =>
            !option.disabled
            && !disabledMark(option.mark, markLimit(option, ctx.popup))
            && [option.text, option.value].some((text) => text != null && sameText(String(text), whole))
        );
        if (same.length === 1) return { option: same[0], next: region.path.length, final: true };
        if (same.length > 1) return { reason: "ambiguous_option" };
        if (term.whole) continue;
        const upTo = named.filter((item) => item.at <= at).map((item) => item.part.name).join("/");
        const samePlace = (text) => {
          const found = regions.resolve(text);
          return Boolean(found) && found.path.filter((one) => !one.placeholder).map((one) => one.name).join("/") === upTo;
        };
        let hits = list.filter(
          (option) =>
            !option.disabled
            && !disabledMark(option.mark, markLimit(option, ctx.popup))
            && [option.text, option.value].some((text) => text != null && (regions.matches(String(text), part) || samePlace(String(text))))
        );
        if (hits.length > 1) {
          const above = named.filter((item) => item.at < at).map((item) => item.part);
          const row = (option) => {
            let node = option.node;
            while (node.parentElement && node.parentElement !== ctx.popup && !hits.some((other) => other !== option && node.parentElement.contains(other.node))) {
              node = node.parentElement;
            }
            return String(node.textContent || "").replace(/\s+/g, "");
          };
          hits = hits.filter((option) => above.every((u) => u.aliases.some((alias) => row(option).includes(alias))));
          if (!hits.length) return { reason: "ambiguous_option" };
        }
        if (hits.length === 1) return { option: hits[0], next: at + 1, final: index > 0 };
        if (hits.length > 1) return { reason: "ambiguous_option" };
      }
      return { reason: "no_option_match" };
    };
    const startDrill = (first) => {
      const whole = first.filter(
        (option) => !option.disabled && [option.text, option.value].some((text) => text != null && sameText(String(text), wholeValue))
      );
      return whole.length === 1
        ? { option: whole[0], next: region.path.length, final: true }
        : whole.length
          ? { reason: "ambiguous_option" }
          : regionStart(first);
    };
    const unsupportedDialog = () =>
      !region
      || multiplePopup()
      || dialog.matches('[role="alertdialog"]')
      || dialog.querySelector('[role="alertdialog"], input[type="checkbox"], [role="checkbox"], select[multiple]');
    const switchableRegionTabs = () => {
      const selector = antd(dialog, REGION_TABS);
      const province = region.path[0];
      const special = /^(?:香港|澳门|台湾)/.test(province.name);
      const skipTabSel = joinSelectors('[aria-selected="true"], [aria-disabled="true"]', A.ANTD_TABS_ACTIVE_DISABLED_SELECTOR);
      return Array.from(dialog.querySelectorAll(selector)).filter((tab) => {
        if (!h.visible(tab) || tab.querySelector(selector) || tab.closest(antd(tab, skipTabSel))) return false;
        const label = trim(tab.textContent);
        return regions.matches(label, province) || (special ? label === "港澳台" : domesticGroup(label));
      });
    };
    const switchRegionTab = async (first) => {
      const tabs = switchableRegionTabs();
      if (tabs.length !== 1) return { reason: tabs.length ? "ambiguous_option" : "no_option_match" };
      const beforeKey = first.map(optionKey).join("\n");
      const reason = h.click(tabs[0], ctx);
      if (reason) return { reason };
      const next = await h.waitUntil(
        ctx,
        doc.documentElement,
        () => {
          if (loading()) return null;
          if (unsupportedDialog()) return { reason: "unsupported_control" };
          const list = layerList();
          if (!list.length || list.map(optionKey).join("\n") === beforeKey) return null;
          const step = startDrill(list);
          return step.reason === "no_option_match" ? null : step;
        },
        Boolean
      );
      return next.reason === "verification_timeout" ? { reason: "no_option_match" } : next.value || next;
    };
    const drillGeneric = async (first) => {
      let step = startDrill(first);
      if (dialog && step.reason === "no_option_match") step = await switchRegionTab(first);
      if (!step.option && step.reason !== "ambiguous_option" && searchable && !searchDone) step = await searchRegion();
      if (!step.option) return { reason: step.reason || "no_option_match" };
      const itemSig = (item) => `${item.full}\0${Boolean(activeMark(item, ctx.popup))}\0${disabledMark(item.mark, markLimit(item, ctx.popup))}`;
      const freshList = (beforeItems, beforeMap, beforeTexts, beforeSigs, clickedOption, allowSameNameChild) => {
        const all = layerList();
        const allNodes = new Set(all.map((item) => item.node));
        const keptAll = beforeItems.length > 0 && beforeItems.every((item) => allNodes.has(item.node));
        const added = all.filter((item) => !beforeMap.has(item.node));
        if (keptAll && added.length) {
          const changed = all.filter((item) => !beforeMap.has(item.node) || beforeMap.get(item.node).full !== item.full);
          const copiesOnly = Boolean(clickedOption) && changed.every((item) => optionKey(item) === optionKey(clickedOption));
          if (copiesOnly && !allowSameNameChild) return [];
          return changed;
        }
        const allTexts = new Set(all.map(optionKey));
        const sameTexts =
          all.length >= beforeItems.length
          && all.every((item) => beforeTexts.has(optionKey(item)))
          && beforeItems.every((item) => allTexts.has(optionKey(item)));
        if (sameTexts && (beforeItems.length > 1 || all.every((item) => beforeSigs.has(itemSig(item))))) return [];
        return all.filter((item) => beforeMap.get(item.node)?.sig !== itemSig(item));
      };
      const targetEnd = municipalityOnly ? 1 : region.path.length;
      for (let clicks = 0; !step.final && step.next < targetEnd; clicks += 1) {
        if (clicks >= 8) return { reason: "cascade_unsupported" };
        const option = step.option;
        const beforeItems = layerList();
        const beforeMap = new Map(beforeItems.map((item) => [item.node, { full: item.full, sig: itemSig(item) }]));
        const beforeTexts = new Set(beforeItems.map(optionKey));
        const beforeSigs = new Set(beforeItems.map(itemSig));
        const clickedPart = !step.pass ? region.path[step.next - 1] : null;
        const nextPart = !step.pass ? region.path[step.next] : null;
        const allowSameName = Boolean(
          clickedPart
          && (Boolean(regions.resolve(`${clickedPart.name}/市辖区`))
            || (nextPart && (sameText(nextPart.name, clickedPart.name) || (nextPart.placeholder && ["市辖区", "县"].includes(nextPart.name)))))
        );
        state.activated = true;
        info.lastChoice = option.node;
        const reason = h.click(nameTarget(option), ctx, true);
        if (reason) return { reason };
        chosenLabels.push(option.text);
        chosenValues.push(String(option.value));
        regionAt = step.next;
        let lastKey = null;
        let steadySince = 0;
        const fresh = () => {
          if (!ctx.popup?.isConnected || !h.visible(ctx.popup)) return null;
          const list = freshList(beforeItems, beforeMap, beforeTexts, beforeSigs, option, allowSameName);
          const key = list.map((item) => item.full).join("\n");
          if (key !== lastKey) {
            lastKey = key;
            steadySince = Date.now();
          }
          return list;
        };
        const next = await h.waitUntil(
          ctx,
          doc.documentElement,
          fresh,
          (list) => list === null || (!loading() && list.length > 0 && Date.now() - steadySince >= DRILL_STEADY_MS),
          Math.max(h.timeoutMs ?? 2000, DRILL_STEADY_MS * 3)
        );
        if (next.reason && next.reason !== "verification_timeout") return { reason: next.reason };
        if (next.reason || next.value === null) {
          if (loading() || (next.reason && (dialog || expandable(option)))) return { reason: "cascade_timeout" };
          const current = option.node.isConnected ? option : layerList().find((item) => optionKey(item) === optionKey(option));
          const leaf = current || option;
          if (step.pass || disabledMark(leaf.mark, markLimit(leaf, ctx.popup))) return { reason: "no_option_match" };
          const mark = activeMark(leaf, ctx.popup);
          if (mark && mark.isConnected && !markChecked(mark, leaf.node)) {
            shownBefore = new Set(layerList().map(optionKey));
            const clicked = h.click(mark, ctx, true);
            if (clicked) return { reason: clicked };
          }
          return {};
        }
        if (dialog && unsupportedDialog()) return { reason: "unsupported_control" };
        step = regionStep(next.value, regionAt, 1);
        if (!step.option) return { reason: step.reason };
      }
      const option = step.option;
      const mark = activeMark(option, ctx.popup);
      const markOff = disabledMark(option.mark, markLimit(option, ctx.popup));
      if (municipalityOnly && !searchDone && (markOff || !mark)) {
        const beforeItems = layerList();
        const beforeMap = new Map(beforeItems.map((item) => [item.node, { full: item.full, sig: itemSig(item) }]));
        const beforeTexts = new Set(beforeItems.map(optionKey));
        const beforeSigs = new Set(beforeItems.map(itemSig));
        state.activated = true;
        info.lastChoice = option.node;
        const reason = h.click(nameTarget(option), ctx, true);
        if (reason) return { reason };
        chosenLabels.push(option.text);
        chosenValues.push(String(option.value));
        regionAt = step.next;
        let lastKey = null;
        let steadySince = 0;
        const fresh = () => {
          if (!ctx.popup?.isConnected || !h.visible(ctx.popup) || accepted()) return null;
          const list = freshList(beforeItems, beforeMap, beforeTexts, beforeSigs, option, true);
          const key = list.map((item) => item.full).join("\n");
          if (key !== lastKey) {
            lastKey = key;
            steadySince = Date.now();
          }
          return list;
        };
        const next = await h.waitUntil(
          ctx,
          doc.documentElement,
          fresh,
          (list) => list === null || (!loading() && list.length > 0 && Date.now() - steadySince >= DRILL_STEADY_MS),
          Math.max(h.timeoutMs ?? 2000, DRILL_STEADY_MS * 3)
        );
        if (next.reason && next.reason !== "verification_timeout") return { reason: next.reason };
        if (next.value === null) return {};
        if (next.reason) return markOff ? { reason: loading() ? "cascade_timeout" : "no_option_match" } : {};
        const placeholder = { name: "市辖区", placeholder: true };
        const hits = next.value.filter(
          (item) =>
            !item.disabled
            && !disabledMark(item.mark, markLimit(item, ctx.popup))
            && [item.text, item.value].some(
              (text) => text != null && (regions.matches(String(text), municipalityOnly) || regions.placeholderLike(String(text), placeholder))
            )
        );
        if (hits.length !== 1) return { reason: hits.length > 1 ? "ambiguous_option" : "no_option_match" };
        const leaf = hits[0];
        if (!markChecked(activeMark(leaf, ctx.popup), leaf.node)) {
          shownBefore = new Set(layerList().map(optionKey));
          state.activated = true;
          info.lastChoice = leaf.node;
          const clicked = h.click(activationTarget(leaf, ctx.popup), ctx, true);
          if (clicked) return { reason: clicked };
        }
        chosenLabels.push(leaf.text);
        chosenValues.push(String(leaf.value));
        regionAt = region.path.length;
        return {};
      }
      if (markOff) return { reason: "no_option_match" };
      shownBefore = new Set(layerList().map(optionKey));
      state.activated = true;
      info.lastChoice = option.node;
      const reason = h.click(activationTarget(option, ctx.popup), ctx, true);
      if (reason) return { reason };
      chosenLabels.push(option.text);
      chosenValues.push(String(option.value));
      regionAt = step.next;
      return {};
    };
    for (let level = 0; region ? regionAt < region.path.length && level < 8 : level < desired.length; level += 1) {
      if (dialog) {
        const ready = await h.waitUntil(
          ctx,
          doc.documentElement,
          () => {
            if (loading()) return null;
            if (unsupportedDialog()) return { reason: "unsupported_control" };
            const list = layerList();
            return list.length || switchableRegionTabs().length ? { list } : null;
          },
          Boolean
        );
        if (ready.reason) return { reason: ready.reason === "verification_timeout" ? "options_timeout" : ready.reason };
        if (ready.value.reason) return ready.value;
        ctx.observed.hasOptions = ready.value.list.length > 0;
        const drilled = await drillGeneric(ready.value.list);
        if (drilled.reason) return drilled;
        break;
      }
      const generic = info.library === "generic";
      const eagerSearch = searchable && !searchDone && !generic;
      let lastSeen = null;
      let steadySince = Date.now();
      const watchOptions = () => {
        const list = readOptions(level);
        const seen = list.map((option) => option.full ?? option.text).join("\n");
        if (seen !== lastSeen) {
          lastSeen = seen;
          steadySince = Date.now();
        }
        return list;
      };
      const typedAntd = typedFirst && !generic;
      const typedGeneric = typedFirst && generic;
      const { queries: planned, original, education } = searchPlan(desired[level]);
      const laterQueries = searchable ? planned.slice(1).filter((query) => query !== state.query) : [];
      const canTryAlternate = laterQueries.length > 0;
      const partial = (current) => partialList(current, popup, ctx.popup);
      const insistOriginal = (items) => education && (partial(items) || (Boolean(original) && state.query === original));
      const country = (items) => countryOption(items, desired[level], ctx.entry.binding, h.helpers, partial(items));
      const wanted = (items) => (insistOriginal(items) ? desired[level] : wantedIn(items, level));
      const sameName = (list) => {
        if (mainland !== undefined) return Boolean(country(list).option);
        const value = wanted(list);
        return list.some(
          (option) => !option.disabled && [option.text, option.value, option.translation].some((text) => text != null && sameText(text, value))
        );
      };
      const typedSettled = (since) => info.freeText && Date.now() - since >= FREE_TEXT_STEADY_MS && Date.now() - typedAt >= FREE_TEXT_SETTLE_MS;
      const pick = (items) => {
        if (info.freeText) return sameOption(items, desired[level], h.helpers);
        if (mainland !== undefined) return country(items);
        const value = wanted(items);
        if (value === null) return { reason: "no_option_match" };
        if (!value) return { reason: "ambiguous_option" };
        if ((ariaTypeAhead && state.searchInput === ariaTypeAhead) || (generic && items.length === 1 && isMokaOption(info, items[0], h))) {
          return sameOption(items, value, h.helpers);
        }
        if (info.library === "boss") {
          return insistOriginal(items) ? sameOption(items, value, h.helpers) : B.bossOption(items, value, bossLabel, h.helpers);
        }
        return match(items, value, h.helpers, typedGeneric || insistOriginal(items) || partial(items), englishLevel);
      };
      const initialEmpty = createEmptyStateTracker({ timeoutMs: h.timeoutMs });
      const initialSettled = emptyWait(initialEmpty);
      const listReady = (list) => {
        const busy = initialEmpty.noteLoading(loading());
        const empty = initialEmpty.sawLoading() && (typedAntd || info.library === "element") ? confirmedEmpty : emptyMarker;
        return (
          (!busy
            && list.length > 0
            && (!generic || Date.now() - steadySince >= 300)
            && (!typedAntd || sameName(list) || typedSettled(steadySince))
            && (!typedGeneric || sameName(list)))
          || (eagerSearch && list.length === 0)
          || (!eagerSearch && !info.freeText && initialSettled(!busy && !list.length && empty()))
          || (typedAntd && noSuggestions(list))
        );
      };
      const waitedFrom = Date.now();
      let ready = await h.waitUntil(ctx, doc.documentElement, generic || typedAntd ? watchOptions : () => readOptions(level), listReady);
      if ((generic || info.library === "element") && ready.reason === "verification_timeout" && loading() && !readOptions(level).length) {
        ready = await h.waitUntil(ctx, doc.documentElement, watchOptions, listReady, remainingLoadingWait(waitedFrom));
        if (ready.reason === "verification_timeout" && loading() && !readOptions(level).length) {
          if (level === 0) {
            ctx.observed.hasOptions = false;
            if (!searchDone) {
              state.firstList = [];
              state.firstTotal = 0;
            }
          }
          return { reason: info.cascade ? "cascade_timeout" : "options_timeout" };
        }
      }
      if (
        ready.reason === "verification_timeout"
        && ((generic && ((searchable && !searchDone) || lastSeen)) || (typedAntd && lastSeen) || (canTryAlternate && !loading()))
      ) {
        ready = { value: readOptions(level) };
      }
      if (ready.reason) {
        if (ready.reason === "verification_timeout" && !loading() && !readOptions(level).length && confirmedEmpty()) {
          if (level === 0) ctx.observed.hasOptions = false;
          return { reason: "no_option_match" };
        }
        return { reason: ready.reason === "verification_timeout" ? (info.cascade ? "cascade_timeout" : "options_not_rendered") : ready.reason };
      }
      let list = ready.value;
      if (level === 0 && !searchDone) {
        ctx.observed.hasOptions = list.length > 0;
        state.firstList = list.slice(0, 40).map((option) => trim(option.text));
        state.firstTotal = list.length;
      }
      if (generic && region) {
        const drilled = await drillGeneric(list);
        if (drilled.reason) return drilled;
        break;
      }
      const regionPick = (items) => (level === 0 ? regionStart(items) : regionStep(items, regionAt, level));
      let found = region ? regionPick(list) : pick(list);
      const queries = searchable ? [!searchDone && planned[0], ...laterQueries].filter(Boolean) : [];
      for (const query of queries) {
        if (found.option || found.reason === "ambiguous_option") break;
        const reason = h.stop(ctx, true);
        if (reason) return { reason };
        if (!safeSearch(searchInput)) return { reason: "unsupported_control" };
        if (!searchInput.isConnected || (!info.root.contains(searchInput) && !popup.contains(searchInput) && !ctx.popup.contains(searchInput))) {
          return { reason: "element_disconnected" };
        }
        const signature = list.map((option) => `${option.value}:${option.text}`).join("\n");
        const queryEmpty = createEmptyStateTracker({ timeoutMs: h.timeoutMs });
        const querySettled = emptyWait(queryEmpty);
        info.requireCommitSignal = info.library === "aria";
        typeSearch(searchInput, query);
        searchDone = true;
        let lastSignature = signature;
        let stableSince = Date.now();
        const readUpdated = () => {
          const current = readOptions(level);
          const next = current.map((option) => `${option.value}:${option.text}`).join("\n");
          if (next !== lastSignature) {
            stableSince = Date.now();
            lastSignature = next;
          }
          return current;
        };
        const updatedReady = (current) => {
          const busy = queryEmpty.noteLoading(loading());
          return (
            (!busy
              && lastSignature !== signature
              && current.length > 0
              && (info.freeText ? sameName(current) || typedSettled(stableSince) : Date.now() - stableSince >= 80))
            || (!info.freeText && querySettled(!busy && !current.length && componentEmpty()))
            || noSuggestions(current)
          );
        };
        let updated = await h.waitUntil(ctx, doc.documentElement, readUpdated, updatedReady);
        if ((generic || info.library === "element") && updated.reason === "verification_timeout" && (!lastSignature || lastSignature === signature) && loading()) {
          updated = await h.waitUntil(ctx, doc.documentElement, readUpdated, updatedReady, remainingLoadingWait(typedAt));
        }
        if (
          updated.reason === "verification_timeout"
          && !loading()
          && !readOptions(level).length
          && (signature || confirmedEmpty() || (canTryAlternate && query !== queries[queries.length - 1]))
        ) {
          list = [];
          found = { reason: "no_option_match" };
          continue;
        }
        if (updated.reason === "verification_timeout" && (education || mainland !== undefined) && !loading()) {
          list = readOptions(level);
          found = pick(list);
          continue;
        }
        if (updated.reason) return { reason: updated.reason === "verification_timeout" ? "options_timeout" : updated.reason };
        list = updated.value;
        found = pick(list);
      }
      let scanned = false;
      if (
        !searchable
        && !region
        && !info.cascade
        && !info.freeText
        && ["antd", "element", "fusion"].includes(info.library)
        && found.reason === "no_option_match"
        && partial(list)
      ) {
        found = await scanList(ctx, h, () => readOptions(level), popup, ctx.popup, desired[level], englishLevel);
        scanned = Boolean(found.option);
      }
      if (found.reason) {
        if (level === 0 && !seenOptions.size && ctx.observed.hasOptions === undefined) ctx.observed.hasOptions = false;
        return found;
      }
      const latest = scanned ? await found.again() : region ? regionPick(readOptions(level)) : pick(readOptions(level));
      if (multiplePopup()) return { reason: "unsupported_control" };
      if (latest.reason) return latest;
      if (!info.pathNodes) info.pathNodes = [];
      info.pathNodes[level] = latest.option.node;
      const previousChildren = info.cascade ? readOptions(level + 1) : [];
      const parentActive =
        latest.option.node.getAttribute("aria-expanded") === "true"
        || A.antdCascaderActive(latest.option.node, antdEnv())
        || E.elementCascaderActive(latest.option.node)
        || R.arcoCascaderActive(latest.option.node);
      const activation =
        info.library === "arco" && info.cascade
          ? R.arcoCascaderActivation(latest.option.node)
          : info.library === "generic"
            ? activationTarget(latest.option, ctx.popup)
            : latest.option.target || latest.option.node;
      if (info.library === "generic" && disabledMark(latest.option.mark, markLimit(latest.option, ctx.popup))) {
        return { reason: "no_option_match" };
      }
      if (!info.cascade && !info.freeText) shownBefore = new Set([...seenOptions, ...(layerOptions() || []).map(optionKey)]);
      state.activated = true;
      info.lastChoice = latest.option.node;
      if (info.library === "element" && info.cascade) {
        info.lastChoiceLevel = level;
        info.lastChoiceLabel = latest.option.text;
      }
      if (elementRegion) {
        const node = info.lastChoice;
        const branch = E.isElementCascaderBranch(node);
        if (latest.next === region.path.length || !branch) {
          elementRadio = E.elementCascaderStrictRadio(node);
          if (elementRadio) info.requireCascadeSignal = true;
        }
        repeatMunicipality =
          level === 0
          && branch
          && !elementRadio
          && latest.next === 1
          && region.path.length === 1
          && ["北京市", "天津市", "上海市", "重庆市"].includes(region.path[0].name);
      }
      const reason = h.click(elementRadio || activation, ctx, true);
      if (reason) return { reason };
      chosenLabels.push(latest.option.text);
      chosenValues.push(String(latest.option.value));
      if (!info.cascade) singleAlternatives = bilingualAlternatives(latest.option);
      if (elementRadio) break;
      if (region) regionAt = repeatMunicipality ? 0 : latest.next;
      if (info.cascade && (region ? regionAt < region.path.length : level < desired.length - 1)) {
        if (elementRegion && E.hasElementCascaderHoverZone(activation)) {
          const stopped = h.stop(ctx, true);
          if (stopped) return { reason: stopped };
          activation.dispatchEvent(new doc.defaultView.MouseEvent("mouseenter"));
        }
        const leafCommitted = () => Boolean(region) && (!popup.isConnected || !h.visible(popup)) && accepted();
        const next = await h.waitUntil(
          ctx,
          doc.documentElement,
          () => (leafCommitted() ? null : readOptions(level + 1)),
          (children) =>
            children === null
            || (!loading()
              && children.length > 0
              && (parentActive
                || children.length !== previousChildren.length
                || children.some(
                  (child, index) =>
                    child.node !== previousChildren[index]?.node
                    || child.value !== previousChildren[index]?.value
                    || child.text !== previousChildren[index]?.text
                )))
        );
        if (next.reason) return { reason: next.reason === "verification_timeout" ? "cascade_timeout" : next.reason };
        if (next.value === null) break;
      }
    }
    const settled = () => (accepted() ? "accepted" : nextLevel() ? "next" : "");
    if (dialog || info.library === "generic") {
      const quick = await h.waitUntil(ctx, doc.documentElement, settled, Boolean, 400);
      if (quick.reason && quick.reason !== "verification_timeout") return { reason: quick.reason };
      if (quick.value === "next") return { reason: "cascade_unsupported" };
      const layer = ctx.popup?.isConnected ? ctx.popup : popup;
      if (dialog?.isConnected && h.visible(dialog) && unsupportedDialog()) return { reason: "unsupported_control" };
      const confirm = quick.reason && !freshLevel() && layer?.isConnected && h.visible(layer) && !(dialog && loading()) ? confirmButton(layer, h) : null;
      if (confirm) {
        const reason = h.click(confirm, ctx, true);
        if (reason) return { reason };
      }
    }
    const committed = await h.waitUntil(ctx, doc.documentElement, settled, Boolean);
    if (committed.reason) return { reason: committed.reason === "verification_timeout" ? "selection_not_committed" : committed.reason };
    if (committed.value === "next") return { reason: "cascade_unsupported" };
    return { accepted: () => accepted(false), closeSuggestions: Boolean((info.freeText && searchDone) || (elementRadio && !collapsed())) };
  }

  async function pickMultiple(ctx, raw, h, info, state, openedPopup = null) {
    const doc = info.el.ownerDocument;
    const helpers = h.helpers;
    const norm = (text) => helpers.normalizeText(text);
    const wantedFrom = (knownTexts) =>
      helpers.splitMultipleValues ? helpers.splitMultipleValues(raw, knownTexts) : [trim(raw)].filter(Boolean);
    const searchLabel = ctx.entry?.binding?.label;
    const englishLevel = helpers.isEnglishLevelLabel?.(ctx.entry?.binding?.label);
    const safeSearch = (input) => input?.tagName === "INPUT" && !input.readOnly && !input.disabled && ["text", "search"].includes(input.type);
    state.safeSearch = safeSearch;
    let popup = openedPopup;
    const clearSearch = () => {
      const searched = state.searchInput;
      if (searched?.isConnected && searched.value && searched.value === state.query && safeSearch(searched) && !h.stop(ctx)) {
        h.write(searched, "", ctx);
        h.input(searched);
      }
      state.searchInput = null;
    };
    const gone = () => F.fusionLayerClosed(popup, h);
    const close = async () => {
      if (!popup || gone() || h.stop(ctx)) return;
      const dialog = dialogOf(info.root);
      const treePopup = isAntdTreePopup(popup, info);
      let left = { reason: "verification_timeout" };
      if (info.library === "antd" && !treePopup) {
        const active = doc.activeElement;
        if (info.root.contains(active)) h.blur(active);
        left = await h.waitUntil(ctx, doc.documentElement, gone, Boolean, ESC_LEAVE_MS);
      }
      if (left.reason === "verification_timeout" && !gone() && !h.stop(ctx)) {
        if (dialog) {
          const active = doc.activeElement;
          if (info.root.contains(active)) h.blur(active);
          const spot = pressSpot(info.root, dialog);
          if (spot) press(spot);
        } else {
          const active = doc.activeElement;
          const escTarget = treePopup ? (active && info.root.contains(active) ? active : searchInput()) || info.el : info.el;
          escTarget.dispatchEvent(new doc.defaultView.KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, which: 27, bubbles: true }));
          if (info.root.contains(active)) h.blur(active);
        }
        left = await h.waitUntil(ctx, doc.documentElement, gone, Boolean, ESC_LEAVE_MS);
        if (left.reason === "verification_timeout" && !dialog && !gone() && !h.stop(ctx)) press(doc.body);
      }
    };
    const fail = async (outcome) => {
      if (outcome?.reason && ctx.options?.captureSkeleton !== false) state.failedDomSkeleton = captureControlSkeleton(info.root, state.openedDialog?.isConnected ? state.openedDialog : (popup?.isConnected ? popup : ctx.popup));
      clearSearch();
      await close();
      return outcome;
    };
    const tagOf = (tags, value) => {
      const index = helpers.findSelectOptionIndex(tags.map((tag) => ({ value: tag.text, text: tag.text })), value, englishLevel);
      return index >= 0 ? tags[index] : null;
    };
    const tags = multiTags(info);
    if (!tags) return fail({ reason: "unsupported_control" });
    let wanted;
    let kept;
    let pending;
    const plan = (values) => {
      wanted = values;
      kept = new Set(wanted.map((value) => tagOf(tags, value)).filter(Boolean));
      pending = wanted.filter((value) => !tagOf(Array.from(kept), value));
      return !tags.some((tag) => !kept.has(tag) && !tag.remove);
    };
    if (!plan(wantedFrom(tags.map((tag) => tag.text)))) return fail({ reason: "unsupported_control" });
    if (!wanted.length) return fail({ reason: "no_option_match" });
    const before = info.before || ctx.popupsBeforeFocus || shownLayers(doc, h.visible);
    info.before = before;
    const findPopup = () => {
      if (isUdSelect(info)) return U.udPopup(info, h, staleLayer);
      const owned = ownedPopup(info, h.visible);
      if (owned.ambiguous) return { reason: "ambiguous_popup" };
      if (owned.popup) return { popup: owned.popup };
      const added = popups(doc, h.visible).filter((node) => !before.has(node) && !staleLayer(node, info));
      return added.length > 1 ? { reason: "ambiguous_popup" } : added.length === 1 ? { popup: added[0] } : null;
    };
    const isFusionTag = F.fusionIsTagMode(info);
    const searchInput = () =>
      [...info.root.querySelectorAll("input"), ...(popup?.querySelectorAll("input") || [])].find((node) => safeSearch(node) && h.visible(node));
    const openPopup = async (initialQuery = "") => {
      const clickedAt = Date.now();
      const alreadyOpen = info.library === "element" && hasOpenPopup(ctx, info, h);
      if (!alreadyOpen) {
        const reason = clickTrigger(ctx, info, h);
        if (reason) return { reason };
      }
      let opened = await h.waitUntil(ctx, doc.documentElement, findPopup, Boolean);
      if (isFusionTag && opened.reason === "verification_timeout" && initialQuery) {
        const input = [...info.root.querySelectorAll("input")].find((node) => safeSearch(node) && h.visible(node));
        if (input) {
          const stopped = h.stop(ctx, true);
          if (stopped) return { reason: stopped };
          state.searchInput = input;
          state.searchBefore = input.value;
          state.query = initialQuery;
          state.searchable = true;
          h.write(input, initialQuery, ctx);
          h.input(input);
          opened = await h.waitUntil(ctx, doc.documentElement, findPopup, Boolean);
        }
      }
      if (opened.reason) return { reason: opened.reason === "verification_timeout" ? "options_not_rendered" : opened.reason };
      if (opened.value.reason) return opened.value;
      popup = opened.value.popup;
      if (!Number.isInteger(state.openMs)) state.openMs = alreadyOpen ? 0 : Date.now() - clickedAt;
      ctx.popup = popup;
      info.popup = popup;
      const role = popup.getAttribute("role");
      ctx.observed = { ...(ctx.observed || {}), library: info.library, popupRole: ["listbox", "tree", "menu"].includes(role) ? role : "component" };
      if (searchInput()) state.searchable = true;
      return {};
    };
    if (pending.length && !popup) {
      const opened = await openPopup(pending[0]);
      if (opened.reason) return fail(opened);
    }
    if (popup) {
      ctx.popup = popup;
      info.popup = popup;
      const role = popup.getAttribute("role");
      ctx.observed = { ...(ctx.observed || {}), library: info.library, popupRole: ["listbox", "tree", "menu"].includes(role) ? role : "component" };
      if (searchInput()) state.searchable = true;
    }
    const listOf = () => {
      if (F.fusionLayerClosed(popup, h)) {
        const again = findPopup();
        if (again?.popup) {
          popup = again.popup;
          ctx.popup = popup;
          info.popup = popup;
          if (searchInput()) state.searchable = true;
        }
      }
      return !F.fusionLayerClosed(popup, h) ? options(popup, info, 0, h) : [];
    };
    let firstRecorded = false;
    const recordFirstList = (list) => {
      if (firstRecorded || !ctx.observed) return;
      firstRecorded = true;
      ctx.observed.hasOptions = list.length > 0;
      state.firstList = list.slice(0, 40).map((option) => trim(option.text));
      state.firstTotal = list.length;
    };
    const emptyShown = () =>
      Boolean(
        popup?.isConnected
        && ((info.library === "antd" && A.antdIsEmptyPopup(popup, antdEnv()))
          || (info.library === "element" && E.elementSelectEmpty(popup, h))
          || hasGenericEmptyText([popup], { visible: h.visible, emptyRe: G.GENERIC_EMPTY, loadingRe: G.GENERIC_LOADING }))
      );
    const signature = (list) => list.map((option) => `${option.value}:${option.text}`).join("\n");
    const search = async (text, list) => {
      const input = searchInput();
      if (!input) return { none: true };
      const reason = h.stop(ctx, true);
      if (reason) return { reason };
      const beforeSig = signature(list);
      let last = beforeSig;
      let since = Date.now();
      if (state.searchInput !== input) state.searchBefore = input.value;
      state.searchInput = input;
      state.query = text;
      state.searchable = true;
      if (info.library === "generic") h.type(input, text, ctx);
      else {
        h.write(input, text, ctx);
        h.input(input);
      }
      const updated = await h.waitUntil(
        ctx,
        doc.documentElement,
        () => {
          const current = listOf();
          const next = signature(current);
          if (next !== last) {
            last = next;
            since = Date.now();
          }
          return current;
        },
        () => last !== beforeSig && Date.now() - since >= 80
      );
      if (updated.reason && updated.reason !== "verification_timeout") return { reason: updated.reason };
      return { list: listOf() };
    };
    const emptyTagWait = isFusionTag && Boolean(searchInput()) ? Math.min(300, h.timeoutMs ?? 300) : undefined;
    let initialList = null;
    if (popup && wanted.length > 1) {
      const first = await h.waitUntil(ctx, doc.documentElement, listOf, (list) => list.length > 0, emptyTagWait);
      if (first.reason && first.reason !== "verification_timeout") return fail({ reason: first.reason });
      if (first.value) {
        initialList = first.value;
        recordFirstList(first.value);
        if (!plan(wantedFrom(first.value.map((option) => option.text)))) return fail({ reason: "unsupported_control" });
        if (wanted.length > 1 && partialList(first.value, popup, ctx.popup)) {
          const whole = await search(trim(raw), first.value);
          if (whole.reason) return fail(whole);
          if (whole.list && !plan(wantedFrom(whole.list.map((option) => option.text)))) return fail({ reason: "unsupported_control" });
          clearSearch();
          initialList = null;
        }
      } else if (first.reason === "verification_timeout") {
        recordFirstList([]);
        if (searchInput()) initialList = [];
        else return fail({ reason: "options_not_rendered" });
      }
    }
    const marked = (option) => {
      const node = option.node;
      if (node.getAttribute("aria-selected") === "true" || node.getAttribute("aria-checked") === "true") return true;
      if (String(node.getAttribute("class") || "").split(/\s+/).some((token) => SELECTED_TOKEN.test(token))) return true;
      if (info.library === "antd") return A.antdTreeOptionMarked(option, antdEnv());
      return isCheckedNode(option.mark) || (!option.tree && Boolean(node.querySelector('input[type="checkbox"]:checked')));
    };
    const regions = scope.ResumeProRegions;
    const chosen = Array.from(kept, (tag) => tag.text);
    for (const value of pending) {
      if (F.fusionLayerClosed(popup, h)) {
        initialList = null;
        const again = findPopup();
        if (again?.reason) return fail(again);
        if (again?.popup) {
          popup = again.popup;
          ctx.popup = popup;
          info.popup = popup;
          if (searchInput()) state.searchable = true;
        } else {
          const reopened = await openPopup(value);
          if (reopened.reason) return fail(reopened);
        }
      }
      const { queries: planned, original, education } = optionSearchPlan(helpers, value, searchLabel, englishLevel);
      const shortRegion = regions?.shortName ? regions.shortName(value) : "";
      const queries = [...planned];
      if (shortRegion && shortRegion.length >= 2 && shortRegion !== trim(value) && !queries.includes(shortRegion)) {
        queries.push(shortRegion);
      }
      const hasSearch = Boolean(searchInput());
      if (hasSearch) state.searchable = true;
      const tagSearch = isFusionTag && hasSearch;
      const reuseInitial = initialList;
      initialList = null;
      const ready =
        reuseInitial !== null
          ? reuseInitial.length > 0
            ? { value: reuseInitial }
            : { reason: "verification_timeout" }
          : await h.waitUntil(ctx, doc.documentElement, listOf, (list) => list.length > 0, tagSearch ? emptyTagWait : undefined);
      if (ready.reason && !(hasSearch && ready.reason === "verification_timeout")) {
        if (ready.reason === "verification_timeout") recordFirstList([]);
        return fail({ reason: ready.reason === "verification_timeout" ? "options_not_rendered" : ready.reason });
      }
      const hadInitialOptions = !ready.reason && Boolean(ready.value?.length);
      recordFirstList(ready.value || []);
      const pick = (items, exact) => {
        const partial = exact || partialList(items, popup, ctx.popup);
        const wantedVal = !partial && education && helpers.controlChoiceValue ? helpers.controlChoiceValue(ctx.entry?.binding, items, value) : value;
        return wantedVal ? match(items, wantedVal, helpers, partial, englishLevel) : { reason: "ambiguous_option" };
      };
      let list = ready.value ?? listOf();
      let found = pick(list);
      for (const query of queries) {
        if (found.option || found.reason === "ambiguous_option") break;
        const searched = await search(query, list);
        if (searched.reason) return fail(searched);
        if (searched.list) {
          list = searched.list;
          found = pick(list, query === original);
        } else {
          if (["antd", "element", "fusion"].includes(info.library) && partialList(list, popup, ctx.popup)) {
            found = await scanList(ctx, h, listOf, popup, ctx.popup, value, englishLevel);
            if (found.option) found = await found.again();
          }
          break;
        }
      }
      if (found.reason) {
        if (!hadInitialOptions && !list.length && !emptyShown()) return fail({ reason: "options_not_rendered" });
        return fail(found);
      }
      const option = found.option;
      if (!marked(option)) {
        const reason = h.click(option.target || option.node, ctx, true);
        if (reason) return fail({ reason });
        state.activated = true;
      }
      const labels = [option.text, ...bilingualAlternatives(option)].map(norm);
      const shownTag = await h.waitUntil(
        ctx,
        doc.documentElement,
        () => {
          const listNow = multiTags(info);
          return listNow && listNow.find((tag) => labels.includes(norm(tag.text)));
        },
        (tag) => tag !== undefined
      );
      if (shownTag.reason) return fail({ reason: shownTag.reason === "verification_timeout" ? "selection_not_committed" : shownTag.reason });
      if (shownTag.value === null) return fail({ reason: "unsupported_control" });
      if (!chosen.some((label) => norm(label) === norm(shownTag.value.text))) chosen.push(shownTag.value.text);
      clearSearch();
    }
    for (;;) {
      const now = multiTags(info);
      if (!now) return fail({ reason: "unsupported_control" });
      const extra = now.find((tag) => !chosen.some((label) => norm(label) === norm(tag.text)));
      if (!extra) break;
      if (!extra.remove) return fail({ reason: "unsupported_control" });
      const reason = h.click(extra.remove, ctx, true);
      if (reason) return fail({ reason });
      state.activated = true;
      const removed = await h.waitUntil(
        ctx,
        doc.documentElement,
        () => multiTags(info),
        (list) => Boolean(list) && !list.some((tag) => norm(tag.text) === norm(extra.text))
      );
      if (removed.reason) return fail({ reason: removed.reason === "verification_timeout" ? "selection_not_committed" : removed.reason });
    }
    const accepted = () => {
      const now = multiTags(info);
      return Boolean(now) && now.length === chosen.length && chosen.every((label) => now.some((tag) => norm(tag.text) === norm(label)));
    };
    await close();
    const done = await h.waitUntil(ctx, doc.documentElement, accepted, Boolean);
    if (done.reason) {
      return { reason: done.reason !== "verification_timeout" ? done.reason : multiTags(info) === null ? "unsupported_control" : "selection_not_committed" };
    }
    return { accepted };
  }

  async function suggest(ctx, raw, h, { afterRollback = false } = {}) {
    const el = ctx.el;
    const doc = el?.ownerDocument;
    const View = doc?.defaultView;
    const wanted = trim(raw);
    if (el?.tagName !== "INPUT" || el.readOnly || el.disabled || !["text", "search"].includes(el.type) || !wanted || !View?.MutationObserver) {
      return {};
    }
    const info = { el, root: el, combo: el, library: "generic", cascade: false, multiple: false, before: shownLayers(doc, h.visible) };
    const listSelector = 'ul, ol, [role="listbox"]';
    if (afterRollback) doc.querySelectorAll(listSelector).forEach((node) => { if (h.visible(node)) info.before.add(node); });
    const touched = new Set();
    const watch = new View.MutationObserver((records) => {
      for (const record of records) {
        if (record.type === "attributes") touched.add(record.target);
        else record.addedNodes.forEach((node) => { if (node.nodeType === 1) touched.add(node); });
      }
    });
    watch.observe(doc.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ["class", "style", "hidden"] });
    const before = String(el.value ?? "");
    const dialog = dialogOf(el);
    let layer = null;
    let undo = false;
    try {
      h.focus(el);
      await new Promise((resolve) => setTimeout(resolve, 0));
      const reason = h.stop(ctx, true);
      if (reason) return { reason };
      h.type(el, wanted, ctx);
      let lastSeen = null;
      let steadySince = Date.now();
      const look = () => {
        const layers = new Map();
        const foreignDialog = (node) => {
          const owner = dialogOf(node);
          return node.matches(antd(node, DIALOGS)) || (owner && owner !== dialog);
        };
        for (const node of touched) {
          if (!node.isConnected || G.hintLayer(node, el) || foreignDialog(node)) continue;
          const box = genericPopupFrom(node, info, h, 1);
          if (!box || G.hintLayer(box, el) || staleLayer(box, info) || foreignDialog(box) || G.looksCalendar(node, box, h, calendarView)) continue;
          if (afterRollback && !box.matches(listSelector) && !box.querySelector('[role="option"]')) {
            const positioned = (elNode) => ["absolute", "fixed"].includes(View.getComputedStyle(elNode).position);
            if (!positioned(node) && !positioned(box)) continue;
            const list = G.genericOptions(box, h).filter((option) => !G.layerWord(option, box));
            const repeated = list.some(
              (item, index) => index > 0 && item.node.parentElement === list[index - 1].node.parentElement && item.node.tagName === list[index - 1].node.tagName
            );
            const popupWord = (elNode) =>
              /(?:popup|popper|popover|dropdown|suggest|autocomplete|menu|listbox|option|select)/i.test(String(elNode?.getAttribute?.("class") || ""));
            const singleExact =
              list.length === 1
              && Boolean(sameOption(list, wanted, h.helpers).option)
              && (popupWord(box) || popupWord(node) || popupWord(list[0].node));
            if (!repeated && !singleExact) continue;
          }
          if (!layers.has(box) || node.contains(layers.get(box))) layers.set(box, node);
        }
        const found = Array.from(layers.keys());
        const outer = found.filter((node) => !found.some((other) => other !== node && other.contains(node)));
        if (outer.length !== 1) {
          lastSeen = null;
          return outer.length > 1 ? { reason: "ambiguous_popup" } : null;
        }
        const list = G.genericOptions(outer[0], h).filter((option) => !G.layerWord(option, outer[0]));
        const seen = list.map((option) => option.full).join("\n");
        if (seen !== lastSeen) {
          lastSeen = seen;
          steadySince = Date.now();
        }
        return { popup: outer[0], layer: layers.get(outer[0]), list };
      };
      const sameIn = (list) => Boolean(sameOption(list, wanted, h.helpers).option);
      const settled = await h.waitUntil(
        ctx,
        doc.documentElement,
        look,
        (seen) => Boolean(seen?.popup && seen.list.length && (sameIn(seen.list) || Date.now() - steadySince >= 300)),
        Math.min(SUGGEST_MS, h.timeoutMs ?? SUGGEST_MS)
      );
      if (settled.reason && settled.reason !== "verification_timeout") return { reason: settled.reason };
      const seen = settled.value || look();
      if (!seen) return { typed: true };
      ctx.options?.beforeDismiss?.();
      undo = true;
      if (seen.reason) return seen;
      layer = seen.layer || seen.popup;
      const found = sameOption(seen.list, wanted, h.helpers);
      if (!found.option) return { reason: found.reason };
      undo = false;
      if (h.click(activationTarget(found.option, layer), ctx, true)) {
        const reasonStop = h.stop(ctx);
        return reasonStop ? { reason: reasonStop } : { typed: true };
      }
      const shownVal = await h.waitUntil(
        ctx,
        doc.documentElement,
        () => String(el.value ?? ""),
        (value) => h.helpers.normalizeText(value) === h.helpers.normalizeText(found.option.text),
        POPUP_LEAVE_MS
      );
      if (shownVal.reason && shownVal.reason !== "verification_timeout") return { reason: shownVal.reason };
      return shownVal.reason ? { typed: true } : { accepted: true };
    } finally {
      watch.disconnect();
      if (undo && !h.stop(ctx)) {
        if (el.isConnected && String(el.value ?? "") === wanted && before !== wanted) {
          h.write(el, before);
          h.input(el);
        }
        h.blur(el);
        const gone = () => !layer?.isConnected || !h.visible(layer);
        if (layer && !gone()) await h.waitUntil(ctx, doc.documentElement, gone, Boolean, ESC_LEAVE_MS);
      }
    }
  }

  const dialogTrigger = (el) =>
    G.dialogTrigger(el, antd(el, joinSelectors(ROOTS, E.ELEMENT_AUTOCOMPLETE_ROOT, '[role="combobox"], [aria-autocomplete]')));
  const dialogCloseSelector = (node) => antd(node, joinSelectors(A.ANTD_DIALOG_CLOSE_SELECTOR, E.ELEMENT_DIALOG_CLOSE_SELECTOR));
  const pickDialog = (ctx, raw, h) => {
    const doc = ctx.el.ownerDocument;
    return G.pickDialog(ctx, raw, h, {
      dialogSelector: antd(doc, joinSelectors('dialog[open], [role="dialog"], [aria-modal="true"]', A.ANTD_DIALOG_SELECTORS, E.ELEMENT_DIALOG_SELECTORS, ".modal")),
      closeSelector: dialogCloseSelector(doc),
      busySelector: antd(doc, joinSelectors('[aria-busy="true"]', A.ANTD_SPIN_SELECTOR)),
      emptySelector: antd(doc, joinSelectors(A.ANTD_EMPTY_SELECTOR, '.empty, [role="status"]')),
      isKnownEmpty: (node) => Boolean(A.ANTD_EMPTY_SELECTOR && node.matches(antd(node, A.ANTD_EMPTY_SELECTOR)))
    });
  };

  function openLayers(doc, visible) {
    return doc?.querySelectorAll ? new Set(Array.from(doc.querySelectorAll(antd(doc, LAYERS))).filter(visible)) : null;
  }

  async function dismissOpened(ctx, before, h) {
    const el = ctx.el;
    const doc = el?.ownerDocument;
    if (!before || !doc || h.stop(ctx)) return;
    const fresh = Array.from(openLayers(doc, h.visible) || []).filter((node) => !before.has(node) && !node.contains(el));
    const outer = fresh.filter((node) => !fresh.some((other) => other !== node && other.contains(node)));
    if (outer.length !== 1) return;
    const layer = outer[0];
    const gone = () => !layer.isConnected || !h.visible(layer);
    const dialog = dialogOf(el);
    if (!dialog && Array.from(before).some((node) => node.isConnected && h.visible(node) && node.matches(antd(node, DIALOGS)) && !node.contains(el))) {
      return;
    }
    if (dialog) {
      let near = el;
      while (!near.contains(layer) && near.parentElement && dialog.contains(near.parentElement)) near = near.parentElement;
      const spot = pressSpot(near.contains(layer) ? near : el, dialog);
      if (spot) press(spot);
      return;
    }
    el.dispatchEvent(new doc.defaultView.KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true }));
    const left = await h.waitUntil(ctx, doc.documentElement, gone, Boolean, ESC_LEAVE_MS);
    if (left.reason === "verification_timeout" && !gone() && !h.stop(ctx)) press(doc.body);
  }

  function libraryVersion(info) {
    const root = info?.root;
    if (!root?.matches) return "";
    if (info.library === "antd") return A.antdLibraryVersion(root, antdEnv());
    if (info.library === "element") return E.elementLibraryVersion(root);
    return "";
  }

  function spinnerShowing(state, ctx, h) {
    const info = state.info;
    if (info?.combo?.getAttribute?.("aria-busy") === "true" || (info?.library === "element" && E.elementSelectLoading(info.popup, h))) return true;
    return [info?.popup, ctx.popup].some(
      (layer) =>
        layer?.isConnected
        && h.visible(layer)
        && (layer.getAttribute("aria-busy") === "true"
          || Array.from(layer.querySelectorAll("[class], [aria-busy]"))
            .slice(0, 500)
            .some(
              (node) =>
                h.visible(node)
                && (node.getAttribute("aria-busy") === "true"
                  || String(node.getAttribute("class") || "").split(/\s+/).some((token) => SPINNER_TOKEN.test(token))
                  || (node.children.length === 0 && G.GENERIC_LOADING.test(trim(node.textContent))))
            ))
    );
  }

  async function run(ctx, raw, h) {
    const state = { startedAt: Date.now() };
    let outcome;
    try {
      outcome = await perform(ctx, raw, h, state);
    } catch {
      outcome = { reason: "operation_failed" };
    }
    try {
      const info = state.info;
      if (info) {
        const domSkeleton = outcome?.reason && ctx.options?.captureSkeleton !== false
          ? state.failedDomSkeleton || captureControlSkeleton(info.root, state.openedDialog?.isConnected ? state.openedDialog : ctx.popup) : null;
        ctx.observed = {
          ...(ctx.observed || {}),
          shape: {
            search: Boolean(state.searchable),
            remote: Boolean(state.sawLoading || state.lateOptions),
            multi: Boolean(info.multiple),
            freeText: Boolean(info.freeText),
            version: libraryVersion(info),
            waitMs: Date.now() - state.startedAt,
            ...(Number.isInteger(state.openMs) ? { openMs: state.openMs } : {}),
            spinner: outcome?.reason ? spinnerShowing(state, ctx, h) : false,
            ...(Array.isArray(state.firstList) ? { options: state.firstList, optionTotal: state.firstTotal } : {}),
            ...(domSkeleton ? { domSkeleton } : {})
          }
        };
      }
    } catch {
      /* diagnostics never change the outcome */
    }
    try {
      return outcome;
    } finally {
      state.watch?.disconnect();
      if (outcome?.reason && !h.stop(ctx)) {
        const input = state.searchInput;
        if (
          !state.activated
          && input?.isConnected
          && state.safeSearch?.(input)
          && (state.info.root.contains(input) || ctx.popup?.contains(input))
          && input.value === state.query
        ) {
          h.write(input, state.searchBefore);
          h.input(input);
        }
        const info = state.info;
        const active = info?.el?.ownerDocument?.activeElement;
        if (info?.root?.contains(active) && !h.stop(ctx)) h.blur(active);
        if (info?.library === "yui" && ctx.popup?.isConnected && h.visible(ctx.popup) && !h.stop(ctx)) {
          info.el.dispatchEvent(new info.el.ownerDocument.defaultView.FocusEvent("blur"));
        }
        if (state.openedDialog) {
          const dialog = state.openedDialog;
          if (dialog.isConnected && h.visible(dialog) && !h.stop(ctx)) {
            ctx.options.beforeDismiss?.();
            await G.dismissPickerDialog(dialog, ctx, h, dialogCloseSelector(dialog));
          }
        } else if (info?.library === "fusion" && !F.fusionLayerClosed(ctx.popup, h) && !h.stop(ctx)) {
          await F.dismissFusionLayer(ctx, info.el, info.root, ctx.popup, h, driverDeps());
        } else if (
          (["generic", "element", "boss", "iview", "aria"].includes(info?.library)
            || isAntdTreePopup(ctx.popup, info)
            || outcome.reason === "cascade_unsupported")
          && !F.fusionLayerClosed(ctx.popup, h)
          && !h.stop(ctx)
        ) {
          const doc = info.el.ownerDocument;
          const View = doc.defaultView;
          const layer = ctx.popup;
          const dialog = dialogOf(info.root);
          const leaveLimit = info?.library === "aria" ? Math.min(ESC_LEAVE_MS, h.timeoutMs ?? ESC_LEAVE_MS) : ESC_LEAVE_MS;
          if (dialog) {
            const spot = pressSpot(info.root, dialog);
            if (spot) press(spot);
          } else {
            (["boss", "iview"].includes(info.library) ? info.combo : info.el).dispatchEvent(
              new View.KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, which: 27, bubbles: true })
            );
            const left = await h.waitUntil(ctx, doc.documentElement, () => F.fusionLayerClosed(layer, h), Boolean, leaveLimit);
            if (left.reason === "verification_timeout" && !F.fusionLayerClosed(layer, h) && !h.stop(ctx)) press(doc.body);
          }
        }
      }
      const own =
        ["generic", "boss", "iview", "fusion"].includes(state.info?.library)
        || (outcome?.reason && ["antd", "element"].includes(state.info?.library))
          ? state.info.popup
          : null;
      const gone = () => F.fusionLayerClosed(own, h);
      if (!state.openedDialog && own && !gone()) {
        await h.waitUntil(ctx, state.info.el.ownerDocument.documentElement, gone, Boolean, POPUP_LEAVE_MS);
      }
    }
  }

  function visiblePopups(target, visible) {
    const info = describe(target);
    const doc = info.el?.ownerDocument;
    if (info.library === "hc") return new Set(G.hcDialogs(doc, visible));
    return doc?.querySelectorAll ? shownLayers(doc, visible, info.library === "boss") : null;
  }

  scope.ResumeProCustomControls = {
    describe,
    acceptsFreeText,
    snapshot,
    hasExistingValue,
    pickPeriod,
    periodShown,
    readSelection,
    visiblePopups,
    optionTarget,
    isChecked,
    run,
    suggest,
    libraryVersion,
    openLayers,
    dismissOpened,
    dialogTrigger,
    dialogValueMatches: G.dialogValueMatches,
    hcAlreadySelected: G.hcAlreadySelected,
    pickDialog,
    pickRange,
    leaveRange,
    pickBossDate,
    pickFusionDate,
    pickFusionRange,
    matchOption: match,
    sameOption,
    dismissLayer: leaveCalendar,
    shownDate,
    dateTarget,
    yearOf,
    monthOf,
    yearMonthOf
  };
}

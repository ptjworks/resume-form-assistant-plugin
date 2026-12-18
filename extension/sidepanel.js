(() => {
  self.ResumeProFeedback?.install(report => chrome.runtime.sendMessage({ type: "FEEDBACK_AUTO", report }), { origin: chrome.runtime.getURL("") });
  const elements = {
    pageState: document.getElementById("page-state"),
    desktopConnection: document.getElementById("desktop-connection"),
    desktopConnectionText: document.getElementById("desktop-connection-text"),
    desktopConnectionAction: document.getElementById("desktop-connection-action"),
    updateReminder: document.getElementById("update-reminder"),
    updateReminderText: document.getElementById("update-reminder-text"),
    updateReminderAction: document.getElementById("update-reminder-action"),
    updateReminderDismiss: document.getElementById("update-reminder-dismiss"),
    jobAssist: document.getElementById("job-assist"),
    jobAssistText: document.getElementById("job-assist-text"),
    jobAssistCancel: document.getElementById("job-assist-cancel"),
    templateSelect: document.getElementById("template-select"),
    configState: document.getElementById("config-state"),
    fillButton: document.getElementById("fill-button"),
    cancelButton: document.getElementById("cancel-button"),
    repeatButton: document.getElementById("repeat-button"),
    repeatCard: document.getElementById("repeat-card"),
    repeatMessage: document.getElementById("repeat-message"),
    repeatPlan: document.getElementById("repeat-plan"),
    repeatConfirm: document.getElementById("repeat-confirm"),
    repeatCancel: document.getElementById("repeat-cancel"),
    repeatStop: document.getElementById("repeat-stop"),
    repeatDismiss: document.getElementById("repeat-dismiss"),
    deepConsent: document.getElementById("deep-consent"),
    deepConsentConfirm: document.getElementById("deep-consent-confirm"),
    deepConsentLead: document.getElementById("deep-consent-lead"),
    deepConsentFill: document.getElementById("deep-consent-fill"),
    deepConsentChoice: document.getElementById("deep-consent-choice"),
    deepConsentCancel: document.getElementById("deep-consent-cancel"),
    deepCard: document.getElementById("deep-card"),
    deepMessage: document.getElementById("deep-message"),
    deepPlan: document.getElementById("deep-plan"),
    deepConfirm: document.getElementById("deep-confirm"),
    deepCancel: document.getElementById("deep-cancel"),
    deepNotes: document.getElementById("deep-notes"),
    deepMeta: document.getElementById("deep-meta"),
    deepStop: document.getElementById("deep-stop"),
    deepRetry: document.getElementById("deep-retry"),
    deepDismiss: document.getElementById("deep-dismiss"),
    recipeLine: document.getElementById("recipe-line"),
    recipeState: document.getElementById("recipe-state"),
    recipeReanalyze: document.getElementById("recipe-reanalyze"),
    recipeDelete: document.getElementById("recipe-delete"),
    fillResult: document.getElementById("fill-result"),
    deepGuideHint: document.getElementById("deep-guide-hint"),
    deepGuideDismiss: document.getElementById("deep-guide-dismiss"),
    storeReviewPrompt: document.getElementById("store-review-prompt"),
    uploadSite: document.getElementById("upload-site"),
    uploadRows: document.getElementById("upload-rows"),
    uploadNotes: document.getElementById("upload-notes"),
    uploadConfirm: document.getElementById("upload-confirm"),
    uploadFill: document.getElementById("upload-fill"),
    uploadCancel: document.getElementById("upload-cancel"),
    uploadResult: document.getElementById("upload-result"),
    uploadResultList: document.getElementById("upload-result-list"),
    uploadResultOpen: document.getElementById("upload-result-open"),
    uploadResultDismiss: document.getElementById("upload-result-dismiss"),
    profileOffer: document.getElementById("profile-offer"),
    profileOfferText: document.getElementById("profile-offer-text"),
    profileOfferCount: document.getElementById("profile-offer-count"),
    profileOfferIntro: document.getElementById("profile-offer-intro"),
    profileOfferResult: document.getElementById("profile-offer-result"),
    profileOfferDetail: document.getElementById("profile-offer-detail"),
    profileOfferGroups: document.getElementById("profile-offer-groups"),
    profileOfferNotes: document.getElementById("profile-offer-notes"),
    profileOfferSave: document.getElementById("profile-offer-save"),
    profileOfferSkip: document.getElementById("profile-offer-skip"),
    profileOfferView: document.getElementById("profile-offer-view"),
    profileOfferDismiss: document.getElementById("profile-offer-dismiss"),
    fillOffer: document.getElementById("fill-offer"),
    fillOfferTitle: document.getElementById("fill-offer-title"),
    fillOfferText: document.getElementById("fill-offer-text"),
    fillOfferHint: document.getElementById("fill-offer-hint"),
    fillOfferSnapshotState: document.getElementById("fill-offer-snapshot-state"),
    fillOfferCheck: document.getElementById("fill-offer-check"),
    fillOfferSnapshot: document.getElementById("fill-offer-snapshot"),
    fillOfferCandidates: document.getElementById("fill-offer-candidates"),
    fillOfferExtensionId: document.getElementById("fill-offer-extension-id"),
    fillOfferActions: document.getElementById("fill-offer-actions"),
    queueToggle: document.getElementById("queue-toggle"),
    queueCount: document.getElementById("queue-count"),
    queueBody: document.getElementById("queue-body"),
    queueList: document.getElementById("queue-list"),
    queueEmpty: document.getElementById("queue-empty"),
    desktopStatus: document.getElementById("desktop-status"),
    diagnostics: document.getElementById("fill-diagnostics"),
    diagnosticsText: document.getElementById("fill-diagnostics-text"),
    copyDiagnostics: document.getElementById("copy-diagnostics"),
    fieldMeta: document.getElementById("field-meta"),
    fieldSearch: document.getElementById("field-search"),
    fieldGroups: document.getElementById("field-groups"),
    fieldEmpty: document.getElementById("field-empty"),
    toast: document.getElementById("panel-toast"),
    jobSaveButton: document.getElementById("job-save-button"),
    jobProgress: document.getElementById("job-save-progress"),
    jobProgressText: document.getElementById("job-save-progress-text"),
    jobProgressCount: document.getElementById("job-save-progress-count"),
    jobFragments: document.getElementById("job-save-fragments"),
    jobStop: document.getElementById("job-save-stop"),
    jobForm: document.getElementById("job-save-form"),
    jobCompany: document.getElementById("job-save-company"),
    jobTitle: document.getElementById("job-save-title"),
    jobLocation: document.getElementById("job-save-location"),
    jobUrl: document.getElementById("job-save-url"),
    jobNote: document.getElementById("job-save-note"),
    jobError: document.getElementById("job-save-error"),
    jobOpenAi: document.getElementById("job-save-open-ai"),
    jobReassist: document.getElementById("job-save-reassist"),
    jobHint: document.getElementById("job-save-hint"),
    jobConfirm: document.getElementById("job-save-confirm"),
    jobCancel: document.getElementById("job-save-cancel"),
    jobChoice: document.getElementById("job-save-choice"),
    jobCandidates: document.getElementById("job-save-candidates"),
    jobNew: document.getElementById("job-save-new"),
    jobLater: document.getElementById("job-save-later"),
    jobResult: document.getElementById("job-save-result"),
    jobResultText: document.getElementById("job-save-result-text"),
    jobResultHint: document.getElementById("job-save-result-hint"),
    jobAgain: document.getElementById("job-save-again"),
    jobCopyId: document.getElementById("job-save-copy-id"),
    jobDismiss: document.getElementById("job-save-dismiss"),
    submitButton: document.getElementById("submit-confirm-button"),
    submitProgress: document.getElementById("submit-confirm-progress"),
    submitProgressText: document.getElementById("submit-confirm-progress-text"),
    submitProgressCount: document.getElementById("submit-confirm-progress-count"),
    submitFragments: document.getElementById("submit-confirm-fragments"),
    submitStop: document.getElementById("submit-confirm-stop"),
    submitForm: document.getElementById("submit-confirm-form"),
    submitCompany: document.getElementById("submit-confirm-company"),
    submitTitle: document.getElementById("submit-confirm-title"),
    submitUrl: document.getElementById("submit-confirm-url"),
    submitNote: document.getElementById("submit-confirm-note"),
    submitError: document.getElementById("submit-confirm-error"),
    submitOpenAi: document.getElementById("submit-confirm-open-ai"),
    submitQuery: document.getElementById("submit-confirm-query"),
    submitReviewCancel: document.getElementById("submit-confirm-review-cancel"),
    submitChoice: document.getElementById("submit-confirm-choice"),
    submitCandidates: document.getElementById("submit-confirm-candidates"),
    submitBack: document.getElementById("submit-confirm-back"),
    submitCancel: document.getElementById("submit-confirm-cancel"),
    submitResult: document.getElementById("submit-confirm-result"),
    submitResultText: document.getElementById("submit-confirm-result-text"),
    submitResultHint: document.getElementById("submit-confirm-result-hint"),
    submitSave: document.getElementById("submit-confirm-save"),
    submitResultBack: document.getElementById("submit-confirm-result-back"),
    submitCopyId: document.getElementById("submit-confirm-copy-id"),
    submitDismiss: document.getElementById("submit-confirm-dismiss"),
    templateEmpty: document.getElementById("template-empty"),
    fieldsManage: document.getElementById("fields-manage"),
    fillProgress: document.getElementById("fill-progress"),
    fillProgressPhase: document.getElementById("fill-progress-phase"),
    fillProgressHint: document.getElementById("fill-progress-hint"),
    fillReason: document.getElementById("fill-reason"),
    aiConfigHint: document.getElementById("ai-config-hint"),
    aiConfigHintAction: document.getElementById("ai-config-hint-action"),
    targetState: document.getElementById("target-state"),
    desktopPill: document.getElementById("desktop-pill"),
    pageReady: document.getElementById("page-ready"),
    siteHint: document.getElementById("site-hint"),
    templateMeta: document.getElementById("template-meta"),
    pluginVersion: document.getElementById("plugin-version"),
    fieldsTemplate: document.getElementById("fields-template"),
    jobSummary: document.getElementById("job-summary"),
    jobSummaryTitle: document.getElementById("job-summary-title"),
    jobSummaryMeta: document.getElementById("job-summary-meta"),
    jobSummaryBadge: document.getElementById("job-summary-badge"),
    queueState: document.getElementById("queue-state"),
    fillHome: document.getElementById("fill-home"),
    taskPanel: document.getElementById("task-panel"),
    taskIcon: document.getElementById("task-icon"),
    taskTitle: document.getElementById("task-title"),
    taskDesc: document.getElementById("task-desc"),
    taskExit: document.getElementById("task-exit"),
    taskNotice: document.getElementById("task-notice"),
    taskSteps: document.getElementById("task-steps"),
    taskBody: document.getElementById("task-body"),
    taskFlows: {
      repeat: document.getElementById("task-flow-repeat"),
      deep: document.getElementById("task-flow-deep"),
      upload: document.getElementById("task-flow-upload"),
      job: document.getElementById("task-flow-job"),
      submit: document.getElementById("task-flow-submit"),
      archive: document.getElementById("task-flow-archive")
    }
  };
  const templatePicker = installTemplatePicker();
  let currentTabId = null;
  let currentStore = null;
  let desktopMode = "unavailable";
  // 更新提醒用的三样：这次连上时桌面报的版本、插件怎么装的、商店已经下载好的新版本（后台记在 storage.session）。
  let desktopVersion = "";
  let installType = "";
  let readyVersion = "";
  // 启动时那次读取比变化通知晚回来时，不能拿旧值盖掉通知里的新值。
  let readyVersionChanged = false;
  const UPDATE_READY_KEY = "extensionUpdateReady";
  const STORE_REMINDER_DISMISSED_KEY = "unpackedExtensionReminderDismissed";
  let storeReminderDismissed = false;
  let storeReminderStateLoaded = false;
  let aiUnconfigured = false;
  let aiUnconfiguredChanged = false;
  let aiHintDismissed = false;
  const AI_UNCONFIGURED_KEY = "desktopAiUnconfigured";
  const DEEP_HINT_DISMISSED_KEY = "resume_pro_sidepanel_deep_hint_dismissed";
  function readDeepGuideDismissed() {
    try {
      return typeof localStorage !== "undefined" && localStorage.getItem(DEEP_HINT_DISMISSED_KEY) === "1";
    } catch {
      return false;
    }
  }
  let deepGuideDismissed = readDeepGuideDismissed();
  let deepOfferProminent = false;
  let selectedView = "fill";
  let reviewDecided = false;
  let storeSnapshot = "";
  let storeLoaded = false;
  let storeReadSequence = 0;
  let lastPageStatus = null;
  // Set once the first page status has come back, so "no page" is not claimed before it is known.
  let pageChecked = false;
  let pageConnected = false;
  // The job the page actually read for this tab and address (#261): shown only once the page
  // reported it in a save or submission draft, never guessed from the page itself.
  let jobSeen = null;
  let toastTimer = null;
  let statusPolling = false;
  // The page's save-job draft as last rendered. The page owns it; the panel only shows it
  // and never stores it. `filled` remembers which draft revision is in the inputs, so a poll
  // never overwrites what the user is typing.
  let jobSave = null;
  let jobFilled = "";
  let jobLocalError = "";
  let jobPending = false;
  let statusRepoll = false;
  // "确认已投递" (#172): the page's confirm-submission state as last rendered. Like the save
  // draft it is the page's; the panel shows it and picks from the candidates it offered.
  // `submitSeen` remembers the newest snapshot of the current tab and page load, so an older
  // poll that left before a click can neither clear nor reopen what the user just did.
  let submitConfirm = null;
  let submitSeen = { tabId: null, epoch: "", version: 0 };
  // Like `jobFilled`/`jobLocalError` for the save-job form: which review revision is in the
  // inputs (so a poll never overwrites what the user is typing), and a required-field prompt
  // that lives in the panel so editing can clear it without a round trip to the page.
  let submitFilled = "";
  let submitLocalError = "";
  // Which request currently owns `jobPending`; a request that was overtaken must not clear it.
  let jobOwner = 0;
  // Booleans and chip ids from the page controller, never the page's own text (#174).
  let targetState = self.ResumeProCompose.emptyTargetState();
  let targetRequest = 0;
  // #188 辅助新增：只保存当前标签页上报、经过 normalizeRepeat 的状态。换标签页就清掉。
  let repeatView = null;
  let repeatPending = false;
  let repeatPollTimer = null;
  let tabEpoch = 0;
  const REPEAT_PHASES = ["idle", "scanning", "planning", "preview", "executing", "filling", "completed", "stopped", "failed"];
  const REPEAT_ACTIVE = ["scanning", "planning", "preview", "executing", "filling"];
  const REPEAT_STOPPABLE = ["scanning", "planning", "executing", "filling"];
  const REPEAT_LABELS = { papers: "论文", education: "教育经历", work: "工作经历", internship: "实习经历", projects: "项目经历" };
  // #224 深度分析：页面上报、经过 normalizeDeep 的状态。#674 起没有单独的入口：一键填写没填全时页面自动接着做，
  // 没选过同意时页面上报 deepAsk，侧栏显示说明卡片；配方过期时的「重新识别」、结束后的「重新分析」由侧栏自己打开同一张卡片。
  let deepView = null;
  // 说明卡片是哪个入口打开的，确认、取消、卡片文字都只看它：null 没打开；"ask" 一键填写没填全时页面问的；
  // "page" 配方过期时的「重新识别」；"retry" 结束后的「重新分析」（照上一次重做）。
  let deepCardFrom = null;
  // 页面现在挂着的那次询问的编号；答询问时带上，页面对得上才接着做。
  let deepAskId = "";
  // 打开「重新识别 / 重新分析」卡片时挂着的那次询问；用户关掉卡片后同一次不再弹出来（卡片开着时新来的照样弹）。
  let deepAskAtOpen = "";
  let deepAskSkipped = "";
  let deepPending = false;
  const DEEP_PHASES = ["idle", "outlining", "analyzing", "preview", "acting", "filling", "completed", "needs_action", "failed", "stopped"];
  const DEEP_ACTIVE = ["outlining", "analyzing", "preview", "acting", "filling"];
  // #225：预览最多 5 个「编辑 / 展开」加 4 类经历的「添加」。
  const DEEP_PLAN_MAX = 9;
  // #226 本站填法（配方）：页面只报「有没有、上次是否过期」，侧栏看不到网址和配方内容。
  let recipeView = null;
  let recipePending = false;
  // #429 第 4 项：上传前的确认卡片和上传结果。页面报上传框（题目、认成什么、收什么、建议的文件），文件名、大小侧栏自己向后台读，
  // 确认时侧栏先告诉后台「这个标签页、这个网站、这几个文件」，页面才拿得到文件。卡片按页面给的版本认，换一份就重选。
  let uploadView = null;
  let uploadFiles = null;
  let uploadFilesKey = "";
  // 桌面里的文件列表最多等这么久：桌面卡住时卡片不能一直停在「正在读取」。
  // 没读到时 uploadFilesDown 是原因：desktop_old（桌面太旧）或 desktop_unavailable（连不上、超时）。
  const UPLOAD_LIST_MS = 5000;
  let uploadFilesDown = "";
  // 框自己带着不能传的原因（已经有文件、桌面旧、连不上、插件没能处理）：不给它选文件。
  const UPLOAD_BLOCKED = ["has_file", "file_unsure", "desktop_old", "desktop_unavailable", "plan_invalid", "plan_forbidden", "plan_stopped"];
  let uploadChoices = new Map();
  let uploadPending = false;
  let pageHostWithPort = "";
  const UPLOAD_KINDS = ["resume", "photo", "transcript", "other", "unknown"];
  // Archiving the fill that just ended (#178). The page owns the question and its answer;
  // the panel draws the page's snapshot, bound to the tab it came from. `archiveSeen` is the
  // newest snapshot of this tab and page load, so an older poll that left before a click can
  // neither clear nor reopen what the user just did. `archivePending` names the one request
  // the panel is waiting on: no second one starts until it returns.
  let fillArchive = null;
  let archiveSeen = { tabId: null, epoch: "", version: 0 };
  let archivePending = "";
  let archiveOwner = 0;
  let offerShown = "";
  // The pending list (DESKTOP_LIST_QUEUE) as last read, and each row's open question.
  let queueReply = null;
  let queueRows = [];
  const queueUi = new Map();
  let queueFocus = "";
  let queueRequest = 0;
  let queueReadCompleted = 0;
  // A saved card can arrive after an older queue read. Require one fresh read for its
  // snapshot before deciding that an absent upload needs desktop verification.
  let snapshotQueryNeeded = { id: "", request: Infinity };
  // Snapshot uploads seen waiting at least once: if one vanishes without a complete ACK,
  // its state is unknown rather than uploaded.
  const snapshotsSeen = new Set();
  // What else can take a snapshot off the list, when the panel itself did it: the user gave
  // it up (never "uploaded"), or saved it again under a new id (follow the new one).
  const snapshotsDropped = new Set();
  const snapshotsReplaced = new Map();
  // Snapshots the desktop confirmed complete (worker memory, DESKTOP_LIST_QUEUE). Only these
  // are ever called uploaded.
  const snapshotsConfirmed = new Set();
  // The fill on the card, once the pending list has listed it: only then may its leaving the
  // list (or its waiting row turning into a bound one) close the card.
  const archivesListed = new Set();
  // Fills the user acted on in this panel's pending list: that action already said what happened.
  const archivesTouched = new Set();
  let linkCopyModule = self.ResumeProLinkCopy || null;

  const escapeHtml = (value) => String(value ?? "")
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");

  async function activeTab() {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    return tabs[0] || null;
  }

  async function sendToPage(message, tabId = null) {
    const tab = tabId ? null : await activeTab();
    const id = tabId || tab?.id;
    if (!id) return { ok: false, error: "请先打开网申网页。" };
    if (message.type !== "RESUME_PANEL_STATUS" && tab?.id !== currentTabId) {
      return { ok: false, error: "网页已切换，请等侧栏更新后重试。" };
    }
    try {
      return await chrome.tabs.sendMessage(id, message);
    } catch {
      return { ok: false, error: "此页面无法使用助手，请在普通招聘网页中打开。" };
    }
  }

  function toast(message) {
    elements.toast.textContent = message;
    elements.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { elements.toast.hidden = true; }, 3000);
  }

  async function copyFieldValue(value) {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch {
      const helper = document.createElement("textarea");
      helper.value = value;
      helper.style.position = "fixed";
      helper.style.opacity = "0";
      document.body.appendChild(helper);
      helper.select();
      try {
        return document.execCommand("copy");
      } catch {
        return false;
      } finally {
        helper.remove();
      }
    }
  }

  function selectedTemplate() {
    return currentStore?.activeTemplate || null;
  }

  function groupedFields() {
    const template = selectedTemplate();
    const groups = (template?.groups || []).map((group, groupIndex) => ({
      name: group.name || "未分类",
      fields: (group.fields || []).map((field, fieldIndex) => ({
        key: String(field.key || ""), value: String(field.value || ""),
        chipId: `${template.id}:${groupIndex}:${fieldIndex}`
      }))
    }));
    const profile = self.ResumeProProfile?.profileToResumeFields(currentStore?.profile) || [];
    for (const field of profile) {
      let group = groups.find((item) => item.name === `我的信息 · ${field.group}`);
      if (!group) {
        group = { name: `我的信息 · ${field.group}`, fields: [] };
        groups.push(group);
      }
      group.fields.push({ key: field.key, value: field.value, chipId: `profile:${field.group}:${field.key}` });
    }
    return groups;
  }

  function visibleFields(groups) {
    return groups.flatMap((group) => group.fields)
      .filter((field) => field.key && field.value
        && !self.ResumeProProfile.SECRET_LABEL.test(field.key)
        && !self.ResumeProProfile.SECRET_VALUE.test(field.value));
  }

  function renderDesktopMode() {
    const mode = desktopMode === "ready" && !selectedTemplate() && !self.ResumeProProfile?.hasProfileContent(currentStore?.profile)
      ? "empty" : desktopMode;
    const copy = mode === "ready" ? null : self.ResumeProResumeData.modeCopy(mode);
    // Saving mail requires a desktop connection, but never a resume template or AI setup.
    const connectionCopy = selectedView === "mail"
      ? desktopMode === "ready" ? null : {
        ...self.ResumeProResumeData.modeCopy(desktopMode),
        message: ({
          not_installed: "请先安装并连接桌面程序，再保存邮件。",
          not_paired: "请先在桌面设置中配对这个插件，再保存邮件。",
          never_paired: "请先在桌面设置中配对这个插件，再保存邮件。",
          incompatible: "请更新桌面程序后再保存邮件。",
        })[desktopMode] || "桌面程序暂时没有响应，请打开桌面后重试。",
      }
      : copy;
    elements.desktopConnection.hidden = !connectionCopy;
    if (connectionCopy) {
      elements.desktopConnectionText.textContent = connectionCopy.message;
      elements.desktopConnectionAction.textContent = connectionCopy.action;
    }
    elements.configState.textContent = copy ? "桌面简历当前不可用" : "简历数据来自桌面程序";
    const pill = { ready: ["已连接", "ok"], empty: ["已连接", "ok"], not_installed: ["未安装桌面", "error"], incompatible: ["桌面需更新", "error"],
      not_paired: ["未配对", "warn"], never_paired: ["未配对", "warn"] }[mode] || ["桌面未响应", "warn"];
    elements.desktopPill.textContent = storeLoaded ? pill[0] : "正在连接";
    elements.desktopPill.title = elements.desktopPill.textContent;
    elements.desktopPill.dataset.tone = storeLoaded ? pill[1] : "idle";
    renderPageCard();
    elements.templateSelect.disabled = Boolean(copy) || !(currentStore?.templates?.length);
    templatePicker?.sync();
    // No template is not an error: the profile alone can still fill. Say where templates come from.
    elements.templateEmpty.hidden = desktopMode !== "ready" || Boolean(currentStore?.templates?.length);
    // 字段编辑（#273）只对桌面里的当前模板开放；没有模板、没连上桌面时不给入口。
    const editable = Boolean(templateEditor) && !copy && Boolean(selectedTemplate());
    elements.fieldsManage.hidden = !editable;
    elements.fieldSearch.disabled = Boolean(copy);
    elements.desktopConnectionAction.dataset.kind = connectionCopy?.kind || "";
    document.getElementById("open-manager").textContent = connectionCopy?.action || "打开桌面";
    renderAiConfigHint();
  }

  function renderAiConfigHint() {
    if (!elements.aiConfigHint) return;
    elements.aiConfigHint.hidden = desktopMode !== "ready" || !aiUnconfigured;
  }

  function renderDeepGuideHint() {
    if (!elements.deepGuideHint) return;
    elements.deepGuideHint.hidden = !(!deepGuideDismissed && deepOfferProminent);
  }

  // A line icon by what the group is about; decoration only.
  const GROUP_ICONS = [
    [/我的信息/, '<circle cx="12" cy="8" r="3.5"/><path d="M5 20c1.2-3.4 3.8-5 7-5s5.8 1.6 7 5"/>'],
    [/教育|学历|学校/, '<path d="m3 9 9-4 9 4-9 4z"/><path d="M7 11v4c1.5 1.4 3.2 2 5 2s3.5-.6 5-2v-4M21 9v5"/>'],
    [/论文|专利|出版|发表/, '<path d="M6 3h9l3 3v15H6z"/><path d="M9 10h6M9 14h6M9 18h4"/>'],
    [/科研|项目|研究/, '<path d="M9 3h6M10 3v6l-5 9a2 2 0 0 0 1.8 3h10.4a2 2 0 0 0 1.8-3l-5-9V3"/><path d="M7.5 15h9"/>'],
    [/工作|实习|经历|任职/, '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5.5A1.5 1.5 0 0 1 10.5 4h3A1.5 1.5 0 0 1 15 5.5V7"/>'],
    [/技能|证书|语言|荣誉|奖/, '<path d="M12 3 5 6v5c0 4.5 3 8 7 10 4-2 7-5.5 7-10V6z"/><path d="m9 12 2 2 4-4"/>'],
    [/会议|报告|讲座/, '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M12 16v4M8 20h8M7 12l3-3 2 2 4-4"/>'],
    [/评价|自我|简介|介绍/, '<path d="M4 5h16v11H9l-5 4z"/><path d="M8 9h8M8 12h5"/>'],
    [/基本|个人|联系/, '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="11" r="2.2"/><path d="M5.8 16c.6-1.6 1.7-2.4 3.2-2.4s2.6.8 3.2 2.4M14.5 10h4M14.5 13.5h4"/>']
  ];
  function groupIcon(name) {
    const path = GROUP_ICONS.find(([pattern]) => pattern.test(name))?.[1] || '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>';
    return `<svg class="icon" viewBox="0 0 24 24">${path}</svg>`;
  }

  // The 当前网页 card: whether this tab has the page controller, its host name (http/https
  // only, nothing else of the address), and in one line whether filling can start.
  let pageHost = "";
  // The page the job was read from: address without its #fragment, kept in panel memory only
  // and used for nothing but noticing that the tab has moved to another page.
  let pageAddress = "";
  function renderPageCard() {
    elements.pageState.textContent = pageConnected ? "当前网页已连接填表助手" : pageChecked ? "当前页面无法使用填表助手" : "正在连接当前网页…";
    elements.pageState.classList.toggle("is-unavailable", !pageConnected);
    const hasData = Boolean(selectedTemplate() || self.ResumeProProfile?.hasProfileContent(currentStore?.profile));
    const [tone, text] = !pageChecked ? ["idle", "正在读取当前网页…"]
      : !pageConnected ? ["idle", "请切换到招聘网页，或刷新网页后再使用侧栏。浏览器自带页面不能填写。"]
        : desktopMode === "ready" && hasData ? ["ok", "可一键填写，或到「简历字段」手动补填"]
          : ["warn", "网页已连接；桌面简历可用后即可填写。"];
    elements.pageReady.dataset.tone = tone;
    elements.pageReady.textContent = text;
  }
  function addressOf(url) {
    try {
      const parsed = new URL(String(url || ""));
      return parsed.protocol === "http:" || parsed.protocol === "https:" ? `${parsed.origin}${parsed.pathname}${parsed.search}` : "";
    } catch {
      return "";
    }
  }
  function hostOf(url) {
    try {
      const parsed = new URL(String(url || ""));
      return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.hostname : "";
    } catch {
      return "";
    }
  }

  function noteJob(fields, tabId) {
    if (!fields || !(fields.company || fields.title) || tabId === null) return;
    jobSeen = { tabId, address: pageAddress, company: String(fields.company || ""), title: String(fields.title || ""), location: String(fields.location || "") };
    renderJobSummary();
  }
  function renderJobSummary() {
    const job = jobSeen && jobSeen.tabId === currentTabId ? jobSeen : null;
    elements.jobSummary.hidden = !job;
    elements.jobSummaryBadge.hidden = !job;
    elements.jobSummaryTitle.textContent = job ? job.title || "岗位名称未识别" : "";
    elements.jobSummaryMeta.textContent = job ? [job.company || "公司未识别", job.location].filter(Boolean).join(" · ") : "";
  }

  function installTemplatePicker() {
    const select = elements.templateSelect;
    const trigger = document.getElementById("template-picker-trigger");
    const value = document.getElementById("template-picker-value");
    const list = document.getElementById("template-picker-list");
    if (typeof list?.showPopover !== "function") return null;
    const isOpen = () => list.matches(":popover-open");
    const close = () => { if (isOpen()) list.hidePopover(); };
    let active = 0;
    let typed = "";
    let typedAt = 0;

    function sync() {
      value.textContent = select.selectedOptions[0]?.label || "";
      trigger.disabled = select.disabled;
      if (trigger.disabled) close();
    }
    function place() {
      const { left, width, bottom } = trigger.getBoundingClientRect();
      const room = window.innerHeight - bottom - 6;
      if (!width || room < 20) return false;
      list.style.left = `${left}px`;
      list.style.top = `${bottom + 3}px`;
      list.style.width = `${width}px`;
      list.style.maxHeight = `${Math.min(room, 206)}px`;
      return true;
    }
    function highlight(index) {
      list.children[active]?.classList.remove("is-active");
      active = index;
      const item = list.children[index];
      if (!item) return;
      item.classList.add("is-active");
      trigger.setAttribute("aria-activedescendant", item.id);
      item.scrollIntoView({ block: "nearest" });
    }
    function prepareOptions() {
      if (trigger.disabled) return false;
      if (window.innerHeight - trigger.getBoundingClientRect().bottom < 110) {
        trigger.scrollIntoView({ block: "start", inline: "nearest", behavior: "instant" });
      }
      if (!place()) return false;
      const options = Array.from(select.options, (option, index) => {
        const item = document.createElement("li");
        item.id = `template-picker-option-${index}`;
        item.dataset.index = String(index);
        item.setAttribute("role", "option");
        item.setAttribute("aria-selected", String(option.selected));
        item.textContent = option.label;
        return item;
      });
      list.replaceChildren(...options);
      return true;
    }
    function choose(index) {
      close();
      if (!select.options[index] || select.selectedIndex === index) return;
      select.selectedIndex = index;
      sync();
      select.dispatchEvent(new Event("input", { bubbles: true }));
      select.dispatchEvent(new Event("change", { bubbles: true }));
    }
    function follow() {
      if (isOpen() && !place()) close();
    }

    trigger.addEventListener("keydown", (event) => {
      const { key } = event;
      if (key === "Tab") { close(); return; }
      if (key === "Escape" && isOpen()) {
        event.preventDefault();
        event.stopPropagation();
        close();
      } else if (key === "ArrowDown" || key === "ArrowUp") {
        event.preventDefault();
        if (isOpen()) highlight(Math.min(list.children.length - 1, Math.max(0, active + (key === "ArrowDown" ? 1 : -1))));
        else trigger.click();
      } else if (isOpen() && (key === "Home" || key === "End")) {
        event.preventDefault();
        highlight(key === "Home" ? 0 : list.children.length - 1);
      } else if (isOpen() && (key === "Enter" || key === " ")) {
        event.preventDefault();
        choose(active);
      } else if (key.length === 1 && key !== " " && !event.metaKey && !event.ctrlKey && !event.altKey && !event.isComposing) {
        const now = Date.now();
        typed = now - typedAt > 700 ? key : typed + key;
        typedAt = now;
        const index = Array.from(select.options).findIndex((option) => option.label.toLowerCase().startsWith(typed.toLowerCase()));
        if (index >= 0) {
          event.preventDefault();
          if (isOpen()) highlight(index);
          else choose(index);
        }
      }
    });
    list.addEventListener("mousedown", (event) => { if (event.target.closest("li")) event.preventDefault(); });
    list.addEventListener("click", (event) => {
      const item = event.target.closest("li");
      if (item) choose(Number(item.dataset.index));
    });
    list.addEventListener("beforetoggle", (event) => {
      if (event.newState === "open") {
        if (!prepareOptions()) { event.preventDefault(); return; }
        active = Math.max(0, select.selectedIndex);
        trigger.setAttribute("aria-expanded", "true");
      } else {
        trigger.setAttribute("aria-expanded", "false");
        trigger.removeAttribute("aria-activedescendant");
      }
    });
    list.addEventListener("toggle", () => { if (isOpen()) highlight(active); });
    window.addEventListener("resize", follow);
    document.addEventListener("scroll", follow, true);
    document.getElementById("template-picker-label").htmlFor = trigger.id;
    select.hidden = true;
    list.hidden = false;
    trigger.hidden = false;
    sync();
    return { close, sync, trigger };
  }

  function renderFromStore() {
    const oldGroups = Array.from(elements.fieldGroups.querySelectorAll(".field-group"));
    const openGroupKeys = new Set(oldGroups.filter((group) => group.open).map((group) => group.dataset.groupKey));
    const templates = currentStore?.templates || [];
    const selected = selectedTemplate();
    templatePicker?.close();
    elements.templateSelect.innerHTML = templates.length
      ? templates.map((template) => `<option value="${escapeHtml(template.id)}"${template.id === selected?.id ? " selected" : ""}>${escapeHtml(template.name)}</option>`).join("")
      : '<option value="">暂无模板</option>';
    renderDesktopMode();

    const groups = groupedFields();
    const fields = visibleFields(groups);
    elements.fieldMeta.textContent = `${groups.length} 个分组 · ${fields.length} 项`;
    elements.fieldsTemplate.textContent = selected?.name || "我的信息";
    const selectedInfo = templates.find((template) => template.id === selected?.id);
    elements.templateMeta.textContent = selectedInfo ? `${selectedInfo.fieldCount} 个字段 · 共 ${templates.length} 份模板` : templates.length ? "" : "暂无模板";
    const groupOccurrences = new Map();
    elements.fieldGroups.innerHTML = groups.map((group, index) => {
      const rows = group.fields.filter((field) => fields.includes(field));
      if (!rows.length) return "";
      const occurrence = groupOccurrences.get(group.name) || 0;
      groupOccurrences.set(group.name, occurrence + 1);
      const groupKey = JSON.stringify([group.name, occurrence]);
      // Every group starts folded; the user opens the one they need (#261).
      const open = oldGroups.length > 0 && openGroupKeys.has(groupKey);
      return `<details class="field-group" data-group-key="${escapeHtml(groupKey)}"${open ? " open" : ""}>
        <summary><span class="group-icon" aria-hidden="true">${groupIcon(group.name)}</span><span class="group-name">${escapeHtml(group.name)}</span><small>${rows.length} 项</small><span class="field-group__chevron" aria-hidden="true">›</span></summary>
        <div class="field-group__body">${rows.map((field) => self.ResumeProCompose.renderRow(field, "group")).join("")}</div>
      </details>`;
    }).join("");
    filterFields(oldGroups.length > 0);
    updateFillAvailability(lastPageStatus);
    renderTargetState();
    refreshTarget().catch(() => {});
  }

  function panelChips() {
    return visibleFields(groupedFields()).map((field) => ({ chipId: field.chipId, value: field.value }));
  }

  // What the page controller last said about its text box, in words. Only its booleans are
  // used; nothing is claimed about a box the page did not report.
  function describeTarget() {
    if (!selectedTemplate() && !self.ResumeProProfile?.hasProfileContent(currentStore?.profile)) return "";
    if (currentTabId === null) return pageChecked ? "当前网页没有连接填表助手，打开招聘网页后才能填入字段。" : "";
    if (!targetState.targetAvailable) return "还没有选中网页输入框：先点一下网页上的输入框，再回来点字段。";
    if (!targetState.composable) return "已选中网页上的控件：点字段可直接填入；这类控件不能用「添加」「替换」「删除」。";
    return targetState.empty
      ? "已选中网页输入框，目前是空的：点字段或「添加」即可填入。"
      : "已选中网页输入框，里面已有内容：可用「添加」「替换」「删除」调整。";
  }

  function renderTargetState() {
    self.ResumeProCompose.applyTargetState([elements.fieldGroups], targetState);
    // A short badge in the guide card; the full sentence stays available as its title.
    const long = describeTarget();
    const short = !long ? "" : currentTabId === null ? "网页未连接" : !targetState.targetAvailable ? "未选中输入框"
      : !targetState.composable ? "已选中特殊控件" : targetState.empty ? "已选中空输入框" : "已选中输入框";
    elements.targetState.hidden = !short;
    elements.targetState.textContent = short;
    elements.targetState.title = long;
    elements.targetState.setAttribute?.("aria-label", long);
    elements.targetState.classList?.toggle("chip--ok", Boolean(short) && targetState.targetAvailable);
  }

  function clearTargetState() {
    targetRequest += 1;
    targetState = self.ResumeProCompose.emptyTargetState();
    renderTargetState();
  }

  // Asks the page which chips its current text box already holds, and which of the three
  // actions would change it. A stale answer (the tab or target moved on) is dropped.
  async function refreshTarget() {
    const request = ++targetRequest;
    let next = self.ResumeProCompose.emptyTargetState();
    if (currentTabId !== null && (selectedTemplate() || self.ResumeProProfile?.hasProfileContent(currentStore?.profile))) {
      const response = await sendToPage({ type: "RESUME_PANEL_TARGET", chips: panelChips() });
      next = self.ResumeProCompose.normalizeTargetState(response);
    }
    if (request !== targetRequest) return;
    targetState = next;
    renderTargetState();
  }

  function filterFields(preserveOpen = false) {
    const query = elements.fieldSearch.value.trim().toLocaleLowerCase();
    let visible = 0;
    const groups = Array.from(elements.fieldGroups.querySelectorAll(".field-group"));
    groups.forEach((group) => {
      const groupMatches = group.querySelector("summary").textContent.toLocaleLowerCase().includes(query);
      let rowCount = 0;
      group.querySelectorAll(".field-row").forEach((row) => {
        const match = !query || groupMatches || row.dataset.search.includes(query);
        row.hidden = !match;
        if (match) rowCount += 1;
      });
      group.hidden = Boolean(query) && rowCount === 0;
      if (!group.hidden) visible += 1;
      if (query && rowCount) group.open = true;
      if (!query && !preserveOpen) group.open = false;
    });
    elements.fieldEmpty.hidden = visible !== 0;
  }

  function updateFillAvailability(status = null) {
    const hasData = Boolean(selectedTemplate() || self.ResumeProProfile?.hasProfileContent(currentStore?.profile));
    const repeating = Boolean(repeatView && REPEAT_ACTIVE.includes(repeatView.phase));
    const deepRunning = Boolean(deepView && DEEP_ACTIVE.includes(deepView.phase));
    const filling = Boolean(status?.busy) && !repeating && !deepRunning;
    elements.fillButton.disabled = desktopMode !== "ready" || !hasData || currentTabId === null || Boolean(status?.busy) || repeating || deepRunning;
    elements.fillButton.textContent = filling ? (status.phase || "正在填写…") : "一键 AI 填写";
    elements.cancelButton.hidden = !status?.canCancel || repeating || deepRunning;
    // #429 上传、等网站解析时停的是上传。
    elements.cancelButton.textContent = typeof status?.cancelLabel === "string" && status.cancelLabel ? status.cancelLabel : "取消 AI 等待（保留本地匹配）";
    elements.repeatButton.disabled = desktopMode !== "ready" || !selectedTemplate() || currentTabId === null
      || Boolean(status?.busy) || repeating || repeatPending || deepRunning;
    const deepBlocked = desktopMode !== "ready" || !hasData || currentTabId === null
      || Boolean(status?.busy) || repeating || deepRunning || deepPending;
    // 已记住本站填法：保存过才显示。重新识别是整页的深度分析（同一份同意、同样的取消和调用上限）。
    elements.recipeLine.hidden = !recipeView?.saved || filling || repeating || deepRunning;
    // 没过期时整行只说「已记住本站填法」；过期了再补一个提示。
    elements.recipeState.hidden = !recipeView?.stale;
    elements.recipeState.textContent = recipeView?.stale ? "可能已过期" : "";
    elements.recipeReanalyze.disabled = deepBlocked;
    elements.recipeDelete.disabled = recipePending || currentTabId === null || Boolean(status?.busy) || deepRunning;
    // While the page fills, the card says so with the page's own phase text; no made-up percentage.
    elements.fillProgress.hidden = !filling;
    elements.fillProgressPhase.textContent = filling ? (status.phase || "正在填写…") : "";
    // #429 上传简历后会覆盖已填内容的平台：网页给的一句提示，放在「当前网页」下面。
    const siteHint = typeof status?.siteHint === "string" ? status.siteHint : "";
    elements.siteHint.hidden = !siteHint;
    elements.siteHint.textContent = siteHint;
    // 等 AI 久了，网页给的提示（#402）：已经先填了几项、可以取消。
    const waitHint = filling && typeof status.waitHint === "string" ? status.waitHint : "";
    if (elements.fillProgressHint) {
      elements.fillProgressHint.hidden = !waitHint;
      elements.fillProgressHint.textContent = waitHint;
    }
    elements.fillButton.hidden = filling;
    elements.repeatButton.hidden = filling;
    // A disabled button says why, in the card, not only in a tooltip.
    let reason = "";
    if (!filling && !repeating) {
      if (currentTabId === null) reason = "";
      else if (desktopMode !== "ready") reason = "桌面简历当前不可用，处理上方提示后即可填写。";
      else if (!hasData) reason = "桌面里还没有可用的简历数据，请先到桌面创建模板或填写「我的信息」。";
      else if (!selectedTemplate()) reason = "「辅助新增经历」需要先在桌面选一份简历模板。";
    }
    elements.fillReason.hidden = !reason;
    elements.fillReason.textContent = reason;
  }

  // The page's repeat state, cut down to what the card shows. Anything unexpected is dropped
  // rather than displayed; group names come from the table above, never from the page.
  function normalizeRepeat(raw) {
    if (!raw || typeof raw !== "object" || !REPEAT_PHASES.includes(raw.phase)) return null;
    let plan = raw.phase === "preview" && Array.isArray(raw.plan) && raw.plan.length <= 5
      ? raw.plan.filter((item) => Object.prototype.hasOwnProperty.call(REPEAT_LABELS, item?.domain)
        && Number.isInteger(item.count) && item.count >= 1 && item.count <= 5)
        .map((item) => ({ domain: item.domain, count: item.count }))
      : [];
    if (plan.reduce((total, item) => total + item.count, 0) > 5) plan = [];
    const requestId = typeof raw.requestId === "string" && /^[\w-]{1,64}$/.test(raw.requestId) ? raw.requestId : "";
    return {
      phase: raw.phase,
      requestId,
      message: typeof raw.message === "string" ? raw.message.slice(0, 240) : "",
      plan,
      added: Number.isInteger(raw.added) && raw.added >= 0 && raw.added <= 5 ? raw.added : 0,
      canConfirm: raw.phase === "preview" && raw.canConfirm === true && Boolean(requestId) && plan.length > 0,
      canCancel: raw.phase === "preview" && raw.canCancel === true && Boolean(requestId),
      canStop: REPEAT_STOPPABLE.includes(raw.phase) && raw.canStop === true && Boolean(requestId)
    };
  }

  function renderRepeat() {
    const view = repeatView;
    const shown = Boolean(view && view.phase !== "idle");
    elements.repeatCard.hidden = !shown;
    if (shown) {
      elements.repeatCard.dataset.phase = view.phase;
      elements.repeatCard.classList.toggle("is-error", view.phase === "failed");
      elements.repeatMessage.textContent = view.message;
      elements.repeatPlan.hidden = !view.plan.length;
      elements.repeatPlan.replaceChildren(...view.plan.map((item) => {
        const row = document.createElement("li");
        row.textContent = `${REPEAT_LABELS[item.domain]}：${item.count} 条`;
        return row;
      }));
      elements.repeatConfirm.hidden = !view.canConfirm;
      elements.repeatCancel.hidden = !view.canCancel;
      elements.repeatStop.hidden = !view.canStop;
      elements.repeatDismiss.hidden = REPEAT_ACTIVE.includes(view.phase);
      for (const button of [elements.repeatConfirm, elements.repeatCancel, elements.repeatStop, elements.repeatDismiss]) {
        button.disabled = repeatPending;
      }
    }
    updateFillAvailability(lastPageStatus);
    renderTaskPanel();
  }

  function clearRepeat() {
    repeatView = null;
    renderRepeat();
  }

  // Every action names the plan it was shown for; the page refuses a requestId it no longer has.
  async function repeatAction(action) {
    if (repeatPending) return;
    const requestId = repeatView?.requestId || "";
    if (action !== "start" && !requestId) return;
    repeatPending = true;
    renderRepeat();
    try {
      const result = await sendToPage({ type: "RESUME_PANEL_REPEAT", action, ...(action === "start" ? {} : { requestId }) });
      if (!result?.ok) toast(result?.error || "操作未完成，请重试。");
    } finally {
      repeatPending = false;
      renderRepeat();
    }
    await pollStatus();
  }

  // The page's deep-analysis state, cut down to what the card shows. Texts are the page script's
  // own fixed copy and counts; anything unexpected is dropped rather than displayed.
  function normalizeDeep(raw) {
    if (!raw || typeof raw !== "object" || !DEEP_PHASES.includes(raw.phase)) return null;
    const requestId = typeof raw.requestId === "string" && /^[\w-]{1,64}$/.test(raw.requestId) ? raw.requestId : "";
    const count = (value, max = 999) => Number.isInteger(value) && value >= 0 && value <= max ? value : 0;
    const progress = raw.progress && typeof raw.progress === "object"
      ? { part: count(raw.progress.part, 3), parts: count(raw.progress.parts, 3), round: count(raw.progress.round, 2),
        step: count(raw.progress.step, DEEP_PLAN_MAX), steps: count(raw.progress.steps, DEEP_PLAN_MAX) } : null;
    const planId = raw.phase === "preview" && typeof raw.planId === "string" && /^[\w-]{1,64}$/.test(raw.planId) ? raw.planId : "";
    const plan = planId && Array.isArray(raw.plan) && raw.plan.length <= DEEP_PLAN_MAX
      ? raw.plan.filter(item => typeof item?.text === "string" && item.text.trim()).map(item => ({ text: item.text.slice(0, 48) })) : [];
    const result = raw.result && typeof raw.result === "object"
      ? { fields: count(raw.result.fields), filled: count(raw.result.filled), unfilled: count(raw.result.unfilled), unconfirmed: count(raw.result.unconfirmed) } : null;
    const budget = raw.budget && typeof raw.budget === "object" ? { used: count(raw.budget.used, 12), limit: count(raw.budget.limit, 12) } : null;
    return {
      phase: raw.phase,
      mode: raw.mode === "recipe" ? "recipe" : "analyze",
      // #674 一键填写没填全、接着做的一次，和常规填写填上的项数。
      auto: raw.mode !== "recipe" && raw.auto === true,
      before: raw.auto === true && raw.before && typeof raw.before === "object" ? { filled: count(raw.before.filled) } : null,
      requestId,
      message: typeof raw.message === "string" ? raw.message.slice(0, 300) : "",
      notes: Array.isArray(raw.notes) ? raw.notes.filter(note => typeof note === "string").slice(0, 3).map(note => note.slice(0, 200)) : [],
      progress,
      result,
      budget,
      plan: plan.length === (Array.isArray(raw.plan) ? raw.plan.length : 0) ? plan : [],
      planId,
      // 只有动作的计划，或只剩「继续填写现有字段」的确认（有不能自动新增的分组时）。
      canConfirm: raw.phase === "preview" && raw.canConfirm === true && Boolean(requestId && planId),
      canCancel: raw.phase === "preview" && raw.canCancel === true && Boolean(requestId),
      canStop: DEEP_ACTIVE.includes(raw.phase) && raw.phase !== "preview" && raw.canStop === true && Boolean(requestId)
    };
  }

  // 预览列表只在换了一份计划时重画：悬停中的那一项不会被轮询换掉，移开时一定能清掉网页上的高亮。
  let deepPlanShown = "";
  function renderDeepPlan(view) {
    const planId = view?.phase === "preview" ? view.planId : "";
    elements.deepPlan.hidden = !(planId && view.plan.length);
    if (planId === deepPlanShown) return;
    deepPlanShown = planId;
    elements.deepPlan.replaceChildren(...(planId ? view.plan : []).map((item, index) => {
      const row = document.createElement("li");
      row.textContent = item.text;
      row.tabIndex = 0;
      const on = () => deepHighlight(planId, index);
      const off = () => deepHighlight(planId, -1);
      row.addEventListener("mouseenter", on);
      row.addEventListener("focus", on);
      row.addEventListener("mouseleave", off);
      row.addEventListener("blur", off);
      return row;
    }));
  }

  // 悬停高亮不占用按钮、不刷新状态；页面只认当前这份计划。
  function deepHighlight(planId, index) {
    const requestId = deepView?.requestId || "";
    if (!requestId || !planId || deepView?.planId !== planId) return;
    sendToPage({ type: "RESUME_PANEL_DEEP", action: "highlight", requestId, planId, index }).catch(() => {});
  }

  // 说明卡片：页面问的（一键填写没填全，deepAsk），或「重新识别」「重新分析」时侧栏自己打开的。
  const consentShown = () => deepCardFrom !== null;

  // 卡片的说法：一键填写那次问的只填空题、「不用了」会记住；「重新识别」是整页分析，「不用了」只关卡片；
  // 自动接着的那次结束后点「重新分析」，仍只填空题，「不用了」只关卡片。
  const CONSENT_TEXT = {
    ask: ["常规填写没填全时，插件会接着做深度分析",
      "只填还空着的题，已经填上的不改。填写时和「一键 AI 填写」一样，会把相关的简历字段发给 AI。",
      "选择会记住，可以在插件弹窗里改。不同意就只做常规填写。"],
    page: ["重新识别会对本页做一次深度分析",
      "要改已经有内容的题时会先问你。填写时和「一键 AI 填写」一样，会把相关的简历字段发给 AI。",
      "同意会记住，以后一键填写没填全时也会接着分析，可以在插件弹窗里改。「不用了」只关掉这张卡片。"],
    retryPage: ["重新分析会对本页再做一次深度分析",
      "要改已经有内容的题时会先问你。填写时和「一键 AI 填写」一样，会把相关的简历字段发给 AI。",
      "同意会记住，以后一键填写没填全时也会接着分析，可以在插件弹窗里改。「不用了」只关掉这张卡片。"],
    retry: ["重新分析会接着常规填写再做一次深度分析",
      "只填还空着的题，已经填上的不改。填写时和「一键 AI 填写」一样，会把相关的简历字段发给 AI。",
      "同意会记住，以后一键填写没填全时也会接着分析，可以在插件弹窗里改。「不用了」只关掉这张卡片。"]
  };
  const consentKind = () => (deepCardFrom === "retry" && !deepView?.auto ? "retryPage" : deepCardFrom || "page");

  function renderDeep() {
    const view = deepView;
    elements.deepConsent.hidden = !consentShown();
    if (consentShown()) {
      const [lead, fill, choice] = CONSENT_TEXT[consentKind()];
      elements.deepConsentLead.textContent = lead;
      elements.deepConsentFill.textContent = fill;
      elements.deepConsentChoice.textContent = choice;
    }
    const shown = !consentShown() && Boolean(view && view.phase !== "idle");
    elements.deepCard.hidden = !shown;
    if (shown) {
      elements.deepCard.dataset.phase = view.phase;
      elements.deepCard.classList.toggle("is-error", view.phase === "failed");
      elements.deepMessage.textContent = view.message;
      renderDeepPlan(view);
      elements.deepConfirm.hidden = !view.canConfirm;
      elements.deepConfirm.textContent = view.plan.length ? "确认执行" : "继续填写";
      elements.deepCancel.hidden = !view.canCancel;
      elements.deepNotes.hidden = !view.notes.length;
      elements.deepNotes.replaceChildren(...view.notes.map(note => {
        const item = document.createElement("li");
        item.textContent = note;
        return item;
      }));
      const finished = !DEEP_ACTIVE.includes(view.phase);
      // 按本站填法填写没有页面分析：如实说明模型只用在匹配简历上（没调用也说）。
      const recipeMode = view.mode === "recipe";
      elements.deepMeta.hidden = !(finished && (view.budget?.used || (recipeMode && view.result)));
      elements.deepMeta.textContent = !finished ? ""
        : recipeMode ? `按本站填法填写，没有做页面分析；匹配简历调用模型 ${view.budget?.used || 0} 次。`
          : view.budget?.used ? (view.auto ? `深度分析调用模型 ${view.budget.used} 次。` : `本次共调用模型 ${view.budget.used} 次。`) : "";
      elements.deepStop.hidden = !view.canStop;
      // #674 没有单独的深度分析按钮：做完了也可以重新分析（这次没自动新增的条目靠它补）。
      elements.deepRetry.hidden = !["completed", "needs_action", "failed", "stopped"].includes(view.phase);
      elements.deepDismiss.hidden = !finished;
    }
    if (!shown) renderDeepPlan(null);
    for (const button of [elements.deepStop, elements.deepRetry, elements.deepDismiss, elements.deepConsentConfirm, elements.deepConsentCancel,
      elements.deepConfirm, elements.deepCancel]) {
      button.disabled = deepPending;
    }
    updateFillAvailability(lastPageStatus);
    renderTaskPanel();
  }

  function clearDeep() {
    deepView = null;
    deepCardFrom = null;
    deepAskId = "";
    recipeView = null;
    renderDeep();
  }

  function normalizeRecipe(raw) {
    return raw && typeof raw === "object" && raw.saved === true ? { saved: true, stale: raw.stale === true } : null;
  }

  // 忘掉只影响当前网页这一条填法；页面按自己的网址归类后交给后台删除，侧栏不经手网址。
  async function deleteRecipe() {
    if (recipePending || !recipeView?.saved) return;
    recipePending = true;
    updateFillAvailability(lastPageStatus);
    try {
      const result = await sendToPage({ type: "RESUME_PANEL_RECIPE", action: "delete" });
      if (result?.ok) {
        recipeView = normalizeRecipe(result.recipe);
        toast("已忘掉本站填法。下次一键填写会重新识别网页。");
      } else {
        toast(result?.error || "没能忘掉本站填法，请稍后再试。");
      }
    } finally {
      recipePending = false;
      updateFillAvailability(lastPageStatus);
    }
    await pollStatus();
  }

  // 重新识别：没同意过（#674 版本 2）先说明要发什么，等用户同意；同意记在页面那边。
  async function startDeep() {
    if (deepPending) return;
    // The page reports whether the user has already agreed; the panel itself reads no storage.
    if (lastPageStatus?.deepConsent !== true) {
      deepCardFrom = "page";
      deepAskAtOpen = deepAskId;
      renderDeep();
      return;
    }
    await deepAction("start");
  }

  // The page remembers the answer (the panel writes no storage of its own) and only then starts.
  // 答的是一键填写没填全时的询问就带上 source: "ask"，页面接着那一次；「重新分析」问的带 source: "retry"，页面照上一次重做；
  // 「重新识别」的同意是整页分析。页面明确回了 ok 才收起卡片，别的（记不住、出错、没回）都留着，可以再点。
  async function confirmDeepConsent() {
    if (deepPending || !deepCardFrom) return;
    const extra = deepCardFrom === "ask" ? { source: "ask", askId: deepAskId } : deepCardFrom === "retry" ? { source: "retry" } : {};
    await deepAction("consent", extra, { answersConsent: true });
  }

  // 「不用了」：一键填写那次问的，页面记住不同意，以后没填全也不再问（插件弹窗里可以再打开）。
  // 「重新识别」「重新分析」的卡片只关掉，什么都不记。
  async function declineDeepConsent() {
    if (deepPending || !deepCardFrom) return;
    if (deepCardFrom === "ask") {
      await deepAction("decline", { source: "ask", askId: deepAskId }, { answersConsent: true });
      return;
    }
    deepAskSkipped = deepAskAtOpen;
    deepCardFrom = null;
    renderDeep();
  }

  async function deepAction(action, extra = {}, { answersConsent = false } = {}) {
    if (deepPending) return;
    const requestId = deepView?.requestId || "";
    const bound = ["stop", "confirm", "cancel"].includes(action);
    if (bound && !requestId) return;
    // 确认带上侧栏显示的那份计划：页面只执行这一份，换过的计划不认。
    const planId = action === "confirm" ? deepView?.planId || "" : "";
    if (action === "confirm" && !planId) return;
    deepPending = true;
    renderDeep();
    try {
      const result = await sendToPage({ type: "RESUME_PANEL_DEEP", action, ...extra, ...(bound ? { requestId } : {}), ...(planId ? { planId } : {}) });
      if (answersConsent && result?.ok === true) deepCardFrom = null;
      if (result?.error === "consent_required") {
        // 点「同意」后页面存好了却没读到（没开始）：卡片保持原来的来源，再点还是答同一件事。
        if (action === "consent") toast("没能确认刚才的选择，请再点一次。");
        else {
          deepCardFrom = action === "retry" ? "retry" : "page";
          deepAskAtOpen = deepAskId;
        }
      } else if (!result?.ok) {
        toast(result?.error || "操作未完成，请重试。");
      } else if (result.expired === true) {
        toast(typeof result.message === "string" && result.message ? result.message.slice(0, 200) : "这次询问已失效。");
      }
    } finally {
      deepPending = false;
      renderDeep();
    }
    await pollStatus();
  }

  // --- #429 第 4 项：上传前的确认卡片、上传结果 ------------------------------------------------

  // 页面给的上传状态，只留卡片要用的；上传框的题目是网站自己的字，只当文字显示。
  function normalizeUpload(raw) {
    if (!raw || typeof raw !== "object" || !["offer", "running", "done"].includes(raw.phase)) return null;
    const version = Number.isInteger(raw.version) && raw.version >= 0 ? raw.version : 0;
    const epoch = typeof raw.epoch === "string" && /^[\w-]{1,64}$/.test(raw.epoch) ? raw.epoch : "";
    if (raw.phase === "running") return { phase: "running", version, epoch };
    if (raw.phase === "done") {
      const lines = (Array.isArray(raw.lines) ? raw.lines : []).filter((line) => typeof line === "string" && line).slice(0, 20).map((line) => line.slice(0, 300));
      return lines.length ? { phase: "done", version, epoch, host: typeof raw.host === "string" ? raw.host.slice(0, 255) : "", lines,
        tone: ["ok", "warn"].includes(raw.tone) ? raw.tone : "info", addFiles: raw.addFiles === true } : null;
    }
    const number = (value) => Number.isInteger(value) && value > 0 ? value : null;
    const slots = (Array.isArray(raw.slots) ? raw.slots : []).slice(0, 20)
      .filter((slot) => typeof slot?.id === "string" && /^upload-\d{1,3}$/.test(slot.id))
      .map((slot) => ({
        id: slot.id,
        title: typeof slot.title === "string" ? slot.title.slice(0, 80) : "",
        kind: UPLOAD_KINDS.includes(slot.kind) ? slot.kind : "unknown",
        reason: typeof slot.reason === "string" && /^[a-z_]{0,32}$/.test(slot.reason) ? slot.reason : "",
        fileId: typeof slot.fileId === "string" ? slot.fileId.slice(0, 64) : "",
        accept: typeof slot.accept === "string" ? slot.accept.slice(0, 200) : "",
        limit: number(slot.limit) || 0,
        siteLimit: number(slot.siteLimit)
      }));
    const restore = raw.restore && typeof raw.restore === "object" && Number.isInteger(raw.restore.count) && raw.restore.count > 0
      ? { count: raw.restore.count, pending: raw.restore.pending === true,
        labels: (Array.isArray(raw.restore.labels) ? raw.restore.labels : []).filter((label) => typeof label === "string").slice(0, 5).map((label) => label.slice(0, 40)),
        laterCount: Number.isInteger(raw.restore.laterCount) && raw.restore.laterCount > 0 ? raw.restore.laterCount : 0,
        later: (Array.isArray(raw.restore.later) ? raw.restore.later : []).filter((label) => typeof label === "string").slice(0, 5).map((label) => label.slice(0, 40)) }
      : null;
    if (!epoch || (!slots.length && !restore)) return null;
    return { phase: "offer", version, epoch, host: typeof raw.host === "string" ? raw.host.slice(0, 255) : "",
      platform: typeof raw.platform === "string" ? raw.platform.slice(0, 20) : "", slots, restore };
  }

  function hostWithPort(url) {
    try {
      const parsed = new URL(String(url || ""));
      return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.host : "";
    } catch {
      return "";
    }
  }

  function setUploadView(view, tabId) {
    // 卡片上的网站要和侧栏看到的标签页一样；不一样（页面跳走了）就不显示。
    const shown = ["offer", "done"].includes(view?.phase) && view.host !== pageHostWithPort ? null : view;
    const key = shown?.phase === "offer" ? `${tabId}:${shown.epoch}:${shown.version}` : "";
    if (key && key !== uploadFilesKey) {
      uploadFilesKey = key;
      uploadChoices = new Map(shown.slots.filter((slot) => slot.fileId).map((slot) => [slot.id, slot.fileId]));
      // 卡片上没有能放文件的框（只改回，或者框都有原因不能传）：不用读桌面里的文件，也不用等。
      if (shown.slots.some((slot) => !UPLOAD_BLOCKED.includes(slot.reason))) {
        uploadFiles = null;
        loadUploadFiles(key).catch(() => {});
      } else {
        uploadFiles = [];
        uploadFilesDown = "";
      }
    } else if (!key) {
      uploadFilesKey = "";
      uploadFiles = null;
    }
    uploadView = shown;
    renderUpload();
  }

  function clearUpload() {
    uploadView = null;
    uploadFiles = null;
    uploadFilesKey = "";
    uploadChoices = new Map();
    renderUpload();
  }

  async function loadUploadFiles(key) {
    let timer = null;
    let reply = null;
    try {
      reply = await Promise.race([
        Promise.resolve().then(() => chrome.runtime.sendMessage({ type: "DESKTOP_RESUME_FILES_LIST" })),
        new Promise((resolve) => { timer = setTimeout(() => resolve({ status: "unavailable" }), UPLOAD_LIST_MS); })
      ]);
    } catch {
      reply = null;
    } finally {
      clearTimeout(timer);
    }
    if (uploadFilesKey !== key) return;
    const ok = reply?.status === "ok" && Array.isArray(reply.files);
    uploadFiles = ok ? reply.files : [];
    // 没读到列表：桌面太旧（unsupported）和连不上、超时分开说。
    uploadFilesDown = ok ? "" : reply?.status === "unsupported" ? "desktop_old" : "desktop_unavailable";
    renderUpload();
  }

  const UPLOAD_KIND_NAMES = { resume: "简历附件", photo: "证件照", transcript: "成绩单", other: "其他材料" };
  function uploadSize(bytes) {
    return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1).replace(/\.0$/, "")} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }

  // 绑了模板的附件只给那几个模板用：没绑模板的，和绑了当前模板的，才能选（后台交文件前按同样的规则再核对一次）。
  function usableForTemplate(file) {
    const ids = Array.isArray(file?.templateIds) ? file.templateIds : [];
    const current = selectedTemplate()?.id || "";
    return !ids.length || (Boolean(current) && ids.includes(current));
  }

  // 一个框能选的文件：当前模板能用、框收得下、不超过上限。认得出要什么的框只列这一类，认不出的和别的材料列全部。
  function uploadCandidates(slot) {
    const api = self.ResumeProUploadSlots;
    const files = Array.isArray(uploadFiles) ? uploadFiles : [];
    if (!api || UPLOAD_BLOCKED.includes(slot.reason)) return [];
    const known = ["resume", "photo", "transcript"].includes(slot.kind);
    return files.filter((file) => usableForTemplate(file) && (!known || file.kind === slot.kind)
      && api.fits({ accept: slot.accept, limit: slot.limit }, file));
  }

  function uploadNote(slot) {
    const kind = UPLOAD_KIND_NAMES[slot.kind] || "文件";
    switch (slot.reason) {
      case "has_file": return "已经有文件了，不替换。";
      case "file_unsure": return "框里像是已经有文件了，不替换。";
      case "desktop_old": return "桌面程序版本较旧，不能上传。";
      case "desktop_unavailable": return "桌面暂时连不上，不能上传。";
      case "plan_invalid": case "plan_forbidden": case "plan_stopped": return "插件没能处理这个上传框，不能上传。";
      case "no_file": return `桌面里还没有${kind}。`;
      case "too_large": return slot.siteLimit ? `网站要求不超过 ${uploadSize(slot.limit)}，桌面里的文件更大。` : "桌面里的文件太大。";
      case "not_accepted": return "网站不收桌面里这类文件的格式。";
      case "one_resume": return "这个网站每传一次简历都会重新解析，默认不传。";
      case "other_kind": return "不是简历附件、证件照或成绩单，默认不传。";
      case "choose": return `桌面里有几份${kind}，请选一份。`;
      case "unknown_kind": case "ambiguous_kind": case "accept_mismatch": case "style_mismatch": return "认不出要什么文件，默认不传。";
      default: return slot.siteLimit ? `网站要求不超过 ${uploadSize(slot.limit)}。` : "";
    }
  }

  function uploadChoice(slot) {
    const chosen = uploadChoices.get(slot.id) || "";
    return uploadCandidates(slot).some((file) => file.fileId === chosen) ? chosen : "";
  }

  let uploadRowsShown = "";
  function renderUpload() {
    const view = uploadView;
    const offer = view?.phase === "offer" ? view : null;
    if (offer) {
      elements.uploadSite.textContent = `上传到 ${offer.host}`;
      const signature = JSON.stringify([offer.epoch, offer.version, offer.slots, uploadFiles, [...uploadChoices]]);
      if (signature !== uploadRowsShown) {
        uploadRowsShown = signature;
        const focused = document.activeElement?.dataset?.uploadSlot || "";
        elements.uploadRows.replaceChildren(...offer.slots.map((slot, index) => {
          const row = document.createElement("li");
          row.className = "upload-row";
          const title = document.createElement("span");
          title.className = "upload-row__title";
          title.textContent = slot.title || UPLOAD_KIND_NAMES[slot.kind] || `上传框 ${index + 1}`;
          row.append(title);
          const candidates = uploadCandidates(slot);
          if (candidates.length) {
            const select = document.createElement("select");
            select.className = "dock-select";
            select.dataset.uploadSlot = slot.id;
            select.setAttribute("aria-label", `${title.textContent}：选择要上传的文件`);
            select.append(new Option("不传", ""), ...candidates.map((file) =>
              new Option(`${file.name}（${uploadSize(file.byteSize)}）${file.label ? ` · ${file.label}` : ""}`, file.fileId)));
            select.value = uploadChoice(slot);
            row.append(select);
          }
          // 列表没读到：框自己有原因（已经有文件、桌面旧、连不上）就说它的，别的框按列表没读到的原因说。
          const listNote = uploadFilesDown && !UPLOAD_BLOCKED.includes(slot.reason)
            ? uploadNote({ ...slot, reason: uploadFilesDown }) : "";
          const text = uploadFiles === null ? "正在读取桌面里的文件…"
            : listNote || (candidates.length ? (uploadChoice(slot) ? "" : uploadNote(slot)) : uploadNote(slot) || "桌面里没有能放进这个框的文件。");
          if (text) {
            const note = document.createElement("p");
            note.className = "upload-row__note";
            note.textContent = text;
            if (slot.reason === "no_file") {
              const open = document.createElement("button");
              open.type = "button";
              open.dataset.uploadOpen = "resume";
              open.textContent = "打开桌面简历资料";
              note.append(open);
            }
            row.append(note);
          }
          return row;
        }));
        if (focused) elements.uploadRows.querySelector?.(`[data-upload-slot="${focused}"]`)?.focus?.();
      }
      const notes = [];
      if (offer.platform) notes.push(`${offer.platform}上传简历后会重新解析：先传简历，等解析完再填写，最后传其他文件。`);
      if (offer.restore) {
        const list = (labels, count) => `${labels.join("、")}${count > labels.length ? " 等" : ""}`;
        const labels = list(offer.restore.labels, offer.restore.count);
        // 只有被解析改掉的才改回：没改的不动。
        notes.push(offer.restore.pending
          ? `上次上传后网站改了你填过的 ${offer.restore.count} 项，会先改回：${labels}。`
          : `上传后网站会重新解析。已填的 ${offer.restore.count} 项要是被改掉，会改回：${labels}；表单被网站重排时可能改不回，改不回的会列出来。`);
        if (offer.restore.pending && offer.restore.laterCount) {
          // 停下以后又变过的、等解析时你自己改过的：都不改回。
          notes.push(`后来又改过的 ${offer.restore.laterCount} 项不改回，请核对：${list(offer.restore.later, offer.restore.laterCount)}。`);
        }
      }
      elements.uploadNotes.hidden = !notes.length;
      elements.uploadNotes.replaceChildren(...notes.map((text) => { const item = document.createElement("li"); item.textContent = text; return item; }));
      const chosen = offer.slots.some((slot) => uploadChoice(slot));
      // 上次被打断、记着要改回的：主按钮先改回；另一个按钮写明不改回。
      const restoring = Boolean(offer.restore?.pending);
      elements.uploadConfirm.textContent = restoring ? (chosen ? "改回、上传并填写" : "改回并填写") : "上传并填写";
      elements.uploadFill.textContent = restoring ? "只填写，不改回" : "只填写";
      // 只改回的卡片不等文件列表：列表还在读（这时还选不了文件）也能点「改回并填写」。
      elements.uploadConfirm.disabled = uploadPending || (!chosen && !offer.restore?.pending);
      elements.uploadFill.disabled = uploadPending;
      elements.uploadCancel.disabled = uploadPending;
    } else {
      uploadRowsShown = "";
    }
    const done = view?.phase === "done" ? view : null;
    elements.uploadResult.hidden = !done;
    if (done) {
      elements.uploadResult.className = `upload-result${done.tone === "ok" ? " is-ok" : done.tone === "warn" ? " is-warn" : ""}`;
      elements.uploadResultList.replaceChildren(...done.lines.map((line) => { const item = document.createElement("li"); item.textContent = line; return item; }));
      elements.uploadResultOpen.hidden = !done.addFiles;
      elements.uploadResultDismiss.disabled = uploadPending;
    }
    updateFillAvailability(lastPageStatus);
    renderTaskPanel();
  }

  // 卡片上的按钮。确认时先把这个标签页、这个网站、这张卡片、选的文件告诉后台（后台只把这几个文件、各一次交给这一页的这张卡片，
  // 标签页跳到别的网址就作废），再让页面开始。
  async function uploadAction(action) {
    const view = uploadView;
    if (uploadPending || !view) return;
    const message = { type: "RESUME_PANEL_UPLOAD", action, version: view.version, epoch: view.epoch };
    uploadPending = true;
    renderUpload();
    // 告诉过后台的那次确认给了哪个标签页；页面没有开始（回绝了，或者这一步出了错），就作废它。
    let grantedTab = null;
    let started = false;
    try {
      if (action === "confirm") {
        if (view.phase !== "offer") return;
        const choices = view.slots.map((slot) => ({ slot: slot.id, fileId: uploadChoice(slot) })).filter((choice) => choice.fileId);
        const files = [...new Set(choices.map((choice) => choice.fileId))]
          .map((fileId) => uploadFiles?.find((file) => file.fileId === fileId)).filter(Boolean);
        if (files.length) {
          const tab = await activeTab();
          let origin = "";
          try { origin = new URL(tab?.url || "").origin; } catch { origin = ""; }
          if (!tab?.id || tab.id !== currentTabId || hostWithPort(tab.url) !== view.host || !/^https?:/.test(origin)) {
            toast("网页已切换，请重新点一键填写。");
            return;
          }
          let granted = null;
          try {
            granted = await chrome.runtime.sendMessage({ type: "DESKTOP_RESUME_FILES_GRANT", tabId: tab.id, origin,
              card: `${view.epoch}:${view.version}`, templateId: selectedTemplate()?.id || "",
              files: files.map((file) => ({ fileId: file.fileId, sha256: file.sha256 })) });
          } catch {
            granted = null;
          }
          if (granted?.status !== "ok") {
            toast(granted?.status === "stale" ? "网页已切换，请重新点一键填写。" : "没能开始上传，请重试。");
            return;
          }
          grantedTab = tab.id;
        }
        message.choices = choices;
      }
      const result = await sendToPage(message);
      started = Boolean(result?.ok);
      if (!started) toast(result?.error || "操作未完成，请重试。");
    } catch {
      toast("操作未完成，请重试。");
    } finally {
      // 页面没有开始：刚才告诉后台的那次确认也作废（发给页面时出了错也一样）。
      if (grantedTab !== null && !started) {
        Promise.resolve().then(() => chrome.runtime.sendMessage({ type: "DESKTOP_RESUME_FILES_REVOKE", tabId: grantedTab })).catch(() => {});
      }
      uploadPending = false;
      renderUpload();
    }
    await pollStatus();
  }

  function renderJobAssist(assist) {
    elements.jobAssist.hidden = !assist;
    if (!assist) return;
    const count = Number.isInteger(assist.fragments) && assist.fragments > 0 ? ` ${assist.fragments} 段` : "";
    elements.jobAssistText.textContent = `正在用桌面的 AI 识别岗位，发送的${count}页面文字列在网页上。`;
  }

  // link/copy.mjs holds every sentence about the desktop. An extension page can import it
  // directly; it is loaded once and kept.
  async function linkCopy() {
    if (!linkCopyModule) linkCopyModule = self.ResumeProLinkCopy || await import(chrome.runtime.getURL("link/copy.mjs"));
    return linkCopyModule;
  }

  // --- 留档到桌面 (#178): the whole question in the panel, nothing on the page overlay -------

  // Phases in which the card waits for the user or the desktop. A cancelled or finished-and-
  // dismissed archive shows nothing.
  const ARCHIVE_SHOWN = new Set(["offer", "querying", "choosing", "empty", "blocked", "saving",
    "saved", "queued", "pending_bind", "failed", "unknown"]);

  function resetFillArchive() {
    fillArchive = null;
    archiveSeen = { tabId: null, epoch: "", version: 0 };
    snapshotQueryNeeded = { id: "", request: Infinity };
    // A request still waiting on the tab we left must not keep this tab's card locked; its
    // answer is dropped by the tab check in archiveRequest.
    archiveOwner += 1;
    archivePending = "";
    renderFillArchive();
  }

  function applyFillArchive(snapshot, tabId) {
    if (tabId !== currentTabId) return;
    if (!snapshot) { fillArchive = null; renderFillArchive(); return; }
    // An older answer from this page load is not news: it may predate a click or a cancel.
    if (archiveSeen.tabId === tabId && archiveSeen.epoch === snapshot.epoch && snapshot.version < archiveSeen.version) return;
    archiveSeen = { tabId, epoch: snapshot.epoch, version: snapshot.version };
    fillArchive = snapshot.archiveId && ARCHIVE_SHOWN.has(snapshot.phase) ? { ...snapshot, tabId } : null;
    if (fillArchive?.phase === "saved" && fillArchive.snapshotId && snapshotQueryNeeded.id !== fillArchive.snapshotId) {
      snapshotQueryNeeded = { id: fillArchive.snapshotId, request: queueRequest + 1 };
      refreshQueue().catch(() => {});
    }
    if (fillArchive?.phase === "offer" && offerShown !== fillArchive.archiveId) {
      // A new finished fill: the snapshot box starts ticked whenever there is a template to attach.
      offerShown = fillArchive.archiveId;
      elements.fillOfferSnapshot.checked = Boolean(fillArchive.snapshotAvailable);
    }
    renderFillArchive();
  }

  const archiveButton = (action, label, { disabled = false, tone = "" } = {}) =>
    `<button type="button" data-archive="${action}"${tone ? ` class="btn-${tone}"` : ""}${disabled ? " disabled" : ""}>${escapeHtml(label)}</button>`;
  // The phase the card is drawing (a click on its way already shows what it does).
  let archiveShownPhase = "";

  function renderFillArchive() {
    const job = fillArchive;
    elements.fillOffer.hidden = !job;
    if (!job) { archiveShownPhase = ""; renderTaskPanel(); return; }
    const copy = linkCopyModule;
    const busy = Boolean(archivePending);
    // The click is on its way and the page has not answered yet: already show what it does
    // (the lookup, or the write), not a card of greyed-out buttons.
    let phase = job.phase;
    let savingKind = job.saving;
    if (job.phase === "offer" && archivePending === "RESUME_PANEL_ARCHIVE_START") phase = "querying";
    else if (job.phase === "choosing" && archivePending === "RESUME_PANEL_ARCHIVE_CHOOSE") { phase = "saving"; savingKind = "bind"; }
    else if (["choosing", "empty", "blocked"].includes(job.phase) && archivePending === "RESUME_PANEL_ARCHIVE_LATER") { phase = "saving"; savingKind = "queue"; }
    const result = job.result || null;
    let title = "";
    let text = "";
    let hint = "";
    let actions = [];
    let candidates = "";
    if (phase === "offer") {
      text = job.summary || "";
      actions = [archiveButton("start", "留档到桌面", { disabled: busy, tone: "primary" }), archiveButton("cancel", "不留档", { disabled: busy })];
    } else if (phase === "querying") {
      text = copy?.FILL_ARCHIVE_QUERYING || "";
      // The only way out of a lookup is giving up on it; it reaches the page even while the
      // lookup itself is still waiting.
      actions = [archiveButton("cancel", "取消留档", { disabled: job.phase !== "querying" })];
    } else if (phase === "choosing") {
      title = copy?.FILL_ARCHIVE_CHOOSE || "";
      hint = "选好之后才会写入桌面；只有一条也需要你确认，插件不会替你选。";
      candidates = (job.candidates || []).map((candidate) =>
        `<button type="button" data-application-id="${escapeHtml(candidate.applicationId)}"${busy ? " disabled" : ""}>${escapeHtml(candidate.label)}</button>`).join("");
      actions = [archiveButton("later", "稍后处理", { disabled: busy }), archiveButton("cancel", "取消留档", { disabled: busy })];
    } else if (phase === "empty") {
      text = result?.text || "";
      hint = result?.hint || "";
      actions = [
        archiveButton("savejob", "保存岗位到桌面端", { disabled: busy, tone: "primary" }),
        archiveButton("requery", "重新查找", { disabled: busy }),
        archiveButton("later", "稍后在待同步中选择", { disabled: busy }),
        archiveButton("cancel", "取消留档", { disabled: busy })
      ];
    } else if (phase === "blocked") {
      text = result?.text || "";
      hint = result?.hint || "";
      actions = job.canQueue
        ? [archiveButton("later", "记入待同步，稍后选择", { disabled: busy, tone: "primary" }), archiveButton("requery", "重新查找", { disabled: busy }),
          archiveButton("cancel", "取消留档", { disabled: busy })]
        : [...(result?.extensionId ? [archiveButton("copyid", "复制扩展 ID")] : []), archiveButton("cancel", "知道了", { disabled: busy })];
    } else if (phase === "saving") {
      text = (savingKind === "bind" ? copy?.FILL_ARCHIVE_SAVING : copy?.FILL_ARCHIVE_QUEUEING) || "";
    } else {
      text = result?.text || "";
      hint = result?.hint || "";
      const queueLabel = { pending_bind: "去待同步选择申请", queued: "去待同步查看", unknown: "去待同步核对", failed: "去待同步处理" }[phase];
      if (queueLabel && (phase !== "failed" || job.recordKept)) actions.push(archiveButton("openqueue", queueLabel, { tone: "primary" }));
      if (phase === "pending_bind") actions.push(archiveButton("remove", "删除这条待同步记录", { disabled: busy, tone: "danger" }));
      actions.push(archiveButton("dismiss", "知道了", { disabled: busy }));
    }
    const tone = ["offer", "querying", "choosing", "saving"].includes(phase) ? "" : (result?.tone || "info");
    elements.fillOffer.className = `offer-card${tone ? ` is-${tone}` : ""}`;
    elements.fillOfferTitle.hidden = !title;
    elements.fillOfferTitle.textContent = title;
    elements.fillOfferText.hidden = !text;
    elements.fillOfferText.textContent = text;
    elements.fillOfferHint.hidden = !hint;
    elements.fillOfferHint.textContent = hint;
    // The box is the user's choice for this offer only; once the lookup starts it is decided.
    elements.fillOfferCheck.hidden = phase !== "offer";
    elements.fillOfferSnapshot.disabled = !job.snapshotAvailable || busy;
    elements.fillOfferCandidates.hidden = !candidates;
    elements.fillOfferCandidates.innerHTML = candidates;
    const extensionId = phase === "blocked" ? result?.extensionId || "" : "";
    elements.fillOfferExtensionId.hidden = !extensionId;
    elements.fillOfferExtensionId.textContent = extensionId;
    const snapshotLine = phase === "saved" && job.snapshotId ? describeArchiveSnapshot(job.snapshotId) : "";
    elements.fillOfferSnapshotState.hidden = !snapshotLine;
    elements.fillOfferSnapshotState.textContent = snapshotLine;
    elements.fillOfferActions.innerHTML = actions.join("");
    archiveShownPhase = phase;
    renderTaskPanel();
  }

  // The template copy of a fill that reached the desktop uploads afterwards, on its own. Its
  // real state comes from the pending list; it says "uploaded" only after it was seen queued.
  function describeArchiveSnapshot(snapshotId) {
    const copy = linkCopyModule;
    if (!copy) return "";
    let current = snapshotId;
    for (let hops = 0; snapshotsReplaced.has(current) && hops < 8; hops += 1) current = snapshotsReplaced.get(current);
    const entry = (queueReply?.outbox || []).find((item) => item?.messageType === "snapshot.upload" && item.snapshotId === current) || null;
    return copy.describeFillSnapshotProgress(entry, {
      seen: snapshotsSeen.has(current),
      queried: snapshotQueryNeeded.id === snapshotId && queueReadCompleted >= snapshotQueryNeeded.request,
      dropped: snapshotsDropped.has(current), confirmed: snapshotsConfirmed.has(current)
    }).text;
  }

  // One request at a time from the card; the page refuses a second write on its own too.
  // Cancelling a lookup is the exception: it has to reach the page while the lookup is still
  // waiting, and once it is done the card is free again.
  async function archiveRequest(message, { interrupt = false } = {}) {
    if (archivePending && !interrupt) return null;
    const mine = interrupt ? 0 : ++archiveOwner;
    if (!interrupt) archivePending = message.type;
    renderFillArchive();
    const tabId = currentTabId;
    try {
      const result = await sendToPage(message);
      if (interrupt && result?.ok) {
        // The overtaken request no longer owns the lock; its late answer is only a snapshot,
        // which the version check files in order.
        archiveOwner += 1;
        archivePending = "";
      }
      // An answer for another tab's page must not draw over the tab that is in front now.
      if (result?.fillArchive && tabId === currentTabId) applyFillArchive(result.fillArchive, tabId);
      return result;
    } finally {
      if (!interrupt && archiveOwner === mine) archivePending = "";
      renderFillArchive();
    }
  }

  async function archiveAction(action, extra = {}) {
    const job = fillArchive;
    if (!job?.archiveId) return;
    const archiveId = job.archiveId;
    if (action === "start") {
      const request = archiveRequest({ type: "RESUME_PANEL_ARCHIVE_START", archiveId, withSnapshot: elements.fillOfferSnapshot.checked });
      // The lookup's progress is in the page's snapshot already; fetch it now, not at the next tick.
      pollStatus().catch(() => {});
      const result = await request;
      if (result && !result.ok) toast(result.error || "没能开始留档，请稍后再试。");
    } else if (action === "cancel") {
      // Giving up on a question says so; "不留档" on the offer and "知道了" on a dead end do not.
      const asking = ["querying", "choosing", "empty"].includes(job.phase) || (job.phase === "blocked" && job.canQueue);
      const result = await archiveRequest({ type: "RESUME_PANEL_ARCHIVE_CANCEL", archiveId }, { interrupt: job.phase === "querying" });
      if (result?.ok && asking) toast("已取消留档，没有创建任何记录。");
      else if (result && !result.ok) toast(result.error || "当前无法取消。");
    } else if (action === "dismiss") {
      await archiveRequest({ type: "RESUME_PANEL_ARCHIVE_CANCEL", archiveId });
    } else if (action === "requery") {
      const request = archiveRequest({ type: "RESUME_PANEL_ARCHIVE_REQUERY", archiveId });
      pollStatus().catch(() => {});
      const result = await request;
      if (result && !result.ok) toast(result.error || "没能重新查找，请稍后再试。");
    } else if (action === "choose") {
      const result = await archiveRequest({ type: "RESUME_PANEL_ARCHIVE_CHOOSE", archiveId, applicationId: extra.applicationId });
      if (result && !result.ok) toast(result.error || "没能留档，请到「待同步」核对后再操作。");
      refreshQueue().catch(() => {});
    } else if (action === "later") {
      const result = await archiveRequest({ type: "RESUME_PANEL_ARCHIVE_LATER", archiveId });
      if (result && !result.ok) toast(result.error || "没能记入待同步，请稍后再试。");
      refreshQueue().catch(() => {});
    } else if (action === "remove") {
      const result = await archiveRequest({ type: "RESUME_PANEL_ARCHIVE_REMOVE", archiveId });
      if (result?.ok) toast("已删除这条待同步记录，这次填写没有留档。");
      else if (result) toast(result.error || "没能删除这条待同步记录。");
      refreshQueue().catch(() => {});
    } else if (action === "openqueue") {
      // The list is on the 填写 page under the panel: the answer is already given, so the
      // panel steps aside (as 知道了 does, writing nothing) and the list opens on the record.
      await archiveRequest({ type: "RESUME_PANEL_ARCHIVE_CANCEL", archiveId });
      await openQueue(archiveId);
    } else if (action === "copyid") {
      toast(await copyFieldValue(chrome.runtime.id) ? "扩展 ID 已复制，请在桌面设置中粘贴。" : "复制失败。");
    } else if (action === "savejob") {
      // The panel's own job review (#172), exactly what its 保存岗位到桌面端 button starts —
      // never the page overlay's form. Nothing is created from here, and the fill still waits
      // for the user to pick the application afterwards (重新查找).
      const result = await jobRequest({ type: "RESUME_PANEL_SAVE_DRAFT" });
      if (result && !result.ok) toast(result.error || "无法读取当前网页的岗位信息。");
    }
  }

  // --- 待同步 (#178): the worker's existing queue, listed and handled in the panel ----------

  function formatClock(iso) {
    const at = new Date(iso);
    return Number.isNaN(at.getTime()) ? "稍后" : at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }

  // A snapshot upload rewrites the queue once per chunk. Reads that pile up while one is on
  // its way collapse into a single read after it, and the newest read always wins.
  let queueReading = null;
  let queueDirty = false;
  function refreshQueue() {
    if (queueReading) {
      queueDirty = true;
      return queueReading;
    }
    queueReading = (async () => {
      do {
        queueDirty = false;
        await readQueue();
      } while (queueDirty);
    })().finally(() => { queueReading = null; });
    return queueReading;
  }

  async function readQueue() {
    const request = ++queueRequest;
    let reply;
    let copy;
    try {
      [reply, copy] = await Promise.all([chrome.runtime.sendMessage({ type: "DESKTOP_LIST_QUEUE" }), linkCopy()]);
    } catch {
      return;
    }
    if (request !== queueRequest || !reply || reply.error) return;
    queueReply = reply;
    queueReadCompleted = request;
    for (const entry of reply.outbox || []) {
      if (entry?.messageType === "snapshot.upload" && entry.snapshotId) snapshotsSeen.add(entry.snapshotId);
    }
    for (const snapshotId of reply.uploadedSnapshots || []) snapshotsConfirmed.add(snapshotId);
    queueRows = self.ResumeProQueue.buildRows(reply, copy, { formatTime: formatClock });
    // A row that has left the list (sent, deleted) takes its open question with it.
    for (const key of [...queueUi.keys()]) {
      if (!queueRows.some((row) => row.key === key)) queueUi.delete(key);
    }
    renderQueue();
    renderFillArchive();
    followQueue();
  }

  // The card and the pending list must never disagree. Once the list has shown this fill, the
  // list is where its state lives: if it is no longer waiting (bound, sent or deleted — here or
  // in another window) while the card still says "尚未选择申请", or it has left the list while
  // the card still says it is queued, the card closes. It never guesses what happened instead.
  function followQueue() {
    const job = fillArchive;
    if (!job?.archiveId || archivePending) return;
    const rows = queueRows.filter((row) => row.recordId === job.archiveId);
    if (rows.length) archivesListed.add(job.archiveId);
    if (!archivesListed.has(job.archiveId)) return;
    const waiting = rows.some((row) => row.kind === "fill");
    const stale = (job.phase === "pending_bind" && !waiting)
      || (["queued", "unknown", "failed"].includes(job.phase) && rows.length === 0);
    if (!stale) return;
    if (!archivesTouched.has(job.archiveId)) toast("这次填写已经不在「待同步」里了（已发送，或在别处处理过），可以到桌面这条申请的时间线里核对。");
    archiveRequest({ type: "RESUME_PANEL_ARCHIVE_CANCEL", archiveId: job.archiveId }).catch(() => {});
  }

  function renderQueue() {
    const total = self.ResumeProQueue.queueTotal(queueReply);
    elements.queueCount.textContent = `${total} 条`;
    // Never "synced": an empty list only means nothing here is waiting.
    elements.queueState.textContent = total ? "还没有写入桌面，点开处理" : "没有待处理的记录";
    elements.queueToggle.classList.toggle("has-items", total > 0);
    elements.queueEmpty.hidden = queueRows.length > 0;
    elements.queueList.innerHTML = self.ResumeProQueue.renderRows(queueRows, queueUi, { focusKey: queueFocus });
  }

  function setQueueOpen(open) {
    elements.queueBody.hidden = !open;
    elements.queueToggle.setAttribute("aria-expanded", String(open));
  }

  // "去待同步…": open the list on the record this fill just made, wherever it is now (still
  // waiting for an application, or already bound and waiting to be sent).
  async function openQueue(recordId) {
    setQueueOpen(true);
    await refreshQueue();
    // One fill can have up to three rows (the waiting record, its bound event, its snapshot).
    // Land on the fill itself, not on its snapshot.
    const mine = queueRows.filter((item) => item.recordId === recordId);
    const row = ["fill", "message", "snapshot"].map((kind) => mine.find((item) => item.kind === kind)).find(Boolean);
    queueFocus = row?.key || "";
    renderQueue();
    if (!row) toast("待同步里已经没有这条记录了，可能已经发送或删除。");
    else {
      const shown = elements.queueList.querySelector?.(`[data-key="${row.key}"]`);
      shown?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
      shown?.querySelector?.("button")?.focus?.({ preventScroll: true });
    }
  }

  function setRowUi(key, changes) {
    queueUi.set(key, { ...(queueUi.get(key) || {}), ...changes });
    renderQueue();
  }

  async function queueCall(key, message, fallback) {
    setRowUi(key, { busy: true, message: null });
    try {
      return (await chrome.runtime.sendMessage(message)) ?? fallback;
    } catch {
      return fallback;
    } finally {
      const open = queueUi.get(key);
      if (open) queueUi.set(key, { ...open, busy: false });
    }
  }

  async function queueAction(button) {
    const key = button.dataset.key;
    const row = queueRows.find((item) => item.key === key);
    if (!row || button.disabled || queueUi.get(key)?.busy) return;
    if (row.recordId) archivesTouched.add(row.recordId);
    const copy = await linkCopy();
    const action = button.dataset.queueAction;
    // The answer stays on the row; a row that left the list (sent, bound) says it in a toast.
    const done = async (message, extra = {}) => {
      setRowUi(key, { busy: false, message, ...extra });
      await refreshQueue();
      if (message?.text && !queueRows.some((item) => item.key === key)) toast(message.text);
    };

    if (action === "copy-id") {
      toast(await copyFieldValue(chrome.runtime.id) ? "扩展 ID 已复制，请在桌面设置中粘贴。" : "复制失败。");
      return;
    }

    if (action === "close-question") { setRowUi(key, { mode: "", candidates: [], message: null, typed: "" }); return; }

    if (action === "choose-fill") {
      if (!row.job.company) {
        // The page named no company, so there is nothing to look up: the id comes from the desktop.
        setRowUi(key, { mode: "id", idLabel: "这条留档看不出是哪家公司。请粘贴桌面里对应申请的 ID：", message: null, typed: "" });
        return;
      }
      const answer = await queueCall(key, { type: "DESKTOP_CANDIDATES_FOR", fields: row.job }, null);
      if (answer?.status !== "ok") {
        const mode = ["unavailable", "incompatible", "not_installed", "not_paired", "never_paired"].includes(answer?.status) ? answer.status : "unavailable";
        await done(copy.describeFillArchiveBlocked(mode, { extensionId: chrome.runtime.id }), { mode: "" });
        return;
      }
      const seen = new Set();
      const candidates = [...(answer.exact || []), ...(answer.sameCompany || [])]
        .filter((candidate) => typeof candidate?.applicationId === "string" && candidate.applicationId && !seen.has(candidate.applicationId) && seen.add(candidate.applicationId))
        .map((candidate) => ({ applicationId: candidate.applicationId, company: candidate.company, title: candidate.title, label: copy.describeApplicationChoice(candidate) }));
      if (!candidates.length) {
        const empty = copy.describeFillArchiveEmpty();
        setRowUi(key, { busy: false, mode: "", message: { tone: empty.tone, text: `${empty.text}请先点「保存岗位」存到桌面，再回来选择。` } });
        return;
      }
      setRowUi(key, { busy: false, mode: "choices", candidates, allowNew: false, prompt: copy.FILL_ARCHIVE_CHOOSE, message: null });
      return;
    }

    if (action === "pick" && row.kind === "fill") {
      const candidate = (queueUi.get(key)?.candidates || []).find((item) => item.applicationId === button.dataset.applicationId);
      if (!candidate) return;
      const result = await queueCall(key, { type: "DESKTOP_BIND_FILL", recordId: row.recordId, applicationId: candidate.applicationId }, { status: "unknown" });
      const message = result?.status === "unknown" || result?.error
        ? { tone: "pending", text: copy.FILL_ARCHIVE_UNKNOWN }
        : copy.describeFillRecordResult(result, { application: candidate });
      await done(message, { mode: "", candidates: [] });
      return;
    }

    if (action === "submit-id") {
      const input = elements.queueList.querySelector?.(`input[data-key="${key}"]`);
      const typed = String(input?.value || "").trim();
      if (!self.ResumeProQueue.isApplicationId(typed)) {
        // Kept in the box: the list is redrawn, and one wrong character should not mean
        // pasting the whole id again.
        setRowUi(key, { typed, message: copy.describeFillRecordResult({ status: "rejected", reason: "invalid_application_id" }) });
        return;
      }
      if (row.kind === "fill") {
        const result = await queueCall(key, { type: "DESKTOP_BIND_FILL", recordId: row.recordId, applicationId: typed }, { status: "unknown" });
        await done(result?.status === "unknown" ? { tone: "pending", text: copy.FILL_ARCHIVE_UNKNOWN } : copy.describeFillRecordResult(result), { mode: "" });
      } else {
        const result = await queueCall(key, { type: "DESKTOP_RESOLVE", messageId: row.messageId, choice: "associate", applicationId: typed }, { status: "pending" });
        await done(copy.describeQueueOutcome({ messageType: row.messageType }, result), { mode: "" });
      }
      return;
    }

    if (action === "remove-fill") {
      const result = await queueCall(key, { type: "DESKTOP_REMOVE_FILL", recordId: row.recordId }, null);
      if (result?.ok) toast("已删除这条待同步记录。");
      else setRowUi(key, { message: { tone: "warn", text: "这条留档已经不在待同步里了，可能已经发送过。" } });
      await refreshQueue();
      return;
    }

    if (action === "drop-snapshot") {
      const snapshotId = button.dataset.snapshotId || row.snapshotId;
      const result = await queueCall(key, { type: "DESKTOP_DROP_SNAPSHOT", snapshotId }, null);
      if (result?.ok) {
        snapshotsDropped.add(snapshotId);
        toast("已丢弃这份简历快照，填写记录不受影响。");
      } else {
        setRowUi(key, { message: { tone: "warn", text: "没能丢弃这份简历快照，请稍后再试。" } });
      }
      await refreshQueue();
      return;
    }

    if (action === "continue-intent") {
      const result = await queueCall(key, { type: "DESKTOP_CONTINUE_SAVE", intentId: row.intentId }, { status: "unknown" });
      if (result?.status === "needs_choice") {
        const candidates = (result.exact || []).filter((candidate) => typeof candidate?.applicationId === "string")
          .map((candidate) => ({ applicationId: candidate.applicationId, label: `使用已有：${copy.describeApplicationChoice(candidate)}` }));
        setRowUi(key, { busy: false, mode: "choices", candidates, allowNew: true, prompt: "这可能是同一个岗位。要使用已有申请，还是另存为新的？", message: null });
        return;
      }
      await done(self.ResumeProQueue.describeContinueResult(copy, result), { mode: "" });
      return;
    }

    if ((action === "pick" || action === "pick-new") && row.kind === "intent") {
      const applicationId = action === "pick" ? (queueUi.get(key)?.candidates || []).find((item) => item.applicationId === button.dataset.applicationId)?.applicationId : null;
      if (action === "pick" && !applicationId) return;
      const result = await queueCall(key, { type: "DESKTOP_BIND", intentId: row.intentId, applicationId }, { status: "unknown" });
      await done(copy.describeBindResult(result), { mode: "", candidates: [] });
      return;
    }

    if (action === "remove-intent") {
      const result = await queueCall(key, { type: "DESKTOP_REMOVE_INTENT", intentId: row.intentId }, null);
      if (result?.ok) toast("已删除这条待同步记录。");
      else setRowUi(key, { message: { tone: "warn", text: "没能删除这条待同步记录，请稍后再试。" } });
      await refreshQueue();
      return;
    }

    if (action === "retry") {
      const entry = (queueReply?.outbox || []).find((item) => item.messageId === row.messageId) || { messageType: row.messageType };
      const result = await queueCall(key, { type: "DESKTOP_RETRY", messageId: row.messageId }, { status: "pending" });
      await done(copy.describeQueueOutcome(entry, result));
      return;
    }

    if (action === "cancel-message") {
      // Cancelling a bound fill gives up the snapshot bound with it too (router: MSG.cancel).
      const related = (queueReply?.outbox || [])
        .filter((item) => item?.messageType === "snapshot.upload" && (item.messageId === row.messageId || (row.recordId && item.recordId === row.recordId)))
        .map((item) => item.snapshotId);
      const result = await queueCall(key, { type: "DESKTOP_CANCEL", messageId: row.messageId }, null);
      if (result?.ok) related.forEach((snapshotId) => snapshotsDropped.add(snapshotId));
      else setRowUi(key, { message: { tone: "warn", text: "没能取消，请稍后再试。" } });
      await refreshQueue();
      return;
    }

    if (action === "resolve-associate") {
      setRowUi(key, { mode: "id", idLabel: "要关联到哪条申请？请粘贴桌面里的申请 ID：", message: null, typed: "" });
      return;
    }

    if (action === "resolve-resave" || action === "resolve-discard") {
      const choice = action === "resolve-resave" ? "resave" : "discard";
      const entry = (queueReply?.outbox || []).find((item) => item.messageId === row.messageId) || {};
      const result = await queueCall(key, { type: "DESKTOP_RESOLVE", messageId: row.messageId, choice }, { status: "pending" });
      if (row.kind === "snapshot" && row.snapshotId) {
        if (result?.status === "discarded") snapshotsDropped.add(row.snapshotId);
        if (result?.status === "queued" && result.messageId) {
          await refreshQueue();
          const moved = (queueReply?.outbox || []).find((item) => item?.messageId === result.messageId);
          if (moved?.snapshotId) snapshotsReplaced.set(row.snapshotId, moved.snapshotId);
        }
      }
      // A resaved entry is queued, not yet on the desktop: described as pending.
      const shown = result?.status === "queued" ? { status: "pending" } : result;
      await done(choice === "discard" ? null : copy.describeQueueOutcome(entry, shown));
    }
  }

  const JOB_ACTIVE = new Set(["extracting", "assist", "review", "saving", "choice"]);

  function applyJobSave(snapshot, tabId = currentTabId) {
    const next = snapshot && snapshot.draftId ? snapshot : null;
    if (!next && jobSave && snapshot?.discarded === "page-changed") {
      toast("网页已经换成别的页面，刚才的岗位内容已作废。请重新点「保存岗位」。");
    }
    // An older answer for the same draft (a poll that left before a click) is not news.
    if (next && jobSave && next.draftId === jobSave.draftId && next.version < jobSave.version && jobSave.tabId === tabId) return;
    jobSave = next ? { ...next, tabId } : null;
    if (!next) jobLocalError = "";
    if (next?.fields) noteJob(next.fields, tabId);
    if (!next && snapshot?.discarded === "page-changed") { jobSeen = null; renderJobSummary(); }
    renderJobSave();
  }

  // Phases that need the user's attention before anything else on this page may start.
  const SUBMIT_ACTIVE = new Set([
    "extracting", "assist", "review", "querying", "choosing", "confirming",
    "confirmed", "empty", "unavailable", "failed", "unknown"
  ]);
  const SUBMIT_BACK_PHASES = new Set(["choosing", "empty", "unavailable", "failed", "unknown"]);

  // --- 任务面板 (#261): one multi-step flow at a time, over the 填写 page --------------------
  // The panel only arranges what the flows above already render; every button in it is the
  // flow's own. Which flow is in front follows the existing exclusion rules: a job save (also
  // the one started from a fill's "保存岗位"), then a submission check, then 辅助新增, then the
  // fill's archive question, which comes back once the job save is done.
  const TASK_ICON = {
    job: '<svg class="icon" viewBox="0 0 24 24"><rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5.5A1.5 1.5 0 0 1 10.5 4h3A1.5 1.5 0 0 1 15 5.5V7M3 13h18"/></svg>',
    submit: '<svg class="icon" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><path d="m8.5 12.3 2.4 2.4 4.8-5"/></svg>',
    repeat: '<svg class="icon" viewBox="0 0 24 24"><path d="M4 6h11M4 12h11M4 18h7M18 15v6M15 18h6"/></svg>',
    deep: '<svg class="icon" viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5M8 10.5h5M10.5 8v5"/></svg>',
    archive: '<svg class="icon" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="5" rx="1.5"/><path d="M5 9v9.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V9M10 13h4"/></svg>',
    upload: '<svg class="icon" viewBox="0 0 24 24"><path d="M12 15V4M7.5 8.5 12 4l4.5 4.5M5 15v3.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V15"/></svg>'
  };
  const TASK_STEPS = {
    job: ["读取岗位", "核对信息", "保存结果"],
    submit: ["读取岗位", "核对信息", "选择申请", "确认结果"],
    repeat: ["扫描网页", "制定计划", "预览计划", "执行中", "结束"],
    deep: ["确认说明", "分析页面", "确认操作", "填写网页", "结束"],
    // #674 一键填写没填全、接着做的：第一步是已经做完的常规填写。
    autoDeep: ["常规填写", "分析页面", "确认操作", "填写网页", "结束"],
    recipe: ["核对网页", "确认操作", "填写网页", "结束"],
    archive: ["是否留档", "选择申请", "留档结果"],
    upload: ["确认文件", "上传", "填写"]
  };
  let taskShown = "";
  let taskPhase = "";
  let taskReturnFocus = null;
  let taskExitTarget = null;

  function activeTask() {
    const jobPhase = jobSave?.phase || "idle";
    if (JOB_ACTIVE.has(jobPhase) || (jobPhase === "result" && jobSave?.result)) return "job";
    if (SUBMIT_ACTIVE.has(submitConfirm?.phase || "idle")) return "submit";
    if (repeatView && repeatView.phase !== "idle") return "repeat";
    if (consentShown() || (deepView && deepView.phase !== "idle")) return "deep";
    if (uploadView?.phase === "offer") return "upload";
    if (fillArchive) return "archive";
    return "";
  }

  // The header of the flow in front: its title, one line of where it stands, its step, and
  // the one way out. That way out is always one of the flow's own buttons under its own
  // name ("取消识别", "取消留档"…); a step whose only exits write something, or that is
  // already writing, offers none here.
  function describeTask(task) {
    if (task === "job") {
      const phase = jobSave.phase;
      if (phase === "extracting" || phase === "assist") {
        return { key: phase, title: "保存岗位到桌面端", step: 0, exit: { button: elements.jobStop, label: phase === "assist" ? "取消识别" : "取消" },
          desc: phase === "assist" ? "正在用桌面的 AI 识别岗位信息" : "正在读取当前网页的岗位信息" };
      }
      if (phase === "choice" || (phase === "saving" && jobSave.candidates?.length)) {
        return { key: "choice", title: "这可能是同一岗位", step: 1, exit: null, desc: phase === "saving" ? "正在保存到桌面…" : "关联已有的岗位，或另存为新的一条" };
      }
      if (phase === "result") {
        return { key: "result", title: "保存岗位到桌面端", step: 2, error: jobSave.result?.tone === "warn",
          desc: "保存结果", exit: { button: elements.jobDismiss, label: "返回" } };
      }
      const saving = phase === "saving" || jobPending;
      return { key: phase, title: "核对岗位信息", step: 1, exit: saving ? null : { button: elements.jobCancel, label: "取消" },
        desc: saving ? "正在保存到桌面…" : "核对后点「确定保存」才写入桌面" };
    }
    if (task === "submit") {
      const phase = submitConfirm.phase;
      const exit = { button: elements.submitDismiss, label: "返回" };
      if (phase === "extracting" || phase === "assist") {
        return { key: phase, title: "确认已投递", step: 0, exit: { button: elements.submitStop, label: "取消" },
          desc: phase === "assist" ? "正在用桌面的 AI 识别岗位" : "正在读取当前网页的岗位信息" };
      }
      if (phase === "review") return { key: phase, title: "核对岗位信息", step: 1, exit: { button: elements.submitReviewCancel, label: "取消" }, desc: "核对后查找桌面里对应的申请" };
      if (phase === "querying") return { key: phase, title: "正在查找对应申请", step: 2, exit: { button: elements.submitStop, label: "取消" }, desc: "只查询桌面已有的申请" };
      if (phase === "choosing") return { key: phase, title: "选择对应申请", step: 2, exit: { button: elements.submitCancel, label: "取消" }, desc: "选中后才会更新桌面的申请阶段" };
      if (phase === "confirming") return { key: phase, title: "正在确认投递", step: 3, exit: null, desc: "请求已发给桌面，请稍候" };
      if (phase === "empty") return { key: phase, title: "没有找到对应申请", step: 2, error: true, exit: { button: elements.submitDismiss, label: "取消" }, desc: "可以先保存岗位，或返回修改后再查找" };
      return { key: phase, title: phase === "confirmed" ? "已确认投递" : "确认投递的结果", step: 3,
        error: phase === "failed" || phase === "unavailable", exit, desc: "" };
    }
    if (task === "repeat") {
      const view = repeatView;
      const exit = view.canStop ? { button: elements.repeatStop, label: "停止" }
        : view.canCancel ? { button: elements.repeatCancel, label: "取消" }
          : REPEAT_ACTIVE.includes(view.phase) ? null : { button: elements.repeatDismiss, label: "返回" };
      const steps = { scanning: 0, planning: 1, preview: 2, executing: 3, filling: 3 };
      const desc = {
        scanning: "正在扫描网页上可以新增的分组",
        planning: "正在制定新增计划",
        preview: "当前支持论文、教育经历、工作经历、项目经历；确认后才会新增",
        executing: "正在网页上新增条目",
        filling: "正在填写新增的条目",
        completed: `实际新增 ${view.added} 条，请在网页上核对`,
        stopped: view.added ? `已停止，停止前新增了 ${view.added} 条` : "已停止，没有新增条目",
        failed: "这次没有完成，网页上已有内容不受影响"
      }[view.phase] || "";
      // A run that failed or was stopped does not say which steps it got through: none is marked done.
      return { key: view.phase, title: "辅助新增经历", step: steps[view.phase] ?? 4, error: view.phase === "failed", exit, desc,
        unsure: view.phase === "failed" || view.phase === "stopped" };
    }
    if (task === "deep") {
      if (consentShown()) {
        const kind = consentKind();
        return { key: "consent", title: deepCardFrom === "ask" ? "接着深度分析？" : deepCardFrom === "retry" ? "重新分析？" : "重新识别本页？", step: 0,
          exit: { button: elements.deepConsentCancel, label: "不用了" }, desc: "开始前请确认要发送的内容",
          steps: kind === "page" || kind === "retryPage" ? TASK_STEPS.deep : TASK_STEPS.autoDeep };
      }
      const view = deepView;
      const exit = view.canStop ? { button: elements.deepStop, label: "停止" }
        : view.canCancel ? { button: elements.deepCancel, label: "取消" }
          : DEEP_ACTIVE.includes(view.phase) ? null : { button: elements.deepDismiss, label: "返回" };
      if (view.mode === "recipe") {
        const recipeSteps = { outlining: 0, preview: 1, acting: 1, filling: 2 };
        const recipeDesc = {
          outlining: "正在按本站填法核对网页上的按钮和字段",
          preview: "确认后才会点击；悬停某一项可在网页上看到对应按钮",
          acting: view.progress?.steps ? `正在执行第 ${view.progress.step}/${view.progress.steps} 步，每一步都核对网页变化` : "正在核对网页",
          filling: "正在匹配简历并填写网页，没有做页面分析",
          completed: "请在网页上核对填写的内容",
          failed: "这次没有完成",
          stopped: "已停止"
        }[view.phase] || "";
        return { key: view.phase, title: "按本站填法填写", step: recipeSteps[view.phase] ?? 3, error: view.phase === "failed", exit,
          desc: recipeDesc, steps: TASK_STEPS.recipe, unsure: ["failed", "stopped", "needs_action"].includes(view.phase) };
      }
      const again = view.progress?.round === 2;
      const steps = { outlining: 1, analyzing: again ? 2 : 1, preview: 2, acting: 2, filling: 3 };
      const part = view.progress?.parts > 1 ? `（第 ${view.progress.part}/${view.progress.parts} 部分）` : "";
      const desc = {
        outlining: "正在读取页面结构，敏感内容会先替换掉",
        analyzing: again ? `操作已完成，AI 正在重新分析页面${part}` : `AI 正在分析页面结构${part}`,
        preview: view.plan.length ? "确认后才会点击；悬停某一项可在网页上看到对应按钮" : "有的条目不能自动新增，确认后只填写现有字段",
        acting: view.progress?.steps ? `正在执行第 ${view.progress.step}/${view.progress.steps} 步，每一步都核对网页变化` : "正在核对网页",
        filling: "正在匹配简历并填写网页",
        completed: "请在网页上核对填写的内容",
        needs_action: "需要你先在网页上操作",
        failed: "这次没有完成",
        stopped: "已停止"
      }[view.phase] || "";
      return { key: view.phase, title: view.auto ? "接着深度分析" : "深度分析", step: steps[view.phase] ?? 4, error: view.phase === "failed", exit, desc,
        steps: view.auto ? TASK_STEPS.autoDeep : TASK_STEPS.deep, unsure: ["failed", "stopped", "needs_action"].includes(view.phase) };
    }
    if (task === "upload") {
      return { key: "offer", title: "上传文件到网页", step: 0, exit: { button: elements.uploadCancel, label: "取消" },
        desc: "确认后才会把文件交给网页" };
    }
    const phase = archiveShownPhase || fillArchive.phase;
    const cancel = elements.fillOfferActions.querySelector?.('[data-archive="cancel"]');
    const dismiss = elements.fillOfferActions.querySelector?.('[data-archive="dismiss"]');
    if (phase === "offer") return { key: phase, title: "将本次填写留档？", step: 0, exit: { button: cancel, label: "不留档" }, desc: "选择「留档到桌面」后才会写入桌面" };
    if (phase === "querying") return { key: phase, title: "正在查找对应申请", step: 1, exit: { button: cancel, label: "取消留档" }, desc: "只查询桌面已有的申请" };
    if (phase === "choosing") return { key: phase, title: "选择对应申请", step: 1, exit: { button: cancel, label: "取消留档" }, desc: "选好之后才会写入桌面" };
    if (phase === "empty") return { key: phase, title: "没有找到对应申请", step: 1, error: true, exit: { button: cancel, label: "取消留档" }, desc: "可以先保存岗位，再回来重新查找" };
    if (phase === "blocked") {
      return { key: phase, title: "暂时无法留档", step: 1, error: true, desc: "",
        exit: { button: cancel, label: fillArchive.canQueue ? "取消留档" : "返回" } };
    }
    if (phase === "saving") return { key: phase, title: "正在留档", step: 2, exit: null, desc: "正在写入，请稍候" };
    return { key: phase, title: "留档结果", step: 2, error: phase === "failed", exit: { button: dismiss, label: "返回" }, desc: "" };
  }

  function usableFocus(node) {
    return Boolean(node?.isConnected && !node.disabled && node.offsetParent !== null && !node.closest?.("[inert]"));
  }

  // The 填写 page under the panel is out of reach while a flow (or the feedback preview) is open.
  function syncHomeInert() {
    const preview = document.getElementById("feedback-preview-panel");
    elements.fillHome.inert = Boolean(taskShown) || Boolean(preview?.isConnected && preview.hidden === false);
  }

  function renderTaskPanel() {
    const task = activeTask();
    const view = task ? describeTask(task) : null;
    const panel = elements.taskPanel;
    const active = document.activeElement || null;
    const focusInPanel = Boolean(active && panel.contains?.(active));
    if (task && !taskShown) taskReturnFocus = active;
    const previous = taskShown;
    taskShown = task;
    panel.hidden = !task;
    for (const [name, flow] of Object.entries(elements.taskFlows)) flow.hidden = name !== task;
    syncHomeInert();
    if (view) {
      elements.taskIcon.innerHTML = TASK_ICON[task];
      elements.taskTitle.textContent = view.title;
      elements.taskDesc.textContent = view.desc || "";
      elements.taskNotice.hidden = task !== "submit";
      elements.taskNotice.textContent = task === "submit" ? "此操作只更新桌面申请阶段，不会提交招聘网站的申请。" : "";
      const steps = view.steps || TASK_STEPS[task];
      elements.taskSteps.hidden = !steps;
      elements.taskSteps.innerHTML = steps.map((label, index) => {
        const last = index === steps.length - 1;
        const name = (task === "repeat" || task === "deep") && last && view.step === index
          ? { completed: "完成", stopped: "已停止", failed: "失败", needs_action: "需操作" }[view.key] || label : label;
        const state = index < view.step ? (view.unsure ? "" : ' class="is-done"')
          : index === view.step ? `${view.error ? ' class="is-error"' : ""} aria-current="step"` : "";
        return `<li${state}>${escapeHtml(name)}</li>`;
      }).join("");
      taskExitTarget = view.exit?.button || null;
      elements.taskExit.hidden = !taskExitTarget;
      elements.taskExit.disabled = Boolean(taskExitTarget?.disabled);
      elements.taskExit.textContent = taskExitTarget ? view.exit.label : "";
    } else {
      taskExitTarget = null;
    }
    const key = view ? `${task}:${view.key}` : "";
    if (key && key !== taskPhase) {
      // A new flow starts at its title; a flow that moved on does so too when the control the
      // user was on is no longer shown (a submit button that became a result).
      if (task !== previous) elements.taskBody.scrollTop = 0;
      if (task !== previous || !(focusInPanel && usableFocus(active))) elements.taskTitle.focus?.();
    }
    taskPhase = key;
    if (!task && previous && (focusInPanel || !active || active === document.body)) {
      // Back where the flow was started, or its entry button when that control is gone.
      const entry = { job: elements.jobSaveButton, submit: elements.submitButton, repeat: elements.repeatButton, deep: elements.fillButton,
        upload: elements.fillButton, archive: elements.fillButton }[previous];
      const target = [taskReturnFocus, entry, elements.fillButton, templatePicker?.trigger || elements.templateSelect].find(usableFocus);
      target?.focus?.();
      taskReturnFocus = null;
    }
  }

  function applySubmitConfirm(snapshot, tabId = currentTabId) {
    if (!snapshot) {
      submitConfirm = null;
      renderJobSave();
      return;
    }
    // An older answer from this page load is not news: it may predate a click or a cancel.
    if (submitSeen.tabId === tabId && submitSeen.epoch === snapshot.epoch && snapshot.version < submitSeen.version) return;
    submitSeen = { tabId, epoch: snapshot.epoch, version: snapshot.version };
    const next = snapshot.confirmId ? snapshot : null;
    if (!next && submitConfirm && snapshot.discarded === "page-changed") {
      toast("网页已经换成别的页面，刚才核对的内容已作废。请重新点「我已投递」。");
    }
    submitConfirm = next ? { ...next, tabId } : null;
    if (!next) submitLocalError = "";
    if (next?.fields) noteJob(next.fields, tabId);
    if (!next && snapshot.discarded === "page-changed") { jobSeen = null; renderJobSummary(); }
    renderJobSave();
  }

  function renderSubmitConfirm() {
    const job = submitConfirm;
    const phase = job?.phase || "idle";
    const noPage = currentTabId === null;
    const jobActive = JOB_ACTIVE.has(jobSave?.phase || "idle");
    elements.submitButton.hidden = SUBMIT_ACTIVE.has(phase) || jobActive;
    elements.submitButton.disabled = noPage || jobPending;
    elements.submitButton.title = noPage ? "当前网页没有连接填表助手，无法确认投递。" : "";

    elements.submitProgress.hidden = !(phase === "extracting" || phase === "assist" || phase === "querying" || phase === "confirming");
    if (phase === "extracting" || phase === "querying" || phase === "confirming") {
      elements.submitProgressText.textContent = phase === "confirming" ? "正在确认投递……"
        : phase === "querying" ? "正在查找对应的投递记录……" : "正在读取当前网页的岗位信息……";
      elements.submitProgressCount.textContent = "";
      elements.submitFragments.innerHTML = "";
      // Once the confirmation is on its way to the desktop it cannot be recalled.
      elements.submitStop.hidden = phase === "confirming";
    } else if (phase === "assist") {
      const count = job.assist?.count || 0;
      elements.submitProgressText.textContent = "正在识别岗位…";
      elements.submitProgressCount.textContent = `页面上的公司或岗位不好确定，已向桌面的 AI 发送 ${count} 段页面文字：`;
      elements.submitFragments.innerHTML = (job.assist?.lines || []).map((line) => `<li>${escapeHtml(line)}</li>`).join("");
      elements.submitStop.hidden = false;
    }

    const showForm = phase === "review";
    elements.submitForm.hidden = !showForm;
    if (showForm) {
      const key = `${job.confirmId}:${job.revision}`;
      if (submitFilled !== key) {
        submitFilled = key;
        submitLocalError = "";
        elements.submitCompany.removeAttribute?.("aria-invalid");
        elements.submitTitle.removeAttribute?.("aria-invalid");
        elements.submitCompany.value = job.fields?.company || "";
        elements.submitTitle.value = job.fields?.title || "";
      }
      // Always the page's redacted URL; the input is read-only and never read back.
      elements.submitUrl.value = job.fields?.sourceUrl || "";
      elements.submitUrl.title = job.fields?.sourceUrl || "";
      elements.submitNote.textContent = job.note || "";
      const error = job.error || submitLocalError;
      elements.submitError.hidden = !error;
      elements.submitError.textContent = error;
      elements.submitOpenAi.hidden = job.openView !== "settings-ai";
      elements.submitQuery.disabled = jobPending;
      elements.submitReviewCancel.disabled = jobPending;
      elements.submitCompany.disabled = jobPending;
      elements.submitTitle.disabled = jobPending;
    }

    elements.submitChoice.hidden = phase !== "choosing";
    if (phase === "choosing") {
      elements.submitCandidates.innerHTML = (job.candidates || []).map((candidate) =>
        `<button type="button" data-application-id="${escapeHtml(candidate.applicationId)}">${escapeHtml(candidate.label)}</button>`).join("");
      elements.submitCandidates.querySelectorAll?.("button").forEach((button) => { button.disabled = jobPending; });
      elements.submitBack.disabled = jobPending;
      elements.submitCancel.disabled = jobPending;
    }

    const showResult = Boolean(job?.result) && ["empty", "confirmed", "unavailable", "unknown", "failed"].includes(phase);
    elements.submitResult.hidden = !showResult;
    if (showResult) {
      elements.submitResult.className = `job-card is-${job.result.tone || "info"}`;
      elements.submitResultText.textContent = job.result.text || "";
      elements.submitResultHint.hidden = !job.result.hint;
      elements.submitResultHint.textContent = job.result.hint || "";
      elements.submitSave.hidden = phase !== "empty";
      elements.submitSave.disabled = jobPending;
      elements.submitResultBack.hidden = !SUBMIT_BACK_PHASES.has(phase);
      elements.submitResultBack.disabled = jobPending;
      elements.submitCopyId.hidden = !job.result.extensionId;
      elements.submitDismiss.textContent = phase === "empty" ? "取消" : "知道了";
    }
  }

  function renderJobSave() {
    const job = jobSave;
    const phase = job?.phase || "idle";
    const active = JOB_ACTIVE.has(phase);
    // A confirmation waiting for the user (or a "not saved yet" answer) owns this area: two
    // different questions are never open at once.
    elements.jobSaveButton.hidden = active || SUBMIT_ACTIVE.has(submitConfirm?.phase || "idle");
    // No page controller in this tab (an ordinary web page, a browser page, a page that has
    // not finished loading): the button is off and the reason is on screen, not just a tooltip.
    const noPage = currentTabId === null;
    elements.jobSaveButton.disabled = noPage || jobPending;
    elements.jobSaveButton.title = noPage ? "当前网页没有连接填表助手，无法保存岗位。" : "";
    elements.jobHint.hidden = !noPage || active;
    elements.jobSaveButton.textContent = "保存岗位";

    elements.jobProgress.hidden = !(phase === "extracting" || phase === "assist");
    if (phase === "extracting") {
      elements.jobProgressText.textContent = "正在读取当前网页的岗位信息…";
      elements.jobProgressCount.textContent = "";
      elements.jobFragments.innerHTML = "";
      elements.jobStop.textContent = "取消";
    } else if (phase === "assist") {
      const count = job.assist?.count || 0;
      elements.jobProgressText.textContent = "正在识别岗位…";
      elements.jobProgressCount.textContent = `页面上的公司或岗位不好确定，已向桌面的 AI 发送 ${count} 段页面文字：`;
      elements.jobFragments.innerHTML = (job.assist?.lines || []).map((line) => `<li>${escapeHtml(line)}</li>`).join("");
      elements.jobStop.textContent = "取消识别";
    }

    const showForm = phase === "review" || (phase === "saving" && !job?.candidates?.length);
    elements.jobForm.hidden = !showForm;
    if (showForm) {
      const key = `${job.draftId}:${job.revision}`;
      if (jobFilled !== key) {
        jobFilled = key;
        jobLocalError = "";
        // A new or re-recognised draft starts with no red borders left over from the last one.
        elements.jobCompany.removeAttribute?.("aria-invalid");
        elements.jobTitle.removeAttribute?.("aria-invalid");
        elements.jobCompany.value = job.fields?.company || "";
        elements.jobTitle.value = job.fields?.title || "";
        elements.jobLocation.value = job.fields?.location || "";
      }
      // Always the page's redacted URL; the input is read-only and never read back.
      elements.jobUrl.value = job.fields?.sourceUrl || "";
      elements.jobUrl.title = job.fields?.sourceUrl || "";
      elements.jobNote.textContent = job.note || "";
      const error = job.error || jobLocalError;
      elements.jobError.hidden = !error;
      elements.jobError.textContent = error;
      elements.jobOpenAi.hidden = job.openView !== "settings-ai";
      const saving = phase === "saving" || jobPending;
      elements.jobConfirm.disabled = saving;
      elements.jobConfirm.textContent = saving ? "正在保存…" : "确定保存";
      elements.jobCancel.disabled = saving;
      elements.jobReassist.disabled = saving;
      elements.jobCompany.disabled = saving;
      elements.jobTitle.disabled = saving;
      elements.jobLocation.disabled = saving;
    }

    const showChoice = phase === "choice" || (phase === "saving" && Boolean(job?.candidates?.length));
    elements.jobChoice.hidden = !showChoice;
    if (showChoice) {
      elements.jobCandidates.innerHTML = (job.candidates || []).map((candidate) =>
        `<button type="button" data-application-id="${escapeHtml(candidate.applicationId)}">关联已有：${escapeHtml(candidate.label)}</button>`).join("");
      const busy = phase === "saving" || jobPending;
      elements.jobCandidates.querySelectorAll?.("button").forEach((button) => { button.disabled = busy; });
      elements.jobNew.disabled = busy;
      elements.jobLater.disabled = busy;
    }

    elements.jobResult.hidden = phase !== "result" || !job?.result;
    if (phase === "result" && job?.result) {
      elements.jobResult.className = `job-card is-${job.result.tone || "info"}`;
      elements.jobResultText.textContent = job.result.text || "";
      elements.jobResultHint.hidden = !job.result.hint;
      elements.jobResultHint.textContent = job.result.hint || "";
      elements.jobAgain.hidden = !job.result.offerForce;
      elements.jobAgain.disabled = jobPending;
      elements.jobCopyId.hidden = !job.result.extensionId;
    }
    renderSubmitConfirm();
    renderTaskPanel();
  }

  // One request at a time from the panel; the page refuses a second write on its own too.
  // Cancelling is the exception: it has to reach the page while the draft is still waiting,
  // and once it succeeds the panel is free again even though the cancelled draft request
  // (which waits for the AI) has not returned yet.
  async function jobRequest(message, { interrupt = false } = {}) {
    if (jobPending && !interrupt) return null;
    const owner = !interrupt;
    const mine = owner ? ++jobOwner : 0;
    if (owner) jobPending = true;
    renderJobSave();
    const tabId = currentTabId;
    try {
      const result = await sendToPage(message);
      if (interrupt && result?.ok) {
        jobOwner += 1;
        jobPending = false;
      }
      // An answer for another tab's page must not draw over the tab that is in front now.
      if (result?.jobSave && tabId === currentTabId) applyJobSave(result.jobSave, tabId);
      if (result?.submitConfirm && tabId === currentTabId) applySubmitConfirm(result.submitConfirm, tabId);
      return result;
    } finally {
      if (owner && jobOwner === mine) jobPending = false;
      renderJobSave();
    }
  }

  // 保存到「我的信息」（#189）。候选、值和结果都是网页那边的快照；这里只记用户改过的勾选，
  // 没动过的跟着快照的默认走，所以用户在网页上又填了几项，新出现的项按默认勾选，已取消的不会被勾回去。
  let profileOffer = null;
  let profileChoices = new Map();
  let profileOfferKey = "";
  let profileSavePending = false;
  let profileRenderSig = "";
  const PROFILE_PREVIEW_CHARS = 80;
  const profileItems = () => !profileOffer ? [] : [
    ...profileOffer.filled.map((item) => ({ ...item, kind: "filled" })),
    ...profileOffer.pending.map((item) => ({ ...item, kind: "pending" })),
    ...profileOffer.conflicts.map((item) => ({ ...item, kind: "conflict" })),
    // #429：只在这个网站用的回答，存到桌面的网站回答。
    ...(profileOffer.site || []).map((item) => ({ ...item, kind: "site" }))
  ];
  const profileChecked = (item) => profileChoices.has(item.id) ? profileChoices.get(item.id) : Boolean(item.defaultSelected);

  function setProfileOffer(snapshot) {
    const key = snapshot ? `${currentTabId}:${snapshot.epoch}:${snapshot.version}` : "";
    if (key !== profileOfferKey) { profileChoices = new Map(); profileOfferKey = key; }
    profileOffer = snapshot || null;
    renderProfileOffer();
  }

  function profileRow(item) {
    const preview = (value) => value.length > PROFILE_PREVIEW_CHARS ? `${value.slice(0, PROFILE_PREVIEW_CHARS)}…` : value;
    const lines = [];
    if (item.kind === "conflict" || (item.kind === "site" && item.existing)) {
      lines.push(`<span class="profile-item__value" title="${escapeHtml(item.existing)}">桌面：${escapeHtml(preview(item.existing))}</span>`);
      lines.push(`<span class="profile-item__value" title="${escapeHtml(item.value)}">网页：${escapeHtml(preview(item.value))}</span>`);
    } else if (item.kind === "filled" || item.kind === "site") {
      lines.push(`<span class="profile-item__value" title="${escapeHtml(item.value)}">${escapeHtml(preview(item.value))}</span>`);
    }
    if (item.completes) lines.push('<em class="profile-item__tag">桌面里已有这个待补充项，会补上内容</em>');
    if (item.jobSpecific) lines.push('<em class="profile-item__tag">可能只适用于当前岗位，默认不勾选</em>');
    if (item.unreadable) lines.push('<em class="profile-item__tag">网页上已有内容但读不准，只保存字段名</em>');
    if (item.kind === "site" && item.existing) lines.push('<em class="profile-item__tag">这个网站记住的回答不同，勾选后才替换</em>');
    return `<label class="profile-item"><input type="checkbox" data-profile-id="${escapeHtml(item.id)}"${profileChecked(item) ? " checked" : ""}${profileSavePending || profileOffer?.saving ? " disabled" : ""}>`
      + `<span class="profile-item__body"><span class="profile-item__key">${escapeHtml(item.key)}</span>${lines.join("")}</span></label>`;
  }

  function renderProfileOffer() {
    const offer = profileOffer;
    elements.profileOffer.hidden = !offer;
    if (!offer) { profileRenderSig = ""; return; }
    const items = profileItems();
    const selected = items.filter(profileChecked);
    const busy = profileSavePending || Boolean(offer.saving);
    const result = offer.result;
    const completed = Boolean(result?.saved > 0);
    elements.profileOffer.classList.toggle("is-done", completed);
    const signature = JSON.stringify([offer, [...profileChoices], busy, desktopMode]);
    if (signature === profileRenderSig) return;
    profileRenderSig = signature;
    const filled = items.filter((item) => item.kind === "filled");
    const pending = items.filter((item) => item.kind === "pending");
    const conflicts = items.filter((item) => item.kind === "conflict");
    const site = items.filter((item) => item.kind === "site");
    const savedItems = Array.isArray(result?.savedItems) ? result.savedItems : [];
    const savedContent = savedItems.filter((item) => item.kind !== "pending");
    const savedQuestions = savedItems.length - savedContent.length;
    if (completed) {
      const only = savedContent.length === 1 && savedItems.length === 1 ? savedContent[0] : null;
      const value = only?.value?.length > 24 ? `${only.value.slice(0, 24)}…` : only?.value;
      elements.profileOfferText.textContent = only
        ? `已记住「${only.key}：${value}」`
        : savedContent.length
          ? `已记住 ${savedContent.length} 项内容${savedQuestions ? `，另记下 ${savedQuestions} 个问题` : ""}`
          : `已记下 ${savedQuestions || result.saved} 个问题`;
    } else {
      // 重点是「补充字段」：简历和「我的信息」里还没有的网页问题，可以存成桌面「我的信息」的补充字段。
      elements.profileOfferText.textContent = !items.length && result?.text ? result.text : filled.length && site.length
        ? `可以把 ${filled.length} 个答案加入补充字段，${site.length} 个记在这个网站`
        : filled.length
        ? `可以把 ${filled.length} 个答案加入补充字段`
        : site.length
        ? `可以把 ${site.length} 个答案记在这个网站`
        : conflicts.length
          ? "网页内容与补充字段里已有的内容不同"
          : `有 ${pending.length} 个问题可以加入补充字段`;
    }
    const offerCount = filled.length + pending.length + conflicts.length + site.length;
    elements.profileOfferCount.hidden = completed || !offerCount;
    elements.profileOfferCount.textContent = offerCount ? `${offerCount} 个问题` : "";
    elements.profileOfferIntro.hidden = completed || !items.length;
    elements.profileOfferIntro.textContent = filled.length
      ? "这些问题你的简历里还没有。保存到桌面「我的信息 · 补充字段」后，下次遇到相同问题会自动填写。"
      : site.length
        ? "这些题目问到这家公司。保存到桌面「网站回答」后，下次在这个网站遇到相同的题会自动填写。"
      : conflicts.length
        ? "桌面原内容会保留；只有你选中时才会替换。"
        : "这些问题你的简历里还没有。在网页填好答案后，这里会列出可以保存的内容；保存到桌面「我的信息 · 补充字段」后，下次遇到相同问题会自动填写。";
    elements.profileOfferResult.hidden = !result;
    if (result) {
      elements.profileOfferResult.className = `profile-result is-${result.kind}`;
      const savedSite = savedItems.filter((item) => item.kind === "site").length;
      const savedWhere = savedSite && savedSite === savedItems.length ? "已保存到桌面「网站回答」，下次在这个网站填写可以使用。"
        : savedSite ? "已保存到桌面「我的信息」和「网站回答」，下次填写可以使用。"
          : savedContent.length ? "已保存到桌面「我的信息」，下次填写可以使用。" : "已保存到桌面「我的信息」；补上答案后，下次填写可以使用。";
      elements.profileOfferResult.innerHTML = completed
        ? `<span>${escapeHtml(savedWhere)}</span>`
          + (result.kind === "partial" ? `<span>${escapeHtml(result.text)}</span>` : "")
          + (result.hint && (result.kind === "partial" || result.hint.includes("暂时没能重新读取")) ? `<span>${escapeHtml(result.hint)}</span>` : "")
          + (result.details?.length ? `<ul>${result.details.map((line) => `<li>${escapeHtml(line)}</li>`).join("")}</ul>` : "")
        : `<strong>${escapeHtml(result.text)}</strong>`
          + (result.hint ? `<span>${escapeHtml(result.hint)}</span>` : "")
        + (result.details?.length ? `<ul>${result.details.map((line) => `<li>${escapeHtml(line)}</li>`).join("")}</ul>` : "");
    }

    elements.profileOfferDetail.hidden = completed || !items.length;
    const focused = document.activeElement?.dataset?.profileId;
    const openMore = new Set(Array.from(elements.profileOfferGroups.querySelectorAll?.("details.profile-more[open]") || [])
      .map((detail) => detail.dataset.profileMore));
    const more = (kind, list, title, hint) => !list.length ? ""
      : `<details class="profile-more" data-profile-more="${kind}"${openMore.has(kind) ? " open" : ""}>`
        + `<summary>${title}</summary>`
        + `<p class="profile-group__hint">${hint}</p>`
        + `<div class="profile-items">${list.map(profileRow).join("")}</div></details>`;
    elements.profileOfferGroups.innerHTML = completed ? "" : [
      filled.length ? `<div class="profile-items profile-items--filled">${filled.map(profileRow).join("")}</div>` : "",
      site.length ? `<div class="profile-site"><p class="profile-site__title">${escapeHtml(offer.siteName ? `只在 ${offer.siteName} 使用` : "只在这个网站使用")}</p>`
        + `<p class="profile-group__hint">题目问到这家公司，换个网站不会用。</p>`
        + `<div class="profile-items">${site.map(profileRow).join("")}</div></div>` : "",
      more("pending", pending, filled.length
        ? `还有 ${pending.length} 个问题没填 · 稍后处理`
        : `查看这 ${pending.length} 个问题`, "只记下问题名称；在网页填好后，这里会自动出现可保存的答案。"),
      more("conflict", conflicts, `桌面已有 ${conflicts.length} 项不同内容`, "默认保留桌面原内容；勾选后才会用网页内容替换。")
    ].join("");
    if (focused) {
      Array.from(elements.profileOfferGroups.querySelectorAll?.("input[data-profile-id]") || [])
        .find((box) => box.dataset.profileId === focused)?.focus?.();
    }

    const notes = [...offer.notes.slice(0, 5), ...(offer.notes.length > 5 ? [`还有 ${offer.notes.length - 5} 项不能保存的字段。`] : []),
      ...(offer.same ? [`${offer.same} 项桌面里已经有相同内容，不会重复保存。`] : []),
      ...(offer.hidden ? [`还有 ${offer.hidden} 项没有列出。`] : [])];
    elements.profileOfferNotes.hidden = completed || !notes.length;
    elements.profileOfferNotes.innerHTML = notes.map(escapeHtml).join("<br>");

    elements.profileOfferSave.hidden = completed || !items.length || (!selected.length && !filled.length && !conflicts.length && !site.length);
    elements.profileOfferSkip.hidden = completed || !items.length;
    elements.profileOfferSave.textContent = busy ? "正在保存…" : !selected.length
      ? "选择要保存的内容"
      : selected.every((item) => item.kind === "pending")
        ? `记录这 ${selected.length} 个问题`
        : `记住这 ${selected.length} 项`;
    elements.profileOfferSave.disabled = busy || !selected.length || desktopMode !== "ready";
    elements.profileOfferSkip.disabled = busy;
    elements.profileOfferView.hidden = !completed;
    elements.profileOfferDismiss.hidden = !result;
    elements.profileOfferDismiss.textContent = completed
      ? result.kind === "partial" && items.length ? "查看未保存的项" : "完成"
      : "关闭提示";
  }

  // 一次点击就保存勾选的项，不再二次确认；写入由页面那边在点击时重新读网页和桌面后完成。
  async function saveProfileOffer() {
    if (!profileOffer || profileSavePending) return;
    const selected = profileItems().filter(profileChecked).map((item) => ({
      id: item.id, key: item.key, kind: item.kind, reviewedValue: item.value ?? "",
      ...(item.kind === "conflict" || (item.kind === "site" && item.existing) ? { replaceOf: item.existing } : {})
    }));
    if (!selected.length) return;
    profileSavePending = true;
    renderProfileOffer();
    let reply = null;
    try {
      reply = await sendToPage({ type: "RESUME_PANEL_OFFER", action: "profileAdd", version: profileOffer.version, selected });
    } finally {
      profileSavePending = false;
    }
    if (reply?.profileOffer) setProfileOffer(reply.profileOffer);
    else renderProfileOffer();
    // 版本已变化等提前返回仍会附上候选快照；错误不能被快照分支吞掉。
    if (reply?.error) toast(reply.error);
    else if (!reply?.profileOffer) toast("保存没有完成，候选还在，请稍后再试。");
    // 保存成功后侧栏也改读桌面的最新档案，下次填写和「简历字段」页看到的就是它。
    if (reply?.saved > 0) await loadStore();
    await pollStatus();
  }

  async function pollStatus() {
    // A poll asked for while one is running is not lost: it runs again once this one ends.
    if (statusPolling) { statusRepoll = true; return; }
    statusPolling = true;
    try {
      const epoch = tabEpoch;
      const tab = await activeTab();
      const nextTabId = tab?.id || null;
      const nextHost = hostOf(tab?.url);
      const nextAddress = addressOf(tab?.url);
      pageHostWithPort = hostWithPort(tab?.url);
      // Another tab, or another page in this tab (even on the same site): the job read before
      // is not this page's.
      if (jobSeen && (jobSeen.tabId !== nextTabId || jobSeen.address !== nextAddress)) jobSeen = null;
      pageHost = nextHost;
      if (nextTabId !== currentTabId || nextAddress !== pageAddress) elements.storeReviewPrompt.hidden = true;
      pageAddress = nextAddress;
      if (nextTabId !== currentTabId) {
        elements.fillResult.hidden = true;
        elements.fillResult.textContent = "";
        deepOfferProminent = false;
        renderDeepGuideHint();
        jobSave = null;
        jobFilled = "";
        jobLocalError = "";
        submitConfirm = null;
        submitSeen = { tabId: null, epoch: "", version: 0 };
        // A request still waiting on the tab we left must not keep this tab's button locked,
        // and its answer is dropped by the tab check in jobRequest.
        jobOwner += 1;
        jobPending = false;
        clearTargetState();
        clearRepeat();
        clearDeep();
        clearUpload();
        resetFillArchive();
        profileOfferKey = "";
        setProfileOffer(null);
      }
      currentTabId = nextTabId;
      const polledTabId = currentTabId;
      const polledJobOwner = jobOwner;
      const response = await sendToPage({ type: "RESUME_PANEL_STATUS" }, polledTabId);
      // The tab in front may have changed while the page was answering. That answer is about
      // the tab we left and must not be drawn over the new one. The epoch also catches a
      // switch away and back (A → B → A) that the front-tab check alone cannot see.
      const front = await activeTab();
      if ((front?.id || null) !== polledTabId || epoch !== tabEpoch) { statusRepoll = true; return; }
      const connected = Boolean(response?.ready);
      pageChecked = true;
      pageConnected = connected;
      renderPageCard();
      renderJobSummary();
      const prevOpenView = lastPageStatus?.openView;
      if (!connected) currentTabId = null;
      lastPageStatus = connected ? response : null;
      if (!connected || response.busy) elements.storeReviewPrompt.hidden = true;
      updateFillAvailability(lastPageStatus);
      renderJobAssist(connected ? response.jobAssist : null);
      // Applied even while a click is waiting: recognition progress only arrives this way.
      // Older snapshots of the same draft are dropped by their version.
      if (jobOwner === polledJobOwner) {
        applyJobSave(connected ? response.jobSave : null, currentTabId);
        applySubmitConfirm(connected ? response.submitConfirm : null, currentTabId);
      } else {
        // A user action produced a newer draft while this poll was in flight. Ask again rather
        // than letting the old response clear or resurrect the newer state.
        statusRepoll = true;
      }
      repeatView = connected ? normalizeRepeat(response.repeat) : null;
      renderRepeat();
      deepView = connected ? normalizeDeep(response.deep) : null;
      // 页面问的卡片跟着页面走：询问没了就收起，新的询问（编号变了）照样弹出；侧栏自己打开的卡片不被询问顶掉。
      deepAskId = connected && response.deepAsk === true && typeof response.deepAskId === "string" && /^[\w-]{1,64}$/.test(response.deepAskId)
        ? response.deepAskId : "";
      if (!connected || (deepCardFrom === "ask" && !deepAskId)) deepCardFrom = null;
      else if (!deepCardFrom && deepAskId && deepAskId !== deepAskSkipped) deepCardFrom = "ask";
      recipeView = connected ? normalizeRecipe(response.recipe) : null;
      setUploadView(connected ? normalizeUpload(response.upload) : null, polledTabId);
      if (connected && response.openView === "settings-ai" && prevOpenView !== "settings-ai") {
        aiHintDismissed = false;
        aiUnconfigured = true;
      }
      if (connected && response.status) {
        elements.fillResult.hidden = false;
        elements.fillResult.textContent = response.status;
        elements.fillResult.classList.toggle("is-error", response.statusKind === "error");
        if (response.openView === "settings-ai" && selectedView !== "mail") {
          elements.desktopConnection.hidden = false;
          elements.desktopConnectionText.textContent = response.status;
          elements.desktopConnectionAction.textContent = "打开桌面 AI 设置";
          elements.desktopConnectionAction.dataset.kind = "settings-ai";
        }
      }
      renderAiConfigHint();
      renderDeep();
      deepOfferProminent = Boolean(
        connected && !response.busy && !elements.fillResult.hidden && response.deepOffer === "prominent",
      );
      renderDeepGuideHint();
      // The AI-settings hint belongs to the fill that raised it. Once the page stops
      // reporting it (a new fill started, or another tab), go back to the desktop state.
      if (response?.openView !== "settings-ai" && elements.desktopConnectionAction.dataset.kind === "settings-ai") {
        renderDesktopMode();
      }
      if (connected) {
        // While a save is on its way its own answer is the newest word; an older poll must not redraw over it.
        if (!profileSavePending) setProfileOffer(response.profileOffer || null);
        applyFillArchive(response.fillArchive || null, polledTabId);
        elements.desktopStatus.hidden = !response.desktopStatus;
        elements.desktopStatus.textContent = response.desktopStatus || "";
        elements.diagnostics.hidden = !response.diagnostics;
        if (elements.diagnosticsText.value !== (response.diagnostics || "")) {
          elements.diagnosticsText.value = response.diagnostics || "";
        }
      } else {
        setProfileOffer(null);
        resetFillArchive();
        elements.desktopStatus.hidden = true;
        elements.diagnostics.hidden = true;
      }
      if (connected && response.storeReviewDue && !response.busy && !reviewDecided) {
        const decided = await self.ResumeProStoreReview.present(chrome.storage.local, navigator.locks, async () => {
          const latest = await sendToPage({ type: "RESUME_PANEL_STATUS" }, polledTabId);
          const tab = await activeTab();
          if (!latest?.ready || !latest.storeReviewDue || latest.busy || latest.fillArchive?.phase === "offer" ||
              tab?.id !== polledTabId || addressOf(tab?.url) !== nextAddress || tabEpoch !== epoch ||
              document.hidden || selectedView !== "fill" || elements.fillHome.inert ||
              elements.fillResult.hidden || !elements.taskPanel.hidden) return false;
          const prompt = elements.storeReviewPrompt;
          prompt.hidden = false;
          // 已滚出视口或被其他面板遮挡时，下次轮询仍可展示。
          const rect = prompt.getBoundingClientRect();
          const x = rect.left + rect.width / 2;
          const y = rect.top + rect.height / 2;
          if (prompt.contains(document.elementFromPoint(x, y))) return true;
          prompt.hidden = true;
          return false;
        }).catch(() => {
          elements.storeReviewPrompt.hidden = true;
          return false;
        });
        if (decided) reviewDecided = true;
      }
      await refreshTarget();
    } finally {
      statusPolling = false;
      if (statusRepoll) {
        statusRepoll = false;
        pollStatus().catch(() => {});
      }
    }
    // While 辅助新增 or 深度分析 runs, follow it more closely than the idle interval.
    clearTimeout(repeatPollTimer);
    if ((repeatView && REPEAT_ACTIVE.includes(repeatView.phase)) || (deepView && DEEP_ACTIVE.includes(deepView.phase))) {
      repeatPollTimer = setTimeout(() => { pollStatus().catch(() => {}); }, 500);
    }
  }

  async function loadStore({ periodic = false } = {}) {
    const sequence = ++storeReadSequence;
    let result;
    try {
      result = await chrome.runtime.sendMessage({ type: "DESKTOP_RESUME_READ" });
    } catch {
      result = null;
    }
    if (sequence !== storeReadSequence) return;
    // A periodic refresh looks for new data, not connection health. A transient native
    // messaging failure must not erase the fields the user is currently browsing.
    if (periodic && result?.status !== "ok" && storeLoaded) return;
    const nextMode = result?.status === "ok" ? "ready" : result?.status || "unavailable";
    const nextStore = result?.status === "ok" ? self.ResumeProResumeData.normalize(result.data) : null;
    const nextSnapshot = JSON.stringify(nextStore);
    const changed = !storeLoaded || desktopMode !== nextMode || storeSnapshot !== nextSnapshot;
    desktopMode = nextMode;
    currentStore = nextStore;
    storeSnapshot = nextSnapshot;
    storeLoaded = true;
    desktopVersion = result?.status === "ok" && typeof result.desktopVersion === "string" ? result.desktopVersion : "";
    if (result?.status === "ok" && "aiUnconfigured" in result) {
      if (result.aiUnconfigured === false) aiHintDismissed = false;
      aiUnconfigured = result.aiUnconfigured === true && !aiHintDismissed;
    }
    renderUpdateReminder();
    renderAiConfigHint();
    if (changed) renderFromStore();
    if (nextStore) templateEditor?.observe(nextStore).catch(() => {});
  }

  // 模板字段编辑（#273）：编辑的是桌面里的当前模板；打开前先重读一次，从最新内容起草。
  // 编辑面板盖住所有视图，期间视图切换与下面的页面都够不着。
  const templateEditor = self.ResumeProTemplateEditor && self.ResumeProTemplateFields
    ? self.ResumeProTemplateEditor.create({
      doc: document,
      fields: self.ResumeProTemplateFields,
      profileApi: self.ResumeProProfile,
      send: (message) => chrome.runtime.sendMessage(message),
      reload: async () => { await loadStore(); return currentStore; },
      groupIcon,
      toast,
      onOpenChange: (open) => {
        for (const node of [document.querySelector(".dock-tabs"), document.getElementById("fill-view"), document.getElementById("fields-view"), document.getElementById("mail-view")]) {
          if (node) node.inert = open;
        }
      }
    })
    : null;

  async function openTemplateEditor() {
    if (!templateEditor || templateEditor.isOpen()) return;
    await loadStore();
    if (desktopMode !== "ready" || !selectedTemplate()) {
      toast(desktopMode === "ready" ? "桌面里还没有当前模板，无法编辑字段。" : "桌面暂时连不上，无法编辑字段。");
      return;
    }
    await templateEditor.open(currentStore);
  }

  const tabButtons = Array.from(document.querySelectorAll(".dock-tabs button"));
  // Switching views never touches the page's text box or an open flow; each view keeps its scroll.
  function selectTab(tab) {
    selectedView = tab;
    document.body?.setAttribute?.("data-active-view", tab);
    tabButtons.forEach((item) => {
      item.setAttribute("aria-selected", String(item.dataset.tab === tab));
      item.tabIndex = item.dataset.tab === tab ? 0 : -1;
    });
    document.querySelectorAll(".dock-view").forEach((view) => { view.hidden = view.dataset.view !== tab; });
    self.ResumeProSidepanelMailHint?.onTabSelected?.(tab);
    // Coming to 简历字段 shows the groups folded, unless a search is narrowing them.
    if (tab === "fields" && !elements.fieldSearch.value.trim()) {
      elements.fieldGroups.querySelectorAll?.(".field-group").forEach((group) => { group.open = false; });
    }
    renderDesktopMode();
  }
  tabButtons.forEach((button, index) => {
    button.addEventListener("click", () => selectTab(button.dataset.tab));
    button.addEventListener("keydown", (event) => {
      const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: tabButtons.length - 1 }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      const target = tabButtons[(next + tabButtons.length) % tabButtons.length];
      selectTab(target.dataset.tab);
      target.focus();
    });
  });
  // 填写指引 starts open; once folded (or reopened) it stays that way for this browser profile.
  // A per-viewer convenience only: if storage is unavailable it simply starts open.
  const GUIDE_KEY = "sidepanelGuideFolded";
  const guideToggle = document.getElementById("guide-toggle");
  const guideBody = document.getElementById("guide-body");
  function setGuideFolded(folded) {
    guideBody.hidden = folded;
    guideToggle.setAttribute?.("aria-expanded", String(!folded));
    const label = folded ? "展开填写指引" : "收起填写指引";
    guideToggle.setAttribute?.("aria-label", label);
    guideToggle.title = label;
  }
  try { setGuideFolded(self.localStorage?.getItem(GUIDE_KEY) === "1"); } catch { setGuideFolded(false); }
  guideToggle.addEventListener("click", () => {
    const folded = !guideBody.hidden;
    setGuideFolded(folded);
    try { self.localStorage?.setItem(GUIDE_KEY, folded ? "1" : "0"); } catch {}
  });
  elements.taskExit.addEventListener("click", () => {
    if (taskExitTarget && !taskExitTarget.disabled && !taskExitTarget.hidden) taskExitTarget.click?.();
  });
  elements.fieldSearch.addEventListener("input", () => filterFields());
  elements.fieldGroups.addEventListener("toggle", (event) => {
    if (event.target.matches?.(".field-group") && event.target.open && !elements.fieldSearch.value) {
      elements.fieldGroups.querySelectorAll(".field-group").forEach((group) => { if (group !== event.target) group.open = false; });
    }
  }, true);
  elements.fieldsManage.addEventListener("click", () => { openTemplateEditor().catch(() => toast("无法打开字段编辑。")); });
  elements.templateSelect.addEventListener("change", async () => {
    const templateId = elements.templateSelect.value;
    // A plan made for the old template must not run with the new one.
    await sendToPage({ type: "RESUME_PANEL_REPEAT", action: "invalidate" }).catch(() => {});
    const result = await chrome.runtime.sendMessage({ type: "DESKTOP_RESUME_UPDATE", op: "setActiveTemplate", templateId });
    await loadStore();
    toast(result?.status === "missing_template" ? "这个模板在桌面里已经删掉了" : result?.status === "ok" ? "当前模板已切换。" : "桌面暂时无法切换模板。");
  });
  elements.copyDiagnostics.addEventListener("click", async () => {
    toast(await copyFieldValue(elements.diagnosticsText.value)
      ? "填写诊断已复制，可以粘贴到反馈里。"
      : "复制失败，请手动选中诊断文字复制。");
  });
  elements.fillButton.addEventListener("click", async () => {
    elements.fillResult.hidden = true;
    const result = await sendToPage({ type: "RESUME_PANEL_FILL" });
    if (!result?.ok) toast(result?.error || "无法开始填写。");
    await pollStatus();
  });
  elements.repeatButton.addEventListener("click", () => {
    if (elements.repeatButton.disabled) return;
    repeatAction("start").catch(() => toast("无法开始辅助新增。"));
  });
  elements.repeatConfirm.addEventListener("click", () => { repeatAction("confirm").catch(() => {}); });
  elements.repeatCancel.addEventListener("click", () => { repeatAction("cancel").catch(() => {}); });
  elements.repeatStop.addEventListener("click", () => { repeatAction("stop").catch(() => {}); });
  elements.repeatDismiss.addEventListener("click", () => { repeatAction("dismiss").catch(() => {}); });
  elements.recipeReanalyze.addEventListener("click", () => {
    if (elements.recipeReanalyze.disabled) return;
    startDeep().catch(() => toast("无法开始深度分析。"));
  });
  elements.recipeDelete.addEventListener("click", () => { deleteRecipe().catch(() => toast("没能忘掉本站填法，请稍后再试。")); });
  elements.deepConsentConfirm.addEventListener("click", () => { confirmDeepConsent().catch(() => toast("无法开始深度分析。")); });
  elements.deepConsentCancel.addEventListener("click", () => { declineDeepConsent().catch(() => toast("没能记住你的选择，请重试。")); });
  elements.deepStop.addEventListener("click", () => { deepAction("stop").catch(() => {}); });
  elements.deepConfirm.addEventListener("click", () => { deepAction("confirm").catch(() => toast("操作未完成，请重试。")); });
  elements.deepCancel.addEventListener("click", () => { deepAction("cancel").catch(() => {}); });
  // 重新分析：页面按上一次的同一种重来（自动接着做的仍只填空着的题）。没同意过时页面回 consent_required，卡片会打开。
  elements.deepRetry.addEventListener("click", () => { deepAction("retry").catch(() => toast("无法开始深度分析。")); });
  elements.deepDismiss.addEventListener("click", () => { deepAction("dismiss").catch(() => {}); });
  elements.uploadConfirm.addEventListener("click", () => { uploadAction("confirm").catch(() => toast("没能开始上传，请重试。")); });
  elements.uploadFill.addEventListener("click", () => { uploadAction("fill").catch(() => toast("无法开始填写。")); });
  elements.uploadCancel.addEventListener("click", () => { uploadAction("cancel").catch(() => {}); });
  elements.uploadResultDismiss.addEventListener("click", () => { uploadAction("dismiss").catch(() => {}); });
  elements.uploadRows.addEventListener("change", (event) => {
    const select = event.target?.closest?.("select[data-upload-slot]");
    if (!select) return;
    uploadChoices.set(select.dataset.uploadSlot, select.value);
    renderUpload();
  });
  for (const node of [elements.uploadRows, elements.uploadResult]) {
    node.addEventListener("click", (event) => {
      if (!event.target?.closest?.("[data-upload-open], #upload-result-open")) return;
      desktopAction("resume").catch(() => toast("桌面程序暂时无法打开，请检查连接。"));
    });
  }
  elements.cancelButton.addEventListener("click", async () => {
    const result = await sendToPage({ type: "RESUME_PANEL_CANCEL" });
    if (!result?.ok) toast(result?.error || "当前无法取消。");
    await pollStatus();
  });
  document.querySelectorAll("[data-offer]").forEach((button) => button.addEventListener("click", async () => {
    const action = button.dataset.offer;
    if (action === "profileAdd") { await saveProfileOffer(); return; }
    const result = await sendToPage({ type: "RESUME_PANEL_OFFER", action });
    if (!result?.ok) toast(result?.error || "操作未完成，请查看网页。");
    else setProfileOffer("profileOffer" in result ? result.profileOffer : null);
    await pollStatus();
  }));
  elements.profileOfferGroups.addEventListener("change", (event) => {
    const box = event.target?.closest?.("input[data-profile-id]");
    if (!box) return;
    profileChoices.set(box.dataset.profileId, Boolean(box.checked));
    renderProfileOffer();
  });
  elements.profileOfferGroups.addEventListener("click", (event) => {
    const toggle = event.target?.closest?.("button[data-profile-group]");
    if (!toggle) return;
    const list = profileItems().filter((item) => item.kind === toggle.dataset.profileGroup);
    const allChecked = list.every(profileChecked);
    list.forEach((item) => profileChoices.set(item.id, !allChecked));
    renderProfileOffer();
  });
  elements.profileOfferView.addEventListener("click", async () => {
    const result = await chrome.runtime.sendMessage({ type: "DESKTOP_OPEN_VIEW", view: "resume" }).catch(() => null);
    if (result?.status !== "ok") toast("桌面程序暂时无法打开，请检查连接。");
  });
  elements.fillOfferActions.addEventListener("click", (event) => {
    const button = event.target.closest?.("[data-archive]");
    if (!button || button.disabled) return;
    archiveAction(button.dataset.archive).catch(() => toast("操作未完成，请稍后再试。"));
  });
  elements.fillOfferCandidates.addEventListener("click", (event) => {
    const button = event.target.closest?.("[data-application-id]");
    if (!button || button.disabled || fillArchive?.phase !== "choosing") return;
    archiveAction("choose", { applicationId: button.dataset.applicationId }).catch(() => toast("操作未完成，请稍后再试。"));
  });
  elements.queueToggle.addEventListener("click", () => {
    const open = elements.queueBody.hidden;
    setQueueOpen(open);
    if (!open) queueFocus = "";
    if (open) refreshQueue().catch(() => {});
    else renderQueue();
  });
  elements.queueList.addEventListener("click", (event) => {
    const button = event.target.closest?.("[data-queue-action]");
    if (!button) return;
    queueAction(button).catch(() => toast("操作未完成，请稍后再试。"));
  });
  // What is typed into an id box is kept as it is typed: the list is redrawn whenever the
  // queue changes (a snapshot chunk, another window), and that must not empty the box.
  elements.queueList.addEventListener("input", (event) => {
    const key = event.target?.dataset?.key;
    if (!key || !event.target.classList?.contains("queue-id")) return;
    const open = queueUi.get(key);
    if (open) queueUi.set(key, { ...open, typed: String(event.target.value || "") });
  });
  // Every field row goes through here. The row body is the quick path (the
  // page decides: an empty box gets the field, a filled one asks for an explicit button);
  // 添加 / 替换 / 删除 name the operation, and the page refuses one that would change nothing.
  async function fieldAction(event) {
    const button = event.target.closest?.("button[data-chip-id]");
    if (!button || button.disabled) return;
    const mode = button.dataset.action || "fill";
    const field = visibleFields(groupedFields()).find((item) => item.chipId === button.dataset.chipId);
    if (!field) { toast("字段已变化，请刷新侧栏后重试。"); return; }
    const result = await sendToPage({ type: "RESUME_PANEL_FIELD", chipId: field.chipId, value: field.value, mode, chips: panelChips() });
    if (result?.needsCopy) {
      // Only a non-text control that refused the write gets here; the toast says what was copied.
      const copied = await copyFieldValue(field.value);
      toast(copied ? `${result.message}字段内容已复制。` : "复制失败，请在桌面核对字段内容。");
    } else {
      toast(result?.message || result?.error || "字段操作未完成。");
    }
    await refreshTarget().catch(() => {});
  }
  elements.fieldGroups.addEventListener("click", fieldAction);
  chrome.runtime.onMessage?.addListener((message, sender) => {
    if (message?.type === "RESUME_TARGET_CHANGED" && sender?.id === chrome.runtime.id
      && currentTabId !== null && sender.tab?.id === currentTabId) {
      refreshTarget().catch(() => {});
    }
    return false;
  });
  elements.jobSaveButton.addEventListener("click", async () => {
    const result = await jobRequest({ type: "RESUME_PANEL_SAVE_DRAFT" });
    if (result && !result.ok) toast(result.error || "无法读取当前网页的岗位信息。");
  });
  // --- 确认已投递: all of it in the panel, nothing on the job site is touched -------------
  // The page answers a start or a choice only when the desktop has; its progress ("正在查找…",
  // "正在确认投递…") is already in its snapshot, so fetch that now instead of at the next tick.
  async function submitRequest(message) {
    const request = jobRequest(message);
    pollStatus().catch(() => {});
    return request;
  }
  elements.submitButton.addEventListener("click", async () => {
    const result = await submitRequest({ type: "RESUME_PANEL_SUBMIT_START" });
    if (result && !result.ok) toast(result.error || "没能开始确认投递，请稍后再试。");
  });
  // `scope: "assist"` only stops the AI and returns to the (still open) review form — the
  // same distinction "取消识别" vs "取消" makes for saving a job. Anything else ends the
  // whole attempt: nothing is queried, confirmed or saved.
  async function cancelSubmitConfirm(scope, interrupt = false) {
    if (!submitConfirm?.confirmId) return;
    const dismissing = ["confirmed", "unavailable", "unknown", "failed"].includes(submitConfirm.phase);
    const result = await jobRequest(
      { type: "RESUME_PANEL_SUBMIT_CANCEL", confirmId: submitConfirm.confirmId, scope }, { interrupt }
    );
    if (result?.ok && scope === "assist") toast("已取消，请核对后再查找。");
    else if (result?.ok && !dismissing) toast("已取消，桌面上没有任何变化。");
    else if (result && !result.ok) toast(result.error || "当前无法取消。");
  }
  // Waiting for the desktop: this has to get through while the lookup is still pending.
  elements.submitStop.addEventListener("click", () => cancelSubmitConfirm("assist", true));
  elements.submitReviewCancel.addEventListener("click", () => cancelSubmitConfirm("draft"));
  elements.submitCancel.addEventListener("click", () => cancelSubmitConfirm("draft"));
  elements.submitDismiss.addEventListener("click", () => cancelSubmitConfirm("draft"));
  elements.submitForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!submitConfirm?.confirmId || submitConfirm.phase !== "review") return;
    const company = elements.submitCompany.value.trim();
    const title = elements.submitTitle.value.trim();
    elements.submitCompany.setAttribute?.("aria-invalid", String(!company));
    elements.submitTitle.setAttribute?.("aria-invalid", String(!title));
    if (!company || !title) {
      const missing = [!company && "公司名称", !title && "岗位名称"].filter(Boolean).join("和");
      submitLocalError = `请补全${missing}后再查找。`;
      elements.submitError.hidden = false;
      elements.submitError.textContent = submitLocalError;
      (company ? elements.submitTitle : elements.submitCompany).focus?.();
      return;
    }
    submitLocalError = "";
    renderJobSave();
    const result = await submitRequest({ type: "RESUME_PANEL_SUBMIT_QUERY", confirmId: submitConfirm.confirmId, company, title });
    if (result && !result.ok && !result.missing) toast(result.error || "没能查到对应的投递记录，请稍后再试。");
  });
  // Editing a required field clears only that field's red border, mirroring job-save's inputs.
  const requiredSubmitInputs = [[elements.submitCompany, "公司名称"], [elements.submitTitle, "岗位名称"]];
  for (const [input] of requiredSubmitInputs) {
    input.addEventListener("input", () => {
      input.removeAttribute?.("aria-invalid");
      if (!submitLocalError) return;
      const missing = requiredSubmitInputs
        .filter(([other]) => other.getAttribute?.("aria-invalid") === "true")
        .map(([, label]) => label);
      submitLocalError = missing.length ? `请补全${missing.join("和")}后再查找。` : "";
      renderJobSave();
    });
  }
  elements.submitCandidates.addEventListener("click", async (event) => {
    const button = event.target.closest?.("[data-application-id]");
    if (!button || button.disabled || !submitConfirm?.confirmId) return;
    const result = await submitRequest({
      type: "RESUME_PANEL_SUBMIT_CHOICE", confirmId: submitConfirm.confirmId, applicationId: button.dataset.applicationId
    });
    if (result && !result.ok) toast(result.error || "没能确认投递，请稍后再试。");
  });
  async function backToSubmitReview() {
    if (!submitConfirm?.confirmId) return;
    const result = await jobRequest({ type: "RESUME_PANEL_SUBMIT_BACK", confirmId: submitConfirm.confirmId });
    if (result && !result.ok) toast(result.error || "现在无法返回修改。");
  }
  elements.submitBack.addEventListener("click", backToSubmitReview);
  elements.submitResultBack.addEventListener("click", backToSubmitReview);
  elements.submitSave.addEventListener("click", async () => {
    if (!submitConfirm?.confirmId) return;
    const result = await jobRequest({ type: "RESUME_PANEL_SUBMIT_SAVE", confirmId: submitConfirm.confirmId });
    if (result && !result.ok) toast(result.error || "无法读取当前网页的岗位信息。");
  });
  elements.submitOpenAi.addEventListener("click", () => desktopAction("settings-ai").catch(() => toast("当前操作不可用。")));
  elements.submitCopyId.addEventListener("click", async () => {
    toast(await copyFieldValue(chrome.runtime.id) ? "扩展 ID 已复制，请在桌面设置中粘贴。" : "复制失败。");
  });
  elements.jobStop.addEventListener("click", async () => {
    if (!jobSave?.draftId) return;
    // Before the AI is asked there is nothing to fall back to, so this ends the draft.
    const scope = jobSave.phase === "assist" ? "assist" : "draft";
    const result = await jobRequest({ type: "RESUME_PANEL_SAVE_CANCEL", draftId: jobSave.draftId, scope }, { interrupt: true });
    if (result && !result.ok) toast(result.error || "当前无法取消。");
    else if (result && scope === "assist") toast("已取消识别，请手动补全后再保存。");
  });
  elements.jobForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!jobSave?.draftId || jobSave.phase !== "review") return;
    const company = elements.jobCompany.value.trim();
    const title = elements.jobTitle.value.trim();
    const location = elements.jobLocation.value.trim();
    elements.jobCompany.setAttribute?.("aria-invalid", String(!company));
    elements.jobTitle.setAttribute?.("aria-invalid", String(!title));
    if (!company || !title) {
      const missing = [!company && "公司名称", !title && "岗位名称"].filter(Boolean).join("和");
      jobLocalError = `请补全${missing}后再保存。`;
      elements.jobError.hidden = false;
      elements.jobError.textContent = jobLocalError;
      (company ? elements.jobTitle : elements.jobCompany).focus?.();
      return;
    }
    jobLocalError = "";
    renderJobSave();
    const result = await jobRequest({ type: "RESUME_PANEL_SAVE_CONFIRM", draftId: jobSave.draftId, company, title, location });
    if (result && !result.ok && !result.missing) toast(result.error || "这次没能保存，请稍后再试。");
  });
  // Editing a required field clears only that field's red border. The prompt keeps naming
  // whichever field is still empty, and the next submit judges both again.
  const requiredJobInputs = [[elements.jobCompany, "公司名称"], [elements.jobTitle, "岗位名称"]];
  for (const [input] of requiredJobInputs) {
    input.addEventListener("input", () => {
      input.removeAttribute?.("aria-invalid");
      if (!jobLocalError) return;
      const missing = requiredJobInputs
        .filter(([other]) => other.getAttribute?.("aria-invalid") === "true")
        .map(([, label]) => label);
      jobLocalError = missing.length ? `请补全${missing.join("和")}后再保存。` : "";
      renderJobSave();
    });
  }
  elements.jobCancel.addEventListener("click", async () => {
    if (!jobSave?.draftId) return;
    const result = await jobRequest({ type: "RESUME_PANEL_SAVE_CANCEL", draftId: jobSave.draftId, scope: "draft" });
    if (result?.ok) toast("已取消，这次没有保存。");
    else if (result) toast(result.error || "当前无法取消。");
  });
  elements.jobReassist.addEventListener("click", async () => {
    if (!jobSave?.draftId || jobSave.phase !== "review") return;
    // What is in the boxes now goes along, so a failed or cancelled recognition gives it back.
    const result = await jobRequest({
      type: "RESUME_PANEL_SAVE_REASSIST", draftId: jobSave.draftId,
      company: elements.jobCompany.value.trim(), title: elements.jobTitle.value.trim(),
      location: elements.jobLocation.value.trim()
    });
    if (result && !result.ok) toast(result.error || "暂时无法重新识别。");
  });
  elements.jobOpenAi.addEventListener("click", () => desktopAction("settings-ai").catch(() => toast("当前操作不可用。")));
  elements.jobCandidates.addEventListener("click", async (event) => {
    const button = event.target.closest?.("[data-application-id]");
    if (!button || !jobSave?.draftId) return;
    const result = await jobRequest({ type: "RESUME_PANEL_SAVE_CHOICE", draftId: jobSave.draftId, action: "existing", applicationId: button.dataset.applicationId });
    if (result && !result.ok) toast(result.error || "操作未完成。");
  });
  elements.jobNew.addEventListener("click", async () => {
    if (!jobSave?.draftId) return;
    const result = await jobRequest({ type: "RESUME_PANEL_SAVE_CHOICE", draftId: jobSave.draftId, action: "new" });
    if (result && !result.ok) toast(result.error || "操作未完成。");
  });
  elements.jobLater.addEventListener("click", async () => {
    if (!jobSave?.draftId) return;
    const result = await jobRequest({ type: "RESUME_PANEL_SAVE_CHOICE", draftId: jobSave.draftId, action: "later" });
    if (result && !result.ok) toast(result.error || "操作未完成。");
  });
  elements.jobAgain.addEventListener("click", async () => {
    if (!jobSave?.draftId) return;
    const result = await jobRequest({ type: "RESUME_PANEL_SAVE_CONFIRM", draftId: jobSave.draftId, force: true });
    if (result && !result.ok) toast(result.error || "这次没能保存，请稍后再试。");
  });
  elements.jobCopyId.addEventListener("click", async () => {
    toast(await copyFieldValue(chrome.runtime.id) ? "扩展 ID 已复制，请在桌面设置中粘贴。" : "复制失败。");
  });
  elements.jobDismiss.addEventListener("click", async () => {
    if (!jobSave?.draftId) return;
    await jobRequest({ type: "RESUME_PANEL_SAVE_CANCEL", draftId: jobSave.draftId, scope: "draft" });
  });
  elements.jobAssistCancel.addEventListener("click", async () => {
    const result = await sendToPage({ type: "RESUME_PANEL_ADVANCED", action: "cancel-assist" });
    toast(result?.ok ? "已取消识别，请在网页表单里手动补全。" : result?.error || "无法取消识别。");
    await pollStatus().catch(() => {});
  });
  async function desktopAction(kind = "home") {
    if (kind === "download") {
      await chrome.tabs.create({ url: self.ResumeProResumeData.DOWNLOAD_URL });
      return;
    }
    if (kind === "pair") {
      await copyFieldValue(chrome.runtime.id);
      toast("扩展 ID 已复制，请在桌面设置中粘贴。");
      return;
    }
    if (kind === "retry") { await loadStore(); return; }
    const result = await chrome.runtime.sendMessage({ type: "DESKTOP_OPEN_VIEW", view: kind === "resume" ? "resume" : kind === "settings-ai" ? "settings-ai" : "home" });
    if (result?.status !== "ok") toast("桌面程序暂时无法打开，请检查连接。");
    else {
      if (kind === "settings-ai") {
        aiHintDismissed = true;
        aiUnconfigured = false;
        aiUnconfiguredChanged = true;
        renderAiConfigHint();
      }
      await loadStore();
    }
  }
  elements.desktopConnectionAction.addEventListener("click", () => desktopAction(elements.desktopConnectionAction.dataset.kind).catch(() => toast("当前操作不可用。")));
  elements.aiConfigHintAction?.addEventListener("click", () => desktopAction("settings-ai").catch(() => toast("当前操作不可用。")));
  elements.deepGuideDismiss?.addEventListener("click", () => {
    deepGuideDismissed = true;
    renderDeepGuideHint();
    try {
      if (typeof localStorage !== "undefined") localStorage.setItem(DEEP_HINT_DISMISSED_KEY, "1");
    } catch {}
  });
  async function openStoreReview() {
    const reply = await chrome.runtime.sendMessage({ type: "STORE_REVIEW_OPEN" }).catch(() => null);
    if (!reply?.opened) {
      toast("打不开 Chrome 应用商店评价页，请稍后再试。");
      return;
    }
    reviewDecided = true;
    elements.storeReviewPrompt.hidden = true;
    if (!reply.saved) toast("已打开商店，本次评价偏好未能保存。");
  }
  document.getElementById("store-review").addEventListener("click", openStoreReview);
  document.getElementById("store-review-go").addEventListener("click", openStoreReview);
  document.getElementById("store-review-close").addEventListener("click", () => {
    reviewDecided = true;
    elements.storeReviewPrompt.hidden = true;
    elements.fillButton.focus();
  });

  elements.updateReminderAction.addEventListener("click", async () => {
    const kind = elements.updateReminderAction.dataset.kind;
    try {
      if (kind === "reload") chrome.runtime.reload();
      else if (kind === "store") await chrome.tabs.create({ url: self.ResumeProUpdateReminder.STORE_URL });
      else if (kind === "download") await chrome.tabs.create({ url: self.ResumeProResumeData.DOWNLOAD_URL });
    } catch {
      toast("当前操作不可用。");
    }
  });
  elements.updateReminderDismiss.addEventListener("click", () => {
    storeReminderDismissed = true;
    renderUpdateReminder();
    Promise.resolve(chrome.storage.session?.set?.({ [STORE_REMINDER_DISMISSED_KEY]: true })).catch(() => {});
  });
  document.getElementById("open-manager").addEventListener("click", () => {
    if (selectedView === "mail" && desktopMode === "ready") {
      return desktopAction("home").catch(() => toast("当前操作不可用。"));
    }
    const mode = desktopMode === "ready" && !selectedTemplate() && !self.ResumeProProfile?.hasProfileContent(currentStore?.profile) ? "empty" : desktopMode;
    return desktopAction(mode === "ready" ? "home" : self.ResumeProResumeData.modeCopy(mode).kind).catch(() => toast("当前操作不可用。"));
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return;
    loadStore().catch(() => {});
    refreshQueue().catch(() => {});
  });
  chrome.tabs.onActivated.addListener(() => {
    tabEpoch += 1;
    clearTargetState();
    clearRepeat();
    clearDeep();
    loadStore().then(pollStatus).catch(() => {});
  });
  chrome.tabs.onUpdated.addListener((_tabId, change) => { if (change.status === "complete") pollStatus().catch(() => {}); });
  loadStore().then(pollStatus).catch(() => { elements.configState.textContent = "无法连接桌面，请稍后重试。"; });
  let statusPollCount = 0;
  setInterval(() => {
    pollStatus().catch(() => {});
    // The page status poll does not include desktop profile changes. Reread while the
    // panel stays open so desktop edits appear without a tab switch or reopening it.
    if (!document.hidden && ++statusPollCount % 4 === 0) loadStore({ periodic: true }).catch(() => {});
  }, 1500);
  // 0.4.0 data on its way to the desktop: only while it is in flight does the panel say so.
  async function renderLegacyHint() {
    const { legacyImport } = await chrome.storage.local.get(["legacyImport"]);
    document.getElementById("legacy-hint").hidden = !["sending", "waiting"].includes(legacyImport?.phase);
  }
  // Connection details and anything left over from the 0.4.0 migration live on the status page.
  const version = chrome.runtime.getManifest?.()?.version || "";
  elements.pluginVersion.textContent = version ? `插件 v${version}` : "";
  elements.pluginVersion.hidden = !version;
  // 桌面版本只认这次连上时报的。关闭解压安装提醒后仍可显示其他更新提醒。
  function renderUpdateReminder() {
    const dismissWasFocused = document.activeElement === elements.updateReminderDismiss;
    const notice = self.ResumeProUpdateReminder?.reminder({
      extensionVersion: version,
      installType,
      desktopVersion: desktopMode === "ready" ? desktopVersion : "",
      readyVersion,
      storeReminderDismissed: storeReminderDismissed || !storeReminderStateLoaded
    }) || null;
    elements.updateReminder.hidden = !notice;
    elements.updateReminderText.textContent = notice?.message || "";
    elements.updateReminderAction.textContent = notice?.action || "";
    elements.updateReminderAction.dataset.kind = notice?.kind || "";
    elements.updateReminderDismiss.hidden = notice?.kind !== "store";
    if (dismissWasFocused && elements.updateReminderDismiss.hidden) {
      const next = notice ? elements.updateReminderAction : tabButtons.find((button) => button.dataset.tab === selectedView);
      next?.focus({ preventScroll: true });
    }
  }
  Promise.resolve(chrome.management?.getSelf?.())
    .then((info) => { installType = String(info?.installType || ""); renderUpdateReminder(); })
    .catch(() => {});
  Promise.resolve(chrome.storage.session?.get?.([UPDATE_READY_KEY, STORE_REMINDER_DISMISSED_KEY]))
    .then((stored) => {
      if (!readyVersionChanged) readyVersion = String(stored?.[UPDATE_READY_KEY]?.version || "");
      if (stored?.[STORE_REMINDER_DISMISSED_KEY] === true) storeReminderDismissed = true;
    })
    .catch(() => {})
    .finally(() => { storeReminderStateLoaded = true; renderUpdateReminder(); });
  Promise.resolve(chrome.storage.session?.get?.(AI_UNCONFIGURED_KEY))
    .then((stored) => {
      if (aiUnconfiguredChanged) return;
      if (stored?.[AI_UNCONFIGURED_KEY]?.unconfigured === true) {
        aiUnconfigured = true;
        renderAiConfigHint();
      }
    })
    .catch(() => {});
  document.getElementById("legacy-hint-open").addEventListener("click", async () => {
    const result = await chrome.runtime.sendMessage({ type: "DESKTOP_OPEN_VIEW", view: "resume" }).catch(() => null);
    if (result?.status !== "ok") toast("桌面程序暂时无法打开，请检查连接。");
  });
  // The pending list lives in the worker's storage keys (link/store.mjs). A change there —
  // a record bound, a message sent, a retry counted — is read again through the worker; the
  // panel never reads those keys itself.
  const QUEUE_KEYS = ["desktopSaveIntents", "desktopOutbox", "desktopFillRecords"];
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "session" && changes[UPDATE_READY_KEY]) {
      readyVersionChanged = true;
      readyVersion = String(changes[UPDATE_READY_KEY].newValue?.version || "");
      renderUpdateReminder();
    }
    if (area === "session" && changes[STORE_REMINDER_DISMISSED_KEY]?.newValue === true) {
      storeReminderDismissed = true;
      renderUpdateReminder();
    }
    if (area === "session" && changes[AI_UNCONFIGURED_KEY]) {
      aiUnconfiguredChanged = true;
      const nextUnconfigured = changes[AI_UNCONFIGURED_KEY].newValue?.unconfigured === true;
      if (!nextUnconfigured) aiHintDismissed = false;
      aiUnconfigured = nextUnconfigured && !aiHintDismissed;
      renderAiConfigHint();
    }
    const decision = area === "local" && changes.storeReviewDecision?.newValue;
    if (decision === "shown" || decision === "opened") reviewDecided = true;
    if (decision === "opened") elements.storeReviewPrompt.hidden = true;
    if (area === "local" && changes.legacyImport) renderLegacyHint().catch(() => {});
    if (area === "local" && QUEUE_KEYS.some((key) => changes[key])) refreshQueue().catch(() => {});
  });
  linkCopy().then(() => { renderFillArchive(); renderQueue(); }).catch(() => {});
  // Still there after the job page was closed and the panel reopened: the list is the worker's.
  refreshQueue().catch(() => {});
  // Opening the panel nudges a stalled migration; with no old data this does no native call.
  chrome.runtime.sendMessage({ type: "DESKTOP_LEGACY_STATUS" }).catch(() => {});
  renderLegacyHint().catch(() => {});
})();

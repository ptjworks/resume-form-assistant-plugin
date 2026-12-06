import { installDesktopLink } from "./link/worker.mjs";
import { installFeedback } from "./link/feedback.mjs";
// #226 站点配方的存储规则（和内容脚本是同一份文件）：这些脚本只把接口挂到 self 上。
// page-outline.js 用到 boss-campus.js 的站点判断，要先加载。
import "./store-review.js";
import "./update-reminder.js";
import "./boss-campus.js";
import "./page-outline.js";
import "./deep-analysis.js";
import "./control-fallback.js";
import "./page-recipe.js";

installFeedback(chrome);

// The desktop link owns its own message listener. It deliberately does not touch
// chrome.action.onClicked or ENSURE_AI_HOST below: those belong to the existing plugin and
// keep working whether or not a desktop is installed.
installDesktopLink(chrome);

// 商店把新版本下载好以后，浏览器要等插件闲下来才换上；侧栏一直开着就一直是旧版。
// 没有侧栏、弹窗、插件页面和 AI 请求进程开着时直接重新加载；否则记在 storage.session
// （重新加载或更新后自动清空），侧栏顶部给一个「重新加载」按钮，不在用户用着的时候把侧栏关掉。
chrome.runtime.onUpdateAvailable?.addListener((details) => {
  const ready = { extensionUpdateReady: { version: String(details?.version || "") } };
  Promise.resolve()
    .then(() => chrome.runtime.getContexts({}))
    .then((contexts) => contexts.some((context) => context.contextType !== "BACKGROUND"), () => true)
    .then((busy) => (busy ? chrome.storage.session?.set(ready) : chrome.runtime.reload()))
    .catch(() => {});
});

// Browsers without the side panel API open the status page from the toolbar instead.
async function openManagerTab() {
  const baseUrl = chrome.runtime.getURL("popup.html");
  const targetUrl = baseUrl;
  const tabs = await chrome.tabs.query({});
  const existing = tabs.find((tab) => tab.url?.startsWith(baseUrl));
  if (existing?.id) {
    const update = { active: true };
    if (existing.url !== targetUrl) update.url = targetUrl;
    const tab = await chrome.tabs.update(existing.id, update);
    if (tab.windowId !== undefined) {
      await chrome.windows.update(tab.windowId, { focused: true });
    }
    return tab;
  }
  return chrome.tabs.create({ url: targetUrl });
}

// Register toolbar events synchronously: MV3 service workers can be restarted by
// the click itself. Browsers without sidePanel fall back to the old manager tab.
let sidePanelReady = Promise.resolve(false);
chrome.action.onClicked.addListener(() => {
  sidePanelReady.then((ready) => {
    if (!ready) openManagerTab().catch(() => console.warn("网申快填 could not open its manager tab."));
  });
});
if (chrome.sidePanel?.setPanelBehavior) {
  try {
    sidePanelReady = Promise.resolve(chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }))
      .then(() => true, () => {
        console.warn("网申快填 could not enable the browser side panel.");
        return false;
      });
  } catch {
    console.warn("网申快填 could not enable the browser side panel.");
  }
}

// This service worker only creates the host. It never owns a long AI request.
let creatingHost = null;
async function ensureAiHost() {
  if (creatingHost) return creatingHost;
  creatingHost = (async () => {
    const url = chrome.runtime.getURL("ai-host.html");
    const contexts = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"], documentUrls: [url] });
    if (!contexts.length) {
      await chrome.offscreen.createDocument({
        url: "ai-host.html", reasons: ["WORKERS"],
        justification: "Run user-requested AI network operations in a dedicated worker without service-worker fetch time limits."
      });
    }
  })();
  try { await creatingHost; } finally { creatingHost = null; }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "SIDE_PANEL_CAPABILITY") {
    sidePanelReady.then((supported) => sendResponse({ supported }));
    return true;
  }
  if (message?.type === "ENSURE_AI_HOST") {
    ensureAiHost().then(() => sendResponse({ ready: true })).catch(() => {
      sendResponse({ ready: false, error: "无法启动 AI 请求进程，请更新 Chrome / Edge 或重新加载扩展。" });
    });
    return true;
  }
  return false;
});

// 多个网页同时填完时，由后台串行更新本机填写次数。
let reviewWrite = Promise.resolve();
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender?.id !== chrome.runtime.id) return false;
  if (message?.type === "STORE_REVIEW_OPEN" && sender.url === chrome.runtime.getURL("sidepanel.html")) {
    self.ResumeProStoreReview.open(chrome.storage.local, navigator.locks, () =>
      chrome.tabs.create({ url: `${self.ResumeProUpdateReminder.STORE_URL}/reviews` })
    ).then(sendResponse, () => sendResponse({ opened: false }));
    return true;
  }
  if (message?.type !== "STORE_REVIEW_FILL_COMPLETED" || !sender.tab || sender.frameId !== 0) return false;
  const update = reviewWrite.then(() => self.ResumeProStoreReview.completed(chrome.storage.local));
  reviewWrite = update.then(() => {}, () => {});
  update.then(due => sendResponse({ due }), () => sendResponse({ due: false }));
  return true;
});

// 「AI 填写时发送资料原文」（#429，插件状态页的开关，默认关）只在这里读写，存在本机的 chrome.storage.local。
// 读：ai-client.js 每次一键填写前问一次，插件状态页显示开关时问一次。改：只认插件自己的页面（插件状态页），网页里发来的不认。
// 没存过、读不到都按关着：AI 只收到编号、分组和字段名。
const SEND_VALUES_KEY = "aiSendResumeValues";
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "AI_SEND_VALUES_STATUS") {
    chrome.storage.local.get(SEND_VALUES_KEY)
      .then(stored => sendResponse({ ok: true, enabled: stored?.[SEND_VALUES_KEY] === true }))
      .catch(() => sendResponse({ ok: false, enabled: false }));
    return true;
  }
  if (message?.type === "AI_SEND_VALUES_SET") {
    if (sender?.id !== chrome.runtime.id || !sender?.url?.startsWith(chrome.runtime.getURL(""))) {
      sendResponse({ ok: false, error: "forbidden" });
      return false;
    }
    const enabled = message.enabled === true;
    chrome.storage.local.set({ [SEND_VALUES_KEY]: enabled })
      .then(() => sendResponse({ ok: true, enabled }))
      .catch(() => sendResponse({ ok: false, error: "storage_failed" }));
    return true;
  }
  return false;
});

// #674「没填全时接着深度分析」（插件弹窗的开关）：存的就是深度分析的同意（chrome.storage.local 的 deepAnalysisConsent）。
// 状态 on / off / ask：只有版本 2 算选过，旧版本 1（点了才发）、没存过、坏的都是 ask。改：只认插件自己的页面。
// 内容脚本自己读这份同意，侧栏里点同意 / 不用了也由内容脚本写。
const DEEP_CONSENT_KEY = "deepAnalysisConsent";
const deepConsentState = value => (value && typeof value === "object" && value.version === 2 && typeof value.auto === "boolean"
  ? (value.auto ? "on" : "off") : "ask");
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "DEEP_AUTO_STATUS") {
    chrome.storage.local.get(DEEP_CONSENT_KEY)
      .then(stored => sendResponse({ ok: true, state: deepConsentState(stored?.[DEEP_CONSENT_KEY]) }))
      .catch(() => sendResponse({ ok: false, state: "ask" }));
    return true;
  }
  if (message?.type === "DEEP_AUTO_SET") {
    if (sender?.id !== chrome.runtime.id || !sender?.url?.startsWith(chrome.runtime.getURL(""))) {
      sendResponse({ ok: false, error: "forbidden" });
      return false;
    }
    const on = message.enabled === true;
    chrome.storage.local.set({ [DEEP_CONSENT_KEY]: { version: 2, auto: on } })
      .then(() => sendResponse({ ok: true, state: on ? "on" : "off" }))
      .catch(() => sendResponse({ ok: false, error: "storage_failed" }));
    return true;
  }
  return false;
});

// #226 站点配方只在这里写入：所有保存、删除、更新最近使用排成一队，两个网页同时保存也不会互相覆盖。
// 只接受本扩展内容脚本（网页顶层）发来的请求，并且只能写它自己所在网页的那一条（按发送方网址重新归类核对）。
// 配方是本机缓存：这里不转发、不上传，也不交给桌面。
const recipes = globalThis.ResumeProPageRecipe?.createStore(chrome.storage.local) || null;
const RECIPE_MESSAGES = new Set(["RECIPE_SAVE", "RECIPE_DELETE", "RECIPE_TOUCH"]);
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!RECIPE_MESSAGES.has(message?.type)) return false;
  const api = globalThis.ResumeProPageRecipe;
  const key = api && sender?.id === chrome.runtime.id && sender.tab && sender.frameId === 0 ? api.pageKey(sender.url) : null;
  if (!recipes || !key?.ok || key.host !== message.host || key.path !== message.path) {
    sendResponse({ ok: false, error: "forbidden" });
    return false;
  }
  const task = message.type === "RECIPE_SAVE" ? recipes.read().then(({ store }) => {
    const replaced = Boolean(api.findRecipe(store, key));
    return recipes.save(key.host, key.path, message.recipe).then(result => ({ ...result, replaced }));
  })
    : message.type === "RECIPE_DELETE" ? recipes.remove(key.host, key.path)
      : recipes.touch(key.host, key.path);
  task.then(result => sendResponse({ ok: Boolean(result?.ok), error: result?.ok ? undefined : result?.error || "storage_failed",
    ...(message.type === "RECIPE_SAVE" ? { replaced: Boolean(result?.replaced) } : {}) }))
    .catch(() => sendResponse({ ok: false, error: "storage_failed" }));
  return true;
});

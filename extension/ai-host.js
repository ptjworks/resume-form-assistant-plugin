// Offscreen documents support runtime messaging; the dedicated worker owns fetch.
globalThis.ResumeProFeedback?.install(report => chrome.runtime.sendMessage({ type: "FEEDBACK_AUTO", report }), { origin: chrome.runtime.getURL("") });
const worker = new Worker("ai-worker.js");
const pending = new Map();
let sequence = 0;
let failed = false;
worker.onmessage = ({ data }) => {
  if (data?.kind === "feedback-error") {
    try { chrome.runtime.sendMessage({ type: "FEEDBACK_AUTO", report: data.report }).catch(() => {}); } catch {}
    return;
  }
  if (data?.kind === "desktop-complete") {
    chrome.runtime.sendMessage({
      type: "DESKTOP_AI_COMPLETE", requestId: data.callId,
      purpose: data.purpose, tier: data.tier, system: data.system, user: data.user
    }).then(reply => worker.postMessage({ kind: "desktop-result", callId: data.callId, reply }))
      .catch(() => worker.postMessage({ kind: "desktop-result", callId: data.callId, reply: { ok: false, reason: "unavailable" } }));
    return;
  }
  if (data?.kind === "desktop-cancel") {
    chrome.runtime.sendMessage({ type: "DESKTOP_AI_CANCEL", requestId: data.callId }).catch(() => {});
    return;
  }
  const respond = pending.get(data.id);
  pending.delete(data.id);
  respond?.(data.reply);
};
worker.onerror = (event = {}) => {
  // Reporting must never interrupt the existing failure cleanup, even after extension reload.
  try {
    const report = globalThis.ResumeProFeedback?.exception(event.error, chrome.runtime.getURL(""), "error", event.filename, event.lineno, event.colno);
    if (report) chrome.runtime.sendMessage({ type: "FEEDBACK_AUTO", report }).catch(() => {});
  } catch {}
  failed = true;
  for (const respond of pending.values()) respond({ success: false, error: "AI 请求进程已中断，请重新加载扩展。" });
  pending.clear();
};
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "AI_HOST_READY") {
    sendResponse({ ready: !failed });
    return false;
  }
  if (!["AI_FILL", "AI_PLAN_REPEAT", "CANCEL_AI_FILL", "AI_EXTRACT_JOB", "AI_ANALYZE_PAGE", "AI_CONTROL_FALLBACK"].includes(message?.type)) return false;
  if (failed) {
    sendResponse({ success: false, error: "AI 请求进程已中断，请重新加载扩展。" });
    return false;
  }
  const id = ++sequence;
  pending.set(id, sendResponse);
  worker.postMessage({ id, message, sender: { tab: sender.tab ? { id: sender.tab.id } : undefined, frameId: sender.frameId, documentId: sender.documentId } });
  return true;
});

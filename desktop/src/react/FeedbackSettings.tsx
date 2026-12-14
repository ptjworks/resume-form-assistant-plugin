import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Invoke } from "../api.ts";
import { SettingsDialog } from "./SettingsDialog.tsx";

// 自动错误报告默认开启，`notice_seen` 只控制首次说明是否展示。
type Status = { consent: boolean; notice_seen: boolean };
type Preview = { token: string; payload: Record<string, unknown> };
type Receipt = { ok: boolean; id?: string; reason?: string };
type Tone = "ok" | "warn" | "error" | "info" | "pending";

const COOLDOWN_MS = 60000;

/** 自动错误报告当前状态文案。 */
function consentState(consent: boolean | undefined, saving: boolean, readFailed: boolean): { tone: Tone; text: string } {
  if (saving) return { tone: "pending", text: "正在保存设置…" };
  if (readFailed) return { tone: "error", text: "无法读取反馈设置，请重新打开此页。" };
  if (consent === undefined) return { tone: "pending", text: "正在读取…" };
  return consent
    ? { tone: "ok", text: "已开启自动错误报告。程序出错时会发送脱敏的技术信息。" }
    : { tone: "info", text: "已关闭自动错误报告，不会自动发送任何报告。" };
}

export function FeedbackSettings({ invoke, consentContainer, onOpenSettings }: {
  invoke: Invoke | null; consentContainer?: Element; onOpenSettings?: () => void;
}) {
  const [feedbackStatus, setFeedbackStatus] = useState<Status | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [readFailed, setReadFailed] = useState(false);
  const [consentNote, setConsentNote] = useState<{ tone: Tone; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [open, setOpen] = useState(false);
  const [description, setDescription] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const preparingRef = useRef(false);
  const [preparing, setPreparing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [cooling, setCooling] = useState(false);
  const [status, setStatus] = useState<{ tone: Tone; text: string } | null>(null);
  const [lastReceipt, setLastReceipt] = useState("");
  const revision = useRef(0);
  const mounted = useRef(true);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    mounted.current = true;
    if (invoke) void invoke<Status>("feedback_status").then(result => { if (mounted.current) { setFeedbackStatus(result); } }).catch(() => { if (mounted.current) setReadFailed(true); });
    return () => { mounted.current = false; revision.current++; clearTimeout(timer.current); };
  }, [invoke]);
  async function changeConsent(enabled: boolean) {
    if (!invoke || saving) return;
    setSaving(true); setConsentNote(null);
    try {
      const result = await invoke<Status>("feedback_consent", { enabled });
      if (!mounted.current) return;
      setFeedbackStatus(result); setReadFailed(false);
      setConsentNote(result.consent ? { tone: "ok", text: "已开启自动错误报告。" } : { tone: "info", text: "已关闭自动错误报告，不会自动发送任何报告。" });
    }
    catch (error) {
      if (!mounted.current) return;
      // 开关会按真实状态画（consent 没变），这里只把失败原因说出来。
      const message = typeof error === "string" && error.startsWith("本次运行已停止自动上报") ? error : "设置未能保存，请重试。";
      setConsentNote({ tone: "error", text: message });
    }
    finally { if (mounted.current) setSaving(false); }
  }
  async function dismissNotice() {
    setDismissed(true);
    if (!invoke) return;
    try {
      const result = await invoke<Status>("feedback_dismiss_notice");
      if (mounted.current) setFeedbackStatus(result);
    } catch { /* 本次运行已收起，不阻塞操作 */ }
  }
  function openPrivacySettings() {
    if (onOpenSettings) {
      onOpenSettings();
      return;
    }
    const toggle = document.getElementById("feedback-auto");
    toggle?.scrollIntoView?.({ block: "center" });
    toggle?.focus?.();
  }
  function invalidate() { revision.current++; setPreview(null); }
  async function prepare() {
    if (!invoke || busy || preparingRef.current) return;
    preparingRef.current = true; setPreparing(true);
    invalidate(); const current = revision.current;
    setStatus({ tone: "pending", text: "正在准备预览…" });
    try {
      const result = await invoke<Preview>("feedback_preview", { description });
      if (mounted.current && revision.current === current) { setPreview(result); setStatus({ tone: "info", text: "请核对下面的全部内容，确认后发送。" }); }
    } catch { if (revision.current === current) setStatus({ tone: "error", text: "无法准备反馈，请重试。" }); }
    finally { preparingRef.current = false; if (mounted.current) setPreparing(false); }
  }
  async function send() {
    if (!invoke || !preview || busy || cooling) return;
    const token = preview.token; setPreview(null); setBusy(true); setCooling(true); setStatus({ tone: "pending", text: "正在发送…" });
    timer.current = setTimeout(() => setCooling(false), COOLDOWN_MS);
    try {
      const result = await invoke<Receipt>("feedback_send", { token });
      if (result.ok) {
        setStatus({ tone: "ok", text: `发送成功，编号：${result.id}` });
        setLastReceipt(result.id ?? "");
      } else {
        setStatus(result.reason === "cooldown"
          ? { tone: "warn", text: "两次反馈请至少间隔 60 秒。" }
          : { tone: "error", text: "发送失败，没有自动重试。请稍后重新预览并发送。" });
      }
    } catch { setStatus({ tone: "error", text: "发送失败，没有自动重试。请稍后重试。" }); }
    finally { setBusy(false); }
  }
  function closeFeedback() {
    if (busy) return;
    setOpen(false); invalidate(); setStatus(null);
  }

  const notice = feedbackStatus?.consent === true && !feedbackStatus.notice_seen && !dismissed ? <section className="settings-card feedback-choice" aria-labelledby="feedback-notice-title">
    <h2 id="feedback-notice-title">自动错误报告已开启</h2>
    <p>程序出错时，会自动发送错误类型、代码位置、版本、系统、发送时间和随机安装编号，不含简历和个人资料。报告经境外中转暂存，最多保存 90 天，部分内容可能公开在网申快填的 GitHub 项目中，安装编号不公开。</p>
    <p>可在「设置 → 隐私与关于」随时关闭，关闭后停止发送并删除安装编号，桌面和插件分开设置。</p>
    <div className="settings-dialog-actions">
      <button type="button" onClick={openPrivacySettings}>前往设置</button>
      <button type="button" className="primary" onClick={() => void dismissNotice()}>知道了</button>
    </div>
  </section> : null;

  const consent = feedbackStatus?.consent;
  const state = consentNote ?? consentState(consent, saving, readFailed);
  return <>
    {consentContainer ? createPortal(notice, consentContainer) : notice}
    <section className="settings-card">
      <header className="settings-card-head"><h2>桌面自动错误报告</h2><p>只管理桌面程序的脱敏错误报告，与插件开关分开。</p></header>
      <div className="setting-row">
        <div><label htmlFor="feedback-auto" className="setting-label">桌面自动错误报告</label><p>默认开启，可随时关闭。桌面程序出错时发送错误类型、代码位置、版本、系统、发送时间和随机安装编号，不含简历和个人资料。关闭后停止发送并删除安装编号，不影响正常使用。插件自动错误报告需在插件状态页单独设置。</p></div>
        <input id="feedback-auto" type="checkbox" className="setting-toggle" checked={consent === true} disabled={!invoke || consent === undefined || saving} onChange={event => void changeConsent(event.target.checked)} />
      </div>
      {invoke ? <p className="settings-callout" data-tone={state.tone} role="status">{state.text}</p> : <p className="settings-callout" data-tone="warn">没连上桌面宿主，读不到反馈设置。</p>}
    </section>
    <section className="settings-card settings-card-row">
      <div><h2>反馈问题</h2><p>预览确认后才发送。报告最多保存 90 天；可能会公开在网申快填的 GitHub 项目里，公开的内容会长期保留。不开启自动报告也能使用。</p>
        {lastReceipt ? <p className="settings-inline-msg" data-tone="ok">上一次反馈已发送，编号：{lastReceipt}</p> : null}
      </div>
      <button type="button" disabled={!invoke} onClick={() => setOpen(true)}>反馈问题</button>
    </section>
    <SettingsDialog
      open={open}
      size="lg"
      title="反馈问题"
      intro="描述遇到的问题，先预览将要发送的完整内容，确认后再发送。"
      onCancel={closeFeedback}
      cancelDisabled={busy}
      className="feedback-dialog"
      footer={<>
        <button type="button" disabled={busy} onClick={closeFeedback}>{status?.tone === "ok" ? "关闭" : "取消"}</button>
        <button type="button" className="primary" disabled={!preview || busy || cooling} onClick={() => void send()}>{busy ? "正在发送…" : "确认发送"}</button>
      </>}
    >
      <form className="settings-form" onSubmit={event => { event.preventDefault(); void send(); }}>
        <div className="settings-field">
          <label htmlFor="feedback-description">问题描述（请勿填写姓名、简历、账号或密钥）</label>
          <textarea id="feedback-description" rows={5} maxLength={1400} value={description} disabled={busy} data-autofocus onChange={event => { setDescription(event.target.value); invalidate(); setStatus(null); }} />
          <p className="field-hint">最多 1400 字。自动附上版本和系统。请核对预览，删除可能包含的个人信息。改动描述后需要重新预览。</p>
        </div>
        <div className="settings-actions">
          <button type="button" disabled={busy || preparing} onClick={() => void prepare()}>{preparing ? "正在准备…" : preview ? "重新预览" : "预览将发送的内容"}</button>
          {cooling && !busy ? <span className="field-hint">两次发送至少间隔 60 秒。</span> : null}
        </div>
        {preview && <pre className="feedback-preview" tabIndex={0} aria-label="将发送的内容（只读）">{JSON.stringify(preview.payload, null, 2)}</pre>}
        {status ? <p className="settings-callout" data-tone={status.tone} role="status" aria-live="polite">{status.text}</p> : null}
      </form>
    </SettingsDialog>
  </>;
}

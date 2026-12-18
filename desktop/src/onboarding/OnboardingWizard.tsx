import { useCallback, useEffect, useRef, useState } from "react";
import type { AiProviderView, AiSettingsView, ModelListView, ResumeOverview, RuntimeStatus, SaveProviderResult, TemplateSummary } from "../api.ts";
import {
  describeCommandError,
  describeModelsResult,
  matchModels,
  PRESETS,
  sameOrigin,
} from "../ai/ai-settings.ts";
import type { Message, Preset } from "../ai/ai-settings.ts";
import { useInvoke } from "../react/invoke.tsx";
import { DialogQueueProvider } from "../resume/ResumeDialog.tsx";
import { useResumeParse } from "../resume/ResumeParse.tsx";
import type { ExtractTextOptions, ExtractResult } from "../resume/extract-text.ts";
import { activeConfiguredProvider } from "./storage.ts";
import waveMascot from "../assets/mascot/wave.png";
import resumeMascot from "../assets/mascot/resume.png";
import planeMascot from "../assets/mascot/plane.png";
import teaMascot from "../assets/mascot/tea.png";

export type OnboardingStep = 0 | 1 | 2 | 3 | 4;
type ModKey = "jobs" | "track" | "community";

const WIZARD_PRESET_IDS = ["deepseek", "qwen", "kimi", "doubao", "zhipu", "openai"];
const WIZARD_PRESETS: Preset[] = WIZARD_PRESET_IDS
  .map((id) => PRESETS.find((preset) => preset.id === id))
  .filter((preset): preset is Preset => Boolean(preset));

function formatKeyPageDisplay(url: string): string {
  return url.replace(/^https?:\/\//, "").replace(/\/+$/, "");
}

function shortPresetLabel(preset?: Preset): string {
  if (!preset) return "AI";
  return preset.id === "doubao" ? "豆包" : preset.name;
}

function pickAllModels(models: string[] | null, current: string): string[] {
  if (!models || models.length === 0) return [];
  const trimmed = current.trim();
  if (!trimmed || models.includes(trimmed)) {
    if (!trimmed) return models;
    return [trimmed, ...models.filter((item) => item !== trimmed)];
  }
  const matched = matchModels(models, trimmed);
  return matched.length > 0 ? matched : models;
}

function findMatchingWizardPreset(provider: AiProviderView): Preset | null {
  return WIZARD_PRESETS.find((preset) => (
    (provider.preset && preset.id === provider.preset)
    || (provider.apiUrl ? sameOrigin(provider.apiUrl, preset.apiUrl) : false)
  )) ?? null;
}

const STEP_LABELS: Record<Exclude<OnboardingStep, 0>, string> = {
  1: "配 AI",
  2: "传简历",
  3: "连插件",
  4: "认认门",
};

const MOD_DATA: Record<ModKey, {
  route: string;
  jumpLabel: string;
  desc: string;
  headLeft: string;
  headRight: string;
  bodyLeft: string;
  bodyRight: string;
}> = {
  jobs: {
    route: "discovery",
    jumpLabel: "直接去「发现岗位」",
    desc: "聚合校招、实习与社招岗位，岗位和公司都支持空格多选搜索，挑中去官网直接用插件开填。",
    headLeft: "发现岗位 · 校招 / 实习 / 社招",
    headRight: "多关键词同搜",
    bodyLeft: "小米 前端 · 美团 产品",
    bodyRight: "直达官网网申",
  },
  track: {
    route: "applications",
    jumpLabel: "直接去「投递」",
    desc: "网页投完自动记进「投递」，笔面试自动上「日历」提醒，绑邮箱或用插件「存邮件」归档到「通知」。",
    headLeft: "投递看板 → 日历提醒",
    headRight: "邮箱 / 插件存邮件",
    bodyLeft: "笔面试时间自动同步",
    bodyRight: "招聘邮件自动归档",
  },
  community: {
    route: "community",
    jumpLabel: "直接去「社区」",
    desc: "「心得」只存你电脑本机；想发到「社区」时，会自动帮你把手机号、邮箱和截图隐私打上码。",
    headLeft: "私人心得（仅本机保存）",
    headRight: "自动脱敏打码",
    bodyLeft: "本地面试复盘留底",
    bodyRight: "安全分享与逛面经",
  },
};

export interface OnboardingWizardProps {
  open: boolean;
  initialStep?: OnboardingStep;
  onClose(targetRoute?: string, options?: { settingsTab?: string }): void;
  onCompleted(): void;
  onAiSaved(): void;
  onResumeCreated(): void;
  extract?: (file: File, options?: ExtractTextOptions) => Promise<string | ExtractResult>;
}

export function OnboardingWizard(props: OnboardingWizardProps) {
  if (!props.open) return null;
  return (
    <DialogQueueProvider>
      <OnboardingWizardBody {...props} />
    </DialogQueueProvider>
  );
}

function OnboardingWizardBody({
  initialStep = 0,
  onClose,
  onCompleted,
  onAiSaved,
  onResumeCreated,
  extract,
}: OnboardingWizardProps) {
  const invoke = useInvoke();
  const [step, setStep] = useState<OnboardingStep>(initialStep);
  const [configuredAi, setConfiguredAi] = useState<AiProviderView | null>(null);
  const [editingAi, setEditingAi] = useState(false);
  const [editingProviderId, setEditingProviderId] = useState<string | null>(null);
  const [presetId, setPresetId] = useState(WIZARD_PRESETS[0]?.id ?? "deepseek");
  const [key, setKey] = useState("");
  const [model, setModel] = useState(WIZARD_PRESETS[0]?.modelHint ?? "");
  const [aiBusy, setAiBusy] = useState(false);
  const [aiMsg, setAiMsg] = useState<Message | null>(null);
  const [models, setModels] = useState<string[] | null>(null);
  const [modelsBusy, setModelsBusy] = useState(false);
  const [modelsNote, setModelsNote] = useState<Message | null>(null);
  const [showAllModels, setShowAllModels] = useState(false);
  const [copiedKeyPage, setCopiedKeyPage] = useState(false);
  const modelsReqRef = useRef(0);

  const [templates, setTemplates] = useState<TemplateSummary[]>([]);
  const [activeTemplateId, setActiveTemplateId] = useState<string | null>(null);
  const [hostRegistered, setHostRegistered] = useState(false);
  const [storeMsg, setStoreMsg] = useState<string | null>(null);
  const [activeMod, setActiveMod] = useState<ModKey>("jobs");

  const activePreset = WIZARD_PRESETS.find((item) => item.id === presetId) ?? WIZARD_PRESETS[0];
  const keepingExistingKey = Boolean(
    configuredAi
    && editingProviderId === configuredAi.id
    && configuredAi.apiUrl
    && activePreset
    && sameOrigin(configuredAi.apiUrl, activePreset.apiUrl),
  );

  const loadAiAndTemplates = useCallback(async () => {
    if (!invoke) return;
    try {
      const [settings, overview] = await Promise.all([
        invoke<AiSettingsView>("get_ai_settings_cmd"),
        invoke<ResumeOverview>("resume_overview_cmd"),
      ]);
      const activeAi = activeConfiguredProvider(settings);
      setConfiguredAi(activeAi);
      setEditingAi(!activeAi);
      if (Array.isArray(overview?.templates)) {
        setTemplates(overview.templates);
        setActiveTemplateId(overview.activeTemplateId ?? overview.templates[0]?.id ?? null);
      }
    } catch {
      // 忽略启动时读失败，允许用户手动继续配置或跳过。
    }
  }, [invoke]);

  const checkPluginStatus = useCallback(async () => {
    if (!invoke) return;
    try {
      const status = await invoke<RuntimeStatus>("get_runtime_status");
      const ok = Boolean(status?.nativeMessaging?.some((browser) => browser.registered));
      setHostRegistered(ok);
    } catch {
      // 忽略轮询失败。
    }
  }, [invoke]);

  useEffect(() => {
    setStep(initialStep);
    void loadAiAndTemplates();
    void checkPluginStatus();
  }, [initialStep, loadAiAndTemplates, checkPluginStatus]);

  useEffect(() => {
    if (step !== 3 || !invoke) return undefined;
    void checkPluginStatus();
    if (hostRegistered) return undefined;
    const timer = window.setInterval(() => {
      void checkPluginStatus();
    }, 2500);
    return () => window.clearInterval(timer);
  }, [step, hostRegistered, invoke, checkPluginStatus]);

  const parse = useResumeParse({
    onCreated: (templateId) => {
      setActiveTemplateId(templateId);
      onResumeCreated();
      void loadAiAndTemplates();
    },
    extract,
  });

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || parse.active) return;
      const visibleDialogs = Array.from(document.querySelectorAll('[role="dialog"], [role="alertdialog"]'))
        .filter((el) => !el.hasAttribute("hidden") && !el.closest("[hidden]"));
      if (visibleDialogs.length > 1) return;
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [parse.active, onClose]);

  const selectPreset = (nextId: string) => {
    const found = WIZARD_PRESETS.find((item) => item.id === nextId) ?? WIZARD_PRESETS[0];
    modelsReqRef.current += 1;
    setModelsBusy(false);
    setPresetId(found.id);
    setModel(found.modelHint);
    setModels(null);
    setModelsNote(null);
    setShowAllModels(false);
    setAiMsg(null);
    setCopiedKeyPage(false);
  };

  const startEditAi = () => {
    if (!configuredAi) return;
    const matched = findMatchingWizardPreset(configuredAi);
    if (!matched) {
      finishWizard("settings", { settingsTab: "ai" });
      return;
    }
    modelsReqRef.current += 1;
    setModelsBusy(false);
    setEditingProviderId(configuredAi.id);
    setPresetId(matched.id);
    setModel(configuredAi.model);
    setKey("");
    setModels(null);
    setModelsNote(null);
    setShowAllModels(false);
    setAiMsg(null);
    setCopiedKeyPage(false);
    setEditingAi(true);
  };

  const copyKeyPage = async () => {
    if (!activePreset?.keyPage) return;
    if (typeof navigator.clipboard?.writeText !== "function") {
      setCopiedKeyPage(false);
      setAiMsg({ tone: "warn", text: `请手动打开申请页：${activePreset.keyPage}` });
      return;
    }
    try {
      await navigator.clipboard.writeText(activePreset.keyPage);
      setCopiedKeyPage(true);
    } catch {
      setCopiedKeyPage(false);
      setAiMsg({ tone: "warn", text: `请手动打开申请页：${activePreset.keyPage}` });
    }
  };

  const fetchModels = async () => {
    if (!invoke || modelsBusy || !activePreset) return;
    const mine = ++modelsReqRef.current;
    setModelsBusy(true);
    setModelsNote(null);
    try {
      const result = await invoke<ModelListView>("list_ai_models_cmd", {
        providerId: keepingExistingKey ? configuredAi?.id ?? null : null,
        apiUrl: activePreset.apiUrl,
        key: key.trim() === "" ? null : key.trim(),
        preset: activePreset.id,
      });
      if (modelsReqRef.current !== mine) return;
      setModels(result.models);
      setShowAllModels(false);
      setModelsNote(describeModelsResult(result));
    } catch (error) {
      if (modelsReqRef.current !== mine) return;
      setModelsNote(describeCommandError(error));
    } finally {
      if (modelsReqRef.current === mine) setModelsBusy(false);
    }
  };

  const saveAi = async () => {
    if (configuredAi && !editingAi) {
      setStep(2);
      return;
    }
    if (!invoke || !activePreset || aiBusy) return;
    if (!key.trim() && !keepingExistingKey) {
      setAiMsg({ tone: "error", text: "请先粘贴 API Key，没有的话可点左下角「暂时跳过」。" });
      return;
    }
    if (!model.trim()) {
      setAiMsg({ tone: "error", text: "请填写或拉取一个模型名称。" });
      return;
    }
    setAiBusy(true);
    setAiMsg(null);
    try {
      const result = await invoke<SaveProviderResult>("save_ai_provider_cmd", {
        provider: {
          id: editingProviderId,
          name: activePreset.name,
          apiUrl: activePreset.apiUrl,
          model: model.trim(),
          preset: activePreset.id,
        },
        key: key.trim() === "" ? null : key.trim(),
      });
      if (result.keyError) {
        setEditingProviderId(result.providerId);
        setAiMsg({ tone: "error", text: result.keyError });
        return;
      }
      let finalView = result.view;
      if (finalView.activeProviderId !== result.providerId) {
        finalView = await invoke<AiSettingsView>("set_active_ai_provider_cmd", { id: result.providerId });
      }
      const saved = activeConfiguredProvider(finalView);
      setConfiguredAi(saved);
      setEditingProviderId(null);
      setEditingAi(false);
      setKey("");
      onAiSaved();
      setStep(2);
    } catch (error) {
      setAiMsg(describeCommandError(error));
    } finally {
      setAiBusy(false);
    }
  };

  const openStore = async () => {
    if (!invoke) return;
    setStoreMsg(null);
    try {
      await invoke("open_extension_store_cmd");
    } catch (error) {
      setStoreMsg(describeCommandError(error).text);
    }
  };

  const openOfflineRelease = async () => {
    if (!invoke) return;
    setStoreMsg(null);
    try {
      await invoke("open_plugin_release_cmd");
    } catch (error) {
      setStoreMsg(describeCommandError(error).text);
    }
  };

  const finishWizard = (targetRoute?: string, options?: { settingsTab?: string }) => {
    onCompleted();
    onClose(targetRoute, options);
  };

  const currentTemplate = templates.find((item) => item.id === activeTemplateId) ?? templates[0] ?? null;
  const allCandidateModels = pickAllModels(models, model);
  const candidateModels = showAllModels ? allCandidateModels : allCandidateModels.slice(0, 16);
  const mod = MOD_DATA[activeMod];

  const doneMap: Record<Exclude<OnboardingStep, 0>, boolean> = {
    1: Boolean(configuredAi),
    2: Boolean(currentTemplate),
    3: false,
    4: false,
  };

  return (
    <div className="ob-backdrop" role="presentation">
      <article className="ob-card" role="dialog" aria-modal="true" aria-label="网申快填首次引导">
        {step !== 0 ? (
          <div className="ob-progress">
            <div className="ob-progress-meta">
              <strong>步骤 {step} / 4 · {STEP_LABELS[step]}</strong>
              <span>{step === 4 ? "最后一步" : "可随时跳过"}</span>
            </div>
            <div className="ob-progress-bars">
              {([1, 2, 3, 4] as const).map((idx) => {
                const isActive = idx === step;
                const isDone = !isActive && (idx < step || doneMap[idx]);
                return (
                  <button
                    key={idx}
                    type="button"
                    className={`ob-seg${isActive ? " is-active" : ""}${isDone ? " is-done" : ""}`}
                    aria-label={`第 ${idx} 步 ${STEP_LABELS[idx]}`}
                    onClick={() => {
                      if (isDone) setStep(idx);
                    }}
                  />
                );
              })}
            </div>
          </div>
        ) : null}

        {step === 0 ? (
          <section className="ob-step" aria-label="欢迎使用网申快填">
            <div className="ob-s0-stage">
              <div className="ob-s0-box">
                <div className="ob-s0-tag">桌面大本营</div>
                <div className="ob-s0-base">
                  <img className="ob-mascot" src={resumeMascot} alt="青绿领带打工豚看简历" width={58} height={58} />
                  <span>管理简历与进度</span>
                </div>
                <div className="ob-s0-note">数据稳妥留在本机</div>
              </div>
              <div className="ob-s0-box">
                <div className="ob-s0-tag">浏览器插件侧栏</div>
                <div className="ob-s0-row r1">基本信息 · 自动填入</div>
                <div className="ob-s0-row r2">教育背景 · 自动填入</div>
                <div className="ob-s0-row r3">实习经历 · 自动填入</div>
              </div>
              <svg className="ob-s0-plane" width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M2 12L21 3l-5 18-4-6-10-3Z" />
              </svg>
              <span className="ob-s0-back" aria-hidden="true">已投递</span>
            </div>

            <div className="ob-hello">
              <img className="ob-mascot" src={waveMascot} alt="青绿领带打工豚招手" width={66} height={66} />
              <div>
                <h2 className="ob-title">嗨，我是你的网申打工豚</h2>
                <p className="ob-sub">传完 PDF 还要手抄一遍？放着我来，你歇会儿。花 1 分钟配好就能直接在网页开填。</p>
              </div>
            </div>

            <div className="ob-foot">
              <button type="button" onClick={() => finishWizard("applications")}>我先随便逛逛</button>
              <button type="button" className="primary" onClick={() => setStep(1)}>开始准备</button>
            </div>
          </section>
        ) : null}

        {step === 1 ? (
          <section className="ob-step" aria-label="配置 AI 服务商">
            <h2 className="ob-title">先配一个 AI 帮手</h2>
            <p className="ob-sub">用于简历解析和自动填表，Key 仅存本机。</p>

            {configuredAi && !editingAi ? (
              <div className="ob-result-card">
                <div className="ob-result-card-left">
                  <img className="ob-mascot" src={waveMascot} alt="青绿领带打工豚" width={54} height={54} />
                  <div>
                    <strong>已配置 {configuredAi.name}</strong>
                    <div className="ob-s0-note">模型：{configuredAi.model} · 已保存 Key</div>
                  </div>
                </div>
                <button type="button" onClick={startEditAi}>
                  {configuredAi && !findMatchingWizardPreset(configuredAi) ? "去设置修改" : "修改"}
                </button>
              </div>
            ) : (
              <div>
                <div className="ob-section-label">1. 选择 AI 平台</div>
                <div className="ob-preset-row">
                  {WIZARD_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      className={`ob-preset-pill${preset.id === activePreset?.id ? " is-active" : ""}`}
                      onClick={() => selectPreset(preset.id)}
                    >
                      {shortPresetLabel(preset)}
                    </button>
                  ))}
                </div>
                <div className="ob-clean-form">
                  <div>
                    <div className="ob-field-head">
                      <label htmlFor="ob-ai-key">2. 填写 {shortPresetLabel(activePreset)} API Key</label>
                    </div>
                    <input
                      id="ob-ai-key"
                      className="ob-input"
                      type="password"
                      value={key}
                      onChange={(event) => {
                        modelsReqRef.current += 1;
                        setModelsBusy(false);
                        setKey(event.target.value);
                        setAiMsg(null);
                      }}
                      placeholder={keepingExistingKey ? "留空则保留原 Key，也可粘贴新 Key 替换" : "sk-..."}
                    />
                    {activePreset?.keyPage ? (
                      <div className="ob-key-inline">
                        <span className="ob-key-inline-label">没有 Key？</span>
                        <code className="ob-key-url">{formatKeyPageDisplay(activePreset.keyPage)}</code>
                        <button
                          type="button"
                          className={`ob-copy-inline${copiedKeyPage ? " is-copied" : ""}`}
                          onClick={() => void copyKeyPage()}
                        >
                          {copiedKeyPage ? "已复制，去浏览器打开" : "复制"}
                        </button>
                      </div>
                    ) : null}
                  </div>
                  <div>
                    <div className="ob-field-head">
                      <label htmlFor="ob-ai-model">3. 模型</label>
                    </div>
                    <div className="ob-input-row">
                      <input
                        id="ob-ai-model"
                        className="ob-input"
                        type="text"
                        value={model}
                        onChange={(event) => setModel(event.target.value)}
                        placeholder={activePreset?.modelHint || "填完 Key 后点右侧拉取"}
                      />
                      <button type="button" disabled={modelsBusy || !invoke} onClick={() => void fetchModels()}>
                        {modelsBusy ? "拉取中…" : "拉取模型"}
                      </button>
                    </div>
                    {modelsNote ? <p className={`note ob-note ${modelsNote.tone}`}>{modelsNote.text}</p> : null}
                    {candidateModels.length > 0 ? (
                      <div className="ob-model-chips" role="group" aria-label="可选模型">
                        {candidateModels.map((item) => {
                          const active = item === model.trim();
                          return (
                            <button
                              key={item}
                              type="button"
                              className={`ob-model-chip${active ? " is-active" : ""}`}
                              aria-pressed={active}
                              onClick={() => setModel(item)}
                            >
                              {item}
                            </button>
                          );
                        })}
                        {!showAllModels && allCandidateModels.length > 16 ? (
                          <button
                            type="button"
                            className="ob-model-chip"
                            onClick={() => setShowAllModels(true)}
                          >
                            展开全部（共 {allCandidateModels.length} 个）
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                  {aiMsg ? <p className={`note ob-note ${aiMsg.tone}`}>{aiMsg.text}</p> : null}
                </div>
                <button
                  type="button"
                  className="ob-subtle-link"
                  onClick={() => finishWizard("settings", { settingsTab: "ai" })}
                >
                  使用其他或自定义接口 →
                </button>
              </div>
            )}

            <div className="ob-foot">
              <button
                type="button"
                onClick={() => {
                  setAiMsg(null);
                  setStep(2);
                }}
              >
                暂时跳过
              </button>
              <button type="button" className="primary" disabled={aiBusy} onClick={() => void saveAi()}>
                {aiBusy ? "正在保存…" : configuredAi && !editingAi ? "继续" : "保存并继续"}
              </button>
            </div>
          </section>
        ) : null}

        {step === 2 ? (
          <section className="ob-step" aria-label="准备第一份简历">
            <div className="ob-field-head" style={{ marginBottom: 4 }}>
              <h2 className="ob-title" style={{ margin: 0 }}>准备你的第一份简历</h2>
              <span className={`ob-chip ${configuredAi ? "ok" : "warn"}`}>
                {configuredAi ? `已就绪 · ${configuredAi.name}` : "未配 AI"}
              </span>
            </div>
            <p className="ob-sub">
              {configuredAi
                ? "选择 PDF / Word / TXT 简历文件，一次拆解成标准填写模板。"
                : "刚才跳过了 AI 配置，选一种方式继续（不配 AI 无法自动解析 PDF）："}
            </p>

            {configuredAi ? (
              currentTemplate ? (
                <div className="ob-result-card">
                  <div className="ob-result-card-left">
                    <img className="ob-mascot" src={resumeMascot} alt="青绿领带打工豚" width={58} height={58} />
                    <div>
                      <strong>{currentTemplate.name}</strong>
                      <div className="ob-s0-note">共 {currentTemplate.fieldCount} 个字段，已设为当前模板</div>
                    </div>
                  </div>
                  <div>{parse.trigger}</div>
                </div>
              ) : (
                <div className="ob-drop-zone">
                  <img className="ob-mascot" src={resumeMascot} alt="青绿领带打工豚看简历" width={74} height={74} />
                  <div style={{ fontWeight: 600, marginBottom: 4 }}>选择简历文件（PDF / DOCX / TXT）</div>
                  <div className="ob-s0-note" style={{ marginBottom: 14 }}>发送前会先请你核对服务商与字数</div>
                  {parse.trigger ?? (
                    <button type="button" onClick={() => finishWizard("resume")}>去简历页上传</button>
                  )}
                </div>
              )
            ) : (
              <div className="ob-noai-list">
                <div className="ob-noai-row">
                  <div>
                    <strong>返回补配 AI（推荐）</strong>
                    <div className="ob-s0-note">配好 Key 后即可自动解析 PDF / Word 简历</div>
                  </div>
                  <button type="button" onClick={() => setStep(1)}>去配 AI</button>
                </div>
                <div className="ob-noai-row">
                  <div>
                    <strong>去简历页导入 Excel 模板</strong>
                    <div className="ob-s0-note">无需 AI，直接导入三列标准简历表</div>
                  </div>
                  <button type="button" onClick={() => finishWizard("resume")}>去导入 Excel</button>
                </div>
              </div>
            )}
            {parse.panel}
            {parse.dialog}

            <div className="ob-foot">
              <div className="ob-foot-actions">
                <button type="button" onClick={() => setStep(1)}>上一步</button>
                <button type="button" onClick={() => setStep(3)}>先跳过</button>
              </div>
              <button type="button" className="primary" disabled={!currentTemplate} onClick={() => setStep(3)}>
                继续
              </button>
            </div>
          </section>
        ) : null}

        {step === 3 ? (
          <section className="ob-step" aria-label="连接浏览器插件">
            <h2 className="ob-title">连上浏览器插件</h2>
            <p className="ob-sub">安装后在招聘官网点开侧边栏，就能把桌面简历填进网页。</p>

            <div className={`ob-plugin-card${hostRegistered ? " is-ok" : ""}`}>
              <img className="ob-mascot" src={planeMascot} alt="青绿领带打工豚发射纸飞机" width={86} height={86} />
              <div className="ob-plugin-status">
                <span className={`ob-dot${hostRegistered ? " is-ok" : ""}`} />
                <strong>{hostRegistered ? "桌面端浏览器通道已就绪" : "桌面端通信通道尚未登记到浏览器"}</strong>
              </div>
              <p className="ob-plugin-desc">
                {hostRegistered
                  ? "在 Chrome 装好「网申快填」扩展并固定到右上角工具栏，打开招聘官网点开侧边栏即可自动连上。"
                  : "先在 Chrome 安装「网申快填」扩展并固定到工具栏；若装好后仍连不上，可到「设置 → 浏览器连接」检查或重新登记。"}
              </p>
              <div className="ob-store-links">
                <button type="button" className="primary" onClick={() => void openStore()}>
                  前往 Chrome 商店安装
                </button>
                <button type="button" className="ob-subtle-link" onClick={() => void openOfflineRelease()}>
                  打不开商店？去下载离线插件包
                </button>
              </div>
              {storeMsg ? <p className="note warn">{storeMsg}</p> : null}
            </div>

            <div className="ob-foot">
              <div className="ob-foot-actions">
                <button type="button" onClick={() => setStep(2)}>上一步</button>
                <button type="button" onClick={() => setStep(4)}>稍后再装</button>
              </div>
              <button type="button" className="primary" onClick={() => setStep(4)}>
                最后 10 秒：认认门
              </button>
            </div>
          </section>
        ) : null}

        {step === 4 ? (
          <section className="ob-step" aria-label="认识 App 三大模块">
            <div className="ob-hello" style={{ marginBottom: 16 }}>
              <img className="ob-mascot" src={teaMascot} alt="青绿领带打工豚喝奶茶" width={62} height={62} />
              <div>
                <h2 className="ob-title">花 10 秒认认这 3 块</h2>
                <p className="ob-sub">点下面标签切换预览，随时回看对比，不会关掉向导。</p>
              </div>
            </div>

            <div className="ob-mod-tabs" role="tablist" aria-label="功能模块预览">
              <button type="button" role="tab" className="ob-mod-tab" aria-selected={activeMod === "jobs"} onClick={() => setActiveMod("jobs")}>
                1. 找岗位
              </button>
              <button type="button" role="tab" className="ob-mod-tab" aria-selected={activeMod === "track"} onClick={() => setActiveMod("track")}>
                2. 管进度
              </button>
              <button type="button" role="tab" className="ob-mod-tab" aria-selected={activeMod === "community"} onClick={() => setActiveMod("community")}>
                3. 复盘与社区
              </button>
            </div>

            <div className="ob-mod-stage">
              <div className="ob-mod-preview">
                <div className="ob-field-head">
                  <span>{mod.headLeft}</span>
                  <span className="ob-chip ok">{mod.headRight}</span>
                </div>
                <div className="ob-mod-foot">
                  <strong>{mod.bodyLeft}</strong>
                  <span style={{ color: "var(--ui-brand)", fontSize: 12.5 }}>{mod.bodyRight}</span>
                </div>
              </div>
              <div className="ob-mod-foot">
                <p className="ob-mod-desc">{mod.desc}</p>
                <button type="button" className="ob-mini-link" onClick={() => finishWizard(mod.route)}>
                  {mod.jumpLabel}
                </button>
              </div>
            </div>

            <div className="ob-foot">
              <button type="button" onClick={() => setStep(3)}>上一步</button>
              <button type="button" className="primary" onClick={() => finishWizard("applications")}>
                开始使用
              </button>
            </div>
          </section>
        ) : null}
      </article>
    </div>
  );
}

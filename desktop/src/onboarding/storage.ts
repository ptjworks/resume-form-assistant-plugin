import type { AiProviderView, AiSettingsView, Invoke, ResumeOverview } from "../api.ts";

export const ONBOARDING_COMPLETED_KEY = "wangshen.onboarding.v1.completed";

export function isOnboardingCompleted(): boolean {
  try {
    return window.localStorage?.getItem(ONBOARDING_COMPLETED_KEY) === "1";
  } catch {
    return false;
  }
}

export function markOnboardingCompleted(): void {
  try {
    window.localStorage?.setItem(ONBOARDING_COMPLETED_KEY, "1");
  } catch {
    // 隐私模式或存储受限时静默忽略。
  }
}

export function clearOnboardingCompleted(): void {
  try {
    window.localStorage?.removeItem(ONBOARDING_COMPLETED_KEY);
  } catch {
    // 静默忽略。
  }
}

export function activeConfiguredProvider(settings: AiSettingsView | null | undefined): AiProviderView | null {
  if (!settings || !Array.isArray(settings.providers)) return null;
  const active = settings.providers.find((p) => p.id === settings.activeProviderId && p.keyConfigured);
  if (active) return active;
  return settings.providers.find((p) => p.keyConfigured) ?? null;
}

/**
 * 仅在未完成过引导、且经真实接口确认当前既没有带 Key 的 AI 服务商、也没有任何简历模板时自动弹出。
 * 没有桌面宿主或接口返回异常/空值时一律不打扰，避免误拦老用户或测试环境。
 */
export async function shouldAutoStartOnboarding(invoke: Invoke | null): Promise<boolean> {
  if (!invoke || isOnboardingCompleted()) return false;
  try {
    const [settings, overview] = await Promise.all([
      invoke<AiSettingsView>("get_ai_settings_cmd"),
      invoke<ResumeOverview>("resume_overview_cmd"),
    ]);
    if (!settings || !Array.isArray(settings.providers)) return false;
    if (!overview || !Array.isArray(overview.templates)) return false;
    const hasConfiguredAi = settings.providers.some((p) => p.keyConfigured);
    return !hasConfiguredAi && overview.templates.length === 0;
  } catch {
    return false;
  }
}

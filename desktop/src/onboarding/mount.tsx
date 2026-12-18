import "./onboarding.css";
import { useState } from "react";
import type { Invoke } from "../api.ts";
import { mountReact } from "../react/mount.tsx";
import { OnboardingWizard } from "./OnboardingWizard.tsx";
import type { OnboardingStep } from "./OnboardingWizard.tsx";
import { UserGuideModal } from "./UserGuideModal.tsx";
import { markOnboardingCompleted, shouldAutoStartOnboarding } from "./storage.ts";

export interface OnboardingCallbacks {
  navigate(route: string): Promise<boolean>;
  selectSettingsTab(tab: string): void;
  refreshResume(): void;
  onGuideOpenChange?(open: boolean): void;
}

export interface MountedOnboarding {
  openGuide(): void;
  closeGuide(): void;
  openWizard(step?: OnboardingStep): void;
  maybeAutoStart(): Promise<void>;
  isOpen(): boolean;
  unmount(): void;
}

export function mountOnboarding(
  container: Element,
  invoke: Invoke | null,
  callbacks: OnboardingCallbacks,
): MountedOnboarding {
  let state = {
    guideOpen: false,
    wizardOpen: false,
    wizardStep: 0 as OnboardingStep,
    wizardSession: 0,
  };
  let interactionGen = 0;

  function OnboardingRoot() {
    const [, setTick] = useState(0);
    // 确保挂载后外部更新可以触发重绘（主要由 mounted.update 驱动）。
    void setTick;
    return (
      <>
        <OnboardingWizard
          key={state.wizardSession}
          open={state.wizardOpen}
          initialStep={state.wizardStep}
          onCompleted={() => {
            interactionGen += 1;
            markOnboardingCompleted();
          }}
          onAiSaved={() => window.dispatchEvent(new Event("ai-settings-changed"))}
          onResumeCreated={() => callbacks.refreshResume()}
          onClose={(route, options) => {
            interactionGen += 1;
            state = { ...state, wizardOpen: false };
            render();
            if (route) {
              void callbacks.navigate(route).then((moved) => {
                if (moved && route === "settings" && options?.settingsTab) {
                  callbacks.selectSettingsTab(options.settingsTab);
                }
              });
            }
          }}
        />
        <UserGuideModal
          open={state.guideOpen}
          onClose={closeGuide}
          onReplayWizard={() => openWizard(0)}
          onOpenStore={() => {
            if (invoke) void invoke("open_extension_store_cmd").catch(() => {});
          }}
        />
      </>
    );
  }

  const mounted = mountReact(container, invoke, <OnboardingRoot />);

  function render() {
    callbacks.onGuideOpenChange?.(state.guideOpen);
    mounted.update(<OnboardingRoot />);
  }

  function openGuide() {
    interactionGen += 1;
    // 允许在首次向导打开时叠开使用指南，不丢弃用户进行到一半的向导输入。
    state = { ...state, guideOpen: true };
    render();
  }

  function closeGuide() {
    if (!state.guideOpen) return;
    interactionGen += 1;
    state = { ...state, guideOpen: false };
    render();
  }

  function openWizard(step: OnboardingStep = 0) {
    interactionGen += 1;
    state = {
      ...state,
      guideOpen: false,
      wizardOpen: true,
      wizardStep: step,
      wizardSession: state.wizardSession + 1,
    };
    render();
  }

  async function maybeAutoStart() {
    const gen = interactionGen;
    if (await shouldAutoStartOnboarding(invoke)) {
      if (gen === interactionGen && !state.guideOpen && !state.wizardOpen) {
        openWizard(0);
      }
    }
  }

  return {
    openGuide,
    closeGuide,
    openWizard,
    maybeAutoStart,
    isOpen: () => state.wizardOpen || state.guideOpen,
    unmount: () => mounted.unmount(),
  };
}

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AiSettingsView, Invoke, ResumeOverview, RuntimeStatus } from "../api.ts";
import { InvokeProvider } from "../react/invoke.tsx";
import { OnboardingWizard } from "./OnboardingWizard.tsx";
import { UserGuideModal } from "./UserGuideModal.tsx";
import {
  clearOnboardingCompleted,
  markOnboardingCompleted,
  shouldAutoStartOnboarding,
} from "./storage.ts";

beforeEach(() => {
  clearOnboardingCompleted();
});

afterEach(() => {
  cleanup();
  clearOnboardingCompleted();
});

test("首次启动判定：仅当未完成且无 AI、无模板时返回 true", async () => {
  const emptyInvoke: Invoke = (async (cmd) => {
    if (cmd === "get_ai_settings_cmd") return { providers: [], activeProviderId: null, strongProviderId: null, credentialError: null };
    if (cmd === "resume_overview_cmd") return { templates: [], activeTemplateId: null };
    return null;
  }) as Invoke;
  expect(await shouldAutoStartOnboarding(null)).toBe(false);
  expect(await shouldAutoStartOnboarding(emptyInvoke)).toBe(true);

  const hasAiInvoke: Invoke = (async (cmd) => {
    if (cmd === "get_ai_settings_cmd") {
      return {
        providers: [{ id: "p1", name: "DeepSeek", apiUrl: "https://api.deepseek.com/v1", model: "deepseek-chat", host: "api.deepseek.com", keyConfigured: true }],
        activeProviderId: "p1",
        strongProviderId: null,
        credentialError: null,
      };
    }
    if (cmd === "resume_overview_cmd") return { templates: [], activeTemplateId: null };
    return null;
  }) as Invoke;
  expect(await shouldAutoStartOnboarding(hasAiInvoke)).toBe(false);

  const hasTplInvoke: Invoke = (async (cmd) => {
    if (cmd === "get_ai_settings_cmd") return { providers: [], activeProviderId: null, strongProviderId: null, credentialError: null };
    if (cmd === "resume_overview_cmd") return { templates: [{ id: "t1", name: "模板", fieldCount: 3, updatedAt: "2026-12-01" }], activeTemplateId: "t1" };
    return null;
  }) as Invoke;
  expect(await shouldAutoStartOnboarding(hasTplInvoke)).toBe(false);

  markOnboardingCompleted();
  expect(await shouldAutoStartOnboarding(emptyInvoke)).toBe(false);
});

test("Step 1 保存 AI 调用 save_ai_provider_cmd 并派发 ai-settings-changed，且 Step 1 跳过进 Step 2 无 AI 分支", async () => {
  const user = userEvent.setup();
  const calls: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
  const onAiSaved = vi.fn();

  const invoke = (async (cmd: string, args?: Record<string, unknown>) => {
    calls.push({ cmd, args });
    if (cmd === "get_ai_settings_cmd") return { providers: [], activeProviderId: null, strongProviderId: null, credentialError: null } satisfies AiSettingsView;
    if (cmd === "resume_overview_cmd") return { templates: [], activeTemplateId: null } satisfies ResumeOverview;
    if (cmd === "get_runtime_status") return { nativeMessaging: [{ label: "Chrome", registered: false }] } as RuntimeStatus;
    if (cmd === "list_ai_models_cmd") {
      return {
        models: ["deepseek-chat", "deepseek-reasoner"],
        hiddenCount: 0,
        unsupportedCount: 0,
        host: "api.deepseek.com",
      };
    }
    if (cmd === "save_ai_provider_cmd") {
      return {
        view: {
          providers: [{ id: "p1", name: "DeepSeek", apiUrl: "https://api.deepseek.com/v1", model: "deepseek-chat", host: "api.deepseek.com", keyConfigured: true }],
          activeProviderId: "p1",
          strongProviderId: null,
          credentialError: null,
        },
        providerId: "p1",
        keyCleared: false,
        keyError: null,
      };
    }
    return null;
  }) as Invoke;

  const { unmount } = render(
    <InvokeProvider invoke={invoke}>
      <OnboardingWizard
        open
        initialStep={1}
        onClose={vi.fn()}
        onCompleted={vi.fn()}
        onAiSaved={onAiSaved}
        onResumeCreated={vi.fn()}
      />
    </InvokeProvider>,
  );

  await user.click(await screen.findByRole("button", { name: "通义千问" }));
  expect(await screen.findByLabelText("2. 填写 通义千问 API Key")).toBeTruthy();
  expect(screen.getByText("bailian.console.aliyun.com")).toBeTruthy();

  await user.click(screen.getByRole("button", { name: "DeepSeek" }));
  await user.type(await screen.findByLabelText(/API Key/), "sk-test-123456");
  await user.click(screen.getByRole("button", { name: "拉取模型" }));

  const chatBtn = await screen.findByRole("button", { name: "deepseek-chat" });
  const reasonerBtn = screen.getByRole("button", { name: "deepseek-reasoner" });
  expect(chatBtn.getAttribute("aria-pressed")).toBe("true");
  expect(reasonerBtn.getAttribute("aria-pressed")).toBe("false");

  await user.click(reasonerBtn);
  expect((screen.getByLabelText("3. 模型") as HTMLInputElement).value).toBe("deepseek-reasoner");
  expect(screen.getByRole("button", { name: "deepseek-reasoner" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole("button", { name: "deepseek-chat" }).getAttribute("aria-pressed")).toBe("false");

  await user.click(screen.getByRole("button", { name: "deepseek-chat" }));
  await user.click(screen.getByRole("button", { name: "保存并继续" }));

  await waitFor(() => expect(calls.some((c) => c.cmd === "save_ai_provider_cmd")).toBe(true));
  expect(onAiSaved).toHaveBeenCalledOnce();
  expect(await screen.findByText("准备你的第一份简历")).toBeTruthy();
  expect(screen.getByText(/已就绪/)).toBeTruthy();

  unmount();

  // 重新渲染测试 Step 1 点「暂时跳过」进入无 AI 分支。
  render(
    <InvokeProvider invoke={invoke}>
      <OnboardingWizard
        open
        initialStep={1}
        onClose={vi.fn()}
        onCompleted={vi.fn()}
        onAiSaved={vi.fn()}
        onResumeCreated={vi.fn()}
      />
    </InvokeProvider>,
  );

  await user.click(await screen.findByRole("button", { name: "暂时跳过" }));
  expect(await screen.findByText("未配 AI")).toBeTruthy();
  expect(screen.getByText("返回补配 AI（推荐）")).toBeTruthy();
  expect(screen.getByText("去简历页导入 Excel 模板")).toBeTruthy();
});

test("Step 3 商店与离线下载命令调用、Step 4 3 模块切换不关向导", async () => {
  const user = userEvent.setup();
  const calls: string[] = [];
  const onClose = vi.fn();
  const onCompleted = vi.fn();

  const invoke = (async (cmd: string) => {
    calls.push(cmd);
    if (cmd === "get_ai_settings_cmd") return { providers: [], activeProviderId: null, strongProviderId: null, credentialError: null };
    if (cmd === "resume_overview_cmd") return { templates: [], activeTemplateId: null };
    if (cmd === "get_runtime_status") return { nativeMessaging: [{ label: "Chrome", registered: false }] };
    return null;
  }) as Invoke;

  render(
    <InvokeProvider invoke={invoke}>
      <OnboardingWizard
        open
        initialStep={3}
        onClose={onClose}
        onCompleted={onCompleted}
        onAiSaved={vi.fn()}
        onResumeCreated={vi.fn()}
      />
    </InvokeProvider>,
  );

  await user.click(await screen.findByRole("button", { name: "前往 Chrome 商店安装" }));
  await user.click(screen.getByRole("button", { name: "打不开商店？去下载离线插件包" }));
  expect(calls).toContain("open_extension_store_cmd");
  expect(calls).toContain("open_plugin_release_cmd");

  await user.click(screen.getByRole("button", { name: "最后 10 秒：认认门" }));
  expect(await screen.findByText("花 10 秒认认这 3 块")).toBeTruthy();

  await user.click(screen.getByRole("tab", { name: "2. 管进度" }));
  expect(screen.getByText(/笔面试时间自动同步/)).toBeTruthy();
  expect(onClose).not.toHaveBeenCalled();

  await user.click(screen.getByRole("tab", { name: "3. 复盘与社区" }));
  expect(screen.getByText(/本地面试复盘留底/)).toBeTruthy();
  expect(onClose).not.toHaveBeenCalled();

  await user.click(screen.getByRole("button", { name: "开始使用" }));
  expect(onCompleted).toHaveBeenCalledOnce();
  expect(onClose).toHaveBeenCalledWith("applications", undefined);
});

test("使用指南 4 分类切换与重看首次向导", async () => {
  const user = userEvent.setup();
  const onClose = vi.fn();
  const onReplayWizard = vi.fn();

  render(<UserGuideModal open onClose={onClose} onReplayWizard={onReplayWizard} onOpenStore={vi.fn()} />);

  expect(screen.getByText("网申快填 · 使用指南")).toBeTruthy();
  await user.click(screen.getByRole("tab", { name: /网页填表技巧/ }));
  expect(screen.getByText("一键填写，没填全怎么办")).toBeTruthy();
  await user.click(screen.getByRole("tab", { name: /求职进度管理/ }));
  expect(screen.getByText("在「发现岗位」一次搜多个关键词")).toBeTruthy();
  await user.click(screen.getByRole("tab", { name: /隐私与常见问题/ }));
  expect(screen.getByText("插件提示「未连接桌面端」怎么办？")).toBeTruthy();

  await user.click(screen.getByRole("tab", { name: /新手入门/ }));
  await user.click(screen.getByRole("button", { name: "重看首次向导" }));
  expect(onClose).toHaveBeenCalledOnce();
  expect(onReplayWizard).toHaveBeenCalledOnce();
});

import { expect, test, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AiProviderView, Invoke, SaveProviderResult } from "../api.ts";
import { InvokeProvider } from "../react/invoke.tsx";
import { ProviderEditor } from "./ProviderEditor.tsx";
import { PRESETS } from "./ai-settings.ts";

const existing: AiProviderView = {
  id: "p1", name: "DeepSeek", apiUrl: "https://api.deepseek.com/v1/chat/completions",
  model: "deepseek-chat", host: "api.deepseek.com", keyConfigured: true,
};

const saved = (over: Partial<SaveProviderResult> = {}): SaveProviderResult => ({
  view: { providers: [existing], activeProviderId: "p1", strongProviderId: null, credentialError: null },
  providerId: "p1", keyCleared: false, keyError: null, ...over,
});

function mount(
  props: Partial<Parameters<typeof ProviderEditor>[0]>,
  handler: (command: string, args?: Record<string, unknown>) => unknown,
) {
  const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
  const invoke = (async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    return handler(command, args);
  }) as Invoke;
  const onSaved = vi.fn();
  const onCancel = vi.fn();
  render(
    <InvokeProvider invoke={invoke}>
      <ProviderEditor provider={null} preset={null} credentialError={null} onSaved={onSaved} onCancel={onCancel} {...props} />
    </InvokeProvider>,
  );
  return { calls, onSaved, onCancel };
}

test("从预设新建：填好地址，保存时连 Key 一起交出去", async () => {
  const user = userEvent.setup();
  const { calls, onSaved } = mount(
    { preset: { id: "deepseek", name: "DeepSeek", apiUrl: "https://api.deepseek.com/v1", keyPage: "https://platform.deepseek.com/api_keys", modelHint: "deepseek-chat" } },
    () => saved(),
  );
  expect(screen.getByLabelText("接口地址")).toHaveProperty("value", "https://api.deepseek.com/v1");
  expect(screen.getByText("https://platform.deepseek.com/api_keys")).toBeTruthy();
  await user.type(screen.getByLabelText("模型名称"), "deepseek-chat");
  await user.type(screen.getByLabelText("API Key"), "sk-x");
  await user.click(screen.getByRole("button", { name: "保存配置" }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(calls[0]).toEqual({
    command: "save_ai_provider_cmd",
    args: { provider: { id: null, name: "DeepSeek", apiUrl: "https://api.deepseek.com/v1", model: "deepseek-chat" }, key: "sk-x" },
  });
});

test("OpenCode Go 预设预填地址、说明支持三种协议，并保存预设标识", async () => {
  const user = userEvent.setup();
  const preset = PRESETS.find((p) => p.id === "opencode-go")!;
  const { calls } = mount({ preset }, (command) =>
    command === "list_ai_models_cmd"
      ? { models: ["claude-haiku-5-5"], hiddenCount: 0, unsupportedCount: 0, host: "opencode.ai" }
      : saved(),
  );
  expect(screen.getByLabelText("接口地址")).toHaveProperty("value", "https://opencode.ai/zen/go/v1");
  expect(screen.getByText("支持 chat/completions、responses 和 messages 协议的模型，按模型自动选。")).toBeTruthy();
  expect(screen.getByText("按模型自动选")).toBeTruthy();
  expect(screen.getByLabelText("模型名称")).toHaveProperty("placeholder", "deepseek-v4.1-flash");
  await user.click(screen.getByRole("button", { name: "获取模型" }));
  await waitFor(() => expect(calls.some((c) => c.command === "list_ai_models_cmd")).toBe(true));
  expect(calls[0]).toEqual({
    command: "list_ai_models_cmd",
    args: {
      providerId: null,
      apiUrl: "https://opencode.ai/zen/go/v1",
      key: null,
      preset: "opencode-go",
    },
  });
  await user.type(screen.getByLabelText("模型名称"), "claude-haiku-5-5");
  await user.click(screen.getByRole("button", { name: "保存配置" }));
  await waitFor(() => expect(calls.length).toBe(2));
  expect(calls[1]).toEqual({
    command: "save_ai_provider_cmd",
    args: {
      provider: {
        id: null,
        name: "OpenCode Go",
        apiUrl: "https://opencode.ai/zen/go/v1",
        model: "claude-haiku-5-5",
        preset: "opencode-go",
      },
      key: null,
    },
  });
});

test("自定义填 /messages 地址自动识别为 Anthropic Messages，拉不到模型仍可手填保存", async () => {
  const user = userEvent.setup();
  const preset = PRESETS.find((p) => p.id === "custom")!;
  const { calls, onSaved } = mount({ preset }, (command) => {
    if (command === "list_ai_models_cmd") {
      throw { code: "AI_MODELS_NOT_FOUND", message: "relay.example 没有返回模型列表（HTTP 404），可直接手填模型名称。" };
    }
    return saved();
  });
  fireEvent.change(screen.getByLabelText("服务商名称"), { target: { value: "自建中转" } });
  fireEvent.change(screen.getByLabelText("接口地址"), { target: { value: "https://relay.example/v1/messages" } });
  expect(screen.getByText("Anthropic Messages")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "获取模型" }));
  expect(await screen.findByText(/可直接手填模型名称/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("模型名称"), { target: { value: "claude-haiku-5-5" } });
  fireEvent.change(screen.getByLabelText("API Key"), { target: { value: "sk-ant-test" } });
  await user.click(screen.getByRole("button", { name: "保存配置" }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(calls.find((c) => c.command === "save_ai_provider_cmd")).toEqual({
    command: "save_ai_provider_cmd",
    args: {
      provider: {
        id: null,
        name: "自建中转",
        apiUrl: "https://relay.example/v1/messages",
        model: "claude-haiku-5-5",
      },
      key: "sk-ant-test",
    },
  });
});

test("自定义填 /responses 地址自动识别为 OpenAI Responses，并正常保存", async () => {
  const user = userEvent.setup();
  const preset = PRESETS.find((p) => p.id === "custom")!;
  const { calls, onSaved } = mount({ preset }, () => saved());
  fireEvent.change(screen.getByLabelText("服务商名称"), { target: { value: "OpenAI Responses" } });
  fireEvent.change(screen.getByLabelText("接口地址"), { target: { value: "https://relay.example/v1/responses" } });
  expect(screen.getByText("OpenAI Responses")).toBeTruthy();
  expect(screen.getByLabelText("模型名称")).toHaveProperty("placeholder", "填写模型名");
  fireEvent.change(screen.getByLabelText("模型名称"), { target: { value: "gpt-5.4" } });
  fireEvent.change(screen.getByLabelText("API Key"), { target: { value: "sk-resp-test" } });
  await user.click(screen.getByRole("button", { name: "保存配置" }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(calls.find((c) => c.command === "save_ai_provider_cmd")).toEqual({
    command: "save_ai_provider_cmd",
    args: {
      provider: {
        id: null,
        name: "OpenAI Responses",
        apiUrl: "https://relay.example/v1/responses",
        model: "gpt-5.4",
      },
      key: "sk-resp-test",
    },
  });
});

test("OpenAI 预设提示新模型会自动走 Responses 接口", () => {
  mount({ preset: PRESETS.find((p) => p.id === "openai")! }, () => saved());
  expect(screen.getByText("官方地址填写 GPT-5/6 或 o 系列新模型时，发送会自动走 Responses 接口，无需手动改地址。")).toBeTruthy();
});

test("没有说明的预设不显示说明", () => {
  mount({ preset: PRESETS.find((p) => p.id === "deepseek")! }, () => saved());
  expect(screen.queryByText(/支持 chat\/completions、responses 和 messages/)).toBeNull();
  expect(screen.queryByText(/自动走 Responses 接口/)).toBeNull();
});

test("OpenCode Go 同源改填 /responses 或 /messages 时不再按目录模式传预设标识", async () => {
  const user = userEvent.setup();
  const { calls } = mount(
    {
      provider: {
        id: "p-oc",
        name: "OpenCode Go",
        apiUrl: "https://opencode.ai/zen/go/v1/chat/completions",
        model: "gpt-5.4",
        host: "opencode.ai",
        keyConfigured: true,
        preset: "opencode-go",
      },
    },
    (command) =>
      command === "list_ai_models_cmd"
        ? { models: ["gpt-5.4"], hiddenCount: 0, unsupportedCount: 0, host: "opencode.ai" }
        : saved({ providerId: "p-oc" }),
  );
  fireEvent.change(screen.getByLabelText("接口地址"), { target: { value: "https://opencode.ai/zen/go/openai/v1/responses" } });
  expect(screen.getByText("OpenAI Responses")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "获取模型" }));
  await waitFor(() => expect(calls.length).toBe(1));
  expect(calls[0]).toEqual({
    command: "list_ai_models_cmd",
    args: {
      providerId: "p-oc",
      apiUrl: "https://opencode.ai/zen/go/openai/v1/responses",
      key: null,
    },
  });
  fireEvent.change(screen.getByLabelText("接口地址"), { target: { value: "https://opencode.ai/zen/go/anthropic/v1/messages" } });
  expect(screen.getByText("Anthropic Messages")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "保存配置" }));
  await waitFor(() => expect(calls.length).toBe(2));
  expect(calls[1]).toEqual({
    command: "save_ai_provider_cmd",
    args: {
      provider: {
        id: "p-oc",
        name: "OpenCode Go",
        apiUrl: "https://opencode.ai/zen/go/anthropic/v1/messages",
        model: "gpt-5.4",
      },
      key: null,
    },
  });
});

test("OpenCode Go 换了来源保存时不带原预设标识，手填 /messages 显示 Anthropic Messages", async () => {
  const user = userEvent.setup();
  const { calls } = mount(
    {
      provider: {
        id: "p-oc",
        name: "OpenCode Go",
        apiUrl: "https://opencode.ai/zen/go/v1/chat/completions",
        model: "claude-haiku-5-5",
        host: "opencode.ai",
        keyConfigured: true,
        preset: "opencode-go",
      },
    },
    () => saved({ providerId: "p-oc", keyCleared: true }),
  );
  expect(screen.getByText("按模型自动选")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("接口地址"), { target: { value: "https://relay.example/v1/messages" } });
  expect(screen.getByText("Anthropic Messages")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "保存配置" }));
  await waitFor(() => expect(calls.length).toBe(1));
  expect(calls[0]).toEqual({
    command: "save_ai_provider_cmd",
    args: {
      provider: {
        id: "p-oc",
        name: "OpenCode Go",
        apiUrl: "https://relay.example/v1/messages",
        model: "claude-haiku-5-5",
      },
      key: null,
    },
  });
});

test("编辑已有服务商不填 Key 时不动原来的 Key", async () => {
  const user = userEvent.setup();
  const { calls } = mount({ provider: existing }, () => saved());
  await user.click(screen.getByRole("button", { name: "保存配置" }));
  await waitFor(() => expect(calls.length).toBe(1));
  expect(calls[0].args?.key).toBeNull();
});

test("主机变了、旧 Key 被清掉时要说出来", async () => {
  const user = userEvent.setup();
  const { onSaved } = mount({ provider: existing }, () => saved({ keyCleared: true }));
  const url = screen.getByLabelText("接口地址");
  await user.clear(url);
  await user.type(url, "https://api.moonshot.cn/v1");
  await user.click(screen.getByRole("button", { name: "保存配置" }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(onSaved.mock.calls[0][0]).toMatchObject({ keyCleared: true });
});

test("获取模型：用刚填的 Key，点候选填进模型名", async () => {
  const user = userEvent.setup();
  const { calls } = mount({ provider: existing }, (command) =>
    command === "list_ai_models_cmd" ? { models: ["deepseek-chat", "deepseek-reasoner"], hiddenCount: 1, host: "api.deepseek.com" } : saved(),
  );
  await user.type(screen.getByLabelText("API Key"), "sk-new");
  await user.clear(screen.getByLabelText("模型名称"));
  await user.click(screen.getByRole("button", { name: "获取模型" }));
  await user.click(await screen.findByRole("button", { name: "deepseek-reasoner" }));
  expect(screen.getByLabelText("模型名称")).toHaveProperty("value", "deepseek-reasoner");
  expect(calls[0]).toEqual({
    command: "list_ai_models_cmd",
    args: { providerId: "p1", apiUrl: existing.apiUrl, key: "sk-new" },
  });
  expect(screen.getByText(/另有 1 个非对话模型已隐藏/)).toBeTruthy();
});

test("姗姗来迟的获取模型结果被丢弃：地址在它回来之前已经改了", async () => {
  const user = userEvent.setup();
  let resolveStale: ((value: unknown) => void) | null = null;
  const stale = new Promise((resolve) => {
    resolveStale = resolve;
  });
  let requestCount = 0;
  mount({ provider: existing }, (command) => {
    if (command === "list_ai_models_cmd") {
      requestCount += 1;
      return requestCount === 1 ? stale : { models: ["fresh-model"], hiddenCount: 0, host: "api.moonshot.cn" };
    }
    return saved();
  });
  await user.clear(screen.getByLabelText("模型名称"));
  // 第一次点「获取模型」：请求还挂着，还没回来。
  await user.click(screen.getByRole("button", { name: "获取模型" }));
  // 回来之前先把地址改了：这一步应该让第一个请求的序号作废。
  await user.clear(screen.getByLabelText("接口地址"));
  await user.type(screen.getByLabelText("接口地址"), "https://api.moonshot.cn/v1");
  // 现在第一个请求的结果才姗姗来迟——它不该再把候选画出来。
  resolveStale!({ models: ["stale-model"], hiddenCount: 0, host: "api.deepseek.com" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(screen.queryByRole("button", { name: "stale-model" })).toBeNull();
  expect(screen.queryByText(/stale-model|api\.deepseek\.com/)).toBeNull();
  // 新请求正常还能发起、正常展示。
  await user.click(screen.getByRole("button", { name: "获取模型" }));
  expect(await screen.findByRole("button", { name: "fresh-model" })).toBeTruthy();
});

test("改地址后旧候选作废", async () => {
  const user = userEvent.setup();
  mount({ provider: existing }, () => ({ models: ["deepseek-chat"], hiddenCount: 0, host: "api.deepseek.com" }));
  await user.click(screen.getByRole("button", { name: "获取模型" }));
  expect(await screen.findByRole("button", { name: "deepseek-chat" })).toBeTruthy();
  await user.type(screen.getByLabelText("接口地址"), "x");
  expect(screen.queryByRole("button", { name: "deepseek-chat" })).toBeNull();
});

test("获取失败只提示，不拦保存", async () => {
  const user = userEvent.setup();
  const { calls } = mount({ provider: existing }, (command) => {
    if (command === "list_ai_models_cmd") throw { code: "AI_MODELS_AUTH", message: "api.deepseek.com 拒绝了这个 Key（HTTP 401）" };
    return saved();
  });
  await user.click(screen.getByRole("button", { name: "获取模型" }));
  expect(await screen.findByText(/拒绝了这个 Key/)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "保存配置" }));
  await waitFor(() => expect(calls.some((c) => c.command === "save_ai_provider_cmd")).toBe(true));
});

test("保存失败时调用 onFailed，让上层刷新 Key 状态", async () => {
  const user = userEvent.setup();
  const onFailed = vi.fn();
  const { calls } = mount({ provider: existing, onFailed }, (command) => {
    if (command === "save_ai_provider_cmd") throw { code: "AI_SETTINGS_INVALID", message: "模型名称不能为空" };
    return saved();
  });
  await user.click(screen.getByRole("button", { name: "保存配置" }));
  await waitFor(() => expect(calls.some((c) => c.command === "save_ai_provider_cmd")).toBe(true));
  expect(onFailed).toHaveBeenCalledTimes(1);
  expect(await screen.findByText(/模型名称不能为空/)).toBeTruthy();
});

test("获取模型失败不调用 onFailed：那是保存失败专用的", async () => {
  const user = userEvent.setup();
  const onFailed = vi.fn();
  mount({ provider: existing, onFailed }, (command) => {
    if (command === "list_ai_models_cmd") throw { code: "AI_MODELS_AUTH", message: "拒绝了这个 Key" };
    return saved();
  });
  await user.click(screen.getByRole("button", { name: "获取模型" }));
  await screen.findByText(/拒绝了这个 Key/);
  expect(onFailed).not.toHaveBeenCalled();
});

test("清除 Key 要在弹窗里确认，取消不动凭据库", async () => {
  const user = userEvent.setup();
  const { calls } = mount({ provider: existing }, () => ({ providers: [{ ...existing, keyConfigured: false }], activeProviderId: "p1", credentialError: null }));
  const trigger = screen.getByRole("button", { name: "清除已保存的 Key" });
  await user.click(trigger);
  const dialog = await screen.findByRole("dialog", { name: "清除这个服务商的 Key？" });
  expect(within(dialog).getByText("服务商：DeepSeek")).toBeTruthy();
  // 危险动作默认停在「取消」上。
  expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "取消" }));
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(calls).toHaveLength(0);
  expect(document.activeElement).toBe(trigger);
  await user.click(trigger);
  await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "清除 Key" }));
  await waitFor(() => expect(calls[0]).toEqual({ command: "clear_ai_key_cmd", args: { providerId: "p1" } }));
  expect(await screen.findByText("Key 已从系统凭据库删除。")).toBeTruthy();
});

test("清除 Key 失败时弹窗不关，原因写在弹窗里", async () => {
  const user = userEvent.setup();
  mount({ provider: existing }, () => { throw { code: "AI_CREDENTIAL", message: "钥匙串锁着" }; });
  await user.click(screen.getByRole("button", { name: "清除已保存的 Key" }));
  const dialog = await screen.findByRole("dialog");
  await user.click(within(dialog).getByRole("button", { name: "清除 Key" }));
  expect((await within(dialog).findByRole("alert")).textContent).toMatch(/钥匙串锁着/);
  expect(screen.getByRole("dialog")).toBe(dialog);
});

test("已保存 Key 时输入框留空表示不改，界面不显示 Key 或尾号", () => {
  mount({ provider: existing }, () => saved());
  const input = screen.getByLabelText("API Key") as HTMLInputElement;
  expect(input.value).toBe("");
  expect(input.type).toBe("password");
  expect(input.placeholder).toBe("留空表示不修改");
  expect(screen.getByText(/留空表示继续使用系统凭据库里已保存的 Key/)).toBeTruthy();
});

test("明文 http 与地址里夹带凭据会提示", async () => {
  const user = userEvent.setup();
  mount({}, () => saved());
  await user.type(screen.getByLabelText("接口地址"), "http://relay.example.com/v1?api_key=abc");
  expect(screen.getAllByRole("status").length).toBeGreaterThanOrEqual(1);
});

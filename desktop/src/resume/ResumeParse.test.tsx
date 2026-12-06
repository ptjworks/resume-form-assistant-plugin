import { StrictMode } from "react";
import { expect, test, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AiSettingsView, Invoke } from "../api.ts";
import { InvokeProvider } from "../react/invoke.tsx";
import { MAX_TEMPLATE_BYTES } from "./parse-limits.ts";
import { splitResumeText } from "./parse-resume.ts";
import { templateBytes } from "./parse-trim.ts";
import { ResumeParse } from "./ResumeParse.tsx";
import { ResumeView } from "./ResumeView.tsx";
import type { FilePickers } from "./TemplateList.tsx";

const settings: AiSettingsView = {
  providers: [{ id: "p1", name: "DeepSeek", apiUrl: "https://api.deepseek.com/v1/chat/completions", model: "deepseek-chat", host: "api.deepseek.com", keyConfigured: true }],
  activeProviderId: "p1",
  strongProviderId: null,
  credentialError: null,
};

const emptyOverview = { templates: [], activeTemplateId: null };

function mount(handler: (command: string, args?: Record<string, unknown>) => unknown, strict = false, pickers: FilePickers | null = null) {
  const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
  const invoke = (async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    return handler(command, args);
  }) as Invoke;
  const onCreated = vi.fn();
  const tree = (
    <InvokeProvider invoke={invoke}>
      <ResumeParse onCreated={onCreated} extract={async () => "张三\n某大学"} pickers={pickers} />
    </InvokeProvider>
  );
  // 桌面程序用 StrictMode 挂载（react/mount.tsx）：开发构建里 effect 会先卸一次再装一次。
  const { unmount } = render(strict ? <StrictMode>{tree}</StrictMode> : tree);
  return { calls, onCreated, unmount };
}

const upload = async (user: ReturnType<typeof userEvent.setup>) =>
  user.upload(screen.getByLabelText(/上传简历/), new File(["x"], "张三简历.pdf"));

// 短暂让出宏任务队列：不依赖组件仍然挂载（unmount 之后 screen 查询会失败），
// 只用来确认「组件卸载后 promise 落地」这条分支已经跑完。
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

test("确认前说清楚发给谁、发多少字，确认后才发送", async () => {
  const user = userEvent.setup();
  const { calls, onCreated } = mount((command) => {
    if (command === "get_ai_settings_cmd") return settings;
    if (command === "resume_overview_cmd") return emptyOverview;
    if (command === "ai_complete_cmd") return '[{"group":"基本信息","key":"姓名","value":"张三"}]';
    if (command === "create_resume_template_cmd") {
      return { template: { id: "t1", name: "张三简历（AI 解析）", fieldCount: 1, updatedAt: "" }, previousFieldCount: null, skippedSecretFields: 0 };
    }
    return null;
  });
  await upload(user);
  const dialog = await screen.findByRole("dialog", { name: "发送简历给 AI 解析？" });
  expect(within(dialog).getByText("DeepSeek")).toBeTruthy();
  expect(within(dialog).getByText("api.deepseek.com")).toBeTruthy();
  expect(within(dialog).getByText("deepseek-chat")).toBeTruthy();
  expect(within(dialog).getByText(/《张三简历\.pdf》的全文（6 字）/)).toBeTruthy();
  expect(within(dialog).getByText(/对方可能留存这些内容。解析成功后会直接新建模板并设为当前/)).toBeTruthy();
  // 外发不是默认动作：焦点先落在「不发送」上。
  expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "不发送" }));
  expect(calls.some((c) => c.command === "ai_complete_cmd")).toBe(false);
  await user.click(within(dialog).getByRole("button", { name: "发送并解析" }));
  await waitFor(() => expect(onCreated).toHaveBeenCalledWith("t1"));
  expect(screen.getByText("已存为模板「张三简历（AI 解析）」并设为当前，共 1 个字段。")).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
  const sent = calls.find((c) => c.command === "ai_complete_cmd")!;
  expect(sent.args).toMatchObject({
    providerId: "p1",
    apiUrl: "https://api.deepseek.com/v1/chat/completions",
    model: "deepseek-chat",
  });
  const created = calls.find((c) => c.command === "create_resume_template_cmd")!;
  expect(created.args).toEqual({ name: "张三简历（AI 解析）", groups: [{ name: "基本信息", fields: [{ key: "姓名", value: "张三" }] }] });
});

test("确认之后服务商变了：后端拒绝时如实提示，得重新确认一次", async () => {
  const user = userEvent.setup();
  const { calls } = mount((command) => {
    if (command === "get_ai_settings_cmd") return settings;
    if (command === "resume_overview_cmd") return emptyOverview;
    if (command === "ai_complete_cmd") {
      throw { code: "AI_PROVIDER_CHANGED", message: "当前服务商在确认之后变了，请重新选择文件确认一次。" };
    }
    return null;
  });
  await upload(user);
  await user.click(await screen.findByRole("button", { name: "发送并解析" }));
  expect(await screen.findByText("当前服务商在确认之后变了，请重新选择文件确认一次。")).toBeTruthy();
  const sent = calls.find((c) => c.command === "ai_complete_cmd")!;
  expect(sent.args?.providerId).toBe("p1");
  expect(calls.some((c) => c.command === "create_resume_template_cmd")).toBe(false);
});

test("没有可用服务商时不让发送，并指向设置页", async () => {
  const user = userEvent.setup();
  mount((command) => {
    if (command === "get_ai_settings_cmd") return { providers: [], activeProviderId: null, credentialError: null };
    if (command === "resume_overview_cmd") return emptyOverview;
    return null;
  });
  await upload(user);
  expect(await screen.findByText(/先在「设置 → AI」添加服务商/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "发送并解析" })).toHaveProperty("disabled", true);
});

test("模板已经有 25 个时不让发送，并提示先删掉", async () => {
  const user = userEvent.setup();
  const templates = Array.from({ length: 25 }, (_, i) => ({ id: `t${i}`, name: `t${i}`, fieldCount: 1, updatedAt: "" }));
  mount((command) => {
    if (command === "get_ai_settings_cmd") return settings;
    if (command === "resume_overview_cmd") return { templates, activeTemplateId: null };
    return null;
  });
  await upload(user);
  expect(await screen.findByText(/模板已经有 25 个，先删掉用不上的再解析/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "发送并解析" })).toHaveProperty("disabled", true);
});

test("等待中可以取消，取消后如实显示已取消", async () => {
  const user = userEvent.setup();
  let reject: (reason?: unknown) => void = () => {};
  const { calls } = mount((command) => {
    if (command === "get_ai_settings_cmd") return settings;
    if (command === "resume_overview_cmd") return emptyOverview;
    if (command === "ai_complete_cmd") return new Promise((_resolve, rej) => { reject = rej; });
    if (command === "cancel_analysis_cmd") {
      reject({ code: "AI_CANCELLED", message: "已取消。取消不保证对方停止计算或停止计费。" });
      return true;
    }
    return null;
  });
  await upload(user);
  await user.click(await screen.findByRole("button", { name: "发送并解析" }));
  await user.click(await screen.findByRole("button", { name: "取消解析" }));
  const cancel = calls.find((c) => c.command === "cancel_analysis_cmd")!;
  const sent = calls.find((c) => c.command === "ai_complete_cmd")!;
  expect(cancel.args?.requestId).toBe(sent.args?.requestId);
  expect(await screen.findByText("已取消。取消不保证对方停止计算或停止计费。")).toBeTruthy();
});

test("模型返回乱码时如实提示，不建模板", async () => {
  const user = userEvent.setup();
  const { calls } = mount((command) => {
    if (command === "get_ai_settings_cmd") return settings;
    if (command === "resume_overview_cmd") return emptyOverview;
    if (command === "ai_complete_cmd") return "抱歉";
    return null;
  });
  await upload(user);
  await user.click(await screen.findByRole("button", { name: "发送并解析" }));
  expect(await screen.findByText(/AI 返回格式异常/)).toBeTruthy();
  expect(calls.some((c) => c.command === "create_resume_template_cmd")).toBe(false);
});

test("剔掉的密码类字段要说出来", async () => {
  const user = userEvent.setup();
  mount((command) => {
    if (command === "get_ai_settings_cmd") return settings;
    if (command === "resume_overview_cmd") return emptyOverview;
    if (command === "ai_complete_cmd") return '[{"group":"g","key":"k","value":"v"}]';
    if (command === "create_resume_template_cmd") {
      return { template: { id: "t1", name: "n", fieldCount: 1, updatedAt: "" }, previousFieldCount: null, skippedSecretFields: 2 };
    }
    return null;
  });
  await upload(user);
  await user.click(await screen.findByRole("button", { name: "发送并解析" }));
  expect(await screen.findByText(/另有 2 个像密码或验证码的字段没有存/)).toBeTruthy();
});

test("建模板失败时可以不重新调用 AI、直接重新保存", async () => {
  const user = userEvent.setup();
  let createCalls = 0;
  const { calls } = mount((command) => {
    if (command === "get_ai_settings_cmd") return settings;
    if (command === "resume_overview_cmd") return emptyOverview;
    if (command === "ai_complete_cmd") return '[{"group":"基本信息","key":"姓名","value":"张三"}]';
    if (command === "create_resume_template_cmd") {
      createCalls += 1;
      if (createCalls === 1) throw { code: "STORE_ERROR", message: "写不进去" };
      return { template: { id: "t1", name: "张三简历（AI 解析）", fieldCount: 1, updatedAt: "" }, previousFieldCount: null, skippedSecretFields: 0 };
    }
    return null;
  });
  await upload(user);
  await user.click(await screen.findByRole("button", { name: "发送并解析" }));
  expect(await screen.findByText("写不进去")).toBeTruthy();
  expect(screen.getByText(/保存时出错，新模板没有建成。可以重新保存/)).toBeTruthy();
  const retry = await screen.findByRole("button", { name: "重新保存" });
  await user.click(retry);
  await waitFor(() => expect(screen.getByText(/已存为模板/)).toBeTruthy());
  expect(calls.filter((c) => c.command === "ai_complete_cmd")).toHaveLength(1);
  expect(calls.filter((c) => c.command === "create_resume_template_cmd")).toHaveLength(2);
});

test("解析中途离开页面：卸载时取消请求，回来的结果不再建模板或提示", async () => {
  const user = userEvent.setup();
  let resolveAi: (value: unknown) => void = () => {};
  const { calls, onCreated, unmount } = mount((command) => {
    if (command === "get_ai_settings_cmd") return settings;
    if (command === "resume_overview_cmd") return emptyOverview;
    if (command === "ai_complete_cmd") return new Promise((resolve) => { resolveAi = resolve; });
    if (command === "cancel_analysis_cmd") return true;
    if (command === "create_resume_template_cmd") {
      return { template: { id: "t1", name: "n", fieldCount: 1, updatedAt: "" }, previousFieldCount: null, skippedSecretFields: 0 };
    }
    return null;
  });
  await upload(user);
  await user.click(await screen.findByRole("button", { name: "发送并解析" }));
  expect(calls.some((c) => c.command === "ai_complete_cmd")).toBe(true);

  unmount();
  expect(calls.some((c) => c.command === "cancel_analysis_cmd")).toBe(true);

  resolveAi('[{"group":"g","key":"k","value":"v"}]');
  await flush();

  expect(calls.some((c) => c.command === "create_resume_template_cmd")).toBe(false);
  expect(onCreated).not.toHaveBeenCalled();
});

test("StrictMode 下挂载后仍能进入确认外发这一步", async () => {
  const user = userEvent.setup();
  mount((command) => {
    if (command === "get_ai_settings_cmd") return settings;
    if (command === "resume_overview_cmd") return emptyOverview;
    return null;
  }, true);
  await upload(user);
  expect(await screen.findByRole("button", { name: "发送并解析" })).toBeTruthy();
});

test("整份文字超过 20 万字时不让发送", async () => {
  const user = userEvent.setup();
  const onCreated = vi.fn();
  const invoke = (async (command: string) => {
    if (command === "get_ai_settings_cmd") return settings;
    if (command === "resume_overview_cmd") return emptyOverview;
    return null;
  }) as Invoke;
  render(
    <InvokeProvider invoke={invoke}>
      <ResumeParse onCreated={onCreated} extract={async () => "字".repeat(205_000)} />
    </InvokeProvider>,
  );
  await upload(user);
  expect(await screen.findByText(/超过 20 万字/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "发送并解析" })).toHaveProperty("disabled", true);
});

test("不发送就关掉确认，什么都不外发", async () => {
  const user = userEvent.setup();
  const { calls } = mount((command) => {
    if (command === "get_ai_settings_cmd") return settings;
    if (command === "resume_overview_cmd") return emptyOverview;
    return null;
  });
  await upload(user);
  await user.click(await screen.findByRole("button", { name: "不发送" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(calls.some((c) => c.command === "ai_complete_cmd")).toBe(false);
});

test("文件读不出文字时如实提示，不进入外发确认", async () => {
  const user = userEvent.setup();
  const invoke = (async (command: string) => {
    if (command === "get_ai_settings_cmd") return settings;
    if (command === "resume_overview_cmd") return emptyOverview;
    return null;
  }) as Invoke;
  render(
    <InvokeProvider invoke={invoke}>
      <ResumeParse onCreated={() => {}} extract={async () => { throw new Error("这份 PDF 没有可读取的文字，可能是扫描版。"); }} />
    </InvokeProvider>,
  );
  await upload(user);
  expect(await screen.findByText("这份 PDF 没有可读取的文字，可能是扫描版。")).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("等待时可以在后台继续，工作区里仍能查看进度和取消", async () => {
  const user = userEvent.setup();
  let reject: (reason?: unknown) => void = () => {};
  const { calls } = mount((command) => {
    if (command === "get_ai_settings_cmd") return settings;
    if (command === "resume_overview_cmd") return emptyOverview;
    if (command === "ai_complete_cmd") return new Promise((_resolve, rej) => { reject = rej; });
    if (command === "cancel_analysis_cmd") {
      reject({ code: "AI_CANCELLED", message: "已取消。取消不保证对方停止计算或停止计费。" });
      return true;
    }
    return null;
  });
  await upload(user);
  await user.click(await screen.findByRole("button", { name: "发送并解析" }));
  const waiting = await screen.findByRole("dialog", { name: "AI 正在解析" });
  expect(within(waiting).getByText(/不保证对方停止计算或计费/)).toBeTruthy();
  await user.click(within(waiting).getByRole("button", { name: "在后台继续" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  const progress = screen.getByRole("group", { name: "AI 解析进度" });
  expect(within(progress).getByText(/AI 正在解析《张三简历\.pdf》/)).toBeTruthy();
  await user.click(within(progress).getByRole("button", { name: "查看进度" }));
  expect(screen.getByRole("dialog", { name: "AI 正在解析" })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "在后台继续" }));
  await user.click(within(screen.getByRole("group", { name: "AI 解析进度" })).getByRole("button", { name: "取消解析" }));
  expect(calls.some((c) => c.command === "cancel_analysis_cmd")).toBe(true);
  expect(await screen.findByText("已取消。取消不保证对方停止计算或停止计费。")).toBeTruthy();
  expect(screen.queryByRole("group", { name: "AI 解析进度" })).toBeNull();
  expect(calls.some((c) => c.command === "create_resume_template_cmd")).toBe(false);
});

test("后台保存失败时不自己弹窗，工作区里可以重新保存", async () => {
  const user = userEvent.setup();
  let resolveAi: (value: unknown) => void = () => {};
  let createCalls = 0;
  const { calls } = mount((command) => {
    if (command === "get_ai_settings_cmd") return settings;
    if (command === "resume_overview_cmd") return emptyOverview;
    if (command === "ai_complete_cmd") return new Promise((resolve) => { resolveAi = resolve; });
    if (command === "create_resume_template_cmd") {
      createCalls += 1;
      if (createCalls === 1) throw { code: "STORE_ERROR", message: "写不进去" };
      return { template: { id: "t1", name: "n", fieldCount: 1, updatedAt: "" }, previousFieldCount: null, skippedSecretFields: 0 };
    }
    return null;
  });
  await upload(user);
  await user.click(await screen.findByRole("button", { name: "发送并解析" }));
  await user.click(await screen.findByRole("button", { name: "在后台继续" }));
  resolveAi('[{"group":"g","key":"k","value":"v"}]');
  const progress = await screen.findByRole("group", { name: "AI 解析进度" });
  await waitFor(() => expect(within(progress).getByRole("button", { name: "重新保存" })).toBeTruthy());
  expect(screen.queryByRole("dialog")).toBeNull();
  await user.click(within(progress).getByRole("button", { name: "重新保存" }));
  await waitFor(() => expect(screen.getByText(/已存为模板/)).toBeTruthy());
  expect(calls.filter((c) => c.command === "ai_complete_cmd")).toHaveLength(1);
});

test("读取文件时可以取消，晚到的读取结果作废", async () => {
  const user = userEvent.setup();
  let finish: (text: string) => void = () => {};
  const invoke = (async (command: string) => {
    if (command === "get_ai_settings_cmd") return settings;
    if (command === "resume_overview_cmd") return emptyOverview;
    return null;
  }) as Invoke;
  render(
    <InvokeProvider invoke={invoke}>
      <ResumeParse onCreated={() => {}} extract={() => new Promise((resolve) => { finish = resolve; })} />
    </InvokeProvider>,
  );
  await upload(user);
  const reading = await screen.findByRole("dialog", { name: "正在读取简历" });
  await user.click(within(reading).getByRole("button", { name: "取消" }));
  finish("张三");
  await flush();
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("扫描件 OCR 时显示页码进度，点取消会中止读取信号并不弹报错", async () => {
  const user = userEvent.setup();
  let capturedSignal: AbortSignal | undefined;
  let emitProgress: ((p: { phase: "reading" | "ocr"; page?: number; totalPages?: number; ocrPage?: number; ocrTotalPages?: number }) => void) | undefined;
  const invoke = (async (command: string) => {
    if (command === "get_ai_settings_cmd") return settings;
    if (command === "resume_overview_cmd") return emptyOverview;
    return null;
  }) as Invoke;
  render(
    <InvokeProvider invoke={invoke}>
      <ResumeParse
        onCreated={() => {}}
        extract={(_file, options) => {
          capturedSignal = options?.signal;
          emitProgress = options?.onProgress;
          return new Promise((_resolve, reject) => {
            options?.signal?.addEventListener("abort", () => reject(new Error("已取消读取。")));
          });
        }}
      />
    </InvokeProvider>,
  );
  await upload(user);
  const reading = await screen.findByRole("dialog", { name: "正在读取简历" });
  act(() => {
    emitProgress?.({ phase: "ocr", page: 2, totalPages: 3, ocrPage: 1, ocrTotalPages: 2 });
  });
  expect(within(reading).getByText("正在识别《张三简历.pdf》第 1 / 2 页的扫描文字，识别只在本机进行。")).toBeTruthy();
  expect(capturedSignal?.aborted).toBe(false);

  await user.click(within(reading).getByRole("button", { name: "取消" }));
  expect(capturedSignal?.aborted).toBe(true);
  await flush();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("status")).toBeNull();
});

test("点了取消后 AI 仍成功返回：不建模板，如实说明没有保存", async () => {
  const user = userEvent.setup();
  let resolveAi: (value: unknown) => void = () => {};
  const { calls, onCreated } = mount((command) => {
    if (command === "get_ai_settings_cmd") return settings;
    if (command === "resume_overview_cmd") return emptyOverview;
    if (command === "ai_complete_cmd") return new Promise((resolve) => { resolveAi = resolve; });
    // 取消命令没来得及让请求失败：回复照常到达。
    if (command === "cancel_analysis_cmd") return true;
    return null;
  });
  await upload(user);
  await user.click(await screen.findByRole("button", { name: "发送并解析" }));
  await user.click(await screen.findByRole("button", { name: "取消解析" }));
  resolveAi('[{"group":"基本信息","key":"姓名","value":"张三"}]');
  expect(await screen.findByText(/已取消，AI 返回的结果没有保存/)).toBeTruthy();
  expect(calls.some((c) => c.command === "create_resume_template_cmd")).toBe(false);
  expect(onCreated).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
});

// AI 返回一份超过模板上限的结果：基本信息很小，项目经历 30 条、每条约 300 个汉字（约 27 KB）。
const bigFields = [
  { group: "基本信息", key: "姓名", value: "张三" },
  { group: "基本信息", key: "手机号码", value: "13800000000" },
  ...Array.from({ length: 30 }, (_, i) => ({ group: "项目经历", key: `项目${i + 1}`, value: "负责数据清洗与报表".repeat(33) + "汇报" })),
  { group: "自我评价", key: "评价", value: "认真负责" },
];
const bigReply = JSON.stringify(bigFields);

type Groups = Array<{ name: string; fields: Array<{ key: string; value: string }> }>;

const resultGroups = (): Groups => {
  const map = new Map<string, Array<{ key: string; value: string }>>();
  for (const f of bigFields) map.set(f.group, [...(map.get(f.group) ?? []), { key: f.key, value: f.value }]);
  return [...map].map(([name, fields]) => ({ name, fields }));
};

const fmt = (n: number) => `${new Intl.NumberFormat("zh-CN").format(n)} 字节`;

// 后端的大小检查：按 UTF-8 字节和上限比，超了返回 TEMPLATE_TOO_LARGE。
function sizedBackend(extra: (command: string, args?: Record<string, unknown>) => unknown = () => null) {
  return (command: string, args?: Record<string, unknown>) => {
    if (command === "get_ai_settings_cmd") return settings;
    if (command === "resume_overview_cmd") return emptyOverview;
    if (command === "ai_complete_cmd") return bigReply;
    if (command === "create_resume_template_cmd") {
      const groups = args?.groups as Groups;
      const bytes = templateBytes(groups);
      if (bytes > MAX_TEMPLATE_BYTES) throw { code: "TEMPLATE_TOO_LARGE", message: `模板太大：${bytes} 字节，上限 ${MAX_TEMPLATE_BYTES} 字节（24 KB）。` };
      const fieldCount = groups.reduce((sum, g) => sum + g.fields.length, 0);
      return { template: { id: "t1", name: "张三简历（AI 解析）", fieldCount, updatedAt: "" }, previousFieldCount: null, skippedSecretFields: 0 };
    }
    return extra(command, args);
  };
}

const reachTrim = async (user: ReturnType<typeof userEvent.setup>) => {
  await upload(user);
  await user.click(await screen.findByRole("button", { name: "发送并解析" }));
  return screen.findByRole("dialog", { name: "解析结果超过模板大小上限" });
};

test("解析结果超过上限：按字节说清大小，删掉一组后保存成功，不再调用 AI", async () => {
  const user = userEvent.setup();
  const { calls, onCreated } = mount(sizedBackend());
  const dialog = await reachTrim(user);
  const total = templateBytes(resultGroups());
  expect(total).toBeGreaterThan(MAX_TEMPLATE_BYTES);
  // 字符串长度远小于字节数：拿 length 比会以为没超。
  expect(JSON.stringify(resultGroups()).length).toBeLessThan(MAX_TEMPLATE_BYTES);
  expect(within(dialog).getByText(new RegExp(`AI 解析出 33 个字段，共 ${fmt(total)}`))).toBeTruthy();
  expect(within(dialog).getByText(/超过模板上限 24,576 字节（24 KB）/)).toBeTruthy();
  expect(within(dialog).getByText(new RegExp(`还要减少 ${fmt(total - MAX_TEMPLATE_BYTES)}`))).toBeTruthy();
  // 同一份数据再存一次不会成，不给「重新保存」。
  expect(within(dialog).queryByRole("button", { name: "重新保存" })).toBeNull();
  const save = within(dialog).getByRole("button", { name: "保存为模板" });
  expect(save).toHaveProperty("disabled", true);

  await user.click(within(dialog).getByRole("checkbox", { name: "项目经历" }));
  expect(within(dialog).getByText(/保留 3 个字段，.*可以保存/)).toBeTruthy();
  await user.click(save);
  await waitFor(() => expect(onCreated).toHaveBeenCalledWith("t1"));
  expect(screen.getByText("已存为模板「张三简历（AI 解析）」并设为当前，共 3 个字段。")).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
  const creates = calls.filter((c) => c.command === "create_resume_template_cmd");
  expect(creates).toHaveLength(2);
  expect(creates[0].args?.groups).toEqual(resultGroups());
  expect(creates[1].args?.groups).toEqual([
    { name: "基本信息", fields: [{ key: "姓名", value: "张三" }, { key: "手机号码", value: "13800000000" }] },
    { name: "自我评价", fields: [{ key: "评价", value: "认真负责" }] },
  ]);
  expect(calls.filter((c) => c.command === "ai_complete_cmd")).toHaveLength(1);
});

test("逐个字段删减和缩短内容；恢复原结果回到 AI 返回的样子", async () => {
  const user = userEvent.setup();
  const { calls } = mount(sizedBackend());
  const dialog = await reachTrim(user);
  const list = within(dialog).getByRole("list", { name: "解析出的分组" });
  const projects = within(list).getAllByRole("listitem").find((item) => item.textContent?.startsWith("项目经历"))!;
  await user.click(within(projects).getByRole("button", { name: "逐个字段" }));
  const save = () => within(dialog).getByRole("button", { name: "保存为模板" });
  const trimProjects = async () => {
    // 超出约 3.4 KB：去掉前 3 条还差一点，再把第 4 条缩短到几个字。
    for (let i = 1; i <= 3; i += 1) await user.click(within(projects).getByRole("checkbox", { name: `项目${i}` }));
    expect(save()).toHaveProperty("disabled", true);
    const fourth = within(projects).getByRole("textbox", { name: "项目经历 · 项目4" });
    await user.clear(fourth);
    await user.paste("做过报表");
    expect(save()).toHaveProperty("disabled", false);
  };
  await trimProjects();

  await user.click(within(dialog).getByRole("button", { name: "恢复原结果" }));
  expect(save()).toHaveProperty("disabled", true);
  expect((within(projects).getByRole("textbox", { name: "项目经历 · 项目4" }) as HTMLTextAreaElement).value).toBe(resultGroups()[1].fields[3].value);

  await trimProjects();
  await user.click(save());
  await waitFor(() => expect(screen.getByText(/已存为模板/)).toBeTruthy());
  const saved = calls.filter((c) => c.command === "create_resume_template_cmd")[1].args?.groups as Groups;
  const savedProjects = saved.find((g) => g.name === "项目经历")!;
  expect(savedProjects.fields.map((f) => f.key)).toEqual(Array.from({ length: 27 }, (_, i) => `项目${i + 4}`));
  expect(savedProjects.fields[0].value).toBe("做过报表");
  expect(templateBytes(saved)).toBeLessThanOrEqual(MAX_TEMPLATE_BYTES);
  expect(calls.filter((c) => c.command === "ai_complete_cmd")).toHaveLength(1);
  // 30 个长文本框、来回点十几下，jsdom 里单跑约 2 秒；和别的测试文件并发时留足余量。
}, 15_000);

test("像密码的字段不存，也不算进大小：删到存得下就能保存", async () => {
  const user = userEvent.setup();
  const backend = sizedBackend();
  const withSecret = JSON.stringify([...bigFields, { group: "账号", key: "邮箱密码", value: "x".repeat(3000) }]);
  const { calls } = mount((command, args) => (command === "ai_complete_cmd" ? withSecret : backend(command, args)));
  const dialog = await reachTrim(user);
  expect(within(dialog).getByText(new RegExp(`还要减少 ${fmt(templateBytes(resultGroups()) - MAX_TEMPLATE_BYTES)}。另有 1 个像密码或验证码的字段不会存，没算在内。`))).toBeTruthy();
  const list = within(dialog).getByRole("list", { name: "解析出的分组" });
  const projects = within(list).getAllByRole("listitem").find((item) => item.textContent?.startsWith("项目经历"))!;
  await user.click(within(projects).getByRole("button", { name: "逐个字段" }));
  // 不算密码那 3 KB 时，去掉 4 条项目就存得下；算上的话还差得远。
  for (let i = 1; i <= 4; i += 1) await user.click(within(projects).getByRole("checkbox", { name: `项目${i}` }));
  expect(within(dialog).getByText(/保留 29 个字段，.*可以保存。另有 1 个/)).toBeTruthy();
  await user.click(within(dialog).getByRole("button", { name: "保存为模板" }));
  await waitFor(() => expect(screen.getByText(/已存为模板/)).toBeTruthy());
  expect(calls.filter((c) => c.command === "ai_complete_cmd")).toHaveLength(1);
}, 15_000);

test("超限的结果可以导出成 Excel，导出的是 AI 返回的结果，不是删减后的草稿", async () => {
  const user = userEvent.setup();
  const save = vi.fn(async (suggested: string) => `/tmp/${suggested}`);
  const { calls } = mount(sizedBackend(), false, { open: async () => null, save });
  const dialog = await reachTrim(user);
  // 先删一组：导出不受草稿影响。
  await user.click(within(dialog).getByRole("checkbox", { name: "自我评价" }));
  await user.click(within(dialog).getByRole("button", { name: "导出解析结果" }));
  expect(await within(dialog).findByText(/已导出。在 Excel 里改完后，可以在模板列表用「导入」读回/)).toBeTruthy();
  expect(save).toHaveBeenCalledWith("张三简历（AI 解析）.xlsx");
  const exported = calls.find((c) => c.command === "export_resume_groups_cmd")!;
  expect(exported.args).toEqual({ groups: resultGroups(), path: "/tmp/张三简历（AI 解析）.xlsx" });
  // 导出不建模板，弹窗和草稿都还在。
  expect(calls.filter((c) => c.command === "create_resume_template_cmd")).toHaveLength(1);
  expect(within(dialog).getByRole("checkbox", { name: "自我评价" })).toHaveProperty("checked", false);
});

test("导出时剔掉的密码类字段要说出来", async () => {
  const user = userEvent.setup();
  mount(sizedBackend((command) => (command === "export_resume_groups_cmd" ? 2 : null)), false, { open: async () => null, save: async (s) => `/tmp/${s}` });
  const dialog = await reachTrim(user);
  await user.click(within(dialog).getByRole("button", { name: "导出解析结果" }));
  expect(await within(dialog).findByText(/已导出，2 个像密码或验证码的字段没有导出。/)).toBeTruthy();
});

test("保存框还开着就放弃、又解析了一份：选好位置后不写旧结果，提示也不出现", async () => {
  const user = userEvent.setup();
  let finish: (path: string | null) => void = () => {};
  const save = vi.fn(() => new Promise<string | null>((resolve) => { finish = resolve; }));
  const { calls } = mount(sizedBackend(), false, { open: async () => null, save });
  const first = await reachTrim(user);
  await user.click(within(first).getByRole("button", { name: "导出解析结果" }));
  await user.click(within(first).getByRole("button", { name: "稍后处理" }));
  await user.click(within(screen.getByRole("group", { name: "AI 解析进度" })).getByRole("button", { name: "放弃这次结果" }));
  const second = await reachTrim(user);
  await act(async () => {
    finish("/tmp/张三简历（AI 解析）.xlsx");
    await flush();
  });
  expect(calls.some((c) => c.command === "export_resume_groups_cmd")).toBe(false);
  expect(within(second).queryByText(/已导出/)).toBeNull();
  // 旧的那次作废后，新结果照样能导出。
  await waitFor(() => expect(within(second).getByRole("button", { name: "导出解析结果" })).toHaveProperty("disabled", false));
});

test("文件已经在写时放弃、又解析了一份：写完的提示不出现在新结果里", async () => {
  const user = userEvent.setup();
  let written: (skipped: number) => void = () => {};
  const backend = sizedBackend((command) =>
    command === "export_resume_groups_cmd" ? new Promise<number>((resolve) => { written = resolve; }) : null);
  const { calls } = mount(backend, false, { open: async () => null, save: async (s) => `/tmp/${s}` });
  const first = await reachTrim(user);
  await user.click(within(first).getByRole("button", { name: "导出解析结果" }));
  await waitFor(() => expect(calls.some((c) => c.command === "export_resume_groups_cmd")).toBe(true));
  await user.click(within(first).getByRole("button", { name: "稍后处理" }));
  await user.click(within(screen.getByRole("group", { name: "AI 解析进度" })).getByRole("button", { name: "放弃这次结果" }));
  const second = await reachTrim(user);
  await act(async () => {
    written(0);
    await flush();
  });
  expect(within(second).queryByText(/已导出/)).toBeNull();
});

test("前端算着存得下、后端仍判超限：显示后端的数字，再删一些就能存", async () => {
  const user = userEvent.setup();
  // 模拟两边规则没对齐：后端比前端多算 600 字节。
  const backend = sizedBackend();
  const { calls } = mount((command, args) => {
    if (command === "create_resume_template_cmd") {
      const bytes = templateBytes(args?.groups as Groups) + 600;
      if (bytes > MAX_TEMPLATE_BYTES) throw { code: "TEMPLATE_TOO_LARGE", message: `模板太大：${bytes} 字节，上限 ${MAX_TEMPLATE_BYTES} 字节（24 KB）。请删掉一些内容或拆成几个模板。` };
    }
    return backend(command, args);
  });
  const dialog = await reachTrim(user);
  const list = within(dialog).getByRole("list", { name: "解析出的分组" });
  const projects = within(list).getAllByRole("listitem").find((item) => item.textContent?.startsWith("项目经历"))!;
  await user.click(within(projects).getByRole("button", { name: "逐个字段" }));
  for (let i = 1; i <= 4; i += 1) await user.click(within(projects).getByRole("checkbox", { name: `项目${i}` }));
  const save = () => within(dialog).getByRole("button", { name: "保存为模板" });
  const bytes = templateBytes(resultGroups().map((g) => (g.name === "项目经历" ? { ...g, fields: g.fields.slice(4) } : g)));
  expect(within(dialog).getByText(/可以保存/)).toBeTruthy();
  await user.click(save());
  expect(await within(dialog).findByText(new RegExp(`模板太大：${bytes + 600} 字节`))).toBeTruthy();
  expect(save()).toHaveProperty("disabled", true);
  // 再去掉一条，后端那边也降到上限内。
  await user.click(within(projects).getByRole("checkbox", { name: "项目5" }));
  expect(save()).toHaveProperty("disabled", false);
  await user.click(save());
  await waitFor(() => expect(screen.getByText(/已存为模板/)).toBeTruthy());
  expect(calls.filter((c) => c.command === "ai_complete_cmd")).toHaveLength(1);
}, 15_000);

test("导出时取消选择位置：什么都不写", async () => {
  const user = userEvent.setup();
  const { calls } = mount(sizedBackend(), false, { open: async () => null, save: async () => null });
  const dialog = await reachTrim(user);
  await user.click(within(dialog).getByRole("button", { name: "导出解析结果" }));
  await flush();
  expect(calls.some((c) => c.command === "export_resume_groups_cmd")).toBe(false);
  expect(within(dialog).getByRole("button", { name: "导出解析结果" })).toHaveProperty("disabled", false);
});

test("没有系统文件窗口时不显示导出", async () => {
  const user = userEvent.setup();
  mount(sizedBackend());
  const dialog = await reachTrim(user);
  expect(within(dialog).queryByRole("button", { name: "导出解析结果" })).toBeNull();
});

test("超限后稍后处理：工作区里能回到删减，也能放弃", async () => {
  const user = userEvent.setup();
  mount(sizedBackend());
  const dialog = await reachTrim(user);
  await user.click(within(dialog).getByRole("checkbox", { name: "项目经历" }));
  await user.click(within(dialog).getByRole("button", { name: "稍后处理" }));
  const progress = screen.getByRole("group", { name: "AI 解析进度" });
  expect(within(progress).getByText(/超过模板大小上限，还没存成模板/)).toBeTruthy();
  expect(within(progress).queryByRole("button", { name: "重新保存" })).toBeNull();
  await user.click(within(progress).getByRole("button", { name: "删减后保存" }));
  // 回来时删减还在。
  const reopened = screen.getByRole("dialog", { name: "解析结果超过模板大小上限" });
  expect(within(reopened).getByRole("checkbox", { name: "项目经历" })).toHaveProperty("checked", false);
  await user.click(within(reopened).getByRole("button", { name: "稍后处理" }));
  await user.click(within(screen.getByRole("group", { name: "AI 解析进度" })).getByRole("button", { name: "放弃这次结果" }));
  expect(screen.queryByRole("group", { name: "AI 解析进度" })).toBeNull();
});

test("删减后保存遇到存储出错：停在删减界面，草稿还在，可以再存", async () => {
  const user = userEvent.setup();
  let failNext = true;
  const backend = sizedBackend();
  const { calls } = mount((command, args) => {
    if (command === "create_resume_template_cmd" && templateBytes(args?.groups as Groups) <= MAX_TEMPLATE_BYTES && failNext) {
      failNext = false;
      throw { code: "STORE_ERROR", message: "写不进去" };
    }
    return backend(command, args);
  });
  const dialog = await reachTrim(user);
  await user.click(within(dialog).getByRole("checkbox", { name: "项目经历" }));
  await user.click(within(dialog).getByRole("button", { name: "保存为模板" }));
  expect((await within(dialog).findByRole("alert")).textContent).toBe("写不进去");
  expect(within(dialog).getByRole("checkbox", { name: "项目经历" })).toHaveProperty("checked", false);
  await user.click(within(dialog).getByRole("button", { name: "保存为模板" }));
  await waitFor(() => expect(screen.getByText(/已存为模板/)).toBeTruthy());
  expect(calls.filter((c) => c.command === "ai_complete_cmd")).toHaveLength(1);
});

test("校验没过（比如模板满了）和临时出错分开说", async () => {
  const user = userEvent.setup();
  mount((command) => {
    if (command === "get_ai_settings_cmd") return settings;
    if (command === "resume_overview_cmd") return emptyOverview;
    if (command === "ai_complete_cmd") return '[{"group":"g","key":"k","value":"v"}]';
    if (command === "create_resume_template_cmd") throw { code: "VALIDATION", message: "模板已经有 25 个，先删掉用不上的。" };
    return null;
  });
  await upload(user);
  await user.click(await screen.findByRole("button", { name: "发送并解析" }));
  const dialog = await screen.findByRole("dialog", { name: "解析结果未能保存" });
  expect(within(dialog).getByText(/处理好下面的问题后再保存/)).toBeTruthy();
  expect(within(dialog).getByRole("alert").textContent).toBe("模板已经有 25 个，先删掉用不上的。");
  expect(within(dialog).getByRole("button", { name: "重新保存" })).toBeTruthy();
});

test("读取简历期间 get_ai_settings_cmd 失败时立即中止后台提取并提示原始错误", async () => {
  const user = userEvent.setup();
  let extractSignal: AbortSignal | undefined;
  const invoke = (async (command: string) => {
    if (command === "get_ai_settings_cmd") throw { message: "读取 AI 设置失败" };
    if (command === "resume_overview_cmd") return emptyOverview;
    return null;
  }) as Invoke;
  render(
    <InvokeProvider invoke={invoke}>
      <ResumeParse
        onCreated={vi.fn()}
        extract={(_file, options) => {
          extractSignal = options?.signal;
          return new Promise<string>(() => {});
        }}
      />
    </InvokeProvider>,
  );

  await upload(user);
  expect(await screen.findByRole("status")).toHaveProperty("textContent", "读取 AI 设置失败");
  expect(extractSignal?.aborted).toBe(true);
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("PDF 部分扫描页 OCR 未能识别时，确认框里直接提示哪几页没能识别并仍可发送", async () => {
  const user = userEvent.setup();
  const invoke = (async (command: string) => {
    if (command === "get_ai_settings_cmd") return settings;
    if (command === "resume_overview_cmd") return emptyOverview;
    return null;
  }) as Invoke;
  render(
    <InvokeProvider invoke={invoke}>
      <ResumeParse
        onCreated={vi.fn()}
        extract={async () => ({ text: "张三\n资深前端工程师", ocrFailedPages: [2, 4] })}
      />
    </InvokeProvider>,
  );

  await upload(user);
  const dialog = await screen.findByRole("dialog", { name: "发送简历给 AI 解析？" });
  expect(within(dialog).getByText("第 2、4 页没能识别。")).toBeTruthy();
  expect(within(dialog).getByRole("button", { name: "发送并解析" })).toHaveProperty("disabled", false);
});

test("ResumeView 的 extract prop 接受返回 ExtractResult 并展示未识别页提示", async () => {
  const user = userEvent.setup();
  const invoke = (async (command: string) => {
    if (command === "get_ai_settings_cmd") return settings;
    if (command === "resume_overview_cmd") return emptyOverview;
    if (command === "list_resume_files_cmd") return [];
    return null;
  }) as Invoke;
  render(
    <InvokeProvider invoke={invoke}>
      <ResumeView
        pickers={null}
        extract={async () => ({ text: "李明\n前端工程师", ocrFailedPages: [3] })}
      />
    </InvokeProvider>,
  );

  await upload(user);
  const dialog = await screen.findByRole("dialog", { name: "发送简历给 AI 解析？" });
  expect(within(dialog).getByText("第 3 页没能识别。")).toBeTruthy();
});

// 构造一份超过分段阈值（约 4.6 万字）的长简历，稳定拆成 3 段：第 1 段（基本信息 + 教育）、第 2 段（工作经历）、第 3 段（论文发表）。
function makeLongResumeText(): string {
  const sec1 = [
    "马立人",
    "手机：13800000039  邮箱：ma.liren@example.com",
    "教育背景",
    `虚构理工大学 计算机科学 博士 2014.09-2019.06 ${"参与大规模图学习系统研发。".repeat(1200)}`,
  ].join("\n");
  const sec2 = [
    "工作经历",
    `青山虚构大学 副教授 2021.07-至今 ${"主持多项国家与省部级科研课题。".repeat(1100)}`,
  ].join("\n");
  const sec3 = [
    "论文发表",
    ...Array.from({ length: 120 }, (_, i) => `${i + 1}. Ma L.*, Author ${i + 1}. Research Paper ${i + 1} on Distributed Systems. Journal of Example Computing, 2025.`),
  ].join("\n");
  return `${sec1}\n${sec2}\n${sec3}`;
}

test("长简历超过分段阈值：确认框说明共发几次请求，确认后依次发送并合并去重", async () => {
  const user = userEvent.setup();
  const longText = makeLongResumeText();
  const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
  const onCreated = vi.fn();
  let aiIndex = 0;
  const replies = [
    JSON.stringify([
      { group: "基本信息", key: "姓名", value: "马立人" },
      { group: "基本信息", key: "手机", value: "13800000039" },
      { group: "教育背景", key: "教育1学校", value: "虚构理工大学" },
      { group: "工作经历", key: "工作1公司", value: "青山虚构大学" },
      { group: "工作经历", key: "工作1职位", value: "副教授" },
    ]),
    JSON.stringify([
      { group: "基本信息", key: "姓名", value: "马立人（页眉重复）" },
      { group: "基本信息", key: "邮箱", value: "ignored@example.com" },
      { group: "工作经历", key: "工作1公司", value: "青山虚构大学" },
      { group: "工作经历", key: "工作1职位", value: "副教授" },
      { group: "工作经历", key: "工作1工作内容", value: "主持科研课题" },
    ]),
    JSON.stringify([
      { group: "论文", key: "论文1标题", value: "Research Paper 1" },
      { group: "论文", key: "论文1发表年份", value: "2025" },
    ]),
  ];
  const invoke = (async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command === "get_ai_settings_cmd") return settings;
    if (command === "resume_overview_cmd") return emptyOverview;
    if (command === "ai_complete_cmd") return replies[aiIndex++];
    if (command === "create_resume_template_cmd") {
      const groups = args?.groups as Groups;
      const fieldCount = groups.reduce((sum, g) => sum + g.fields.length, 0);
      return { template: { id: "t-long", name: "张三简历（AI 解析）", fieldCount, updatedAt: "" }, previousFieldCount: null, skippedSecretFields: 0 };
    }
    return null;
  }) as Invoke;

  render(
    <InvokeProvider invoke={invoke}>
      <ResumeParse onCreated={onCreated} extract={async () => longText} />
    </InvokeProvider>,
  );

  await upload(user);
  const dialog = await screen.findByRole("dialog", { name: "发送简历给 AI 解析？" });
  const expectedSentChars = splitResumeText(longText).reduce((sum, chunk) => sum + chunk.charCount, 0);
  expect(within(dialog).getByText(new RegExp(`共 ${expectedSentChars} 字，将按经历分成 3 段，依次发送 3 次请求`))).toBeTruthy();
  expect(within(dialog).getByText("共 3 次")).toBeTruthy();
  expect(calls.some((c) => c.command === "ai_complete_cmd")).toBe(false);

  await user.click(within(dialog).getByRole("button", { name: "发送并解析" }));
  await waitFor(() => expect(onCreated).toHaveBeenCalledWith("t-long"));

  const aiCalls = calls.filter((c) => c.command === "ai_complete_cmd");
  expect(aiCalls).toHaveLength(3);
  for (const call of aiCalls) {
    expect(call.args).toMatchObject({
      providerId: "p1",
      apiUrl: "https://api.deepseek.com/v1/chat/completions",
      model: "deepseek-chat",
    });
    expect([...String(call.args?.user ?? "")].length).toBeLessThanOrEqual(60_000);
  }
  const saved = calls.find((c) => c.command === "create_resume_template_cmd")!.args?.groups as Groups;
  // 基本信息只取第一段，第二段的重复页眉信息不并入。
  const basic = saved.find((g) => g.name === "基本信息")!;
  expect(basic.fields).toEqual([
    { key: "姓名", value: "马立人" },
    { key: "手机", value: "13800000039" },
  ]);
  // 跨段重复的工作经历去重为 1 条并保留后段补全的工作内容。
  const work = saved.find((g) => g.name === "工作经历")!;
  expect(work.fields.filter((f) => f.value === "青山虚构大学")).toHaveLength(1);
  expect(work.fields.some((f) => f.value === "主持科研课题")).toBe(true);
});

test("长简历单段失败：保留已成功分段，不自动重发，用户可只重试失败的那一段", async () => {
  const user = userEvent.setup();
  const longText = makeLongResumeText();
  const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
  const onCreated = vi.fn();
  let callNo = 0;
  const invoke = (async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command === "get_ai_settings_cmd") return settings;
    if (command === "resume_overview_cmd") return emptyOverview;
    if (command === "ai_complete_cmd") {
      callNo += 1;
      if (callNo === 1) return JSON.stringify([{ group: "基本信息", key: "姓名", value: "马立人" }]);
      if (callNo === 2) throw { code: "AI_TIMEOUT", message: "请求超时，没有收到完整回复。" };
      if (callNo === 3) return JSON.stringify([{ group: "论文", key: "论文1标题", value: "论文A" }]);
      // 第 4 次调用必须是用户手动点重试第 2 段
      return JSON.stringify([{ group: "工作经历", key: "工作1公司", value: "青山虚构大学" }]);
    }
    if (command === "create_resume_template_cmd") {
      const groups = args?.groups as Groups;
      const fieldCount = groups.reduce((sum, g) => sum + g.fields.length, 0);
      return { template: { id: "t-retry", name: "张三简历（AI 解析）", fieldCount, updatedAt: "" }, previousFieldCount: null, skippedSecretFields: 0 };
    }
    return null;
  }) as Invoke;

  render(
    <InvokeProvider invoke={invoke}>
      <ResumeParse onCreated={onCreated} extract={async () => longText} />
    </InvokeProvider>,
  );

  await upload(user);
  await user.click(await screen.findByRole("button", { name: "发送并解析" }));

  const failDialog = await screen.findByRole("dialog", { name: "部分分段未能解析" });
  expect(within(failDialog).getByText("《张三简历.pdf》共 3 段，已完成 2 段。没成功的段可以单独重试。")).toBeTruthy();
  expect(within(failDialog).getByRole("alert").textContent).toBe("请求超时，没有收到完整回复。");
  // 不自动重发：首轮正好 3 次请求。
  expect(calls.filter((c) => c.command === "ai_complete_cmd")).toHaveLength(3);
  expect(calls.some((c) => c.command === "create_resume_template_cmd")).toBe(false);

  // 只重试第 2 段：只多发 1 次请求，完成后自动合并 3 段保存。
  await user.click(within(failDialog).getByRole("button", { name: "重试第 2 段" }));
  await waitFor(() => expect(onCreated).toHaveBeenCalledWith("t-retry"));
  expect(calls.filter((c) => c.command === "ai_complete_cmd")).toHaveLength(4);
  const saved = calls.find((c) => c.command === "create_resume_template_cmd")!.args?.groups as Groups;
  expect(saved.map((g) => g.name)).toEqual(["基本信息", "工作经历", "论文"]);
});

test("长简历单段失败后也可选择仅保存已完成部分，或在取消单段重试时保留已成功的分段", async () => {
  const user = userEvent.setup();
  const longText = makeLongResumeText();
  const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
  const onCreated = vi.fn();
  let callNo = 0;
  let rejectRetry: (reason?: unknown) => void = () => {};
  const invoke = (async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command === "get_ai_settings_cmd") return settings;
    if (command === "resume_overview_cmd") return emptyOverview;
    if (command === "ai_complete_cmd") {
      callNo += 1;
      if (callNo === 1) return JSON.stringify([{ group: "基本信息", key: "姓名", value: "马立人" }]);
      if (callNo === 2) throw { code: "AI_HTTP_502", message: "api.deepseek.com 返回 HTTP 502，服务商那边出错了。" };
      // 重试第 2 段时挂起，等待取消
      return new Promise((_res, rej) => { rejectRetry = rej; });
    }
    if (command === "cancel_analysis_cmd") {
      rejectRetry({ code: "AI_CANCELLED", message: "已取消。取消不保证对方停止计算或停止计费。" });
      return true;
    }
    if (command === "create_resume_template_cmd") {
      const groups = args?.groups as Groups;
      const fieldCount = groups.reduce((sum, g) => sum + g.fields.length, 0);
      return { template: { id: "t-partial", name: "张三简历（AI 解析）", fieldCount, updatedAt: "" }, previousFieldCount: null, skippedSecretFields: 0 };
    }
    return null;
  }) as Invoke;

  render(
    <InvokeProvider invoke={invoke}>
      <ResumeParse onCreated={onCreated} extract={async () => longText} />
    </InvokeProvider>,
  );

  await upload(user);
  await user.click(await screen.findByRole("button", { name: "发送并解析" }));

  // 遇到 502 后停下，不发第 3 段：第 1 段已完成，第 2 段失败，第 3 段尚未发送。
  const failDialog = await screen.findByRole("dialog", { name: "部分分段未能解析" });
  expect(calls.filter((c) => c.command === "ai_complete_cmd")).toHaveLength(2);
  expect(within(failDialog).getByText("尚未发送")).toBeTruthy();
  expect(within(failDialog).getByRole("button", { name: "发送第 3 段" })).toBeTruthy();

  // 点重试第 2 段后再取消：回到分段状态对话框，第 1 段依然保留。
  await user.click(within(failDialog).getByRole("button", { name: "重试第 2 段" }));
  await user.click(await screen.findByRole("button", { name: "取消解析" }));
  const afterCancel = await screen.findByRole("dialog", { name: "部分分段未能解析" });
  expect(within(afterCancel).getByText(/已完成 1 段/)).toBeTruthy();

  // 选择仅保存已完成部分：只存第 1 段，不重调 AI。
  await user.click(within(afterCancel).getByRole("button", { name: "仅保存已完成部分" }));
  await waitFor(() => expect(onCreated).toHaveBeenCalledWith("t-partial"));
  expect(calls.filter((c) => c.command === "ai_complete_cmd")).toHaveLength(3);
  const saved = calls.find((c) => c.command === "create_resume_template_cmd")!.args?.groups as Groups;
  expect(saved).toEqual([{ name: "基本信息", fields: [{ key: "姓名", value: "马立人" }] }]);
});

test("长简历合并结果超过 24 KB 模板上限时，进入现有删减对话框删减后保存", async () => {
  const user = userEvent.setup();
  const longText = makeLongResumeText();
  const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
  const onCreated = vi.fn();
  let callNo = 0;
  const invoke = (async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command === "get_ai_settings_cmd") return settings;
    if (command === "resume_overview_cmd") return emptyOverview;
    if (command === "ai_complete_cmd") {
      callNo += 1;
      if (callNo === 1) return JSON.stringify([{ group: "基本信息", key: "姓名", value: "马立人" }]);
      if (callNo === 2) {
        return JSON.stringify(
          Array.from({ length: 20 }, (_, i) => ({ group: "科研经历", key: `科研${i + 1}内容`, value: "负责算法设计与实验验证".repeat(25) })),
        );
      }
      return JSON.stringify(
        Array.from({ length: 20 }, (_, i) => ({ group: "论文", key: `论文${i + 1}标题`, value: "基于深度表征学习的分布式系统建模方法研究".repeat(12) })),
      );
    }
    if (command === "create_resume_template_cmd") {
      const groups = args?.groups as Groups;
      const bytes = templateBytes(groups);
      if (bytes > MAX_TEMPLATE_BYTES) {
        throw { code: "TEMPLATE_TOO_LARGE", message: `模板太大：${bytes} 字节，上限 ${MAX_TEMPLATE_BYTES} 字节（24 KB）。` };
      }
      const fieldCount = groups.reduce((sum, g) => sum + g.fields.length, 0);
      return { template: { id: "t-trim", name: "张三简历（AI 解析）", fieldCount, updatedAt: "" }, previousFieldCount: null, skippedSecretFields: 0 };
    }
    return null;
  }) as Invoke;

  render(
    <InvokeProvider invoke={invoke}>
      <ResumeParse onCreated={onCreated} extract={async () => longText} />
    </InvokeProvider>,
  );

  await upload(user);
  await user.click(await screen.findByRole("button", { name: "发送并解析" }));

  const trimDialog = await screen.findByRole("dialog", { name: "解析结果超过模板大小上限" });
  expect(within(trimDialog).getByText(/还要减少/)).toBeTruthy();
  await user.click(within(trimDialog).getByRole("checkbox", { name: "论文" }));
  await user.click(within(trimDialog).getByRole("checkbox", { name: "科研经历" }));
  await user.click(within(trimDialog).getByRole("button", { name: "保存为模板" }));

  await waitFor(() => expect(onCreated).toHaveBeenCalledWith("t-trim"));
  expect(calls.filter((c) => c.command === "ai_complete_cmd")).toHaveLength(3);
  const creates = calls.filter((c) => c.command === "create_resume_template_cmd");
  expect(creates).toHaveLength(2);
});

test("长简历全部段失败：显示全部未成功说明，不提供仅保存已完成部分", async () => {
  const user = userEvent.setup();
  const longText = makeLongResumeText();
  const invoke = (async (command: string) => {
    if (command === "get_ai_settings_cmd") return settings;
    if (command === "resume_overview_cmd") return emptyOverview;
    if (command === "ai_complete_cmd") throw { code: "AI_HTTP_429", message: "请求太频繁，请稍后再试。" };
    return null;
  }) as Invoke;

  render(
    <InvokeProvider invoke={invoke}>
      <ResumeParse onCreated={vi.fn()} extract={async () => longText} />
    </InvokeProvider>,
  );

  await upload(user);
  await user.click(await screen.findByRole("button", { name: "发送并解析" }));

  const failDialog = await screen.findByRole("dialog", { name: "分段解析未能完成" });
  expect(within(failDialog).getByText("《张三简历.pdf》共 3 段，都没有解析成功，可以逐段重试。")).toBeTruthy();
  expect(within(failDialog).queryByRole("button", { name: "仅保存已完成部分" })).toBeNull();
});

test("分段途中同一服务商改了地址：停下不发，弹「发往的地址变了」确认后再发剩余段，保留已完成段", async () => {
  const user = userEvent.setup();
  const longText = makeLongResumeText();
  const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
  const onCreated = vi.fn();
  let currentSettings: AiSettingsView = settings;
  let aiIndex = 0;

  const invoke = (async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command === "get_ai_settings_cmd") return currentSettings;
    if (command === "resume_overview_cmd") return emptyOverview;
    if (command === "ai_complete_cmd") {
      aiIndex += 1;
      if (aiIndex === 1) {
        // 第 1 段完成时，用户修改了同一服务商 p1 的接口地址和模型
        currentSettings = {
          providers: [{ id: "p1", name: "DeepSeek", apiUrl: "https://proxy.example.com/v1/chat/completions", model: "deepseek-v3", host: "proxy.example.com", keyConfigured: true }],
          activeProviderId: "p1",
          strongProviderId: null,
          credentialError: null,
        };
        return JSON.stringify([{ group: "基本信息", key: "姓名", value: "马立人" }]);
      }
      if (aiIndex === 2) return JSON.stringify([{ group: "工作经历", key: "工作1公司", value: "青山虚构大学" }]);
      return JSON.stringify([{ group: "论文", key: "论文1标题", value: "论文A" }]);
    }
    if (command === "create_resume_template_cmd") {
      const groups = args?.groups as Groups;
      const fieldCount = groups.reduce((sum, g) => sum + g.fields.length, 0);
      return { template: { id: "t-url-changed", name: "张三简历（AI 解析）", fieldCount, updatedAt: "" }, previousFieldCount: null, skippedSecretFields: 0 };
    }
    return null;
  }) as Invoke;

  render(
    <InvokeProvider invoke={invoke}>
      <ResumeParse onCreated={onCreated} extract={async () => longText} />
    </InvokeProvider>,
  );

  await upload(user);
  await user.click(await screen.findByRole("button", { name: "发送并解析" }));

  // 第 2 段发送前发现地址变了：停下不发第 2 段，弹窗展示新主机、新地址与新模型
  const reconfirm = await screen.findByRole("dialog", { name: "发往的地址变了" });
  expect(calls.filter((c) => c.command === "ai_complete_cmd")).toHaveLength(1);
  expect(within(reconfirm).getByText("DeepSeek")).toBeTruthy();
  expect(within(reconfirm).getByText("proxy.example.com")).toBeTruthy();
  expect(within(reconfirm).getByText("https://proxy.example.com/v1/chat/completions")).toBeTruthy();
  expect(within(reconfirm).getByText("deepseek-v3")).toBeTruthy();
  expect(within(reconfirm).getByText("共 2 次")).toBeTruthy();
  expect(within(reconfirm).getByText(/已完成 1 \/ 3 段，已保留/)).toBeTruthy();

  await user.click(within(reconfirm).getByRole("button", { name: "确认并继续发送" }));
  await waitFor(() => expect(onCreated).toHaveBeenCalledWith("t-url-changed"));
  expect(calls.filter((c) => c.command === "ai_complete_cmd")).toHaveLength(3);
  const saved = calls.find((c) => c.command === "create_resume_template_cmd")!.args?.groups as Groups;
  expect(saved.map((g) => g.name)).toEqual(["基本信息", "工作经历", "论文"]);
});

test("第 2 段遇 401 后切换为别的服务商，重试时重新确认并用新服务商发完未完成的段", async () => {
  const user = userEvent.setup();
  const longText = makeLongResumeText();
  const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
  const onCreated = vi.fn();
  const switchedSettings: AiSettingsView = {
    providers: [
      ...settings.providers,
      { id: "p2", name: "OpenCode", apiUrl: "https://opencode.ai/v1/chat/completions", model: "glm-5", host: "opencode.ai", keyConfigured: true },
    ],
    activeProviderId: "p2",
    strongProviderId: null,
    credentialError: null,
  };
  let currentSettings: AiSettingsView = settings;
  let aiIndex = 0;

  const invoke = (async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command === "get_ai_settings_cmd") return currentSettings;
    if (command === "resume_overview_cmd") return emptyOverview;
    if (command === "ai_complete_cmd") {
      aiIndex += 1;
      if (aiIndex === 1) return JSON.stringify([{ group: "基本信息", key: "姓名", value: "马立人" }]);
      if (aiIndex === 2) throw { code: "AI_HTTP_401", message: "API Key 无效或已过期。" };
      if (aiIndex === 3) return JSON.stringify([{ group: "工作经历", key: "工作1公司", value: "青山虚构大学" }]);
      return JSON.stringify([{ group: "论文", key: "论文1标题", value: "论文A" }]);
    }
    if (command === "create_resume_template_cmd") {
      const groups = args?.groups as Groups;
      const fieldCount = groups.reduce((sum, g) => sum + g.fields.length, 0);
      return { template: { id: "t-switched", name: "张三简历（AI 解析）", fieldCount, updatedAt: "" }, previousFieldCount: null, skippedSecretFields: 0 };
    }
    return null;
  }) as Invoke;

  render(
    <InvokeProvider invoke={invoke}>
      <ResumeParse onCreated={onCreated} extract={async () => longText} />
    </InvokeProvider>,
  );

  await upload(user);
  await user.click(await screen.findByRole("button", { name: "发送并解析" }));

  // 第 2 段 401 停下，第 3 段未发送
  const failDialog = await screen.findByRole("dialog", { name: "部分分段未能解析" });
  expect(calls.filter((c) => c.command === "ai_complete_cmd")).toHaveLength(2);

  // 用户在设置里换成了 p2，再回来点重试第 2 段
  currentSettings = switchedSettings;
  await user.click(within(failDialog).getByRole("button", { name: "重试第 2 段" }));

  const reconfirm = await screen.findByRole("dialog", { name: "发往的地址变了" });
  expect(calls.filter((c) => c.command === "ai_complete_cmd")).toHaveLength(2);
  expect(within(reconfirm).getByText("OpenCode")).toBeTruthy();
  expect(within(reconfirm).getByText("opencode.ai")).toBeTruthy();
  expect(within(reconfirm).getByText("glm-5")).toBeTruthy();
  expect(within(reconfirm).getByText("共 1 次")).toBeTruthy();

  await user.click(within(reconfirm).getByRole("button", { name: "确认并继续发送" }));
  const afterRetry = await screen.findByRole("dialog", { name: "部分分段未能解析" });
  expect(calls.filter((c) => c.command === "ai_complete_cmd")).toHaveLength(3);

  // 第 2 段用新服务商重试完成后，再点发送第 3 段：沿用已确认的 p2 直接发送并保存。
  await user.click(within(afterRetry).getByRole("button", { name: "发送第 3 段" }));
  await waitFor(() => expect(onCreated).toHaveBeenCalledWith("t-switched"));

  const aiCalls = calls.filter((c) => c.command === "ai_complete_cmd");
  expect(aiCalls).toHaveLength(4);
  expect(aiCalls[0].args?.providerId).toBe("p1");
  expect(aiCalls[1].args?.providerId).toBe("p1");
  expect(aiCalls[2].args?.providerId).toBe("p2");
  expect(aiCalls[3].args?.providerId).toBe("p2");
  const saved = calls.find((c) => c.command === "create_resume_template_cmd")!.args?.groups as Groups;
  expect(saved.map((g) => g.name)).toEqual(["基本信息", "工作经历", "论文"]);
});

test("含 CRLF 经分段函数归一成单段时，发送的正文与确认框核对的单段文字一致", async () => {
  const user = userEvent.setup();
  // 25 行每行 799 字，含 24 个 \r\n：原文 20,023 字（超过 2 万字触发分段函数），归一换行后 19,999 字落成 1 段。
  const crlfText = Array.from({ length: 25 }, (_, i) => `项目${String(i + 1).padStart(2, "0")}：${"甲".repeat(794)}`).join("\r\n");
  const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
  const onCreated = vi.fn();
  const invoke = (async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command === "get_ai_settings_cmd") return settings;
    if (command === "resume_overview_cmd") return emptyOverview;
    if (command === "ai_complete_cmd") return JSON.stringify([{ group: "基本信息", key: "姓名", value: "张三" }]);
    if (command === "create_resume_template_cmd") {
      return { template: { id: "t-crlf", name: "张三简历（AI 解析）", fieldCount: 1, updatedAt: "" }, previousFieldCount: null, skippedSecretFields: 0 };
    }
    return null;
  }) as Invoke;

  render(
    <InvokeProvider invoke={invoke}>
      <ResumeParse onCreated={onCreated} extract={async () => crlfText} />
    </InvokeProvider>,
  );

  await upload(user);
  const dialog = await screen.findByRole("dialog", { name: "发送简历给 AI 解析？" });
  const normalizedText = crlfText.replace(/\r\n/g, "\n");
  expect(within(dialog).getByText(new RegExp(`（${[...normalizedText].length} 字）`))).toBeTruthy();

  await user.click(within(dialog).getByRole("button", { name: "发送并解析" }));
  await waitFor(() => expect(onCreated).toHaveBeenCalledWith("t-crlf"));
  const sentUser = String(calls.find((c) => c.command === "ai_complete_cmd")!.args?.user ?? "");
  expect(sentUser.includes("\r")).toBe(false);
  expect(sentUser.endsWith(normalizedText)).toBe(true);
});

test("首轮解析第 1 段完成后取消第 2 段：进分段状态弹窗保留已完成段，可仅保存已完成部分", async () => {
  const user = userEvent.setup();
  const longText = makeLongResumeText();
  const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
  const onCreated = vi.fn();
  let callNo = 0;
  let rejectSeg2: (reason?: unknown) => void = () => {};
  let seg2RequestId = "";

  const invoke = (async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command === "get_ai_settings_cmd") return settings;
    if (command === "resume_overview_cmd") return emptyOverview;
    if (command === "ai_complete_cmd") {
      callNo += 1;
      if (callNo === 1) return JSON.stringify([{ group: "基本信息", key: "姓名", value: "马立人" }]);
      seg2RequestId = String(args?.requestId ?? "");
      return new Promise((_res, rej) => { rejectSeg2 = rej; });
    }
    if (command === "cancel_analysis_cmd") {
      rejectSeg2({ code: "AI_CANCELLED", message: "已取消。" });
      return true;
    }
    if (command === "create_resume_template_cmd") {
      const groups = args?.groups as Groups;
      const fieldCount = groups.reduce((sum, g) => sum + g.fields.length, 0);
      return { template: { id: "t-cancel-save", name: "张三简历（AI 解析）", fieldCount, updatedAt: "" }, previousFieldCount: null, skippedSecretFields: 0 };
    }
    return null;
  }) as Invoke;

  render(
    <InvokeProvider invoke={invoke}>
      <ResumeParse onCreated={onCreated} extract={async () => longText} />
    </InvokeProvider>,
  );

  await upload(user);
  await user.click(await screen.findByRole("button", { name: "发送并解析" }));
  await waitFor(() => expect(seg2RequestId).not.toBe(""));

  await user.click(screen.getByRole("button", { name: "取消解析" }));

  // 取消发给的是当前正在跑的第 2 段的 requestId，而不是第 1 段的
  const cancelCall = calls.find((c) => c.command === "cancel_analysis_cmd")!;
  expect(cancelCall.args?.requestId).toBe(seg2RequestId);

  // 进入分段状态弹窗，第 1 段保留，可仅保存已完成部分
  const failDialog = await screen.findByRole("dialog", { name: "部分分段未能解析" });
  expect(within(failDialog).getByText("《张三简历.pdf》共 3 段，已完成 1 段。没成功的段可以单独重试。")).toBeTruthy();
  await user.click(within(failDialog).getByRole("button", { name: "仅保存已完成部分" }));
  await waitFor(() => expect(onCreated).toHaveBeenCalledWith("t-cancel-save"));
  const saved = calls.find((c) => c.command === "create_resume_template_cmd")!.args?.groups as Groups;
  expect(saved).toEqual([{ name: "基本信息", fields: [{ key: "姓名", value: "马立人" }] }]);
});

test("首轮解析第 1 段尚未完成时取消：直接回到空闲并提示未保存", async () => {
  const user = userEvent.setup();
  const longText = makeLongResumeText();
  let rejectSeg1: (reason?: unknown) => void = () => {};
  let seg1RequestId = "";

  const invoke = (async (command: string, args?: Record<string, unknown>) => {
    if (command === "get_ai_settings_cmd") return settings;
    if (command === "resume_overview_cmd") return emptyOverview;
    if (command === "ai_complete_cmd") {
      seg1RequestId = String(args?.requestId ?? "");
      return new Promise((_res, rej) => { rejectSeg1 = rej; });
    }
    if (command === "cancel_analysis_cmd") {
      rejectSeg1({ code: "AI_CANCELLED", message: "已取消。" });
      return true;
    }
    return null;
  }) as Invoke;

  render(
    <InvokeProvider invoke={invoke}>
      <ResumeParse onCreated={vi.fn()} extract={async () => longText} />
    </InvokeProvider>,
  );

  await upload(user);
  await user.click(await screen.findByRole("button", { name: "发送并解析" }));
  await waitFor(() => expect(seg1RequestId).not.toBe(""));

  await user.click(screen.getByRole("button", { name: "取消解析" }));
  expect(await screen.findByText(/已取消，AI 返回的结果没有保存/)).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("get_ai_settings_cmd 返回前连点两次「发送并解析」：每一段的 ai_complete_cmd 只调用一次", async () => {
  const user = userEvent.setup();
  const longText = makeLongResumeText();
  const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
  const onCreated = vi.fn();
  let settingsCalls = 0;
  const pendingSettings: Array<(value: AiSettingsView) => void> = [];
  let aiIndex = 0;
  const replies = [
    JSON.stringify([{ group: "基本信息", key: "姓名", value: "马立人" }]),
    JSON.stringify([{ group: "工作经历", key: "工作1公司", value: "青山虚构大学" }]),
    JSON.stringify([{ group: "论文", key: "论文1标题", value: "论文A" }]),
  ];

  const invoke = (async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command === "get_ai_settings_cmd") {
      settingsCalls += 1;
      // 第 1 次在 pick() 期间直接返回；第 2、3 次对应连点两次「发送并解析」，先挂起等两次点击都发出。
      if (settingsCalls === 2 || settingsCalls === 3) {
        return new Promise<AiSettingsView>((resolve) => {
          pendingSettings.push(resolve);
        });
      }
      return settings;
    }
    if (command === "resume_overview_cmd") return emptyOverview;
    if (command === "ai_complete_cmd") return replies[aiIndex++];
    if (command === "create_resume_template_cmd") {
      const groups = args?.groups as Groups;
      const fieldCount = groups.reduce((sum, g) => sum + g.fields.length, 0);
      return { template: { id: "t-double-click", name: "张三简历（AI 解析）", fieldCount, updatedAt: "" }, previousFieldCount: null, skippedSecretFields: 0 };
    }
    return null;
  }) as Invoke;

  render(
    <InvokeProvider invoke={invoke}>
      <ResumeParse onCreated={onCreated} extract={async () => longText} />
    </InvokeProvider>,
  );

  await upload(user);
  const sendButton = await screen.findByRole("button", { name: "发送并解析" });
  await user.click(sendButton);
  await user.click(sendButton);
  expect(pendingSettings).toHaveLength(2);

  // 两次 get_ai_settings_cmd 依次返回：旧的一次运行直接退出，只有新的一次运行发送 3 段。
  await act(async () => {
    pendingSettings[0](settings);
    pendingSettings[1](settings);
    await flush();
  });

  await waitFor(() => expect(onCreated).toHaveBeenCalledWith("t-double-click"));
  const aiCalls = calls.filter((c) => c.command === "ai_complete_cmd");
  expect(aiCalls).toHaveLength(3);
  const sentUsers = aiCalls.map((c) => String(c.args?.user ?? ""));
  expect(new Set(sentUsers).size).toBe(3);
});

test("第 1、3 段成功且第 2 段失败时仅保存已完成部分：按原始段号留空占位，第 3 段无锚点描述不并进第 1 段经历", async () => {
  const user = userEvent.setup();
  const longText = makeLongResumeText();
  const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
  const onCreated = vi.fn();
  let callNo = 0;

  const invoke = (async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command === "get_ai_settings_cmd") return settings;
    if (command === "resume_overview_cmd") return emptyOverview;
    if (command === "ai_complete_cmd") {
      callNo += 1;
      if (callNo === 1) {
        return JSON.stringify([
          { group: "基本信息", key: "姓名", value: "马立人" },
          { group: "工作经历", key: "工作1公司", value: "甲公司" },
          { group: "工作经历", key: "工作1工作内容", value: "第一段职责" },
        ]);
      }
      if (callNo === 2) throw { code: "AI_TIMEOUT", message: "请求超时，没有收到完整回复。" };
      return JSON.stringify([
        { group: "工作经历", key: "工作1工作内容", value: "第三段续接描述" },
      ]);
    }
    if (command === "create_resume_template_cmd") {
      const groups = args?.groups as Groups;
      const fieldCount = groups.reduce((sum, g) => sum + g.fields.length, 0);
      return { template: { id: "t-gap-slot", name: "张三简历（AI 解析）", fieldCount, updatedAt: "" }, previousFieldCount: null, skippedSecretFields: 0 };
    }
    return null;
  }) as Invoke;

  render(
    <InvokeProvider invoke={invoke}>
      <ResumeParse onCreated={onCreated} extract={async () => longText} />
    </InvokeProvider>,
  );

  await upload(user);
  await user.click(await screen.findByRole("button", { name: "发送并解析" }));

  const failDialog = await screen.findByRole("dialog", { name: "部分分段未能解析" });
  await user.click(within(failDialog).getByRole("button", { name: "仅保存已完成部分" }));
  await waitFor(() => expect(onCreated).toHaveBeenCalledWith("t-gap-slot"));

  const saved = calls.find((c) => c.command === "create_resume_template_cmd")!.args?.groups as Groups;
  const work = saved.find((g) => g.name === "工作经历")!;
  expect(work.fields.some((f) => f.value.includes("第一段职责") && f.value.includes("第三段续接描述"))).toBe(false);
  expect(work.fields.some((f) => f.value === "第一段职责")).toBe(true);
  expect(work.fields.some((f) => f.value === "第三段续接描述")).toBe(true);
});

test("多段简历含 CRLF 与续段补标题时，确认弹窗显示各段实际发送字数之和", async () => {
  const user = userEvent.setup();
  const crlfLongText = makeLongResumeText().replace(/\n/g, "\r\n");
  const expectedChunks = splitResumeText(crlfLongText);
  const expectedSentChars = expectedChunks.reduce((sum, chunk) => sum + chunk.charCount, 0);
  expect(expectedSentChars).not.toBe([...crlfLongText].length);

  const invoke = (async (command: string) => {
    if (command === "get_ai_settings_cmd") return settings;
    if (command === "resume_overview_cmd") return emptyOverview;
    return null;
  }) as Invoke;

  render(
    <InvokeProvider invoke={invoke}>
      <ResumeParse onCreated={vi.fn()} extract={async () => crlfLongText} />
    </InvokeProvider>,
  );

  await upload(user);
  const dialog = await screen.findByRole("dialog", { name: "发送简历给 AI 解析？" });
  expect(within(dialog).getByText(new RegExp(`共 ${expectedSentChars} 字，将按经历分成 ${expectedChunks.length} 段`))).toBeTruthy();
});

test("单段回复里所有字段值都为空时记为失败并允许单独重试", async () => {
  const user = userEvent.setup();
  const longText = makeLongResumeText();
  const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
  const onCreated = vi.fn();
  let callNo = 0;

  const invoke = (async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command === "get_ai_settings_cmd") return settings;
    if (command === "resume_overview_cmd") return emptyOverview;
    if (command === "ai_complete_cmd") {
      callNo += 1;
      if (callNo === 1) return JSON.stringify([{ group: "基本信息", key: "姓名", value: "马立人" }]);
      if (callNo === 2) return JSON.stringify([{ group: "基本信息", key: "姓名", value: "" }]);
      if (callNo === 3) return JSON.stringify([{ group: "论文", key: "论文1标题", value: "论文A" }]);
      return JSON.stringify([{ group: "工作经历", key: "工作1公司", value: "甲公司" }]);
    }
    if (command === "create_resume_template_cmd") {
      const groups = args?.groups as Groups;
      const fieldCount = groups.reduce((sum, g) => sum + g.fields.length, 0);
      return { template: { id: "t-empty-retry", name: "张三简历（AI 解析）", fieldCount, updatedAt: "" }, previousFieldCount: null, skippedSecretFields: 0 };
    }
    return null;
  }) as Invoke;

  render(
    <InvokeProvider invoke={invoke}>
      <ResumeParse onCreated={onCreated} extract={async () => longText} />
    </InvokeProvider>,
  );

  await upload(user);
  await user.click(await screen.findByRole("button", { name: "发送并解析" }));

  const failDialog = await screen.findByRole("dialog", { name: "部分分段未能解析" });
  expect(within(failDialog).getByText(/已完成 2 段/)).toBeTruthy();
  await user.click(within(failDialog).getByRole("button", { name: "重试第 2 段" }));
  await waitFor(() => expect(onCreated).toHaveBeenCalledWith("t-empty-retry"));
  expect(calls.filter((c) => c.command === "ai_complete_cmd")).toHaveLength(4);
});

test("读取设置等待期间点「不发送」，设置返回后一次也不调用 ai_complete_cmd", async () => {
  const user = userEvent.setup();
  const longText = makeLongResumeText();
  const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
  let settingsCalls = 0;
  let resolveRunSettings: (value: AiSettingsView) => void = () => {};

  const invoke = (async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command === "get_ai_settings_cmd") {
      settingsCalls += 1;
      if (settingsCalls === 1) return settings;
      return new Promise<AiSettingsView>((resolve) => {
        resolveRunSettings = resolve;
      });
    }
    if (command === "resume_overview_cmd") return emptyOverview;
    if (command === "ai_complete_cmd") return JSON.stringify([{ group: "基本信息", key: "姓名", value: "马立人" }]);
    return null;
  }) as Invoke;

  render(
    <InvokeProvider invoke={invoke}>
      <ResumeParse onCreated={vi.fn()} extract={async () => longText} />
    </InvokeProvider>,
  );

  await upload(user);
  const dialog = await screen.findByRole("dialog", { name: "发送简历给 AI 解析？" });
  await user.click(within(dialog).getByRole("button", { name: "发送并解析" }));
  await user.click(within(dialog).getByRole("button", { name: "不发送" }));

  await act(async () => {
    resolveRunSettings(settings);
    await flush();
  });

  expect(calls.filter((c) => c.command === "ai_complete_cmd")).toHaveLength(0);
});

test("重试某段读取设置等待期间点「仅保存已完成部分」，只保存一个模板且不再发请求", async () => {
  const user = userEvent.setup();
  const longText = makeLongResumeText();
  const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
  const onCreated = vi.fn();
  let holdNextSettings = false;
  let resolveRetrySettings: (value: AiSettingsView) => void = () => {};
  let aiCallNo = 0;

  const invoke = (async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command === "get_ai_settings_cmd") {
      if (holdNextSettings) {
        return new Promise<AiSettingsView>((resolve) => {
          resolveRetrySettings = resolve;
        });
      }
      return settings;
    }
    if (command === "resume_overview_cmd") return emptyOverview;
    if (command === "ai_complete_cmd") {
      aiCallNo += 1;
      if (aiCallNo === 1) return JSON.stringify([{ group: "基本信息", key: "姓名", value: "马立人" }]);
      if (aiCallNo === 2) throw { code: "AI_HTTP_502", message: "服务暂时不可用。" };
      return JSON.stringify([{ group: "工作经历", key: "工作1公司", value: "甲公司" }]);
    }
    if (command === "create_resume_template_cmd") {
      const groups = args?.groups as Groups;
      const fieldCount = groups.reduce((sum, g) => sum + g.fields.length, 0);
      return { template: { id: "t-save-once", name: "张三简历（AI 解析）", fieldCount, updatedAt: "" }, previousFieldCount: null, skippedSecretFields: 0 };
    }
    return null;
  }) as Invoke;

  render(
    <InvokeProvider invoke={invoke}>
      <ResumeParse onCreated={onCreated} extract={async () => longText} />
    </InvokeProvider>,
  );

  await upload(user);
  await user.click(await screen.findByRole("button", { name: "发送并解析" }));
  const failDialog = await screen.findByRole("dialog", { name: "部分分段未能解析" });
  expect(calls.filter((c) => c.command === "ai_complete_cmd")).toHaveLength(2);

  holdNextSettings = true;
  await user.click(within(failDialog).getByRole("button", { name: "重试第 2 段" }));
  await user.click(within(failDialog).getByRole("button", { name: "仅保存已完成部分" }));

  await act(async () => {
    resolveRetrySettings(settings);
    await flush();
  });

  await waitFor(() => expect(onCreated).toHaveBeenCalledWith("t-save-once"));
  expect(calls.filter((c) => c.command === "create_resume_template_cmd")).toHaveLength(1);
  expect(calls.filter((c) => c.command === "ai_complete_cmd")).toHaveLength(2);
});

test("改地址确认弹窗展示协议、主机、端口和路径，不显示凭据、查询参数和片段；地址不可解析时不显示这一行", async () => {
  const user = userEvent.setup();
  const longText = makeLongResumeText();
  let currentSettings: AiSettingsView = settings;
  let aiIndex = 0;

  const invoke = (async (command: string) => {
    if (command === "get_ai_settings_cmd") return currentSettings;
    if (command === "resume_overview_cmd") return emptyOverview;
    if (command === "ai_complete_cmd") {
      aiIndex += 1;
      if (aiIndex === 1) {
        currentSettings = {
          providers: [{
            id: "p1",
            name: "DeepSeek",
            apiUrl: "http://user:secret@api.deepseek.com:8443/v2/chat?token=abc#frag",
            model: "deepseek-chat",
            host: "api.deepseek.com",
            keyConfigured: true,
          }],
          activeProviderId: "p1",
          strongProviderId: null,
          credentialError: null,
        };
        return JSON.stringify([{ group: "基本信息", key: "姓名", value: "马立人" }]);
      }
      throw { code: "AI_TIMEOUT", message: "请求超时。" };
    }
    return null;
  }) as Invoke;

  render(
    <InvokeProvider invoke={invoke}>
      <ResumeParse onCreated={vi.fn()} extract={async () => longText} />
    </InvokeProvider>,
  );

  await upload(user);
  await user.click(await screen.findByRole("button", { name: "发送并解析" }));

  const reconfirm = await screen.findByRole("dialog", { name: "发往的地址变了" });
  expect(within(reconfirm).getByText("地址")).toBeTruthy();
  expect(within(reconfirm).getByText("http://api.deepseek.com:8443/v2/chat")).toBeTruthy();
  expect(reconfirm.textContent).not.toContain("secret");
  expect(reconfirm.textContent).not.toContain("token=abc");
  expect(reconfirm.textContent).not.toContain("#frag");

  // 改成不可解析的地址后暂不发送再点发送第 2 段：不展示「地址」行。
  await user.click(within(reconfirm).getByRole("button", { name: "暂不发送" }));
  const failDialog = await screen.findByRole("dialog", { name: "部分分段未能解析" });
  currentSettings = {
    providers: [{
      id: "p1",
      name: "DeepSeek",
      apiUrl: "not-a-valid-url",
      model: "deepseek-chat",
      host: "api.deepseek.com",
      keyConfigured: true,
    }],
    activeProviderId: "p1",
    strongProviderId: null,
    credentialError: null,
  };
  await user.click(within(failDialog).getByRole("button", { name: "发送第 2 段" }));
  const reconfirmInvalid = await screen.findByRole("dialog", { name: "发往的地址变了" });
  expect(within(reconfirmInvalid).queryByText("地址")).toBeNull();
});

function makeFourSegmentResumeText(): string {
  const sec4 = [
    "专利成果",
    `发明专利 分布式存储一致性算法优化方法 2024.05 ${"公开专利说明书与权利要求细节描述。".repeat(900)}`,
  ].join("\n");
  return `${makeLongResumeText()}\n${sec4}`;
}

test("第 1、2 段非致命失败后第 3 段发送前地址变了：确认后只发第 3 段及之后的段，第 1、2 段不重发", async () => {
  const user = userEvent.setup();
  const fourText = makeFourSegmentResumeText();
  const chunks = splitResumeText(fourText);
  expect(chunks).toHaveLength(4);
  const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
  let currentSettings: AiSettingsView = settings;
  let aiIndex = 0;

  const invoke = (async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command === "get_ai_settings_cmd") return currentSettings;
    if (command === "resume_overview_cmd") return emptyOverview;
    if (command === "ai_complete_cmd") {
      aiIndex += 1;
      if (aiIndex === 1) throw { code: "AI_TIMEOUT", message: "第 1 段超时。" };
      if (aiIndex === 2) {
        currentSettings = {
          providers: [{ id: "p1", name: "DeepSeek", apiUrl: "https://proxy.example.com/v1/chat/completions", model: "deepseek-v3", host: "proxy.example.com", keyConfigured: true }],
          activeProviderId: "p1",
          strongProviderId: null,
          credentialError: null,
        };
        throw { code: "AI_TIMEOUT", message: "第 2 段超时。" };
      }
      if (aiIndex === 3) return JSON.stringify([{ group: "论文", key: "论文1标题", value: "论文A" }]);
      return JSON.stringify([{ group: "专利", key: "专利1名称", value: "专利A" }]);
    }
    return null;
  }) as Invoke;

  render(
    <InvokeProvider invoke={invoke}>
      <ResumeParse onCreated={vi.fn()} extract={async () => fourText} />
    </InvokeProvider>,
  );

  await upload(user);
  await user.click(await screen.findByRole("button", { name: "发送并解析" }));

  const reconfirm = await screen.findByRole("dialog", { name: "发往的地址变了" });
  expect(calls.filter((c) => c.command === "ai_complete_cmd")).toHaveLength(2);
  expect(within(reconfirm).getByText("共 2 次")).toBeTruthy();

  await user.click(within(reconfirm).getByRole("button", { name: "确认并继续发送" }));
  const failDialog = await screen.findByRole("dialog", { name: "部分分段未能解析" });
  expect(within(failDialog).getByText(/已完成 2 段/)).toBeTruthy();
  expect(within(failDialog).getByRole("button", { name: "重试第 1 段" })).toBeTruthy();
  expect(within(failDialog).getByRole("button", { name: "重试第 2 段" })).toBeTruthy();

  const aiCalls = calls.filter((c) => c.command === "ai_complete_cmd");
  expect(aiCalls).toHaveLength(4);
  for (const call of aiCalls.slice(2)) {
    expect(call.args).toMatchObject({
      providerId: "p1",
      apiUrl: "https://proxy.example.com/v1/chat/completions",
      model: "deepseek-v3",
    });
  }
  expect(String(aiCalls[2].args?.user ?? "")).toContain(chunks[2].text);
  expect(String(aiCalls[3].args?.user ?? "")).toContain(chunks[3].text);
});

test("失败的第 2 段点重试时地址变了（第 4 段也处于失败状态）：确认后只发第 2 段，不发第 4 段", async () => {
  const user = userEvent.setup();
  const fourText = makeFourSegmentResumeText();
  const chunks = splitResumeText(fourText);
  expect(chunks).toHaveLength(4);
  const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
  let currentSettings: AiSettingsView = settings;
  let aiIndex = 0;

  const invoke = (async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command === "get_ai_settings_cmd") return currentSettings;
    if (command === "resume_overview_cmd") return emptyOverview;
    if (command === "ai_complete_cmd") {
      aiIndex += 1;
      if (aiIndex === 1) return JSON.stringify([{ group: "基本信息", key: "姓名", value: "马立人" }]);
      if (aiIndex === 2) throw { code: "AI_TIMEOUT", message: "第 2 段超时。" };
      if (aiIndex === 3) return JSON.stringify([{ group: "论文", key: "论文1标题", value: "论文A" }]);
      if (aiIndex === 4) throw { code: "AI_TIMEOUT", message: "第 4 段超时。" };
      return JSON.stringify([{ group: "工作经历", key: "工作1公司", value: "甲公司" }]);
    }
    return null;
  }) as Invoke;

  render(
    <InvokeProvider invoke={invoke}>
      <ResumeParse onCreated={vi.fn()} extract={async () => fourText} />
    </InvokeProvider>,
  );

  await upload(user);
  await user.click(await screen.findByRole("button", { name: "发送并解析" }));
  const failDialog = await screen.findByRole("dialog", { name: "部分分段未能解析" });
  expect(calls.filter((c) => c.command === "ai_complete_cmd")).toHaveLength(4);

  // 改地址后点「重试第 2 段」
  currentSettings = {
    providers: [{ id: "p1", name: "DeepSeek", apiUrl: "https://proxy.example.com/v1/chat/completions", model: "deepseek-v3", host: "proxy.example.com", keyConfigured: true }],
    activeProviderId: "p1",
    strongProviderId: null,
    credentialError: null,
  };
  await user.click(within(failDialog).getByRole("button", { name: "重试第 2 段" }));
  const reconfirm = await screen.findByRole("dialog", { name: "发往的地址变了" });
  expect(within(reconfirm).getByText("共 1 次")).toBeTruthy();

  await user.click(within(reconfirm).getByRole("button", { name: "确认并继续发送" }));
  const afterRetry = await screen.findByRole("dialog", { name: "部分分段未能解析" });
  expect(within(afterRetry).getByText(/已完成 3 段/)).toBeTruthy();
  expect(within(afterRetry).getByRole("button", { name: "重试第 4 段" })).toBeTruthy();

  const aiCalls = calls.filter((c) => c.command === "ai_complete_cmd");
  expect(aiCalls).toHaveLength(5);
  expect(String(aiCalls[4].args?.user ?? "")).toContain(chunks[1].text);
});

test("点「确认并继续发送」后设置还没返回时点「暂不发送」，设置返回后不再调用 ai_complete_cmd", async () => {
  const user = userEvent.setup();
  const longText = makeLongResumeText();
  const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
  let currentSettings: AiSettingsView = settings;
  let holdNextSettings = false;
  let resolveReconfirmSettings: ((value: AiSettingsView) => void) | null = null;
  let aiIndex = 0;

  const invoke = (async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command === "get_ai_settings_cmd") {
      if (holdNextSettings) {
        return new Promise<AiSettingsView>((resolve) => {
          resolveReconfirmSettings = resolve;
        });
      }
      return currentSettings;
    }
    if (command === "resume_overview_cmd") return emptyOverview;
    if (command === "ai_complete_cmd") {
      aiIndex += 1;
      if (aiIndex === 1) {
        currentSettings = {
          providers: [{ id: "p1", name: "DeepSeek", apiUrl: "https://proxy.example.com/v1/chat/completions", model: "deepseek-v3", host: "proxy.example.com", keyConfigured: true }],
          activeProviderId: "p1",
          strongProviderId: null,
          credentialError: null,
        };
        return JSON.stringify([{ group: "基本信息", key: "姓名", value: "马立人" }]);
      }
      return JSON.stringify([{ group: "工作经历", key: "工作1公司", value: "甲公司" }]);
    }
    return null;
  }) as Invoke;

  render(
    <InvokeProvider invoke={invoke}>
      <ResumeParse onCreated={vi.fn()} extract={async () => longText} />
    </InvokeProvider>,
  );

  await upload(user);
  await user.click(await screen.findByRole("button", { name: "发送并解析" }));
  const reconfirm = await screen.findByRole("dialog", { name: "发往的地址变了" });
  expect(calls.filter((c) => c.command === "ai_complete_cmd")).toHaveLength(1);

  holdNextSettings = true;
  await user.click(within(reconfirm).getByRole("button", { name: "确认并继续发送" }));
  await waitFor(() => expect(resolveReconfirmSettings).not.toBeNull());
  await user.click(within(reconfirm).getByRole("button", { name: "暂不发送" }));

  const backDialog = await screen.findByRole("dialog", { name: "部分分段未能解析" });
  expect(within(backDialog).getByText(/已完成 1 段/)).toBeTruthy();

  await act(async () => {
    resolveReconfirmSettings!(currentSettings);
    await flush();
  });

  expect(calls.filter((c) => c.command === "ai_complete_cmd")).toHaveLength(1);
});

test("AI_PROVIDER_CHANGED 重读设置期间用户点「取消解析」：按取消处理，不弹改地址确认框", async () => {
  const user = userEvent.setup();
  const longText = makeLongResumeText();
  const switchedSettings: AiSettingsView = {
    providers: [{ id: "p1", name: "DeepSeek", apiUrl: "https://proxy.example.com/v1/chat/completions", model: "deepseek-v3", host: "proxy.example.com", keyConfigured: true }],
    activeProviderId: "p1",
    strongProviderId: null,
    credentialError: null,
  };
  let holdFreshSettings = false;
  let resolveFreshSettings: ((value: AiSettingsView) => void) | null = null;
  let aiIndex = 0;

  const invoke = (async (command: string) => {
    if (command === "get_ai_settings_cmd") {
      if (holdFreshSettings) {
        return new Promise<AiSettingsView>((resolve) => {
          resolveFreshSettings = resolve;
        });
      }
      return settings;
    }
    if (command === "resume_overview_cmd") return emptyOverview;
    if (command === "ai_complete_cmd") {
      aiIndex += 1;
      if (aiIndex === 1) return JSON.stringify([{ group: "基本信息", key: "姓名", value: "马立人" }]);
      holdFreshSettings = true;
      throw { code: "AI_PROVIDER_CHANGED", message: "服务商配置已变更。" };
    }
    return null;
  }) as Invoke;

  render(
    <InvokeProvider invoke={invoke}>
      <ResumeParse onCreated={vi.fn()} extract={async () => longText} />
    </InvokeProvider>,
  );

  await upload(user);
  await user.click(await screen.findByRole("button", { name: "发送并解析" }));

  await waitFor(() => expect(resolveFreshSettings).not.toBeNull());
  const sendingDialog = screen.getByRole("dialog", { name: "AI 正在解析" });
  await user.click(within(sendingDialog).getByRole("button", { name: "取消解析" }));

  await act(async () => {
    resolveFreshSettings!(switchedSettings);
    await flush();
  });

  const failDialog = await screen.findByRole("dialog", { name: "部分分段未能解析" });
  expect(screen.queryByRole("dialog", { name: "发往的地址变了" })).toBeNull();
  expect(within(failDialog).getByText(/已完成 1 段/)).toBeTruthy();
  expect(within(failDialog).getByText(/已取消。取消不保证对方停止计算或停止计费/)).toBeTruthy();
});

test("全部段失败后重试第 2 段遇改地址、确认后又取消：仍回到分段弹窗并保留其他段失败状态", async () => {
  const user = userEvent.setup();
  const longText = makeLongResumeText();
  let currentSettings: AiSettingsView = settings;
  let aiIndex = 0;
  let rejectRetrySeg2: ((reason?: unknown) => void) | null = null;

  const invoke = (async (command: string) => {
    if (command === "get_ai_settings_cmd") return currentSettings;
    if (command === "resume_overview_cmd") return emptyOverview;
    if (command === "ai_complete_cmd") {
      aiIndex += 1;
      if (aiIndex === 1) throw { code: "AI_TIMEOUT", message: "第 1 段超时。" };
      if (aiIndex === 2) throw { code: "AI_TIMEOUT", message: "第 2 段超时。" };
      if (aiIndex === 3) throw { code: "AI_TIMEOUT", message: "第 3 段超时。" };
      return new Promise<string>((_resolve, reject) => {
        rejectRetrySeg2 = reject;
      });
    }
    if (command === "cancel_analysis_cmd") {
      rejectRetrySeg2?.({ code: "AI_CANCELLED", message: "已取消。" });
      return null;
    }
    return null;
  }) as Invoke;

  render(
    <InvokeProvider invoke={invoke}>
      <ResumeParse onCreated={vi.fn()} extract={async () => longText} />
    </InvokeProvider>,
  );

  await upload(user);
  await user.click(await screen.findByRole("button", { name: "发送并解析" }));
  const allFailedDialog = await screen.findByRole("dialog", { name: "分段解析未能完成" });
  expect(within(allFailedDialog).getByText("第 1 段超时。")).toBeTruthy();
  expect(within(allFailedDialog).getByText("第 3 段超时。")).toBeTruthy();

  // 改地址后重试第 2 段
  currentSettings = {
    providers: [{ id: "p1", name: "DeepSeek", apiUrl: "https://proxy.example.com/v1/chat/completions", model: "deepseek-v3", host: "proxy.example.com", keyConfigured: true }],
    activeProviderId: "p1",
    strongProviderId: null,
    credentialError: null,
  };
  await user.click(within(allFailedDialog).getByRole("button", { name: "重试第 2 段" }));
  const reconfirm = await screen.findByRole("dialog", { name: "发往的地址变了" });
  expect(within(reconfirm).getByText("共 1 次")).toBeTruthy();

  await user.click(within(reconfirm).getByRole("button", { name: "确认并继续发送" }));
  const sendingDialog = await screen.findByRole("dialog", { name: "AI 正在解析" });
  await waitFor(() => expect(rejectRetrySeg2).not.toBeNull());
  await user.click(within(sendingDialog).getByRole("button", { name: "取消解析" }));

  const backDialog = await screen.findByRole("dialog", { name: "分段解析未能完成" });
  expect(within(backDialog).getByText("第 1 段超时。")).toBeTruthy();
  expect(within(backDialog).getByText("第 3 段超时。")).toBeTruthy();
  expect(within(backDialog).getByRole("button", { name: "重试第 1 段" })).toBeTruthy();
  expect(within(backDialog).getByRole("button", { name: "重试第 2 段" })).toBeTruthy();
  expect(within(backDialog).getByRole("button", { name: "重试第 3 段" })).toBeTruthy();
});

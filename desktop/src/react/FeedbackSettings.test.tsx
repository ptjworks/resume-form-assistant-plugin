import { expect, test, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Invoke } from "../api.ts";
import { FeedbackSettings } from "./FeedbackSettings.tsx";
import { ErrorBoundary } from "./ErrorBoundary.tsx";
import { reportFrontendError, installFrontendErrors } from "../feedback.ts";
// jsdom has no modal dialogs; the app opens the choice with showModal().
HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.open = true; };
const draft = { token: 'preview-token', payload: { app: 'resume-form-assistant-desktop', user_description: '已清洗的描述', anonymous_id: 'random-test-id' } };
// 默认开启、首次说明未收起。
function mockInvoke(consent = true, notice_seen = !consent) {
  let current = { consent, notice_seen };
  const fn = vi.fn(async (name: string, args?: Record<string, unknown>) => {
    if (name === 'feedback_status') return current;
    if (name === 'feedback_dismiss_notice') { current = { ...current, notice_seen: true }; return current; }
    if (name === 'feedback_consent') { current = { consent: args?.enabled === true, notice_seen: true }; return current; }
    if (name === 'feedback_preview') return draft;
    return { ok: true, id: 'received-123' };
  });
  return { fn, invoke: fn as Invoke };
}
test('toggling off saves opt-out and dismisses notice; manual sends only after complete preview and while opted out', async () => {
  const { invoke, fn } = mockInvoke(true, false); render(<FeedbackSettings invoke={invoke} />);
  await screen.findByRole('region', { name: '自动错误报告已开启' });
  const toggle = screen.getByRole('checkbox', { name: '桌面自动错误报告' }) as HTMLInputElement;
  expect(toggle.checked).toBe(true);
  fireEvent.click(toggle);
  await waitFor(() => expect(screen.queryByRole('region', { name: '自动错误报告已开启' })).toBeNull());
  expect(fn).toHaveBeenCalledWith('feedback_consent', { enabled: false });
  expect(toggle.checked).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: '反馈问题' }));
  expect((screen.getByRole('button', { name: '确认发送' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText(/问题描述/), { target: { value: '按钮无法使用' } });
  fireEvent.click(screen.getByRole('button', { name: '预览将发送的内容' }));
  await screen.findByText(/random-test-id/);
  expect(fn.mock.calls.some(([name]) => name === 'feedback_send')).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: '确认发送' }));
  await screen.findByText('发送成功，编号：received-123');
  expect(fn).toHaveBeenCalledWith('feedback_send', { token: 'preview-token' });
  expect((screen.getByRole('button', { name: '确认发送' }) as HTMLButtonElement).disabled).toBe(true);
});
test('editing invalidates preview and a stale async response cannot enable sending', async () => {
  let finish: (value: unknown) => void = () => {};
  const invoke = vi.fn((name: string) => name === 'feedback_status' ? Promise.resolve({ consent: false, notice_seen: true }) : new Promise(resolve => { finish = resolve; })) as Invoke;
  render(<FeedbackSettings invoke={invoke} />);
  fireEvent.click(screen.getByRole('button', { name: '反馈问题' }));
  fireEvent.click(screen.getByRole('button', { name: '预览将发送的内容' }));
  fireEvent.change(screen.getByLabelText(/问题描述/), { target: { value: '新描述' } });
  await act(async () => { finish(draft); });
  expect(screen.queryByText(/random-test-id/)).toBeNull();
  expect((screen.getByRole('button', { name: '确认发送' }) as HTMLButtonElement).disabled).toBe(true);
});
test('failed manual feedback is explicit and cannot resend without a new preview', async () => {
  const { invoke } = mockInvoke(false);
  const wrapped = vi.fn((name: string, args?: Record<string, unknown>) => name === 'feedback_send' ? Promise.resolve({ ok: false, reason: 'network' }) : invoke(name, args)) as Invoke;
  render(<FeedbackSettings invoke={wrapped} />);
  fireEvent.click(screen.getByRole('button', { name: '反馈问题' })); fireEvent.click(screen.getByRole('button', { name: '预览将发送的内容' }));
  await screen.findByText(/random-test-id/); fireEvent.click(screen.getByRole('button', { name: '确认发送' }));
  await screen.findByText(/发送失败，没有自动重试/);
  expect(vi.mocked(wrapped).mock.calls.filter(([name]) => name === 'feedback_send')).toHaveLength(1);
});
test('window hooks and React boundary report only safe app frames without exception text', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const invoke = vi.fn(async () => {}) as Invoke;
  const error = new TypeError('姓名 张三 API response resume');
  error.stack = 'TypeError: secret\n at fn (tauri://localhost/assets/index-abc.js:12:3)\n at https://private.test/a:1:2';
  reportFrontendError(error, invoke);
  expect(invoke).toHaveBeenCalledWith('report_frontend_error', { error: { name: 'TypeError', stack: 'tauri://localhost/assets/index-abc.js:12:3' } });
  const target = new EventTarget() as Window; const cleanup = installFrontendErrors(invoke, target);
  target.dispatchEvent(new ErrorEvent('error', { error })); cleanup();
  const count = vi.mocked(invoke).mock.calls.length;
  reportFrontendError(new Error('opaque failure'), invoke);
  expect(vi.mocked(invoke).mock.calls.length).toBe(count); target.dispatchEvent(new ErrorEvent('error', { error }));
  expect(vi.mocked(invoke).mock.calls.length).toBe(count);
  function Crash(): never { throw error; }
  render(<ErrorBoundary invoke={invoke}><Crash /></ErrorBoundary>);
  await screen.findByRole('alert'); expect(screen.getByRole('button', { name: '重新显示' })).toBeTruthy();
  expect(JSON.stringify(vi.mocked(invoke).mock.calls)).not.toMatch(/张三|secret|private.test|API response/);
});

test('toggle save failure keeps the previous state and shows the error', async () => {
  const invoke = vi.fn((name: string) => name === 'feedback_status' ? Promise.resolve({ consent: true, notice_seen: true }) : Promise.reject(new Error('disk'))) as Invoke;
  render(<FeedbackSettings invoke={invoke} />);
  const toggle = screen.getByRole('checkbox', { name: '桌面自动错误报告' }) as HTMLInputElement;
  await waitFor(() => expect(toggle.checked).toBe(true));
  fireEvent.click(toggle);
  expect(await screen.findByText('设置未能保存，请重试。')).toBeTruthy();
  expect(toggle.checked).toBe(true);
});

test('a new installation starts enabled and shows the one-time notice in portal with settings entry and dismiss', async () => {
  const portal = document.createElement('div'); document.body.append(portal);
  const onOpenSettings = vi.fn();
  const { invoke, fn } = mockInvoke(true, false);
  const { unmount } = render(<FeedbackSettings invoke={invoke} consentContainer={portal} onOpenSettings={onOpenSettings} />);
  const notice = await within(portal).findByRole('region', { name: '自动错误报告已开启' });
  const text = notice.textContent || '';
  for (const disclosure of ['随机安装编号', '不含简历和个人资料', '90 天', 'GitHub', '安装编号不公开', '设置 → 隐私与关于']) expect(text).toContain(disclosure);
  expect(within(notice).getAllByRole('button').map(b => b.textContent)).toEqual(['前往设置', '知道了']);
  const toggle = screen.getByRole('checkbox', { name: '桌面自动错误报告' }) as HTMLInputElement;
  expect(toggle.checked).toBe(true);
  expect(fn.mock.calls.some(([name]) => name === 'feedback_consent')).toBe(false);
  fireEvent.click(within(notice).getByRole('button', { name: '前往设置' }));
  expect(onOpenSettings).toHaveBeenCalledTimes(1);
  fireEvent.click(within(notice).getByRole('button', { name: '知道了' }));
  await waitFor(() => expect(within(portal).queryByRole('region', { name: '自动错误报告已开启' })).toBeNull());
  expect(fn).toHaveBeenCalledWith('feedback_dismiss_notice');
  expect(toggle.checked).toBe(true);
  unmount(); portal.remove();
});

test('already-dismissed or opted-out states show no notice', async () => {
  for (const [consent, notice_seen] of [[true, true], [false, true]] as const) {
    const { invoke } = mockInvoke(consent, notice_seen); const { unmount } = render(<FeedbackSettings invoke={invoke} />);
    await waitFor(() => expect((screen.getByRole('checkbox') as HTMLInputElement).disabled).toBe(false));
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(consent);
    expect(screen.queryByRole('region', { name: '自动错误报告已开启' })).toBeNull();
    unmount();
  }
});

test('feedback opens in a dialog; the preview is read-only, cancel closes it and returns focus', async () => {
  const { invoke, fn } = mockInvoke(false); render(<FeedbackSettings invoke={invoke} />);
  const trigger = screen.getByRole('button', { name: '反馈问题' });
  trigger.focus(); fireEvent.click(trigger);
  const dialog = await screen.findByRole('dialog', { name: '反馈问题' });
  expect(document.activeElement).toBe(within(dialog).getByLabelText(/问题描述/));
  fireEvent.change(within(dialog).getByLabelText(/问题描述/), { target: { value: '按钮无法使用' } });
  fireEvent.click(within(dialog).getByRole('button', { name: '预览将发送的内容' }));
  const preview = await within(dialog).findByLabelText('将发送的内容（只读）');
  expect(preview.tagName).toBe('PRE');
  expect(within(dialog).queryByRole('textbox', { name: '将发送的内容（只读）' })).toBeNull();
  fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '反馈问题' })).toBeNull());
  expect(document.activeElement).toBe(trigger);
  expect(fn.mock.calls.some(([name]) => name === 'feedback_send')).toBe(false);
});

test('privacy card states the failed state truthfully', async () => {
  const invoke = vi.fn((name: string) => name === 'feedback_status' ? Promise.reject(new Error('io')) : Promise.resolve({})) as Invoke;
  render(<FeedbackSettings invoke={invoke} />);
  expect(await screen.findByText('无法读取反馈设置，请重新打开此页。')).toBeTruthy();
  expect((screen.getByRole('checkbox') as HTMLInputElement).disabled).toBe(true);
  expect(document.body.textContent).not.toMatch(/加密排队/);
});

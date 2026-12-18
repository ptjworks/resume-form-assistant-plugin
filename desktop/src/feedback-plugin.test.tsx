import { test, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { fireEvent, screen, waitFor, within } from '@testing-library/dom';

type Reply = Record<string, unknown>;
// Mounts the real plugin feedback-ui.js (Chrome and Edge load the same file) with the same
// mount points as sidepanel.html or popup.html, against a scripted service worker.
function setup(failure = '', pathname = '/sidepanel.html', initial: { consent?: boolean; noticeSeen?: boolean; panel?: boolean } = {}) {
  const manual = '<button id="fill-button">一键 AI 填写</button><div id="feedback-notice-root" hidden></div><details id="fill-diagnostics"></details><div id="feedback-manual-root"></div><div id="feedback-auto-root" data-variant="compact"></div>';
  document.body.innerHTML = pathname !== '/sidepanel.html' ? '<div id="feedback-auto-root"></div>'
    // The side panel as it ships (#261): the preview gets its own panel over the 填写 page.
    : initial.panel ? `<div id="fill-home">${manual}</div><section id="task-panel" hidden><h2 id="task-title" tabindex="-1">保存岗位到桌面端</h2></section><div id="feedback-preview-root"></div>` : manual;
  const calls: Record<string, unknown>[] = [];
  // 新安装默认开启，首次打开显示一次简短说明。
  let consent = initial.consent ?? true;
  let noticeSeen = initial.noticeSeen ?? false;
  let now = 100000;
  let previews = 0;
  let updated: (id: number, change: { status: string }) => void = () => {};
  let held: ((value: Reply) => void) | null = null;
  const state = { hold: false, sendReply: null as Reply | null };
  const timers: (() => void)[] = [];
  const openOptionsPage = vi.fn();
  class Clock extends Date { static override now() { return now; } }
  const api = {
    runtime: { openOptionsPage, sendMessage: vi.fn(async (message: Record<string, unknown>) => {
      calls.push(message);
      if (message.type === 'FEEDBACK_STATUS') return failure === 'settings' ? { ok: false } : { consent, noticeSeen: noticeSeen || !consent };
      if (message.type === 'FEEDBACK_NOTICE_SEEN') { noticeSeen = true; return { consent, noticeSeen: true }; }
      if (message.type === 'FEEDBACK_CONSENT') {
        if (failure === 'consent') return { ok: false, reason: 'unavailable' };
        consent = message.enabled === true; noticeSeen = true; return { consent, noticeSeen: true };
      }
      if (message.type === 'FEEDBACK_PREVIEW') { previews++; return { ok: true, token: `draft-${previews}`, payload: { user_description: message.description, diagnostics: message.diagnostics, anonymous_id: 'test-id' } }; }
      const reply = state.sendReply || (failure ? { ok: false, reason: failure } : { ok: true, id: 'receipt-123' });
      if (state.hold) return new Promise<Reply>(resolve => { held = resolve; });
      return reply;
    }) },
    // The page also returns the sidebar's human-readable text; only the v1 block (#215) is attached.
    tabs: { query: async () => [{ id: 1 }], sendMessage: async () => ({ diagnostics: '网页字段：1；成功填写：0；没填上：1', diagnosticsReport: '[错误]\nerror_category: no_fields_found' }), onActivated: { addListener: () => {} }, onUpdated: { addListener: (listener: typeof updated) => { updated = listener; } } },
    storage: { onChanged: { addListener: () => {} } }
  };
  const context = vm.createContext({ document, chrome: api, self: {}, location: { pathname }, Date: Clock, setTimeout: (callback: () => void) => { timers.push(callback); return 0; } });
  vm.runInContext(readFileSync('../extension/feedback-core.js', 'utf8'), context);
  vm.runInContext(readFileSync('../extension/feedback-ui.js', 'utf8'), context);
  return {
    calls, state, openOptionsPage,
    sends: () => calls.filter(c => c.type === 'FEEDBACK_SEND'),
    release: (value: Reply) => { held?.(value); held = null; },
    updated: (id: number) => updated(id, { status: 'loading' }),
    finishCooldown: () => { now += 60001; timers.forEach(callback => callback()); }
  };
}
const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;
const description = () => document.getElementById('feedback-description') as HTMLTextAreaElement;
const attach = () => document.getElementById('feedback-attach') as HTMLInputElement;
const form = () => document.getElementById('feedback-form') as HTMLFormElement;
const summary = () => document.getElementById('feedback-summary') as HTMLElement;
const preview = () => document.getElementById('feedback-preview') as HTMLPreElement;
const expand = () => document.getElementById('feedback-expand') as HTMLButtonElement;
async function previewDraft(text = '按钮没反应') {
  if (form().hidden) fireEvent.click(button('展开'));
  fireEvent.input(description(), { target: { value: text } });
  fireEvent.click(button('预览将发送的内容'));
  await waitFor(() => expect(button('确认发送').disabled).toBe(false));
}

// ---- the one-time notice and the automatic preference ----

const buttons = (root: HTMLElement) => within(root).queryAllByRole('button').map(b => b.textContent);
const NOTICE = '自动错误报告已开启';
const FULL_DISCLOSURES = ['随机生成的安装编号', '网站域名', '页面路径', '不包含你的简历', '90 天', '可能会公开在网申快填的 GitHub 项目里', '公开的内容会长期保留', '安装编号不会公开', '删除安装编号'];

test('side panel starts enabled by default, shows one-time brief notice after fill button, and links to status page', async () => {
  const { calls, openOptionsPage } = setup();
  const notice = await screen.findByRole('region', { name: NOTICE });
  const fill = button('一键 AI 填写');
  expect(fill.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const text = notice.textContent || '';
  for (const words of ['技术诊断', '出错网站域名', '随机安装编号', '不含简历和填写内容', '插件状态']) expect(text).toContain(words);
  expect(buttons(notice)).toEqual(['打开插件状态', '知道了']);
  expect(screen.getByText('插件错误报告：已开启')).toBeTruthy();
  expect(calls.some(c => c.type === 'FEEDBACK_CONSENT')).toBe(false);
  fireEvent.click(within(notice).getByRole('button', { name: '打开插件状态' }));
  expect(openOptionsPage).toHaveBeenCalledTimes(1);
  fireEvent.click(within(notice).getByRole('button', { name: '知道了' }));
  await waitFor(() => expect(screen.queryByRole('region', { name: NOTICE })).toBeNull());
  expect(calls.some(c => c.type === 'FEEDBACK_NOTICE_SEEN')).toBe(true);
  expect(calls.some(c => c.type === 'FEEDBACK_CONSENT')).toBe(false);
  expect(screen.getByText('插件错误报告：已开启')).toBeTruthy();
});

test('a dismissed notice or opted-out preference shows no notice in side panel, and manual feedback still works while off', async () => {
  setup('', '/sidepanel.html', { consent: true, noticeSeen: true });
  await screen.findByText('插件错误报告：已开启');
  expect(screen.queryByRole('region', { name: NOTICE })).toBeNull();

  const { calls, sends } = setup('', '/sidepanel.html', { consent: false, noticeSeen: true });
  await screen.findByText('插件错误报告：已关闭');
  expect(screen.queryByRole('region', { name: NOTICE })).toBeNull();
  expect(screen.queryByRole('checkbox', { name: /自动错误报告/ })).toBeNull();
  await previewDraft();
  fireEvent.click(button('确认发送'));
  await screen.findByText('发送成功，编号：receipt-123');
  expect(sends()).toEqual([{ type: 'FEEDBACK_SEND', token: 'draft-1' }]);
  expect(calls.some(c => c.type === 'FEEDBACK_CONSENT')).toBe(false);
});

test('a failed save on the status page puts the switch back', async () => {
  setup('consent', '/popup.html', { consent: true, noticeSeen: true });
  const toggle = await screen.findByRole('checkbox', { name: '开启插件自动错误报告' }) as HTMLInputElement;
  await waitFor(() => expect(toggle.checked).toBe(true));
  fireEvent.click(toggle);
  await screen.findByText('设置未保存，请重试。');
  expect(toggle.checked).toBe(true);
  expect(toggle.disabled).toBe(false);
});

test('on first open the status page starts enabled with the brief notice and folded full explanation', async () => {
  const { calls } = setup('', '/popup.html');
  const auto = screen.getByRole('region', { name: '插件自动错误报告' });
  const notice = await within(auto).findByRole('region', { name: NOTICE });
  expect(notice.textContent).toContain('不含简历和填写内容');
  expect(notice.textContent).toContain('取消勾选上方开关即可');
  await within(auto).findByText('已开启：插件出错、字段没填上或 AI 请求失败时，会自动发送脱敏诊断。');
  const toggle = within(auto).getByRole('checkbox', { name: '开启插件自动错误报告' }) as HTMLInputElement;
  expect(toggle.checked).toBe(true);
  expect(within(auto).queryByRole('region', { name: '完整说明' })).toBeNull();
  fireEvent.click(within(notice).getByRole('button', { name: '知道了' }));
  await waitFor(() => expect(within(auto).queryByRole('region', { name: NOTICE })).toBeNull());
  expect(calls.some(c => c.type === 'FEEDBACK_NOTICE_SEEN')).toBe(true);
  expect(toggle.checked).toBe(true);
  expect(buttons(auto)).toEqual(['查看完整说明']);
});

test('toggling off on the status page dismisses the notice and updates state', async () => {
  const { calls } = setup('', '/popup.html');
  const auto = screen.getByRole('region', { name: '插件自动错误报告' });
  await within(auto).findByRole('region', { name: NOTICE });
  const toggle = within(auto).getByRole('checkbox', { name: '开启插件自动错误报告' }) as HTMLInputElement;
  fireEvent.click(toggle);
  await within(auto).findByText('已关闭：不会自动发送任何报告。');
  expect(within(auto).queryByRole('region', { name: NOTICE })).toBeNull();
  expect(toggle.checked).toBe(false);
  expect(calls.filter(c => c.type === 'FEEDBACK_CONSENT')).toEqual([{ type: 'FEEDBACK_CONSENT', enabled: false }]);
});

test('查看完整说明 expands the full disclosure and 收起说明 folds it, with no second switch', async () => {
  const { calls } = setup('', '/popup.html', { consent: true, noticeSeen: true });
  const auto = screen.getByRole('region', { name: '插件自动错误报告' });
  const about = await within(auto).findByRole('button', { name: '查看完整说明' });
  expect(about.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(about);
  const details = within(auto).getByRole('region', { name: '完整说明' });
  expect(about.textContent).toBe('收起说明');
  expect(about.getAttribute('aria-expanded')).toBe('true');
  const text = details.textContent || '';
  for (const disclosure of FULL_DISCLOSURES) expect(text).toContain(disclosure);
  expect(text).toContain('如需开启或关闭，勾选或取消勾选上方「开启插件自动错误报告」即可。');
  expect(buttons(auto)).toEqual(['收起说明']);
  expect(screen.getAllByRole('button').map(b => b.textContent)).toEqual(['收起说明']);
  // Changing the switch while reading keeps the explanation open.
  const toggle = within(auto).getByRole('checkbox', { name: '开启插件自动错误报告' }) as HTMLInputElement;
  await waitFor(() => expect(toggle.checked).toBe(true));
  fireEvent.click(toggle);
  await within(auto).findByText('已关闭：不会自动发送任何报告。');
  expect(within(auto).getByRole('region', { name: '完整说明' })).toBeTruthy();
  fireEvent.click(about);
  expect(within(auto).queryByRole('region', { name: '完整说明' })).toBeNull();
  expect(about.textContent).toBe('查看完整说明');
  expect(calls.filter(c => c.type === 'FEEDBACK_CONSENT').map(c => c.enabled)).toEqual([false]);
});

test('the status page has the automatic switch only, with no manual feedback', async () => {
  const { calls } = setup('', '/popup.html', { consent: true, noticeSeen: true });
  const auto = screen.getByRole('region', { name: '插件自动错误报告' });
  expect(screen.queryByRole('region', { name: '反馈问题' })).toBeNull();
  expect(screen.queryByRole('region', { name: NOTICE })).toBeNull();
  for (const name of ['展开', '预览将发送的内容', '确认发送']) expect(screen.queryByRole('button', { name })).toBeNull();
  expect(auto.textContent).toContain('不影响侧栏里的「手动反馈问题」');
  const toggle = within(auto).getByRole('checkbox', { name: '开启插件自动错误报告' }) as HTMLInputElement;
  await waitFor(() => expect(toggle.checked).toBe(true));
  fireEvent.click(toggle);
  await within(auto).findByText('已关闭：不会自动发送任何报告。');
  fireEvent.click(toggle);
  await within(auto).findByText('已开启：插件出错、字段没填上或 AI 请求失败时，会自动发送脱敏诊断。');
  expect(toggle.checked).toBe(true);
  expect(calls.filter(c => c.type === 'FEEDBACK_CONSENT').map(c => c.enabled)).toEqual([false, true]);
  expect(calls.some(c => c.type === 'FEEDBACK_PREVIEW' || c.type === 'FEEDBACK_SEND')).toBe(false);
});

test('plugin exposes a retry when reading consent fails', async () => {
  const { calls } = setup('settings');
  fireEvent.click(await screen.findByRole('button', { name: '重新读取设置' }));
  await screen.findByText('无法读取反馈设置，请重新读取。');
  expect(calls.filter(c => c.type === 'FEEDBACK_STATUS')).toHaveLength(2);
});

// ---- manual feedback: folding, success and failure ----

test('manual feedback starts folded and folding keeps the draft and its preview', async () => {
  setup();
  expect(form().hidden).toBe(true);
  expect(expand().getAttribute('aria-expanded')).toBe('false');
  expect(summary().textContent).toBe('填写描述，预览确认后发送。');
  await previewDraft('第二步没填上');
  expect(preview().textContent).toContain('error_category: no_fields_found');
  expect(preview().textContent).not.toContain('网页字段');
  fireEvent.click(button('收起'));
  expect(form().hidden).toBe(true);
  expect(expand().getAttribute('aria-expanded')).toBe('false');
  expect(summary().textContent).toBe('请核对预览，确认后发送。');
  fireEvent.click(button('展开'));
  expect(description().value).toBe('第二步没填上');
  expect(preview().hidden).toBe(false);
  expect(button('确认发送').disabled).toBe(false);
});

test('folding during a send neither cancels it nor sends again; a failure keeps the draft for a new preview', async () => {
  const { state, sends, release, finishCooldown } = setup();
  await previewDraft('上传按钮无效');
  fireEvent.click(attach());
  fireEvent.click(button('预览将发送的内容'));
  await waitFor(() => expect(button('确认发送').disabled).toBe(false));
  state.hold = true;
  fireEvent.click(button('确认发送'));
  await waitFor(() => expect(sends()).toHaveLength(1));
  fireEvent.click(button('收起'));
  expect(summary().textContent).toBe('正在发送…');
  release({ ok: false, reason: 'network' });
  await waitFor(() => expect(summary().textContent).toMatch(/发送失败，没有自动重试，草稿已保留/));
  expect(form().hidden).toBe(true);
  expect(sends()).toHaveLength(1);
  fireEvent.click(button('展开'));
  expect(description().value).toBe('上传按钮无效');
  expect(attach().checked).toBe(false);
  expect(preview().hidden).toBe(true);
  expect(button('确认发送').disabled).toBe(true);
  state.hold = false;
  fireEvent.input(description(), { target: { value: '上传按钮无效，补充：点击无反应' } });
  fireEvent.click(button('预览将发送的内容'));
  await screen.findByText('未附上填写诊断。请核对预览，确认后发送。');
  expect(button('确认发送').disabled).toBe(true);
  finishCooldown();
  expect(button('确认发送').disabled).toBe(false);
  fireEvent.click(button('确认发送'));
  await screen.findByText('发送成功，编号：receipt-123');
  expect(sends().map(c => c.token)).toEqual(['draft-2', 'draft-3']);
});

test('a successful send clears the draft, folds to a receipt, and the next report needs a new preview', async () => {
  const { sends, finishCooldown } = setup();
  await previewDraft('日期控件填错');
  fireEvent.click(attach());
  fireEvent.click(button('预览将发送的内容'));
  await waitFor(() => expect(button('确认发送').disabled).toBe(false));
  fireEvent.click(button('确认发送'));
  await screen.findByText('发送成功，编号：receipt-123');
  expect(form().hidden).toBe(true);
  expect(summary().textContent).toBe('发送成功，编号：receipt-123');
  expect(description().value).toBe('');
  expect(attach().checked).toBe(true);
  expect(preview().hidden).toBe(true);
  expect(preview().textContent).toBe('');
  fireEvent.click(button('展开'));
  expect(summary().textContent).toBe('');
  expect(screen.queryByText('发送成功，编号：receipt-123')).toBeNull();
  expect(button('确认发送').disabled).toBe(true);
  fireEvent.submit(form());
  expect(sends()).toHaveLength(1);
  fireEvent.click(button('预览将发送的内容'));
  await screen.findByText('请核对预览，确认后发送。');
  expect(button('确认发送').disabled).toBe(true);
  finishCooldown();
  expect(button('确认发送').disabled).toBe(false);
});

test('plugin invalidates edited previews and explains worker restart without a forced cooldown', async () => {
  const { sends } = setup('preview');
  await previewDraft();
  fireEvent.input(description(), { target: { value: 'changed' } });
  expect(button('确认发送').disabled).toBe(true);
  fireEvent.click(button('预览将发送的内容')); await waitFor(() => expect(button('确认发送').disabled).toBe(false));
  fireEvent.click(button('确认发送')); await screen.findByText(/后台已重启，草稿已保留/);
  expect(description().value).toBe('changed');
  fireEvent.click(button('预览将发送的内容'));
  await waitFor(() => expect(button('确认发送').disabled).toBe(false));
  expect(sends()).toHaveLength(1);
});

test('only navigation of the attached tab invalidates a preview', async () => {
  const { updated } = setup();
  await previewDraft();
  updated(2); expect(button('确认发送').disabled).toBe(false);
  updated(1); expect(button('确认发送').disabled).toBe(true);
});

// ---- the side panel's preview panel (#261) ----

test('in the side panel the preview opens as its own panel, and 返回修改 keeps the draft but not the preview', async () => {
  const { sends } = setup('', '/sidepanel.html', { consent: false, noticeSeen: true, panel: true });
  const panel = document.getElementById('feedback-preview-panel') as HTMLElement;
  const home = document.getElementById('fill-home') as HTMLElement & { inert: boolean };
  expect(panel.hidden).toBe(true);
  await previewDraft('简历上传按钮没反应');
  expect(panel.hidden).toBe(false);
  expect(home.inert).toBe(true);
  expect(document.activeElement).toBe(document.getElementById('feedback-preview-title'));
  expect(within(panel).getByText('请核对预览，确认后发送。')).toBeTruthy();
  // The payload is shown in the panel, and the send button there submits the form.
  expect(within(panel).getByLabelText('将发送的内容').textContent).toContain('简历上传按钮没反应');
  fireEvent.click(within(panel).getAllByRole('button', { name: '返回修改' })[1]!);
  expect(panel.hidden).toBe(true);
  expect(home.inert).toBe(false);
  expect(document.activeElement).toBe(button('预览将发送的内容'));
  expect(description().value).toBe('简历上传按钮没反应');
  expect(screen.getByText('预览已关闭，草稿已保留。修改后请重新预览。')).toBeTruthy();
  expect(sends()).toHaveLength(0);
  await previewDraft('简历上传按钮没反应');
  fireEvent.click(button('确认发送'));
  await screen.findByText('发送成功，编号：receipt-123');
  expect(panel.hidden).toBe(true);
  expect(home.inert).toBe(false);
  expect(sends()).toEqual([{ type: 'FEEDBACK_SEND', token: 'draft-2' }]);
});

test('a side-panel preview that the page invalidates closes and says why', async () => {
  const { updated, sends } = setup('', '/sidepanel.html', { consent: false, noticeSeen: true, panel: true });
  const panel = document.getElementById('feedback-preview-panel') as HTMLElement;
  await previewDraft();
  updated(1);
  expect(panel.hidden).toBe(true);
  expect(screen.getByText('当前网页已变化，刚才的预览已失效。草稿已保留，请重新预览。')).toBeTruthy();
  expect(description().value).toBe('按钮没反应');
  expect(sends()).toHaveLength(0);
});

test('a side-panel preview stays covered by a sidebar flow: closing it keeps the page under that flow out of reach', async () => {
  setup('', '/sidepanel.html', { consent: false, noticeSeen: true, panel: true });
  const home = document.getElementById('fill-home') as HTMLElement & { inert: boolean };
  await previewDraft();
  (document.getElementById('task-panel') as HTMLElement).hidden = false;
  fireEvent.click(within(document.getElementById('feedback-preview-panel') as HTMLElement).getAllByRole('button', { name: '返回修改' })[0]!);
  expect(home.inert).toBe(true);
  // The keyboard lands on the flow in front, not on a button under it that cannot be reached.
  expect(document.activeElement).toBe(document.getElementById('task-title'));
});

test('a preview that closes on its own leaves the focus where the user put it', async () => {
  const { updated } = setup('', '/sidepanel.html', { consent: false, noticeSeen: true, panel: true });
  const panel = document.getElementById('feedback-preview-panel') as HTMLElement;
  await previewDraft();
  const elsewhere = document.getElementById('fill-button') as HTMLButtonElement;
  elsewhere.focus();
  updated(1);
  expect(panel.hidden).toBe(true);
  expect(document.activeElement).toBe(elsewhere);
});

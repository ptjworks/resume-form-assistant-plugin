const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../extension/feedback-core.js');

async function fixture(options = {}) {
  const { createFeedback, STORAGE_KEY } = await import('../extension/link/feedback.mjs');
  const data = options.data || {};
  const calls = [];
  let time = 1800000000000;
  const service = createFeedback({
    storage: { get: async () => structuredClone(data), set: async value => Object.assign(data, structuredClone(value)) },
    now: () => time, version: '0.4.1', os: 'macOS / Edge 140', timeoutMs: 20, install: options.install,
    fetchImpl: options.fetchImpl || (async (url, request) => { calls.push({ url, ...request, payload: JSON.parse(request.body) }); return new Response(JSON.stringify({ ok: true, id: 'test-123' })); })
  });
  return { service, data, calls, key: STORAGE_KEY, advance: ms => { time += ms; } };
}
const crash = { kind: 'exception', name: 'TypeError', source: 'error', stack: 'content.js:100:2', message: 'Secret name and resume data' };

test('new installs enable automatic reports by default; notice dismisses once and opt out deletes identity', async () => {
  const f = await fixture();
  assert.deepEqual(await f.service.status(), { consent: true, noticeSeen: false });
  // 首次读取不提前写盘；首次自动上报生成随机编号，不改变说明未读状态。
  assert.equal(f.data[f.key], undefined);
  await f.service.automatic(crash, 'c.liepin.com');
  assert.equal(f.calls.length, 1);
  const id = f.data[f.key].anonymousId; assert.match(id, /^[0-9a-f-]{36}$/);
  assert.equal(f.calls[0].payload.anonymous_id, id);
  assert.deepEqual(await f.service.status(), { consent: true, noticeSeen: false });
  // #497 The message stays out of everything that may be published; only the private layer, kept in the relay, has it.
  const { private_diagnostics: hidden, ...shown } = f.calls[0].payload;
  assert.ok(!JSON.stringify(shown).includes('Secret'));
  assert.match(hidden, /^--- 私有诊断 v1 ---\n\[异常\]\ntype: TypeError\nmessage: Secret name and resume data$/);
  assert.match(f.calls[0].payload.user_description, /^host: c\.liepin\.com$/m);
  // 点「知道了」只收起说明，不影响上报与随机编号，重启后不再显示。
  assert.deepEqual(await f.service.dismissNotice(), { consent: true, noticeSeen: true });
  assert.equal(f.data[f.key].anonymousId, id);
  assert.deepEqual(await (await fixture({ data: f.data })).service.status(), { consent: true, noticeSeen: true });
  assert.deepEqual(await f.service.setConsent(false), { consent: false, noticeSeen: true });
  assert.equal(f.data[f.key].anonymousId, null);
  await f.service.automatic({ ...crash, stack: 'content.js:300:1' }); assert.equal(f.calls.length, 1);
  assert.deepEqual(await (await fixture({ data: f.data })).service.status(), { consent: false, noticeSeen: true });
  assert.deepEqual(await f.service.setConsent(true), { consent: true, noticeSeen: true });
  assert.notEqual(f.data[f.key].anonymousId, id);
});

test('50 simultaneous repeats only send once, including after worker restart', async () => {
  const f = await fixture(); await f.service.setConsent(true);
  await Promise.all(Array.from({ length: 50 }, () => f.service.automatic(crash)));
  assert.equal(f.calls.length, 1);
  const restarted = await fixture({ data: f.data });
  await restarted.service.automatic(crash); assert.equal(restarted.calls.length, 0);
  f.advance(24 * 3600000 + 1); await f.service.automatic(crash); assert.equal(f.calls.length, 2);
});

test('code errors stop at five an hour; fill reports have their own twenty and dedup by host and type', async () => {
  const f = await fixture(); await f.service.setConsent(true);
  for (let i = 0; i < 6; i++) await f.service.automatic({ ...crash, stack: `content.js:${i}:1` });
  assert.equal(f.calls.length, 5);
  // A long application session: every site is new, and code errors used up their own budget only.
  for (let i = 0; i < 22; i++) await f.service.automatic({ kind: 'fill_partial' }, `site${i}.example.com`);
  assert.equal(f.calls.length, 25);
  await f.service.automatic({ kind: 'fill_failed' }, 'c.liepin.com'); assert.equal(f.calls.length, 25);
  f.advance(3600001);
  await f.service.automatic({ kind: 'fill_failed' }, 'c.liepin.com'); assert.equal(f.calls.length, 26);
  await f.service.automatic({ kind: 'fill_failed' }, 'c.liepin.com'); assert.equal(f.calls.length, 26);
  await f.service.automatic({ kind: 'fill_partial' }, 'c.liepin.com'); assert.equal(f.calls.length, 27);
  await f.service.automatic({ kind: 'fill_partial' }, 'site0.example.com'); assert.equal(f.calls.length, 27);
  await f.service.automatic({ ...crash, stack: 'content.js:99:1' }); assert.equal(f.calls.length, 28);
  // State saved before this split has no fill bucket (or a damaged one); it reads as empty.
  for (const fillHourly of [undefined, null, 'x']) {
    const saved = { ...f.data[f.key], fillHourly };
    if (fillHourly === undefined) delete saved.fillHourly;
    const old = await fixture({ data: { feedbackStateV1: saved } });
    await old.service.automatic({ kind: 'fill_partial' }, 'new.example.com'); assert.equal(old.calls.length, 1);
  }
});

test('a failed AI request and fields the page did not take keep separate daily slots per site', async () => {
  // #301 U1: a failed AI request is reported even when every local match got written. A timeout or an
  // outage that comes first must not hold back that day's report of fields the site did not take.
  let offline = true;
  const sent = [];
  const f = await fixture({ fetchImpl: async (_url, request) => {
    if (offline) throw new TypeError('Failed to fetch');
    sent.push(JSON.parse(request.body)); return new Response(JSON.stringify({ ok: true, id: 'x' }));
  } });
  await f.service.setConsent(true);
  const report = category => ({ kind: 'fill_partial', diagnostics: `[错误]\nerror_category: ${category}` });
  // Offline: the AI request failed, and so did the report. It still takes its slot.
  assert.equal((await f.service.automatic(report('service_error'), 'jobs.example.test')).reason, 'network');
  offline = false; f.advance(3600000);
  assert.equal((await f.service.automatic(report('fill_rejected'), 'jobs.example.test')).ok, true);
  for (const category of ['timeout', 'service_error', 'fill_rejected', 'match_failed']) {
    assert.equal((await f.service.automatic(report(category), 'jobs.example.test')).reason, 'suppressed', category);
  }
  assert.equal(sent.length, 1);
  // The other way round, on another site: a timeout first, then fields not taken.
  assert.equal((await f.service.automatic(report('timeout'), 'c.liepin.com')).ok, true);
  assert.equal((await f.service.automatic(report('fill_rejected'), 'c.liepin.com')).ok, true);
  assert.deepEqual(sent.map(body => body.user_description.match(/^error_category: (.*)$/m)[1]), ['fill_rejected', 'timeout', 'fill_rejected']);
  // A failed AI request that also left fields unfilled reports those fields: it takes the usual slot,
  // so a bare timeout earlier that day does not hold it back.
  const unfilled = { kind: 'fill_partial', diagnostics: '[错误]\nerror_category: timeout\n\n[未填字段]\n- 学历: input[text] reason=no_option_match' };
  assert.equal((await f.service.automatic(report('timeout'), 'hr.example.test')).ok, true);
  assert.equal((await f.service.automatic(unfilled, 'hr.example.test')).ok, true);
  assert.match(sent.at(-1).user_description, /^- 学历: input\[text\] reason=no_option_match$/m);
  assert.equal((await f.service.automatic(report('fill_rejected'), 'hr.example.test')).reason, 'suppressed');
});

test('an automatic report is never a manual one, so it never carries the job-flow codes', async () => {
  const f = await fixture();
  await f.service.setConsent(true);
  const result = await f.service.automatic({ kind: 'manual', description: '', diagnostics: '[岗位]\njob_end: saved' }, 'jobs.example.test');
  assert.deepEqual(result, { ok: false, reason: 'suppressed' });
  assert.equal(f.calls.length, 0);
});

test('429 and 5xx suppress automatic reports for one hour; failures are not retried', async () => {
  for (const status of [429, 500, 503]) {
    let count = 0;
    const f = await fixture({ fetchImpl: async () => { count++; return new Response('', { status }); } });
    await f.service.setConsent(true);
    await f.service.automatic(crash);
    await f.service.automatic({ ...crash, stack: 'content.js:200:1' }); assert.equal(count, 1);
    f.advance(3600001);
    await f.service.automatic({ ...crash, stack: 'content.js:200:1' }); assert.equal(count, 2);
  }
});

test('network error, HTTP errors, timeout and oversized/malformed replies return safe results', async () => {
  const variants = [
    async () => { throw new Error('secret response'); },
    async () => new Response('secret', { status: 403 }),
    async () => new Response('x'.repeat(5000)),
    async () => new Response('invalid'),
    (_url, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('abort'))))
  ];
  for (const fetchImpl of variants) {
    const f = await fixture({ fetchImpl }); await f.service.setConsent(true);
    const result = await f.service.automatic(crash);
    assert.equal(result.ok, false); assert.ok(!JSON.stringify(result).includes('secret'));
  }
});

test('manual feedback works while opted out, sends exact preview, and enforces 60 seconds', async () => {
  const f = await fixture(); await f.service.setConsent(false);
  const preview = f.service.preview({ description: '功能按钮不可用' });
  assert.equal((await f.service.manual({}, '', preview)).ok, true);
  assert.deepEqual(f.calls[0].payload, preview);
  assert.equal(f.calls[0].credentials, 'omit'); assert.equal(f.calls[0].redirect, 'error');
  assert.equal(f.data[f.key].anonymousId, null);
  assert.equal((await f.service.manual({ description: 'again' })).reason, 'cooldown');
  f.advance(60000); assert.equal((await f.service.manual({ description: 'again' })).ok, true);
});

test('redaction removes contact, credentials, URLs and OS user paths', () => {
  const raw = '姓名：张三\nmail a@example.com phone +86 138-1234-5678 ID 110105199001011234\nhttps://host.test/path?key=secret C:\\Users\\张三\\file /Users/alice/file /home/bob/file Bearer password123 sk-123456789abcdef';
  const result = core.redact(raw);
  for (const secret of ['张三', 'a@example.com', '138', '110105', 'host.test', 'alice', 'bob', 'password123', '123456789abcdef']) assert.ok(!result.includes(secret), secret);
});

test('reports carry the v1 block: the worker writes [来源], the page only supplies allowlisted sections', async () => {
  const f = await fixture(); await f.service.setConsent(true);
  const page = core.fillReport({ path: '/apply/12345', fieldCount: 0, filledCount: 0, category: 'no_fields_found', stage: 'scan' });
  await f.service.automatic({ kind: 'fill_failed', diagnostics: `${page}\n[来源]\nhost: evil.example\napp_version: 9.9.9\npage_title: 张三的简历` }, 'c.liepin.com');
  const text = f.calls[0].payload.user_description;
  assert.ok(text.startsWith(`--- 诊断信息 v1 ---\n[来源]\napp_version: 0.4.1\nos: macOS / Edge 140\nbuild: dev\nhost: c.liepin.com\n\n[页面]\nurl_path: /apply/:id\n`), text);
  for (const forged of ['evil.example', '9.9.9', '张三', 'page_title']) assert.ok(!text.includes(forged), forged);
  assert.equal(f.service.preview({ description: '按钮不可用' }).user_description,
    '按钮不可用\n--- 诊断信息 v1 ---\n[来源]\napp_version: 0.4.1\nos: macOS / Edge 140\nbuild: dev');
});

test('foreign page errors are excluded; extension frames drop messages, paths and function names', () => {
  const origin = 'chrome-extension://example/';
  assert.equal(core.exception({ stack: 'Error secret\n at https://c.liepin.com/app.js:1:2' }, origin).stack, '');
  const result = core.exception({ name: 'TypeError', message: 'resume', stack: `TypeError: resume\n at privateName (${origin}content.js:10:2)\n at https://host/a:2:3` }, origin);
  // #497 The message is carried apart, for the private layer only; nothing public has it.
  const { message, ...shown } = result;
  assert.equal(result.stack, 'content.js:10:2'); assert.ok(!JSON.stringify(shown).includes('resume')); assert.equal(message, 'resume');
});

test('fill auto triggers and exclusions', () => {
  const base = { fieldCount: 3, filledCount: 3, unfilledCount: 0 };
  assert.equal(core.fillFailure(base), null);
  assert.equal(core.fillFailure({ ...base, fieldCount: 0, filledCount: 0 }), 'fill_failed');
  assert.equal(core.fillFailure({ ...base, filledCount: 0, editHint: true }), 'fill_failed');
  assert.equal(core.fillFailure({ ...base, filledCount: 2, unfilledCount: 1 }), 'fill_partial');
  for (const key of ['assisted','cancelled','overwriteDeclined']) assert.equal(core.fillFailure({ ...base, fieldCount: 0, [key]: true }), null);
});

test('resume diagnostics count experience details by record instead of the company prefix', () => {
  const resume = [
    { group: '工作经历', key: '虚构甲公司工作经历-公司', value: '虚构甲公司' },
    { group: '工作经历', key: '虚构甲公司工作经历-职位', value: '运营专员' },
    { group: '工作经历', key: '虚构甲公司工作经历-岗位名称', value: '运营专员' },
    { group: '工作经历', key: '虚构甲公司工作经历-开始时间', value: '2020.04' },
    { group: '工作经历', key: '虚构甲公司工作经历-结束时间', value: '2021.06' },
    { group: '工作经历', key: '虚构乙公司工作经历-职位', value: '研发工程师' },
    { group: '工作经历', key: '虚构乙公司工作经历-起止时间', value: '2021.07-2023.08' },
    { group: '工作经历', key: '虚构乙公司工作经历-职位 (2)', value: '项目负责人' },
    { group: '工作经历', key: '职务', value: '另存的职位写法' },
    { group: '教育背景', key: '教育经历1-学校', value: '虚构理工学院' },
    { group: '教育背景', key: '教育经历1-专业', value: '工业设计' },
    { group: '教育背景', key: '教育经历2-专业', value: '机械工程' },
    { group: '教育背景', key: '教育经历3-专业', value: ' ' },
    { group: '本网站回答', key: '项目经历-获奖', value: '虚构答复' }
  ];
  const kinds = core.resumeKinds(resume);
  const counts = core.resumeKindCounts(resume);
  assert.ok(kinds.has('职位') && kinds.has('学校') && kinds.has('专业') && kinds.has('起止时间'));
  assert.equal(counts.get('职位'), 3);
  assert.equal(counts.get('起止时间'), 2);
  assert.equal(counts.get('专业'), 2);
  assert.equal(counts.get('学校'), 1);
  assert.equal(counts.get('工作经历'), 3);
  assert.equal(counts.get('教育经历'), 2);
  assert.equal(counts.get('项目经历'), 1);
  assert.equal(kinds.has('获奖'), false, 'non-record groups keep the original field-key classification');
});

test('heading, empty and out-of-group experience keys do not imply a position record', () => {
  const resume = [
    { group: '工作经历', key: '工作经历', value: '自定义说明' },
    { group: '工作经历', key: '虚构甲公司工作经历-职位', value: ' ' },
    { group: '教育经历', key: '虚构乙公司工作经历-职位', value: '存错分组的旧模板值' },
    { group: '本网站回答', key: '实习经历-职务', value: '站点问题的回答' }
  ];
  assert.equal(core.resumeKinds(resume).has('职位'), false);
  assert.equal(core.resumeKindCounts(resume).get('职位'), undefined);
});

test('legacy experience field suffixes are counted when no record identity is given', () => {
  const counts = core.resumeKindCounts([
    { group: '工作经历', key: '工作经历-职位1', value: '工程师' },
    { group: '工作经历', key: '工作经历-职位2', value: '主管' },
    { group: '工作经历', key: '工作经历-开始时间1', value: '2020-01' },
    { group: '工作经历', key: '工作经历-开始时间2', value: '2024-01' }
  ]);
  assert.equal(counts.get('职位'), 2);
  assert.equal(counts.get('起止时间'), 2);
  assert.equal(counts.get('工作经历'), 2);
});

test('router rejects foreign senders and binds exact previews to one privileged document', async () => {
  const { installFeedback } = await import('../extension/link/feedback.mjs');
  const originalFetch = global.fetch;
  const calls = []; const data = {}; let listener;
  global.fetch = async (_url, req) => { calls.push(JSON.parse(req.body)); return new Response('{"ok":true,"id":"router-test"}'); };
  try {
    const origin = 'chrome-extension://test/';
    const api = {
      runtime: { id: 'test', getURL: p => origin + p, getManifest: () => ({ version: '0.4.1' }), onMessage: { addListener: fn => { listener = fn; } } },
      storage: { local: { get: async () => structuredClone(data), set: async value => Object.assign(data, structuredClone(value)) } },
      tabs: { get: async () => ({ url: 'https://c.liepin.com/resume?private=value' }) }
    };
    installFeedback(api);
    const page = { id: 'test', url: origin + 'sidepanel.html', documentId: 'doc-a' };
    const content = { id: 'test', url: 'https://c.liepin.com/resume?private=value', tab: { id: 1 } };
    const message = (body, sender = page) => new Promise(resolve => listener(body, sender, resolve));
    assert.deepEqual(await message({ type: 'FEEDBACK_STATUS' }), { consent: true, noticeSeen: false });
    assert.equal((await message({ type: 'FEEDBACK_CONSENT', enabled: false }, content)).ok, false);
    assert.equal((await message({ type: 'FEEDBACK_CONSENT', enabled: false }, { ...page, id: 'other' })).ok, false);
    assert.equal((await message({ type: 'FEEDBACK_NOTICE_SEEN' }, content)).ok, false);
    assert.equal((await message({ type: 'FEEDBACK_NOTICE_SEEN' }, { ...page, id: 'other' })).ok, false);
    assert.deepEqual(await message({ type: 'FEEDBACK_NOTICE_SEEN' }), { consent: true, noticeSeen: true });
    assert.deepEqual(await message({ type: 'FEEDBACK_STATUS' }), { consent: true, noticeSeen: true });
    await message({ type: 'FEEDBACK_CONSENT', enabled: false });
    await message({ type: 'FEEDBACK_AUTO', report: crash }, content); assert.equal(calls.length, 0);
    await message({ type: 'FEEDBACK_CONSENT', enabled: true });
    await message({ type: 'FEEDBACK_AUTO', report: { ...crash, stack: '' } }, content); assert.equal(calls.length, 0);
    await message({ type: 'FEEDBACK_AUTO', report: crash }, content); assert.equal(calls.length, 1);
    assert.match(calls[0].user_description, /^host: c\.liepin\.com$/m);
    // #497 Nothing of the tab's address anywhere: not in what may be published, not in the private layer.
    const { private_diagnostics: hidden, ...shown } = calls[0];
    assert.ok(!JSON.stringify(shown).includes('private'));
    assert.ok(!hidden.includes('private') && !hidden.includes('liepin'), hidden);
    const stolen = await message({ type: 'FEEDBACK_PREVIEW', description: '按钮不可用', tabId: 1 });
    assert.equal((await message({ type: 'FEEDBACK_SEND', token: stolen.token }, { ...page, documentId: 'doc-b' })).ok, false);
    const draft = await message({ type: 'FEEDBACK_PREVIEW', description: '按钮不可用', tabId: 1 });
    assert.equal((await message({ type: 'FEEDBACK_SEND', token: draft.token, description: 'unreviewed' })).ok, true);
    assert.deepEqual(calls[1], draft.payload);
    assert.equal((await message({ type: 'FEEDBACK_SEND', token: draft.token })).ok, false);
    api.tabs.get = async () => { throw new Error('tab closed'); };
    const closed = await message({ type: 'FEEDBACK_PREVIEW', description: '仍能反馈', tabId: 1 });
    assert.equal(closed.ok, true);
    assert.ok(!closed.payload.user_description.includes('host:'));
  } finally { global.fetch = originalFetch; }
});

test('disabling aborts active automatic reports and blocks subsequent attempts', async () => {
  let started; const signalReady = new Promise(resolve => { started = resolve; });
  const f = await fixture({ fetchImpl: (_url, { signal }) => new Promise((_, reject) => {
    started(); signal.addEventListener('abort', () => reject(new Error('aborted')));
  }) });
  await f.service.setConsent(true);
  const sending = f.service.automatic(crash); await signalReady;
  await f.service.setConsent(false);
  assert.equal((await sending).ok, false);
  assert.equal((await f.service.automatic({ ...crash, stack: 'content.js:200:1' })).reason, 'suppressed');
});


test('manual redaction removes quoted JSON tokens and Basic credentials before preview', async () => {
  const f = await fixture();
  for (const description of ['{"authToken":"privateCredential"}', '{"token":"privateCredential"}', 'Basic privateCredential', 'access_token=privateCredential', '{"apiKey":"privateCredential"}', "'password': 'privateCredential'"]) {
    const preview = f.service.preview({ description });
    assert.ok(!preview.user_description.includes('privateCredential'), description);
  }
});

test('content hooks reject synthetic events, filename-only errors and extension URLs embedded in messages', () => {
  const vm = require('node:vm'); const fs = require('node:fs'); const handlers = {}; const reports = [];
  const context = { addEventListener: (name, fn) => { handlers[name] = fn; } };
  vm.runInNewContext(fs.readFileSync(require.resolve('../extension/feedback-core.js'), 'utf8'), context);
  const origin = 'chrome-extension://example/';
  context.ResumeProFeedback.install(report => reports.push(report), { origin, requireOwn: true });
  const makeOwnError = vm.runInContext('(message, stack) => { const error = new Error(message); error.stack = stack; return error; }', context);
  const own = makeOwnError('failure', `Error: failure\n at test (${origin}content.js:1:2)`);
  handlers.error({ isTrusted: false, error: own, filename: origin + 'content.js', lineno: 1, colno: 2 });
  handlers.error({ isTrusted: true, filename: origin + 'content.js', lineno: 1, colno: 2 });
  handlers.unhandledrejection({ isTrusted: false, reason: own });
  const message = `pretend\n at ${origin}content.js:1:2`;
  handlers.error({ isTrusted: true, error: { name: 'Error', message, stack: `Error: ${message}\n at https://page.test/app.js:1:2` } });
  assert.equal(reports.length, 0);
  const foreign = new Error('forged'); foreign.stack = own.stack;
  handlers.error({ isTrusted: true, error: foreign, filename: origin + 'content.js' });
  handlers.unhandledrejection({ isTrusted: true, reason: foreign });
  handlers.error({ isTrusted: true, error: own, filename: 'https://page.test/app.js' });
  assert.equal(reports.length, 0);
  handlers.error({ isTrusted: true, error: own, filename: origin + 'content.js' }); assert.equal(reports.length, 1);
  assert.equal(reports[0].stack, 'content.js:1:2');
});

test('manual redaction removes whole sensitive headers and common unlabelled tokens', () => {
  for (const raw of ['Cookie: a=privateOne; b=privateTwo', 'Authorization: Basic privateOne; extra=privateTwo', 'ghp_abcdefghijklmnopqr', 'xoxb-abcdefghijklmno', 'eyJabcdefghij.abcdefghijk.abcdefghijk']) {
    const safe = core.redact(raw);
    assert.ok(!/privateOne|privateTwo|abcdefghijkl/.test(safe), raw);
  }
});

test('the real AI worker leaves uncaught errors to its host and reports rejections once', () => {
  const vm = require('node:vm'); const fs = require('node:fs'); const path = require('node:path');
  const handlers = {}; const messages = [];
  const self = { location: { href: 'chrome-extension://test/ai-worker.js' }, addEventListener: (name, fn) => { handlers[name] = fn; }, postMessage: message => messages.push(message) };
  const context = vm.createContext({ self, console, URL, TextEncoder, AbortController, setTimeout, clearTimeout });
  context.importScripts = (...files) => files.forEach(file => vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'extension', file), 'utf8'), context));
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../extension/ai-worker.js'), 'utf8'), context);
  assert.equal(handlers.error, undefined);
  handlers.unhandledrejection({ reason: { name: 'TypeError', message: 'private', stack: 'TypeError: private\n at chrome-extension://test/ai-worker.js:10:2' } });
  assert.equal(messages.length, 1);
  assert.equal(messages[0].kind, 'feedback-error');
  assert.equal(messages[0].report.stack, 'ai-worker.js:10:2');
});


test('upgrades default undecided and earlier grants to on, keep every opt-out, and fail closed on corrupt storage', async () => {
  const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const oldId = '11111111-1111-4111-8111-111111111111';
  const v1Id = '22222222-2222-4222-8222-222222222222';
  const v2Id = '33333333-3333-4333-8333-333333333333';
  const v3Id = '44444444-4444-4444-8444-444444444444';
  const v4Id = '55555555-5555-4555-8555-555555555555';
  const futureId = '66666666-6666-4666-8666-666666666666';
  const cases = [
    // 新安装、未选择、曾被旧版本重置为未选择：升级后默认开启并显示一次说明。
    [{}, { consent: true, noticeSeen: false }, null],
    [{ consent: null, noticeSeen: false }, { consent: true, noticeSeen: false }, null],
    [{ consent: null, consentVersion: 0, anonymousId: null, renewed: true }, { consent: true, noticeSeen: false }, null],
    // 早期测试版与旧版已同意（任意 consentVersion）：继续开启、保留合法 UUID 安装编号。
    [{ consent: true, noticeSeen: false, anonymousId: oldId }, { consent: true, noticeSeen: false }, oldId],
    [{ consent: true, noticeSeen: true, anonymousId: oldId }, { consent: true, noticeSeen: true }, oldId],
    [{ consent: true, anonymousId: oldId }, { consent: true, noticeSeen: false }, oldId],
    [{ consent: true, consentVersion: 1, anonymousId: v1Id }, { consent: true, noticeSeen: false }, v1Id],
    [{ consent: true, consentVersion: 2, anonymousId: v2Id }, { consent: true, noticeSeen: false }, v2Id],
    [{ consent: true, consentVersion: 3, anonymousId: v3Id }, { consent: true, noticeSeen: false }, v3Id],
    [{ consent: true, consentVersion: 4, anonymousId: v4Id }, { consent: true, noticeSeen: false }, v4Id],
    [{ consent: true, consentVersion: 99, anonymousId: futureId }, { consent: true, noticeSeen: false }, futureId],
    // 明确关闭（包括点过「暂不开启」）：升级后保持关闭，不显示已开启说明。
    [{ consent: false, noticeSeen: true, anonymousId: null }, { consent: false, noticeSeen: true }, null],
    [{ consent: false, consentVersion: 0, anonymousId: null }, { consent: false, noticeSeen: true }, null],
    [{ consent: false, consentVersion: 2 }, { consent: false, noticeSeen: true }, null],
    [{ consent: false }, { consent: false, noticeSeen: true }, null],
    // 整体损坏或 consent 字段为非法类型：按关闭兜底，不发送。
    ['corrupt', { consent: false, noticeSeen: true }, null],
    [null, { consent: false, noticeSeen: true }, null],
    [{ consent: 'false' }, { consent: false, noticeSeen: true }, null],
    [{ consent: 0 }, { consent: false, noticeSeen: true }, null],
    [{ consent: {} }, { consent: false, noticeSeen: true }, null]
  ];
  for (const [stored, expected, keptId] of cases) {
    const label = JSON.stringify(stored);
    const f = await fixture({ data: { feedbackStateV1: stored } });
    assert.deepEqual(await f.service.status(), expected, label);
    await f.service.automatic(crash);
    assert.equal(f.calls.length, expected.consent ? 1 : 0, label);
    if (keptId) assert.equal(f.calls[0].payload.anonymous_id, keptId, label);
    if (expected.consent) {
      assert.match(f.calls[0].payload.anonymous_id, uuidRe, label);
      assert.equal('consentVersion' in f.data[f.key], false, label);
      assert.equal('renewed' in f.data[f.key], false, label);
    }
    assert.deepEqual(await (await fixture({ data: f.data })).service.status(), expected, label);
  }
  // anonymousId 存在但不是合法 UUID 时丢弃，发送时使用新生成的合法 UUID 并落盘。
  for (const badId of ['not-a-uuid', '12345', 'old-id']) {
    const f = await fixture({ data: { feedbackStateV1: { consent: true, noticeSeen: true, anonymousId: badId } } });
    assert.deepEqual(await f.service.status(), { consent: true, noticeSeen: true }, badId);
    await f.service.automatic(crash);
    assert.equal(f.calls.length, 1, badId);
    const sentId = f.calls[0].payload.anonymous_id;
    assert.notEqual(sentId, badId, badId);
    assert.match(sentId, uuidRe, badId);
    assert.equal(f.data[f.key].anonymousId, sentId, badId);
  }
});

test('storage failures never send automatic reports', async () => {
  const { createFeedback } = await import('../extension/link/feedback.mjs');
  let requests = 0;
  const options = { fetchImpl: async () => { requests++; }, version: 'test', os: 'test' };
  // 写入失败时保存去重和编号失败，绝不发送请求。
  const broken = createFeedback({ ...options, storage: { get: async () => ({}), set: async () => { throw new Error('disk'); } } });
  await assert.rejects(broken.automatic(crash), /disk/);
  const optedOut = createFeedback({ ...options, storage: { get: async () => ({ feedbackStateV1: { consent: false } }), set: async () => { throw new Error('disk'); } } });
  await assert.rejects(optedOut.setConsent(true), /disk/);
  assert.equal((await optedOut.automatic(crash)).reason, 'suppressed');
  const unreadable = createFeedback({ ...options, storage: { get: async () => { throw new Error('read'); }, set: async () => {} } });
  await assert.rejects(unreadable.automatic(crash), /read/);
  assert.equal(requests, 0);
});

test('install or update no longer opens the status page automatically and CONSENT_VERSION is removed', async () => {
  const mod = await import('../extension/link/feedback.mjs');
  assert.equal('CONSENT_VERSION' in mod, false);
  const listeners = [];
  const opened = [];
  const data = {};
  mod.installFeedback({
    runtime: { id: 'test', getURL: p => `chrome-extension://test/${p}`, getManifest: () => ({ version: '0.5.0' }),
      onMessage: { addListener: () => {} }, onInstalled: { addListener: fn => { listeners.push(fn); } } },
    storage: { local: { get: async () => structuredClone(data), set: async value => Object.assign(data, structuredClone(value)) } },
    tabs: { create: async ({ url }) => { opened.push(url); } }
  });
  for (const fn of listeners) { fn({ reason: 'install' }); fn({ reason: 'update' }); }
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(opened, []);
});

test('[来源] carries the install type for automatic and manual reports; an unknown, failed or slow lookup leaves it out', async () => {
  for (const type of ['normal', 'development', 'sideload', 'admin', 'other']) {
    const f = await fixture({ install: async () => type });
    await f.service.setConsent(true);
    await f.service.automatic(crash, 'c.liepin.com');
    assert.match(f.calls[0].payload.user_description, new RegExp(`\\[来源\\]\\napp_version: 0\\.4\\.1\\nos: macOS / Edge 140\\ninstall: ${type}\\nbuild: dev\\nhost: c\\.liepin\\.com`));
    await f.service.ready();
    assert.match(f.service.preview({ description: '按钮不可用' }).user_description, new RegExp(`^install: ${type}$`, 'm'));
  }
  const never = new Promise(() => {});
  for (const install of [async () => 'store', async () => '张三 https://evil.example', () => undefined,
    () => { throw new Error('no management'); }, async () => { throw new Error('getSelf failed'); }, () => never]) {
    const f = await fixture({ install });
    await f.service.setConsent(true);
    await f.service.automatic(crash, 'c.liepin.com');
    assert.equal(f.calls.length, 1, 'the report still goes out');
    const text = f.calls[0].payload.user_description;
    assert.doesNotMatch(text, /install:|张三|evil|store/);
    assert.match(text, /^os: macOS \/ Edge 140\nbuild: dev\nhost: c\.liepin\.com$/m);
  }
  // A page cannot supply it.
  const f = await fixture({ install: async () => 'normal' });
  await f.service.setConsent(true);
  await f.service.automatic({ kind: 'fill_failed', diagnostics: '[来源]\ninstall: development\n[错误]\nerror_category: unknown' }, 'c.liepin.com');
  assert.equal(f.calls[0].payload.user_description.match(/^install: .*$/gm).join(), 'install: normal');
});

test('an error from before a choice is dropped, even while the install type is still being looked up', async () => {
  // automatic() waits for the install type (up to a second) before it reads the choice. A choice made
  // in that time came after the error, so the report belongs to the earlier choice and is not sent.
  const slow = () => new Promise(resolve => setTimeout(resolve, 50, 'normal'));
  const later = () => new Promise(resolve => setTimeout(resolve, 2));
  const cases = {
    'opted out, then re-enabled': [{ feedbackStateV1: { consent: false } }, async s => { await s.setConsent(true); }],
    'enabled, then turned off and on': [{}, async s => { await s.setConsent(false); await s.setConsent(true); }]
  };
  for (const [name, [data, choose]] of Object.entries(cases)) {
    const f = await fixture({ install: slow, data });
    const auto = f.service.automatic(crash, 'c.liepin.com');
    await later();
    await choose(f.service);
    assert.equal((await auto).reason, 'suppressed', name);
    assert.equal(f.calls.length, 0, name);
    await f.service.automatic({ ...crash, stack: 'content.js:7:1' }, 'c.liepin.com');
    assert.equal(f.calls.length, 1, `${name}: errors after the choice are sent`);
  }
  // 收起说明不改变开关状态，等待 installType 期间的报告照常发送。
  const f = await fixture({ install: slow });
  const auto = f.service.automatic(crash, 'c.liepin.com');
  await later();
  await f.service.dismissNotice();
  assert.equal((await auto).ok, true);
  assert.match(f.calls[0].payload.user_description, /^install: normal$/m);
});

test('turning reports off and on while a report is being written down drops that report and gives its slots back', async () => {
  // The report has passed its choice check and is saving its dedup record. Off and on again leaves
  // reports on, but the report still belongs to the choice before them. It was never sent, so the
  // same report after the choice goes out, also the same site's fill report.
  const { createFeedback } = await import('../extension/link/feedback.mjs');
  for (const [input, slots] of [[crash, 'hourly'], [{ kind: 'fill_failed' }, 'fillHourly']]) {
    const data = {}; const calls = [];
    let gate = null;
    const service = createFeedback({
      storage: { get: async () => structuredClone(data), set: async value => {
        const held = gate; gate = null;
        if (held) { held.started(); await held.released; }
        Object.assign(data, structuredClone(value));
      } },
      now: () => 1800000000000, version: '0.4.1', os: 'macOS / Edge 140', timeoutMs: 200, install: () => 'normal',
      fetchImpl: async (_url, request) => { calls.push(JSON.parse(request.body)); return new Response(JSON.stringify({ ok: true, id: 'test-123' })); }
    });
    await service.setConsent(true);
    await service.ready();
    let release;
    const saving = new Promise(started => { gate = { started, released: new Promise(resolve => { release = resolve; }) }; });
    const report = service.automatic(input, 'c.liepin.com');
    await saving;
    const off = service.setConsent(false); const on = service.setConsent(true);
    release();
    assert.equal((await report).reason, 'suppressed', slots);
    assert.deepEqual(await Promise.all([off, on]), [{ consent: false, noticeSeen: true }, { consent: true, noticeSeen: true }]);
    assert.equal(calls.length, 0);
    assert.deepEqual([data.feedbackStateV1.recent, data.feedbackStateV1[slots]], [{}, []], slots);
    // Reports after the choice are sent as usual.
    assert.equal((await service.automatic(input, 'c.liepin.com')).ok, true, slots);
    assert.equal(calls.length, 1);
    assert.equal(Object.keys(data.feedbackStateV1.recent).length, 1);
    assert.equal(data.feedbackStateV1[slots].length, 1);
  }
});

test('the router reads the install type from chrome.management.getSelf, and goes on without it', async () => {
  const { installFeedback } = await import('../extension/link/feedback.mjs');
  const originalFetch = global.fetch;
  try {
    for (const [management, line] of [[{ getSelf: async () => ({ id: 'x', installType: 'development', name: '网申快填' }) }, /^install: development$/m],
      [undefined, null], [{ getSelf: async () => { throw new Error('denied'); } }, null]]) {
      const calls = []; const data = {}; let listener;
      global.fetch = async (_url, req) => { calls.push(JSON.parse(req.body)); return new Response('{"ok":true,"id":"r"}'); };
      const origin = 'chrome-extension://test/';
      installFeedback({
        runtime: { id: 'test', getURL: p => origin + p, getManifest: () => ({ version: '0.4.5' }), onMessage: { addListener: fn => { listener = fn; } } },
        storage: { local: { get: async () => structuredClone(data), set: async value => Object.assign(data, structuredClone(value)) } },
        tabs: { get: async () => ({ url: 'https://c.liepin.com/resume' }) },
        ...(management ? { management } : {})
      });
      const page = { id: 'test', url: `${origin}sidepanel.html`, documentId: 'doc' };
      const message = (body, sender = page) => new Promise(resolve => listener(body, sender, resolve));
      await message({ type: 'FEEDBACK_CONSENT', enabled: true });
      await message({ type: 'FEEDBACK_AUTO', report: crash }, { id: 'test', url: 'https://c.liepin.com/resume', tab: { id: 1 } });
      const draft = await message({ type: 'FEEDBACK_PREVIEW', description: '按钮不可用', tabId: 1 });
      for (const text of [calls[0].user_description, draft.payload.user_description]) {
        if (line) assert.match(text, line); else assert.doesNotMatch(text, /install:/);
      }
    }
  } finally { global.fetch = originalFetch; }
});

test('automatic reports never carry the job flow [岗位]; a manual preview keeps it', async () => {
  const job = core.jobReport({ companySource: 'structured', titleSource: 'ai', missingCompany: false, missingTitle: false, aiCalled: true, aiCode: 'ok', end: 'saved' });
  const fill = core.fillReport({ path: '/apply', fieldCount: 0, filledCount: 0, category: 'no_fields_found', stage: 'scan' });
  const f = await fixture(); await f.service.setConsent(true);
  await f.service.automatic({ kind: 'fill_failed', diagnostics: `${fill}\n\n${job}` }, 'c.liepin.com');
  const sent = f.calls[0].payload.user_description;
  assert.match(sent, /^error_category: no_fields_found$/m);
  assert.doesNotMatch(sent, /岗位|job_/);
  const preview = f.service.preview({ description: '保存岗位时没读出岗位名', diagnostics: `${fill}\n\n${job}` }).user_description;
  assert.ok(preview.endsWith(`\n\n${job}`), preview);
});

test('the one-time notice shows only while enabled and unseen, hides on dismiss, and has no renewed prompt', async () => {
  const { JSDOM } = require('jsdom');
  const fs = require('node:fs');
  const path = require('node:path');
  const read = file => fs.readFileSync(path.join(__dirname, '..', 'extension', file), 'utf8');
  const mount = async (variant, status) => {
    const calls = [];
    const { window } = new JSDOM(variant === 'compact'
      ? '<div id="feedback-notice-root" hidden></div><div id="feedback-manual-root"></div><div id="feedback-auto-root" data-variant="compact"></div>'
      : '<div id="feedback-auto-root"></div>', { runScripts: 'outside-only' });
    window.chrome = {
      runtime: {
        sendMessage: async message => {
          calls.push(message);
          if (message.type === 'FEEDBACK_STATUS') return status;
          if (message.type === 'FEEDBACK_NOTICE_SEEN') return { consent: true, noticeSeen: true };
          if (message.type === 'FEEDBACK_CONSENT') return { consent: message.enabled, noticeSeen: true };
          return { ok: false };
        },
        openOptionsPage: () => { calls.push({ type: 'OPEN_OPTIONS' }); }
      },
      tabs: { query: async () => [], onActivated: { addListener() {} }, onUpdated: { addListener() {} } },
      storage: { onChanged: { addListener() {} } }
    };
    window.eval(read('feedback-core.js'));
    window.eval(read('feedback-ui.js'));
    await new Promise(resolve => setTimeout(resolve, 10));
    return { doc: window.document, calls };
  };
  for (const variant of ['compact', 'status']) {
    const fresh = await mount(variant, { consent: true, noticeSeen: false });
    assert.equal(fresh.doc.getElementById('feedback-renewed'), null, variant);
    assert.equal(fresh.doc.getElementById('feedback-notice').hidden, false, variant);
    fresh.doc.getElementById('feedback-dismiss').click();
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(fresh.doc.getElementById('feedback-notice').hidden, true, `${variant}: hidden after dismiss`);
    assert.ok(fresh.calls.some(c => c.type === 'FEEDBACK_NOTICE_SEEN'), variant);

    const seen = await mount(variant, { consent: true, noticeSeen: true });
    assert.equal(seen.doc.getElementById('feedback-notice').hidden, true, `${variant}: already seen`);
    const off = await mount(variant, { consent: false, noticeSeen: true });
    assert.equal(off.doc.getElementById('feedback-notice').hidden, true, `${variant}: opted out`);
  }
});

test('consent to email contact is excluded from contact field diagnostics', () => {
  for (const label of ['本人承诺所填电子邮箱准确', '已阅读并同意隐私政策，允许使用邮箱', '同意向电子邮箱发送招聘信息']) {
    assert.equal(core.fieldKind(label), 'unknown');
    assert.equal(core.fieldKindExcluded(label), true);
  }
  assert.equal(core.fieldKind('联系邮箱'), '邮箱');
});

test('job preferences stay distinct from legal consent in field diagnostics', () => {
  for (const label of ['同意调剂', '是否同意服从分配', '本人同意服从调剂', '是否同意向其他岗位调剂']) {
    assert.equal(core.fieldKind(label), '期望', label);
    assert.equal(core.fieldKindExcluded(label), false);
  }
  for (const label of ['本人承诺以上信息真实有效', '我已阅读并同意隐私政策', '同意收集邮箱', 'Terms & Conditions', 'User Agreement']) {
    assert.equal(core.fieldKind(label), 'unknown', label);
    assert.equal(core.fieldKindExcluded(label), true);
  }
});

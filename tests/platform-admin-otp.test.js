const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');

const adminPath = path.join(__dirname, '../services/platform/admin');
const html = fs.readFileSync(path.join(adminPath, 'index.html'), 'utf8');
const admin = fs.readFileSync(path.join(adminPath, 'admin.js'), 'utf8')
  .replace('import { supportPanel } from "./support.js";', '');
const avatar = fs.readFileSync(path.join(adminPath, 'support-avatar.js'), 'utf8')
  .replace('export function supportAvatarPanel', 'function supportAvatarPanel');
const support = fs.readFileSync(path.join(adminPath, 'support.js'), 'utf8')
  .replace('import { supportAvatarPanel } from "./support-avatar.js";', '')
  .replace('export function supportPanel', 'function supportPanel');

const reply = (status, body = {}) => ({ status, ok: status >= 200 && status < 300, json: async () => body });
const settle = () => new Promise(resolve => setImmediate(resolve));

async function page(otpReplies, verifyReplies = [], moderationReply) {
  const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'https://admin.example.test/' });
  const { window } = dom;
  const byId = id => window.document.getElementById(id);
  const form = byId('login');
  const requests = [];
  const deadlines = [];
  let now = 120_000;
  window.Date.now = () => now;
  window.AbortSignal.timeout = duration => {
    deadlines.push(duration);
    return new window.AbortController().signal;
  };
  window.fetch = async (url, options) => {
    if (url === './config.json') return reply(200, { url: 'https://project.example.test', publishable_key: 'sb_publishable_example' });
    const route = new URL(url).pathname;
    const body = JSON.parse(options.body);
    requests.push({ route, body });
    if (route === '/auth/v1/otp') return otpReplies.shift()();
    if (route === '/auth/v1/verify') return verifyReplies.length ? verifyReplies.shift()() : reply(200, { access_token: 'synthetic-session' });
    if (body.operation === 'session') return reply(200, { authorized: true });
    if (body.operation === 'queue') return reply(200, { items: [], has_more: false });
    if (moderationReply) return moderationReply(body);
    throw new Error('Unexpected request');
  };
  await window.eval(`(async () => {
    const supportPanel = (() => { ${avatar}
${support}\nreturn supportPanel; })();
    ${admin}
  })()`);
  form.elements.email.value = 'admin@example.test';
  const submit = () => form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  return {
    dom, window, byId, form, requests, deadlines, submit,
    advance: milliseconds => { now += milliseconds; },
  };
}

test('slow OTP requests have a longer deadline and duplicate submit is ignored', async () => {
  let finish;
  const p = await page([() => new Promise(resolve => { finish = resolve; })]);
  try {
    p.submit();
    p.submit();
    await settle();
    assert.equal(p.requests.length, 1);
    assert.equal(p.deadlines[0], 60_000);
    assert.deepEqual(p.requests[0].body, { email: 'admin@example.test', create_user: false });
    p.advance(15_000);
    finish(reply(200));
    await settle();
    assert.equal(p.byId('verification').hidden, false);
    assert.equal(p.form.elements.email.readOnly, true);
    assert.match(p.byId('notice').textContent, /验证码已发送/);
  } finally { p.dom.window.close(); }
});

test('ambiguous send failure permits entering an existing code or resending after cooldown', async () => {
  const p = await page([
    () => { throw new Error('timed out'); },
    () => reply(200),
  ]);
  try {
    // The browser throws a DOMException for an AbortSignal timeout.
    p.window.fetch = ((original) => async (url, options) => {
      try { return await original(url, options); }
      catch (error) {
        if (error.message === 'timed out') throw new p.window.DOMException('timed out', 'TimeoutError');
        throw error;
      }
    })(p.window.fetch);
    p.submit();
    await settle();
    assert.equal(p.byId('verification').hidden, false);
    assert.equal(p.form.elements.code.disabled, false);
    assert.match(p.byId('notice').textContent, /发送结果暂未确认/);
    p.byId('resend-code').click();
    await settle();
    assert.equal(p.requests.length, 1);
    p.advance(60_001);
    p.byId('resend-code').click();
    await settle();
    assert.equal(p.requests.length, 2);
    assert.match(p.byId('notice').textContent, /验证码已发送/);
  } finally { p.dom.window.close(); }
});

test('a received OTP can be entered after reloading without a second email', async () => {
  const p = await page([]);
  try {
    p.byId('use-code').click();
    assert.equal(p.byId('verification').hidden, false);
    assert.equal(p.requests.length, 0);
    p.form.elements.code.value = '123456';
    p.submit();
    await settle();
    assert.equal(p.byId('workspace').hidden, false);
    assert.deepEqual(p.requests.map(request => request.route), [
      '/auth/v1/verify', '/functions/v1/platform-moderation', '/functions/v1/platform-moderation',
    ]);
  } finally { p.dom.window.close(); }
});

test('an unconfirmed send followed by an expired code allows a new request', async () => {
  const p = await page([
    () => reply(503),
    () => reply(200),
  ], [() => reply(403, { error_code: 'otp_expired' })]);
  try {
    p.submit();
    await settle();
    assert.match(p.byId('notice').textContent, /发送结果暂未确认/);
    p.form.elements.code.value = '123456';
    p.submit();
    await settle();
    assert.match(p.byId('notice').textContent, /验证码错误或已失效/);
    assert.equal(p.byId('verification').hidden, false);
    p.advance(60_001);
    p.byId('resend-code').click();
    await settle();
    assert.equal(p.requests.filter(request => request.route === '/auth/v1/otp').length, 2);
    assert.match(p.byId('notice').textContent, /验证码已发送/);
  } finally { p.dom.window.close(); }
});

test('rate limiting preserves the code entry while a definite failure does not claim success', async () => {
  const limited = await page([() => reply(429, { error_code: 'over_email_send_rate_limit' })]);
  const rejected = await page([() => reply(400, { error_code: 'validation_failed' })]);
  try {
    limited.submit();
    rejected.submit();
    await settle();
    assert.equal(limited.byId('verification').hidden, false);
    assert.match(limited.byId('notice').textContent, /请求过于频繁/);
    assert.equal(rejected.byId('verification').hidden, true);
    assert.doesNotMatch(rejected.byId('notice').textContent, /验证码已发送/);
  } finally {
    limited.dom.window.close();
    rejected.dom.window.close();
  }
});


const testAdmin = '10000000-0000-4000-8000-000000000001';
const testTarget = '10000000-0000-4000-8000-000000000002';
const testPause = '10000000-0000-4000-8000-000000000003';
const testRevision = '10000000-0000-4000-8000-000000000004';
const testCase = '10000000-0000-4000-8000-000000000005';
const testTime = '2027-01-10T12:00:00Z';
function button(root, label) { return [...root.querySelectorAll('button')].find(b => b.textContent === label); }
async function signIn(p) {
  p.window.confirm = () => true;
  p.advance(Date.parse('2026-12-23T00:00:00Z') - 120_000);
  p.byId('use-code').click();p.form.elements.code.value = '123456';p.submit();await settle();
}

test('hold review queue renders deadlines without inferring review and sends coded CAS review', async () => {
  let hold = { target_id:testTarget,nickname:'合成待审账号',paused:true,pause_id:testPause,revision:testRevision,paused_at:testTime,
    first_review_due_at:testTime,first_reviewed_at:null,initial_decision_due_at:testTime,initial_decided_at:null,
    review_due:true,decision_due:true,appeal_disputed:false,appeal_conflict:false,history:[] };
  const p = await page([], [], body => {
    if(body.operation==='interaction_hold_list') return reply(200,{items:[hold]});
    if(body.operation==='interaction_hold_status') return reply(200,hold);
    if(body.operation==='interaction_hold_review') {
      hold={...hold,revision:'10000000-0000-4000-8000-000000000006',first_reviewed_at:testTime,first_reviewer:'复核管理员',last_reviewed_at:testTime,last_reviewer:'复核管理员',last_review_action:'review',last_review_reason:body.reason,next_review_due_at:testTime,review_due:false};
      return reply(200,hold);
    }
    throw new Error('Unexpected test moderation action');
  });
  try {
    await signIn(p);
    p.byId('holds-tab').click();await settle();
    assert.match(p.byId('hold-items').textContent,/复核已到期/);
    p.byId('hold-items').querySelector('button').click();await settle();
    const detail=p.byId('hold-detail');
    assert.match(detail.textContent,/尚无首次人工复核记录/);
    assert.match(detail.textContent,/初步决定/);
    assert.ok(button(detail,'记录初步决定：继续暂停'));
    const date=detail.querySelector('input[type="date"]');date.value=date.max;
    assert.equal(date.max,'2027-01-22');
    button(detail,'记录人工复核').click();await settle();
    const request=p.requests.find(r=>r.body.operation==='interaction_hold_review').body;
    assert.equal(request.expected_revision,testRevision);assert.equal(request.expected_pause_id,testPause);
    assert.equal(request.reason,'pending_verification');assert.equal(request.next_review_date,'2027-01-22');
    assert.match(request.action_id,/^[a-f0-9-]{36}$/i);
    assert.match(detail.textContent,/已记录首次人工复核/);
    assert.doesNotMatch(detail.textContent,/已记录初步决定/);
  } finally { p.dom.window.close(); }
});

test('support due filters, independent owner review and pending legal retention clear are visible', async () => {
  let item={id:testCase,kind:'appeal',state:'open',owner_id:testAdmin,can_review:true,version:1,received_at:testTime,first_reply_due_at:testTime,
    first_replied_at:testTime,materials_cleared_at:testTime,periodic_review_due_at:testTime,review_task:true,mail_enabled:false,events:[]};
  const p=await page([],[],body=>{
    if(body.operation==='case_list') return reply(200,{actor:testAdmin,admins:[{id:testAdmin,label:'复核管理员'}],items:[item]});
    if(body.operation==='case_detail') return reply(200,item);
    if(body.operation==='case_review') {item={...item,version:2,reviewed_at:testTime,reviewed_by:testAdmin,review_code:body.outcome,review_task:false};return reply(200,item);}
    if(body.operation==='case_retention_review') {item={...item,version:3,retention_state:'hold',retention_reason:body.outcome,retention_reviewed_at:testTime,retention_reviewed_by:testAdmin,retention_review_due_at:testTime};return reply(200,item);}
    throw new Error('Unexpected test support action');
  });
  try {
    await signIn(p);p.byId('support-tab').click();await settle();
    const filter=p.byId('support-filter');filter.value='review_due';filter.dispatchEvent(new p.window.Event('change'));await settle();
    assert.equal(p.requests.filter(r=>r.body.operation==='case_list').at(-1).body.kind,'review_due');
    p.byId('support-items').querySelector('button').click();await settle();
    let detail=p.byId('support-detail');assert.match(detail.textContent,/尚无人工周期复核记录/);
    let date=detail.querySelector('input[type="date"]');date.value=date.max;
    button(detail,'记录人工复核').click();await settle();
    const review=p.requests.find(r=>r.body.operation==='case_review').body;
    assert.equal(review.version,1);assert.equal(review.outcome,'in_progress');assert.equal(review.next_review_date,'2027-01-22');
    item={...item,state:'closed',closed_at:testTime,retention_expires_at:'2027-07-10T12:00:00Z',retention_state:'pending',retention_approved:false,cleanup_complete:true,mail_cleared_at:testTime,periodic_review_due_at:null};
    filter.value='retention_due';filter.dispatchEvent(new p.window.Event('change'));await settle();
    p.byId('support-items').querySelector('button').click();await settle();
    detail=p.byId('support-detail');assert.match(detail.textContent,/自动清理尚待规则专业批准/);assert.equal(button(detail,'确认无额外保留理由'),undefined);
    date=detail.querySelector('input[type="date"]');date.value=date.max;button(detail,'记录继续保留').click();await settle();
    const retention=p.requests.find(r=>r.body.operation==='case_retention_review').body;
    assert.equal(retention.retention,'hold');assert.equal(retention.outcome,'uncertain');assert.equal(retention.next_review_date,'2027-01-22');
    item={...item,state:'open',owner_id:null,can_review:false,independent_reviewer_available:false,periodic_review_due_at:testTime};
    filter.value='review_due';filter.dispatchEvent(new p.window.Event('change'));await settle();
    p.byId('support-items').querySelector('button').click();await settle();
    assert.match(p.byId('support-detail').textContent,/暂无未参与原处置的可用管理员/);
    assert.equal(button(p.byId('support-detail'),'认领'),undefined);
  } finally { p.dom.window.close(); }
});

test('unpaused hold lookup sends the actual opaque state revision before starting a pause', async () => {
  let hold={target_id:testTarget,nickname:'待核对账号',paused:false,pause_id:null,revision:testRevision,can_pause:true,history:[]};
  const p=await page([],[],body=>{
    if(body.operation==='interaction_hold_list') return reply(200,{items:[]});
    if(body.operation==='interaction_hold_status') return reply(200,hold);
    if(body.operation==='interaction_hold_pause') {
      hold={...hold,paused:true,can_pause:false,pause_id:testPause,revision:'10000000-0000-4000-8000-000000000006',paused_at:testTime,first_review_due_at:testTime,initial_decision_due_at:testTime};
      return reply(200,hold);
    }
    throw new Error('Unexpected moderation action');
  });
  try {
    await signIn(p);p.byId('holds-tab').click();await settle();
    const form=p.byId('hold-lookup');form.elements.target.value=testTarget;
    form.dispatchEvent(new p.window.Event('submit',{bubbles:true,cancelable:true}));await settle();
    button(p.byId('hold-detail'),'暂停互动').click();await settle();
    const request=p.requests.find(r=>r.body.operation==='interaction_hold_pause').body;
    assert.equal(request.expected_revision,testRevision);assert.equal(request.expected_pause_id,null);
    assert.match(request.action_id,/^[a-f0-9-]{36}$/i);
  } finally {p.dom.window.close();}
});

test('registration and reply bind the same full Message-ID without truncating pasted input', async () => {
  const item = { id: testCase, kind: 'privacy_deletion', state: 'open', owner_id: testAdmin, can_review: true,
    version: 1, received_at: testTime, first_reply_due_at: testTime, mail_pending: 'first', mail_enabled: true, events: [] };
  const p = await page([], [], body => {
    if (body.operation === 'case_list') return reply(200, { actor: testAdmin, admins: [], items: [item] });
    return reply(200, item);
  });
  try {
    await signIn(p);
    p.byId('support-tab').click();
    await settle();
    const id = 'x'.repeat(510) + '@y';
    const form = p.byId('support-register');
    const submit = node => node.dispatchEvent(new p.window.Event('submit', { cancelable: true }));
    const calls = op => p.requests.filter(r => r.body.operation === op);
    p.window.TextEncoder = TextEncoder;
    const { createHash } = require('node:crypto');
    Object.defineProperty(p.window.crypto, 'subtle', { value: {
      digest: async (_, bytes) => createHash('sha256').update(bytes).digest(),
    } });
    form.elements.kind.value = item.kind;
    form.elements.received.value = '2026-12-23T12:00';
    form.elements.recipient.value = 'user@EXAMPLE.TEST';
    for (const bad of [id + 'z', '非ASCII@y', 'a@b@c']) {
      form.elements.message_id.value = bad;
      submit(form);
      await settle();
    }
    assert.equal(calls('case_register').length, 0);
    form.elements.message_id.value = '<' + id + '>';
    submit(form);
    await settle();
    assert.equal(calls('case_register')[0].body.message_hash, createHash('sha256').update(id).digest('hex'));
    const registration = calls('case_register')[0].body;
    assert.equal(registration.reply_binding, createHash('sha256').update('reply-v1\n' + id + '\nuser@example.test').digest('hex'));
    assert.doesNotMatch(JSON.stringify(registration), /user@|example\.test/i);
    p.byId('support-items').querySelector('button').click();
    await settle();
    const send = p.byId('support-detail').querySelector('.support-reply');
    send.elements.recipient.value = 'user@example.test';
    send.elements.subject.value = 'test';
    send.elements.text.value = 'reply';
    send.elements.message_id.value = id + 'z';
    submit(send);
    await settle();
    assert.equal(calls('case_mail_send').length, 0);
    send.elements.message_id.value = '<' + id + '>';
    submit(send);
    await settle();
    assert.equal(calls('case_mail_send')[0].body.message_id, id);
  } finally { p.dom.window.close(); }
});

for (const [kind, code, label] of [
  ['privacy_deletion', 'unable_to_process', '请求无法处理'],
  ['appeal', 'change_proposed', '建议调整原处置'],
]) test('retry preserves the reserved closure result and never guesses missing data: ' + kind, async () => {
  let item = { id: testCase, kind, state: 'open', owner_id: testAdmin, can_review: true,
    version: 1, received_at: testTime, first_reply_due_at: testTime, mail_pending: 'close', mail_pending_outcome: code, reply_bound: true, mail_enabled: true, events: [] };
  const p = await page([], [], body => {
    if (body.operation === 'case_list') return reply(200, { actor: testAdmin, admins: [], items: [item] });
    return reply(200, item);
  });
  try {
    await signIn(p);
    p.byId('support-tab').click();
    await settle();
    const submit = node => node.dispatchEvent(new p.window.Event('submit', { cancelable: true }));
    const calls = op => p.requests.filter(r => r.body.operation === op);
    p.byId('support-items').querySelector('button').click();
    await settle();
    const send = p.byId('support-detail').querySelector('.support-reply');
    const detail = p.byId('support-detail');
    assert.ok(send);
    assert.ok(detail.textContent.includes('原结案处理结果（重试时锁定）：' + label));
    assert.equal([...detail.querySelectorAll('label')].some(row => row.textContent.startsWith('处理结果') && row.querySelector('select')), false);
    send.elements.recipient.value = 'user@example.test';
    send.elements.message_id.value = 'intake@example.test';
    send.elements.subject.value = 'test';
    send.elements.text.value = 'reply';
    submit(send);
    await settle();
    const attempts = calls('case_mail_send');
    assert.equal(attempts.length, 1);
    assert.equal(attempts[0].body.kind, 'close');
    assert.equal(attempts[0].body.outcome, code);
    for (const missing of [undefined, 'in_progress', kind === 'appeal' ? 'processed' : 'original_upheld']) {
      item = { ...item, mail_pending_outcome: missing };
      p.byId('support-items').querySelector('button').click();
      await settle();
      assert.equal(detail.querySelector('.support-reply'), null);
      assert.match(detail.textContent, /已暂停重试/);
      assert.ok(button(detail, '确认邮件已发送'));
    }
  } finally { p.dom.window.close(); }
});

test('an uncertain initial close keeps the original choice and unsaved reply until verification', async () => {
  const kind = 'privacy_deletion';
  const item = { id: testCase, kind, state: 'open', owner_id: testAdmin, can_review: true,
    version: 1, received_at: testTime, first_reply_due_at: testTime, first_replied_at: testTime, periodic_review_due_at: testTime, materials_cleared_at: testTime, reply_bound: true, mail_enabled: true, events: [] };
  const p = await page([], [], body => {
    if (body.operation === 'case_list') return reply(200, { actor: testAdmin, admins: [{ id: testAdmin, label: '负责人' }], items: [item] });
    if (body.operation === 'case_mail_send') return reply(502, { error: 'case_mail_unconfirmed' });
    return reply(200, item);
  });
  try {
    await signIn(p);
    p.byId('support-tab').click();
    await settle();
    const submit = node => node.dispatchEvent(new p.window.Event('submit', { cancelable: true }));
    const calls = op => p.requests.filter(r => r.body.operation === op);
    p.byId('support-items').querySelector('button').click();
    await settle();
    const send = p.byId('support-detail').querySelector('.support-reply');
    const decision = [...send.parentElement.querySelectorAll('label')].find(entry => entry.textContent.startsWith('处理结果')).querySelector('select');
    decision.value = 'unable_to_process';
    send.elements.recipient.value = 'user@example.test';
    send.elements.message_id.value = 'intake@example.test';
    send.elements.subject.value = 'test';
    send.elements.text.value = 'reply';
    submit(send);
    await settle();
    const attempts = calls('case_mail_send');
    assert.equal(attempts.length, 1);
    assert.equal(attempts[0].body.outcome, 'unable_to_process');
    assert.equal(decision.disabled, true);
    assert.equal(send.elements.text.value, 'reply');
    assert.equal(decision.value, 'unable_to_process');
  } finally { p.dom.window.close(); }
});

test('independent owned appeal requires confirmed thread and a separately authorized effect before a fixed success notice', async () => {
  const actionId = '20000000-0000-4000-8000-000000000001';
  const requestRevision = '20000000-0000-4000-8000-000000000002';
  let item = { id: testCase, kind: 'appeal', state: 'open', owner_id: testAdmin, can_review: true,
    version: 7, received_at: testTime, first_reply_due_at: testTime, first_replied_at: testTime,
    periodic_review_due_at: testTime, materials_cleared_at: testTime, reply_bound: true, mail_enabled: true, events: [],
    original_action: actionId, ban_review: { action_id: actionId, action_at: testTime, revision: requestRevision, status: 'active' } };
  const p = await page([], [], body => {
    if (body.operation === 'case_list') return reply(200, { actor: testAdmin, admins: [{ id: testAdmin, label: '独立复核人' }], items: [item] });
    if (body.operation === 'case_detail') return reply(200, item);
    if (body.operation === 'case_close_history') {
      item = { ...item, state: 'closed', version: item.version + 1, closed_at: testTime, retention_expires_at: testTime,
        outcome: 'ban_lifted_history' };
      return reply(200, item);
    }
    if (body.operation === 'case_unban') {
      item = { ...item, version: 8, ban_review: { ...item.ban_review, status: 'lifted', revision: null,
        receipt_id: body.request_id, applied_at: testTime, reason: body.reason_code } };
      return reply(200, item);
    }
    if (body.operation === 'case_mail_send') return reply(502,{error:'case_mail_unconfirmed'});
    throw new Error('Unexpected synthetic appeal operation');
  });
  try {
    await signIn(p); p.byId('support-tab').click(); await settle();
    p.byId('support-items').querySelector('button').click(); await settle();
    const detail = p.byId('support-detail');
    const unban = button(detail, '解除本案原账号封禁');
    assert.ok(unban);
    assert.equal(detail.querySelector('option[value="ban_lifted"]'), null);
    const findInput = (label) => [...detail.querySelectorAll('label')].find(f => f.textContent.includes(label)).querySelector('input,select');
    findInput('核对首封来信的回信地址').value = 'owner@example.test';
    findInput('核对首封来信的 Message-ID').value = '<case@example.test>';
    findInput('解除封禁理由').value = 'evidence_overturned';
    unban.click(); await settle();
    assert.equal(p.requests.filter(r => r.body.operation === 'case_unban').length, 0);
    findInput('已通过受控流程独立核实账号归属').checked = true;
    unban.click(); await settle();
    const action = p.requests.find(r => r.body.operation === 'case_unban').body;
    assert.equal(action.version,7);
    assert.equal(action.expected_ban_revision,requestRevision);assert.equal(action.original_action,actionId);
    assert.equal(action.identity_checked,true);assert.equal(action.reason_code,'evidence_overturned');
    assert.equal(action.message_id,'case@example.test');assert.equal(action.recipient,'owner@example.test');
    assert.match(action.request_id,/^[a-f0-9-]{36}$/i);assert.equal(action.target_id,undefined);
    assert.equal(p.requests.filter(r=>r.body.operation==='case_mail_send').length,0);
    assert.equal(button(detail,'解除本案原账号封禁'),undefined);
    assert.equal(detail.querySelectorAll('option[value="ban_lifted"]').length,1);
    const send = detail.querySelector('.support-reply');
    assert.equal(send.querySelector('textarea'),null);
    assert.equal(send.elements.subject,undefined);
    send.elements.recipient.value='owner@example.test';send.elements.message_id.value='case@example.test';
    send.dispatchEvent(new p.window.Event('submit',{bubbles:true,cancelable:true}));await settle();
    const reservation = p.requests.find(r=>r.body.operation==='case_mail_send').body;
    assert.equal(reservation.outcome,'ban_lifted');assert.equal(reservation.text,undefined);assert.equal(reservation.subject,undefined);
    item={...item,mail_pending:'close',mail_pending_outcome:'ban_lifted',ban_review:{...item.ban_review,status:'superseded'}};
    p.byId('support-items').querySelector('button').click();await settle();
    assert.equal(detail.querySelector('.support-reply'),null);
    assert.ok(button(detail,'确认邮件已发送'));
    assert.match(detail.textContent,/不能再次解除或重发成功通知/);
    const historical = () => button(detail, '登记历史告知并结案');
    assert.equal(historical(),undefined);
    item={...item,version:10,mail_pending:null,mail_enabled:false,ban_review:{...item.ban_review,applied_at:"2027-01-10T12:17:03.123456Z"}};
    p.byId('support-items').querySelector('button').click();await settle();
    assert.ok(historical());
    assert.equal(button(detail,'记录结案'),undefined);
    findInput('原线程绑定的回信地址').value='owner@example.test';
    findInput('首封来信 Message-ID').value='<case@example.test>';
    findInput('已发通知的 Message-ID').value='<notice@example.test>';
    findInput('已发通知的实际发送时间').value='2027-01-10T20:17:03';
    const submissions = () => p.requests.filter(r=>r.body.operation==='case_close_history');
    historical().click();await settle();
    assert.equal(submissions().length,0);
    findInput('已独立核对原封禁').checked=true;
    assert.match(detail.textContent,/同秒先后不明/);
    historical().click();await settle();
    assert.equal(submissions().length,0);
    findInput('已发通知的实际发送时间').value='2027-01-10T20:17:03.123';
    historical().click();await settle();
    assert.equal(submissions().length,0);
    findInput('已发通知的实际发送时间').value='2027-01-10T20:17:03.124';
    historical().click();await settle();
    assert.equal(submissions().length,1);
    const record=submissions()[0].body;
    assert.equal(record.sent_at,'2027-01-10T12:17:03.124Z');
    assert.equal(record.receipt_id,action.request_id);
    assert.equal(record.version,10);
    assert.equal(record.original_action,actionId);
    assert.equal(record.notice_checked,true);
    assert.equal(record.message_id,'case@example.test');
    assert.equal(record.sent_message_id,'notice@example.test');
    assert.equal(record.text,undefined);
    assert.equal(record.outcome,undefined);
    assert.equal(record.target_id,undefined);
    assert.equal(p.requests.filter(r=>r.body.operation==='case_mail_send').length,1);
    assert.equal(historical(),undefined);
  } finally {p.dom.window.close();}
});

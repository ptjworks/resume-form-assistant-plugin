const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');
const { webcrypto } = require('node:crypto');

const admin = path.join(__dirname, '../services/platform/admin');
const source = fs.readFileSync(path.join(admin, 'support-avatar.js'), 'utf8')
  .replace('export function supportAvatarPanel', 'function supportAvatarPanel');
const html = fs.readFileSync(path.join(admin, 'index.html'), 'utf8');
const support = fs.readFileSync(path.join(admin, 'support.js'), 'utf8')
  .replace('import { supportAvatarPanel } from "./support-avatar.js";', '')
  .replace('export function supportPanel', 'function supportPanel');
const synthetic = {
  id: '01111111-1111-4111-8111-111111111111', version: 3, owner_id: 'owner',
  kind: 'privacy_deletion', state: 'open', can_review: true, reply_bound: true,
  received_at: '2026-12-25T08:00:00.000Z', first_reply_due_at: '2027-01-05T08:00:00.000Z',
  materials_cleared_at: '2026-12-25T09:00:00.000Z',
};
const target = '02222222-2222-4222-8222-222222222222';
const avatar = '03333333-3333-4333-8333-333333333333';
const token = 'b'.repeat(64);
async function fixture(item = synthetic, status = 'preserved') {
  const dom = new JSDOM(html,{ runScripts:'outside-only', url:'https://isolated.example.test/' });
  const { window } = dom;
  Object.defineProperty(window, 'crypto', { value: webcrypto });
  const doc = window.document;
  const find = id => doc.getElementById(id);
  const requests = [], notices = [];
  const state = { confirm: false, failOnce: false, refreshFailure: false, complete: false };
  window.confirm = () => state.confirm;
  const moderate = async (operation,data) => {
    if(operation==='case_list') {
      if(state.refreshFailure)throw new Error('synthetic_connection_error');
      return {actor:'owner',admins:[{id:'owner',label:'操作员'}],items:[item]};
    }
    if(operation==='case_detail')return {...item,events:state.complete?[{action:'avatar_removed',happened_at:item.received_at,actor_id:'owner'}]:[]};
    requests.push({operation,...data});
    if(operation==='case_avatar_check')return {avatar_id:avatar,avatar_preset:null,state_token:token};
    if(operation==='case_avatar_remove'){
      if(state.failOnce){state.failOnce=false;throw new Error('synthetic_reply_lost');}
      state.complete=true;
      return {removed:true,storage:status,replayed:true};
    }
    throw new Error('Unexpected operation');
  };
  let last;
  const work = job => last = job().catch(error => notices.push(error.message));
  const mount = window.eval('(()=>{'+source+'\n'+support+'\nreturn supportPanel;})()');
  const controller = mount({moderate,work,announce:text=>notices.push(text)});
  await controller.load();
  find('support-items').querySelector('button').click();
  await last;
  const form = find('support-detail').querySelector('input[name=request_checked]')?.closest('form');
  function fill() {
    form.elements.recipient.value='synthetic@example.test';
    form.elements.message_id.value='<fixture@example.test>';
    form.elements.target.value=target;
  }
  return { dom, form, state, requests, notices, controller, doc, fill, run:()=>last,
    button:name=>Array.from(form.querySelectorAll('button')).find(button=>button.textContent===name) };
}

test('only the assigned reviewer of an open bound privacy case sees the narrowly scoped control', async ()=>{
  for (const change of [{owner_id:'peer'},{can_review:false},{state:'closed'},{reply_bound:false},
    {kind:'appeal'},{reply_reserved:true},{mail_pending:'first'}]) {
    const f=await fixture({...synthetic,...change});
    try { assert.equal(f.form,undefined); assert.equal(f.requests.length,0); } finally { f.dom.window.close(); }
  }
});

test('cleared materials do not require retaining identity documents; check and remove are independent, current and explicit',async ()=>{
  const f=await fixture();
  try {
    const {form,requests,state,dom}=f;
    const execute=f.button('仅移除该头像');
    const check=f.button('核对当前封禁账号头像');
    f.fill();
    assert.equal(execute.hidden,true);
    assert.equal(form.elements.identity_checked.checked,false);
    assert.equal(form.elements.request_checked.checked,false);
    form.elements.identity_checked.click();
    form.dispatchEvent(new dom.window.Event('submit',{cancelable:true}));
    await f.run();
    assert.equal(requests.length,0);
    form.elements.request_checked.click();
    check.click(); await f.run();
    assert.equal(requests[0].operation,'case_avatar_check');
    assert.equal(requests[0].message_id,'fixture@example.test');
    assert.equal(requests[0].version,synthetic.version);
    assert.equal(execute.hidden,false);
    execute.click(); await f.run();
    assert.equal(requests.length,1);
    form.elements.target.dispatchEvent(new dom.window.Event('input',{bubbles:true}));
    assert.equal(execute.hidden,true);
    state.confirm=true;
    execute.click(); await f.run(); assert.equal(requests.length,1);
    check.click(); await f.run();
    state.failOnce=true;
    execute.click(); await f.run();
    execute.click(); await f.run();
    assert.deepEqual(requests[2],requests[3]);
    assert.equal(requests[2].expected_image,avatar);
    assert.equal(requests[2].expected_preset,null);
    assert.equal(requests[2].expected_state,token);
    assert.match(requests[2].request_id,/^[a-f0-9-]{36}$/);
    assert.equal(requests[2].target,target);
    assert.equal(requests[2].request_checked,true);
    assert.equal(requests[2].identity_checked,true);
    assert.equal(form.elements.recipient.value,'');
    assert.equal(form.elements.message_id.value,'');
    assert.equal(form.elements.target.value,'');
    assert.equal(dom.window.localStorage.length,0);
    assert.equal(dom.window.sessionStorage.length,0);
    assert.equal(f.doc.querySelector('[name=request_checked]'),null);
    assert.match(f.notices.at(-1),/审核证据保护/);
    assert.match(f.notices.at(-1),/封禁及其他限制维持原状/);
  } finally { f.dom.window.close(); }
});

test('pending file cleanup is never announced as completed, including a failed panel refresh',async ()=>{
  const f=await fixture(synthetic,'pending');
  try {
    f.fill();
    f.form.elements.identity_checked.click();
    f.form.elements.request_checked.click();
    f.button('核对当前封禁账号头像').click();await f.run();
    f.state.confirm=true;f.state.refreshFailure=true;
    f.button('仅移除该头像').click();await f.run();
    assert.match(f.notices.at(-1),/文件清理待重试/);
    assert.match(f.notices.at(-1),/案件刷新失败/);
    assert.equal(f.form.elements.recipient.value,'');
  } finally { f.dom.window.close(); }
});

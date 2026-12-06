// Runs only in extension-owned pages. No inline handlers, HTML from reports or secrets.
// Two independent features share this file: 自动错误报告 (off until the user agrees, then set on
// the status page) and 手动反馈问题 (a draft previewed and confirmed in the side panel only).
// Neither changes the other.
(() => {
  const noticeRoot = document.getElementById('feedback-notice-root');
  const autoRoot = document.getElementById('feedback-auto-root');
  const manualRoot = document.getElementById('feedback-manual-root');
  // The side panel gives the preview a panel of its own over the 填写 page (#261); without
  // that mount point the preview stays inside the form, as before.
  const previewRoot = manualRoot && document.getElementById('feedback-preview-root');
  if (!autoRoot) return;
  const core = self.ResumeProFeedback;
  const send = async data => { try { return await chrome.runtime.sendMessage(data); } catch { return { ok: false, reason: 'unavailable' }; } };
  // The side panel shows the preference as one line plus the choice of its own while the user has
  // not chosen. The status page owns the switch and unfolds the same explanation inside its card.
  const compact = autoRoot.dataset.variant === 'compact';
  const BUG = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="8" width="10" height="12" rx="5"/><path d="M9.5 8a2.5 2.5 0 0 1 5 0M12 12v5M3 13h4M17 13h4M4 7l3 2M20 7l-3 2M4 19l3-2M20 19l-3-2"/></svg>';
  const explanation = `
      <p class="feedback-note" id="feedback-renewed" hidden>报告内容有更新，需要重新选择。</p>
      <p>我们在用户群和社交平台上收到过不少反馈，但很多只有一句「填不上」「用不了」，看不出是哪个网站、卡在哪一步，很难找到原因。开启自动错误报告后，插件出错、一键填写有字段没填上、AI 请求失败，或者你的资料里有、AI 却没匹配上的字段有 3 项以上时，会把当时的技术情况发给我们，帮我们更快找到问题、把它修好。</p>
      <p class="feedback-note">报告分两部分。第一部分只有技术信息：错误类型、出错的代码位置（代码异常只带出错时读的是哪个属性，不带原文）、插件版本和构建标识、安装方式（如商店安装、手动加载）、系统、发送时间和一个随机生成的安装编号。网页上出的问题还会带上网站域名和这次填写的统计，比如页面路径（其中的编号会去掉）、从哪里开始填写、网页当时是否在前台、字段和控件的数量与类型、没填上的字段属于哪一类（如学校、出生日期）、是哪种控件（下拉、级联、日期、联想输入等，能不能搜索、选项是不是从后台加载、单选还是多选、组件库的大版本）、没填上的下拉框有没有弹出、里面有没有选项、点开后多久弹出、一共等了多久、最后是否还在加载、没写上的输入框后来是空的还是被改了、写入后有没有冒出建议框或别的弹层、没填上的字段各是什么原因、AI 没匹配上的字段各是哪一类和你的资料里有没有这一类、填上了多少、用时、AI 用的模型档位和多久开始回复、卡在哪一步。还会带 AI 分了几次请求、有没有提前停下、本站配方有没有用上；一键填写没填全、接着用深度分析时，报告等深度分析结束再发，带上它补填了几项、控件兜底试了几项和没成功的原因。这一部分不包含你的简历、填写的内容、页面上的文字、完整网址、Cookie 或密钥。</p>
      <p class="feedback-note">第二部分只用于我们排查问题，不公开：没填上和 AI 没匹配上的字段的题目原文、所在分组的标题、页面上的选项列表（级联选择只看第一列，插件输入过搜索词之后的列表不收，插件这次已经选过别的下拉、或填过学校和专业这类框之后才点开的列表和地区下拉也不收），出错字段附近的页面结构，以及代码异常的原文（中文、引号里的内容和长数字都换掉，只留英文的报错文字）。发送前会把手机号、邮箱、证件号、网址、凭据和你资料里有的文字换掉，密码、验证码一类的输入框整个跳过。不包含你填写的内容，也不标出插件想选的是哪一项。</p>
      <p class="feedback-note">报告发到我们在 Cloudflare 上的数据中转服务，存放在境外，最多保存 90 天，到期自动删除。第一部分里的网站域名和填写统计可能会公开在网申快填的 GitHub 项目里，方便复现问题，公开的内容会长期保留；第二部分和安装编号不会公开。</p>
      <p class="feedback-note">你同意后才开始发送，同意前出的错不会补发。可以随时关闭，关闭后停止发送并删除安装编号，不影响填写。插件和桌面程序分开设置。</p>
      <p class="feedback-note">遇到问题也可以在${compact ? '' : '侧栏的'}「手动反馈问题」里自己写，预览确认后才会发送。开启了自动错误报告时，附上的诊断和自动报告一样有两部分，预览里都能看到。附上的诊断还可能有最近一次保存岗位的过程：公司和岗位从哪里读到、有没有用 AI 识别、最后是否保存，不含公司和岗位名。</p>`;
  if (compact && noticeRoot) noticeRoot.innerHTML = `
    <section class="feedback-card feedback-notice" id="feedback-consent" hidden aria-labelledby="feedback-notice-title">
      <h2 id="feedback-notice-title">帮我们改进网申快填</h2>${explanation}
      <p class="feedback-note">以后可以到「插件状态」更改。</p>
      <div class="feedback-actions">
        <button type="button" id="feedback-enable">同意并开启</button>
        <button type="button" id="feedback-decline">暂不开启</button>
      </div>
    </section>`;
  autoRoot.innerHTML = compact ? `
    <div class="feedback-auto-line">
      <span id="feedback-auto-state">插件错误报告：正在读取…</span>
      <button type="button" id="feedback-retry" class="feedback-link" hidden>重新读取设置</button>
      <p id="feedback-auto-status" role="status" aria-live="polite"></p>
    </div>` : `
    <section class="feedback-card feedback-auto" aria-labelledby="feedback-auto-title">
      <div class="feedback-auto-head">
        <span class="card-icon" aria-hidden="true">${BUG}</span>
        <div class="feedback-auto-heading">
          <h2 id="feedback-auto-title">插件自动错误报告</h2>
          <p class="feedback-sub">开启后，出错时只发送去掉个人信息的技术诊断</p>
        </div>
        <label class="feedback-switch"><input type="checkbox" id="feedback-toggle" disabled>开启插件自动错误报告</label>
      </div>
      <p id="feedback-auto-state" class="feedback-state">正在读取设置…</p>
      <p class="feedback-note feedback-box">这个开关只管理插件。关闭后删除插件错误报告编号，不影响侧栏里的「手动反馈问题」；桌面错误报告需在桌面设置中单独管理。</p>
      <div class="feedback-actions feedback-actions--end">
        <button type="button" id="feedback-about" aria-expanded="false" aria-controls="feedback-details" hidden>查看完整说明</button>
        <button type="button" id="feedback-retry" hidden>重新读取设置</button>
      </div>
      <div id="feedback-details" class="feedback-details" role="region" aria-label="完整说明" hidden>${explanation}
        <p class="feedback-note" id="feedback-details-hint"></p>
        <div class="feedback-actions">
          <button type="button" id="feedback-enable" hidden>同意并开启</button>
          <button type="button" id="feedback-decline" hidden>暂不开启</button>
        </div>
      </div>
      <p id="feedback-auto-status" role="status" aria-live="polite"></p>
    </section>`;
  if (manualRoot) manualRoot.innerHTML = `
    <section class="feedback-card feedback-manual" aria-labelledby="feedback-manual-title">
      <div class="feedback-head">
        <span class="feedback-head__title">${BUG}<h2 id="feedback-manual-title">反馈问题</h2></span>
        <button type="button" id="feedback-expand" aria-expanded="false" aria-controls="feedback-form">展开</button>
      </div>
      <p id="feedback-summary" class="feedback-summary" role="status" aria-live="polite"></p>
      <form id="feedback-form" hidden>
        <label for="feedback-description">问题描述（请勿填写姓名、简历、账号或密钥）</label>
        <textarea id="feedback-description" maxlength="1400" rows="4"></textarea>
        <label><input type="checkbox" id="feedback-attach" checked>附上最近一次的填写和保存岗位诊断</label>
        <p class="feedback-note">只有点「确认发送」才会发送。报告发到我们在 Cloudflare 上的数据中转服务，存放在境外，最多保存 90 天；除了预览里写明不公开的部分，可能会公开在网申快填的 GitHub 项目里，公开的内容会长期保留。发送前请核对下方全部内容。</p>
        <button type="button" id="feedback-preview-button">预览将发送的内容</button>${previewRoot ? '' : `
        <pre id="feedback-preview" tabindex="0" hidden></pre>
        <button type="submit" id="feedback-send" class="feedback-primary" disabled>确认发送</button>`}
        <p id="feedback-status" role="status" aria-live="polite"></p>
      </form>
    </section>`;
  if (previewRoot) previewRoot.innerHTML = `
    <section class="task-panel feedback-preview-panel" id="feedback-preview-panel" role="region" aria-labelledby="feedback-preview-title" hidden>
      <header class="task-head">
        <span class="task-icon" aria-hidden="true"><svg class="icon" viewBox="0 0 24 24"><path d="M4 5h16v11H8l-4 4z"/><path d="M8 9h8M8 12h5"/></svg></span>
        <div class="task-heading">
          <h2 id="feedback-preview-title" tabindex="-1">预览将发送的内容</h2>
          <p>去掉个人信息后实际发送的全部内容</p>
        </div>
        <button type="button" class="task-exit" id="feedback-preview-exit">返回修改</button>
      </header>
      <div class="task-body feedback-preview-body">
        <p id="feedback-preview-note" class="feedback-note" role="status" aria-live="polite"></p>
        <pre id="feedback-preview" tabindex="0" aria-label="将发送的内容" hidden></pre>
        <div class="task-foot">
          <button type="submit" form="feedback-form" id="feedback-send" class="feedback-primary" disabled>确认发送</button>
          <button type="button" id="feedback-back">返回修改</button>
        </div>
      </div>
    </section>`;
  const $ = id => document.getElementById(`feedback-${id}`);

  // ---- 自动错误报告 and the explanation of both features ----
  let settings = {};
  let aboutOpen = false;
  let savingConsent = false;
  const autoStatus = text => { $('auto-status').textContent = text; };
  function renderConsent(result = settings) {
    settings = result;
    const known = typeof result.consent === 'boolean' && typeof result.decided === 'boolean';
    // Not chosen yet: nothing is sent, and the choice stays on screen until the user makes one.
    const undecided = known && !result.decided;
    // Agreed under an older notice (#301): say why the choice is back.
    if ($('renewed')) $('renewed').hidden = !(undecided && result.renewed === true);
    if (compact) {
      // Side panel: the choice only. Re-reading and changing the setting happen on the status page.
      if ($('consent')) { $('consent').hidden = !undecided; noticeRoot.hidden = !undecided; }
    } else {
      // Status page: the explanation unfolds inside the card. While undecided it stays open with the
      // two choices; afterwards 「查看完整说明」 / 「收起说明」 toggles it.
      const open = undecided || aboutOpen;
      $('details').hidden = !open;
      // Hidden until the settings are known, so an early click cannot render a failure state.
      $('about').hidden = undecided || !known;
      $('about').textContent = open ? '收起说明' : '查看完整说明';
      $('about').setAttribute('aria-expanded', String(open));
      $('enable').hidden = !undecided; $('decline').hidden = !undecided;
      $('details-hint').textContent = undecided
        ? '以后也可以用上方的「开启插件自动错误报告」更改。'
        : '如需开启或关闭，勾选或取消勾选上方「开启插件自动错误报告」即可。';
      $('toggle').checked = result.consent === true; $('toggle').disabled = !known || savingConsent;
    }
    const state = !known ? '无法读取设置' : undecided ? '未开启' : result.consent ? '已开启' : '已关闭';
    $('auto-state').dataset.tone = !known ? 'unknown' : result.consent === true ? 'on' : 'off';
    $('auto-state').textContent = compact ? `插件错误报告：${state}`
      : !known ? '无法读取设置。' : undecided ? '未开启：你选择之前不会自动发送任何报告。'
      : result.consent ? '已开启：插件出错、字段没填上或 AI 请求失败时，会自动发送脱敏诊断。' : '已关闭：不会自动发送任何报告。';
    $('retry').hidden = known;
    if (!known) autoStatus('无法读取反馈设置，请重新读取。');
  }
  const controls = () => ['enable', 'decline', 'toggle'].map($).filter(Boolean);
  async function consent(enabled) {
    if (savingConsent) return;
    savingConsent = true;
    controls().forEach(control => { control.disabled = true; });
    const result = await send({ type: 'FEEDBACK_CONSENT', enabled });
    savingConsent = false;
    controls().forEach(control => { control.disabled = false; });
    const saved = typeof result.consent === 'boolean' && typeof result.decided === 'boolean';
    // A failed save changes nothing, so the choice (or the switch's last saved state) stays as it was.
    renderConsent(saved ? result : settings);
    autoStatus(!saved ? '设置未保存，请重试。'
      : result.consent ? '已开启自动错误报告，谢谢。' : '自动错误报告没有开启，不会自动发送任何报告。手动反馈问题不受影响。');
  }
  const refresh = () => send({ type: 'FEEDBACK_STATUS' }).then(renderConsent);
  $('retry').onclick = refresh;
  if ($('enable')) $('enable').onclick = () => { aboutOpen = false; consent(true); };
  if ($('decline')) $('decline').onclick = () => { aboutOpen = false; consent(false); };
  if ($('toggle')) $('toggle').onchange = () => {
    // Choosing with the switch while undecided: keep the explanation open, it is being read.
    if (settings.decided === false) aboutOpen = true;
    consent($('toggle').checked);
  };
  if ($('about')) $('about').onclick = () => { aboutOpen = !aboutOpen; renderConsent(); };

  // ---- 手动反馈问题 (side panel only) ----
  if (manualRoot) {
    let token = null;
    let previewTabId;
    let revision = 0;
    let busy = false;
    let preparing = false;
    let coolUntil = 0;
    let expanded = false;
    let message = '';
    let sent = false; // The compact 发送成功 line is kept only until a new draft is opened.
    // Only in the side panel's own preview panel: opening it covers the 填写 page; closing it
    // goes back to the form. Nothing is sent or dropped by opening or closing it.
    const panel = $('preview-panel');
    const home = document.getElementById('fill-home');
    // Focus moves only when it was in the preview: closing it then lands on a control the user
    // can reach (the side panel's flow, if one is in front; otherwise `focus`). A preview that
    // closes on its own while the user is elsewhere leaves their focus where it is.
    function showPanel(open, focus) {
      if (!panel) return;
      const hadFocus = panel.contains(document.activeElement);
      panel.hidden = !open;
      const task = document.getElementById('task-panel');
      const taskOpen = Boolean(task) && task.hidden === false;
      if (home) home.inert = open || taskOpen;
      if (open) $('preview-title')?.focus?.();
      else if (hadFocus) (taskOpen ? document.getElementById('task-title') : focus)?.focus?.();
    }
    function renderManual() {
      $('form').hidden = !expanded;
      $('expand').textContent = expanded ? '收起' : '展开';
      $('expand').setAttribute('aria-expanded', String(expanded));
      const draft = $('description').value.trim() !== '' || !$('preview').hidden;
      $('summary').hidden = expanded;
      $('summary').textContent = expanded ? '' : message || (draft ? '草稿已保留，展开后可继续编辑。' : '填写描述，预览确认后发送。');
      const panelOpen = Boolean(panel) && !panel.hidden;
      $('status').textContent = expanded && !panelOpen ? message : '';
      if (panel) $('preview-note').textContent = panelOpen ? message : '';
    }
    const status = text => { message = text; sent = false; renderManual(); };
    const invalidate = (focus = $('preview-button')) => {
      const shown = !$('preview').hidden;
      revision++; token = null; previewTabId = undefined;
      $('send').disabled = true; $('preview').hidden = true; $('preview').textContent = '';
      if (shown) showPanel(false, focus);
      return shown;
    };
    // Folding never clears the draft and never cancels a send that is already on its way.
    $('expand').onclick = () => {
      expanded = !expanded;
      if (expanded && sent) { message = ''; sent = false; }
      renderManual();
      if (expanded && !busy) $('description').focus();
    };
    $('description').oninput = () => invalidate();
    $('attach').onchange = () => invalidate();
    // A preview that leaves the screen because the page changed says so; the draft stays.
    const pageChanged = () => { if (invalidate() && panel) status('当前网页已变化，刚才的预览已失效。草稿已保留，请重新预览。'); };
    chrome.tabs?.onActivated?.addListener(() => { if ($('attach').checked) pageChanged(); });
    chrome.tabs?.onUpdated?.addListener((id, change) => { if (id === previewTabId && (change.url || change.status === 'loading')) pageChanged(); });
    const back = () => { if (!busy) { invalidate(); status('预览已关闭，草稿已保留。修改后请重新预览。'); } };
    if (panel) { $('back').onclick = back; $('preview-exit').onclick = back; }
    $('preview-button').onclick = async () => {
      if (busy || preparing) return;
      preparing = true; $('preview-button').disabled = true;
      invalidate(); const current = revision;
      let diagnostics = ''; let hidden = ''; let tabId;
      try {
        if ($('attach').checked) {
          const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
          if (current !== revision) return;
          tabId = tab?.id;
          previewTabId = tabId;
          if (Number.isInteger(tabId)) {
            const page = await chrome.tabs.sendMessage(tabId, { type: 'RESUME_PANEL_STATUS' }).catch(() => null);
            // The v1 block (#215), not the sidebar's human-readable text; the worker filters it again.
            // Manual feedback may also carry the job flow's [岗位] (#301): the user sees it in the preview.
            diagnostics = core.diagnostics(page?.diagnosticsReport || '', { manual: true });
            // #497 同一次填写的私有诊断。后台只在同意过第 3 版说明时带上，带上的会显示在预览里。
            hidden = typeof page?.privateReport === 'string' ? page.privateReport : '';
          }
        }
        const result = await send({ type: 'FEEDBACK_PREVIEW', description: $('description').value, diagnostics, private: hidden, tabId });
        if (current !== revision) return;
        if (!result.ok) { status('无法准备反馈，请重试。'); return; }
        token = result.token;
        // 私有诊断（#497）单独列在后面，原样显示，不放进 JSON 里转义。
        const { private_diagnostics: kept, ...shown } = result.payload || {};
        $('preview').textContent = JSON.stringify(shown, null, 2)
          + (typeof kept === 'string' && kept ? `\n\n以下内容只存在我们的中转里，不公开：\n${kept}` : '');
        $('preview').hidden = false;
        showPanel(true);
        $('send').disabled = Date.now() < coolUntil;
        status(diagnostics ? '请核对预览，确认后发送。' : '未附上填写诊断。请核对预览，确认后发送。');
      } catch { status('无法读取填写诊断，请重试或取消勾选。'); }
      finally { preparing = false; $('preview-button').disabled = busy; }
    };
    $('form').onsubmit = async event => {
      event.preventDefault();
      if (busy || !token || Date.now() < coolUntil) return;
      busy = true; const confirmed = token; token = null; $('send').disabled = true; $('preview-button').disabled = true;
      $('description').disabled = true; $('attach').disabled = true;
      if (panel) { $('back').disabled = true; $('preview-exit').disabled = true; }
      coolUntil = Date.now() + 60000; status('正在发送…');
      const result = await send({ type: 'FEEDBACK_SEND', token: confirmed });
      if (result.reason === 'preview') coolUntil = 0;
      busy = false; $('preview-button').disabled = false; $('description').disabled = false; $('attach').disabled = false;
      if (panel) { $('back').disabled = false; $('preview-exit').disabled = false; }
      if (result.ok) {
        // A sent report leaves nothing behind: the next report starts as a new, unreviewed draft.
        $('description').value = ''; $('attach').checked = true; invalidate($('expand'));
        expanded = false; status(`发送成功，编号：${result.id}`); sent = true;
      } else {
        // The draft stays for the user to edit; the consumed preview must be made again.
        invalidate();
        status(result.reason === 'preview' ? '预览已过期或后台已重启，草稿已保留。请重新预览后确认发送。'
          : result.reason === 'cooldown' ? '两次反馈请至少间隔 60 秒，草稿已保留。'
          : '发送失败，没有自动重试，草稿已保留。请稍后重新预览并发送。');
      }
      setTimeout(() => { if (token && !busy) $('send').disabled = false; }, Math.max(0, coolUntil - Date.now()));
    };
    renderManual();
  }

  refresh();
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.feedbackStateV1) refresh();
  });
})();

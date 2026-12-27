export function supportAvatarPanel({ item, moderate, work, announce, load, readMessageId, element, field }) {
  const form = element("form");
  form.className = "support-reply";
  const input = (name, type = "text") => {
    const control = element("input");
    control.type = type;
    control.name = name;
    control.required = true;
    control.autocomplete = "off";
    return control;
  };
  const recipient = input("recipient", "email");
  const message = input("message_id");
  const target = input("target");
  const identity = input("identity_checked", "checkbox");
  const requested = input("request_checked", "checkbox");
  const preview = element("p");
  const check = element("button", "核对当前封禁账号头像");
  check.type = "submit";
  const remove = element("button", "仅移除该头像");
  remove.type = "button";
  remove.hidden = true;
  const clear = element("button", "清空本次核对资料");
  clear.type = "button";
  form.append(element("h3", "封禁账号的头像移除请求"),
    element("p", "仅限首封来信提出的本人头像移除。无需保留核验材料。移除后封禁和其他限制照常，已有举报证据按规则保留。"),
    field("首封来信的回信地址", recipient), field("首封来信的完整 Message-ID", message),
    field("已核验账号的 UUID", target), field("已在受控原线程核验账号本人及邮箱控制权", identity),
    field("已核对本人明确要求移除当前头像", requested), check, preview, remove, clear);
  let snapshot;
  function invalidate() {
    snapshot = undefined;
    preview.textContent = "";
    remove.hidden = true;
  }
  function clearForm() {
    form.reset();
    invalidate();
  }
  form.addEventListener("input", invalidate);
  form.addEventListener("change", invalidate);
  clear.addEventListener("click", clearForm);
  function evidence() {
    const raw = readMessageId(message);
    if (!raw || !form.reportValidity() || !identity.checked || !requested.checked) return null;
    return { id: item.id, version: item.version, target: target.value.trim().toLowerCase(),
      recipient: recipient.value.trim(), message_id: raw, identity_checked: true, request_checked: true };
  }
  form.addEventListener("submit", event => {
    event.preventDefault();
    void work(async () => {
      invalidate();
      const proof = evidence();
      if (!proof) return;
      const current = await moderate("case_avatar_check", proof);
      if (!form.isConnected || JSON.stringify(proof) !== JSON.stringify(evidence())) return;
      snapshot = { expected_image: current.avatar_id, expected_preset: current.avatar_preset,
        expected_state: current.state_token, request_id: crypto.randomUUID() };
      preview.textContent = current.avatar_id ? '当前上传头像编号 ' + current.avatar_id : '当前预设头像 ' + current.avatar_preset;
      remove.hidden = false;
    });
  });
  remove.addEventListener("click", () => void work(async () => {
    const proof = evidence();
    if (!proof || !snapshot || !form.isConnected) return;
    if (!window.confirm("已核对本人请求和当前头像？此操作只移除当前头像，保留封禁、内容及必要的审核证据。")) return;
    const result = await moderate("case_avatar_remove", { ...proof, ...snapshot });
    clearForm();
    const status = {
      preset_removed: "已移除预设头像。",
      reclaimed: "已解除头像关联并清理原文件。",
      pending: "已解除头像关联，文件清理待重试。",
      preserved: "已解除头像关联，原文件仍受审核证据保护。",
    };
    const message = (result.replayed ? "已核对原请求结果。" : "") + status[result.storage] + "账号封禁及其他限制维持原状。";
    try {
      await load();
      announce(message);
    } catch (error) {
      if (["admin_required", "login_required"].includes(error.message)) throw error;
      announce(message + "案件刷新失败，请重新打开核对。", true);
    }
  }));
  return form;
}

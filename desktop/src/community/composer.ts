import type { Invoke } from "../api.ts";
import { platformPolicy, policyDisclosure, policyReviewMessage } from "../platform/policy-review.ts";
import { openSettingsDialog } from "../settings-dialog.ts";
import { communityRulesMatch, type CommunityPollSubmission, type CommunityRequestStatus, type CommunityRules, type CommunityService, type CommunitySubmission, type PublicImage } from "../platform/community.ts";
import { loadFile, imageTypes } from "../notes/content.ts";
import type { Draft, CommunityDrafts } from "./drafts.ts";
import { button, codeOf, element, errorText, imageSource, row, showPicture, tagsOf } from "./elements.ts";
import { isPicture, loadCompanyNames, matchedCompanies, readLocalPicture, type SourceNote } from "./local.ts";
import {
  maskCommunityText, processCommunityImage, renderCommunityImage, type ImageMask, type PreviewImage,
} from "./privacy.ts";

export interface ComposerState {
  draft: Draft;
  source?: { note: SourceNote; epoch: string };
  companies?: string[];
  companyLookup?: Promise<string[]>;
  review?: {
    submission: CommunitySubmission;
    localImages: Map<string, PreviewImage>;
    changed: boolean;
    needsRules: boolean;
    version: string;
  };
  busy?: boolean;
  pendingBlocked?: boolean;
  pendingStatus?: CommunityRequestStatus;
  error?: string;
}

interface ComposerOptions {
  invoke: Invoke;
  service: CommunityService;
  store: CommunityDrafts;
  onBack: () => void;
  onAbandon: () => void;
  onPublished: (id: string) => void;
  active: () => boolean;
  ordinaryAllowed: () => boolean;
  render: () => void;
  authenticate: <T>(operation: () => Promise<T>) => Promise<T>;
}

const retryable = new Set(["", "platform_unavailable", "network_unavailable", "login_required", "local_write", "policy_confirmation_required", "registration_policy_required"]);

export function paintComposer(state: ComposerState, options: ComposerOptions) {
  const { draft, review } = state;
  const { invoke, service, store } = options;
  const policy = platformPolicy();
  const lock = element("fieldset", "", "community-composer-lock");
  lock.disabled = Boolean(state.busy);
  const content = element("div", "", "community-composer");
  const busyMessage = "正在处理，请稍候…";
  const error = element("p", state.busy ? busyMessage : state.error ?? "", "community-status");
  error.setAttribute("role", "status");
  lock.append(content);

  function tell(message: string) {
    state.error = message;
    error.textContent = message;
  }

  async function copyPendingDraft() {
    try {
      await navigator.clipboard.writeText(JSON.stringify(draft));
      tell("已复制完整草稿 JSON。本机原草稿仍保留。");
    } catch {
      tell("暂时无法复制完整草稿。本机原草稿仍保留，可返回后再次查看。");
    }
  }

  async function write(snapshot = draft) {
    snapshot.updated = Date.now();
    try {
      await store.write(snapshot);
    } catch {
      throw { code: "local_write" };
    }
  }

  function persist() {
    void write().catch(failure => tell(errorText(failure)));
  }

  async function during(operation: () => Promise<void>) {
    if (state.busy) return;
    state.busy = true;
    lock.disabled = true;
    state.error = undefined;
    error.textContent = busyMessage;
    try {
      await operation();
    } catch (failure) {
      state.error = errorText(failure);
      if (draft.pending && ["policy_review_pending", "policy_version_unavailable", "consent_required"].includes(codeOf(failure))) {
        state.pendingBlocked = true;
      }
    } finally {
      state.busy = false;
      if (options.active()) options.render();
    }
  }

  function assertRulesVersion(rules: CommunityRules) {
    if (!policy.communityVersion) throw { code: "policy_review_pending" };
    if (!communityRulesMatch(rules, policy.communityVersion, policy.communitySha256, policy.reviewMode)) {
      throw { code: "policy_version_unavailable" };
    }
  }

  function submissionMatchesPolicy(submission: CommunitySubmission) {
    if (!policy.communityVersion) return false;
    // v1 drafts created before the new wire shape remain test-only. A formal
    // confirmation cannot be inferred from a version-only historical draft.
    const legacyTest = policy.reviewMode && submission.rules_version === undefined && submission.rules_sha256 === undefined &&
      submission.agreed_sha256 === undefined;
    return (legacyTest || (submission.rules_version === policy.communityVersion && submission.rules_sha256 === policy.communitySha256)) &&
      (submission.agreed_version === null
        ? legacyTest || submission.agreed_sha256 === null
        : submission.agreed_version === policy.communityVersion && (legacyTest || submission.agreed_sha256 === policy.communitySha256));
  }

  async function lookupPending() {
    const pending = draft.pending;
    if (!pending) return;
    state.pendingStatus = { status: "unknown" };
    state.pendingBlocked = true;
    const result = await options.authenticate(() => service.requestStatus(draft.owner, pending.request_id));
    if (result?.status === "committed" && typeof result.post_id === "string" && result.post_id) {
      state.pendingStatus = result;
    } else if (result?.status === "pending" || result?.status === "retired_before_commit") {
      state.pendingStatus = result;
      state.pendingBlocked = result.status !== "pending";
    }
    return state.pendingStatus;
  }

  async function retryPending() {
    const pending = draft.pending;
    if (!pending || (await lookupPending())?.status !== "pending") return;
    await submit(pending);
  }

  async function reopenRetiredDraft() {
    if (!draft.pending || state.pendingStatus?.status !== "retired_before_commit") return;
    const next = { ...draft };
    delete next.pending;
    await write(next);
    draft.updated = next.updated;
    delete draft.pending;
    state.pendingStatus = undefined;
    state.pendingBlocked = false;
    state.review = undefined;
  }

  async function submit(submission: CommunitySubmission, rulesChecked = false) {
    if (!options.ordinaryAllowed()) throw { code: "policy_confirmation_required" };
    if (!policy.communityVersion) throw { code: "policy_review_pending" };
    if (!submissionMatchesPolicy(submission)) throw { code: "policy_version_unavailable" };
    if (!rulesChecked) {
      const rules = await options.authenticate(() => service.rules(draft.owner));
      assertRulesVersion(rules);
      if (!rules.agreed && submission.agreed_version !== rules.version) throw { code: "consent_required" };
    }
    const recovering = Boolean(draft.pending);
    if (!draft.pending) {
      const staged = { ...draft, pending: submission };
      try {
        await write(staged);
      } catch (failure) {
        state.review = undefined;
        throw failure;
      }
      draft.updated = staged.updated;
      draft.pending = submission;
    }
    try {
      const result = await options.authenticate(() => service.save(draft.owner, submission));
      try {
        await store.complete(draft, result.id);
      } catch {
        throw { code: "local_write" };
      }
      if (options.active()) options.onPublished(result.id);
    } catch (failure) {
      if (!retryable.has(codeOf(failure))) {
        // A rejected retry does not establish how an earlier attempt ended.
        // Keep the original request, and require a fresh status lookup.
        if (recovering) {
          state.pendingStatus = undefined;
          state.pendingBlocked = true;
          throw failure;
        }
        delete draft.pending;
        if (["consent_required", "invalid_poll"].includes(codeOf(failure))) state.review = undefined;
        if (state.review) state.review.submission = { ...state.review.submission, request_id: crypto.randomUUID() };
        try {
          await write();
        } catch (writeFailure) {
          state.error = `${errorText(failure)} ${errorText(writeFailure)}`;
          return;
        }
      }
      throw failure;
    }
  }

  async function prepare() {
    if (!options.ordinaryAllowed()) {
      tell(errorText({ code: "policy_confirmation_required" }));
      return;
    }
    if (!policy.communityVersion) {
      tell(policyReviewMessage);
      return;
    }
    if (!draft.body.trim()) {
      tell("请填写正文。");
      return;
    }
    await during(async () => {
      error.textContent = "正在检查文字和图片…";
      const rawTitle = draft.title.trim();
      const rawBody = draft.body.trim();
      const title = maskCommunityText(rawTitle);
      const body = maskCommunityText(rawBody);
      let poll: CommunityPollSubmission | undefined;
      let pollChanged = false;
      if (!draft.postId && draft.poll) {
        const question = draft.poll.question.trim();
        const choices = draft.poll.options.map(option => option.trim());
        const close = new Date(draft.poll.deadline);
        if (!question || choices.some(option => !option) || !(close.getTime() > Date.now())) {
          throw { code: "invalid_poll" };
        }
        poll = {
          question: maskCommunityText(question),
          options: choices.map(maskCommunityText),
          closes_at: close.toISOString(),
        };
        if (Array.from(poll.question).length > 120 || poll.options.some(option => Array.from(option).length > 80)) {
          throw { code: "invalid_poll" };
        }
        pollChanged = poll.question !== question || poll.options.some((option, index) => option !== choices[index]);
      }
      state.companies = await (state.companyLookup ?? Promise.resolve(state.companies ?? []));
      if (!options.active()) return;
      const companyTags = candidates();
      const tags = companyTags.filter(tag => maskCommunityText(tag) === tag);
      if (Array.from(title).length > 120 || Array.from(body).length > 8000) throw { code: "invalid_post" };
      const localImages = new Map<string, PreviewImage>();
      const images: PublicImage[] = [];
      for (const image of draft.images) {
        if ("keep" in image) images.push(image);
        else {
          try {
            const processed = await processCommunityImage(invoke, image);
            localImages.set(image.id, processed);
            images.push(processed.processed);
          } catch {
            state.error = `无法识别「${image.name}」中的文字。原图已保存在本机，可以重试或移除这张图。`;
            return;
          }
        }
        if (!options.active()) return;
      }
      const rules = await options.authenticate(() => service.rules(draft.owner));
      if (!options.active()) return;
      assertRulesVersion(rules);
      const submission = {
        request_id: crypto.randomUUID(), post_id: draft.postId ?? null, previous_edit: draft.previousEdit,
        title, body, tags, images, rules_version: rules.version, rules_sha256: rules.sha256,
        agreed_version: null, agreed_sha256: null,
        ...(poll ? { poll } : {}),
      };
      const changed = title !== rawTitle || body !== rawBody || companyTags.length !== tags.length || pollChanged ||
        [...localImages.values()].some(image => image.masks.length > 0);
      if (draft.noteId || draft.postId || draft.images.length || poll || changed || !rules.agreed) {
        state.review = { submission, localImages, changed, needsRules: !rules.agreed, version: rules.version };
      } else {
        await submit(submission, true);
      }
    });
  }

  function candidates() {
    const removed = new Set(draft.removedTags.map(tag => tag.toLowerCase()));
    const existing = draft.publishedTags.filter(tag => !removed.has(tag.toLowerCase()));
    return [...existing, ...matchedCompanies(draft.title, draft.body, state.companies ?? [],
      [...draft.removedTags, ...existing])].slice(0, 12);
  }

  async function removeDraft() {
    await during(async () => {
      try {
        await store.discard(draft.owner, draft.id);
      } catch {
        throw { code: "local_write" };
      }
      if (options.active()) options.onAbandon();
    });
  }

  function appendTitle(title: string, back: () => void) {
    content.append(row(button("返回", back), element("h1", title)));
  }

  function appendPollPreview(poll?: CommunityPollSubmission) {
    if (!poll) return;
    const section = element("section", "", "community-poll");
    const choices = element("ol");
    choices.append(...poll.options.map(option => element("li", option)));
    section.append(element("h2", poll.question), choices,
      element("p", `截止时间 ${new Date(poll.closes_at).toLocaleString()}`, "community-status"));
    content.append(section);
  }

  function appendPublicationPolicy() {
    if (!policy.communityVersion) {
      content.append(element("p", policyReviewMessage, "platform-policy-notice"));
      return;
    }
    const notice = element("section", "", "platform-policy-documents");
    notice.append(element("p", "已发布的帖子、评论、配图和投票会在社区展示。注销账号后会解除账号关联并继续保留；请在发布前检查个人信息。", "community-status"),
      policyDisclosure(document, "communityRules", policy.reviewMode));
    if (policy.reviewMode) notice.append(element("p", "开发环境仅供合成内容演练。社区规范尚未批准，演练确认不作为正式法律同意。", "platform-policy-notice"));
    content.append(notice);
  }

  if (draft.pending) {
    const versionMismatch = policy.communityVersion !== null && !submissionMatchesPolicy(draft.pending);
    const status = state.pendingStatus;
    const blocked = !options.ordinaryAllowed() || !policy.communityVersion || versionMismatch || state.pendingBlocked;
    appendTitle(state.busy ? "正在提交" : status?.status === "committed" ? "已确认提交结果" : blocked ? "待核对提交结果" : "重试提交", options.onBack);
    content.append(element("h2", draft.pending.title || "帖子"), element("p", draft.pending.body, "community-copy"));
    appendPollPreview(draft.pending.poll);
    appendPublicationPolicy();
    if (!state.busy) {
      if (versionMismatch) content.append(element("p", "该待提交请求使用的规范版本已不匹配，暂不能重试。", "community-status"));
      if (status?.status === "committed") {
        content.append(element("p", "已核实原请求曾成功提交。帖子可能已删除，原始本机草稿仍保留。", "community-status"),
          ...(options.ordinaryAllowed() ? [button("查看原帖子", () => options.onPublished(status.post_id), "primary")] : []));
      } else if (status?.status === "retired_before_commit") {
        content.append(element("p", "已核实原请求在成功提交前永久退役，可以保留原始内容重新审阅。", "community-status"),
          button("重新审阅草稿", () => void during(reopenRetiredDraft), "primary"));
      } else if (status?.status === "unknown") {
        content.append(element("p", "没有可核实的原提交回执，无法判断此前是否提交。请保留原草稿及请求编号。", "community-status"));
      } else if (blocked) {
        content.append(element("p", "此前的提交可能已经成功，原请求结果尚未核实。请先按原请求编号核对。", "community-status"));
      } else {
        content.append(element("p", "本机保留了确认过的公开版本，重试前会核对原请求编号。"),
          button("重试提交", () => void during(retryPending), "primary"));
      }
      content.append(button("核对原提交结果", () => void during(async () => { await lookupPending(); })),
        element("p", "原始正文、投票、本机图片或已发布图片引用和待提交请求均保留在草稿中。复制 JSON 会包含可能未经脱敏的原始内容，请妥善保存。", "community-status"),
        row(button("保留草稿并返回", options.onBack), button("复制完整草稿 JSON", () => void copyPendingDraft())));
    }
    content.append(error);
    return lock;
  }

  if (review && options.ordinaryAllowed()) {
    appendTitle("发布前确认", () => {
      state.review = undefined;
      state.error = "";
      options.render();
    });
    if (review.changed) content.append(element("p", "已处理公开副本中的敏感信息，请核对。", "community-status"));
    if (draft.noteId) content.append(element("p", "自动处理无法识别所有人名和公司内部信息。请逐字检查公开副本，并核对选中的图片。", "community-status"));
    if (review.submission.title) content.append(element("h2", review.submission.title));
    content.append(element("p", review.submission.body, "community-copy"), tagsOf(review.submission.tags));
    appendPollPreview(review.submission.poll);
    const pictures = element("div", "", "community-editor-pictures");
    draft.images.forEach((image, index) => {
      const panel = element("div", "", "community-picture-item");
      const label = `第 ${index + 1} 张图片`;
      const img = element("img");
      img.alt = label;
      const enlarge = button("放大", () => {
        if ("keep" in image) {
          if (!options.ordinaryAllowed()) return;
          void service.image(image.keep, "full").then(bytes => {
            if (bytes && options.active() && options.ordinaryAllowed()) showPicture(bytes, label, "image/jpeg", true);
          }).catch(failure => tell(errorText(failure)));
        } else {
          showPicture(review.localImages.get(image.id)!.processed.image, label);
        }
      });
      if ("keep" in image) {
        void service.image(image.keep, "thumb").then(bytes => {
          if (bytes) imageSource(img, bytes);
        }).catch(() => {});
      } else imageSource(img, review.localImages.get(image.id)!.processed.thumbnail);
      panel.append(img, row(enlarge, ...("keep" in image ? [] : [
        button("补遮", () => {
          const current = review.localImages.get(image.id)!;
          editMasks(current, async mask => {
            current.masks.push(mask);
            try {
              current.processed = await renderCommunityImage(invoke, current.canvas, current.masks);
            } catch (failure) {
              current.masks.pop();
              throw failure;
            }
            image.manualMasks = [...(image.manualMasks ?? []), mask];
            review.submission.images[index] = current.processed;
            persist();
            if (options.active()) options.render();
            return current.processed.image;
          });
        }),
      ]), button("移除", () => {
        draft.images.splice(index, 1);
        review.submission.images.splice(index, 1);
        persist();
        options.render();
      })));
      pictures.append(panel);
    });
    content.append(pictures);
    appendPublicationPolicy();
    const confirm = button(draft.postId ? "确认保存" : "确认发布", () => void during(() => submit(review.submission)), "primary");
    confirm.disabled = !policy.communityVersion || review.version !== policy.communityVersion;
    if (review.needsRules && policy.communityVersion === review.version) {
      const check = element("input");
      check.type = "checkbox";
      const label = element("label");
      label.append(check, document.createTextNode(policy.reviewMode ? "演练确认：已阅读社区规范审阅稿" : "我已阅读并同意社区规范"));
      check.checked = review.submission.agreed_version === review.version && review.submission.agreed_sha256 === policy.communitySha256;
      confirm.disabled = !check.checked;
      check.addEventListener("change", () => {
        review.submission.agreed_version = check.checked ? review.version : null;
        review.submission.agreed_sha256 = check.checked ? policy.communitySha256 : null;
        confirm.disabled = !check.checked;
      });
      const rules = element("fieldset", "", "community-rules");
      rules.append(element("legend", `社区规范版本 ${review.version}`), label);
      content.append(rules);
    }
    content.append(confirm, error);
    return lock;
  }

  appendTitle(draft.postId ? "编辑帖子" : "写帖子", options.onBack);
  const title = element("input");
  title.maxLength = 120;
  title.setAttribute("aria-label", "帖子标题");
  title.placeholder = "标题（选填）";
  title.value = draft.title;
  const body = element("textarea");
  body.maxLength = 8000;
  body.placeholder = "分享你的求职经历…";
  body.setAttribute("aria-label", "帖子正文");
  body.value = draft.body;
  const tagLine = element("div", "", "community-tags");
  function paintTags() {
    tagLine.replaceChildren(...candidates().map(tag => button(`${tag} ×`, () => {
      draft.removedTags.push(tag);
      persist();
      paintTags();
    })));
  }
  title.addEventListener("input", () => { draft.title = title.value; persist(); paintTags(); });
  body.addEventListener("input", () => { draft.body = body.value; persist(); paintTags(); });
  if (draft.showTitle) content.append(title);
  else content.append(button("＋ 添加标题", () => {
    draft.showTitle = true;
    persist();
    options.render();
    options.active() && document.querySelector<HTMLInputElement>("#view-community [aria-label='帖子标题']")?.focus();
  }));
  content.append(body, tagLine);
  paintTags();
  if (!state.companyLookup) {
    state.companyLookup = loadCompanyNames(invoke).catch(() => {
      if (options.active() && !state.busy) tell("未能读取本机公司名单，可以继续编辑帖子。");
      return [];
    });
  }
  if (!state.companies) void state.companyLookup.then(companies => {
    state.companies = companies;
    if (options.active()) paintTags();
  });

  const currentImages = element("div", "", "community-editor-pictures");
  draft.images.forEach((image, index) => {
    const plate = element("div", "", "community-picture-item");
    const img = element("img");
    img.alt = "已选图片";
    if ("keep" in image) {
      if (options.ordinaryAllowed()) void service.image(image.keep, "thumb").then(bytes => {
      if (bytes) imageSource(img, bytes);
      }).catch(() => {});
    } else imageSource(img, image.base64, image.mime);
    plate.append(img, button("移除图片", () => {
      draft.images.splice(index, 1);
      persist();
      options.render();
    }));
    currentImages.append(plate);
  });
  content.append(currentImages);
  const upload = element("input");
  upload.type = "file";
  upload.multiple = true;
  upload.accept = imageTypes;
  upload.setAttribute("aria-label", "添加图片");
  upload.hidden = true;
  upload.addEventListener("change", () => {
    const files = Array.from(upload.files ?? []);
    if (!files.length) return;
    if (files.length + draft.images.length > 3) {
      tell("每篇帖子最多选择三张图片。");
      upload.value = "";
      return;
    }
    void during(async () => {
      try {
        const images = await Promise.all(files.map(loadFile));
        if (images.some(file => !isPicture(file.mime))) throw new Error();
        draft.images.push(...images);
      } catch {
        state.error = "请选择 10 MB 以内的 JPEG、PNG、WebP 或 GIF 图片。";
        return;
      }
      await write();
    });
  });
  const add = button("添加图片", () => upload.click());
  add.disabled = draft.images.length >= 3;
  content.append(row(add, element("span", `${draft.images.length} / 3`)), upload);
  if (state.source) {
    const { note, epoch } = state.source;
    const source = element("details", "", "community-source-images");
    source.append(element("summary", "从心得选图"));
    for (const file of note.files.filter(file => isPicture(file.mime))) {
      const selected = draft.images.some(image => "id" in image && image.id === file.id);
      const choose = button(selected ? `已选择 ${file.name}` : file.name, () => void during(async () => {
        draft.images.push(await readLocalPicture(invoke, epoch, file));
        await write();
      }));
      choose.disabled = selected || draft.images.length >= 3;
      source.append(choose);
    }
    if (source.children.length > 1) content.append(source);
  }
  if (!draft.postId) {
    const poll = draft.poll;
    if (!poll) {
      content.append(button("添加帮选 Offer 投票", () => {
        draft.poll = { question: "", options: ["", ""], deadline: "" };
        persist();
        options.render();
      }));
    } else {
      const fields = element("fieldset", "", "community-poll");
      fields.append(element("legend", "帮选 Offer 投票"));
      function pollField(label: string, value: string, change: (value: string) => void, max?: number) {
        const wrapper = element("label", label);
        const input = element("input");
        input.type = max ? "text" : "datetime-local";
        if (max) input.maxLength = max;
        input.value = value;
        input.addEventListener("input", () => {
          change(input.value);
          persist();
        });
        wrapper.append(input);
        return wrapper;
      }
      fields.append(pollField("投票问题", poll.question, value => { poll.question = value; }, 120));
      for (const [index, label] of poll.options.entries()) {
        const choice = pollField(`选项 ${index + 1}`, label, value => { poll.options[index] = value; }, 80);
        const remove = button(`移除选项 ${index + 1}`, () => {
          poll.options.splice(index, 1);
          persist();
          options.render();
        });
        if (poll.options.length > 2) fields.append(row(choice, remove));
        else fields.append(choice);
      }
      fields.append(pollField("截止时间", poll.deadline, value => { poll.deadline = value; }));
      const addOption = button("添加选项", () => {
        poll.options.push("");
        persist();
        options.render();
      });
      addOption.disabled = poll.options.length === 4;
      fields.append(row(addOption, button("移除投票", () => {
        delete draft.poll;
        persist();
        options.render();
      })));
      content.append(fields);
    }
  }
  appendPublicationPolicy();
  const publish = button(draft.postId ? "预览修改" : "发布", () => void prepare(), "primary");
  publish.disabled = !options.ordinaryAllowed();
  if (publish.disabled) content.append(element("p", errorText({ code: "policy_confirmation_required" }), "community-status"));
  content.append(row(publish,
    button("删除草稿", () => {
      void openSettingsDialog({ title: "删除这份本机草稿？", confirmLabel: "删除", tone: "danger" })
        .then(confirmed => { if (confirmed && options.active()) void removeDraft(); });
    })), error);
  return lock;
}

function editMasks(preview: PreviewImage, save: (mask: ImageMask) => Promise<string>) {
  const dialog = element("dialog", "", "community-picture-dialog");
  dialog.setAttribute("aria-label", "补遮图片");
  const img = element("img");
  img.alt = "拖动选择需要遮盖的区域";
  img.draggable = false;
  imageSource(img, preview.processed.image);
  const surface = element("div", "", "community-mask-surface");
  const selection = element("div", "", "community-mask-selection");
  selection.hidden = true;
  surface.append(img, selection);
  const hints = element("p", "在图片上拖动，框出需要补遮的文字。");
  hints.setAttribute("role", "status");
  const close = button("完成", () => dialog.close());
  dialog.append(row(hints, close), surface);
  let start: { x: number; y: number } | undefined;
  let saving = false;

  function point(event: PointerEvent) {
    const bounds = img.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)),
      y: Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height)),
    };
  }
  function choose(event: PointerEvent) {
    const end = point(event);
    return {
      x: Math.min(start!.x, end.x), y: Math.min(start!.y, end.y),
      width: Math.abs(end.x - start!.x), height: Math.abs(end.y - start!.y),
    };
  }
  img.addEventListener("pointerdown", event => {
    if (saving || event.button !== 0) return;
    event.preventDefault();
    start = point(event);
    img.setPointerCapture(event.pointerId);
  });
  img.addEventListener("pointermove", event => {
    if (!start) return;
    const mask = choose(event);
    selection.hidden = false;
    selection.style.left = `${mask.x * 100}%`;
    selection.style.top = `${mask.y * 100}%`;
    selection.style.width = `${mask.width * 100}%`;
    selection.style.height = `${mask.height * 100}%`;
  });
  img.addEventListener("pointercancel", () => { start = undefined; selection.hidden = true; });
  img.addEventListener("pointerup", async event => {
    if (!start) return;
    const mask = choose(event);
    start = undefined;
    if (mask.width < 0.002 || mask.height < 0.002) {
      selection.hidden = true;
      return;
    }
    const { width, height } = preview.canvas;
    close.disabled = saving = true;
    try {
      const bytes = await save({
        x: Math.floor(mask.x * width), y: Math.floor(mask.y * height),
        width: Math.ceil(mask.width * width) + 1, height: Math.ceil(mask.height * height) + 1,
      });
      imageSource(img, bytes);
      hints.textContent = "已补遮，可以继续框选。";
    } catch {
      hints.textContent = "补遮失败，请重新框选。";
    } finally {
      selection.hidden = true;
      close.disabled = saving = false;
    }
  });
  dialog.addEventListener("cancel", event => { if (saving) event.preventDefault(); });
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  document.body.append(dialog);
  dialog.showModal();
}

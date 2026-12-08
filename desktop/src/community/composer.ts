import type { Invoke } from "../api.ts";
import { openSettingsDialog } from "../settings-dialog.ts";
import type { CommunityPollSubmission, CommunityService, CommunitySubmission, PublicImage } from "../platform/community.ts";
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
  render: () => void;
  authenticate: <T>(operation: () => Promise<T>) => Promise<T>;
}

const retryable = new Set(["", "platform_unavailable", "network_unavailable", "login_required", "local_write"]);

export function paintComposer(state: ComposerState, options: ComposerOptions) {
  const { draft, review } = state;
  const { invoke, service, store } = options;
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
    } finally {
      state.busy = false;
      if (options.active()) options.render();
    }
  }

  async function submit(submission: CommunitySubmission) {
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
      const submission = {
        request_id: crypto.randomUUID(), post_id: draft.postId ?? null, previous_edit: draft.previousEdit,
        title, body, tags, images, agreed_version: null,
        ...(poll ? { poll } : {}),
      };
      const changed = title !== rawTitle || body !== rawBody || companyTags.length !== tags.length || pollChanged ||
        [...localImages.values()].some(image => image.masks.length > 0);
      if (draft.noteId || draft.postId || draft.images.length || poll || changed || !rules.agreed) {
        state.review = { submission, localImages, changed, needsRules: !rules.agreed, version: rules.version };
      } else {
        await submit(submission);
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

  if (draft.pending) {
    appendTitle(state.busy ? "正在提交" : "重试提交", options.onBack);
    content.append(element("h2", draft.pending.title || "帖子"), element("p", draft.pending.body, "community-copy"));
    appendPollPreview(draft.pending.poll);
    if (!state.busy) content.append(element("p", "本机保留了确认过的公开版本，可以继续提交。"),
      button("重试提交", () => void during(() => submit(draft.pending!)), "primary"));
    content.append(error);
    return lock;
  }

  if (review) {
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
          void service.image(image.keep, "full").then(bytes => {
            if (bytes && options.active()) showPicture(bytes, label);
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
    const confirm = button(draft.postId ? "确认保存" : "确认发布", () => void during(() => submit(review.submission)), "primary");
    if (review.needsRules) {
      const check = element("input");
      check.type = "checkbox";
      const label = element("label");
      label.append(check, document.createTextNode("我同意社区规范"));
      check.checked = review.submission.agreed_version === review.version;
      confirm.disabled = !check.checked;
      check.addEventListener("change", () => {
        review.submission.agreed_version = check.checked ? review.version : null;
        confirm.disabled = !check.checked;
      });
      const rules = element("fieldset", "", "community-rules");
      rules.append(element("legend", "社区规范"),
        element("p", "不公开面试官真名、公司机密或笔试原题全文，不发布广告。"), label);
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
    if ("keep" in image) void service.image(image.keep, "thumb").then(bytes => {
      if (bytes) imageSource(img, bytes);
    }).catch(() => {});
    else imageSource(img, image.base64, image.mime);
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
  content.append(row(button(draft.postId ? "预览修改" : "发布", () => void prepare(), "primary"),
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

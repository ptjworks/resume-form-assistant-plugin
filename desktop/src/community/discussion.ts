import type { CommunityComment, CommunityNotification } from "../platform/community.ts";
import { button, element, formatMoment, row } from "./elements.ts";

const name = (item: CommunityComment) => item.author?.nickname ?? "已删除用户";

export function paintNotification(item: CommunityNotification, open: () => void) {
  const actor = item.actor?.nickname ?? "社区用户";
  const action = {
    post_comment: "评论了你的帖子", comment_reply: "回复了你的评论", follow: "关注了你", post_like: "赞了你的帖子",
  }[item.event] ?? "发来一条提醒";
  const control = button("", open, "community-notification");
  const { label, full } = formatMoment(item.created_at);
  const time = element("time", label);
  if (full) time.title = full;
  control.append(element("strong", actor), element("span", action), time);
  if (!item.read_at) control.dataset.unread = "true";
  return control;
}

export function paintDiscussion(options: {
  items?: CommunityComment[];
  error?: string;
  highlight?: string;
  authorId?: string | null;
  viewerId?: string;
  showAll?: () => void;
  loading?: boolean;
  author: (item: CommunityComment) => HTMLElement;
  respond: (body: string, reply?: string, request?: string) => Promise<boolean>;
  remove: (id: string) => Promise<void>;
  report: (id: string) => void;
  retry: () => void;
}) {
  const section = element("section", "", "community-reading community-comments");
  section.id = "community-comments";
  const items = options.items;
  section.append(element("h2", options.showAll ? "提醒关联评论"
    : items ? `全部评论（${items.filter(item => item.body !== null).length}）` : "全部评论"));
  if (options.showAll) {
    const all = button("查看全部评论", options.showAll);
    all.disabled = Boolean(options.loading);
    section.append(all);
  }
  if (!items) {
    section.append(element("p", options.error || "正在读取评论…", "community-status"));
    if (options.error) {
      const retry = button("重试", options.retry);
      retry.disabled = Boolean(options.loading);
      section.append(retry);
    }
    return section;
  }
  function form(reply?: CommunityComment) {
    const form = element("form", "", "community-reply-form");
    const input = element("textarea");
    const label = reply ? `回复 @${name(reply)}…` : "写下你的评论…";
    input.placeholder = label;
    input.setAttribute("aria-label", label);
    input.required = true;
    input.maxLength = 2000;
    const controls = row();
    if (reply) controls.append(button("取消", () => form.remove()));
    const send = element("button", "发送", "primary");
    send.type = "submit";
    send.disabled = Boolean(options.loading);
    controls.append(send);
    form.append(input, controls);
    let requestId: string | undefined;
    let attemptedBody: string | undefined;
    form.addEventListener("submit", event => {
      event.preventDefault();
      const body = input.value.trim();
      if (!body || send.disabled) return;
      if (body !== attemptedBody) { requestId = crypto.randomUUID(); attemptedBody = body; }
      send.disabled = true;
      void options.respond(body, reply?.id, requestId).then(ok => {
        if (ok) input.value = "";
      }).finally(() => { send.disabled = false; });
    });
    return form;
  }
  section.append(form());
  if (options.error) {
    const status = element("p", options.error, "community-status");
    status.setAttribute("role", "status");
    section.append(status);
  }

  function comment(item: CommunityComment) {
    const block = element("article", "", "community-comment");
    block.id = `comment-${item.id}`;
    block.tabIndex = -1;
    const { label, full } = formatMoment(item.created_at);
    const time = element("time", label);
    if (full) time.title = full;
    const meta = options.author(item);
    meta.append(time);
    if (item.author_id && item.author_id === options.authorId) meta.append(element("span", "作者", "comment-badge-author"));
    if (item.id === options.highlight) {
      block.classList.add("community-comment-highlight");
      meta.append(element("span", "提醒定位", "comment-badge-highlight"));
    }
    const target = byId.get(item.reply_to_comment_id ?? "");
    const body = element("p", "", "community-copy");
    const mentioned = item.reply_to?.nickname ?? (target && target.id !== item.parent_id ? name(target) : undefined);
    if (mentioned && item.body !== null) body.append(element("strong", `回复 @${mentioned} `));
    body.append(item.body ?? "该评论已删除");
    block.append(meta, body);
    if (item.body !== null) {
      const actions = element("div", "", "comment-actions-row");
      const replyControl = button("回复", () => {
        section.querySelector(".community-comment .community-reply-form")?.remove();
        const reply = form(item);
        block.append(reply);
        reply.querySelector("textarea")?.focus();
      }, "community-read-more");
      replyControl.disabled = Boolean(options.loading);
      actions.append(replyControl);
      if (item.author_id === options.viewerId) {
        const remove = button("删除评论", () => void options.remove(item.id), "community-read-more");
        remove.disabled = Boolean(options.loading);
        actions.append(remove);
      } else {
        const report = button("举报评论", () => options.report(item.id), "community-read-more");
        report.disabled = Boolean(options.loading);
        actions.append(report);
      }
      block.append(actions);
    }
    return block;
  }

  const byId = new Map(items.map(item => [item.id, item]));
  const replies = new Map<string, CommunityComment[]>();
  for (const item of items) {
    if (!item.parent_id) continue;
    const siblings = replies.get(item.parent_id) ?? [];
    siblings.push(item);
    replies.set(item.parent_id, siblings);
  }
  for (const item of [...items].reverse()) {
    if (item.parent_id) continue;
    const block = comment(item);
    const children = replies.get(item.id);
    if (children?.length) {
      const thread = element("div", "", "reply-thread");
      thread.append(...children.map(comment));
      block.append(thread);
    }
    section.append(block);
  }
  if (!items.length && !options.showAll) section.append(element("p", "还没有人讨论，来写下第一条想法吧", "community-end"));
  return section;
}

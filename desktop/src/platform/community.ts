import type { Invoke } from "../api.ts";

export type CommunitySort = "related" | "latest";

export interface CommunityAvatar {
  avatar_preset?: string | null;
  avatar_id?: string | null;
}

export interface CommunityIdentity extends CommunityAvatar {
  id: string;
  nickname: string;
}

export interface CommunityProfile extends CommunityIdentity {
  following_count: number;
  follower_count: number;
  following: boolean;
  blocked: boolean;
}

interface PostHeading extends CommunityAvatar {
  author_id?: string | null;
  id: string;
  author_name: string;
  title: string | null;
  company_tags: string[];
  created_at: string;
  edited_at: string | null;
  images: string[];
}

export interface CommunityPreview extends PostHeading {
  excerpt: string;
  truncated: boolean;
}

export interface CommunityPost extends PostHeading {
  body: string;
  can_edit: boolean;
}

export interface CommunityCursor {
  rank: number;
  time: string;
  id: string;
}

export interface CommunityPage {
  items: CommunityPreview[];
  next_cursor: CommunityCursor | null;
  companies?: string[];
}

export type PublicImage = { image: string; thumbnail: string } | { keep: string };

export interface CommunityPollSubmission {
  question: string;
  options: string[];
  closes_at: string;
}

export interface CommunityPoll {
  question: string;
  closes_at: string;
  closed: boolean;
  options: Array<{ id: string; label: string }>;
  vote_totals: Record<string, number> | null;
  voted_option_id: string | null;
}

export interface CommunitySubmission {
  request_id: string;
  post_id: string | null;
  previous_edit: string | null;
  title: string;
  body: string;
  tags: string[];
  images: PublicImage[];
  agreed_version: string | null;
  poll?: CommunityPollSubmission;
}

export interface CommunityComment {
  id: string;
  parent_id: string | null;
  reply_to_comment_id: string | null;
  author_id: string | null;
  author: (CommunityAvatar & { nickname: string; avatar?: { id: string } | null }) | null;
  reply_to?: { nickname: string } | null;
  body: string | null;
  created_at: string;
}
export interface CommunityCommentAnchor {
  post_id: string;
  root: CommunityComment;
  comment: CommunityComment;
}
export interface CommunityNotification {
  id: string;
  event: "post_comment" | "comment_reply" | "follow" | "post_like";
  post_id: string | null;
  comment_id: string | null;
  read_at: string | null;
  created_at: string;
  actor: { id?: string; nickname: string } | null;
}
export type CommunityReportReason = "rules" | "advertising" | "personal_information" | "abuse" | "profile";
export type CommunityInteraction =
  | { operation: "follow" | "block"; profile_id: string; active: boolean }
  | { operation: "report"; target_type: "post"; target_id: string; reason: CommunityReportReason; expected_edit: string | null }
  | { operation: "report"; target_type: "comment"; target_id: string; reason: CommunityReportReason }
  | { operation: "like"; post_id: string; active: boolean }
  | { operation: "notification_read"; notification_id: string }
  | { operation: "comment_delete"; post_id: string; comment_id: string }
  | { operation: "vote"; post_id: string; option_id: string }
  | { operation: "comment_create"; post_id: string; request_id: string; content: string; reply_to: string | null };

export interface CommunityService {
  preview(): Promise<{ items: CommunityPreview[]; has_more: boolean }>;
  feed(query: {
    keyword?: string; sort?: CommunitySort; own?: boolean; cursor?: CommunityCursor;
    author?: string; following?: boolean;
  }): Promise<CommunityPage>;
  profile(id: string): Promise<CommunityProfile | null>;
  connections(followers: boolean, after?: string, blockedOnly?: boolean): Promise<CommunityIdentity[]>;
  comments(id: string, offset: number): Promise<CommunityComment[]>;
  commentAnchor(id: string): Promise<CommunityCommentAnchor | null>;
  notifications(offset: number, unread: boolean): Promise<CommunityNotification[]>;
  memberState(id: string): Promise<{ liked: boolean } | null>;
  poll(id: string): Promise<CommunityPoll | null>;
  interact(owner: string, interaction: CommunityInteraction): Promise<void>;
  bookmarks(company: string, cursor?: CommunityCursor): Promise<CommunityPage>;
  postActions(ids: string[]): Promise<Array<{ id: string; favorited: boolean; likes: number | null; liked?: boolean; comments: number }>>;
  favorite(owner: string, id: string, active: boolean): Promise<{ active: boolean }>;
  detail(id: string): Promise<CommunityPost | null>;
  image(id: string, mode: "guest" | "thumb" | "full"): Promise<string | null>;
  rules(owner: string): Promise<{ version: string; agreed: boolean }>;
  save(owner: string, submission: CommunitySubmission): Promise<{ id: string }>;
  delete(owner: string, id: string): Promise<void>;
}

export function createRemoteCommunity(invoke: Invoke): CommunityService {
  const operate = <T>(kind: string, parameters: Record<string, unknown> = {}) =>
    invoke<T>("platform_community_action", { action: { kind, ...parameters } });
  return {
    preview: () => operate("preview"),
    feed: ({ keyword = "", sort = "latest", own = false, cursor = null, author, following }) =>
      operate("feed", { keyword, related: sort === "related", own, cursor, author, following }),
    profile: id => operate("profile", { id }),
    connections: (followers, after, blocked_only = false) =>
      operate("connections", { followers, after: after ?? null, blocked_only }),
    comments: (id, offset) => operate("comments", { id, offset }),
    commentAnchor: id => operate("comment_anchor", { id }),
    notifications: (offset, unread) => operate("notifications", { offset, unread }),
    memberState: id => operate("member_state", { id }),
    poll: id => operate("poll", { id }),
    interact: (owner, interaction) => operate("interact", { owner, interaction }),
    bookmarks: (company, cursor) => operate("bookmarks", { company, cursor }),
    postActions: ids => operate("post_actions", { ids }),
    favorite: (owner, id, active) => operate("favorite", { owner, id, active }),
    detail: id => operate("detail", { id }),
    image: (id, mode) => mode === "guest"
      ? operate("preview_image", { id })
      : operate("image", { id, full: mode === "full" }),
    rules: owner => operate("rules", { owner }),
    save: (owner, submission) => operate("save", { owner, submission }),
    delete: (owner, id) => operate("delete", { owner, id }),
  };
}

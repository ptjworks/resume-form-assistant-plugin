import type { Invoke } from "../api.ts";

export type CommunitySort = "related" | "latest";

interface PostHeading {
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
}

export type PublicImage = { image: string; thumbnail: string } | { keep: string };

export interface CommunitySubmission {
  request_id: string;
  post_id: string | null;
  previous_edit: string | null;
  title: string;
  body: string;
  tags: string[];
  images: PublicImage[];
  agreed_version: string | null;
}

export interface CommunityService {
  preview(): Promise<{ items: CommunityPreview[]; has_more: boolean }>;
  feed(query: { keyword?: string; sort?: CommunitySort; own?: boolean; cursor?: CommunityCursor }): Promise<CommunityPage>;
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
    feed: ({ keyword = "", sort = "latest", own = false, cursor = null }) =>
      operate("feed", { keyword, related: sort === "related", own, cursor }),
    detail: id => operate("detail", { id }),
    image: (id, mode) => mode === "guest"
      ? operate("preview_image", { id })
      : operate("image", { id, full: mode === "full" }),
    rules: owner => operate("rules", { owner }),
    save: (owner, submission) => operate("save", { owner, submission }),
    delete: (owner, id) => operate("delete", { owner, id }),
  };
}

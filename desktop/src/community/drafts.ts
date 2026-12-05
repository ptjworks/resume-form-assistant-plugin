import type { CommunitySubmission } from "../platform/community.ts";
import type { LocalImage } from "./privacy.ts";

export interface Draft {
  kind: "draft";
  owner: string;
  id: string;
  noteId?: string;
  postId?: string;
  previousEdit: string | null;
  title: string;
  showTitle: boolean;
  body: string;
  removedTags: string[];
  publishedTags: string[];
  images: Array<LocalImage | { keep: string }>;
  poll?: { question: string; options: string[]; deadline: string };
  updated: number;
  pending?: CommunitySubmission;
}

interface Link { kind: "link"; owner: string; id: string; postId: string }
type RecordValue = Draft | Link;

export interface CommunityDrafts {
  drafts(owner: string): Promise<Draft[]>;
  link(owner: string, noteId: string): Promise<string | undefined>;
  links(owner: string): Promise<Map<string, string>>;
  write(draft: Draft): Promise<void>;
  discard(owner: string, id: string): Promise<void>;
  complete(draft: Draft, postId: string): Promise<void>;
  unlinkPost(owner: string, postId: string): Promise<void>;
}

export function communityDraftStore(): CommunityDrafts {
  let opening: Promise<IDBDatabase> | undefined;

  function database() {
    if (opening) return opening;
    opening = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("resumepro-community", 1);
      request.onupgradeneeded = () => {
        const store = request.result.createObjectStore("records", { keyPath: ["owner", "id"] });
        store.createIndex("owner", "owner");
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    }).catch(error => {
      opening = undefined;
      throw error;
    });
    return opening;
  }

  async function read<T>(query: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await database();
    return new Promise((resolve, reject) => {
      const request = query(db.transaction("records").objectStore("records"));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function update(change: (store: IDBObjectStore) => void): Promise<void> {
    const db = await database();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction("records", "readwrite");
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
      change(transaction.objectStore("records"));
    });
  }

  const records = (owner: string) => read<RecordValue[]>(store => store.index("owner").getAll(owner));
  return {
    async drafts(owner) {
      return (await records(owner)).filter(row => row.kind === "draft").sort((a, b) => b.updated - a.updated);
    },
    async links(owner) {
      return new Map((await records(owner)).flatMap(row => row.kind === "link" ? [[row.id.slice("note:".length), row.postId]] : []));
    },
    async link(owner, noteId) {
      const row = await read<Link | undefined>(store => store.get([owner, `note:${noteId}`]));
      return row?.postId;
    },
    write: draft => {
      const snapshot = structuredClone(draft);
      return update(store => store.put(snapshot));
    },
    discard: (owner, id) => update(store => store.delete([owner, id])),
    complete(draft, postId) {
      return update(store => {
        if (draft.noteId) store.put({ kind: "link", owner: draft.owner, id: `note:${draft.noteId}`, postId } satisfies Link);
        store.delete([draft.owner, draft.id]);
      });
    },
    unlinkPost(owner, postId) {
      return update(store => {
        const request = store.index("owner").openCursor(owner);
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) return;
          const row: RecordValue = cursor.value;
          if (row.kind === "link" && row.postId === postId) {
            cursor.delete();
          }
          cursor.continue();
        };
      });
    },
  };
}

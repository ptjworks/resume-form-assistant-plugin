import type { Invoke } from "../api.ts";
import { MAX_FILE_BYTES, type FileContents, type StoredFile } from "../notes/content.ts";
import type { LocalImage } from "./privacy.ts";

export interface SourceNote {
  id: string;
  folderId: string;
  title: string;
  plainText: string;
  recordDate: string;
  recycled: boolean;
  files: StoredFile[];
}

export interface SourceNotes {
  epoch: string;
  folders: { id: string; recycled: boolean }[];
  notes: SourceNote[];
}

export async function readSourceNotes(invoke: Invoke) {
  const archive = await invoke<SourceNotes>("note_index_cmd");
  const available = new Set(archive.folders.filter(folder => !folder.recycled).map(folder => folder.id));
  return { ...archive, notes: archive.notes.filter(note => !note.recycled && available.has(note.folderId)) };
}

export async function readLocalPicture(invoke: Invoke, epoch: string, file: StoredFile): Promise<LocalImage> {
  const contents = await invoke<FileContents>("read_note_file_cmd", { epoch, id: file.id });
  if (!isPicture(contents.mime) || contents.base64.length > 4 * Math.ceil(MAX_FILE_BYTES / 3)) {
    throw new Error("请选择 10 MB 以内的 JPEG、PNG、WebP 或 GIF 图片。");
  }
  return { ...contents, id: file.id };
}

export function isPicture(mime: string) {
  return ["image/jpeg", "image/png", "image/webp", "image/gif"].includes(mime);
}

export async function loadCompanyNames(invoke: Invoke) {
  const names = new Set<string>();
  const limit = 100;
  for (let offset = 0; ; offset += limit) {
    const page = await invoke<{ items: { company: string }[]; total: number }>("list_applications_cmd", {
      args: { limit, offset },
    });
    for (const { company } of page.items) {
      if (company.trim()) names.add(company.trim());
    }
    if (!page.items.length || offset + page.items.length >= page.total) return [...names];
  }
}

export function matchedCompanies(title: string, body: string, companies: string[], excluded: string[]) {
  const text = (title + "\n" + body).normalize("NFKC").toLowerCase();
  const removed = new Set(excluded.map(tag => tag.normalize("NFKC").toLowerCase()));
  const tags: string[] = [];
  for (const company of companies) {
    const key = company.normalize("NFKC").toLowerCase();
    if (!removed.has(key) && text.includes(key) && Array.from(company).length <= 80) {
      removed.add(key);
      tags.push(company);
    }
  }
  return tags.slice(0, 12);
}

import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Invoke } from "../api.ts";
import { mountNotes } from "./view.ts";

const { recognizeImage } = vi.hoisted(() => ({ recognizeImage: vi.fn<(image: string) => Promise<string>>() }));
vi.mock("./ocr.ts", () => ({ recognizeImage }));

const source = { id: "source", name: "复盘", recycled: false };
const target = { id: "target", name: "下一轮", recycled: false };
const file = { id: "image", name: "截图.png", mime: "image/png", base64: "AA==" };

beforeEach(() => {
  localStorage.clear();
  recognizeImage.mockReset();
});

afterEach(() => { document.body.replaceChildren(); });

function button(label: string, parent: ParentNode = document) {
  const found = [...parent.querySelectorAll("button")].find(node => node.textContent === label);
  expect(found).toBeDefined();
  return found!;
}

test("folder application results are visible, and only an explicit selection is saved", async () => {
  const applications = [
    { id: "available", company: "示例科技", title: "工程师" },
    { id: "linked", company: "另一家公司", title: "设计师" }
  ];
  const invoke = vi.fn<Invoke>().mockImplementation(async <T,>(command: string, args?: Record<string, unknown>) => {
    if (command === "note_index_cmd") return {
      epoch: "archive", folders: [{ ...source, applicationId: "linked" }], notes: []
    } as T;
    if (command === "list_applications_cmd") {
      const { query } = args?.args as { query: string };
      const items = applications.filter(app => app.company.includes(query));
      return { items, total: items.length } as T;
    }
    if (command === "change_note_cmd") return "created" as T;
    throw new Error(`Unexpected command ${command}`);
  });
  const root = document.createElement("div");
  document.body.append(root);
  await mountNotes(root, invoke as Invoke, () => {}).activate();
  root.querySelector<HTMLButtonElement>('[aria-label="新建心得本"]')!.click();
  const dialog = await vi.waitFor(() => {
    const result = document.querySelector("dialog");
    expect(result).not.toBeNull();
    return result!;
  });
  const search = dialog.querySelector<HTMLInputElement>('input[type="search"]')!;
  const results = dialog.querySelector(".notes-application-results")!;
  const status = dialog.querySelector('[role="status"]')!;
  const query = (value: string) => {
    search.value = value;
    search.dispatchEvent(new Event("input"));
  };
  query("另一家");
  await vi.waitFor(() => expect(status.textContent).toBe("没有其他可关联的投递记录。"));
  expect(results.childElementCount).toBe(0);
  query("无结果");
  await vi.waitFor(() => expect(status.textContent).toBe("没有找到匹配的投递记录。"));
  query("示例");
  const match = await vi.waitFor(() => {
    const result = results.querySelector("button");
    expect(result?.textContent).toContain("示例科技");
    return result!;
  });
  search.focus();
  search.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  expect(document.activeElement).toBe(match);
  expect(dialog.querySelector(".notes-application-selection")?.hasAttribute("hidden")).toBe(true);
  match.click();
  const selection = dialog.querySelector(".notes-application-selection")!;
  expect(selection.textContent).toContain("示例科技");
  expect(selection.hasAttribute("hidden")).toBe(false);
  button("更换", selection).click();
  expect(document.activeElement).toBe(search);
  button("取消关联", selection).click();
  expect(selection.hasAttribute("hidden")).toBe(true);
  query("示例");
  await vi.waitFor(() => expect(results.querySelector("button")).not.toBeNull());
  results.querySelector("button")!.click();
  expect(invoke.mock.calls.some(([command]) => command === "change_note_cmd")).toBe(false);
  dialog.querySelector<HTMLInputElement>('input[type="text"]')!.value = "面试复盘";
  button("创建", dialog).click();
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("change_note_cmd", expect.objectContaining({
    change: expect.objectContaining({ name: "面试复盘", applicationId: "available" })
  })));
});

async function openNote(initialText: string | null) {
  let ocrText = initialText;
  let folders = [source, target];
  const invoke = vi.fn<Invoke>().mockImplementation(async <T,>(command: string, args?: Record<string, unknown>) => {
    if (command === "note_index_cmd") return {
      epoch: "archive",
      folders,
      notes: [{
        id: "note", folderId: source.id, title: "面试", recordDate: "2026-11-09", plainText: "",
        favorite: false, recycled: false, files: [{ ...file, ocrText }],
      }],
    } as T;
    if (command === "note_body_cmd") return '<div data-note-file="image"></div>' as T;
    if (command === "read_note_file_cmd") return file as T;
    if (command === "change_note_cmd") {
      const change = args?.change as { kind: string; id: string; text: string; recycled: boolean };
      if (change.kind === "ocr") { ocrText = change.text; return null as T; }
      if (change.kind === "recycleFolder") {
        folders = folders.map(folder => folder.id === change.id ? { ...folder, recycled: change.recycled } : folder);
        return null as T;
      }
    }
    throw new Error(`Unexpected command ${command}`);
  });
  const root = document.createElement("div");
  document.body.append(root);
  const notes = mountNotes(root, invoke as Invoke, () => {});
  await notes.activate();
  root.querySelector<HTMLButtonElement>('[data-folder-id="source"] .notes-folder-header > button')!.click();
  root.querySelector<HTMLButtonElement>(".notes-item")!.click();
  await vi.waitFor(() => expect(root.querySelector(".notes-ocr-toggle")).not.toBeNull());
  return { root, invoke };
}

test("re-recognition keeps corrected text searchable until a replacement is confirmed", async () => {
  const { root, invoke } = await openNote("5TAR");
  button("识别文字", root).click();
  button("校正", root).click();
  const corrected = "    STAR\n";
  root.querySelector<HTMLTextAreaElement>(".notes-ocr-content textarea")!.value = corrected;
  button("保存校正", root).click();
  await vi.waitFor(() => expect(root.querySelector(".notes-ocr-result")?.textContent).toBe(corrected));
  const search = root.querySelector<HTMLInputElement>('input[aria-label="搜索心得"]')!;
  const hits = (query: string) => {
    search.value = query;
    search.dispatchEvent(new Event("input"));
    return root.querySelectorAll(".notes-item").length;
  };

  recognizeImage.mockRejectedValueOnce(new Error("识别不可用"));
  button("重新识别", root).click();
  await vi.waitFor(() => expect(root.querySelector(".notes-ocr-state")?.textContent).toContain("识别不可用"));
  expect(hits("STAR")).toBe(1);

  recognizeImage.mockResolvedValue("new result");
  button("重新识别", root).click();
  await vi.waitFor(() => expect(root.querySelector(".notes-ocr-candidate")?.textContent).toContain("new result"));
  expect(hits("new result")).toBe(0);
  expect(hits("STAR")).toBe(1);
  button("保留当前文字", root).click();
  expect(root.querySelector(".notes-ocr-candidate")).toBeNull();
  expect(invoke.mock.calls.filter(([name]) => name === "change_note_cmd")).toHaveLength(1);

  button("重新识别", root).click();
  await vi.waitFor(() => expect(root.querySelector(".notes-ocr-candidate")).not.toBeNull());
  button("替换为新结果", root).click();
  await vi.waitFor(() => expect(root.querySelector(".notes-ocr-result")?.textContent).toBe("new result"));
  expect(hits("STAR")).toBe(0);
  expect(hits("new result")).toBe(1);
});

test("recycling a different folder keeps the current note and reading position", async () => {
  const { root, invoke } = await openNote("STAR");
  const reader = root.querySelector<HTMLElement>(".notes-document-scroll")!;
  reader.scrollTop = 120;
  reader.dispatchEvent(new Event("scroll"));
  const recycle = async (folderId: string) => {
    const group = root.querySelector(`[data-folder-id="${folderId}"]`)!;
    button("移到回收站", group).click();
    button("移到回收站", await vi.waitFor(() => {
      const dialog = document.querySelector("dialog");
      expect(dialog).not.toBeNull();
      return dialog!;
    })).click();
    await vi.waitFor(() => expect(root.querySelector(`[data-folder-id="${folderId}"]`)).toBeNull());
  };

  await recycle(target.id);
  expect(root.querySelector(".notes-document-scroll")).toBe(reader);
  expect(reader.scrollTop).toBe(120);
  expect(invoke.mock.calls.filter(([name]) => name === "note_body_cmd")).toHaveLength(1);

  await recycle(source.id);
  expect(root.querySelector(".notes-document-scroll")).toBeNull();
  expect(root.querySelector(".notes-empty h2")?.textContent).toBe("打开一篇心得");
});

// #554：心得页的新外框、三个切换、按公司筛选，以及预留的发布位。
const star = { company: "星河科技", recycled: false, applicationRecycled: false };
const library = () => ({
  epoch: "library",
  folders: [
    { id: "xh-fe", name: "星河科技 · 前端", applicationId: "a1", position: "前端工程师", ...star },
    { id: "xh-be", name: "星河科技 · 后端", applicationId: "a2", position: "后端工程师", ...star },
    { id: "ys", name: "云杉数据 · 分析", applicationId: "a3", company: "云杉数据", position: "数据分析师", recycled: false, applicationRecycled: false },
    { id: "loose", name: "没关联的", applicationId: null, company: null, position: null, recycled: false, applicationRecycled: false },
  ],
  notes: [
    { id: "n1", folderId: "xh-fe", title: "一面", recordDate: "2026-11-09", plainText: "", favorite: true, recycled: false, files: [] },
    { id: "n2", folderId: "xh-be", title: "二面", recordDate: "2026-11-12", plainText: "", favorite: false, recycled: false, files: [] },
    { id: "n3", folderId: "ys", title: "笔试", recordDate: "2026-11-10", plainText: "", favorite: true, recycled: false, files: [] },
    { id: "n4", folderId: "loose", title: "随手记", recordDate: "2026-11-11", plainText: "", favorite: false, recycled: false, files: [] },
    { id: "n5", folderId: "xh-fe", title: "旧的一面", recordDate: "2026-10-01", plainText: "", favorite: false, recycled: true, files: [] },
  ],
});

async function mountLibrary(openCommunityNote?: (id: string) => void) {
  const invoke = vi.fn<Invoke>().mockImplementation(async <T,>(command: string) => {
    if (command === "note_index_cmd") return library() as T;
    if (command === "note_body_cmd") return "<p>正文</p>" as T;
    throw new Error(`Unexpected command ${command}`);
  });
  const root = document.createElement("div");
  document.body.append(root);
  const notes = mountNotes(root, invoke as Invoke, () => {}, openCommunityNote);
  await notes.activate();
  return { root, notes, invoke };
}

const folderNames = (root: HTMLElement) =>
  [...root.querySelectorAll(".notes-folder-header > button:first-child > span:last-child")].map(node => node.textContent);
const tab = (root: HTMLElement, label: string) =>
  [...root.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(node => node.textContent?.startsWith(label))!;

test("the page is 心得 with one short line, and 全部 / 星标心得 / 回收站 are tabs with line-icon stars", async () => {
  const { root } = await mountLibrary();
  expect(root.querySelector("h1")?.textContent).toBe("心得");
  expect(root.textContent).not.toContain("笔面试心得");
  expect(root.querySelector(".notes-subtitle")?.textContent?.length).toBeLessThan(24);
  const tabs = [...root.querySelectorAll('[role="tablist"] [role="tab"]')];
  expect(tabs.map(node => node.textContent?.replace(/\s+/g, ""))).toEqual(["全部心得", "星标心得2", "回收站"]);
  expect(tab(root, "全部").getAttribute("aria-selected")).toBe("true");
  expect(root.textContent).not.toMatch(/[★☆]/);

  tab(root, "星标心得").click();
  expect(tab(root, "星标心得").getAttribute("aria-selected")).toBe("true");
  expect(tab(root, "全部").getAttribute("aria-selected")).toBe("false");
  expect([...root.querySelectorAll(".notes-item strong")].map(node => node.textContent)).toEqual(["一面", "笔试"]);
  expect(root.querySelectorAll(".notes-item .notes-favorite-star svg.notes-star.is-filled")).toHaveLength(2);

  tab(root, "回收站").click();
  expect(tab(root, "回收站").getAttribute("aria-selected")).toBe("true");
  expect([...root.querySelectorAll(".notes-item strong")].map(node => node.textContent)).toEqual(["旧的一面"]);

  tab(root, "全部").click();
  expect(folderNames(root)).toEqual(["星河科技 · 前端", "星河科技 · 后端", "云杉数据 · 分析", "没关联的"]);
});

test("the favorite button in the reader is a line star, filled only when favorited", async () => {
  const { root } = await mountLibrary();
  root.querySelector<HTMLButtonElement>('[data-folder-id="xh-fe"] .notes-folder-header > button')!.click();
  root.querySelector<HTMLButtonElement>(".notes-item")!.click();
  const favorite = await vi.waitFor(() => {
    const node = root.querySelector<HTMLButtonElement>(".notes-favorite-button");
    expect(node).not.toBeNull();
    return node!;
  });
  expect(favorite.textContent).toBe("");
  expect(favorite.getAttribute("aria-pressed")).toBe("true");
  expect(favorite.querySelector("svg.notes-star.is-filled")).not.toBeNull();
  expect(root.textContent).not.toMatch(/[★☆]/);
});

test("showCompany keeps only that company's linked folders (all positions); × shows everything again", async () => {
  const { root, notes } = await mountLibrary();
  await notes.showCompany(" 星河科技 ");
  const bar = root.querySelector<HTMLElement>(".notes-company-filter")!;
  expect(bar.hidden).toBe(false);
  expect(bar.textContent).toContain("星河科技 的心得");
  expect(folderNames(root)).toEqual(["星河科技 · 前端", "星河科技 · 后端"]);
  // 两个岗位的心得本都展开着，回收的那篇不显示。
  expect([...root.querySelectorAll(".notes-item strong")].map(node => node.textContent)).toEqual(["一面", "二面"]);
  // 星标心得页签的数字也只数这家公司的。
  expect(tab(root, "星标心得").textContent?.replace(/\s+/g, "")).toBe("星标心得1");
  tab(root, "星标心得").click();
  expect([...root.querySelectorAll(".notes-item strong")].map(node => node.textContent)).toEqual(["一面"]);
  tab(root, "全部").click();
  expect(bar.hidden).toBe(false);

  root.querySelector<HTMLButtonElement>('.notes-company-filter button[aria-label="显示全部心得"]')!.click();
  expect(bar.hidden).toBe(true);
  expect(folderNames(root)).toEqual(["星河科技 · 前端", "星河科技 · 后端", "云杉数据 · 分析", "没关联的"]);
  expect(tab(root, "星标心得").textContent?.replace(/\s+/g, "")).toBe("星标心得2");
});

test("the temporary company filter is dropped when the notes page is opened again", async () => {
  const { root, notes } = await mountLibrary();
  await notes.showCompany("云杉数据");
  expect(folderNames(root)).toEqual(["云杉数据 · 分析"]);
  await notes.activate();
  expect(root.querySelector<HTMLElement>(".notes-company-filter")!.hidden).toBe(true);
  expect(folderNames(root)).toHaveLength(4);
});

test("the publish-to-square slot exists but stays hidden and never calls the platform in phase 1", async () => {
  const { configurePlatformServices, getPlatformServices } = await import("../platform/registry.ts");
  const original = getPlatformServices();
  const preview = vi.fn();
  try {
    const { root } = await mountLibrary(preview);
    root.querySelector<HTMLButtonElement>('[data-folder-id="xh-fe"] .notes-folder-header > button')!.click();
    root.querySelector<HTMLButtonElement>(".notes-item")!.click();
    const slot = await vi.waitFor(() => {
      const node = root.querySelector<HTMLButtonElement>('[data-platform="community-remote"]');
      expect(node).not.toBeNull();
      return node!;
    });
    expect(slot.hasAttribute("data-platform-off")).toBe(true);
    expect(slot.textContent).toContain("写成帖子");
    slot.click();
    expect(preview).not.toHaveBeenCalled();
    configurePlatformServices({
      ...original,
      capabilities: { ...original.capabilities, communityRemoteEnabled: true },
    });
    slot.click();
    await vi.waitFor(() => expect(preview).toHaveBeenCalledWith("n1"));
    // 页面上没有任何别的广场入口。
    expect(root.querySelectorAll('[data-platform]:not([data-platform="community-remote"])')).toHaveLength(0);
  } finally {
    configurePlatformServices(original);
  }
});

async function openFirstNote(root: HTMLElement) {
  root.querySelector<HTMLButtonElement>('[data-folder-id="xh-fe"] .notes-folder-header > button')!.click();
  root.querySelector<HTMLButtonElement>(".notes-item")!.click();
  await vi.waitFor(() => expect(root.querySelector(".notes-read-header")).not.toBeNull());
}

test("the reader has 编辑 and a plain 删除 button, no ⋯ menu and no 移动到…; 删除 recycles after confirming", async () => {
  const invoke = vi.fn<Invoke>().mockImplementation(async <T,>(command: string) => {
    if (command === "note_index_cmd") return library() as T;
    if (command === "note_body_cmd") return "<p>正文</p>" as T;
    if (command === "change_note_cmd") return null as T;
    throw new Error(`Unexpected command ${command}`);
  });
  const root = document.createElement("div");
  document.body.append(root);
  await mountNotes(root, invoke as Invoke, () => {}).activate();
  await openFirstNote(root);
  const actions = root.querySelector<HTMLElement>(".notes-read-header .notes-actions")!;
  expect(actions.querySelector("details")).toBeNull();
  expect([...actions.querySelectorAll("button")].map(node => node.textContent?.trim()).filter(Boolean)).toEqual(["写成帖子", "编辑", "删除"]);
  expect(root.textContent).not.toContain("移动到");

  button("删除", actions).click();
  const dialog = await vi.waitFor(() => {
    const found = document.querySelector("dialog");
    expect(found).not.toBeNull();
    return found!;
  });
  expect(invoke.mock.calls.some(([command]) => command === "change_note_cmd")).toBe(false);
  button("删除", dialog).click();
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("change_note_cmd", expect.objectContaining({
    change: { kind: "recycleNote", id: "n1", recycled: true },
  })));
});

test("the editor has no ⋯ menu", async () => {
  const invoke = vi.fn<Invoke>().mockImplementation(async <T,>(command: string) => {
    if (command === "note_index_cmd") return library() as T;
    if (command === "note_body_cmd") return "<p>正文</p>" as T;
    if (command === "set_note_editing_cmd") return null as T;
    throw new Error(`Unexpected command ${command}`);
  });
  const root = document.createElement("div");
  document.body.append(root);
  await mountNotes(root, invoke as Invoke, () => {}).activate();
  await openFirstNote(root);
  button("编辑", root).click();
  const header = await vi.waitFor(() => {
    const found = root.querySelector<HTMLElement>(".notes-edit-header");
    expect(found).not.toBeNull();
    return found!;
  });
  expect(header.querySelector('summary[aria-label="更多心得操作"]')).toBeNull();
  expect(button("完成编辑", header)).toBeDefined();
});

test("a folder ⋯ menu closes on a click elsewhere and on Escape, and opening another closes the first", async () => {
  const { root } = await mountLibrary();
  const menus = () => [...root.querySelectorAll<HTMLDetailsElement>(".notes-folder-header > details.notes-menu")];
  expect(menus()).toHaveLength(4);
  const [first, second] = menus();
  first.open = true;
  document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  expect(first.open).toBe(false);

  first.open = true;
  first.querySelector("summary")!.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  expect(first.open).toBe(true);
  second.open = true;
  second.querySelector("summary")!.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  expect(first.open).toBe(false);
  expect(second.open).toBe(true);

  second.querySelector("summary")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(second.open).toBe(false);
});

test("showCompany waits for a transition that is still running instead of dropping the click", async () => {
  const { root, notes } = await mountLibrary();
  const entering = notes.activate();
  await notes.showCompany("星河科技");
  await entering;
  expect(root.querySelector<HTMLElement>(".notes-company-filter")!.hidden).toBe(false);
  expect(folderNames(root)).toEqual(["星河科技 · 前端", "星河科技 · 后端"]);
});

test("the save status inside the editor header does not pick up the page-bottom status box style", () => {
  const css = readFileSync("src/notes/notes.css", "utf8");
  expect(css).toMatch(/\.notes-heading \.notes-status \{[^}]*padding: 0;[^}]*border-top: 0;/);
});

test("the community card opens the complete inline editor and the notebook form stays open", async () => {
  const { root, notes } = await mountLibrary();
  notes.setCommunityWorkspace({ write: start => start() });
  await notes.activate();
  const rail = root.querySelector(".notes-sidebar")!;
  button("一面", root).click();
  await vi.waitFor(() => expect(root.querySelector('.ProseMirror[aria-label="心得正文"]')).not.toBeNull());
  expect(root.querySelector(".notes-sidebar")).toBe(rail);
  expect(root.querySelector(".notes-edit-header [aria-label='字体']")).not.toBeNull();
  const details = root.querySelector(".notes-editor-details")!;
  const date = details.querySelector(".notes-edit-date")!;
  expect(date.querySelector(".icon")).not.toBeNull();
  expect(date.querySelector('input[aria-label="记录日期"]')).not.toBeNull();
  expect(details.querySelector(".notes-actions > :last-child")?.textContent).toBe("返回列表");
  const toolbarEnd = root.querySelector(".notes-format-end")!;
  expect(toolbarEnd.querySelector('[aria-label="插入图片"]')).not.toBeNull();
  expect(toolbarEnd.querySelector('[aria-label="更多编辑工具"]')).not.toBeNull();
  const picker = root.querySelector<HTMLButtonElement>(".notes-picker-trigger")!;
  picker.click();
  button("新建心得本…", root).click();
  const name = root.querySelector<HTMLInputElement>('input[aria-label="心得本名称"]')!;
  await Promise.resolve();
  expect(document.activeElement).toBe(name);
  expect(name.closest("[hidden]")).toBeNull();
  expect(root.querySelector(".picker-anchor")?.contains(name)).toBe(true);
  button("返回列表", root).click();
  await vi.waitFor(() => expect(root.querySelector(".notes-collection-grid")).not.toBeNull());
});

test("the community collection deletes a single note from its card without opening the editor", async () => {
  const snapshots = library();
  const managed = snapshots.notes[3];
  const invoke = vi.fn<Invoke>().mockImplementation(async <T,>(command: string, args?: Record<string, unknown>) => {
    if (command === "note_index_cmd") return snapshots as T;
    if (command === "change_note_cmd") {
      expect(args?.change).toEqual({ kind: "recycleNote", id: managed.id, recycled: true });
      managed.recycled = true;
      return null as T;
    }
    throw new Error(`Unexpected command ${command}`);
  });
  const root = document.createElement("div");
  document.body.append(root);
  const notes = mountNotes(root, invoke as Invoke, () => {});
  notes.setCommunityWorkspace({ write: start => start() });
  await notes.activate();
  const card = button("随手记", root).closest(".notes-collection-card")!;
  button("删除", card).click();
  await vi.waitFor(() => expect(document.querySelector("dialog")).not.toBeNull());
  expect(root.querySelector(".notes-edit-header")).toBeNull();
  expect(managed.recycled).toBe(false);
  button("删除", document.querySelector("dialog")!).click();
  await vi.waitFor(() => expect(root.contains(card)).toBe(false));
  expect(root.textContent).not.toContain("随手记");
  expect(button("一面", root)).toBeDefined();
  tab(root, "回收站").click();
  const recycled = await vi.waitFor(() => button("随手记", root).closest(".notes-collection-card")!);
  expect(recycled.querySelector(".notes-collection-delete")).toBeNull();
});

test("the community Tiptap editor copies and updates OCR under the attachment without reopening the note", async () => {
  const snapshots = library();
  const attachment = { ...file, ocrText: "面识记录" };
  const managed = { ...snapshots.notes[3], files: [attachment] };
  const notesIndex = { ...snapshots, notes: [...snapshots.notes.slice(0, 3), managed] };
  const invoke = vi.fn<Invoke>().mockImplementation(async <T,>(command: string, args?: Record<string, unknown>) => {
    if (command === "note_index_cmd") return notesIndex as T;
    if (command === "note_body_cmd") return '<p>原始正文</p><div data-note-file="image"></div>' as T;
    if (command === "read_note_file_cmd") return file as T;
    if (command === "set_note_editing_cmd" || command === "save_note_cmd") return null as T;
    if (command === "change_note_cmd") {
      const change = args?.change as { kind: string; id: string; text: string };
      expect(change).toMatchObject({ kind: "ocr", id: attachment.id });
      attachment.ocrText = change.text;
      return null as T;
    }
    throw new Error(`Unexpected command ${command}`);
  });
  const copyText = vi.fn(async (_text: string) => {});
  const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { value: { writeText: copyText }, configurable: true });
  try {
    const root = document.createElement("div");
    document.body.append(root);
    const notes = mountNotes(root, invoke as Invoke, () => {});
    notes.setCommunityWorkspace({ write: start => start() });
    await notes.activate();
    button("随手记", root).click();
    await vi.waitFor(() => expect(root.querySelector(".ProseMirror [data-note-file='image']")).not.toBeNull());
    const editor = root.querySelector(".ProseMirror")!;
    const picture = editor.querySelector("[data-note-file='image']")!;
    const copy = button("复制文字", picture);
    expect(copy.closest("[hidden]")).toBeNull();
    copy.click();
    expect(copyText).toHaveBeenLastCalledWith("面识记录");

    button("识别文字", picture).click();
    button("校正", picture).click();
    picture.querySelector<HTMLTextAreaElement>('textarea[aria-label="校正图片中的文字"]')!.value = "面试记录";
    button("保存校正", picture).click();
    await vi.waitFor(() => expect(picture.querySelector(".notes-ocr-result")?.textContent).toBe("面试记录"));
    button("复制文字", picture).click();
    expect(copyText).toHaveBeenLastCalledWith("面试记录");

    recognizeImage.mockResolvedValueOnce("复试记录");
    picture.querySelector<HTMLElement>(".notes-ocr-menu > summary")!.click();
    button("重新识别", picture).click();
    await vi.waitFor(() => expect(picture.querySelector(".notes-ocr-candidate")?.textContent).toContain("复试记录"));
    button("保留当前文字", picture).click();
    expect(attachment.ocrText).toBe("面试记录");
    expect(root.querySelector(".ProseMirror")).toBe(editor);
    expect(editor.querySelector("p")?.textContent).toBe("原始正文");
    expect(invoke.mock.calls.filter(([command]) => command === "note_body_cmd")).toHaveLength(1);
    expect(button("移除附件", picture)).toBeDefined();
  } finally {
    if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});

test("inline notebook changes persist the move before the next autosave", async () => {
  const snapshots = library();
  const invoke = vi.fn<Invoke>().mockImplementation(async <T,>(command: string, args?: Record<string, unknown>) => {
    if (command === "note_index_cmd") return snapshots as T;
    if (command === "note_body_cmd") return "<p>正文</p>" as T;
    if (command === "set_note_editing_cmd" || command === "save_note_cmd") return null as T;
    if (command === "change_note_cmd") {
      const change = args?.change as { kind: string; id: string; folderId: string };
      expect(change).toEqual({ kind: "move", id: "n1", folderId: "xh-be" });
      snapshots.notes[0].folderId = change.folderId;
      return null as T;
    }
    throw new Error(`Unexpected command ${command}`);
  });
  const root = document.createElement("div");
  document.body.append(root);
  const notes = mountNotes(root, invoke as Invoke, () => {});
  notes.setCommunityWorkspace({ write: start => start() });
  await notes.activate();
  button("一面", root).click();
  await vi.waitFor(() => expect(root.querySelector(".notes-picker-trigger")).not.toBeNull());
  root.querySelector<HTMLButtonElement>(".notes-picker-trigger")!.click();
  button("星河科技 · 后端", root.querySelector(".notes-picker-popover")!).click();
  await vi.waitFor(() => expect(root.querySelector(".notes-picker-trigger")?.textContent).toContain("后端"));
  const title = root.querySelector<HTMLInputElement>(".notes-title-input")!;
  title.value = "移入后一面";
  title.dispatchEvent(new Event("input"));
  button("返回列表", root).click();
  await vi.waitFor(() => expect(root.querySelector(".notes-collection-grid")).not.toBeNull());
  const moveIndex = invoke.mock.calls.findIndex(([command]) => command === "change_note_cmd");
  const saveIndex = invoke.mock.calls.findIndex(([command, args]) => command === "save_note_cmd" &&
    (args?.draft as { folderId: string }).folderId === "xh-be");
  expect(moveIndex).toBeGreaterThanOrEqual(0);
  expect(saveIndex).toBeGreaterThan(moveIndex);
});

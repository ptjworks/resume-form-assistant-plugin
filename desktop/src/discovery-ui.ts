import type { Invoke } from "./api.ts";
import { safeHttpUrl } from "./applications-model.ts";
import { must } from "./dom.ts";

interface DiscoveryJob {
  company: string;
  title: string;
  cities: string[];
  category: "campus" | "intern";
  url: string;
  linkKind: string;
  lastSeen: string | null;
  deadline: string | null;
}

interface DiscoveryPage {
  items: DiscoveryJob[];
  hasMore: boolean;
}

export function mountDiscovery(invoke: Invoke, save: (job: DiscoveryJob) => Promise<void>) {
  const form = must<HTMLFormElement>("discovery-filter");
  const list = must("discovery-list");
  const status = must("discovery-status");
  const more = must<HTMLButtonElement>("discovery-more");
  let generation = 0;
  let offset = 0;

  function append(job: DiscoveryJob) {
    const li = document.createElement("li");
    const text = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = job.title;
    const meta = document.createElement("p");
    meta.textContent = [job.company, job.cities.join("、"), job.category === "intern" ? "实习" : "校招",
      job.deadline ? `截止 ${job.deadline}` : "截止日未注明"].filter(Boolean).join(" · ");
    const observed = document.createElement("p");
    observed.textContent = job.lastSeen ? "上次看到：" + new Date(job.lastSeen).toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai" }) : "上次观测时间未知";
    text.append(title, meta, observed);
    const actions = document.createElement("div");
    actions.className = "row";
    const url = safeHttpUrl(job.url);
    if (url) {
      const link = document.createElement("a");
      link.className = "app-quiet";
      link.href = url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = job.linkKind === "source_notice" ? "查看公告 ↗" : job.linkKind === "project_listing" ? "查看项目列表 ↗" : "打开原页 ↗";
      actions.append(link);
    }
    if (job.linkKind === "source_page" && url) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = "存到待投递";
      button.addEventListener("click", async () => {
        button.disabled = true;
        try { await save(job); }
        catch (error) { status.textContent = String(error); }
        finally { button.disabled = false; }
      });
      actions.append(button);
    }
    li.append(text, actions);
    list.append(li);
  }

  let criteria = { keyword: "", city: "", category: "", unconfirmed: false };
  async function load(reset: boolean) {
    if (reset) {
      const data = new FormData(form);
      criteria = {
        keyword: String(data.get("keyword") || ""), city: String(data.get("city") || ""),
        category: String(data.get("category") || ""), unconfirmed: data.get("availability") === "unconfirmed",
      };
      offset = 0;
      list.replaceChildren();
    }
    const request = ++generation;
    more.disabled = true;
    more.hidden = true;
    status.textContent = "正在查询本地岗位…";
    try {
      const page = await invoke<DiscoveryPage>("search_discovery_cmd", { ...criteria, offset });
      if (request !== generation) return;
      page.items.forEach(append);
      offset += page.items.length;
      status.textContent = offset ? `已显示 ${offset} 条` : "没有符合条件的岗位，可调整关键词或城市。";
      more.hidden = !page.hasMore;
    } catch (error) {
      if (request !== generation) return;
      status.textContent = String(error);
      more.hidden = reset;
    } finally {
      if (request === generation) more.disabled = false;
    }
  }

  form.addEventListener("submit", event => { event.preventDefault(); void load(true); });
  form.addEventListener("change", event => { if (event.target instanceof HTMLSelectElement) void load(true); });
  more.addEventListener("click", () => void load(false));
  return () => load(true);
}

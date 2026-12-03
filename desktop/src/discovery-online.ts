import type { Invoke } from "./api.ts";
import { must } from "./dom.ts";

interface OnlineJob {
  position: string | null;
  company: string | null;
  city: string | null;
  batch: string | null;
  deadline: string | null;
  url: string | null;
}

interface OnlinePage {
  _meta: { total: number; page: number; has_more: boolean };
  results: OnlineJob[];
}

const onlineOrigin = "https://xiaozhaobao.com.cn";
const number = new Intl.NumberFormat("zh-CN");

function jobDetailsLink(url: string | null) {
  if (!url) return;
  let parsed: URL;
  try { parsed = new URL(url); }
  catch { return; }
  if (parsed.origin !== onlineOrigin || parsed.username || parsed.password) return;
  const link = document.createElement("a");
  link.href = url;
  link.className = "app-quiet";
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = "查看校招宝详情 ↗";
  return link;
}

function jobRow(job: OnlineJob) {
  const row = document.createElement("li");
  row.className = "discovery-job";
  const heading = document.createElement("div");
  heading.className = "discovery-job-title";
  const title = document.createElement("h3");
  title.textContent = job.position || "岗位名称未注明";
  heading.append(title);
  if (job.batch) {
    const batch = document.createElement("p");
    batch.className = "discovery-kind";
    batch.textContent = job.batch;
    heading.append(batch);
  }
  const employer = document.createElement("div");
  employer.className = "discovery-employer";
  const name = document.createElement("strong");
  name.textContent = job.company || "公司未注明";
  const city = document.createElement("p");
  city.textContent = job.city || "城市未注明";
  employer.append(name, city);
  const deadline = document.createElement("div");
  deadline.className = "discovery-dates";
  deadline.textContent = job.deadline ? job.deadline + " 截止" : "截止日未注明";
  const action = document.createElement("div");
  action.className = "discovery-actions";
  const link = jobDetailsLink(job.url);
  if (link) action.append(link);
  row.append(heading, employer, deadline, action);
  return row;
}

export function mountDiscoveryOnline(invoke: Invoke) {
  const form = must<HTMLFormElement>("discovery-online-filter");
  const keyword = must<HTMLInputElement>("discovery-online-keyword");
  const city = must<HTMLInputElement>("discovery-online-city");
  const companyType = must<HTMLSelectElement>("discovery-online-company-type");
  const status = must("discovery-online-status");
  const list = must("discovery-online-results");
  const scroll = must("discovery-online-scroll");
  const pager = must("discovery-online-pager");
  const pageLabel = must("discovery-online-page");
  const previous = must<HTMLButtonElement>("discovery-online-prev");
  const next = must<HTMLButtonElement>("discovery-online-next");
  const submitButton = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  let filters = { keyword: "", city: "", companyType: "" };
  let page = 1;
  let hasMore = false;
  let loading = false;

  function syncControls() {
    submitButton.disabled = loading;
    previous.disabled = loading || page <= 1;
    next.disabled = loading || !hasMore;
    pager.hidden = page <= 1 && !hasMore;
  }

  async function load(target: number) {
    loading = true;
    syncControls();
    status.textContent = "正在查询校招宝…";
    try {
      const { _meta, results } = await invoke<OnlinePage>("search_xiaozhaobao_jobs_cmd", { ...filters, page: target });
      page = _meta.page;
      hasMore = _meta.has_more;
      list.replaceChildren(...results.map(jobRow));
      list.hidden = results.length === 0;
      scroll.scrollTop = 0;
      status.textContent = results.length
        ? `共 ${number.format(_meta.total)} 个岗位`
        : "校招宝没有返回符合条件的岗位";
      pageLabel.textContent = `第 ${page} 页`;
    } catch (error) {
      status.textContent = String(error);
    } finally {
      loading = false;
      syncControls();
    }
  }

  form.addEventListener("submit", event => {
    event.preventDefault();
    if (loading) return;
    filters = {
      keyword: keyword.value.trim(),
      city: city.value.trim().replace(/[、，]/g, ","),
      companyType: companyType.value,
    };
    page = 1;
    hasMore = false;
    list.hidden = true;
    void load(1);
  });
  previous.addEventListener("click", () => { if (!loading && page > 1) void load(page - 1); });
  next.addEventListener("click", () => { if (!loading && hasMore) void load(page + 1); });
}

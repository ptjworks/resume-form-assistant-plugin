import type { Invoke } from "./api.ts";
import { must } from "./dom.ts";
import { renderDiscoveryList, type DiscoveryListJob, type SaveDiscoveryJob } from "./discovery-list.ts";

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
const recruitmentBatches = new Map([["campus", "校招"], ["intern", "实习"]]);
const socialUnavailable = "校招宝提供校招和实习岗位。查社招请切换到 Job Radar（本地）。";

function providerJobUrl(url: string | null) {
  if (!url) return;
  try {
    const parsed = new URL(url);
    if (parsed.origin === onlineOrigin && !parsed.username && !parsed.password) return url;
  } catch {
    return;
  }
}

function onlineListJob(job: OnlineJob): DiscoveryListJob {
  const url = providerJobUrl(job.url);
  return {
    title: job.position ?? "",
    company: job.company ?? "",
    location: job.city ?? "",
    category: job.batch,
    deadline: job.deadline,
    source: url ? { url, saveUrl: url } : undefined,
  };
}

export function mountDiscoveryOnline(invoke: Invoke, save: SaveDiscoveryJob) {
  const status = must("discovery-online-status");
  const list = must("discovery-online-results");
  const scroll = must("discovery-online-scroll");
  const pager = must("discovery-online-pager");
  const pageLabel = must("discovery-online-page");
  const previous = must<HTMLButtonElement>("discovery-online-prev");
  const next = must<HTMLButtonElement>("discovery-online-next");
  let filters: { keyword: string; company: string; city: string; companyType: string; batch: string } | undefined;
  let recruitmentCategory = "";
  let page = 1;
  let hasMore = false;
  let loading = false;
  let generation = 0;

  function syncControls() {
    previous.disabled = loading || page <= 1;
    next.disabled = loading || !hasMore;
    pager.hidden = page <= 1 && !hasMore;
  }

  async function load(target: number) {
    if (!filters || loading) return;
    const request = ++generation;
    loading = true;
    syncControls();
    status.textContent = "正在查询校招宝…";
    try {
      const { _meta, results } = await invoke<OnlinePage>("search_xiaozhaobao_jobs_cmd", { ...filters, page: target });
      if (request !== generation) return;
      page = _meta.page;
      hasMore = _meta.has_more;
      renderDiscoveryList(list, results.map(onlineListJob), save, status);
      list.hidden = results.length === 0;
      scroll.scrollTop = 0;
      status.textContent = results.length
        ? `共 ${number.format(_meta.total)} 个岗位`
        : "校招宝没有返回符合条件的岗位";
      pageLabel.textContent = `第 ${page} 页`;
    } catch (error) {
      if (request === generation) status.textContent = String(error);
    } finally {
      if (request === generation) {
        loading = false;
        syncControls();
      }
    }
  }

  previous.addEventListener("click", () => { if (!loading && page > 1) void load(page - 1); });
  next.addEventListener("click", () => { if (!loading && hasMore) void load(page + 1); });

  function invalidate(message?: string) {
    if (!filters && !message) return;
    generation += 1;
    filters = undefined;
    loading = false;
    page = 1;
    hasMore = false;
    list.hidden = true;
    status.textContent = message ?? "搜索条件已更改，点击「搜索」查看结果。";
    syncControls();
  }

  function setRecruitmentCategory(category: string) {
    recruitmentCategory = category;
    if (category === "social") {
      invalidate(socialUnavailable);
      return;
    }
    if (status.textContent === socialUnavailable) status.textContent = "";
    invalidate();
  }

  function search(title: string, company: string, cities: string[], companyType: string) {
    if (loading || recruitmentCategory === "social") return;
    page = 1;
    hasMore = false;
    list.hidden = true;
    if ([title, company].some(value => /[、，,；;]/.test(value))) {
      status.textContent = "校招宝每个搜索框只能填一个关键词。请选择其中一个再搜。";
      syncControls();
      return;
    }
    filters = {
      keyword: title,
      company,
      city: cities.join(","),
      companyType,
      batch: recruitmentBatches.get(recruitmentCategory) ?? "",
    };
    return load(1);
  }

  return { search, invalidate: () => invalidate(), setRecruitmentCategory };
}

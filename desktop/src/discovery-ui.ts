import type { Invoke } from "./api.ts";
import { safeHttpUrl } from "./applications-model.ts";
import { mountDiscoveryCities } from "./discovery-cities.ts";
import { mountDiscoveryOnline } from "./discovery-online.ts";
import { must } from "./dom.ts";

interface DiscoveryJob {
  company: string;
  title: string;
  cities: string[];
  category: string;
  url: string;
  linkKind: string;
  lastSeen: string | null;
  deadline: string | null;
  unconfirmed: boolean;
}

interface DiscoveryPage {
  items: DiscoveryJob[];
  total: number;
  page: number;
  pageSize: number;
  dataAsOf: string | null;
}

type DiscoveryUpdate =
  | { status: "disabled" }
  | { status: "current" | "installed"; version: string };

const numberFormat = new Intl.NumberFormat("zh-CN");
const dateFormat = new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric", timeZone: "Asia/Shanghai" });
const categoryLabels = new Map([["campus", "校招"], ["intern", "实习"], ["social", "社招"]]);

function dateLabel(value: string | null): string | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : dateFormat.format(date);
}

export function mountDiscovery(invoke: Invoke, save: (job: DiscoveryJob) => Promise<string | void>) {
  const form = must<HTMLFormElement>("discovery-filter");
  const titleKeyword = must<HTMLInputElement>("discovery-title-keyword");
  const companyKeyword = must<HTMLInputElement>("discovery-company-keyword");
  const categories = [...form.querySelectorAll<HTMLButtonElement>("[data-discovery-category]")];
  const list = must("discovery-list");
  const older = must("discovery-unconfirmed");
  const olderList = must("discovery-unconfirmed-list");
  const status = must("discovery-status");
  const scroll = must("discovery-scroll");
  const pager = must("discovery-pager");
  const pages = must("discovery-pages");
  const pageSize = must("discovery-page-size");
  const reset = must<HTMLButtonElement>("discovery-reset");
  const empty = must("discovery-empty");
  const update = must<HTMLButtonElement>("discovery-update");
  const updateStatus = must("discovery-update-status");
  let generation = 0;
  let selectedCategory = "";
  let criteria = { titleKeyword: "", companyKeyword: "", cities: [] as string[], category: "" };
  let lastCheck = 0;
  let checking = false;
  let dataDate: string | undefined;
  let updateMessage = "";
  const localSource = must<HTMLButtonElement>("discovery-source-local");
  const onlineSource = must<HTMLButtonElement>("discovery-source-online");
  const localView = must("discovery-local");
  const onlineView = must("discovery-online");
  const localCategories = must("discovery-local-categories");
  const onlineCompanyType = must<HTMLSelectElement>("discovery-online-company-type");
  const onlineHint = must("discovery-online-search-hint");
  const online = mountDiscoveryOnline(invoke);
  const cities = mountDiscoveryCities(invoke, () => {
    online.invalidate();
    if (!localView.hidden) void submitLocal();
  });
  titleKeyword.addEventListener("input", online.invalidate);
  companyKeyword.addEventListener("input", online.invalidate);
  onlineCompanyType.addEventListener("change", online.invalidate);

  function selectSource(online: boolean) {
    if (localView.hidden === online) return;
    localSource.setAttribute("aria-pressed", String(!online));
    onlineSource.setAttribute("aria-pressed", String(online));
    localView.hidden = online;
    onlineView.hidden = !online;
    localCategories.hidden = online;
    onlineCompanyType.hidden = !online;
    onlineHint.hidden = !online;
    titleKeyword.placeholder = online ? "如 产品经理" : "如 产品、运营";
    companyKeyword.placeholder = online ? "如 国家电网" : "如 小米、美团";
    titleKeyword.title = online ? "填写一个岗位关键词" : "多个岗位用空格、逗号或顿号分隔";
    companyKeyword.title = online ? "按校招宝收录的公司名称精确查找" : "多个公司用空格、逗号或顿号分隔";
    for (const input of [titleKeyword, companyKeyword]) {
      if (online) input.setAttribute("aria-describedby", onlineHint.id);
      else input.removeAttribute("aria-describedby");
    }
    cities.setAllowCustom(online);
  }
  localSource.addEventListener("click", () => selectSource(false));
  onlineSource.addEventListener("click", () => selectSource(true));

  function renderUpdateStatus() {
    const observation = dataDate ? `岗位观测至 ${dataDate}` : "";
    updateStatus.textContent = [observation, updateMessage].filter(Boolean).join(" · ");
  }

  function jobRow(job: DiscoveryJob) {
    const li = document.createElement("li");
    li.className = "discovery-job";
    const heading = document.createElement("div");
    heading.className = "discovery-job-title";
    const title = document.createElement("h3");
    title.textContent = job.title;
    const kind = document.createElement("p");
    kind.className = "discovery-kind";
    kind.textContent = categoryLabels.get(job.category) ?? "招聘类型未注明";
    heading.append(title, kind);

    const employer = document.createElement("div");
    employer.className = "discovery-employer";
    const name = document.createElement("strong");
    name.textContent = job.company;
    const locations = document.createElement("p");
    locations.textContent = job.cities.join("、") || "城市未注明";
    employer.append(name, locations);

    const dates = document.createElement("div");
    dates.className = "discovery-dates";
    const deadline = document.createElement("span");
    const end = dateLabel(job.deadline);
    deadline.textContent = end ? end + "截止" : "截止日未注明";
    const observed = document.createElement("p");
    observed.className = "discovery-observed";
    const seen = dateLabel(job.lastSeen);
    observed.textContent = seen ? "上次看到 " + seen : "上次观测时间未知";
    dates.append(deadline, observed);

    const actions = document.createElement("div");
    actions.className = "discovery-actions";
    const url = safeHttpUrl(job.url);
    if (url) {
      const link = document.createElement("a");
      link.className = "app-quiet";
      link.href = url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = job.linkKind === "source_notice" ? "查看公告 ↗" : job.linkKind === "project_listing" ? "查看项目列表 ↗" : "打开原页 ↗";
      actions.append(link);
      if (job.linkKind === "source_page") {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = "存到待投递";
        button.addEventListener("click", async () => {
          button.disabled = true;
          try {
            const message = await save(job);
            if (message) status.textContent = message;
          }
          catch (error) { status.textContent = String(error); }
          finally { button.disabled = false; }
        });
        actions.append(button);
      }
    }
    li.append(heading, employer, dates, actions);
    return li;
  }

  function renderRows(target: HTMLElement, jobs: DiscoveryJob[]) {
    target.replaceChildren();
    if (!jobs.length) return;
    const columns = document.createElement("li");
    columns.className = "discovery-columns";
    columns.setAttribute("aria-hidden", "true");
    for (const heading of ["岗位", "公司 · 城市", "截止日期", "操作"]) {
      const label = document.createElement("span");
      label.textContent = heading;
      columns.append(label);
    }
    target.append(columns, ...jobs.map(jobRow));
  }

  function renderPager(page: DiscoveryPage, focus: boolean) {
    pages.replaceChildren();
    const last = Math.ceil(page.total / page.pageSize);
    pager.hidden = last <= 1;
    if (pager.hidden) return;
    pageSize.textContent = `每页 ${page.pageSize} 条`;

    function button(label: string, target: number, numeric: boolean) {
      const control = document.createElement("button");
      control.type = "button";
      control.textContent = label;
      control.disabled = target < 1 || target > last;
      if (numeric) {
        control.setAttribute("aria-label", `第 ${target} 页`);
        if (target === page.page) control.setAttribute("aria-current", "page");
      }
      control.addEventListener("click", () => void load(target, true));
      pages.append(control);
    }

    button("上一页", page.page - 1, false);
    const nearby = last <= 7 ? Array.from({ length: last }, (_, i) => i + 1)
      : [...new Set([1, 2, page.page - 1, page.page, page.page + 1, last])].filter(n => n >= 1 && n <= last).sort((a, b) => a - b);
    let previous = 0;
    for (const number of nearby) {
      if (number - previous > 1) pages.append("…");
      button(numberFormat.format(number), number, true);
      previous = number;
    }
    button("下一页", page.page + 1, false);
    if (focus) pages.querySelector<HTMLButtonElement>('[aria-current="page"]')?.focus({ preventScroll: true });
  }

  async function load(requestedPage: number, focus = false) {
    const request = ++generation;
    const filter = criteria;
    status.textContent = "正在查询本地岗位…";
    try {
      const page = await invoke<DiscoveryPage>("search_discovery_cmd", { ...filter, page: requestedPage });
      if (request !== generation) return;
      const recent = page.items.filter(job => !job.unconfirmed);
      const unconfirmed = page.items.filter(job => job.unconfirmed);
      renderRows(list, recent);
      renderRows(olderList, unconfirmed);
      list.hidden = recent.length === 0;
      older.hidden = unconfirmed.length === 0;
      empty.hidden = page.total !== 0;
      const first = (page.page - 1) * page.pageSize + 1;
      status.textContent = page.total
        ? `共 ${numberFormat.format(page.total)} 个岗位 · 本页 ${numberFormat.format(first)}–${numberFormat.format(first + page.items.length - 1)}`
        : "共 0 个岗位";
      dataDate = dateLabel(page.dataAsOf);
      renderUpdateStatus();
      renderPager(page, focus);
      scroll.scrollTop = 0;
    } catch (error) {
      if (request !== generation) return;
      status.textContent = String(error);
      list.hidden = true;
      older.hidden = true;
      empty.hidden = true;
      pager.hidden = true;
    }
  }

  function submitLocal() {
    criteria = {
      titleKeyword: titleKeyword.value.trim(),
      companyKeyword: companyKeyword.value.trim(),
      cities: cities.values(),
      category: selectedCategory,
    };
    reset.hidden = !(criteria.titleKeyword || criteria.companyKeyword || criteria.cities.length || selectedCategory);
    for (const button of categories) {
      button.setAttribute("aria-pressed", String(button.dataset.discoveryCategory === selectedCategory));
    }
    return load(1);
  }

  function clearFilters() {
    titleKeyword.value = "";
    companyKeyword.value = "";
    selectedCategory = "";
    cities.reset();
    online.invalidate();
    titleKeyword.focus();
    void submitLocal();
  }

  form.addEventListener("submit", event => {
    event.preventDefault();
    if (!localView.hidden) {
      void submitLocal();
      return;
    }
    void online.search(titleKeyword.value.trim(), companyKeyword.value.trim(), cities.values(), onlineCompanyType.value);
  });
  for (const button of categories) {
    button.addEventListener("click", () => {
      selectedCategory = button.dataset.discoveryCategory ?? "";
      void submitLocal();
    });
  }
  reset.addEventListener("click", clearFilters);
  must("discovery-empty-reset").addEventListener("click", clearFilters);

  async function checkForUpdate() {
    if (checking) return;
    checking = true;
    lastCheck = Date.now();
    update.disabled = true;
    updateMessage = "正在检查岗位库…";
    renderUpdateStatus();
    try {
      const result = await invoke<DiscoveryUpdate>("refresh_discovery_cmd");
      update.hidden = result.status === "disabled";
      if (result.status === "installed") {
        await Promise.all([load(1), cities.refresh()]);
      }
      updateMessage = result.status === "disabled" ? "" : result.status === "installed" ? "已更新" : "已是最新版";
    } catch (error) {
      update.hidden = false;
      updateMessage = `更新失败：${String(error)}`;
    } finally {
      renderUpdateStatus();
      update.disabled = false;
      checking = false;
    }
  }

  update.addEventListener("click", () => void checkForUpdate());
  function activateLocal() {
    if (Date.now() - lastCheck >= 24 * 60 * 60 * 1000) void checkForUpdate();
    void cities.refresh();
    return submitLocal();
  }
  return () => localView.hidden ? Promise.resolve() : activateLocal();
}

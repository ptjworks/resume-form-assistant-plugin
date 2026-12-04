interface DiscoveryApplicationDraft {
  company: string;
  title: string;
  location: string;
  url: string;
}

export type SaveDiscoveryJob = (draft: DiscoveryApplicationDraft) => Promise<string | void>;

export interface DiscoveryListJob extends Omit<DiscoveryApplicationDraft, "url"> {
  category?: string | null;
  deadline: string | null;
  lastSeen?: string | null;
  source?: { url: string; label?: string; saveUrl?: string };
}

const dateFormat = new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric", timeZone: "Asia/Shanghai" });

export function dateLabel(value: string | null): string | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : dateFormat.format(date);
}

function discoverySaveButton(
  save: SaveDiscoveryJob,
  draft: DiscoveryApplicationDraft,
  status: HTMLElement,
) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "存到待投递";
  button.addEventListener("click", async () => {
    button.disabled = true;
    try {
      const message = await save(draft);
      if (message) status.textContent = message;
    } catch (error) {
      status.textContent = String(error);
    } finally {
      button.disabled = false;
    }
  });
  return button;
}

function jobRow(job: DiscoveryListJob, save: SaveDiscoveryJob, status: HTMLElement) {
  const row = document.createElement("li");
  row.className = "discovery-job";
  const heading = document.createElement("div");
  heading.className = "discovery-job-title";
  const title = document.createElement("h3");
  title.textContent = job.title || "岗位名称未注明";
  const kind = document.createElement("p");
  kind.className = "discovery-kind";
  kind.textContent = job.category || "招聘类型未注明";
  heading.append(title, kind);

  const employer = document.createElement("div");
  employer.className = "discovery-employer";
  const name = document.createElement("strong");
  name.textContent = job.company || "公司未注明";
  const locations = document.createElement("p");
  locations.textContent = job.location || "城市未注明";
  employer.append(name, locations);

  const dates = document.createElement("div");
  dates.className = "discovery-dates";
  const deadline = document.createElement("span");
  const end = dateLabel(job.deadline);
  deadline.textContent = end ? end + "截止" : "截止日未注明";
  dates.append(deadline);
  if (job.lastSeen !== undefined) {
    const observed = document.createElement("p");
    observed.className = "discovery-observed";
    const seen = dateLabel(job.lastSeen);
    observed.textContent = seen ? "上次看到 " + seen : "上次观测时间未知";
    dates.append(observed);
  }

  const actions = document.createElement("div");
  actions.className = "discovery-actions";
  if (job.source) {
    const link = document.createElement("a");
    link.className = "app-quiet";
    link.href = job.source.url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = job.source.label ?? "打开原页 ↗";
    actions.append(link);
    if (job.source.saveUrl) {
      actions.append(discoverySaveButton(save, {
        company: job.company, title: job.title, location: job.location, url: job.source.saveUrl,
      }, status));
    }
  }
  row.append(heading, employer, dates, actions);
  return row;
}

export function renderDiscoveryList(
  target: HTMLElement,
  jobs: DiscoveryListJob[],
  save: SaveDiscoveryJob,
  status: HTMLElement,
) {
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
  target.append(columns, ...jobs.map(job => jobRow(job, save, status)));
}

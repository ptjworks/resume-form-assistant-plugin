import { readFileSync } from "node:fs";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { expect, test, vi } from "vitest";
import { mountApplications } from "./applications-ui";
import { mountDiscovery } from "./discovery-ui";
import type { Invoke } from "./api";

const job = { company:"百度", title:"AIGC产品实习生（J107208）", category:"intern", cities:["北京"],
  url:"https://talent.baidu.com/jobs/detail/INTERN/0016a3f3-f5d4-4930-b23b-a58b5dc093a8",
  linkKind:"source_page", lastSeen:"2026-12-01T08:57:29Z", deadline:null, unconfirmed:false };

test("discovery opens the source and passes the selected job through the existing save form", async () => {
  document.body.innerHTML = readFileSync("index.html", "utf8").split("<body>")[1].split("</body>")[0];
  const invoke = vi.fn(async (name: string) => {
    if (name === "refresh_discovery_cmd") return {status:"disabled"};
    if (name === "discovery_cities_cmd") return ["北京"];
    if (name === "search_discovery_cmd") return {items:[job, {...job, linkKind:"source_notice"}], total:2, page:1, pageSize:20, dataAsOf:job.lastSeen};
    if (name === "create_application_cmd") return {created:true};
    return {items:[], total:0};
  });
  const apps = mountApplications(invoke as Invoke);
  const activate = mountDiscovery(invoke as Invoke, async j => apps.prefillNewApplication(j.company,j.title,j.cities.join("、"),j.url));
  await activate();
  const list = within(document.getElementById("discovery-list")!);
  expect(list.getByText("打开原页 ↗").getAttribute("href")).toBe(job.url);
  expect(list.getByText("查看公告 ↗")).toBeTruthy();
  fireEvent.click(list.getByRole("button",{name:"存到待投递"}));
  expect(invoke).not.toHaveBeenCalledWith("create_application_cmd",expect.anything());
  const form = document.getElementById("new-job-bar")!;
  expect(form.hidden).toBe(false);
  fireEvent.submit(form);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("create_application_cmd",{args:{
    company:job.company, title:job.title,location:"北京",sourceUrl:job.url,notes:null,confirmDuplicate:false,
  }}));
});

test("discovery combines city selections with keywords and paginates across observation groups", async () => {
  document.body.innerHTML = readFileSync("index.html", "utf8").split("<body>")[1].split("</body>")[0];
  const invoke = vi.fn(async (name: string, args?: {page:number}) => {
    if (name === "refresh_discovery_cmd") return {status:"disabled"};
    if (name === "discovery_cities_cmd") return ["北京", "上海", "南京"];
    if (args?.page === 2) return {
      items:[{...job, title:"近期实习"}, {...job, title:"较早实习", unconfirmed:true}],
      total:22, page:2, pageSize:20, dataAsOf:job.lastSeen,
    };
    return {items:Array.from({length:20}, (_, i) => ({...job, title:`实习 ${i + 1}`})),
      total:22, page:1, pageSize:20, dataAsOf:job.lastSeen};
  });
  await mountDiscovery(invoke as Invoke, async () => {})();
  const section = document.getElementById("view-discovery")!;
  section.classList.remove("hidden");
  const view = within(section);
  fireEvent.input(view.getByRole("searchbox", {name:"公司或岗位关键词"}), {target:{value:"百度 产品"}});
  fireEvent.click(document.getElementById("discovery-city-trigger")!);
  const cityPanel = within(document.getElementById("discovery-city-panel")!);
  fireEvent.click(await cityPanel.findByLabelText("北京"));
  fireEvent.input(document.getElementById("discovery-city-query")!, {target:{value:"上海"}});
  fireEvent.click(cityPanel.getByLabelText("上海"));
  fireEvent.click(document.getElementById("discovery-city-done")!);
  fireEvent.click(document.querySelector('[data-discovery-category="intern"]')!);
  expect(invoke).toHaveBeenLastCalledWith("search_discovery_cmd", {keyword:"百度 产品", cities:["北京","上海"], category:"intern", page:1});
  expect(document.getElementById("discovery-city-caption")!.textContent).toBe("北京、上海");
  await waitFor(() => expect(document.getElementById("discovery-status")!.textContent).toBe("共 22 个岗位 · 本页 1–20"));

  fireEvent.click(view.getByRole("button", {name:"第 2 页"}));
  await waitFor(() => expect(document.getElementById("discovery-status")!.textContent).toBe("共 22 个岗位 · 本页 21–22"));
  expect(within(document.getElementById("discovery-list")!).getByText("近期实习")).toBeTruthy();
  expect(within(document.getElementById("discovery-unconfirmed-list")!).getByText("较早实习")).toBeTruthy();
  expect(section.querySelector('[aria-current="page"]')?.textContent).toBe("2");
});

test("discovery automatically installs the catalog on entry and checks again after a day", async () => {
  document.body.innerHTML = readFileSync("index.html", "utf8").split("<body>")[1].split("</body>")[0];
  const start = Date.parse("2026-12-01T08:00:00Z");
  const now = vi.spyOn(Date, "now").mockReturnValue(start);
  let published = "首版岗位";
  let installed = "";
  const refresh = vi.fn(async () => {
    installed = published;
    return {status:"installed", version:installed};
  });
  const invoke = async (name: string) => {
    if (name === "refresh_discovery_cmd") return refresh();
    if (name === "discovery_cities_cmd") return installed ? ["北京"] : [];
    if (!installed) throw new Error("本机还没有岗位数据包。");
    return {items:[{...job, title:installed}], total:1, page:1, pageSize:20, dataAsOf:job.lastSeen};
  };

  try {
    const activate = mountDiscovery(invoke as Invoke, async () => {});
    const list = within(document.getElementById("discovery-list")!);
    const updateStatus = document.getElementById("discovery-update-status")!;
    await activate();
    expect(await list.findByText("首版岗位")).toBeTruthy();
    await waitFor(() => expect(updateStatus.textContent).toContain("已更新"));

    published = "新版岗位";
    now.mockReturnValue(start + 23 * 60 * 60 * 1000);
    await activate();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(list.getByText("首版岗位")).toBeTruthy();

    now.mockReturnValue(start + 24 * 60 * 60 * 1000);
    await activate();
    expect(await list.findByText("新版岗位")).toBeTruthy();
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(list.queryByText("首版岗位")).toBeNull();
  } finally {
    now.mockRestore();
  }
});

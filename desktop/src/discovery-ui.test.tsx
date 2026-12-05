import { readFileSync } from "node:fs";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { expect, test, vi } from "vitest";
import { mountApplications } from "./applications-ui";
import { mountDiscovery } from "./discovery-ui";
import type { Invoke } from "./api";

const job = { company:"百度", title:"AIGC产品实习生（J107208）", category:"intern", cities:["北京"],
  url:"https://talent.baidu.com/jobs/detail/INTERN/0016a3f3-f5d4-4930-b23b-a58b5dc093a8",
  linkKind:"source_page", lastSeen:"2026-12-01T08:57:29Z", deadline:null, unconfirmed:false };

test("discovery queries only the selected catalog and presents online results as returned", async () => {
  document.body.innerHTML = readFileSync("index.html", "utf8").split("<body>")[1].split("</body>")[0];
  document.getElementById("view-discovery")!.classList.remove("hidden");
  const providerUrl = "https://xiaozhaobao.com.cn/job/42?ref=api&utm_source=api";
  const invoke = vi.fn(async (name: string, args?: {page?: number}) => {
    if (name === "refresh_discovery_cmd") return {status:"disabled"};
    if (name === "discovery_cities_cmd") return [];
    if (name === "search_xiaozhaobao_jobs_cmd") {
      return {
        _meta: {total:21, page:args?.page, has_more:args?.page === 1},
        results: [{ position:"供应商返回的关联岗位", company:"演示公司", city:"上海", batch:"校招", deadline:null, url:providerUrl }],
      };
    }
    return {items:[job], total:1, page:1, pageSize:20, dataAsOf:job.lastSeen};
  });
  const activate = mountDiscovery(invoke as Invoke, async () => {});
  await activate();
  expect(invoke.mock.calls.some(([name]) => name === "search_xiaozhaobao_jobs_cmd")).toBe(false);
  const section = within(document.getElementById("view-discovery")!);
  const title = section.getByRole<HTMLInputElement>("searchbox", {name:"岗位关键词"});
  const company = section.getByRole<HTMLInputElement>("searchbox", {name:"公司关键词"});
  const onlineSource = section.getByRole("button", {name:"校招宝（在线）"});
  expect(company.compareDocumentPosition(onlineSource) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.input(title, {target:{value:"产品、运营"}});
  fireEvent.input(company, {target:{value:"国家电网有限公司西北分部"}});

  invoke.mockClear();
  fireEvent.click(onlineSource);
  expect(document.getElementById("discovery-local")!.hidden).toBe(true);
  expect(title.value).toBe("产品、运营");
  expect(company.value).toBe("国家电网有限公司西北分部");
  await activate();
  expect(invoke).not.toHaveBeenCalled();

  const form = document.getElementById("discovery-filter")!;
  const online = within(document.getElementById("discovery-online")!);
  fireEvent.submit(form);
  expect(invoke).not.toHaveBeenCalled();
  expect(online.getByText(/请选择其中一个再搜/)).toBeTruthy();

  fireEvent.input(title, {target:{value:"产品"}});
  fireEvent.click(document.getElementById("discovery-city-trigger")!);
  const cities = within(document.getElementById("discovery-city-panel")!);
  const cityInput = cities.getByRole("searchbox", {name:"搜索城市"});
  for (const city of ["北京", "上海"]) {
    fireEvent.input(cityInput, {target:{value:city}});
    fireEvent.click(cities.getByLabelText(city));
  }
  fireEvent.click(document.getElementById("discovery-city-done")!);
  expect(section.queryByRole("combobox", {name:/公司性质/})).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
  fireEvent.submit(form);
  expect(await online.findByText("供应商返回的关联岗位")).toBeTruthy();
  expect(online.getByRole("link",{name:"打开原页 ↗"}).getAttribute("href")).toBe(providerUrl);
  const localList = document.getElementById("discovery-list")!;
  const onlineList = document.getElementById("discovery-online-results")!;
  expect(onlineList.firstElementChild?.outerHTML).toBe(localList.firstElementChild?.outerHTML);
  expect(Array.from(onlineList.firstElementChild!.children, cell => cell.textContent)).toEqual([
    "岗位", "公司 · 城市", "截止日期", "操作",
  ]);
  expect(Array.from(onlineList.children[1].children, cell => cell.className)).toEqual(
    Array.from(localList.children[1].children, cell => cell.className),
  );
  expect(invoke.mock.calls).toEqual([
    ["search_xiaozhaobao_jobs_cmd", {keyword:"产品", company:"国家电网有限公司西北分部", city:"北京,上海", batch:"", page:1}],
  ]);

  fireEvent.click(online.getByRole("button",{name:"下一页"}));
  await waitFor(() => expect(online.getByText("第 2 页")).toBeTruthy());
  expect(invoke).toHaveBeenLastCalledWith("search_xiaozhaobao_jobs_cmd",
    {keyword:"产品", company:"国家电网有限公司西北分部", city:"北京,上海", batch:"", page:2});

  fireEvent.input(title, {target:{value:""}});
  fireEvent.input(company, {target:{value:"华为"}});
  expect(online.queryByRole("heading", {name:"供应商返回的关联岗位"})).toBeNull();
  expect(online.getByText(/搜索条件已更改/)).toBeTruthy();
  fireEvent.submit(form);
  await waitFor(() => expect(online.getByText("第 1 页")).toBeTruthy());
  expect(invoke).toHaveBeenLastCalledWith("search_xiaozhaobao_jobs_cmd",
    {keyword:"", company:"华为", city:"北京,上海", batch:"", page:1});
  invoke.mockClear();
  fireEvent.click(section.getByRole("button", {name:"Job Radar（本地）"}));
  expect(company.value).toBe("华为");
  expect(invoke.mock.calls).toEqual([
    ["search_discovery_cmd", {titleKeyword:"", companyKeyword:"华为", cities:["北京","上海"], category:"", page:1}],
  ]);
});

test("returning to Job Radar keeps the current page until shared filters change", async () => {
  document.body.innerHTML = readFileSync("index.html", "utf8").split("<body>")[1].split("</body>")[0];
  const section = document.getElementById("view-discovery")!;
  section.classList.remove("hidden");
  const view = within(section);
  const localSource = view.getByRole("button", {name:"Job Radar（本地）"});
  const onlineSource = view.getByRole("button", {name:"校招宝（在线）"});
  const local = within(document.getElementById("discovery-local")!);
  const company = view.getByRole("searchbox", {name:"公司关键词"});
  const newPage = {items:[{...job, company:"华为", title:"华为研发工程师"}], total:1, page:1, pageSize:20, dataAsOf:job.lastSeen};
  let finishSearch!: (page: typeof newPage) => void;
  const newSearch = new Promise<typeof newPage>(resolve => { finishSearch = resolve; });
  const invoke = vi.fn(async (name: string, args?: {companyKeyword?: string; page?: number}) => {
    if (name === "refresh_discovery_cmd") return {status:"disabled"};
    if (name === "discovery_cities_cmd") return [];
    if (args?.companyKeyword === "华为") return newSearch;
    const page = args?.page ?? 1;
    return {items:[{...job, title:`百度第 ${page} 页岗位`}], total:21, page, pageSize:20, dataAsOf:job.lastSeen};
  });
  await mountDiscovery(invoke as Invoke, async () => {})();
  fireEvent.click(local.getByRole("button", {name:"第 2 页"}));
  await local.findByRole("heading", {name:"百度第 2 页岗位"});

  invoke.mockClear();
  fireEvent.click(onlineSource);
  fireEvent.click(localSource);
  expect(invoke).not.toHaveBeenCalled();
  expect(local.getByRole("button", {name:"第 2 页"}).getAttribute("aria-current")).toBe("page");

  fireEvent.click(onlineSource);
  fireEvent.input(company, {target:{value:"华为"}});
  fireEvent.click(localSource);
  expect(local.getByText("正在查询本地岗位…")).toBeTruthy();
  expect(local.queryByRole("heading", {name:"百度第 2 页岗位"})).toBeNull();
  expect(local.queryByRole("button", {name:"第 2 页"})).toBeNull();
  expect(invoke.mock.calls).toEqual([
    ["search_discovery_cmd", {titleKeyword:"", companyKeyword:"华为", cities:[], category:"", page:1}],
  ]);
  finishSearch(newPage);
  expect(await local.findByRole("heading", {name:"华为研发工程师"})).toBeTruthy();
});

test("the same recruitment controls map to source-specific queries", async () => {
  document.body.innerHTML = readFileSync("index.html", "utf8").split("<body>")[1].split("</body>")[0];
  const section = document.getElementById("view-discovery")!;
  section.classList.remove("hidden");
  const view = within(section);
  const invoke = vi.fn(async (name: string) => {
    if (name === "search_xiaozhaobao_jobs_cmd") return {_meta:{total:0,page:1,has_more:false}, results:[]};
    return {items:[], total:0, page:1, pageSize:20, dataAsOf:null};
  });
  mountDiscovery(invoke as Invoke, async () => {});
  fireEvent.click(view.getByRole("button", {name:"校招宝（在线）"}));
  const categories = within(view.getByRole("group", {name:"招聘类型"}));
  const form = document.getElementById("discovery-filter")!;
  for (const batch of ["校招", "实习"]) {
    fireEvent.click(categories.getByRole("button", {name:batch}));
    fireEvent.submit(form);
    await waitFor(() => expect(view.getByText("校招宝没有返回符合条件的岗位")).toBeTruthy());
    expect(invoke).toHaveBeenLastCalledWith("search_xiaozhaobao_jobs_cmd", expect.objectContaining({batch,page:1}));
  }

  invoke.mockClear();
  fireEvent.click(categories.getByRole("button", {name:"社招"}));
  expect(view.getByText(/查社招请切换到 Job Radar/)).toBeTruthy();
  fireEvent.submit(form);
  expect(invoke).not.toHaveBeenCalled();
  fireEvent.click(view.getByRole("button", {name:"Job Radar（本地）"}));
  expect(categories.getByRole("button", {name:"社招"}).getAttribute("aria-pressed")).toBe("true");
  expect(invoke).toHaveBeenCalledWith("search_discovery_cmd", expect.objectContaining({category:"social",page:1}));
});

test("discovery discards an online response when shared search conditions change", async () => {
  document.body.innerHTML = readFileSync("index.html", "utf8").split("<body>")[1].split("</body>")[0];
  const section = document.getElementById("view-discovery")!;
  section.classList.remove("hidden");
  const view = within(section);
  function pendingReply() {
    let resolve!: (response: unknown) => void;
    const promise = new Promise<unknown>(done => { resolve = done; });
    return { promise, resolve };
  }
  const first = pendingReply();
  const second = pendingReply();
  const invoke = vi.fn((name: string, args?: {company?: string}) => {
    if (name === "search_xiaozhaobao_jobs_cmd") return args?.company === "华为" ? second.promise : first.promise;
    throw new Error(name);
  });
  mountDiscovery(invoke as Invoke, async () => {});
  const company = view.getByRole("searchbox", {name:"公司关键词"});
  const form = document.getElementById("discovery-filter")!;
  fireEvent.click(view.getByRole("button", {name:"校招宝（在线）"}));
  fireEvent.input(company, {target:{value:"小米"}});
  fireEvent.submit(form);
  fireEvent.input(company, {target:{value:"华为"}});
  fireEvent.submit(form);

  function reply(position: string, employer: string) {
    return {
      _meta: {total:1, page:1, has_more:false},
      results: [{position, company:employer, city:null, batch:null, deadline:null, url:null}],
    };
  }
  second.resolve(reply("华为在招岗位", "华为"));
  expect(await view.findByText("华为在招岗位")).toBeTruthy();
  first.resolve(reply("小米在招岗位", "小米"));
  await first.promise;
  expect(view.getByText("华为在招岗位")).toBeTruthy();
  expect(view.queryByText("小米在招岗位")).toBeNull();
});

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
  const activate = mountDiscovery(invoke as Invoke, j => apps.prefillNewApplication(j.company,j.title,j.location,j.url,async () => true));
  await activate();
  const list = within(document.getElementById("discovery-list")!);
  expect(list.getByText("打开原页 ↗").getAttribute("href")).toBe(job.url);
  expect(list.getByText("查看公告 ↗")).toBeTruthy();
  fireEvent.click(list.getByRole("button",{name:"存到待投递"}));
  expect(invoke).not.toHaveBeenCalledWith("create_application_cmd",expect.anything());
  const form = document.getElementById("new-job-bar")!;
  await waitFor(() => expect(form.hidden).toBe(false));
  fireEvent.submit(form);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("create_application_cmd",{args:{
    company:job.company, title:job.title,location:"北京",sourceUrl:job.url,notes:null,confirmDuplicate:false,
  }}));
});

test("discovery saves a selected online job to applications with its original provider link", async () => {
  document.body.innerHTML = readFileSync("index.html", "utf8").split("<body>")[1].split("</body>")[0];
  const url = "https://xiaozhaobao.com.cn/job/42?ref=api&utm_source=api&utm_medium=ai_agent";
  const onlineJob = { company:"华为", position:"软件开发工程师", city:"东莞,深圳", batch:"校招", deadline:null, url };
  const invoke = vi.fn(async (name: string) => {
    if (name === "search_xiaozhaobao_jobs_cmd") {
      return { _meta:{total:2,page:1,has_more:false}, results:[
        onlineJob, {...onlineJob, position:"其他岗位", url:"https://other.example/job/42"},
      ] };
    }
    if (name === "create_application_cmd") return {created:true};
    return {items:[], total:0};
  });
  const apps = mountApplications(invoke as Invoke);
  const showApplications = vi.fn(async () => true);
  mountDiscovery(invoke as Invoke, j => apps.prefillNewApplication(j.company,j.title,j.location,j.url,showApplications));
  const discovery = document.getElementById("view-discovery")!;
  discovery.classList.remove("hidden");
  fireEvent.click(within(discovery).getByRole("button", {name:"校招宝（在线）"}));
  fireEvent.submit(document.getElementById("discovery-filter")!);
  const results = within(document.getElementById("discovery-online-results")!);
  await results.findByRole("heading", {name:onlineJob.position});
  fireEvent.click(results.getByRole("button", {name:"存到待投递"}));

  const form = document.getElementById("new-job-bar") as HTMLFormElement;
  await waitFor(() => expect(form.hidden).toBe(false));
  expect(showApplications).toHaveBeenCalledTimes(1);
  expect((document.getElementById("nb-url") as HTMLInputElement).value).toBe(url);
  expect(invoke).not.toHaveBeenCalledWith("create_application_cmd",expect.anything());
  fireEvent.submit(form);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("create_application_cmd", {args:{
    company:onlineJob.company, title:onlineJob.position, location:onlineJob.city, sourceUrl:url, notes:null, confirmDuplicate:false,
  }}));
});

test("discovery labels social jobs and filters them independently of campus jobs", async () => {
  document.body.innerHTML = readFileSync("index.html", "utf8").split("<body>")[1].split("</body>")[0];
  const invoke = vi.fn(async (name: string, args?: {category?: string}) => {
    if (name === "refresh_discovery_cmd") return {status:"disabled"};
    if (name === "discovery_cities_cmd") return ["北京"];
    const social = {...job, category:"social", title:"研发工程师"};
    const items = args?.category === "social" ? [social] : [
      {...job, title:"校招工程师", category:"campus"},
      social,
      {...job, title:"未分类岗位", category:"unknown"},
    ];
    return {items, total:items.length, page:1, pageSize:20, dataAsOf:job.lastSeen};
  });
  await mountDiscovery(invoke as Invoke, async () => {})();
  const list = within(document.getElementById("discovery-list")!);
  const socialRow = list.getByText("研发工程师").closest("li")!;
  expect(within(socialRow).getByText("社招")).toBeTruthy();
  expect(within(socialRow).queryByText("校招")).toBeNull();
  expect(list.getByText("招聘类型未注明")).toBeTruthy();
  fireEvent.click(document.querySelector('[data-discovery-category="social"]')!);
  await waitFor(() => expect(list.queryByText("校招工程师")).toBeNull());
  expect(list.getByText("研发工程师")).toBeTruthy();
});

test("discovery keeps a draft if replacement is cancelled and stays put while a save is pending", async () => {
  document.body.innerHTML = readFileSync("index.html", "utf8").split("<body>")[1].split("</body>")[0];
  let finishSave!: (result: {created: boolean}) => void;
  const pendingSave = new Promise<{created: boolean}>(resolve => { finishSave = resolve; });
  const invoke = vi.fn(async (name: string) => {
    if (name === "refresh_discovery_cmd") return {status:"disabled"};
    if (name === "discovery_cities_cmd") return ["北京"];
    if (name === "search_discovery_cmd") return {items:[job], total:1, page:1, pageSize:20, dataAsOf:job.lastSeen};
    if (name === "create_application_cmd") return pendingSave;
    return {items:[], total:0};
  });
  const apps = mountApplications(invoke as Invoke);
  const showApplications = vi.fn(async () => true);
  await mountDiscovery(invoke as Invoke, j => apps.prefillNewApplication(j.company,j.title,j.location,j.url,showApplications))();

  apps.openNewBar();
  const form = document.getElementById("new-job-bar") as HTMLFormElement;
  const company = document.getElementById("nb-company") as HTMLInputElement;
  const title = document.getElementById("nb-title") as HTMLInputElement;
  fireEvent.input(company, {target:{value:"原来的公司"}});
  fireEvent.input(title, {target:{value:"还没保存的岗位"}});
  const button = within(document.getElementById("discovery-list")!).getByRole("button",{name:"存到待投递"}) as HTMLButtonElement;
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  try {
    fireEvent.click(button);
    await waitFor(() => expect(button.disabled).toBe(false));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(showApplications).not.toHaveBeenCalled();
    expect(title.value).toBe("还没保存的岗位");

    fireEvent.submit(form);
    fireEvent.click(button);
    await waitFor(() => expect(document.getElementById("discovery-status")!.textContent).toBe("上一条岗位正在保存，请稍后再试。"));
    expect(showApplications).not.toHaveBeenCalled();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(title.value).toBe("还没保存的岗位");

    finishSave({created:true});
    await waitFor(() => expect(title.disabled).toBe(false));
    fireEvent.click(button);
    await waitFor(() => expect(title.value).toBe(job.title));
    expect(showApplications).toHaveBeenCalledTimes(1);
  } finally {
    confirm.mockRestore();
  }
});

test("discovery combines city selections with separate job and company keywords", async () => {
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
  const titleInput = view.getByRole<HTMLInputElement>("searchbox", {name:"岗位关键词"});
  const companyInput = view.getByRole<HTMLInputElement>("searchbox", {name:"公司关键词"});
  fireEvent.input(titleInput, {target:{value:"产品、运营"}});
  fireEvent.submit(document.getElementById("discovery-filter")!);
  expect(invoke).toHaveBeenLastCalledWith("search_discovery_cmd", {titleKeyword:"产品、运营", companyKeyword:"", cities:[], category:"", page:1});
  fireEvent.input(companyInput, {target:{value:"百度 美团"}});
  fireEvent.click(document.getElementById("discovery-city-trigger")!);
  const cityPanel = within(document.getElementById("discovery-city-panel")!);
  fireEvent.click(await cityPanel.findByLabelText("北京"));
  fireEvent.input(document.getElementById("discovery-city-query")!, {target:{value:"上海"}});
  fireEvent.click(cityPanel.getByLabelText("上海"));
  fireEvent.click(document.getElementById("discovery-city-done")!);
  fireEvent.click(document.querySelector('[data-discovery-category="intern"]')!);
  expect(invoke).toHaveBeenLastCalledWith("search_discovery_cmd", {titleKeyword:"产品、运营", companyKeyword:"百度 美团", cities:["北京","上海"], category:"intern", page:1});
  expect(document.getElementById("discovery-city-caption")!.textContent).toBe("北京、上海");
  await waitFor(() => expect(document.getElementById("discovery-status")!.textContent).toBe("共 22 个岗位 · 本页 1–20"));

  fireEvent.click(view.getByRole("button", {name:"第 2 页"}));
  await waitFor(() => expect(document.getElementById("discovery-status")!.textContent).toBe("共 22 个岗位 · 本页 21–22"));
  expect(within(document.getElementById("discovery-list")!).getByText("近期实习")).toBeTruthy();
  expect(within(document.getElementById("discovery-unconfirmed-list")!).getByText("较早实习")).toBeTruthy();
  expect(section.querySelector('[aria-current="page"]')?.textContent).toBe("2");
  fireEvent.click(view.getByRole("button", {name:"清空筛选"}));
  expect(titleInput.value).toBe("");
  expect(companyInput.value).toBe("");
  expect(invoke).toHaveBeenLastCalledWith("search_discovery_cmd", {titleKeyword:"", companyKeyword:"", cities:[], category:"", page:1});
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

import { readFileSync } from "node:fs";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { expect, test, vi } from "vitest";
import { mountApplications } from "./applications-ui";
import { mountDiscovery } from "./discovery-ui";
import type { Invoke } from "./api";

test("discovery opens the source and passes the selected job through the existing save form", async () => {
  document.body.innerHTML = readFileSync("index.html", "utf8").split("<body>")[1].split("</body>")[0];
  const job = { company:"百度", title:"AIGC产品实习生（J107208）", category:"intern", cities:["北京"],
    url:"https://talent.baidu.com/jobs/detail/INTERN/0016a3f3-f5d4-4930-b23b-a58b5dc093a8",
    linkKind:"source_page", lastSeen:"2026-12-01T08:57:29Z", deadline:null };
  const invoke = vi.fn(async (name: string) => {
    if (name === "refresh_discovery_cmd") return {status:"disabled"};
    if (name === "search_discovery_cmd") return {items:[job, {...job, linkKind:"source_notice"}], hasMore:false};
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

import { test, expect } from "../harness/fixture-test.mjs";

test("custom-element.html: real Element Plus 2.14.6 Select, Cascader, rejection, and empty multi-select", async ({ offlineHarness }) => {
  await offlineHarness.openFixture("/tests/fixtures/control-adapters/custom-element.html");
  const result = await offlineHarness.page.evaluate(() => window.runCases());

  expect(result.degree.ok, JSON.stringify(result.degree)).toBe(true);
  expect(result.degree.final?.ok).toBe(true);
  expect(result.model.degree).toBe("master");

  expect(result.region.ok, JSON.stringify(result.region)).toBe(true);
  expect(result.region.final?.ok).toBe(true);
  expect(result.model.place).toEqual(["gd", "sz", "ns"]);

  expect(result.reject.ok).toBe(false);
  expect(result.reject.final).toBeNull();

  expect(result.scan).toEqual([
    { label: "学历", kind: "custom-select" },
    { label: "籍贯", kind: "cascader" },
    { label: "拒绝选择", kind: "custom-select" },
  ]);

  // Calibrated against current multi-select product behavior (#429 / tests/multi-select.test.js):
  // an empty Element Plus multiple select is recognized once opened, picks all requested tags,
  // commits to Vue v-model, closes the popper, and passes final read-only check.
  const multi = await offlineHarness.page.evaluate(() => window.runMultiCase());
  expect(multi.operation.ok, JSON.stringify(multi)).toBe(true);
  expect(multi.final?.ok, JSON.stringify(multi.final)).toBe(true);
  expect(multi.modelValue).toEqual(["en", "ja"]);
  expect(multi.tags).toEqual(["英语", "日语"]);

  // Real Element Plus 2.14.6 remote filterable selects (#797/#798):
  // 1) remote loading ("加载中") -> waits & commits, reporting remote=true
  // 2) annotated major returning "无匹配数据" -> strips direction suffix & commits standard major
  // 3) confirmed empty ("无匹配数据") -> reports no_option_match with hasOptions=false (not options_not_rendered)
  // 4) slow loading that never finishes -> reports options_timeout with remote=true & spinner=true
  const remote = await offlineHarness.page.evaluate(() => window.runRemoteCases());

  expect(remote.direct.op.ok, JSON.stringify(remote.direct)).toBe(true);
  expect(remote.direct.final?.ok, JSON.stringify(remote.direct)).toBe(true);
  expect(remote.direct.op.observed?.shape?.remote).toBe(true);
  expect(remote.direct.op.observed?.shape?.search).toBe(true);
  expect(remote.model.direct).toBe("cs");

  expect(remote.fallback.op.ok, JSON.stringify(remote.fallback)).toBe(true);
  expect(remote.fallback.final?.ok, JSON.stringify(remote.fallback)).toBe(true);
  expect(remote.fallback.queries).toEqual(["计算机科学与技术（人工智能方向）", "计算机科学与技术"]);
  expect(remote.model.fallback).toBe("cs");

  expect(remote.empty.op.ok, JSON.stringify(remote.empty)).toBe(false);
  expect(remote.empty.op.reason, JSON.stringify(remote.empty)).toBe("no_option_match");
  expect(remote.empty.op.observed?.hasOptions).toBe(false);
  expect(remote.empty.op.observed?.shape?.remote).toBe(true);
  expect(remote.model.empty).toBe("");

  expect(remote.timeout.op.ok, JSON.stringify(remote.timeout)).toBe(false);
  expect(remote.timeout.op.reason, JSON.stringify(remote.timeout)).toBe("options_timeout");
  expect(remote.timeout.op.observed?.hasOptions).toBe(false);
  expect(remote.timeout.op.observed?.shape?.remote).toBe(true);
  expect(remote.timeout.op.observed?.shape?.spinner).toBe(true);
  expect(remote.model.timeout).toBe("");
});

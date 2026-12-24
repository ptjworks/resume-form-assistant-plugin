import assert from "node:assert/strict";
import test from "node:test";
import { createFeatureSwitch, type AccountHandle, type FeatureHost, type SwitchConfig } from "./feature-switch.ts";
import { configurePlatformServices, getPlatformServices } from "./registry.ts";
import { createLocalOnlyPlatform } from "./local-only.ts";

const root = { querySelectorAll: () => [] } as unknown as ParentNode;

function setup(initial: SwitchConfig) {
  configurePlatformServices(createLocalOnlyPlatform());
  const state = { config: initial, retire: true, showable: true, readFails: false };
  const log: string[] = [];
  const account: AccountHandle & { enabled: boolean[] } = {
    enabled: [],
    setEnabled(value) { this.enabled.push(value); },
  };
  const host: FeatureHost<typeof account, { id: number }> = {
    readConfig: async () => {
      if (state.readFails) throw new Error("no host");
      return state.config;
    },
    mountAccount: async () => { log.push("mountAccount"); return account; },
    mountCommunity: async () => { log.push("mountCommunity"); return { id: 1 }; },
    showCommunity: () => { log.push("show"); return state.showable; },
    retireCommunity: async () => { log.push("retire"); return state.retire; },
  };
  return { state, log, account, host, control: createFeatureSwitch(root, host) };
}
const caps = () => getPlatformServices().capabilities;
const on = { enabled: true, community_enabled: true };
const accountOnly = { enabled: true, community_enabled: false };
const off = { enabled: false, community_enabled: false };

test("everything off at boot mounts nothing and keeps the entries hidden", async () => {
  const { log, control } = setup(off);
  await control.refresh();
  assert.deepEqual(log, []);
  assert.equal(caps().accountEnabled, false);
  assert.equal(caps().communityRemoteEnabled, false);
});

test("a flag that arrives after boot mounts each part once, even after off and on again", async () => {
  const { state, log, control } = setup(off);
  await control.refresh();
  state.config = on;
  await control.refresh();
  assert.deepEqual(log, ["mountAccount", "mountCommunity", "show"]);
  assert.equal(caps().accountEnabled, true);
  assert.equal(caps().communityRemoteEnabled, true);

  state.config = off;
  await control.refresh();
  assert.equal(caps().communityRemoteEnabled, false);
  assert.equal(caps().accountEnabled, false);

  state.config = on;
  await control.refresh();
  await control.refresh();
  assert.equal(log.filter(item => item === "mountAccount").length, 1);
  assert.equal(log.filter(item => item === "mountCommunity").length, 1);
  assert.equal(caps().communityRemoteEnabled, true);
});

test("turning community off retires it and gives the notes tab back", async () => {
  const { state, log, control } = setup(on);
  await control.refresh();
  state.config = accountOnly;
  await control.refresh();
  assert.deepEqual(log.slice(-1), ["retire"]);
  assert.equal(caps().accountEnabled, true);
  assert.equal(caps().communityRemoteEnabled, false);
});

test("account off hides the account entries and tells the drawer", async () => {
  const { state, account, control } = setup(on);
  await control.refresh();
  state.config = off;
  await control.refresh();
  assert.deepEqual(account.enabled, [true, false]);
  assert.equal(caps().accountEnabled, false);
});

test("a failed editor exit still disables cloud access and schedules retirement again", async () => {
  const { state, host, control } = setup(on);
  await control.refresh();
  let attempts = 0;
  const changes: SwitchConfig[] = [];
  host.configChanged = config => changes.push(config);
  host.retireCommunity = async () => {
    if (++attempts === 1) throw new Error("editor busy");
    return true;
  };
  state.config = off;
  await control.refresh();
  assert.equal(caps().accountEnabled, false);
  assert.equal(caps().communityRemoteEnabled, false);
  assert.deepEqual(changes, [off]);
  control.retryPending();
  await control.refresh();
  assert.equal(attempts, 2);
  assert.equal(changes.length, 3);
});

test("if the user chooses to stay, nothing is torn down until the next try", async () => {
  const { state, log, control } = setup(on);
  await control.refresh();
  state.config = off;
  state.retire = false;
  await control.refresh();
  // 社区还摆在界面上，账号入口也留着。
  assert.equal(caps().communityRemoteEnabled, true);
  assert.equal(caps().accountEnabled, true);
  control.retryPending();
  await control.refresh();
  assert.equal(log.filter(item => item === "retire").length, 3);
  state.retire = true;
  control.retryPending();
  await control.refresh();
  assert.equal(caps().communityRemoteEnabled, false);
  assert.equal(caps().accountEnabled, false);
  // 收完之后不再重试。
  const before = log.length;
  control.retryPending();
  await control.refresh();
  assert.equal(log.slice(before).includes("retire"), false);
});

test("community that cannot be shown yet waits for the user to leave the notes page", async () => {
  const { state, log, control } = setup(off);
  await control.refresh();
  state.config = on;
  state.showable = false;
  await control.refresh();
  assert.equal(caps().communityRemoteEnabled, false);
  state.showable = true;
  control.retryPending();
  await control.refresh();
  assert.equal(caps().communityRemoteEnabled, true);
  assert.equal(log.filter(item => item === "mountCommunity").length, 1);
});

test("an unreadable config counts as off", async () => {
  const { state, control } = setup(on);
  await control.refresh();
  state.readFails = true;
  await control.refresh();
  assert.equal(caps().accountEnabled, false);
  assert.equal(caps().communityRemoteEnabled, false);
});

test("community on without account on is treated as off", async () => {
  const { control, state, log } = setup({ enabled: false, community_enabled: true });
  await control.refresh();
  assert.deepEqual(log, []);
  assert.equal(caps().communityRemoteEnabled, false);
  state.config = on;
});

test("events are delivered through the same queue and ignore the payload", async () => {
  const { state, log, control } = setup(off);
  let handler: (() => void) | undefined;
  control.watch(async (_name, next) => { handler = next; });
  await control.refresh();
  state.config = on;
  handler!();
  await control.refresh();
  assert.ok(log.includes("mountCommunity"));
  control.watch(undefined);
});

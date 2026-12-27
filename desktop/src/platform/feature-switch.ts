// 账号和在线社区的远端开关（#606）在前端的落点。
//
// 开关的真值在 Rust（`platform_switch.rs`），这里只做两件事：
// 1. 启动时按它挂载账号、社区，最多各挂一次；
// 2. 收到 `platform-switch-changed` 就重新读一遍真值（不信事件载荷，免得乱序），
//    把界面切到对应的状态：开→关时收起入口、把「心得」还回来；关→开时再显示出来。
//
// 开关被关掉时，Rust 那边已经拒绝所有账号/社区请求。这里的收尾可以晚一点，
// 所以用户正在写东西、选择留下时不强拆，等他下次切页再收。

import type { Invoke } from "../api.ts";
import { configurePlatformServices, getPlatformServices } from "./registry.ts";
import { applyPlatformVisibility } from "./visibility.ts";
import type { NetworkChoice } from "./types.ts";

export const SWITCH_EVENT = "platform-switch-changed";

export interface SwitchConfig {
  enabled: boolean;
  community_enabled?: boolean;
  configured?: boolean;
  ordinary_available?: boolean;
  network_choice?: NetworkChoice;
  switch_pending?: boolean;
  region?: string | null;
}

/** 账号界面挂载后给出的句柄。 */
export interface AccountHandle {
  /** 开关关掉时收起抽屉；重新打开时重新核对登录状态。不动钥匙串里的会话。 */
  setEnabled(enabled: boolean, choice?: NetworkChoice, communityEnabled?: boolean): void;
}

export interface FeatureHost<Account extends AccountHandle, Community> {
  readConfig(): Promise<SwitchConfig>;
  /** 只在第一次需要账号时调用；挂不上（没有宿主）返回空。 */
  mountAccount(): Promise<Account | undefined | void>;
  /** 只调用一次。 */
  mountCommunity(account: Account): Promise<Community>;
  /**
   * 让社区入口生效（隐藏「心得」页签等）。用户这会儿正停在独立的「心得」页时不换，返回 false，
   * 等他离开再试。
   */
  showCommunity(community: Community): boolean;
  /** Fence cloud presentation immediately, before account session is retired. */
  pauseCommunity?(community: Community): void;
  configChanged?(config: SwitchConfig): void;
  /** 把社区收起来并把「心得」还回去。用户选择留下就返回 false，之后再试。 */
  retireCommunity(community: Community): Promise<boolean>;
}

export interface Flags {
  account: boolean;
  community: boolean;
}

/** 按有效值更新能力开关和页面入口的显示。 */
export function applyFlags(root: ParentNode, flags: Flags, config?: SwitchConfig): void {
  const services = getPlatformServices();
  configurePlatformServices({
    ...services,
    capabilities: {
      ...services.capabilities,
      accountEnabled: flags.account,
      communityRemoteEnabled: flags.community,
      ...(config?.configured === undefined ? {} : { networkConfigured: config.configured,
        networkChoice: config.network_choice, networkOrdinaryAvailable: config.ordinary_available }),
    },
  });
  applyPlatformVisibility(root, getPlatformServices().capabilities);
}

export function createFeatureSwitch<Account extends AccountHandle, Community>(
  root: ParentNode,
  host: FeatureHost<Account, Community>,
) {
  let account: Account | undefined;
  let community: Community | undefined;
  /** 界面上现在摆着的状态。 */
  let shown: Flags = { account: false, community: false };
  let pending = false;
  let queue: Promise<void> = Promise.resolve();

  async function apply(): Promise<void> {
    let config: SwitchConfig;
    try {
      config = await host.readConfig();
    } catch {
      // 读不到就当作关，同样要收尾。
      config = { enabled: false };
    }
    const want: Flags = { account: config.enabled, community: config.enabled && config.community_enabled === true };
    pending = false;

    if (want.account && !account) {
      try {
        account = (await host.mountAccount()) || undefined;
      } catch {
        account = undefined;
      }
    }
    if (!account) {
      want.account = false;
      want.community = false;
    }
    if (!want.community && community !== undefined) host.pauseCommunity?.(community);
    account?.setEnabled(want.account, config.network_choice, want.community);

    let retireFailed = false;
    let next: Flags = { account: want.account, community: shown.community };
    if (want.community && account) {
      try {
        community ??= await host.mountCommunity(account);
        if (host.showCommunity(community)) next.community = true;
        else pending = true;
      } catch {
        // 社区挂不上不影响账号和本机功能。
        next.community = false;
      }
    } else if (shown.community && community !== undefined) {
      try {
        if (await host.retireCommunity(community)) next.community = false;
        else pending = true;
      } catch {
        // Keep the editor mounted for a retry, but publish the disabled flags now.
        retireFailed = pending = true;
      }
    } else {
      next.community = false;
    }
    // 社区还没收起来时，账号入口也先留着：社区页里要用。
    if (next.community) next = { account: true, community: true };
    shown = next;
    applyFlags(root, config.configured || retireFailed ? { account: want.account, community: want.community && shown.community } : shown, config);
    host.configChanged?.(config);
  }

  /** 重新读真值并切换界面。调用被串成一队，后来的永远在先来的之后。 */
  function refresh(): Promise<void> {
    queue = queue.then(apply, apply).catch(() => {});
    return queue;
  }

  return {
    refresh,
    /** 上次因为用户在写东西没能收起或显示的，现在再试一次。 */
    retryPending(): void {
      if (pending) void refresh();
    },
    watch(listen: ((name: string, handler: () => void) => Promise<unknown>) | undefined): void {
      if (!listen) return;
      void Promise.resolve(listen(SWITCH_EVENT, () => void refresh())).catch(() => {});
    },
  };
}

/** `platform_account_config` 的读取，给 main.ts 用。 */
export function configReader(invoke: Invoke | undefined): () => Promise<SwitchConfig> {
  return async () => (invoke ? await invoke<SwitchConfig>("platform_account_config") : { enabled: false });
}

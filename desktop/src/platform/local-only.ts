import type { AuthService } from "./auth.ts";
import type { CloudSyncService } from "./cloud-sync.ts";
import type { CommunityService } from "./community.ts";
import type { OnboardingService } from "./onboarding.ts";
import type { PlatformServices } from "./registry.ts";
import { PlatformUnavailableError } from "./types.ts";
import type { AuthSession, PlatformCapabilities } from "./types.ts";

/** Phase 1：平台相关能力全部关闭。 */
const LOCAL_CAPABILITIES: PlatformCapabilities = {
  accountEnabled: false,
  requireAuthOnLaunch: false,
  cloudSyncEnabled: false,
  communityRemoteEnabled: false,
  spotlightOnboardingEnabled: false,
};

const unavailable = (what: string): Promise<never> =>
  Promise.reject(new PlatformUnavailableError(`${what}需要平台服务，当前版本暂未开放。`));

function localAuth(): AuthService {
  const guest = (): AuthSession => ({ user: null, mode: "local_guest" });
  return {
    getSession: async () => guest(),
    subscribe: () => () => {},
    loginWithEmailOtp: () => unavailable("登录"),
    logout: async () => {},
    updateCareerStatus: () => unavailable("更新职业状态"),
  };
}

function localCloudSync(): CloudSyncService {
  return {
    getPreferences: async () => ({ syncAiConfig: false, syncResumeAndApplications: false }),
    updatePreferences: () => unavailable("更新云同步偏好"),
    getStatus: async () => ({ state: "disabled_phase1" }),
    unlockVault: () => unavailable("解锁云同步"),
    triggerSyncNow: () => unavailable("立即同步"),
  };
}

function localCommunity(): CommunityService {
  return {
    preview: () => unavailable("社区预览"),
    feed: () => unavailable("社区列表"),
    profile: () => unavailable("社区主页"),
    connections: () => unavailable("关注名单"),
    comments: () => unavailable("评论"),
    commentAnchor: () => unavailable("评论定位"),
    notifications: () => unavailable("消息"),
    memberState: () => unavailable("互动"),
    poll: () => unavailable("投票"),
    interact: () => unavailable("互动"),
    bookmarks: () => unavailable("查看收藏"),
    postActions: () => unavailable("查看收藏"),
    favorite: () => unavailable("收藏帖子"),
    detail: () => unavailable("帖子详情"),
    image: () => unavailable("查看图片"),
    rules: () => unavailable("社区规范"),
    requestStatus: () => unavailable("核对提交结果"),
    save: () => unavailable("保存帖子"),
    delete: () => unavailable("删除帖子"),
  };
}

function localOnboarding(): OnboardingService {
  return {
    shouldRunSpotlightTour: async () => false,
    getSpotlightSteps: () => [],
    completeTour: async () => {},
    replayTour: async () => {},
  };
}

/** 本机实现：全部功能离线可用，需要服务器的方法统一抛 PlatformUnavailableError。 */
export function createLocalOnlyPlatform(): PlatformServices {
  return {
    capabilities: { ...LOCAL_CAPABILITIES },
    auth: localAuth(),
    cloudSync: localCloudSync(),
    community: localCommunity(),
    onboarding: localOnboarding(),
  };
}

import manifest from "../../../docs/platform-policy-review.json";
import userAgreement from "../../../docs/user-agreement.md?raw";
import privacyPolicy from "../../../docs/privacy-policy.md?raw";
import overseasNotice from "../../../docs/overseas-data-notice.md?raw";
import communityRules from "../../../docs/community-rules.md?raw";

const documents = {
  userAgreement: { title: "用户协议", text: userAgreement },
  privacyPolicy: { title: "隐私政策", text: privacyPolicy },
  overseasNotice: { title: "境外数据告知", text: overseasNotice },
  communityRules: { title: "社区规范", text: communityRules },
};
export type PolicyDocument = keyof typeof documents;

export const registrationPolicyActions = ["age", "agreement", "privacy", "overseas"] as const;
type RegistrationAction = typeof registrationPolicyActions[number];
export type RegistrationConfirmation = {
  mode: "test" | "formal";
  version: string;
  actions: Record<RegistrationAction, { confirmed: true; version: string; sha256: string | null }>;
};

export function registrationPolicyMatches(local: RegistrationConfirmation, remote: unknown): boolean {
  if (!remote || typeof remote !== "object" || Array.isArray(remote)) return false;
  const binding = remote as { mode?: unknown; version?: unknown; actions?: Record<string, { version?: unknown; sha256?: unknown }> };
  return binding.mode === local.mode && binding.version === local.version && !!binding.actions &&
    Object.keys(binding.actions).sort().join(",") === "age,agreement,overseas,privacy" &&
    registrationPolicyActions.every(action => binding.actions?.[action]?.version === local.actions[action].version &&
      binding.actions?.[action]?.sha256 === local.actions[action].sha256);
}

export const policyReviewMessage = "账号和社区协议仍在审核，当前版本暂不能注册或发布。";

export function platformPolicy(): {
  reviewMode: boolean;
  registrationVersion: string | null;
  registrationConfirmation: RegistrationConfirmation | null;
  communityVersion: string | null;
  communitySha256: string | null;
} {
  // Dev Rust builds only use the explicitly configured test project. Vite's
  // production build intentionally never enables review mode, including beta.
  const textsPresent = Object.values(documents).every(document => Boolean(document.text.trim()));
  const reviewMode = import.meta.env.DEV && textsPresent;
  const approved = textsPresent && manifest.confirmedBy === "maintainer" && Object.values(manifest.documents).every(document =>
    document.status === "approved" && Boolean(document.version) && Boolean(document.sha256));
  const registrationReady = approved && manifest.registration.status === "ready" &&
    Boolean(manifest.registration.consentVersion) && manifest.registration.consentVersion !== manifest.testVersions.registration;
  const communityReady = approved && manifest.community.status === "ready" &&
    Boolean(manifest.community.rulesVersion) && manifest.community.rulesVersion === manifest.documents.communityRules.version &&
    manifest.community.rulesVersion !== manifest.testVersions.community;
  const registrationVersion = reviewMode ? manifest.testVersions.registration : registrationReady ? manifest.registration.consentVersion : null;
  let registrationConfirmation: RegistrationConfirmation | null = null;
  if (registrationVersion) {
    const evidence = (key: PolicyDocument) => ({ confirmed: true as const,
      version: reviewMode ? registrationVersion : manifest.documents[key].version!,
      sha256: reviewMode ? null : manifest.documents[key].sha256!,
    });
    registrationConfirmation = {
      mode: reviewMode ? "test" : "formal", version: registrationVersion,
      actions: { age: evidence("userAgreement"), agreement: evidence("userAgreement"),
        privacy: evidence("privacyPolicy"), overseas: evidence("overseasNotice") },
    };
  }
  return {
    reviewMode,
    registrationVersion,
    registrationConfirmation,
    communityVersion: reviewMode ? manifest.testVersions.community : communityReady ? manifest.community.rulesVersion : null,
    communitySha256: !reviewMode && communityReady ? manifest.documents.communityRules.sha256 : null,
  };
}

// Markdown is shown as read-only text. Even a pasted HTML tag or script stays
// text, and there is no navigation to a mutable remote copy or external URL.
export function policyDisclosure(root: Document, key: PolicyDocument, reviewMode: boolean): HTMLDetailsElement {
  const { title, text } = documents[key];
  if (!reviewMode && (manifest.confirmedBy !== "maintainer" || manifest.documents[key].status !== "approved" || !text.trim())) {
    throw new Error("Unapproved policy disclosure");
  }
  const details = root.createElement("details");
  details.className = "platform-policy-disclosure";
  const summary = root.createElement("summary");
  const version = manifest.documents[key].version;
  summary.textContent = reviewMode ? `查看${title}全文（审阅稿）` : `查看${title}全文（${version}）`;
  const full = root.createElement("pre");
  full.className = "platform-policy-text";
  full.tabIndex = 0;
  full.textContent = text;
  details.append(summary, full);
  return details;
}

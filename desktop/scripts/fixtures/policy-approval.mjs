import { sha256 } from "../check-desktop-release.js";
import draftFixture from "./policy-draft.json" with { type: "json" };

export function policyFixture() {
  const documents = {
    userAgreement: "user-agreement.md", privacyPolicy: "privacy-policy.md",
    overseasNotice: "overseas-data-notice.md", communityRules: "community-rules.md",
  };
  const contents = Object.fromEntries(Object.values(documents).map(file => [file, Buffer.from(`Reviewed text fixture ${file}\n`)]));
  const approved = {
    confirmedBy: "maintainer",
    documents: Object.fromEntries(Object.entries(documents).map(([key, file]) => [key, {
      status: "approved", version: `${key}-2027-01`, sha256: sha256(contents[file]),
    }])),
    registration: { status: "ready", consentVersion: "registration-2027-01" },
    community: { status: "ready", rulesVersion: "communityRules-2027-01" },
    testVersions: { ...draftFixture.testVersions },
  };
  return { approved, draft: structuredClone(draftFixture), contents };
}

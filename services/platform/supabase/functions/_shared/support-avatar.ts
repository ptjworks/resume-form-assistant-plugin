import { cleanupSupportAvatar } from "./account.ts";
import { communityReply, communityServer } from "./community.ts";
import { verifiedCaseIdentity } from "./support-mail.ts";
import { type Dependencies, response, uuid } from "./supabase-http.ts";

function id(value: unknown): value is string {
  return typeof value === "string" && uuid.test(value);
}

export async function supportAvatar(
  deps: Dependencies,
  actor: string,
  body: Record<string, unknown>,
) {
  const { operation, target, version, expected_image, expected_preset } = body;
  const removing = operation === "case_avatar_remove";
  const invalid = () => response(400, { error: "invalid_interaction" });
  if (
    (!removing && operation !== "case_avatar_check") || !id(body.id) ||
    !id(target) || !Number.isInteger(version) || typeof version !== "number" ||
    version < 1 || version > 2_147_483_647 || body.request_checked !== true
  ) return invalid();
  const accepted = [
    "operation",
    "id",
    "version",
    "target",
    "message_id",
    "recipient",
    "identity_checked",
    "request_checked",
    ...(removing
      ? ["request_id", "expected_state", "expected_image", "expected_preset"]
      : []),
  ];
  if (Object.keys(body).some((key) => !accepted.includes(key))) {
    return invalid();
  }
  const identity = await verifiedCaseIdentity(body);
  if (!identity) return invalid();
  const params = {
    id: body.id,
    version,
    target,
    ...identity,
    request_checked: true,
  };
  if (removing) {
    if (
      !id(body.request_id) || typeof body.expected_state !== "string" ||
      !/^[0-9a-f]{64}$/.test(body.expected_state) ||
      !(id(expected_image) && expected_preset === null ||
        expected_image === null && typeof expected_preset === "string" &&
          ["mountain", "leaf", "moon"].includes(expected_preset))
    ) return invalid();
    Object.assign(params, {
      request_id: body.request_id,
      expected_state: body.expected_state,
      expected_image,
      expected_preset,
    });
  }
  const { rpc } = communityServer(deps);
  const result = await rpc<Record<string, unknown>>("platform_support_avatar", {
    actor,
    operation,
    params,
  });
  if (
    !result.error && removing && result.removed === true &&
    result.storage === "pending" && id(expected_image)
  ) {
    // A retry checks the same case receipt, owner and exact original object
    // before attempting reclamation again. Never sweep unrelated uploads.
    if (await cleanupSupportAvatar(deps, target, expected_image)) {
      result.storage = "reclaimed";
    }
  }
  return communityReply(result);
}

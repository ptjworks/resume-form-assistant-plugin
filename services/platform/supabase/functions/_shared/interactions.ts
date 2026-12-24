import { cleanupRetiredAvatars } from "./account.ts";
import {
  activeCommunityRules,
  boundedInteger,
  cleanupCommunityObjects,
  communityInput,
  communityPolicySubmission,
  communityReply,
  communityServer,
  hasPersonalInformation,
  validText,
} from "./community.ts";
import {
  type Dependencies,
  isTimestamp,
  response,
  uuid,
} from "./supabase-http.ts";

function validId(value: unknown): value is string {
  return typeof value === "string" && uuid.test(value);
}

export async function interact(
  deps: Dependencies,
  request: Request,
  actor: string,
) {
  const body = await communityInput(request, 16_384);
  if (!body) return response(400, { error: "invalid_interaction" });

  const { operation, post_id, comment_id, notification_id } = body;
  let action: { rpc: string; args: object };
  switch (operation) {
    case "comment_create": {
      const { request_id, content, reply_to = null } = body;
      if (
        !validId(post_id) || !validId(request_id) ||
        !validText(content, 1, 2_000) ||
        (reply_to !== null && !validId(reply_to))
      ) return response(400, { error: "invalid_comment" });
      if (hasPersonalInformation(content)) {
        return response(422, { error: "personal_information" });
      }
      action = {
        rpc: "platform_community_comment_create",
        args: { target: post_id, request_id, content, reply_to },
      };
      break;
    }
    case "comment_delete":
      if (!validId(post_id) || !validId(comment_id)) {
        return response(400, { error: "invalid_comment" });
      }
      action = {
        rpc: "platform_community_comment_delete",
        args: { target: post_id, comment: comment_id },
      };
      break;
    case "report": {
      const { target_type, target_id, reason, expected_edit } = body;
      if (
        (target_type !== "post" && target_type !== "comment") ||
        !validId(target_id) || typeof reason !== "string" ||
        (target_type === "post" && expected_edit !== null &&
          !isTimestamp(expected_edit)) ||
        !["rules", "advertising", "personal_information", "abuse", "profile"]
          .includes(reason)
      ) return response(400, { error: "invalid_interaction" });
      action = {
        rpc: "platform_community_report",
        args: {
          kind: target_type,
          target: target_id,
          reason,
          expected_edit: target_type === "post" ? expected_edit : null,
          threshold: boundedInteger(
            deps.env,
            "PLATFORM_MODERATION_REPORT_THRESHOLD",
            2_147_483_647,
            2,
          ),
        },
      };
      break;
    }
    case "notification_read":
      if (!validId(notification_id)) {
        return response(400, { error: "invalid_notification" });
      }
      action = {
        rpc: "platform_community_notification_read",
        args: { target: notification_id },
      };
      break;
    case "vote":
      if (!validId(post_id) || !validId(body.option_id)) {
        return response(400, { error: "invalid_option" });
      }
      const policy = await activeCommunityRules(deps, actor);
      if (policy.error) return communityReply(policy);
      const legacy = body.rules_version === undefined &&
        body.rules_sha256 === undefined && body.agreed_sha256 === undefined;
      if (legacy) {
        if (policy.mode !== "test") {
          return communityReply({ error: "policy_version_unavailable" });
        }
        action = {
          rpc: "platform_community_vote",
          args: { target: post_id, choice: body.option_id },
        };
      } else {
        const approval = communityPolicySubmission(body, policy);
        if (!approval) {
          return communityReply({ error: "policy_version_unavailable" });
        }
        action = {
          rpc: "platform_community_vote_policy",
          args: { target: post_id, choice: body.option_id, ...approval },
        };
      }
      break;
    case "follow":
    case "block":
      if (!validId(body.profile_id) || typeof body.active !== "boolean") {
        return response(400, { error: "invalid_interaction" });
      }
      action = {
        rpc: "platform_community_set_relationship",
        args: {
          target: body.profile_id,
          relationship: operation,
          active: body.active,
        },
      };
      break;
    case "like":
      if (!validId(post_id) || typeof body.active !== "boolean") {
        return response(400, { error: "invalid_interaction" });
      }
      action = {
        rpc: "platform_community_set_like",
        args: { target: post_id, active: body.active },
      };
      break;
    default:
      return response(400, { error: "invalid_interaction" });
  }

  const server = communityServer(deps);
  if (
    operation === "comment_create" ||
    ((operation === "like" || operation === "follow") && body.active === true)
  ) {
    const policy = await activeCommunityRules(deps, actor, server);
    if (policy.error) return communityReply(policy);
    action = {
      rpc: action.rpc + "_policy",
      args: {
        ...action.args,
        rules_version: policy.version,
        rules_sha256: policy.sha256,
      },
    };
  }
  const result = await server.rpc<Record<string, unknown>>(action.rpc, {
    actor,
    ...action.args,
  });
  if (operation === "comment_delete" && !result.error && validId(post_id)) {
    await Promise.all([
      cleanupCommunityObjects(deps, server, post_id),
      cleanupRetiredAvatars(deps),
    ]);
  }
  return communityReply(result);
}

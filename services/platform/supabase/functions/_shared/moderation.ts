import { cleanupRetiredAvatars } from "./account.ts";
import {
  historicalNotice,
  sendSupportMail,
  verifiedCaseIdentity,
} from "./support-mail.ts";
import { supportAvatar } from "./support-avatar.ts";
import {
  cleanupCommunityObjects,
  communityInput,
  communityReply,
  communityServer,
} from "./community.ts";
import {
  type Dependencies,
  isTimestamp,
  response,
  signStoragePath,
  uuid,
} from "./supabase-http.ts";

function isUuid(value: unknown): value is string {
  return typeof value === "string" && uuid.test(value);
}

function moderationImages(value: unknown): string[] {
  if (!Array.isArray(value) || !value.every(isUuid)) {
    throw new Error("Invalid moderation images");
  }
  return value;
}

export async function moderate(
  deps: Dependencies,
  request: Request,
  actor: string,
): Promise<Response> {
  const body = await communityInput(request, 12_288);
  if (!body) return response(400, { error: "invalid_interaction" });
  const { operation, report_id } = body;
  if (operation === "session") return response(200, { authorized: true });
  const server = communityServer(deps);
  const { apiKey, auth, rpc } = server;

  if (operation === "case_mail_send" || operation === "case_mail_resolve") {
    return await sendSupportMail(deps, actor, body);
  }
  if (operation === "case_close_history") {
    const params = await historicalNotice(body);
    if (!params) return response(400, { error: "invalid_interaction" });
    return communityReply(
      await rpc("platform_record_ban_history", { actor, params }),
    );
  }
  if (operation === "case_unban") {
    const {
      id,
      version,
      original_action,
      request_id,
      expected_ban_revision,
      reason_code,
    } = body;
    const checked = await verifiedCaseIdentity(body);
    if (
      !checked || !isUuid(id) || !isUuid(original_action) ||
      !isUuid(request_id) || !isUuid(expected_ban_revision) ||
      typeof version !== "number" || !Number.isInteger(version) ||
      version < 1 || version > 2147483647 ||
      typeof reason_code !== "string" ||
      ![
        "mistaken_identity",
        "evidence_overturned",
        "restriction_no_longer_applicable",
      ].includes(reason_code)
    ) {
      return response(400, { error: "invalid_interaction" });
    }
    return communityReply(
      await rpc("platform_support_case", {
        actor,
        operation,
        params: {
          id,
          version,
          original_action,
          request_id,
          expected_ban_revision,
          reason_code,
          ...checked,
        },
      }),
    );
  }
  if (operation === "case_avatar_check" || operation === "case_avatar_remove") {
    return await supportAvatar(deps, actor, body);
  }
  if (typeof operation === "string" && operation.startsWith("case_")) {
    const {
      id,
      version,
      to,
      at,
      kind,
      message_hash,
      reply_binding,
      outcome,
      next_review_date,
      retention,
    } = body;
    if (
      id !== undefined && !isUuid(id) ||
      to !== undefined && !isUuid(to) ||
      version !== undefined &&
        (typeof version !== "number" || !Number.isInteger(version) ||
          version < 1 || version > 2_147_483_647) ||
      at !== undefined && !isTimestamp(at) ||
      kind !== undefined &&
        !["appeal", "privacy_deletion", "closed", "review_due", "retention_due"]
          .includes(String(kind)) ||
      operation === "case_register" &&
        (typeof reply_binding !== "string" ||
          !/^[a-f0-9]{64}$/.test(reply_binding)) ||
      message_hash !== undefined &&
        (typeof message_hash !== "string" ||
          !/^[a-f0-9]{64}$/.test(message_hash)) ||
      outcome !== undefined &&
        ![
          "original_upheld",
          "change_proposed",
          "processed",
          "mailbox_checked",
          "unable_to_process",
          "in_progress",
          "awaiting_materials",
          "awaiting_response",
          "awaiting_review",
          "clearance_confirmed",
          "uncertain",
          "legal_requirement",
          "dispute_or_appeal",
        ].includes(String(outcome)) ||
      next_review_date !== undefined &&
        (typeof next_review_date !== "string" ||
          !/^\d{4}-\d{2}-\d{2}$/.test(next_review_date)) ||
      retention !== undefined && !["clear", "hold"].includes(String(retention))
    ) return response(400, { error: "invalid_interaction" });
    const item = await rpc<Record<string, unknown>>("platform_support_case", {
      actor,
      operation,
      params: {
        id,
        version,
        to,
        at,
        kind,
        message_hash,
        reply_binding,
        outcome,
        next_review_date,
        retention,
      },
    });
    if (operation === "case_detail" && Array.isArray(item.events)) {
      for (const entry of item.events) {
        delete entry.avatar_request_id;
        delete entry.avatar_receipt_hash;
      }
    }
    return communityReply(
      operation === "case_detail" && !item.error
        ? {
          ...item,
          mail_enabled: item.reply_bound === true &&
            Boolean(deps.env("PLATFORM_SUPPORT_RESEND_KEY")),
        }
        : item,
    );
  }

  if (operation === "interaction_hold_list") {
    const { after_target = null, due_only = true } = body;
    if (
      (after_target !== null && !isUuid(after_target)) ||
      typeof due_only !== "boolean"
    ) {
      return response(400, { error: "invalid_interaction" });
    }
    return communityReply(
      await rpc("platform_moderation_interaction_hold_list", {
        actor,
        after_target,
        due_only,
      }),
    );
  }
  if (
    typeof operation === "string" &&
    [
      "interaction_hold_status",
      "interaction_hold_pause",
      "interaction_hold_review",
      "interaction_hold_continue",
      "interaction_hold_resume",
    ].includes(operation)
  ) {
    const {
      target_id,
      expected_pause_id = null,
      action_id = null,
      expected_revision = null,
      reason = null,
      next_review_date = null,
    } = body;
    const action = operation.slice("interaction_hold_".length);
    const decision = action === "review" || action === "continue" ||
      action === "resume";
    if (
      !isUuid(target_id) ||
      (action === "status" &&
        (expected_pause_id !== null || action_id !== null ||
          expected_revision !== null || reason !== null ||
          next_review_date !== null)) ||
      (action === "pause" &&
        (!isUuid(action_id) || expected_pause_id !== null ||
          !isUuid(expected_revision) || reason !== null ||
          next_review_date !== null)) ||
      (decision &&
        (!isUuid(action_id) || !isUuid(expected_pause_id) ||
          !isUuid(expected_revision))) ||
      ((action === "review" || action === "continue") &&
        (![
          "pending_verification",
          "awaiting_response",
          "awaiting_review",
          "conflicting_evidence",
        ].includes(String(reason)) || typeof next_review_date !== "string" ||
          !/^\d{4}-\d{2}-\d{2}$/.test(next_review_date))) ||
      (action === "resume" &&
        (![
          "verification_resolved",
          "signal_unsubstantiated",
          "no_longer_needed",
        ].includes(String(reason)) || next_review_date !== null))
    ) {
      return response(400, { error: "invalid_interaction" });
    }
    return communityReply(
      await rpc("platform_moderation_interaction_hold", {
        actor,
        target: target_id,
        operation: action,
        expected_pause_id,
        action_id,
        expected_revision,
        reason,
        next_review_date,
      }),
    );
  }

  if (operation === "queue") {
    const { after_time = null, after_id = null } = body;
    if (
      (after_time !== null || after_id !== null) &&
      (!isUuid(after_id) || !isTimestamp(after_time))
    ) return response(400, { error: "invalid_interaction" });
    return communityReply(
      await rpc("platform_moderation_queue", { actor, after_time, after_id }),
    );
  }
  if (operation === "history") {
    return communityReply(await rpc("platform_moderation_history", { actor }));
  }
  if (!isUuid(report_id)) {
    return response(400, { error: "invalid_interaction" });
  }
  if (operation === "detail" || operation === "evidence") {
    const { after_version = null } = body;
    if (
      operation === "evidence" && after_version !== null &&
      !isUuid(after_version)
    ) {
      return response(400, { error: "invalid_interaction" });
    }
    const loadDetail = () =>
      operation === "detail"
        ? rpc<Record<string, unknown>>("platform_moderation_detail", {
          actor,
          report_id,
        })
        : rpc<Record<string, unknown>>("platform_moderation_evidence", {
          actor,
          report_id,
          after_version,
        });
    const detail = await loadDetail();
    if (detail.error) return communityReply(detail);

    const imageIds = moderationImages(detail.images);
    const avatarId = isUuid(detail.avatar) ? detail.avatar : null;
    if (!avatarId && !imageIds.length) {
      return response(200, { ...detail, avatar: null, images: [] });
    }

    const [avatar, images] = await Promise.all([
      avatarId
        ? signStoragePath(deps, "platform-avatars", avatarId, apiKey, auth)
        : null,
      Promise.all(
        imageIds.map((id) =>
          signStoragePath(deps, "platform-post-images", id, apiKey, auth)
        ),
      ),
    ]);

    // Recheck the case and administrator after signing. Only return links
    // for objects still present in the same review view.
    const current = await loadDetail();
    if (current.error) return communityReply(current);
    if (operation === "evidence" && current.id !== detail.id) {
      return response(409, { error: "report_changed" });
    }
    const imagesById = new Map(
      imageIds.map((id, index) => [id, images[index]]),
    );
    return response(200, {
      ...current,
      avatar: current.avatar === avatarId ? avatar : null,
      images: moderationImages(current.images).map((id) =>
        imagesById.get(id) ?? null
      ),
    });
  }

  if (
    operation !== "hide" && operation !== "restore" && operation !== "delete" &&
    operation !== "ban"
  ) return response(400, { error: "invalid_interaction" });

  const result = await rpc<Record<string, unknown>>(
    "platform_moderation_apply",
    { actor, report_id, operation },
  );
  if (isUuid(result.cleanup_priority)) {
    await Promise.all([
      cleanupCommunityObjects(deps, server, result.cleanup_priority),
      cleanupRetiredAvatars(deps),
    ]);
  }
  return result.error ? communityReply(result) : response(200, {});
}

export function moderationBrowser(
  handler: (request: Request) => Promise<Response>,
  env: Dependencies["env"],
) {
  return async (request: Request): Promise<Response> => {
    const origin = request.headers.get("origin");
    if (!origin) return await handler(request);
    const allowed = env("PLATFORM_MODERATION_WEB_ORIGIN");
    if (
      origin !== allowed || !/^https:\/\//.test(origin) &&
        !/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)
    ) {
      return response(403, { error: "origin_denied" });
    }
    const result = request.method === "OPTIONS"
      ? new Response(null, { status: 204 })
      : await handler(request);
    result.headers.set("Access-Control-Allow-Origin", origin);
    result.headers.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    result.headers.set(
      "Access-Control-Allow-Headers",
      "apikey, authorization, content-type",
    );
    result.headers.append("Vary", "Origin");
    return result;
  };
}

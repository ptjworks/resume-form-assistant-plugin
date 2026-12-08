import { cleanupRetiredAvatars } from "./account.ts";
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

export async function moderate(
  deps: Dependencies,
  request: Request,
  actor: string,
): Promise<Response> {
  const body = await communityInput(request, 2048);
  if (!body) return response(400, { error: "invalid_interaction" });
  const { operation, report_id } = body;
  if (operation === "session") return response(200, { authorized: true });
  const server = communityServer(deps);
  const { apiKey, auth, rpc } = server;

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
    const detail = operation === "detail"
      ? await rpc<Record<string, unknown>>("platform_moderation_detail", {
        actor,
        report_id,
      })
      : await rpc<Record<string, unknown>>("platform_moderation_evidence", {
        actor,
        report_id,
        after_version,
      });
    if (detail.error) return communityReply(detail);
    if (!Array.isArray(detail.images) || !detail.images.every(isUuid)) {
      throw new Error("Invalid moderation images");
    }
    const [avatar, images] = await Promise.all([
      isUuid(detail.avatar)
        ? signStoragePath(deps, "platform-avatars", detail.avatar, apiKey, auth)
        : null,
      Promise.all(
        detail.images.map((id) =>
          signStoragePath(deps, "platform-post-images", id, apiKey, auth)
        ),
      ),
    ]);
    return response(200, { ...detail, avatar, images });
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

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

import { publishCommunity } from "./community.ts";
import { interact } from "./interactions.ts";
import {
  call,
  type Dependencies,
  key,
  response,
  uuid,
} from "./supabase-http.ts";

export type Handler = "publish" | "interactions" | "media" | "moderation";

type MediaTarget = {
  bucket: "platform-post-images" | "platform-avatars";
  object_key: string;
};

async function resolveMedia(
  deps: Dependencies,
  id: string,
  viewer: string,
  apiKey: string,
  auth?: string,
): Promise<MediaTarget | null> {
  const lookup = await call(
    deps,
    "/rest/v1/rpc/platform_media_target",
    apiKey,
    auth,
    { target: id, viewer },
  );
  if (!lookup.ok) throw new Error("Media lookup failed");
  const rows = await lookup.json();
  if (!Array.isArray(rows) || rows.length > 1) {
    throw new Error("Invalid media lookup");
  }
  if (rows.length === 0) return null;
  const target = rows[0];
  if (
    !["platform-post-images", "platform-avatars"].includes(target?.bucket) ||
    target?.object_key !== id
  ) throw new Error("Invalid media target");
  return target;
}

async function signMedia(
  deps: Dependencies,
  request: Request,
  viewer: string,
): Promise<Response> {
  const id = new URL(request.url).searchParams.get("id")?.toLowerCase();
  if (!id || !uuid.test(id)) {
    return response(400, { error: "invalid_media_id" });
  }

  const apiKey = key(
    deps.env,
    "SUPABASE_SECRET_KEYS",
    "SUPABASE_SERVICE_ROLE_KEY",
  );
  const auth = apiKey.startsWith("eyJ") ? `Bearer ${apiKey}` : undefined;
  const target = await resolveMedia(deps, id, viewer, apiKey, auth);
  if (!target) return response(404, { error: "media_not_found" });

  const path = `/object/sign/${target.bucket}/${id}`;
  const signed = await call(deps, "/storage/v1" + path, apiKey, auth, {
    expiresIn: 60,
  });
  if (signed.status === 404) return response(404, { error: "media_not_found" });
  if (!signed.ok) throw new Error("Media signing failed");
  const { signedURL } = await signed.json();
  const prefix = path + "?token=";
  if (
    typeof signedURL !== "string" || !signedURL.startsWith(prefix) ||
    !/^[A-Za-z\d._-]+$/.test(signedURL.slice(prefix.length))
  ) throw new Error("Invalid signed URL");
  // Recheck after signing so a hide or deletion during signing cannot release a link.
  const current = await resolveMedia(deps, id, viewer, apiKey, auth);
  if (!current || current.bucket !== target.bucket) {
    return response(404, { error: "media_not_found" });
  }
  return response(200, { path: "/storage/v1" + signedURL, expiresIn: 60 });
}

export function createHandler(
  handler: Handler,
  deps: Dependencies = { env: Deno.env.get, fetch },
) {
  return async (request: Request): Promise<Response> => {
    const isMediaRead = handler === "media" && request.method === "GET";
    if (request.method !== "POST" && !isMediaRead) {
      return response(405, { error: "method_not_allowed" });
    }
    try {
      if (
        isMediaRead &&
        !uuid.test(new URL(request.url).searchParams.get("id") ?? "")
      ) {
        return response(400, { error: "invalid_media_id" });
      }
      const auth = request.headers.get("authorization");
      if (!auth || !/^Bearer [\w.-]+$/i.test(auth)) {
        return response(401, { error: "login_required" });
      }

      const apiKey = key(
        deps.env,
        "SUPABASE_PUBLISHABLE_KEYS",
        "SUPABASE_ANON_KEY",
      );
      const verified = await call(deps, "/auth/v1/user", apiKey, auth);
      if ([401, 403].includes(verified.status)) {
        return response(401, { error: "login_required" });
      }
      if (!verified.ok) throw new Error("Auth unavailable");
      const user = await verified.json();
      if (!user?.id || !uuid.test(user.id) || user.is_anonymous === true) {
        return response(401, { error: "login_required" });
      }

      if (isMediaRead) return await signMedia(deps, request, user.id);
      if (handler === "publish") {
        return await publishCommunity(deps, request, user.id);
      }
      if (handler === "interactions") {
        return await interact(deps, request, user.id);
      }

      if (handler === "moderation") {
        const permission = await call(
          deps,
          "/rest/v1/rpc/platform_is_admin",
          apiKey,
          auth,
          {},
        );
        if (!permission.ok) throw new Error("Administrator check unavailable");
        if (await permission.json() !== true) {
          return response(403, { error: "admin_required" });
        }
      }
      // These write operations are reserved for later issues.
      return response(501, { error: "not_implemented" });
    } catch {
      return response(503, { error: "platform_unavailable" });
    }
  };
}

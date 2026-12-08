import { cleanupRetiredAvatars } from "./account.ts";
import { cleanupCommunityObjects, communityServer } from "./community.ts";
import { type Dependencies, response } from "./supabase-http.ts";

const hexKey = /^[a-f0-9]{64}$/;
const encoder = new TextEncoder();

async function matchesKey(supplied: string, expected: string) {
  const algorithm = { name: "HMAC", hash: "SHA-256" };
  const [signer, verifier] = await Promise.all([
    crypto.subtle.importKey("raw", encoder.encode(supplied), algorithm, false, [
      "sign",
    ]),
    crypto.subtle.importKey("raw", encoder.encode(expected), algorithm, false, [
      "verify",
    ]),
  ]);
  const challenge = encoder.encode("platform-media-cleanup");
  const signature = await crypto.subtle.sign("HMAC", signer, challenge);
  return crypto.subtle.verify("HMAC", verifier, signature, challenge);
}

export function createCleanupHandler(
  deps: Dependencies = { env: Deno.env.get, fetch },
) {
  return async (request: Request): Promise<Response> => {
    if (request.method !== "POST") {
      return response(405, { error: "method_not_allowed" });
    }
    const expected = deps.env("PLATFORM_CLEANUP_JOB_KEY");
    if (!expected || !hexKey.test(expected)) {
      return response(503, { error: "cleanup_unavailable" });
    }
    const supplied = request.headers.get("x-platform-cleanup-key") ?? "";
    if (
      !hexKey.test(supplied) ||
      !await matchesKey(supplied, expected)
    ) {
      return response(401, { error: "cleanup_unauthorized" });
    }
    try {
      // Each run takes one batch from both queues. A future run retries any
      // failure and continues draining the queues if more objects are eligible.
      const results = await Promise.all([
        cleanupCommunityObjects(deps, communityServer(deps)),
        cleanupRetiredAvatars(deps),
      ]);
      if (results.every(Boolean)) return response(200, { ok: true });
    } catch {
      // Return a retryable status without exposing project or Storage details.
    }
    return response(503, { error: "cleanup_incomplete" });
  };
}

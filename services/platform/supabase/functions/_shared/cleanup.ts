import {
  cleanupDeletionCompletions,
  cleanupRetiredAvatars,
} from "./account.ts";
import { cleanupCommunityObjects, communityServer } from "./community.ts";
import { type Dependencies, response } from "./supabase-http.ts";
import { cleanupRightsJournal } from "./rights-journal.ts";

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

// One bounded batch per run: the job runs every minute, so an expired backlog drains in
// short transactions. Each retention period is defined in the database.
export const purgeBatchSize = 500;

export async function purgeExpiredRecords(
  { rpc }: ReturnType<typeof communityServer>,
): Promise<boolean> {
  try {
    const removed = await rpc<number>("platform_purge_expired_records", {
      batch: purgeBatchSize,
    });
    return Number.isInteger(removed);
  } catch {
    // The expired rows stay in place and the next run retries.
    return false;
  }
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
      // Each run takes one batch from every queue. A future run retries any
      // failure and continues draining the queues if more rows are eligible.
      const server = communityServer(deps);
      const results = await Promise.all([
        cleanupCommunityObjects(deps, server),
        cleanupRetiredAvatars(deps),
        cleanupDeletionCompletions(deps),
        purgeExpiredRecords(server),
        cleanupRightsJournal(deps, server),
      ]);
      if (results.every(Boolean)) return response(200, { ok: true });
    } catch {
      // Return a retryable status without exposing project or Storage details.
    }
    return response(503, { error: "cleanup_incomplete" });
  };
}

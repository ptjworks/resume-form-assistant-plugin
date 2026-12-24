import { createCleanupHandler } from "./cleanup.ts";

function equal(actual: unknown, expected: unknown) {
  if (!Object.is(actual, expected)) {
    throw new Error(`Expected ${String(expected)}, received ${String(actual)}`);
  }
}

const project = "https://platform-test.example";
const jobKey = "0".repeat(63) + "1";
const environment: Record<string, string> = {
  SUPABASE_URL: project,
  SUPABASE_SECRET_KEYS: JSON.stringify({ default: "fixture-server" }),
  PLATFORM_CLEANUP_JOB_KEY: jobKey,
};

function run(purge: () => Response, key = jobKey) {
  const calls: { name: string; body: unknown }[] = [];
  const handler = createCleanupHandler({
    env: (name) => environment[name],
    fetch: async (input, init) => {
      const name = String(input).replace(project + "/rest/v1/rpc/", "");
      calls.push({ name, body: JSON.parse(String(init?.body ?? "null")) });
      if (name === "platform_purge_expired_records") return purge();
      if (name === "platform_rights_journal_pending") {
        return Response.json({ status: "disabled", events: [] });
      }
      return Response.json([]);
    },
  });
  const request = new Request(project, {
    method: "POST",
    headers: { "x-platform-cleanup-key": key },
  });
  return { calls, result: handler(request) };
}

Deno.test("cleanup purges expired records in one bounded batch per run", async () => {
  const { calls, result } = run(() => Response.json(3));
  equal((await result).status, 200);
  const purge = calls.filter((call) =>
    call.name === "platform_purge_expired_records"
  );
  equal(purge.length, 1);
  equal(JSON.stringify(purge[0].body), JSON.stringify({ batch: 500 }));
  equal(calls.some((call) => call.name === "platform_community_cleanup"), true);
  equal(
    calls.some((call) => call.name === "platform_moderation_retired_avatars"),
    true,
  );
});

Deno.test("a failed purge reports incomplete without blocking media cleanup", async () => {
  const { calls, result } = run(() => new Response("{}", { status: 500 }));
  const reply = await result;
  equal(reply.status, 503);
  equal(JSON.stringify(await reply.json()), '{"error":"cleanup_incomplete"}');
  equal(calls.some((call) => call.name === "platform_community_cleanup"), true);
});

Deno.test("an unauthorized caller purges nothing", async () => {
  const { calls, result } = run(() => Response.json(0), "1".repeat(64));
  equal((await result).status, 401);
  equal(calls.length, 0);
});

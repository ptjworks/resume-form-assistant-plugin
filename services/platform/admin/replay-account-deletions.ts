import { createAccountDeletionReplay } from "../supabase/functions/_shared/account.ts";
import { uuid } from "../supabase/functions/_shared/supabase-http.ts";

function parseTimestamp(value: string, now: number) {
  const iso = value?.match(
    /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/,
  );
  const stamp = Date.parse(value);
  if (
    !iso || !Number.isFinite(stamp) || stamp <= 0 || stamp > now ||
    Number(iso[3]) >
      new Date(Date.UTC(Number(iso[1]), Number(iso[2]), 0)).getUTCDate()
  ) throw new Error("Invalid ledger timestamp");
  return stamp;
}

function ledgerRecords(input: string, now: number): Map<string, string | null> {
  const records = new Map<string, string | null>();
  for (const line of input.split("\n").filter(Boolean)) {
    const [id, intent, completion, ...extra] = line.split("\t");
    if (
      completion === undefined || extra.length || !uuid.test(id) ||
      id !== id.toLowerCase() ||
      records.has(id)
    ) {
      throw new Error("Invalid ledger input");
    }
    const requestedAt = parseTimestamp(intent, now);
    if (completion !== "-") {
      // S3 Last-Modified precision and source clock can differ from the DB.
      if (parseTimestamp(completion, now) < requestedAt - 60_000) {
        throw new Error("Completion is earlier than the intent");
      }
    }
    records.set(id, completion === "-" ? null : completion);
  }
  return records;
}

if (import.meta.main) {
  let phase = "validating ledger records";
  try {
    const input = await new Response(Deno.stdin.readable).text();
    const records = ledgerRecords(input, Date.now());
    if (Deno.args.length === 1 && Deno.args[0] === "--validate") Deno.exit(0);
    if (Deno.args.length) throw new Error("Unknown ledger replay option");

    phase = "reading recovery configuration";
    const base = new URL(Deno.env.get("RESTORE_SUPABASE_URL") ?? "");
    if (
      base.username || base.password || base.pathname !== "/" ||
      base.search || base.hash ||
      (base.protocol !== "https:" &&
        !(base.protocol === "http:" &&
          ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname)))
    ) throw new Error("Invalid recovery URL");
    const values: Record<string, string | undefined> = {
      SUPABASE_URL: base.origin,
      SUPABASE_SERVICE_ROLE_KEY: Deno.env.get("RESTORE_SUPABASE_ADMIN_KEY"),
      PLATFORM_ACCOUNT_OTP_KEY: Deno.env.get(
        "RESTORE_PLATFORM_ACCOUNT_OTP_KEY",
      ),
    };
    phase = "replaying accounts";
    const replay = createAccountDeletionReplay({
      env: (name) => values[name],
      fetch,
    });
    let deleted = 0;
    for (const [id, recordedAt] of records) {
      if (await replay(id, recordedAt)) deleted++;
    }
    console.log(
      `Replayed ${deleted} account deletions, ${
        records.size - deleted
      } already absent`,
    );
  } catch {
    console.error(
      `Account deletion replay stopped while ${phase}. Check the ledger, recovery project and matching script versions, then retry.`,
    );
    Deno.exit(1);
  }
}

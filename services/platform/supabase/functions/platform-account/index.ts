import { createAccountHandler } from "../_shared/account.ts";

// The Supabase Edge runtime retains background tasks past the HTTP response.
// A host without this capability must fail closed for restricted registration.
const runtime = (globalThis as typeof globalThis & {
  EdgeRuntime?: { waitUntil: (pending: Promise<void>) => void };
}).EdgeRuntime;
Deno.serve(createAccountHandler(
  "account",
  undefined,
  runtime?.waitUntil ? (work) => runtime.waitUntil(work()) : undefined,
));

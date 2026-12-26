import { createAccountHandler } from "../supabase/functions/_shared/account.ts";
import {
  createHandler,
  type Handler,
} from "../supabase/functions/_shared/handlers.ts";

const status = JSON.parse(await Deno.readTextFile(Deno.args[0]));
const {
  API_URL: parsedBase,
  SECRET_KEY: secret,
  PUBLISHABLE_KEY: publishable,
} = status.env ?? status;
if (
  !["127.0.0.1", "localhost", "[::1]"].includes(new URL(parsedBase).hostname) ||
  !secret?.startsWith("sb_secret_") ||
  !publishable?.startsWith("sb_publishable_")
) {
  throw new Error("Use a disposable local Supabase stack.");
}
export const base: string = parsedBase;
const env: Record<string, string> = {
  SUPABASE_URL: base,
  PLATFORM_POLICY_TEST_MODE: "true",
  SUPABASE_SECRET_KEYS: JSON.stringify({ default: secret }),
  SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: publishable }),
  PLATFORM_MODERATION_REPORT_THRESHOLD: "2",
  PLATFORM_COMMUNITY_POSTS_PER_WINDOW: "3",
  PLATFORM_COMMUNITY_POST_WINDOW_SECONDS: "60",
  PLATFORM_COMMUNITY_DUPLICATE_WINDOW_SECONDS: "60",
};

export function ensure(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new Error(reason);
}

export function call(
  path: string,
  options: {
    method?: string;
    headers?: HeadersInit;
    write?: object;
    session?: string;
    admin?: boolean;
  } = {},
) {
  const headers = new Headers(options.headers);
  headers.set("apikey", options.admin ? secret : publishable);
  if (options.session) {
    headers.set("authorization", "Bearer " + options.session);
  }
  if (options.write) headers.set("content-type", "application/json");
  return fetch(base + path, {
    method: options.method ?? (options.write ? "POST" : "GET"),
    headers,
    body: options.write ? JSON.stringify(options.write) : undefined,
  });
}

export async function createUser(label: string) {
  const email = `community-${crypto.randomUUID()}@example.test`;
  const password = crypto.randomUUID();
  const created = await call("/auth/v1/admin/users", {
    admin: true,
    write: { email, password, email_confirm: true },
  });
  ensure(created.ok, "Local test account creation failed");
  const { id }: { id: string } = await created.json();
  users.push(id);
  ensure(
    (await call("/rest/v1/platform_profiles", {
      admin: true,
      write: { id, nickname: `${label}-${id.slice(0, 8)}` },
    })).ok,
    "Local account profile creation failed",
  );
  ensure(
    (await call("/rest/v1/platform_account_details", {
      admin: true,
      write: { user_id: id },
    })).ok,
    "Local account status creation failed",
  );
  const loggedIn = await call("/auth/v1/token?grant_type=password", {
    write: { email, password },
  });
  ensure(loggedIn.ok, "Local test auth session could not be created");
  return { id, session: (await loggedIn.json()).access_token as string };
}

const users: string[] = [];
export const posts: string[] = [];
export type Member = Awaited<ReturnType<typeof createUser>>;

export const localDependencies = { fetch, env: (key: string) => env[key] };

export function localHandler(name: Handler | "account") {
  if (Deno.args.includes("--edge-http")) {
    return (session?: string, body?: object, path = "") =>
      call(`/functions/v1/platform-${name}${path}`, { session, write: body });
  }
  const handler = name === "account"
    ? createAccountHandler("account", localDependencies)
    : createHandler(name, localDependencies);
  return (session?: string, body?: object, path = "/") =>
    handler(
      new Request(base + path, {
        method: body ? "POST" : "GET",
        headers: session ? { authorization: "Bearer " + session } : {},
        body: body ? JSON.stringify(body) : undefined,
      }),
    );
}

// Complete a real four-action confirmation for a disposable existing account.
export async function confirmExistingAccount(session: string) {
  const account = localHandler("account");
  const statusResponse = await account(session, { action: "policy_status" });
  ensure(statusResponse.ok, "Existing policy status unavailable");
  const status = await statusResponse.json();
  ensure(
    status.registration?.mode === "formal" && status.policy_epoch,
    "Synthetic approved registration not active",
  );
  const confirmation = {
    ...status.registration,
    actions: Object.fromEntries(
      Object.entries(status.registration.actions).map(
        ([name, action]) => [name, { ...(action as object), confirmed: true }],
      ),
    ),
  };
  const confirmed = await account(session, {
    action: "policy_confirm",
    expected_revision: status.revision,
    policy_epoch: status.policy_epoch,
    request_id: crypto.randomUUID(),
    registration_confirmation: confirmation,
  });
  ensure(
    confirmed.ok && (await confirmed.json()).status === "current",
    "Synthetic four-action reconfirmation failed",
  );
}

export async function cleanCommunityFixtures() {
  for (const id of posts) {
    await call(`/rest/v1/platform_posts?id=eq.${id}`, {
      admin: true,
      method: "DELETE",
    });
  }
  for (const id of users) {
    await call(`/auth/v1/admin/users/${id}`, { admin: true, method: "DELETE" });
  }
}

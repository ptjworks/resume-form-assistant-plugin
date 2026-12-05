export type Dependencies = {
  env: (name: string) => string | undefined;
  fetch: typeof fetch;
};

export const uuid =
  /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
export const response = (status: number, body: Record<string, unknown>) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

export function key(
  env: Dependencies["env"],
  current: string,
  legacy: string,
): string {
  const keys = env(current);
  const value = keys ? JSON.parse(keys).default : env(legacy);
  if (typeof value !== "string" || !value) {
    throw new Error("Missing platform key");
  }
  return value;
}

export async function call(
  deps: Dependencies,
  path: string,
  apiKey: string,
  auth?: string,
  body?: object,
) {
  const url = deps.env("SUPABASE_URL");
  if (!url) throw new Error("Missing project URL");

  const headers = new Headers({ apikey: apiKey });
  if (auth) headers.set("authorization", auth);
  if (body) headers.set("content-type", "application/json");
  return await deps.fetch(url.replace(/\/$/, "") + path, {
    method: body ? "POST" : "GET",
    headers,
    body: body && JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
}

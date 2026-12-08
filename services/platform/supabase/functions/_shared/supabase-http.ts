export type Dependencies = {
  env: (name: string) => string | undefined;
  fetch: typeof fetch;
};

export const uuid =
  /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
export function isTimestamp(value: unknown): value is string {
  return typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}T[0-9:.+Z-]{6,30}$/.test(value) &&
    Number.isFinite(Date.parse(value));
}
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

export async function signStoragePath(
  deps: Dependencies,
  bucket: "platform-post-images" | "platform-avatars",
  id: string,
  apiKey: string,
  auth?: string,
): Promise<string | null> {
  if (!uuid.test(id)) throw new Error("Invalid media ID");
  const path = `/object/sign/${bucket}/${id}`;
  const signed = await call(deps, "/storage/v1" + path, apiKey, auth, {
    expiresIn: 60,
  });
  if (signed.status === 404) return null;
  if (signed.status === 400) {
    const error = await signed.json().catch(() => null);
    if (Number(error?.statusCode) === 404) return null;
  }
  if (!signed.ok) throw new Error("Media signing failed");
  const { signedURL } = await signed.json();
  const prefix = path + "?token=";
  if (
    typeof signedURL !== "string" || !signedURL.startsWith(prefix) ||
    !/^[A-Za-z\d._-]+$/.test(signedURL.slice(prefix.length))
  ) throw new Error("Invalid signed URL");
  return "/storage/v1" + signedURL;
}

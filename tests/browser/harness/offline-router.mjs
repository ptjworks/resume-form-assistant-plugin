import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HARNESS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const BROWSER_TESTS_ROOT = path.resolve(HARNESS_DIR, "..");
export const REPO_ROOT = path.resolve(BROWSER_TESTS_ROOT, "..", "..");
export const VENDOR_ROOT = path.join(BROWSER_TESTS_ROOT, "node_modules");
export const FIXTURE_ORIGIN = "https://fixtures.invalid";

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".eot": "application/vnd.ms-fontobject",
};

const ROUTE_MOUNTS = [
  { prefix: "/extension/", baseDir: path.join(REPO_ROOT, "extension") },
  { prefix: "/tests/fixtures/", baseDir: path.join(REPO_ROOT, "tests", "fixtures") },
  { prefix: "/tests/browser/fixtures/", baseDir: path.join(BROWSER_TESTS_ROOT, "fixtures") },
  { prefix: "/vendor/", baseDir: VENDOR_ROOT },
];

const STUBBED_FONT_HOSTS = new Set(["i.alicdn.com", "at.alicdn.com"]);

function safeResolve(baseDir, relativePath) {
  let decoded;
  try {
    decoded = decodeURIComponent(relativePath);
  } catch {
    return null;
  }
  const resolved = path.resolve(baseDir, decoded);
  const relative = path.relative(baseDir, resolved);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    return null;
  }
  return resolved;
}

function resolveLocalAsset(pathname) {
  for (const mount of ROUTE_MOUNTS) {
    if (pathname.startsWith(mount.prefix)) {
      const rel = pathname.slice(mount.prefix.length);
      return safeResolve(mount.baseDir, rel);
    }
  }
  return null;
}

function stripFusionExternalFontFaces(cssText) {
  // Remove @font-face rules referencing Alibaba CDN fonts (i.alicdn.com / at.alicdn.com)
  // so Chromium stays 100% offline with zero network requests and zero font-decode warnings.
  return cssText.replace(
    /@font-face\s*\{[^}]*(?:i\.alicdn\.com|at\.alicdn\.com)[^}]*\}/gi,
    "/* external alicdn @font-face stripped by offline-router */"
  );
}

function isFusionCssPath(pathname) {
  return pathname.startsWith("/vendor/@alifd/next/") && pathname.endsWith(".css");
}

function contentTypeFor(filePath) {
  return MIME_TYPES[path.extname(filePath).toLowerCase()] || "application/octet-stream";
}

export function fixtureUrl(repoRelativePath, search = "") {
  const normalized = repoRelativePath.startsWith("/")
    ? repoRelativePath
    : `/${repoRelativePath}`;
  return `${FIXTURE_ORIGIN}${normalized}${search}`;
}

export async function installOfflineRouter(context) {
  const state = {
    unexpectedRequests: [],
    missingAssets: [],
    stubbedFontRequests: [],
    servedCount: 0,
  };

  await context.route("**/*", async (route) => {
    const request = route.request();
    const rawUrl = request.url();
    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch {
      state.unexpectedRequests.push({
        url: rawUrl,
        method: request.method(),
        resourceType: request.resourceType(),
      });
      await route.abort("blockedbyclient");
      return;
    }

    if (parsed.protocol === "data:" || parsed.protocol === "blob:" || parsed.protocol === "about:") {
      await route.continue();
      return;
    }

    // Intercept Fusion CDN font requests if anything ever bypasses CSS stripping.
    if (STUBBED_FONT_HOSTS.has(parsed.hostname)
        && (request.resourceType() === "font" || /\.(?:woff2?|ttf|eot|svg)$/i.test(parsed.pathname))) {
      state.stubbedFontRequests.push(rawUrl);
      await route.fulfill({
        status: 200,
        contentType: contentTypeFor(parsed.pathname),
        body: Buffer.alloc(0),
      });
      return;
    }

    if (parsed.origin !== FIXTURE_ORIGIN) {
      state.unexpectedRequests.push({
        url: rawUrl,
        method: request.method(),
        resourceType: request.resourceType(),
      });
      await route.abort("blockedbyclient");
      return;
    }

    if (parsed.pathname === "/favicon.ico") {
      await route.fulfill({ status: 204, body: "" });
      return;
    }

    const filePath = resolveLocalAsset(parsed.pathname);
    if (!filePath || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      state.missingAssets.push({
        url: rawUrl,
        pathname: parsed.pathname,
        resolved: filePath,
      });
      await route.fulfill({
        status: 404,
        contentType: "text/plain; charset=utf-8",
        body: `Offline router: asset not found: ${parsed.pathname}`,
      });
      return;
    }

    state.servedCount += 1;
    if (isFusionCssPath(parsed.pathname)) {
      const rawCss = fs.readFileSync(filePath, "utf8");
      const localizedCss = stripFusionExternalFontFaces(rawCss);
      await route.fulfill({
        status: 200,
        contentType: "text/css; charset=utf-8",
        body: localizedCss,
      });
      return;
    }

    const body = fs.readFileSync(filePath);
    await route.fulfill({
      status: 200,
      contentType: contentTypeFor(filePath),
      body,
    });
  });

  return state;
}

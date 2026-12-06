import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { listPluginArchive, sourcePathOf } from "./pack-plugin.js";

const REQUIRED = [
  "manifest.json",
  "background.js",
  "content.js",
  "content.css",
  "LICENSE",
];

const FORBIDDEN = new Set([
  "desktop",
  "desktop/",
  "src-tauri",
  "src-tauri/",
  "target",
  "target/",
  "node_modules",
  "node_modules/",
  ".cargo-cache",
]);

export function parseGitArchiveEntries(workflowText) {
  const match = workflowText.match(/git archive[\s\S]*?\bHEAD\b([\s\S]*?)(?:\n\s*echo|\n\s*$)/);
  if (!match) {
    throw new Error("Could not find git archive file list");
  }
  return match[1]
    .replace(/\\\s*\n/g, " ")
    .split(/\s+/)
    .map((token) => token.replace(/^['"]|['"]$/g, ""))
    .filter((token) => token && !token.startsWith("--") && token !== "HEAD");
}

export function assertPluginOnlyArchive(entries) {
  const allowed = new Set(["manifest.json","background.js","content.js","content.css","sidebar-state.js","control-adapters.js","antd-prefix.js","boss-campus.js","custom-controls.js","region-data.js","ai-helpers.js","form-agent.js","fill-probe.js","field-scan.js",
    "page-outline.js","control-fallback.js","deep-analysis.js","page-actions.js","page-recipe.js","site-knowledge.js","upload-slots.js",
    "feedback-core.js","build.mjs","feedback-ui.js","feedback.css","usage-ui.js","usage-ui.css",
    "ai-worker.js","ai-host.js","ai-host.html","ai-client.js","resume-utils.js","profile-fields.js","resume-data.js","store-review.js","update-reminder.js","template-fields.js","popup.html","popup.css","popup.js","sidepanel.html","sidepanel.css","sidepanel.js","sidepanel-compose.js","sidepanel-queue.js","sidepanel-template-editor.js","sidepanel-mail.js","webmail.js","gmail-download.js","gmail-download.html",
    "README.md","LICENSE",
    ...JSON.parse(readFileSync(new URL('./plugin-release-assets.json', import.meta.url), 'utf8'))]);
  const exact = new Set(entries);
  for (const entry of entries) {
    const normalized = entry.replace(/\\/g, "/");
    if (!allowed.has(normalized)) throw new Error(`release archive must not include ${entry}`);
    if (
      FORBIDDEN.has(entry) ||
      FORBIDDEN.has(normalized) ||
      normalized === "desktop" ||
      normalized.startsWith("desktop/")
    ) {
      throw new Error(`release archive must not include ${entry}`);
    }
  }
  for (const required of REQUIRED) {
    if (!exact.has(required)) {
      throw new Error(`release archive missing exact entry ${required}`);
    }
  }
}

// The allowlist above answers "did anything forbidden get in". It cannot answer the
// opposite question -- "is everything the extension actually loads present" -- and that
// gap shipped a real break: background.js became a module importing ./link/worker.mjs
// while release.yml still packed a file list with no link operand. The zip stayed
// allowlist-clean and the service worker would have failed to load.
// A file can enter the running extension through manifest entry points or the
// seven reference mechanisms below, and every one of them has to be in
// the archive. Missing any makes this check confidently wrong: it reports a package as
// complete while the extension breaks on load, which is worse than not checking.
//
//   1. `import ... from './x.mjs'`      resolved against the importing file
//   2. `import './x.mjs'`               side-effect only, no bindings, no `from`
//   3. `import(chrome.runtime.getURL('link/x.mjs'))`  against the extension root
//   4. `<script src>` / `<link href>`   how popup.html and ai-host.html load code
//   5. `new Worker('ai-worker.js')`     plus the importScripts() it pulls in
//   6. `getURL('vendor/pdfjs/cmaps/')`  a directory the runtime appends filenames to
//   7. `new URL('link/x.mjs', self.location.href)`  how ai-worker.js, which has no
//      chrome.runtime, finds a module to import()
//
// (5), (6) and (7) resolve against the extension root rather than the referring file: a
// Worker URL resolves against its document, importScripts and self.location against the
// worker script, and every HTML file and worker in this extension sits at the root.
const RELATIVE_FROM = /from\s*['"](\.[^'"]+)['"]/g;
const RELATIVE_BARE = /(?:^|[;{}\s])import\s*['"](\.[^'"]+)['"]/g;
const RELATIVE_DYNAMIC = /import\s*\(\s*['"](\.[^'"]+)['"]\s*\)/g;
const RUNTIME_URL = /getURL\(\s*['"]([^'"]+)['"]\s*\)/g;
const HTML_ASSET = /<(?:script[^>]*\ssrc|link[^>]*\shref)\s*=\s*['"]([^'"]+)['"]/gi;
const WORKER_CTOR = /new\s+(?:Shared)?Worker\s*\(\s*['"]([^'"]+)['"]/g;
const WORKER_URL = /new\s+URL\s*\(\s*['"]([^'"]+)['"]\s*,\s*self\.location\b/g;
// importScripts takes any number of scripts in one call.
const IMPORT_SCRIPTS = /importScripts\s*\(([^)]*)\)/g;
const QUOTED = /['"]([^'"]+)['"]/g;

const RELATIVE_PATTERNS = [RELATIVE_FROM, RELATIVE_BARE, RELATIVE_DYNAMIC];
const ROOT_PATTERNS = [RUNTIME_URL, HTML_ASSET, WORKER_CTOR, WORKER_URL];

function matchAll(pattern, text) {
  pattern.lastIndex = 0;
  const found = [];
  let match;
  while ((match = pattern.exec(text)) !== null) found.push(match[1]);
  return found;
}

function resolveSpecifier(importer, specifier) {
  const parts = importer.includes("/") ? importer.slice(0, importer.lastIndexOf("/")).split("/") : [];
  for (const segment of specifier.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") parts.pop();
    else parts.push(segment);
  }
  return parts.join("/");
}

/** An absolute URL is not ours to package. */
function isOwnedReference(specifier) {
  return Boolean(specifier) && !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(specifier);
}

export const isDirectoryReference = (reference) => reference.endsWith("/");

// Icons are read as bytes by the browser, and parsing a binary as text invites a
// stray byte sequence that happens to look like an import. Only code and markup
// can reference anything; everything else is a leaf.
const PARSEABLE = /\.(?:js|mjs|cjs|html|htm|css)$/i;

/** Every file reachable from `entries` by import, runtime URL, HTML reference, or worker. */
export function collectModuleGraph(entries, readFile) {
  const seen = new Set();
  const queue = [...entries];
  while (queue.length) {
    const current = queue.pop();
    if (seen.has(current)) continue;
    seen.add(current);
    if (isDirectoryReference(current) || !PARSEABLE.test(current)) continue;
    const text = readFile(current);
    if (typeof text !== "string") continue;

    const rootRefs = ROOT_PATTERNS.flatMap((pattern) => matchAll(pattern, text));
    for (const args of matchAll(IMPORT_SCRIPTS, text)) {
      rootRefs.push(...matchAll(QUOTED, args));
    }
    for (const reference of rootRefs) {
      if (isOwnedReference(reference)) queue.push(reference);
    }
    for (const reference of RELATIVE_PATTERNS.flatMap((pattern) => matchAll(pattern, text))) {
      if (isOwnedReference(reference)) queue.push(resolveSpecifier(current, reference));
    }
  }
  return seen;
}

/** Entry points the browser loads directly, read out of the manifest. */
export function manifestEntryPoints(manifest) {
  const entries = [];
  if (manifest.background && manifest.background.service_worker) {
    entries.push(manifest.background.service_worker);
  }
  if (manifest.side_panel?.default_path) entries.push(manifest.side_panel.default_path);
  for (const script of manifest.content_scripts || []) {
    entries.push(...(script.js || []), ...(script.css || []));
  }
  // Chrome loads these straight from the manifest; nothing imports them, so without
  // seeding them here a release could ship a manifest pointing at absent icons.
  entries.push(...Object.values(manifest.icons || {}));
  entries.push(...Object.values((manifest.action || {}).default_icon || {}));
  return [...new Set(entries)];
}

export function assertRuntimeModulesPackaged(graph, leaves, reviewedAssets = []) {
  const packaged = new Set(leaves.map((leaf) => leaf.split("\\").join("/")));
  const missing = [];
  for (const reference of graph) {
    if (!isDirectoryReference(reference)) {
      if (!packaged.has(reference)) missing.push(reference);
      continue;
    }
    // The runtime picks a filename under this prefix -- PDF.js chooses a CMap by the
    // document's encoding -- so "at least one file is present" is not enough: any
    // omitted map fails only for the documents that need it. The reviewed asset
    // manifest already enumerates what belongs there, so require all of it.
    const expected = reviewedAssets.filter((asset) => asset.startsWith(reference));
    if (expected.length === 0) {
      if (![...packaged].some((leaf) => leaf.startsWith(reference))) {
        missing.push(`${reference}* (no packaged files under this directory)`);
      }
      continue;
    }
    const absent = expected.filter((asset) => !packaged.has(asset));
    if (absent.length) {
      const sample = absent.slice(0, 3).join(", ");
      missing.push(
        `${reference}* (${absent.length} of ${expected.length} reviewed files missing: ${sample}${absent.length > 3 ? ", ..." : ""})`
      );
    }
  }
  if (missing.length) {
    throw new Error(
      `release archive is missing files the extension loads at runtime: ${missing.sort().join(", ")}`
    );
  }
}

const isMain =
  Boolean(process.argv[1]) &&
  resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);
if (isMain) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const pluginFlow = readFileSync(join(root, ".github", "workflows", "release.yml"), "utf8");
  const desktopFlow = readFileSync(join(root, ".github", "workflows", "desktop-release.yml"), "utf8");
  if (!pluginFlow.includes("desktop/scripts/pack-plugin.js")) {
    throw new Error("release.yml 必须调用 pack-plugin.js，不能另写一份 git archive 清单");
  }
  if (/\bgit archive\b/.test(pluginFlow)) {
    throw new Error("release.yml 不应再手写 git archive，文件清单以 pack-plugin.js 为准");
  }
  if (!desktopFlow.includes("desktop/scripts/pack-plugin.js")) {
    throw new Error("desktop-release.yml 必须调用 pack-plugin.js，桌面发版要带上同一份插件 zip");
  }
  // Expand directory operands against the exact Git tree that git archive uses.
  // The reviewed asset manifest is static; newly tracked descendants fail.
  const leaves = listPluginArchive(root);
  assertPluginOnlyArchive(leaves);

  // Archive paths are relative to the extension root; read each from where it lives in the repo.
  const manifest = JSON.parse(readFileSync(join(root, sourcePathOf("manifest.json")), "utf8"));
  const graph = collectModuleGraph(manifestEntryPoints(manifest), (file) => {
    try {
      return readFileSync(join(root, sourcePathOf(file)), "utf8");
    } catch {
      return null;
    }
  });
  // The same reviewed manifest the allowlist uses as an upper bound serves as the
  // lower bound for directory references: everything reviewed under a prefix must ship.
  const reviewedAssets = JSON.parse(
    readFileSync(new URL("./plugin-release-assets.json", import.meta.url), "utf8")
  );
  assertRuntimeModulesPackaged(graph, leaves, reviewedAssets);

  console.log(`release.yml packs plugin runtime files only, and all ${graph.size} runtime files are present`);
}

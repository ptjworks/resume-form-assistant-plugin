import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildControls } from "./build-controls.mjs";
import { OUTLINE_FILES } from "./lib/deep-outline.mjs";
import { PLUGIN_ARCHIVE_OPERANDS } from "../desktop/scripts/pack-plugin.js";
import { assertPluginOnlyArchive } from "../desktop/scripts/check-plugin-release-allowlist.js";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export const LIBRARY_PREFIXES = Object.freeze({
  antd: ["ant-"],
  element: ["el-"],
  fusion: ["next-"],
  iview: ["ivu-"],
  arco: ["arco-"],
  layui: ["layui-"],
  ud: ["ud__"],
  boss: ["ui-select", "ui-date-editor"],
});

export const FORBIDDEN_EXTENSION_IMPORTS = new Set([
  "extension/field-scan.js",
  "extension/content.js",
  "extension/ai-helpers.js",
]);
export const REQUIRED_OUTLINE_FILES = ["extension/antd-prefix.js", "extension/controls-bundle.js"];
export const MANIFEST_JS_FILENAME_RE = /^[a-z][a-z0-9-]*\.js$/; // matches feedback-core.js FILES

// Explicit line-count ceilings (never counts generated extension/controls-bundle.js).
export const MONOLITH_LIMITS = Object.freeze({
  "extension/content.js": { baseline: 11913, headroom: 120 },
  "extension/ai-helpers.js": { baseline: 3431, headroom: 120 },
  "extension/control-fallback.js": { baseline: 2423, headroom: 120 },
  "extension/field-scan.js": { baseline: 2273, headroom: 120 },
  "src/controls/legacy/custom-controls.js": { baseline: 3966, headroom: 0 },
  "src/controls/legacy/control-adapters.js": { baseline: 1943, headroom: 0 },
});

const ALLOWLIST_BASE = ["manifest.json", "background.js", "content.js", "content.css", "LICENSE"];
const REGEX_KW = new Set(["return", "case", "throw", "in", "of", "typeof", "void", "delete", "new", "yield", "await", "else", "do", "instanceof"]);
const COND_KW = new Set(["if", "while", "for", "with"]);

const toPosix = (p) => String(p).replace(/\\/g, "/").replace(/^\.\//, "");
const isControl = (p) => p.startsWith("src/controls/");
const isCore = (p) => p.startsWith("src/controls/core/");
const isDriver = (p) => p.startsWith("src/controls/drivers/");
const isLegacy = (p) => p.startsWith("src/controls/legacy/");

const PREFIX_MATCHERS = Object.entries(LIBRARY_PREFIXES).flatMap(([library, tokens]) =>
  tokens.map((token) => {
    const esc = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const suffix = /[-_]$/.test(token) ? "" : "(?![A-Za-z0-9])";
    return { library, token, regex: new RegExp(`(?:(?<![A-Za-z0-9_-])|(?<=\\\\[bntr]))${esc}${suffix}`) };
  })
);

/** Single-pass JS scanner: strips comments (preserving line numbers) and collects string/template/regex literals. */
function scanJs(source) {
  const out = [];
  const literals = [];
  const tplDepths = [];
  const parenCond = [];
  let depth = 0, line = 1, canRegex = true, lastIdent = "", i = 0;

  const readTemplate = (start) => {
    const startLine = line;
    let buf = "";
    for (i = start; i < source.length; ) {
      const ch = source[i];
      if (ch === "\\") {
        const esc = source[i + 1] ?? "";
        buf += ch + esc; out.push(ch, esc);
        if (esc === "\n") line += 1;
        i += 2;
      } else if (ch === "`") {
        out.push(ch); literals.push({ text: buf, line: startLine });
        i += 1; canRegex = false; lastIdent = ""; return;
      } else if (ch === "$" && source[i + 1] === "{") {
        out.push("${"); literals.push({ text: buf, line: startLine });
        tplDepths.push(depth++); i += 2; canRegex = true; lastIdent = ""; return;
      } else {
        if (ch === "\n") line += 1;
        buf += ch; out.push(ch); i += 1;
      }
    }
    literals.push({ text: buf, line: startLine });
  };

  while (i < source.length) {
    const ch = source[i], next = source[i + 1];
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      if (ch === "\n") line += 1;
      out.push(ch); i += 1;
    } else if (ch === "/" && next === "/") {
      for (i += 2; i < source.length && source[i] !== "\n"; i += 1);
    } else if (ch === "/" && next === "*") {
      for (i += 2; i < source.length && !(source[i] === "*" && source[i + 1] === "/"); i += 1) {
        if (source[i] === "\n") { line += 1; out.push("\n"); }
      }
      i = Math.min(source.length, i + 2);
    } else if (ch === "'" || ch === '"') {
      const startLine = line;
      let buf = "";
      out.push(ch); i += 1;
      while (i < source.length) {
        const c = source[i];
        if (c === "\\") {
          const esc = source[i + 1] ?? "";
          buf += c + esc; out.push(c, esc);
          if (esc === "\n") line += 1;
          i += 2; continue;
        }
        out.push(c); if (c === "\n") line += 1; i += 1;
        if (c === ch) break;
        buf += c;
      }
      literals.push({ text: buf, line: startLine }); canRegex = false; lastIdent = "";
    } else if (ch === "`") {
      out.push(ch); readTemplate(i + 1);
    } else if (ch === "/" && canRegex) {
      const startLine = line;
      let buf = "", inClass = false;
      out.push(ch); i += 1;
      while (i < source.length) {
        const c = source[i];
        if (c === "\\") {
          const esc = source[i + 1] ?? "";
          buf += c + esc; out.push(c, esc); i += 2; continue;
        }
        out.push(c); i += 1;
        if (c === "\n") { line += 1; break; }
        if (c === "[") inClass = true; else if (c === "]") inClass = false;
        if (c === "/" && !inClass) break;
        buf += c;
      }
      while (i < source.length && /[a-z]/i.test(source[i])) out.push(source[i++]);
      literals.push({ text: buf, line: startLine }); canRegex = false; lastIdent = "";
    } else if (ch === "{") {
      depth += 1; out.push(ch); canRegex = true; lastIdent = ""; i += 1;
    } else if (ch === "}") {
      depth = Math.max(0, depth - 1); out.push(ch);
      if (tplDepths.at(-1) === depth) { tplDepths.pop(); readTemplate(i + 1); }
      else { canRegex = true; lastIdent = ""; i += 1; }
    } else if (ch === "(") {
      parenCond.push(COND_KW.has(lastIdent)); out.push(ch); canRegex = true; lastIdent = ""; i += 1;
    } else if (ch === ")") {
      canRegex = Boolean(parenCond.pop()); out.push(ch); lastIdent = ""; i += 1;
    } else if (/[A-Za-z_$]/.test(ch)) {
      let end = i + 1;
      while (end < source.length && /[A-Za-z0-9_$]/.test(source[end])) end += 1;
      const word = source.slice(i, end);
      out.push(word); canRegex = REGEX_KW.has(word); lastIdent = word; i = end;
    } else if (/[0-9]/.test(ch)) {
      let end = i + 1;
      while (end < source.length && /[0-9A-Za-z_.]/.test(source[end])) end += 1;
      out.push(source.slice(i, end)); canRegex = false; lastIdent = ""; i = end;
    } else if ((ch === "+" && next === "+") || (ch === "-" && next === "-")) {
      out.push(ch, next); canRegex = false; lastIdent = ""; i += 2;
    } else {
      out.push(ch); canRegex = ch !== "]"; lastIdent = ""; i += 1;
    }
  }
  return { stripped: out.join(""), literals };
}

export const stripComments = (source) => scanJs(source).stripped;

export function ownerLibraryFor(relPath) {
  const normalized = toPosix(relPath);
  if (!isDriver(normalized)) return null;
  const seg = normalized.slice("src/controls/drivers/".length).split("/")[0].replace(/\.js$/, "");
  return Object.keys(LIBRARY_PREFIXES).find((lib) => seg === lib || seg.startsWith(`${lib}-`)) ?? null;
}

const isSameLibraryDrivers = (a, b) => {
  const libA = ownerLibraryFor(a);
  return Boolean(libA && libA === ownerLibraryFor(b));
};

/** Rule 1: Control-layer dependency graph isolation from esbuild metafile. */
export function checkDependencyGraph(metafile) {
  const violations = [];
  const add = (rule, file, message) => violations.push({ rule, file, message });
  const adj = new Map();

  for (const [rawImporter, info] of Object.entries(metafile?.inputs || {})) {
    const importer = toPosix(rawImporter);
    const deps = (info?.imports || []).map((imp) => toPosix(imp.path));
    adj.set(importer, deps);
    if (!isControl(importer)) continue;

    for (const dep of deps) {
      if (FORBIDDEN_EXTENSION_IMPORTS.has(dep)) {
        add("dep-graph/no-extension-import", importer, `must not directly import ${dep} (use runtime globals or DI)`);
      } else if (isCore(importer) && (isDriver(dep) || isLegacy(dep))) {
        add("dep-graph/core-isolation", importer, `core module must not import ${dep}`);
      } else if (isDriver(importer) && isDriver(dep)) {
        if (importer !== dep && !isSameLibraryDrivers(importer, dep)) {
          add("dep-graph/driver-isolation", importer, `driver must not import sibling driver ${dep}`);
        }
      } else if (importer !== "src/controls/index.js") {
        if (isDriver(dep)) add("dep-graph/only-index-wires", importer, `only src/controls/index.js may import driver ${dep}`);
        else if (isLegacy(dep) && !isLegacy(importer)) add("dep-graph/only-index-wires", importer, `only src/controls/index.js may wire legacy adapter ${dep}`);
      }
    }
  }

  for (const start of adj.keys()) {
    if (!isDriver(start)) continue;
    const direct = new Set(adj.get(start) || []);
    const visited = new Set([start]);
    const queue = (adj.get(start) || []).map((node) => [start, node]);
    while (queue.length > 0) {
      const trail = queue.shift();
      const cur = trail[trail.length - 1];
      if (visited.has(cur)) continue;
      visited.add(cur);
      if (isDriver(cur) && cur !== start && !direct.has(cur) && !isSameLibraryDrivers(start, cur)) {
        add("dep-graph/driver-isolation", start, `driver transitively imports sibling driver via ${trail.join(" -> ")}`);
      }
      for (const next of adj.get(cur) || []) if (!visited.has(next)) queue.push([...trail, next]);
    }
  }
  return violations;
}

export function collectControlFiles(root = REPO_ROOT) {
  const files = [];
  for (const subdir of ["src/controls/core", "src/controls/drivers"]) {
    const base = join(root, subdir);
    if (!existsSync(base)) continue;
    const stack = [base];
    while (stack.length > 0) {
      const dir = stack.pop();
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) stack.push(full);
        else if (entry.isFile() && entry.name.endsWith(".js")) {
          files.push({ path: toPosix(relative(root, full)), source: readFileSync(full, "utf8") });
        }
      }
    }
  }
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

/** Rule 2: Per-driver & core CSS-prefix isolation (comment-stripped literal scan). */
export function checkCssPrefixIsolation(files) {
  const violations = [];
  for (const { path: rawPath, source } of files) {
    const relPath = toPosix(rawPath);
    if (!isCore(relPath) && !isDriver(relPath)) continue;
    const owner = ownerLibraryFor(relPath);
    const scopeLabel = isCore(relPath) ? "core module" : owner ? `${owner} driver` : "generic/aria driver";
    const seen = new Set();

    for (const lit of scanJs(source).literals) {
      for (const { library, token, regex } of PREFIX_MATCHERS) {
        if (owner && library === owner) continue;
        const match = regex.exec(lit.text);
        if (!match) continue;
        const matchLine = lit.line + lit.text.slice(0, match.index).split("\n").length - 1;
        const key = `${matchLine}:${token}`;
        if (seen.has(key)) continue;
        seen.add(key);
        violations.push({
          rule: "css-prefix/isolation",
          file: `${relPath}:${matchLine}`,
          message: `${scopeLabel} must not contain ${library} CSS prefix "${token}"`,
        });
      }
    }
  }
  return violations;
}

/** Rule 3: Manifest, packaging allowlist, filename convention, & outline cache sync. */
export function checkManifestAndPackaging({
  root = REPO_ROOT,
  manifest,
  archiveOperands = PLUGIN_ARCHIVE_OPERANDS,
  assertAllowlist = assertPluginOnlyArchive,
  outlineFiles = OUTLINE_FILES,
  fileExists = existsSync,
} = {}) {
  const violations = [];
  const add = (rule, file, message) => violations.push({ rule, file, message });
  const parsed = manifest ?? JSON.parse(readFileSync(join(root, "extension", "manifest.json"), "utf8"));
  const operandSet = new Set(archiveOperands.map(toPosix));

  for (const op of operandSet) {
    if (op === "src" || op.startsWith("src/") || op.includes("/src/")) {
      add("packaging/no-src", "desktop/scripts/pack-plugin.js", `PLUGIN_ARCHIVE_OPERANDS must not include "${op}"`);
    }
  }

  const contentScripts = (parsed.content_scripts || []).flatMap((cs) => cs.js || []);
  for (const script of contentScripts) {
    const normalized = toPosix(script);
    if (!fileExists(join(root, "extension", normalized))) {
      add("manifest/file-exists", "extension/manifest.json", `content_scripts entry "${normalized}" does not exist under extension/`);
    }
    if (!operandSet.has(normalized)) {
      add("packaging/operand-sync", "desktop/scripts/pack-plugin.js", `PLUGIN_ARCHIVE_OPERANDS is missing manifest content script "${normalized}"`);
    }
    try {
      assertAllowlist([...new Set([...ALLOWLIST_BASE, normalized])]);
    } catch {
      add("packaging/allowlist-sync", "desktop/scripts/check-plugin-release-allowlist.js", `release allowlist is missing manifest content script "${normalized}"`);
    }
  }

  const manifestJs = [
    ...contentScripts,
    ...(parsed.background?.service_worker ? [parsed.background.service_worker] : []),
    ...(parsed.web_accessible_resources || []).flatMap((e) => e.resources || []).filter((r) => !r.includes("/") && r.endsWith(".js")),
  ];
  for (const file of new Set(manifestJs)) {
    if (!MANIFEST_JS_FILENAME_RE.test(file)) {
      add("manifest/filename-format", "extension/manifest.json", `extension JS file "${file}" must match ${MANIFEST_JS_FILENAME_RE} (feedback-core.js)`);
    }
  }

  const outlineSet = new Set(outlineFiles.map(toPosix));
  for (const req of REQUIRED_OUTLINE_FILES) {
    if (!outlineSet.has(req)) add("outline/cache-sync", "scripts/lib/deep-outline.mjs", `OUTLINE_FILES must include "${req}"`);
  }
  return { violations, contentScriptsCount: contentScripts.length };
}

export function countLines(text) {
  if (!text) return 0;
  const normalized = String(text).replace(/\r\n?/g, "\n");
  return (normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized).split("\n").length;
}

/** Rule 4: Legacy monolith line-count ceiling & strict no-growth ratchet. */
export function checkMonolithLimits({
  root = REPO_ROOT,
  limits = MONOLITH_LIMITS,
  readFile = (p) => (existsSync(p) ? readFileSync(p, "utf8") : null),
} = {}) {
  const violations = [];
  const stats = [];
  for (const [relPath, { baseline, headroom }] of Object.entries(limits)) {
    const maxLines = baseline + headroom;
    const content = readFile(join(root, relPath));
    const lines = content === null ? 0 : countLines(content);
    stats.push({ file: relPath, lines, baseline, headroom, maxLines });
    if (lines > maxLines) {
      violations.push({
        rule: "monolith/line-ratchet",
        file: relPath,
        message: `${lines} lines exceeds ceiling ${maxLines} (baseline ${baseline} + ${headroom} headroom)`,
      });
    }
  }
  return { violations, stats };
}

export async function checkArchitecture({ root = REPO_ROOT } = {}) {
  const { metafile } = await buildControls({ write: false });
  const controlFiles = collectControlFiles(root);
  const manifestRes = checkManifestAndPackaging({ root });
  const monolithRes = checkMonolithLimits({ root });
  const violations = [
    ...checkDependencyGraph(metafile),
    ...checkCssPrefixIsolation(controlFiles),
    ...manifestRes.violations,
    ...monolithRes.violations,
  ];
  return {
    ok: violations.length === 0,
    violations,
    summary: {
      bundleModules: Object.keys(metafile?.inputs || {}).length,
      scannedControlFiles: controlFiles.length,
      manifestContentScripts: manifestRes.contentScriptsCount,
      monoliths: monolithRes.stats,
    },
  };
}

function formatReport({ ok, violations, summary }) {
  const lines = [
    `Architecture check: ${ok ? "PASS" : `FAIL (${violations.length} violation${violations.length === 1 ? "" : "s"})`}`,
    `  1. Controls dependency graph: ${summary.bundleModules} bundled module(s) checked`,
    `  2. CSS-prefix isolation: ${summary.scannedControlFiles} core/driver file(s) scanned`,
    `  3. Manifest, packaging & outline sync: ${summary.manifestContentScripts} content script(s) verified`,
    `  4. Legacy monolith line-count ratchet:`,
    ...summary.monoliths.map((m) => `     - ${m.file}: ${m.lines} / ${m.maxLines} lines (baseline ${m.baseline} + ${m.headroom})`),
  ];
  if (violations.length > 0) {
    lines.push("", "Violations:", ...violations.map((v) => `  [${v.rule}] ${v.file}: ${v.message}`));
  }
  return lines.join("\n");
}

if (Boolean(process.argv[1]) && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])) {
  const result = await checkArchitecture();
  console.log(formatReport(result));
  if (!result.ok) process.exitCode = 1;
}

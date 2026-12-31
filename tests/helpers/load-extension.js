// Canonical content-script loader for Node and jsdom tests.
// Reads extension/manifest.json as the single source of truth for script order
// and centralizes the control-layer script list so future bundling changes only
// need to update this file.
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const EXTENSION_DIR = path.join(__dirname, "..", "..", "extension");
const MANIFEST_PATH = path.join(EXTENSION_DIR, "manifest.json");

// Control-layer scripts in manifest order.
const CONTROL_STACK_SCRIPTS = Object.freeze([
  "boss-campus.js",
  "ai-helpers.js",
  "antd-prefix.js",
  "region-data.js",
  "controls-bundle.js"
]);

// Minimal control-adapter scripts for lightweight VM harnesses that stub
// ai-helpers / custom-controls independently.
const CONTROL_ADAPTER_SCRIPTS = Object.freeze([
  "boss-campus.js",
  "controls-bundle.js"
]);

const sourceCache = new Map();
let manifestContentScriptsCache = null;

function readManifest() {
  return JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
}

function getAllContentScripts() {
  if (!manifestContentScriptsCache) {
    const manifest = readManifest();
    const entry = (manifest.content_scripts || []).find((item) => item.js?.includes("content.js"))
      || manifest.content_scripts?.[0];
    if (!entry?.js?.length) {
      throw new Error(`No content_scripts.js list found in ${MANIFEST_PATH}`);
    }
    manifestContentScriptsCache = Object.freeze([...entry.js]);
  }
  return manifestContentScriptsCache;
}

function toExcludeSet(exclude) {
  if (!exclude) return null;
  if (typeof exclude === "string") return new Set([exclude]);
  const set = new Set(exclude);
  return set.size > 0 ? set : null;
}

/**
 * Return the content-script filenames from extension/manifest.json in load order.
 * @param {{ exclude?: string | Iterable<string> }} [options]
 * @returns {string[]}
 */
function getContentScripts({ exclude } = {}) {
  const excluded = toExcludeSet(exclude);
  const all = getAllContentScripts();
  return excluded ? all.filter((file) => !excluded.has(file)) : [...all];
}

/**
 * Return the UTF-8 source of a script under extension/ (cached in memory).
 * @param {string} file
 * @returns {string}
 */
function getScriptSource(file) {
  if (!sourceCache.has(file)) {
    sourceCache.set(file, fs.readFileSync(path.join(EXTENSION_DIR, file), "utf8"));
  }
  return sourceCache.get(file);
}

/**
 * Resolve a runner function for a JSDOM instance, an existing VM context,
 * a jsdom window, or a plain VM context object.
 */
function resolveRunner(windowOrContext) {
  if (windowOrContext && typeof windowOrContext.getInternalVMContext === "function") {
    const context = windowOrContext.getInternalVMContext();
    return (source, filename) => new vm.Script(source, { filename }).runInContext(context);
  }
  if (vm.isContext(windowOrContext)) {
    return (source, filename) => new vm.Script(source, { filename }).runInContext(windowOrContext);
  }
  if (windowOrContext && typeof windowOrContext.eval === "function") {
    return (source, filename, hasOrigin) => windowOrContext.eval(hasOrigin ? `${source}\n//# sourceURL=${filename}` : source);
  }
  const context = vm.createContext(windowOrContext);
  return (source, filename) => new vm.Script(source, { filename }).runInContext(context);
}

function orderByManifest(files) {
  const manifestOrder = new Map(getAllContentScripts().map((file, index) => [file, index]));
  const unique = Array.from(new Set(files));
  const inManifest = unique
    .filter((file) => manifestOrder.has(file))
    .sort((a, b) => manifestOrder.get(a) - manifestOrder.get(b));
  const outside = unique.filter((file) => !manifestOrder.has(file));
  return [...inManifest, ...outside];
}

/**
 * Load manifest content scripts (or an explicit subset) into a JSDOM instance,
 * jsdom window, VM context, or plain VM sandbox object.
 * @param {any} windowOrContext
 * @param {{
 *   scripts?: Iterable<string>,
 *   exclude?: string | Iterable<string>,
 *   prefixOrigin?: string,
 *   onError?: (file: string, error: unknown) => void
 * }} [options]
 * @returns {string[]}
 */
function loadExtensionScripts(windowOrContext, { scripts, exclude, prefixOrigin = "", onError } = {}) {
  const excluded = toExcludeSet(exclude);
  const list = scripts
    ? (excluded ? [...scripts].filter((file) => !excluded.has(file)) : [...scripts])
    : getContentScripts({ exclude });
  const run = resolveRunner(windowOrContext);
  const hasOrigin = Boolean(prefixOrigin);
  for (const file of list) {
    const filename = hasOrigin ? `${prefixOrigin}${file}` : file;
    const source = getScriptSource(file);
    if (typeof onError === "function") {
      try {
        run(source, filename, hasOrigin);
      } catch (error) {
        onError(file, error);
      }
    } else {
      run(source, filename, hasOrigin);
    }
  }
  return list;
}

/**
 * Load the control-layer stack (plus any optional extra scripts) in manifest order.
 * @param {any} windowOrContext
 * @param {{
 *   exclude?: string | Iterable<string>,
 *   extra?: Iterable<string>,
 *   prefixOrigin?: string,
 *   onError?: (file: string, error: unknown) => void
 * }} [options]
 * @returns {string[]}
 */
function loadControlStack(windowOrContext, { exclude, extra = [], prefixOrigin = "", onError } = {}) {
  const scripts = orderByManifest([...CONTROL_STACK_SCRIPTS, ...extra]);
  return loadExtensionScripts(windowOrContext, { scripts, exclude, prefixOrigin, onError });
}

/**
 * Load the minimal control-adapter stack (plus any optional extra scripts) in manifest order.
 * Used by lightweight VM harnesses that inject their own stubs for ai-helpers / custom-controls.
 * @param {any} windowOrContext
 * @param {{
 *   exclude?: string | Iterable<string>,
 *   extra?: Iterable<string>,
 *   prefixOrigin?: string,
 *   onError?: (file: string, error: unknown) => void
 * }} [options]
 * @returns {string[]}
 */
function loadControlAdapters(windowOrContext, { exclude, extra = [], prefixOrigin = "", onError } = {}) {
  const scripts = orderByManifest([...CONTROL_ADAPTER_SCRIPTS, ...extra]);
  // Restore the adapter-only environment before later scripts (e.g. content.js)
  // run. A separate VM self and globalThis must see the same stub or absence.
  const afterBundle = scripts.splice(scripts.indexOf("controls-bundle.js") + 1);
  const options = { exclude: toExcludeSet(exclude), prefixOrigin, onError };
  const global = windowOrContext.getInternalVMContext ? windowOrContext.window : windowOrContext;
  const scope = global.self || global;
  const custom = scope.ResumeProCustomControls;
  const loaded = loadExtensionScripts(windowOrContext, { ...options, scripts });
  if (loaded.includes("controls-bundle.js")) {
    for (const target of new Set([global, scope])) {
      if (custom === undefined) delete target.ResumeProCustomControls;
      else target.ResumeProCustomControls = custom;
    }
  }
  return loaded.concat(loadExtensionScripts(windowOrContext, { ...options, scripts: afterBundle }));
}

module.exports = {
  EXTENSION_DIR,
  CONTROL_STACK_SCRIPTS,
  CONTROL_ADAPTER_SCRIPTS,
  readManifest,
  getContentScripts,
  getScriptSource,
  loadExtensionScripts,
  loadControlStack,
  loadControlAdapters
};

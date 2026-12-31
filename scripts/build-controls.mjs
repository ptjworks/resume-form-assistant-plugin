import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const outFile = fileURLToPath(new URL("../extension/controls-bundle.js", import.meta.url));

// Keep the Node export outside esbuild's module transform. A page can expose a
// DOM element or even a cross-origin frame as "module" (#275).
const footer = `
  try {
    if (typeof module === "object" && module && typeof module.exports === "object") {
      module.exports = {
        customControls: scope.ResumeProCustomControls,
        controls: scope.ResumeProControls,
        registry: scope.ResumeProControlRegistry
      };
    }
  } catch {
    // Accessing a cross-origin frame's properties throws SecurityError.
  }
})(typeof globalThis !== "undefined" ? globalThis : self, typeof require === "function" ? require : undefined);`;

export async function buildControls({ write = true } = {}) {
  const { outputFiles, metafile } = await esbuild.build({
    absWorkingDir: root,
    entryPoints: ["src/controls/index.js"],
    outfile: outFile,
    bundle: true,
    format: "iife",
    platform: "browser",
    target: ["chrome116"],
    minify: false,
    charset: "utf8",
    metafile: true,
    write: false,
    // esbuild's dynamic require shim is always a function, even in browsers.
    // Pass through the real CommonJS binding so the legacy typeof guards work.
    define: { require: "nodeRequire" },
    banner: { js: "// Generated from src/controls/index.js by npm run build:controls. Do not edit.\n(function (scope, nodeRequire) {" },
    footer: { js: footer }
  });
  const code = outputFiles[0].text.replace(/\r\n?/g, "\n");
  if (write) await writeFile(outFile, code, "utf8");
  return { code, metafile, outFile };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const check = process.argv.includes("--check");
  const { code } = await buildControls({ write: !check });
  if (check) {
    const current = await readFile(outFile).catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    if (!current?.equals(Buffer.from(code))) {
      console.error("extension/controls-bundle.js is missing or stale. Run npm run build:controls and commit the result.");
      process.exitCode = 1;
    }
  }
}

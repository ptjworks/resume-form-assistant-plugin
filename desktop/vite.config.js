import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, normalizePath, searchForWorkspaceRoot } from "vite";
import { viteStaticCopy } from "vite-plugin-static-copy";
import { assertPolicyApproval } from "./scripts/check-desktop-release.js";

// Normal production/dry-run artifacts contain only maintainer-confirmed
// policy text. The dev server still includes the review documents for inspection.
function platformPolicyDocuments() {
  const docs = new URL("../docs/", import.meta.url);
  const files = ["user-agreement.md", "privacy-policy.md", "overseas-data-notice.md", "community-rules.md"];
  const rawImports = new Set(files.map(file => `${normalizePath(fileURLToPath(new URL(file, docs)))}?raw`));
  let omitReviewText = false;
  return {
    name: "platform-policy-documents",
    enforce: "pre",
    configResolved(config) {
      if (config.command !== "build") return;
      try {
        assertPolicyApproval(readFileSync(new URL("platform-policy-review.json", docs), "utf8"),
          file => readFileSync(new URL(file, docs)));
      } catch {
        omitReviewText = true;
      }
    },
    load(id) {
      if (omitReviewText && rawImports.has(normalizePath(id))) return 'export default "";';
    },
  };
}

export default defineConfig({
  plugins: [
    platformPolicyDocuments(),
    react(),
    // pdf.js 的 cMap 是运行时按需 fetch 的静态资源，与插件同版本（见 vendor/pdfjs）。
    // vite-plugin-static-copy 默认保留源目录结构，这里用 stripBase 拍平到 dest 下。
    viteStaticCopy({
      targets: [
        { src: "node_modules/pdfjs-dist/cmaps/*", dest: "pdfjs/cmaps", rename: { stripBase: true } },
        { src: "node_modules/tesseract.js/dist/worker.min.js", dest: "ocr", rename: { stripBase: true } },
        { src: "node_modules/tesseract.js-core/tesseract-core*-lstm.wasm.js", dest: "ocr/core", rename: { stripBase: true } },
        { src: "node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz", dest: "ocr/lang", rename: { stripBase: true } },
        { src: "node_modules/@tesseract.js-data/chi_sim/4.0.0_best_int/chi_sim.traineddata.gz", dest: "ocr/lang", rename: { stripBase: true } },
        { src: "node_modules/tesseract.js-core/LICENSE", dest: "ocr", rename: { stripBase: true } },
        { src: "node_modules/tesseract.js/LICENSE.md", dest: "ocr", rename: { stripBase: true } },
        // Preserve the license notices for the editor and its bundled dependencies.
        { src: "node_modules/@tiptap/*/LICENSE*", dest: "licenses" },
        { src: "node_modules/{prosemirror-*,orderedmap,rope-sequence,w3c-keyname,linkifyjs}/LICENSE*", dest: "licenses" },
      ],
    }),
  ],
  server: {
    port: 1420,
    strictPort: true,
    host: "127.0.0.1",
    fs: {
      allow: [
        searchForWorkspaceRoot(process.cwd()),
        fileURLToPath(new URL("../docs/", import.meta.url)),
        ...["profile-fields.js", "resume-utils.js", "ai-helpers.js", "template-fields.js"]
          .map((name) => fileURLToPath(new URL(`../extension/${name}`, import.meta.url))),
      ],
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
});

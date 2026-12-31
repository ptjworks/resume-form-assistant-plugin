import { initCustomControls } from "./legacy/custom-controls.js";
import { initControlAdapters } from "./legacy/control-adapters.js";

const scope = typeof globalThis !== "undefined" ? globalThis : self;
// Classic helpers attach to self, which can be a separate object in VM harnesses.
const host = typeof self !== "undefined" ? self : scope;
initCustomControls(host);
initControlAdapters(host);
if (host !== scope) {
  scope.ResumeProCustomControls = host.ResumeProCustomControls;
  scope.ResumeProControls = host.ResumeProControls;
}

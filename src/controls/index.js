import { initCustomControls } from "./legacy/custom-controls.js";
import { initControlAdapters } from "./legacy/control-adapters.js";
import {
  CONTROL_KINDS,
  EVIDENCE_TIERS,
  EVIDENCE_TIER_ORDER,
  FAILURE_REASONS,
  OPTIONAL_DRIVER_METHODS,
  isDisabledControl,
  isElementNode,
  isForbiddenControl,
  validateDetection,
  validateDriver
} from "./core/driver.js";
import { createDefaultRegistry, createRegistry } from "./core/registry.js";

const scope = typeof globalThis !== "undefined" ? globalThis : self;
// Classic helpers attach to self, which can be a separate object in VM harnesses.
const host = typeof self !== "undefined" ? self : scope;
initCustomControls(host);
initControlAdapters(host);

const defaultRegistry = createDefaultRegistry();
host.ResumeProControlRegistry = Object.freeze({
  EVIDENCE_TIERS,
  EVIDENCE_TIER_ORDER,
  CONTROL_KINDS,
  FAILURE_REASONS,
  OPTIONAL_DRIVER_METHODS,
  isElementNode,
  isDisabledControl,
  isForbiddenControl,
  validateDriver,
  validateDetection,
  createRegistry,
  createDefaultRegistry,
  defaultRegistry
});

if (host !== scope) {
  scope.ResumeProCustomControls = host.ResumeProCustomControls;
  scope.ResumeProControls = host.ResumeProControls;
  scope.ResumeProControlRegistry = host.ResumeProControlRegistry;
}

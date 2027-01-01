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
import * as domSkeletonModule from "./core/dom-skeleton.js";
import * as fusionModule from "./drivers/fusion.js";
import * as iviewModule from "./drivers/iview.js";
import * as antdModule from "./drivers/antd.js";
import * as elementModule from "./drivers/element.js";
import * as arcoModule from "./drivers/arco.js";
import * as layuiModule from "./drivers/layui.js";
import * as bossModule from "./drivers/boss.js";
import * as udModule from "./drivers/ud.js";
import * as ariaModule from "./drivers/aria.js";
import * as genericModule from "./drivers/generic.js";

const { fusionDriver } = fusionModule;
const { iviewDriver } = iviewModule;
const { antdDriver } = antdModule;
const { elementDriver } = elementModule;
const { arcoDriver } = arcoModule;
const { layuiDriver } = layuiModule;
const { bossDriver } = bossModule;
const { udDriver } = udModule;
const { ariaDriver } = ariaModule;
const { genericDriver } = genericModule;

const scope = typeof globalThis !== "undefined" ? globalThis : self;
// Classic helpers attach to self, which can be a separate object in VM harnesses.
const host = typeof self !== "undefined" ? self : scope;
const driverModules = Object.freeze({
  fusion: fusionModule,
  iview: iviewModule,
  antd: antdModule,
  element: elementModule,
  arco: arcoModule,
  layui: layuiModule,
  boss: bossModule,
  ud: udModule,
  aria: ariaModule,
  generic: genericModule
});
initCustomControls(host, { drivers: driverModules });
initControlAdapters(host, { drivers: driverModules });
const domSkeleton = Object.freeze({ ...domSkeletonModule });
if (host.ResumeProControls) {
  host.ResumeProControls = { ...host.ResumeProControls, domSkeleton };
}

const defaultRegistry = createDefaultRegistry();
defaultRegistry
  .register(fusionDriver)
  .register(iviewDriver)
  .register(antdDriver)
  .register(elementDriver)
  .register(arcoDriver)
  .register(layuiDriver)
  .register(bossDriver)
  .register(udDriver)
  .register(ariaDriver)
  .register(genericDriver);

const drivers = Object.freeze({
  fusion: fusionDriver,
  iview: iviewDriver,
  antd: antdDriver,
  element: elementDriver,
  arco: arcoDriver,
  layui: layuiDriver,
  boss: bossDriver,
  ud: udDriver,
  aria: ariaDriver,
  generic: genericDriver
});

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
  defaultRegistry,
  drivers
});

if (host !== scope) {
  scope.ResumeProCustomControls = host.ResumeProCustomControls;
  scope.ResumeProControls = host.ResumeProControls;
  scope.ResumeProControlRegistry = host.ResumeProControlRegistry;
}

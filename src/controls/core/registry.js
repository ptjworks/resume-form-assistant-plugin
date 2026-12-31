// Deterministic, fail-closed ControlRegistry.
//
// Resolution contract for `registry.detect(node, env = {})`:
// 1. Non-Element nodes and always-forbidden controls return:
//      `{ status: "forbidden", reason: "unsupported_control", driver: null, detection: null }`
// 2. Disabled controls (unless `env.includeDisabled === true`) return:
//      `{ status: "forbidden", reason: "disabled_control", driver: null | ControlDriver, detection: null | ControlDetection }`
// 3. Drivers are evaluated strictly by tier order:
//      "owned-structure" -> "wired-aria" -> "generic"
//    Every driver within a tier runs in read-only mode (`env.readOnly === true`).
//    Each driver's `detect()` + `validateDetection()` runs inside a per-driver
//    exception boundary; throwing, malformed, or non-containing (`!root.contains(node)`)
//    detections are rejected cleanly as non-matches so one faulty driver cannot
//    crash `detect()` / `detectAll()` or claim an unrelated node.
//    Lower tiers are ONLY consulted if the higher tier yields ZERO valid matches.
// 4. Within a tier:
//    - 1 match  -> `{ status: "matched", reason: "", driver, detection }`
//      (unless `detection.root` is forbidden -> `unsupported_control`, or
//      disabled without `includeDisabled` -> `disabled_control`)
//    - >=2 matches -> fail-closed unless a SINGLE candidate owns a strictly narrower
//      sub-root containing `node` that is strictly enclosed by every other candidate's root.
//      Otherwise returns:
//      `{ status: "ambiguous", reason: "ambiguous_control", driver: null, detection: null, candidates }`
//      where `candidates` is deterministically sorted by code-point order of `driverId`.
//      Registration order NEVER breaks ties.
// 5. If no tier matches -> `{ status: "unmatched", reason: "", driver: null, detection: null }`.
//
// Architectural invariant: zero UI-library-specific CSS class prefixes live here.

import {
  EVIDENCE_TIER_ORDER,
  FAILURE_REASONS,
  isDisabledControl,
  isElementNode,
  isForbiddenControl,
  validateDetection,
  validateDriver
} from "./driver.js";

function elementContains(container, target) {
  if (!isElementNode(container) || !isElementNode(target)) return false;
  if (container === target) return true;
  return typeof container.contains === "function" && Boolean(container.contains(target));
}

function strictlyEncloses(outer, inner) {
  return outer !== inner && elementContains(outer, inner);
}

/**
 * Resolve multiple matches within the same evidence tier.
 * Returns the unique winner ONLY if one candidate's root contains `node` and is
 * strictly enclosed by every other candidate's root. Otherwise returns null
 * (fail-closed ambiguity).
 *
 * This predicate depends solely on the DOM containment partial order and is
 * strictly invariant to driver registration order.
 *
 * @param {Element} node
 * @param {Array<{ driver: import("./driver.js").ControlDriver, detection: import("./driver.js").ControlDetection }>} matches
 */
function resolveStrictNarrowestMatch(node, matches) {
  const narrowest = matches.filter((candidate) => {
    const candidateRoot = candidate.detection.root;
    if (!elementContains(candidateRoot, node)) return false;
    return matches.every(
      (other) => other === candidate || strictlyEncloses(other.detection.root, candidateRoot)
    );
  });
  return narrowest.length === 1 ? narrowest[0] : null;
}

function sortCandidatesDeterministically(matches) {
  return [...matches]
    .sort((a, b) => (a.driver.id < b.driver.id ? -1 : a.driver.id > b.driver.id ? 1 : 0))
    .map(({ driver, detection }) => ({
      driverId: driver.id,
      driver,
      detection
    }));
}

/**
 * Create a deterministic, fail-closed ControlRegistry.
 * @param {Iterable<import("./driver.js").ControlDriver>} [initialDrivers]
 */
export function createRegistry(initialDrivers = []) {
  /** @type {Map<string, import("./driver.js").ControlDriver>} */
  const driversById = new Map();

  function register(driver) {
    const validated = validateDriver(driver);
    if (driversById.has(validated.id)) {
      throw new Error(`ControlDriver "${validated.id}" is already registered`);
    }
    const frozenDriver = Object.freeze({
      ...validated,
      kinds: Object.freeze([...validated.kinds])
    });
    driversById.set(frozenDriver.id, frozenDriver);
    return registry;
  }

  function get(id) {
    return driversById.get(id);
  }

  function has(id) {
    return driversById.has(id);
  }

  function list(filter) {
    const all = Array.from(driversById.values());
    if (filter && typeof filter === "object" && typeof filter.tier === "string") {
      return all.filter((driver) => driver.tier === filter.tier);
    }
    return all;
  }

  function detect(node, env = {}) {
    const safeEnv = env && typeof env === "object" ? env : {};
    const includeDisabled = Boolean(safeEnv.includeDisabled);

    if (!isElementNode(node)) {
      return {
        status: "forbidden",
        reason: FAILURE_REASONS.UNSUPPORTED_CONTROL,
        driver: null,
        detection: null
      };
    }

    if (isForbiddenControl(node, { includeDisabled: false })) {
      return {
        status: "forbidden",
        reason: FAILURE_REASONS.UNSUPPORTED_CONTROL,
        driver: null,
        detection: null
      };
    }

    if (!includeDisabled && isDisabledControl(node)) {
      return {
        status: "forbidden",
        reason: FAILURE_REASONS.DISABLED_CONTROL,
        driver: null,
        detection: null
      };
    }

    const readOnlyEnv = Object.freeze({ ...safeEnv, readOnly: true });

    for (const tier of EVIDENCE_TIER_ORDER) {
      const tierDrivers = [];
      for (const driver of driversById.values()) {
        if (driver.tier === tier) tierDrivers.push(driver);
      }
      if (tierDrivers.length === 0) continue;

      const matches = [];
      for (const driver of tierDrivers) {
        let validated;
        try {
          const detection = driver.detect(node, readOnlyEnv);
          if (detection == null) continue;
          validated = validateDetection(detection, driver);
          if (!elementContains(validated.root, node)) continue;
        } catch {
          // Isolate throwing or malformed drivers so one broken driver cannot
          // crash detection/detectAll; reject its faulty output cleanly.
          continue;
        }
        matches.push({ driver, detection: validated });
      }

      if (matches.length === 0) continue;

      const winner =
        matches.length === 1
          ? matches[0]
          : resolveStrictNarrowestMatch(node, matches);

      if (!winner) {
        return {
          status: "ambiguous",
          reason: FAILURE_REASONS.AMBIGUOUS_CONTROL,
          driver: null,
          detection: null,
          candidates: sortCandidatesDeterministically(matches)
        };
      }

      if (isForbiddenControl(winner.detection.root, { includeDisabled: false })) {
        return {
          status: "forbidden",
          reason: FAILURE_REASONS.UNSUPPORTED_CONTROL,
          driver: winner.driver,
          detection: winner.detection
        };
      }

      if (!includeDisabled && (winner.detection.disabled || isDisabledControl(winner.detection.root))) {
        return {
          status: "forbidden",
          reason: FAILURE_REASONS.DISABLED_CONTROL,
          driver: winner.driver,
          detection: winner.detection
        };
      }

      return {
        status: "matched",
        reason: "",
        driver: winner.driver,
        detection: winner.detection
      };
    }

    return {
      status: "unmatched",
      reason: "",
      driver: null,
      detection: null
    };
  }

  /**
   * Convenience read-only scanner for contract tests. Walks `root` in document
   * order and returns deduplicated `"matched"` and `"ambiguous"` detections.
   * @param {Document | DocumentFragment | Element} root
   * @param {Record<string, any>} [env]
   */
  function detectAll(root, env = {}) {
    if (!root || typeof root.querySelectorAll !== "function") return [];

    const nodes = [];
    if (isElementNode(root)) nodes.push(root);
    for (const child of root.querySelectorAll("*")) {
      nodes.push(child);
    }

    const results = [];
    const seenMatchedRoots = new Set();
    const seenAmbiguous = new Set();
    const ambiguousSignatures = [];

    for (const node of nodes) {
      const outcome = detect(node, env);
      if (outcome.status === "matched") {
        if (seenMatchedRoots.has(outcome.detection.root)) continue;
        seenMatchedRoots.add(outcome.detection.root);
        results.push({ node, ...outcome });
      } else if (outcome.status === "ambiguous") {
        const keyParts = outcome.candidates.map((c) => c.driverId).join("|");
        const roots = outcome.candidates.map((c) => c.detection.root);
        const alreadySeen = ambiguousSignatures.some(
          (entry) =>
            entry.keyParts === keyParts &&
            entry.roots.length === roots.length &&
            entry.roots.every((r, idx) => r === roots[idx])
        );
        if (alreadySeen || seenAmbiguous.has(node)) continue;
        seenAmbiguous.add(node);
        ambiguousSignatures.push({ keyParts, roots });
        results.push({ node, ...outcome });
      }
    }

    return results;
  }

  const registry = Object.freeze({
    register,
    get,
    has,
    list,
    detect,
    detectAll
  });

  if (initialDrivers) {
    for (const driver of initialDrivers) {
      register(driver);
    }
  }

  return registry;
}

/**
 * Create the default empty registry ready for Phase 2 driver registrations.
 */
export function createDefaultRegistry() {
  return createRegistry();
}

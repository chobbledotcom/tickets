/**
 * Declarative registry and runtime tuning for the repository's jscpd scans.
 *
 * `scripts/cpd.ts --all` runs every declared scan (plus TLA CPD) in parallel
 * through one Deno process and one `ensureJscpd()` verification.
 */

import type { ScanOptions } from "./options.ts";

/** One jscpd scan in the repository's CPD suite. */
export interface CpdScanSpec {
  readonly config: string;
  readonly focusTree?: string;
}

/* jscpd:ignore-start -- static data, not code */
/** Every jscpd scan run by `deno task cpd`, ordered longest-first so bounded
 * parallel workers start the slowest scans (`renamed`, `test`) immediately. */
export const CPD_SCANS: readonly CpdScanSpec[] = [
  { config: "cfg/jscpd.renamed.json" },
  { config: "cfg/jscpd.test.json" },
  { config: "cfg/jscpd.json" },
  { config: "cfg/jscpd.helpers.json", focusTree: "test/test-utils" },
  { config: "cfg/jscpd.specs.json", focusTree: "test/specs/support" },
  { config: "cfg/jscpd.css.json" },
  { config: "cfg/jscpd.support.json" },
];
/* jscpd:ignore-end */

/** Default Rayon thread cap for the static musl jscpd binary. Musl's allocator
 * contends heavily past two threads, wasting kernel futex time and slowing
 * scans down; capping at two threads avoids lock contention while keeping
 * single-scan runs fast. */
const JSCPD_RAYON_THREADS = "2";

/** Maximum concurrent jscpd processes. At two Rayon threads per process, three
 * workers finish all scans inside `renamed`'s critical path while keeping peak
 * combined RSS around ~1 GiB. */
const CPD_WORKER_CAP = 3;

/** Environment overrides for one jscpd subprocess. Respects an explicit
 * `RAYON_NUM_THREADS` from the caller; otherwise caps threads at two. */
export const jscpdEnv = (
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string> =>
  env.RAYON_NUM_THREADS ? {} : { RAYON_NUM_THREADS: JSCPD_RAYON_THREADS };

/** Concurrent scan limit for `hardwareConcurrency` logical CPUs: at most one
 * worker per two CPUs (matching the two-thread cap), clamped to `[1, 3]`. */
export const cpdWorkerCount = (hardwareConcurrency: number): number =>
  Math.min(CPD_WORKER_CAP, Math.max(1, Math.floor(hardwareConcurrency / 2)));

/** Convert a declarative scan spec into the options `runJscpdScan` expects. */
export const scanSpecToOptions = (spec: CpdScanSpec): ScanOptions => ({
  args: ["--config", spec.config],
  config: spec.config,
  focusTree: spec.focusTree,
});

/** Exit status of one CPD scan (subprocess exit code plus filtered verdict). */
export interface CpdOutcome {
  readonly code: number;
  readonly failed: boolean;
}

/** Combined exit code across one or more CPD scans: the first non-zero
 * subprocess exit code, else 1 when any scan failed after focus-tree
 * filtering, else 0. */
export const combinedCpdExitCode = (
  outcomes: readonly CpdOutcome[],
): number => {
  const nonZero = outcomes.find((outcome) => outcome.code !== 0);
  if (nonZero !== undefined) return nonZero.code;
  return outcomes.some((outcome) => outcome.failed) ? 1 : 0;
};

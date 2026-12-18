/**
 * Declarative registry, runtime tuning, and outcome helpers for the
 * repository's jscpd scans.
 *
 * `scripts/cpd.ts --all` runs every declared scan (plus TLA CPD) in parallel
 * through one Deno process and one `ensureJscpd()` verification.
 */

import { iterateUntil } from "#fp";
import type { CapturedOutput } from "#scripts/process.ts";
import { parseWorkerCount } from "#scripts/workers.ts";
import type { ScanOptions } from "./options.ts";
import {
  describeWorstFamily,
  pairsTouchingTree,
  rankCloneFamilies,
  readClonePairs,
} from "./worst.ts";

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
 * scans down. Capping at two threads avoids lock contention while keeping
 * single-scan runs fast. */
const JSCPD_RAYON_THREADS = "2";

/** Maximum concurrent jscpd processes. At two Rayon threads per process, three
 * workers finish all scans inside `renamed`'s critical path while keeping peak
 * combined RSS around ~1 GiB. */
const CPD_WORKER_CAP = 3;

/** Environment overrides for one jscpd subprocess. Respects an explicit
 * positive whole `RAYON_NUM_THREADS` from the caller. Otherwise caps threads
 * at two. */
export const jscpdEnv = (
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string> =>
  parseWorkerCount(env.RAYON_NUM_THREADS, 0) > 0
    ? {}
    : { RAYON_NUM_THREADS: JSCPD_RAYON_THREADS };

/** Concurrent scan limit for `hardwareConcurrency` logical CPUs: at most one
 * worker per two CPUs (matching the two-thread cap), clamped to `[1, 3]`. */
export const cpdWorkerCount = (hardwareConcurrency: number): number =>
  Number.isFinite(hardwareConcurrency)
    ? Math.min(CPD_WORKER_CAP, Math.max(1, Math.floor(hardwareConcurrency / 2)))
    : 1;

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

/** Buffered output and exit status of one CPD scan. */
export interface BufferedScan extends CpdOutcome {
  readonly hasDuplication: boolean;
  readonly stderr: string;
  readonly stdout: string;
  readonly worstLines: readonly string[];
}

const appendLine = (existing: string, line: string): string =>
  existing.length === 0 || existing.endsWith("\n")
    ? `${existing}${line}\n`
    : `${existing}\n${line}\n`;

/** Format a failed scan outcome when jscpd exited without writing its JSON
 * report. */
export const missingReportOutcome = (
  config: string,
  report: string,
  result: Pick<CapturedOutput, "code" | "signal" | "stderr" | "stdout">,
): BufferedScan => {
  const status = result.signal
    ? `signal ${result.signal} (exit code ${result.code})`
    : `exit code ${result.code}`;
  return {
    code: result.code === 0 ? 1 : result.code,
    failed: true,
    hasDuplication: false,
    stderr: appendLine(
      result.stderr,
      `${config}: jscpd finished with ${status} without writing ${report}.`,
    ),
    stdout: result.stdout,
    worstLines: [],
  };
};

/** Format a failed scan outcome when a scan threw before completing,
 * preserving any output buffered before the failure. */
export const errorScanOutcome = (
  label: string,
  error: unknown,
  buffered: { readonly stderr?: string; readonly stdout?: string } = {},
): BufferedScan => {
  const message = error instanceof Error ? error.message : String(error);
  return {
    code: 1,
    failed: true,
    hasDuplication: false,
    stderr: appendLine(buffered.stderr ?? "", `${label}: ${message}`),
    stdout: buffered.stdout ?? "",
    worstLines: [],
  };
};

/** Turn one jscpd subprocess result and its optional JSON report into a
 * buffered scan outcome. A missing or corrupt report fails the scan without
 * claiming code duplication. */
export const parseJscpdOutput = (
  options: ScanOptions,
  report: string,
  output: Pick<CapturedOutput, "code" | "signal" | "stderr" | "stdout">,
  reportText: string | null,
  root: string,
): BufferedScan => {
  if (reportText === null) {
    return missingReportOutcome(options.config, report, output);
  }
  try {
    const rawPairs = readClonePairs(JSON.parse(reportText));
    const pairs =
      options.focusTree === undefined
        ? rawPairs
        : pairsTouchingTree(rawPairs, root, options.focusTree);
    const hasDuplication = pairs.length > 0;
    return {
      code: output.code,
      failed: output.code !== 0 || hasDuplication,
      hasDuplication,
      stderr: output.stderr,
      stdout: output.stdout,
      worstLines: describeWorstFamily(
        options.config,
        rankCloneFamilies(pairs),
        root,
      ),
    };
  } catch (error) {
    // Keep buffered subprocess output when a crash leaves truncated JSON.
    return errorScanOutcome(options.config, error, output);
  }
};

/** Write every byte to a synchronous writer, looping past short writes. */
export const writeAllSync = (
  writer: { writeSync(chunk: Uint8Array): number },
  bytes: Uint8Array,
): void => {
  iterateUntil(0, (offset) => {
    if (offset >= bytes.length) return { done: true, value: undefined };
    const written = writer.writeSync(bytes.subarray(offset));
    if (written <= 0) throw new Error("Short write made no progress");
    return { done: false, next: offset + written };
  });
};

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

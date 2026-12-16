import { isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { once } from "#fp";
import { collectItems, follow, stateCell } from "#scripts/fp.ts";
import { removeIfPresent, withCleanup } from "./cleanup.ts";
import { readTextFileOrNull } from "./not-found.ts";
import { denoCommand } from "./process.ts";
import { toDisplayPath } from "./project-root.ts";
import { readStream } from "./stream-lines.ts";
import {
  isStepFailureDiagnostic,
  parseTapDiagnosticBlock,
  type TapDiagnostic,
} from "./tap-diagnostics.ts";
import {
  type CompactFailure,
  type CompactTapSummary,
  formatLocation,
  junitErroredTests,
  junitErrorFiles,
  type Location,
  NO_TAP_DIAGNOSTIC,
  printCompactSummary,
} from "./tap-summary.ts";

type List<T> = { readonly head: T; readonly tail: List<T> } | null;

type OutputWrite = readonly [(line: string) => void, string];

type PendingFailure = {
  readonly diagnosticLines?: List<string>;
  readonly name: string;
};

type CompactTapReporterOptions = {
  cwd: string;
  estimatedTotal?: number | undefined;
  hideProgress?: boolean;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
};

type ReporterConfig = {
  readonly cwd: string;
  readonly fileEstimate: number;
  readonly hideProgress: boolean;
  readonly stderr: (line: string) => void;
  readonly stdout: (line: string) => void;
};

type ReporterState = {
  readonly consumedResults: number;
  readonly dropped: readonly string[];
  readonly estimatedTotal: number;
  readonly failed: number;
  readonly failures: List<CompactFailure>;
  readonly lastResultName: string | undefined;
  readonly passed: number;
  readonly pendingFailure: PendingFailure | undefined;
  readonly sawTap: boolean;
  readonly skipped: number;
};

type Transition = {
  readonly state: ReporterState;
  readonly writes: readonly OutputWrite[];
};

const prepend = <T>(tail: List<T>, head: T): List<T> => ({ head, tail });

const listToArray = <T>(list: List<T>): T[] =>
  collectItems<T>((emit) => {
    follow(list, (node) => {
      if (node === null) return;
      emit(node.head);
      return node.tail;
    });
  }).toReversed();

const unchanged = (state: ReporterState): Transition => ({ state, writes: [] });

const PROGRESS_WIDTH = 24;
/** The dying child's own lines land at the end of its output, so the last
 * ones are the cause; the cap keeps a chatty run from flooding the summary. */
const DROPPED_LINE_CAP = 50;
const TEST_RESULT_RE = /^\s*(not\s+)?ok\s+\d+(?:\s+-\s+(.*))?$/;
const PLAN_RE = /^\s*(\d+)\.\.(\d+)(?:\s+#.*)?$/;
const stripTapDirective = (name: string): string =>
  name.replace(/\s+#\s+(?:SKIP|TODO)\b.*$/i, "").trim();

const locationFromDiagnostic = (
  cwd: string,
  diagnostic: TapDiagnostic,
): Location | undefined => {
  if (!diagnostic.at?.file) return;
  return {
    column: diagnostic.at.column,
    file: toDisplayPath(cwd, diagnostic.at.file),
    line: diagnostic.at.line,
  };
};

const parseFileUrl = (url: string): string | null => {
  try {
    return fileURLToPath(url);
  } catch {
    return null;
  }
};

const locationFromStack = (
  cwd: string,
  message: string,
): Location | undefined => {
  const matches = message.match(/file:\/\/[^\s)]+:\d+:\d+/g) ?? [];
  for (const match of matches) {
    // The pattern ends in :line:column, so both colons are always there.
    const columnSplit = match.lastIndexOf(":");
    const lineSplit = match.lastIndexOf(":", columnSplit - 1);

    const file = parseFileUrl(match.slice(0, lineSplit));
    if (file === null) continue;

    const rel = relative(cwd, file);
    if (rel.startsWith("..")) continue;

    return {
      column: Number(match.slice(columnSplit + 1)),
      file: rel || ".",
      line: Number(match.slice(lineSplit + 1, columnSplit)),
    };
  }
  return;
};

const initialState = (estimatedTotal: number): ReporterState => ({
  consumedResults: 0,
  dropped: [],
  estimatedTotal,
  failed: 0,
  failures: null,
  lastResultName: undefined,
  passed: 0,
  pendingFailure: undefined,
  sawTap: false,
  skipped: 0,
});

const growEstimatedTotal = (current: number, total: number): number =>
  total <= 0 ? current : Math.max(current, total);

/** Keep a line the TAP grammar does not define for the summary: it is the
 * child's own voice — an error, a panic, or a leak report. */
const appendDropped = (
  dropped: readonly string[],
  line: string,
): readonly string[] => {
  const next = [...dropped, line];
  return next.length > DROPPED_LINE_CAP ? next.slice(1) : next;
};

const formatResultLine = (
  state: ReporterState,
  hideProgress: boolean,
  write: (line: string) => void,
  prefix: string,
  name: string,
): Transition => {
  if (hideProgress) return { state, writes: [[write, `${prefix} ${name}`]] };
  // A result line asks for progress, so at least one test is done.
  const done = state.passed + state.failed;
  const total = growEstimatedTotal(state.estimatedTotal, done);
  const fill = Math.min(
    PROGRESS_WIDTH,
    Math.max(1, Math.round((Math.min(done, total) / total) * PROGRESS_WIDTH)),
  );
  const bar = `${"#".repeat(fill)}${"-".repeat(PROGRESS_WIDTH - fill)}`;
  const count = `${String(done).padStart(String(total).length, " ")}/${total}`;
  return {
    state: { ...state, estimatedTotal: total },
    writes: [[write, `${prefix} [${bar}] ${count} ${name}`]],
  };
};

const recordFailure = (
  config: ReporterConfig,
  state: ReporterState,
  name: string,
  diagnostic: TapDiagnostic,
): Transition => {
  const message =
    diagnostic.message?.trimEnd() || "No failure message was emitted.";
  const location =
    locationFromStack(config.cwd, message) ??
    locationFromDiagnostic(config.cwd, diagnostic);
  const counted: ReporterState = {
    ...state,
    failed: state.failed + 1,
    failures: prepend(state.failures, { location, message, name }),
  };
  const header = formatResultLine(
    counted,
    config.hideProgress,
    config.stderr,
    "fail",
    name,
  );
  const details = message
    .split("\n")
    .map((detailLine): OutputWrite => [config.stderr, `     ${detailLine}`]);
  return {
    state: header.state,
    writes: [
      ...header.writes,
      [config.stderr, `     at ${formatLocation(location)}`],
      ...details,
    ],
  };
};

const consumeDiagnosticBlock = (
  config: ReporterConfig,
  state: ReporterState,
  name: string,
  lines: List<string>,
): Transition => {
  const cleared: ReporterState = { ...state, pendingFailure: undefined };
  const diagnostic = parseTapDiagnosticBlock(listToArray(lines));
  return isStepFailureDiagnostic(diagnostic)
    ? unchanged(cleared)
    : recordFailure(config, cleared, name, diagnostic);
};

const flushPendingFailure = (
  config: ReporterConfig,
  state: ReporterState,
): Transition => {
  const pending = state.pendingFailure;
  if (!pending) return unchanged(state);
  if (pending.diagnosticLines !== undefined) {
    return consumeDiagnosticBlock(
      config,
      state,
      pending.name,
      pending.diagnosticLines,
    );
  }
  return recordFailure(
    config,
    { ...state, pendingFailure: undefined },
    pending.name,
    { message: NO_TAP_DIAGNOSTIC },
  );
};

/** Handle a non-result line that only updates state without emitting output,
 * or return null when the line is a TAP test result. */
const consumeNonResultLine = (
  state: ReporterState,
  line: string,
  trimmed: string,
): ReporterState | null => {
  if (!trimmed || trimmed.startsWith("#")) return state;
  if (trimmed === "TAP version 14") return { ...state, sawTap: true };
  const plan = trimmed.match(PLAN_RE);
  if (plan) {
    return {
      ...state,
      estimatedTotal: growEstimatedTotal(state.estimatedTotal, Number(plan[2])),
      sawTap: true,
    };
  }
  if (trimmed === "---" || trimmed === "...") {
    return trimmed === "---" && state.pendingFailure
      ? {
          ...state,
          pendingFailure: { ...state.pendingFailure, diagnosticLines: null },
        }
      : state;
  }
  return TEST_RESULT_RE.test(line)
    ? null
    : { ...state, dropped: appendDropped(state.dropped, line) };
};

const consumeResult = (
  config: ReporterConfig,
  state: ReporterState,
  result: RegExpMatchArray,
): Transition => {
  const flushed = flushPendingFailure(config, {
    ...state,
    consumedResults: state.consumedResults + 1,
    sawTap: true,
  });
  const rawName = result[2] ?? "";
  const name = stripTapDirective(result[2] ?? "(unnamed test)");
  const named: ReporterState = { ...flushed.state, lastResultName: name };
  if (result[1]) {
    return {
      state: { ...named, pendingFailure: { name } },
      writes: flushed.writes,
    };
  }
  const counted: ReporterState = {
    ...named,
    passed: named.passed + 1,
    skipped: named.skipped + (/#\s*SKIP\b/i.test(rawName) ? 1 : 0),
  };
  const emitted = formatResultLine(
    counted,
    config.hideProgress,
    config.stdout,
    "ok  ",
    name,
  );
  return {
    state: emitted.state,
    writes: [...flushed.writes, ...emitted.writes],
  };
};

const consumeLineState = (
  config: ReporterConfig,
  state: ReporterState,
  line: string,
): Transition => {
  const trimmed = line.trim();
  const pending = state.pendingFailure;
  if (pending?.diagnosticLines !== undefined) {
    return trimmed === "..."
      ? consumeDiagnosticBlock(
          config,
          state,
          pending.name,
          pending.diagnosticLines,
        )
      : unchanged({
          ...state,
          pendingFailure: {
            ...pending,
            diagnosticLines: prepend(pending.diagnosticLines, line),
          },
        });
  }
  const next = consumeNonResultLine(state, line, trimmed);
  if (next !== null) return unchanged(next);
  return consumeResult(config, state, line.match(TEST_RESULT_RE)!);
};

const createReporter = (options: CompactTapReporterOptions) => {
  const fileEstimate = options.estimatedTotal ?? 0;
  const config: ReporterConfig = {
    cwd: options.cwd,
    fileEstimate,
    hideProgress: options.hideProgress ?? false,
    stderr: options.stderr ?? console.error,
    stdout: options.stdout ?? console.log,
  };
  const state = stateCell<ReporterState>(initialState(fileEstimate));
  const apply = (transition: Transition): ReporterState => {
    state.write(transition.state);
    for (const [write, line] of transition.writes) write(line);
    return transition.state;
  };

  return {
    consumeLine: (line: string): void => {
      apply(consumeLineState(config, state.get(), line));
    },
    finish: (): CompactTapSummary => {
      const final = apply(flushPendingFailure(config, state.get()));
      return {
        droppedLines: [...final.dropped],
        failed: final.failed,
        failures: listToArray(final.failures),
        fileEstimate: config.fileEstimate,
        lastResultName: final.lastResultName,
        passed: final.passed,
        sawTap: final.sawTap,
        skipped: final.skipped,
        suppressedResults: final.consumedResults - final.passed - final.failed,
      };
    },
  };
};

export class CompactTapReporter {
  readonly #reporter = once(() => createReporter(this.options));

  constructor(private readonly options: CompactTapReporterOptions) {}

  consumeLine(line: string): void {
    this.#reporter().consumeLine(line);
  }

  finish(): CompactTapSummary {
    return this.#reporter().finish();
  }
}

/** The report path as the harness process sees it: the child writes the
 * report relative to its own working directory, so reads and removals must
 * resolve the path there, not in the parent's. */
const reportFileFor = (options: {
  cwd: string;
  junitPath?: string;
}): string | undefined =>
  options.junitPath === undefined
    ? undefined
    : isAbsolute(options.junitPath)
      ? options.junitPath
      : join(options.cwd, options.junitPath);

export const runCompactDenoTest = async (
  args: string[],
  options: {
    cwd: string;
    env: Record<string, string>;
    estimatedTotal?: number;
    junitPath?: string;
    /** The `--filter` value the run selects by; set when the caller passed
     * one, so a run that matched nothing can fail loudly. */
    nameFilter?: string;
  },
): Promise<number> => {
  console.log("Running tests...");
  // A report left by a killed prior run must not name this run's dead files:
  // the child rewrites the report only when it completes.
  const reportFile = reportFileFor(options);
  if (reportFile !== undefined) await removeIfPresent(reportFile);
  // A filtered run's child records kept suites beside its marks so the
  // zero-match check can subtract suite containers from reported passes.
  const announcePath =
    options.nameFilter === undefined ? undefined : await Deno.makeTempFile();
  const cleanups =
    announcePath === undefined ? [] : [() => removeIfPresent(announcePath)];
  return await withCleanup(async () => {
    const command = denoCommand(args, {
      cwd: options.cwd,
      env:
        announcePath === undefined
          ? options.env
          : { ...options.env, TICKETS_TEST_FILTER_MARKS: announcePath },
      stderr: "piped",
      stdin: "inherit",
      stdout: "piped",
    });

    const child = command.spawn();
    const reporter = new CompactTapReporter({
      cwd: options.cwd,
      estimatedTotal: options.estimatedTotal,
      hideProgress: Boolean(options.env.CI || options.env.GITHUB_ACTIONS),
    });

    const [status, , stderrText] = await Promise.all([
      child.status,
      readStream(child.stdout, (line) => reporter.consumeLine(line)),
      readStream(child.stderr),
    ]);
    const summary = reporter.finish();
    const junit =
      reportFile === undefined
        ? ""
        : ((await readTextFileOrNull(reportFile)) ?? "");
    printCompactSummary(
      summary,
      { code: status.code, signal: status.signal },
      stderrText,
      junitErrorFiles(junit),
      junitErroredTests(junit),
    );
    // On a clean filtered run, subtract announced suite containers from passes
    // to detect when no test body executed.
    const announcedSuites =
      announcePath === undefined
        ? 0
        : (await Deno.readTextFile(announcePath))
            .split("\n")
            .filter((line) => line.startsWith("kept-suite ")).length;
    if (
      options.nameFilter !== undefined &&
      status.code === 0 &&
      summary.passed - summary.skipped - announcedSuites + summary.failed === 0
    ) {
      console.error(`No test matched --filter ${options.nameFilter}.`);
      return 1;
    }
    return status.code;
  }, cleanups);
};

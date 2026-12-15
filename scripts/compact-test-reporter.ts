import { isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { once } from "#fp";
import { stateCell } from "#scripts/fp.ts";
import { nullIfNotFound, rethrowUnlessNotFound } from "./not-found.ts";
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

type PendingFailure = {
  readonly diagnosticLines?: readonly string[] | undefined;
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
  readonly failures: readonly CompactFailure[];
  readonly lastResultName: string | undefined;
  readonly passed: number;
  readonly pendingFailure: PendingFailure | undefined;
  readonly sawTap: boolean;
  readonly skipped: number;
};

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
  failures: [],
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

/** A bar and a count; the total grows whenever the run outruns it. */
const emitResultLine = (
  state: ReporterState,
  hideProgress: boolean,
  write: (line: string) => void,
  prefix: string,
  name: string,
): ReporterState => {
  if (hideProgress) {
    write(`${prefix} ${name}`);
    return state;
  }

  // A result line is what asks for progress, so at least one test is done
  // and growing the total by it always leaves a total of one or more.
  const done = state.passed + state.failed;
  const total = growEstimatedTotal(state.estimatedTotal, done);
  const shownDone = Math.min(done, total);
  const fill = Math.min(
    PROGRESS_WIDTH,
    Math.max(1, Math.round((shownDone / total) * PROGRESS_WIDTH)),
  );
  const bar = `${"#".repeat(fill)}${"-".repeat(PROGRESS_WIDTH - fill)}`;
  const progress = `[${bar}] ${String(done).padStart(String(total).length, " ")}/${total}`;
  write(`${prefix} ${progress} ${name}`);
  return { ...state, estimatedTotal: total };
};

const recordFailure = (
  config: ReporterConfig,
  state: ReporterState,
  name: string,
  diagnostic: TapDiagnostic,
): ReporterState => {
  const message =
    diagnostic.message?.trimEnd() || "No failure message was emitted.";
  const location =
    locationFromStack(config.cwd, message) ??
    locationFromDiagnostic(config.cwd, diagnostic);
  const failure: CompactFailure = { location, message, name };

  const counted: ReporterState = {
    ...state,
    failed: state.failed + 1,
    failures: [...state.failures, failure],
  };
  const updated = emitResultLine(
    counted,
    config.hideProgress,
    config.stderr,
    "fail",
    name,
  );
  config.stderr(`     at ${formatLocation(location)}`);
  for (const detailLine of message.split("\n")) {
    config.stderr(`     ${detailLine}`);
  }
  return updated;
};

const consumeDiagnosticBlock = (
  config: ReporterConfig,
  state: ReporterState,
  name: string,
  lines: readonly string[],
): ReporterState => {
  const cleared: ReporterState = { ...state, pendingFailure: undefined };
  const diagnostic = parseTapDiagnosticBlock(lines);
  return isStepFailureDiagnostic(diagnostic)
    ? cleared
    : recordFailure(config, cleared, name, diagnostic);
};

const flushPendingFailure = (
  config: ReporterConfig,
  state: ReporterState,
): ReporterState => {
  const pending = state.pendingFailure;
  if (!pending) return state;
  if (pending.diagnosticLines) {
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

/** A `---` marker under a failed result opens its diagnostic block, which
 * the diagnostic collector ends at `...`. Outside a failure both markers
 * are stream structure and nothing reads them. */
const consumeDiagnosticMarker = (
  state: ReporterState,
  trimmed: string,
): ReporterState | null => {
  if (trimmed !== "---" && trimmed !== "...") return null;
  return trimmed === "---" && state.pendingFailure
    ? {
        ...state,
        pendingFailure: { ...state.pendingFailure, diagnosticLines: [] },
      }
    : state;
};

const consumeResult = (
  config: ReporterConfig,
  state: ReporterState,
  result: RegExpMatchArray,
): ReporterState => {
  const flushed = flushPendingFailure(config, {
    ...state,
    consumedResults: state.consumedResults + 1,
    sawTap: true,
  });

  const failed = Boolean(result[1]);
  const rawName = result[2] ?? "";
  const name = stripTapDirective(result[2] ?? "(unnamed test)");
  const named: ReporterState = { ...flushed, lastResultName: name };
  if (failed) return { ...named, pendingFailure: { name } };

  const counted: ReporterState = {
    ...named,
    passed: named.passed + 1,
    skipped: named.skipped + (/#\s*SKIP\b/i.test(rawName) ? 1 : 0),
  };
  return emitResultLine(
    counted,
    config.hideProgress,
    config.stdout,
    "ok  ",
    name,
  );
};

const consumeLineState = (
  config: ReporterConfig,
  state: ReporterState,
  line: string,
): ReporterState => {
  const trimmed = line.trim();
  const pending = state.pendingFailure;

  if (pending?.diagnosticLines) {
    return trimmed === "..."
      ? consumeDiagnosticBlock(
          config,
          state,
          pending.name,
          pending.diagnosticLines,
        )
      : {
          ...state,
          pendingFailure: {
            ...pending,
            diagnosticLines: [...pending.diagnosticLines, line],
          },
        };
  }

  if (!trimmed) return state;
  if (trimmed === "TAP version 14") return { ...state, sawTap: true };

  const plan = trimmed.match(PLAN_RE);
  if (plan) {
    return {
      ...state,
      estimatedTotal: growEstimatedTotal(state.estimatedTotal, Number(plan[2])),
      sawTap: true,
    };
  }

  const afterMarker = consumeDiagnosticMarker(state, trimmed);
  if (afterMarker !== null) return afterMarker;

  // A TAP comment is stream structure — file names, subtest echoes — not
  // the child's own voice; keeping it would bury the real cause.
  if (trimmed.startsWith("#")) return state;

  const result = line.match(TEST_RESULT_RE);
  if (!result) {
    return { ...state, dropped: appendDropped(state.dropped, line) };
  }

  return consumeResult(config, state, result);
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

  return {
    consumeLine: (line: string): void => {
      state.update((current) => consumeLineState(config, current, line));
    },
    finish: (): CompactTapSummary => {
      const final = state.update((current) =>
        flushPendingFailure(config, current),
      );
      return {
        droppedLines: [...final.dropped],
        failed: final.failed,
        failures: [...final.failures],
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
  if (reportFile !== undefined) {
    await Deno.remove(reportFile).catch(rethrowUnlessNotFound);
  }
  // A filtered run's child records the suites it registered beside its marks,
  // so the zero-execution decision can tell BDD suite containers from plain
  // tests whose own body ran. The file is this runner's; the child appends.
  const announcePath =
    options.nameFilter === undefined ? undefined : await Deno.makeTempFile();
  try {
    const command = new Deno.Command(Deno.execPath(), {
      args,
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

    const stdoutTask = readStream(child.stdout, (line) =>
      reporter.consumeLine(line),
    );
    const stderrTask = readStream(child.stderr);
    const status = await child.status;
    await stdoutTask;
    const stderrText = await stderrTask;
    const summary = reporter.finish();
    const junit =
      reportFile === undefined
        ? ""
        : ((await nullIfNotFound(Deno.readTextFile(reportFile))) ?? "");
    printCompactSummary(
      summary,
      { code: status.code, signal: status.signal },
      stderrText,
      junitErrorFiles(junit),
      junitErroredTests(junit),
    );
    // A filtered run that executed nothing did not select any test. A failed
    // run has its own cause to report, so only a clean exit names the filter.
    // On a clean exit every suite the child announced reported exactly one
    // pass that ran no test body, so the announcement count leaves the
    // execution count.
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
  } finally {
    if (announcePath !== undefined) {
      await Deno.remove(announcePath).catch(rethrowUnlessNotFound);
    }
  }
};

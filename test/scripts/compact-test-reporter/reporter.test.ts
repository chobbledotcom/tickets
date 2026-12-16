import { pathToFileURL } from "node:url";
import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { CompactTapReporter } from "#scripts/compact-test-reporter.ts";
import { collectItems } from "#scripts/fp.ts";
import { hasReporterArg } from "#scripts/tap-estimate.ts";

const consume = (reporter: CompactTapReporter, lines: string[]): void => {
  for (const line of lines) reporter.consumeLine(line);
};

Deno.test("compact TAP reporter keeps real failures and suppresses parent step summaries", () => {
  const out: string[] = [];
  const err: string[] = [];
  const cwd = Deno.cwd();
  const failureUrl = pathToFileURL(`${cwd}/test/example.test.ts`).href;
  const reporter = new CompactTapReporter({
    cwd,
    estimatedTotal: 4,
    stderr: (line) => err.push(line),
    stdout: (line) => out.push(line),
  });

  consume(reporter, [
    "TAP version 14",
    "# Subtest: outer",
    "    ok 1 - passes",
    "    not ok 2 - fails nested",
    "      ---",
    JSON.stringify({
      at: { file: "test/example.test.ts", line: 171 },
      message: `AssertionError: Values differ\n    at Object.<anonymous> (${failureUrl}:12:3)`,
      severity: "fail",
    }),
    "      ...",
    "    not ok 3 - inner",
    "      ---",
    JSON.stringify({
      at: { file: "test/example.test.ts", line: 124 },
      message: "1 test step failed.",
      severity: "fail",
    }),
    "      ...",
    "    1..3",
    "not ok 1 - outer",
    "  ---",
    JSON.stringify({
      at: { file: "test/example.test.ts", line: 4 },
      message: "1 test step failed.",
      severity: "fail",
    }),
    "  ...",
    "1..1",
  ]);

  const summary = reporter.finish();

  expect(summary.passed).toBe(1);
  expect(summary.failed).toBe(1);
  // Two parent results arrived and were deliberately dropped; the shortfall
  // must not count them as tests that never reported.
  expect(summary.suppressedResults).toBe(2);
  expect(summary.failures[0]?.name).toBe("fails nested");
  expect(summary.failures[0]?.location).toEqual({
    column: 3,
    file: "test/example.test.ts",
    line: 12,
  });
  expect(out).toEqual(["ok   [######------------------] 1/4 passes"]);
  assertStringIncludes(err.join("\n"), "AssertionError: Values differ");
  assert(!err.join("\n").includes("1 test step failed."));
});

Deno.test("compact TAP reporter buffers pretty JSON diagnostic blocks", () => {
  const err: string[] = [];
  const cwd = Deno.cwd();
  const failureUrl = pathToFileURL(`${cwd}/test/json.test.ts`).href;
  const reporter = new CompactTapReporter({
    cwd,
    stderr: (line) => err.push(line),
    stdout: () => {},
  });

  consume(reporter, [
    "TAP version 14",
    "not ok 1 - fails with pretty JSON",
    "  ---",
    ...JSON.stringify(
      {
        at: { file: "test/json.test.ts", line: 99 },
        message: `AssertionError: JSON details survived\n    at Object.<anonymous> (${failureUrl}:34:5)`,
        severity: "fail",
      },
      null,
      2,
    )
      .split("\n")
      .map((line) => `  ${line}`),
    "  ...",
    "1..1",
  ]);

  const summary = reporter.finish();

  expect(summary.failed).toBe(1);
  const failure = summary.failures[0]!;
  assertStringIncludes(failure.message, "JSON details survived");
  expect(failure.location).toEqual({
    column: 5,
    file: "test/json.test.ts",
    line: 34,
  });
  assert(!err.join("\n").includes("No TAP diagnostic was emitted"));
});

Deno.test("compact TAP reporter parses YAML diagnostic blocks and suppresses parent summaries", () => {
  const err: string[] = [];
  const cwd = Deno.cwd();
  const failureUrl = pathToFileURL(`${cwd}/test/yaml.test.ts`).href;
  const reporter = new CompactTapReporter({
    cwd,
    stderr: (line) => err.push(line),
    stdout: () => {},
  });

  consume(reporter, [
    "TAP version 14",
    "not ok 1 - fails with YAML",
    "  ---",
    "  message: |-",
    "    AssertionError: YAML details survived",
    `      at Object.<anonymous> (${failureUrl}:56:7)`,
    "  severity: fail",
    "  at:",
    "    file: test/yaml.test.ts",
    "    line: 12",
    "  ...",
    "not ok 2 - parent suite",
    "  ---",
    "  message: 1 test step failed.",
    "  severity: fail",
    "  at:",
    "    file: test/yaml.test.ts",
    "    line: 4",
    "  ...",
    "1..2",
  ]);

  const summary = reporter.finish();

  expect(summary.failed).toBe(1);
  const failure = summary.failures[0]!;
  expect(failure.name).toBe("fails with YAML");
  assertStringIncludes(failure.message, "YAML details survived");
  expect(failure.location).toEqual({
    column: 7,
    file: "test/yaml.test.ts",
    line: 56,
  });
  assert(!err.join("\n").includes("No TAP diagnostic was emitted"));
  assert(!err.join("\n").includes("1 test step failed."));
});

Deno.test("compact TAP reporter can hide progress for CI output", () => {
  const out: string[] = [];
  const reporter = new CompactTapReporter({
    cwd: Deno.cwd(),
    estimatedTotal: 2,
    hideProgress: true,
    stdout: (line) => out.push(line),
  });

  consume(reporter, [
    "TAP version 14",
    "ok 1 - passes without progress",
    "1..1",
  ]);

  expect(reporter.finish().passed).toBe(1);
  expect(out).toEqual(["ok   passes without progress"]);
});

Deno.test("compact TAP reporter grows the estimated total when it is exceeded", () => {
  const out: string[] = [];
  const reporter = new CompactTapReporter({
    cwd: Deno.cwd(),
    estimatedTotal: 1,
    stdout: (line) => out.push(line),
  });

  consume(reporter, [
    "TAP version 14",
    "ok 1 - first",
    "ok 2 - second",
    "1..2",
  ]);

  expect(reporter.finish().passed).toBe(2);
  expect(out).toEqual([
    "ok   [########################] 1/1 first",
    "ok   [########################] 2/2 second",
  ]);
});

Deno.test("compact TAP reporter keeps the file estimate and the last result", () => {
  const reporter = new CompactTapReporter({
    cwd: Deno.cwd(),
    estimatedTotal: 4,
    stdout: () => {},
  });

  consume(reporter, [
    "TAP version 14",
    "ok 1 - first",
    "ok 2 - last reported",
    "1..2",
  ]);

  const summary = reporter.finish();
  expect(summary.passed).toBe(2);
  // The progress bar grows its total, but the pre-run figure stays for the
  // dead-worker summary.
  expect(summary.fileEstimate).toBe(4);
  expect(summary.lastResultName).toBe("last reported");
});

Deno.test("compact TAP reporter drops TAP comments but keeps other stdout lines", () => {
  const reporter = new CompactTapReporter({
    cwd: Deno.cwd(),
    stdout: () => {},
  });

  consume(reporter, [
    "TAP version 14",
    "# Subtest: outer",
    "# ./test/ui/templates/booking.test.ts",
    "ok 1 - inside",
    "error: Uncaught TypeError: boom",
  ]);

  const summary = reporter.finish();
  expect(summary.droppedLines).toEqual(["error: Uncaught TypeError: boom"]);
});

Deno.test("hasReporterArg detects both Deno reporter flag forms", () => {
  expect(hasReporterArg(["test/"])).toBe(false);
  expect(hasReporterArg(["--reporter"])).toBe(true);
  expect(hasReporterArg(["--reporter", "dot", "test/"])).toBe(true);
  expect(hasReporterArg(["--reporter=tap", "test/"])).toBe(true);
});

Deno.test("compact TAP reporter swallows a stray end marker without a failure", () => {
  const reporter = new CompactTapReporter({
    cwd: Deno.cwd(),
    stdout: () => {},
  });

  consume(reporter, ["TAP version 14", "ok 1 - only", "...", "1..1"]);

  expect(reporter.finish().droppedLines).toEqual([]);
});

Deno.test("compact TAP reporter counts skipped results apart from passes", () => {
  const reporter = new CompactTapReporter({
    cwd: Deno.cwd(),
    stdout: () => {},
  });

  consume(reporter, [
    "TAP version 14",
    "    ok 1 - runs later # SKIP",
    "ok 2 - wrapper",
    "1..2",
  ]);

  const summary = reporter.finish();
  expect(summary.passed).toBe(2);
  expect(summary.skipped).toBe(1);
});

Deno.test("compact TAP reporter caps dropped stdout lines to the trailing 50", () => {
  const reporter = new CompactTapReporter({
    cwd: Deno.cwd(),
    stdout: () => {},
  });

  const lines = Array.from({ length: 55 }, (_, index) => `noise ${index + 1}`);
  consume(reporter, lines);

  const summary = reporter.finish();
  expect(summary.droppedLines.length).toBe(50);
  expect(summary.droppedLines[0]).toBe("noise 6");
  expect(summary.droppedLines[49]).toBe("noise 55");
});

Deno.test("compact TAP reporter does not double-print a flushed failure if stdout throws", () => {
  const errLines = collectItems<string>((emitErr) => {
    const reporter = new CompactTapReporter({
      cwd: Deno.cwd(),
      hideProgress: true,
      stderr: (line) => emitErr(line),
      stdout: () => {
        throw new Error("stdout broken");
      },
    });

    reporter.consumeLine("not ok 1 - first failed");
    expect(() => reporter.consumeLine("ok 2 - next passed")).toThrow(
      "stdout broken",
    );

    const summary = reporter.finish();
    expect(summary.failed).toBe(1);
    expect(summary.failures.map((item) => item.name)).toEqual(["first failed"]);
  });

  expect(errLines.filter((line) => line.startsWith("fail "))).toEqual([
    "fail first failed",
  ]);
});

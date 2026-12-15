import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  CPD_SCANS,
  combinedCpdExitCode,
  cpdWorkerCount,
  errorScanOutcome,
  jscpdEnv,
  missingReportOutcome,
  parseJscpdOutput,
  scanSpecToOptions,
  writeAllSync,
} from "#scripts/jscpd/scans.ts";

const cloneReport = (first: string, second: string, tokens = 30): string =>
  JSON.stringify({
    duplicates: [
      {
        firstFile: { end: 10, name: first, start: 1 },
        secondFile: { end: 20, name: second, start: 11 },
        tokens,
      },
    ],
  });

describe("jscpd scan registry and runtime tuning", () => {
  it("orders every scan longest-first with its focus tree", () => {
    expect(CPD_SCANS.map((spec) => [spec.config, spec.focusTree])).toEqual([
      ["cfg/jscpd.renamed.json", undefined],
      ["cfg/jscpd.test.json", undefined],
      ["cfg/jscpd.json", undefined],
      ["cfg/jscpd.helpers.json", "test/test-utils"],
      ["cfg/jscpd.specs.json", "test/specs/support"],
      ["cfg/jscpd.css.json", undefined],
      ["cfg/jscpd.support.json", undefined],
    ]);
  });

  it("caps Rayon threads at two unless RAYON_NUM_THREADS is a positive whole number", () => {
    for (const value of [undefined, "", " ", "0", "-1", "abc", " 4 "]) {
      expect(jscpdEnv({ RAYON_NUM_THREADS: value }), String(value)).toEqual({
        RAYON_NUM_THREADS: "2",
      });
    }
    expect(jscpdEnv({ RAYON_NUM_THREADS: "1" })).toEqual({});
    expect(jscpdEnv({ RAYON_NUM_THREADS: "4" })).toEqual({});
  });

  it("sizes concurrent workers to half the cores, clamped to [1, 3]", () => {
    expect(cpdWorkerCount(Number.NaN)).toBe(1);
    expect(cpdWorkerCount(Number.POSITIVE_INFINITY)).toBe(1);
    expect(cpdWorkerCount(0)).toBe(1);
    expect(cpdWorkerCount(1)).toBe(1);
    expect(cpdWorkerCount(2)).toBe(1);
    expect(cpdWorkerCount(3)).toBe(1);
    expect(cpdWorkerCount(4)).toBe(2);
    expect(cpdWorkerCount(6)).toBe(3);
    expect(cpdWorkerCount(16)).toBe(3);
  });

  it("turns a scan spec into jscpd scan options", () => {
    expect(scanSpecToOptions({ config: "cfg/jscpd.json" })).toEqual({
      args: ["--config", "cfg/jscpd.json"],
      config: "cfg/jscpd.json",
      focusTree: undefined,
    });
    expect(
      scanSpecToOptions({
        config: "cfg/jscpd.helpers.json",
        focusTree: "test/test-utils",
      }),
    ).toEqual({
      args: ["--config", "cfg/jscpd.helpers.json"],
      config: "cfg/jscpd.helpers.json",
      focusTree: "test/test-utils",
    });
  });

  it("combines scan exit codes with non-zero subprocess status taking priority", () => {
    expect(combinedCpdExitCode([])).toBe(0);
    expect(
      combinedCpdExitCode([
        { code: 0, failed: false },
        { code: 0, failed: false },
      ]),
    ).toBe(0);
    expect(
      combinedCpdExitCode([
        { code: 0, failed: false },
        { code: 0, failed: true },
      ]),
    ).toBe(1);
    expect(
      combinedCpdExitCode([
        { code: 0, failed: true },
        { code: 2, failed: true },
        { code: 3, failed: true },
      ]),
    ).toBe(2);
  });
});

describe("jscpd outcome formatting and parsing", () => {
  it("reports missing reports with exit code or signal and without duplication guidance", () => {
    expect(
      missingReportOutcome("cfg/jscpd.json", "/repo/.jscpd-report/r.json", {
        code: 0,
        signal: null,
        stderr: "",
        stdout: "ok\n",
      }),
    ).toEqual({
      code: 1,
      failed: true,
      hasDuplication: false,
      stderr:
        "cfg/jscpd.json: jscpd finished with exit code 0 without writing /repo/.jscpd-report/r.json.\n",
      stdout: "ok\n",
      worstLines: [],
    });
    expect(
      missingReportOutcome("cfg/jscpd.json", "/repo/.jscpd-report/r.json", {
        code: 137,
        signal: "SIGKILL",
        stderr: "killed",
        stdout: "",
      }),
    ).toEqual({
      code: 137,
      failed: true,
      hasDuplication: false,
      stderr:
        "killed\ncfg/jscpd.json: jscpd finished with signal SIGKILL (exit code 137) without writing /repo/.jscpd-report/r.json.\n",
      stdout: "",
      worstLines: [],
    });
  });

  it("formats thrown scan errors while preserving buffered output", () => {
    expect(errorScanOutcome("tla-cpd", new Error("bad spec"))).toEqual({
      code: 1,
      failed: true,
      hasDuplication: false,
      stderr: "tla-cpd: bad spec\n",
      stdout: "",
      worstLines: [],
    });
    expect(
      errorScanOutcome("cfg/jscpd.json", "boom", {
        stderr: "line 1\n",
        stdout: "partial\n",
      }),
    ).toEqual({
      code: 1,
      failed: true,
      hasDuplication: false,
      stderr: "line 1\ncfg/jscpd.json: boom\n",
      stdout: "partial\n",
      worstLines: [],
    });
  });

  it("parses clean, failing, focus-filtered, missing, and corrupt jscpd reports", () => {
    const opts = scanSpecToOptions({ config: "cfg/jscpd.json" });
    const missing = parseJscpdOutput(
      opts,
      "/repo/.jscpd-report/r.json",
      { code: 2, signal: null, stderr: "", stdout: "" },
      null,
      "/repo",
    );
    expect(missing.code).toBe(2);
    expect(missing.hasDuplication).toBe(false);

    const corrupt = parseJscpdOutput(
      opts,
      "/repo/.jscpd-report/r.json",
      { code: 1, signal: null, stderr: "err", stdout: "out" },
      "{truncated",
      "/repo",
    );
    expect(corrupt.failed).toBe(true);
    expect(corrupt.hasDuplication).toBe(false);
    expect(corrupt.stdout).toBe("out");
    expect(corrupt.stderr).toContain("err\ncfg/jscpd.json:");

    const clean = parseJscpdOutput(
      opts,
      "/repo/.jscpd-report/r.json",
      { code: 0, signal: null, stderr: "", stdout: "clean" },
      JSON.stringify({ duplicates: [] }),
      "/repo",
    );
    expect(clean).toEqual({
      code: 0,
      failed: false,
      hasDuplication: false,
      stderr: "",
      stdout: "clean",
      worstLines: ["cfg/jscpd.json: no duplication found."],
    });

    const nonZeroClean = parseJscpdOutput(
      opts,
      "/repo/.jscpd-report/r.json",
      { code: 2, signal: null, stderr: "bad", stdout: "" },
      JSON.stringify({ duplicates: [] }),
      "/repo",
    );
    expect(nonZeroClean.failed).toBe(true);
    expect(nonZeroClean.hasDuplication).toBe(false);

    const focusOpts = scanSpecToOptions({
      config: "cfg/jscpd.helpers.json",
      focusTree: "test/test-utils",
    });
    const ignored = parseJscpdOutput(
      focusOpts,
      "/repo/.jscpd-report-helpers/r.json",
      { code: 0, signal: null, stderr: "", stdout: "" },
      cloneReport("/repo/src/a.ts", "/repo/src/b.ts"),
      "/repo",
    );
    expect(ignored.failed).toBe(false);
    expect(ignored.hasDuplication).toBe(false);

    const focused = parseJscpdOutput(
      focusOpts,
      "/repo/.jscpd-report-helpers/r.json",
      { code: 0, signal: null, stderr: "", stdout: "" },
      cloneReport("/repo/test/test-utils/a.ts", "/repo/src/b.ts"),
      "/repo",
    );
    expect(focused.failed).toBe(true);
    expect(focused.hasDuplication).toBe(true);
    expect(focused.worstLines.join("\n")).toContain("test/test-utils/a.ts");
  });
});

describe("writeAllSync", () => {
  it("loops across partial writes until every byte is written", () => {
    const chunks: Uint8Array[] = [];
    const writer = {
      writeSync(chunk: Uint8Array): number {
        if (chunks.length >= 10) throw new Error("too many writes");
        const take = Math.min(3, chunk.length);
        // single-assignment-ignore: records chunks written by fake sync writer
        chunks.push(chunk.slice(0, take));
        return take;
      },
    };
    const payload = new TextEncoder().encode("hello!");
    writeAllSync(writer, new Uint8Array());
    expect(chunks.length).toBe(0);

    const smallChunks: Uint8Array[] = [];
    const oneByteWriter = {
      writeSync(chunk: Uint8Array): number {
        if (smallChunks.length >= 10) throw new Error("too many writes");
        // single-assignment-ignore: records chunks written by fake sync writer
        smallChunks.push(chunk.slice(0, 1));
        return 1;
      },
    };
    writeAllSync(writer, payload);
    expect(chunks.map((c) => new TextDecoder().decode(c))).toEqual([
      "hel",
      "lo!",
    ]);
    writeAllSync(oneByteWriter, new TextEncoder().encode("ab"));
    expect(smallChunks.map((c) => new TextDecoder().decode(c))).toEqual([
      "a",
      "b",
    ]);
  });

  it("throws when a writer makes no progress", () => {
    for (const value of [0, -1]) {
      const state = { called: false };
      const stalled = {
        writeSync: () => {
          if (state.called) throw new Error("did not stop on stalled write");
          // single-assignment-ignore: guards fake writer against infinite retry under mutation
          state.called = true;
          return value;
        },
      };
      expect(() =>
        writeAllSync(stalled, new TextEncoder().encode("data")),
      ).toThrow("Short write made no progress");
    }
  });
});

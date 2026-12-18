import type { Envelope } from "@cucumber/messages";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { stateCell } from "#scripts/fp.ts";
import { runSpecs } from "#scripts/specs/run.ts";
import type { SpecCatalog } from "#scripts/specs/types.ts";
import { CONCURRENT_ROWS } from "#test/scripts/specs/fixtures/concurrent.steps.ts";
import {
  requiredSpecRunsPath,
  SPEC_RUNS_PATH_ENV,
} from "#test/scripts/specs/fixtures/record-step.ts";
import { withEnv } from "#test-utils/env.ts";
import {
  collectComplaints,
  type OutlineFixture,
  WORKING_OUTLINE_STEPS,
  withOutline,
} from "./outline-fixture.ts";

const readMessages = async (reportDir: string): Promise<Envelope[]> =>
  (await Deno.readTextFile(`${reportDir}/cucumber.ndjson`))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));

/** Run the throwaway Feature, with whatever is passed layered on top. */
const runOutline = async (
  fixture: OutlineFixture,
  options: Parameters<typeof runSpecs>[0],
  support: string[] = [WORKING_OUTLINE_STEPS],
): Promise<{ failures: string[]; success: boolean }> =>
  await runSpecs(
    { paths: [fixture.featurePath], ...options },
    { reportDir: fixture.environment.reportDir, support },
    { env: { [SPEC_RUNS_PATH_ENV]: fixture.runsPath }, parallel: 0 },
  );

describe("Cucumber execution", () => {
  it("requires the path used to record selected examples", () => {
    using _env = withEnv({ [SPEC_RUNS_PATH_ENV]: undefined });
    expect(() => requiredSpecRunsPath()).toThrow(
      `${SPEC_RUNS_PATH_ENV} is required`,
    );
  });

  it("removes stale reports before catalog validation", async () => {
    const reportDir = await Deno.makeTempDir();
    const staleReports = [
      "cucumber.html",
      "cucumber.junit.xml",
      "cucumber.ndjson",
    ];
    try {
      await Promise.all(
        staleReports.map((name) =>
          Deno.writeTextFile(`${reportDir}/${name}`, "stale success"),
        ),
      );
      await expect(
        runSpecs({ paths: ["specs/owners.json"] }, { reportDir, support: [] }),
      ).rejects.toThrow("No Cucumber Feature files found");
      await expect(Array.fromAsync(Deno.readDir(reportDir))).resolves.toEqual(
        [],
      );
    } finally {
      await Deno.remove(reportDir, { recursive: true });
    }
  });

  it("surfaces a report cleanup failure", async () => {
    const directory = await Deno.makeTempDir();
    const file = `${directory}/file`;
    await Deno.writeTextFile(file, "not a directory");
    try {
      await expect(
        runSpecs({}, { reportDir: `${file}/reports`, support: [] }),
      ).rejects.toThrow();
    } finally {
      await Deno.remove(directory, { recursive: true });
    }
  });

  it("runs one selected Outline row through lifecycle controls", async () => {
    const lifecycle: string[] = [];
    await withOutline(async (fixture) => {
      expect(
        await runSpecs(
          {
            paths: [fixture.featurePath],
            tags: "@case:payment.selection-second",
          },
          {
            reportDir: fixture.environment.reportDir,
            support: fixture.environment.support,
          },
          {
            beforeRun: (catalog) => {
              lifecycle.push(
                `before:${catalog.stories[0]?.rules[0]?.cases.length}`,
              );
            },
            env: { [SPEC_RUNS_PATH_ENV]: fixture.runsPath },
            onSuccess: (messages) => {
              lifecycle.push(`success:${messages.length > 0}`);
            },
            parallel: 0,
          },
        ),
      ).toEqual({ failures: [], success: true });
      expect(lifecycle).toEqual(["before:2", "success:true"]);

      const messages = await readMessages(fixture.environment.reportDir);
      const testCases = messages.flatMap(({ testCase }) =>
        testCase ? [testCase] : [],
      );
      expect(testCases).toHaveLength(1);
      const selectedPickles = testCases.flatMap((testCase) =>
        messages.flatMap(({ pickle }) =>
          pickle && pickle.id === testCase.pickleId ? [pickle] : [],
        ),
      );
      expect(selectedPickles).toEqual([
        expect.objectContaining({ name: "Payment result second" }),
      ]);
    });
  });

  it("runs Outline rows concurrently in separate workers", async () => {
    using _jobs = withEnv({ DENO_JOBS: "2" });
    // Each row's step waits for the other row to start, so the run can only
    // succeed when both rows really are in flight together. Rows taken one
    // after another leave the first waiting and the run fails.
    await withOutline(async (fixture) => {
      expect(
        await runSpecs({ paths: [fixture.featurePath] }, fixture.environment),
      ).toEqual({ failures: [], success: true });
      expect((await Deno.readTextFile(fixture.runsPath)).split("\n")).toEqual([
        "run",
        "run",
        "",
      ]);
      const messages = await readMessages(fixture.environment.reportDir);
      const starts = messages.flatMap(({ testCaseStarted }) =>
        testCaseStarted ? [testCaseStarted] : [],
      );
      const finishes = messages.flatMap(({ testCaseFinished }) =>
        testCaseFinished ? [testCaseFinished] : [],
      );
      expect(starts).toHaveLength(CONCURRENT_ROWS);
      expect(finishes).toHaveLength(CONCURRENT_ROWS);
      expect(new Set(starts.map(({ workerId }) => workerId)).size).toBe(
        CONCURRENT_ROWS,
      );
    }, "test/scripts/specs/fixtures/concurrent-support.ts");
  });

  it("fails when a stable case filter matches no catalog case", async () => {
    const directory = await Deno.makeTempDir();
    try {
      expect(
        await runSpecs(
          { reports: false, tags: "@case:not.in-catalog" },
          { reportDir: `${directory}/reports`, support: [] },
        ),
      ).toEqual({
        failures: ["Cucumber selected no scenarios"],
        success: false,
      });
    } finally {
      await Deno.remove(directory, { recursive: true });
    }
  });

  it("selects nothing at all when the asked-for case is not in the catalog", async () => {
    await withOutline(async (fixture) => {
      // The Feature would pass if it ran, so only a filter that keeps every
      // case out can make this fail.
      expect(
        await runOutline(fixture, { tags: "@case:not.in-catalog" }),
      ).toEqual({
        failures: ["Cucumber selected no scenarios"],
        success: false,
      });

      // Nothing was tried at all, rather than tried and failed.
      const messages = await readMessages(fixture.environment.reportDir);
      expect(messages.filter(({ testCase }) => testCase)).toEqual([]);
    });
  });

  it("fails a run whose steps nobody has written", async () => {
    await withOutline(async (fixture) => {
      expect(
        await runOutline(
          fixture,
          { reports: false, tags: "@case:payment.selection-first" },
          [],
        ),
      ).toEqual({
        failures: ["Cucumber step finished as UNDEFINED"],
        success: false,
      });
    });
  });

  it("runs a failing case once instead of trying it again", async () => {
    await withOutline(async (fixture) => {
      const { complaints, result } = await collectComplaints(() =>
        runOutline(fixture, { tags: "@case:payment.selection-first" }, [
          "test/scripts/specs/fixtures/failing.steps.ts",
        ]),
      );

      expect(result).toEqual({
        failures: [expect.stringContaining("this example was meant to fail")],
        success: false,
      });
      // A second attempt would be reported as a retry, which we never allow.
      expect(complaints).toEqual([]);
      const messages = await readMessages(fixture.environment.reportDir);
      expect(
        messages.filter(({ testCaseStarted }) => testCaseStarted),
      ).toHaveLength(1);
    });
  });

  it("stops after the first failing case with failFast and runs every case without it", async () => {
    const runBothRows = async (failFast: boolean, supportPath: string) => {
      const captured = stateCell({
        failures: [] as string[],
        statuses: [] as string[],
        success: true,
      });
      await withOutline(async (fixture) => {
        const { result } = await collectComplaints(() =>
          runOutline(fixture, { failFast }, [supportPath]),
        );
        const messages = await readMessages(fixture.environment.reportDir);
        captured.write({
          failures: result.failures,
          statuses: messages.flatMap(({ testStepFinished }) =>
            testStepFinished ? [testStepFinished.testStepResult.status] : [],
          ),
          success: result.success,
        });
      });
      return captured.get();
    };

    const fast = await runBothRows(
      true,
      "test/scripts/specs/fixtures/fail-fast.steps.ts",
    );
    expect(fast.success).toBe(false);
    expect(fast.statuses).toEqual(["FAILED", "SKIPPED"]);
    expect(fast.failures).toContainEqual(
      expect.stringContaining("this example was meant to fail"),
    );

    const full = await runBothRows(
      false,
      "test/scripts/specs/fixtures/fail-all.steps.ts",
    );
    expect(full.success).toBe(false);
    expect(full.statuses).toEqual(["FAILED", "FAILED"]);
    expect(
      full.failures.filter((line) =>
        line.includes("this example was meant to fail"),
      ),
    ).toHaveLength(2);
  });

  it("leaves reportDir untouched when reports are disabled", async () => {
    await withOutline(async (fixture) => {
      await Deno.mkdir(fixture.environment.reportDir, { recursive: true });
      const sentinel = `${fixture.environment.reportDir}/keep.txt`;
      await Deno.writeTextFile(sentinel, "preserved");

      const result = await runOutline(fixture, { reports: false }, [
        "test/scripts/specs/fixtures/no-reports.steps.ts",
      ]);

      expect(result).toEqual({ failures: [], success: true });
      expect(await Deno.readTextFile(sentinel)).toBe("preserved");
      const entries = (
        await Array.fromAsync(Deno.readDir(fixture.environment.reportDir))
      ).map((entry) => entry.name);
      expect(entries).toEqual(["keep.txt"]);
    });
  });

  it("makes the whole reports folder, however deep it is", async () => {
    const directory = await Deno.makeTempDir();
    try {
      const reportDir = `${directory}/nested/deeper/reports`;

      await expect(
        runSpecs({ paths: ["specs/owners.json"] }, { reportDir, support: [] }),
      ).rejects.toThrow("No Cucumber Feature files found");

      expect((await Deno.stat(reportDir)).isDirectory).toBe(true);
    } finally {
      await Deno.remove(directory, { recursive: true });
    }
  });

  it("reads the specs folder when asked for no paths in particular", async () => {
    const directory = await Deno.makeTempDir();
    let catalogued: SpecCatalog | undefined;
    try {
      await expect(
        runSpecs(
          { reports: false },
          { reportDir: `${directory}/reports`, support: [] },
          {
            beforeRun: (catalog) => {
              catalogued = catalog;
              // Stop before Cucumber runs: the catalog is all this checks.
              throw new Error("read the catalog");
            },
          },
        ),
      ).rejects.toThrow("read the catalog");

      expect(catalogued?.stories.length).toBeGreaterThan(0);
      // Everything it found came from the specs folder, not from wherever the
      // command happened to be run.
      expect(
        catalogued?.stories.every((story) => story.uri.startsWith("specs/")),
      ).toBe(true);
    } finally {
      await Deno.remove(directory, { recursive: true });
    }
  });
});

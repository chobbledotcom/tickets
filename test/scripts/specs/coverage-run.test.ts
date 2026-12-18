import { join } from "node:path";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { withTempDirectory } from "#scripts/cleanup.ts";
import { findCoverageFailures } from "#scripts/coverage-check.ts";
import { COVERAGE_OUTPUT_DIR } from "#scripts/coverage-output.ts";
import { pathExists } from "#scripts/not-found.ts";
import { relativeToProject } from "#scripts/path.ts";
import { captureOutput, denoCommand } from "#scripts/process.ts";
import { projectRoot } from "#scripts/project-root.ts";
import { readParsedJson, writeJsonFile } from "#scripts/read-json.ts";
import { runSpecsWithCoverage } from "#scripts/specs/coverage-run.ts";
import {
  runSpecWorkerFromFile,
  type SpecCoverageJob,
  SpecCoverageJobSchema,
} from "#scripts/specs/coverage-worker-job.ts";
import {
  type WorkerMessageSummary,
  WorkerMessageSummarySchema,
} from "#scripts/specs/messages.ts";
import { withEnv } from "#test-utils/env.ts";
import { collectComplaints, withOutline } from "./run/outline-fixture.ts";

const BRANCHING_STEPS = "test/scripts/specs/fixtures/branching.steps.ts";

const writeWorkerSummary = (
  summaryPath: string,
  overrides: Partial<WorkerMessageSummary> = {},
): Promise<void> =>
  writeJsonFile(summaryPath, {
    definedSteps: [],
    failures: [],
    issues: [],
    resultSuccess: true,
    startedCases: 1,
    usedSteps: [],
    ...overrides,
  });

const lcovFor = async (dir: string): Promise<string> => {
  const captured = await captureOutput(
    denoCommand(["coverage", dir, "--lcov"], { cwd: projectRoot }),
  );
  expect(captured.success).toBe(true);
  return captured.stdout;
};

describe("Cucumber coverage runner", () => {
  it("clears stale reports and spawns zero workers when no scenarios match", async () => {
    await withOutline(async (fixture) => {
      await Deno.mkdir(fixture.environment.reportDir, { recursive: true });
      await Deno.writeTextFile(
        join(fixture.environment.reportDir, "cucumber.html"),
        "stale report",
      );
      const workerCalls: string[] = [];

      const { complaints, result } = await collectComplaints(() =>
        runSpecsWithCoverage(
          { paths: [fixture.featurePath], tags: "@case:not.in-catalog" },
          fixture.environment,
          {
            runWorker: (jobPath) => {
              // single-assignment-ignore: records unexpected worker invocations
              workerCalls.push(jobPath);
              return Promise.resolve({ code: 0, success: true });
            },
          },
        ),
      );

      expect(result).toEqual({
        failures: ["Cucumber selected no scenarios"],
        success: false,
      });
      expect(complaints).toEqual(["Cucumber selected no scenarios"]);
      expect(workerCalls).toEqual([]);
      expect(
        await Array.fromAsync(Deno.readDir(fixture.environment.reportDir)),
      ).toEqual([]);
    });
  });

  it("uses default environment and controls when nothing matches", async () => {
    const { complaints, result } = await collectComplaints(() =>
      runSpecsWithCoverage({
        reports: false,
        tags: "@case:not.in-catalog",
      }),
    );

    expect(result).toEqual({
      failures: ["Cucumber selected no scenarios"],
      success: false,
    });
    expect(complaints).toEqual(["Cucumber selected no scenarios"]);
  });

  it("shards distinct cases across workers, isolates per-worker reports, and prints merged issues", async () => {
    using _jobs = withEnv({ DENO_JOBS: "2" });
    await withOutline(async (fixture) => {
      const seenCalls: {
        coverageDir: string;
        job: SpecCoverageJob;
      }[] = [];
      const { complaints, result } = await collectComplaints(() =>
        runSpecsWithCoverage(
          { paths: [fixture.featurePath] },
          { reportDir: fixture.environment.reportDir, support: [] },
          {
            runWorker: async (jobPath, workerCoverageDir) => {
              const job = await readParsedJson(jobPath, SpecCoverageJobSchema);
              // single-assignment-ignore: collects worker invocations for assertions
              seenCalls.push({ coverageDir: workerCoverageDir, job });
              await writeWorkerSummary(job.summaryPath, {
                issues:
                  seenCalls.length === 1
                    ? ["Cucumber step finished as SKIPPED"]
                    : [],
                startedCases: job.paths.length,
              });
              return { code: 0, success: true };
            },
          },
        ),
      );

      expect(result).toEqual({
        failures: ["Cucumber step finished as SKIPPED"],
        success: false,
      });
      expect(complaints).toEqual(["Cucumber step finished as SKIPPED"]);
      expect(seenCalls.map((call) => call.coverageDir).toSorted()).toEqual([
        join(COVERAGE_OUTPUT_DIR, "specs-0"),
        join(COVERAGE_OUTPUT_DIR, "specs-1"),
      ]);
      expect(seenCalls.map((call) => call.job.reportDir).toSorted()).toEqual([
        join(fixture.environment.reportDir, "worker-0"),
        join(fixture.environment.reportDir, "worker-1"),
      ]);
      const relativeFeature = relativeToProject(fixture.featurePath);
      expect(seenCalls.flatMap((call) => call.job.paths).toSorted()).toEqual([
        `${relativeFeature}:17`,
        `${relativeFeature}:18`,
      ]);
      expect(seenCalls.every((call) => call.job.reports)).toBe(true);
      expect(seenCalls.every((call) => call.job.support.length === 0)).toBe(
        true,
      );
    });
  });

  it("writes directly to reportDir when a single scenario runs and enforces unused steps on full runs", async () => {
    await withOutline(async (fixture) => {
      const singleJobs: SpecCoverageJob[] = [];
      const singleResult = await runSpecsWithCoverage(
        {
          paths: [fixture.featurePath],
          tags: "@case:payment.selection-first",
        },
        fixture.environment,
        {
          coverageDir: join(fixture.directory, "cov"),
          runWorker: async (jobPath) => {
            const job = await readParsedJson(jobPath, SpecCoverageJobSchema);
            // single-assignment-ignore: captures single-worker job payload
            singleJobs.push(job);
            await writeWorkerSummary(job.summaryPath);
            return { code: 0, success: true };
          },
        },
      );

      expect(singleResult).toEqual({ failures: [], success: true });
      expect(singleJobs).toHaveLength(1);
      expect(singleJobs[0]?.reportDir).toBe(fixture.environment.reportDir);
      expect(singleJobs[0]?.paths).toEqual([
        `${relativeToProject(fixture.featurePath)}:17`,
      ]);

      using _jobs = withEnv({ DENO_JOBS: "1" });
      const { result: fullResult } = await collectComplaints(() =>
        runSpecsWithCoverage(
          { reports: false },
          { reportDir: fixture.environment.reportDir, support: [] },
          {
            coverageDir: join(fixture.directory, "cov-full"),
            runWorker: async (jobPath) => {
              const job = await readParsedJson(jobPath, SpecCoverageJobSchema);
              await writeWorkerSummary(job.summaryPath, {
                definedSteps: ["steps.ts:1 [CUCUMBER_EXPRESSION] never used"],
                startedCases: job.paths.length,
              });
              return { code: 0, success: true };
            },
          },
        ),
      );

      expect(fullResult).toEqual({
        failures: [
          "Unused Cucumber step definition steps.ts:1 [CUCUMBER_EXPRESSION] never used",
        ],
        success: false,
      });
    });
  });

  it("waits for sibling workers before removing jobDir when one worker fails", async () => {
    using _jobs = withEnv({ DENO_JOBS: "2" });
    await withOutline(async (fixture) => {
      const siblingGate = Promise.withResolvers<void>();
      const observedJobExists: boolean[] = [];

      const pendingRun = runSpecsWithCoverage(
        { paths: [fixture.featurePath], reports: false },
        fixture.environment,
        {
          coverageDir: join(fixture.directory, "cov"),
          runWorker: async (jobPath, workerCoverageDir) => {
            if (workerCoverageDir.endsWith("specs-0")) {
              return { code: 7, success: false };
            }
            await siblingGate.promise;
            // single-assignment-ignore: records jobDir liveness while sibling finishes
            observedJobExists.push(await pathExists(jobPath));
            const job = await readParsedJson(jobPath, SpecCoverageJobSchema);
            await writeWorkerSummary(job.summaryPath, {
              startedCases: job.paths.length,
            });
            return { code: 0, success: true };
          },
        },
      );

      // Give worker 0 a microtask turn to fail before releasing worker 1.
      await Promise.resolve();
      siblingGate.resolve();

      await expect(pendingRun).rejects.toThrow(
        "Spec coverage worker 0 exited with code 7",
      );
      expect(observedJobExists).toEqual([true]);
    });
  });

  it("throws when a passing worker reports fewer scenarios than assigned", async () => {
    using _jobs = withEnv({ DENO_JOBS: "1" });
    await withOutline(async (fixture) => {
      await expect(
        runSpecsWithCoverage(
          { paths: [fixture.featurePath], reports: false },
          fixture.environment,
          {
            coverageDir: join(fixture.directory, "cov"),
            runWorker: async (jobPath) => {
              const job = await readParsedJson(jobPath, SpecCoverageJobSchema);
              await writeWorkerSummary(job.summaryPath, { startedCases: 1 });
              return { code: 0, success: true };
            },
          },
        ),
      ).rejects.toThrow(
        "Spec coverage worker 0 started 1 of 2 assigned scenario(s)",
      );
    });
  });

  it("runs a worker job file directly with reports enabled and disabled", async () => {
    await withOutline(async (fixture) => {
      await withTempDirectory(
        { prefix: "tickets-worker-job-" },
        async (dir) => {
          const jobPath = join(dir, "job.json");
          const summaryPath = join(dir, "summary.json");
          const reportDir = join(dir, "worker-reports");
          await writeJsonFile(jobPath, {
            paths: [fixture.featurePath],
            reportDir,
            reports: true,
            summaryPath,
            support: [],
          });

          await runSpecWorkerFromFile(jobPath);

          const summary = await readParsedJson(
            summaryPath,
            WorkerMessageSummarySchema,
          );
          expect(summary.startedCases).toBe(2);
          expect(summary.resultSuccess).toBe(false);
          expect(summary.issues).toEqual([
            "Cucumber step finished as UNDEFINED",
          ]);
          for (const report of [
            "cucumber.ndjson",
            "cucumber.html",
            "cucumber.junit.xml",
          ]) {
            expect(await pathExists(join(reportDir, report))).toBe(true);
          }

          const noReportDir = join(dir, "no-reports");
          const passingJobPath = join(dir, "passing-job.json");
          const passingSummaryPath = join(dir, "passing-summary.json");
          await writeJsonFile(passingJobPath, {
            paths: [fixture.featurePath],
            reportDir: noReportDir,
            reports: false,
            summaryPath: passingSummaryPath,
            support: fixture.environment.support,
          });

          using _env = withEnv(fixture.environment.env ?? {});
          await runSpecWorkerFromFile(passingJobPath);

          const passingSummary = await readParsedJson(
            passingSummaryPath,
            WorkerMessageSummarySchema,
          );
          expect(passingSummary.startedCases).toBe(2);
          expect(passingSummary.resultSuccess).toBe(true);
          expect(passingSummary.issues).toEqual([]);
          expect(passingSummary.definedSteps).toHaveLength(1);
          expect(passingSummary.usedSteps).toEqual(passingSummary.definedSteps);
          expect(await pathExists(noReportDir)).toBe(false);
          expect(
            (await Deno.readTextFile(fixture.runsPath)).trim().split("\n"),
          ).toEqual(["run", "run"]);
        },
      );
    });
  });

  it("spawns real parallel coverage workers, strips DENO_COVERAGE_DIR, clears stale specs-*, preserves direct files, and merges branch coverage", async () => {
    await withOutline(
      async (fixture) => {
        await withTempDirectory(
          { prefix: "tickets-spec-cov-out-" },
          async (rootDir) => {
            const coverageDir = join(rootDir, "coverage");
            const canaryDir = join(rootDir, "parent-canary");
            await Deno.mkdir(join(coverageDir, "specs-9"), { recursive: true });
            await Deno.mkdir(canaryDir, { recursive: true });
            await Deno.writeTextFile(
              join(coverageDir, "direct.json"),
              '{"scriptId":"0","url":"file:///nonexistent.ts","functions":[]}',
            );
            await Deno.writeTextFile(
              join(coverageDir, "specs-9", "stale.json"),
              '{"url":"stale","functions":[]}',
            );

            using _env = withEnv({
              DENO_COVERAGE_DIR: canaryDir,
              DENO_JOBS: "2",
            });
            const result = await runSpecsWithCoverage(
              { paths: [fixture.featurePath], reports: false },
              fixture.environment,
              { coverageDir },
            );

            expect(result).toEqual({ failures: [], success: true });
            expect(
              (await Deno.readTextFile(fixture.runsPath))
                .trim()
                .split("\n")
                .toSorted(),
            ).toEqual(["first:unset", "second:unset"]);
            expect(await Array.fromAsync(Deno.readDir(canaryDir))).toEqual([]);
            expect(await pathExists(join(coverageDir, "direct.json"))).toBe(
              true,
            );
            expect(await pathExists(join(coverageDir, "specs-9"))).toBe(false);
            await Deno.remove(join(coverageDir, "direct.json"));

            const worker0Dir = join(coverageDir, "specs-0");
            const worker1Dir = join(coverageDir, "specs-1");
            for (const dir of [worker0Dir, worker1Dir]) {
              const entries = await Array.fromAsync(Deno.readDir(dir));
              expect(
                entries.some((entry) => entry.name.endsWith(".json")),
              ).toBe(true);
            }

            // Each worker alone leaves the other branch of branching.steps.ts uncovered;
            // merging both workers reaches 100% line and branch coverage.
            const gapsFor = async (dir: string) =>
              (
                findCoverageFailures(await lcovFor(dir), {
                  allFiles: true,
                }) ?? []
              ).filter((failure) => failure.file === BRANCHING_STEPS);

            expect(await gapsFor(worker0Dir)).toHaveLength(1);
            expect(await gapsFor(worker1Dir)).toHaveLength(1);
            expect(await gapsFor(coverageDir)).toEqual([]);
          },
        );
      },
      BRANCHING_STEPS,
      'Given branch "<label>" runs',
    );
  });

  it("refuses missing, empty, or extra arguments on coverage-worker.ts", async () => {
    for (const args of [[], [""], ["a.json", "b.json"]]) {
      const output = await captureOutput(
        denoCommand(
          ["run", "-A", "scripts/specs/coverage-worker.ts", ...args],
          {
            cwd: projectRoot,
          },
        ),
      );
      expect(output.success).toBe(false);
    }
  });
});

import { join } from "node:path";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { withTempDirectory } from "#scripts/cleanup.ts";
import { COVERAGE_OUTPUT_DIR } from "#scripts/coverage-output.ts";
import { captureOutput, denoCommand } from "#scripts/process.ts";
import { projectRoot } from "#scripts/project-root.ts";
import { writeJsonFile } from "#scripts/read-json.ts";
import {
  runSpecsWithCoverage,
  runSpecWorkerFromFile,
} from "#scripts/specs/coverage-run.ts";
import {
  collectComplaints,
  WORKING_OUTLINE_STEPS,
  withOutline,
} from "./run/outline-fixture.ts";

describe("Cucumber coverage runner", () => {
  it("reports zero selected scenarios without spawning workers", async () => {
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

  it("shards cases across workers, isolates per-worker reports, and prints merged issues", async () => {
    await withOutline(async (fixture) => {
      const seenCalls: {
        coverageDir: string;
        paths: string[];
        reportDir: string;
      }[] = [];
      const { complaints, result } = await collectComplaints(() =>
        runSpecsWithCoverage(
          { paths: [fixture.featurePath] },
          { reportDir: fixture.environment.reportDir, support: [] },
          {
            runWorker: async (jobPath, workerCoverageDir) => {
              const job = JSON.parse(await Deno.readTextFile(jobPath)) as {
                paths: string[];
                reportDir: string;
                summaryPath: string;
              };
              // single-assignment-ignore: collects worker invocations for assertions
              seenCalls.push({
                coverageDir: workerCoverageDir,
                paths: job.paths,
                reportDir: job.reportDir,
              });
              await writeJsonFile(job.summaryPath, {
                definedSteps: [],
                failures: [],
                issues:
                  seenCalls.length === 1
                    ? ["Cucumber step finished as SKIPPED"]
                    : [],
                resultSuccess: true,
                startedCases: 1,
                usedSteps: [],
              });
              return { code: 0, success: true };
            },
            workers: 2,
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
      expect(seenCalls.map((call) => call.reportDir).toSorted()).toEqual([
        join(fixture.environment.reportDir, "worker-0"),
        join(fixture.environment.reportDir, "worker-1"),
      ]);
      expect(seenCalls.map((call) => call.paths.length)).toEqual([1, 1]);
    });
  });

  it("throws when a coverage worker exits with a non-zero code", async () => {
    await withOutline(async (fixture) => {
      await expect(
        runSpecsWithCoverage(
          { paths: [fixture.featurePath], reports: false },
          fixture.environment,
          {
            runWorker: () => Promise.resolve({ code: 7, success: false }),
            workers: 1,
          },
        ),
      ).rejects.toThrow("Spec coverage worker 0 exited with code 7");
    });
  });

  it("runs a worker job file directly with and without env and reports", async () => {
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

          const summary = JSON.parse(await Deno.readTextFile(summaryPath)) as {
            issues: string[];
            resultSuccess: boolean;
            startedCases: number;
          };
          expect(summary.startedCases).toBe(2);
          expect(summary.resultSuccess).toBe(false);
          expect(summary.issues).toEqual([
            "Cucumber step finished as UNDEFINED",
          ]);
          expect(
            (await Deno.stat(join(reportDir, "cucumber.ndjson"))).isFile,
          ).toBe(true);

          const passingJobPath = join(dir, "passing-job.json");
          const passingSummaryPath = join(dir, "passing-summary.json");
          await writeJsonFile(passingJobPath, {
            env: fixture.environment.env,
            paths: [fixture.featurePath],
            reportDir,
            reports: false,
            summaryPath: passingSummaryPath,
            support: fixture.environment.support,
          });

          await runSpecWorkerFromFile(passingJobPath);

          const passingSummary = JSON.parse(
            await Deno.readTextFile(passingSummaryPath),
          ) as {
            issues: string[];
            resultSuccess: boolean;
            startedCases: number;
          };
          expect(passingSummary.startedCases).toBe(2);
          expect(passingSummary.resultSuccess).toBe(true);
          expect(passingSummary.issues).toEqual([]);
        },
      );
    });
  });

  it("spawns real Deno coverage workers and collects readable V8 coverage", async () => {
    await withOutline(async (fixture) => {
      await withTempDirectory(
        { prefix: "tickets-spec-cov-out-" },
        async (coverageDir) => {
          const result = await runSpecsWithCoverage(
            { paths: [fixture.featurePath], reports: false },
            fixture.environment,
            { coverageDir },
          );

          expect(result).toEqual({ failures: [], success: true });
          expect(
            (await Deno.readTextFile(fixture.runsPath)).trim().split("\n"),
          ).toHaveLength(2);

          const workerProfiles = await Array.fromAsync(
            Deno.readDir(join(coverageDir, "specs-0")),
          );
          expect(
            workerProfiles.some((entry) => entry.name.endsWith(".json")),
          ).toBe(true);

          const lcov = await captureOutput(
            denoCommand(["coverage", coverageDir, "--lcov"], {
              cwd: projectRoot,
            }),
          );
          expect(lcov.success).toBe(true);
          expect(lcov.stdout).toContain(WORKING_OUTLINE_STEPS);
        },
      );
    });
  });
});

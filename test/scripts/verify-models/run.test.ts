import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import type { CheckerResult } from "#scripts/verify-models/check.ts";
import type { ModelCheck } from "#scripts/verify-models/jobs.ts";
import {
  type PassStore,
  runChecks,
  withProofDirectory,
} from "#scripts/verify-models/run.ts";
import { pathExists } from "#test-utils/files.ts";

const proof = (module: string) =>
  ({
    directory: `/proof/${module}`,
    kind: "proof",
    module,
    phase: "initial",
  }) as const;

const passed: CheckerResult = { code: 0, output: "NoError" };

/** A store that holds no pass and keeps none. */
const noPasses: PassStore = async () => () => Promise.resolve();

/** Keeps each line that the queue logs. */
const logTo = (lines: string[]) =>
  stub(console, "log", (line: string) => {
    lines.push(line);
  });

const invalidOutcomes = [
  {
    check: proof("Broken"),
    name: "a failed clean proof",
    result: { code: 12, output: "Invariant violated." },
  },
  {
    check: {
      ...proof("Broken"),
      kind: "control",
      name: "lost money",
      witnesses: [[{ cash: 0 }]],
    } as const,
    name: "an accepted corruption",
    result: passed,
  },
  {
    check: {
      ...proof("Broken"),
      kind: "control",
      name: "lost money",
      witnesses: [[{ cash: 0 }]],
    } as const,
    name: "a crashed negative control",
    result: { code: 150, output: "Parser error." },
  },
];

describe("model check queue", () => {
  it("refuses an invalid worker count instead of skipping proofs", async () => {
    for (const workers of [0, -1, 0.5, Number.NaN]) {
      await expect(
        runChecks([proof("Queued")], async () => passed, workers, noPasses),
      ).rejects.toThrow("The worker count must be a positive integer.");
    }
  });

  it("keeps two checks active and fills a free place before the other check ends", async () => {
    using _log = stub(console, "log", () => {});
    const checks: ModelCheck[] = [
      proof("First"),
      proof("Slow"),
      proof("Third"),
      proof("Last"),
    ];
    const releases = checks.map(() => Promise.withResolvers<CheckerResult>());
    const starts = checks.map(() => Promise.withResolvers<void>());
    const events: string[] = [];
    const complete = runChecks(
      checks,
      (check) => {
        const index = checks.indexOf(check);
        events.push(check.module);
        starts[index]!.resolve();
        return releases[index]!.promise;
      },
      2,
      noPasses,
    );
    await starts[1]!.promise;
    expect(events).toEqual(["First", "Slow"]);

    releases[0]!.resolve(passed);
    await starts[2]!.promise;
    expect(events).toEqual(["First", "Slow", "Third"]);

    releases[2]!.resolve(passed);
    await starts[3]!.promise;
    expect(events).toEqual(["First", "Slow", "Third", "Last"]);
    releases[1]!.resolve(passed);
    releases[3]!.resolve(passed);
    await complete;
  });

  for (const { check, result, name } of invalidOutcomes) {
    it(`stops queued work after ${name}`, async () => {
      using _log = stub(console, "log", () => {});
      const busy = Promise.withResolvers<CheckerResult>();
      const busyStarted = Promise.withResolvers<void>();
      const checks = [check, proof("Busy"), proof("Queued")];
      const started: string[] = [];
      const recorded: string[] = [];
      const complete = runChecks(
        checks,
        (current) => {
          started.push(current.module);
          if (current.module === "Broken") return Promise.resolve(result);
          busyStarted.resolve();
          return busy.promise;
        },
        2,
        async (current) => async () => {
          recorded.push(current.module);
        },
      );
      const rejection = expect(complete).rejects.toBeInstanceOf(Error);
      await busyStarted.promise;
      busy.resolve(passed);
      await rejection;
      expect(started).toEqual(["Broken", "Busy"]);
      expect(recorded).toEqual(["Busy"]);
    });
  }

  it("keeps three checks active for three workers", async () => {
    using _log = stub(console, "log", () => {});
    const checks = ["One", "Two", "Three", "Four"].map(proof);
    const release = Promise.withResolvers<CheckerResult>();
    const thirdStarted = Promise.withResolvers<void>();
    const started: string[] = [];
    const complete = runChecks(
      checks,
      (check) => {
        started.push(check.module);
        if (check.module === "Three") thirdStarted.resolve();
        return release.promise;
      },
      3,
      noPasses,
    );
    await thirdStarted.promise;
    expect(started).toEqual(["One", "Two", "Three"]);
    release.resolve(passed);
    await complete;
    expect(started).toEqual(["One", "Two", "Three", "Four"]);
  });

  it("does not run a check that passed before with the same inputs", async () => {
    const lines: string[] = [];
    using _log = logTo(lines);
    const started: string[] = [];
    const recorded: string[] = [];
    await runChecks(
      [proof("Known"), proof("Fresh")],
      (check) => {
        started.push(check.module);
        return Promise.resolve(passed);
      },
      2,
      async (check) => {
        if (check.module === "Known") return "known";
        return async () => {
          recorded.push(check.module);
        };
      },
    );
    expect(started).toEqual(["Fresh"]);
    expect(recorded).toEqual(["Fresh"]);
    expect(lines).toContain(
      "Passed Known: initial state (same inputs as an earlier pass).",
    );
    expect(lines).toContain("Check Fresh: initial state.");
    expect(lines.at(-1)).toMatch(
      /^Passed Fresh: initial state \(\d+\.\d{3} seconds\)\.$/,
    );
  });

  it("identifies the failed proof phase, its directory and the checker error", async () => {
    using _log = stub(console, "log", () => {});
    await expect(
      runChecks(
        [{ ...proof("Broken"), phase: "step" }],
        async () => ({ code: 12, output: "Invariant violated." }),
        1,
        noPasses,
      ),
    ).rejects.toThrow(
      "Broken: unrestricted safety step failed. Read /proof/Broken.\nInvariant violated.",
    );
  });

  it("retains the inputs and names the scratch directory on a producer failure", async () => {
    const lines: string[] = [];
    using _error = stub(console, "error", (line: string) => {
      // single-assignment-ignore: Collect the failure diagnostics.
      lines.push(line);
    });
    const directory = Promise.withResolvers<string>();
    const failure = new Error("No model data.");
    const run = withProofDirectory(async (work) => {
      directory.resolve(work);
      await Deno.writeTextFile(`${work}/inputs`, "evidence");
      throw failure;
    });
    await expect(run).rejects.toBe(failure);
    const work = await directory.promise;
    try {
      expect(lines).toContain(`Model checks failed. Read ${work}.`);
      expect(await Deno.readTextFile(`${work}/inputs`)).toBe("evidence");
    } finally {
      await Deno.remove(work, { recursive: true });
    }
  });

  it("removes successful proof inputs", async () => {
    const directory = Promise.withResolvers<string>();
    await withProofDirectory(async (work) => {
      directory.resolve(work);
    });
    expect(await pathExists(await directory.promise)).toBe(false);
  });

  it("propagates a process failure and stops the queued work", async () => {
    using _log = stub(console, "log", () => {});
    const failure = new Error("The checker could not start.");
    const busy = Promise.withResolvers<CheckerResult>();
    const started: string[] = [];
    const complete = runChecks(
      [proof("Broken"), proof("Busy"), proof("Queued")],
      (check) => {
        started.push(check.module);
        if (check.module === "Broken") throw failure;
        return busy.promise;
      },
      2,
      noPasses,
    );
    const rejection = expect(complete).rejects.toBe(failure);
    busy.resolve(passed);
    await rejection;
    expect(started).toEqual(["Broken", "Busy"]);
  });
});

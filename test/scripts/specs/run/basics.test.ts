import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  focusedTargets,
  parseSpecArgs,
  shouldCheckUnusedSteps,
  shouldRunFocusedSpecs,
  specRunOptions,
} from "#scripts/specs/options.ts";
import { putsThingsBack } from "#test/specs/support/memory.ts";
import {
  addDatabaseCleanup,
  requiredWorldValue,
} from "#test/specs/support/world.ts";

describe("Cucumber runner", () => {
  it("checks unused steps only on full unfiltered runs unless failFast aborted a failure", () => {
    expect(shouldCheckUnusedSteps({})).toBe(true);
    expect(shouldCheckUnusedSteps({ failFast: true }, true)).toBe(true);
    expect(shouldCheckUnusedSteps({ failFast: true }, false)).toBe(false);
    expect(shouldCheckUnusedSteps({ failFast: false }, false)).toBe(true);
    expect(shouldCheckUnusedSteps({ paths: ["specs/example.feature"] })).toBe(
      false,
    );
    expect(shouldCheckUnusedSteps({ tags: "@risk:high" })).toBe(false);
  });

  it("clears the encryption key after database cleanup fails", async () => {
    const calls: string[] = [];
    const databaseError = new Error("database cleanup failed");
    const world = { cleanup: putsThingsBack() };
    addDatabaseCleanup(
      world,
      () => {
        calls.push("database");
        throw databaseError;
      },
      () => {
        calls.push("encryption key");
      },
    );

    const error = await world.cleanup.runAll().catch((error: unknown) => error);
    expect(calls).toEqual(["database", "encryption key"]);
    expect(error).toBe(databaseError);
  });

  it("returns a required World value", () => {
    expect(requiredWorldValue("stored", "result")).toBe("stored");
  });

  it("rejects a missing required World value", () => {
    expect(() => requiredWorldValue(undefined, "result")).toThrow(
      "result was not set",
    );
  });

  it("parses focused paths, coverage in any position, and a tag expression", () => {
    expect(parseSpecArgs(["specs/a.feature", "--tags", "@risk:high"])).toEqual({
      paths: ["specs/a.feature"],
      tags: "@risk:high",
    });
    expect(parseSpecArgs(["--coverage"])).toEqual({
      coverage: true,
      paths: [],
    });
    expect(
      parseSpecArgs(["--coverage", "specs/a.feature", "--tags", "@risk:high"]),
    ).toEqual({
      coverage: true,
      paths: ["specs/a.feature"],
      tags: "@risk:high",
    });
    expect(
      parseSpecArgs(["specs/a.feature", "--tags", "@risk:high", "--coverage"]),
    ).toEqual({
      coverage: true,
      paths: ["specs/a.feature"],
      tags: "@risk:high",
    });
    expect(
      parseSpecArgs([
        "--no-harness",
        "--fail-fast",
        "--no-reports",
        "specs/a.feature",
      ]),
    ).toEqual({
      failFast: true,
      harness: false,
      paths: ["specs/a.feature"],
      reports: false,
    });
    expect(parseSpecArgs([])).toEqual({ paths: [] });
  });

  it("builds spec run options from parsed paths and tags", () => {
    expect(specRunOptions(["specs/a.feature"], "@risk:high")).toEqual({
      paths: ["specs/a.feature"],
      tags: "@risk:high",
    });
    expect(specRunOptions(["specs/a.feature"])).toEqual({
      paths: ["specs/a.feature"],
    });
    expect(specRunOptions([], "@risk:high")).toEqual({
      tags: "@risk:high",
    });
    expect(specRunOptions([])).toEqual({});
  });

  it("rejects missing, empty, single-dash, and unknown command options", () => {
    expect(() => parseSpecArgs(["--tags"])).toThrow(
      "--tags needs a tag expression",
    );
    expect(() => parseSpecArgs(["--tags", "--coverage"])).toThrow(
      "--tags needs a tag expression",
    );
    expect(() => parseSpecArgs(["--unknown"])).toThrow(
      "Unknown specs option --unknown",
    );
    expect(() => parseSpecArgs(["-h"])).toThrow("Unknown specs option -h");
    expect(() => parseSpecArgs([""])).toThrow("Spec path must not be empty");
    expect(() => parseSpecArgs(["--unknown", "--tags"])).toThrow(
      "Unknown specs option --unknown",
    );
    expect(() => parseSpecArgs(["--tags", "--foo", "--bar"])).toThrow(
      "--tags needs a tag expression",
    );
    expect(() => parseSpecArgs(["--tags", "", "--bar"])).toThrow(
      "--tags needs a tag expression",
    );
    expect(() => parseSpecArgs(["--coverage", "--fail-fast"])).toThrow(
      "--fail-fast cannot be combined with --coverage",
    );
  });

  it("partitions mixed direct and Cucumber focused targets", () => {
    expect(
      focusedTargets([
        "test/shared/example.test.ts",
        "specs/example.feature",
        "--filter",
        "direct test",
        "--tags",
        "@risk:high",
      ]),
    ).toEqual({
      specPaths: ["specs/example.feature"],
      tags: "@risk:high",
      testArgs: ["test/shared/example.test.ts", "--filter", "direct test"],
    });
    expect(() => focusedTargets(["specs/example.feature", "--tags"])).toThrow(
      "--tags needs a tag expression",
    );
    expect(() =>
      focusedTargets(["specs/example.feature", "--tags", "--unknown"]),
    ).toThrow("--tags needs a tag expression");
    expect(focusedTargets(["specs/example.feature"])).toEqual({
      specPaths: ["specs/example.feature"],
      testArgs: [],
    });
  });

  it("rejects direct deno test options paired with specs when no direct test path is given", () => {
    const message =
      "Direct deno test options require a direct test path when paired with Feature paths or --tags";
    expect(() =>
      focusedTargets(["specs/example.feature", "--filter", "foo"]),
    ).toThrow(message);
    expect(() =>
      focusedTargets(["specs/example.feature", "--fail-fast"]),
    ).toThrow(message);
    expect(() =>
      focusedTargets(["--tags", "@risk:high", "--filter", "foo"]),
    ).toThrow(message);
  });

  it("routes a directory under specs to Cucumber", () => {
    expect(focusedTargets(["specs/payments"])).toEqual({
      specPaths: ["specs/payments"],
      testArgs: [],
    });
  });

  it("does not treat a tag expression as a Feature path", () => {
    const targets = focusedTargets(["--tags", "@case:payment.feature"]);
    expect(targets).toEqual({
      specPaths: [],
      tags: "@case:payment.feature",
      testArgs: [],
    });
    expect(shouldRunFocusedSpecs(targets)).toBe(true);
    expect(shouldRunFocusedSpecs({ specPaths: [], testArgs: [] })).toBe(false);
  });

  it("skips the stories when the focused run carries a name filter", () => {
    expect(
      shouldRunFocusedSpecs(
        focusedTargets([
          "test/shared/example.test.ts",
          "specs/example.feature",
          "--filter",
          "direct test",
        ]),
      ),
    ).toBe(false);
    expect(
      shouldRunFocusedSpecs(focusedTargets(["--tags", "@risk:high"])),
    ).toBe(true);
  });

  it("keeps a Feature-like filter value with the direct test arguments", () => {
    expect(
      focusedTargets([
        "test/shared/example.test.ts",
        "--filter",
        "payment.feature",
      ]),
    ).toEqual({
      specPaths: [],
      testArgs: ["test/shared/example.test.ts", "--filter", "payment.feature"],
    });
  });

  it("keeps Feature-like Deno option and script values with direct tests", () => {
    expect(
      focusedTargets([
        "test/shared/example.test.ts",
        "--filter=payment.feature",
        "--junit-path",
        "report.feature",
        "--",
        "script.feature",
      ]),
    ).toEqual({
      specPaths: [],
      testArgs: [
        "test/shared/example.test.ts",
        "--filter=payment.feature",
        "--junit-path",
        "report.feature",
        "--",
        "script.feature",
      ],
    });
    expect(focusedTargets(["--filter"])).toEqual({
      specPaths: [],
      testArgs: ["--filter"],
    });
    expect(focusedTargets(["--filter", "--shuffle"])).toEqual({
      specPaths: [],
      testArgs: ["--filter", "--shuffle"],
    });
  });
});

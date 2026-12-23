import { expect } from "@std/expect";
import { join } from "@std/path";
import { describe, it } from "@std/testing/bdd";
import type { ModelDataSource } from "#scripts/verify-models/compiler/data.ts";
import { verificationCommand } from "#scripts/verify-models/runner/runners.ts";
import type { VerificationModule } from "#scripts/verify-models/spec.ts";
import { directoryNames, withTempDir } from "#test-utils/files.ts";
import { checkJobs, modelWith, plannedIn } from "./jobs-fixture.ts";

const writeSources = async (
  modules: readonly VerificationModule[],
  root: string,
): Promise<void> => {
  for (const { module } of modules) {
    await Deno.writeTextFile(
      join(root, `${module}.tla`),
      `---- MODULE ${module} ----\n====\n`,
    );
  }
};

const prepare = async (
  modules: readonly VerificationModule[],
  model: string,
  root: string,
  work: string,
): Promise<void> => {
  const command = verificationCommand(modules, root, [
    "--prepare",
    model,
    work,
  ]);
  if (command.kind !== "prepare")
    throw new Error("Expected a producer command.");
  await command.job.prepare(command.work);
};

describe("model fact preparation", () => {
  it("finishes each database fixture before the next producer starts", () =>
    withTempDir(async (root) => {
      const seeded = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const events: string[] = [];
      const corrupt =
        (name: string): ModelDataSource =>
        () => {
          events.push(name);
          return Promise.resolve("corrupted data");
        };
      const modules: VerificationModule[] = [
        { context: [], kind: "helper", module: "SharedRules" },
        modelWith("First", async () => {
          events.push("seed");
          seeded.resolve();
          await release.promise;
          events.push("read");
          return "clean data";
        }, [corrupt("corrupt one"), corrupt("corrupt two")]),
      ];
      await writeSources(modules, root);
      const complete = prepare(modules, "First", root, join(root, "checks"));
      await seeded.promise;
      expect(events).toEqual(["seed"]);
      release.resolve();
      await complete;
      expect(events).toEqual(["seed", "read", "corrupt one", "corrupt two"]);
    }));

  it("gives every check a work directory of its own", () =>
    withTempDir(async (root) => {
      const reads = new Map<string, number>();
      const readClean =
        (module: string): ModelDataSource =>
        async () => {
          reads.set(module, (reads.get(module) ?? 0) + 1);
          return "clean data";
        };
      const modules: VerificationModule[] = [
        { context: [], kind: "helper", module: "SharedRules" },
        modelWith("First", readClean("First"), [
          () => Promise.resolve("corrupted data one"),
          () => Promise.resolve("corrupted data two"),
        ]),
        modelWith("Second", readClean("Second"), [
          () => Promise.resolve("corrupted data three"),
        ]),
      ];
      await writeSources(modules, root);
      const work = join(root, "checks");
      const checks = ["First", "Second"].flatMap((model) =>
        checkJobs(modules, "--model", model).flatMap((job) => job.checks(work)),
      );
      expect(checks).toEqual(
        plannedIn(work, [
          ["First", "initial", "proof", "initial"],
          ["First", "step", "proof", "step"],
          ["First", "control-1", "control", "initial", "corrupt state 1"],
          ["First", "control-2", "control", "initial", "corrupt state 2"],
          ["Second", "initial", "proof", "initial"],
          ["Second", "step", "proof", "step"],
          ["Second", "control-1", "control", "initial", "corrupt state 1"],
        ]),
      );
      expect([...reads]).toEqual([]);

      await prepare(modules, "First", root, work);
      expect([...reads]).toEqual([["First", 1]]);
      const data = (variant: string): Promise<string> =>
        Deno.readTextFile(join(work, "First", variant, "FirstData.tla"));
      for (const variant of ["initial", "step", "control-1", "control-2"]) {
        expect(await directoryNames(join(work, "First", variant))).toEqual([
          "First.tla",
          "FirstData.tla",
          "SharedRules.tla",
        ]);
      }
      expect(
        await Deno.readTextFile(join(work, "First", "step", "First.tla")),
      ).toBe("---- MODULE First ----\n====\n");
      expect(
        await Promise.all(
          ["initial", "step", "control-1", "control-2"].map(data),
        ),
      ).toEqual([
        "clean data",
        "clean data",
        "corrupted data one",
        "corrupted data two",
      ]);
    }));

  it("does not overwrite a previous run or reuse its traces", () =>
    withTempDir(async (root) => {
      const modules = [
        modelWith("Payments", async () => "clean", [async () => "broken"]),
      ];
      await writeSources(modules, root);
      const work = join(root, "checks");
      const stale = join(work, "Payments", "initial", "artifacts");
      await Deno.mkdir(stale, { recursive: true });
      const file = join(stale, "violation1.itf.json");
      await Deno.writeTextFile(file, "previous run");
      await expect(
        prepare(modules, "Payments", root, work),
      ).rejects.toBeInstanceOf(Deno.errors.AlreadyExists);
      expect(await Deno.readTextFile(file)).toBe("previous run");
    }));

  it("isolates a generated sample from a real model with the same module name", () =>
    withTempDir(async (root) => {
      const modules = [
        modelWith("FiniteSample", async () => "application data", [
          async () => "broken application data",
        ]),
      ];
      await writeSources(modules, root);
      const work = join(root, "checks");
      const all = checkJobs(modules);
      const checks = all.flatMap((job) => job.checks(work));
      expect(new Set(checks.map((check) => check.directory)).size).toBe(
        checks.length,
      );
      for (const job of all) await prepare(modules, job.model, root, work);
      const app = join(work, "FiniteSample", "initial");
      const sample = join(work, "Translator", "FiniteSample", "initial");
      expect(checks.map(({ directory }) => directory)).toContain(sample);
      expect(await Deno.readTextFile(join(app, "FiniteSampleData.tla"))).toBe(
        "application data",
      );
      expect(
        await Deno.readTextFile(join(sample, "FiniteSampleData.tla")),
      ).toContain("MODULE FiniteSampleData");
    }));

  it("propagates an extraction failure before any later producer runs", () =>
    withTempDir(async (root) => {
      const failure = new Error("The stored refund leg is absent.");
      const events: string[] = [];
      const modules = [
        modelWith("First", () => {
          events.push("read");
          return Promise.resolve("clean data");
        }, [
          () => {
            events.push("corrupt one");
            return Promise.reject(failure);
          },
          () => {
            events.push("corrupt two");
            return Promise.resolve("corrupted data");
          },
        ]),
      ];
      await writeSources(modules, root);
      await expect(
        prepare(modules, "First", root, join(root, "checks")),
      ).rejects.toBe(failure);
      expect(events).toEqual(["read", "corrupt one"]);
    }));

  it("refuses a name that no registered model has", () =>
    withTempDir(async (root) => {
      const modules: VerificationModule[] = [
        { context: [], kind: "helper", module: "SharedRules" },
      ];
      await writeSources(modules, root);
      await expect(
        prepare(modules, "SharedRules", root, join(root, "checks")),
      ).rejects.toThrow("No registered model has the name SharedRules.");
    }));
});

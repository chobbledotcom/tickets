import { assert } from "@std/assert";
import { expect } from "@std/expect";
import { join } from "@std/path";
import { describe, it } from "@std/testing/bdd";
import type { ModelCheck } from "#scripts/verify-models/runner/jobs.ts";
import {
  checkKey,
  forgetOldPasses,
  passStore,
  verdictDigest,
} from "#scripts/verify-models/runner/passes.ts";
import type { PassStore } from "#scripts/verify-models/runner/run.ts";
import { requireValue } from "#shared/required-value.ts";
import { directoryNames, tempDir } from "#test-utils/files.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

/** One work directory with a model, its data, and one file the checker wrote. */
const writeCheck = async (
  root: string,
  name: string,
  data: string,
): Promise<Extract<ModelCheck, { kind: "proof" }> & { phase: "initial" }> => {
  const directory = join(root, name);
  await Deno.mkdir(directory);
  await Deno.writeTextFile(join(directory, "Model.tla"), "model");
  await Deno.writeTextFile(join(directory, "ModelData.tla"), data);
  await Deno.writeTextFile(join(directory, "run.log"), name);
  return { directory, kind: "proof", module: "Model", phase: "initial" };
};

const newPass = async (root: string) => {
  const directory = join(root, "passes");
  const check = await writeCheck(root, "model", "clean data");
  const store = await passStore(directory, "0.62.1");
  return { check, directory, store };
};

const expectMiss = async (store: PassStore, check: ModelCheck) => {
  const record = await store(check);
  assert(record !== "known");
  return record;
};

/** A check with a recorded pass that a run last used some days ago. */
const passUsed = async (
  root: string,
  name: string,
  now: number,
  days: number,
): Promise<{ check: ModelCheck; pass: string }> => {
  const directory = join(root, "passes");
  const check = await writeCheck(root, name, `${name} data`);
  const store = await passStore(directory, "0.62.1");
  const before = new Set(await directoryNames(directory));
  const record = await expectMiss(store, check);
  await record();
  const pass = requireValue(
    (await directoryNames(directory)).find((name) => !before.has(name)),
    "The pass was not recorded.",
  );
  const used = new Date(now - days * DAY_MS);
  await Deno.utime(join(directory, pass), used, used);
  return { check, pass };
};

describe("recorded model check passes", () => {
  it("names a check by its inputs, not by its work directory", async () => {
    using dir = tempDir();
    const first = await writeCheck(dir.path, "first", "clean data");
    const second = await writeCheck(dir.path, "second", "clean data");
    const key = await checkKey(first, "0.62.1", "rule");
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(await checkKey(second, "0.62.1", "rule")).toBe(key);
  });

  it("hashes trace validation but not trace text, comments or unused producers", async () => {
    using dir = tempDir();
    const entry = join(dir.path, "check.ts");
    const checkSource = await Deno.readTextFile(
      new URL(import.meta.resolve("#scripts/verify-models/runner/check.ts")),
    );
    await Deno.writeTextFile(
      entry,
      checkSource.replace("#scripts/verify-models/scalars.ts", "./scalars.ts"),
    );
    const digest = async (accept: string, label: string) => {
      await Deno.writeTextFile(
        join(dir.path, "scalars.ts"),
        `import * as v from "valibot";
         // Label: ${label}
         export const produce = () => "${label}";
         export const tlaScalar = v.literal("${accept}");`,
      );
      await Deno.writeTextFile(
        join(dir.path, "trace.ts"),
        `export const explainTrace = () => "${label}";`,
      );
      return verdictDigest(entry);
    };
    const first = await digest("none", "unclaimed");
    expect(await digest("none", "no owner")).toBe(first);
    expect(await digest("sent", "no owner")).not.toBe(first);
  });

  it("reuses a renamed fault only when the expected trace still matches", async () => {
    using dir = tempDir();
    const { check, store } = await newPass(dir.path);
    const fault = {
      ...check,
      kind: "control",
      name: "lost money",
      witnesses: [[{ cash: 0 }]],
    } as const;
    const record = await expectMiss(store, fault);
    await record();
    expect(await store({ ...fault, name: "cash lost" })).toBe("known");
    expect(await store({ ...fault, witnesses: [[{ cash: 1 }]] })).not.toBe(
      "known",
    );
    expect(await store(check)).not.toBe("known");
  });

  it("gives another name when any input that decides the verdict changes", async () => {
    using dir = tempDir();
    const check = await writeCheck(dir.path, "clean", "clean data");
    const changedData = await writeCheck(dir.path, "data", "corrupted data");
    const extraFile = await writeCheck(dir.path, "extra", "clean data");
    await Deno.writeTextFile(join(extraFile.directory, "Rules.tla"), "");
    const renamed = await writeCheck(dir.path, "renamed", "clean data");
    await Deno.rename(
      join(renamed.directory, "Model.tla"),
      join(renamed.directory, "Other.tla"),
    );
    const keys = await Promise.all([
      checkKey(check, "0.62.1", "rule"),
      checkKey(check, "0.63.0", "rule"),
      checkKey(check, "0.62.1", "other rule"),
      checkKey({ ...check, phase: "step" }, "0.62.1", "rule"),
      checkKey(
        {
          ...check,
          kind: "control",
          name: "lost money",
          witnesses: [[{ cash: 0 }]],
        },
        "0.62.1",
        "rule",
      ),
      checkKey(
        {
          ...check,
          kind: "control",
          name: "lost money",
          witnesses: [[{ cash: 1 }]],
        },
        "0.62.1",
        "rule",
      ),
      checkKey(changedData, "0.62.1", "rule"),
      checkKey(extraFile, "0.62.1", "rule"),
      checkKey(renamed, "0.62.1", "rule"),
    ]);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("records the inputs of one lookup and checks them again on the next", async () => {
    using dir = tempDir();
    const directory = join(dir.path, "passes", "nested");
    const clean = await writeCheck(dir.path, "clean", "clean data");
    const corrupted = await writeCheck(dir.path, "corrupted", "corrupted data");
    const store = await passStore(directory, "0.62.1");
    const record = await expectMiss(store, clean);
    const data = join(clean.directory, "ModelData.tla");
    await Deno.writeTextFile(data, "corrupted data");
    await record();
    expect(await store(clean)).not.toBe("known");
    await Deno.writeTextFile(data, "clean data");
    expect(await store(clean)).toBe("known");
    expect(await store(corrupted)).not.toBe("known");
    const names = await directoryNames(directory);
    expect(names.length).toBe(1);
    expect(names[0]).toMatch(/^[0-9a-f]{64}$/);

    const later = await passStore(directory, "0.62.1");
    expect(await later(clean)).toBe("known");
    expect(await later(corrupted)).not.toBe("known");
    const newChecker = await passStore(directory, "0.63.0");
    expect(await newChecker(clean)).not.toBe("known");
  });

  it("lets two runs record the same pass without a conflict", async () => {
    using dir = tempDir();
    const { check, directory, store } = await newPass(dir.path);
    const first = await expectMiss(store, check);
    const second = await expectMiss(store, check);
    await Promise.all([first(), second()]);
    expect(await store(check)).toBe("known");
    expect(await directoryNames(directory)).toHaveLength(1);
  });

  it("reports a lost cache directory on a write", async () => {
    using dir = tempDir();
    const { check, directory, store } = await newPass(dir.path);
    const record = await expectMiss(store, check);
    await Deno.remove(directory);
    await expect(record()).rejects.toBeInstanceOf(Deno.errors.NotFound);
  });

  it("refuses a field that JSON would omit from a cached witness", async () => {
    using dir = tempDir();
    const proof = await writeCheck(dir.path, "fault", "corrupted data");
    const store = await passStore(join(dir.path, "passes"), "0.62.1");
    const check = {
      ...proof,
      kind: "control",
      name: "lost money",
      witnesses: [[{ cash: 0 }]],
    } as const;
    const record = await expectMiss(store, check);
    await record();
    Object.defineProperty(check.witnesses[0][0], "typo", {
      enumerable: true,
      value: undefined,
    });
    await expect(store(check)).rejects.toThrow(
      "Invalid initial witness for lost money.",
    );
  });

  it("does not accept or expire a directory with the name of a pass", async () => {
    using dir = tempDir();
    const directory = join(dir.path, "passes");
    const now = Date.now();
    const { check, pass } = await passUsed(dir.path, "model", now, 0);
    const path = join(directory, pass);
    await Deno.remove(path);
    await Deno.mkdir(path);
    await Deno.writeTextFile(join(path, "notes"), "keep");
    const old = new Date(now - 31 * DAY_MS);
    await Deno.utime(path, old, old);
    const store = await passStore(directory, "0.62.1");
    expect(await store(check)).not.toBe("known");
    await forgetOldPasses(directory, now);
    expect(await Deno.readTextFile(join(path, "notes"))).toBe("keep");
  });

  it("does not follow a link with the name of a pass", async () => {
    using dir = tempDir();
    const directory = join(dir.path, "passes");
    const now = Date.now();
    const { check, pass } = await passUsed(dir.path, "old", now, 31);
    const path = join(directory, pass);
    const target = join(dir.path, "target");
    await Deno.rename(path, target);
    await Deno.symlink(target, path);
    const store = await passStore(directory, "0.62.1");
    const record = await expectMiss(store, check);
    await expect(record()).rejects.toBeInstanceOf(Deno.errors.AlreadyExists);
    await forgetOldPasses(directory, now);
    expect(await Deno.readLink(path)).toBe(target);
  });

  it("removes only a pass that no run used for more than 30 days", async () => {
    using dir = tempDir();
    const directory = join(dir.path, "passes");
    const now = Date.now();
    await passUsed(dir.path, "unused", now, 31);
    const kept = [
      await passUsed(dir.path, "used", now, 31),
      await passUsed(dir.path, "edge", now, 30),
      await passUsed(dir.path, "fresh", now, 0),
    ];
    const later = await passStore(directory, "0.62.1");
    expect(await later(kept[0]!.check)).toBe("known");
    await forgetOldPasses(directory, now);
    expect(await directoryNames(directory)).toEqual(
      kept.map(({ pass }) => pass).toSorted(),
    );
  });
});

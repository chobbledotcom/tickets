import { expect } from "@std/expect";
import { dirname, join } from "@std/path";
import { afterEach, beforeEach, describe, it as test } from "@std/testing/bdd";
import type { Counts, Registry } from "#scripts/check-runner.ts";
import {
  REGISTRIES,
  type RegistryName,
} from "#scripts/registry-ratchet/registries.ts";
import {
  countsRatchet,
  type Ratchet,
  ratchetExit,
} from "#scripts/registry-ratchet/run.ts";
import { capturedCheckOutput } from "#test-utils/check-script.ts";
import { type TempPath, tempDir } from "#test-utils/files.ts";
import { mergeBaseHolding, stubRun } from "#test-utils/git-stub.ts";

const FLAT: string = REGISTRIES["test-internals"].file;
const KEYED = REGISTRIES["comment-ste"].file;

describe("ratchetExit", () => {
  let dir: TempPath;
  const output = capturedCheckOutput();

  beforeEach(() => {
    dir = tempDir();
    output.lines.length = 0;
  });

  afterEach(() => {
    dir.dispose();
  });

  const write = (relative: string, value: unknown): void => {
    const path = join(dir.path, relative);
    Deno.mkdirSync(dirname(path), { recursive: true });
    Deno.writeTextFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
  };

  const onDisk = (relative: string): unknown =>
    JSON.parse(Deno.readTextFileSync(join(dir.path, relative)));

  /** A flat ratchet whose tree counts `fresh` and whose run records what it
   * was handed and answers `code`. */
  const flat = (
    fresh: Counts,
    ran: Counts[] = [],
    code = 0,
    name: RegistryName = "test-internals",
  ) =>
    countsRatchet(
      name,
      ["root"],
      () => Promise.resolve(fresh),
      (roots, accepted) => {
        expect(roots).toEqual(["root"]);
        ran.push(accepted);
        return Promise.resolve(code);
      },
    );

  const keyed = (
    fresh: Registry,
    ran: Registry[] = [],
    name: RegistryName = "comment-ste",
  ): Ratchet<"keyed"> => ({
    fresh: () => Promise.resolve(fresh),
    name,
    run: (accepted) => {
      ran.push(accepted);
      return Promise.resolve(0);
    },
    shape: "keyed",
  });

  const io = (args: readonly string[], baseText?: string, path = FLAT) => ({
    args,
    output,
    root: dir.path,
    run: mergeBaseHolding(path, baseText),
  });

  const MISSING_BASE = stubRun({
    "git merge-base HEAD origin/main": { code: 1, stdout: "" },
  });

  test("without --update hands the recorded counts to the run unchanged", async () => {
    write(FLAT, { "a.ts": 2 });
    const ran: Counts[] = [];
    expect(
      await ratchetExit("test-internals", flat({ "a.ts": 1 }, ran), io([])),
    ).toBe(0);
    expect(ran).toEqual([{ "a.ts": 2 }]);
    expect(onDisk(FLAT)).toEqual({ "a.ts": 2 });
  });

  test("--update records a fall, and refuses a rise or a new entry", async () => {
    write(FLAT, { "a.ts": 2 });
    const ran: Counts[] = [];
    for (const fresh of [{ "a.ts": 1 }, { "a.ts": 3 }, { "b.ts": 1 }]) {
      await ratchetExit("test-internals", flat(fresh, ran), io(["--update"]));
    }
    expect(ran).toEqual([{ "a.ts": 1 }, { "a.ts": 1 }, { "a.ts": 1 }]);
    expect(onDisk(FLAT)).toEqual({ "a.ts": 1 });
  });

  test("--update on a keyed registry refuses a key that rose in any file", async () => {
    write(KEYED, { "a.md": { ";": 2 } });
    const ran: Registry[] = [];
    for (const fresh of [
      { "a.md": { ";": 1 } },
      { "a.md": { ";": 5 } },
      { "a.md": { ";": 1 }, "new.md": { ";": 2 } },
      { "a.md": { ";": 1 }, "clean.md": {} },
    ]) {
      await ratchetExit(
        "comment-ste",
        keyed(fresh, ran),
        io(["--update"], undefined, KEYED),
      );
    }
    expect(ran.at(-1)).toEqual({ "a.md": { ";": 1 }, "clean.md": {} });
    expect(onDisk(KEYED)).toEqual({ "a.md": { ";": 1 }, "clean.md": {} });
  });

  test("refuses the retired --seed flag and says what to do instead", async () => {
    write(FLAT, {});
    await expect(
      ratchetExit("test-internals", flat({}), io(["--seed"])),
    ).rejects.toThrow(
      "The --seed flag is gone. A registry only falls. Use --update after a fix, " +
        "or change the registry in a reviewed commit.",
    );
  });

  test("refuses a ratchet that serves another registry", async () => {
    await expect(
      ratchetExit(
        "test-internals",
        flat({}, [], 0, "single-assignment"),
        io([]),
      ),
    ).rejects.toThrow(
      "The test-internals ratchet received the single-assignment ratchet.",
    );
  });

  test("fails loudly for a missing registry or a malformed count", async () => {
    await expect(
      ratchetExit("test-internals", flat({}), io([])),
    ).rejects.toThrow("Cannot read the JSON at");
    for (const bad of [{ "a.ts": -1 }, { "a.ts": 1.5 }, ["a.ts"]]) {
      write(FLAT, bad);
      await expect(
        ratchetExit("test-internals", flat({}), io([])),
      ).rejects.toThrow("Cannot read the JSON at");
    }
    write(KEYED, { "a.md": { ";": -1 } });
    await expect(
      ratchetExit("comment-ste", keyed({}), io([], undefined, KEYED)),
    ).rejects.toThrow("Cannot read the JSON at");
  });

  test("passes the guard when the base holds no registry or the same counts", async () => {
    write(FLAT, { "a.ts": 4 });
    for (const base of [undefined, '{"a.ts":4}']) {
      output.lines.length = 0;
      expect(await ratchetExit("test-internals", flat({}), io([], base))).toBe(
        0,
      );
      expect(output.lines.at(-1)).toBe(
        `No entry in ${FLAT} holds more counted imports than the merge base on origin/main.`,
      );
    }
  });

  test("fails a registry that a hand edit raised above the base", async () => {
    write(FLAT, { "a.ts": 5 });
    expect(
      await ratchetExit("test-internals", flat({}), io([], '{"a.ts":4}')),
    ).toBe(1);
    expect(output.lines).toEqual([
      "a.ts [risen]: holds 5 counted imports, more than the 4 on the merge base — remove the imports that the branch added",
      '\n1 test-internals-ratchet issue(s) found. See "Keep tests on the public surface" in AGENTS.md.',
    ]);
  });

  test("names a keyed entry by its file and its key", async () => {
    write(KEYED, { "a.md": { ";": 1, may: 1 } });
    expect(
      await ratchetExit(
        "comment-ste",
        keyed({}),
        io([], '{"a.md":{";":1}}', KEYED),
      ),
    ).toBe(1);
    expect(output.lines[0]).toBe(
      "a.md (may) [unfunded]: is a new entry with 1 findings, and the branch frees 0 for 1 new — fix the comments, or free the same count in other files",
    );
  });

  test("lets the check's own failure take the exit code, and still guards", async () => {
    write(FLAT, { "a.ts": 1 });
    expect(
      await ratchetExit(
        "test-internals",
        flat({}, [], 1),
        io([], '{"a.ts":1}'),
      ),
    ).toBe(1);
    expect(output.lines).toEqual([
      `No entry in ${FLAT} holds more counted imports than the merge base on origin/main.`,
    ]);
  });

  test("stops when the merge base is missing", async () => {
    write(FLAT, {});
    await expect(
      ratchetExit("test-internals", flat({}), {
        ...io([]),
        run: MISSING_BASE,
      }),
    ).rejects.toThrow("The test-internals ratchet needs origin/main.");
  });

  test("stops before an update writes the registry when the merge base is missing", async () => {
    write(FLAT, { "a.ts": 2 });
    await expect(
      ratchetExit("test-internals", flat({ "a.ts": 1 }), {
        ...io(["--update"]),
        run: MISSING_BASE,
      }),
    ).rejects.toThrow("The test-internals ratchet needs origin/main.");
    expect(onDisk(FLAT)).toEqual({ "a.ts": 2 });
  });
});

import { expect } from "@std/expect";
import { dirname, join } from "@std/path";
import { describe, it } from "@std/testing/bdd";
import type { Counts } from "#scripts/check-runner.ts";
import { testInternalsRatchet } from "#scripts/check-test-internals/run.ts";
import { REGISTRIES } from "#scripts/registry-ratchet/registries.ts";
import { ratchetExit } from "#scripts/registry-ratchet/run.ts";
import { capturedCheckOutput } from "#test-utils/check-script.ts";
import { tempDir } from "#test-utils/files.ts";
import { gitShow, holds, lsTree, stubRun } from "#test-utils/git-stub.ts";

const registry = REGISTRIES["test-internals"].file;
const sourceRoot = "test/scripts/check-test-internals/fixtures/src";
const aliases = JSON.stringify({ imports: { "#db/": `./${sourceRoot}/app/` } });
const evidence = "test/shared/evidence";
const stock = `${evidence}/fixtures/stock-links.ts`;
const kit = `${evidence}/fixtures/stock-kit-observed.ts`;
const records = `${evidence}/subscriptions/records.test.ts`;
const oldStock = "scripts/verify-models/stock-link-model.ts";
const oldKit = "scripts/verify-models/stock-kit-observed.ts";
const oldRecords = "test/scripts/verify-models/subscriptions/records.test.ts";
const db = 'import "#db/db.ts";';
const read = 'import "#db/read.ts";';
const other = "test/shared/other.ts";

interface Tree {
  base?: Counts;
  config?: string;
  files: Record<string, string>;
  original: Record<string, string>;
  pure?: boolean;
  recorded?: Counts;
}

const answer = (stdout: string) => ({ code: 0, stdout });

const check = async (tree: Tree, update = true) => {
  using dir = tempDir();
  const root = dir.path;
  const path = (file: string) => join(root, file);
  const absolute = (counts: Counts) =>
    Object.fromEntries(
      Object.entries(counts).map(([file, n]) => [path(file), n]),
    );
  const files = {
    ...tree.files,
    [registry]: JSON.stringify(absolute(tree.recorded ?? {})),
    "deno.json": aliases,
  };
  for (const [file, text] of Object.entries(files)) {
    Deno.mkdirSync(dirname(path(file)), { recursive: true });
    Deno.writeTextFileSync(path(file), text);
  }
  const ratchet = await testInternalsRatchet([path("test/shared")], {
    blackboxDir: path("test/blackbox/"),
    configPath: path("deno.json"),
    seam: [],
    skippedTrees: [],
    sourceRoot,
  });
  const show = Object.entries(tree.original).map(([file, text]) => [
    gitShow("base", file),
    answer(text),
  ]);
  const run = stubRun({
    "git merge-base HEAD origin/main": answer("base"),
    [lsTree("base", registry)]: holds(registry),
    [gitShow("base", registry)]: answer(
      JSON.stringify(absolute(tree.base ?? {})),
    ),
    "git ls-tree -rz --name-only base -- scripts/verify-models test/scripts/verify-models test/shared/evidence test/shared/db/stock/reservations.ts":
      answer(Object.keys(tree.original).join("\0")),
    [gitShow("base", "deno.json")]: answer(tree.config ?? aliases),
    [gitShow("base", `${sourceRoot}/app/db.ts`)]: answer(
      tree.pure ? "// effects: pure\n" : "export {};",
    ),
    [gitShow("base", `${sourceRoot}/app/read.ts`)]: answer("export {};"),
    ...Object.fromEntries(show),
  });
  const output = capturedCheckOutput();
  const code = await ratchetExit("test-internals", ratchet, {
    args: update ? ["--update"] : [],
    output,
    root,
    run,
  });
  const saved = JSON.parse(Deno.readTextFileSync(path(registry)));
  return { absolute, code, lines: output.lines, saved };
};

describe("the imports of retired model helpers", () => {
  const old = { [oldStock]: db + read, [oldKit]: "export {};" };

  it("records a split once and accepts those counts on the next run", async () => {
    const files = { [stock]: db, [kit]: read };
    const recorded = { [stock]: 1, [kit]: 1 };
    const result = await check({ files, original: old });
    expect(result.code).toBe(0);
    expect(result.saved).toEqual(result.absolute(recorded));
    const next = await check({ files, original: old, recorded }, false);
    expect(next.code).toBe(0);
  });

  it("counts reads that move from allocation checks to the reservation fixture", async () => {
    const fixture = "test/shared/db/stock/reservations.ts";
    const result = await check({
      files: { [fixture]: read },
      original: { "scripts/verify-models/stock-allocations.ts": read },
    });
    expect(result.code).toBe(0);
    expect(result.saved).toEqual(result.absolute({ [fixture]: 1 }));
  });

  it("cannot spend a dropped import on a different file or family", async () => {
    for (const file of [other, records, `${evidence}/fixtures/stock-new.ts`]) {
      const result = await check(
        {
          files: { [stock]: db, [file]: read },
          original: { ...old, [oldRecords]: "export {};" },
          recorded: { [stock]: 1, [file]: 1 },
        },
        false,
      );
      expect(result.code).toBe(1);
      expect(result.lines.join("\n")).toContain(`${file} [unfunded]`);
    }
  });

  it("cannot reuse one import in two files or substitute another module", async () => {
    const cases: Tree["files"][] = [
      { [stock]: db, [kit]: db },
      { [stock]: read },
    ];
    for (const files of cases) {
      const original = { ...old, [oldStock]: db + db };
      const result = await check({ files, original });
      expect(result.code).toBe(1);
      expect(result.lines.join("\n")).toContain("frees 0 for 1 new");
      expect(result.saved).toEqual({});
    }
  });

  it("charges growth only to counts that the ordinary registry frees", async () => {
    const files = { [records]: db + read };
    const original = { [oldRecords]: db };
    const recorded = { [records]: 2 };
    const refused = await check({ files, original, recorded }, false);
    expect(refused.code).toBe(1);
    expect(refused.lines.join("\n")).toContain("frees 0 for 1 new");
    const funded = await check({ base: { [other]: 1 }, files, original });
    expect(funded.code).toBe(0);
    expect(funded.saved).toEqual(funded.absolute(recorded));
  });

  it("uses the aliases and pure markers at the base", async () => {
    const tree = { files: { [stock]: db }, original: old };
    for (const facts of [{ config: '{"imports":{}}' }, { pure: true }]) {
      const result = await check({ ...tree, ...facts });
      expect(result.code).toBe(1);
      expect(result.saved).toEqual({});
    }
  });

  it("refuses copies, absent predecessors and destinations already on main", async () => {
    const files = { [stock]: db };
    const cases: Tree[] = [
      { files: { ...files, [oldStock]: db }, original: old },
      { files, original: {} },
      { files, original: { ...old, [stock]: "export {};" } },
      { base: { [stock]: 0 }, files, original: old },
    ];
    for (const tree of cases) {
      const result = await check(tree);
      expect(result.code).toBe(1);
      expect(result.saved).toEqual({});
    }
  });

  it("reports a stale record even when its predecessor still has imports", async () => {
    const result = await check(
      {
        files: { [other]: "export {};" },
        original: old,
        recorded: { [stock]: 1 },
      },
      false,
    );
    expect(result.code).toBe(1);
    expect(result.lines.join("\n")).toContain(`${stock} [stale-entry]`);
  });

  it("does not raise a local record or create an unrelated one on update", async () => {
    const recorded = { [stock]: 1 };
    const cases: Tree["files"][] = [
      { [stock]: db + read },
      { [stock]: db, [other]: read },
    ];
    for (const files of cases) {
      const result = await check({
        base: { "test/shared/deleted.ts": 1 },
        files,
        original: old,
        recorded,
      });
      expect(result.code).toBe(1);
      expect(result.saved).toEqual(result.absolute(recorded));
    }
  });

  it("keeps the recorded ceiling after the move lands", async () => {
    const recorded = { [stock]: 1 };
    const result = await check({
      base: recorded,
      files: { [stock]: db + read },
      original: { [stock]: db },
      recorded,
    });
    expect(result.code).toBe(1);
    expect(result.saved).toEqual(result.absolute(recorded));
  });
});

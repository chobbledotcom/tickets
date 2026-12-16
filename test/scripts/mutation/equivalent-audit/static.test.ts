import { expect } from "@std/expect";
import { join } from "@std/path";
import { describe, it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { shortHash } from "#scripts/checksum.ts";
import { stateCell } from "#scripts/fp.ts";
import { auditEquivalentMutants } from "#scripts/mutation/equivalent-audit.ts";
import { generateMutants } from "#scripts/mutation/generate.ts";
import { tempDir } from "#test-utils/files.ts";
import {
  type AuditFixture,
  auditResult,
  auditSetup,
  deps,
  gate,
  setup,
  source,
} from "./helpers.ts";

describe("equivalent-mutant static audit", () => {
  it("reports a mutant killed by lint without running type-check", async () => {
    const state = await setup();
    using _dir = state.dir;
    const calls: string[] = [];
    const result = await auditSetup(state, [
      gate("lint", async (file) => {
        calls.push(await Deno.readTextFile(file));
        return calls.length === 1 ? 0 : 1;
      }),
      gate("type-check", () => {
        calls.push("type-check");
        return Promise.resolve(0);
      }),
    ]);

    expect(result).toEqual(
      auditResult({ checked: 1, killedByLint: [state.entry.trimEnd()] }),
    );
    expect(calls).toEqual([source, "type-check", source.replace("??", "||")]);
    expect(await Deno.readTextFile(state.sourceFile)).toBe(source);
  });

  it("writes only statically killed entry lines and preserves surrounding text", async () => {
    const state = await setup();
    using _dir = state.dir;
    let lintCalls = 0;
    const result = await auditSetup(
      state,
      [
        gate("lint", () => Promise.resolve(lintCalls++ === 0 ? 0 : 1)),
        gate("type-check", () => Promise.resolve(0)),
      ],
      true,
    );

    expect(result.killedByLint).toEqual([state.entry.trimEnd()]);
    expect(await Deno.readTextFile(state.ignoreFile)).toBe(
      "# kept comment\n\n",
    );
    expect(await Deno.readTextFile(state.sourceFile)).toBe(source);
  });

  it("retains mutants that pass both static gates", async () => {
    const state = await setup();
    using _dir = state.dir;
    const originalIgnore = await Deno.readTextFile(state.ignoreFile);
    const result = await auditSetup(
      state,
      [
        gate("lint", () => Promise.resolve(0)),
        gate("type-check", () => Promise.resolve(0)),
      ],
      true,
    );

    expect(result).toEqual(auditResult({ checked: 1, retained: 1 }));
    expect(await Deno.readTextFile(state.ignoreFile)).toBe(originalIgnore);
  });

  it("reports a stale entry without transferring its reason", async () => {
    const state = await setup();
    using _dir = state.dir;
    await Deno.writeTextFile(
      state.ignoreFile,
      "source.ts::noSuchThing ?? → ||  audited:0000000 # stale\n",
    );

    const result = await auditSetup(state);
    expect(result.missing).toEqual([
      "source.ts::noSuchThing ?? → ||  audited:0000000 # stale",
    ]);
    expect(result.unconfirmed).toEqual([]);
    expect(await Deno.readTextFile(state.sourceFile)).toBe(source);
  });

  it("keeps a later entry after removing an earlier killed entry", async () => {
    const dir = tempDir({ prefix: "equivalent-audit-rewrite-" });
    using _dir = dir;
    const sourceFile = join(dir.path, "source.ts");
    const ignoreFile = join(dir.path, "equivalents.txt");
    const twoValues =
      "export const first = maybe ?? 1;\nexport const second = other ?? 1;\n";
    await Deno.writeTextFile(sourceFile, twoValues);
    const mutants = generateMutants(twoValues, sourceFile, true).filter(
      (entry) => entry.operator === "??" && entry.newOperator === "||",
    );
    const [first, second] = mutants;
    if (!first || !second) throw new Error("Expected two nullish mutants");
    await Deno.writeTextFile(
      ignoreFile,
      `source.ts::${first.anchor} ?? → ||  audited:${shortHash(twoValues)} # killed\nsource.ts::${second.anchor} ?? → ||  audited:${shortHash(twoValues)} # kept\n`,
    );

    await auditEquivalentMutants(
      {
        ignoreFiles: [ignoreFile],
        root: dir.path,
        write: true,
      },
      deps([
        gate("lint", async (file) =>
          (await Deno.readTextFile(file)).startsWith(
            "export const first = maybe || 1",
          )
            ? 1
            : 0,
        ),
        gate("type-check", () => Promise.resolve(0)),
      ]),
    );

    expect(await Deno.readTextFile(ignoreFile)).toBe(
      `source.ts::${second.anchor} ?? → ||  audited:${shortHash(twoValues)} # kept\n`,
    );
    expect(await Deno.readTextFile(sourceFile)).toBe(twoValues);
  });

  it("restores source when a mutant gate fails", async () => {
    const state = await setup();
    using _dir = state.dir;
    let lintCalls = 0;

    await expect(
      auditSetup(state, [
        gate("lint", () => {
          lintCalls += 1;
          if (lintCalls > 1) throw new Error("lint crashed");
          return Promise.resolve(0);
        }),
        gate("type-check", () => Promise.resolve(0)),
      ]),
    ).rejects.toThrow("lint crashed");

    expect(await Deno.readTextFile(state.sourceFile)).toBe(source);
  });

  it("accepts an empty equivalent-mutant catalog", async () => {
    const state = await setup();
    using _dir = state.dir;
    await Deno.writeTextFile(state.ignoreFile, "");

    expect(await auditSetup(state)).toEqual(auditResult());
  });

  it("rejects malformed catalog entries", async () => {
    const state = await setup();
    using _dir = state.dir;
    await Deno.writeTextFile(state.ignoreFile, "not a mutant\n");

    await expect(auditSetup(state)).rejects.toThrow(
      "Malformed equivalent-mutant entry: not a mutant",
    );
  });

  it("rejects duplicate catalog entries", async () => {
    const state = await setup();
    using _dir = state.dir;
    await Deno.writeTextFile(state.ignoreFile, state.entry.repeat(2));

    await expect(auditSetup(state)).rejects.toThrow(
      "Duplicate equivalent-mutant entry",
    );
  });

  it("rejects an entry duplicated across two registry files", async () => {
    const state = await setup();
    using _dir = state.dir;
    const secondFile = join(state.dir.path, "second.txt");
    await Deno.writeTextFile(secondFile, state.entry);

    await expect(
      auditEquivalentMutants(
        {
          ignoreFiles: [state.ignoreFile, secondFile],
          root: state.dir.path,
          write: false,
        },
        deps([]),
      ),
    ).rejects.toThrow("Duplicate equivalent-mutant entry");
  });

  it("prunes a killed entry from its own registry file only", async () => {
    const state = await setup();
    using _dir = state.dir;
    // A second registry file whose entry survives the gates untouched.
    const secondSource = "export const other = second ?? 1;\n";
    const secondSourceFile = join(state.dir.path, "second-source.ts");
    await Deno.writeTextFile(secondSourceFile, secondSource);
    const kept = generateMutants(secondSource, secondSourceFile, true).find(
      (entry) => entry.operator === "??" && entry.newOperator === "||",
    );
    if (!kept) throw new Error("Expected nullish mutant");
    const secondFile = join(state.dir.path, "second.txt");
    const keptEntry = `second-source.ts::${kept.anchor} ?? → ||  audited:0000000 # kept\n`;
    await Deno.writeTextFile(secondFile, keptEntry);

    await auditEquivalentMutants(
      {
        ignoreFiles: [state.ignoreFile, secondFile],
        root: state.dir.path,
        write: true,
      },
      deps([
        // Kill only the first registry's mutant: the mutated text of
        // state.sourceFile fails lint, everything else passes.
        gate("lint", async (file) =>
          (await Deno.readTextFile(file)).startsWith(
            "export const value = maybe || 1",
          )
            ? 1
            : 0,
        ),
      ]),
    );

    expect(await Deno.readTextFile(state.ignoreFile)).toBe(
      "# kept comment\n\n",
    );
    expect(await Deno.readTextFile(secondFile)).toBe(keptEntry);
  });

  it("rejects absolute source paths", async () => {
    const state = await setup();
    using _dir = state.dir;
    await Deno.writeTextFile(
      state.ignoreFile,
      state.entry.replace("source.ts", state.sourceFile),
    );

    await expect(auditSetup(state)).rejects.toThrow(
      "Equivalent-mutant path must be relative",
    );
  });

  it("rejects source paths outside the project", async () => {
    const state = await setup();
    using _dir = state.dir;
    await Deno.writeTextFile(
      state.ignoreFile,
      state.entry.replace("source.ts", "../source.ts"),
    );

    await expect(auditSetup(state)).rejects.toThrow(
      "Equivalent-mutant path escapes the project",
    );
  });

  it("rejects an unclean source baseline", async () => {
    const state = await setup();
    using _dir = state.dir;

    await expect(
      auditSetup(state, [gate("lint", () => Promise.resolve(1))]),
    ).rejects.toThrow(`Unmutated ${state.sourceFile} does not pass lint.`);
  });

  it("reports a mutant killed by type-check", async () => {
    const state = await setup();
    using _dir = state.dir;
    let typeCheckCalls = 0;

    const result = await auditSetup(state, [
      gate("lint", () => Promise.resolve(0)),
      gate("type-check", () => Promise.resolve(typeCheckCalls++ === 0 ? 0 : 1)),
    ]);

    expect(result).toEqual(
      auditResult({ checked: 1, killedByTypeCheck: [state.entry.trimEnd()] }),
    );
  });

  it("refuses to overwrite a catalog changed during the audit", async () => {
    const state = await setup();
    using _dir = state.dir;
    let lintCalls = 0;

    await expect(
      auditSetup(
        state,
        [
          gate("lint", async () => {
            lintCalls += 1;
            if (lintCalls === 2) {
              await Deno.writeTextFile(state.ignoreFile, "# changed\n");
              return 1;
            }
            return 0;
          }),
          gate("type-check", () => Promise.resolve(0)),
        ],
        true,
      ),
    ).rejects.toThrow("changed while the isolated run was going");
    expect(await Deno.readTextFile(state.ignoreFile)).toBe("# changed\n");
    expect(await Deno.readTextFile(state.sourceFile)).toBe(source);
  });

  /** The caller must review a surviving record before it can renew it. */
  const setupWithStaleStamp = async (): Promise<
    AuditFixture & { stale: string }
  > => {
    const state = await setup();
    const stale = state.entry.replace(shortHash(source), "0000000");
    await Deno.writeTextFile(state.ignoreFile, `# kept comment\n\n${stale}`);
    return { ...state, stale };
  };

  it("reports the current location and reason for an unconfirmed survivor", async () => {
    const state = await setupWithStaleStamp();
    using _dir = state.dir;
    const result = await auditSetup(state);

    expect(result.retained).toBe(0);
    expect(
      result.unconfirmed.map(({ excerpt, location, reason, stamp }) => ({
        excerpt,
        location,
        reason,
        stamp,
      })),
    ).toEqual([
      {
        excerpt: source.trimEnd(),
        location: "source.ts:1:27",
        reason: "same fallback",
        stamp: `audited:${shortHash(source)}`,
      },
    ]);
    expect(await Deno.readTextFile(state.sourceFile)).toBe(source);
  });

  it("does not renew an unconfirmed survivor with --write", async () => {
    const state = await setupWithStaleStamp();
    using _dir = state.dir;

    const result = await auditEquivalentMutants(
      { ignoreFiles: [state.ignoreFile], root: state.dir.path, write: true },
      deps([gate("lint", () => Promise.resolve(0))]),
    );

    expect(result.unconfirmed.map((review) => review.reason)).toEqual([
      "same fallback",
    ]);
    expect(await Deno.readTextFile(state.ignoreFile)).toBe(
      `# kept comment\n\n${state.stale}`,
    );
  });

  it("propagates abort when a baseline gate exits non-zero after cancellation", async () => {
    const state = await setup();
    using _dir = state.dir;
    const controller = new AbortController();
    const abortReason = new Error("audit cancelled");

    await expect(
      auditEquivalentMutants(
        {
          ignoreFiles: [state.ignoreFile],
          root: state.dir.path,
          signal: controller.signal,
          write: false,
        },
        deps([
          gate("lint", () => {
            controller.abort(abortReason);
            return Promise.resolve(143);
          }),
        ]),
      ),
    ).rejects.toBe(abortReason);
  });

  it("stops before the next gate when a mutant gate exits after cancellation", async () => {
    const state = await setup();
    using _dir = state.dir;
    const controller = new AbortController();
    const abortReason = new Error("mutant gate cancelled");
    const lintCalls = stateCell(0);
    const typeCheckCalls = stateCell(0);

    await expect(
      auditEquivalentMutants(
        {
          ignoreFiles: [state.ignoreFile],
          root: state.dir.path,
          signal: controller.signal,
          write: false,
        },
        deps([
          gate("lint", () => {
            if (lintCalls.update((count) => count + 1) === 2) {
              controller.abort(abortReason);
            }
            return Promise.resolve(0);
          }),
          gate("type-check", () => {
            typeCheckCalls.update((count) => count + 1);
            return Promise.resolve(0);
          }),
        ]),
      ),
    ).rejects.toBe(abortReason);

    expect(typeCheckCalls.get()).toBe(1);
    expect(await Deno.readTextFile(state.sourceFile)).toBe(source);
  });

  it("preserves both gate and source-restore failures in an AggregateError", async () => {
    const state = await setup();
    using _dir = state.dir;
    const gateError = new Error("lint crashed");
    const restoreError = new Error("restore failed");
    const lintCalls = stateCell(0);
    const writeTextFile = Deno.writeTextFile;
    using _write = stub(Deno, "writeTextFile", ((
      ...args: Parameters<typeof Deno.writeTextFile>
    ) =>
      String(args[0]) === state.sourceFile && args[1] === source
        ? Promise.reject(restoreError)
        : writeTextFile(...args)) as typeof Deno.writeTextFile);

    const thrown = await auditSetup(state, [
      gate("lint", () => {
        if (lintCalls.update((count) => count + 1) > 1) {
          return Promise.reject(gateError);
        }
        return Promise.resolve(0);
      }),
    ]).catch((error: unknown) => error);

    expect(thrown).toBeInstanceOf(AggregateError);
    expect((thrown as AggregateError).errors).toEqual([
      gateError,
      restoreError,
    ]);
  });
});

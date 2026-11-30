import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import type { PerFileFinding, Registry } from "#scripts/check-runner.ts";
import {
  type KeyedCheck,
  keyedRatchet,
} from "#scripts/registry-ratchet/keyed.ts";
import { REGISTRIES } from "#scripts/registry-ratchet/registries.ts";
import { capturedCheckOutput } from "#test-utils/check-script.ts";

const finding = (rule: string, line: number): PerFileFinding => ({
  fix: "f",
  line,
  problem: `at ${line}`,
  rule,
});

/** One file `a.md` holding rule `r` at lines 1 and 2 and rule `s` at line 3. */
const A_MD = {
  file: "a.md",
  findings: [finding("r", 1), finding("r", 2), finding("s", 3)],
};

/** One file whose `r` and `s` rise while `x` falls from its record and `y`
 * holds. */
const RISEN_AND_FALLEN = {
  file: "a.md",
  findings: [
    finding("r", 1),
    finding("r", 2),
    finding("s", 3),
    finding("x", 5),
    finding("y", 7),
  ],
};

const CHECK: KeyedCheck<PerFileFinding> = {
  extra: [],
  files: [A_MD],
  keyOf: (one) => one.rule,
  name: "comment-ste",
  read: ["a.md"],
  recorded: [A_MD],
  whereOf: (file, one) => `${file}:${one.line}`,
};

describe("keyedRatchet", () => {
  const output = capturedCheckOutput();

  /** The lines the check reports for `scan` against `registry`. */
  const report = async (
    registry: Registry,
    check: KeyedCheck<PerFileFinding> = CHECK,
  ): Promise<string[]> => {
    output.lines.length = 0;
    await keyedRatchet(check).run(registry, output);
    return output.lines;
  };

  test("reports only the findings past their recorded count", async () => {
    // `r` was allowed one and seen twice: one excess finding reports. `s` was
    // never recorded, so it starts at zero. `x` fell from its record and `y`
    // held, so neither reports, even while another key rose.
    expect(
      await report(
        { "a.md": { r: 1, x: 2, y: 1 } },
        { ...CHECK, files: [RISEN_AND_FALLEN] },
      ),
    ).toEqual([
      "a.md:1 [r]: at 1 — f",
      "a.md:3 [s]: at 3 — f",
      `\n2 comment-language issue(s) found. See ${REGISTRIES["comment-ste"].guide}.`,
    ]);
    expect(await report({ "a.md": { r: 1, s: 1 } })).toEqual([
      "a.md:1 [r]: at 1 — f",
      `\n1 comment-language issue(s) found. See ${REGISTRIES["comment-ste"].guide}.`,
    ]);
  });

  test("is quiet for a held count and says so", async () => {
    expect(await report({ "a.md": { r: 2, s: 1 } })).toEqual([
      REGISTRIES["comment-ste"].success,
    ]);
  });

  test("asks for a fallen count to be recorded, naming what the file holds", async () => {
    expect((await report({ "a.md": { r: 2, s: 2 } }))[0]).toBe(
      "a.md [improved]: fewer findings than recorded (r: 2, s: 1) — run `deno task check:comment-ste --update` to record the step",
    );
    const cleared = await report(
      { "a.md": { r: 1 } },
      { ...CHECK, files: [{ file: "a.md", findings: [] }] },
    );
    expect(cleared[0]).toBe(
      "a.md [improved]: fewer findings than recorded (none) — run `deno task check:comment-ste --update` to record the step",
    );
  });

  test("adds the extra findings, then an entry for a file it does not read", async () => {
    expect(
      await report(
        { "a.md": { r: 2, s: 1 }, "gone.md": {} },
        { ...CHECK, extra: ["extra finding"] },
      ),
    ).toEqual([
      "extra finding",
      `gone.md [stale-entry]: entry names nothing the check reads (${REGISTRIES["comment-ste"].file}) — delete the entry`,
      `\n2 comment-language issue(s) found. See ${REGISTRIES["comment-ste"].guide}.`,
    ]);
  });

  test("records one entry per recorded file, one count per key", async () => {
    const ratchet = keyedRatchet({
      ...CHECK,
      recorded: [A_MD, { file: "clean.md", findings: [] }],
    });
    expect(await ratchet.fresh()).toEqual({
      "a.md": { r: 2, s: 1 },
      "clean.md": {},
    });
  });
});

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { reconcileUnreadFields } from "#scripts/unread-fields/reconcile.ts";
import { scanUnreadFields } from "#scripts/unread-fields/scan.ts";

const scanFixture = async (files: Record<string, string>) => {
  const root = await Deno.makeTempDir({ prefix: "unread-fields-tags-" });
  try {
    await Deno.mkdir(`${root}/src`, { recursive: true });
    await Deno.writeTextFile(`${root}/deno.json`, JSON.stringify({}));
    await Promise.all(
      Object.entries(files).map(([path, content]) =>
        Deno.writeTextFile(`${root}/${path}`, content),
      ),
    );
    return await scanUnreadFields(root);
  } finally {
    await Deno.remove(root, { recursive: true });
  }
};

describe("inline @unread-fields tags and in-checks", () => {
  it("reads root and nested member tags and covers their subtrees", async () => {
    const report = await scanFixture({
      "src/shapes.ts": `/**
 * Wire payload.
 *
 * @unread-fields external-output: jsonResponse serialises
 * the complete payload.
 */
export interface Payload {
  id: number;
  nested: { label: string };
}

/** Plain JSDoc with no tags. */
export interface PageState {
  title: string;
  /** @unread-fields dynamic-read: t interpolates both keys. */
  blocked: { available: number; needed: number } | null;
}
`,
      "src/use.ts": `import type { PageState } from "./shapes.ts";
export const render = (s: PageState) => [s.title, s.blocked];
`,
    });

    expect(report.invalidRules).toEqual([]);
    expect(reconcileUnreadFields(report)).toEqual([]);
  });

  it("reports missing colon, unknown kind, empty evidence, and misplaced tags", async () => {
    const report = await scanFixture({
      "src/bad.ts": `/** @unread-fields */
export interface MissingComment { a: number }

/** @unread-fields no-colon */
export interface NoColon { a: number }

/** @unread-fields guessed: not a mechanism */
export interface BadKind { a: number }

/** @unread-fields dynamic-read:   */
export interface EmptyEvidence { a: number }

/** @unread-fields external-output: not exported */
interface PrivateShape { a: number }

export const keepPrivate = (p: PrivateShape) => p.a;
`,
    });

    expect(report.invalidRules).toEqual([
      {
        file: "src/bad.ts",
        kind: "invalid rule",
        line: 1,
        message: 'Use "@unread-fields <kind>: <evidence>"',
      },
      {
        file: "src/bad.ts",
        kind: "invalid rule",
        line: 4,
        message: 'Use "@unread-fields <kind>: <evidence>"',
      },
      {
        file: "src/bad.ts",
        kind: "invalid rule",
        line: 7,
        message:
          'Unknown kind "guessed". Expected one of: dynamic-read, external-output, persisted-format, provider-input, schema-driven',
      },
      {
        file: "src/bad.ts",
        kind: "invalid rule",
        line: 10,
        message: "Tag must name the production evidence that the scan misses",
      },
      {
        file: "src/bad.ts",
        kind: "invalid rule",
        line: 13,
        message:
          "@unread-fields must sit on an exported shape or one of its fields",
      },
    ]);
  });

  it("counts literal in-operator checks as reads on objects and union arms", async () => {
    const report = await scanFixture({
      "src/shapes.ts": `export type Outcome = { noChange: true } | { error: string };
export interface Plain { flag: boolean; dead: boolean }
`,
      "src/use.ts": `import type { Outcome, Plain } from "./shapes.ts";
export const checkOutcome = (o: Outcome): boolean =>
  "noChange" in o || "missing" in o;
export const checkPlain = (p: Plain): boolean => "flag" in p;
`,
    });

    expect(
      report.findings.map((f) => `${f.owner}.${f.field}:${f.verdict}`),
    ).toEqual([
      "Outcome.noChange:read",
      "Outcome.error:never read",
      "Plain.flag:read",
      "Plain.dead:never read",
    ]);
  });
});

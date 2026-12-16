import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { stateCell } from "#scripts/fp.ts";
import {
  classifyRunAlone,
  collectTestFiles,
  mustRunAlone,
} from "#scripts/test-groups.ts";
import { withTempDir } from "#test-utils/files.ts";

describe("test-groups lexical scanning", () => {
  describe("blanked lexical spans", () => {
    it("ignores useSetting inside a regex literal", () => {
      expect(
        mustRunAlone('const re = /useSetting(x)/;\ndescribe("x", () => {});'),
      ).toBe(false);
    });

    it("does not let a quote inside a regex literal hide a module-level useSetting", () => {
      expect(
        mustRunAlone(
          'const re = /"/; useSetting({});\ndescribe("x", () => {});',
        ),
      ).toBe(true);
    });

    it("ignores global hooks inside block comments and template literals", () => {
      expect(
        mustRunAlone("/*\nbeforeEach(() => {});\n*/\ndescribe('x', () => {});"),
      ).toBe(false);
      expect(
        mustRunAlone(
          'const doc = `\nbeforeEach(() => {});\n`;\ndescribe("x", () => {});',
        ),
      ).toBe(false);
    });

    it("collectTestFiles handles regex literals when scanning test files", async () => {
      await withTempDir(
        async (root) => {
          await Deno.mkdir(`${root}/test`, { recursive: true });
          await Deno.writeTextFile(
            `${root}/test/regex-ok.test.ts`,
            'const re = /useSetting(x)/;\ndescribe("ok", () => {});\n',
          );
          expect(await collectTestFiles(root)).toEqual([
            `${root}/test/regex-ok.test.ts`,
          ]);

          await Deno.writeTextFile(
            `${root}/test/regex-bad.test.ts`,
            'const re = /"/;\nuseSetting({});\ndescribe("bad", () => {});\n',
          );
          await expect(collectTestFiles(root)).rejects.toThrow(
            "calls useSetting at the top level",
          );
        },
        { prefix: "tickets-test-groups-lex-" },
      );
    });
  });

  describe("arrow bodies and generics", () => {
    it("does not treat a generic closing angle bracket as an arrow body", () => {
      expect(
        mustRunAlone(
          'const cfg: Record<string, unknown> = useSetting({});\ndescribe("x", () => {});',
        ),
      ).toBe(true);
    });

    it("does not treat a greater-than comparison as an arrow body", () => {
      expect(
        mustRunAlone(
          'const cfg = count > 0 ? useSetting({}) : null;\ndescribe("x", () => {});',
        ),
      ).toBe(true);
    });

    it("does not keep arrow-body suppression past a braced arrow without a semicolon", () => {
      expect(
        mustRunAlone(
          'const fn = () => {}\nuseSetting({});\ndescribe("x", () => {});',
        ),
      ).toBe(true);
    });
  });

  describe("function bodies versus control-flow blocks", () => {
    it("recognises function bodies with return type annotations", () => {
      expect(
        mustRunAlone(
          'export function setup(): void { useSetting({}); }\ndescribe("x", () => {});',
        ),
      ).toBe(false);
      expect(
        mustRunAlone(
          'export async function setup(): Promise<Record<string, unknown>> { useSetting({}); }\ndescribe("x", () => {});',
        ),
      ).toBe(false);
      expect(
        mustRunAlone(
          'function setup<T>(): { ok: boolean } { useSetting({}); }\ndescribe("x", () => {});',
        ),
      ).toBe(false);
      expect(
        mustRunAlone(
          'function setup(): (x: number) => void { useSetting({}); }\ndescribe("x", () => {});',
        ),
      ).toBe(false);
      expect(
        mustRunAlone(
          'const setup = (a: number): void => { useSetting({}); };\ndescribe("x", () => {});',
        ),
      ).toBe(false);
    });

    it("flags module-level useSetting inside control-flow and bare blocks", () => {
      expect(mustRunAlone("if (enabled) { useSetting({}); }")).toBe(true);
      expect(mustRunAlone("for (const x of xs) { useSetting({}); }")).toBe(
        true,
      );
      expect(
        mustRunAlone("for await (const x of xs) { useSetting({}); }"),
      ).toBe(true);
      expect(mustRunAlone("while (enabled) { useSetting({}); }")).toBe(true);
      expect(mustRunAlone("switch (mode) { case 1: useSetting({}); }")).toBe(
        true,
      );
      expect(mustRunAlone("try {} catch (err) { useSetting({}); }")).toBe(true);
      expect(mustRunAlone("{ useSetting({}); }")).toBe(true);
      expect(
        mustRunAlone("const cfg = ok ? (a) : { tz: useSetting({}) };"),
      ).toBe(true);
      expect(
        mustRunAlone("const cfg = { a: ready && { tz: useSetting({}) } };"),
      ).toBe(true);
      expect(mustRunAlone(") { useSetting({}); }")).toBe(true);
    });
  });

  describe("classifyRunAlone", () => {
    it("bounds concurrent file reads to the file I/O limit", async () => {
      await withTempDir(
        async (root) => {
          const total = 40;
          const paths = Array.from(
            { length: total },
            (_, idx) => `${root}/suite-${idx}.test.ts`,
          );
          await Promise.all(
            paths.map((file) =>
              Deno.writeTextFile(file, 'describe("ok", () => {});\n'),
            ),
          );

          const baseRead = Deno.readTextFile.bind(Deno);
          const stats = stateCell({ active: 0, peak: 0 });
          using _readStub = stub(Deno, "readTextFile", async (file, opts) => {
            stats.update(({ active, peak }) => ({
              active: active + 1,
              peak: Math.max(peak, active + 1),
            }));
            try {
              await new Promise((done) => setTimeout(done, 15));
              return await baseRead(file, opts);
            } finally {
              stats.update((current) => ({
                ...current,
                active: current.active - 1,
              }));
            }
          });

          const classified = await classifyRunAlone(paths);
          expect(classified).toHaveLength(total);
          expect(classified.every((entry) => !entry.runsAlone)).toBe(true);
          expect(stats.get()).toEqual({ active: 0, peak: 32 });
        },
        { prefix: "tickets-test-groups-concurrency-" },
      );
    });
  });
});

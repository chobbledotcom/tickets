import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { parseModule, parseProgram } from "#scripts/parse-program.ts";

describe("parseProgram", () => {
  it("returns a complete module tree", () => {
    expect(
      parseProgram("sample.ts", "export const value = 1;").body,
    ).toHaveLength(1);
  });

  it("reuses the parsed module for consecutive identical inputs", () => {
    const source = "export const cached = 1;";
    const first = parseModule("cache.ts", source);
    expect(parseModule("cache.ts", source)).toBe(first);
    expect(parseModule("other.ts", source)).not.toBe(first);
    expect(parseModule("other.ts", "export const cached = 2;")).not.toBe(first);
  });

  it("rejects a recovered tree", () => {
    const source = 'import { value } from "./right.ts"; /* trailing note';

    expect(() => parseProgram("sample.ts", source)).toThrow(
      "sample.ts does not parse: Unterminated multiline comment",
    );
  });

  it("keeps spans on JavaScript string indices", () => {
    const source = "// caf\u00e9 \ud83d\ude00\nconst value = 1;";

    const declaration = parseProgram("sample.ts", source).body[0]!;
    expect(declaration.start).toBe(source.indexOf("const"));
    expect(declaration.end).toBe(source.indexOf(";") + 1);
    expect(source.slice(declaration.start, declaration.end)).toBe(
      "const value = 1;",
    );
  });
});

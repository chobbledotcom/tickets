import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { countJavaScriptAstNodes } from "#scripts/bench/bundle-composition/javascript-ast.ts";

describe("bundle JavaScript AST", () => {
  it("counts the syntax nodes the parser builds", () => {
    expect(countJavaScriptAstNodes("const answer = 1 + 2;")).toBe(7);
  });

  it("rejects invalid bundle JavaScript", () => {
    expect(() => countJavaScriptAstNodes("const =")).toThrow(
      "bundle.js does not parse: Unexpected token",
    );
  });
});

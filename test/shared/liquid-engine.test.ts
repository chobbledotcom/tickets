import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { createBaseLiquidEngine } from "#shared/liquid-engine.ts";

describe("createBaseLiquidEngine", () => {
  it("renders values through the currency filter", () => {
    const engine = createBaseLiquidEngine();
    expect(engine.parseAndRenderSync("{{ 2000 | currency }}")).toBe("£20");
  });

  it("renders values through the pluralize filter", () => {
    const engine = createBaseLiquidEngine();
    expect(
      engine.parseAndRenderSync('{{ 1 | pluralize: "ticket", "tickets" }}'),
    ).toBe("ticket");
    expect(
      engine.parseAndRenderSync('{{ 2 | pluralize: "ticket", "tickets" }}'),
    ).toBe("tickets");
  });

  it("rejects an unknown filter", () => {
    const engine = createBaseLiquidEngine();
    expect(() => engine.parseAndRenderSync("{{ 1 | nope }}")).toThrow();
  });

  it("renders a missing variable as empty", () => {
    const engine = createBaseLiquidEngine();
    expect(engine.parseAndRenderSync("a{{ missing }}b", {})).toBe("ab");
  });

  it("leaves interpolations unescaped by default", () => {
    const engine = createBaseLiquidEngine();
    expect(engine.parseAndRenderSync("{{ v }}", { v: '<b>"&"</b>' })).toBe(
      '<b>"&"</b>',
    );
  });

  it("escapes interpolations when output escaping is on", () => {
    const engine = createBaseLiquidEngine({ outputEscape: "escape" });
    expect(engine.parseAndRenderSync("{{ v }}", { v: '<b>"&"</b>' })).toBe(
      "&lt;b&gt;&#34;&amp;&#34;&lt;/b&gt;",
    );
  });

  it("an escaping engine has no raw filter to undo the escaping", () => {
    const engine = createBaseLiquidEngine({ outputEscape: "escape" });
    expect(() =>
      engine.parseAndRenderSync("{{ v | raw }}", { v: "<b>x</b>" }),
    ).toThrow();
  });

  it("keeps template markup intact while escaping values", () => {
    const engine = createBaseLiquidEngine({ outputEscape: "escape" });
    expect(
      engine.parseAndRenderSync("<strong>{{ v }}</strong>", { v: "<i>x</i>" }),
    ).toBe("<strong>&lt;i&gt;x&lt;/i&gt;</strong>");
  });
});

import { assert } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { flatText } from "#shared/flat-text.ts";

describe("flatText", () => {
  test("returns plain text unchanged", () => {
    expect(flatText("What is your T-shirt size?")).toBe(
      "What is your T-shirt size?",
    );
  });

  test("replaces a single newline with ' / '", () => {
    expect(flatText("Line 1\nLine 2")).toBe("Line 1 / Line 2");
  });

  test("replaces multiple newlines with ' / '", () => {
    expect(flatText("A\nB\nC")).toBe("A / B / C");
  });

  test("replaces Windows-style CRLF newlines", () => {
    expect(flatText("A\r\nB")).toBe("A / B");
  });

  test("preserves markdown syntax (does not render it)", () => {
    const result = flatText("**bold** and [link](https://x.com)");
    expect(result).toBe("**bold** and [link](https://x.com)");
  });

  test("flattens multi-line markdown to a single line", () => {
    const result = flatText("# Heading\n\nSome **bold** text");
    assert(!result.includes("\n"));
    expect(result).toBe("# Heading /  / Some **bold** text");
  });
});

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { escapeHtml } from "#jsx/escape-html.ts";

describe("escapeHtml", () => {
  it("escapes each character that is unsafe in markup", () => {
    expect(escapeHtml("&")).toBe("&amp;");
    expect(escapeHtml("<")).toBe("&lt;");
    expect(escapeHtml(">")).toBe("&gt;");
    expect(escapeHtml('"')).toBe("&quot;");
  });

  it("escapes the ampersand first, so an entity is not escaped twice", () => {
    expect(escapeHtml("<")).toBe("&lt;");
    expect(escapeHtml("&lt;")).toBe("&amp;lt;");
  });

  it("escapes every occurrence, not only the first", () => {
    expect(escapeHtml("a<b<c")).toBe("a&lt;b&lt;c");
  });

  it("takes a whole tag apart", () => {
    expect(escapeHtml('<a href="x">hi</a>')).toBe(
      "&lt;a href=&quot;x&quot;&gt;hi&lt;/a&gt;",
    );
  });

  it("leaves text with nothing to escape as it was", () => {
    expect(escapeHtml("plain text 'quoted'")).toBe("plain text 'quoted'");
  });

  it("leaves an empty string empty", () => {
    expect(escapeHtml("")).toBe("");
  });
});

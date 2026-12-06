import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { entryLines } from "#scripts/registry-lines.ts";

describe("entryLines", () => {
  it("keeps the lines that carry an entry", () => {
    expect(entryLines("one\ntwo")).toEqual(["one", "two"]);
  });

  it("strips the carriage return a CRLF checkout leaves on each line", () => {
    expect(entryLines("one\r\ntwo\r\n")).toEqual(["one", "two"]);
  });

  it("drops a blank line and a line of only spaces", () => {
    expect(entryLines("one\n\n   \ntwo")).toEqual(["one", "two"]);
  });

  it("drops a whole-line comment, indented or not", () => {
    expect(entryLines("# a heading\n  # indented\none")).toEqual(["one"]);
  });

  it("keeps a line whose entry is followed by a comment", () => {
    expect(entryLines("one  # why")).toEqual(["one  # why"]);
  });

  it("keeps the line exactly as written, indentation included", () => {
    expect(entryLines("  one  ")).toEqual(["  one  "]);
  });

  it("has nothing to say about empty text", () => {
    expect(entryLines("")).toEqual([]);
  });
});

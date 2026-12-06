import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { shapeOf } from "#scripts/typescript-lex.ts";
import { interpolated, template } from "./samples.ts";

describe("shapeOf", () => {
  it("gives two functions that differ only in names one shape", () => {
    expect(shapeOf("(a) => a.trim()")).toEqual(
      shapeOf("(value) => value.trim()"),
    );
  });

  it("gives two functions that differ in structure different shapes", () => {
    expect(shapeOf("(a) => a.trim()")).not.toEqual(
      shapeOf("(a) => a.trim().at(0)"),
    );
  });

  it("reduces a name to ID and keeps the words that carry meaning", () => {
    expect(shapeOf("return total")).toEqual(["return", "ID"]);
  });

  it("reduces every literal to one symbol per kind", () => {
    expect(shapeOf('["a", 12, `x`]')).toEqual([
      "[",
      "STR",
      ",",
      "NUM",
      ",",
      "STR",
      "]",
    ]);
  });

  it("reads a number written any way as one NUM", () => {
    expect(shapeOf("0x1f")).toEqual(["NUM"]);
    expect(shapeOf("1_0")).toEqual(["NUM"]);
    expect(shapeOf("1.5e3")).toEqual(["NUM"]);
  });

  it("keeps a quote that an escape protects inside the string", () => {
    expect(shapeOf('"a\\"b" + c')).toEqual(["STR", "+", "ID"]);
  });

  it("drops a comment, because a comment is not behaviour", () => {
    expect(shapeOf("a // note\n+ b")).toEqual(shapeOf("a + b"));
    expect(shapeOf("a /* note */ + b")).toEqual(shapeOf("a + b"));
  });

  it("drops a comment that runs to the end of the body", () => {
    expect(shapeOf("a // trailing")).toEqual(["ID"]);
    expect(shapeOf("a /* unclosed")).toEqual(["ID"]);
  });

  it("reads a slash at the very end as itself", () => {
    expect(shapeOf("a /")).toEqual(["ID", "/"]);
  });

  it("still reads a comment opening with a slash as a comment", () => {
    expect(shapeOf("/* gone */ value")).toEqual(["ID"]);
    expect(shapeOf("value // gone")).toEqual(["ID"]);
  });

  it("reads every spelling of one number as a single NUM", () => {
    for (const written of [
      "0x1f",
      "0XFF",
      "1_0",
      "1.5e3",
      "1e+3",
      "2E-4",
      "9n",
      ".5",
    ]) {
      expect(shapeOf(written)).toEqual(["NUM"]);
    }
  });

  it("gives two numbers written differently the same shape", () => {
    expect(shapeOf("1e+3")).toEqual(shapeOf("1000"));
    expect(shapeOf("0XFF")).toEqual(shapeOf("255"));
    expect(shapeOf(".5")).toEqual(shapeOf("0.5"));
  });

  it("leaves a member access off the end of a number", () => {
    expect(shapeOf("1.5._(2)")).toEqual(["NUM", ".", "ID", "(", "NUM", ")"]);
    expect(shapeOf("1.._()")).toEqual(["NUM", ".", "ID", "(", ")"]);
  });

  it("reads a member dot after a radix, exponent, or BigInt number", () => {
    expect(shapeOf("0x1.toString()")).toEqual(shapeOf("1..toString()"));
    expect(shapeOf("1e3.toString()")).toEqual(shapeOf("1..toString()"));
    expect(shapeOf("1n.toString()")).toEqual(shapeOf("1..toString()"));
    expect(shapeOf("0x1.toString()")).toEqual(["NUM", ".", "ID", "(", ")"]);
    expect(shapeOf("1.5.toFixed(2)")).toEqual([
      "NUM",
      ".",
      "ID",
      "(",
      "NUM",
      ")",
    ]);
  });

  it("keeps a dot that opens no number as punctuation", () => {
    expect(shapeOf("a.b")).toEqual(["ID", ".", "ID"]);
    expect(shapeOf("f(...a)")).toEqual(["ID", "(", ".", ".", ".", "ID", ")"]);
    expect(shapeOf(".")).toEqual(["."]);
  });

  it("keeps punctuation as written, so structure still separates", () => {
    expect(shapeOf("a?.b")).toEqual(["ID", "?", ".", "ID"]);
  });

  it("keeps an unterminated string from swallowing the rest twice", () => {
    expect(shapeOf('"a')).toEqual(["STR"]);
  });

  it("keeps the code inside a template's interpolation", () => {
    expect(shapeOf(template("a ", interpolated("b.c()"), " d"))).toEqual([
      "STR",
      "ID",
      ".",
      "ID",
      "(",
      ")",
    ]);
  });

  it("reads a template with no interpolation as one string", () => {
    expect(shapeOf(template("just text"))).toEqual(["STR"]);
  });

  it("reads every interpolation in one template", () => {
    expect(
      shapeOf(template(interpolated("a"), "-", interpolated("b"))),
    ).toEqual(["STR", "ID", "ID"]);
  });

  it("keeps a brace inside an interpolation from closing it early", () => {
    expect(shapeOf(template(interpolated(" {a: 1} ")))).toEqual([
      "STR",
      "{",
      "ID",
      ":",
      "NUM",
      "}",
    ]);
  });

  it("reads code inside a template nested in an interpolation", () => {
    expect(
      shapeOf(template(interpolated(template(interpolated("a.b()"))))),
    ).toEqual(["STR", "STR", "ID", ".", "ID", "(", ")"]);
  });

  it("leaves a quote inside an interpolation to close itself", () => {
    expect(shapeOf(template(interpolated(' f("}") ')))).toEqual([
      "STR",
      "ID",
      "(",
      "STR",
      ")",
    ]);
  });

  it("gives one shape to two templates that differ only in names", () => {
    expect(shapeOf(template("x ", interpolated("a.map(b)"), " y"))).toEqual(
      shapeOf(template("q ", interpolated("rows.map(fn)"), " z")),
    );
  });

  it("reads an escape inside a template without ending it", () => {
    expect(shapeOf(template("a\\`b ", interpolated("c")))).toEqual([
      "STR",
      "ID",
    ]);
  });

  it("reads an unterminated template without running past the body", () => {
    expect(shapeOf(`\`a ${interpolated("b")}`)).toEqual(["STR", "ID"]);
  });
});

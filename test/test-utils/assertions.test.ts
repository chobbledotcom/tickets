import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { inputNamed, tableRowContaining } from "#test-utils/assertions.ts";

describe("tableRowContaining", () => {
  it("rejects a table row without a closing tag", () => {
    expect(() => tableRowContaining("<tr><td>Open", "Missing")).toThrow(
      'No table row containing "Missing" found',
    );
  });

  it("rejects complete rows that do not contain the text", () => {
    expect(() =>
      tableRowContaining("<tr><td>Other</td></tr>", "Missing"),
    ).toThrow('No table row containing "Missing" found');
  });
});

describe("inputNamed", () => {
  it("hands back the one input tag with the given name", () => {
    expect(inputNamed('<p><input id="a" name="a" required></p>', "a")).toBe(
      '<input id="a" name="a" required>',
    );
  });

  it("rejects a page with no control of that name", () => {
    expect(() => inputNamed("<p>No boxes here</p>", "a")).toThrow(
      "No control named a on the page",
    );
  });

  it("hands back a textarea with the given name too", () => {
    expect(inputNamed('<textarea name="notes" required>', "notes")).toBe(
      '<textarea name="notes" required>',
    );
  });

  it("hands back a select with the given name too", () => {
    expect(inputNamed('<select name="kind">', "kind")).toBe(
      '<select name="kind">',
    );
  });

  it("rejects a control whose only name-like attribute is data-name", () => {
    expect(() => inputNamed('<input data-name="a">', "a")).toThrow(
      "No control named a on the page",
    );
  });

  it("rejects a longer tag that merely starts with a control name", () => {
    expect(() => inputNamed('<input-widget name="a">', "a")).toThrow(
      "No control named a on the page",
    );
  });
});

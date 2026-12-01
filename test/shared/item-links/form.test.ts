import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { FormParams } from "#shared/form-data.ts";
import { parseItemLinkTargets } from "#shared/item-links/form.ts";

const formOf = (values: readonly string[]): FormParams => {
  const form = new FormParams();
  for (const value of values) form.append("reviewItems", value);
  return form;
};

describe("item link form parsing", () => {
  test("reads every valid kind and id", () => {
    const form = formOf(["listing:2", "group:3", "page:4", "news:5"]);
    expect(parseItemLinkTargets(form, "reviewItems")).toEqual([
      { id: 2, kind: "listing" },
      { id: 3, kind: "group" },
      { id: 4, kind: "page" },
      { id: 5, kind: "news" },
    ]);
  });

  test("drops a value that names no known kind or no whole id", () => {
    const form = formOf(["attendee:2", "listing:0", "listing:", "group:3"]);
    expect(parseItemLinkTargets(form, "reviewItems")).toEqual([
      { id: 3, kind: "group" },
    ]);
  });

  test("reads no link from an absent field", () => {
    expect(parseItemLinkTargets(formOf([]), "reviewItems")).toEqual([]);
  });
});

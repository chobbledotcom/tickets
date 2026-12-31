import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { FormParams } from "#shared/forms/data.ts";
import { parseItemLinkTargets } from "#shared/item-links/form.ts";

const formOf = (values: readonly string[]): FormParams => {
  const form = new FormParams();
  for (const value of values) form.append("reviewItems", value);
  return form;
};

describe("item link form parsing", () => {
  it("reads every valid kind and id", () => {
    const form = formOf(["listing:2", "group:3", "page:4", "news:5"]);
    expect(parseItemLinkTargets(form, "reviewItems")).toEqual({
      ok: true,
      value: [
        { id: 2, kind: "listing" },
        { id: 3, kind: "group" },
        { id: 4, kind: "page" },
        { id: 5, kind: "news" },
      ],
    });
  });

  it("refuses any value that names no known kind, no whole id, or extra colons", () => {
    for (const raw of ["attendee:2", "listing:0", "listing:", "listing:1:2"]) {
      expect(
        parseItemLinkTargets(formOf([raw, "group:3"]), "reviewItems"),
      ).toEqual({ error: "Invalid item link target", ok: false });
    }
  });

  it("reads no link from an absent field", () => {
    expect(parseItemLinkTargets(formOf([]), "reviewItems")).toEqual({
      ok: true,
      value: [],
    });
  });
});

import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import {
  GROUP_QUERY_PARAM,
  groupBySlug,
  groupMenuHref,
  groupMenuLinks,
} from "#routes/public/group-menu.ts";

const entry = (name: string, slug: string) => ({ group: { name, slug } });

describe("public group menu", () => {
  test("names the group query parameter", () => {
    expect(GROUP_QUERY_PARAM).toBe("group");
  });

  test("builds a listings address for one group slug", () => {
    expect(groupMenuHref("summer-festival")).toBe(
      "/listings?group=summer-festival",
    );
  });

  test("links groups in name order", () => {
    const links = groupMenuLinks([
      entry("Zephyr", "zephyr"),
      entry("Weekend", "weekend"),
      entry("Festival", "festival"),
    ]);

    expect(links.map((link) => link.label).join(",")).toBe(
      "Festival,Weekend,Zephyr",
    );
    expect(links.map((link) => link.href).join(",")).toBe(
      "/listings?group=festival,/listings?group=weekend,/listings?group=zephyr",
    );
  });

  test("finds the group a raw slug names", () => {
    const weekend = entry("Weekend", "weekend");

    expect(
      groupBySlug([entry("Festival", "festival"), weekend], "weekend"),
    ).toBe(weekend);
  });

  test("treats a missing or unknown slug as no choice", () => {
    const groups = [entry("Weekend", "weekend")];

    expect(groupBySlug(groups, null)).toBeNull();
    expect(groupBySlug(groups, "")).toBeNull();
    expect(groupBySlug(groups, "missing")).toBeNull();
  });
});

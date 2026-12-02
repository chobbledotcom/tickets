import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { itemLinkTables, itemLinkTargets } from "#shared/item-links/target.ts";

describe("item link targets", () => {
  test("names the table each kind of record lives in", () => {
    expect(itemLinkTables).toEqual({
      group: "groups",
      listing: "listings",
      news: "news_posts",
      page: "site_pages",
    });
  });

  test("round-trips a stable key and refuses a foreign one", () => {
    const target = itemLinkTargets.of("listing")(12);
    const key = itemLinkTargets.key(target);
    expect(key).toBe("listing:12");
    expect(itemLinkTargets.fromKey(key)).toEqual(target);
    expect(() =>
      itemLinkTargets.fromKey("listing:not-a-number" as never),
    ).toThrow();
    expect(() => itemLinkTargets.fromKey("attendee:12" as never)).toThrow();
  });

  test("drops repeated targets and keeps the first of each", () => {
    const first = itemLinkTargets.of("listing")(3);
    const second = itemLinkTargets.of("group")(4);
    expect(itemLinkTargets.unique([first, second, { ...first }])).toEqual([
      first,
      second,
    ]);
  });
});

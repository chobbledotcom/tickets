import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import type { AttributeOption } from "#db/attributes.ts";
import type { ListingOption } from "#db/listings/catalog.ts";
import {
  attributeUsageGroups,
  optionUsageCounts,
} from "#routes/admin/settings/attribute-page-data.ts";

const option = (id: number, text: string): AttributeOption => ({
  attributeId: 1,
  id,
  sortOrder: id,
  text,
});

const listing = (id: number, name: string, active = true): ListingOption => ({
  active,
  id,
  name,
});

describe("attributeUsageGroups", () => {
  const easy = option(10, "Easy");
  const hard = option(11, "Hard");
  const listings = [
    listing(1, "Climbing"),
    listing(2, "Walking", false),
    listing(3, "Untagged"),
  ];

  const listingUsage = (
    options: AttributeOption[],
    entries: [number, number[]][],
  ) =>
    attributeUsageGroups(options, [
      { idsByOption: new Map(entries), kind: "listing", records: listings },
    ]);

  it("keeps only records that selected an option, in record id order", () => {
    const groups = listingUsage(
      [easy, hard],
      [
        [easy.id, [2, 1]],
        [hard.id, [2]],
      ],
    );

    expect(groups).toEqual([
      {
        kind: "listing",
        rows: [
          {
            active: true,
            id: 1,
            name: "Climbing",
            optionTexts: ["Easy"],
          },
          {
            active: false,
            id: 2,
            name: "Walking",
            optionTexts: ["Easy", "Hard"],
          },
        ],
      },
    ]);
  });

  it("scoped to a single option, only that option's records remain", () => {
    const groups = listingUsage(
      [hard],
      [
        [easy.id, [1]],
        [hard.id, [2]],
      ],
    );

    expect(groups).toEqual([
      {
        kind: "listing",
        rows: [
          {
            active: false,
            id: 2,
            name: "Walking",
            optionTexts: ["Hard"],
          },
        ],
      },
    ]);
  });

  it("returns no rows when no record selected any option", () => {
    expect(listingUsage([easy], [])).toEqual([{ kind: "listing", rows: [] }]);
  });
});

describe("optionUsageCounts", () => {
  it("sums the records behind each option id across kinds", () => {
    const counts = optionUsageCounts([
      {
        idsByOption: new Map([
          [10, [1, 2, 3]],
          [11, [7]],
        ]),
        kind: "listing",
        records: [],
      },
      {
        idsByOption: new Map([[10, [9]]]),
        kind: "stock_item",
        records: [],
      },
    ]);

    expect(counts).toEqual(
      new Map([
        [10, 4],
        [11, 1],
      ]),
    );
  });
});

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import type {
  AttributeOption,
  AttributeWithOptions,
  ListingAttributesById,
} from "#features/attributes/db.ts";
import {
  attributeFilterBarOptions,
  attributeFilterGroupsFor,
  attributeFilterParam,
  facetedAttributeFilterGroups,
  filterByAttributes,
  selectedAttributeFiltersFromRequest,
  selectedAttributeWords,
} from "#features/attributes/filter.ts";
import { testListingWithCount } from "#test-utils/factories.ts";

const option = (
  attributeId: number,
  id: number,
  text: string,
  sortOrder: number,
): AttributeOption => ({
  attributeId: attributeId,
  id,
  sortOrder: sortOrder,
  text,
});

const attribute = (
  id: number,
  name: string,
  sortOrder: number,
  options: AttributeOption[],
): AttributeWithOptions => ({
  id,
  name,
  options,
  scope: "listing",
  sortOrder: sortOrder,
});

const listingAttributes = (): ListingAttributesById => {
  const difficulty = attribute(1, "Difficulty", 2, [
    option(1, 12, "Hard", 2),
    option(1, 11, "Easy", 1),
  ]);
  const place = attribute(2, "Place", 1, [option(2, 21, "Studio", 1)]);
  return new Map([
    [101, [difficulty, place]],
    [102, [attribute(1, "Difficulty", 2, [option(1, 12, "Hard", 2)])]],
  ]);
};

describe("listing attribute filters", () => {
  it("uses a stable query parameter name per attribute", () => {
    expect(attributeFilterParam(42)).toBe("attribute_42");
  });

  it("builds filter groups from the listings currently being shown", () => {
    const filters = attributeFilterGroupsFor([102, 101], listingAttributes());

    expect(filters.map((filter) => filter.name)).toEqual([
      "Place",
      "Difficulty",
    ]);
    expect(filters[1]!.options.map((item) => item.text)).toEqual([
      "Easy",
      "Hard",
    ]);
  });

  it("builds no group from a record that selected no option", () => {
    const filters = attributeFilterGroupsFor([999, 102], listingAttributes());

    expect(
      filters.map((filter) => [
        filter.name,
        filter.options.map((item) => item.text),
      ]),
    ).toEqual([["Difficulty", ["Hard"]]]);
  });

  it("filters any kind of record by its id", () => {
    const records = [{ id: 101 }, { id: 102 }, { id: 103 }];

    expect(
      filterByAttributes(new Map([[2, 21]]), listingAttributes())(records),
    ).toEqual([{ id: 101 }]);
    expect(filterByAttributes(new Map(), listingAttributes())(records)).toEqual(
      records,
    );
  });

  it("uses ids to break attribute and option sort ties", () => {
    const filters = attributeFilterGroupsFor(
      [101],
      new Map([
        [
          101,
          [
            attribute(2, "Second", 1, [
              option(2, 22, "Later", 1),
              option(2, 21, "Earlier", 1),
            ]),
            attribute(1, "First", 1, [
              option(1, 12, "Later", 1),
              option(1, 11, "Earlier", 1),
            ]),
          ],
        ],
      ]),
    );

    expect(filters.map((filter) => filter.id)).toEqual([1, 2]);
    expect(filters[0]!.options.map((item) => item.id)).toEqual([11, 12]);
  });

  it("reads only valid selected options from the request", () => {
    const filters = attributeFilterGroupsFor([101], listingAttributes());
    const request = new Request(
      "http://localhost/admin?attribute_1=11&attribute_2=999&attribute_3=21",
    );

    expect([...selectedAttributeFiltersFromRequest(request, filters)]).toEqual([
      [1, 11],
    ]);
  });

  it("ignores missing and non-numeric selected option values", () => {
    const filters = attributeFilterGroupsFor([101], listingAttributes());
    const request = new Request("http://localhost/admin?attribute_1=abc");

    expect(selectedAttributeFiltersFromRequest(request, filters).size).toBe(0);
  });

  it("ignores a non-canonical attribute key on the listings reader", () => {
    const filters = attributeFilterGroupsFor([101], listingAttributes());
    const request = new Request("http://localhost/admin?attribute_01=11");

    // The listings reader keys by known group id, so a malformed key never
    // matches. The stock parser refuses the same key; see filter-parse tests.
    expect(selectedAttributeFiltersFromRequest(request, filters).size).toBe(0);
  });

  it("keeps listings matching every selected attribute option", () => {
    const a = testListingWithCount({ id: 101, name: "A" });
    const b = testListingWithCount({ id: 102, name: "B" });
    const c = testListingWithCount({ id: 103, name: "C" });

    const result = filterByAttributes(
      new Map([
        [1, 11],
        [2, 21],
      ]),
      listingAttributes(),
    )([a, b, c]);

    expect(result).toEqual([a]);
  });

  it("passes listings through when no attribute filters are selected", () => {
    const listings = [testListingWithCount({ id: 101 })];

    expect(filterByAttributes(new Map(), listingAttributes())(listings)).toBe(
      listings,
    );
  });

  it("computes faceted filter groups across multiple attributes and keeps active choices clearable", () => {
    const power = attribute(1, "Power", 1, [
      option(1, 10, "Mains", 1),
      option(1, 11, "Battery", 2),
    ]);
    const size = attribute(2, "Size", 2, [
      option(2, 20, "Small", 1),
      option(2, 21, "Large", 2),
    ]);
    const byRecord: ListingAttributesById = new Map([
      [
        1,
        [
          attribute(1, "Power", 1, [option(1, 10, "Mains", 1)]),
          attribute(2, "Size", 2, [option(2, 20, "Small", 1)]),
        ],
      ],
      [
        2,
        [
          attribute(1, "Power", 1, [option(1, 11, "Battery", 2)]),
          attribute(2, "Size", 2, [option(2, 21, "Large", 2)]),
        ],
      ],
    ]);

    expect(
      facetedAttributeFilterGroups([1, 2], new Map(), byRecord).map(
        (g) => g.id,
      ),
    ).toEqual([1, 2]);

    const facets = facetedAttributeFilterGroups(
      [1, 2],
      new Map([[1, 10]]),
      byRecord,
      [power, size],
    );
    expect(facets.map((g) => [g.name, g.options.map((o) => o.text)])).toEqual([
      ["Power", ["Mains", "Battery"]],
      ["Size", ["Small"]],
    ]);

    // When another filter leaves no attributed rows, a selected existing attribute
    // stays as a clearable bar while a deleted attribute id is omitted.
    const emptyCandidates = facetedAttributeFilterGroups(
      [3],
      new Map([
        [1, 10],
        [99, 999],
      ]),
      byRecord,
      [power, size],
    );
    expect(emptyCandidates).toEqual([{ ...power, options: [] }]);

    // A non-selected group with no matching options under another selection is omitted.
    const noSizeMatch = facetedAttributeFilterGroups(
      [1, 2],
      new Map([[1, 999]]),
      byRecord,
      [power, size],
    );
    expect(
      noSizeMatch.map((g) => [g.name, g.options.map((o) => o.text)]),
    ).toEqual([["Power", ["Mains", "Battery"]]]);

    expect(
      selectedAttributeWords(
        new Map([
          [1, 10],
          [99, 999],
        ]),
        [power, size],
        "Attribute filter",
      ),
    ).toEqual(["Power: Mains", "Attribute filter"]);
  });

  it("builds one option per group option, marking the active one", () => {
    const options = attributeFilterBarOptions(
      {
        id: 1,
        name: "A & B",
        options: [
          { id: 11, sortOrder: 1, text: "Easy <Hard>" },
          { id: 12, sortOrder: 2, text: "Hard" },
        ],
        sortOrder: 1,
      },
      new Map([[1, 12]]),
      (attributeId, optionId) =>
        optionId === null
          ? `/admin/?clear=${attributeId}`
          : `/admin/?attribute_${attributeId}=${optionId}`,
    );

    expect(options).toEqual([
      { active: false, href: "/admin/?clear=1", label: "All" },
      { active: false, href: "/admin/?attribute_1=11", label: "Easy <Hard>" },
      { active: true, href: "/admin/?attribute_1=12", label: "Hard" },
    ]);
  });
});

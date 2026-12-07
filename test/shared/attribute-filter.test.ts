import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import type {
  AttributeOption,
  AttributeWithOptions,
  ListingAttributesById,
} from "#db/attributes.ts";
import {
  attributeFilterGroupsFor,
  attributeFilterParam,
  filterByAttributes,
  selectedAttributeFiltersFromRequest,
} from "#shared/attribute-filter.ts";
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
});

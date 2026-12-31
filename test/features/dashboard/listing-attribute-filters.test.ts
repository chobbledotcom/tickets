import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  attributeFilterHref,
  emptyAttributeFilterView,
  typeFilterHref,
} from "#features/dashboard/listing-attribute-filters.ts";

describe("listing attribute filter template helpers", () => {
  it("creates an empty filter view", () => {
    const view = emptyAttributeFilterView();

    expect(view.activeAttributeFilters.size).toBe(0);
    expect(view.attributeFilters).toEqual([]);
    expect(view.attributesByListing.size).toBe(0);
  });

  it("keeps active attribute filters in type filter links", () => {
    const href = typeFilterHref("/admin/", {
      activeAttributes: new Map([[1, 11]]),
      groupId: null,
    });

    expect(href("daily")).toBe("/admin/?type=daily&attribute_1=11");
    expect(href("all")).toBe("/admin/?attribute_1=11");
  });

  it("adds and removes one attribute filter while keeping the type filter", () => {
    const href = attributeFilterHref("/admin/", {
      activeAttributes: new Map([[1, 11]]),
      groupId: null,
      type: "daily",
    });

    expect(href(2, 21)).toBe(
      "/admin/?type=daily&attribute_1=11&attribute_2=21",
    );
    expect(href(1, null)).toBe("/admin/?type=daily");
  });
});

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { ensureMessageGroups } from "#i18n";
import { MESSAGE_GROUPS } from "#locales/message-groups.generated.ts";
import {
  filterListingsByType,
  groupFilterOptions,
  groupIdFromRequest,
  intersectListingIds,
  isListingFilter,
  LISTING_FILTERS,
  type ListingFilter,
  listingCategory,
  listingFilterLabel,
  listingTypeFromRequest,
  readChosenId,
  typeFilterOptions,
} from "#shared/listing-filter.ts";
import type { ListingType } from "#types";

// The filter labels resolve through the catalog, so it must be loaded first.
await ensureMessageGroups(MESSAGE_GROUPS);

/** A minimal listing shape carrying only the two fields the categoriser reads. */
const listing = (
  purchaseOnly: boolean,
  listingType: ListingType,
): { purchaseOnly: boolean; listingType: ListingType } => ({
  listingType,
  purchaseOnly,
});

const requestForType = (type: string | null): Request =>
  new Request(
    type === null
      ? "http://localhost/admin/listings"
      : `http://localhost/admin/listings?type=${encodeURIComponent(type)}`,
  );

describe("LISTING_FILTERS", () => {
  it("lists all four filter values in canonical order", () => {
    expect(LISTING_FILTERS).toEqual([
      "all",
      "standard",
      "daily",
      "purchase-only",
    ]);
  });
});

describe("listingFilterLabel", () => {
  it("maps each filter value to its exact human label", () => {
    expect(listingFilterLabel("all")).toBe("All");
    expect(listingFilterLabel("standard")).toBe("Standard");
    expect(listingFilterLabel("daily")).toBe("Daily");
    expect(listingFilterLabel("purchase-only")).toBe("No check-in");
  });
});

describe("isListingFilter", () => {
  it("accepts each valid filter value", () => {
    for (const f of LISTING_FILTERS) {
      expect(isListingFilter(f)).toBe(true);
    }
  });

  it("rejects a non-filter string", () => {
    expect(isListingFilter("weekly")).toBe(false);
    expect(isListingFilter("")).toBe(false);
    expect(isListingFilter("ALL")).toBe(false);
  });

  it("rejects null", () => {
    expect(isListingFilter(null)).toBe(false);
  });
});

describe("listingTypeFromRequest", () => {
  it("returns the ?type= value when it is a valid filter", () => {
    expect(listingTypeFromRequest(requestForType("daily"))).toBe("daily");
    expect(listingTypeFromRequest(requestForType("standard"))).toBe("standard");
    expect(listingTypeFromRequest(requestForType("purchase-only"))).toBe(
      "purchase-only",
    );
    expect(listingTypeFromRequest(requestForType("all"))).toBe("all");
  });

  it("defaults to 'all' when ?type= is an unknown value", () => {
    expect(listingTypeFromRequest(requestForType("weekly"))).toBe("all");
  });

  it("defaults to 'all' when ?type= is absent", () => {
    expect(listingTypeFromRequest(requestForType(null))).toBe("all");
  });
});

describe("listingCategory", () => {
  it("is 'purchase-only' whenever purchase_only is set, regardless of type", () => {
    expect(listingCategory(listing(true, "standard"))).toBe("purchase-only");
    expect(listingCategory(listing(true, "daily"))).toBe("purchase-only");
  });

  it("is 'daily' for a non-purchase daily listing", () => {
    expect(listingCategory(listing(false, "daily"))).toBe("daily");
  });

  it("is 'standard' for a non-purchase standard listing", () => {
    expect(listingCategory(listing(false, "standard"))).toBe("standard");
  });
});

describe("filterListingsByType", () => {
  const listings = [
    listing(false, "standard"),
    listing(false, "daily"),
    listing(true, "standard"),
  ];

  it("'all' passes every listing through", () => {
    expect(filterListingsByType("all")(listings)).toEqual(listings);
  });

  it("'all' returns a fresh array, not the input reference", () => {
    const result = filterListingsByType("all")(listings);
    expect(result).not.toBe(listings);
  });

  it("'standard' keeps only non-purchase standard listings", () => {
    expect(filterListingsByType("standard")(listings)).toEqual([
      listing(false, "standard"),
    ]);
  });

  it("'daily' keeps only non-purchase daily listings", () => {
    expect(filterListingsByType("daily")(listings)).toEqual([
      listing(false, "daily"),
    ]);
  });

  it("'purchase-only' keeps only purchase-only listings", () => {
    expect(filterListingsByType("purchase-only")(listings)).toEqual([
      listing(true, "standard"),
    ]);
  });
});

describe("typeFilterOptions", () => {
  const href = (f: ListingFilter): string => `/admin/listings?type=${f}`;

  it("offers 'all' plus only the present categories, in canonical order", () => {
    expect(
      typeFilterOptions("all", ["daily", "standard"], href).map(
        (option) => option.label,
      ),
    ).toEqual(["All", "Standard", "Daily"]);
  });

  it("marks the active option and leaves the rest as links", () => {
    const options = typeFilterOptions("daily", ["standard", "daily"], href);
    expect(options.map((option) => option.active)).toEqual([
      false,
      false,
      true,
    ]);
    expect(options.map((option) => option.href)).toEqual([
      "/admin/listings?type=all",
      "/admin/listings?type=standard",
      "/admin/listings?type=daily",
    ]);
  });

  it("omits categories that are not present", () => {
    const options = typeFilterOptions("all", ["standard"], href);
    expect(options.map((option) => option.label)).toEqual(["All", "Standard"]);
  });

  it("does not duplicate 'All' when 'all' is itself passed in categories", () => {
    const options = typeFilterOptions("standard", ["all", "standard"], href);
    // The leading "all" option must appear exactly once, never echoed by the
    // categories list — this is what the `f !== "all"` guard protects.
    expect(
      options.filter((option) => option.href === "/admin/listings?type=all"),
    ).toHaveLength(1);
  });

  it("offers only 'All' when no categories are present", () => {
    expect(
      typeFilterOptions("all", [], href).map((option) => option.label),
    ).toEqual(["All"]);
  });

  it("labels 'purchase-only' from the catalog", () => {
    expect(
      typeFilterOptions("purchase-only", ["purchase-only"], href).map(
        (option) => option.label,
      ),
    ).toContain("No check-in");
  });
});

const GROUPS = [
  { id: 1, name: "Autumn fair" },
  { id: 2, name: "Weekend" },
];

const requestForGroup = (group: string | null): Request =>
  new Request(
    group === null
      ? "http://localhost/admin/listings"
      : `http://localhost/admin/listings?group=${encodeURIComponent(group)}`,
  );

describe("readChosenId", () => {
  it("keeps an id the page offers", () => {
    expect(readChosenId(GROUPS, "2")).toBe(2);
  });

  it("falls back to all groups for an unknown id", () => {
    expect(readChosenId(GROUPS, "999999")).toBe(null);
  });

  it("falls back to all groups for a malformed id", () => {
    expect(readChosenId(GROUPS, "2x")).toBe(null);
    expect(readChosenId(GROUPS, "-1")).toBe(null);
  });

  it("falls back to all groups when no address value is present", () => {
    expect(readChosenId(GROUPS, null)).toBe(null);
  });

  it("offers nothing when the site stores no groups", () => {
    expect(readChosenId([], "2")).toBe(null);
  });
});

describe("groupIdFromRequest", () => {
  it("reads the ?group= filter the pages share", () => {
    expect(groupIdFromRequest(requestForGroup("1"), GROUPS)).toBe(1);
  });

  it("answers all groups when the address names none", () => {
    expect(groupIdFromRequest(requestForGroup(null), GROUPS)).toBe(null);
  });

  it("answers all groups for a deleted group id", () => {
    expect(groupIdFromRequest(requestForGroup("7"), GROUPS)).toBe(null);
  });
});

describe("intersectListingIds", () => {
  const members = new Set([1, 2]);

  it("stays open when neither side restricts", () => {
    expect(intersectListingIds(null, null)).toBe(null);
  });

  it("keeps the member ids when only the group restricts", () => {
    expect(intersectListingIds(null, members)).toEqual([1, 2]);
  });

  it("keeps the chosen listings when only they restrict", () => {
    expect(intersectListingIds([3], null)).toEqual([3]);
  });

  it("keeps only the chosen listings inside the group", () => {
    expect(intersectListingIds([2, 3], members)).toEqual([2]);
  });

  it("keeps nothing when the chosen listings sit outside the group", () => {
    expect(intersectListingIds([3], new Set())).toEqual([]);
  });
});

describe("groupFilterOptions", () => {
  const href = (groupId: number | null): string =>
    groupId === null ? "/admin/listings" : `/admin/listings?group=${groupId}`;

  it("offers All groups plus one entry per stored group, by name", () => {
    expect(groupFilterOptions(null, GROUPS, href)).toEqual([
      { active: true, href: "/admin/listings", label: "All groups" },
      { active: false, href: "/admin/listings?group=1", label: "Autumn fair" },
      { active: false, href: "/admin/listings?group=2", label: "Weekend" },
    ]);
  });

  it("marks the active group and leaves the rest as links", () => {
    expect(
      groupFilterOptions(2, GROUPS, href).map((option) => option.active),
    ).toEqual([false, false, true]);
  });
});

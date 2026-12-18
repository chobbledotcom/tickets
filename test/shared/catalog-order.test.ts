import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import {
  groupSortKey,
  listingSortKey,
  sortByCatalogKey,
  sortGroups,
  sortWithCatalogKeys,
  visibleGroupMembers,
} from "#shared/catalog-order.ts";
import { testGroup, testListingWithCount } from "#test-utils/factories.ts";

describe("visibleGroupMembers", () => {
  const hidden = testListingWithCount({ hidden: true, id: 1, name: "Hidden" });
  const visible = testListingWithCount({
    hidden: false,
    id: 2,
    name: "Visible",
  });

  it("hides all members for a concealed package, prefers visible members otherwise, and falls back when every member is hidden", () => {
    const concealed = testGroup({
      hidePackageListings: true,
      isPackage: true,
    });
    const regular = testGroup({
      hidePackageListings: true,
      isPackage: false,
    });

    expect(visibleGroupMembers(concealed, [visible, hidden])).toEqual([]);
    expect(visibleGroupMembers(regular, [hidden, visible])).toEqual([visible]);
    expect(visibleGroupMembers(regular, [hidden])).toEqual([hidden]);
  });
});

describe("catalog-order", () => {
  it("interleaves undated, dated, and daily listings with groups using unified tiers", () => {
    using _time = new FakeTime("2026-06-01T10:00:00Z");
    const holidays = [
      {
        endDate: "2026-06-03",
        id: 1,
        name: "Break",
        startDate: "2026-06-01",
      },
    ];

    const undatedListing = testListingWithCount({
      date: "",
      id: 1,
      name: "Membership",
    });
    const undatedGroup = testGroup({ id: 10, name: "Alpha Club" });
    const undatedMember = testListingWithCount({
      date: "",
      id: 2,
      name: "Member Pass",
    });

    // Concealed package never leaks its dated member's date into Tier 1.
    const concealedPkg = testGroup({
      hidePackageListings: true,
      id: 11,
      isPackage: true,
      name: "Beta Mystery",
    });
    const concealedMember = testListingWithCount({
      date: "2026-09-01T18:00:00Z",
      id: 3,
      name: "Secret Gig",
      sortOrder: 5,
    });

    // Dated group holding both an undated add-on and a dated standard ticket sorts in Tier 1 by earliest date.
    const datedListingEarly = testListingWithCount({
      date: "2026-09-10T18:00:00Z",
      id: 4,
      name: "Early Gig",
    });
    const datedGroup = testGroup({ id: 12, name: "Folk Night" });
    const datedGroupEarly = testListingWithCount({
      date: "2026-09-18T19:30:00Z",
      id: 5,
      name: "Doors",
    });
    const datedGroupLate = testListingWithCount({
      date: "2026-09-18T21:00:00Z",
      id: 6,
      name: "Encore",
    });
    const datedGroupUndated = testListingWithCount({
      date: "",
      id: 7,
      name: "Programme",
    });
    const datedListingLate = testListingWithCount({
      date: "2026-09-20T18:00:00Z",
      id: 8,
      name: "Late Gig",
    });

    // Daily group vs daily listing (respecting holiday on 2026-06-01..03).
    const dailyGroup = testGroup({ id: 13, name: "Boat Hire" });
    const dailyGroupSoon = testListingWithCount({
      id: 9,
      listingType: "daily",
      minimumDaysBefore: 1,
      name: "Kayak",
    });
    const dailyGroupLater = testListingWithCount({
      id: 14,
      listingType: "daily",
      minimumDaysBefore: 10,
      name: "Canoe",
    });
    const dailyListing = testListingWithCount({
      id: 15,
      listingType: "daily",
      minimumDaysBefore: 5,
      name: "Bike Hire",
    });
    const unbookableDailyGroup = testGroup({ id: 16, name: "Closed Daily" });
    const unbookableDailyMember = testListingWithCount({
      bookableDays: [],
      id: 17,
      listingType: "daily",
      name: "No Days",
    });

    const ordered = sortWithCatalogKeys<string>([
      {
        item: "Unbookable Daily Group",
        key: groupSortKey(
          unbookableDailyGroup,
          [unbookableDailyMember],
          holidays,
        ),
      },
      {
        item: "Daily Listing",
        key: listingSortKey(dailyListing, holidays),
      },
      {
        item: "Daily Group",
        key: groupSortKey(
          dailyGroup,
          [dailyGroupLater, dailyGroupSoon],
          holidays,
        ),
      },
      {
        item: "Late Gig",
        key: listingSortKey(datedListingLate, holidays),
      },
      {
        item: "Folk Night",
        key: groupSortKey(
          datedGroup,
          [datedGroupLate, datedGroupUndated, datedGroupEarly],
          holidays,
        ),
      },
      {
        item: "Early Gig",
        key: listingSortKey(datedListingEarly, holidays),
      },
      {
        item: "Membership",
        key: listingSortKey(undatedListing, holidays),
      },
      {
        item: "Beta Mystery",
        key: groupSortKey(concealedPkg, [concealedMember], holidays),
      },
      {
        item: "Alpha Club",
        key: groupSortKey(undatedGroup, [undatedMember], holidays),
      },
    ]);

    expect(ordered).toEqual([
      "Alpha Club",
      "Beta Mystery",
      "Membership",
      "Early Gig",
      "Folk Night",
      "Late Gig",
      "Daily Group",
      "Daily Listing",
      "Unbookable Daily Group",
    ]);
  });

  it("uses the smallest member sortOrder for a group and breaks identical keys deterministically", () => {
    const first = testListingWithCount({
      id: 1,
      name: "First",
      sortOrder: 1,
    });
    const last = testListingWithCount({
      id: 2,
      name: "Last",
      sortOrder: 4,
    });
    const group = testGroup({ id: 20, name: "Middle Group" });
    const memberA = testListingWithCount({
      id: 3,
      name: "Member A",
      sortOrder: 5,
    });
    const memberB = testListingWithCount({
      id: 4,
      name: "Member B",
      sortOrder: 2,
    });

    const ordered = sortWithCatalogKeys<string>([
      { item: "Last", key: listingSortKey(last, []) },
      {
        item: "Middle Group",
        key: groupSortKey(group, [memberA, memberB], []),
      },
      { item: "First", key: listingSortKey(first, []) },
    ]);
    expect(ordered).toEqual(["First", "Middle Group", "Last"]);

    // Tiebreakers: identical sortOrder/tier/date/name -> group before listing, then id ASC.
    const dupGroupLow = groupSortKey(
      testGroup({ id: 2, name: "Same" }),
      [],
      [],
    );
    const dupGroupHigh = groupSortKey(
      testGroup({ id: 5, name: "Same" }),
      [],
      [],
    );
    const dupListingLow = listingSortKey(
      testListingWithCount({ id: 1, name: "Same" }),
      [],
    );
    const dupListingHigh = listingSortKey(
      testListingWithCount({ id: 9, name: "Same" }),
      [],
    );

    expect(
      sortByCatalogKey(
        [dupListingHigh, dupGroupHigh, dupListingLow, dupGroupLow],
        (key) => key,
      ).map((key) => `${key.kind}:${key.id}`),
    ).toEqual(["group:2", "group:5", "listing:1", "listing:9"]);
    expect(
      sortByCatalogKey([dupGroupLow, dupListingLow], (key) => key).map(
        (key) => key.kind,
      ),
    ).toEqual(["group", "listing"]);
    expect(
      sortByCatalogKey([dupListingLow, dupGroupLow], (key) => key).map(
        (key) => key.kind,
      ),
    ).toEqual(["group", "listing"]);
  });

  it("sorts groups via sortGroups using member dates and names", () => {
    const late = {
      group: testGroup({ id: 1, name: "Alpha Late" }),
      members: [testListingWithCount({ date: "2026-10-01T18:00:00Z", id: 1 })],
    };
    const early = {
      group: testGroup({ id: 2, name: "Zeta Early" }),
      members: [testListingWithCount({ date: "2026-08-01T18:00:00Z", id: 2 })],
    };
    expect(
      sortGroups([late, early], []).map(({ group }) => group.name),
    ).toEqual(["Zeta Early", "Alpha Late"]);
  });
});

/**
 * What an area shows of itself on a page. The table names a nav section and a
 * guide section for each area, and a page that names its route gets both.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  AREA_FACE,
  guideOf,
  navActiveOf,
  navEntryAtOrNull,
} from "#shared/admin-surface/faces.ts";
import { ADMIN_SURFACE } from "#shared/admin-surface.ts";

const sectionLandings = ADMIN_SURFACE.sections.map((section) => section.id);

/* jscpd:ignore-start -- static data, not code */
const MARKED = [
  ["attributeNew", "/admin/attributes/new"],
  ["questionNew", "/admin/questions/new"],
  ["logisticsNew", "/admin/logistics/new"],
  ["statusNew", "/admin/settings/statuses/new"],
  ["holidayNew", "/admin/holidays/new"],
  ["users", "/admin/users"],
  ["holidays", "/admin/holidays"],
  ["listingNew", "/admin/listing/new"],
  ["user", { section: "/admin/users" }],
  ["question", { section: "/admin/settings" }],
  ["invoiceNew", { section: "/admin/invoices" }],
  ["log", "/admin/log"],
  ["logout", "/admin/logout"],
  ["formatting", "/admin/formatting"],
] as const;

const NAV_ENTRIES = [
  ["/admin/listing/new", "listingNew"],
  ["/admin/users", "users"],
  ["/admin/attributes/new", "attributeNew"],
  ["/admin/questions/new", "questionNew"],
  ["/admin/logistics/new", "logisticsNew"],
  ["/admin/settings/statuses/new", "statusNew"],
  ["/admin/holidays/new", "holidayNew"],
  ["/admin/redirects/new", null],
  ["/admin/holidays/new/", null],
] as const;

const GUIDED = [
  ["holidays", "holidays"],
  ["sessions", "login"],
] as const;
/* jscpd:ignore-end */

describe("the face of each area", () => {
  it("names each area that the surface declares, and only those", () => {
    expect(Object.keys(AREA_FACE).toSorted()).toEqual(
      Object.keys(ADMIN_SURFACE.areas).toSorted(),
    );
  });

  it("puts an area in a section that the nav declares, or in none", () => {
    const outside = Object.entries(AREA_FACE).filter(
      ([, { section }]) =>
        section !== null && !sectionLandings.includes(section),
    );

    expect(outside).toEqual([]);
  });
});

/** Each key of the table, looked up, gives the value that the table names. */
const expectLookups = <Key extends string>(
  table: readonly (readonly [Key, unknown])[],
  lookup: (key: Key) => unknown,
): void => {
  expect(Object.fromEntries(table.map(([key]) => [key, lookup(key)]))).toEqual(
    Object.fromEntries(table),
  );
};

describe("what a route gives a page", () => {
  it("the nav marks a route that it links, and sits any other route within its section", () => {
    expectLookups(MARKED, navActiveOf);
  });

  it("the nav entry at a path and the guide of a route come from the table", () => {
    expectLookups(NAV_ENTRIES, navEntryAtOrNull);
    expectLookups(GUIDED, guideOf);
  });

  it("the guide is refused for an area that has none", () => {
    expect(() => guideOf("home")).toThrow(
      'Admin route "home" is in an area that has no guide section',
    );
  });
});

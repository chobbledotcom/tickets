import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import {
  catalogStemOf,
  deleteLabelKeyOf,
  nameLabelKeyOrNull,
} from "#shared/rest/record-catalog.ts";

const HOLIDAYS = {
  deleteDestination: "holidayDelete",
  list: "holidays",
} as const;
const NO_DELETE_PAGE = {
  deleteDestination: "externalSources",
  list: "externalSources",
} as const;

describe("the catalog stem of a record", () => {
  test("comes from the delete route of the record", () => {
    expect(catalogStemOf(HOLIDAYS)).toBe("holidays");
    expect(
      catalogStemOf({ deleteDestination: "sitePageDelete", list: "sitePages" }),
    ).toBe("site.pages");
  });

  test("builds the delete button key and the name box key", () => {
    expect(deleteLabelKeyOf(HOLIDAYS)).toBe("holidays.delete.submit");
    expect(nameLabelKeyOrNull(HOLIDAYS)).toBe("holidays.name_label");
  });

  test("is missing for a route that has no delete page", () => {
    expect(() => catalogStemOf(NO_DELETE_PAGE)).toThrow(
      "The delete route externalSources has no catalog stem",
    );
    expect(() => deleteLabelKeyOf(NO_DELETE_PAGE)).toThrow(
      "has no catalog stem",
    );
    expect(nameLabelKeyOrNull(NO_DELETE_PAGE)).toBeNull();
  });

  test("gives no name box key to a record that names no delete route", () => {
    expect(nameLabelKeyOrNull({ list: "holidays" })).toBeNull();
  });
});

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import { checkSeedDraft, type SeedProblem } from "#shared/seeds/blueprint.ts";
import {
  applyDraftCommand,
  draftRevision,
  emptyListingDraft,
  readSeedDraft,
  type SeedDraft,
} from "#shared/seeds/draft.ts";
import { exampleSeedDraft } from "#shared/seeds/example.ts";
import { MAX_SEED_LISTINGS } from "#shared/seeds/limits.ts";
import { previewOf } from "#shared/seeds/preview.ts";
import { customerQuantities } from "#shared/seeds/quantities.ts";
import { testFormParams } from "#test-utils/form-values.ts";
import { draftFormFields } from "#test-utils/seeds.ts";
import { MAX_DURATION_DAYS } from "#types";

const fields = (problems: readonly SeedProblem[]): string[] =>
  problems.map((problem) => problem.field);

const checked = (draft: SeedDraft) => {
  const result = checkSeedDraft(draft);
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  return result.blueprint;
};

const listingAt = (
  draft: SeedDraft,
  index: number,
  patch: Partial<SeedDraft["listings"][number]>,
): SeedDraft => ({
  ...draft,
  listings: draft.listings.map((listing, at) =>
    at === index ? { ...listing, ...patch } : listing,
  ),
});

it("the example draft is valid and previews its totals", () => {
  const blueprint = checked(exampleSeedDraft());
  const preview = previewOf(blueprint);
  expect(preview.totals).toEqual({ customers: 5, listings: 1 });
  expect(preview.listings[0]).toEqual({
    customers: 5,
    maxAttendees: 20,
    name: exampleSeedDraft().listings[0]!.name,
    type: "standard",
  });
});

it("names the row and field of every problem", () => {
  const result = checkSeedDraft(listingAt(exampleSeedDraft(), 0, { name: "" }));
  expect(result.ok).toBe(false);
  expect(result.ok ? [] : fields(result.problems)).toEqual(["listings.0.name"]);
});

it("refuses two listings with one name", () => {
  const draft = exampleSeedDraft();
  const withSecond = {
    listings: [
      ...draft.listings,
      { ...emptyListingDraft(), name: draft.listings[0]!.name },
    ],
  };
  const result = checkSeedDraft(withSecond);
  expect(result.ok).toBe(false);
  expect(result.ok ? [] : fields(result.problems)).toEqual(["listings.1.name"]);
});

it("refuses more customers than places", () => {
  const result = checkSeedDraft(
    listingAt(exampleSeedDraft(), 0, { customers: "21" }),
  );
  expect(result.ok).toBe(false);
  expect(result.ok ? [] : fields(result.problems)).toEqual([
    "listings.0.customers",
  ]);
});

it("refuses a daily listing with customers and no date", () => {
  const result = checkSeedDraft(
    listingAt(exampleSeedDraft(), 0, { date: "", listingType: "daily" }),
  );
  expect(result.ok).toBe(false);
  expect(result.ok ? [] : fields(result.problems)).toEqual(["listings.0.date"]);
});

it("splits customers over the places without passing the capacity", () => {
  expect(customerQuantities(0, 20)).toEqual([]);
  expect(customerQuantities(1, 1)).toEqual([1]);
  expect(customerQuantities(5, 20)).toEqual([4, 4, 4, 4, 4]);
  const quantities = customerQuantities(5, 6);
  expect(quantities).toEqual([2, 1, 1, 1, 1]);
  expect(quantities.reduce((total, n) => total + n, 0)).toBe(6);
});

it("gives no customer more than four places when places are plentiful", () => {
  expect(customerQuantities(1, 20)).toEqual([4]);
  expect(customerQuantities(5, 100)).toEqual([4, 4, 4, 4, 4]);
  expect(customerQuantities(2, 9)).toEqual([4, 4]);
  expect(customerQuantities(2, 8)).toEqual([4, 4]);
  expect(customerQuantities(2, 7)).toEqual([4, 3]);
});

it("adds and removes rows", () => {
  const added = applyDraftCommand(exampleSeedDraft(), "addListing", "");
  expect(added.listings).toHaveLength(2);
  const removed = applyDraftCommand(added, "removeListing", "0");
  expect(removed.listings).toHaveLength(1);
  expect(removed.listings[0]!.name).toBe("");
});

it("a changed row changes the draft revision", () => {
  const draft = exampleSeedDraft();
  expect(draftRevision(draft)).toBe(draftRevision(exampleSeedDraft()));
  expect(draftRevision(listingAt(draft, 0, { customers: "6" }))).not.toBe(
    draftRevision(draft),
  );
});

it("the form fields read back as the same draft", () => {
  const draft = {
    listings: [
      ...exampleSeedDraft().listings,
      { ...emptyListingDraft(), name: "Second listing" },
    ],
  };
  expect(readSeedDraft(testFormParams(draftFormFields(draft)))).toEqual(draft);
});

it("refuses a name longer than an input holds", () => {
  const result = checkSeedDraft(
    listingAt(exampleSeedDraft(), 0, {
      name: "n".repeat(MAX_INPUT_LENGTH + 1),
    }),
  );
  expect(result.ok ? [] : result.problems).toEqual([
    {
      field: "listings.0.name",
      key: "admin.seeds.error.too_long",
      params: { max: MAX_INPUT_LENGTH },
    },
  ]);
});

it("refuses places and customers that are not plain whole numbers in range", () => {
  const problemFields = (patch: Partial<SeedDraft["listings"][number]>) => {
    const result = checkSeedDraft(listingAt(exampleSeedDraft(), 0, patch));
    return result.ok ? [] : fields(result.problems);
  };
  expect(problemFields({ maxAttendees: "1e3" })).toEqual([
    "listings.0.maxAttendees",
  ]);
  expect(problemFields({ maxAttendees: "0" })).toEqual([
    "listings.0.maxAttendees",
  ]);
  expect(problemFields({ maxAttendees: "100001" })).toEqual([
    "listings.0.maxAttendees",
  ]);
  expect(problemFields({ customers: "-1" })).toEqual(["listings.0.customers"]);
  expect(problemFields({ customers: "" })).toEqual(["listings.0.customers"]);
});

it("adds no row at the limit", () => {
  const full: SeedDraft = {
    listings: Array.from({ length: MAX_SEED_LISTINGS }, emptyListingDraft),
  };
  expect(applyDraftCommand(full, "addListing", "")).toBe(full);
});

it("leaves the draft alone when a command names no row", () => {
  const draft = exampleSeedDraft();
  expect(applyDraftCommand(draft, "removeListing", "x")).toBe(draft);
  expect(applyDraftCommand(draft, "removeListing", "5")).toBe(draft);
  expect(applyDraftCommand(draft, "preview", "0")).toBe(draft);
});

it("reads only the rows that a numbered marker names", () => {
  const draft = exampleSeedDraft();
  const form = testFormParams({
    ...draftFormFields(draft),
    "listings.note": "1",
    "listings.x.present": "1",
  });
  expect(readSeedDraft(form)).toEqual(draft);
});

it("refuses a listing type, a date, and a day count that the site cannot hold", () => {
  const problemsFor = (patch: Partial<SeedDraft["listings"][number]>) => {
    const result = checkSeedDraft(listingAt(exampleSeedDraft(), 0, patch));
    return result.ok ? [] : result.problems;
  };
  expect(problemsFor({ listingType: "weekly" })).toEqual([
    { field: "listings.0.listingType", key: "fields.validation.listing_type" },
  ]);
  expect(problemsFor({ date: "2026-02-30" })).toEqual([
    { field: "listings.0.date", key: "admin.seeds.error.date" },
  ]);
  expect(problemsFor({ durationDays: "0" })).toEqual([
    {
      field: "listings.0.durationDays",
      key: "admin.seeds.error.duration",
      params: { max: MAX_DURATION_DAYS, min: 1 },
    },
  ]);
});

it("accepts a daily listing with a date, or with no customers", () => {
  const daily = { listingType: "daily" };
  expect(
    checked(listingAt(exampleSeedDraft(), 0, { ...daily, date: "2026-12-20" }))
      .listings[0]!.date,
  ).toBe("2026-12-20");
  expect(
    checked(listingAt(exampleSeedDraft(), 0, { ...daily, customers: "0" }))
      .listings[0]!.listingType,
  ).toBe("daily");
});

it("reads a ticked box back as on", () => {
  const draft = listingAt(exampleSeedDraft(), 0, { customisableDays: true });
  expect(readSeedDraft(testFormParams(draftFormFields(draft)))).toEqual(draft);
});

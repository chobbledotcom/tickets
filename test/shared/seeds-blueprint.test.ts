import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import { checkSeedDraft, type SeedProblem } from "#shared/seeds/blueprint.ts";
import {
  applyDraftCommand,
  draftRevision,
  emptyGroupDraft,
  emptyListingDraft,
  readSeedDraft,
  type SeedDraft,
} from "#shared/seeds/draft.ts";
import { exampleSeedDraft } from "#shared/seeds/example.ts";
import { MAX_SEED_GROUPS, MAX_SEED_LISTINGS } from "#shared/seeds/limits.ts";
import { previewOf } from "#shared/seeds/preview.ts";
import { customerQuantities } from "#shared/seeds/quantities.ts";
import { testFormParams } from "#test-utils/form-values.ts";
import {
  blueprintOf,
  draftFormFields,
  seedProblems,
} from "#test-utils/seeds.ts";
import { MAX_DURATION_DAYS } from "#types";

const TODAY = "2026-12-07";

const fields = (problems: readonly SeedProblem[]): string[] =>
  problems.map((problem) => problem.field);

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

const groupAt = (
  draft: SeedDraft,
  index: number,
  patch: Partial<SeedDraft["groups"][number]>,
): SeedDraft => ({
  ...draft,
  groups: draft.groups.map((group, at) =>
    at === index ? { ...group, ...patch } : group,
  ),
});

it("the example draft is valid and previews its totals", () => {
  const blueprint = blueprintOf(exampleSeedDraft(TODAY));
  const preview = previewOf(blueprint);
  expect(preview.totals).toEqual({
    customers: 5,
    groups: 1,
    listings: 1,
    reviews: 1,
  });
  expect(preview.listings[0]).toEqual({
    customers: 5,
    groups: [preview.groups[0]!.name],
    maxAttendees: 20,
    name: exampleSeedDraft(TODAY).listings[0]!.name,
    type: "standard",
  });
  expect(preview.groups[0]!.members).toEqual([preview.listings[0]!.name]);
});

it("names the row and field of every problem", () => {
  const result = checkSeedDraft(
    listingAt(exampleSeedDraft(TODAY), 0, { name: "" }),
  );
  expect(result.ok).toBe(false);
  expect(result.ok ? [] : fields(result.problems)).toEqual(["listings.0.name"]);
});

it("refuses two listings with one name", () => {
  const draft = exampleSeedDraft(TODAY);
  const withSecond = {
    groups: draft.groups,
    listings: [
      ...draft.listings,
      { ...emptyListingDraft(), name: draft.listings[0]!.name },
    ],
    reviews: [],
  };
  const result = checkSeedDraft(withSecond);
  expect(result.ok).toBe(false);
  expect(result.ok ? [] : fields(result.problems)).toEqual(["listings.1.name"]);
});

it("refuses more customers than places", () => {
  const result = checkSeedDraft(
    listingAt(exampleSeedDraft(TODAY), 0, { customers: "21" }),
  );
  expect(result.ok).toBe(false);
  expect(result.ok ? [] : fields(result.problems)).toEqual([
    "listings.0.customers",
  ]);
});

it("refuses a daily listing with customers and no date", () => {
  const result = checkSeedDraft(
    listingAt(exampleSeedDraft(TODAY), 0, { date: "", listingType: "daily" }),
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
  const added = applyDraftCommand(
    exampleSeedDraft(TODAY),
    "addListing",
    "",
    TODAY,
  );
  expect(added.listings).toHaveLength(2);
  const removed = applyDraftCommand(added, "removeListing", "0", TODAY);
  expect(removed.listings).toHaveLength(1);
  expect(removed.listings[0]!.name).toBe("");
});

it("a changed row changes the draft revision", () => {
  const draft = exampleSeedDraft(TODAY);
  expect(draftRevision(draft)).toBe(draftRevision(exampleSeedDraft(TODAY)));
  expect(draftRevision(listingAt(draft, 0, { customers: "6" }))).not.toBe(
    draftRevision(draft),
  );
});

it("the form fields read back as the same draft", () => {
  const draft = {
    ...exampleSeedDraft(TODAY),
    listings: [
      ...exampleSeedDraft(TODAY).listings,
      { ...emptyListingDraft(), name: "Second listing" },
    ],
  };
  expect(readSeedDraft(testFormParams(draftFormFields(draft)))).toEqual(draft);
});

it("refuses a name longer than an input holds", () => {
  const result = checkSeedDraft(
    listingAt(exampleSeedDraft(TODAY), 0, {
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
    const result = checkSeedDraft(listingAt(exampleSeedDraft(TODAY), 0, patch));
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
    groups: [],
    listings: Array.from({ length: MAX_SEED_LISTINGS }, emptyListingDraft),
    reviews: [],
  };
  expect(applyDraftCommand(full, "addListing", "", TODAY)).toBe(full);
  const fullGroups: SeedDraft = {
    groups: Array.from({ length: MAX_SEED_GROUPS }, emptyGroupDraft),
    listings: [],
    reviews: [],
  };
  expect(applyDraftCommand(fullGroups, "addGroup", "", TODAY)).toBe(fullGroups);
});

it("leaves the draft alone when a command names no row", () => {
  const draft = exampleSeedDraft(TODAY);
  expect(applyDraftCommand(draft, "removeListing", "x", TODAY)).toBe(draft);
  expect(applyDraftCommand(draft, "removeListing", "5", TODAY)).toBe(draft);
  expect(applyDraftCommand(draft, "preview", "0", TODAY)).toBe(draft);
});

it("reads only the rows that a numbered marker names", () => {
  const draft = exampleSeedDraft(TODAY);
  const form = testFormParams({
    ...draftFormFields(draft),
    "listings.note": "1",
    "listings.x.present": "1",
  });
  expect(readSeedDraft(form)).toEqual(draft);
});

it("refuses a listing type, a date, and a day count that the site cannot hold", () => {
  const problemsFor = (patch: Partial<SeedDraft["listings"][number]>) => {
    const result = checkSeedDraft(listingAt(exampleSeedDraft(TODAY), 0, patch));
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
    blueprintOf(
      listingAt(exampleSeedDraft(TODAY), 0, { ...daily, date: "2026-12-20" }),
    ).listings[0]!.date,
  ).toBe("2026-12-20");
  expect(
    blueprintOf(
      listingAt(exampleSeedDraft(TODAY), 0, { ...daily, customers: "0" }),
    ).listings[0]!.listingType,
  ).toBe("daily");
});

it("reads a ticked box back as on", () => {
  const draft = listingAt(exampleSeedDraft(TODAY), 0, {
    customisableDays: true,
  });
  expect(readSeedDraft(testFormParams(draftFormFields(draft)))).toEqual(draft);
});

/** The example draft with a second listing, and both listings in the group. */
const groupOfTwo = (
  second: Partial<SeedDraft["listings"][number]>,
): SeedDraft => {
  const draft = exampleSeedDraft(TODAY);
  return groupAt(
    {
      ...draft,
      listings: [
        ...draft.listings,
        { ...emptyListingDraft(), name: "Second listing", ...second },
      ],
    },
    0,
    { members: [0, 1] },
  );
};

it("accepts a group of listings that share their settings", () => {
  const blueprint = blueprintOf(groupOfTwo({}));
  expect(blueprint.groups[0]!.members).toEqual([0, 1]);
  expect(previewOf(blueprint).groups[0]!.members).toEqual([
    blueprint.listings[0]!.name,
    "Second listing",
  ]);
});

it("refuses a group whose listings have different listing types", () => {
  const draft = groupOfTwo({ listingType: "daily" });
  expect(seedProblems(draft)).toEqual([
    {
      field: "groups.0.members",
      key: "admin.seeds.error.group_type",
      params: { group: draft.groups[0]!.name },
    },
  ]);
});

it("refuses a group where only some listings let customers choose the days", () => {
  const draft = groupOfTwo({ customisableDays: true });
  expect(seedProblems(draft)).toEqual([
    {
      field: "groups.0.members",
      key: "admin.seeds.error.group_days",
      params: { group: draft.groups[0]!.name },
    },
  ]);
});

it("refuses a group member that names no listing", () => {
  expect(
    seedProblems(groupAt(exampleSeedDraft(TODAY), 0, { members: [0, 99] })),
  ).toEqual([
    { field: "groups.0.members", key: "admin.seeds.error.link_missing" },
  ]);
});

it("refuses a group with no name, and trims the name it keeps", () => {
  expect(
    seedProblems(groupAt(exampleSeedDraft(TODAY), 0, { name: " " })),
  ).toEqual([{ field: "groups.0.name", key: "admin.seeds.error.group_name" }]);
  const kept = blueprintOf(
    groupAt(exampleSeedDraft(TODAY), 0, { name: " Tours " }),
  );
  expect(kept.groups[0]!.name).toBe("Tours");
});

it("refuses a group with the name of a listing", () => {
  const draft = exampleSeedDraft(TODAY);
  const name = draft.listings[0]!.name;
  expect(seedProblems(groupAt(draft, 0, { name }))).toEqual([
    {
      field: "groups.0.name",
      key: "admin.seeds.error.name_taken",
      params: { name },
    },
  ]);
});

it("adds and removes group rows", () => {
  const added = applyDraftCommand(
    exampleSeedDraft(TODAY),
    "addGroup",
    "",
    TODAY,
  );
  expect(added.groups[1]).toEqual(emptyGroupDraft());
  expect(added.listings).toEqual(exampleSeedDraft(TODAY).listings);
  const removed = applyDraftCommand(added, "removeGroup", "0", TODAY);
  expect(removed.groups).toEqual([emptyGroupDraft()]);
  expect(applyDraftCommand(removed, "removeGroup", "1", TODAY)).toBe(removed);
});

it("keeps each group on its listings when a listing row leaves", () => {
  const draft = groupAt(
    {
      ...exampleSeedDraft(TODAY),
      listings: ["One", "Two", "Three"].map((name) => ({
        ...emptyListingDraft(),
        name,
      })),
    },
    0,
    { members: [0, 1, 2] },
  );
  const removed = applyDraftCommand(draft, "removeListing", "1", TODAY);
  expect(removed.listings.map((listing) => listing.name)).toEqual([
    "One",
    "Three",
  ]);
  expect(removed.groups[0]!.members).toEqual([0, 1]);
});

it("reads the ticked boxes and the listings of a group", () => {
  const draft = groupAt(groupOfTwo({}), 0, { hidden: true, isPackage: true });
  expect(readSeedDraft(testFormParams(draftFormFields(draft)))).toEqual(draft);
  const form = testFormParams({
    ...draftFormFields(draft),
    "groups.0.members": ["1", "1", "x", "-1", "0"],
  });
  expect(readSeedDraft(form).groups[0]!.members).toEqual([1, 0]);
});

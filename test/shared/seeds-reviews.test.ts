import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  applyDraftCommand,
  emptyGroupDraft,
  emptyListingDraft,
  emptyReviewDraft,
  readSeedDraft,
  type SeedDraft,
} from "#shared/seeds/draft.ts";
import { exampleSeedDraft } from "#shared/seeds/example.ts";
import { MAX_SEED_REVIEWS } from "#shared/seeds/limits.ts";
import { previewOf } from "#shared/seeds/preview.ts";
import { testFormParams } from "#test-utils/form-values.ts";
import {
  blueprintOf,
  draftFormFields,
  reviewAt,
  seedProblems,
} from "#test-utils/seeds.ts";

const TODAY = "2026-12-07";

/** Three listings, two groups, and one review about the last of each. */
const linkedDraft = (): SeedDraft => {
  const draft = exampleSeedDraft(TODAY);
  return reviewAt(
    {
      ...draft,
      groups: ["First group", "Second group"].map((name) => ({
        ...emptyGroupDraft(),
        name,
      })),
      listings: ["One", "Two", "Three"].map((name) => ({
        ...emptyListingDraft(),
        name,
      })),
    },
    0,
    { groups: [1], listings: [0, 2] },
  );
};

it("the example review is about the example listing and its group", () => {
  const draft = exampleSeedDraft(TODAY);
  const blueprint = blueprintOf(draft);
  expect(blueprint.reviews).toEqual([
    {
      date: TODAY,
      groups: [0],
      items: null,
      listings: [0],
      name: draft.reviews[0]!.name,
      rating: 5,
      text: draft.reviews[0]!.text,
      url: null,
    },
  ]);
  expect(previewOf(blueprint).reviews).toEqual([
    {
      about: [
        { kind: "listings", name: draft.listings[0]!.name },
        { kind: "groups", name: draft.groups[0]!.name },
      ],
      name: draft.reviews[0]!.name,
      rating: 5,
    },
  ]);
});

it("keeps a review with no rating and trims its web address", () => {
  const review = blueprintOf(
    reviewAt(exampleSeedDraft(TODAY), 0, {
      rating: " ",
      url: " https://example.com/review ",
    }),
  ).reviews[0]!;
  expect(review.rating).toBe(null);
  expect(review.url).toBe("https://example.com/review");
});

it("names the field that the review rule refuses", () => {
  const problemFor = (patch: Partial<SeedDraft["reviews"][number]>) =>
    seedProblems(reviewAt(exampleSeedDraft(TODAY), 0, patch));
  expect(problemFor({ name: " " })).toEqual([
    { field: "reviews.0.name", key: "reviews.error.name_required" },
  ]);
  expect(problemFor({ text: "" })).toEqual([
    { field: "reviews.0.text", key: "reviews.error.text_required" },
  ]);
  expect(problemFor({ date: "2026-02-30" })).toEqual([
    { field: "reviews.0.date", key: "reviews.error.date_invalid" },
  ]);
  expect(problemFor({ url: "example.com" })).toEqual([
    { field: "reviews.0.url", key: "reviews.error.url_invalid" },
  ]);
  for (const rating of ["0", "6", "4.5", "five"]) {
    expect(problemFor({ rating })).toEqual([
      { field: "reviews.0.rating", key: "reviews.error.rating_invalid" },
    ]);
  }
});

it("refuses a review link that names no row", () => {
  const draft = exampleSeedDraft(TODAY);
  expect(seedProblems(reviewAt(draft, 0, { listings: [0, 9] }))).toEqual([
    { field: "reviews.0.listings", key: "admin.seeds.error.link_missing" },
  ]);
  expect(seedProblems(reviewAt(draft, 0, { groups: [1] }))).toEqual([
    { field: "reviews.0.groups", key: "admin.seeds.error.link_missing" },
  ]);
});

it("refuses a second review with the same web address", () => {
  const draft = exampleSeedDraft(TODAY);
  const twice = (first: string, second: string): SeedDraft => ({
    ...draft,
    reviews: [first, second].map((url) => ({ ...draft.reviews[0]!, url })),
  });
  expect(
    seedProblems(twice("https://example.com/a", "https://example.com/a")),
  ).toEqual([{ field: "reviews.1.url", key: "reviews.error.url_taken" }]);
  expect(
    seedProblems(twice("https://example.com/a", "https://example.com/b")),
  ).toEqual([]);
  expect(seedProblems(twice("", ""))).toEqual([]);
});

it("adds a review row that starts on today, up to the limit", () => {
  const added = applyDraftCommand(
    exampleSeedDraft("2026-01-01"),
    "addReview",
    "",
    TODAY,
  );
  expect(added.reviews[1]).toEqual(emptyReviewDraft(TODAY));
  expect(added.reviews[1]!.date).toBe(TODAY);
  const full: SeedDraft = {
    groups: [],
    listings: [],
    reviews: Array.from({ length: MAX_SEED_REVIEWS }, () =>
      emptyReviewDraft(TODAY),
    ),
  };
  expect(applyDraftCommand(full, "addReview", "", TODAY)).toBe(full);
});

it("removes a review row and leaves the other rows alone", () => {
  const draft = linkedDraft();
  const removed = applyDraftCommand(draft, "removeReview", "0", TODAY);
  expect(removed).toEqual({ ...draft, reviews: [] });
  expect(applyDraftCommand(draft, "removeReview", "1", TODAY)).toBe(draft);
});

it("keeps each review on its rows when a listing or a group row leaves", () => {
  const draft = linkedDraft();
  const lessListing = applyDraftCommand(draft, "removeListing", "0", TODAY);
  expect(lessListing.reviews[0]!.listings).toEqual([1]);
  expect(lessListing.reviews[0]!.groups).toEqual([1]);
  expect(lessListing.groups).toEqual(draft.groups);
  const lessGroup = applyDraftCommand(draft, "removeGroup", "0", TODAY);
  expect(lessGroup.reviews[0]!.groups).toEqual([0]);
  expect(lessGroup.reviews[0]!.listings).toEqual([0, 2]);
  expect(lessGroup.listings).toEqual(draft.listings);
  expect(lessGroup.groups.map((group) => group.name)).toEqual(["Second group"]);
});

it("reads the links of a review back from the form", () => {
  const draft = linkedDraft();
  expect(readSeedDraft(testFormParams(draftFormFields(draft)))).toEqual(draft);
});

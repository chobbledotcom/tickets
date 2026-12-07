// effects: pure
/** The validated example-data blueprint: what the page will create. */

import { compact, unique } from "#fp";
import { MAX_INPUT_LENGTH, MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import {
  REVIEW_ERROR_KEYS,
  type ReviewInput,
  type ReviewRuleError,
  reviewRule,
} from "#shared/reviews/rule.ts";
import {
  draftField,
  type GroupDraft,
  type ListingDraft,
  type ReviewDraft,
  type SeedDraft,
} from "#shared/seeds/draft.ts";
import { SEED_MAX_ATTENDEES } from "#shared/seeds/limits.ts";
import { rowsAt } from "#shared/seeds/rows.ts";
import { parseDateString } from "#shared/validation/date-string.ts";
import { parseSignedInt } from "#shared/validation/number.ts";
import { isListingType, type ListingType, MAX_DURATION_DAYS } from "#types";

export type SeedListing = Omit<
  ListingDraft,
  "customers" | "durationDays" | "listingType" | "maxAttendees"
> & {
  customers: number;
  durationDays: number;
  listingType: ListingType;
  maxAttendees: number;
};

/** One review as the site's review rule passed it, with its draft links. */
export type SeedReview = ReviewInput & Pick<ReviewDraft, "groups" | "listings">;

export type SeedBlueprint = {
  groups: GroupDraft[];
  listings: SeedListing[];
  reviews: SeedReview[];
};

/** One thing the owner must fix before the preview can render. `field` is the
 *  form field name, so the page can put the message beside its control. */
export type SeedProblem = {
  field: string;
  key: string;
  params?: Record<string, number | string>;
};

export type SeedCheck =
  | { ok: true; blueprint: SeedBlueprint }
  | { ok: false; problems: SeedProblem[] };

type Checked<Value> =
  | { ok: true; value: Value }
  | { ok: false; problem: SeedProblem };

/** One checked row: the row when it passed, and its problems when it did not. */
type RowCheck<Row> = { problems: SeedProblem[]; row: Row | null };

const fail = (
  field: string,
  key: string,
  params?: Record<string, number | string>,
): Checked<never> => ({
  ok: false,
  problem: params === undefined ? { field, key } : { field, key, params },
});

const pass = <Value>(value: Value): Checked<Value> => ({ ok: true, value });

/** The problems of the checks that failed. */
const problemsOf = (checked: readonly Checked<unknown>[]): SeedProblem[] =>
  checked.flatMap((value) => (value.ok ? [] : [value.problem]));

/** The value that each check of a row passed. */
type CheckedValues<Checks> = {
  [Key in keyof Checks]: Checks[Key] extends Checked<infer Value>
    ? Value
    : never;
};

/** The values of one row when every check passed, or the problems. */
const valuesOf = <Checks extends Record<string, Checked<unknown>>>(
  checks: Checks,
):
  | { ok: true; values: CheckedValues<Checks> }
  | { ok: false; problems: SeedProblem[] } => {
  const entries = Object.entries(checks);
  const problems = problemsOf(entries.map(([, check]) => check));
  const values = Object.fromEntries(
    entries.flatMap(([key, check]) => (check.ok ? [[key, check.value]] : [])),
  );
  return problems.length > 0
    ? { ok: false, problems }
    : // No check failed, so each key holds the value of its check.
      { ok: true, values: values as CheckedValues<Checks> };
};

const text = (
  raw: string,
  field: string,
  max: number,
  requiredKey: string | null,
): Checked<string> => {
  const value = raw.trim();
  if (value === "") {
    return requiredKey === null ? pass(value) : fail(field, requiredKey);
  }
  return value.length > max
    ? fail(field, "admin.seeds.error.too_long", { max })
    : pass(value);
};

const wholeNumber = (
  raw: string,
  field: string,
  min: number,
  max: number,
  key: string,
): Checked<number> => {
  const value = parseSignedInt(raw);
  return value !== null && value >= min && value <= max
    ? pass(value)
    : fail(field, key, { max, min });
};

/** A real calendar day, or empty when the row gives none. */
const optionalDate = (raw: string, field: string): Checked<string> => {
  const value = raw.trim();
  return value === "" || parseDateString(value) !== null
    ? pass(value)
    : fail(field, "admin.seeds.error.date");
};

const listingType = (raw: string, field: string): Checked<ListingType> =>
  isListingType(raw)
    ? pass(raw)
    : fail(field, "fields.validation.listing_type");

/** The name and description checks that every kind of row shares. */
const namedChecks = (
  draft: { description: string; name: string },
  field: (name: string) => string,
  nameKey: string,
) => ({
  description: text(
    draft.description,
    field("description"),
    MAX_TEXTAREA_LENGTH,
    null,
  ),
  name: text(draft.name, field("name"), MAX_INPUT_LENGTH, nameKey),
});

const listingFrom = (
  draft: SeedDraft["listings"][number],
  index: number,
): RowCheck<SeedListing> => {
  const field = (name: string): string => draftField("listings", index, name);
  const checked = valuesOf({
    ...namedChecks(draft, field, "admin.seeds.error.listing_name"),
    customers: wholeNumber(
      draft.customers,
      field("customers"),
      0,
      SEED_MAX_ATTENDEES,
      "admin.seeds.error.customers",
    ),
    date: optionalDate(draft.date, field("date")),
    durationDays: wholeNumber(
      draft.durationDays,
      field("durationDays"),
      1,
      MAX_DURATION_DAYS,
      "admin.seeds.error.duration",
    ),
    listingType: listingType(draft.listingType, field("listingType")),
    location: text(draft.location, field("location"), MAX_INPUT_LENGTH, null),
    maxAttendees: wholeNumber(
      draft.maxAttendees,
      field("maxAttendees"),
      1,
      SEED_MAX_ATTENDEES,
      "admin.seeds.error.places",
    ),
  });
  if (!checked.ok) return { problems: checked.problems, row: null };
  const values = checked.values;
  // The rules that read more than one field of the row.
  const problems = compact([
    values.customers > values.maxAttendees
      ? {
          field: field("customers"),
          key: "admin.seeds.error.customers_above_places",
        }
      : null,
    values.listingType === "daily" && values.customers > 0 && values.date === ""
      ? { field: field("date"), key: "admin.seeds.error.daily_date" }
      : null,
  ]);
  return problems.length > 0
    ? { problems, row: null }
    : {
        problems: [],
        row: { ...values, customisableDays: draft.customisableDays },
      };
};

const groupFrom = (draft: GroupDraft, index: number): RowCheck<GroupDraft> => {
  const checked = valuesOf(
    namedChecks(
      draft,
      (name) => draftField("groups", index, name),
      "admin.seeds.error.group_name",
    ),
  );
  return checked.ok
    ? { problems: [], row: { ...draft, ...checked.values } }
    : { problems: checked.problems, row: null };
};

/* jscpd:ignore-start -- static field names, not code */
/** The row field that each review rule error is about. */
const REVIEW_ERROR_FIELDS: Record<ReviewRuleError, keyof ReviewDraft> = {
  dateInvalid: "date",
  nameRequired: "name",
  ratingInvalid: "rating",
  textRequired: "text",
  urlInvalid: "url",
};
/* jscpd:ignore-end */

/** The site's own review rule judges a review row. A rating that is not a
 *  number fails that rule. */
const reviewFrom = (
  draft: ReviewDraft,
  index: number,
): RowCheck<SeedReview> => {
  const ruled = reviewRule({
    date: draft.date,
    items: null,
    name: draft.name,
    rating: draft.rating.trim() === "" ? null : Number(draft.rating),
    text: draft.text,
    url: draft.url,
  });
  return ruled.ok
    ? {
        problems: [],
        row: { ...ruled.value, groups: draft.groups, listings: draft.listings },
      }
    : {
        problems: [
          {
            field: draftField(
              "reviews",
              index,
              REVIEW_ERROR_FIELDS[ruled.error],
            ),
            key: REVIEW_ERROR_KEYS[ruled.error],
          },
        ],
        row: null,
      };
};

/** A problem when a link names a row that the draft does not hold. */
const missingLink = (
  field: string,
  links: readonly number[],
  rows: readonly unknown[],
): SeedProblem | null =>
  links.some((link) => rows[link] === undefined)
    ? { field, key: "admin.seeds.error.link_missing" }
    : null;

/** Whether the rows hold more than one value of a setting. */
const differ = <Row>(rows: readonly Row[], setting: keyof Row): boolean =>
  unique(rows.map((row) => row[setting])).length > 1;

/** The rules that a group and its listings must meet together. They are the
 *  rules that the listing write enforces, so a refusal shows here first. */
const groupLinkProblems =
  (listings: SeedListing[]) =>
  (group: GroupDraft, index: number): SeedProblem[] => {
    const field = draftField("groups", index, "members");
    const members = rowsAt(group.members, listings);
    const params = { group: group.name };
    // The page shows one message for each field, so the first problem wins.
    return compact([
      missingLink(field, group.members, listings),
      differ(members, "listingType")
        ? { field, key: "admin.seeds.error.group_type", params }
        : null,
      differ(members, "customisableDays")
        ? { field, key: "admin.seeds.error.group_days", params }
        : null,
    ]).slice(0, 1);
  };

/** A review can be about listings, groups, or both. Each link must name a
 *  row of the draft. */
const reviewLinkProblems =
  ({ groups, listings }: Pick<SeedBlueprint, "groups" | "listings">) =>
  (review: SeedReview, index: number): SeedProblem[] =>
    compact([
      missingLink(
        draftField("reviews", index, "listings"),
        review.listings,
        listings,
      ),
      missingLink(
        draftField("reviews", index, "groups"),
        review.groups,
        groups,
      ),
    ]);

type Entry = { field: string; value: string };

/** A problem for each entry whose value an earlier entry holds. */
const repeated = (
  entries: readonly Entry[],
  problemOf: (entry: Entry) => SeedProblem,
): SeedProblem[] =>
  entries.flatMap((entry, index) =>
    entries.slice(0, index).some((earlier) => earlier.value === entry.value)
      ? [problemOf(entry)]
      : [],
  );

/** The name field of each row of one kind. */
const nameEntries = (
  kind: "groups" | "listings",
  rows: readonly { name: string }[],
): Entry[] =>
  rows.map((row, index) => ({
    field: draftField(kind, index, "name"),
    value: row.name,
  }));

/** Names are unique across listings and groups, because the catalogue uses
 *  one name space. */
const checkNames = ({ groups, listings }: SeedBlueprint): SeedProblem[] =>
  repeated(
    [...nameEntries("listings", listings), ...nameEntries("groups", groups)],
    ({ field, value }) => ({
      field,
      key: "admin.seeds.error.name_taken",
      params: { name: value },
    }),
  );

/** The site holds one review for each review URL. */
const checkUrls = ({ reviews }: SeedBlueprint): SeedProblem[] =>
  repeated(
    reviews.flatMap(({ url }, index) =>
      url === null
        ? []
        : [{ field: draftField("reviews", index, "url"), value: url }],
    ),
    ({ field }) => ({ field, key: "reviews.error.url_taken" }),
  );

/** Validate one draft. A link names a row by its index, so every row must
 *  pass before the links are checked. */
export const checkSeedDraft = (draft: SeedDraft): SeedCheck => {
  const listingResults = draft.listings.map(listingFrom);
  const groupResults = draft.groups.map(groupFrom);
  const reviewResults = draft.reviews.map(reviewFrom);
  const rowProblems = [
    ...listingResults,
    ...groupResults,
    ...reviewResults,
  ].flatMap((result) => result.problems);
  if (rowProblems.length > 0) return { ok: false, problems: rowProblems };
  const blueprint = {
    groups: compact(groupResults.map((result) => result.row)),
    listings: compact(listingResults.map((result) => result.row)),
    reviews: compact(reviewResults.map((result) => result.row)),
  };
  const problems = [
    ...blueprint.groups.flatMap(groupLinkProblems(blueprint.listings)),
    ...blueprint.reviews.flatMap(reviewLinkProblems(blueprint)),
    ...checkNames(blueprint),
    ...checkUrls(blueprint),
  ];
  return problems.length > 0
    ? { ok: false, problems }
    : { blueprint, ok: true };
};

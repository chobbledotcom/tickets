// effects: pure
/** The validated example-data blueprint: what the page will create. */

import { compact } from "#fp";
import { MAX_INPUT_LENGTH, MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import {
  draftField,
  type ListingDraft,
  type SeedDraft,
} from "#shared/seeds/draft.ts";
import { SEED_MAX_ATTENDEES } from "#shared/seeds/limits.ts";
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

export type SeedBlueprint = {
  listings: SeedListing[];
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

type ListingCheck = { listing: SeedListing | null; problems: SeedProblem[] };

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

const listingFrom = (
  draft: SeedDraft["listings"][number],
  index: number,
): ListingCheck => {
  const field = (name: string): string => draftField("listings", index, name);
  const checked = valuesOf({
    customers: wholeNumber(
      draft.customers,
      field("customers"),
      0,
      SEED_MAX_ATTENDEES,
      "admin.seeds.error.customers",
    ),
    date: optionalDate(draft.date, field("date")),
    description: text(
      draft.description,
      field("description"),
      MAX_TEXTAREA_LENGTH,
      null,
    ),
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
    name: text(
      draft.name,
      field("name"),
      MAX_INPUT_LENGTH,
      "admin.seeds.error.listing_name",
    ),
  });
  if (!checked.ok) return { listing: null, problems: checked.problems };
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
    ? { listing: null, problems }
    : {
        listing: { ...values, customisableDays: draft.customisableDays },
        problems: [],
      };
};

/** Names are unique, because the catalogue uses one name space. */
const checkNames = (listings: SeedListing[]): SeedProblem[] =>
  listings.flatMap((listing, index) =>
    listings.slice(0, index).some((earlier) => earlier.name === listing.name)
      ? [
          {
            field: draftField("listings", index, "name"),
            key: "admin.seeds.error.name_taken",
            params: { name: listing.name },
          },
        ]
      : [],
  );

/** Validate one draft, and keep the rows that passed. */
export const checkSeedDraft = (draft: SeedDraft): SeedCheck => {
  const listingResults = draft.listings.map(listingFrom);
  const listings = listingResults.flatMap((result) =>
    result.listing === null ? [] : [result.listing],
  );
  const rowProblems = listingResults.flatMap((result) => result.problems);
  if (rowProblems.length > 0) return { ok: false, problems: rowProblems };
  const problems = checkNames(listings);
  if (problems.length > 0) return { ok: false, problems };
  return { blueprint: { listings }, ok: true };
};

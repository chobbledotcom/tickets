// effects: pure
/** The validated example-data blueprint: what the page will create. */

import { MAX_INPUT_LENGTH, MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import type { ListingDraft, SeedDraft } from "#shared/seeds/draft.ts";
import { SEED_MAX_ATTENDEES } from "#shared/seeds/limits.ts";

export type SeedListing = Omit<ListingDraft, "customers" | "maxAttendees"> & {
  customers: number;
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
  const value = Number(raw);
  return raw.trim() !== "" &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
    ? pass(value)
    : fail(field, key, { max, min });
};

/** Name one row field, so a problem lands beside its control. */
const fieldOf =
  (kind: string, index: number) =>
  (name: string): string =>
    `${kind}.${index}.${name}`;

const listingFrom = (
  draft: SeedDraft["listings"][number],
  index: number,
): ListingCheck => {
  const field = fieldOf("listings", index);
  const name = text(
    draft.name,
    field("name"),
    MAX_INPUT_LENGTH,
    "admin.seeds.error.listing_name",
  );
  const description = text(
    draft.description,
    field("description"),
    MAX_TEXTAREA_LENGTH,
    null,
  );
  const location = text(
    draft.location,
    field("location"),
    MAX_INPUT_LENGTH,
    null,
  );
  const maxAttendees = wholeNumber(
    draft.maxAttendees,
    field("maxAttendees"),
    1,
    SEED_MAX_ATTENDEES,
    "admin.seeds.error.places",
  );
  const customers = wholeNumber(
    draft.customers,
    field("customers"),
    0,
    SEED_MAX_ATTENDEES,
    "admin.seeds.error.customers",
  );
  const checked = [name, description, location, maxAttendees, customers];
  if (
    !(
      name.ok &&
      description.ok &&
      location.ok &&
      maxAttendees.ok &&
      customers.ok
    )
  ) {
    return { listing: null, problems: problemsOf(checked) };
  }
  if (customers.value > maxAttendees.value) {
    return {
      listing: null,
      problems: [
        {
          field: field("customers"),
          key: "admin.seeds.error.customers_above_places",
        },
      ],
    };
  }
  return {
    listing: {
      customers: customers.value,
      description: description.value,
      location: location.value,
      maxAttendees: maxAttendees.value,
      name: name.value,
    },
    problems: [],
  };
};

/** Names are unique, because the catalogue uses one name space. */
const checkNames = (listings: SeedListing[]): SeedProblem[] => {
  const named = listings
    .map((listing, index) => ({
      field: `listings.${index}.name`,
      name: listing.name,
    }))
    .filter((entry) => entry.name !== "");
  return named.flatMap((entry, index) =>
    named.slice(0, index).some((earlier) => earlier.name === entry.name)
      ? [
          {
            field: entry.field,
            key: "admin.seeds.error.name_taken",
            params: { name: entry.name },
          },
        ]
      : [],
  );
};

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

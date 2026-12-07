// effects: pure
/** The unvalidated example-data draft and its form round trip. The page posts
 *  every row on every action. This module reads the rows back, adds and
 *  removes them, and names the revision that a preview covered. */

import { sortedNumbers } from "#fp";
import type { FormParams } from "#shared/form-data.ts";
import { MAX_SEED_LISTINGS } from "#shared/seeds/limits.ts";
import { parseNonNegativeInt } from "#shared/validation/number.ts";

export type ListingDraft = {
  customers: string;
  customisableDays: boolean;
  date: string;
  description: string;
  durationDays: string;
  listingType: string;
  location: string;
  maxAttendees: string;
  name: string;
};

export type SeedDraft = {
  listings: ListingDraft[];
};

export type DraftCommand =
  | "addListing"
  | "preview"
  | "create"
  | "removeListing";

export const emptyListingDraft = (): ListingDraft => ({
  customers: "0",
  customisableDays: false,
  date: "",
  description: "",
  durationDays: "1",
  listingType: "standard",
  location: "",
  maxAttendees: "20",
  name: "",
});

/** The posted name of one row field. The page and its tests name a row the
 *  same way. */
export const draftField = (
  kind: string,
  index: number,
  field: string,
): string => `${kind}.${index}.${field}`;

const ROW_MARKER = ".present";

/** The posted name of the hidden field that marks one row. The page renders
 *  it in every row, so a blank row still comes back. */
export const rowMarkerField = (kind: string, index: number): string =>
  `${kind}.${index}${ROW_MARKER}`;

/** The row indexes that the draft posted. */
const presentIndexes = (form: FormParams, prefix: string): number[] =>
  sortedNumbers(
    [...form.keys()].flatMap((key) => {
      if (!key.startsWith(`${prefix}.`) || !key.endsWith(ROW_MARKER)) return [];
      const index = parseNonNegativeInt(
        key.slice(prefix.length + 1, -ROW_MARKER.length),
      );
      return index === null ? [] : [index];
    }),
  );

/** Read the text fields of one row. The caller's key list fixes the record
 *  shape. */
const textFields = <Keys extends string>(
  form: FormParams,
  kind: string,
  index: number,
  keys: readonly Keys[],
): Record<Keys, string> =>
  Object.fromEntries(
    keys.map((key) => [key, form.getString(draftField(kind, index, key))]),
  ) as Record<Keys, string>;

/* jscpd:ignore-start -- static field names, not code */
export const LISTING_TEXT_KEYS = [
  "customers",
  "date",
  "description",
  "durationDays",
  "listingType",
  "location",
  "maxAttendees",
  "name",
] as const;
/* jscpd:ignore-end */

const readListing = (form: FormParams, index: number): ListingDraft => ({
  ...textFields(form, "listings", index, LISTING_TEXT_KEYS),
  customisableDays: form.getFlag(
    draftField("listings", index, "customisableDays"),
  ),
});

/** Read every row that the browser posted. */
export const readSeedDraft = (form: FormParams): SeedDraft => ({
  listings: presentIndexes(form, "listings").map((index) =>
    readListing(form, index),
  ),
});

const removeListing = (draft: SeedDraft, index: number): SeedDraft => ({
  listings: draft.listings.toSpliced(index, 1),
});

const ADD_HANDLERS: Partial<
  Record<DraftCommand, (draft: SeedDraft) => SeedDraft>
> = {
  addListing: (draft) =>
    draft.listings.length >= MAX_SEED_LISTINGS
      ? draft
      : { listings: [...draft.listings, emptyListingDraft()] },
};

const REMOVE_HANDLERS: Partial<
  Record<DraftCommand, (draft: SeedDraft, index: number) => SeedDraft>
> = {
  removeListing,
};

/** Apply one add or remove command. A missing or out-of-range row is a no-op,
 *  and an add at its limit is a no-op. */
export const applyDraftCommand = (
  draft: SeedDraft,
  command: DraftCommand,
  value: string,
): SeedDraft => {
  const add = ADD_HANDLERS[command];
  if (add !== undefined) return add(draft);
  const remove = REMOVE_HANDLERS[command];
  const index = parseNonNegativeInt(value);
  if (remove === undefined || index === null) return draft;
  return draft.listings[index] === undefined ? draft : remove(draft, index);
};

/** Sort every object key, so one draft has one revision whatever order its
 *  fields were built in. */
const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== "object") return value;
  const keys = Object.keys(value).toSorted();
  return Object.fromEntries(
    keys.map((key) => [key, canonical(Reflect.get(value, key))]),
  );
};

/** A short, stable name for one draft state. A preview binds its create to
 *  this value, so an edited row cannot create un-previewed data. */
export const draftRevision = (draft: SeedDraft): string => {
  const text = JSON.stringify(canonical(draft));
  return text
    .split("")
    .reduce((hash, char) => ((hash << 5) + hash + char.charCodeAt(0)) | 0, 5381)
    .toString(36);
};

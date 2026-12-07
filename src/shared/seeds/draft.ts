// effects: pure
/** The unvalidated example-data draft and its form round trip. The page posts
 *  every row on every action. This module reads the rows back, adds and
 *  removes them, and names the revision that a preview covered. */

import { unique } from "#fp";
import type { FormParams } from "#shared/form-data.ts";
import { MAX_SEED_LISTINGS } from "#shared/seeds/limits.ts";

export type ListingDraft = {
  customers: string;
  description: string;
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
  description: "",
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

const numberAtLeastZero = (value: string): number | null => {
  const number = Number(value);
  return Number.isInteger(number) && number >= 0 ? number : null;
};

/** The row indexes that the draft posted. A row always posts its hidden
 *  `present` field, so a blank row still comes back. */
const presentIndexes = (form: FormParams, prefix: string): number[] =>
  unique(
    [...form.keys()].flatMap((key) => {
      if (!key.startsWith(`${prefix}.`) || !key.endsWith(".present")) return [];
      const index = Number(key.slice(prefix.length + 1, -".present".length));
      return Number.isInteger(index) && index >= 0 ? [index] : [];
    }),
  ).toSorted((a, b) => a - b);

/** Read one set of text fields. The caller's key list fixes the record shape. */
const textFields = <Keys extends string>(
  form: FormParams,
  prefix: string,
  keys: readonly Keys[],
): Record<Keys, string> =>
  Object.fromEntries(
    keys.map((key) => [key, form.getString(`${prefix}.${key}`)] as const),
  ) as Record<Keys, string>;

/* jscpd:ignore-start -- static field names, not code */
const LISTING_TEXT_KEYS = [
  "customers",
  "description",
  "location",
  "maxAttendees",
  "name",
] as const;
/* jscpd:ignore-end */

const readListing = (form: FormParams, index: number): ListingDraft =>
  textFields(form, `listings.${index}`, LISTING_TEXT_KEYS);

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
  const index = numberAtLeastZero(value);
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

/** One posted form value: a list as strings, or text. */
const formValue = (value: unknown): string | string[] => {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value === "boolean") return value ? "1" : "";
  return String(value);
};

/** The posted fields of one row array: its hidden "present" marker and each
 *  named value. */
const formRows = <Row extends object>(
  prefix: string,
  rows: readonly Row[],
  keys: readonly (keyof Row & string)[],
): Record<string, string | string[]> =>
  Object.fromEntries(
    rows.flatMap((row, index) => [
      [draftField(prefix, index, "present"), "1"],
      ...keys.map((key) => [
        draftField(prefix, index, key),
        formValue(row[key]),
      ]),
    ]),
  );

/* jscpd:ignore-start -- static field names, not code */
const LISTING_FORM_KEYS: readonly (keyof ListingDraft & string)[] = [
  "name",
  "maxAttendees",
  "customers",
  "description",
  "location",
];
/* jscpd:ignore-end */

/** The names and values that this draft posts. A test fixture uses this to
 *  send the same form that the page sends. */
export const draftFormFields = (
  draft: SeedDraft,
): Record<string, string | string[]> =>
  formRows("listings", draft.listings, LISTING_FORM_KEYS);

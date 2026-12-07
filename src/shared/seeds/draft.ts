// effects: pure
/** The unvalidated example-data draft and its form round trip. The page posts
 *  every row on every action. This module reads the rows back, adds and
 *  removes them, and names the revision that a preview covered. */

import { compact, sortedNumbers, unique } from "#fp";
import type { FormParams } from "#shared/form-data.ts";
import { MAX_SEED_GROUPS, MAX_SEED_LISTINGS } from "#shared/seeds/limits.ts";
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

export type GroupDraft = {
  description: string;
  hidden: boolean;
  isPackage: boolean;
  /** The draft index of each listing in this group. */
  members: number[];
  name: string;
};

export type SeedDraft = {
  groups: GroupDraft[];
  listings: ListingDraft[];
};

export type DraftKind = keyof SeedDraft;

type AddCommand = "addGroup" | "addListing";

type RemoveCommand = "removeGroup" | "removeListing";

export type DraftCommand = AddCommand | RemoveCommand | "create" | "preview";

/* jscpd:ignore-start -- static row data, not code */
const DRAFT_KINDS: readonly DraftKind[] = ["groups", "listings"];

export const ADD_COMMANDS: Record<DraftKind, AddCommand> = {
  groups: "addGroup",
  listings: "addListing",
};

export const REMOVE_COMMANDS: Record<DraftKind, RemoveCommand> = {
  groups: "removeGroup",
  listings: "removeListing",
};

export const MAX_ROWS: Record<DraftKind, number> = {
  groups: MAX_SEED_GROUPS,
  listings: MAX_SEED_LISTINGS,
};
/* jscpd:ignore-end */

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

export const emptyGroupDraft = (): GroupDraft => ({
  description: "",
  hidden: false,
  isPackage: false,
  members: [],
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

/** Read the named fields of one row. The caller's key list fixes the record
 *  shape. */
const rowFields = <Keys extends string, Value>(
  kind: DraftKind,
  index: number,
  keys: readonly Keys[],
  read: (name: string) => Value,
): Record<Keys, Value> =>
  Object.fromEntries(
    keys.map((key) => [key, read(draftField(kind, index, key))]),
  ) as Record<Keys, Value>;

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

export const LISTING_FLAG_KEYS = ["customisableDays"] as const;

export const GROUP_TEXT_KEYS = ["description", "name"] as const;

export const GROUP_FLAG_KEYS = ["hidden", "isPackage"] as const;
/* jscpd:ignore-end */

/** Read the text fields and the tick boxes of one row. */
const readRow = <Text extends string, Flag extends string>(
  form: FormParams,
  kind: DraftKind,
  index: number,
  textKeys: readonly Text[],
  flagKeys: readonly Flag[],
): Record<Flag, boolean> & Record<Text, string> => ({
  ...rowFields(kind, index, textKeys, (name) => form.getString(name)),
  ...rowFields(kind, index, flagKeys, (name) => form.getFlag(name)),
});

const readListing = (form: FormParams, index: number): ListingDraft =>
  readRow(form, "listings", index, LISTING_TEXT_KEYS, LISTING_FLAG_KEYS);

const readGroup = (form: FormParams, index: number): GroupDraft => ({
  ...readRow(form, "groups", index, GROUP_TEXT_KEYS, GROUP_FLAG_KEYS),
  members: unique(
    compact(
      form
        .getAll(draftField("groups", index, "members"))
        .map(parseNonNegativeInt),
    ),
  ),
});

/** Read every row that the browser posted. */
export const readSeedDraft = (form: FormParams): SeedDraft => ({
  groups: presentIndexes(form, "groups").map((index) => readGroup(form, index)),
  listings: presentIndexes(form, "listings").map((index) =>
    readListing(form, index),
  ),
});

const EMPTY_ROWS: Record<DraftKind, () => GroupDraft | ListingDraft> = {
  groups: emptyGroupDraft,
  listings: emptyListingDraft,
};

/** Add one empty row. A draft at its limit stays as it is. */
const addRow = (draft: SeedDraft, kind: DraftKind): SeedDraft =>
  draft[kind].length >= MAX_ROWS[kind]
    ? draft
    : { ...draft, [kind]: [...draft[kind], EMPTY_ROWS[kind]()] };

/** The members after one listing row leaves: its index goes, and every later
 *  index moves down by one. */
const membersWithout = (removed: number, members: number[]): number[] =>
  members
    .filter((member) => member !== removed)
    .map((member) => (member > removed ? member - 1 : member));

const removeRow = (
  draft: SeedDraft,
  kind: DraftKind,
  index: number,
): SeedDraft =>
  kind === "groups"
    ? { ...draft, groups: draft.groups.toSpliced(index, 1) }
    : {
        groups: draft.groups.map((group) => ({
          ...group,
          members: membersWithout(index, group.members),
        })),
        listings: draft.listings.toSpliced(index, 1),
      };

/** The kind of row that a command adds or removes, if it does. */
const kindOf = (
  commands: Record<DraftKind, DraftCommand>,
  command: DraftCommand,
): DraftKind | undefined =>
  DRAFT_KINDS.find((kind) => commands[kind] === command);

/** Apply one add or remove command. A missing or out-of-range row is a no-op,
 *  and an add at its limit is a no-op. */
export const applyDraftCommand = (
  draft: SeedDraft,
  command: DraftCommand,
  value: string,
): SeedDraft => {
  const added = kindOf(ADD_COMMANDS, command);
  if (added !== undefined) return addRow(draft, added);
  const removed = kindOf(REMOVE_COMMANDS, command);
  const index = parseNonNegativeInt(value);
  if (removed === undefined || index === null) return draft;
  return draft[removed][index] === undefined
    ? draft
    : removeRow(draft, removed, index);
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

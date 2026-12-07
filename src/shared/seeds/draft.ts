// effects: pure
/** The unvalidated example-data draft and its form round trip. The page posts
 *  every row on every action. This module reads the rows back, adds and
 *  removes them, and names the revision that a preview covered. */

import { compact, sortedNumbers, unique } from "#fp";
import type { FormParams } from "#shared/form-data.ts";
import {
  MAX_SEED_GROUPS,
  MAX_SEED_LISTINGS,
  MAX_SEED_REVIEWS,
} from "#shared/seeds/limits.ts";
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

export type ReviewDraft = {
  date: string;
  /** The draft index of each group that this review is about. */
  groups: number[];
  /** The draft index of each listing that this review is about. */
  listings: number[];
  name: string;
  rating: string;
  text: string;
  url: string;
};

export type SeedDraft = {
  groups: GroupDraft[];
  listings: ListingDraft[];
  reviews: ReviewDraft[];
};

export type DraftKind = keyof SeedDraft;

type AddCommand = "addGroup" | "addListing" | "addReview";

type RemoveCommand = "removeGroup" | "removeListing" | "removeReview";

export type DraftCommand = AddCommand | RemoveCommand | "create" | "preview";

/* jscpd:ignore-start -- static row data, not code */
/** The kinds of row, in page order. */
export const DRAFT_KINDS: readonly DraftKind[] = [
  "listings",
  "groups",
  "reviews",
];

export const ADD_COMMANDS: Record<DraftKind, AddCommand> = {
  groups: "addGroup",
  listings: "addListing",
  reviews: "addReview",
};

export const REMOVE_COMMANDS: Record<DraftKind, RemoveCommand> = {
  groups: "removeGroup",
  listings: "removeListing",
  reviews: "removeReview",
};

export const MAX_ROWS: Record<DraftKind, number> = {
  groups: MAX_SEED_GROUPS,
  listings: MAX_SEED_LISTINGS,
  reviews: MAX_SEED_REVIEWS,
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

/** An empty review row. A review needs a date, so the row starts on today. */
export const emptyReviewDraft = (today: string): ReviewDraft => ({
  date: today,
  groups: [],
  listings: [],
  name: "",
  rating: "",
  text: "",
  url: "",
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

/* jscpd:ignore-start -- static field names, not code */
/** The fields of each kind of row: its tick boxes, its lists of linked rows,
 *  and its text fields. */
export const ROW_KEYS = {
  groups: {
    flags: ["hidden", "isPackage"],
    links: ["members"],
    text: ["description", "name"],
  },
  listings: {
    flags: ["customisableDays"],
    links: [],
    text: [
      "customers",
      "date",
      "description",
      "durationDays",
      "listingType",
      "location",
      "maxAttendees",
      "name",
    ],
  },
  reviews: {
    flags: [],
    links: ["groups", "listings"],
    text: ["date", "name", "rating", "text", "url"],
  },
} as const;
/* jscpd:ignore-end */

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

/** The row indexes that one set of tick boxes posted, in posted order. */
const linkedIndexes = (form: FormParams, name: string): number[] =>
  unique(compact(form.getAll(name).map(parseNonNegativeInt)));

/** Read every row of one kind that the browser posted. */
const readRows = <
  Flag extends string,
  Link extends string,
  Text extends string,
>(
  form: FormParams,
  kind: DraftKind,
  keys: {
    flags: readonly Flag[];
    links: readonly Link[];
    text: readonly Text[];
  },
): (Record<Flag, boolean> & Record<Link, number[]> & Record<Text, string>)[] =>
  presentIndexes(form, kind).map((index) => ({
    ...rowFields(kind, index, keys.flags, (name) => form.getFlag(name)),
    ...rowFields(kind, index, keys.links, (name) => linkedIndexes(form, name)),
    ...rowFields(kind, index, keys.text, (name) => form.getString(name)),
  }));

/** Read every row that the browser posted. */
export const readSeedDraft = (form: FormParams): SeedDraft => ({
  groups: readRows(form, "groups", ROW_KEYS.groups),
  listings: readRows(form, "listings", ROW_KEYS.listings),
  reviews: readRows(form, "reviews", ROW_KEYS.reviews),
});

const EMPTY_ROWS: Record<
  DraftKind,
  (today: string) => GroupDraft | ListingDraft | ReviewDraft
> = {
  groups: emptyGroupDraft,
  listings: emptyListingDraft,
  reviews: emptyReviewDraft,
};

/** Add one empty row. A draft at its limit stays as it is. */
const addRow = (draft: SeedDraft, kind: DraftKind, today: string): SeedDraft =>
  draft[kind].length >= MAX_ROWS[kind]
    ? draft
    : { ...draft, [kind]: [...draft[kind], EMPTY_ROWS[kind](today)] };

/** The links after one row leaves: its index goes, and every later index
 *  moves down by one. */
const linksWithout = (removed: number, links: number[]): number[] =>
  links
    .filter((link) => link !== removed)
    .map((link) => (link > removed ? link - 1 : link));

/** Remove one row, and keep every link on the row that it named. A group
 *  links to listings. A review links to listings and to groups. */
const removeRow = (
  draft: SeedDraft,
  kind: DraftKind,
  index: number,
): SeedDraft => ({
  ...draft,
  groups:
    kind === "listings"
      ? draft.groups.map((group) => ({
          ...group,
          members: linksWithout(index, group.members),
        }))
      : draft.groups,
  reviews:
    kind === "reviews"
      ? draft.reviews
      : draft.reviews.map((review) => ({
          ...review,
          [kind]: linksWithout(index, review[kind]),
        })),
  [kind]: draft[kind].toSpliced(index, 1),
});

/** The kind of row that a command adds or removes, if it does. */
const kindOf = (
  commands: Record<DraftKind, DraftCommand>,
  command: DraftCommand,
): DraftKind | undefined =>
  DRAFT_KINDS.find((kind) => commands[kind] === command);

/** Apply one add or remove command. A missing or out-of-range row is a no-op,
 *  and an add at its limit is a no-op. A new review row starts on `today`. */
export const applyDraftCommand = (
  draft: SeedDraft,
  command: DraftCommand,
  value: string,
  today: string,
): SeedDraft => {
  const added = kindOf(ADD_COMMANDS, command);
  if (added !== undefined) return addRow(draft, added, today);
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

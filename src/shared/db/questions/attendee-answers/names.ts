import {
  combinePageParts,
  knownPart,
  projectPageRows,
  readPage,
} from "#db/fill-together.ts";
import type { LineSlot } from "#db/question-types.ts";
import {
  type ComparedLineRow,
  openBookedLineAnswers,
} from "#db/questions/attendee-answers/at-booking.ts";
import {
  type LineNames,
  lineSlotOfRow,
  namesWithMissing,
} from "#db/questions/line-answers.ts";
import { nameRows } from "#db/record-table.ts";
import { tables } from "#db/select/tables.ts";
import { fieldById, unique } from "#fp";

const answerNames = (
  table: typeof tables.listings | typeof tables.groups,
  ids: number[],
  known: ReadonlyMap<number, string> = new Map(),
) => {
  const missing = ids.filter((id) => !known.has(id));
  if (!missing.length) return knownPart(known);
  return projectPageRows(nameRows(table, missing), (rows) => {
    const found = namesWithMissing(fieldById("name")(rows), missing);
    return known.size ? new Map([...known, ...found]) : found;
  });
};

/** A removed line can refer to a listing, parent or package outside the order. */
const nameParts = (
  slots: readonly LineSlot[],
  known: ReadonlyMap<number, string>,
) => {
  const listings = unique(
    slots
      .flatMap(({ listingId, parentListingId }) => [listingId, parentListingId])
      .filter((id) => id !== 0),
  );
  const packages = unique(
    slots.map(({ packageGroupId }) => packageGroupId).filter((id) => id !== 0),
  );
  return {
    listings: answerNames(tables.listings, listings, known),
    packages: answerNames(tables.groups, packages),
  };
};

export const loadAnswerLineNames = (
  slots: readonly LineSlot[],
): Promise<LineNames> => readPage(nameParts(slots, new Map()));

/** Open the answer text only after the tab passes its access check. */
export const namedLineAnswersPart = (
  rows: readonly ComparedLineRow[],
  known: ReadonlyMap<number, string>,
  key: CryptoKey,
) => {
  if (!rows.length)
    return knownPart({
      answers: [],
      names: { listings: known, packages: new Map<number, string>() },
    });
  const slots = rows.map(lineSlotOfRow);
  return combinePageParts(nameParts(slots, known), async (names) => ({
    answers: await openBookedLineAnswers(rows, () => Promise.resolve(key)),
    names,
  }));
};

// effects: pure
/**
 * What a note is about.
 *
 * A note names the record kind and record id, so any record the operator can
 * open can carry notes. Naming and SQL come from the shared record-target
 * vocabulary. This module only states which kinds a note can target and which
 * columns hold them.
 */

import * as v from "valibot";
import {
  defineRecordTarget,
  type RecordTarget,
  type RecordTargets,
} from "#db/record-target.ts";
import {
  STOCK_TARGET_TABLES,
  StockTargetKindSchema,
} from "#shared/stock/targets.ts";

/** The kinds of record a note can be about. Adding one here lets a page
 *  carry notes. Stored values are checked against this list. */
export const NoteEntitySchema = v.picklist([
  "attendee",
  "group",
  "listing",
  ...StockTargetKindSchema.options,
]);

export type NoteEntity = v.InferOutput<typeof NoteEntitySchema>;

export const NOTE_ENTITIES = NoteEntitySchema.options;

/** One record a note is about: its kind, and which one of that kind. */
export type NoteTarget = RecordTarget<NoteEntity>;

/** How to name and ask for the records notes are about. */
export const noteTargets: RecordTargets<NoteEntity> = defineRecordTarget({
  columns: { id: "entity_id", kind: "entity_type" },
  kinds: NOTE_ENTITIES,
  tables: {
    attendee: "attendees",
    group: "groups",
    listing: "listings",
    ...STOCK_TARGET_TABLES,
  },
});

/** Notes about one attendee. */
export const attendeeNotes = noteTargets.of("attendee");

/** Group notes by which record they are about — for a batch about one kind of
 *  record, where the id alone tells them apart. Input order is kept per group. */
export const groupNotesByTargetId = <Note extends { entityId: number }>(
  notes: Note[],
): Map<number, Note[]> => Map.groupBy(notes, (note) => note.entityId);

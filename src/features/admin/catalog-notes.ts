/**
 * The group and listing note features. Notes are owner-key encrypted, so the
 * staff floor (owner + manager) is who can read and write them — the same
 * audience the attendee notes declare.
 *
 * The shared record-notes factory supplies the four routes and the page
 * banner wiring. This module only says how each kind loads and names its
 * records.
 */

import { getGroupById } from "#db/groups.ts";
import { getListingWithCount } from "#db/listings/records.ts";
import { recordNoteFeature } from "./record-notes.ts";

const catalogNoteFeature = <Record extends { id: number; name: string }>(
  entityKind: "group" | "listing",
  basePath: string,
  route: "groupNote" | "listingNote",
  loadRecord: (id: number) => Promise<Record | null>,
) =>
  recordNoteFeature({
    entityKind,
    loadRecord,
    nameOf: (record: Record) => record.name,
    noteBasePath: (id: number) => `${basePath}/${id}/note`,
    notePattern: `${basePath}/:id/note`,
    recordPagePath: (id: number) => `${basePath}/${id}`,
    route,
  });

/** The group's note routes and its page banner wiring. */
export const groupNoteFeature = catalogNoteFeature(
  "group",
  "/admin/groups",
  "groupNote",
  getGroupById,
);

/** The listing's note routes and its page banner wiring. */
export const listingNoteFeature = catalogNoteFeature(
  "listing",
  "/admin/listing",
  "listingNote",
  getListingWithCount,
);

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
import type { PageCtx, TabDef, TabPanel } from "#routes/admin/entity-pages.ts";
import type { AuthSession } from "#routes/auth.ts";
import { isOwnerRole, isStaffRole } from "#types";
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

export const staffOnly = (_entity: unknown, session: AuthSession): boolean =>
  isStaffRole(session.adminLevel);

/** Only the selected staff tab reads customer data. Its result supplies
 * the panel and the notes above it. */
export const catalogTabs = <Entity, Data>(
  overview: (entity: Entity, canViewLedger: boolean) => Promise<Data>,
  roster: (entity: Entity, ctx: PageCtx) => Promise<Data>,
  display: (entity: Entity, ctx: PageCtx, data: Data) => Promise<TabPanel>,
): TabDef<Entity>[] => {
  const tab = (
    slug: string,
    labelKey: string,
    load: typeof roster,
  ): TabDef<Entity> => ({
    labelKey,
    loadPanel: async (entity, ctx) =>
      display(entity, ctx, await load(entity, ctx)),
    slug,
    visible: staffOnly,
  });
  return [
    tab("", "entity.tab.overview", (entity, ctx) =>
      overview(entity, isOwnerRole(ctx.session.adminLevel)),
    ),
    tab("attendees", "entity.tab.attendees", roster),
  ];
};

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

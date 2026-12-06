// effects: pure
/**
 * What a link points at.
 *
 * The naming and the SQL come from the shared record-target vocabulary. This
 * module says which kinds a link can point at, which columns hold them, and the
 * statements that keep a record's links with it. A write checks the target
 * exists through the same vocabulary.
 */

import {
  defineRecordTarget,
  type RecordTarget,
  type RecordTargets,
} from "#db/record-target.ts";
import { tables } from "#db/select/tables.ts";
import type { SqlStatement } from "#db/sql.ts";
import { deleteFrom, update } from "#db/write.ts";
import { EXTERNAL_LINK_KINDS, type ExternalLinkKind } from "./types.ts";

/** The table the links live in. Trusted constant, never input. */
const LINK_TABLE = tables.external_source_links;

/** The columns a link stores its record target in. */
const LINK_COLUMNS = { id: "link_id", kind: "link_type" };

/** One record an external id refers to: its kind, and which one of that kind. */
export type ExternalLinkTarget = RecordTarget<ExternalLinkKind>;

/** How to name and ask for the records external ids refer to. Each kind names
 *  its table, so a write can insist the record is really there. */
export const externalLinkTargets: RecordTargets<ExternalLinkKind> =
  defineRecordTarget({
    columns: LINK_COLUMNS,
    kinds: EXTERNAL_LINK_KINDS,
    tables: {
      attendee: "attendees",
      group: "groups",
      listing: "listings",
      review: "reviews",
    },
  });

/** Delete the links that name one record. A record delete owns its links the
 *  way it owns its notes and image uses. */
export const clearExternalLinksStatement = (
  target: ExternalLinkTarget,
): SqlStatement =>
  deleteFrom(LINK_TABLE).where(() => externalLinkTargets.where(target));

/** Delete the links that name any of the records another query chooses. */
export const clearExternalLinksForIdsStatement = (
  kind: ExternalLinkKind,
  ids: SqlStatement,
): SqlStatement =>
  deleteFrom(LINK_TABLE).where(() =>
    externalLinkTargets.whereChosenBy(kind, ids),
  );

/** Move the links that name one record to another record, as a merge does. */
export const repointExternalLinksStatement = (
  kind: ExternalLinkKind,
  sourceId: number,
  targetId: number,
): SqlStatement =>
  update(tables.external_source_links, { linkId: targetId }).where({
    linkId: sourceId,
    linkType: kind,
  });

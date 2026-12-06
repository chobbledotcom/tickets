/** Claim an external id inside the transaction that creates its record. */

import { unclaimedIndexCondition } from "#db/blind-index-writes.ts";
import type { TxScope } from "#db/client.ts";
import { encoded } from "#db/codecs/decode.ts";
import { executeChangedRowIn } from "#db/guarded-writes.ts";
import { readOneRow } from "#db/read.ts";
import { wholeCondition } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { insertInto } from "#db/write.ts";
import { namedError } from "#shared/named-error.ts";
import { nowIso } from "#shared/now.ts";
import { externalLinkIndex } from "./queries.ts";
import { type ExternalLinkTarget, externalLinkTargets } from "./target.ts";
import type { ExternalLinkKind } from "./types.ts";

/** Another write linked a record to this external id first. */
export class ExternalIdTaken extends namedError("ExternalIdTaken") {}

/** The record that one source already links to one external id, or null when
 *  no record holds it. Null is the normal answer for a first create. */
export const holderOfExternalIdOrNull = async (
  sourceId: number,
  externalId: string,
): Promise<{ linkId: number; linkType: ExternalLinkKind } | null> =>
  readOneRow(
    from(tables.external_source_links)
      .where({
        externalIdIndex: await externalLinkIndex(sourceId, externalId),
        sourceId,
      })
      .sortedBy("id")
      .limit(1)
      .pick("linkId", "linkType"),
  );

/** The guard rolls back a new record if another write claims its id first. */
export const linkNewRecord = async (
  tx: TxScope,
  sourceId: number,
  externalId: string,
  target: ExternalLinkTarget,
): Promise<void> => {
  const index = await externalLinkIndex(sourceId, externalId);
  const statement = insertInto(
    tables.external_source_links,
    await encoded(tables.external_source_links, {
      created: nowIso(),
      externalId,
      externalIdIndex: index,
      linkId: target.id,
      linkType: target.kind,
      sourceId,
    }),
    {
      when: wholeCondition(
        unclaimedIndexCondition("external_id_index", index, [
          { scope: { source_id: sourceId }, table: "external_source_links" },
        ]),
      ),
    },
  );
  if (!(await executeChangedRowIn(tx, statement))) throw new ExternalIdTaken();
};

/** Link a new attendee to its external id in the create transaction. */
export const linkNewAttendee = (
  tx: TxScope,
  sourceId: number,
  externalId: string,
  attendeeId: number,
): Promise<void> =>
  linkNewRecord(
    tx,
    sourceId,
    externalId,
    externalLinkTargets.of("attendee")(attendeeId),
  );

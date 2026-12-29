/** The external source part of POST /api/admin/attendees. A body can name an
 * external source and the attendee's id there. The create stores the link in
 * its own transaction. A retry with the same id answers with the attendee that
 * the first run stored. */

import { getAttendeeRaw } from "#db/attendees/queries.ts";
import { records } from "#db/record-table.ts";
import {
  externalIdHeldRefusal,
  type LinkRefusal,
} from "#features/external-sources/db.ts";
import { holderOfExternalIdOrNull } from "#features/external-sources/new-record-link.ts";
import type { ExternalSource } from "#features/external-sources/types.ts";
import { type ParamFault, paramFault } from "#shared/param-faults.ts";
import { requireValue } from "#shared/required-value.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import type { Attendee } from "#types";

/** The source a create body names, and the attendee's id there. */
export type ApiExternalLink = { externalId: string; source: ExternalSource };

/** Look up the external source for a validated link reference. The read pins
 *  to the primary, so a source created just before is always found. */
export const resolveExternalLink = async (
  link: { readonly externalId: string; readonly sourceId: number } | undefined,
): Promise<Result<ApiExternalLink | undefined, ParamFault<"link">>> => {
  if (link === undefined) return okResult(undefined);
  const source = await records.external_sources.findPrimary(link.sourceId);
  if (source === null) {
    return errorResult(paramFault("link", "", "Unknown external source"));
  }
  return okResult({ externalId: link.externalId, source });
};

/** What a body's external id names in its source. It names nothing yet, or
 *  the attendee that an earlier create stored. It is refused when another kind
 *  of record holds the id. */
export type ExternalIdHolder =
  | { kind: "free" }
  | { attendee: Attendee; kind: "attendee" }
  | { kind: "refused"; refusal: LinkRefusal };

export const holderOfExternalLink = async ({
  externalId,
  source,
}: ApiExternalLink): Promise<ExternalIdHolder> => {
  const holder = await holderOfExternalIdOrNull(source.id, externalId);
  if (holder === null) return { kind: "free" };
  if (holder.linkType !== "attendee") {
    return {
      kind: "refused",
      refusal: externalIdHeldRefusal(holder.linkType, holder.linkId),
    };
  }
  return {
    attendee: requireValue(
      await getAttendeeRaw(holder.linkId),
      `Customer ${holder.linkId} is missing`,
    ),
    kind: "attendee",
  };
};

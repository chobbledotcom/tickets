/** The external source part of POST /api/admin/attendees. A body can name an
 * external source and the attendee's id there. The create stores the link in
 * its own transaction. A retry with the same id answers with the attendee that
 * the first run stored. */

import { getAttendeeRaw } from "#db/attendees/queries.ts";
import { holderOfExternalIdOrNull } from "#db/external-sources/new-record-link.ts";
import {
  externalIdHeldRefusal,
  type LinkRefusal,
} from "#db/external-sources/queries.ts";
import type { ExternalSource } from "#db/external-sources/types.ts";
import { records } from "#db/record-table.ts";
import { paramFault } from "#shared/param-faults.ts";
import { requireValue } from "#shared/required-value.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import type { Attendee } from "#types";
import type { AttendeeBody } from "./api-attendee-body.ts";
import {
  type ExternalLinkRefusal,
  externalLinkReference,
} from "./api-external-sources.ts";

/** The source a create body names, and the attendee's id there. */
export type ApiExternalLink = { externalId: string; source: ExternalSource };

/** The link a create body asks for: both fields, or neither. The source read
 *  pins to the primary, so a source created just before is always found. */
export const parseExternalLink = async (
  body: AttendeeBody,
): Promise<Result<ApiExternalLink | undefined, ExternalLinkRefusal>> => {
  const link = externalLinkReference(body);
  if (!link.ok) return link;
  if (link.value === undefined) return okResult(undefined);
  const source = await records.external_sources.findPrimary(
    link.value.sourceId,
  );
  if (source === null) {
    return errorResult(paramFault("link", "", "Unknown external source"));
  }
  return okResult({ externalId: link.value.externalId, source });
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

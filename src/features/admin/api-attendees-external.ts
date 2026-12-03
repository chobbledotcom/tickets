/** Match an attendee create to the record that already holds its external id. */

import { getAttendeeRaw } from "#db/attendees/queries.ts";
import { holderOfExternalIdOrNull } from "#db/external-sources/new-record-link.ts";
import {
  externalIdHeldRefusal,
  type LinkRefusal,
} from "#db/external-sources/queries.ts";
import { requireValue } from "#shared/required-value.ts";
import type { Attendee } from "#types";
import type { ApiExternalLink } from "./api-external-sources.ts";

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
      `Attendee ${holder.linkId} is missing`,
    ),
    kind: "attendee",
  };
};

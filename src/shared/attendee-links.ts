// effects: pure
import { isServicing } from "#db/attendees/kind.ts";
import { adminRecordPath } from "#shared/admin-surface.ts";

export type AttendeeLinkTarget = {
  id: number;
  kind: string | null | undefined;
};

/** The bounded lookups that a link back to an attendee or a service event
 *  needs. One holds the decrypted name to show. The other holds the kind that
 *  picks the detail page. Both come from the same row, so an id in one is in
 *  the other unless the row was deleted between the two reads. */
export type AttendeeLinkRefs = {
  kinds: Map<number, string>;
  names: Map<number, string>;
};

export const attendeeDestination = (
  kind: AttendeeLinkTarget["kind"],
): "servicingEdit" | "attendee" =>
  isServicing(kind) ? "servicingEdit" : "attendee";

/** Admin detail path for an attendee-like row. */
export const attendeeAdminPath = ({ id, kind }: AttendeeLinkTarget): string =>
  adminRecordPath(attendeeDestination(kind), id);

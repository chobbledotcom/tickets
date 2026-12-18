// effects: pure
import { isServicing } from "#db/attendees/kind.ts";
import type { AdminSurfaceContext } from "#shared/admin-surface/definitions.ts";
import {
  adminDestinationAllowed,
  adminRecordPath,
} from "#shared/admin-surface.ts";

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

/** Admin detail path when the viewer's surface allows opening that destination,
 * or null when the target is unavailable (for example servicing off or read-only). */
export const attendeeAdminHref = (
  target: AttendeeLinkTarget,
  surface: AdminSurfaceContext,
): string | null =>
  adminDestinationAllowed(attendeeDestination(target.kind), surface)
    ? attendeeAdminPath(target)
    : null;

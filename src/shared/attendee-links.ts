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

/** The name and kind of each attendee or service event that still exists. */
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

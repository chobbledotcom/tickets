// effects: pure
import { isServicing } from "#db/attendees/kind.ts";
import { adminRecordPath } from "#shared/admin-surface/index.ts";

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

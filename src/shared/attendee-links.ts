// effects: pure
import { isServicing } from "#db/attendees/kind.ts";

export type AttendeeLinkTarget = {
  id: number;
  kind: string | null | undefined;
};

/** The name and kind of each attendee or service event that still exists. */
export type AttendeeLinkRefs = {
  kinds: Map<number, string>;
  names: Map<number, string>;
};

/** Admin detail path for an attendee-like row. */
export const attendeeAdminPath = ({ id, kind }: AttendeeLinkTarget): string =>
  isServicing(kind) ? `/admin/servicing/${id}` : `/admin/attendees/${id}`;

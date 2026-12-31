import { defineAdminRoutes } from "#features/admin/route-tables.ts";

/**
 * Owner notes are encrypted with the owner public key. The read paths derive
 * the request private key, which an admin session always has, because the same
 * key decrypts attendee PII. Every action carries a `return_url`, so the
 * operator lands back where they were.
 */

import { getAttendeeOrNull } from "#db/attendees/queries.ts";
import {
  bindNoteRoutes,
  recordNoteFeature,
} from "#features/admin/record-notes.ts";
import { requireRequestPrivateKey } from "#shared/session/private-key.ts";

/** The attendee's note routes and its page banner wiring. Attendee pages are
 * staff-visible, and the note routes declare the same staff floor. */
export const attendeeNoteFeature = recordNoteFeature({
  entityKind: "attendee",
  loadRecord: async (attendeeId) =>
    getAttendeeOrNull(attendeeId, await requireRequestPrivateKey()),
  nameOf: (attendee) => attendee.name,
  noteBasePath: (attendeeId) => `/admin/attendee/${attendeeId}/note`,
  notePattern: "/admin/attendee/:attendeeId/note",
  recordPagePath: (attendeeId) => `/admin/attendees/${attendeeId}`,
  route: "attendeeNote",
});

export const adminHandlers = defineAdminRoutes({
  ...bindNoteRoutes(
    "/admin/attendee",
    "attendeeId",
    attendeeNoteFeature.routes,
  ),
});

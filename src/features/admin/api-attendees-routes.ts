/**
 * Admin JSON API route table for attendee create and update endpoints.
 */

import type { RouteHandlerFn } from "#features/router.ts";
import { handleCreateAttendee } from "./api-attendees.ts";
import { handleUpdateAttendee } from "./api-attendees-update.ts";

export const apiHandlers: Record<string, RouteHandlerFn> = {
  "POST /api/admin/attendees": handleCreateAttendee,
  "PUT /api/admin/attendees/:attendeeId": handleUpdateAttendee,
};

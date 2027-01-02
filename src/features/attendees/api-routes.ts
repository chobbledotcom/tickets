/**
 * Admin JSON API route table for attendee create and update endpoints.
 */

import type { RouteHandlerFn } from "#features/http/router.ts";
import { handleCreateAttendee } from "./api-create.ts";
import { handleUpdateAttendee } from "./api-update.ts";

export const apiHandlers: Record<string, RouteHandlerFn> = {
  "POST /api/admin/attendees": handleCreateAttendee,
  "PUT /api/admin/attendees/:attendeeId": handleUpdateAttendee,
};

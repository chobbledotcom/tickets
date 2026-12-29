/**
 * Stubbable atomic attendee operations.
 *
 * Tests replace entries on `attendeesApi` to simulate capacity races and
 * atomic-write failures without touching the database. Callers read each
 * method from this object at call time so those replacements take effect.
 */

import {
  checkBatchAvailabilityImpl,
  checkListingAvailability,
} from "#db/attendees/capacity/checks.ts";
import { applyAttendeeAtomicEdit } from "./atomic-update.ts";
import { createAttendeeAtomicImpl, createBookingAtomic } from "./create.ts";

/** Stubbable API for testing atomic operations */
export const attendeesApi = {
  applyAttendeeAtomicEdit,
  checkBatchAvailability: checkBatchAvailabilityImpl,
  createAttendeeAtomic: createAttendeeAtomicImpl,
  createBookingAtomic,
  hasAvailableSpots: checkListingAvailability,
};

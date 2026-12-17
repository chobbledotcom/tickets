/**
 * Atomic attendee creation for fixtures that need the row to exist. A refused
 * create throws where the data is seeded and names its reason, so a mis-wired
 * test fails at the fixture instead of asserting against a row that never
 * landed.
 */

import { stub } from "@std/testing/mock";
import type { AttendeeInput, ListingBooking } from "#db/attendee-types.ts";
import { attendeesApi } from "#db/attendees/api.ts";
import type { Attendee } from "#types";
import { bookedAttendee } from "./attendee-payments.ts";

/** Create one attendee and return it; a refused create throws. */
export const createAttendeeOrThrow = async (
  input: AttendeeInput,
): Promise<Attendee> =>
  bookedAttendee(await attendeesApi.createAttendeeAtomic(input));

/** Book one attendee onto `bookings` and return its id, with the email derived
 *  from the name. Callers book onto listings with room, so a failed create is a
 *  broken test rather than a case to handle. */
export const bookTestAttendeeId = async (
  bookings: ListingBooking[],
  name: string,
  email = `${name.toLowerCase()}@test.com`,
): Promise<number> =>
  (await createAttendeeOrThrow({ bookings, email, name })).id;

/** Both requests see a free external id. The winner commits before the loser writes. */
export const raceAttendeeCreates = async (
  book: (name: string) => Promise<Response>,
): Promise<readonly [Response, Response]> => {
  const ready = Promise.withResolvers<void>();
  const winner = (async () => {
    await ready.promise;
    return book("Winner");
  })();
  const create = attendeesApi.createAttendeeAtomic;
  using _pause = stub(attendeesApi, "createAttendeeAtomic", async (...args) => {
    if (args[0].name === "Loser") {
      ready.resolve();
      await winner;
    }
    return create(...args);
  });
  const loser = await book("Loser");
  // Also send the second request if the first returns before the write.
  ready.resolve();
  return [await winner, loser];
};

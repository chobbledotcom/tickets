/**
 * Atomic attendee creation for fixtures that need the row to exist. A refused
 * create throws where the data is seeded and names its reason, so a mis-wired
 * test fails at the fixture instead of asserting against a row that never
 * landed.
 */

import { stub } from "@std/testing/mock";
import type { AttendeeInput } from "#db/attendee-types.ts";
import { attendeesApi } from "#db/attendees/api.ts";
import type { Attendee } from "#types";

/** Create one attendee and return it; a refused create throws. */
export const createAttendeeOrThrow = async (
  input: AttendeeInput,
): Promise<Attendee> => {
  const created = await attendeesApi.createAttendeeAtomic(input);
  if (!created.success) throw new Error(`create refused: ${created.reason}`);
  return created.attendees[0]!;
};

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

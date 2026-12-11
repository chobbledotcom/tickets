/** A real merge form kept open while another owner window starts a refund. */

import { expect } from "@std/expect";
import { getAttendeeOrNull } from "#db/attendees/queries.ts";
import { queryAll } from "#db/client.ts";
import { sql } from "#db/sql.ts";
import {
  fillInAndSend,
  fillSelectedAndSend,
} from "#test/specs/support/form-controls.ts";
import { buyFreePlaceThroughPublicPage } from "#test/specs/support/refund-safety/journeys.ts";
import {
  refundSafety,
  type SafetyBooking,
  safetyBooking,
} from "#test/specs/support/refund-safety/state.ts";
import type { StoryJourney, TicketsWorld } from "#test/specs/support/world.ts";
import { getTestPrivateKey } from "#test-utils/crypto.ts";
import { usableInputsOfKind } from "#test-utils/test-browser/forms.ts";
import type { SelectedForm } from "#test-utils/test-browser/pressing.ts";
import type { TestBrowser } from "#test-utils/test-browser.ts";
import type { Attendee } from "#types";
import { openAttendeeActions, type RefundWindows } from "./windows.ts";

const MERGE_BUTTON = "Merge and delete source customer";

interface KeptMergeForm {
  readonly page: TestBrowser["page"];
  readonly selected: SelectedForm;
  readonly values: Record<string, string>;
}

const keptForms = new WeakMap<TicketsWorld, KeptMergeForm>();

const requiredFreeAttendeeId = (world: TicketsWorld): number => {
  if (world.duplicateId === undefined) {
    throw new Error("The second Alice has not booked a free place");
  }
  return world.duplicateId;
};

const requiredPaidToken = (world: TicketsWorld): string => {
  if (world.duplicateToken === undefined) {
    throw new Error("The paid Alice has no ticket token for the merge search");
  }
  return world.duplicateToken;
};

/** An attendee record, or nothing when the id no longer resolves. */
type AttendeeOrNull = Attendee | null;

const attendeeOrNull = async (attendeeId: number) =>
  await getAttendeeOrNull(attendeeId, await getTestPrivateKey());

const attendeePair = (paidId: number, freeId: number) =>
  Promise.all([attendeeOrNull(paidId), attendeeOrNull(freeId)]);

type ActsOnPaidBooking<Args extends unknown[], Answer> = StoryJourney<
  [who: string, ...Args],
  Answer
>;

function withPaidBooking<Args extends unknown[], Answer>(
  action: (
    world: TicketsWorld,
    booking: SafetyBooking,
    ...args: Args
  ) => Promise<Answer>,
): ActsOnPaidBooking<Args, Answer> {
  return (world, who, ...args) =>
    action(world, safetyBooking(world, who), ...args);
}

const withPaidAndFreeAttendees = <Answer>(
  action: OnPaidAndFreeAttendees<Answer>,
): ActsOnPaidBooking<[], Answer> =>
  withPaidBooking(async (world, paid) => {
    const freeId = requiredFreeAttendeeId(world);
    const [paidAttendee, freeAttendee] = await attendeePair(
      paid.attendeeId,
      freeId,
    );
    return await action(world, paid, freeId, paidAttendee, freeAttendee);
  });

/** Give the second Alice a real free booking and keep the paid ticket token. */
export const buyDuplicateFreePlace: ActsOnPaidBooking<
  [listingName: string],
  void
> = withPaidBooking(async (world, paid, listingName) => {
  const paidAttendee = await getAttendeeOrNull(
    paid.attendeeId,
    await getTestPrivateKey(),
  );
  if (paidAttendee === null) {
    throw new Error(`The paid booking for ${paid.who} disappeared`);
  }
  world.duplicateToken = paidAttendee.ticket_token;
  world.duplicateId = await buyFreePlaceThroughPublicPage(
    world,
    paid.who,
    listingName,
  );
});

/** Search from the free booking's Actions page and keep its rendered merge. */
export const openMergeChoicesInSecondWindow = async (
  world: TicketsWorld,
  windows: RefundWindows,
): Promise<void> => {
  const targetId = requiredFreeAttendeeId(world);
  const browser = windows.second;
  await openAttendeeActions(browser, targetId, "the free Alice");
  await fillInAndSend(browser, { token: requiredPaidToken(world) }, "Search");
  expect(browser.containsText("Merge Preview")).toBe(true);
};

const sourceChoices = (form: HTMLFormElement): Record<string, string> =>
  Object.fromEntries(
    usableInputsOfKind(form, "radio")
      .filter(
        (input) => input.name.startsWith("pii_") && input.value === "source",
      )
      .map((input) => [input.name, input.value]),
  );

/** Keep every paid-source detail the rendered form lets the owner choose. */
export const choosePaidDetails = (
  world: TicketsWorld,
  windows: RefundWindows,
): void => {
  const browser = windows.second;
  const selected = browser.selectForm(MERGE_BUTTON);
  keptForms.set(world, {
    page: browser.page,
    selected,
    values: sourceChoices(selected.form),
  });
};

/** The merge the second owner window kept, pressed from that same window. */
type SubmitsKeptMerge = (
  world: TicketsWorld,
  windows: RefundWindows,
) => Promise<TestBrowser>;

/** Submit exactly the merge form and source choices the owner kept open. */
export const submitKeptMerge: SubmitsKeptMerge = async (world, windows) => {
  const kept = keptForms.get(world);
  if (kept === undefined) {
    throw new Error("The owner has not chosen what the merge should keep");
  }
  const browser = windows.second;
  if (browser.page !== kept.page) {
    throw new Error("The merge form changed before the owner pressed it");
  }
  await fillSelectedAndSend(browser, kept.selected, kept.values);
  return browser;
};

interface BookingRow {
  readonly attendee_id: number;
  readonly listing_id: number;
}

interface MovedPaymentRow {
  readonly attendee_id: number;
  readonly protected_state: string;
}

/** The shape of a post-merge check: the paid booking, the free merge target,
 * and both attendee records. */
type OnPaidAndFreeAttendees<Answer> = (
  world: TicketsWorld,
  paid: SafetyBooking,
  freeId: number,
  paidAttendee: AttendeeOrNull,
  freeAttendee: AttendeeOrNull,
) => Promise<Answer>;

/** Confirm a successful merge moved the dangerous payment row onto the free
 * attendee without copying the source's legacy payment field. */
const rememberMovedPayment: OnPaidAndFreeAttendees<void> = async (
  world,
  paid,
  targetId,
  source,
  target,
) => {
  const paymentRows = await queryAll<MovedPaymentRow>(
    sql`SELECT attendee_id, protected_state
       FROM processed_payments
      WHERE payment_session_id = ${paid.sessionId}`,
  );
  expect(source).toBeNull();
  if (target === null) throw new Error("The free merge target disappeared");
  expect(target.payment_id).toBe("");
  expect(paymentRows).toEqual([
    { attendee_id: targetId, protected_state: "unrecorded" },
  ]);
  refundSafety(world).bookings.set(paid.who, {
    ...paid,
    attendeeId: targetId,
  });
  world.attendeeId = targetId;
};

/** The step that runs the moved-payment check and keeps the target attendee
 * as the one the rest of the visitor journey must open. */
export const rememberMovedPaymentWork: ActsOnPaidBooking<[], void> =
  withPaidAndFreeAttendees(rememberMovedPayment);

/** Both attendee records and their original booking rows survived the race. */
const expectBothPresent: OnPaidAndFreeAttendees<void> = async (
  world,
  paid,
  freeId,
  paidAttendee,
  freeAttendee,
) => {
  const freeListingId = world.listingId;
  if (freeListingId === undefined) {
    throw new Error("The free Workshop listing was not remembered");
  }
  const rows = await queryAll<BookingRow>(
    sql`SELECT attendee_id, listing_id FROM listing_attendees
   WHERE (attendee_id = ${paid.attendeeId} AND listing_id = ${paid.listingId})
      OR (attendee_id = ${freeId} AND listing_id = ${freeListingId})
   ORDER BY attendee_id`,
  );
  expect(paidAttendee?.name).toBe(paid.who);
  expect(freeAttendee?.name).toBe(paid.who);
  expect(rows).toHaveLength(2);
  expect(rows).toContainEqual({
    attendee_id: paid.attendeeId,
    listing_id: paid.listingId,
  });
  expect(rows).toContainEqual({
    attendee_id: freeId,
    listing_id: freeListingId,
  });
};

export const expectBothBookingsPresent: ActsOnPaidBooking<[], void> =
  withPaidAndFreeAttendees(expectBothPresent);

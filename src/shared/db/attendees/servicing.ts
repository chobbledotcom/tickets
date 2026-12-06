import { logActivity } from "#db/activity-log.ts";
import type { ListingBooking } from "#db/attendee-types.ts";
import { attendeesApi } from "#db/attendees/api.ts";
import {
  type ExistingLine,
  loadExistingLines,
} from "#db/attendees/atomic-update.ts";
import { deleteAttendee } from "#db/attendees/delete.ts";
import { SERVICING_KIND } from "#db/attendees/kind.ts";
import { decryptAttendeeFields } from "#db/attendees/pii.ts";
import { loadAttendeeRows } from "#db/attendees/queries.ts";
import { type AttendeeRowFor, getAttendees } from "#db/attendees/select.ts";
import { costListingId, loadCostRow } from "#db/attendees/service-cost-legs.ts";
import {
  matchingServiceCostReplayId,
  postServiceCostAdjustment,
  postServiceCostRecord,
  serviceCostTransfer,
} from "#db/attendees/service-cost-store.ts";
import {
  assertServicingEditInput,
  assertServicingInput,
  bookingFromRow,
  buildDuplicateServicingInput,
  desiredLines,
  desiredLinesFromExisting,
  formatServicingCapacityError,
  normalizedCreateInput,
  servicingPii,
} from "#db/attendees/servicing-rules.ts";
import { queryOne } from "#db/client.ts";
import { listingNamesByIds } from "#db/listings/records.ts";
import {
  type AttendeeAnswersBatch,
  getAttendeeAnswersBatch,
  textAnswersOf,
} from "#db/questions/attendee-answers/reads.ts";
import {
  type AttendeeAnswerSet,
  saveAttendeeAnswers,
} from "#db/questions/attendee-answers/save.ts";
import { sql } from "#db/sql.ts";
import { sumOf } from "#fp";
import type { AttendeeUpdateFailureReason } from "#shared/attendee-failures.ts";
import type { Attendee } from "#types";

/** Answer chosen for a service event custom question (questionId is derived). */
export type ServicingQuestionAnswer = {
  answerId: number;
};

export type ServicingEventInput = {
  name: string;
  bookings: ListingBooking[];
  allowOverbook?: boolean;
  questionAnswers?: ServicingQuestionAnswer[];
};

export type ServicingEvent = {
  id: number;
  kind: typeof SERVICING_KIND;
  name: string;
  ticketToken: string;
  bookings: ListingBooking[];
};

/** One booking line of a service event. */
export type ServicingBookingSummary = {
  listingId: number;
  quantity: number;
};

/** A service event summary grouped by attendee for lists and dashboards. */
export type ServicingEventSummary = {
  bookings: ServicingBookingSummary[];
  /** Earliest booking date (rows are read date-then-id ordered). */
  date: string | null;
  id: number;
  name: string;
  totalQuantity: number;
};

type ServicingRow = Attendee & { kind: string };

type ServicingSummaryRow = AttendeeRowFor;

const joinedListingNames = async (ids: number[]): Promise<string> => {
  const names = await listingNamesByIds(ids);
  return ids
    .map((id) => names.get(id))
    .filter((name): name is string => Boolean(name))
    .join(", ");
};

const servicingRefusalError = async (failure: {
  listingIds: number[];
  reason: AttendeeUpdateFailureReason;
}): Promise<Error> =>
  new Error(
    formatServicingCapacityError(
      failure.reason,
      await joinedListingNames(failure.listingIds),
    ),
  );

const saveServicingAnswers = (
  attendeeId: number,
  answers: ServicingEventInput["questionAnswers"],
): Promise<void> =>
  answers === undefined
    ? Promise.resolve()
    : saveAttendeeAnswers(
        new Map([[attendeeId, { answerIds: answers.map((a) => a.answerId) }]]),
      );

const requestKey = async (): Promise<CryptoKey> => {
  const { requireRequestPrivateKey } = await import(
    "#shared/session-private-key.ts"
  );
  return requireRequestPrivateKey();
};

const rowsToServicingEvent = async (
  rows: ServicingRow[],
): Promise<ServicingEvent> => {
  const attendee = await decryptAttendeeFields(rows[0]!, await requestKey());
  return {
    bookings: rows
      .filter((row) => row.listing_id > 0)
      .map((row) =>
        bookingFromRow({
          end_at: row.end_date ? `${row.end_date}T00:00:00.000Z` : null,
          listing_id: row.listing_id,
          quantity: row.quantity,
          start_at: row.date ? `${row.date}T00:00:00Z` : null,
        }),
      ),
    id: attendee.id,
    kind: SERVICING_KIND,
    name: attendee.name,
    ticketToken: attendee.ticket_token,
  };
};

export const getServicingEvent = async (
  id: number,
): Promise<ServicingEvent | null> => {
  const rows = await loadAttendeeRows({
    join: "left",
    order: "start_then_listing",
    where: { attendeeIds: [id], kind: "servicing" },
  });
  return rows.length > 0 ? rowsToServicingEvent(rows) : null;
};

export const createServicingEvent = async (
  input: ServicingEventInput,
): Promise<ServicingEvent> => {
  const name = assertServicingInput(input);
  const createResult = await attendeesApi.createAttendeeAtomic(
    normalizedCreateInput(input, name),
  );
  if (!createResult.success) {
    throw await servicingRefusalError(createResult);
  }
  const id = createResult.attendees[0]!.id;
  // Compensate if post-create side effects fail so no partial event remains.
  try {
    await saveServicingAnswers(id, input.questionAnswers);
    await logActivity(
      `Service event '${name}' created`,
      input.bookings[0]!.listingId,
      id,
    );
  } catch (error) {
    await deleteAttendee(id);
    throw error;
  }
  return (await getServicingEvent(id))!;
};

const servicingEventRowsToSummaries = async (
  rows: ServicingSummaryRow[],
  privateKey: CryptoKey,
): Promise<ServicingEventSummary[]> => {
  const byAttendee = Map.groupBy(rows, (row) => row.id);
  return Promise.all(
    [...byAttendee.values()].map(async (group) => {
      const attendee = await decryptAttendeeFields(group[0]!, privateKey);
      const bookings: ServicingBookingSummary[] = group.map((row) => ({
        listingId: row.listing_id,
        quantity: row.quantity,
      }));
      return {
        bookings,
        date: group[0]!.date,
        id: attendee.id,
        name: attendee.name,
        totalQuantity: sumOf(
          (booking: ServicingBookingSummary) => booking.quantity,
        )(bookings),
      };
    }),
  );
};

const getServicingEventRows = (
  today?: string,
): Promise<ServicingSummaryRow[]> =>
  getAttendees({
    fields: [],
    order: "upcoming",
    where: {
      kind: "servicing",
      realLinesOnly: true,
      ...(today === undefined ? {} : { upcomingFrom: today }),
    },
  });

export const getAllServicingEvents = async (
  privateKey: CryptoKey,
): Promise<ServicingEventSummary[]> => {
  const rows = await getServicingEventRows();
  return servicingEventRowsToSummaries(rows, privateKey);
};

export const getUpcomingServicingEvents = async (
  privateKey: CryptoKey,
  today: string,
): Promise<ServicingEventSummary[]> => {
  const rows = await getServicingEventRows(today);
  return servicingEventRowsToSummaries(rows, privateKey);
};

const restoreServicingState = async (
  id: number,
  before: ServicingEvent,
  existingBefore: ExistingLine[],
  answersBefore: AttendeeAnswerSet,
): Promise<void> => {
  await attendeesApi.applyAttendeeAtomicEdit(
    id,
    servicingPii(before.name, before.ticketToken),
    desiredLinesFromExisting(existingBefore),
    { allowOverbook: true },
  );
  await saveAttendeeAnswers(new Map([[id, answersBefore]]));
};

const snapshotAnswerSet = (
  id: number,
  batch: AttendeeAnswersBatch,
): AttendeeAnswerSet => ({
  answerIds: batch.answerIds.get(id) ?? [],
  textAnswers: textAnswersOf(batch.textAnswers.get(id) ?? new Map()),
});

export const updateServicingEvent = async (
  id: number,
  input: ServicingEventInput,
): Promise<ServicingEvent> => {
  const name = assertServicingEditInput(input);
  const current = await getServicingEvent(id);
  if (!current) throw new Error("servicing event not found");
  const [existingBefore, answersBeforeBatch] = await Promise.all([
    loadExistingLines(id),
    getAttendeeAnswersBatch([id], {
      privateKey: await requestKey(),
      texts: true,
    }),
  ]);
  const answersBefore = snapshotAnswerSet(id, answersBeforeBatch);
  const editResult = await attendeesApi.applyAttendeeAtomicEdit(
    id,
    servicingPii(name, current.ticketToken),
    desiredLines(input, existingBefore),
    { allowOverbook: input.allowOverbook ?? false },
  );
  if (!editResult.success) {
    throw await servicingRefusalError(editResult);
  }
  // Compensate if answer persistence fails so edits do not land half-applied.
  try {
    await saveServicingAnswers(id, input.questionAnswers);
  } catch (error) {
    await restoreServicingState(id, current, existingBefore, answersBefore);
    throw error;
  }
  return (await getServicingEvent(id))!;
};

export const deleteServicingEvent = async (id: number): Promise<void> => {
  if (!(await getServicingEvent(id))) {
    throw new Error("servicing event not found");
  }
  await deleteAttendee(id);
};

export const duplicateServicingEvent = async (
  id: number,
): Promise<ServicingEvent> => {
  const original = await getServicingEvent(id);
  if (!original) throw new Error("servicing event not found");
  return createServicingEvent(buildDuplicateServicingInput(original));
};

export type RecordServiceCostInput = {
  servicingId: number;
  listingId: number;
  amount: number;
  occurredAt: string;
  memo: string;
  reference?: string | undefined;
};

/** True when the servicing event holds a booking for `listingId`. */
export const servicingHoldsListing = async (
  servicingId: number,
  listingId: number,
): Promise<boolean> => {
  const row = await queryOne<{ one: number }>(
    sql`SELECT 1 AS one
       FROM attendees AS attendee
       JOIN listing_attendees AS booking ON booking.attendee_id = attendee.id
      WHERE attendee.id = ${servicingId}
        AND attendee.kind = ${SERVICING_KIND}
        AND booking.listing_id = ${listingId}
      LIMIT 1`,
  );
  return row !== null;
};

const assertServicingHoldsListing = async (
  servicingId: number,
  listingId: number,
): Promise<void> => {
  if (!(await servicingHoldsListing(servicingId, listingId))) {
    throw new Error("service cost must target a held listing");
  }
};

export const recordServiceCost = async (
  input: RecordServiceCostInput,
): Promise<number> => {
  if (!Number.isSafeInteger(input.amount) || input.amount <= 0) {
    throw new Error("service cost amount must be a positive integer");
  }
  await assertServicingHoldsListing(input.servicingId, input.listingId);
  const transfer = await serviceCostTransfer(input);
  const priorId = await matchingServiceCostReplayId(input, transfer.reference);
  if (priorId !== null) return priorId;
  return postServiceCostRecord(input, transfer, transfer.memo!);
};

/** True when `costId` belongs to `servicingId` in `service_costs`. */
export const costBelongsToServicing = async (
  costId: number,
  servicingId: number,
): Promise<boolean> => {
  const row = await queryOne<{ n: number }>(
    sql`SELECT 1 AS n FROM service_costs WHERE transfer_id = ${costId} AND servicing_attendee_id = ${servicingId}`,
  );
  return row !== null;
};

export const editServiceCost = async (
  costId: number,
  update: { amount: number },
  servicingId?: number,
): Promise<void> => {
  if (!Number.isSafeInteger(update.amount) || update.amount <= 0) {
    throw new Error("service cost amount must be a positive integer");
  }
  const original = await loadCostRow(costId);
  const listingId = costListingId(original);
  if (servicingId !== undefined) {
    await assertServicingHoldsListing(servicingId, listingId);
  }
  await postServiceCostAdjustment(
    costId,
    listingId,
    original.amount,
    update.amount,
  );
};

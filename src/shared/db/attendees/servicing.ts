import { logActivity } from "#db/activity-log.ts";
import type { ListingBooking } from "#db/attendee-types.ts";
import { attendeesApi } from "#db/attendees/api.ts";
import {
  type ExistingLine,
  loadExistingLines,
  type UpdateAttendeeAtomicResult,
} from "#db/attendees/atomic-update.ts";
import { deleteAttendee } from "#db/attendees/delete.ts";
import { decryptAttendeeFields } from "#db/attendees/pii.ts";
import { loadAttendeeRows } from "#db/attendees/queries.ts";
import { type AttendeeRowFor, getAttendees } from "#db/attendees/select.ts";
import {
  costTargetOfRow,
  loadCostRow,
} from "#db/attendees/service-cost-legs.ts";
import {
  matchingServiceCostReplayId,
  postServiceCostAdjustment,
  postServiceCostRecord,
  serviceCostTransfer,
  servicingHoldsListingSql,
} from "#db/attendees/service-cost-store.ts";
import {
  assertServicingInput,
  bookingFromRow,
  buildDuplicateServicingInput,
  desiredLines,
  desiredLinesFromExisting,
  formatServicingCapacityError,
  normalizedCreateInput,
  resolvedServiceDate,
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
import { tables } from "#db/select/tables.ts";
import { type SqlStatement, sql } from "#db/sql.ts";
import { update } from "#db/write.ts";
import { sumOf } from "#fp";
import { firstOf, requireValue } from "#shared/required-value.ts";
import type { Attendee } from "#types";

/** Answer chosen for a service event custom question (questionId is derived). */
export type ServicingQuestionAnswer = {
  answerId: number;
};

export type ServicingEventInput = {
  name: string;
  bookings: ListingBooking[];
  date?: string | null;
  allowOverbook?: boolean;
  questionAnswers?: ServicingQuestionAnswer[];
};

export type ServicingEvent = {
  id: number;
  name: string;
  date: string | null;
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

const joinedListingNames = async (ids: number[]): Promise<string> => {
  const names = await listingNamesByIds(ids);
  return ids
    .map((id) => names.get(id))
    .filter((name): name is string => Boolean(name))
    .join(", ");
};

const servicingRefusalError = async (
  failure: Pick<
    Extract<UpdateAttendeeAtomicResult, { success: false }>,
    "listingIds" | "reason"
  >,
): Promise<Error> =>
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

const linkedRows = <Row extends { listing_id: number }>(rows: Row[]): Row[] =>
  rows.filter((row) => row.listing_id > 0);

const rowsToServicingEvent = async (
  rows: [ServicingRow, ...ServicingRow[]],
): Promise<ServicingEvent> => {
  const [first] = rows;
  const attendee = await decryptAttendeeFields(first, await requestKey());
  return {
    bookings: linkedRows(rows).map((row) =>
      bookingFromRow({
        end_at: row.end_date ? `${row.end_date}T00:00:00.000Z` : null,
        listing_id: row.listing_id,
        quantity: row.quantity,
        start_at: row.date ? `${row.date}T00:00:00Z` : null,
      }),
    ),
    date: first.date,
    id: attendee.id,
    name: attendee.name,
    ticketToken: attendee.ticket_token,
  };
};

export const getServicingEvent = async (
  id: number,
): Promise<ServicingEvent | null> => {
  const [first, ...rest] = await loadAttendeeRows({
    join: "left",
    order: "start_then_listing",
    where: { attendeeIds: [id], kind: "servicing" },
  });
  return first ? rowsToServicingEvent([first, ...rest]) : null;
};

const requireServicingEvent = async (id: number): Promise<ServicingEvent> =>
  requireValue(await getServicingEvent(id), "servicing event not found");

const prepareServicingCreate = (input: ServicingEventInput) => {
  const name = assertServicingInput(input);
  return { createInput: normalizedCreateInput(input, name), name };
};

export const createServicingEvent = async (
  input: ServicingEventInput,
): Promise<ServicingEvent> => {
  const { createInput, name } = prepareServicingCreate(input);
  const createResult = await attendeesApi.createAttendeeAtomic(createInput);
  if (!createResult.success) {
    throw await servicingRefusalError(createResult);
  }
  const [{ id }] = firstOf(
    createResult.attendees,
    "Servicing create returned no attendee",
  );
  const primaryListingId = input.bookings[0]?.listingId ?? null;
  // Compensate if post-create side effects fail so no partial event remains.
  try {
    await saveServicingAnswers(id, input.questionAnswers);
    await logActivity(`Service event '${name}' created`, primaryListingId, id);
  } catch (error) {
    await deleteAttendee(id);
    throw error;
  }
  return requireServicingEvent(id);
};

const servicingEventRowsToSummaries = async (
  rows: AttendeeRowFor[],
  privateKey: CryptoKey,
): Promise<ServicingEventSummary[]> => {
  const byAttendee = Map.groupBy(rows, (row) => row.id);
  return Promise.all(
    [...byAttendee.values()].map(async (group) => {
      const [first] = firstOf(group, "Servicing group had no rows");
      const attendee = await decryptAttendeeFields(first, privateKey);
      const bookings: ServicingBookingSummary[] = linkedRows(group).map(
        (row) => ({
          listingId: row.listing_id,
          quantity: row.quantity,
        }),
      );
      return {
        bookings,
        date: first.date,
        id: attendee.id,
        name: attendee.name,
        totalQuantity: sumOf(
          (booking: ServicingBookingSummary) => booking.quantity,
        )(bookings),
      };
    }),
  );
};

const getServicingEventRows = (today?: string): Promise<AttendeeRowFor[]> =>
  getAttendees({
    fields: [],
    join: "left",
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

const serviceDateUpdate = (
  id: number,
  serviceDate: string | null,
): SqlStatement => update(tables.attendees, { serviceDate }).where({ id });

const servicingEditOptions = (
  id: number,
  source: Pick<ServicingEventInput, "bookings" | "date">,
  allowOverbook: boolean,
) => ({
  allowEmptyLines: true,
  allowOverbook,
  work: {
    after: [serviceDateUpdate(id, resolvedServiceDate(source))],
    before: [],
  },
});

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
    servicingEditOptions(id, before, true),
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
  const name = assertServicingInput(input);
  const current = await requireServicingEvent(id);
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
    servicingEditOptions(id, input, input.allowOverbook ?? false),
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
  return requireServicingEvent(id);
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
  listingId: number | null;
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
    servicingHoldsListingSql(servicingId, listingId),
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
  const transfer = await serviceCostTransfer(input);
  const priorId = await matchingServiceCostReplayId(input, transfer.reference);
  if (priorId !== null) return priorId;
  return postServiceCostRecord(
    input,
    transfer,
    requireValue(transfer.memo, "Service cost transfer missing encrypted memo"),
  );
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
  costUpdate: { amount: number },
  servicingId?: number,
): Promise<void> => {
  if (!Number.isSafeInteger(costUpdate.amount) || costUpdate.amount <= 0) {
    throw new Error("service cost amount must be a positive integer");
  }
  const original = await loadCostRow(costId);
  const target = costTargetOfRow(original);
  if (servicingId !== undefined) {
    if (target.kind === "listing") {
      await assertServicingHoldsListing(servicingId, target.listingId);
    } else if (target.servicingId !== servicingId) {
      throw new Error("service cost does not belong to this service event");
    }
  }
  await postServiceCostAdjustment(
    costId,
    target,
    original.amount,
    costUpdate.amount,
  );
};

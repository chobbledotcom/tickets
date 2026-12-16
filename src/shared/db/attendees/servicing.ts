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
  type CostEditResult,
  postServiceCostAdjustment,
  postServiceCostRecord,
  serviceCostTransfer,
} from "#db/attendees/service-cost-store.ts";
import {
  assertServicingInput,
  bookingFromRow,
  buildDuplicateServicingInput,
  desiredLines,
  desiredLinesFromExisting,
  formatServicingCapacityError,
  holdsSignatureFromRows,
  normalizedCreateInput,
  resolvedServiceDate,
  ServiceCostInputError,
  StaleServicingEditError,
  servicingPii,
  servicingRevisionGuardSql,
  servicingStateRevision,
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

const firstRowDate = <Row extends { date: string | null }>(
  rows: readonly Row[],
): string | null => rows.find((row) => row.date !== null)?.date ?? null;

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
        // Standard rows carry no booking range. row.date falls back to
        // attendees.service_date and must not impose a date on standard holds.
        start_at: row.end_date && row.date ? `${row.date}T00:00:00Z` : null,
      }),
    ),
    date: firstRowDate(rows),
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
        date: firstRowDate(group),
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
  before: SqlStatement[] = [],
) => ({
  allowEmptyLines: true,
  allowOverbook,
  work: {
    after: [serviceDateUpdate(id, resolvedServiceDate(source))],
    before,
  },
});

const readServicingGuardRow = async (id: number) =>
  requireValue(
    await queryOne<{ pii_blob: string; service_date: string | null }>(
      sql`SELECT pii_blob, service_date FROM attendees WHERE id = ${id}`,
    ),
    "servicing event not found",
  );

const applyGuardedServicingEdit = async (
  id: number,
  expectedRevision: string,
  run: () => Promise<UpdateAttendeeAtomicResult>,
): Promise<UpdateAttendeeAtomicResult> => {
  try {
    return await run();
  } catch (error) {
    const latest = await getServicingEvent(id);
    if (latest && servicingStateRevision(latest) !== expectedRevision) {
      throw new StaleServicingEditError(latest);
    }
    throw error;
  }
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
  expectedRevision?: string,
): Promise<ServicingEvent> => {
  const name = assertServicingInput(input);
  const current = await requireServicingEvent(id);
  if (
    expectedRevision !== undefined &&
    expectedRevision !== servicingStateRevision(current)
  ) {
    throw new StaleServicingEditError(current);
  }
  const [existingBefore, answersBeforeBatch, rawRow] = await Promise.all([
    loadExistingLines(id),
    getAttendeeAnswersBatch([id], {
      privateKey: await requestKey(),
      texts: true,
    }),
    expectedRevision === undefined
      ? Promise.resolve(null)
      : readServicingGuardRow(id),
  ]);
  const answersBefore = snapshotAnswerSet(id, answersBeforeBatch);
  const guard =
    rawRow === null
      ? []
      : [
          servicingRevisionGuardSql(id, {
            holdsSignature: holdsSignatureFromRows(
              existingBefore.map((entry) => entry.booking),
            ),
            piiBlob: rawRow.pii_blob,
            serviceDate: rawRow.service_date,
          }),
        ];
  const runEdit = () =>
    attendeesApi.applyAttendeeAtomicEdit(
      id,
      servicingPii(name, current.ticketToken),
      desiredLines(input, existingBefore),
      servicingEditOptions(id, input, input.allowOverbook ?? false, guard),
    );
  const editResult =
    expectedRevision === undefined
      ? await runEdit()
      : await applyGuardedServicingEdit(id, expectedRevision, runEdit);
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

export const recordServiceCost = async (
  input: RecordServiceCostInput,
): Promise<number> => {
  if (!Number.isSafeInteger(input.amount) || input.amount <= 0) {
    throw new ServiceCostInputError(
      "service cost amount must be a positive integer",
    );
  }
  if (input.memo.includes("\x00")) {
    throw new ServiceCostInputError(
      "service cost note cannot contain NUL characters",
    );
  }
  const transfer = await serviceCostTransfer(input);
  return postServiceCostRecord(
    input,
    transfer,
    requireValue(transfer.memo, "Service cost transfer missing encrypted memo"),
  );
};

export const editServiceCost = async (
  costId: number,
  costUpdate: { amount: number; revision: number | null },
  servicingId: number,
): Promise<CostEditResult> => {
  if (!Number.isSafeInteger(costUpdate.amount) || costUpdate.amount <= 0) {
    throw new ServiceCostInputError(
      "service cost amount must be a positive integer",
    );
  }
  return postServiceCostAdjustment(
    servicingId,
    costId,
    costUpdate.amount,
    costUpdate.revision,
  );
};

/** Reverse an active service cost to zero while keeping its original ledger leg. */
export const reverseServiceCost = (
  costId: number,
  revision: number | null,
  servicingId: number,
): Promise<CostEditResult> =>
  postServiceCostAdjustment(servicingId, costId, 0, revision);

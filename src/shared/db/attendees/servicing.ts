import { logActivity } from "#db/activity-log.ts";
import type { ListingBooking } from "#db/attendee-types.ts";
import { attendeesApi } from "#db/attendees/api.ts";
import {
  existingLineFor,
  type UpdateAttendeeAtomicResult,
} from "#db/attendees/atomic-update.ts";
import { deleteAttendee } from "#db/attendees/delete.ts";
import { decryptAttendeeFields } from "#db/attendees/pii.ts";
import { type AttendeeRowFor, getAttendees } from "#db/attendees/select.ts";
import {
  type CostEditResult,
  postServiceCostAdjustment,
  postServiceCostRecord,
  type ServiceCostReceipt,
  serviceCostTransfer,
} from "#db/attendees/service-cost-store.ts";
import {
  assertServicingInput,
  bookingFromRow,
  buildDuplicateServicingInput,
  desiredLines,
  desiredLinesFromExisting,
  type ExistingHold,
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
import type { SqlStatement } from "#db/sql.ts";
import { update } from "#db/write.ts";
import { sumOf } from "#fp";
import { firstOf, requireValue } from "#shared/required-value.ts";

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

/** The form revision and the write guard must use the same rows.
 * A concurrent delete can leave no event. */
const servicingSnapshotOrNull = async (id: number) => {
  const rows = await getAttendees({
    fields: [
      "start_at",
      "end_at",
      "service_date",
      "package_group_id",
      "parent_listing_id",
    ],
    join: "left",
    order: "start_then_listing",
    where: { attendeeIds: [id], kind: "servicing" },
  });
  const first = rows[0];
  if (!first) return null;
  const attendee = await decryptAttendeeFields(first, await requestKey());
  const holds = linkedRows(rows);
  const event: ServicingEvent = {
    bookings: holds.map(bookingFromRow),
    date: firstRowDate(rows),
    id: attendee.id,
    name: attendee.name,
    ticketToken: attendee.ticket_token,
  };
  return {
    event,
    holds,
    piiBlob: first.pii_blob,
    serviceDate: first.service_date,
  };
};

export const getServicingEvent = async (
  id: number,
): Promise<ServicingEvent | null> =>
  (await servicingSnapshotOrNull(id))?.event ?? null;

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
  existingBefore: ExistingHold[],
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
  const {
    event: current,
    holds,
    piiBlob,
    serviceDate,
  } = requireValue(
    await servicingSnapshotOrNull(id),
    "servicing event not found",
  );
  if (
    expectedRevision !== undefined &&
    expectedRevision !== servicingStateRevision(current)
  ) {
    throw new StaleServicingEditError(current);
  }
  const existingBefore = holds.map(existingLineFor);
  const answersBeforeBatch = await getAttendeeAnswersBatch([id], {
    privateKey: await requestKey(),
    texts: true,
  });
  const answersBefore = snapshotAnswerSet(id, answersBeforeBatch);
  const guard =
    expectedRevision === undefined
      ? []
      : [
          servicingRevisionGuardSql(id, {
            holdsSignature: holdsSignatureFromRows(holds),
            piiBlob,
            serviceDate,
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
): Promise<ServiceCostReceipt> => {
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

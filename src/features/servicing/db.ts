import {
  bookingActivityStatements,
  sealBookedActivities,
} from "#db/activity-log.ts";
import type { ListingBooking } from "#db/attendee-types.ts";
import { attendeesApi } from "#db/attendees/api.ts";
import {
  existingByKeyMap,
  loadExistingLines,
  type UpdateAttendeeAtomicResult,
} from "#db/attendees/atomic-update.ts";
import { deleteAttendee } from "#db/attendees/delete.ts";
import { decryptAttendeeFields } from "#db/attendees/pii.ts";
import {
  type AttendeeRowFor,
  attendeeBatchStatement,
} from "#db/attendees/select.ts";
import { projectPageRows, projectPart, readPart } from "#db/fill-together.ts";
import { listingNamesByIds } from "#db/listings/records.ts";
import { runWithPrimaryReads } from "#db/primary-reads.ts";
import {
  attendeeAnswerSaveStatements,
  bookedAnswerSaveStatements,
  prepareAttendeeAnswerSave,
} from "#db/questions/attendee-answers/save.ts";
import { tables } from "#db/select/tables.ts";
import type { SqlStatement } from "#db/sql.ts";
import { update } from "#db/write.ts";
import { sumOf } from "#fp";
import { firstOf, requireValue } from "#shared/required-value.ts";
import type { ListingType } from "#types";
import {
  assertPositiveCostAmount,
  type CostEditResult,
  planServiceCost,
  type RecordServiceCostInput,
  type ServiceCostReceipt,
} from "./cost-rules.ts";
import {
  postServiceCostAdjustment,
  postServiceCostRecord,
} from "./cost-store.ts";
import { ServicingInputError, ServicingNotFoundError } from "./errors.ts";
import {
  assertServicingInput,
  bookingFromRow,
  buildDuplicateServicingInput,
  desiredLines,
  formatServicingCapacityError,
  holdsSignatureFromRows,
  normalizedCreateInput,
  resolvedServiceDate,
  SERVICING_NOT_FOUND,
  StaleServicingEditError,
  servicingPii,
  servicingRevisionGuardSql,
  servicingStateRevision,
} from "./rules.ts";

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
  listingTypes: ReadonlyMap<number, ListingType>;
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
): Promise<ServicingInputError> =>
  new ServicingInputError(
    formatServicingCapacityError(
      failure.reason,
      await joinedListingNames(failure.listingIds),
    ),
  );

const prepareServicingAnswers = (
  attendeeId: number,
  answers: ServicingEventInput["questionAnswers"],
) =>
  answers === undefined
    ? null
    : prepareAttendeeAnswerSave(
        new Map([[attendeeId, answers.map((answer) => answer.answerId)]]),
      );

const requestKey = async (): Promise<CryptoKey> => {
  const { requireRequestPrivateKey } = await import(
    "#shared/session-private-key.ts"
  );
  return requireRequestPrivateKey();
};

const linkedRows = <Row extends { listing_id: number }>(rows: Row[]): Row[] =>
  rows.filter((row) => row.listing_id > 0);

/** Standard holds carry the fallback job date. A live dated hold takes priority. */
const serviceDateFromRows = (
  rows: readonly AttendeeRowFor<"start_at">[],
  first: AttendeeRowFor<"start_at">,
): string | null => (rows.find((row) => row.start_at !== null) ?? first).date;

const SERVICING_SNAPSHOT_FIELDS = [
  "start_at",
  "end_at",
  "service_date",
  "listing_type",
  "package_group_id",
  "parent_listing_id",
] as const;

/** The form revision and the write guard must use the same rows.
 * A concurrent delete can leave no event. */
const servicingSnapshotPart = (id: number) =>
  projectPageRows(
    attendeeBatchStatement({
      fields: SERVICING_SNAPSHOT_FIELDS,
      join: "left",
      order: "start_then_listing",
      where: { attendeeIds: [id], kind: "servicing" },
    }),
    servicingSnapshotOrNull,
  );

const servicingSnapshotOrNull = async (
  rows: AttendeeRowFor<(typeof SERVICING_SNAPSHOT_FIELDS)[number]>[],
) => {
  const first = rows[0];
  if (!first) return null;
  const attendee = await decryptAttendeeFields(first, await requestKey());
  const holds = linkedRows(rows);
  const event: ServicingEvent = {
    bookings: holds.map(bookingFromRow),
    date: serviceDateFromRows(rows, first),
    id: attendee.id,
    listingTypes: new Map(
      holds.map((row) => [
        row.listing_id,
        requireValue(row.listing_type, "Held listing type"),
      ]),
    ),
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

export const servicingEventPart = (id: number) =>
  projectPart(servicingSnapshotPart(id), (snapshot) =>
    snapshot === null ? null : snapshot.event,
  );

export const getServicingEvent = (id: number): Promise<ServicingEvent | null> =>
  readPart(servicingEventPart(id));

const requireServicingSnapshot = async (id: number) => {
  const snapshot = await readPart(servicingSnapshotPart(id));
  if (!snapshot) throw new ServicingNotFoundError(SERVICING_NOT_FOUND);
  return snapshot;
};

const requireServicingEvent = async (id: number): Promise<ServicingEvent> =>
  (await requireServicingSnapshot(id)).event;

export const createServicingEvent = async (
  input: ServicingEventInput,
): Promise<ServicingEvent> => {
  const name = assertServicingInput(input);
  const [answers, activity] = await Promise.all([
    prepareServicingAnswers(0, input.questionAnswers),
    sealBookedActivities([
      {
        listing: input.bookings[0]?.listingId,
        message: `Service event '${name}' created`,
      },
    ]),
  ]);
  const createResult = await attendeesApi.createAttendeeAtomic(
    normalizedCreateInput(input, name),
    undefined,
    (tokenIndex) => [
      ...(answers ? bookedAnswerSaveStatements(answers, tokenIndex) : []),
      ...bookingActivityStatements(activity, tokenIndex),
    ],
  );
  if (!createResult.success) {
    throw await servicingRefusalError(createResult);
  }
  const [{ id }] = firstOf(
    createResult.attendees,
    "Servicing create returned no attendee",
  );
  return requireServicingEvent(id);
};

const servicingEventRowsToSummaries = async (
  rows: AttendeeRowFor<"start_at">[],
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
        date: serviceDateFromRows(group, first),
        id: attendee.id,
        name: attendee.name,
        totalQuantity: sumOf(
          (booking: ServicingBookingSummary) => booking.quantity,
        )(bookings),
      };
    }),
  );
};

const servicingEventRows = (today?: string) =>
  attendeeBatchStatement({
    fields: ["start_at"],
    join: "left",
    order: "upcoming",
    where: {
      kind: "servicing",
      realLinesOnly: true,
      ...(today === undefined ? {} : { upcomingFrom: today }),
    },
  });

const servicingSummariesPart = (privateKey: CryptoKey, today?: string) =>
  projectPageRows(servicingEventRows(today), (rows) =>
    servicingEventRowsToSummaries(rows, privateKey),
  );

export const allServicingEventsPart = (privateKey: CryptoKey) =>
  servicingSummariesPart(privateKey);

export const getAllServicingEvents = (
  privateKey: CryptoKey,
): Promise<ServicingEventSummary[]> =>
  readPart(allServicingEventsPart(privateKey));

export const upcomingServicingPart = (privateKey: CryptoKey, today: string) =>
  servicingSummariesPart(privateKey, today);

const serviceDateUpdate = (
  id: number,
  serviceDate: string | null,
): SqlStatement => update(tables.attendees, { serviceDate }).where({ id });

type ServicingEditInput =
  | ServicingEventInput
  | ((
      current: ServicingEvent,
    ) => ServicingEventInput | Promise<ServicingEventInput>);

export const updateServicingEvent = async (
  id: number,
  inputOrBuilder: ServicingEditInput,
  expectedRevision?: string,
): Promise<ServicingEvent> => {
  const {
    event: current,
    holds,
    piiBlob,
    serviceDate,
  } = await requireServicingSnapshot(id);
  const input =
    typeof inputOrBuilder === "function"
      ? await inputOrBuilder(current)
      : inputOrBuilder;
  const name = assertServicingInput(input);
  if (
    expectedRevision !== undefined &&
    expectedRevision !== servicingStateRevision(current)
  ) {
    throw new StaleServicingEditError(current);
  }
  const [existing, answers] = await Promise.all([
    loadExistingLines(id),
    prepareServicingAnswers(id, input.questionAnswers),
  ]);
  const guard = servicingRevisionGuardSql(id, {
    holdsSignature: holdsSignatureFromRows(holds),
    piiBlob,
    serviceDate,
  });
  const editResult = await attendeesApi.applyAttendeeAtomicEdit(
    id,
    servicingPii(name, current.ticketToken),
    desiredLines(input, existing),
    {
      allowEmptyLines: true,
      allowOverbook: input.allowOverbook ?? false,
      existingByKey: existingByKeyMap(existing),
      work: {
        after: [
          serviceDateUpdate(id, resolvedServiceDate(input, current.date)),
          ...(answers ? attendeeAnswerSaveStatements(answers) : []),
        ],
        before: [guard],
        onGuardFailure: async (failed) => {
          if (failed === "changed") {
            // A no-op save also replaces the sealed name. The guard proves
            // the conflict even if the visible revision matches again.
            const latest = await runWithPrimaryReads(() =>
              requireServicingEvent(id),
            );
            throw new StaleServicingEditError(latest);
          }
          throw new ServicingInputError(
            formatServicingCapacityError(
              failed === "capacity" ? "capacity_exceeded" : "answers_held",
            ),
          );
        },
      },
    },
  );
  if (!editResult.success) throw await servicingRefusalError(editResult);
  return requireServicingEvent(id);
};

export const deleteServicingEvent = async (id: number): Promise<void> => {
  await requireServicingEvent(id);
  if (!(await deleteAttendee(id))) {
    throw new ServicingNotFoundError(SERVICING_NOT_FOUND);
  }
};

export const duplicateServicingEvent = async (
  id: number,
): Promise<ServicingEvent> => {
  const original = await requireServicingEvent(id);
  return createServicingEvent(buildDuplicateServicingInput(original));
};

export const recordServiceCost = async (
  input: RecordServiceCostInput,
): Promise<ServiceCostReceipt> =>
  postServiceCostRecord(input, planServiceCost(input));

export const editServiceCost = async (
  costId: number,
  costUpdate: { amount: number; revision: number | null },
  servicingId: number,
): Promise<CostEditResult> => {
  assertPositiveCostAmount(costUpdate.amount);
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

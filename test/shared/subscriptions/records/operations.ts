/** Real edit orchestration, writer-time deletion, and validated merge writes.
 * A booking is a stored ticket line; an attendee can have an extra ordinary line.
 * Merge validation and apply are separate observations. Apply alone has no
 * subscription-loss guard. The caller must validate the same diff and choice.
 */

import { generateKeyPair, importPrivateKey } from "#crypto/hybrid.ts";
import type { DesiredListingLine } from "#db/attendee-types.ts";
import {
  applyAttendeeAtomicEdit,
  loadExistingLines,
  type UpdateAttendeeAtomicResult,
} from "#db/attendees/atomic-update.ts";
import { deleteAttendee } from "#db/attendees/delete.ts";
import { attendeePiiWriteStatements } from "#db/attendees/pii-write.ts";
import {
  execute,
  executeBatch,
  queryAllPrimary,
  queryBatchPrimary,
  resultRows,
  type TxScope,
} from "#db/client.ts";
import { orRefusal, paymentMovePart } from "#db/payment-admit-move.ts";
import { from } from "#db/select/query.ts";
import {
  type RowOf,
  type TableHandle,
  type TableName,
  tables,
} from "#db/select/tables.ts";
import { type RowsStatement, sql, typedSql } from "#db/sql.ts";
import {
  conflictBookingEntries,
  validateAttendeeMergeDecision,
} from "#features/attendees/merge-diff-rules.ts";
import {
  applyAttendeeMerge,
  buildAttendeeMergeDiff,
} from "#features/attendees/merge-engine.ts";
import type {
  AttendeeMergeDecisionInput,
  AttendeeMergeValidationResult,
} from "#features/attendees/merge-types.ts";
import {
  liveBookingOfAttendees,
  liveListingRefusal,
} from "#features/subscriptions/db.ts";
import {
  type SubscriptionPlan,
  SubscriptionStatusSchema,
} from "#features/subscriptions/plan.ts";
import { mapSequential } from "#fp";
import {
  installPublicKey,
  outcomeOf,
  seedBooking,
  withModelDb,
} from "#scripts/verify-models/fixtures/db.ts";
<<<<<<< HEAD
=======
import {
  applyAttendeeMerge,
  buildAttendeeMergeDiff,
} from "#shared/merge/attendee-merge.ts";
import type {
  AttendeeMergeDecisionInput,
  AttendeeMergeValidationResult,
} from "#shared/merge/attendee-merge-types.ts";
import {
  conflictBookingEntries,
  validateAttendeeMergeDecision,
} from "#shared/merge/diff-rules.ts";
import { readTestPart } from "#test-utils/record-queries.ts";
>>>>>>> 1a0b0ae57 (Remove wrappers left test-only after PagePart migrations)

/** Compare stored bytes. Even a fresh encryption of the same value is a change. */
const stored = <Name extends TableName>(table: TableHandle<Name>) =>
  typedSql<RowsStatement<RowOf<Name>>>(
    sql`${from(table).everyColumn()} ORDER BY id`,
  );

const records = [
  stored(tables.attendees),
  stored(tables.listing_attendees),
  stored(tables.listings),
  stored(tables.attendee_answers),
  stored(tables.transfers),
] as const;

type RecordSnapshot = {
  attendees: RowOf<"attendees">[];
  bookings: RowOf<"listing_attendees">[];
  listings: RowOf<"listings">[];
  answers: RowOf<"attendee_answers">[];
  transfers: RowOf<"transfers">[];
};

const readRecordSnapshot = async (): Promise<RecordSnapshot> => {
  const [attendees, bookings, listings, answers, transfers] =
    await queryBatchPrimary(records);
  return {
    answers: resultRows(answers),
    attendees: resultRows(attendees),
    bookings: resultRows(bookings),
    listings: resultRows(listings),
    transfers: resultRows(transfers),
  };
};

const readRecordBefore = async (protectedAttendee: number) => ({
  before: await readRecordSnapshot(),
  listingRefusal: await liveListingRefusal.check(11),
  liveRead:
    (await queryAllPrimary(liveBookingOfAttendees([protectedAttendee])))
      .length > 0,
});

const OPERATIONS = [
  "edit-drop",
  "edit-preserve",
  "delete",
  "merge-drop-source",
  "merge-drop-target",
  "merge-move",
  "merge-take-source",
  "merge-preserve-target",
] as const;
type RecordScenario = {
  operation: (typeof OPERATIONS)[number] | "delete-race" | "merge-fault";
  status: SubscriptionPlan["status"] | "";
  quantity: number;
};
type MergeStage = {
  afterValidation: RecordSnapshot;
  apply: "skipped" | "committed" | "fault";
  validation: AttendeeMergeValidationResult;
};
export type Operation = RecordScenario & {
  after: RecordSnapshot;
  before: RecordSnapshot;
  deletePreview: string | null;
  listingRefusal: string | null;
  liveRead: boolean;
  scenario: string;
  stage:
    | MergeStage
    | UpdateAttendeeAtomicResult
    | { deleted: boolean | string };
};
type Keys = { publicKey: string; privateKey: string };

const recordScenarios = (): RecordScenario[] => [
  ...[...SubscriptionStatusSchema.options, "" as const].flatMap((status) =>
    [0, 1, 3].flatMap((quantity) =>
      OPERATIONS.map((operation) => ({
        operation,
        quantity,
        status,
      })),
    ),
  ),
  {
    operation: "delete-race",
    quantity: 0,
    status: "active",
  },
  {
    operation: "merge-fault",
    quantity: 1,
    status: "active",
  },
];

/* jscpd:ignore-start -- a list of strings, not code */
const pii = {
  address: "",
  email: "",
  lat: "",
  lng: "",
  name: "Model person",
  payment_id: "",
  phone: "",
  special_instructions: "",
  ticket_token: "model-ticket",
};
/* jscpd:ignore-end */
const planFor = (
  status: RecordScenario["status"],
): SubscriptionPlan | undefined =>
  status === ""
    ? undefined
    : { amount: 731, id: "sub_protected", interval: "month", status, tax: 113 };

/** A nonempty two-leg purchase belongs to the ordinary extra line, not to the
 * zero-quantity plan. It makes partial money changes observable on refusal.
 */
const seed = async (input: RecordScenario, keys: Keys) => {
  await installPublicKey(keys.publicKey);
  const protectedAttendee =
    input.operation === "merge-drop-target" ||
    input.operation === "merge-preserve-target"
      ? 2
      : 1;
  await seedBooking({
    attendeeId: protectedAttendee,
    id: 1,
    listingId: 11,
    plan: planFor(input.status),
    quantity: input.quantity,
  });
  await seedBooking({ attendeeId: 1, id: 2, listingId: 12, quantity: 2 });
  await seedBooking({ attendeeId: 2, id: 3, listingId: 13, quantity: 1 });
  if (
    [
      "merge-drop-source",
      "merge-drop-target",
      "merge-take-source",
      "merge-preserve-target",
    ].includes(input.operation)
  ) {
    await seedBooking({
      attendeeId: protectedAttendee === 1 ? 2 : 1,
      id: 4,
      listingId: 11,
      quantity: input.quantity,
    });
  }
  await executeBatch([
    sql`UPDATE listing_attendees SET ledger_event_group = CASE id
          WHEN 1 THEN 'plan' WHEN 2 THEN 'extra' WHEN 3 THEN 'target' ELSE 'other' END`,
    sql`INSERT INTO transfers (id,source_type,source_id,dest_type,dest_id,amount,occurred_at,recorded_at,reference,event_group,kind) VALUES (1,'external','world','attendee','1',47,1,1,'model-cash','extra','payment'),(2,'attendee','1','revenue','12',47,1,1,'model-sale','extra','sale')`,
  ]);
  return protectedAttendee;
};

const desiredLine = (
  key: string,
  listingId: number,
  quantity: number,
): DesiredListingLine => ({
  date: null,
  durationDays: 1,
  exists: true,
  key,
  listingId,
  quantity,
});

const merge = async (
  input: RecordScenario,
  keys: Keys,
): Promise<MergeStage> => {
  const diff = await buildAttendeeMergeDiff({
    sourceBookings: (await loadExistingLines(1)).map((line) => line.booking),
    sourceId: 1,
    sourcePii: pii,
    targetBookings: (await loadExistingLines(2)).map((line) => line.booking),
    targetId: 2,
    targetPii: pii,
  });
  const takeSource =
    input.operation === "merge-take-source" ||
    input.operation === "merge-drop-target";
  const decision: AttendeeMergeDecisionInput = {
    answers: {},
    bookings: Object.fromEntries(
      conflictBookingEntries(diff).map(({ key }) => [
        key,
        takeSource ? "take_source" : "keep_target",
      ]),
    ),
    money: {},
    pii: {},
    version: diff.version,
  };
  const validation = validateAttendeeMergeDecision(diff, decision);
  const afterValidation = await readRecordSnapshot();
  if (!validation.valid)
    return { afterValidation, apply: "skipped", validation };
  const fault = new Error("Records model companion write failed");
  const apply = await outcomeOf<MergeStage["apply"]>(async () => {
    await applyAttendeeMerge({
      decision,
      diff,
      privateKey: await importPrivateKey(keys.privateKey),
      sourceId: 1,
      targetId: 2,
      updateTargetPii: async (tx: TxScope) => {
        await tx.batch(
          await attendeePiiWriteStatements(2, {
            ...pii,
            name: "Merged person",
          }),
        );
        if (input.operation === "merge-fault") throw fault;
      },
    });
    return "committed";
  }, [[(error) => error === fault, "fault"]]);
  return { afterValidation, apply, validation };
};

/** A stale admitted preview must not bypass the deletion writer's live guard. */
const prepareDeleteRace = async (input: RecordScenario) => {
  if (input.operation !== "delete-race") return null;
  await execute(
    sql`UPDATE listing_attendees SET subscription_status = 'canceled' WHERE id = 1`,
  );
  const preview = await readTestPart(paymentMovePart([1]));
  await execute(
    sql`UPDATE listing_attendees SET subscription_status = 'active' WHERE id = 1`,
  );
  return preview.admission.delete.kind;
};

const edit = async (input: RecordScenario) => {
  const existing = await loadExistingLines(1);
  const desired = existing
    .filter(
      (line) =>
        input.operation === "edit-preserve" || line.booking.listing_id !== 11,
    )
    .map((line) =>
      desiredLine(
        line.key,
        line.booking.listing_id,
        line.booking.listing_id === 11
          ? input.quantity + 1
          : line.booking.quantity,
      ),
    );
  return applyAttendeeAtomicEdit(
    1,
    { ...pii, name: "Edited person" },
    desired,
    { allowOverbook: true },
  );
};

const executeOperation = async (
  input: RecordScenario,
  keys: Keys,
): Promise<Operation["stage"]> => {
  if (input.operation.startsWith("merge")) return merge(input, keys);
  if (input.operation.startsWith("delete")) {
    const deleted = await orRefusal<boolean | string>(
      () => deleteAttendee(1),
      (message) => message,
    );
    return { deleted };
  }
  return edit(input);
};

/** Check each isolated database once. Keep the case names, not hundreds of full snapshots. */
export const recordOperations = async (inspect: (fact: Operation) => void) => {
  const keys = await generateKeyPair();
  return mapSequential(async (input: RecordScenario) => {
    const fact = await withModelDb(async () => {
      const protectedAttendee = await seed(input, keys);
      const deletePreview = await prepareDeleteRace(input);
      const before = await readRecordBefore(protectedAttendee);
      const stage = await executeOperation(input, keys);
      const after = await readRecordSnapshot();
      const scenario = `${input.operation}:${input.status || "ordinary"}:${input.quantity}`;
      return { ...input, ...before, after, deletePreview, scenario, stage };
    });
    inspect(fact);
    return fact.scenario;
  })(recordScenarios());
};

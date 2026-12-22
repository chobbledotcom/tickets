/** Observed facts for verification/HiddenAnswers.tla.
 *
 * Runs the real production SQL in countHiddenLineAnswers,
 * deleteHiddenLineAnswers, and sealedLineAnswersPart against an isolated
 * production-schema SQLite database for every reachable state of ticket one
 * (qty 1..2, current none/v1/v2, original none/v1) and every confirmation
 * snapshot (none/v1/v2). */

import { encrypt } from "#crypto/encryption.ts";
import { generateKeyPair, importPrivateKey } from "#crypto/hybrid.ts";
import { execute, queryOne } from "#db/client.ts";
import { readPage } from "#db/fill-together.ts";
import {
  openBookedLineAnswers,
  sealedLineAnswersPart,
} from "#db/questions/attendee-answers/at-booking.ts";
import {
  type ConfirmedAnswer,
  countHiddenLineAnswers,
  deleteHiddenLineAnswers,
} from "#db/questions/attendee-answers/hidden.ts";
import {
  internWriteStatements,
  prepareStringRows,
} from "#db/questions/strings.ts";
import { sql } from "#db/sql.ts";
import { mapSequential } from "#fp";
import {
  corruptOneFact,
  type ModelDataSource,
  type TlaFact,
  tlaModule,
  tlaRecords,
  tlaSet,
} from "#scripts/verify-models/data.ts";
import {
  installPublicKey,
  seedBooking,
  withSubscriptionDb,
} from "#scripts/verify-models/subscriptions/environment.ts";

/* jscpd:ignore-start -- static data, not code */
const ANSWER_TEXTS = ["none", "v1", "v2"] as const;
const ORIGINAL_TEXTS = ["none", "v1"] as const;
const QUANTITIES = [1, 2] as const;

const warningFields = {
  current: "Str",
  hiddenCount: "Int",
  inBooked: "Bool",
  inHidden: "Bool",
  original: "Str",
  qty: "Int",
} as const;

const deleteFields = {
  current: "Str",
  currentAfter: "Str",
  deletedRows: "Int",
  original: "Str",
  originalAfter: "Str",
  qty: "Int",
  snapshot: "Str",
} as const;
/* jscpd:ignore-end */

type AnswerText = (typeof ANSWER_TEXTS)[number];
type OriginalText = (typeof ORIGINAL_TEXTS)[number];
export type WarningFact = TlaFact<typeof warningFields>;
export type DeleteFact = TlaFact<typeof deleteFields>;

const ATTENDEE_ID = 1;
const BOOKING_ROW_ID = 10;
const LISTING_ID = 100;
const QUESTION_ID = 200;
const UNIT_INDEX = 1;

const TEXT_VALUES: Record<Exclude<AnswerText, "none">, string> = {
  v1: "Amy",
  v2: "Ben",
};

type SeededContext = {
  privateKey: CryptoKey;
  stringIdByText: Record<Exclude<AnswerText, "none">, number>;
  encryptedByText: Record<
    Exclude<AnswerText, "none">,
    { encrypted: string; textIndex: string }
  >;
};

/** Seed one listing, one attendee, one per-ticket question, one booking row,
 * and the two interned strings (v1, v2) once for the model run. */
const seedBase = async (): Promise<SeededContext> => {
  const { privateKey, publicKey } = await generateKeyPair();
  await installPublicKey(publicKey);
  await seedBooking({
    attendeeId: ATTENDEE_ID,
    id: BOOKING_ROW_ID,
    listingId: LISTING_ID,
    quantity: 2,
  });
  await execute(
    sql`INSERT INTO questions (id, text, display_type, assign_all, answer_level)
        VALUES (${QUESTION_ID}, ${await encrypt("Pupil name")}, 'free_text', 1, 'quantity')`,
  );
  const prepared = await prepareStringRows([TEXT_VALUES.v1, TEXT_VALUES.v2]);
  for (const stmt of internWriteStatements(prepared)) {
    await execute(stmt);
  }
  const idFor = async (textIndex: string): Promise<number> => {
    const row = await queryOne<{ id: number }>(
      sql`SELECT id FROM strings WHERE text_index = ${textIndex}`,
    );
    return row!.id;
  };
  const v1Row = prepared.find((row) => row.text === TEXT_VALUES.v1)!;
  const v2Row = prepared.find((row) => row.text === TEXT_VALUES.v2)!;
  return {
    encryptedByText: {
      v1: { encrypted: v1Row.encrypted, textIndex: v1Row.textIndex },
      v2: { encrypted: v2Row.encrypted, textIndex: v2Row.textIndex },
    },
    privateKey: await importPrivateKey(privateKey),
    stringIdByText: {
      v1: await idFor(v1Row.textIndex),
      v2: await idFor(v2Row.textIndex),
    },
  };
};

/** Reset ticket one's row state to the exact `(qty, current, original)` tuple. */
const setState = async (
  ctx: SeededContext,
  qty: number,
  current: AnswerText,
  original: OriginalText,
): Promise<void> => {
  await execute(
    sql`UPDATE listing_attendees SET quantity = ${qty} WHERE id = ${BOOKING_ROW_ID}`,
  );
  await execute(
    sql`DELETE FROM attendee_answers WHERE attendee_id = ${ATTENDEE_ID}`,
  );
  await execute(
    sql`DELETE FROM answers_at_booking WHERE attendee_id = ${ATTENDEE_ID}`,
  );
  if (current !== "none") {
    await execute(
      sql`INSERT INTO attendee_answers (attendee_id, question_id, string_id, booking_row_id, unit_index)
          VALUES (${ATTENDEE_ID}, ${QUESTION_ID}, ${ctx.stringIdByText[current]}, ${BOOKING_ROW_ID}, ${UNIT_INDEX})`,
    );
  }
  if (original !== "none") {
    const { encrypted, textIndex } = ctx.encryptedByText[original];
    await execute(
      sql`INSERT INTO answers_at_booking
            (attendee_id, question_id, question_text, free_text, free_text_index,
             booking_row_id, unit_index, listing_id, parent_listing_id,
             package_group_id, start_at, answer_level)
          VALUES (${ATTENDEE_ID}, ${QUESTION_ID}, ${await encrypt("Pupil name")},
                  ${encrypted}, ${textIndex}, ${BOOKING_ROW_ID}, ${UNIT_INDEX},
                  ${LISTING_ID}, 0, 0, NULL, 'quantity')`,
    );
  }
};

/** Read back ticket one's current and original labels from SQLite. */
const readStoredLabels = async (
  ctx: SeededContext,
): Promise<{ currentAfter: AnswerText; originalAfter: OriginalText }> => {
  const currentRow = await queryOne<{ string_id: number }>(
    sql`SELECT string_id FROM attendee_answers
        WHERE attendee_id = ${ATTENDEE_ID}
          AND booking_row_id = ${BOOKING_ROW_ID}
          AND question_id = ${QUESTION_ID}
          AND unit_index = ${UNIT_INDEX}`,
  );
  const originalRow = await queryOne<{ free_text_index: string | null }>(
    sql`SELECT free_text_index FROM answers_at_booking
        WHERE attendee_id = ${ATTENDEE_ID}
          AND booking_row_id = ${BOOKING_ROW_ID}
          AND question_id = ${QUESTION_ID}
          AND unit_index = ${UNIT_INDEX}`,
  );
  const currentAfter: AnswerText =
    currentRow === null
      ? "none"
      : currentRow.string_id === ctx.stringIdByText.v1
        ? "v1"
        : "v2";
  const originalAfter: OriginalText = originalRow?.free_text_index
    ? "v1"
    : "none";
  return { currentAfter, originalAfter };
};

export type ObservedHiddenAnswers = {
  readonly deleteFacts: readonly DeleteFact[];
  readonly warningFacts: readonly WarningFact[];
};

const STATES: readonly {
  qty: number;
  current: AnswerText;
  original: OriginalText;
}[] = QUANTITIES.flatMap((qty) =>
  ANSWER_TEXTS.flatMap((current) =>
    ORIGINAL_TEXTS.map((original) => ({ current, original, qty })),
  ),
);

type StateKey = {
  current: AnswerText;
  original: OriginalText;
  qty: number;
};

const observeEachState = <T extends StateKey, R>(
  ctx: SeededContext,
  cases: readonly T[],
  observe: (entry: T) => Promise<R>,
): Promise<R[]> =>
  mapSequential(async (entry: T) => {
    await setState(ctx, entry.qty, entry.current, entry.original);
    return await observe(entry);
  })(cases);

/** Execute every production warning and confirmed-delete observation once in an
 * isolated production-schema SQLite database. */
export const observeHiddenAnswers = (): Promise<ObservedHiddenAnswers> =>
  withSubscriptionDb(async () => {
    const ctx = await seedBase();
    const readKey = () => Promise.resolve(ctx.privateKey);
    const warningFacts = await observeEachState(
      ctx,
      STATES,
      async ({ current, original, qty }): Promise<WarningFact> => {
        const { allRows, counts, hiddenRows } = await readPage({
          allRows: sealedLineAnswersPart(ATTENDEE_ID, "all"),
          counts: countHiddenLineAnswers([ATTENDEE_ID]),
          hiddenRows: sealedLineAnswersPart(ATTENDEE_ID, "hidden"),
        });
        const [all, hidden] = await Promise.all([
          openBookedLineAnswers(allRows, readKey),
          openBookedLineAnswers(hiddenRows, readKey),
        ]);
        return {
          current,
          hiddenCount: counts.get(ATTENDEE_ID) ?? 0,
          inBooked: all.some((row) => row.unit === UNIT_INDEX && !row.hidden),
          inHidden: hidden.some((row) => row.unit === UNIT_INDEX),
          original,
          qty,
        };
      },
    );

    const deleteCases = STATES.flatMap((state) =>
      ANSWER_TEXTS.map((snapshot) => ({ ...state, snapshot })),
    );
    const deleteFacts = await observeEachState(
      ctx,
      deleteCases,
      async ({ current, original, qty, snapshot }): Promise<DeleteFact> => {
        const confirmed: ConfirmedAnswer = [
          BOOKING_ROW_ID,
          QUESTION_ID,
          UNIT_INDEX,
          snapshot === "none" ? null : ctx.stringIdByText[snapshot],
        ];
        const deletedRows = await deleteHiddenLineAnswers(ATTENDEE_ID, [
          confirmed,
        ]);
        const { currentAfter, originalAfter } = await readStoredLabels(ctx);
        return {
          current,
          currentAfter,
          deletedRows,
          original,
          originalAfter,
          qty,
          snapshot,
        };
      },
    );

    return { deleteFacts, warningFacts };
  });

const formatModule = ({
  deleteFacts,
  warningFacts,
}: ObservedHiddenAnswers): string =>
  tlaModule("HiddenAnswersData", [
    `AnswerTexts == ${tlaSet(ANSWER_TEXTS)}`,
    `OriginalTexts == ${tlaSet(ORIGINAL_TEXTS)}`,
    tlaRecords("WarningFacts", warningFields, warningFacts),
    tlaRecords("DeleteFacts", deleteFields, deleteFacts),
  ]);

const formatObserved =
  (
    mutate: (observed: ObservedHiddenAnswers) => Partial<ObservedHiddenAnswers>,
  ): ModelDataSource =>
  async () => {
    const observed = await observeHiddenAnswers();
    return formatModule({ ...observed, ...mutate(observed) });
  };

/** Clean observed facts. Both initial safety and inductive step must pass. */
export const hiddenAnswersModelData: ModelDataSource = formatObserved(
  () => ({}),
);

/** Corrupt one refused delete observation matching `target` so it wipes both tables. */
const corruptDeleteControl = (
  target: Pick<DeleteFact, "current" | "original" | "qty" | "snapshot">,
  message: string,
): ModelDataSource =>
  formatObserved((observed) => ({
    deleteFacts: corruptOneFact(
      observed.deleteFacts,
      (fact) =>
        fact.qty === target.qty &&
        fact.current === target.current &&
        fact.original === target.original &&
        fact.snapshot === target.snapshot,
      message,
      (fact) => ({
        ...fact,
        currentAfter: "none",
        deletedRows: 2,
        originalAfter: "none",
      }),
    ),
  }));

/** Negative control: a confirmed delete deletes a ticket that was re-booked. */
export const bookedDeleteData: ModelDataSource = corruptDeleteControl(
  { current: "v1", original: "v1", qty: 2, snapshot: "v1" },
  "No booked delete fact to corrupt.",
);

/** Negative control: a stale snapshot deletes a hidden answer whose text changed. */
export const staleSnapshotDeleteData: ModelDataSource = corruptDeleteControl(
  { current: "v2", original: "v1", qty: 1, snapshot: "v1" },
  "No stale-snapshot delete fact to corrupt.",
);

/** Negative control: a cleared-then-unbooked original drops out of the warning. */
export const missedHiddenWarningData: ModelDataSource = formatObserved(
  (observed) => ({
    warningFacts: corruptOneFact(
      observed.warningFacts,
      (fact) =>
        fact.qty === 1 && fact.current === "none" && fact.original === "v1",
      "No cleared hidden warning fact to corrupt.",
      (fact) => ({ ...fact, hiddenCount: 0, inHidden: false }),
    ),
  }),
);

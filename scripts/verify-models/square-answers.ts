import { stub } from "@std/testing/mock";
import { encrypt } from "#crypto/encryption.ts";
import { hmacHash } from "#crypto/hashing.ts";
import {
  linkCheckoutBundleToSession,
  openCheckoutBundle,
  sealCheckoutBundle,
} from "#db/checkout-bundles.ts";
import { execute, queryOne } from "#db/client.ts";
import { runDatabasePruning } from "#db/prune.ts";
import { tables } from "#db/select/tables.ts";
import { sql, sqlName } from "#db/sql.ts";
import { stageSquareLinkEnd } from "#db/square-link-ends.ts";
import { insertInto } from "#db/write.ts";
import { mapSequential } from "#fp";
import { corruptOneFact, type TlaFact } from "#scripts/verify-models/data.ts";
import {
  moveClockTo,
  withModelClock,
} from "#scripts/verify-models/subscriptions/environment.ts";
import type { FetchResult } from "#shared/fetch.ts";
import {
  PRUNE_PAYMENTS_RETENTION_MS,
  WEBHOOK_RETRY_WINDOW_DAYS,
} from "#shared/limits.ts";
import { squareApi } from "#shared/square/api.ts";
import { squareLinkEndsAt } from "#shared/square/checkout.ts";
import { runSquareLinkExpiry } from "#shared/square/link-expiry-run.ts";
import { DAY_MS } from "#shared/time-constants.ts";

/* jscpd:ignore-start -- static data, not code */
/** A sealed order sample. `at` names an age from the link bind. */
export const orderFields = {
  at: "Str",
  handleGone: "Bool",
  kept: "Bool",
} as const;

/** A released text sample. Its clock starts at the end that the task saw. */
export const releasedTextFields = {
  at: "Str",
  endRetryElapsed: "Bool",
  handleGone: "Bool",
  kept: "Bool",
  paymentsRetentionElapsed: "Bool",
} as const;
/* jscpd:ignore-end */

type OrderFact = TlaFact<typeof orderFields>;
type TextFact = TlaFact<typeof releasedTextFields>;

export type PaidAnswerFacts = {
  readonly orders: readonly OrderFact[];
  readonly texts: readonly TextFact[];
};

type SampleAge = { ageState: string; milliseconds: number };

/** The table and sample that a control changes, and the wrong verdict that
 * it gives that sample. */
export type AnswerFault = readonly [
  table: keyof PaidAnswerFacts,
  at: string,
  kept: boolean,
];

const corruptSample = <Fact extends { at: string; kept: boolean }>(
  facts: readonly Fact[],
  at: string,
  kept: boolean,
): readonly Fact[] =>
  corruptOneFact(
    facts,
    (sample) => sample.at === at,
    `No answer sample exists at ${at}.`,
    (sample) => ({ ...sample, kept }),
  );

export const corruptAnswerFact = (
  facts: PaidAnswerFacts,
  [table, at, kept]: AnswerFault,
): PaidAnswerFacts =>
  table === "orders"
    ? { ...facts, orders: corruptSample(facts.orders, at, kept) }
    : { ...facts, texts: corruptSample(facts.texts, at, kept) };

const ORDER_SESSION = "sq_model_order";
const RELEASED_SESSION = "sq_model_released";
const ANSWERS = JSON.stringify({
  booking: [{ questionId: 7, text: "Coming by bus" }],
});
const STAGED_TEXT = JSON.stringify({ "7": "Coming by bus" });
const RETRY_MS = WEBHOOK_RETRY_WINDOW_DAYS * DAY_MS;

/** Stage text the way a checkout from the released build did when it made
 * its link: beside the session, not in a sealed order. */
const stageReleasedText = async (
  createdAt: string,
  linkEndsAt: string,
): Promise<void> => {
  await execute(
    insertInto(tables.checkout_pending_answers, {
      createdAt,
      linkEndsAt,
      sealed: await encrypt(STAGED_TEXT),
      sessionIndex: await hmacHash(RELEASED_SESSION),
    }),
  );
};

const rowExists = async (table: string, session: string): Promise<boolean> =>
  (await queryOne(
    sql`SELECT 1 FROM ${sqlName(table)} WHERE session_index = ${await hmacHash(session)}`,
  )) !== null;

type Sample = {
  readonly at: string;
  readonly kind: keyof PaidAnswerFacts;
  readonly time: number;
};

/** The released text must stay through the webhook retries after the end
 * that the task saw. Past that and the payments retention, it must go. */
const textSamples = (linkedAt: number, endedAt: number): Sample[] => [
  { at: "retry_at", kind: "texts", time: endedAt + RETRY_MS },
  {
    at: "hold_after",
    kind: "texts",
    time:
      Math.max(linkedAt + PRUNE_PAYMENTS_RETENTION_MS, endedAt + RETRY_MS) + 1,
  },
];

/** Square reports that a buyer paid. The local callback has not run. A
 * current checkout keeps its answers in the sealed order. A checkout from
 * the released build keeps them beside the session. */
export const observePaidAnswerCleanup = (
  reply: FetchResult,
  ages: readonly SampleAge[],
): Promise<PaidAnswerFacts> =>
  withModelClock(async (clock) => {
    const token = await sealCheckoutBundle({ checkout_text_answers: ANSWERS });
    // Seal before the provider creates the link.
    clock.tick(DAY_MS);
    const linkedAt = clock.now;
    const linkedIso = new Date(linkedAt).toISOString();
    const linkEndsAt = squareLinkEndsAt(linkedIso);
    await stageSquareLinkEnd(ORDER_SESSION, "sq_model_order_link", linkEndsAt);
    await linkCheckoutBundleToSession(token, ORDER_SESSION);
    await stageSquareLinkEnd(
      RELEASED_SESSION,
      "sq_model_text_link",
      linkEndsAt,
    );
    await stageReleasedText(linkedIso, linkEndsAt);

    using _provider = stub(squareApi, "endLink", () => Promise.resolve(reply));
    moveClockTo(clock, Date.parse(linkEndsAt));
    await runSquareLinkExpiry();
    const endedAt = clock.now;

    const orderHandleGone = !(await rowExists(
      "square_link_ends",
      ORDER_SESSION,
    ));
    const textHandleGone = !(await rowExists(
      "square_link_ends",
      RELEASED_SESSION,
    ));
    const orderSamples = ages.map(
      ({ ageState, milliseconds }): Sample => ({
        at: ageState,
        kind: "orders",
        time: linkedAt + milliseconds,
      }),
    );
    const samples = [
      ...orderSamples,
      ...textSamples(linkedAt, endedAt),
    ].toSorted((first, second) => first.time - second.time);
    const observed = await mapSequential(async (sample: Sample) => {
      moveClockTo(clock, sample.time);
      await runDatabasePruning();
      const bundle = await openCheckoutBundle(token);
      return {
        orderKept:
          bundle.status === "opened" &&
          bundle.record.checkout_text_answers === ANSWERS,
        sample,
        textKept: await rowExists("checkout_pending_answers", RELEASED_SESSION),
      };
    })(samples);
    return {
      orders: observed
        .filter(({ sample }) => sample.kind === "orders")
        .map(({ orderKept, sample }) => ({
          at: sample.at,
          handleGone: orderHandleGone,
          kept: orderKept,
        })),
      texts: observed
        .filter(({ sample }) => sample.kind === "texts")
        .map(({ sample, textKept }) => ({
          at: sample.at,
          endRetryElapsed: sample.time > endedAt + RETRY_MS,
          handleGone: textHandleGone,
          kept: textKept,
          paymentsRetentionElapsed:
            sample.time > linkedAt + PRUNE_PAYMENTS_RETENTION_MS,
        })),
    };
  });

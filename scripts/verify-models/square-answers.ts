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
import { sql } from "#db/sql.ts";
import { stageSquareLinkEnd } from "#db/square-link-ends.ts";
import { insertInto } from "#db/write.ts";
import { corruptOneFact, type TlaFact } from "#scripts/verify-models/data.ts";
import {
  moveClockTo,
  observeInOrder,
  withModelClock,
} from "#scripts/verify-models/subscriptions/environment.ts";
import type { FetchResult } from "#shared/fetch.ts";
import { DAY_MS } from "#shared/now.ts";
import { squareApi } from "#shared/square/api.ts";
import { squareLinkEndsAt } from "#shared/square/checkout.ts";
import { runSquareLinkExpiry } from "#shared/square/link-expiry-run.ts";

export const answerFields = {
  ageState: "Str",
  answersKept: "Bool",
  handleGone: "Bool",
} as const;

type SampleAge = { ageState: string; milliseconds: number };
type AnswerFact = TlaFact<typeof answerFields>;

/** The age of the cleanup sample that a control changes, and the wrong
 * verdict that it gives that sample. */
export type AnswerFault = readonly [ageState: string, answersKept: boolean];

export const corruptAnswerFact = (
  answers: readonly AnswerFact[],
  [ageState, answersKept]: AnswerFault,
): readonly AnswerFact[] =>
  corruptOneFact(
    answers,
    (sample) => sample.ageState === ageState,
    `No answer sample exists at ${ageState}.`,
    (sample) => ({ ...sample, answersKept }),
  );

const STAGED_TEXT = JSON.stringify({ "7": "Coming by bus" });

/** Stage text the way a checkout from the released build did when it made
 * its link: beside the session, not in a sealed order. */
const stageReleasedText = async (
  session: string,
  createdAt: string,
  linkEndsAt: string,
): Promise<void> => {
  await execute(
    insertInto(tables.checkout_pending_answers, {
      createdAt,
      linkEndsAt,
      sealed: await encrypt(STAGED_TEXT),
      sessionIndex: await hmacHash(session),
    }),
  );
};

/** Whether the released build's staged text for the session is still there. */
const releasedTextKept = async (index: string): Promise<boolean> =>
  (await queryOne(
    sql`SELECT 1 FROM checkout_pending_answers WHERE session_index = ${index}`,
  )) !== null;

/** Square reports that a buyer paid. The local callback has not run. The
 * answers are kept only while both the sealed order and the text that a
 * released checkout staged are kept. */
export const observePaidAnswerCleanup = (
  reply: FetchResult,
  ages: readonly SampleAge[],
): Promise<AnswerFact[]> =>
  withModelClock(async (clock) => {
    const session = "sq_model_answers";
    const answers = JSON.stringify({
      booking: [{ questionId: 7, text: "Coming by bus" }],
    });
    const token = await sealCheckoutBundle({ checkout_text_answers: answers });
    // Seal before the provider creates the link.
    clock.tick(DAY_MS);
    const linkedAt = clock.now;
    const linkedIso = new Date(linkedAt).toISOString();
    const linkEndsAt = squareLinkEndsAt(linkedIso);
    await stageSquareLinkEnd(session, "sq_model_link", linkEndsAt);
    await stageReleasedText(session, linkedIso, linkEndsAt);
    await linkCheckoutBundleToSession(token, session);

    using _provider = stub(squareApi, "endLink", () => Promise.resolve(reply));
    moveClockTo(clock, Date.parse(linkEndsAt));
    await runSquareLinkExpiry();

    const index = await hmacHash(session);
    const handle = await queryOne(
      sql`SELECT 1 FROM square_link_ends WHERE session_index = ${index}`,
    );
    const factAt = async ({
      ageState,
      milliseconds,
    }: SampleAge): Promise<AnswerFact> => {
      moveClockTo(clock, linkedAt + milliseconds);
      await runDatabasePruning();
      const bundle = await openCheckoutBundle(token);
      return {
        ageState,
        answersKept:
          bundle.status === "opened" &&
          bundle.record.checkout_text_answers === answers &&
          (await releasedTextKept(index)),
        handleGone: handle === null,
      };
    };
    return await observeInOrder(ages, factAt);
  });

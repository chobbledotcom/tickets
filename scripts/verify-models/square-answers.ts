import { stub } from "@std/testing/mock";
import { hmacHash } from "#crypto/hashing.ts";
import {
  linkCheckoutBundleToSession,
  openCheckoutBundle,
  sealCheckoutBundle,
} from "#db/checkout-bundles.ts";
import { queryOne } from "#db/client.ts";
import { runDatabasePruning } from "#db/prune.ts";
import { sql } from "#db/sql.ts";
import { stageSquareLinkEnd } from "#db/square-link-ends.ts";
import type { TlaFact } from "#scripts/verify-models/data.ts";
import {
  MODEL_TIME,
  withModelClock,
} from "#scripts/verify-models/subscriptions/environment.ts";
import type { FetchResult } from "#shared/fetch.ts";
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

/** Square reports that a buyer paid. The local callback has not run. */
export const observePaidAnswerCleanup = (
  reply: FetchResult,
  ages: readonly SampleAge[],
): Promise<AnswerFact[]> =>
  withModelClock(async (clock) => {
    const session = "sq_model_answers";
    const created = clock.now;
    const linkEndsAt = squareLinkEndsAt(MODEL_TIME);
    await stageSquareLinkEnd(session, "sq_model_link", linkEndsAt);
    const answers = JSON.stringify({
      booking: [{ questionId: 7, text: "Coming by bus" }],
    });
    const token = await sealCheckoutBundle({ checkout_text_answers: answers });
    await linkCheckoutBundleToSession(token, session);

    using _provider = stub(squareApi, "endLink", () => Promise.resolve(reply));
    clock.now = Date.parse(linkEndsAt);
    await runSquareLinkExpiry();

    const index = await hmacHash(session);
    const handle = await queryOne(
      sql`SELECT 1 FROM square_link_ends WHERE session_index = ${index}`,
    );
    const facts: AnswerFact[] = [];
    for (const { ageState, milliseconds } of ages) {
      clock.now = created + milliseconds;
      await runDatabasePruning();
      const bundle = await openCheckoutBundle(token);
      facts.push({
        ageState,
        answersKept:
          bundle.status === "opened" &&
          bundle.record.checkout_text_answers === answers,
        handleGone: handle === null,
      });
    }
    return facts;
  });

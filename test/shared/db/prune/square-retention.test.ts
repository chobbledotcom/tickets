import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { hmacHash } from "#crypto/hashing.ts";
import {
  linkCheckoutBundleToSession,
  openCheckoutBundle,
  sealCheckoutBundle,
} from "#db/checkout-bundles.ts";
import {
  readCheckoutAnswers,
  stageCheckoutAnswers,
} from "#db/checkout-pending-answers.ts";
import { runDatabasePruning } from "#db/prune.ts";
import { sql } from "#db/sql.ts";
import { stageSquareLinkEnd } from "#db/square-link-ends.ts";
import {
  PRUNE_PAYMENTS_RETENTION_MS,
  WEBHOOK_RETRY_WINDOW_DAYS,
} from "#shared/limits.ts";
import { DAY_MS, nowMs } from "#shared/now.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { expectQueryRows } from "#test-utils/query-rows.ts";
import { runWrite } from "#test-utils/raw-db.ts";

/** Square keeps an unpaid link payable for 180 days, and the webhook retries
 * follow. */
const requiredSquareRetentionMs = (180 + WEBHOOK_RETRY_WINDOW_DAYS) * DAY_MS;

const boundaries = [
  ["before", -1, true],
  ["at", 0, true],
  ["after", 1, false],
] as const;

const answers = { "7": "Keep my answers" };
const expectedAnswers = (kept: boolean): Map<number, string> =>
  kept ? new Map([[7, answers["7"]]]) : new Map();

const order = { name: "Keep my order" };

const states = ["pending", "ending", "gone"] as const;

const setCreatedAt = async (session: string, createdAt: string) => {
  await runWrite(
    sql`UPDATE checkout_pending_answers SET created_at = ${createdAt} WHERE session_index = ${await hmacHash(session)}`,
  );
};

/** Seal an order for a Square checkout as old as `createdAt`. A state other
 * than `gone` also stages its answers and its handle row at that age. */
const stageAtAge = async (
  session: string,
  state: (typeof states)[number],
  createdAt: string,
  linkEndsAt: string,
): Promise<string> => {
  const token = await sealCheckoutBundle(order);
  await linkCheckoutBundleToSession(token, session);
  const index = await hmacHash(session);
  await runWrite(
    sql`UPDATE checkout_bundles SET created_at = ${createdAt} WHERE session_index = ${index}`,
  );
  if (state === "gone") return token;
  await stageCheckoutAnswers(session, answers, linkEndsAt);
  await setCreatedAt(session, createdAt);
  await stageSquareLinkEnd(session, `link_${session}`, linkEndsAt);
  await runWrite(
    sql`UPDATE square_link_ends SET created_at = ${createdAt}, state = ${state} WHERE session_index = ${index}`,
  );
  return token;
};

/** What the prune kept of one staged checkout: its handle row, its sealed
 * order and, while the handle stays, its answers. */
const expectRetained = async (
  session: string,
  state: (typeof states)[number],
  token: string,
  kept: boolean,
) => {
  await expectQueryRows(
    sql`SELECT state FROM square_link_ends WHERE session_index = ${await hmacHash(session)}`,
    kept && state !== "gone" ? [{ state }] : [],
  );
  expect(await openCheckoutBundle(token)).toEqual(
    kept ? { record: order, status: "opened" } : { status: "missing" },
  );
  if (state === "gone") return;
  expect(await readCheckoutAnswers(session)).toEqual(expectedAnswers(kept));
};

describeWithEnv(
  "Square retention at the database boundary",
  { db: true },
  () => {
    for (const [position, ageOffset, kept] of boundaries) {
      test(`handles, answers and sealed orders respect the Square retention cutoff ${position} its boundary, and a sealed order does so even after the handle is gone`, async () => {
        const clock = nowMs();
        using _clock = stub(Date, "now", () => clock);
        const createdAt = new Date(
          clock - requiredSquareRetentionMs - ageOffset,
        ).toISOString();
        const linkEndsAt = new Date(
          clock - requiredSquareRetentionMs,
        ).toISOString();
        const samples = await Promise.all(
          states.map(async (state) => {
            const session = `sq_boundary_${position}_${state}`;
            const token = await stageAtAge(
              session,
              state,
              createdAt,
              linkEndsAt,
            );
            return { session, state, token };
          }),
        );

        await runDatabasePruning();

        for (const { session, state, token } of samples) {
          await expectRetained(session, state, token, kept);
        }
      });

      test(`answers survive Square webhook retries ${position} their strict cutoff after the handle is gone`, async () => {
        const clock = nowMs();
        using _clock = stub(Date, "now", () => clock);
        const session = `sq_webhook_${position}`;
        const linkEndsAt = new Date(
          clock - WEBHOOK_RETRY_WINDOW_DAYS * DAY_MS - ageOffset,
        ).toISOString();
        await stageCheckoutAnswers(session, answers, linkEndsAt);
        await setCreatedAt(
          session,
          new Date(clock - PRUNE_PAYMENTS_RETENTION_MS - 1).toISOString(),
        );

        await runDatabasePruning();

        expect(await readCheckoutAnswers(session)).toEqual(
          expectedAnswers(kept),
        );
      });
    }
  },
);

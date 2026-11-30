import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { hmacHash } from "#crypto/hashing.ts";
import {
  linkCheckoutBundleToSession,
  openCheckoutBundle,
  sealCheckoutBundle,
} from "#db/checkout-bundles.ts";
import { runDatabasePruning } from "#db/prune.ts";
import { sql } from "#db/sql.ts";
import { stageSquareLinkEnd } from "#db/square-link-ends.ts";
import {
  PRUNE_PAYMENTS_RETENTION_MS,
  WEBHOOK_RETRY_WINDOW_DAYS,
} from "#shared/limits.ts";
import { DAY_MS, nowMs } from "#shared/now.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { seedReleasedCheckoutText } from "#test-utils/kek.ts";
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

const order = {
  checkout_text_answers: JSON.stringify({
    booking: [{ questionId: 7, text: "Keep my answers" }],
    lines: [],
  }),
};

const states = ["pending", "ending", "gone"] as const;

/** Seal an order for a Square checkout as old as `createdAt`. A state other
 * than `gone` also stages its handle row at that age. */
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
  await stageSquareLinkEnd(session, `link_${session}`, linkEndsAt);
  await runWrite(
    sql`UPDATE square_link_ends SET created_at = ${createdAt}, state = ${state} WHERE session_index = ${index}`,
  );
  return token;
};

/** What the prune kept of one staged checkout: its handle row and its sealed
 * order. */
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
};

describeWithEnv(
  "Square retention at the database boundary",
  { db: true },
  () => {
    for (const [position, ageOffset, kept] of boundaries) {
      test(`handles and sealed orders respect the Square retention cutoff ${position} its boundary, even after the handle is gone`, async () => {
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
    }

    test("text that a checkout from the released build staged stays for the Square link's whole lifetime, even after its handle is gone", async () => {
      const clock = nowMs();
      using _clock = stub(Date, "now", () => clock);
      const at = (ageMs: number): string =>
        new Date(clock - ageMs).toISOString();
      const old = at(PRUNE_PAYMENTS_RETENTION_MS + 1);
      const ended = at(WEBHOOK_RETRY_WINDOW_DAYS * DAY_MS + 1);
      await seedReleasedCheckoutText("sq_held", { "7": "Held" }, old, ended);
      await stageSquareLinkEnd("sq_held", "link_sq_held", ended);
      await seedReleasedCheckoutText("sq_gone", { "7": "Gone" }, old, ended);
      const square = at(requiredSquareRetentionMs);
      await seedReleasedCheckoutText("sq_last", { "7": "Last" }, square, ended);
      const past = at(requiredSquareRetentionMs + 1);
      await seedReleasedCheckoutText("sq_past", { "7": "Past" }, past, ended);
      await seedReleasedCheckoutText("cs_old", { "7": "Old" }, old);
      await seedReleasedCheckoutText("cs_new", { "7": "New" }, at(0));

      await runDatabasePruning();

      const kept = await Promise.all(
        ["sq_held", "sq_gone", "sq_last", "cs_new"].map(hmacHash),
      );
      await expectQueryRows(
        sql`SELECT session_index FROM checkout_pending_answers ORDER BY session_index`,
        kept.toSorted().map((index) => ({ session_index: index })),
      );
    });
  },
);

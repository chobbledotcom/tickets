/** Isolated production-schema records for the subscription proof producers. */

import { join } from "node:path";
import { FakeTime } from "@std/testing/time";
import { encrypt, setEncryptionKeyForTest } from "#crypto/encryption.ts";
import { generateKeyPair } from "#crypto/hybrid.ts";
import { executeBatch, queryAll, setDb } from "#db/client.ts";
import { rebuildWipedSchema } from "#db/migrations.ts";
import { ALL_SETTINGS_KEYS, CONFIG_KEYS, settings } from "#db/settings.ts";
import { type SqlStatement, sql } from "#db/sql.ts";
import { lazyRef, once } from "#fp";
import { ensureMessageGroups } from "#i18n";
import { MESSAGE_GROUPS } from "#locales/message-groups.generated.ts";
import { withCleanup, withTempDirectory } from "#scripts/cleanup.ts";
import { resetAllCaches } from "#shared/cache-registry.ts";
import type {
  StripePaidInvoice,
  StripeSubscription,
} from "#shared/stripe/schemas.ts";
import type {
  SubscriptionPlan,
  SubscriptionStart,
} from "#shared/subscriptions/plan.ts";
import { subscriptionPlanColumns } from "#shared/subscriptions/stored-plan-columns.ts";
import { createTestDbClient } from "#test-utils/db-client.ts";
import { maybeReclaimLeakedFds } from "#test-utils/reclaim-fds.ts";

export const MODEL_TIME = "2026-03-01T00:00:00.000Z";

/** Give one database observation its own clock. */
export const withModelClock = <T>(
  observe: (clock: FakeTime) => Promise<T>,
): Promise<T> =>
  withSubscriptionDb(async () => {
    using clock = new FakeTime(MODEL_TIME);
    return await observe(clock);
  });

/** Move the model clock forward to `time`. */
export const moveClockTo = (clock: FakeTime, time: number): void => {
  clock.tick(time - clock.now);
};

/** A fixed synthetic key keeps local account references stable. */
const MODEL_KEY = "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=";

/** Only the empty schema is shared. Each observation gets a separate file. */
const [schemaImageOrNull, setSchemaImage] = lazyRef<Uint8Array | null>(
  () => null,
);

/** One model database at a time, so two producers never share env or a lock. */
const [modelDbTail, setModelDbTail] = lazyRef<Promise<unknown>>(() =>
  Promise.resolve(),
);

/** Producers run serially. No fixture opens the configured application database. */
export const withSubscriptionDb = <Result>(
  work: () => Promise<Result>,
): Promise<Result> => {
  const queued = (async (): Promise<Result> => {
    await modelDbTail().catch(() => undefined);
    maybeReclaimLeakedFds();
    await ensureMessageGroups(MESSAGE_GROUPS);
    return await withTempDirectory(
      { prefix: "tickets-subscription-model-" },
      async (directory) => {
        const path = join(directory, "model.db");
        const image = schemaImageOrNull();
        if (image !== null) await Deno.writeFile(path, image);
        // The model client is explicit. Do not publish its URL through Deno.env:
        // test workers share the process environment, and a parallel suite would
        // connect to this file and contend for its write lock.
        const client = await createTestDbClient(path);
        setEncryptionKeyForTest(MODEL_KEY);
        setDb(client);
        resetAllCaches();
        return await withCleanup(async () => {
          if (image === null) {
            await rebuildWipedSchema();
            setSchemaImage(await Deno.readFile(path));
          }
          return await work();
        }, [
          () => {
            resetAllCaches();
            setDb(null);
            setEncryptionKeyForTest(null);
            client.close();
          },
        ]);
      },
    );
  })();
  setModelDbTail(queued);
  return queued;
};

/** Install an owner public key into settings and warm the settings cache. */
export const installPublicKey = async (publicKey: string): Promise<void> => {
  await settings.setRaw(CONFIG_KEYS.PUBLIC_KEY, publicKey);
  await settings.loadKeys(ALL_SETTINGS_KEYS);
};

const ownerKeyPair = once(generateKeyPair);

/** Return the cached model owner private key without rewriting settings. */
export const modelOwnerPrivateKey = async (): Promise<string> =>
  (await ownerKeyPair()).privateKey;

/** Install the cached model owner public key and return its private key. */
export const installModelOwnerKey = async (): Promise<string> => {
  const { privateKey, publicKey } = await ownerKeyPair();
  await installPublicKey(publicKey);
  return privateKey;
};

export type BookingSeed = {
  id: number;
  attendeeId: number;
  listingId: number;
  quantity: number;
  plan?: SubscriptionPlan | undefined;
};

/** Several rows can share the same fixture attendee or listing. */
export const seedBooking = async (seed: BookingSeed): Promise<void> => {
  const plan = subscriptionPlanColumns(seed.plan);
  await executeBatch([
    sql`INSERT OR IGNORE INTO attendees (id, created) VALUES (${seed.attendeeId}, ${MODEL_TIME})`,
    sql`INSERT OR IGNORE INTO listings (id, created, max_attendees, name)
            VALUES (${seed.listingId}, ${MODEL_TIME}, 10000, ${await encrypt(`Model ticket ${seed.listingId}`)})`,
    sql`INSERT INTO listing_attendees
              (id, attendee_id, listing_id, quantity, recurring_price,
               recurring_tax, recurring_interval, subscription_id, subscription_status)
            VALUES (${seed.id}, ${seed.attendeeId}, ${seed.listingId}, ${seed.quantity}, ${plan?.recurringPrice ?? 0}, ${plan?.recurringTax ?? 0}, ${plan?.recurringInterval ?? ""}, ${plan?.subscriptionId ?? ""}, ${plan?.subscriptionStatus ?? ""})`,
  ]);
};

export type StoredBooking = {
  id: number;
  attendeeId: number;
  listingId: number;
  quantity: number;
  recurringPrice: number;
  recurringTax: number;
  recurringInterval: string;
  subscriptionId: string;
  subscriptionStatus: string;
};

/** Read stored `listing_attendees` plan columns in id order. */
export const readStoredBookings = (
  where?: SqlStatement,
): Promise<StoredBooking[]> =>
  queryAll<StoredBooking>(
    sql`SELECT id, attendee_id AS attendeeId, listing_id AS listingId,
               quantity, recurring_price AS recurringPrice,
               recurring_tax AS recurringTax,
               recurring_interval AS recurringInterval,
               subscription_id AS subscriptionId,
               subscription_status AS subscriptionStatus
          FROM listing_attendees ${where === undefined ? sql`` : sql`WHERE ${where}`}
          ORDER BY id`,
  );

/** The supplied provider object is an assumption, not a real Stripe observation. */
export const providerSubscription = (
  start: SubscriptionStart,
): StripeSubscription => ({
  id: start.id,
  items: {
    data: [
      {
        price: {
          recurring: { interval: start.interval },
          unit_amount: start.amount,
        },
        quantity: 1,
      },
    ],
  },
  metadata: { listing_id: String(start.listingId) },
  status: start.status,
});

export const paidInvoice = (id: string, amount = 600): StripePaidInvoice => ({
  amount_paid: amount,
  billing_reason: "subscription_cycle",
  currency: "gbp",
  id,
  status_transitions: { paid_at: Date.parse(MODEL_TIME) / 1000 },
});

/** One refusal that a scenario expects: the test of its error, and the
 * outcome that the facts record for it. */
export type ExpectedRefusal<Outcome> = readonly [
  isExpected: (error: unknown) => boolean,
  outcome: Outcome,
];

/** Runs one production call. An error that an expected refusal accepts gives
 * the outcome of that refusal. Any other error escapes, so an unexpected
 * failure cannot become a fact. */
export const outcomeOf = async <Outcome>(
  run: () => Promise<Outcome>,
  refusals: readonly ExpectedRefusal<Outcome>[],
): Promise<Outcome> => {
  try {
    return await run();
  } catch (error) {
    const refusal = refusals.find(([isExpected]) => isExpected(error));
    if (refusal === undefined) throw error;
    return refusal[1];
  }
};

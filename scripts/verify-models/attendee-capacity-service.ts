/** A second writer can finish after preflight but before the batch starts. */
import { encryptWithKey } from "#crypto/encryption.ts";
import { generateKeyPair } from "#crypto/hybrid.ts";
import { generateDataKey, wrapKeyWithToken } from "#crypto/keys.ts";
import { applyAttendeeAtomicEdit } from "#db/attendees/atomic-update.ts";
import { attendeePiiWriteStatements } from "#db/attendees/pii-write.ts";
import {
  deleteServicingEvent,
  getServicingEvent,
  type ServicingEvent,
  updateServicingEvent,
} from "#db/attendees/servicing.ts";
import {
  ServicingInputError,
  ServicingNotFoundError,
} from "#db/attendees/servicing-errors.ts";
import {
  StaleServicingEditError,
  servicingPii,
  servicingStateRevision,
} from "#db/attendees/servicing-rules.ts";
import { execute, executeBatch, getDb, queryOne, setDb } from "#db/client.ts";
import { CONFIG_KEYS, settings } from "#db/settings.ts";
import { sql } from "#db/sql.ts";
import { writesRows } from "#db/sql-text.ts";
import type { StatementClient } from "#db/statement-client.ts";
import { once } from "#fp";
import { stateCell } from "#scripts/fp.ts";
import {
  ATTENDEE_ID,
  type Hold,
  seedSlots,
  storedCapacity,
  takePlaces,
} from "#scripts/verify-models/attendee-capacity-seed.ts";
import {
  installPublicKey,
  outcomeOf,
  withSubscriptionDb,
} from "#scripts/verify-models/subscriptions/environment.ts";
import { proxyMembers } from "#shared/proxy-members.ts";
import { firstOf, requireValue } from "#shared/required-value.ts";
import { setCachedSession } from "#shared/session-context.ts";
import { withRequestContext } from "#test-utils/request-context.ts";

const owner = once(async () => {
  const token = crypto.randomUUID();
  const { publicKey, privateKey } = await generateKeyPair();
  const key = await generateDataKey();
  return {
    publicKey,
    token,
    wrappedDataKey: await wrapKeyWithToken(key, token),
    wrappedPrivateKey: await encryptWithKey(privateKey, key),
  };
});

const seedEdit = async (existing: Hold[], service: boolean) => {
  const keys = await owner();
  await settings.setRaw(
    CONFIG_KEYS.WRAPPED_PRIVATE_KEY,
    keys.wrappedPrivateKey,
  );
  await installPublicKey(keys.publicKey);
  await seedSlots(existing, service);
  const pii = servicingPii("Original", "model-ticket");
  await executeBatch(await attendeePiiWriteStatements(ATTENDEE_ID, pii));
  return { keys, pii };
};

const snapshot = async () => ({
  capacity: await storedCapacity(),
  details: await queryOne<{ blob: string; date: string | null }>(
    sql`SELECT pii_blob AS blob, service_date AS date
        FROM attendees WHERE id = ${ATTENDEE_ID}`,
  ),
});

export const removeCustomerLines = (
  existing: Hold[],
  useServiceRule: boolean,
) =>
  withSubscriptionDb(async () => {
    const { pii } = await seedEdit(existing, false);
    const before = await snapshot();
    const result = await applyAttendeeAtomicEdit(
      ATTENDEE_ID,
      pii,
      [],
      useServiceRule ? { allowEmptyLines: true } : undefined,
    );
    return { after: await snapshot(), before, result };
  });

const readEvent = async () => ({
  ...(await snapshot()),
  event: await getServicingEvent(ATTENDEE_ID),
});

type Overlap =
  | "aba"
  | "capacity"
  | "changed"
  | "date"
  | "deleted"
  | "extra-hold"
  | "holds"
  | "no-op"
  | "stale-full";

/** Date and quantity updates test each guard independently of encryption. */
const competingWrites = (
  original: ServicingEvent,
): Record<Overlap, () => Promise<unknown>> => {
  const winner = {
    bookings: [{ listingId: 2, quantity: 2 }],
    date: "2026-04-02",
    name: "Winner",
  };
  const saveOriginal = () => updateServicingEvent(ATTENDEE_ID, original);
  return {
    aba: async () => {
      // Keep the row ids so only fresh ciphertext exposes the two saves.
      await updateServicingEvent(ATTENDEE_ID, {
        ...winner,
        bookings: [{ listingId: 1, quantity: 1 }, ...winner.bookings],
      });
      await saveOriginal();
    },
    capacity: () => takePlaces(2),
    changed: () => updateServicingEvent(ATTENDEE_ID, winner),
    date: () =>
      execute(sql`UPDATE attendees SET service_date = '2026-04-02'
      WHERE id = ${ATTENDEE_ID}`),
    deleted: () => deleteServicingEvent(ATTENDEE_ID),
    "extra-hold": () =>
      execute(sql`INSERT INTO listing_attendees (listing_id, attendee_id, quantity)
          VALUES (2, ${ATTENDEE_ID}, 1)`),
    holds: () =>
      execute(sql`UPDATE listing_attendees SET quantity = 2
      WHERE attendee_id = ${ATTENDEE_ID} AND listing_id = 1`),
    "no-op": saveOriginal,
    "stale-full": async () => {
      await saveOriginal();
      await takePlaces(2);
    },
  };
};

type Outcome = "saved" | "stale" | "deleted" | "capacity";

/** The faulty batch lets another writer act between the guard and the writes. */
const afterEarlyGuard = async (
  client: StatementClient,
  statements: Parameters<StatementClient["batch"]>[0],
) => {
  const [guard] = firstOf(statements, "The edit has no guard.");
  await client.execute(guard);
  return statements.slice(1);
};

const saveService = (
  existing: Hold[],
  bookings: Hold[],
  overlap: Overlap | undefined,
  detachGuard: boolean,
) =>
  withSubscriptionDb(async () => {
    const { keys } = await seedEdit(existing, true);
    return withRequestContext(async () => {
      setCachedSession({
        adminLevel: "owner",
        token: keys.token,
        userId: 1,
        wrappedDataKey: keys.wrappedDataKey,
      });
      const original = await readEvent();
      const event = requireValue(
        original.event,
        "The initial service event is absent.",
      );
      const revision = servicingStateRevision(event);
      const client = getDb();
      const before = stateCell<typeof original | null>(null);
      const batch: StatementClient["batch"] = async (statements, mode) => {
        if (!statements.some(writesRows)) return client.batch(statements, mode);
        setDb(client);
        const pending = detachGuard
          ? await afterEarlyGuard(client, statements)
          : statements;
        if (overlap) await competingWrites(event)[overlap]();
        before.write(await readEvent());
        return client.batch(pending, mode);
      };
      setDb(proxyMembers(client, { batch }));
      const draft = { bookings, date: "2026-04-03", name: "Draft" };
      const outcome = await outcomeOf<Outcome>(async () => {
        await updateServicingEvent(ATTENDEE_ID, draft, revision);
        return "saved";
      }, [
        [(error) => error instanceof StaleServicingEditError, "stale"],
        [(error) => error instanceof ServicingNotFoundError, "deleted"],
        [
          (error) =>
            error instanceof ServicingInputError &&
            error.message === "Not enough spots available.",
          "capacity",
        ],
      ]);
      return {
        after: await readEvent(),
        before: requireValue(
          before.get(),
          "The service edit did not reach its batch.",
        ),
        original,
        outcome,
      };
    });
  });

export const serviceEdit = (
  existing: Hold[],
  bookings: Hold[],
  overlap?: Overlap,
) => saveService(existing, bookings, overlap, false);

export const releaseWithDetachedGuard = (existing: Hold[]) =>
  saveService(existing, [], "aba", true);

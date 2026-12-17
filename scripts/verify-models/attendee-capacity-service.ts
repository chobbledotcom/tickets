/** Run the production service edit. A second writer runs after preflight but
 * before the first write batch. Only the early-guard control splits that batch. */
import { assert } from "@std/assert";
import { encryptWithKey } from "#crypto/encryption.ts";
import { generateKeyPair } from "#crypto/hybrid.ts";
import { generateDataKey, wrapKeyWithToken } from "#crypto/keys.ts";
import { applyAttendeeAtomicEdit } from "#db/attendees/atomic-update.ts";
import { ATTENDEE_KIND, SERVICING_KIND } from "#db/attendees/kind.ts";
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
  formatServicingCapacityError,
  StaleServicingEditError,
  servicingPii,
  servicingStateRevision,
} from "#db/attendees/servicing-rules.ts";
import { execute, executeBatch, getDb, queryOne, setDb } from "#db/client.ts";
import { CONFIG_KEYS, settings } from "#db/settings.ts";
import { type SqlStatement, sql } from "#db/sql.ts";
import { writesRows } from "#db/sql-text.ts";
import type { StatementClient } from "#db/statement-client.ts";
import { mapSequential, once } from "#fp";
import { stateCell } from "#scripts/fp.ts";
import type {
  BatchFact,
  ServiceFact,
} from "#scripts/verify-models/attendee-capacity-facts.ts";
import {
  ATTENDEE_ID,
  observedBatch,
  quantityOn,
  type Scenario,
  SLOT_IDS,
  type StoredTotals,
  seedSlots,
  storedTotals,
} from "#scripts/verify-models/attendee-capacity-seed.ts";
import {
  installPublicKey,
  MODEL_TIME,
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

const seedEdit = async (scenario: Scenario, service: boolean) => {
  const keys = await owner();
  await settings.setRaw(
    CONFIG_KEYS.WRAPPED_PRIVATE_KEY,
    keys.wrappedPrivateKey,
  );
  await installPublicKey(keys.publicKey);
  const pii = servicingPii("Original", "model-ticket");
  await executeBatch([
    sql`INSERT INTO attendees (id, created, kind, service_date)
        VALUES (${ATTENDEE_ID}, ${MODEL_TIME}, ${service ? SERVICING_KIND : ATTENDEE_KIND}, ${service ? "2026-04-01" : null})`,
    ...(await attendeePiiWriteStatements(ATTENDEE_ID, pii)),
  ]);
  await seedSlots(getDb(), scenario);
  return { keys, pii };
};

/** Exercise the customer default rather than infer refusal from an empty list. */
export const customerWithoutLines = (
  scenario: Scenario,
  permitEmpty: boolean,
) =>
  withSubscriptionDb(async () => {
    const { pii } = await seedEdit(scenario, false);
    const before = await storedTotals(getDb());
    const result = await applyAttendeeAtomicEdit(
      ATTENDEE_ID,
      pii,
      scenario.desired,
      permitEmpty ? { allowEmptyLines: true } : {},
    );
    assert(
      result.success || result.reason === "no_lines",
      JSON.stringify(result),
    );
    const after = await storedTotals(getDb());
    return observedBatch(
      scenario.tag,
      result.success,
      before,
      after,
      false,
      false,
    );
  });

type EventRead = {
  blob: string | undefined;
  date: string;
  event: ServicingEvent | null;
  name: string;
  one: number;
  totals: StoredTotals;
  two: number;
};

/** The delete can remove the event. Read its raw ciphertext separately so
 * identical visible details cannot hide two different saves. */
const readEvent = async (): Promise<EventRead> => {
  const event = await getServicingEvent(ATTENDEE_ID);
  const row = await queryOne<{ blob: string }>(
    sql`SELECT pii_blob AS blob FROM attendees WHERE id = ${ATTENDEE_ID}`,
  );
  assert(
    (event === null) === (row === null),
    "The event and its stored row disagree.",
  );
  const held = (listingId: number) => {
    const hold = event?.bookings.find(
      (booking) => booking.listingId === listingId,
    );
    return hold ? requireValue(hold.quantity, "The hold has no quantity.") : 0;
  };
  return {
    blob: row?.blob,
    date: event?.date ?? "",
    event,
    name: event?.name ?? "",
    one: held(SLOT_IDS.one),
    totals: await storedTotals(getDb()),
    two: held(SLOT_IDS.two),
  };
};

type Overlap =
  | "aba"
  | "capacity"
  | "changed"
  | "date"
  | "deleted"
  | "holds"
  | "no-op"
  | "stale-full";
type CompetingWrite = () => Promise<unknown>;

/** Separate SQL edits to the date or holds leave the ciphertext alone. A
 * normal save always encrypts again, even if the operator changes nothing. */
const competingWrites = (
  original: ServicingEvent,
): Record<Overlap, CompetingWrite> => {
  const winner = {
    bookings: [{ listingId: SLOT_IDS.two, quantity: 2 }],
    date: "2026-04-02",
    name: "Winner",
  };
  const saveOriginal = () => updateServicingEvent(ATTENDEE_ID, original);
  const takePlaces = () =>
    executeBatch([
      sql`INSERT INTO attendees (id, created) VALUES (8, ${MODEL_TIME})`,
      sql`INSERT INTO listing_attendees (listing_id, attendee_id, quantity)
          VALUES (${SLOT_IDS.one}, 8, 2)`,
    ]);
  return {
    aba: async () => {
      // Keep the row ids so only the new ciphertext exposes the two saves.
      await updateServicingEvent(ATTENDEE_ID, {
        ...winner,
        bookings: [
          { listingId: SLOT_IDS.one, quantity: 1 },
          ...winner.bookings,
        ],
      });
      await saveOriginal();
    },
    capacity: takePlaces,
    changed: () => updateServicingEvent(ATTENDEE_ID, winner),
    date: () =>
      execute(sql`UPDATE attendees SET service_date = '2026-04-02'
      WHERE id = ${ATTENDEE_ID}`),
    deleted: () => deleteServicingEvent(ATTENDEE_ID),
    holds: () =>
      execute(sql`UPDATE listing_attendees SET quantity = 2
      WHERE attendee_id = ${ATTENDEE_ID} AND listing_id = ${SLOT_IDS.one}`),
    "no-op": saveOriginal,
    "stale-full": async () => {
      await saveOriginal();
      await takePlaces();
    },
  };
};

/** Put the other writer between the read and the batch, never inside it.
 * The control moves the real first statement outside the transaction. */
const observeWrite = async (
  run: () => Promise<ServiceFact["outcome"]>,
  compete: CompetingWrite | undefined,
  earlyGuard: boolean,
) => {
  const client = getDb();
  const before = stateCell<EventRead | null>(null);
  const batch: StatementClient["batch"] = async (statements, mode) => {
    if (!statements.some(writesRows)) return client.batch(statements, mode);
    setDb(client);
    const pending = earlyGuard
      ? await splitGuard(client, statements)
      : statements;
    await compete?.();
    before.write(await readEvent());
    return client.batch(pending, mode);
  };
  setDb(proxyMembers(client, { batch }));
  const outcome = await run();
  return {
    after: await readEvent(),
    before: requireValue(
      before.get(),
      "The service edit did not reach its batch.",
    ),
    outcome,
  };
};

const splitGuard = async (
  client: StatementClient,
  statements: SqlStatement[],
) => {
  const [guard, ...writes] = firstOf(statements, "The edit has no guard.");
  await client.execute(guard);
  return writes;
};

const tryEdit = (
  scenario: Scenario,
  overlap: Overlap | undefined,
  earlyGuard: boolean,
) =>
  withSubscriptionDb(async () => {
    const { keys } = await seedEdit(scenario, true);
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
      const draft = {
        bookings: scenario.desired,
        date: "2026-04-03",
        name: "Draft",
      };
      const compete = overlap && competingWrites(event)[overlap];
      const run = () =>
        outcomeOf<ServiceFact["outcome"]>(async () => {
          await updateServicingEvent(ATTENDEE_ID, draft, revision);
          return "saved";
        }, [
          [(error) => error instanceof StaleServicingEditError, "stale"],
          [(error) => error instanceof ServicingNotFoundError, "deleted"],
          [
            (error) =>
              error instanceof ServicingInputError &&
              error.message ===
                formatServicingCapacityError("capacity_exceeded"),
            "capacity",
          ],
        ]);
      const { after, before, outcome } = await observeWrite(
        run,
        compete,
        earlyGuard,
      );
      const tag = overlap ?? scenario.tag;
      const batch = observedBatch(
        tag,
        outcome === "saved",
        before.totals,
        after.totals,
        true,
        false,
      );
      const service: ServiceFact = {
        afterDate: after.date,
        afterExists: after.event !== null,
        afterName: after.name,
        afterOne: after.one,
        afterTwo: after.two,
        batch: tag,
        beforeDate: before.date,
        beforeExists: before.event !== null,
        beforeName: before.name,
        beforeOne: before.one,
        beforeTwo: before.two,
        keptBlob: before.blob === after.blob,
        originalDate: original.date,
        originalOne: original.one,
        originalTwo: original.two,
        outcome,
        requestDate: draft.date,
        requestName: draft.name,
        requestOne: quantityOn(scenario.desired, "one"),
        requestTwo: quantityOn(scenario.desired, "two"),
        sameBlobAtWrite: original.blob === before.blob,
        sameRevisionAtWrite:
          before.event !== null &&
          servicingStateRevision(before.event) === revision,
      };
      return { batch, service };
    });
  });

export const serviceEdits = (
  release: Scenario,
  add: Scenario,
  earlyGuard: boolean,
): Promise<{ batch: BatchFact; service: ServiceFact }[]> => {
  const attempts: [Scenario, Overlap?][] = [
    [release],
    [add],
    [release, "changed"],
    [release, "date"],
    [release, "holds"],
    [release, "no-op"],
    [release, "aba"],
    [release, "deleted"],
    [add, "capacity"],
    [add, "stale-full"],
  ];
  return mapSequential(([scenario, overlap]: [Scenario, Overlap?]) =>
    tryEdit(scenario, overlap, earlyGuard && overlap === "aba"),
  )(attempts);
};

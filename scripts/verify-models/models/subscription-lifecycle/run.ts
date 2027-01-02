/** Run the real scheduled check and the real owner cancel against one stored
 * subscription state. Stripe replies are supplied assumptions. */
import { assertEquals } from "@std/assert";
import { stub } from "@std/testing/mock";
import { eventGroup } from "#accounting/refs.ts";
import { execute, queryOnePrimary } from "#db/client.ts";
import { sql } from "#db/sql.ts";
import { cancelOwnerSubscription } from "#features/subscriptions/cancellation.ts";
import { getSubscribedRowOrNull } from "#features/subscriptions/db.ts";
import type { SubscriptionStatus } from "#features/subscriptions/plan.ts";
import { recordObserved } from "#features/subscriptions/record.ts";
import { runSubscriptionCheck } from "#features/subscriptions/status-check.ts";
import { mapSequential, once } from "#fp";
import {
  paidInvoice,
  providerSubscription,
  seedBooking,
  withModelDb,
} from "#scripts/verify-models/fixtures/db.ts";
import { type RecordCell, recordCell } from "#shared/fp/cells.ts";
import { requireValue } from "#shared/required-value.ts";
import { stripeApi } from "#shared/stripe/index.ts";
import {
  type LifecycleCase,
  type LifecycleFacts,
  lifecycleScenario,
} from "./facts.ts";

type Move = LifecycleFacts["moves"][number];

/** What Stripe holds for one model subscription, and the requests it got. */
type World = {
  cancels: number;
  invoiceReads: number;
  paid: number;
  provider: SubscriptionStatus;
  reads: number;
  reply: LifecycleCase["reply"];
  row: number;
};

const REFUSAL = { reason: "rejected_request", status: "invalid" } as const;

const subscriptionOf = (row: number): string => `sub_life_${row}`;
const invoiceOf = (row: number): string => `in_life_${row}`;

const foundSubscription = (id: string, world: World) => ({
  resource: providerSubscription({
    amount: 600,
    id,
    interval: "month",
    listingId: world.row,
    status: world.provider,
  }),
  status: "found" as const,
});

const countCall = (
  ref: RecordCell<World>,
  field: "cancels" | "invoiceReads" | "reads",
): World => ref.patch({ [field]: ref.get()[field] + 1 });

/** Stripe ends a live subscription on request. It refuses to cancel an ended
 * one, as the real service does. */
const cancelAt = (id: string, ref: RecordCell<World>) => {
  const afterCount = countCall(ref, "cancels");
  const ended =
    afterCount.provider === "canceled" ||
    afterCount.provider === "incomplete_expired";
  if (afterCount.reply === "subscription-refused" || ended) return REFUSAL;
  return foundSubscription(id, ref.patch({ provider: "canceled" }));
};

const readAt = (id: string, ref: RecordCell<World>) => {
  const world = countCall(ref, "reads");
  return world.reply === "subscription-refused"
    ? REFUSAL
    : foundSubscription(id, world);
};

const invoicesAt = (_id: string, ref: RecordCell<World>) => {
  const world = countCall(ref, "invoiceReads");
  if (world.reply === "invoices-refused") return REFUSAL;
  const invoices = world.paid > 0 ? [paidInvoice(invoiceOf(world.row))] : [];
  return { resource: invoices, status: "found" as const };
};

/** The ledger rows of the whole site, and the paid renewals of one row. */
const ledgerOf = async (row: number) => {
  const group = await eventGroup(["renewal", invoiceOf(row)]);
  const counts = requireValue(
    await queryOnePrimary<{ legs: number; own: number; recorded: number }>(
      sql`SELECT COUNT(*) AS legs,
              COALESCE(SUM(transfer.event_group = ${group}), 0) AS own,
              COALESCE(SUM(transfer.event_group = ${group} AND transfer.kind = 'payment'), 0) AS recorded
         FROM transfers AS transfer`,
    ),
    "The ledger count returned no row",
  );
  return {
    other: Number(counts.legs) - Number(counts.own),
    recorded: Number(counts.recorded),
  };
};

/** The result comes from the stored row, not the scheduler report. */
const ignoreReport = (): undefined => undefined;

/** The scheduled check, from the row before this one. Earlier rows belong to
 * finished cases, so the pass reads this row only. */
const runCheck = async (row: number): Promise<string> => {
  await runSubscriptionCheck({
    checkpoint: String(row - 1),
    completeTask: ignoreReport,
    requestFollowUp: ignoreReport,
    setCheckpoint: ignoreReport,
  });
  return "returned";
};

const subscribedRow = async (row: number, missing: string) =>
  requireValue(await getSubscribedRowOrNull(row), missing);

/** The owner cancel of the Subscriptions page, below its route. The outcome
 * is the answer that the route turns into the message for the owner. */
const runCancel = async (row: number): Promise<string> =>
  cancelOwnerSubscription(
    await subscribedRow(
      row,
      "The subscription row is absent before its cancel",
    ),
  );

const COMMAND_RUNNERS = { cancel: runCancel, check: runCheck };

/** The real writer posts the renewal that the case already holds. */
const seedState = async (
  world: RecordCell<World>,
  sample: LifecycleCase,
  row: number,
) => {
  const id = subscriptionOf(row);
  await seedBooking({
    attendeeId: row,
    id: row,
    listingId: row,
    plan: { amount: 600, id, interval: "month", status: "active", tax: 0 },
    quantity: 1,
  });
  const seeded = await subscribedRow(row, "The seeded subscription is absent");
  if (sample.recorded > 0) await recordObserved(seeded, "active");
  await execute(
    sql`UPDATE listing_attendees SET subscription_status = ${sample.stored} WHERE id = ${row}`,
  );
  world.patch({
    invoiceReads: 0,
    paid: sample.paid,
    provider: sample.provider,
    reply: sample.reply,
  });
};

type Command = Pick<LifecycleCase, "command" | "reply">;

/** Use the stored status and money, not the intended seed or the last reply. */
const observeCommand = async (
  world: RecordCell<World>,
  { command, reply }: Command,
): Promise<Move> => {
  const { row, provider, paid } = world.get();
  world.patch({ cancels: 0, invoiceReads: 0, reads: 0, reply });
  const { subscriptionStatus: stored } = await subscribedRow(
    row,
    "The subscription row is absent before its command",
  );
  const before = await ledgerOf(row);
  const outcome = await COMMAND_RUNNERS[command](row);
  const after = await ledgerOf(row);
  const result = await subscribedRow(
    row,
    "The subscription row is absent after its command",
  );
  const finalWorld = world.get();
  const start = {
    command,
    paid,
    provider,
    recorded: before.recorded,
    reply,
    stored,
  };
  return {
    ...start,
    cancels: finalWorld.cancels,
    invoiceReads: finalWorld.invoiceReads,
    otherLegs: after.other - before.other,
    outcome,
    position: row,
    providerAfter: finalWorld.provider,
    reads: finalWorld.reads,
    recordedAfter: after.recorded,
    scenario: lifecycleScenario(start),
    storedAfter: result.subscriptionStatus,
  };
};

/** One request of a model subscription reaches its own Stripe state. A
 * request for another id fails. */
const withLifecycleProvider = async <Result>(
  sample: LifecycleCase,
  row: number,
  run: (world: RecordCell<World>) => Promise<Result>,
): Promise<Result> => {
  const world = recordCell<World>({
    cancels: 0,
    invoiceReads: 0,
    paid: sample.recorded,
    provider: "active",
    reads: 0,
    reply: "answers",
    row,
  });
  const answerWith =
    <Answer>(reply: (id: string, world: RecordCell<World>) => Answer) =>
    (id: string): Promise<Answer> => {
      assertEquals(id, subscriptionOf(row));
      return Promise.resolve(reply(id, world));
    };
  using _cancel = stub(stripeApi, "cancelSubscription", answerWith(cancelAt));
  using _read = stub(stripeApi, "readSubscription", answerWith(readAt));
  using _invoices = stub(stripeApi, "readPaidInvoices", answerWith(invoicesAt));
  await seedState(world, sample, row);
  return await run(world);
};

/** Run a path on one real row without a fresh seed between commands. */
const lifecycleTrace = (initial: LifecycleCase, later: readonly Command[]) =>
  withModelDb(() =>
    withLifecycleProvider(initial, 1, (world) =>
      mapSequential((command: Command) => observeCommand(world, command))([
        initial,
        ...later,
      ]),
    ),
  );

/** Check both real command orders across a refused invoice read on one row. */
export const observeLifecycleHistory = once(async () => {
  const check = { command: "check", reply: "answers" } as const;
  const cancel = { command: "cancel", reply: "invoices-refused" } as const;
  const start = {
    paid: 1,
    provider: "active",
    recorded: 0,
    stored: "trialing",
  } as const;
  return await mapSequential(([first, second]: readonly [Command, Command]) =>
    lifecycleTrace({ ...start, ...first }, [
      second,
      check,
      { command: "cancel", reply: "answers" },
    ]),
  )([
    [check, cancel],
    [cancel, check],
  ]);
});

/** Each row id is the position of the case in the list. */
export const lifecycleMoves = async (cases: readonly LifecycleCase[]) => {
  const moves = await withModelDb(() =>
    mapSequential(([index, sample]: [number, LifecycleCase]) =>
      withLifecycleProvider(sample, index + 1, (world) =>
        observeCommand(world, sample),
      ),
    )([...cases.entries()]),
  );
  // A continuous history on one real row must agree with the isolated moves.
  const byScenario = new Map(moves.map((move) => [move.scenario, move]));
  for (const path of await observeLifecycleHistory()) {
    for (const { position: _tracePos, ...step } of path) {
      const { position: _movePos, ...expected } = requireValue(
        byScenario.get(step.scenario),
        `Missing lifecycle move for trace step: ${step.scenario}`,
      );
      assertEquals(step, expected);
    }
  }
  return moves;
};

export const lostCancelMove = (sample: LifecycleCase) =>
  withModelDb(() =>
    withLifecycleProvider(sample, 1, async (world) => {
      await execute(sql`CREATE TRIGGER lose_cancel AFTER UPDATE OF subscription_status
        ON listing_attendees WHEN NEW.subscription_status = 'canceled'
        BEGIN UPDATE listing_attendees SET subscription_status = OLD.subscription_status
        WHERE id = NEW.id; END`);
      return observeCommand(world, sample);
    }),
  );

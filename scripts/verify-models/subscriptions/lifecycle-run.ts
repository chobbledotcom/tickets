/** Run the real scheduled check and the real owner cancel against one stored
 * subscription state. Stripe replies are supplied assumptions. */
import { stub } from "@std/testing/mock";
import { eventGroup } from "#accounting/refs.ts";
import { execute, queryOnePrimary } from "#db/client.ts";
import { sql } from "#db/sql.ts";
import { getSubscribedRowOrNull } from "#db/subscriptions.ts";
import { mapSequential } from "#fp";
import { type RecordCell, recordCell } from "#scripts/fp.ts";
import { requireValue } from "#shared/required-value.ts";
import { stripeApi } from "#shared/stripe.ts";
import { cancelOwnerSubscription } from "#shared/subscriptions/cancellation.ts";
import {
  SUBSCRIPTION_NODE_OF,
  type SubscriptionStatus,
} from "#shared/subscriptions/plan.ts";
import { recordObserved } from "#shared/subscriptions/record.ts";
import { runSubscriptionCheck } from "#shared/subscriptions/status-check.ts";
import {
  paidInvoice,
  providerSubscription,
  seedBooking,
  withSubscriptionDb,
} from "./environment.ts";
import {
  type LifecycleCase,
  type LifecycleFacts,
  lifecycleScenario,
} from "./lifecycle-facts.ts";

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
  const ended = SUBSCRIPTION_NODE_OF[afterCount.provider] === "ended";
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

/** The check reports its next checkpoint. The producer reads the row, not
 * the report. The check never reads the budget: no task gives no calls. */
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

/** The owner cancel of the Subscriptions page, below its route. The outcome
 * is the answer that the route turns into the message for the owner. */
const runCancel = async (row: number): Promise<string> => {
  const booking = requireValue(
    await getSubscribedRowOrNull(row),
    "The subscription row is absent before its cancel",
  );
  return (await cancelOwnerSubscription(booking)).outcome;
};

const COMMAND_RUNNERS = { cancel: runCancel, check: runCheck };

/** One step of a case, on the row that the case owns. */
type CaseStep<Result> = (
  world: RecordCell<World>,
  sample: LifecycleCase,
  row: number,
) => Promise<Result>;

/** Put the row and Stripe in the state of the case. The real writer posts
 * the renewal that the state already holds. */
const seedState: CaseStep<void> = async (world, sample, row) => {
  const id = subscriptionOf(row);
  await seedBooking({
    attendeeId: row,
    id: row,
    listingId: row,
    plan: { amount: 600, id, interval: "month", status: "active", tax: 0 },
    quantity: 1,
  });
  const seeded = requireValue(
    await getSubscribedRowOrNull(row),
    "The seeded subscription is absent",
  );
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

const observeCase: CaseStep<Move> = async (world, sample, row) => {
  await seedState(world, sample, row);
  const before = await ledgerOf(row);
  const outcome = await COMMAND_RUNNERS[sample.command](row);
  const after = await ledgerOf(row);
  const stored = requireValue(
    await getSubscribedRowOrNull(row),
    "The subscription row is absent after its command",
  );
  const finalWorld = world.get();
  return {
    cancels: finalWorld.cancels,
    command: sample.command,
    invoiceReads: finalWorld.invoiceReads,
    otherLegs: after.other - before.other,
    outcome,
    paid: sample.paid,
    position: row,
    provider: sample.provider,
    providerAfter: finalWorld.provider,
    reads: finalWorld.reads,
    recorded: before.recorded,
    recordedAfter: after.recorded,
    reply: sample.reply,
    scenario: lifecycleScenario(sample),
    stored: sample.stored,
    storedAfter: stored.subscriptionStatus,
  };
};

/** One request of a model subscription reaches its own Stripe state. A
 * request for another id fails. */
const withLifecycleProvider = async (
  worlds: ReadonlyMap<string, RecordCell<World>>,
  run: () => Promise<Move[]>,
): Promise<Move[]> => {
  const answerWith =
    <Answer>(reply: (id: string, world: RecordCell<World>) => Answer) =>
    (id: string): Promise<Answer> =>
      Promise.resolve(
        reply(
          id,
          requireValue(
            worlds.get(id),
            `No model subscription has the id ${id}`,
          ),
        ),
      );
  using _cancel = stub(stripeApi, "cancelSubscription", answerWith(cancelAt));
  using _read = stub(stripeApi, "readSubscription", answerWith(readAt));
  using _invoices = stub(stripeApi, "readPaidInvoices", answerWith(invoicesAt));
  return await run();
};

/** One database holds every case. Each case has a row of its own, and the
 * row id is the position of the case in the list. */
export const lifecycleMoves = (
  cases: readonly LifecycleCase[],
): Promise<Move[]> =>
  withSubscriptionDb(async () => {
    const entries = cases.map((sample, index) => {
      const row = index + 1;
      const world = recordCell<World>({
        cancels: 0,
        invoiceReads: 0,
        paid: sample.recorded,
        provider: "active",
        reads: 0,
        reply: "answers",
        row,
      });
      return { row, sample, world };
    });
    const worlds = new Map(
      entries.map(({ row, world }) => [subscriptionOf(row), world]),
    );
    return await withLifecycleProvider(worlds, () =>
      mapSequential(({ row, sample, world }: (typeof entries)[number]) =>
        observeCase(world, sample, row),
      )(entries),
    );
  });

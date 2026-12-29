/**
 * What scheduled maintenance keeps and what it removes: the SumUp checkouts
 * whose recovery state decides their fate, and the sealed orders a late
 * payment callback can still need. The stories plant the rows the way
 * the site writes them and run the real scheduled job.
 */

import { hmacHash } from "#crypto/hashing.ts";
import {
  linkCheckoutBundleToSession,
  openCheckoutBundle,
  sealCheckoutBundle,
} from "#db/checkout-bundles.ts";
import { execute, queryAll, queryOne } from "#db/client.ts";
import { sql } from "#db/sql.ts";
import { getDueSumupCheckouts } from "#db/sumup-recovery.ts";
import { MAINTENANCE_TASKS } from "#shared/maintenance/registry.ts";
import { maintenance } from "#shared/maintenance/runner.ts";
import { seedSquareLink } from "#test/shared/square/link-end-helpers.ts";
import {
  type ActOnTheStory,
  requiredWorldValue,
  type TicketsWorld,
} from "#test/specs/support/world.ts";
import { stubFetch } from "#test-utils/fetch-stub.ts";
import { configureSquare } from "#test-utils/square/fixtures.ts";
import { plantSumupRecoveryRow } from "#test-utils/sumup.ts";

/** The real scheduled maintenance job: the registry's tasks, through the
 * runner that claims and runs them. */
export const runScheduledMaintenance: ActOnTheStory = async (_world) => {
  await maintenance.run(MAINTENANCE_TASKS);
};

const dayAgoIso = (days: number): string =>
  new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

/** The names the story gives the planted SumUp checkouts, and the ids they
 * carry in the database. */
const CHECKOUT_IDS = {
  oldFinished: "prune-old-finished",
  oldWaiting: "prune-old-waiting",
  recentFinished: "prune-recent-finished",
} as const;

/** Plant one SumUp checkout row the recovery machinery stores: the state
 * decides its fate, the day it was created decides when. */
const plantCheckout = (
  id: string,
  state: string,
  created: string,
): Promise<unknown> =>
  plantSumupRecoveryRow(
    id,
    state,
    state === "waiting" ? "2000-01-01T00:00:00.000Z" : null,
    created,
  );

/** The SumUp checkouts the retention story talks about: old and finished,
 * equally old but still waiting to hear, and recently finished. */
export const plantRetentionCheckouts: ActOnTheStory = async (_world) => {
  const old = dayAgoIso(2);
  await plantCheckout(CHECKOUT_IDS.oldFinished, "finished", old);
  await plantCheckout(CHECKOUT_IDS.oldWaiting, "waiting", old);
  await plantCheckout(
    CHECKOUT_IDS.recentFinished,
    "finished",
    new Date().toISOString(),
  );
};

/** The recovery states of the planted checkouts, by the story's name for
 * them. A checkout maintenance took away is simply absent. */
export const plantedCheckoutStates = async (): Promise<Map<string, string>> => {
  const planted = await queryAll<{
    recovery_state: string;
    sumup_id: string;
  }>(
    sql`SELECT sumup_id, recovery_state FROM sumup_checkouts WHERE sumup_id LIKE 'prune-%'`,
  );
  return new Map(
    planted.map((row) => [
      row.sumup_id.slice("prune-".length),
      row.recovery_state,
    ]),
  );
};

/** The planted checkouts the recovery pass would ask about now: the work
 * maintenance must leave reachable. */
export const plantedCheckoutsDueForRecovery = async (): Promise<string[]> =>
  (await getDueSumupCheckouts())
    .map((checkout) => checkout.sumupId)
    .filter((sumupId) => sumupId.startsWith("prune-"));

const PAID_SESSION = "prune-paid-checkout";
const orders = new WeakMap<TicketsWorld, { paid: string; expired: string }>();

const plantSquareOrder = async (
  session: string,
  answer: string,
  ageDays: number,
): Promise<string> => {
  const token = await sealCheckoutBundle({
    checkout_text_answers: JSON.stringify({
      booking: [{ questionId: 3, text: answer }],
      lines: [],
    }),
  });
  await linkCheckoutBundleToSession(token, session);
  const created = dayAgoIso(ageDays);
  await execute(
    sql`UPDATE checkout_bundles SET created_at = ${created} WHERE session_index = ${await hmacHash(session)}`,
  );
  return token;
};

export const plantSquareOrders: ActOnTheStory = async (world) => {
  // Square's native lifetime is 180 days and the retry window is 3 more.
  const paid = await plantSquareOrder(PAID_SESSION, "Arriving late", 181);
  const expired = await plantSquareOrder(
    "prune-expired-checkout",
    "Vegetarian",
    184,
  );
  // single-assignment-ignore: a story keeps its orders per world
  orders.set(world, { expired, paid });
  await seedSquareLink(PAID_SESSION, "prune-paid-link", dayAgoIso(1));
  await configureSquare();
  using _provider = stubFetch(
    new Response(
      '{"errors":[{"code":"ORDER_NOT_OPEN","detail":"Order has a PAID payment"}]}',
      { status: 409 },
    ),
  );
  await maintenance.run(
    MAINTENANCE_TASKS.filter((task) => task.name === "square_link_expiry"),
  );
};

export const paidSquareHandle = async () =>
  queryOne(
    sql`SELECT 1 FROM square_link_ends WHERE session_index = ${await hmacHash(PAID_SESSION)}`,
  );

export const readSquareOrder = (
  world: TicketsWorld,
  kind: "paid" | "expired",
) =>
  openCheckoutBundle(
    requiredWorldValue(orders.get(world), "Square orders")[kind],
  );

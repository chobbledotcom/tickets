/**
 * A booking still owes an email and a webhook for attendee 1. A recovery
 * claims both messages. If it returns just the email, a second recovery can
 * claim it. Each recovery must preserve the debt and its badge colour.
 *
 * The model assumes serial transactions, successful writes and truthful send
 * results. It excludes forced sends, crashes and a normal send already in
 * flight when a recovery claims the same message. It cannot prove delivery.
 */
import { assert } from "@std/assert";
import {
  type ClaimedNotificationSide,
  claimOutstandingNotificationFlags,
  clearPendingFlagStatement,
  restoreClaimedNotificationFlags,
} from "#db/attendees/notification-flags.ts";
import { execute, queryOne } from "#db/client.ts";
import { sql } from "#db/sql.ts";
import { mapSequential } from "#fp";
import {
  type FiniteMachine,
  finiteData,
  type Move,
} from "#scripts/verify-models/finite.ts";
import { readModel } from "#scripts/verify-models/language.ts";
import {
  bindNotificationFlagLease,
  type NotificationRules,
} from "#scripts/verify-models/notification-flag-lease-language.ts";
import {
  MODEL_TIME,
  withSubscriptionDb,
} from "#scripts/verify-models/subscriptions/environment.ts";
import {
  PENDING_NOTIFICATION_SIDES,
  type PendingNotificationFlag,
  type PendingNotificationSide,
} from "#shared/attendees/notification-flags.ts";
import { requireValue } from "#shared/required-value.ts";

type Lease = NotificationRules["domain"]["leases"]["values"][number];
// SQL flags: 0 means clear, 1 means online, 2 means an admin added the person.
type Stored = Record<PendingNotificationSide, PendingNotificationFlag>;
// Each lease is model memory: no holder, recovery w1 or w2, or an accepted send.
type State = Stored & Record<`${PendingNotificationSide}Lease`, Lease>;
type Fault = "none" | "lost email" | "wrong colour";

const store = ({ email, webhooks }: Stored) =>
  execute(
    sql`UPDATE attendees SET email_pending = ${email}, webhooks_pending = ${webhooks} WHERE id = 1`,
  );
const read = async (): Promise<Stored> => {
  const row = await queryOne<Stored>(
    sql`SELECT email_pending AS email, webhooks_pending AS webhooks FROM attendees WHERE id = 1`,
  );
  return requireValue(
    row,
    "The attendee disappeared after a notification write.",
  );
};

const leaseOf = (side: PendingNotificationSide) => `${side}Lease` as const;

const observeWrite = async <Result>(
  before: Stored,
  write: () => Promise<Result>,
) => {
  await store(before);
  const result = await write();
  return { after: await read(), result };
};

/** Check that the transaction captured each raised flag exactly once.
 * Keep the original result for Restore even when the Claim control loses it. */
const claim = async (
  before: Stored,
  rule: NotificationRules["claim"],
  fault: Fault,
) => {
  const { after, result: claimed } = await observeWrite(before, () =>
    claimOutstandingNotificationFlags(1),
  );
  const sides = new Set(claimed.map(({ side }) => side));
  assert(sides.size === claimed.length, "Duplicate notification claim.");
  for (const side of PENDING_NOTIFICATION_SIDES) {
    assert(
      sides.has(side) === before[side] > rule.captures.limit,
      "Incorrect notification claim.",
    );
  }
  for (const { side, previous } of claimed) {
    assert(previous === before[side], "The recovery captured the wrong flag.");
  }
  const captures =
    fault === "lost email"
      ? claimed.filter(({ side }) => side !== "email")
      : claimed;
  const moves = rule.request.workers.map(
    (worker): Move<State> => ({
      when: before,
      write: {
        ...after,
        ...Object.fromEntries(
          captures.map(({ side }) => [leaseOf(side), worker]),
        ),
      },
    }),
  );
  return { claimed, moves };
};

/** SQL checks zero, not ownership. The caller must still hold every side
 * that it returns. A combined return therefore needs one common holder. */
const restore = async (
  before: Stored,
  claimed: readonly ClaimedNotificationSide[],
  rule: NotificationRules["restore"],
  fault: Fault,
): Promise<Move<State>[]> => {
  const returned =
    fault === "wrong colour"
      ? claimed.map(
          (capture): ClaimedNotificationSide =>
            capture.side === "email" ? { ...capture, previous: 1 } : capture,
        )
      : claimed;
  const { after } = await observeWrite(before, () =>
    restoreClaimedNotificationFlags(1, returned),
  );
  const holders = (holder: Lease) =>
    Object.fromEntries(claimed.map(({ side }) => [leaseOf(side), holder]));
  const released = holders(rule.release.lease);
  return rule.holders.workers.map((worker) => ({
    when: { ...before, ...holders(worker) },
    write: { ...after, ...released },
  }));
};

/** A normal send clears a stored flag. An accepted recovery already holds zero. */
const send = async (
  before: Stored,
  side: PendingNotificationSide,
  rule: NotificationRules["send"],
): Promise<Move<State>[]> => {
  const lease = leaseOf(side);
  const accepted = { [lease]: rule.accept.lease };
  if (before[side] === rule.guard.flag) {
    return rule.guard.workers.map((worker) => ({
      when: { ...before, [lease]: worker },
      write: accepted,
    }));
  }
  const { after } = await observeWrite(before, () =>
    execute(clearPendingFlagStatement(side, [1])),
  );
  return [{ when: before, write: { ...after, ...accepted } }];
};

/** Each side has one possible positive colour. The observed single-side
 * claims also supply partial returns after a claim of both messages. */
const observe = async (
  before: Stored,
  captures: readonly ClaimedNotificationSide[][],
  rules: NotificationRules,
  fault: Fault,
) => {
  const returns = captures.filter((claimed) =>
    claimed.every(({ side }) => before[side] === rules.restore.guard.flag),
  );
  const restored = await mapSequential((claimed: ClaimedNotificationSide[]) =>
    restore(before, claimed, rules.restore, fault),
  )(returns);
  const sent = await mapSequential((side: PendingNotificationSide) =>
    send(before, side, rules.send),
  )(rules.send.select.sides);
  return { restore: restored.flat(), send: sent.flat() };
};

/** Apalache checks the start and any enabled move or pause from a safe state.
 * The SQL observations cover all four combinations of clear and original flags. */
export const notificationMachine = async (
  fault: Fault,
  text = readModel("NotificationFlagLease"),
): Promise<FiniteMachine<State>> => {
  const rules = bindNotificationFlagLease(text);
  const { domain, safety, start } = rules;
  // Different origins expose a swap, even if both flags stay positive.
  const initial = {
    email: start.email.colour,
    emailLease: start.email.lease,
    webhooks: start.webhooks.colour,
    webhooksLease: start.webhooks.lease,
  };
  await execute(
    sql`INSERT INTO attendees (id, created) VALUES (1, ${MODEL_TIME})`,
  );
  const { flag } = domain.inputs;
  const inputs = ([flag, initial.email] as const).flatMap((email) =>
    ([flag, initial.webhooks] as const).map((webhooks) => ({
      email,
      webhooks,
    })),
  );
  const claims = await mapSequential((before: Stored) =>
    claim(before, rules.claim, fault),
  )(inputs);
  const captures = claims
    .map(({ claimed }) => claimed)
    .filter((sides) => sides.length >= rules.restore.size.minimum);
  const observations = await mapSequential((before: Stored) =>
    observe(before, captures, rules, fault),
  )(inputs);
  const occupied = domain.leases.values.filter(
    (lease) => lease !== safety.duplicate.lease,
  );
  return {
    actions: {
      Claim: claims.flatMap((row) => row.moves),
      Restore: observations.flatMap((row) => row.restore),
      Send: observations.flatMap((row) => row.send),
    },
    domains: {
      email: domain.flags.values,
      emailLease: domain.leases.values,
      webhooks: domain.flags.values,
      webhooksLease: domain.leases.values,
    },
    // A debt must keep its original colour until a worker holds it or a send succeeds.
    forbidden: PENDING_NOTIFICATION_SIDES.flatMap((side) => [
      { [side]: safety.missing.flag, [leaseOf(side)]: safety.missing.lease },
      { [side]: safety.wrong[side] },
      ...occupied.map((holder) => ({
        [side]: initial[side],
        [leaseOf(side)]: holder,
      })),
    ]),
    initial,
  };
};

const leaseData = (fault: Fault) => () =>
  withSubscriptionDb(async () =>
    finiteData("NotificationFlagLease", await notificationMachine(fault)),
  );

export const notificationFlagLeaseModelData = leaseData("none");
export const corruptClaimWithoutCaptureData = leaseData("lost email");
export const corruptRestoreColourData = leaseData("wrong colour");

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

const workers = ["w1", "w2"] as const;
const leases = ["none", ...workers, "sent"] as const;
const initial = {
  email: 2,
  emailLease: "none",
  webhooks: 1,
  webhooksLease: "none",
} as const;
type Worker = (typeof workers)[number];
type Stored = Record<PendingNotificationSide, PendingNotificationFlag>;
type State = Stored &
  Record<`${PendingNotificationSide}Lease`, (typeof leases)[number]>;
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

const claim = async (before: Stored, fault: Fault): Promise<Move<State>[]> => {
  const { after, result: claimed } = await observeWrite(before, () =>
    claimOutstandingNotificationFlags(1),
  );
  const captures = claimed.filter(
    ({ side }) => !(fault === "lost email" && side === "email"),
  );
  assert(
    new Set(captures.map(({ side }) => side)).size === captures.length,
    "Duplicate notification claim.",
  );
  for (const { side, previous } of captures) {
    assert(
      previous > 0 && previous === before[side],
      "The recovery captured the wrong flag.",
    );
  }
  return workers.map((worker) => ({
    when: before,
    write: {
      ...after,
      ...Object.fromEntries(
        captures.map(({ side }) => [leaseOf(side), worker]),
      ),
    },
  }));
};

const restore = async (
  before: Stored,
  sides: readonly PendingNotificationSide[],
  fault: Fault,
): Promise<Move<State>[]> => {
  const claimed: ClaimedNotificationSide[] = sides.map((side) => ({
    previous: fault === "wrong colour" ? 1 : initial[side],
    side,
  }));
  const { after } = await observeWrite(before, () =>
    restoreClaimedNotificationFlags(1, claimed),
  );
  const holders = (holder: Worker | "none") =>
    Object.fromEntries(sides.map((side) => [leaseOf(side), holder]));
  return workers.map((worker) => ({
    when: { ...before, ...holders(worker) },
    write: { ...after, ...holders("none") },
  }));
};

/** A normal send clears a stored flag. An accepted recovery already holds zero. */
const send = async (
  before: Stored,
  side: PendingNotificationSide,
): Promise<Move<State>[]> => {
  const lease = leaseOf(side);
  if (before[side] === 0) {
    return workers.map((worker) => ({
      when: { ...before, [lease]: worker },
      write: { [lease]: "sent" },
    }));
  }
  const { after } = await observeWrite(before, () =>
    execute(clearPendingFlagStatement(side, [1])),
  );
  return [{ when: before, write: { ...after, [lease]: "sent" } }];
};

const observe = async (before: Stored, fault: Fault) => {
  const zero = PENDING_NOTIFICATION_SIDES.filter((side) => before[side] === 0);
  const subsets = zero.map((side) => [side]);
  const returns = zero.length === 2 ? [...subsets, zero] : subsets;
  return {
    claim: await claim(before, fault),
    restore: (
      await mapSequential((sides: PendingNotificationSide[]) =>
        restore(before, sides, fault),
      )(returns)
    ).flat(),
    send: (
      await mapSequential((side: PendingNotificationSide) =>
        send(before, side),
      )([...PENDING_NOTIFICATION_SIDES])
    ).flat(),
  };
};

/** A side is either stored at its original colour, held by one recovery, or sent. */
export const notificationMachine = async (
  fault: Fault,
): Promise<FiniteMachine<State>> => {
  await execute(
    sql`INSERT INTO attendees (id, created) VALUES (1, ${MODEL_TIME})`,
  );
  const inputs = ([0, initial.email] as const).flatMap((email) =>
    ([0, initial.webhooks] as const).map((webhooks) => ({ email, webhooks })),
  );
  const observations = await mapSequential((before: Stored) =>
    observe(before, fault),
  )(inputs);
  return {
    actions: {
      Claim: observations.flatMap((row) => row.claim),
      Restore: observations.flatMap((row) => row.restore),
      Send: observations.flatMap((row) => row.send),
    },
    domains: {
      email: [0, 1, 2],
      emailLease: leases,
      webhooks: [0, 1, 2],
      webhooksLease: leases,
    },
    forbidden: PENDING_NOTIFICATION_SIDES.flatMap((side) => [
      { [side]: 0, [leaseOf(side)]: "none" },
      { [side]: side === "email" ? 1 : 2 },
      ...[...workers, "sent"].map((holder) => ({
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

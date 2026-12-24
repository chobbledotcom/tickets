import {
  type Bound,
  distinct,
  phrase,
  section,
  vocabularyFor,
  wording,
} from "#scripts/verify-models/compiler/language.ts";
import { PENDING_NOTIFICATION_SIDES } from "#shared/attendees/notification-flags.ts";

const colour = { admin: 2, online: 1 } as const;
const clear = { clear: 0 } as const;
const flag = { ...clear, ...colour } as const;
const lease = {
  sent: "sent",
  unclaimed: "none",
  "with the first recovery": "w1",
  "with the second recovery": "w2",
} as const;
const recoveries = {
  "either recovery": ["w1", "w2"],
  "the first recovery": ["w1"],
  "the second recovery": ["w2"],
} as const;

const original = wording({ colour, lease });

const vocabulary = {
  claim: section("Action", "Claim", {
    captures: phrase(
      "Before the proof, the producer checks for one capture per flag above {limit} and no other captures",
      { limit: { one: 1, zero: 0 } },
    ),
    colour:
      "Before the proof, the producer checks each capture against the flag value before the claim",
    request: phrase("Let {workers} claim the outstanding flags", {
      workers: recoveries,
    }),
    write:
      "Read both flags after the claim and give the recovery a lease for each capture",
  }),
  domain: section("Domain", "Email and webhook debts", {
    flags: phrase("Each flag is {values}", {
      values: {
        "clear (zero) or shows a debt in its badge colour: online (one, red) or admin (two, orange)":
          [flag.clear, flag.online, flag.admin],
      },
    }),
    inputs: phrase(
      "Observe all four pairs of flags, each {flag} or at its original colour from the initial state",
      { flag: clear },
    ),
    leases: phrase("Each lease can be {values}", {
      values: {
        "unclaimed, with the first recovery, with the second recovery or sent":
          [lease.unclaimed, ...recoveries["either recovery"], lease.sent],
      },
    }),
  }),
  restore: section("Action", "Restore", {
    guard: phrase("Require a {flag} flag for each side in the return", {
      flag,
    }),
    holders: phrase(
      "Choose {workers} and require it to hold every lease in the return",
      { workers: recoveries },
    ),
    release: phrase("Mark each returned lease as {lease}", { lease }),
    size: phrase("Return {minimum} from a claim, in any combination", {
      minimum: { "at least one side": 1, "both sides": 2 },
    }),
    write:
      "Ask the database to restore the captured colours and read both flags",
  }),
  safety: section(
    "Invariant",
    "Keep each debt and its original colour until success",
    {
      duplicate: phrase(
        "Forbid the original colour unless the lease is {lease}",
        {
          lease,
        },
      ),
      missing: phrase("When a lease is {lease}, its flag must not be {flag}", {
        flag,
        lease,
      }),
      wrong: phrase(
        "Forbid {email} for the email and {webhooks} for the webhook",
        {
          email: colour,
          webhooks: colour,
        },
      ),
    },
  ),
  send: section("Action", "Send", {
    accept: phrase("Mark the lease as {lease}", { lease }),
    guard: phrase("If its flag is {flag}, require a lease with {workers}", {
      flag,
      workers: recoveries,
    }),
    select: phrase("Send {sides}", {
      sides: {
        "one side at a time": PENDING_NOTIFICATION_SIDES,
        "only the email": ["email"],
        "only the webhook": ["webhooks"],
      },
    }),
    write: "Otherwise ask the database to clear that flag and read both flags",
  }),
  start: section("Initially", "Before the first recovery", {
    email: original("The email flag is {colour} and its lease is {lease}"),
    webhooks: original("The webhook flag is {colour} and its lease is {lease}"),
  }),
};

export type NotificationRules = Bound<typeof vocabulary>;

export const bindNotificationFlagLease = vocabularyFor(
  vocabulary,
  ({ start }) => {
    distinct("Initial notification colours", [
      start.email.colour,
      start.webhooks.colour,
    ]);
  },
);

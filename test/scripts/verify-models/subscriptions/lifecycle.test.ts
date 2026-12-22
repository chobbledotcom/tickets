// test-groups: run-alone
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { range } from "#fp";
import type { CheckPhase } from "#scripts/verify-models/spec.ts";
import { lifecycleFacts } from "#scripts/verify-models/subscriptions/lifecycle.ts";
import type { LifecycleFacts } from "#scripts/verify-models/subscriptions/lifecycle-facts.ts";
import { lifecycleTrace } from "#scripts/verify-models/subscriptions/lifecycle-run.ts";
import { requireValue } from "#shared/required-value.ts";
import { factControls } from "#test/scripts/verify-models/control-history.ts";
import { registeredModel } from "#test/scripts/verify-models/registered-model.ts";
import { records } from "#test-utils/tla-data.ts";

/** Each row names a test, the move, and the fields that the move must hold.
 * A move name is command/reply/stored/provider/paid/recorded. */
/* jscpd:ignore-start -- static data, not code */
const MOVE_CASES: readonly (readonly [
  title: string,
  scenario: string,
  expected: Partial<LifecycleFacts["moves"][number]>,
])[] = [
  [
    "the check stores a new live status with its paid renewal",
    "check/answers/trialing/active/1/0",
    {
      cancels: 0,
      invoiceReads: 1,
      otherLegs: 0,
      outcome: "returned",
      providerAfter: "active",
      reads: 1,
      recordedAfter: 1,
      storedAfter: "active",
    },
  ],
  [
    "the check ends a row in the write that records its last renewal",
    "check/answers/active/canceled/1/0",
    { invoiceReads: 1, reads: 1, recordedAfter: 1, storedAfter: "canceled" },
  ],
  [
    "the check leaves the row when the invoice read is refused",
    "check/invoices-refused/active/canceled/1/0",
    { invoiceReads: 1, reads: 1, recordedAfter: 0, storedAfter: "active" },
  ],
  [
    "the check leaves the row when the subscription read is refused",
    "check/subscription-refused/active/canceled/1/0",
    { invoiceReads: 0, reads: 1, recordedAfter: 0, storedAfter: "active" },
  ],
  [
    "the check never asks Stripe about an ended row",
    "check/answers/canceled/active/1/0",
    {
      cancels: 0,
      invoiceReads: 0,
      reads: 0,
      recordedAfter: 0,
      storedAfter: "canceled",
    },
  ],
  [
    "the owner cancels a live row and keeps its last renewal",
    "cancel/answers/active/active/1/0",
    {
      cancels: 1,
      invoiceReads: 1,
      outcome: "cancelled",
      providerAfter: "canceled",
      reads: 0,
      recordedAfter: 1,
      storedAfter: "canceled",
    },
  ],
  [
    "the owner reads the end that Stripe already holds",
    "cancel/answers/past_due/incomplete_expired/1/0",
    {
      cancels: 1,
      outcome: "cancelled",
      providerAfter: "incomplete_expired",
      reads: 1,
      recordedAfter: 1,
      storedAfter: "incomplete_expired",
    },
  ],
  [
    "the owner reads that the page is behind when the invoice read is refused",
    "cancel/invoices-refused/active/active/1/0",
    {
      cancels: 1,
      outcome: "behind",
      providerAfter: "canceled",
      recordedAfter: 0,
      storedAfter: "active",
    },
  ],
  [
    "the owner reads that Stripe did not cancel",
    "cancel/subscription-refused/active/active/1/1",
    {
      cancels: 1,
      invoiceReads: 0,
      outcome: "not_cancelled",
      providerAfter: "active",
      reads: 1,
      recordedAfter: 1,
      storedAfter: "active",
    },
  ],
  [
    "the owner cannot cancel an ended row",
    "cancel/answers/canceled/canceled/1/1",
    {
      cancels: 0,
      invoiceReads: 0,
      outcome: "ended",
      reads: 0,
      recordedAfter: 1,
      storedAfter: "canceled",
    },
  ],
];

/** Each control changes only these fields. Null removes one move. */
const CONTROL_CASES: readonly (readonly [
  name: string,
  phase: CheckPhase,
  scenario: string,
  patch: Partial<LifecycleFacts["moves"][number]> | null,
])[] = [
  [
    "local end before the Stripe end",
    "step",
    "check/answers/active/active/0/0",
    { storedAfter: "canceled" },
  ],
  [
    "renewal recorded twice",
    "step",
    "check/answers/active/active/1/1",
    { recordedAfter: 2 },
  ],
  [
    "ended row opened again",
    "step",
    "check/answers/canceled/canceled/0/0",
    { storedAfter: "active" },
  ],
  [
    "cancelled answer without an end",
    "step",
    "cancel/answers/active/active/0/0",
    { storedAfter: "active" },
  ],
  [
    "invoice refusal changed the row",
    "step",
    "check/invoices-refused/active/paused/1/0",
    { storedAfter: "paused" },
  ],
  [
    "end before the last renewal",
    "step",
    "check/answers/active/canceled/1/0",
    { recordedAfter: 0 },
  ],
  [
    "missing lifecycle move",
    "initial",
    "check/answers/active/active/0/0",
    null,
  ],
];
/* jscpd:ignore-end */

const expectedOutcome = (
  { command, reply }: LifecycleFacts["moves"][number],
  live: boolean,
) => {
  if (command === "check") return "returned";
  if (!live) return "ended";
  if (reply === "subscription-refused") return "not_cancelled";
  return reply === "answers" ? "cancelled" : "behind";
};

const expectedMove = (fact: LifecycleFacts["moves"][number]) => {
  const ended = ["canceled", "incomplete_expired"];
  const live = !ended.includes(fact.stored);
  const cancel = fact.command === "cancel";
  const answered = live && fact.reply !== "subscription-refused";
  const accepted = cancel && answered && !ended.includes(fact.provider);
  return {
    cancels: Number(cancel && live),
    committed: live && fact.reply === "answers",
    invoiceReads: Number(answered),
    otherLegs: 0,
    outcome: expectedOutcome(fact, live),
    providerAfter: accepted ? "canceled" : fact.provider,
    reads: Number(live && !accepted),
  };
};

describe("SubscriptionLifecycle production evidence", () => {
  it("runs every command against every state and reply, in the expected order", async () => {
    const { moves } = await lifecycleFacts();
    const statuses = [
      "active",
      "canceled",
      "incomplete",
      "incomplete_expired",
      "past_due",
      "paused",
      "trialing",
      "unpaid",
    ];
    const ledgers = ["0/0", "1/0", "1/1"];
    const replies = ["answers", "subscription-refused", "invoices-refused"];
    const pairs = statuses.flatMap((stored) =>
      statuses.map((provider) => `${stored}/${provider}`),
    );
    const states = pairs.flatMap((pair) =>
      ledgers.map((ledger) => `${pair}/${ledger}`),
    );
    const commands = ["check", "cancel"].flatMap((command) =>
      replies.map((reply) => `${command}/${reply}`),
    );
    const expected = commands.flatMap((command) =>
      states.map((state) => `${command}/${state}`),
    );
    expect(expected.length).toBe(1152);
    expect(new Set(expected).size).toBe(1152);
    expect(moves.map((fact) => fact.scenario)).toEqual(expected);
    expect(moves.map((fact) => fact.position)).toEqual(
      range(1, expected.length + 1),
    );
  });

  it("starts each command from the state that its case names", async () => {
    const { moves } = await lifecycleFacts();
    for (const fact of moves) {
      const [command, reply, stored, provider, paid, recorded] =
        fact.scenario.split("/");
      expect({
        command: fact.command,
        paid: String(fact.paid),
        provider: fact.provider,
        recorded: String(fact.recorded),
        reply: fact.reply,
        stored: fact.stored,
      }).toEqual({ command, paid, provider, recorded, reply, stored });
    }
  });

  it("checks each reply, row and ledger even when the initial states disagree", async () => {
    const { moves } = await lifecycleFacts();
    for (const fact of moves) {
      const { committed, ...expected } = expectedMove(fact);
      expect(fact).toMatchObject({
        ...expected,
        recordedAfter: committed ? fact.paid : fact.recorded,
        storedAfter: committed ? expected.providerAfter : fact.stored,
      });
    }
  });

  it("matches the checker moves to both real command orders across a refused invoice read", async () => {
    const data = await registeredModel("SubscriptionLifecycle").data();
    const moves = records(data, "Moves");
    expect(moves).toEqual((await lifecycleFacts()).moves);
    const check = { command: "check", reply: "answers" } as const;
    const cancel = { command: "cancel", reply: "invoices-refused" } as const;
    const start = {
      paid: 1,
      provider: "active",
      recorded: 0,
      stored: "trialing",
    } as const;
    for (const order of [
      [check, cancel],
      [cancel, check],
    ] as const) {
      const [first, second] = order;
      const path = await lifecycleTrace({ ...start, ...first }, [
        second,
        check,
        { command: "cancel", reply: "answers" },
      ]);
      expect(path.map((step) => step.outcome)).toEqual([
        first.command === "check" ? "returned" : "behind",
        second.command === "check" ? "returned" : "behind",
        "returned",
        "ended",
      ]);
      for (const { position: _, ...step } of path)
        expect(moves.filter((row) => row.scenario === step.scenario)).toEqual([
          expect.objectContaining(step),
        ]);
      expect(path.at(-1)).toMatchObject({
        cancels: 0,
        invoiceReads: 0,
        provider: "canceled",
        reads: 0,
        recorded: 1,
        recordedAfter: 1,
        stored: "canceled",
        storedAfter: "canceled",
      });
    }
  });

  for (const [title, scenario, expected] of MOVE_CASES) {
    it(title, async () => {
      const { moves } = await lifecycleFacts();
      const move = requireValue(
        moves.find((fact) => fact.scenario === scenario),
        `Missing lifecycle move: ${scenario}`,
      );
      expect(move).toMatchObject(expected);
    });
  }
});

describe("SubscriptionLifecycle negative controls", () => {
  const { controls } = registeredModel("SubscriptionLifecycle");

  it("registers each control once", () => {
    expect(controls.map((control) => control.name).toSorted()).toEqual(
      CONTROL_CASES.map(([name]) => name).toSorted(),
    );
  });

  const expectChange = factControls(
    "SubscriptionLifecycle",
    ["Moves"],
    ["Statuses"],
  );
  for (const [name, phase, scenario, patch] of CONTROL_CASES) {
    it(`changes its own move: ${name}`, async () => {
      await expectChange(
        name,
        "Moves",
        { match: (fact) => fact.scenario === scenario, patch },
        phase,
      );
    });
  }
});

import { expect } from "@std/expect";
import { join } from "@std/path";
import { it } from "@std/testing/bdd";
import { SubscriptionStatusSchema } from "#features/subscriptions/plan.ts";
import { once } from "#fp";
import { projectRoot } from "#scripts/project-root.ts";
import {
  tlaModule,
  tlaRecords,
  tlaSet,
} from "#scripts/verify-models/compiler/data.ts";
import { parseModel } from "#scripts/verify-models/compiler/language.ts";
import {
  lifecycleCases,
  lifecycleScenario,
  MOVE_FIELDS,
} from "#scripts/verify-models/models/subscription-lifecycle/facts.ts";
import { bindSubscriptionLifecycle } from "#scripts/verify-models/models/subscription-lifecycle/language.ts";
import { subscriptionRules } from "#scripts/verify-models/models/subscription-lifecycle/rules.ts";
import { requireValue } from "#shared/required-value.ts";
import { predicate } from "#test/scripts/verify-models/support/symbolic-reader.ts";
import { expectedMove } from "./expectations.ts";

const source = Deno.readTextFileSync(
  join(projectRoot, "verification", "SubscriptionLifecycle.model"),
);
const before = {
  movesSafe: true,
  paid: 1,
  provider: "active",
  recorded: 0,
  stored: "active",
};
const checkout = { ...before, paid: 0 };
const checked = { ...before, recorded: 1 };
const behind = { ...before, provider: "canceled" };
const ended = { ...behind, recorded: 1, stored: "canceled" };

/** The command oracle does not read the English rules. */
const observations = lifecycleCases().map((sample, i) => ({
  ...sample,
  ...expectedMove(sample),
  position: i + 1,
  scenario: lifecycleScenario(sample),
}));
const allMoves = once(() => tlaRecords("Moves", MOVE_FIELDS, observations));
const interpret = (text: string, moves = allMoves()) => {
  const rules = bindSubscriptionLifecycle(
    parseModel("SubscriptionLifecycle", text),
  );
  const data = tlaModule("SubscriptionLifecycleData", [
    tlaSet("Statuses", SubscriptionStatusSchema.options),
    ...subscriptionRules(rules, moves),
  ]);
  return predicate(data);
};
const clean = once(() => interpret(source));

it("a stricter English comparison rejects the gap between payment and its first check", () => {
  const allowed = clean()("Allowed");
  const equal = interpret(source.replace("must not exceed", "must equal"))(
    "Allowed",
  );
  expect(allowed(before)).toBe(true);
  expect(equal(before)).toBe(false);
  for (const safe of [allowed, equal]) {
    expect(safe(checked)).toBe(true);
    expect(safe({ ...checkout, recorded: 1 })).toBe(false);
  }
});

it("the final payment invariant responds to its status group and renewal comparison", () => {
  const endedUnpaid = { ...ended, recorded: 0 };
  const allowed = clean()("Allowed");
  expect(allowed(ended)).toBe(true);
  expect(allowed(endedUnpaid)).toBe(false);

  const onLive = interpret(
    source.replace("When the booking has ended", "When the booking is live"),
  )("Allowed");
  expect(onLive(before)).toBe(false);
  expect(onLive(endedUnpaid)).toBe(true);

  const relaxed = interpret(
    source.replace(
      "Recorded renewals must equal paid renewals",
      "Recorded renewals must not exceed paid renewals",
    ),
  )("Allowed");
  expect(relaxed(endedUnpaid)).toBe(true);
  expect(relaxed({ ...ended, paid: 0, recorded: 1 })).toBe(false);
});

it("an English action guard and its choices constrain the provider independently", () => {
  const edge = (text: string) =>
    interpret(text)("ProviderStep")(before, behind);
  expect(clean()("ProviderStep")(before, behind)).toBe(true);
  expect(
    edge(source.replace("Stripe status is live", "Stripe status is ended")),
  ).toBe(false);
  expect(
    edge(
      source.replace("Choose any Stripe status", "Choose a live Stripe status"),
    ),
  ).toBe(false);
});

/* jscpd:ignore-start -- static data, not code */
const changes = [
  ["once on an owner", "never on an owner", before, ended],
  ["never on a check", "once on a check", before, checked],
  ["never request cancellation", "once request cancellation", ended, ended],
  ["never read the status", "once read the status", ended, ended],
  ["sets its status to cancelled", "sets its status to active", before, ended],
  [
    "read the status once unless",
    "read the status never unless",
    before,
    checked,
  ],
  ["Read invoices once", "Read invoices never", before, checked],
  ["and never otherwise", "and once otherwise", before, before],
  ["and the paid count", "and the recorded count", before, checked],
  ["and the recorded count", "and the paid count", before, behind],
  ["Write zero entries", "Write one entries", before, checked],
  ["it already ended", "it did not cancel", ended, ended],
  ["it did not cancel", "it already ended", before, before],
  ["the booking is behind", "it did not cancel", before, behind],
  ["the subscription is cancelled", "it already ended", before, ended],
] as const;
/* jscpd:ignore-end */

for (const [original, replacement, start, after] of changes) {
  it(`keeps the observed step but reports a failure if the rule changes: ${original}`, () => {
    const step = clean()("CommandStep");
    const changed = interpret(source.replace(original, replacement));
    const failed = { ...after, movesSafe: false };
    expect(step(start, after)).toBe(true);
    expect(step(start, failed)).toBe(false);
    expect(changed("InitialValues")(checkout)).toBe(true);
    expect(changed("CommandStep")(start, failed)).toBe(true);
  });
}

it("a changed write rule does not permit the old count in place of the observed payment", () => {
  const changed = source.replace(
    "and the paid count",
    "and the recorded count",
  );
  const move = requireValue(
    observations.find(
      (row) => row.scenario === "check/answers/active/active/1/0",
    ),
    "Missing active check.",
  );
  const moves = tlaRecords("Moves", MOVE_FIELDS, [{ ...move, position: 1 }]);
  const step = interpret(changed, moves)("CommandStep");
  expect(step(before, checked)).toBe(false);
  expect(step(before, { ...checked, movesSafe: false })).toBe(true);
  expect(step(before, before)).toBe(false);
});

it("the starting count changes the initial state but cannot excuse absent evidence", () => {
  const changed = source.replace(
    "Stripe has taken zero",
    "Stripe has taken one",
  );
  expect(clean()("InitialValues")(checkout)).toBe(true);
  expect(clean()("InitialValues")(before)).toBe(false);
  const start = interpret(changed)("InitialValues");
  expect(start(before)).toBe(true);
  expect(start(checkout)).toBe(false);
  const missing = tlaRecords("Moves", MOVE_FIELDS, observations.slice(0, -1));
  const incomplete = interpret(changed, missing)("InitialValues");
  expect(incomplete(before)).toBe(false);
  const failed = { ...before, movesSafe: false };
  expect(incomplete(failed)).toBe(true);
  expect(interpret(source, missing)("InitialValues")(failed)).toBe(false);
});

/* jscpd:ignore-start -- static data, not code */
const wrongInputs = [
  { command: "cancel" },
  { reply: "subscription-refused" },
  { stored: "paused" },
  { provider: "paused" },
  { paid: 1 },
  { recorded: 1 },
] as const;
/* jscpd:ignore-end */
for (const patch of wrongInputs) {
  it(`detects a missing input with the same row count and scenario name: ${JSON.stringify(patch)}`, () => {
    const rows = observations.with(0, { ...observations[0]!, ...patch });
    const moves = tlaRecords("Moves", MOVE_FIELDS, rows);
    const start = interpret(source, moves)("InitialValues");
    expect(start(checkout)).toBe(false);
    expect(start({ ...checkout, movesSafe: false })).toBe(true);
  });
}

for (const [original, reversed] of [
  [
    "a scheduled check and an owner cancellation",
    "an owner cancellation and a scheduled check",
  ],
  [
    "a subscription refusal and an invoice refusal",
    "an invoice refusal and a subscription refusal",
  ],
] as const) {
  it(`checks the observations against the declared order: ${original}`, () => {
    const start = interpret(source.replace(original, reversed))(
      "InitialValues",
    );
    expect(start(checkout)).toBe(false);
    expect(start({ ...checkout, movesSafe: false })).toBe(true);
  });
}

it("the domain rejects duplicate choices and an empty renewal interval", () => {
  for (const [from, to] of [
    ["active, incomplete", "cancelled, incomplete"],
    [
      "a scheduled check and an owner cancellation",
      "a scheduled check and a scheduled check",
    ],
    [
      "a subscription refusal and an invoice refusal",
      "an invoice refusal and an invoice refusal",
    ],
  ] as const) {
    expect(() => interpret(source.replace(from, to))).toThrow(
      /distinct values/,
    );
  }
  expect(() => interpret(source.replace("zero or one", "one or one"))).toThrow(
    /two distinct counts/,
  );
});

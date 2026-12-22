import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { tlaModule, tlaRecords, tlaSet } from "#scripts/verify-models/data.ts";
import { parseModel } from "#scripts/verify-models/language.ts";
import { MOVE_FIELDS } from "#scripts/verify-models/subscriptions/lifecycle-facts.ts";
import { subscriptionLanguage } from "#scripts/verify-models/subscriptions/lifecycle-language.ts";
import { subscriptionRules } from "#scripts/verify-models/subscriptions/lifecycle-rules.ts";
import { predicate } from "#test/scripts/verify-models/symbolic-reader.ts";

const source = Deno.readTextFileSync(
  new URL(
    "../../../../verification/SubscriptionLifecycle.model",
    import.meta.url,
  ),
);
const before = {
  movesSafe: true,
  paid: 1,
  provider: "active",
  recorded: 0,
  stored: "active",
};
const observed = {
  cancels: 0,
  command: "check",
  invoiceReads: 1,
  otherLegs: 0,
  outcome: "returned",
  paid: 1,
  position: 1,
  provider: "active",
  providerAfter: "active",
  reads: 1,
  recorded: 0,
  recordedAfter: 1,
  reply: "answers",
  scenario: "paid renewal",
  stored: "active",
  storedAfter: "active",
};

/** A single observation suffices for one edge, but must fail the coverage law. */
const interpret = (text: string) => {
  const rules = subscriptionLanguage(parseModel("SubscriptionLifecycle", text));
  const data = tlaModule("SubscriptionLifecycleData", [
    tlaSet("Statuses", ["active", "canceled"]),
    tlaRecords("Moves", MOVE_FIELDS, [observed]),
    ...subscriptionRules(1152, rules),
  ]);
  return predicate(data);
};

it("a stricter English comparison rejects the gap between payment and its first check", () => {
  const allowed = interpret(source)("Allowed");
  const equal = interpret(source.replace("must not exceed", "must equal"))(
    "Allowed",
  );
  expect(allowed(before)).toBe(true);
  expect(equal(before)).toBe(false);
  for (const safe of [allowed, equal]) {
    expect(safe({ ...before, recorded: 1 })).toBe(true);
    expect(safe({ ...before, paid: 0, recorded: 1 })).toBe(false);
  }
});

it("an English action guard and its choices constrain the provider independently", () => {
  const ending = { ...before, provider: "canceled" };
  const edge = (text: string) =>
    interpret(text)("ProviderStep")(before, ending);
  expect(edge(source)).toBe(true);
  expect(
    edge(source.replace("Stripe status is live", "Stripe status is ended")),
  ).toBe(false);
  expect(
    edge(
      source.replace("Choose any Stripe status", "Choose a live Stripe status"),
    ),
  ).toBe(false);
});

it("a changed expectation flags the observed write instead of filtering it out", () => {
  const changed = source.replace(
    "store the new Stripe status and the paid",
    "store the new Stripe status and the recorded",
  );
  const step = interpret(changed)("CommandStep");
  const after = { ...before, recorded: 1 };
  expect(interpret(source)("CommandStep")(before, after)).toBe(true);
  expect(step(before, after)).toBe(false);
  expect(step(before, { ...after, movesSafe: false })).toBe(true);
  expect(step(before, before)).toBe(false);
});

it("the starting count changes the initial state but cannot excuse absent evidence", () => {
  const changed = source.replace(
    "Stripe has taken zero",
    "Stripe has taken one",
  );
  const start = interpret(changed)("InitialValues");
  expect(start(before)).toBe(false);
  const failed = { ...before, movesSafe: false };
  expect(start(failed)).toBe(true);
  expect(interpret(source)("InitialValues")(failed)).toBe(false);
});

it("the domain rejects overlapping status groups and an empty renewal interval", () => {
  expect(() =>
    interpret(source.replace("active, incomplete", "cancelled, incomplete")),
  ).toThrow(/status occurs twice/);
  expect(() => interpret(source.replace("zero or one", "one or one"))).toThrow(
    /two distinct counts/,
  );
});

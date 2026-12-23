import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  bindModel,
  faultPlan,
  parseModel,
  phrase,
  section,
} from "#scripts/verify-models/compiler/language.ts";

const source = `Model: Stock
Assume: One shelf.
Outside: Delivery.
Domain: Stock
  At most two items
Initially: Arrival
  The shelf has one box
Action: Sell
  Remove one box
  When the shelf has stock
Invariant: No debt
  Sales must not exceed receipts
Fault: missing box
  Reject the initial state
Fault: duplicate sale
  Reject the step`;

const amounts = { one: 1, two: 2 };
const remove = phrase("Remove {quantity} {unit}", {
  quantity: amounts,
  unit: { box: "single", crates: "bulk" },
});
const rules = {
  action: section("Action", "Sell", {
    guard: "When the shelf has stock",
    remove,
  }),
  domain: section("Domain", "Stock", {
    limit: phrase("At most {n} items", { n: amounts }),
  }),
  safe: section("Invariant", "No debt", {
    compare: phrase("Sales {op} receipts", {
      op: { "must equal": "eq", "must not exceed": "lte" },
    }),
  }),
  start: section("Initially", "Arrival", {
    boxes: phrase("The shelf has {n} box", { n: amounts }),
  }),
};
const controls = [
  { name: "duplicate sale", phase: "step" },
  { name: "missing box", phase: "initial" },
] as const;
const stock = (text: string) => parseModel("Stock", text);

const check = (text: string) => {
  const parsed = stock(text);
  return { plan: faultPlan(parsed, controls), rules: bindModel(parsed, rules) };
};

describe("executable model language", () => {
  it("selects exact values, guards and fault order rather than vocabulary order", () => {
    const changed = source
      .replace("one box\n  When", "two crates\n  When")
      .replaceAll("\n", "\r\n");
    expect(check(changed)).toEqual({
      plan: [controls[1], controls[0]],
      rules: {
        action: {
          guard: "When the shelf has stock",
          remove: { quantity: 2, unit: "bulk" },
        },
        domain: { limit: { n: 2 } },
        safe: { compare: { op: "lte" } },
        start: { boxes: { n: 1 } },
      },
    });
  });

  for (const [description, from, to, issue] of [
    ["wrong file", "Model: Stock", "Model: Cash", /Expected Model: Stock/],
    [
      "orphan rule",
      "Assume:",
      "  Sell everything\nAssume:",
      /before first heading/,
    ],
    ["missing scope", "Outside: Delivery.", "", /missing Outside/],
    [
      "scope used as a guard",
      "One shelf.",
      "One shelf.\n  Ignore losses",
      /invalid body/,
    ],
    [
      "empty action",
      "  Remove one box\n  When the shelf has stock",
      "",
      /invalid body/,
    ],
    [
      "typo in heading",
      "Initially:",
      "Initialy:",
      /Stock.model:6: unknown heading/,
    ],
    ["extra indent", "  At most", "   At most", /Stock.model:5: indent/],
    ["one space", "  At most", " At most", /Stock.model:5: indent/],
    ["a tab", "  At most", "\tAt most", /Stock.model:5: indent/],
    [
      "a repeated assumption with trailing spaces",
      "One shelf.",
      "One shelf. \nAssume: One shelf.",
      /Stock.model:3: duplicate Assume: One shelf/,
    ],
    [
      "a repeated limit with a trailing tab",
      "Delivery.",
      "Delivery.\nOutside: Delivery.\t",
      /Stock.model:4: duplicate Outside: Delivery/,
    ],
    ["wrong event", "Sell", "Replenish", /unknown Action: Replenish/],
    [
      "new instruction",
      "Remove one box",
      "Remove one box now",
      /Stock.model:9:.*found 0/,
    ],
    ["prototype name", "Remove one", "Remove constructor", /found 0/],
    ["lost guard", "  When the shelf has stock", "", /missing guard/],
    [
      "conflicting writes",
      "Remove one box",
      "Remove one box\n  Remove two crates",
      /Stock.model:10: duplicate remove/,
    ],
    ["extra fault", "missing box", "unknown", /unknown fault unknown/],
    [
      "extra fault rule",
      "Reject the step",
      "Reject the step\n  Ignore the trace",
      /expected Reject the step/,
    ],
    [
      "wrong phase",
      "Reject the initial state",
      "Reject the step",
      /expected Reject the initial state/,
    ],
    [
      "missing control",
      "Fault: duplicate sale\n  Reject the step",
      "",
      /missing fault/,
    ],
    [
      "one fault twice",
      "duplicate sale",
      "missing box",
      /Stock.model:15: duplicate Fault: missing box/,
    ],
  ] as const) {
    it(`refuses ${description}`, () => {
      expect(() => check(source.replace(from, to))).toThrow(issue);
    });
  }

  it("rejects two producers for the same fault before it can choose one", () => {
    expect(() => faultPlan(stock(source), [...controls, controls[0]])).toThrow(
      "Stock: duplicate duplicate sale.",
    );
  });

  it("refuses two readings, including two ways to split one phrase", () => {
    const parsed = stock(source);
    const overloaded = phrase("Remove {size} {pack}", {
      pack: { box: 1 },
      size: { one: 1 },
    });
    const competing = section("Action", "Sell", {
      ...rules.action.phrases,
      overloaded,
    });
    expect(() => bindModel(parsed, { ...rules, action: competing })).toThrow(
      /found 2/,
    );
    const ambiguous = phrase("Remove {size} {pack}", {
      pack: { box: 2, "large box": 1 },
      size: { one: 1, "one large": 2 },
    });
    const action = section("Action", "Sell", {
      ...rules.action.phrases,
      remove: ambiguous,
    });
    const large = stock(source.replace("Remove one", "Remove one large"));
    expect(() => bindModel(large, { ...rules, action })).toThrow(/found 2/);
  });

  it("refuses unused or ambiguous definitions and invalid slots", () => {
    const parsed = stock(source);
    const reset = section("Action", "Reset", { restore: remove });
    expect(() => bindModel(parsed, { ...rules, reset })).toThrow(
      /missing Action: Reset/,
    );
    expect(() => bindModel(parsed, { ...rules, sell: rules.action })).toThrow(
      /duplicate Action: Sell/,
    );
    for (const [template, slots] of [
      ["Set", {}],
      ["Set {n}", { m: amounts, n: amounts }],
      ["Set {n} to {n}", { m: amounts, n: amounts }],
      ["Set {other}", { n: amounts }],
      ["Set {n} {", { n: amounts }],
      ["Set {n}", { n: {} }],
      ["Set {n}", { n: { "": 0 } }],
    ] as const) {
      expect(() => phrase(template, slots)).toThrow(/Invalid vocabulary slots/);
    }
  });
});

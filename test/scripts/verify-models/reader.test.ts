import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { tlaModule, tlaRecords, tlaSet } from "#scripts/verify-models/data.ts";
import { finiteData } from "#scripts/verify-models/finite.ts";
import {
  and,
  eq,
  facts,
  inSet,
  machine,
  names,
  stillPass,
  values,
} from "#scripts/verify-models/symbolic.ts";
import { allowed, initialState, readMoves, successors } from "./successors.ts";
import { predicate } from "./symbolic-reader.ts";

const indexed = () => {
  const rows = Array.from({ length: 65 }, (_, i) => ({ target: -1 - i }));
  const columns = { target: "Int" } as const;
  const jumps = facts("Jumps", columns);
  const model = machine({ position: "Int" });
  const { position } = model.state;
  const numbers = rows.flatMap(({ target }) => [target, -target]);
  const jump = jumps.indexed((row, index) =>
    model.step(eq(position, index), { position: row.target }),
  );
  return tlaModule("Indexed", [
    tlaRecords("Jumps", columns, rows),
    ...model.rules({
      actions: { Jump: jump },
      safety: and(inSet(position, values(...numbers)), eq(jumps.count, 65)),
      start: model.start({ position: 1 }),
    }),
  ]);
};

it("joins every index to its row, including the last partial page", () => {
  const read = predicate(indexed());
  const advance = read("Advance");
  expect(read("Allowed")({ position: 1 })).toBe(true);
  for (const position of Array.from({ length: 65 }, (_, i) => i + 1)) {
    expect(advance({ position }, { position: -position })).toBe(true);
    expect(advance({ position }, { position: 1 - position })).toBe(false);
  }
  for (const position of [0, 66]) {
    expect(advance({ position }, { position: -1 })).toBe(false);
  }
});

it("distinguishes the page, the offset and the order of the physical pages", () => {
  const data = indexed();
  const changed = [
    ["\\div 32", "\\div 33", 33, -1],
    ["% 32", "% 16", 32, -16],
    ["<<JumpsPage0, JumpsPage1", "<<JumpsPage1, JumpsPage0", 1, -33],
  ] as const;
  for (const [from, to, position, target] of changed) {
    const advance = predicate(data.replace(from, to))("Advance");
    expect(advance({ position }, { position: -position })).toBe(false);
    expect(advance({ position }, { position: target })).toBe(true);
  }
});

it("reads the declared index range and count independently of the row set", () => {
  const data = indexed();
  const last = { position: 65 };
  const short = predicate(data.replace("1..65", "2..64"));
  const wrong = predicate(data.replace("JumpsCount == 65", "JumpsCount == 64"));
  expect(short("Advance")({ position: 1 }, { position: -1 })).toBe(false);
  expect(short("Advance")({ position: 2 }, { position: -2 })).toBe(true);
  expect(short("Advance")(last, { position: -65 })).toBe(false);
  expect(short("Allowed")(last)).toBe(true);
  expect(wrong("Advance")(last, { position: -65 })).toBe(true);
  expect(wrong("Allowed")(last)).toBe(false);
});

it("fails when an index selects a row outside its physical page", () => {
  const data = indexed().replace("1..65", "1..66");
  const advance = predicate(data)("Advance");
  expect(() => advance({ position: 66 }, { position: -66 })).toThrow(
    "Invalid sequence index: 2",
  );
});

it("reads quoted delimiters in named domains and symbolic assignments", () => {
  const text = 'x, "y" \\/ z := (-3) /\\ {}';
  const model = machine({ label: "Str" });
  const { label } = model.state;
  const erase = model.step(eq(label, text), { label: "" });
  const data = tlaModule("Words", [
    tlaSet("Labels", [text]),
    ...model.rules({
      actions: { Clear: erase, Reset: erase },
      safety: inSet(label, names("Labels")),
      start: model.start({ label: text }),
    }),
  ]);
  const read = predicate(data);
  const start = { label: text };
  const cleared = { label: "" };
  expect(read("InitialValues")(start)).toBe(true);
  expect(read("Allowed")(cleared)).toBe(false);
  expect(read("Allowed")(start)).toBe(true);
  expect(read("Advance")(start, cleared)).toBe(true);
  const dropped = predicate(data.replace("Clear \\/ Reset", "Reset"));
  expect(dropped("Advance")(start, cleared)).toBe(true);
  expect(() => dropped("Clear")).toThrow("Clear is not in Advance.");
});

const account = machine({ balance: "Int" });
const { balance } = account.state;
const balanceData = tlaModule(
  "Debt",
  account.rules({
    actions: { Spend: account.step(eq(balance, -1), { balance: -2 }) },
    safety: inSet(balance, values(-1)),
    start: account.start({ balance: -1 }),
  }),
);

it("reads a singleton domain, one action, one field and signed integers", () => {
  const read = predicate(balanceData);
  const start = { balance: -1 };
  const next = { balance: -2 };
  expect(read("InitialValues")(start)).toBe(true);
  expect(read("InitialValues")(next)).toBe(false);
  expect(read("Allowed")(start)).toBe(true);
  expect(read("Allowed")(next)).toBe(false);
  expect(read("Advance")(start, next)).toBe(true);
  expect(read("Advance")(next, next)).toBe(false);
});

it("reads the verdict from ModelRules and exposes a helper that erases failure", () => {
  const model = machine({ passed: "Bool" });
  const { passed } = model.state;
  const flags = values(true, false);
  const data = tlaModule(
    "Verdict",
    model.rules({
      actions: {
        Check: model.step(inSet(passed, flags), {
          passed: stillPass(passed, eq(passed, false)),
        }),
      },
      safety: inSet(passed, flags),
      start: model.start({ passed: true }),
    }),
  );
  const advance = predicate(data)("Advance");
  const rules = Deno.readTextFileSync("verification/ModelRules.tla");
  const broken = predicate(data, rules.replace("/\\", "\\/"))("Advance");
  const success = { passed: true };
  const failure = { passed: false };
  for (const before of [success, failure]) {
    expect(advance(before, failure)).toBe(true);
    expect(advance(before, success)).toBe(false);
    expect(broken(before, success)).toBe(true);
  }
});

const evaluate = (expression: string) => {
  const data = balanceData.replace(
    /^Allowed == .+$/m,
    `Allowed == ${expression}`,
  );
  return predicate(data)("Allowed")({ balance: 0 });
};

it("rejects coercion in arithmetic, membership, guards and predicates", () => {
  for (const text of ['("1" > 0)', "(TRUE <= 2)", "((1 + FALSE) = 1)"]) {
    expect(() => evaluate(text)).toThrow("integer");
  }
  for (const text of [
    "1",
    "(~1)",
    "(1 /\\ TRUE)",
    "(FALSE \\/ 0)",
    "(TRUE => 0)",
    "(IF 1 THEN TRUE ELSE FALSE)",
    "(\\A i \\in {1} : i)",
    "(\\E i \\in {0} : i)",
    "(1 \\in {v : v \\in {i \\in {1} : i}})",
  ]) {
    expect(() => evaluate(text)).toThrow("boolean");
  }
  expect(() => evaluate("(1 \\in 2)")).toThrow("set");
});

it("reads binary operators once and uses Euclidean remainders", () => {
  for (const op of [
    "=",
    ">",
    "<=",
    "=>",
    "\\in",
    "..",
    "-",
    "+",
    "\\div",
    "%",
  ]) {
    expect(() => evaluate(`(1 ${op} 1 ${op} 1)`)).toThrow("Expected )");
  }
  expect(evaluate("((-5 % 3) = 1)")).toBe(true);
  expect(evaluate("((-5 \\div 3) = -2)")).toBe(true);
  expect(() => evaluate("((1 % 0) = 0)")).toThrow("divisor");
});

it("does not evaluate an unused operand or a disabled action", () => {
  const bad = "((1 \\div 0) = 0)";
  expect(evaluate(`(TRUE /\\ FALSE /\\ ${bad})`)).toBe(false);
  expect(evaluate(`(FALSE \\/ TRUE \\/ ${bad})`)).toBe(true);
  expect(evaluate(`(FALSE => ${bad})`)).toBe(true);
  const disabled = balanceData.replace(
    "balance' := -2",
    "balance' := (1 \\div 0)",
  );
  const advance = predicate(disabled)("Advance");
  expect(advance({ balance: 0 }, { balance: 0 })).toBe(false);
  expect(() => advance({ balance: -1 }, { balance: 0 })).toThrow("divisor");
});

it("requires the declared State and one assignment per field in each relation", () => {
  const state = { balance: -1 };
  expect(() =>
    predicate(balanceData.replace("<<balance>>", "<<other>>")),
  ).toThrow("State");
  expect(() => predicate(balanceData)("Allowed")({ other: 0 })).toThrow(
    "state",
  );
  for (const start of ["balance = -1", "balance := -1) /\\ (balance := -1"]) {
    const invalid = balanceData.replace("balance := -1", start);
    expect(() => predicate(invalid)("InitialValues")(state)).toThrow(
      "InitialValues",
    );
  }
  for (const step of [
    "balance' = -2",
    "balance := -2",
    "balance' := -2) /\\ (balance' := -2",
  ]) {
    const invalid = balanceData.replace("balance' := -2", step);
    expect(() => predicate(invalid)("Spend")(state, { balance: -2 })).toThrow(
      "Spend",
    );
  }
});

it("keeps delimiters and escaped quotes inside finite literals", () => {
  const text = 'a, b := "quoted" /\\ ~(x = y) \\/ next';
  const start = { amount: -2, label: text };
  const next = { amount: -1, label: "end, := " };
  const data = finiteData("Labels", {
    actions: {
      Change: [{ when: start, write: next }],
      Stay: [{ when: { label: text }, write: {} }],
    },
    domains: { amount: [-2, -1], label: [text, next.label] },
    forbidden: [next],
    initial: start,
  });
  expect(initialState(data)).toEqual(start);
  expect(allowed(data, start)).toBe(true);
  expect(allowed(data, next)).toBe(false);
  expect(allowed(data, { ...start, label: "a" })).toBe(false);
  const moves = readMoves(data);
  expect(moves(start)).toEqual([next, start]);
  expect(moves(start, "Stay")).toEqual([start]);
  expect(moves(next)).toEqual([]);
  const dropped = data.replace("Change \\/ Stay", "Stay");
  expect(successors(dropped, start, "Change")).toEqual([]);
});

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import { range } from "#fp";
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
import { members, recordPages, records } from "#test-utils/tla-data.ts";
import { readFinite } from "./successors.ts";
import { predicate } from "./symbolic-reader.ts";

const indexed = () => {
  const rows = range(1, 66).map((i) => ({ target: -i }));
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
  for (const position of range(1, 66)) {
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

it("does not expose array properties as fields of a set", () => {
  const data = indexed().replace("(JumpsCount = 65)", "(Jumps.length = 65)");
  expect(() => predicate(data)("Allowed")({ position: 1 })).toThrow("record");
});

it("fails when an index selects a row outside its physical page", () => {
  const data = indexed().replace("1..65", "1..66");
  const advance = predicate(data)("Advance");
  expect(() => advance({ position: 66 }, { position: -66 })).toThrow(
    "Invalid sequence index: 2",
  );
});

it("rejects a page index of the wrong type and chained field access", () => {
  const data = indexed();
  const badPage = data.replace(/JumpsPages\[.+?\]/, 'JumpsPages["1"]');
  const advance = predicate(badPage)("Advance");
  expect(() => advance({ position: 1 }, { position: -1 })).toThrow("integer");
  expect(() => predicate(data.replace(".target", ".target.extra"))).toThrow(
    "field",
  );
});

it("rejects ambiguous lookups and invalid index parameters", () => {
  const data = indexed();
  for (const body of ["JumpsPages[1][other]", "FALSE"]) {
    const duplicate = `${data}\nJumpsAt(other) == ${body}`;
    expect(() => predicate(duplicate)).toThrow("Duplicate lookup: JumpsAt");
  }
  const invalid = data.replace(/^JumpsAt.+$/m, "JumpsAt(index) == 1");
  expect(() => predicate(invalid)).toThrow("Invalid lookup: JumpsAt");
  const bad = data.replace("JumpsAt(index)", "JumpsAt(_index)");
  expect(() => predicate(bad)).toThrow("identifier");
});

it("distinguishes a record label from an initial read of the same name", () => {
  const data = indexed()
    .replaceAll("target", "position")
    .replace(
      "(position := 1)",
      "(\\E row \\in Jumps : (position := row.position))",
    );
  const initial = predicate(data)("InitialValues");
  expect(initial({ position: -1 })).toBe(true);
  expect(initial({ position: 1 })).toBe(false);
});

it("rejects non-string names, non-scalar rows and ambiguous definitions", () => {
  expect(() => members("Labels == {1}", "Labels")).toThrow(/string/i);
  expect(() => members("Labels == <<>>", "Labels")).toThrow("Labels");
  const table = [
    "Rows == RowsPart0",
    "RowsPart0 == {Row}",
    "RowsPages == <<Page>>",
    "Page == <<Row>>",
  ].join("\n");
  for (const value of ["null", "1.5", "9007199254740992", "[n |-> 1]"]) {
    const data = `${table}\nRow == [n |-> ${value}]`;
    expect(() => records(data, "Rows")).toThrow(v.ValiError);
    expect(() => recordPages(data, "Rows")).toThrow(v.ValiError);
  }
  const duplicate = `${table}\nRow == [n |-> 1]\nRow == [n |-> 2]`;
  expect(() => records(duplicate, "Rows")).toThrow("Row");
  expect(() => recordPages(`${table}\nPage == <<>>`, "Rows")).toThrow("Page");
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
  const grouped = data.replace("Clear \\/ Reset", "(Clear) \\/ (Reset)");
  expect(predicate(grouped)("Reset")(start, cleared)).toBe(true);
  const dropped = predicate(data.replace("Clear \\/ Reset", "Reset"));
  expect(dropped("Advance")(start, cleared)).toBe(true);
  expect(() => dropped("Clear")).toThrow("Clear is not in Advance.");
});

const account = machine({ balance: "Int" });
const { balance } = account.state;
const accountRules = account.rules({
  actions: { Spend: account.step(eq(balance, -1), { balance: -2 }) },
  safety: inSet(balance, values(-1)),
  start: account.start({ balance: -1 }),
});
const balanceData = tlaModule("Debt", accountRules);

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

it("rejects duplicate definitions and ambiguous or incomplete references", () => {
  expect(() => predicate(`${balanceData}\nSpend == TRUE`)).toThrow("Spend");
  const duplicate = balanceData.replace("(Spend)", "(Spend \\/ Spend)");
  expect(() => predicate(duplicate)).toThrow("Spend");
  expect(() => evaluate(".balance")).toThrow("field");
  expect(() => evaluate("balance.")).toThrow("field");
  expect(() => evaluate("(balance. = 0)")).toThrow("field");
});

it("reads empty sets without a member and still checks the operand type", () => {
  expect(evaluate("(1 \\in {})")).toBe(false);
  expect(evaluate("(\\A i \\in {} : FALSE)")).toBe(true);
  expect(evaluate("(\\E i \\in {} : TRUE)")).toBe(false);
  expect(() => evaluate("({1} \\in {})")).toThrow("scalar");
  const data = tlaModule("Empty", [
    tlaSet("Labels", []),
    tlaRecords("Vacant", { target: "Int" }, []),
    ...accountRules,
  ]);
  const clause = '(~("absent" \\in Labels)) /\\ (\\A r \\in Vacant : FALSE)';
  const both = data.replace(/^Allowed == .+$/m, `Allowed == (${clause})`);
  expect(predicate(both)("Allowed")({ balance: 0 })).toBe(true);
  const missingLookup = both.replace(/^VacantAt\(index\) == .+$/m, "");
  expect(() => predicate(missingLookup)("Allowed")({ balance: 0 })).toThrow(
    "Vacant",
  );
});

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
  for (const text of ['("1" = 1)', '(1 \\in {"1"})']) {
    expect(() => evaluate(text)).toThrow("same type");
  }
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
  const { initial, allowed, moves } = readFinite(data);
  expect(initial).toEqual(start);
  const zero = data.replaceAll("-2", "-0");
  expect(readFinite(zero).initial.amount).toBe(0);
  expect(allowed(start)).toBe(true);
  expect(allowed(next)).toBe(false);
  expect(allowed({ ...start, label: "a" })).toBe(false);
  expect(moves(start)).toEqual([next, start]);
  expect(moves(start, "Stay")).toEqual([start]);
  expect(moves(next)).toEqual([]);
  const dropped = data.replace("Change \\/ Stay", "Stay");
  expect(readFinite(dropped).moves(start, "Change")).toEqual([]);
});

it("reads each grouped choice once and refuses malformed action tails", () => {
  const start = { on: false };
  const end = { on: true };
  const data = finiteData("Switch", {
    actions: {
      Flip: [{ when: start, write: end }],
      Stay: [{ when: start, write: {} }],
    },
    domains: { on: [false, true] },
    forbidden: [end],
    initial: start,
  });
  const choices = (text: string) =>
    readFinite(data.replace("Flip \\/ Stay", text));
  for (const name of ["1", "_flag", "TRUE"]) {
    expect(() => readFinite(data.replaceAll(/\bon\b/g, name))).toThrow(
      "identifier",
    );
  }
  expect(choices("(Flip) \\/ (Stay)").moves(start)).toEqual([end, start]);
  expect(choices("(Flip \\/ Stay)").moves(start)).toEqual([end, start]);
  expect(() => choices("Flip \\/ Flip")).toThrow("Flip");
  expect(() => choices("TRUE")).toThrow("Invalid action");
  expect(() => choices("(Flip \\/ Stay")).toThrow("Unexpected token");
  expect(() => choices("Flip) \\/ (Stay")).toThrow("Unexpected token");
  for (const tail of ["  \\/ broken", "dropped", "  /\\ FALSE"]) {
    const invalid = data.replace("Stay ==", `${tail}\nStay ==`);
    expect(() => readFinite(invalid)).toThrow("Flip");
  }
  const duplicate = data.replace("Stay ==", "Flip ==\nStay ==");
  expect(() => readFinite(duplicate)).toThrow("Flip");
  expect(() => readFinite(`${data}\nAdvance == Stay`)).toThrow("Advance");
});

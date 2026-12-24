import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { predicate } from "#test/scripts/verify-models/support/symbolic-reader.ts";

const data = String.raw`VARIABLES
  debit, credit
State == <<debit, credit>>
InitialValues == ((debit := 1) /\ (credit := 0))
Allowed == TRUE
Transfer == ((debit = 1) /\ (debit' := 0) /\ (credit' := debit))
Advance == (Transfer)`;

const allowed = (expression: string) =>
  predicate(data.replace("Allowed == TRUE", `Allowed == ${expression}`))(
    "Allowed",
  );

it("rejects initial reads of the same field and of another field", () => {
  for (const value of ["debit", "credit", "(IF TRUE THEN 1 ELSE credit)"]) {
    const bad = data.replace("debit := 1", `debit := ${value}`);
    expect(() => predicate(bad)("InitialValues")).toThrow("InitialValues");
  }
});

it("requires each write on the same unconditional path through the relation", () => {
  for (const transfer of [
    "((debit' := 0) \\/ (credit' := 0))",
    "((~(debit' := 0)) /\\ (credit' := 0))",
    "(debit' := (credit' := 0))",
    "((debit' := 0) => (credit' := 0))",
    "(\\A n \\in {} : ((debit' := n) /\\ (credit' := 0)))",
    "((IF TRUE THEN (debit' := 0) ELSE TRUE) /\\ (credit' := 0))",
  ]) {
    const invalid = data.replace(
      /^Transfer == .*$/m,
      `Transfer == ${transfer}`,
    );
    expect(() => predicate(invalid)).toThrow("assignment");
  }
  const nested = data.replace(
    /^InitialValues == .*$/m,
    "InitialValues == (debit := (credit := 0))",
  );
  expect(() => predicate(nested)("InitialValues")).toThrow("assignment");
});

it("permits a prime only on the target of a step assignment", () => {
  for (const replacement of [
    "'debit = 1",
    "debit' = 1",
    "(FALSE /\\ (debit' = 1))",
    "row.debit' = 1",
    "1' = 1",
  ]) {
    expect(() => predicate(data.replace("debit = 1", replacement))).toThrow(
      "prime",
    );
  }
  for (const assignment of [
    "debit'' := 0",
    "debit' := debit'",
    "debit' := (IF TRUE THEN 0 ELSE credit')",
  ]) {
    expect(() => predicate(data.replace("debit' := 0", assignment))).toThrow(
      "prime",
    );
  }
  expect(() => allowed("(TRUE \\/ (debit' = 0))")).toThrow("prime");
});

it("rejects punctuation and invalid names even in unused expressions", () => {
  for (const text of [
    "(FALSE /\\ ))",
    "(TRUE \\/ (1 \\in {1, }}))",
    "(TRUE \\/ _other)",
    "(\\A 2 \\in {} : TRUE)",
    "(\\E row.key \\in {} : FALSE)",
    "(TRUE \\/ LET IF == RowsAt(1) IN TRUE)",
    "(TRUE \\/ LET r == ?(1) IN TRUE)",
    "(1 \\in {1 : TRUE \\in {r \\in {} : TRUE}})",
    "(1 \\in {1 : v \\in {, \\in {} : TRUE}})",
  ]) {
    expect(() => allowed(text)).toThrow("identifier");
  }
  expect(() => allowed("(TRUE /\\")).toThrow(
    "Expected a token, got end of input",
  );
});

it("requires two distinct identifiers for the verdict", () => {
  for (const names of ["a, a", "a, FALSE", "_a, b"]) {
    const rules = `ChecksStillPass(${names}) == TRUE\n====`;
    expect(() => predicate(data, rules)).toThrow(
      "Invalid ChecksStillPass parameters",
    );
  }
});

it("does not call operators from the object prototype", () => {
  const evaluate = allowed("LET row == constructor(1) IN TRUE");
  expect(() => evaluate({ credit: 0, debit: 1 })).toThrow("constructor");
});

it("requires safe integers on both sides of a scalar comparison", () => {
  const evaluate = allowed("(debit = credit)");
  for (const value of [
    Number.POSITIVE_INFINITY,
    Number.NaN,
    1.5,
    Number.MAX_SAFE_INTEGER + 1,
  ]) {
    expect(() => evaluate({ credit: 0, debit: value })).toThrow("scalar");
    expect(() => evaluate({ credit: value, debit: 0 })).toThrow("scalar");
  }
  expect(() => allowed("(FALSE /\\ (debit = 9007199254740992))")).toThrow(
    "safe integer",
  );
});

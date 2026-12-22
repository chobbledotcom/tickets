import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { finiteData } from "#scripts/verify-models/finite.ts";
import { allowed, initialState, successors } from "./successors.ts";

const latch = {
  actions: {
    Close: [{ when: { open: true }, write: { open: false } }],
    Open: [
      { when: { open: false }, write: { open: true, owner: "a" } },
      { when: { open: false }, write: { open: true, owner: "b" } },
    ],
    Refuse: [{ when: { open: true }, write: {} }],
  },
  domains: { open: [false, true], owner: ["none", "a", "b"] },
  forbidden: [{ open: true, owner: "none" }],
  initial: { open: false, owner: "none" },
} as const;

it("preserves both choices, a refusal and the owner across a close", () => {
  const data = finiteData("Latch", latch);
  expect(successors(data, latch.initial)).toEqual([
    { open: true, owner: "a" },
    { open: true, owner: "b" },
  ]);
  expect(successors(data, { open: true, owner: "b" })).toEqual([
    { open: false, owner: "b" },
    { open: true, owner: "b" },
  ]);
});

it("admits exactly the states with a valid owner and no open unowned latch", () => {
  const data = finiteData("Latch", latch);
  expect(initialState(data)).toEqual({ open: false, owner: "none" });
  for (const open of [true, false]) {
    for (const owner of ["none", "a", "b", "unknown"]) {
      expect(allowed(data, { open, owner })).toBe(
        owner !== "unknown" && (!open || owner !== "none"),
      );
    }
  }
});

it("requires every state field once in the tuple, start, bounds and writes", () => {
  const data = finiteData("Latch", latch);
  const start = latch.initial;
  for (const fields of ["open", "open, open", "owner, other"]) {
    const invalid = data.replace("<<open, owner>>", `<<${fields}>>`);
    expect(() => initialState(invalid)).toThrow("State");
    expect(() => allowed(invalid, start)).toThrow("State");
    expect(() => successors(invalid, start)).toThrow("State");
  }
  const incomplete = data.replace(' /\\ owner := "none"', "");
  const duplicate = data.replace(
    "open := FALSE",
    "open := TRUE /\\ open := FALSE",
  );
  for (const invalid of [incomplete, duplicate]) {
    expect(() => initialState(invalid)).toThrow("InitialValues");
  }
  const open = "open \\in {FALSE, TRUE}";
  for (const term of [
    "",
    `${open} /\\ ${open} /\\ `,
    "other \\in {TRUE} /\\ ",
  ]) {
    const invalid = data.replace(`${open} /\\ `, term);
    expect(() => allowed(invalid, start)).toThrow("InDomain");
  }
  expect(() => allowed(data, { open: false })).toThrow("state");
  expect(() =>
    successors(data.replace(" /\\ owner' := owner", ""), start),
  ).toThrow("Close");
});

it("refuses empty actions, missing domains and invalid evidence", () => {
  const bad = (changes: Partial<Parameters<typeof finiteData>[1]>) => () =>
    finiteData("Latch", { ...latch, ...changes });
  expect(bad({ actions: { Skip: [] } })).toThrow("Skip");
  for (const event of ["Advance", "open", "Init", "InDomain", "LatchData"]) {
    expect(bad({ actions: { [event]: latch.actions.Open } })).toThrow(
      "Conflicting",
    );
  }
  expect(
    bad({
      actions: { Take: [{ when: { open: true }, write: { owner: "other" } }] },
    }),
  ).toThrow("owner");
  expect(bad({ actions: {} })).toThrow("actions");
  expect(bad({ forbidden: [] })).toThrow("forbidden");
  expect(bad({ domains: { open: [] } })).toThrow("open");
  expect(bad({ initial: { open: false } })).toThrow("owner");
  expect(bad({ forbidden: [{ owner: "c" }] })).toThrow("owner");
  expect(bad({ forbidden: [{ typo: "c" }] })).toThrow("typo");
  expect(bad({ forbidden: [{}] })).toThrow("empty guard");
  expect(bad({ domains: { "x'": [1] } })).toThrow("identifier");
  expect(bad({ domains: {} })).toThrow("empty");
  expect(bad({ domains: { TRUE: [false, true] } })).toThrow("TRUE");
  expect(bad({ actions: { LET: latch.actions.Open } })).toThrow("LET");
  expect(() => finiteData("MODULE", latch)).toThrow("MODULE");
  expect(bad({ domains: { n: [1.5] } })).toThrow("safe integer");
  expect(bad({ domains: { n: [1, true] } })).toThrow("one type");
});

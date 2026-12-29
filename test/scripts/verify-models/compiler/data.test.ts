import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { tokenizeTla } from "#scripts/tla/lex.ts";
import {
  corruptOneFact,
  removeOneFact,
  type TlaRecord,
  tlaModule,
  tlaRecords,
  tlaSet,
} from "#scripts/verify-models/compiler/data.ts";
import {
  recordPages,
  records,
} from "#test/scripts/verify-models/support/tla-data.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";

const amountFields = { amount: "Int", held: "Bool", label: "Str" } as const;

it("rejects a control that misses the intended delivery", () => {
  expect(() =>
    corruptOneFact(
      [{ pass: 1, places: 1 }],
      (row) => row.pass === 2,
      "Missing replay.",
      (row) => ({ ...row, places: 2 }),
    ),
  ).toThrow("Missing replay.");
});

it("changes or removes just one observation and refuses ambiguous controls", () => {
  const facts = [1, 2, 3];
  const change = (matches: (fact: number) => boolean) =>
    corruptOneFact(facts, matches, "Missing pass.", (pass) => pass * 10);
  expect(change((pass) => pass === 2)).toEqual([1, 20, 3]);
  expect(removeOneFact(facts, (pass) => pass === 2, "Missing pass.")).toEqual([
    1, 3,
  ]);
  expect(() => change((pass) => pass > 1)).toThrow("Multiple");
  expect(() =>
    removeOneFact([1, 1], (pass) => pass === 1, "Missing pass."),
  ).toThrow("Multiple");
});

it("patches only the selected fields of one observation", () => {
  const first = { amount: 4, held: false };
  const second = { amount: 8, held: false };
  const patched = corruptOneFact(
    [first, second],
    (row) => row.amount === 8,
    "Missing amount.",
    { held: true },
  );
  expect(patched).toEqual([first, { amount: 8, held: true }]);
  expect(second).toEqual({ amount: 8, held: false });
});

it("checks each name and type before it emits a table", () => {
  const record = (row: TlaRecord) =>
    tlaRecords("Amounts", amountFields, [row as typeof example]);
  const example = { amount: 1, held: false, label: "paid" };
  expect(() => record({ amount: 1, held: false })).toThrow("label");
  expect(() => record({ ...example, total: 1 })).toThrow("total");
  expect(() => record({ ...example, held: "true" })).toThrow("held");
  expect(() => tlaRecords("IF", amountFields, [])).toThrow("IF");
  expect(() => tlaRecords("Rows", { "a]": "Str" }, [])).toThrow("a]");
  expect(() => tlaRecords("Rows", {}, [])).toThrow("empty");
  expect(() => tlaRecords("Rows", { value: "Float" as "Int" }, [])).toThrow(
    "value",
  );
  expect(() => tlaSet("UNION", [])).toThrow("UNION");
  // @ts-expect-error Named sets can contain only strings.
  expect(() => tlaSet("Words", [1])).toThrow("set member");
  expect(() => tlaModule("Injected ----", [])).toThrow("identifier");
});

it("rejects a second definition of a generated table operator or type", () => {
  const table = tlaRecords("Amounts", amountFields, [
    { amount: 1, held: false, label: "paid" },
  ]);
  for (const duplicate of [
    "Amounts",
    "AmountsAt",
    "AmountsCount",
    "AmountsIndices",
    "AmountsPages",
    "AmountsPage0",
    "AmountsPart0",
    "AmountsRecord0",
  ]) {
    expect(() =>
      tlaModule("Example", [table, tlaSet(duplicate, ["other"])]),
    ).toThrow(duplicate);
  }
  expect(() =>
    tlaModule("Example", [table, tlaRecords("amounts", amountFields, [])]),
  ).toThrow("amountsFact");
});

it("emits only string escapes that the TLA lexer can read", () => {
  const data = (label: string) =>
    tlaModule("Labels", [tlaSet("Words", [label])]);
  const text = 'line\n\t"abc"\\\r\f\\u0001';
  expect(
    tokenizeTla(data(text))
      .filter((token) => token.kind === "string")
      .map((token) => token.text),
  ).toEqual([JSON.stringify(text)]);
  for (const unsupported of ["\b", "\u0001", "\ud800"]) {
    expect(() => data(unsupported)).toThrow("set member");
  }
});

describe("TLA integer facts", () => {
  it("rejects values that the integer model cannot represent exactly", () => {
    for (const amount of [
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      expect(() =>
        tlaRecords("Amounts", amountFields, [
          { amount, held: false, label: "bad" },
        ]),
      ).toThrow(/Amounts\[0\]\.amount/);
    }
  });

  it("preserves signed safe integers and the other field types", () => {
    const expected = [
      { amount: Number.MIN_SAFE_INTEGER, held: true, label: "debt" },
      { amount: 0, held: false, label: "clear" },
      { amount: Number.MAX_SAFE_INTEGER, held: true, label: "credit" },
    ];
    const data = tlaModule("AmountsData", [
      tlaRecords("Amounts", amountFields, expected),
    ]);
    expect(records(data, "Amounts")).toEqual(expected);
  });

  it("preserves empty sets, distinct identities and escaped field values", () => {
    const first = {
      amount: 1,
      held: false,
      label: 'AmountsRecord0, "quoted"\\nnext',
    };
    const second = { ...first, label: "separate payment" };
    const data = tlaModule("AmountsData", [
      tlaRecords("Amounts", amountFields, [
        first,
        { amount: first.amount, held: first.held, label: first.label },
        second,
      ]),
      tlaRecords("Empty", amountFields, []),
    ]);
    expect(records(data, "Amounts")).toEqual([first, second]);
    expect(records(data, "Empty")).toEqual([]);
    expect(recordPages(data, "Amounts").flat()).toEqual([first, second]);
    expect(recordPages(data, "Empty")).toEqual([]);
    expect(data).toContain("\nEmpty == {}\n");
    expect(data).toContain("\nAmounts == AmountsPart0\n");
    expect(data).toContain("EmptyIndices == 1..0");
    expect(data).toContain("AmountsCount == 2");
  });

  it("decodes an empty indexed page as no rows", () => {
    const data = ["EmptyPage0 == <<>>", "EmptyPages == <<EmptyPage0>>"].join(
      "\n",
    );
    expect(recordPages(data, "Empty")).toEqual([[]]);
  });

  it("indexes every one of 600 distinct facts without changing set semantics", () => {
    const expected = Array.from({ length: 600 }, (_, index) => ({
      amount: index % 3,
      held: index % 2 === 0,
      label: `booking-${index}`,
    }));
    const data = tlaModule("AmountsData", [
      tlaRecords("Amounts", amountFields, [
        ...expected,
        expected[0]!,
        expected[599]!,
      ]),
    ]);
    const pages = recordPages(data, "Amounts");
    expect(records(data, "Amounts")).toEqual(expected);
    expect(pages.flat()).toEqual(expected);
    expect(pages.map((page) => page.length)).toEqual([
      ...Array.from({ length: 18 }, () => 32),
      24,
    ]);
    expect(data).toContain(
      `\nAmounts == ${Array.from({ length: 19 }, (_, index) => `AmountsPart${index}`).join(" \\cup ")}\n`,
    );
    expectIncludesAll(data, [
      `\\* @type: Seq(Seq($amountsFact));\nAmountsPages == <<${Array.from(
        { length: 19 },
        (_, index) => `AmountsPage${index}`,
      ).join(", ")}>>\n`,
      "\\* @type: Seq($amountsFact);\nAmountsPage18 == <<AmountsRecord576, ",
    ]);
    expect(data).toContain("AmountsIndices == 1..600");
    expect(data).toContain("AmountsCount == 600");
    expect(data).toContain(
      "AmountsAt(index) == AmountsPages[((index - 1) \\div 32) + 1][((index - 1) % 32) + 1]",
    );
  });
});

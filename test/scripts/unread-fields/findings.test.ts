import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  type Finding,
  reportLines,
  verdictFor,
  worthReporting,
} from "#scripts/unread-fields/findings.ts";

const finding = (over: Partial<Finding> = {}): Finding => {
  const owner = over.owner ?? "Sum";
  return {
    exportedFrom: "src/a.ts",
    field: "total",
    file: "src/a.ts",
    owner,
    path: [{ name: owner }],
    verdict: "never read",
    ...over,
  };
};

describe("verdictFor", () => {
  it("calls a field with no readers never read", () => {
    expect(verdictFor([])).toBe("never read");
  });

  it("calls a field only its tests read exactly that", () => {
    expect(verdictFor(["test/a.test.ts", "test/b.test.ts"])).toBe(
      "read only by tests",
    );
  });

  it("counts a supported script as a real reader", () => {
    expect(verdictFor(["test/a.test.ts", "scripts/b.ts"])).toBe("read");
  });

  it("counts a supported CLI as a real reader", () => {
    expect(verdictFor(["cli/read.ts"])).toBe("read");
  });

  it("counts the live end-to-end harness as a test", () => {
    expect(verdictFor(["scripts/email-sandbox-e2e/run.ts"])).toBe(
      "read only by tests",
    );
  });
});

describe("worthReporting", () => {
  it("drops the fields production reads", () => {
    expect(worthReporting([finding({ verdict: "read" })])).toEqual([]);
  });

  it("orders by file, then by the field's full name", () => {
    const order = worthReporting([
      finding({ field: "b", file: "src/z.ts" }),
      finding({ field: "b", file: "src/a.ts" }),
      finding({ field: "a", file: "src/a.ts" }),
    ]).map((f) => `${f.file}:${f.field}`);

    expect(order).toEqual(["src/a.ts:a", "src/a.ts:b", "src/z.ts:b"]);
  });

  it("keeps files that are already in order", () => {
    const order = worthReporting([
      finding({ file: "src/a.ts" }),
      finding({ file: "src/z.ts" }),
    ]).map(({ file }) => file);

    expect(order).toEqual(["src/a.ts", "src/z.ts"]);
  });
});

describe("reportLines", () => {
  it("says so when every field is read", () => {
    expect(reportLines([finding({ verdict: "read" })])).toEqual([
      "Every exported field of the 1 scanned is read.",
    ]);
  });

  it("counts the two kinds separately in its opening line", () => {
    const [headline] = reportLines([
      finding(),
      finding({ field: "other", verdict: "read only by tests" }),
      finding({ field: "fine", verdict: "read" }),
    ]);

    expect(headline).toBe(
      "2 of 3 exported fields are never read in production:" +
        " 1 read by nothing, 1 read only by tests.",
    );
  });

  it("puts a blank line between the count and the list", () => {
    const lines = reportLines([finding()]);
    expect(lines[1]).toBe("");
  });

  it("names each field with its verdict and its file", () => {
    expect(reportLines([finding()]).at(-1)).toBe(
      "  never read          Sum.total  src/a.ts",
    );
  });

  it("puts a name that is not a plain word in brackets", () => {
    // `Row.hasADot.name` reads like a path down to a `name`. A field really
    // called `"hasADot.name"` has to read as one name, or an operator cannot
    // tell the two apart.
    expect(
      reportLines([finding({ field: "hasADot.name", owner: "Row" })]).at(-1),
    ).toBe('  never read          Row["hasADot.name"]  src/a.ts');
  });

  it("sorts two fields of one file by how a reader reaches them", () => {
    const lines = reportLines([
      finding({ field: "second" }),
      finding({ field: "first" }),
    ]);
    expect(lines.slice(2)).toEqual([
      "  never read          Sum.first  src/a.ts",
      "  never read          Sum.second  src/a.ts",
    ]);
  });
});

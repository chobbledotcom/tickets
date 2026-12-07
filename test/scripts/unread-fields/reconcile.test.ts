import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import type { Finding } from "#scripts/unread-fields/findings.ts";
import type { FindingIdentity } from "#scripts/unread-fields/identity.ts";
import type { ExemptionRule } from "#scripts/unread-fields/policy.ts";
import {
  formatUnreadFieldProblem,
  reconcileUnreadFields,
} from "#scripts/unread-fields/reconcile.ts";

const identity = (field = "total"): FindingIdentity => ({
  exportedFrom: "src/sum.ts",
  field,
  path: [{ name: "Sum" }],
});

const finding = (
  field = "total",
  verdict: Finding["verdict"] = "never read",
): Finding => ({
  ...identity(field),
  file: "src/sum.ts",
  owner: "Sum",
  verdict,
});

const rule = (
  path: FindingIdentity["path"] = [{ name: "Sum" }],
): ExemptionRule => ({
  exportedFrom: "src/sum.ts",
  path,
  reason: {
    evidence: "sendSum serialises the complete value",
    kind: "external-output",
  },
});

const kindsOf = (
  findings: readonly Finding[],
  rules: readonly ExemptionRule[] = [],
): string[] => reconcileUnreadFields(rules)(findings).map(({ kind }) => kind);

describe("unread-field reconciliation", () => {
  it("accepts a reported field under a current rule", () => {
    expect(kindsOf([finding("external")], [rule([{ name: "Sum" }])])).toEqual(
      [],
    );
  });

  it("rejects both kinds of new unread field", () => {
    expect(
      kindsOf([
        finding("none"),
        finding("tests", "read only by tests"),
        finding("used", "read"),
      ]),
    ).toEqual(["new unread field", "new unread field"]);
  });

  it("calls a newly read rule stale", () => {
    expect(kindsOf([finding("read", "read")], [rule()])).toEqual([
      "stale rule",
    ]);
  });

  it("reports duplicate findings", () => {
    expect(kindsOf([finding(), finding()], [rule()])).toEqual([
      "duplicate finding",
      "duplicate exemption",
    ]);
  });

  it("reports one duplicate exemption for two rules on one owner", () => {
    expect(kindsOf([finding("external")], [rule(), rule()])).toEqual([
      "duplicate exemption",
    ]);
  });

  it("sorts problem kinds before exact identities", () => {
    const problems = reconcileUnreadFields([
      { ...rule(), path: [{ name: "Absent" }] },
    ])([finding("b"), finding("a")]);

    expect(
      problems.map((problem) =>
        problem.kind === "stale rule"
          ? problem.kind
          : `${problem.kind}:${problem.identity.field}`,
      ),
    ).toEqual(["stale rule", "new unread field:a", "new unread field:b"]);
  });

  it("sorts two stale rules by the owner they name", () => {
    const problems = reconcileUnreadFields([
      rule([{ name: "Zed" }]),
      rule([{ name: "Alpha" }]),
    ])([]);

    expect(
      problems.map((problem) =>
        problem.kind === "stale rule" ? problem.owner : problem.kind,
      ),
    ).toEqual(["src/sum.ts :: Alpha", "src/sum.ts :: Zed"]);
  });

  it("formats enough evidence to repair a new field", () => {
    const [problem] = reconcileUnreadFields([])([finding()]);

    expect(formatUnreadFieldProblem(problem!)).toBe(
      'new unread field [never read]: src/sum.ts :: name("Sum") / name("total")' +
        " -- declared in src/sum.ts",
    );
  });

  it("keeps the rule's reason in a stale diagnostic", () => {
    const [problem] = reconcileUnreadFields([rule()])([]);

    expect(formatUnreadFieldProblem(problem!)).toBe(
      "stale rule: src/sum.ts :: Sum -- external-output: sendSum serialises the complete value",
    );
  });

  it("formats a plain policy problem", () => {
    const [problem] = reconcileUnreadFields([rule(), rule()])([finding()]);

    expect(formatUnreadFieldProblem(problem!)).toBe(
      'duplicate exemption: src/sum.ts :: name("Sum") / name("total")',
    );
  });

  it("names the readable path of a nested stale rule", () => {
    const [problem] = reconcileUnreadFields([
      rule([{ name: "Sum" }, { name: "inner" }, { way: "[]" }]),
    ])([]);

    assertStringIncludes(formatUnreadFieldProblem(problem!), 'Sum.inner["[]"]');
  });
});

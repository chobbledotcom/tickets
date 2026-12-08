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
import type { InvalidRuleProblem } from "#scripts/unread-fields/tags.ts";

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

const invalid = (line: number, message: string): InvalidRuleProblem => ({
  file: "src/sum.ts",
  kind: "invalid rule",
  line,
  message,
});

const reconcile = (
  findings: readonly Finding[],
  rules: readonly ExemptionRule[] = [],
  invalidRules: readonly InvalidRuleProblem[] = [],
) => reconcileUnreadFields({ findings, invalidRules, rules });

const kindsOf = (
  findings: readonly Finding[],
  rules: readonly ExemptionRule[] = [],
  invalidRules: readonly InvalidRuleProblem[] = [],
): string[] => reconcile(findings, rules, invalidRules).map(({ kind }) => kind);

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

  it("sorts invalid rules ahead of other kinds by file and line", () => {
    const problems = reconcile(
      [finding("b"), finding("a")],
      [{ ...rule(), path: [{ name: "Absent" }] }],
      [invalid(12, "second"), invalid(3, "first")],
    );

    expect(
      problems.map((problem) =>
        problem.kind === "invalid rule"
          ? `${problem.kind}:${problem.line}`
          : problem.kind === "stale rule"
            ? problem.kind
            : `${problem.kind}:${problem.identity.field}`,
      ),
    ).toEqual([
      "invalid rule:3",
      "invalid rule:12",
      "stale rule",
      "new unread field:a",
      "new unread field:b",
    ]);
  });

  it("sorts two stale rules by the owner they name", () => {
    const problems = reconcile(
      [],
      [rule([{ name: "Zed" }]), rule([{ name: "Alpha" }])],
    );

    expect(
      problems.map((problem) =>
        problem.kind === "stale rule" ? problem.owner : problem.kind,
      ),
    ).toEqual(["src/sum.ts :: Alpha", "src/sum.ts :: Zed"]);
  });

  it("formats an invalid rule with file, line, and repair hint", () => {
    const [problem] = reconcile([], [], [invalid(7, "Unknown kind")]);

    expect(formatUnreadFieldProblem(problem!)).toBe(
      "invalid rule: src/sum.ts:7 -- Unknown kind",
    );
  });

  it("formats enough evidence to repair a new field", () => {
    const [problem] = reconcile([finding()]);

    expect(formatUnreadFieldProblem(problem!)).toBe(
      'new unread field [never read]: src/sum.ts :: name("Sum") / name("total")' +
        " -- declared in src/sum.ts",
    );
  });

  it("keeps the rule's reason in a stale diagnostic", () => {
    const [problem] = reconcile([], [rule()]);

    expect(formatUnreadFieldProblem(problem!)).toBe(
      "stale rule: src/sum.ts :: Sum -- external-output: sendSum serialises the complete value",
    );
  });

  it("formats a plain policy problem", () => {
    const [problem] = reconcile([finding()], [rule(), rule()]);

    expect(formatUnreadFieldProblem(problem!)).toBe(
      'duplicate exemption: src/sum.ts :: name("Sum") / name("total")',
    );
  });

  it("names the readable path of a nested stale rule", () => {
    const [problem] = reconcile(
      [],
      [rule([{ name: "Sum" }, { name: "inner" }, { way: "[]" }])],
    );

    assertStringIncludes(formatUnreadFieldProblem(problem!), 'Sum.inner["[]"]');
  });
});

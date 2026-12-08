import type { Finding } from "#scripts/unread-fields/findings.ts";
import {
  compareText,
  type FindingIdentity,
  findingIdentityKey,
  findingIdentityText,
  ownerPath,
} from "#scripts/unread-fields/identity.ts";
import {
  type ExemptionReason,
  type ExemptionRule,
  exemptionsOf,
} from "#scripts/unread-fields/policy.ts";
import type { ScanReport } from "#scripts/unread-fields/scan.ts";
import type { InvalidRuleProblem } from "#scripts/unread-fields/tags.ts";

type ProblemKind =
  | "invalid rule"
  | "duplicate finding"
  | "duplicate exemption"
  | "stale rule"
  | "new unread field";

type PlainProblemKind = Exclude<
  ProblemKind,
  "invalid rule" | "stale rule" | "new unread field"
>;

interface PlainProblem {
  identity: FindingIdentity;
  kind: PlainProblemKind;
}

interface StaleRuleProblem {
  kind: "stale rule";
  owner: string;
  reason: ExemptionReason;
}

interface NewUnreadFieldProblem {
  file: string;
  identity: FindingIdentity;
  kind: "new unread field";
  verdict: Finding["verdict"];
}

export type UnreadFieldProblem =
  | InvalidRuleProblem
  | PlainProblem
  | StaleRuleProblem
  | NewUnreadFieldProblem;

const KIND_ORDER: Record<ProblemKind, number> = {
  "duplicate exemption": 2,
  "duplicate finding": 1,
  "invalid rule": 0,
  "new unread field": 4,
  "stale rule": 3,
};

const duplicateIdentities = <Item>(
  items: readonly Item[],
  identityOf: (item: Item) => FindingIdentity,
): FindingIdentity[] =>
  [
    ...Map.groupBy(items, (item) =>
      findingIdentityKey(identityOf(item)),
    ).values(),
  ]
    .filter((same) => same.length > 1)
    .map(([first]) => identityOf(first!));

/* jscpd:ignore-start -- two-field object constructor coincidence */
const problem = (
  kind: PlainProblemKind,
  identity: FindingIdentity,
): PlainProblem => ({ identity, kind });
/* jscpd:ignore-end */

/** The owner a stale rule names, for a reader who has to repair it. */
const ruleOwnerText = (rule: ExemptionRule): string =>
  `${rule.exportedFrom} :: ${ownerPath(rule.path)}`;

/** The stable text a problem sorts and reads by. */
const problemKey = (problem: UnreadFieldProblem): string => {
  if (problem.kind === "invalid rule") {
    return `${problem.file}:${String(problem.line).padStart(6, "0")}:${problem.message}`;
  }
  return problem.kind === "stale rule"
    ? problem.owner
    : findingIdentityKey(problem.identity);
};

/** Compare the current report with inline exemption rules. Every exemption is
 *  generated from a rule and the report, so a rule that covers no reported
 *  field is stale. */
export const reconcileUnreadFields = ({
  findings,
  invalidRules,
  rules,
}: ScanReport): UnreadFieldProblem[] => {
  const unread = findings.filter(({ verdict }) => verdict !== "read");
  const covered = rules.map((rule) => ({
    exemptions: exemptionsOf(unread)(rule),
    rule,
  }));
  const exemptions = covered.flatMap((covered) => covered.exemptions);
  const exemptionKeys = new Set(
    exemptions.map(({ identity }) => findingIdentityKey(identity)),
  );
  const problems: UnreadFieldProblem[] = [
    ...invalidRules,
    ...duplicateIdentities(findings, (finding) => finding).map((identity) =>
      problem("duplicate finding", identity),
    ),
    ...duplicateIdentities(exemptions, ({ identity }) => identity).map(
      (identity) => problem("duplicate exemption", identity),
    ),
    ...covered
      .filter(({ exemptions }) => exemptions.length === 0)
      .map(({ rule }) => ({
        kind: "stale rule" as const,
        owner: ruleOwnerText(rule),
        reason: rule.reason,
      })),
    ...unread
      .filter((finding) => !exemptionKeys.has(findingIdentityKey(finding)))
      .map((finding) => ({
        file: finding.file,
        identity: finding,
        kind: "new unread field" as const,
        verdict: finding.verdict,
      })),
  ];
  return problems.toSorted(
    (left, right) =>
      KIND_ORDER[left.kind] - KIND_ORDER[right.kind] ||
      compareText(problemKey(left), problemKey(right)),
  );
};

/** One policy problem with enough identity and evidence to repair it. */
export const formatUnreadFieldProblem = (
  problem: UnreadFieldProblem,
): string => {
  if (problem.kind === "invalid rule") {
    return `${problem.kind}: ${problem.file}:${problem.line} -- ${problem.message}`;
  }
  if (problem.kind === "new unread field") {
    return `${problem.kind} [${problem.verdict}]: ${findingIdentityText(problem.identity)} -- declared in ${problem.file}`;
  }
  if (problem.kind === "stale rule") {
    return `${problem.kind}: ${problem.owner} -- ${problem.reason.kind}: ${problem.reason.evidence}`;
  }
  return `${problem.kind}: ${findingIdentityText(problem.identity)}`;
};

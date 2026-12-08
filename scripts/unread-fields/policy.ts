import type { Step } from "#scripts/unread-fields/fields/steps.ts";
import type { FindingIdentity } from "#scripts/unread-fields/identity.ts";

/** The five mechanisms a reviewed false positive can name. */
export const EXEMPTION_KINDS = [
  "dynamic-read",
  "external-output",
  "persisted-format",
  "provider-input",
  "schema-driven",
] as const;

export type ExemptionKind = (typeof EXEMPTION_KINDS)[number];

/** Why a field has a real reader that the TypeScript reference scan cannot
 * see. Evidence names the production boundary or consumer. */
export interface ExemptionReason {
  evidence: string;
  kind: ExemptionKind;
}

export interface FindingExemption {
  identity: FindingIdentity;
  reason: ExemptionReason;
}

/** One reviewed false positive: every reported field under this owner or field
 * path (including nested inline shapes) has a real reader that the scan cannot
 * see. A field the scan reads needs no rule. */
export interface ExemptionRule {
  exportedFrom: string;
  path: readonly Step[];
  reason: ExemptionReason;
}

/** One reason of a kind, carrying the evidence that kind needs. */
export const reasonFor =
  (kind: ExemptionKind) =>
  (evidence: string): ExemptionReason => ({ evidence, kind });

const sameStep = (left: Step, right: Step): boolean =>
  "name" in left
    ? "name" in right && left.name === right.name
    : "way" in right && left.way === right.way;

const coversFinding = (
  rule: ExemptionRule,
  identity: FindingIdentity,
): boolean => {
  if (rule.exportedFrom !== identity.exportedFrom) return false;
  const target: readonly Step[] = [...identity.path, { name: identity.field }];
  return (
    rule.path.length <= target.length &&
    rule.path.every((step, index) => sameStep(step, target[index]!))
  );
};

/** The exemptions one rule covers: every reported field at or nested under the
 * rule's path, each carrying the rule's reason. */
export const exemptionsOf =
  (reported: readonly FindingIdentity[]) =>
  (rule: ExemptionRule): FindingExemption[] =>
    reported
      .filter((identity) => coversFinding(rule, identity))
      .map(({ exportedFrom, field, path }) => ({
        identity: { exportedFrom, field, path },
        reason: rule.reason,
      }));

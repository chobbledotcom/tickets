/**
 * The branch guard for a registry: a branch must not leave more counts than
 * the merge base on `origin/main` holds.
 *
 * The registry check alone refuses a count that rises in the working tree, but
 * a branch can edit the registry by hand. This rule compares the registry with
 * the merge base instead.
 *
 * - An entry that the base records must not rise.
 * - An entry that the base does not record comes from a new file, a split, or
 *   a move. The new counts must fit inside the counts that the same branch
 *   frees: the fall in the entries that the base records, including an entry
 *   the branch deletes.
 */

import { sortStrings, sum } from "#fp";
import { formatFinding } from "#scripts/check-report.ts";
import type { Counts } from "#scripts/check-runner.ts";
import { hasOwnKey, ownValue } from "#scripts/fp.ts";
import type { RegistryEntry } from "./registries.ts";

/** What one guard calls its counts, and how a reader fixes each finding. */
export type GuardWords = Pick<
  RegistryEntry,
  "risenFix" | "unfundedFix" | "unit"
>;

/** The rules of the guard. */
type GuardRuleName = "risen" | "unfunded";

/** One guard rule: each entry it fails, with the problem in words. */
type GuardRule = (
  base: Counts,
  now: Counts,
  unit: string,
) => (readonly [string, string])[];

/** The count that the branch frees: the fall in every entry the base records. */
const freedBy = (base: Counts, now: Counts): number =>
  sum(
    Object.entries(base).map(([key, count]) =>
      Math.max(0, count - (ownValue(now, key) ?? 0)),
    ),
  );

/** The entries that the base records and the branch raises. */
const risen: GuardRule = (base, now, unit) =>
  Object.entries(now).flatMap(([key, count]) => {
    const recorded = ownValue(base, key);
    return recorded !== undefined && count > recorded
      ? [
          [
            key,
            `holds ${count} ${unit}, more than the ${recorded} on the merge base`,
          ],
        ]
      : [];
  });

/** The new entries, when their counts exceed the count that the branch frees. */
const unfunded: GuardRule = (base, now, unit) => {
  const added = Object.entries(now).filter(([key]) => !hasOwnKey(base, key));
  const addedTotal = sum(added.map(([, count]) => count));
  const freed = freedBy(base, now);
  if (addedTotal <= freed) return [];
  return added.map(([key, count]) => [
    key,
    `is a new entry with ${count} ${unit}, and the branch frees ${freed} for ${addedTotal} new`,
  ]);
};

/** Each rule, and the words that name its fix. */
const GUARD_RULES: Record<
  GuardRuleName,
  { find: GuardRule; fix: "risenFix" | "unfundedFix" }
> = {
  risen: { find: risen, fix: "risenFix" },
  unfunded: { find: unfunded, fix: "unfundedFix" },
};

/** The findings of one rule, in the guard's words. */
const ruleFindings = (
  rule: GuardRuleName,
  base: Counts,
  now: Counts,
  words: GuardWords,
): string[] =>
  GUARD_RULES[rule]
    .find(base, now, words.unit)
    .map(([key, problem]) =>
      formatFinding(key, { fix: words[GUARD_RULES[rule].fix], problem, rule }),
    );

/** Every finding, sorted. A missing base means that the branch adds the
 * registry, so nothing is left to compare. */
export const guardFindings = (
  base: Counts | undefined,
  now: Counts,
  words: GuardWords,
): string[] =>
  base === undefined
    ? []
    : sortStrings([
        ...ruleFindings("risen", base, now, words),
        ...ruleFindings("unfunded", base, now, words),
      ]);

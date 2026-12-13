/**
 * The files the coverage gate does not enforce line and branch coverage on.
 * Data for `scripts/coverage-check.ts`, kept apart so the exclusion ratchet
 * (`scripts/check-coverage-exclusions.ts`) can diff this list against the
 * merge base.
 *
 * The list only ever shrinks: a branch must not add an entry, because an
 * exclusion hides a coverage gap instead of fixing it. A reader who needs to
 * answer a gap restructures the code so the coverage merge reads it (see
 * docs/designing-systems.md). Remove an entry as soon as its reason is gone.
 */

export const COVERAGE_EXCLUSIONS: readonly string[] = [];

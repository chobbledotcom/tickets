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

/* jscpd:ignore-start -- a list of strings, not code */
export const COVERAGE_EXCLUSIONS: readonly string[] = [
  // Harness infrastructure: inside a harness run every isolate takes the
  // prebuilt-snapshot arm, and outside one only the build-it-here arm runs,
  // so no single coverage run can reach both. The round-trip behaviour is
  // unit-tested in test/test-utils/test-state.test.ts.
  "test/test-utils/test-state.ts",
  // The live Cucumber harness: real app servers, tunnels, provider sandboxes
  // and Chromium sessions. Only the nightly workflow can execute these; the
  // step-coverage test imports the support modules (which pull these files
  // in), so a coverage run sees them loaded-but-untested. The pure helpers
  // with deterministic behaviour (cleanup, db-fault, refund-outcome) stay
  // under normal coverage and are directly tested under test/e2e-payments/.
  "e2e-payments/src/browser.ts",
  "e2e-payments/src/flow.ts",
  "e2e-payments/src/listing-flow.ts",
  "e2e-payments/src/order-flow.ts",
  "e2e-payments/src/server.ts",
  "e2e-payments/src/tunnel.ts",
  "e2e-payments/src/util.ts",
  "e2e-payments/src/providers/card.ts",
  "e2e-payments/src/providers/shared.ts",
  "e2e-payments/src/providers/square.ts",
  "e2e-payments/src/providers/stripe.ts",
  "e2e-payments/src/providers/sumup.ts",
  "e2e-payments/src/providers/sumup-callback.ts",
  "e2e-payments/src/cucumber/support/hooks.ts",
  "e2e-payments/src/cucumber/support/journal.ts",
  "e2e-payments/src/cucumber/support/world.ts",
  "e2e-payments/src/cucumber/steps/booking.ts",
  "e2e-payments/src/cucumber/steps/pages.ts",
  "e2e-payments/src/cucumber/steps/refund.ts",
  "e2e-payments/src/cucumber/steps/setup.ts",
  "e2e-payments/src/cucumber/steps/site-plan.ts",
];
/* jscpd:ignore-end */

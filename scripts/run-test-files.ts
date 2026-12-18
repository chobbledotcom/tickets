#!/usr/bin/env -S deno run --allow-all

/**
 * Focused test runner: reuses the full runner's setup (built static assets +
 * stripe-mock, via the shared test harness) but runs only the test files
 * passed as arguments and skips coverage enforcement. This lets a fresh
 * checkout run a subset of the suite without manual preparation or leftover
 * build artifacts.
 *
 *   deno task test:files test/integration/server-balance-webhook.test.ts
 *   deno task test:files test/shared/dates.test.ts --filter "formats date"
 *   deno task test:files specs/payments/capacity-after-payment.feature
 *
 * Feature paths and `--tags` route to Cucumber; direct test paths and flags
 * such as `--filter` go to `deno test`. At least one argument is required.
 */

import { focusedTargets } from "./specs/options.ts";
import { runFocusedTargets, withTestHarness } from "./test-harness.ts";

const main = async (): Promise<void> => {
  if (Deno.args.length === 0) {
    console.error(
      "Usage: deno task test:files <test-file|feature>... [--tags <expression>] [--filter <name>]",
    );
    Deno.exit(1);
  }

  const targets = focusedTargets(Deno.args);
  const exitCode = await withTestHarness(() =>
    runFocusedTargets(targets, false),
  );
  Deno.exit(exitCode);
};

main();

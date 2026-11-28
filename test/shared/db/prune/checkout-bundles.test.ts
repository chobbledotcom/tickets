/** The Stripe order must survive the longest checkout and retry windows. */

import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import {
  openCheckoutBundle,
  sealCheckoutBundle,
} from "#db/checkout-bundles.ts";
import { runDatabasePruning } from "#db/prune.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const ORDER = { email: "pat@example.com", items: '[{"e":1,"p":500,"q":1}]' };

const DAY_MS = 24 * 60 * 60 * 1000;
const RETRY_DEADLINE_MS = 4 * DAY_MS;

describeWithEnv("pruning checkout bundles", { db: true }, () => {
  test("keeps the order through the longest Stripe retry window, then prunes it", async () => {
    using clock = new FakeTime();
    const token = await sealCheckoutBundle(ORDER);

    clock.now += RETRY_DEADLINE_MS;
    await runDatabasePruning();
    expect(await openCheckoutBundle(token)).toEqual({
      record: ORDER,
      status: "opened",
    });

    clock.now += 1;
    await runDatabasePruning();

    expect(await openCheckoutBundle(token)).toEqual({ status: "missing" });
  });
});

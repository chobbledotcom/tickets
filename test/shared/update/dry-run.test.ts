import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  runWithSubrequestBudget,
  withSubrequestAllowance,
} from "#shared/subrequest-budget.ts";
import { fetchLatestRelease } from "#shared/update/index.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { stubFetch } from "#test-utils/fetch-stub.ts";

/** A fetch stub that fails the moment any real network is attempted, so a
 * dry-run test proves the canned surface answers instead. */
const noNetwork = (): ReturnType<typeof stubFetch> =>
  stubFetch(() => {
    throw new Error("dry run must not touch the network");
  });

describeWithEnv(
  "site builder release lookup in a dry run",
  { db: true, env: { SITE_BUILD_DRY_RUN: "true" } },
  () => {
    it("answers the release lookup with the canned release", async () => {
      using _network = noNetwork();

      expect(await fetchLatestRelease()).toBe(
        "https://dry-run.invalid/bunny-script.ts",
      );
    });

    it("the release lookup still pays the subrequest budget", async () => {
      using _network = noNetwork();
      const call = runWithSubrequestBudget(() =>
        withSubrequestAllowance({ database: 0, external: 0, total: 0 }, () =>
          fetchLatestRelease(),
        ),
      );

      // The refusal names the operation, so the count's label is pinned too.
      await expect(call).rejects.toThrow(
        "Blocked external operation: GitHub release lookup",
      );
    });
  },
);

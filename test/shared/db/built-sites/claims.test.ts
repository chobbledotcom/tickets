import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { getDb } from "#db/client.ts";
import {
  assignedSiteListingsPart,
  takePooledSiteForBuyer,
} from "#features/built-sites/claims.ts";
import {
  findBuiltSiteById,
  getAssignableBuiltSites,
  insertBuiltSite,
  updateBuiltSite,
} from "#features/built-sites/db.ts";
import { ensureBuiltSiteSchedulerKey } from "#features/built-sites/scheduler-db.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { queryPlanOfSent } from "#test-utils/db-helpers/subscriptions.ts";
import {
  beforeNextTransaction,
  readTestPart,
  wrapDbClient,
} from "#test-utils/record-queries.ts";

describeWithEnv("taking a pooled site for a buyer", { db: true }, () => {
  it("stores the assignment and hands back the claimed site", async () => {
    const row = await insertBuiltSite(
      "To Assign",
      "assign.b-cdn.net",
      "",
      "",
      true,
    );
    const pool = await getAssignableBuiltSites();

    const take = await takePooledSiteForBuyer(pool, 42, [7], 7);

    expect(take.kind).toBe("claimed");
    expect(take.kind === "claimed" && take.site.id).toBe(row.id);
    expect(pool).toHaveLength(0);
    expect(await findBuiltSiteById(row.id)).toMatchObject({
      assignable: false,
      assignedAttendeeId: 42,
      assignedListingId: 7,
    });
  });

  it("claims the last pool entry first, then the next", async () => {
    await insertBuiltSite("First", "first.b-cdn.net", "", "", true);
    await insertBuiltSite("Second", "second.b-cdn.net", "", "", true);
    // Sorted by id, so the pool order does not depend on the read order.
    const pool = (await getAssignableBuiltSites()).sort((a, b) => a.id - b.id);

    const firstTake = await takePooledSiteForBuyer(pool, 42, [7], 7);
    const secondTake = await takePooledSiteForBuyer(pool, 43, [7], 7);

    expect(firstTake.kind === "claimed" && firstTake.site.name).toBe("Second");
    expect(secondTake.kind === "claimed" && secondTake.site.name).toBe("First");
  });

  it("reads a served buyer back on a second take", async () => {
    await insertBuiltSite("Serving", "serving.b-cdn.net", "", "", true);
    const pool = await getAssignableBuiltSites();

    await takePooledSiteForBuyer(pool, 42, [7], 7);
    const second = await takePooledSiteForBuyer(pool, 42, [7], 7);

    expect(second.kind).toBe("served");
    // The take hands back the site the buyer's earlier claim gave them, so
    // the caller can re-send its setup link without a second claim.
    expect(second.kind === "served" && second.site.siteUrl).toBe(
      "serving.b-cdn.net",
    );
  });

  it("reports an empty pool when every candidate is already taken", async () => {
    await insertBuiltSite("Already Taken", "taken.b-cdn.net", "", "", true);
    const pool = await getAssignableBuiltSites();

    await takePooledSiteForBuyer(pool, 42, [7], 7);
    // An unchanged copy of the pool, so the second take still offers the
    // now-taken site and exercises the conditional UPDATE's guard.
    const secondBuyer = await takePooledSiteForBuyer([...pool], 43, [7], 7);

    expect(secondBuyer).toEqual({ kind: "empty" });
  });

  it("reports an empty pool for a buyer with no candidates", async () => {
    const take = await takePooledSiteForBuyer([], 42, [7], 7);
    expect(take).toEqual({ kind: "empty" });
  });

  it("hands back the claimed row as it stands after the claim", async () => {
    const site = await insertBuiltSite(
      "Fresh Read",
      "stale.test",
      "",
      "",
      true,
    );
    const pool = await getAssignableBuiltSites();
    // A whole-row write lands between the pool load and the claim: the take
    // must hand back the fresh row, not the pool snapshot. The write runs
    // just before the claim's transaction opens.
    const restore = beforeNextTransaction(async () => {
      await updateBuiltSite(site.id, () => ({
        siteUrl: "https://fresh.example.test",
      }));
    });
    try {
      const take = await takePooledSiteForBuyer(pool, 42, [7], 7);
      expect(take.kind).toBe("claimed");
      expect(take.kind === "claimed" && take.site.siteUrl).toBe(
        "https://fresh.example.test",
      );
    } finally {
      restore();
    }
  });

  it("keeps an assignment made during scheduler-key provisioning", async () => {
    const site = await insertBuiltSite(
      "Concurrent assignment",
      "concurrent.example.test",
      "",
      "",
      true,
    );
    const pool = await getAssignableBuiltSites();
    const real = getDb();

    // Force the interleaving: the scheduler has read the row by the time
    // its revision-fenced write lands, so the write gate starts the claim
    // and holds the stale write until the claim has committed — the write
    // must retry over the assignment instead of reverting it.
    let startClaim: () => void = () => {};
    const claimStarted = new Promise<void>((resolve) => {
      startClaim = resolve;
    });
    const claim = (async () => {
      await claimStarted;
      return takePooledSiteForBuyer(pool, 42, [7], 7);
    })();
    const restore = wrapDbClient({
      batch: () => {},
      execute: (statement) => {
        const sql = typeof statement === "string" ? statement : statement.sql;
        if (typeof sql === "string" && sql.includes("site_data_revision = ?")) {
          startClaim();
          return (async () => {
            await claim;
            return real.execute(statement);
          })();
        }
        return null;
      },
    });
    try {
      const key = await ensureBuiltSiteSchedulerKey(site.id);
      await claim;

      expect(await findBuiltSiteById(site.id)).toMatchObject({
        assignable: false,
        assignedAttendeeId: 42,
        assignedListingId: 7,
        scheduledTaskKey: key,
        siteDataRevision: 2,
      });
    } finally {
      restore();
    }
  });
});

describeWithEnv("reading the sites of a list of buyers", { db: true }, () => {
  it("finds each buyer's assigned plan listings through the buyer index", async () => {
    await insertBuiltSite("Assigned", "assigned.b-cdn.net", "", "", true);
    await takePooledSiteForBuyer(await getAssignableBuiltSites(), 42, [7], 7);

    const plan = await queryPlanOfSent("assigned_attendee_id IN", async () => {
      const sites = await readTestPart(
        assignedSiteListingsPart([42, 43], [7, 8]),
      );
      expect(sites).toEqual(new Map([[42, new Set([7])]]));
    });

    expect(plan).toContain("USING COVERING INDEX idx_built_sites_buyer");
  });

  it("returns an empty map without querying when either id list is empty", async () => {
    expect(await readTestPart(assignedSiteListingsPart([], [7]))).toEqual(
      new Map(),
    );
    expect(await readTestPart(assignedSiteListingsPart([42], []))).toEqual(
      new Map(),
    );
  });
});

import { assert } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { queryOne } from "#db/client.ts";
import { sql } from "#db/sql.ts";
import {
  findBuiltSiteById,
  insertBuiltSite,
  updateBuiltSite,
  updateBuiltSiteRenewalState,
} from "#features/built-sites/db.ts";
import { ensureBuiltSiteSchedulerKey } from "#features/built-sites/scheduler-db.ts";
import { isScheduledTaskKey } from "#shared/scheduled-keys.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { TEST_SCHEDULED_KEY } from "#test-utils/scheduled.ts";

describeWithEnv("built-site scheduler keys", { db: true }, () => {
  it("stores the active key only inside encrypted site data", async () => {
    const row = await insertBuiltSite(
      "Child",
      "child.example.test",
      "",
      "",
      false,
      "42",
      undefined,
      "bunny",
      "bunny",
      TEST_SCHEDULED_KEY,
    );

    const raw = await queryOne<{ site_data: string }>(
      sql`SELECT site_data FROM built_sites WHERE id = ${row.id}`,
    );
    assert(!raw!.site_data.includes(TEST_SCHEDULED_KEY));
    assert(!JSON.stringify(raw).includes(TEST_SCHEDULED_KEY));
    expect((await findBuiltSiteById(row.id))?.scheduledTaskKey).toBe(
      TEST_SCHEDULED_KEY,
    );
  });

  it("fails loudly when the built site does not exist", async () => {
    await expect(ensureBuiltSiteSchedulerKey(999_999)).rejects.toThrow(
      "Built site not found",
    );
  });

  it("creates one active key across concurrent provisioning", async () => {
    const site = await insertBuiltSite("Child", "child.example.test");

    const [first, second] = await Promise.all([
      ensureBuiltSiteSchedulerKey(site.id),
      ensureBuiltSiteSchedulerKey(site.id),
    ]);

    expect(first).toBe(second);
    expect(isScheduledTaskKey(first)).toBe(true);
    expect((await findBuiltSiteById(site.id))?.scheduledTaskKey).toBe(first);
  });

  it("keeps an edit and concurrent key provisioning", async () => {
    const site = await insertBuiltSite("Child", "child.example.test");

    await Promise.all([
      ensureBuiltSiteSchedulerKey(site.id),
      updateBuiltSite(site.id, () => ({ name: "Edited child" })),
    ]);

    const updated = await findBuiltSiteById(site.id);
    expect(updated?.name).toBe("Edited child");
    expect(isScheduledTaskKey(updated?.scheduledTaskKey ?? "")).toBe(true);
  });

  it("keeps renewal state and concurrent key provisioning", async () => {
    const site = await insertBuiltSite("Child", "child.example.test");

    await Promise.all([
      ensureBuiltSiteSchedulerKey(site.id),
      updateBuiltSiteRenewalState(site.id, {
        readOnlyFrom: "2026-08-01T00:00:00.000Z",
        renewalToken: "renewal-token",
        renewalTokenIndex: "renewal-index",
      }),
    ]);

    const updated = await findBuiltSiteById(site.id);
    expect(updated?.readOnlyFrom).toBe("2026-08-01T00:00:00.000Z");
    expect(updated?.renewalToken).toBe("renewal-token");
    expect(updated?.renewalTokenIndex).toBe("renewal-index");
    expect(isScheduledTaskKey(updated?.scheduledTaskKey ?? "")).toBe(true);
  });
});

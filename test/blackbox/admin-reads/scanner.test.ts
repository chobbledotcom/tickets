// test-groups: run-alone
// Another test's clock can extend the primary read window beyond this test.
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { addGroup, addListing } from "#test/blackbox/seed.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { laggingReplica } from "#test-utils/raw-db.ts";
import { adminReadShop } from "./shop.ts";

const warning = "Scanning a ticket in this group will check in ALL";

describeWithEnv("group scanner reads", { db: true, triggers: true }, () => {
  it("counts hidden and inactive members but not No check-in items", async () => {
    const { api, check, group, night } = await adminReadShop();
    const root = `/admin/groups/${group}`;
    const path = `${root}/scanner`;
    const saved = await api.put(`/api/admin/groups/${group}`, {
      scan_checks_in_all_listings: true,
    });
    expect(saved.status).toBe(200);
    await addListing(api, {
      group_ids: [group],
      max_attendees: 10,
      name: "Programme",
      purchase_only: true,
    });
    // The group and its members have separate primary read windows.
    using clock = new FakeTime();
    clock.tick(60_000);
    using _lag = laggingReplica();
    const single = await check(
      path,
      2,
      "Scanner: Exhibition",
      `data-scan-path="${root}/scan"`,
      `data-scan-search-path="${root}/scan-search"`,
      `data-scan-cache-path="${root}/scan-cache"`,
    );
    expect(single).not.toContain(warning);

    const joined = await api.put(`/api/admin/listings/${night.id}`, {
      active: false,
      group_ids: [group],
      hidden: true,
    });
    expect(joined.status).toBe(200);
    await check(path, 2, "Scanner: Exhibition", warning);

    clock.tick(60_000);
    const changed = await api.put(`/api/admin/groups/${group}`, {
      name: "Gallery",
      scan_checks_in_all_listings: false,
    });
    expect(changed.status).toBe(200);
    const separate = await check(path, 2, "Scanner: Gallery");
    expect(separate).not.toContain(warning);
  });

  it("opens an empty group but refuses an unknown group", async () => {
    const { api, app, check } = await adminReadShop();
    const empty = await addGroup(api, "Empty hall");
    await check(`/admin/groups/${empty}/scanner`, 2, "Scanner: Empty hall");
    expect((await app.get("/admin/groups/999999/scanner")).status).toBe(404);
  });
});

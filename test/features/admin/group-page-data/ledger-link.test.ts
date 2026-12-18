import { assert, assertStringIncludes } from "@std/assert";
import { it } from "@std/testing/bdd";
import { loadGroupOverviewPanel } from "#routes/admin/group-page-data.ts";
import { surfaceCtx } from "#test-utils/admin-surface.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestGroup } from "#test-utils/db-helpers/groups.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { withTestSession } from "#test-utils/session.ts";

describeWithEnv("the group Overview tab's ledger link", { db: true }, () => {
  it("stays off unless the viewer's surface allows opening the ledger", async () => {
    const group = await createTestGroup({ name: "Ledger Group" });
    // A paid member shows the money block the link sits in.
    await createTestListing({
      groupId: group.id,
      maxAttendees: 10,
      unitPrice: 500,
    });
    const ledgerHref = `/admin/ledger?group=${group.id}`;

    // The ledger is owner-only and requires the money feature.
    const [forManager, moneyOff, forOwner] = await withTestSession(() =>
      Promise.all([
        loadGroupOverviewPanel(group, surfaceCtx("manager", false, "money")),
        loadGroupOverviewPanel(group, surfaceCtx("owner", false)),
        loadGroupOverviewPanel(group, surfaceCtx("owner", false, "money")),
      ]),
    );
    assert(!String(forManager).includes(ledgerHref));
    assert(!String(moneyOff).includes(ledgerHref));
    assertStringIncludes(String(forOwner), ledgerHref);
  });
});

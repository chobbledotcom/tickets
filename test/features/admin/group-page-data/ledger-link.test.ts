import { assert, assertStringIncludes } from "@std/assert";
import { it } from "@std/testing/bdd";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestGroup } from "#test-utils/db-helpers/groups.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { adminGet, createTestManagerSession } from "#test-utils/session.ts";
import { disableFeature, enableFeature } from "#test-utils/settings.ts";

describeWithEnv("the group Overview tab's ledger link", { db: true }, () => {
  it("shows the ledger link only to the owner with Money on", async () => {
    const group = await createTestGroup({ name: "Ledger Group" });
    // A paid member shows the money block the link sits in.
    await createTestListing({
      groupId: group.id,
      maxAttendees: 10,
      unitPrice: 500,
    });
    const ledgerHref = `/admin/ledger?group=${group.id}`;

    const path = `/admin/groups/${group.id}`;
    await disableFeature("money");
    const moneyOff = await (await adminGet(path)).text();
    assertStringIncludes(moneyOff, group.name);
    assert(!moneyOff.includes(ledgerHref));

    await enableFeature("money");
    const cookie = await createTestManagerSession();
    const manager = await (await awaitTestRequest(path, { cookie })).text();
    assertStringIncludes(manager, "Ledger Group");
    assert(!manager.includes(ledgerHref));
    assertStringIncludes(await (await adminGet(path)).text(), ledgerHref);
  });
});

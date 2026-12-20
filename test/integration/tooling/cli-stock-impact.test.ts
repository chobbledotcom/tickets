import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { runApi } from "#cli/run.ts";
import { addBooking } from "#test/blackbox/seed.ts";
import { stockRoom } from "#test/blackbox/stock/items.ts";
import {
  addPool,
  linkPoolListing,
  POOLS_PATH,
} from "#test/blackbox/stock/pools.ts";
import { runDeps, testTable } from "#test-utils/cli-table.ts";
import { describeWithEnv } from "#test-utils/db.ts";

describeWithEnv("CLI stock review", { db: true }, () => {
  it("returns the preview and sends the decision with the listing name on delete", async () => {
    const { api, listing } = await stockRoom();
    const pool = await addPool(api, "Cables");
    await linkPoolListing(api, pool.id, listing.id, 3);
    const attendeeId = await addBooking(api, listing, { name: "Band" });
    const detach = (token?: string) =>
      runApi(
        [
          "delete",
          "stock-pools",
          `${pool.id}/listings/${listing.id}`,
          JSON.stringify({ confirm_identifier: "Tent", confirm_impact: token }),
        ],
        runDeps(testTable, api.transport),
      );
    const preview = await detach();
    expect(preview.code).toBe(3);
    const { error } = JSON.parse(preview.err ?? "");
    expect(error).toMatchObject({
      fields: null,
      impact: { code: "impact_confirmation_required" },
      kind: "validation",
      status: 409,
    });
    expect(error.impact.affected_orders).toMatchObject([
      {
        attendee_id: attendeeId,
        changes: [
          { after_required: 0, before_required: 3, resource_name: pool.name },
        ],
      },
    ]);
    const saved = await detach(error.impact.confirm_impact);
    expect(saved.code).toBe(0);
    expect(await api.get(`${POOLS_PATH}/${pool.id}/listings`)).toEqual({
      body: { listings: [] },
      status: 200,
    });
  });
});

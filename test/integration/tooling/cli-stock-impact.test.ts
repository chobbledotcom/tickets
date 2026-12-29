import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { type RunResult, runApi } from "#cli/run.ts";
import { addBooking } from "#test/blackbox/seed.ts";
import { addBulkItem, stockRoom } from "#test/blackbox/stock/items.ts";
import {
  addPool,
  linkPoolListing,
  POOLS_PATH,
} from "#test/blackbox/stock/pools.ts";
import {
  cancelReservation,
  reserveForm,
} from "#test/blackbox/stock/reservations.ts";
import { runDeps, testTable } from "#test-utils/cli-table.ts";
import { describeWithEnv } from "#test-utils/db.ts";

describeWithEnv("CLI stock review", { db: true }, () => {
  it("rejects stale pool assignments and sends the listing name on delete", async () => {
    const room = await stockRoom();
    const { api, app, listing } = room;
    const pool = await addPool(api, "Cables");
    const cable = await addBulkItem(room, { pool_id: pool.id });
    await linkPoolListing(api, pool.id, listing.id, 3);
    const attendeeId = await addBooking(api, listing, { name: "Band" });
    const { fields, path } = await reserveForm(app, attendeeId, cable.sku);
    const savedStock = await app.postRaw(path, { ...fields, quantity: "4" });
    expect(savedStock.status).toBe(302);
    const write = (verb: "update" | "delete", body: object) =>
      runApi(
        [
          verb,
          "stock-pools",
          `${pool.id}/listings/${listing.id}`,
          JSON.stringify(body),
        ],
        runDeps(testTable, api.transport),
      );
    const preview = (
      result: RunResult,
      afterRequired: number,
      beforeAssigned: number,
      afterAssigned: number,
    ): string => {
      expect(result.code).toBe(6);
      const { error } = JSON.parse(result.err ?? "");
      expect(error).toMatchObject({
        fields: null,
        impact: { code: "impact_confirmation_required" },
        kind: "server",
        status: 409,
      });
      expect(error.impact.affected_orders).toMatchObject([
        {
          attendee_id: attendeeId,
          changes: [
            {
              after_assigned: afterAssigned,
              after_required: afterRequired,
              before_assigned: beforeAssigned,
              before_required: 3,
              resource_id: pool.id,
              resource_kind: "pool",
              resource_name: pool.name,
            },
          ],
        },
      ]);
      return error.impact.confirm_impact;
    };
    const increase = { quantity_required: 5 };
    const token = preview(await write("update", increase), 5, 3, 4);
    await cancelReservation(app, attendeeId, cable.sku);
    const stale = await write("update", { ...increase, confirm_impact: token });
    expect(preview(stale, 5, 0, 0)).not.toBe(token);
    const remove = { confirm_identifier: "Tent" };
    const confirm_impact = preview(await write("delete", remove), 0, 0, 0);
    const saved = await write("delete", { ...remove, confirm_impact });
    expect(saved.code).toBe(0);
    expect(await api.get(`${POOLS_PATH}/${pool.id}/listings`)).toEqual({
      body: { listings: [] },
      status: 200,
    });
  });
});

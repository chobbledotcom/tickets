import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { t } from "#i18n";
import { errorOf, stockRoomWithListing } from "#test/blackbox/stock/items.ts";
import {
  addPool,
  linkPoolListing,
  POOLS_PATH,
} from "#test/blackbox/stock/pools.ts";
import { describeWithEnv } from "#test-utils/db.ts";

describeWithEnv("pool links on listing deletion", { db: true }, () => {
  it("protects only the linked listing when Warehouse is off, even for an empty pool", async () => {
    const { api, app, listing, secondListing } =
      await stockRoomWithListing("Spare");
    const pool = await addPool(api, "Canvas");
    const link = await linkPoolListing(api, pool.id, listing.id);
    expect(link.status).toBe(201);
    const feature = "/admin/features/warehouse";
    await app.submit(feature, { enabled: "false" });
    expect(await api.statusOf("GET", POOLS_PATH)).toBe(403);

    const page = await app.get(`/admin/listing/${listing.id}/delete`);
    const refusal = t("error.listing_has_stock");
    expect(page.html).toContain(refusal);
    const remove = (id: number, name: string) =>
      api.del(`/api/admin/listings/${id}`, { confirm_identifier: name });
    expect(errorOf(await remove(listing.id, "Tent"))).toEqual([409, refusal]);
    expect((await remove(secondListing.id, "Spare")).status).toBe(200);

    await app.submit(feature, { enabled: "true" });
    const detached = await api.del(
      `${POOLS_PATH}/${pool.id}/listings/${listing.id}`,
      { confirm_identifier: "Tent" },
    );
    expect(detached.status).toBe(200);
    expect((await remove(listing.id, "Tent")).status).toBe(200);
  });
});

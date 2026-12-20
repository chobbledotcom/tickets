import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { t } from "#i18n";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import {
  errorOn,
  expectAbsentAll,
  recordPanel,
  tableRows,
} from "#test/blackbox/record-pages.ts";
import {
  followTo,
  formToken,
  READ_ONLY_ENV,
  toggleFeature,
} from "#test/blackbox/settings.ts";
import {
  addBulkItem,
  moveItem,
  stockRoom,
  stockRoomWithListing,
} from "#test/blackbox/stock/items.ts";
import {
  addPool,
  linkPoolListing,
  POOLS_LIST,
  POOLS_PATH,
} from "#test/blackbox/stock/pools.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import { createTestManagerSession } from "#test-utils/session.ts";

const paths = (poolId: number, listingId: number) => {
  const pool = `${POOLS_LIST}/${poolId}`;
  const listing = `/admin/listing/${listingId}`;
  return {
    attachListing: `${pool}/listings`,
    attachPool: `${listing}/stock/pools`,
    detach: `${pool}/listings/${listingId}/detach`,
    listing,
    pool,
    stock: `${listing}/stock`,
  };
};

describeWithEnv("pool and listing pages", { db: true }, () => {
  it("lets a manager link an empty pool and detach the listing on the pool page", async () => {
    const { api, app, secondListing } = await stockRoomWithListing("Weekend");
    const pool = await addPool(api, "Shelters");
    const path = paths(pool.id, secondListing.id);
    const manager = createApp(inProcess, await createTestManagerSession());
    const before = await manager.get(path.pool);
    expectIncludesAll(before.html, [t("stock.listings.none"), "Weekend"]);
    const attach = await manager.submitPage(before, path.attachListing, {
      listingId: String(secondListing.id),
      quantityRequired: "6",
    });
    const after = await followTo(
      manager,
      attach,
      path.pool,
      t("stock.item.success.listing_attached"),
    );
    const panel = recordPanel(after, t("stock.listings.heading"));
    expect(tableRows(panel)).toEqual([["Weekend", "6", "Detach"]]);
    const quantity = panel.querySelector('input[name="quantityRequired"]');
    expect(quantity?.getAttribute("max")).toBe("1000");
    const stock = await manager.get(path.stock);
    const pools = recordPanel(stock, t("stock.listing_stock.pools_heading"));
    expect(tableRows(pools)).toEqual([[pool.name, "6", "0", "0", "Detach"]]);
    const duplicate = await manager.submitPage(before, path.attachListing, {
      listingId: String(secondListing.id),
      quantityRequired: "1",
    });
    await followTo(
      manager,
      duplicate,
      path.pool,
      t("stock.pool.error.listing_already_attached"),
      "error",
      409,
    );
    expect(after.html).toContain(`href="${path.listing}"`);
    expect(panel.querySelectorAll("option").length).toBe(2);
    expect(
      panel.querySelector(`option[value="${secondListing.id}"]`),
    ).toBeNull();
    const blocked = await app.get(`${path.pool}/delete`);
    expect(errorOn(blocked)).toBe(t("stock.pool.error.pool_in_use"));
    expect(blocked.html).not.toContain('name="confirmIdentifier"');
    const detached = await followTo(
      manager,
      await manager.submitPage(after, path.detach),
      path.pool,
      t("stock.item.success.listing_detached"),
    );
    expectIncludesAll(detached.html, [t("stock.listings.none"), "Weekend"]);
    expect((await app.get(`${path.pool}/delete`)).html).toContain(
      'name="confirmIdentifier"',
    );
  });

  it("shows needed and supply counts separately and returns to Stock after both writes", async () => {
    const room = await stockRoom();
    const { api, app, listing } = room;
    const pool = await addPool(api, "Stage cables");
    const path = paths(pool.id, listing.id);
    await addBulkItem(room, { pool_id: pool.id, quantity: 15 });
    const damaged = await addBulkItem(room, {
      pool_id: pool.id,
      quantity: 4,
      sku: "DAMAGED",
    });
    await moveItem(api, damaged.id, "report_damaged", damaged.revision);
    const before = await app.get(path.stock);
    expectIncludesAll(before.html, [
      t("stock.listing_stock.pools_none"),
      pool.name,
    ]);
    const attach = await app.submitPage(before, path.attachPool, {
      poolId: String(pool.id),
      quantityRequired: "3",
    });
    const linked = await followTo(
      app,
      attach,
      path.stock,
      t("stock.listing_stock.pool_attached"),
    );
    const panel = recordPanel(linked, t("stock.listing_stock.pools_heading"));
    expect(tableRows(panel)).toEqual([[pool.name, "3", "15", "4", "Detach"]]);
    expectIncludesAll(linked.html, [
      `href="${path.pool}"`,
      t("stock.listing_stock.none"),
      `action="${path.stock}"`,
    ]);
    expect(linked.html).not.toContain(`action="${path.attachPool}"`);
    const detached = await followTo(
      app,
      await app.submitPage(linked, path.detach),
      path.stock,
      t("stock.listing_stock.pool_detached"),
    );
    expectIncludesAll(detached.html, [
      t("stock.listing_stock.pools_none"),
      `action="${path.attachPool}"`,
      pool.name,
    ]);
  });

  it("returns a bad quantity or a lost pool choice to the listing", async () => {
    const { api, app, listing } = await stockRoom();
    const pool = await addPool(api, "Tents");
    const path = paths(pool.id, listing.id);
    const page = await app.get(path.stock);
    const refuse = async (
      poolId: string,
      quantityRequired: string,
      key: string,
    ) => {
      const post = await app.submitPage(page, path.attachPool, {
        poolId,
        quantityRequired,
      });
      await followTo(app, post, path.stock, t(key), "error");
    };
    await refuse("", "1", "stock.item.error.pool_missing");
    await refuse(String(pool.id), "0", "stock.kit.quantity_invalid");
    await refuse(String(pool.id), "1001", "stock.kit.quantity_invalid");
    const removed = await api.del(`${POOLS_PATH}/${pool.id}`, {
      confirm_identifier: pool.name,
    });
    expect(removed.status).toBe(200);
    await refuse(String(pool.id), "2", "stock.item.error.pool_missing");
  });

  it("keeps only linked listings visible on the read-only pool page", async () => {
    const { api, app, listing } = await stockRoomWithListing("Other hire");
    const pool = await addPool(api, "Camp beds");
    await linkPoolListing(api, pool.id, listing.id, 8);
    const path = paths(pool.id, listing.id);
    using _readOnly = withEnv(READ_ONLY_ENV);
    const page = await app.get(path.pool);
    expect(tableRows(recordPanel(page, t("stock.listings.heading")))).toEqual([
      ["Tent", "8"],
    ]);
    expect(page.html).toContain(`href="${path.listing}"`);
    expectAbsentAll(page.html, ["Other hire", path.attachListing, path.detach]);
    const target = await app.get(path.listing);
    expect(target.status).toBe(200);
    expect(target.html).not.toContain(`href="${path.stock}"`);
  });

  it("refuses all three form addresses when Warehouse is off", async () => {
    const { api, app, listing } = await stockRoom();
    const pool = await addPool(api, "Lamps");
    const path = paths(pool.id, listing.id);
    const csrfToken = await formToken(app);
    await toggleFeature(app, csrfToken, "warehouse", false);
    for (const action of [path.attachPool, path.attachListing, path.detach]) {
      const answer = await app.postRaw(action, {
        csrfToken,
        listingId: String(listing.id),
        poolId: String(pool.id),
        quantityRequired: "1",
      });
      expect(answer.status).toBe(404);
    }
  });
});

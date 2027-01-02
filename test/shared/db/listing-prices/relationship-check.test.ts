import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { withTransaction } from "#db/client.ts";
import { listingChildren } from "#db/listing-parents.ts";
import {
  listingDayPricesPart,
  writeListingDayCounts,
} from "#db/listing-prices.ts";
import { t } from "#i18n";
import { describeWithEnv } from "#test-utils/db.ts";
import { standardParentWithDailyChildEdge } from "#test-utils/listing-parents/helpers.ts";
import { readTestPart } from "#test-utils/record-queries.ts";

const getListingDayPrices = (listingId: number) =>
  readTestPart(listingDayPricesPart(listingId));

describeWithEnv("listing day-price relationship check", { db: true }, () => {
  it("rolls back prices when an incoming edge is no longer valid", async () => {
    const { child } = await standardParentWithDailyChildEdge();

    await expect(
      withTransaction((tx) => writeListingDayCounts(tx, child.id, { 2: 900 })),
    ).rejects.toThrow(
      t("listings_table.children_err_child_daily", { name: child.name }),
    );
    expect(await getListingDayPrices(child.id)).toEqual({});
  });

  it("finishes relationship changes before checking final edges", async () => {
    const { parent } = await standardParentWithDailyChildEdge();

    await withTransaction((tx) =>
      writeListingDayCounts(tx, parent.id, { 2: 900 }, () =>
        listingChildren.setIdsTx(tx, parent.id, []),
      ),
    );

    expect(await getListingDayPrices(parent.id)).toEqual({ 2: 900 });
    expect(await listingChildren.getIds(parent.id)).toEqual([]);
  });
});

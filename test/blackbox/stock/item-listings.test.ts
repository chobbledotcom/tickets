/**
 * Stock item to listing links over both the admin pages and the JSON API:
 * many-to-many sharing across listings with per-listing quantities, unit vs
 * bulk rules, retirement guards, listing delete guards, and concurrency.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { t } from "#i18n";
import {
  STOCK_ITEM_LISTING_FAILURE_STATUS,
  type StockItemListingFailure,
} from "#shared/stock/item-listings.ts";
import { listRows } from "#test/blackbox/record-pages.ts";
import { addListing } from "#test/blackbox/seed.ts";
import {
  addBulkItem,
  addItem,
  addRetiredItem,
  changeItem,
  errorOf,
  itemBody,
  itemRefusal,
  LIST,
  moveItem,
  PATH,
  stockRoom,
  stockRoomWithListing,
} from "#test/blackbox/stock/items.ts";
import { activityMessages } from "#test-utils/activity-log.ts";
import { describeWithEnv } from "#test-utils/db.ts";

type ListingLinkRefusalKey = Exclude<StockItemListingFailure, "notFound">;

const linkRefusal = (key: ListingLinkRefusalKey): [number, string] => [
  STOCK_ITEM_LISTING_FAILURE_STATUS[key],
  t(`stock.item.error.${key}`),
];

describeWithEnv("blackbox > stock item listing links", { db: true }, () => {
  it("links one bulk stock item to multiple listings with different quantities, updates, and detaches", async () => {
    const room = await stockRoom();
    const festival = await addListing(room.api, {
      max_attendees: 10,
      name: "Festival Hire",
    });
    const cables = await addBulkItem(room);

    const path = `${PATH}/${cables.id}/listings`;
    const refused = await room.api.post(path, {
      listing_id: room.listing.id,
      quantity_required: 10_001,
    });
    expect(refused.status).toBe(400);
    const first = await room.api.post(path, {
      listing_id: room.listing.id,
      quantity_required: 10_000,
    });
    expect(first.status).toBe(201);
    expect(first.body).toEqual({
      listing: {
        listing_id: room.listing.id,
        quantity_required: 10_000,
        stock_item_id: cables.id,
      },
    });

    // Attach the same item to a second listing with a different quantity.
    const second = await room.api.post(`${PATH}/${cables.id}/listings`, {
      listing_id: festival.id,
      quantity_required: 4,
    });
    expect(second.status).toBe(201);

    // Duplicate link is refused.
    const duplicate = await room.api.post(`${PATH}/${cables.id}/listings`, {
      listing_id: festival.id,
      quantity_required: 1,
    });
    expect(errorOf(duplicate)).toEqual(linkRefusal("listing_already_attached"));

    const tooMany = await room.api.put(`${path}/${room.listing.id}`, {
      quantity_required: 10_001,
    });
    expect(tooMany.status).toBe(400);

    // GET lists all linked listings sorted by listing_id.
    const listed = await room.api.get(`${PATH}/${cables.id}/listings`);
    expect(listed.status).toBe(200);
    expect(listed.body).toEqual({
      listings: [
        {
          listing_id: room.listing.id,
          quantity_required: 10_000,
          stock_item_id: cables.id,
        },
        {
          listing_id: festival.id,
          quantity_required: 4,
          stock_item_id: cables.id,
        },
      ],
    });

    // Stock list shows both listing names joined by comma.
    expect(await listRows(room.app, LIST)).toEqual([
      [
        "CBL-XLR",
        "XLR Cables",
        "B1",
        "Available",
        "12",
        "Accessory",
        "No kit",
        "Tent, Festival Hire",
      ],
    ]);

    // Update quantity_required in place.
    const updated = await room.api.put(
      `${PATH}/${cables.id}/listings/${festival.id}`,
      { quantity_required: 3 },
    );
    expect(updated.status).toBe(200);
    expect(updated.body).toEqual({
      listing: {
        listing_id: festival.id,
        quantity_required: 3,
        stock_item_id: cables.id,
      },
    });

    // Switching bulk item to unit is refused while any listing requires > 1.
    const bulkToUnit = await changeItem(room.api, cables.id, {
      quantity: 1,
      revision: cables.revision,
      tracking_mode: "unit",
    });
    expect(errorOf(bulkToUnit)).toEqual(itemRefusal("listing_quantity_unit"));

    // Detaching requires confirming the listing's current name.
    const linkPath = `${PATH}/${cables.id}/listings/${festival.id}`;
    const detach = (body: Record<string, unknown>) =>
      room.api.del(linkPath, body);
    for (const bad of [{}, { confirm_identifier: cables.name }]) {
      expect((await detach(bad)).status).toBe(400);
    }
    const detached = await detach({ confirm_identifier: "Festival Hire" });
    expect(detached.status).toBe(200);
    expect(detached.body).toEqual({ status: "ok" });

    // Lowering the remaining link to 1 lets the item switch to unit mode.
    expect(
      (
        await room.api.put(`${PATH}/${cables.id}/listings/${room.listing.id}`, {
          quantity_required: 1,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await changeItem(room.api, cables.id, {
          quantity: 1,
          revision: cables.revision,
          tracking_mode: "unit",
        })
      ).status,
    ).toBe(200);

    // Activity log records attach, update, and detach.
    const logs = (await activityMessages()).filter((msg) =>
      msg.includes("listing 'Festival Hire'"),
    );
    expect(logs).toEqual([
      "Stock item 'XLR Cables' detached listing 'Festival Hire'",
      "Stock item 'XLR Cables' updated listing 'Festival Hire'",
      "Stock item 'XLR Cables' attached listing 'Festival Hire'",
    ]);
  });

  it("enforces unit quantity, retirement, missing record, and safe-integer rules", async () => {
    const room = await stockRoom();
    const unit = await addItem(
      room.api,
      itemBody(room, { name: "PA Speaker", sku: "PA-01" }),
    );
    const retired = await addRetiredItem(
      room.api,
      itemBody(room, { name: "Old PA", sku: "PA-OLD" }),
    );

    // Unit item refuses quantity_required > 1 on attach and update.
    expect(
      errorOf(
        await room.api.post(`${PATH}/${unit.id}/listings`, {
          listing_id: room.listing.id,
          quantity_required: 2,
        }),
      ),
    ).toEqual(linkRefusal("listing_quantity_unit"));

    expect(
      (
        await room.api.post(`${PATH}/${unit.id}/listings`, {
          listing_id: room.listing.id,
        })
      ).status,
    ).toBe(201);

    expect(
      errorOf(
        await room.api.put(`${PATH}/${unit.id}/listings/${room.listing.id}`, {
          quantity_required: 2,
        }),
      ),
    ).toEqual(linkRefusal("listing_quantity_unit"));

    // Retiring an item with listing links is refused.
    expect(
      errorOf(await moveItem(room.api, unit.id, "retire", unit.revision)),
    ).toEqual(itemRefusal("has_listing_links"));

    // Attaching a listing to a retired item is refused.
    expect(
      errorOf(
        await room.api.post(`${PATH}/${retired.id}/listings`, {
          listing_id: room.listing.id,
        }),
      ),
    ).toEqual(linkRefusal("item_retired"));

    // Missing listing is 400; missing item or link is 404 (404 before 400 on body).
    expect(
      errorOf(
        await room.api.post(`${PATH}/${unit.id}/listings`, {
          listing_id: 99_999,
        }),
      ),
    ).toEqual(linkRefusal("listing_missing"));
    const missingItem = `${PATH}/99999/listings`;
    expect((await room.api.get(missingItem)).status).toBe(404);
    for (const id of [0, room.listing.id]) {
      const attach = await room.api.post(missingItem, { listing_id: id });
      expect(errorOf(attach)).toEqual([404, "Item not found"]);
    }
    const missingParentLink = `${missingItem}/${room.listing.id}`;
    const badUpdate = await room.api.put(missingParentLink, {
      quantity_required: 0,
    });
    expect(errorOf(badUpdate)).toEqual([404, "Item not found"]);
    for (const [link, message] of [
      [missingParentLink, "Item not found"],
      [`${PATH}/${unit.id}/listings/99999`, "Link not found"],
      [`${PATH}/${retired.id}/listings/${room.listing.id}`, "Link not found"],
    ] as const) {
      const update = await room.api.put(link, { quantity_required: 1 });
      expect(errorOf(update)).toEqual([404, message]);
      const detach = await room.api.del(link, {
        confirm_identifier: "Tent",
      });
      expect(errorOf(detach)).toEqual([404, message]);
    }

    // Non-positive and unsafe integers return 400 on existing items.
    for (const invalid of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(
        (
          await room.api.post(`${PATH}/${unit.id}/listings`, {
            listing_id: room.listing.id,
            quantity_required: invalid,
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await room.api.put(`${PATH}/${unit.id}/listings/${room.listing.id}`, {
            quantity_required: invalid,
          })
        ).status,
      ).toBe(400);
    }

    // After detaching the listing link, retirement succeeds.
    await room.api.del(`${PATH}/${unit.id}/listings/${room.listing.id}`, {
      confirm_identifier: "Tent",
    });
    expect(
      (await moveItem(room.api, unit.id, "retire", unit.revision)).status,
    ).toBe(200);
  });

  it("handles concurrent duplicate listing links cleanly", async () => {
    const room = await stockRoom();
    const tent = await addItem(room.api, itemBody(room));
    const results = await Promise.all([
      room.api.post(`${PATH}/${tent.id}/listings`, {
        listing_id: room.listing.id,
      }),
      room.api.post(`${PATH}/${tent.id}/listings`, {
        listing_id: room.listing.id,
      }),
    ]);
    expect(results.map((r) => r.status).toSorted()).toEqual([201, 409]);
  });

  it("links and detaches listings through the HTML item page and hides form when all linked or retired", async () => {
    const room = await stockRoomWithListing("Festival Tent");
    const { secondListing } = room;
    const cables = await addBulkItem(room, { quantity: 10, sku: "CBL-01" });

    const itemUrl = `${LIST}/${cables.id}`;
    const initial = await room.app.get(itemUrl);
    expect(initial.html).toContain(t("stock.listings.none"));

    // Invalid quantity redirects with error flash.
    const badQty = await room.app.submitPage(initial, `${itemUrl}/listings`, {
      listingId: String(room.listing.id),
      quantityRequired: "10001",
    });
    expect(badQty.status).toBe(302);
    expect((await room.app.get(badQty.location ?? "")).html).toContain(
      t("stock.kit.quantity_invalid"),
    );

    // Blank listing id redirects with missing listing error.
    const noListing = await room.app.submitPage(
      initial,
      `${itemUrl}/listings`,
      { listingId: "", quantityRequired: "1" },
    );
    expect(noListing.status).toBe(302);
    expect((await room.app.get(noListing.location ?? "")).html).toContain(
      t("stock.item.error.listing_missing"),
    );

    // Attach first listing with blank quantity (defaults to 1).
    const first = await room.app.submitPage(initial, `${itemUrl}/listings`, {
      listingId: String(room.listing.id),
      quantityRequired: "",
    });
    expect(first.status).toBe(302);
    const afterFirst = await room.app.get(first.location ?? "");
    expect(afterFirst.html).toContain(t("stock.item.success.listing_attached"));
    expect(afterFirst.html).toContain(`/admin/listing/${room.listing.id}`);

    // Duplicate attach via direct POST redirects with error.
    const dup = await room.app.submitPage(initial, `${itemUrl}/listings`, {
      listingId: String(room.listing.id),
      quantityRequired: "1",
    });
    expect(dup.status).toBe(302);
    expect((await room.app.get(dup.location ?? "")).html).toContain(
      t("stock.item.error.listing_already_attached"),
    );

    // Attach second listing with quantity 3; once all listings are linked, attach form hides.
    const second = await room.app.submitPage(
      afterFirst,
      `${itemUrl}/listings`,
      { listingId: String(secondListing.id), quantityRequired: "3" },
    );
    expect(second.status).toBe(302);
    const afterSecond = await room.app.get(second.location ?? "");
    expect(afterSecond.html).not.toContain(`action="${itemUrl}/listings"`);

    // Detach second listing; form reappears.
    const detachAction = `${itemUrl}/listings/${secondListing.id}/detach`;
    const detached = await room.app.submitPage(afterSecond, detachAction);
    expect(detached.status).toBe(302);
    const afterDetach = await room.app.get(detached.location ?? "");
    expect(afterDetach.html).toContain(
      t("stock.item.success.listing_detached"),
    );
    expect(afterDetach.html).toContain(`action="${itemUrl}/listings"`);

    // Detaching an already-detached link returns 404.
    const missingDetach = await room.app.submitPage(afterSecond, detachAction);
    expect(missingDetach.status).toBe(404);

    // Retired item hides the attach listing form even while listings exist.
    const retired = await addRetiredItem(
      room.api,
      itemBody(room, { name: "Retired Unit", sku: "RET-01" }),
    );
    const retiredPage = await room.app.get(`${LIST}/${retired.id}`);
    expect(retiredPage.html).not.toContain(
      `action="${LIST}/${retired.id}/listings"`,
    );
  });
});

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { t } from "#i18n";
import { csrfTokenOrNull } from "#scripts/preview/site-client.ts";
import { listRows } from "#test/blackbox/record-pages.ts";
import { addListing, openApi } from "#test/blackbox/seed.ts";
import { loggedIn } from "#test/blackbox/settings.ts";
import {
  addBulkItem,
  addItem,
  addRetiredItem,
  itemBody,
  LIST,
  moveItem,
  PATH,
  stockRoom,
} from "#test/blackbox/stock-items.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";

describeWithEnv("blackbox > listing Stock tab", { db: true }, () => {
  it("hides the Stock tab and returns 404 when the warehouse feature is off", async () => {
    const app = await loggedIn();
    const api = await openApi(app);
    const listing = await addListing(api, { max_attendees: 5, name: "Tent" });
    const stockTabUrl = `/admin/listing/${listing.id}/stock`;
    const overview = await app.get(`/admin/listing/${listing.id}`);
    expect(overview.html).not.toContain(stockTabUrl);
    expect((await app.get(stockTabUrl)).status).toBe(404);

    // Direct POST with a valid CSRF token is also refused while warehouse is off.
    const editPage = await app.get(`/admin/listing/${listing.id}/edit`);
    const csrfToken = csrfTokenOrNull(editPage.html) ?? "";
    expect(csrfToken).not.toBe("");
    const posted = await app.target(
      new Request(`http://localhost${stockTabUrl}`, {
        body: new URLSearchParams({
          csrfToken,
          quantityRequired: "1",
          stockItemId: "1",
        }),
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          cookie: app.cookieHeader(),
          origin: "http://localhost",
        },
        method: "POST",
      }),
    );
    expect(posted.status).toBe(404);
  });

  it("keeps the listing open when another operator deletes the selected stock item", async () => {
    const room = await stockRoom();
    const item = await addItem(room.api, itemBody(room));
    const path = `/admin/listing/${room.listing.id}/stock`;
    const page = await room.app.get(path);
    expect(page.html).toContain(`${item.sku} — ${item.name}`);
    const submit = () =>
      room.app.submitPage(page, path, { stockItemId: String(item.id) });

    await moveItem(room.api, item.id, "retire", item.revision);
    // single-assignment-ignore: the API client sends a DELETE request
    const removed = await room.api.delete(`${PATH}/${item.id}`, {
      confirm_identifier: item.name,
    });
    expect(removed.status).toBe(200);
    const refused = await submit();
    expect(refused.status).toBe(302);
    expect(refused.location).toContain(path);
    const notice = await room.app.get(refused.location ?? "");
    expect(notice.status).toBe(200);
    expect(notice.html).toContain(t("stock.listing_stock.item_missing"));

    // single-assignment-ignore: the API client sends a DELETE request
    await room.api.delete(`/api/admin/listings/${room.listing.id}`, {
      confirm_identifier: "Tent",
    });
    expect((await submit()).status).toBe(404);
  });

  it("links and detaches stock items from the listing Stock tab", async () => {
    const room = await stockRoom();
    const tent = await addItem(
      room.api,
      itemBody(room, { name: "Bell Tent", sku: "TENT-01" }),
    );
    const cables = await addBulkItem(room, {
      name: "Stage Cables",
      quantity: 10,
      sku: "CBL-01",
    });
    const retired = await addRetiredItem(
      room.api,
      itemBody(room, { name: "Retired Amp", sku: "RET-01" }),
    );

    const stockTabUrl = `/admin/listing/${room.listing.id}/stock`;
    const overview = await room.app.get(`/admin/listing/${room.listing.id}`);
    expect(overview.html).toContain(`href="${stockTabUrl}"`);

    const initial = await room.app.get(stockTabUrl);
    expect(initial.status).toBe(200);
    expectIncludesAll(initial.html, [
      t("stock.listing_stock.heading"),
      t("stock.listing_stock.none"),
      "TENT-01 — Bell Tent",
      "CBL-01 — Stage Cables",
    ]);
    // Retired items are excluded from the attach dropdown.
    expect(initial.html).not.toContain("RET-01");

    // Blank stock item id redirects back with missing-item error.
    const blank = await room.app.submitPage(initial, stockTabUrl, {
      quantityRequired: "1",
      stockItemId: "",
    });
    expect(blank.status).toBe(302);
    expect(blank.location).toContain(stockTabUrl);
    expect((await room.app.get(blank.location ?? "")).html).toContain(
      t("stock.listing_stock.item_missing"),
    );

    // Invalid quantity redirects back with quantity error.
    const badQty = await room.app.submitPage(initial, stockTabUrl, {
      quantityRequired: "0",
      stockItemId: String(cables.id),
    });
    expect(badQty.status).toBe(302);
    expect((await room.app.get(badQty.location ?? "")).html).toContain(
      t("stock.kit.quantity_invalid"),
    );

    // Unit item with quantity > 1 is refused and returns to the Stock tab.
    const unitQty = await room.app.submitPage(initial, stockTabUrl, {
      quantityRequired: "2",
      stockItemId: String(tent.id),
    });
    expect(unitQty.status).toBe(302);
    expect(unitQty.location).toContain(stockTabUrl);
    expect((await room.app.get(unitQty.location ?? "")).html).toContain(
      t("stock.item.error.listing_quantity_unit"),
    );

    // Link both items from the listing Stock tab; once all non-retired items
    // are linked, the attach form hides.
    const linkedFirst = await room.app.submitPage(initial, stockTabUrl, {
      quantityRequired: "3",
      stockItemId: String(cables.id),
    });
    expect(linkedFirst.status).toBe(302);
    expect(linkedFirst.location).toContain(stockTabUrl);
    const afterFirst = await room.app.get(linkedFirst.location ?? "");
    expectIncludesAll(afterFirst.html, [
      t("stock.listing_stock.attached"),
      "CBL-01",
      `${LIST}/${cables.id}`,
      "Stage Cables",
    ]);

    const linkedSecond = await room.app.submitPage(afterFirst, stockTabUrl, {
      quantityRequired: "1",
      stockItemId: String(tent.id),
    });
    expect(linkedSecond.status).toBe(302);
    const afterSecond = await room.app.get(linkedSecond.location ?? "");
    const rows = await listRows(room.app, stockTabUrl);
    expect(rows.map((row) => row.slice(0, 5))).toEqual([
      ["TENT-01", "Bell Tent", "Available", "B1", "1"],
      ["CBL-01", "Stage Cables", "Available", "B1", "3"],
    ]);
    expect(afterSecond.html).not.toContain(`action="${stockTabUrl}"`);

    // Attempting to attach a retired item directly is refused.
    const retiredPost = await room.app.submitPage(initial, stockTabUrl, {
      quantityRequired: "1",
      stockItemId: String(retired.id),
    });
    expect(retiredPost.status).toBe(302);
    expect((await room.app.get(retiredPost.location ?? "")).html).toContain(
      t("stock.item.error.item_retired"),
    );

    // Detaching from the listing Stock tab redirects back to the Stock tab
    // and reveals the attach form again.
    const detachAction = `${LIST}/${cables.id}/listings/${room.listing.id}/detach`;
    const detached = await room.app.submitPage(afterSecond, detachAction);
    expect(detached.status).toBe(302);
    expect(detached.location).toContain(stockTabUrl);
    const afterDetach = await room.app.get(detached.location ?? "");
    expectIncludesAll(afterDetach.html, [
      t("stock.item.success.listing_detached"),
      `action="${stockTabUrl}"`,
      "CBL-01 — Stage Cables",
    ]);
  });
});

/**
 * Black-box integration tests for location capacity meters, listing stock
 * totals, and declarative stock filtering across HTML and JSON API surfaces.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import { StockItemSummarySchema } from "#shared/stock/wire.ts";
import {
  addBulkItem,
  addItem,
  itemBody,
  moveItem,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import {
  addLocation,
  listed,
  moveLocation,
  savedRow,
} from "#test/blackbox/stock/locations.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";

describeWithEnv(
  "blackbox > stock calculators and filters",
  { db: true },
  () => {
    it("rounds once for the shelf and its bin, with packed space separate", async () => {
      const room = await stockRoom();
      const shelf = await addLocation(room.api, ["shelf", "S"], {
        max_volume_cm3: 1,
        max_weight_g: 3,
      });
      const bin = await addLocation(room.api, ["bin", "B", shelf.path]);
      const size = { height_mm: 5, length_mm: 5, weight_g: 1, width_mm: 5 };
      const box = await addItem(
        room.api,
        itemBody(room, { ...size, location_id: bin.id }),
      );
      const clips = await addBulkItem(room, {
        ...size,
        location_id: bin.id,
        quantity: 2,
      });
      const link = await room.api.post(
        `/api/admin/stock-items/${box.id}/accessories`,
        { accessory_item_id: clips.id, packed_inside_parent: true },
      );
      expect(link.status).toBe(201);
      await addItem(
        room.api,
        itemBody(room, { ...size, location_id: shelf.id, sku: "TAG" }),
      );
      const rows = await listed(room.api);
      const parent = rows.find((row) => row.id === shelf.id);
      expect(parent?.capacity).toMatchObject({
        footprint_cm2: { packed_inside: 1, total: 1 },
        item_count: 3,
        total_quantity: 4,
        volume_cm3: { overloaded: false, packed_inside: 1, used: 1 },
        weight_g: { overloaded: true, remaining: -1, used: 4 },
      });
      const detail = await room.api.get(
        `/api/admin/stock-locations/${shelf.id}`,
      );
      expect(savedRow(detail)).toEqual(parent);
      const items = await room.api.get(
        `/api/admin/stock-items?location_id=${shelf.id}`,
      );
      expect(items.body).toMatchObject({
        summary: {
          volume_cm3: { packed_inside: 1, total: 1 },
          weight_g: { total: 4 },
        },
      });
    });

    it("returns safe totals for a large bulk load and still warns about the limit", async () => {
      const room = await stockRoom();
      const bin = await addLocation(room.api, ["bin", "Large"], {
        max_weight_g: 1,
      });
      await addBulkItem(room, {
        height_mm: 100_000,
        length_mm: 100_000,
        location_id: bin.id,
        quantity: 1_000_000,
        weight_g: 1_000_000_000,
        width_mm: 100_000,
      });
      const max = Number.MAX_SAFE_INTEGER;
      const rows = await listed(room.api);
      expect(rows.find((row) => row.id === bin.id)?.capacity).toMatchObject({
        footprint_cm2: { total: 100_000_000_000_000 },
        volume_cm3: { used: max },
        weight_g: {
          overloaded: true,
          percent: max,
          remaining: -999_999_999_999_999,
          used: 1_000_000_000_000_000,
        },
      });
    });

    it("computes location capacity meters, listing stock totals, and declarative filters with HTML/API parity", async () => {
      const room = await stockRoom();
      await room.app.submit("/admin/features/attributes", { enabled: "true" });

      // Nested locations: site -> shelf (max 20kg, inner dims) + bin (max 5kg, overloaded).
      const site = await addLocation(room.api, ["site", "WH1"]);
      const shelf = await addLocation(room.api, ["shelf", "S01", site.path], {
        inner_height_mm: 500,
        inner_length_mm: 1000,
        inner_width_mm: 400,
        max_weight_g: 20_000,
        name: "Main Shelf",
      });
      const bin = await addLocation(room.api, ["bin", "B01", shelf.path], {
        max_volume_cm3: 5000,
        max_weight_g: 5000,
        name: "Heavy Bin",
      });
      await addLocation(room.api, ["bin", "B02", site.path], {
        max_weight_g: 0,
        name: "Zero Limit Bin",
      });
      await addItem(
        room.api,
        itemBody(room, {
          name: "Mystery Box",
          sku: "UNM-1",
          weight_g: null,
        }),
      );

      // Listing & stock attribute.
      const listing = await room.api.post("/api/admin/listings", {
        max_attendees: 10,
        name: "Festival Rig",
      });
      const listingId = (listing.body as { listing: { id: number } }).listing
        .id;
      const attrRes = await room.api.post("/api/admin/attributes", {
        name: "Power",
        scope: "stock",
      });
      const attrId = (attrRes.body as { attribute: { id: number } }).attribute
        .id;
      const optRes = await room.api.post(
        `/api/admin/attributes/${attrId}/options`,
        { text: "Mains" },
      );
      const firstOpt = (
        optRes.body as { attribute: { options: { id: number }[] } }
      ).attribute.options[0];
      if (firstOpt === undefined) throw new Error("Expected created option");
      const optId = firstOpt.id;

      // Items:
      // 1. Measured primary on shelf with Mains attribute & linked to Festival Rig
      const amp = await addItem(
        room.api,
        itemBody(room, {
          attribute_option_ids: [optId],
          height_mm: 200,
          length_mm: 500,
          location_id: shelf.id,
          name: "Power Amp",
          sku: "AMP-1",
          weight_g: 8000,
          width_mm: 400,
        }),
      );
      // 2. Heavy bulk accessory in bin (2 * 3000g = 6000g > 5000g -> overloads bin)
      const cables = await addItem(
        room.api,
        itemBody(room, {
          height_mm: 100,
          item_kind: "accessory",
          length_mm: 200,
          location_id: bin.id,
          name: "Heavy Cables",
          quantity: 2,
          sku: "CBL-H",
          tracking_mode: "bulk",
          weight_g: 3000,
          width_mm: 200,
        }),
      );
      // 3. Unmeasured checked-out item on shelf (does NOT count toward shelf capacity)
      const away = await addItem(
        room.api,
        itemBody(room, {
          location_id: shelf.id,
          name: "Loaned Mic",
          sku: "LOAN-1",
          weight_g: null,
        }),
      );
      await moveItem(room.api, away.id, "check_out", away.revision);

      // Link amp to listing & attach cables as required accessory of amp.
      expect(
        (
          await room.api.post(`/api/admin/stock-items/${amp.id}/listings`, {
            listing_id: listingId,
            quantity_required: 1,
          })
        ).status,
      ).toBe(201);
      expect(
        (
          await room.api.post(`/api/admin/stock-items/${amp.id}/accessories`, {
            accessory_item_id: cables.id,
            quantity_required: 2,
            required_in_kit: true,
          })
        ).status,
      ).toBe(201);

      // Verify location capacities on API list, detail, and transition.
      const locations = await listed(room.api);
      const shelfRow = locations.find((l) => l.id === shelf.id);
      const binRow = locations.find((l) => l.id === bin.id);
      expect(shelfRow?.capacity.weight_g).toEqual({
        max: 20_000,
        measured_items: 2,
        overloaded: false,
        percent: 70,
        remaining: 6000,
        unmeasured_items: 0,
        used: 14_000,
      });
      expect(binRow?.capacity.weight_g).toEqual({
        max: 5000,
        measured_items: 1,
        overloaded: true,
        percent: 120,
        remaining: -1000,
        unmeasured_items: 0,
        used: 6000,
      });
      const movedBin = await moveLocation(
        room.api,
        bin.id,
        "mark_full",
        bin.revision,
      );
      expect(movedBin.status).toBe(200);
      expect(savedRow(movedBin).capacity.weight_g.overloaded).toBe(true);

      // Verify HTML location list, detail, and listing Stock tab render meters & summaries.
      const locHtml = (await room.app.get("/admin/stock/locations")).html;
      expectIncludesAll(locHtml, [
        "14 kg of 20 kg (70%)",
        "6 kg of 5 kg (120%)",
        "0 g of 0 g",
        "Not known · no limit",
        "1 missing weight",
        "Over limit",
        `/admin/stock/items?location_id=${shelf.id}&amp;status=available%2Creserved%2Cmaintenance%2Cdamaged"`,
      ]);
      const shelfHtml = (
        await room.app.get(`/admin/stock/locations/${shelf.id}`)
      ).html;
      expectIncludesAll(shelfHtml, ["Capacity", "14 kg of 20 kg (70%)"]);
      const stockHref = shelfHtml.match(
        /href="([^"]+)">View stock here<\/a>/,
      )?.[1];
      if (!stockHref) throw new Error("Expected the shelf stock link.");
      const shelfStock = await room.app.get(stockHref.replaceAll("&amp;", "&"));
      expectIncludesAll(shelfStock.html, ["<td>AMP-1</td>", "<td>CBL-H</td>"]);
      expect(shelfStock.html).not.toContain("<td>LOAN-1</td>");
      const listingStockHtml = (
        await room.app.get(`/admin/listing/${listingId}/stock`)
      ).html;
      expectIncludesAll(listingStockHtml, [
        "8 kg",
        `/admin/stock/items?listing_id=${listingId}`,
      ]);

      // Declarative filtering: API & HTML parity across every parameter.
      const subtreeApi = await room.api.get(
        `/api/admin/stock-items?location_id=${shelf.id}`,
      );
      expect(subtreeApi.status).toBe(200);
      const subtreeBody = subtreeApi.body as {
        "stock-items": { sku: string }[];
        summary: unknown;
      };
      expect(subtreeBody["stock-items"].map((i) => i.sku)).toEqual([
        "AMP-1",
        "CBL-H",
        "LOAN-1",
      ]);
      expect(
        v.parse(StockItemSummarySchema, subtreeBody.summary),
      ).toMatchObject({
        item_count: 3,
        weight_g: { measured_items: 2, total: 14_000, unmeasured_items: 1 },
      });

      const exactLocApi = await room.api.get(
        `/api/admin/stock-items?location_id=${shelf.id}&include_sublocations=0`,
      );
      expect(
        (exactLocApi.body as { "stock-items": { sku: string }[] })[
          "stock-items"
        ].map((i) => i.sku),
      ).toEqual(["AMP-1", "LOAN-1"]);

      // Missing location id returns empty list + zeroed summary (never unfiltered).
      for (const query of [
        "location_id=999999",
        "location_id=999999&include_sublocations=0",
      ]) {
        const missingLocApi = await room.api.get(
          `/api/admin/stock-items?${query}`,
        );
        expect(missingLocApi.status).toBe(200);
        expect(missingLocApi.body).toMatchObject({
          "stock-items": [],
          summary: { item_count: 0, total_quantity: 0 },
        });
      }

      // Listing, kit_state, measured, weight range, q, attribute filters.
      const byListing = await room.api.get(
        `/api/admin/stock-items?listing_id=${listingId}&kit_state=complete&measured=complete&min_weight_g=5000&max_weight_g=10000&q=amp&attribute_${attrId}=${optId}`,
      );
      expect(byListing.status).toBe(200);
      expect(
        (byListing.body as { "stock-items": { sku: string }[] })[
          "stock-items"
        ].map((i) => i.sku),
      ).toEqual(["AMP-1"]);

      const byKindAndMode = await room.api.get(
        "/api/admin/stock-items?item_kind=accessory&tracking_mode=bulk",
      );
      expect(
        (byKindAndMode.body as { "stock-items": { sku: string }[] })[
          "stock-items"
        ].map((i) => i.sku),
      ).toEqual(["CBL-H"]);

      const missingDims = await room.api.get(
        "/api/admin/stock-items?measured=missing_dims",
      );
      expect(
        (missingDims.body as { "stock-items": { sku: string }[] })[
          "stock-items"
        ].map((i) => i.sku),
      ).toEqual(["UNM-1", "LOAN-1"]);

      const missingWeight = await room.api.get(
        "/api/admin/stock-items?measured=missing_weight&status=checked_out",
      );
      expect(
        (missingWeight.body as { "stock-items": { sku: string }[] })[
          "stock-items"
        ].map((i) => i.sku),
      ).toEqual(["LOAN-1"]);

      // Invalid API query returns 400.
      expect(
        (await room.api.get("/api/admin/stock-items?status=bogus")).status,
      ).toBe(400);
      expect(
        (
          await room.api.get(
            "/api/admin/stock-items?min_weight_g=500&max_weight_g=100",
          )
        ).status,
      ).toBe(400);

      // HTML filter bar renders active filters, summary, attribute bar, exact scope, and inline range error.
      const filteredHtml = (
        await room.app.get(
          `/admin/stock/items?location_id=${shelf.id}&include_sublocations=0&status=available&attribute_${attrId}=${optId}`,
        )
      ).html;
      expectIncludesAll(filteredHtml, [
        "AMP-1",
        "Ready",
        "Clear filters",
        "Power",
        "Mains",
      ]);
      expect(filteredHtml).not.toContain("CBL-H");
      expect(filteredHtml).toContain(
        `<strong>Showing:</strong> ${shelf.path} · Available · Power: Mains`,
      );
    });
  },
);

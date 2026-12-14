/**
 * Black-box integration tests for warehouse settings (`reserved_ready_for_kit`)
 * across HTML and JSON API surfaces, and live kit readiness updates.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import {
  KitSummarySchema,
  WarehouseSettingsResponseSchema,
} from "#shared/stock/wire.ts";
import { inProcess } from "#test/blackbox/driver.ts";
import { openApi } from "#test/blackbox/seed.ts";
import { loggedIn } from "#test/blackbox/settings.ts";
import {
  addItem,
  itemBody,
  moveItem,
  stockRoom,
} from "#test/blackbox/stock-items.ts";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestManagerSession, loginAsAdmin } from "#test-utils/session.ts";

describeWithEnv("blackbox > warehouse settings", { db: true }, () => {
  it("gates and persists warehouse settings across HTML and JSON API, and updates kit readiness", async () => {
    const appOff = await loggedIn();
    const offKey = await openApi(appOff, "WarehouseOff");

    // Warehouse off: settings GET 404, POST refuses without saving, and API 403.
    expect((await appOff.get("/admin/settings/warehouse")).status).toBe(404);
    expect((await appOff.get("/admin/settings")).html).not.toContain(
      "/admin/settings/warehouse",
    );
    const { cookie, csrfToken } = await loginAsAdmin();
    const postWhileOff = await awaitTestRequest("/admin/settings/warehouse", {
      cookie,
      data: { csrfToken, warehouseReservedReady: "true" },
      method: "POST",
    });
    expect(postWhileOff.status).toBe(302);
    expect((await offKey.get("/api/admin/warehouse/settings")).status).toBe(
      403,
    );
    expect(
      (
        await offKey.put("/api/admin/warehouse/settings", {
          reserved_ready_for_kit: true,
        })
      ).status,
    ).toBe(403);

    // Enable warehouse and verify settings + kit readiness.
    const room = await stockRoom();
    expect((await room.app.get("/admin/settings")).html).toContain(
      "/admin/settings/warehouse",
    );
    const initialApi = await room.api.get("/api/admin/warehouse/settings");
    expect(initialApi.status).toBe(200);
    expect(v.parse(WarehouseSettingsResponseSchema, initialApi.body)).toEqual({
      warehouse_settings: { reserved_ready_for_kit: false },
    });

    // Manager can read API settings, cannot update (403).
    const managerCookie = await createTestManagerSession();
    const managerGet = await awaitTestRequest("/api/admin/warehouse/settings", {
      cookie: managerCookie,
      method: "GET",
    });
    expect(managerGet.status).toBe(200);
    const managerPut = await inProcess(
      new Request("http://localhost/api/admin/warehouse/settings", {
        body: JSON.stringify({ reserved_ready_for_kit: true }),
        headers: {
          "content-type": "application/json",
          cookie: managerCookie,
          host: "localhost",
        },
        method: "PUT",
      }),
    );
    expect(managerPut.status).toBe(403);

    // Invalid PUT body answers 400.
    const badPut = await room.api.put("/api/admin/warehouse/settings", {
      reserved_ready_for_kit: "yes",
    });
    expect(badPut.status).toBe(400);

    // Create kit: speaker + reserved mic (required) + bulk cable (req 4, qty 2 -> short).
    const speaker = await addItem(
      room.api,
      itemBody(room, {
        height_mm: 500,
        length_mm: 400,
        name: "Main Speaker",
        sku: "SPK-1",
        weight_g: 10_000,
        width_mm: 400,
      }),
    );
    const mic = await addItem(
      room.api,
      itemBody(room, {
        item_kind: "accessory",
        name: "Vocal Mic",
        sku: "MIC-1",
        weight_g: 500,
      }),
    );
    const cable = await addItem(
      room.api,
      itemBody(room, {
        height_mm: 50,
        item_kind: "accessory",
        length_mm: 200,
        name: "Power Cable",
        quantity: 2,
        sku: "CBL-1",
        tracking_mode: "bulk",
        weight_g: 250,
        width_mm: 200,
      }),
    );
    await moveItem(room.api, mic.id, "reserve", mic.revision);
    expect(
      (
        await room.api.post(
          `/api/admin/stock-items/${speaker.id}/accessories`,
          {
            accessory_item_id: mic.id,
            packed_inside_parent: true,
            quantity_required: 1,
            required_in_kit: true,
          },
        )
      ).status,
    ).toBe(201);
    expect(
      (
        await room.api.post(
          `/api/admin/stock-items/${speaker.id}/accessories`,
          {
            accessory_item_id: cable.id,
            quantity_required: 4,
            required_in_kit: true,
          },
        )
      ).status,
    ).toBe(201);

    // Default (reserved_ready_for_kit = false): both mic (status) and cable (short_quantity) block.
    const accBefore = await room.api.get(
      `/api/admin/stock-items/${speaker.id}/accessories`,
    );
    expect(accBefore.status).toBe(200);
    const kitBefore = v.parse(
      KitSummarySchema,
      (accBefore.body as { kit_summary: unknown }).kit_summary,
    );
    expect(kitBefore.readiness.kind).toBe("incomplete");
    expect(kitBefore.readiness.reserved_count).toBe(1);
    expect(kitBefore.readiness.blocking.map((b) => [b.sku, b.reason])).toEqual([
      ["MIC-1", "status"],
      ["CBL-1", "short_quantity"],
    ]);
    const speakerPageBefore = (
      await room.app.get(`/admin/stock/items/${speaker.id}`)
    ).html;
    expectIncludesAll(speakerPageBefore, [
      "Not ready",
      "MIC-1 — Vocal Mic",
      "Reserved",
      "CBL-1 — Power Cable",
      "2 on hand, 4 needed",
      "(0/2 required ready) · 1 reserved",
    ]);

    // Toggle reserved_ready_for_kit via HTML settings page -> clears mic blocker.
    const settingsPage = await room.app.get("/admin/settings/warehouse");
    expect(settingsPage.status).toBe(200);
    const saved = await room.app.submit("/admin/settings/warehouse", {
      warehouseReservedReady: "true",
    });
    expect(saved.status).toBe(302);
    const afterToggle = await room.api.get("/api/admin/warehouse/settings");
    expect(v.parse(WarehouseSettingsResponseSchema, afterToggle.body)).toEqual({
      warehouse_settings: { reserved_ready_for_kit: true },
    });
    const accAfterToggle = await room.api.get(
      `/api/admin/stock-items/${speaker.id}/accessories`,
    );
    const kitAfterToggle = v.parse(
      KitSummarySchema,
      (accAfterToggle.body as { kit_summary: unknown }).kit_summary,
    );
    expect(
      kitAfterToggle.readiness.blocking.map((b) => [b.sku, b.reason]),
    ).toEqual([["CBL-1", "short_quantity"]]);
    expect(kitAfterToggle.readiness).toMatchObject({
      ready: 1,
      reserved_count: 1,
      total: 2,
    });

    // Raise cable stock to 4 -> kit becomes Ready, and PUT API toggles setting back off.
    expect(
      (
        await room.api.put(`/api/admin/stock-items/${cable.id}`, {
          quantity: 4,
          revision: cable.revision,
        })
      ).status,
    ).toBe(200);
    const accReady = await room.api.get(
      `/api/admin/stock-items/${speaker.id}/accessories`,
    );
    expect(
      v.parse(
        KitSummarySchema,
        (accReady.body as { kit_summary: unknown }).kit_summary,
      ).readiness.kind,
    ).toBe("complete");

    const putOff = await room.api.put("/api/admin/warehouse/settings", {
      reserved_ready_for_kit: false,
    });
    expect(putOff.status).toBe(200);
    expect(v.parse(WarehouseSettingsResponseSchema, putOff.body)).toEqual({
      warehouse_settings: { reserved_ready_for_kit: false },
    });
  });
});

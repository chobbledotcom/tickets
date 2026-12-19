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
import { createSessionApi } from "#test/blackbox/api.ts";
import { inProcess } from "#test/blackbox/driver.ts";
import { listRows } from "#test/blackbox/record-pages.ts";
import { openApi } from "#test/blackbox/seed.ts";
import { formToken, loggedIn } from "#test/blackbox/settings.ts";
import { placeHold, releaseHold } from "#test/blackbox/stock/holds.ts";
import {
  addBulkItem,
  addItem,
  itemBody,
  LIST,
  moveItem,
  PATH,
  savedItem,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestManagerSession } from "#test-utils/session.ts";

describeWithEnv("blackbox > warehouse settings", { db: true }, () => {
  it("finds each hold on the list and label sheet without hiding physical damage", async () => {
    const room = await stockRoom();
    const { api, app } = room;
    const tent = await addItem(api, itemBody(room));
    const cables = await addBulkItem(room);
    const hold = await placeHold(api, cables);
    const reserved = "?status=reserved";
    const labels = async () =>
      (await app.get(`/admin/stock/labels${reserved}`)).html;
    const sheet = await labels();
    expect(sheet).toContain(cables.sku);
    expect(sheet).not.toContain(tent.sku);
    expect((await api.get(`${PATH}?status=available`)).body).toMatchObject({
      "stock-items": [tent],
    });
    expect(
      (await api.get(`${PATH}${reserved}&quantity=on_hand`)).body,
    ).toMatchObject({
      "stock-items": [{ ...cables, status: "reserved" }],
      summary: { item_count: 1, total_quantity: 12 },
    });
    const detail = () => api.get(`${PATH}/${cables.id}`);
    expect(savedItem(await detail())).toEqual({
      ...cables,
      status: "reserved",
    });

    await placeHold(api, tent);
    expect(
      (await moveItem(api, tent.id, "report_damaged", tent.revision)).status,
    ).toBe(200);
    const rows = await listRows(app, LIST + reserved);
    expect(rows.map(([sku, , , status]) => [sku, status])).toEqual([
      [tent.sku, "Damaged"],
      [cables.sku, "Reserved"],
    ]);
    expect((await api.get(`${PATH}?status=damaged`)).body).toMatchObject({
      "stock-items": [{ sku: tent.sku, status: "damaged" }],
    });
    expect((await releaseHold(api, hold)).status).toBe(200);
    expect(savedItem(await detail())).toEqual(cables);
    const afterRelease = await labels();
    expect(afterRelease).toContain(tent.sku);
    expect(afterRelease).not.toContain(cables.sku);
  });

  it("gates and persists warehouse settings across HTML and JSON API, and updates kit readiness", async () => {
    const appOff = await loggedIn();
    const offKey = await openApi(appOff, "WarehouseOff");

    // Warehouse off: settings GET 404, POST refuses without saving, and API 403.
    expect((await appOff.get("/admin/settings/warehouse")).status).toBe(404);
    expect((await appOff.get("/admin/settings")).html).not.toContain(
      "/admin/settings/warehouse",
    );
    const csrfToken = await formToken(appOff);
    const postWhileOff = await appOff.postRaw("/admin/settings/warehouse", {
      csrfToken,
      warehouseReservedReady: "true",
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

    // Manager can read API settings, cannot update (403 Forbidden with valid CSRF).
    const managerApi = createSessionApi(
      inProcess,
      await createTestManagerSession(),
      csrfToken,
    );
    expect((await managerApi.get("/api/admin/warehouse/settings")).status).toBe(
      200,
    );
    expect(
      await managerApi.put("/api/admin/warehouse/settings", {
        reserved_ready_for_kit: true,
      }),
    ).toEqual({ body: { error: "Forbidden" }, status: 403 });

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
    await placeHold(room.api, mic);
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
      "2 available, 4 needed",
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
    const kitList = async (kind: string) =>
      (await room.api.get(`${PATH}?kit_state=${kind}&q=SPK`)).body;
    expect(await kitList("complete")).toMatchObject({
      "stock-items": [speaker],
    });

    const putOff = await room.api.put("/api/admin/warehouse/settings", {
      reserved_ready_for_kit: false,
    });
    expect(putOff.status).toBe(200);
    expect(v.parse(WarehouseSettingsResponseSchema, putOff.body)).toEqual({
      warehouse_settings: { reserved_ready_for_kit: false },
    });
    expect(await kitList("incomplete")).toMatchObject({
      "stock-items": [speaker],
    });
    expect(await kitList("complete")).toMatchObject({ "stock-items": [] });
    const sheet = await room.app.get(
      "/admin/stock/labels?kit_state=incomplete",
    );
    expect(sheet.html).toContain(speaker.sku);
    expect(
      (await moveItem(room.api, mic.id, "start_maintenance", mic.revision))
        .status,
    ).toBe(200);
    const inRepair = await room.api.get(`${PATH}/${speaker.id}/accessories`);
    expect(inRepair.body).toMatchObject({
      kit_summary: {
        readiness: {
          blocking: [{ sku: mic.sku, status: "maintenance" }],
          reserved_count: 1,
        },
      },
    });
  });
});

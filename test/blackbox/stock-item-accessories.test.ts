/**
 * Stock item kit accessories over both the admin pages and the JSON API:
 * many-to-many sharing, nested DAGs, cycle rejection, single-parent packing,
 * unit-quantity rules, and retirement guards.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { t } from "#i18n";
import {
  STOCK_ACCESSORY_FAILURE_STATUS,
  type StockAccessoryFailure,
} from "#shared/stock/accessories.ts";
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
} from "#test/blackbox/stock-items.ts";
import { activityMessages } from "#test-utils/activity-log.ts";
import { describeWithEnv } from "#test-utils/db.ts";

type AccessoryRefusalKey = Exclude<StockAccessoryFailure, "notFound">;

const accessoryRefusal = (key: AccessoryRefusalKey): [number, string] => [
  STOCK_ACCESSORY_FAILURE_STATUS[key],
  t(`stock.item.error.${key}`),
];

describeWithEnv("blackbox > stock item kit accessories", { db: true }, () => {
  it("shares a bulk accessory across two parents with single-parent packing and updates in place", async () => {
    const room = await stockRoom();
    const pa = await addItem(
      room.api,
      itemBody(room, { name: "PA Speaker", sku: "PA-01" }),
    );
    const amp = await addItem(
      room.api,
      itemBody(room, { name: "Power Amp", sku: "AMP-01" }),
    );
    const cables = await addBulkItem(room);

    const first = await room.api.post(`${PATH}/${pa.id}/accessories`, {
      accessory_item_id: cables.id,
      packed_inside_parent: true,
      quantity_required: 2,
      required_in_kit: true,
    });
    expect(first.status).toBe(201);
    expect(first.body).toEqual({
      accessory: {
        accessory_item_id: cables.id,
        packed_inside_parent: true,
        parent_item_id: pa.id,
        quantity_required: 2,
        required_in_kit: true,
      },
    });

    // Packing the same accessory inside a second parent is refused.
    const packedTwice = await room.api.post(`${PATH}/${amp.id}/accessories`, {
      accessory_item_id: cables.id,
      packed_inside_parent: true,
      quantity_required: 1,
      required_in_kit: true,
    });
    expect(errorOf(packedTwice)).toEqual(accessoryRefusal("already_packed"));

    // Sharing the accessory unpacked under a second parent succeeds.
    const second = await room.api.post(`${PATH}/${amp.id}/accessories`, {
      accessory_item_id: cables.id,
      packed_inside_parent: false,
      quantity_required: 1,
      required_in_kit: false,
    });
    expect(second.status).toBe(201);

    // Duplicate pair is refused.
    const duplicate = await room.api.post(`${PATH}/${amp.id}/accessories`, {
      accessory_item_id: cables.id,
    });
    expect(errorOf(duplicate)).toEqual(
      accessoryRefusal("accessory_already_attached"),
    );

    // GET returns both directions: PA sees cables; cables sees both PA and AMP.
    const paLinks = await room.api.get(`${PATH}/${pa.id}/accessories`);
    expect(paLinks.status).toBe(200);
    const paLink = {
      accessory_item_id: cables.id,
      packed_inside_parent: true,
      parent_item_id: pa.id,
      quantity_required: 2,
      required_in_kit: true,
    };
    const ampLink = {
      accessory_item_id: cables.id,
      packed_inside_parent: false,
      parent_item_id: amp.id,
      quantity_required: 1,
      required_in_kit: false,
    };
    const zeroMeasure = (measured: number, unmeasured: number) => ({
      measured_items: measured,
      total: 0,
      unmeasured_items: unmeasured,
    });
    expect(paLinks.body).toEqual({
      accessories: [paLink],
      kit_summary: {
        footprint_cm2: { ...zeroMeasure(0, 2), packed_inside: 0 },
        readiness: {
          blocking: [],
          kind: "complete",
          optional_count: 0,
          ready: 1,
          reserved_count: 0,
          total: 1,
        },
        volume_cm3: { ...zeroMeasure(0, 2), packed_inside: 0 },
        weight_g: zeroMeasure(0, 2),
      },
      parents: [],
    });

    const cableLinks = await room.api.get(`${PATH}/${cables.id}/accessories`);
    expect(cableLinks.status).toBe(200);
    expect(cableLinks.body).toEqual({
      accessories: [],
      kit_summary: {
        footprint_cm2: { ...zeroMeasure(0, 1), packed_inside: 0 },
        readiness: {
          blocking: [],
          kind: "no_accessories",
          optional_count: 0,
          ready: 0,
          reserved_count: 0,
          total: 0,
        },
        volume_cm3: { ...zeroMeasure(0, 1), packed_inside: 0 },
        weight_g: zeroMeasure(0, 1),
      },
      parents: [paLink, ampLink],
    });

    // Updating the already-packed link in place keeps packing without self-conflict.
    const updated = await room.api.put(
      `${PATH}/${pa.id}/accessories/${cables.id}`,
      { quantity_required: 3, required_in_kit: false },
    );
    expect(updated.status).toBe(200);
    expect(updated.body).toEqual({
      accessory: {
        accessory_item_id: cables.id,
        packed_inside_parent: true,
        parent_item_id: pa.id,
        quantity_required: 3,
        required_in_kit: false,
      },
    });

    // Updating the second parent link to packed_inside_parent is still refused.
    const packConflict = await room.api.put(
      `${PATH}/${amp.id}/accessories/${cables.id}`,
      { packed_inside_parent: true },
    );
    expect(errorOf(packConflict)).toEqual(accessoryRefusal("already_packed"));

    // Bulk accessory cannot switch to unit while any parent needs > 1.
    const bulkToUnit = await changeItem(room.api, cables.id, {
      quantity: 1,
      revision: cables.revision,
      tracking_mode: "unit",
    });
    expect(errorOf(bulkToUnit)).toEqual(itemRefusal("accessory_quantity_unit"));

    // Detaching frees both sides.
    const linkPath = `${PATH}/${amp.id}/accessories/${cables.id}`;
    const detachLink = (body: Record<string, unknown>) =>
      // single-assignment-ignore: the API client sends a DELETE request
      room.api.delete(linkPath, body);
    const confirmed = { confirm_identifier: cables.name };
    for (const body of [{}, { confirm_identifier: amp.name }]) {
      expect((await detachLink(body)).status).toBe(400);
    }
    expect(
      (await room.api.get(`${PATH}/${amp.id}/accessories`)).body,
    ).toMatchObject({
      accessories: [{ accessory_item_id: cables.id, parent_item_id: amp.id }],
      parents: [],
    });
    const detached = await detachLink(confirmed);
    expect(detached.status).toBe(200);
    expect(detached.body).toEqual({ status: "ok" });

    // Every committed attach, update, and detach writes an activity log entry.
    const kitLogs = (await activityMessages()).filter((msg) =>
      msg.includes("accessory 'XLR Cables'"),
    );
    expect(kitLogs).toEqual([
      "Stock item 'Power Amp' detached accessory 'XLR Cables'",
      "Stock item 'PA Speaker' updated accessory 'XLR Cables'",
      "Stock item 'Power Amp' attached accessory 'XLR Cables'",
      "Stock item 'PA Speaker' attached accessory 'XLR Cables'",
    ]);

    const update = await room.api.put(linkPath, { quantity_required: 1 });
    expect(errorOf(update)).toEqual([404, "Link not found"]);
    const detachedAgain = await detachLink(confirmed);
    expect(errorOf(detachedAgain)).toEqual([404, "Link not found"]);
  });

  it("allows multi-level kit nesting and refuses self-links, cycles, retired links, and unit quantity > 1", async () => {
    const room = await stockRoom();
    const rig = await addItem(room.api, itemBody(room, { sku: "RIG-01" }));
    const bag = await addItem(
      room.api,
      itemBody(room, { item_kind: "accessory", sku: "BAG-01" }),
    );
    const mic = await addItem(
      room.api,
      itemBody(room, { item_kind: "accessory", sku: "MIC-01" }),
    );
    const retired = await addRetiredItem(
      room.api,
      itemBody(room, { sku: "OLD-01" }),
    );

    // 2-level DAG: RIG-01 -> BAG-01 -> MIC-01.
    expect(
      (
        await room.api.post(`${PATH}/${rig.id}/accessories`, {
          accessory_item_id: bag.id,
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await room.api.post(`${PATH}/${bag.id}/accessories`, {
          accessory_item_id: mic.id,
        })
      ).status,
    ).toBe(201);

    // Direct self-link and 3-hop cycle MIC-01 -> RIG-01 are refused.
    expect(
      errorOf(
        await room.api.post(`${PATH}/${rig.id}/accessories`, {
          accessory_item_id: rig.id,
        }),
      ),
    ).toEqual(accessoryRefusal("kit_cycle"));
    expect(
      errorOf(
        await room.api.post(`${PATH}/${mic.id}/accessories`, {
          accessory_item_id: rig.id,
        }),
      ),
    ).toEqual(accessoryRefusal("kit_cycle"));

    // Unit accessory refuses quantity_required > 1 on attach and update.
    expect(
      errorOf(
        await room.api.post(`${PATH}/${rig.id}/accessories`, {
          accessory_item_id: mic.id,
          quantity_required: 2,
        }),
      ),
    ).toEqual(accessoryRefusal("accessory_quantity_unit"));
    expect(
      errorOf(
        await room.api.put(`${PATH}/${bag.id}/accessories/${mic.id}`, {
          quantity_required: 2,
        }),
      ),
    ).toEqual(accessoryRefusal("accessory_quantity_unit"));

    // Retired parent or retired accessory cannot be linked.
    expect(
      errorOf(
        await room.api.post(`${PATH}/${retired.id}/accessories`, {
          accessory_item_id: mic.id,
        }),
      ),
    ).toEqual(accessoryRefusal("parent_retired"));
    expect(
      errorOf(
        await room.api.post(`${PATH}/${rig.id}/accessories`, {
          accessory_item_id: retired.id,
        }),
      ),
    ).toEqual(accessoryRefusal("accessory_retired"));

    // Missing parent/accessory/link and malformed bodies answer cleanly.
    const missingParent = `${PATH}/999999/accessories`;
    expect((await room.api.get(missingParent)).status).toBe(404);
    for (const id of [mic.id, "bad"]) {
      const attach = await room.api.post(missingParent, {
        accessory_item_id: id,
      });
      expect(errorOf(attach)).toEqual([404, "Item not found"]);
    }
    expect(
      (
        await room.api.post(`${PATH}/${rig.id}/accessories`, {
          accessory_item_id: "bad",
        })
      ).status,
    ).toBe(400);
    expect(
      errorOf(
        await room.api.post(`${PATH}/${rig.id}/accessories`, {
          accessory_item_id: 999999,
        }),
      ),
    ).toEqual(accessoryRefusal("accessory_missing"));
    const missingParentLink = `${missingParent}/${mic.id}`;
    for (const qty of [0, 1]) {
      const update = await room.api.put(missingParentLink, {
        quantity_required: qty,
      });
      expect(errorOf(update)).toEqual([404, "Item not found"]);
    }
    // single-assignment-ignore: the API client sends a DELETE request
    const detach = await room.api.delete(missingParentLink, {
      confirm_identifier: mic.name,
    });
    expect(errorOf(detach)).toEqual([404, "Item not found"]);
    expect(
      (
        await room.api.put(`${PATH}/${rig.id}/accessories/${mic.id}`, {
          quantity_required: 0,
        })
      ).status,
    ).toBe(400);
    const missingAccessory = await room.api.put(
      `${PATH}/${rig.id}/accessories/999999`,
      { required_in_kit: true },
    );
    expect(errorOf(missingAccessory)).toEqual([404, "Link not found"]);

    // Retiring either side while linked is refused; after detaching, retire succeeds.
    expect(
      errorOf(await moveItem(room.api, rig.id, "retire", rig.revision)),
    ).toEqual(itemRefusal("has_kit_links"));
    expect(
      errorOf(await moveItem(room.api, mic.id, "retire", mic.revision)),
    ).toEqual(itemRefusal("has_kit_links"));

    // single-assignment-ignore: the API client sends a DELETE request
    await room.api.delete(`${PATH}/${bag.id}/accessories/${mic.id}`, {
      confirm_identifier: mic.name,
    });
    expect(
      (await moveItem(room.api, mic.id, "retire", mic.revision)).status,
    ).toBe(200);
  });

  it("attaches and detaches accessories from both sides on the HTML edit page and filters invalid choices", async () => {
    const room = await stockRoom();
    const pa = await addItem(
      room.api,
      itemBody(room, { name: "PA Speaker", sku: "PA-01" }),
    );
    const cable = await addItem(
      room.api,
      itemBody(room, {
        item_kind: "accessory",
        name: "XLR Cables",
        quantity: 6,
        sku: "CBL-XLR",
        tracking_mode: "bulk",
      }),
    );
    const submitAndFollow = async (
      pagePath: string,
      action: string,
      fields: Record<string, string>,
    ) => {
      const sent = await room.app.submit(pagePath, fields, action);
      expect(sent.status).toBe(302);
      const location = sent.location ?? "";
      return { location, page: await room.app.get(location) };
    };

    const paPage = `${LIST}/${pa.id}`;
    const attachAction = `${paPage}/accessories`;

    // Invalid HTML inputs flash clear errors.
    const badAccessory = await submitAndFollow(paPage, attachAction, {
      accessoryItemId: "0",
      quantityRequired: "1",
    });
    expect(badAccessory.page.html).toContain(
      t("stock.item.error.accessory_missing"),
    );

    const badQty = await submitAndFollow(paPage, attachAction, {
      accessoryItemId: String(cable.id),
      quantityRequired: "0",
    });
    expect(badQty.page.html).toContain(t("stock.kit.quantity_invalid"));

    // Attach via HTML form.
    const attached = await submitAndFollow(paPage, attachAction, {
      accessoryItemId: String(cable.id),
      packedInsideParent: "true",
      quantityRequired: "2",
      requiredInKit: "true",
    });
    expect(attached.page.html).toContain(
      t("stock.item.success.accessory_attached"),
    );
    expect(attached.page.html).toContain("XLR Cables");
    expect(attached.page.html).toContain("<td>2</td>");

    // Duplicate HTML attach surfaces the refusal message (use a third item so
    // the attach form is still rendered on paPage).
    await addItem(
      room.api,
      itemBody(room, { name: "Spare Mic", sku: "MIC-9" }),
    );
    const dupHtml = await submitAndFollow(paPage, attachAction, {
      accessoryItemId: String(cable.id),
      quantityRequired: "",
    });
    expect(dupHtml.page.html).toContain(
      t("stock.item.error.accessory_already_attached"),
    );

    // Accessory edit page shows PA Speaker under "Used as an accessory for"
    // and omits PA Speaker from the attach dropdown (would create a cycle).
    const cablePath = `${LIST}/${cable.id}`;
    const cablePage = await room.app.get(cablePath);
    expect(cablePage.html).toContain(t("stock.kit.parents_heading"));
    expect(cablePage.html).toContain("PA Speaker");
    expect(cablePage.html).not.toContain(`value="${pa.id}">PA-01`);

    // Detach from the accessory page redirects back to the accessory page.
    const detachAction = `${paPage}/accessories/${cable.id}/detach`;
    const detachedFromAccessory = await submitAndFollow(
      cablePath,
      detachAction,
      { from: "accessory" },
    );
    expect(detachedFromAccessory.location.split("?")[0]).toBe(cablePath);
    expect(detachedFromAccessory.page.html).toContain(
      t("stock.item.success.accessory_detached"),
    );
    expect(detachedFromAccessory.page.html).not.toContain(
      t("stock.kit.parents_heading"),
    );

    // Detaching a link that was already removed answers 404.
    const missingDetach = await room.app.submitPage(cablePage, detachAction, {
      from: "parent",
    });
    expect(missingDetach.status).toBe(404);
  });

  it("serializes concurrent packed-parent and mutual-cycle attaches inside transactions", async () => {
    const room = await stockRoom();
    const first = await addItem(room.api, itemBody(room, { sku: "RACE-A" }));
    const second = await addItem(room.api, itemBody(room, { sku: "RACE-B" }));
    const shared = await addItem(
      room.api,
      itemBody(room, { item_kind: "accessory", sku: "RACE-ACC" }),
    );

    const packedRace = await Promise.all([
      room.api.post(`${PATH}/${first.id}/accessories`, {
        accessory_item_id: shared.id,
        packed_inside_parent: true,
      }),
      room.api.post(`${PATH}/${second.id}/accessories`, {
        accessory_item_id: shared.id,
        packed_inside_parent: true,
      }),
    ]);
    expect(packedRace.map((res) => res.status).toSorted()).toEqual([201, 409]);

    const cycleRace = await Promise.all([
      room.api.post(`${PATH}/${first.id}/accessories`, {
        accessory_item_id: second.id,
      }),
      room.api.post(`${PATH}/${second.id}/accessories`, {
        accessory_item_id: first.id,
      }),
    ]);
    expect(cycleRace.map((res) => res.status).toSorted()).toEqual([201, 400]);
  });
});

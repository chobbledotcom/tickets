/**
 * Black-box tests for `POST /api/admin/stock-items/:itemId/move` (overload
 * confirmation, sibling moves under an overloaded parent, kit accessory moves
 * and skip reasons, refusals) and idempotency keys on moves and transitions.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { sql } from "#db/sql.ts";
import {
  addItem,
  itemBody,
  PATH,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import { addLocation } from "#test/blackbox/stock/locations.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { runWrite } from "#test-utils/raw-db.ts";

type MoveResponse = {
  item: { id: number; location_id: number; revision: number; sku: string };
  moved_accessories: Array<{ id: number; sku: string }>;
  replayed: boolean;
  skipped_accessories: Array<{ id: number; reason: string; sku: string }>;
};

describeWithEnv(
  "blackbox > warehouse moves and idempotency",
  { db: true },
  () => {
    it("handles move overload confirmation, sibling moves under an overloaded zone, kit accessories, and refusals", async () => {
      const room = await stockRoom();
      const zoneRes = await room.api.post("/api/admin/stock-locations", {
        code: "Z1",
        kind: "zone",
        max_weight_g: 500,
        name: "Zone 1",
      });
      expect(zoneRes.status).toBe(201);
      const binARes = await room.api.post("/api/admin/stock-locations", {
        code: "A1",
        kind: "bin",
        max_weight_g: 400,
        name: "Bin A1",
        parent_path: "Z1",
      });
      const binAId = (binARes.body as { location: { id: number } }).location.id;
      const binBRes = await room.api.post("/api/admin/stock-locations", {
        code: "A2",
        kind: "bin",
        max_weight_g: 400,
        name: "Bin A2",
        parent_path: "Z1",
      });
      const binBId = (binBRes.body as { location: { id: number } }).location.id;
      const fullBin = await addLocation(room.api, ["bin", "FULL1"]);
      const fullBinData = (
        await room.api.get(`/api/admin/stock-locations/${fullBin.id}`)
      ).body as { location: { revision: number } };
      await room.api.post(
        `/api/admin/stock-locations/${fullBin.id}/transition`,
        {
          event: "mark_full",
          revision: fullBinData.location.revision,
        },
      );

      await addItem(
        room.api,
        itemBody(room, { location_id: binAId, sku: "HEAVY-A", weight_g: 300 }),
      );
      await addItem(
        room.api,
        itemBody(room, { location_id: binBId, sku: "HEAVY-B", weight_g: 300 }),
      );
      const light = await addItem(
        room.api,
        itemBody(room, { location_id: binAId, sku: "LIGHT-1", weight_g: 50 }),
      );
      const siblingMove = await room.api.post(`${PATH}/${light.id}/move`, {
        location_id: binBId,
        revision: 1,
      });
      expect(siblingMove.status).toBe(200);

      const parent = await addItem(
        room.api,
        itemBody(room, { sku: "PARENT-1", weight_g: 200 }),
      );
      const accOk = await addItem(
        room.api,
        itemBody(room, { item_kind: "accessory", sku: "ACC-OK", weight_g: 20 }),
      );
      const accElsewhere = await addItem(
        room.api,
        itemBody(room, {
          item_kind: "accessory",
          location_id: binBId,
          sku: "ACC-ELSE",
        }),
      );
      const accAlready = await addItem(
        room.api,
        itemBody(room, {
          item_kind: "accessory",
          location_id: binAId,
          sku: "ACC-THERE",
        }),
      );
      const accCheckedOut = await addItem(
        room.api,
        itemBody(room, { item_kind: "accessory", sku: "ACC-OUT" }),
      );
      await room.api.post(`${PATH}/${accCheckedOut.id}/transition`, {
        event: "check_out",
        revision: 1,
      });
      for (const acc of [accOk, accElsewhere, accAlready, accCheckedOut]) {
        await room.api.post(`${PATH}/${parent.id}/accessories`, {
          accessory_item_id: acc.id,
        });
      }

      const blocked = await room.api.post(`${PATH}/${parent.id}/move`, {
        idempotency_key: "move-overload-key-1",
        include_accessories: true,
        location_id: binAId,
        revision: 1,
      });
      expect(blocked.status).toBe(409);
      expect(blocked.body).toMatchObject({
        code: "location_overloaded",
        overload: {
          location_id: binAId,
          location_path: "Z1/A1",
          max_weight_g: 400,
          projected_weight_g: 520,
        },
      });

      const allowed = await room.api.post(`${PATH}/${parent.id}/move`, {
        allow_overload: true,
        idempotency_key: "move-overload-key-1",
        include_accessories: true,
        location_id: binAId,
        revision: 1,
      });
      expect(allowed.status).toBe(200);
      const allowedBody = allowed.body as MoveResponse;
      expect(allowedBody.item.location_id).toBe(binAId);
      expect(allowedBody.moved_accessories.map((a) => a.sku)).toEqual([
        "ACC-OK",
      ]);
      expect(
        allowedBody.skipped_accessories.map((a) => [a.sku, a.reason]),
      ).toEqual([
        ["ACC-ELSE", "different_location"],
        ["ACC-THERE", "already_there"],
        ["ACC-OUT", "not_movable"],
      ]);

      const noop = await room.api.post(`${PATH}/${parent.id}/move`, {
        location_id: binAId,
        revision: allowedBody.item.revision,
      });
      expect(noop.status).toBe(200);
      expect((noop.body as MoveResponse).item.revision).toBe(
        allowedBody.item.revision,
      );

      expect(
        (
          await room.api.post(`${PATH}/${parent.id}/move`, {
            location_id: fullBin.id,
            revision: allowedBody.item.revision,
          })
        ).status,
      ).toBe(409);
      expect(
        (
          await room.api.post(`${PATH}/${accCheckedOut.id}/move`, {
            location_id: binAId,
            revision: 2,
          })
        ).status,
      ).toBe(409);
      expect(
        (
          await room.api.post(`${PATH}/${parent.id}/move`, {
            location_id: binBId,
            revision: 1,
          })
        ).status,
      ).toBe(409);
      expect(
        (
          await room.api.post(`${PATH}/${parent.id}/move`, {
            location_id: 99999,
            revision: allowedBody.item.revision,
          })
        ).status,
      ).toBe(422);
      expect(
        (
          await room.api.post(`${PATH}/99999/move`, {
            location_id: binAId,
            revision: 1,
          })
        ).status,
      ).toBe(404);
    });

    it("replays a checkout from a manual reservation and the check-in that followed it", async () => {
      const room = await stockRoom();
      const item = await addItem(room.api, itemBody(room));
      const send = (event: string, revision: number) =>
        room.api.post(`${PATH}/${item.id}/transition`, {
          event,
          idempotency_key: `history-${event}`,
          revision,
        });
      expect((await send("check_out", 1)).status).toBe(200);
      await runWrite(
        sql`UPDATE stock_movements SET from_status = 'reserved'
            WHERE idempotency_key = 'history-check_out'`,
      );
      expect((await send("check_in", 2)).status).toBe(200);
      const replays = [await send("check_out", 1), await send("check_in", 2)];
      for (const replay of replays) {
        expect(replay).toMatchObject({
          body: { item: { revision: 3, status: "available" }, replayed: true },
          status: 200,
        });
      }
    });

    it("replays idempotent moves and transitions without duplicate writes and rejects mismatched reuse with 409", async () => {
      const room = await stockRoom();
      const bin2 = await addLocation(room.api, ["bin", "B2"]);
      const bin3 = await addLocation(room.api, ["bin", "B3"]);
      const item = await addItem(
        room.api,
        itemBody(room, { sku: "IDEM-ITEM" }),
      );
      const other = await addItem(room.api, itemBody(room, { sku: "OTHER-1" }));

      const moveWithKey = (idempotency_key: unknown) =>
        room.api.post(`${PATH}/${item.id}/move`, {
          idempotency_key,
          location_id: bin2.id,
          revision: 1,
        });
      const shape = "idempotency_key must be 8 to 64 URL-safe characters";
      for (const [key, error] of [
        [123, "idempotency_key must be text"],
        ["1234567", shape],
        ["a".repeat(65), shape],
        ["bad key!", shape],
      ] as const) {
        const refused = await moveWithKey(key);
        expect(refused.status).toBe(422);
        expect(refused.body).toEqual({ error });
      }

      const move1 = await room.api.post(`${PATH}/${item.id}/move`, {
        idempotency_key: "move-idem-key-001",
        location_id: bin2.id,
        revision: 1,
      });
      expect(move1.status).toBe(200);
      const revAfterMove = (move1.body as MoveResponse).item.revision;

      const moveReplay = await room.api.post(`${PATH}/${item.id}/move`, {
        idempotency_key: "move-idem-key-001",
        location_id: bin2.id,
        revision: 1,
      });
      expect(moveReplay.status).toBe(200);
      expect((moveReplay.body as MoveResponse).replayed).toBe(true);
      expect((moveReplay.body as MoveResponse).item.revision).toBe(
        revAfterMove,
      );

      expect(
        (
          await room.api.post(`${PATH}/${item.id}/move`, {
            idempotency_key: "move-idem-key-001",
            location_id: bin3.id,
            revision: revAfterMove,
          })
        ).status,
      ).toBe(409);
      expect(
        (
          await room.api.post(`${PATH}/${other.id}/move`, {
            idempotency_key: "move-idem-key-001",
            location_id: bin2.id,
            revision: 1,
          })
        ).status,
      ).toBe(409);
      expect(
        (
          await room.api.post(`${PATH}/${item.id}/transition`, {
            event: "check_out",
            idempotency_key: "move-idem-key-001",
            revision: revAfterMove,
          })
        ).status,
      ).toBe(409);

      const tr1 = await room.api.post(`${PATH}/${item.id}/transition`, {
        event: "check_out",
        idempotency_key: "trans-idem-key-001",
        revision: revAfterMove,
      });
      expect(tr1.status).toBe(200);
      expect(tr1.body).toMatchObject({ replayed: false });
      const revAfterTrans = (tr1.body as { item: { revision: number } }).item
        .revision;

      const trReplay = await room.api.post(`${PATH}/${item.id}/transition`, {
        event: "check_out",
        idempotency_key: "trans-idem-key-001",
        revision: revAfterMove,
      });
      expect(trReplay.status).toBe(200);
      expect(trReplay.body).toMatchObject({
        item: { revision: revAfterTrans, status: "checked_out" },
        replayed: true,
      });

      expect(
        (
          await room.api.post(`${PATH}/${item.id}/transition`, {
            event: "check_in",
            idempotency_key: "trans-idem-key-001",
            revision: revAfterTrans,
          })
        ).status,
      ).toBe(409);
    });
  },
);

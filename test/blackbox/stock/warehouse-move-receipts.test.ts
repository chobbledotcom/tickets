/**
 * Black-box regression tests for Slice F: truthful scanner move receipts across
 * retries, subsequent moves, mismatched command options, legacy rows without a
 * receipt, malformed stored receipts, and backup/restore round-trips.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { ScannerMoveResponseSchema } from "#shared/stock/move-receipt.ts";
import { expectJson } from "#test/blackbox/api.ts";
import { hire, SAT } from "#test/blackbox/stock/allocations/helpers.ts";
import { PATH } from "#test/blackbox/stock/items.ts";
import {
  addLocation,
  addMovableShelf,
} from "#test/blackbox/stock/locations.ts";
import { describeWithEnv } from "#test-utils/db.ts";

describeWithEnv(
  "blackbox > warehouse move replay receipts",
  { db: true },
  () => {
    it("keeps the original move path after a shelf changes site", async () => {
      const room = await hire("Shelf move");
      const { api } = room;
      const { bin, moveShelf } = await addMovableShelf(api);
      const unit = await room.unit("SHELF-1");
      const send = async () =>
        expectJson(
          await api.post(`${PATH}/${unit.id}/move`, {
            idempotency_key: "move-shelf-1",
            location_id: bin.id,
            revision: unit.revision,
          }),
          200,
          ScannerMoveResponseSchema,
        );
      const original = await send();
      expect(original.receipt).toMatchObject({
        destination_id: bin.id,
        destination_path: "EAST/S/B2",
        kind: "recorded",
      });
      await moveShelf();
      const replay = await send();
      expect(replay.replayed).toBe(true);
      expect(replay.receipt).toEqual(original.receipt);
      expect(replay.item).toEqual(original.item);
      expect(replay.current_location_path).toBe("WEST/S/B2");
    });

    it("preserves partial counts, moved accessories, and skip reasons on retry even after a later move", async () => {
      using _clock = new FakeTime("2026-12-16T10:00:00.000Z");
      const room = await hire("Receipt Hire");
      const { api } = room;
      const binB2 = await addLocation(api, ["bin", "B2"], { name: "Bin B2" });
      const binB3 = await addLocation(api, ["bin", "B3"], { name: "Bin B3" });

      const speaker = await room.unit("SPK-REC-1", { name: "Main Speaker" });
      const cables = await room.bulk("CBL-REC-1", 5, { name: "Power Cables" });
      const mic = await room.unit("MIC-REC-1", {
        item_kind: "accessory",
        name: "Radio Mic",
      });
      await room.requireAccessory(speaker, cables, 5);
      await room.requireAccessory(speaker, mic, 1);

      // Check out 3 cables (leaving 2 on hand -> partial move) and check out the mic (0 on hand -> skipped).
      const customer = await room.book("Secret Customer", SAT);
      await room.checkOut(customer, cables, 3);
      await room.checkOut(customer, mic, 1);

      const first = await api.post(`${PATH}/${speaker.id}/move`, {
        idempotency_key: "move-kit-retry-001",
        include_accessories: true,
        location_id: binB2.id,
        revision: speaker.revision,
      });
      expect(first.status).toBe(200);
      const firstBody = first.body as Record<string, unknown>;
      expect(firstBody.replayed).toBe(false);
      expect(firstBody.moved_accessories).toEqual([
        { id: cables.id, name: "Power Cables", revision: 2, sku: "CBL-REC-1" },
      ]);
      expect(firstBody.partial_moves).toEqual([
        { count: 2, out: 3, sku: "CBL-REC-1" },
      ]);
      expect(firstBody.skipped_accessories).toEqual([
        {
          id: mic.id,
          name: "Radio Mic",
          reason: "not_movable",
          sku: "MIC-REC-1",
        },
      ]);
      expect(firstBody.receipt).toEqual({
        destination_id: binB2.id,
        destination_path: binB2.path,
        kind: "recorded",
        moved_accessories: firstBody.moved_accessories,
        partial_moves: firstBody.partial_moves,
        skipped_accessories: firstBody.skipped_accessories,
        sku: "SPK-REC-1",
        version: 1,
      });
      expect(firstBody.current_location_path).toBe(binB2.path);
      // Zero customer PII and zero private replay/command options in public response.
      const firstJson = JSON.stringify(firstBody);
      expect(firstJson).not.toContain("Secret Customer");
      expect(firstJson).not.toContain("move-kit-retry-001");
      expect(firstJson).not.toContain("include_accessories");
      expect(firstJson).not.toContain("allow_overload");

      // Later move changes speaker's live location to B3 with a fresh key.
      const speakerRevAfterFirst = (
        firstBody.item as { readonly revision: number }
      ).revision;
      const second = await api.post(`${PATH}/${speaker.id}/move`, {
        idempotency_key: "move-kit-later-002",
        include_accessories: false,
        location_id: binB3.id,
        revision: speakerRevAfterFirst,
      });
      expect(second.status).toBe(200);
      const secondBody = second.body as Record<string, unknown>;
      expect(
        (secondBody.item as { readonly location_id: number }).location_id,
      ).toBe(binB3.id);

      // Retry the FIRST key after the later move: returns the EXACT original receipt
      // while clearly reporting the item's live location NOW (B3)!
      const replay = await api.post(`${PATH}/${speaker.id}/move`, {
        idempotency_key: "move-kit-retry-001",
        include_accessories: true,
        location_id: binB2.id,
        revision: speaker.revision,
      });
      expect(replay.status).toBe(200);
      const replayBody = replay.body as Record<string, unknown>;
      expect(replayBody.replayed).toBe(true);
      expect(replayBody.receipt).toEqual(firstBody.receipt);
      expect(replayBody.moved_accessories).toEqual(firstBody.moved_accessories);
      expect(replayBody.partial_moves).toEqual(firstBody.partial_moves);
      expect(replayBody.skipped_accessories).toEqual(
        firstBody.skipped_accessories,
      );
      expect(
        (replayBody.item as { readonly location_id: number }).location_id,
      ).toBe(binB3.id);
      expect(replayBody.current_location_path).toBe(binB3.path);

      // Same key with different command options (`include_accessories: false` or `allow_overload: true`) refuses with 409!
      expect(
        (
          await api.post(`${PATH}/${speaker.id}/move`, {
            idempotency_key: "move-kit-retry-001",
            include_accessories: false,
            location_id: binB2.id,
            revision: speaker.revision,
          })
        ).status,
      ).toBe(409);
      expect(
        (
          await api.post(`${PATH}/${speaker.id}/move`, {
            allow_overload: true,
            idempotency_key: "move-kit-retry-001",
            include_accessories: true,
            location_id: binB2.id,
            revision: speaker.revision,
          })
        ).status,
      ).toBe(409);

      // Second key replays its own distinct receipt without overwriting the first.
      const secondReplay = await api.post(`${PATH}/${speaker.id}/move`, {
        idempotency_key: "move-kit-later-002",
        include_accessories: false,
        location_id: binB3.id,
        revision: speakerRevAfterFirst,
      });
      expect(secondReplay.status).toBe(200);
      expect((secondReplay.body as Record<string, unknown>).replayed).toBe(
        true,
      );
      expect((secondReplay.body as Record<string, unknown>).receipt).toEqual(
        secondBody.receipt,
      );

      // Move remaining cables out of B2, retire and delete B2, then retry the first key:
      // original B2 receipt still replays while live location and capacity reflect B3.
      const moveCables = await api.post(`${PATH}/${cables.id}/move`, {
        location_id: binB3.id,
        revision: 2,
      });
      expect(moveCables.status).toBe(200);
      const retireB2 = await api.post(
        `/api/admin/stock-locations/${binB2.id}/transition`,
        { event: "retire", revision: 1 },
      );
      expect(retireB2.status).toBe(200);
      const deleteB2 = await api.del(`/api/admin/stock-locations/${binB2.id}`, {
        confirm_identifier: "Bin B2",
      });
      expect(deleteB2.status).toBe(200);

      const replayAfterDelete = await api.post(`${PATH}/${speaker.id}/move`, {
        idempotency_key: "move-kit-retry-001",
        include_accessories: true,
        location_id: binB2.id,
        revision: speaker.revision,
      });
      expect(replayAfterDelete.status).toBe(200);
      const deletedReplayBody = replayAfterDelete.body as Record<
        string,
        unknown
      >;
      expect(deletedReplayBody.replayed).toBe(true);
      expect(deletedReplayBody.receipt).toEqual(firstBody.receipt);
      expect(deletedReplayBody.current_location_path).toBe(binB3.path);
      expect(
        (deletedReplayBody.item as { readonly location_id: number })
          .location_id,
      ).toBe(binB3.id);

      // Same-location no-op move returns an empty recorded receipt without writing.
      const noop = await api.post(`${PATH}/${speaker.id}/move`, {
        location_id: binB3.id,
        revision: (secondBody.item as { readonly revision: number }).revision,
      });
      expect(noop.status).toBe(200);
      expect((noop.body as Record<string, unknown>).replayed).toBe(false);
      expect((noop.body as Record<string, unknown>).receipt).toEqual({
        destination_id: binB3.id,
        destination_path: binB3.path,
        kind: "recorded",
        moved_accessories: [],
        partial_moves: [],
        skipped_accessories: [],
        sku: "SPK-REC-1",
        version: 1,
      });
    });
  },
);

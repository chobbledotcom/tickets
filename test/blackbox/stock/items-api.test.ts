/**
 * Stock items over the admin JSON API: add, list, read, change, and delete,
 * with the rules of the listing, the location, and the quantity.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  addItem,
  addRetiredItem,
  changeItem,
  type ItemRefusalKey,
  itemBody,
  itemRefusal,
  itemSnapshot,
  listedItems,
  PATH,
  readsItem,
  savedItem,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import {
  addLocation,
  answersOf,
  listed,
  moveLocation,
  NO_REVISION,
  raced,
  refusal,
  refusalOf,
} from "#test/blackbox/stock/locations.ts";
import { addPool } from "#test/blackbox/stock/pools.ts";
import { activityMessages } from "#test-utils/activity-log.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { emptyResultSet } from "#test-utils/db-helpers/result-set.ts";
import { aroundDbRead } from "#test-utils/db-helpers/row-check.ts";

const LISTING_FIELD_ERROR =
  "Do not send listing_id on a stock item. Use /api/admin/stock-items/:itemId/listings instead.";

/* jscpd:ignore-start -- static data, not code */
/** An add that a rule refuses: what the body changes, and the rule. The
 *  room already holds the item TENT-01. */
const REFUSED_ADDS: readonly (readonly [
  Record<string, unknown>,
  ItemRefusalKey,
])[] = [
  [{ sku: " tent-01 " }, "sku_taken"],
  [{ location_id: 999 }, "location_missing"],
  [{ pool_id: 999 }, "pool_missing"],
  [{ quantity: 2 }, "quantity_unit"],
  [{ quantity: 0 }, "quantity_unit"],
];

/** A body that the API refuses before the rules read it. */
const BAD_ADDS: readonly (readonly [Record<string, unknown>, string])[] = [
  [{ sku: undefined }, "sku is required"],
  [{ name: undefined }, "name is required"],
  [{ location_id: undefined }, "location_id is required"],
  [{ listing_id: 3 }, LISTING_FIELD_ERROR],
  [{ sku: "  " }, "sku is required"],
  [{ item_kind: "spare" }, "item_kind has an invalid value"],
  [{ tracking_mode: "pallet" }, "tracking_mode has an invalid value"],
  [{ quantity: -1 }, "quantity has an invalid value"],
  [{ quantity: 1.5 }, "quantity has an invalid value"],
  [
    { quantity: 1_000_001, tracking_mode: "bulk" },
    "quantity has an invalid value",
  ],
  [{ location_id: 0 }, "location_id has an invalid value"],
  [{ pool_id: 0 }, "pool_id has an invalid value"],
  [{ pool_id: 1.5 }, "pool_id has an invalid value"],
  [{ weight_g: 1_000_000_001 }, "weight_g has an invalid value"],
  [{ length_mm: 100_001 }, "length_mm has an invalid value"],
  [{ sku: "A".repeat(65) }, "SKU must be 64 characters or fewer"],
];

const STALE =
  "This stock item changed after you opened it. Open it again, then make your changes.";

/** A change that the API refuses whatever the item holds. */
const BAD_CHANGES: readonly (readonly [
  Record<string, unknown>,
  number,
  string,
])[] = [
  [{ revision: 1, sku: "  " }, 400, "sku cannot be empty"],
  [{ listing_id: null, revision: 1 }, 400, LISTING_FIELD_ERROR],
  [{ quantity: 1_000_001, revision: 1 }, 400, "quantity has an invalid value"],
  [{ name: "Late", revision: 0 }, 400, NO_REVISION],
  [{ name: "Late", revision: 1.5 }, 400, NO_REVISION],
  [{ name: "Late" }, 409, STALE],
  [{ name: "Late", revision: 2 }, 409, STALE],
];
/* jscpd:ignore-end */

describeWithEnv("stock items over the admin API", { db: true }, () => {
  describe("add", () => {
    it("answers 201 with the item as saved, its SKU in capitals", async () => {
      const room = await stockRoom();
      const tent = await addItem(
        room.api,
        itemBody(room, { sku: " tent-01 " }),
      );
      const measures = {
        height_mm: 300,
        length_mm: 100,
        weight_g: 250,
        width_mm: 200,
      };
      const pegs = await addItem(room.api, {
        ...measures,
        description: "Steel pegs",
        item_kind: "accessory",
        location_id: room.bin.id,
        name: "Pegs",
        quantity: 40,
        sku: "PEG",
        tracking_mode: "bulk",
      });
      expect([tent, pegs]).toEqual([
        {
          attribute_option_ids: [],
          description: "",
          height_mm: null,
          id: tent.id,
          item_kind: "primary",
          length_mm: null,
          location_id: room.bin.id,
          name: "Tent one",
          pool_id: null,
          quantity: 1,
          revision: 1,
          scan_token: tent.scan_token,
          sku: "TENT-01",
          status: "available",
          tracking_mode: "unit",
          weight_g: null,
          width_mm: null,
        },
        {
          ...measures,
          attribute_option_ids: [],
          description: "Steel pegs",
          id: pegs.id,
          item_kind: "accessory",
          location_id: room.bin.id,
          name: "Pegs",
          pool_id: null,
          quantity: 40,
          revision: 1,
          scan_token: pegs.scan_token,
          sku: "PEG",
          status: "available",
          tracking_mode: "bulk",
        },
      ]);
      expect(savedItem(await room.api.get(`${PATH}/${pegs.id}`))).toEqual(pegs);
      expect(await listedItems(room.api)).toEqual([tent, pegs]);
    });

    it("answers the status and the message of each rule, and adds nothing", async () => {
      const room = await stockRoom();
      const tent = await addItem(room.api, itemBody(room));
      const answers = await answersOf(REFUSED_ADDS, ([body]) =>
        room.api.post(PATH, itemBody(room, { sku: "TENT-02", ...body })),
      );
      expect(answers).toEqual(REFUSED_ADDS.map(([, key]) => itemRefusal(key)));
      expect(await listedItems(room.api)).toEqual([tent]);
    });

    it("answers 400 for a field that is missing or out of range", async () => {
      const room = await stockRoom();
      const answers = await answersOf(BAD_ADDS, ([body]) =>
        room.api.post(PATH, itemBody(room, body)),
      );
      expect(answers).toEqual(BAD_ADDS.map(([, message]) => [400, message]));
      expect(await listedItems(room.api)).toEqual([]);
    });

    it("of two adds of one SKU sent together, exactly one is saved", async () => {
      const room = await stockRoom();
      const answers = await raced(
        ["TENT-01", "tent-01"].map((sku) =>
          room.api.post(PATH, itemBody(room, { sku })),
        ),
      );
      expect(answers).toEqual([[201, null], itemRefusal("sku_taken")]);
      expect((await listedItems(room.api)).map((row) => row.sku)).toEqual([
        "TENT-01",
      ]);
    });
  });

  describe("change", () => {
    it("writes the fields that the body names, and adds one to the revision", async () => {
      const room = await stockRoom();
      const tent = await addItem(room.api, itemBody(room));
      const changes = { name: "Tent A", sku: "tent-a", weight_g: 9000 };
      const saved = savedItem(
        await changeItem(room.api, tent.id, { ...changes, revision: 1 }),
      );
      expect(saved).toEqual({
        ...tent,
        ...changes,
        revision: 2,
        sku: "TENT-A",
      });
      const cleared = await changeItem(room.api, tent.id, {
        revision: 2,
        weight_g: null,
      });
      expect(cleared.status).toBe(200);
      expect(await listedItems(room.api)).toEqual([
        { ...saved, revision: 3, weight_g: null },
      ]);
    });

    it("updates the new item from its primary revision when the replica cannot see it", async () => {
      const room = await stockRoom();
      const tent = await addItem(room.api, itemBody(room, { weight_g: 500 }));
      using _replica = aroundDbRead(readsItem, () =>
        Promise.resolve(emptyResultSet()),
      );
      expect(await room.api.statusOf("GET", `${PATH}/${tent.id}`)).toBe(404);
      const bad = await changeItem(room.api, tent.id, { revision: 0 });
      expect(refusalOf(bad)).toEqual([400, NO_REVISION]);
      const saved = savedItem(
        await changeItem(room.api, tent.id, {
          name: "New tent name",
          revision: tent.revision,
        }),
      );
      expect(saved).toEqual({ ...tent, name: "New tent name", revision: 2 });
    });

    it("answers 404 for a bad edit after deletion even if the replica still shows the item", async () => {
      const room = await stockRoom();
      const tent = await addRetiredItem(room.api, itemBody(room));
      const path = `${PATH}/${tent.id}`;
      const snapshot = await itemSnapshot(room.api, tent.id);
      const removed = await room.api.del(path, {
        confirm_identifier: tent.name,
      });
      expect(removed.status).toBe(200);
      using _replica = aroundDbRead(readsItem, async () => snapshot);
      expect(savedItem(await room.api.get(path))).toEqual(tent);
      const bad = await room.api.put(path, { revision: 0 });
      expect(refusalOf(bad)).toEqual([404, "Item not found"]);
    });

    it("does not restore an omitted field from an older replica revision", async () => {
      const room = await stockRoom();
      const tent = await addItem(room.api, itemBody(room, { weight_g: 500 }));
      const pool = await addPool(room.api, "Bell tents");
      const path = `${PATH}/${tent.id}`;
      const snapshot = await itemSnapshot(room.api, tent.id);
      const current = savedItem(
        await changeItem(room.api, tent.id, {
          pool_id: pool.id,
          revision: tent.revision,
          weight_g: 900,
        }),
      );
      const expected = {
        ...tent,
        name: "Tent A",
        pool_id: pool.id,
        revision: 3,
        weight_g: 900,
      };
      {
        using _replica = aroundDbRead(readsItem, async () => snapshot);
        expect(savedItem(await room.api.get(path))).toEqual(tent);
        const changed = await changeItem(room.api, tent.id, {
          name: "Tent A",
          revision: current.revision,
        });
        expect(savedItem(changed)).toEqual(expected);
      }
      expect(await listedItems(room.api)).toEqual([expected]);
    });

    it("refuses a blank field, a body with no revision, and an old or a later revision", async () => {
      const room = await stockRoom();
      const tent = await addItem(room.api, itemBody(room));
      const answers = await answersOf(BAD_CHANGES, ([body]) =>
        changeItem(room.api, tent.id, body),
      );
      expect(answers).toEqual(
        BAD_CHANGES.map(([, status, message]) => [status, message]),
      );
      expect(await listedItems(room.api)).toEqual([tent]);
    });

    it("of two changes that read one revision and are sent together, exactly one is saved", async () => {
      const room = await stockRoom();
      const tent = await addItem(room.api, itemBody(room));
      const edits = [{ name: "Tent A" }, { weight_g: 750 }];
      const answers = await Promise.all(
        edits.map((edit) =>
          changeItem(room.api, tent.id, { ...edit, revision: 1 }),
        ),
      );
      expect(answers.map(refusalOf).toSorted()).toEqual([
        [200, null],
        itemRefusal("stale"),
      ]);
      const winner = answers.findIndex((answer) => answer.status === 200);
      expect(await listedItems(room.api)).toEqual([
        { ...tent, ...edits[winner], revision: 2 },
      ]);
    });

    it("a new main item needs no listing", async () => {
      const room = await stockRoom();
      const spare = await addItem(room.api, {
        location_id: room.bin.id,
        name: "Spare tent",
        sku: "TENT-02",
      });
      expect(
        (await listedItems(room.api)).map((row) => [row.sku, row.item_kind]),
      ).toEqual([["TENT-02", "primary"]]);
      expect(spare.revision).toBe(1);
    });

    it("refuses the SKU of another item, and keeps its own", async () => {
      const room = await stockRoom();
      const tent = await addItem(room.api, itemBody(room));
      const other = await addItem(room.api, itemBody(room, { sku: "TENT-02" }));
      const taken = await changeItem(room.api, other.id, {
        revision: 1,
        sku: "tent-01",
      });
      const own = await changeItem(room.api, tent.id, {
        name: "Renamed",
        revision: 1,
        sku: "tent-01",
      });
      expect([refusalOf(taken), own.status]).toEqual([
        itemRefusal("sku_taken"),
        200,
      ]);
    });

    it("answers 404 for an item that does not exist", async () => {
      const room = await stockRoom();
      const answers = await Promise.all([
        room.api.statusOf("GET", `${PATH}/9`),
        room.api.statusOf("PUT", `${PATH}/9`, { name: "X", revision: 1 }),
        room.api.statusOf("DELETE", `${PATH}/9`, { confirm_identifier: "X" }),
      ]);
      expect(answers).toEqual([404, 404, 404]);
    });
  });

  describe("the location of an item", () => {
    it("a location that is full takes no item, but keeps the items that it holds", async () => {
      const room = await stockRoom();
      const tent = await addItem(room.api, itemBody(room));
      const shelf = await addLocation(room.api, ["shelf", "S1"]);
      await moveLocation(room.api, room.bin.id, "mark_full", 1);
      await moveLocation(room.api, shelf.id, "mark_full", 1);
      const answers = await answersOf(
        [
          () => room.api.post(PATH, itemBody(room, { sku: "TENT-02" })),
          () => changeItem(room.api, tent.id, { name: "Stays", revision: 1 }),
          () =>
            changeItem(room.api, tent.id, {
              location_id: shelf.id,
              revision: 2,
            }),
        ],
        (send) => send(),
      );
      expect(answers).toEqual([
        itemRefusal("location_closed"),
        [200, null],
        itemRefusal("location_closed"),
      ]);
    });

    it("keeps a bin in use after one of two items leaves, until the last item moves", async () => {
      const room = await stockRoom();
      const first = await addRetiredItem(
        room.api,
        itemBody(room, { name: "Old tent", sku: "OLD" }),
      );
      const tent = await addItem(room.api, itemBody(room));
      const shelf = await addLocation(room.api, ["shelf", "S1"]);
      const removed = await room.api.del(`${PATH}/${first.id}`, {
        confirm_identifier: first.name,
      });
      expect(removed.status).toBe(200);
      expect(await listedItems(room.api)).toEqual([tent]);
      const held = await moveLocation(room.api, room.bin.id, "retire", 1);
      await changeItem(room.api, tent.id, {
        location_id: shelf.id,
        revision: 1,
      });
      const empty = await moveLocation(room.api, room.bin.id, "retire", 1);
      expect([refusalOf(held), empty.status]).toEqual([
        refusal("not_empty"),
        200,
      ]);
      const late = await room.api.post(
        PATH,
        itemBody(room, { sku: "TENT-02" }),
      );
      expect(refusalOf(late)).toEqual(itemRefusal("location_closed"));
    });

    it("commits either putaway or retirement when both target the same bin", async () => {
      const room = await stockRoom();
      const answers = await raced([
        room.api.post(PATH, itemBody(room)),
        moveLocation(room.api, room.bin.id, "retire", room.bin.revision),
      ]);
      const items = await listedItems(room.api);
      const locations = await listed(room.api);
      expect(answers).toEqual(
        items.length === 0
          ? [[200, null], itemRefusal("location_closed")]
          : [[201, null], refusal("not_empty")],
      );
      expect(locations.map(({ status }) => status)).toEqual([
        items.length === 0 ? "retired" : "active",
      ]);
    });
  });

  describe("delete", () => {
    it("deletes an item only when the confirmation names it, and frees its SKU", async () => {
      const room = await stockRoom();
      const tent = await addRetiredItem(room.api, itemBody(room));
      const path = `${PATH}/${tent.id}`;
      const wrong = await room.api.statusOf("DELETE", path, {
        confirm_identifier: "Tent two",
      });
      const kept = (await listedItems(room.api)).length;
      const right = await room.api.statusOf("DELETE", path, {
        confirm_identifier: "Tent one",
      });
      expect([wrong, kept, right]).toEqual([400, 1, 200]);
      expect((await addItem(room.api, itemBody(room))).sku).toBe("TENT-01");
    });

    it("records one deletion when two owners confirm the same item", async () => {
      const room = await stockRoom();
      const tent = await addRetiredItem(room.api, itemBody(room));
      const results = await Promise.all(
        [tent.name, tent.name].map((confirm_identifier) =>
          room.api.statusOf("DELETE", `${PATH}/${tent.id}`, {
            confirm_identifier,
          }),
        ),
      );
      expect(results.toSorted()).toEqual([200, 404]);
      expect(await listedItems(room.api)).toEqual([]);
      expect(
        (await activityMessages()).filter(
          (line) => line === "Stock item 'Tent one' deleted",
        ),
      ).toEqual(["Stock item 'Tent one' deleted"]);
    });

    it("a listing cannot be deleted while a stock item is linked to it", async () => {
      const room = await stockRoom();
      const tent = await addItem(room.api, itemBody(room));
      await room.api.post(`${PATH}/${tent.id}/listings`, {
        listing_id: room.listing.id,
      });
      const listing = `/api/admin/listings/${room.listing.id}`;
      const body = { confirm_identifier: "Tent" };
      const held = await room.api.del(listing, body);
      await room.api.del(`${PATH}/${tent.id}/listings/${room.listing.id}`, {
        confirm_identifier: "Tent",
      });
      const free = await room.api.del(listing, body);
      expect([refusalOf(held), free.status]).toEqual([
        [
          400,
          "This listing still needs stock. Detach all stock items and pools first.",
        ],
        200,
      ]);
    });
  });
});

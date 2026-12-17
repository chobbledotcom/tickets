/**
 * The move of a stock item: an operator chooses another location on the page
 * of an item, or another system names one over the admin JSON API. Each move
 * adds one row to the History table of the item.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { sql } from "#db/sql.ts";
import { t } from "#i18n";
import type { StockLocationTransition } from "#shared/stock/commands.ts";
import type { StockItemTransition } from "#shared/stock/items.ts";
import { errorOn, recordForms } from "#test/blackbox/record-pages.ts";
import { followed } from "#test/blackbox/settings.ts";
import { hire, SAT } from "#test/blackbox/stock/allocations/helpers.ts";
import {
  addItem,
  changeItem,
  expectKeptWithoutHistory,
  historyOf,
  type ItemRefusalKey,
  itemBody,
  itemRefusal,
  LIST,
  listedItems,
  moveItem,
  savedItem,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import {
  addLocation,
  answersOf,
  inTurn,
  moveLocation,
  refusalOf,
  removeLocation,
} from "#test/blackbox/stock/locations.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { writeBeforeTransaction } from "#test-utils/db-helpers/stub-transaction.ts";
import { rawDbClient } from "#test-utils/raw-db.ts";

const { save } = recordForms(LIST);

type ItemEvent = StockItemTransition["event"];
type LocationEvent = StockLocationTransition["event"];

/* jscpd:ignore-start -- static data, not code */
/** The event that brings a new item to each status, and the answer of a
 *  move of an item in that status. Null means that the item moves. */
const MOVES_BY_STATUS: readonly (readonly [
  ItemEvent | null,
  ItemRefusalKey | null,
])[] = [
  [null, null],
  ["start_maintenance", null],
  ["report_damaged", null],
  ["check_out", "not_movable"],
  ["dispatch_transfer", "not_movable"],
  ["report_missing", "not_movable"],
  ["retire", "not_movable"],
];

/** The event that changes the second bin, the event that changes the item,
 *  and the answer of a move of the item into that bin. */
const MOVES_BY_LOCATION: readonly (readonly [
  LocationEvent,
  ItemEvent | null,
  ItemRefusalKey | null,
])[] = [
  ["quarantine", null, "location_closed"],
  ["quarantine", "report_damaged", null],
  ["quarantine", "start_maintenance", null],
  ["mark_full", "report_damaged", "location_closed"],
  ["start_maintenance", "start_maintenance", "location_closed"],
];
/* jscpd:ignore-end */

/** A room with a second bin, B2, and one item in the first bin: Tent one,
 *  Available, at revision 1. */
const roomWithTwoBins = async () => {
  const room = await stockRoom();
  const second = await addLocation(room.api, ["bin", "B2"]);
  return { ...room, second, tent: await addItem(room.api, itemBody(room)) };
};
type TwoBins = Awaited<ReturnType<typeof roomWithTwoBins>>;

/** Add one more item in the first bin, and fire one event on it. */
const itemAfter = async (
  room: TwoBins,
  at: number,
  event: ItemEvent | null,
) => {
  const item = await addItem(
    room.api,
    itemBody(room, { name: `Tent ${at}`, sku: `MOVE-${at}` }),
  );
  return event === null
    ? item
    : savedItem(await moveItem(room.api, item.id, event, item.revision));
};

/** The answer that a table row expects: the refusal, or the plain success. */
const wanted = (key: ItemRefusalKey | null): [number, string | null] =>
  key === null ? [200, null] : itemRefusal(key);

describeWithEnv("the move of a stock item", { db: true }, () => {
  describe("over the admin API", () => {
    it("a save that names another location moves the item, and the history names both locations", async () => {
      const { api, app, second, tent } = await roomWithTwoBins();
      const moved = savedItem(
        await changeItem(api, tent.id, { location_id: second.id, revision: 1 }),
      );
      expect(moved).toEqual({ ...tent, location_id: second.id, revision: 2 });
      expect(await listedItems(api)).toEqual([moved]);
      expect(await historyOf(app, tent.id)).toEqual([
        ["Moved", "B1", "B2"],
        ["Added", "—", "B1"],
      ]);
    });

    it("a save that keeps the location adds no row to the history", async () => {
      const { api, app, bin, tent } = await roomWithTwoBins();
      await changeItem(api, tent.id, {
        location_id: bin.id,
        name: "Tent A",
        revision: 1,
      });
      expect(await historyOf(app, tent.id)).toEqual([["Added", "—", "B1"]]);
    });

    it("only an item in the warehouse moves", async () => {
      const room = await roomWithTwoBins();
      const answers = await inTurn(
        [...MOVES_BY_STATUS.entries()],
        async ([at, [event]]) => {
          const item = await itemAfter(room, at, event);
          const answer = await changeItem(room.api, item.id, {
            location_id: room.second.id,
            revision: item.revision,
          });
          const [newest = []] = await historyOf(room.app, item.id);
          return { answer: refusalOf(answer), newest: newest[0] };
        },
      );
      expect(answers.map(({ answer }) => answer)).toEqual(
        MOVES_BY_STATUS.map(([, refusal]) => wanted(refusal)),
      );
      expect(answers.map(({ newest }) => newest)).toEqual(
        MOVES_BY_STATUS.map(([event, refusal]) => {
          if (refusal === null) return "Moved";
          return event === null ? "Added" : "Status changed";
        }),
      );
    });

    it("moves a reserved unit to an open bin but not into quarantine", async () => {
      const room = await hire("Tent hire");
      const tent = await room.unit("MOVE-RES");
      const order = await room.book("Alice", SAT);
      await room.reserve(order, tent);
      const reserved = await room.current(tent);
      expect(reserved.status).toBe("reserved");
      const closed = await addLocation(room.api, ["bin", "Q1"]);
      await moveLocation(room.api, closed.id, "quarantine", closed.revision);
      const open = await addLocation(room.api, ["bin", "B2"]);
      const answers = await answersOf([closed, open], (bin) =>
        changeItem(room.api, tent.id, {
          location_id: bin.id,
          revision: reserved.revision,
        }),
      );
      expect(answers).toEqual([itemRefusal("location_closed"), [200, null]]);
      expect(await historyOf(room.app, tent.id)).toEqual([
        ["Moved", "B1", "B2"],
        ["Status changed", "Available", "Reserved"],
        ["Added", "—", "B1"],
      ]);
    });

    it("an item that cannot move keeps its other changes in place", async () => {
      const { api, tent } = await roomWithTwoBins();
      await moveItem(api, tent.id, "check_out", 1);
      const saved = savedItem(
        await changeItem(api, tent.id, { name: "Tent away", revision: 2 }),
      );
      expect(saved).toEqual({
        ...tent,
        name: "Tent away",
        revision: 3,
        status: "checked_out",
      });
    });

    it("a location in quarantine takes only an item that is out of use", async () => {
      const room = await roomWithTwoBins();
      const answers = await inTurn(
        [...MOVES_BY_LOCATION.entries()],
        async ([at, [locationEvent, itemEvent]]) => {
          const shelf = await addLocation(room.api, ["bin", `Q${at}`]);
          await moveLocation(room.api, shelf.id, locationEvent, 1);
          const item = await itemAfter(room, at, itemEvent);
          return refusalOf(
            await changeItem(room.api, item.id, {
              location_id: shelf.id,
              revision: item.revision,
            }),
          );
        },
      );
      expect(answers).toEqual(
        MOVES_BY_LOCATION.map(([, , refusal]) => wanted(refusal)),
      );
    });

    it("a quarantine location holding a moved damaged item cannot retire until the item leaves", async () => {
      const { api, bin, second, tent } = await roomWithTwoBins();
      await moveLocation(api, second.id, "quarantine", 1);
      await moveItem(api, tent.id, "report_damaged", 1);
      await changeItem(api, tent.id, { location_id: second.id, revision: 2 });
      expect(
        refusalOf(await moveLocation(api, second.id, "retire", 2)),
      ).toEqual([409, t("stock.location.error.not_empty")]);
      await changeItem(api, tent.id, { location_id: bin.id, revision: 3 });
      expect((await moveLocation(api, second.id, "retire", 2)).status).toBe(
        200,
      );
    });

    it("refuses a move to a location that does not exist, and a move from an old page", async () => {
      const { api, app, second, tent } = await roomWithTwoBins();
      const answers = await inTurn(
        [
          { location_id: second.id + 100, revision: 1 },
          { location_id: second.id, revision: 7 },
        ],
        async (body) => refusalOf(await changeItem(api, tent.id, body)),
      );
      expect(answers).toEqual([
        itemRefusal("location_missing"),
        itemRefusal("stale"),
      ]);
      expect(await listedItems(api)).toEqual([tent]);
      expect(await historyOf(app, tent.id)).toEqual([["Added", "—", "B1"]]);
    });

    it("keeps the item where it is when the row of history cannot be written", async () => {
      const room = await roomWithTwoBins();
      await expectKeptWithoutHistory(room, room.tent, "move", () =>
        changeItem(room.api, room.tent.id, {
          location_id: room.second.id,
          revision: 1,
        }),
      );
    });

    it("refuses the move when the location retires first", async () => {
      const { api, app, second, tent } = await roomWithTwoBins();
      using _retired = writeBeforeTransaction(
        sql`UPDATE stock_locations SET status = 'retired', revision = 2
          WHERE id = ${second.id}`,
      );
      const answer = await changeItem(api, tent.id, {
        location_id: second.id,
        revision: 1,
      });
      expect(refusalOf(answer)).toEqual(itemRefusal("location_closed"));
      expect(await listedItems(api)).toEqual([tent]);
      expect(await historyOf(app, tent.id)).toEqual([["Added", "—", "B1"]]);
    });
  });

  describe("on the page of an item", () => {
    it("a save with another Location moves the item, and the list and the history show it", async () => {
      const { api, app, second, tent } = await roomWithTwoBins();
      const landed = await followed(
        app,
        await save(app, tent.id, { locationId: String(second.id) }),
      );
      expect(landed.html).toContain("Stock item updated");
      expect(await listedItems(api)).toEqual([
        { ...tent, location_id: second.id, revision: 2 },
      ]);
      expect((await app.get(LIST)).html).toContain("<td>B2</td>");
      expect(await historyOf(app, tent.id)).toEqual([
        ["Moved", "B1", "B2"],
        ["Added", "—", "B1"],
      ]);
    });

    it("a move of an item that is away says why, and changes nothing", async () => {
      const { api, app, second, tent } = await roomWithTwoBins();
      const away = savedItem(await moveItem(api, tent.id, "check_out", 1));
      const page = await save(app, tent.id, { locationId: String(second.id) });
      expect([page.status, errorOn(page)]).toEqual([
        400,
        "None of this item is on hand. Check its status and returns before you move it.",
      ]);
      expect(await listedItems(api)).toEqual([away]);
    });

    it("names a location that is gone as a deleted location", async () => {
      const { api, app, bin, second, tent } = await roomWithTwoBins();
      await changeItem(api, tent.id, { location_id: second.id, revision: 1 });
      await moveLocation(api, bin.id, "retire", 1);
      const removed = await removeLocation(api, bin.id, bin.name);
      expect(removed.status).toBe(200);
      expect(await historyOf(app, tent.id)).toEqual([
        ["Moved", "Deleted location", "B2"],
        ["Added", "—", "Deleted location"],
      ]);
    });

    it("shows no location for an item that arrived before the history held locations", async () => {
      const { app, tent } = await roomWithTwoBins();
      await rawDbClient().execute(
        sql`UPDATE stock_movements SET to_location_id = NULL`,
      );
      expect(await historyOf(app, tent.id)).toEqual([["Added", "—", "—"]]);
    });

    it("shows a status change and a move in the same history", async () => {
      const { api, app, second, tent } = await roomWithTwoBins();
      await moveItem(api, tent.id, "report_damaged", 1);
      await changeItem(api, tent.id, { location_id: second.id, revision: 2 });
      expect(await historyOf(app, tent.id)).toEqual([
        ["Moved", "B1", "B2"],
        ["Status changed", "Available", "Damaged"],
        ["Added", "—", "B1"],
      ]);
    });
  });

  describe("the pages that explain a move", () => {
    it("the guide says how to move an item, and the schema page says which statuses move", async () => {
      const { app } = await stockRoom();
      const pages = `${(await app.get("/admin/schema")).html}${(await app.get("/admin/guide")).html}`;
      const said = [
        "guide.q.warehouse_move_stock",
        "schema.stock_items.fact.movable",
        "schema.stock_items.fact.out_of_use",
        "schema.stock_locations.fact.holds_out_of_use",
      ].filter((key) => pages.includes(t(key)));
      expect(said).toHaveLength(4);
    });
  });
});

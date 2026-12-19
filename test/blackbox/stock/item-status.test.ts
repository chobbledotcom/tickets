/**
 * The status of a stock item: an operator moves an item between Available,
 * Checked out, In transit, Under maintenance, Damaged, Missing, and
 * Retired, on its page and over the admin JSON API. Each change adds one row
 * to the History table of the item.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { sql } from "#db/sql.ts";
import { t } from "#i18n";
import type { StockItemTransition } from "#shared/stock/items.ts";
import { activityLog, followed } from "#test/blackbox/settings.ts";
import { placeHold, releaseHold } from "#test/blackbox/stock/holds.ts";
import {
  addItem,
  addRetiredItem,
  changeItem,
  expectKeptWithoutHistory,
  historyOf,
  itemBody,
  itemRefusal,
  LIST,
  listedItems,
  moveItem,
  PATH,
  readsItem,
  savedItem,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import {
  answersOf,
  inTurn,
  NO_REVISION,
  press,
  raced,
  refusalOf,
  shownAfterEach,
  statusShown,
} from "#test/blackbox/stock/locations.ts";
import { activityMessages } from "#test-utils/activity-log.ts";
import { tableRowCount } from "#test-utils/db/migration-test-helpers.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withStockItemBackInUse } from "#test-utils/db-fault.ts";
import { emptyResultSet } from "#test-utils/db-helpers/result-set.ts";
import { aroundDbRead } from "#test-utils/db-helpers/row-check.ts";
import { writeBeforeTransaction } from "#test-utils/db-helpers/stub-transaction.ts";

/* jscpd:ignore-start -- static data, not code */
/** One walk that fires each event: the event, and the status and the
 *  revision that the answer holds. */
const WALK: readonly (readonly [
  StockItemTransition["event"],
  string,
  number,
])[] = [
  ["check_out", "checked_out", 2],
  ["check_in", "available", 3],
  ["dispatch_transfer", "in_transit", 4],
  ["arrive", "available", 5],
  ["start_maintenance", "maintenance", 6],
  ["finish_maintenance", "available", 7],
  ["report_damaged", "damaged", 8],
  ["start_maintenance", "maintenance", 9],
  ["report_missing", "missing", 10],
  ["retire", "retired", 11],
];

const NO_EVENT =
  "event must be one of: check_out, check_in, dispatch_transfer, arrive, start_maintenance, finish_maintenance, report_damaged, report_missing, retire";

/** Each command body that is refused: the body, the status, and the error. */
const REFUSED_COMMANDS: readonly (readonly [object, number, string])[] = [
  [
    { event: "check_in", revision: 1 },
    409,
    "This stock item cannot change to that status now.",
  ],
  [{ event: "lose", revision: 1 }, 400, NO_EVENT],
  [{ event: "reserve", revision: 1 }, 400, NO_EVENT],
  [{ event: "release", revision: 1 }, 400, NO_EVENT],
  [{ revision: 1 }, 400, NO_EVENT],
  [{ event: "retire" }, 400, NO_REVISION],
  [{ event: "retire", revision: 1.5 }, 400, NO_REVISION],
  [{ event: "retire", revision: 0 }, 400, NO_REVISION],
  [{ event: "retire", revision: "1" }, 400, NO_REVISION],
];

/** Each status with the buttons that its page shows. */
const BUTTONS: readonly (readonly [
  StockItemTransition["event"] | "",
  string,
  readonly string[],
])[] = [
  [
    "",
    "Available",
    [
      "Check out",
      "Send to another place",
      "Start maintenance",
      "Report as damaged",
      "Report as missing",
      "Retire",
    ],
  ],
  ["report_missing", "Missing", ["Check in", "Retire"]],
  ["retire", "Retired", []],
];
/* jscpd:ignore-end */

/** A room with one item: Tent one, Available, at revision 1. */
const roomWithTent = async () => {
  const room = await stockRoom();
  return { ...room, tent: await addItem(room.api, itemBody(room)) };
};

const removeBeforeWrite = (id: number) =>
  writeBeforeTransaction(sql`DELETE FROM stock_items WHERE id = ${id}`);

describeWithEnv("the status of a stock item", { db: true }, () => {
  describe("over the admin API", () => {
    it("each event answers the item at its new status, one revision later", async () => {
      const { api, app, tent } = await roomWithTent();
      const answers = await inTurn(WALK, async ([event, , revision]) =>
        savedItem(await moveItem(api, tent.id, event, revision - 1)),
      );
      const expected = WALK.map(([, status, revision]) => ({
        ...tent,
        revision,
        status,
      }));
      expect(answers).toEqual(expected);
      expect(await listedItems(api)).toEqual(expected.slice(-1));
      expect(await activityLog(app)).toContain(
        "Stock item 'Tent one' moved to retired",
      );
    });

    it("refuses unavailable events and commands without a valid revision", async () => {
      const { api, tent } = await roomWithTent();
      const answers = await answersOf(REFUSED_COMMANDS, ([body]) =>
        api.post(`${PATH}/${tent.id}/transition`, body),
      );
      expect(answers).toEqual(
        REFUSED_COMMANDS.map(([, status, message]) => [status, message]),
      );
      expect(refusalOf(await moveItem(api, tent.id + 1, "retire", 1))).toEqual([
        404,
        "Item not found",
      ]);
      expect(await listedItems(api)).toEqual([tent]);
    });

    it("a move makes an open page stale, and an old command changes nothing", async () => {
      const { api, app, tent } = await roomWithTent();
      const out = savedItem(await moveItem(api, tent.id, "check_out", 1));
      const before = [await activityMessages(), await historyOf(app, tent.id)];
      const answers = await answersOf(
        [
          () => changeItem(api, tent.id, { name: "Late", revision: 1 }),
          () => moveItem(api, tent.id, "report_damaged", 1),
        ],
        (send) => send(),
      );
      expect(answers).toEqual([itemRefusal("stale"), itemRefusal("stale")]);
      expect(await listedItems(api)).toEqual([out]);
      expect([await activityMessages(), await historyOf(app, tent.id)]).toEqual(
        before,
      );
    });

    it("moves the item once when two operators send one revision together", async () => {
      const { api, app, tent } = await roomWithTent();
      const answers = await raced([
        moveItem(api, tent.id, "check_out", 1),
        moveItem(api, tent.id, "report_missing", 1),
      ]);
      expect(answers).toEqual([[200, null], itemRefusal("stale")]);
      const [item] = await listedItems(api);
      expect(item?.revision).toBe(2);
      expect(await historyOf(app, tent.id)).toHaveLength(2);
    });

    it("keeps the status when the row of history cannot be written", async () => {
      const room = await roomWithTent();
      await expectKeptWithoutHistory(room, room.tent, "status_change", () =>
        moveItem(room.api, room.tent.id, "check_out", 1),
      );
    });

    it("deletes only a retired item, and its history leaves with it", async () => {
      const room = await stockRoom();
      const tent = await addItem(room.api, itemBody(room));
      const retired = await addRetiredItem(
        room.api,
        itemBody(room, { name: "Tent two", sku: "TENT-02" }),
      );
      const answers = await answersOf([tent, retired], (item) =>
        room.api.del(`${PATH}/${item.id}`, {
          confirm_identifier: item.name,
        }),
      );
      expect(answers).toEqual([itemRefusal("not_retired"), [200, null]]);
      expect(await listedItems(room.api)).toEqual([tent]);
      expect(await tableRowCount("stock_movements")).toBe(1);
    });

    it("keeps the item and its history when the delete removes no item", async () => {
      const room = await stockRoom();
      const retired = await addRetiredItem(room.api, itemBody(room));
      await expect(
        withStockItemBackInUse(() =>
          room.api.del(`${PATH}/${retired.id}`, {
            confirm_identifier: retired.name,
          }),
        ),
      ).rejects.toThrow(`Stock row ${retired.id} left its transaction`);
      expect(await listedItems(room.api)).toEqual([retired]);
      expect(await tableRowCount("stock_movements")).toBe(2);
    });

    it("answers not found when a parallel delete wins before a status change", async () => {
      const { api, tent } = await roomWithTent();
      const before = await activityMessages();
      using _removed = removeBeforeWrite(tent.id);
      const answer = await moveItem(api, tent.id, "check_out", 1);
      expect(refusalOf(answer)).toEqual([404, "Item not found"]);
      expect(await activityMessages()).toEqual(before);
    });

    it("moves a new item on the primary when the replica cannot see it", async () => {
      const { api, tent } = await roomWithTent();
      using _replica = aroundDbRead(readsItem, () =>
        Promise.resolve(emptyResultSet()),
      );
      expect(await api.statusOf("GET", `${PATH}/${tent.id}`)).toBe(404);
      const moved = savedItem(await moveItem(api, tent.id, "check_out", 1));
      expect(moved).toEqual({ ...tent, revision: 2, status: "checked_out" });
    });
  });

  it("shows all reserved stock even when a search hides it, until staff release it", async () => {
    const { api, app, bin, tent } = await roomWithTent();
    await addItem(api, itemBody({ bin }, { name: "Tent two", sku: "TENT-02" }));
    const hold = await placeHold(api, tent);
    const reserved = `${LIST}?status=reserved`;
    const empty = t("stock.item.none_reserved");
    for (const query of ["&q=TENT-02", "&status=available", "&quantity=bad"]) {
      const { html } = await app.get(reserved + query);
      expect(html).toContain(`href="${reserved}">View reserved stock</a>`);
      expect(html).not.toContain(empty);
    }
    const review = (await app.get(reserved)).html;
    expect(review).toContain(`href="${LIST}/${tent.id}">Tent one</a>`);
    expect(review).toContain(t("stock.item.reserved_hint"));
    expect(review).not.toContain("TENT-02");
    expect((await releaseHold(api, hold)).status).toBe(200);
    expect((await app.get(reserved)).html).toContain(empty);
    expect(await historyOf(app, tent.id)).toEqual([["Added", "—", "B1"]]);
  });

  it("keeps a held item in the warehouse through damage, repair, loss and return", async () => {
    const { api, app, tent } = await roomWithTent();
    await placeHold(api, tent);
    const reports = ["Report as damaged", "Report as missing"];
    const held = ["Start maintenance", ...reports];
    expect((await statusShown(app, LIST, tent.id))[1]).toEqual(held);
    for (const event of ["check_out", "dispatch_transfer", "retire"] as const) {
      expect((await moveItem(api, tent.id, event, 1)).status).toBe(409);
    }
    const steps = [
      ["report_damaged", "damaged", ["Start maintenance"]],
      ["start_maintenance", "maintenance", ["Finish maintenance", ...reports]],
      ["finish_maintenance", "available", held],
      ["report_missing", "missing", ["Check in"]],
      ["check_in", "available", held],
    ] as const;
    for (const [at, [event, status, offered]] of steps.entries()) {
      const answer = await moveItem(api, tent.id, event, at + 1);
      expect(savedItem(answer)).toEqual({ ...tent, revision: at + 2, status });
      expect((await statusShown(app, LIST, tent.id))[1]).toEqual(offered);
    }
  });

  describe("on the page of an item", () => {
    it("rejects manual reserve and release commands without a status change", async () => {
      const { app, tent } = await roomWithTent();
      for (const event of ["reserve", "release"]) {
        const answer = await followed(
          app,
          await press(app, LIST, tent.id, event),
        );
        expect(answer.html).toContain(t("stock.item.error.refused"));
      }
      expect(await historyOf(app, tent.id)).toEqual([["Added", "—", "B1"]]);
    });

    it("shows the status and one button for each event that it takes", async () => {
      const { api, app, tent } = await roomWithTent();
      const shown = await shownAfterEach(
        app,
        LIST,
        tent.id,
        BUTTONS,
        (event, revision) => moveItem(api, tent.id, event, revision),
      );
      expect(shown).toEqual(BUTTONS.map((row) => [...row, 200]));
    });

    it("a press of a button moves the item, and the list and the history show it", async () => {
      const { api, app, tent } = await roomWithTent();
      const landed = await followed(
        app,
        await press(app, LIST, tent.id, "check_out"),
      );
      expect(landed.html).toContain(t("stock.item.success.moved"));
      expect(await listedItems(api)).toEqual([
        { ...tent, revision: 2, status: "checked_out" },
      ]);
      expect((await app.get(LIST)).html).toContain("<td>Checked out</td>");
      expect(await historyOf(app, tent.id)).toEqual([
        ["Status changed", "Available", "Checked out"],
        ["Added", "—", "B1"],
      ]);
    });

    it("a press that the item refuses says why, and changes nothing", async () => {
      const { api, app, tent } = await roomWithTent();
      await moveItem(api, tent.id, "check_out", 1);
      const pressed = await inTurn(
        [
          ["check_in", { revision: "1" }],
          ["arrive", {}],
          ["lose", {}],
          ["check_in", { revision: "2e0" }],
        ] as const,
        async ([event, fields]) =>
          (await followed(app, await press(app, LIST, tent.id, event, fields)))
            .html,
      );
      const said = [
        "stock.item.error.stale",
        "stock.item.error.refused",
        "stock.item.error.refused",
        "stock.item.error.refused",
      ].map((key, at) => pressed[at]!.includes(t(key)));
      expect(said).toEqual([true, true, true, true]);
      expect((await listedItems(api)).map((row) => row.status)).toEqual([
        "checked_out",
      ]);
    });

    it("offers Delete only after retirement, and the delete page says why before it", async () => {
      const { api, app, tent } = await roomWithTent();
      const page = `${LIST}/${tent.id}`;
      const deletePath = `${page}/delete`;
      const linked = async () =>
        (await app.get(`${page}/actions`)).html.includes(
          `href="${deletePath}"`,
        );
      const before = [await linked(), (await app.get(deletePath)).html];
      await moveItem(api, tent.id, "retire", 1);
      expect([
        before[0],
        String(before[1]).includes(t("stock.item.error.not_retired")),
        String(before[1]).includes(`action="${deletePath}"`),
        await linked(),
        (await app.get(deletePath)).html.includes(`action="${deletePath}"`),
      ]).toEqual([false, true, false, true, true]);
    });
  });

  describe("the pages that explain the status", () => {
    it("the schema page draws the machine, and the guide says how to change a status", async () => {
      const { app } = await stockRoom();
      const pages = `${(await app.get("/admin/schema")).html}${(await app.get("/admin/guide")).html}`;
      const said = [
        "schema.stock_items.title",
        "schema.stock_items.edge.check_out",
        "guide.q.warehouse_item_status",
      ].filter((key) => pages.includes(t(key)));
      expect(said).toHaveLength(3);
    });
  });
});

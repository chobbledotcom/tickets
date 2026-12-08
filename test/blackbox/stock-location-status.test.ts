/**
 * The status of a stock location: an operator moves a location between In
 * use, Full, In quarantine, Under maintenance, and Retired, on its page and
 * over the admin JSON API.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { sql } from "#db/sql.ts";
import { t } from "#i18n";
import type { StockLocationTransition } from "#shared/stock/commands.ts";
import type { App, Fields } from "#test/blackbox/driver.ts";
import { activityLog, boxText, followed } from "#test/blackbox/settings.ts";
import {
  addLocation,
  answersOf,
  changeLocation,
  inTurn,
  LIST,
  listed,
  moveLocation,
  NO_REVISION,
  PATH,
  refusal,
  refusalOf,
  removeLocation,
  savedRow,
  type Wanted,
  warehouseWith,
} from "#test/blackbox/stock-locations.ts";
import { activityMessages } from "#test-utils/activity-log.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { writeBeforeTransaction } from "#test-utils/db-helpers/stub-transaction.ts";

/* jscpd:ignore-start -- static data, not code */
const BIN: readonly Wanted[] = [["bin", "B1"]];
const SITE_AND_ZONE: readonly Wanted[] = [
  ["site", "WH1"],
  ["zone", "A", "WH1"],
];

/** One walk through each status: the event, and the status and the revision
 *  that the answer holds. */
const WALK: readonly (readonly [
  StockLocationTransition["event"],
  string,
  number,
])[] = [
  ["mark_full", "full", 2],
  ["reopen", "active", 3],
  ["quarantine", "quarantine", 4],
  ["start_maintenance", "maintenance", 5],
  ["retire", "retired", 6],
];

const NO_EVENT =
  "event must be one of: mark_full, reopen, quarantine, start_maintenance, retire";

/** Each command body that is refused: the body, the status, and the error. */
const REFUSED_COMMANDS: readonly (readonly [object, number, string])[] = [
  [
    { event: "reopen", revision: 1 },
    409,
    "This location cannot change to that status now.",
  ],
  [{ event: "close", revision: 1 }, 400, NO_EVENT],
  [{ revision: 1 }, 400, NO_EVENT],
  [{ event: "mark_full" }, 400, NO_REVISION],
  [{ event: "mark_full", revision: 1.5 }, 400, NO_REVISION],
  [{ event: "mark_full", revision: 0 }, 400, NO_REVISION],
  [{ event: "mark_full", revision: "1" }, 400, NO_REVISION],
  [{ event: "mark_full", revision: 9_007_199_254_740_992 }, 400, NO_REVISION],
];

/** Each status with the buttons that its page shows. */
const BUTTONS: readonly (readonly [
  StockLocationTransition["event"] | "",
  string,
  readonly string[],
])[] = [
  [
    "",
    "In use",
    ["Mark as full", "Put in quarantine", "Start maintenance", "Retire"],
  ],
  [
    "mark_full",
    "Full",
    ["Open again", "Put in quarantine", "Start maintenance"],
  ],
  [
    "start_maintenance",
    "Under maintenance",
    ["Open again", "Put in quarantine", "Retire"],
  ],
  ["retire", "Retired", []],
];
/* jscpd:ignore-end */

/** The status that the page of one location shows, and its buttons. */
const statusShown = async (
  app: App,
  id: number,
): Promise<[string, string[]]> => {
  const { html } = await app.get(`${LIST}/${id}`);
  const [, status = ""] = html.match(/<h2>Status<\/h2><p>([^<]*)<\/p>/) ?? [];
  const [, form = ""] = html.split(`action="${LIST}/${id}/status"`);
  const buttons = form
    .split("</form>")[0]!
    .matchAll(/<button[^>]*name="event"[^>]*>(?:<[^>]*>)*\s*([^<]+)/g);
  return [status, [...buttons].map(([, label]) => label!.trim())];
};

/** The operator presses the button of one event on the page of a location. */
const press = (app: App, id: number, event: string, fields?: Fields) => {
  const path = `${LIST}/${id}`;
  return app.submit(path, { event, ...fields }, `${path}/status`);
};

const quarantinedAfterFull = async () => {
  const shop = await warehouseWith(BIN);
  const bin = shop.rows[0]!;
  const full = savedRow(
    await moveLocation(shop.api, bin.id, "mark_full", bin.revision),
  );
  const held = savedRow(
    await moveLocation(shop.api, full.id, "quarantine", full.revision),
  );
  return { ...shop, full, held };
};

const removeBeforeWrite = (id: number) =>
  writeBeforeTransaction(sql`DELETE FROM stock_locations WHERE id = ${id}`);

describeWithEnv("the status of a stock location", { db: true }, () => {
  describe("over the admin API", () => {
    it("each event answers the location at its new status, one revision later", async () => {
      const {
        api,
        app,
        rows: [bin],
      } = await warehouseWith(BIN);
      const original = bin!;
      const answers = await inTurn(WALK, async ([event, , revision]) =>
        savedRow(await moveLocation(api, original.id, event, revision - 1)),
      );
      const expected = WALK.map(([, status, revision]) => ({
        ...original,
        revision,
        status,
      }));
      expect(answers).toEqual(expected);
      expect(await listed(api)).toEqual(expected.slice(-1));
      expect(await activityLog(app)).toContain(
        "Stock location 'B1' moved to retired",
      );
    });

    it("refuses unavailable events and commands without a valid revision", async () => {
      const { api, rows } = await warehouseWith(BIN);
      const answers = await answersOf(REFUSED_COMMANDS, ([body]) =>
        api.post(`${PATH}/${rows[0]!.id}/transition`, body),
      );
      expect(answers).toEqual(
        REFUSED_COMMANDS.map(([, status, message]) => [status, message]),
      );
      expect((await moveLocation(api, 9, "retire", 1)).status).toBe(404);
      expect(await listed(api)).toEqual(rows);
    });

    it("a location retires only when it holds no location, and then takes none", async () => {
      const { api, rows } = await warehouseWith(SITE_AND_ZONE);
      const site = rows[0]!;
      const zone = rows[1]!;
      const answers = [
        refusalOf(await moveLocation(api, site.id, "retire", site.revision)),
        refusalOf(await moveLocation(api, zone.id, "retire", zone.revision)),
        refusalOf(
          await api.post(PATH, {
            code: "B",
            kind: "bin",
            name: "B",
            parent_path: "WH1/A",
          }),
        ),
        refusalOf(
          await moveLocation(api, zone.id, "reopen", zone.revision + 1),
        ),
      ];
      expect(answers).toEqual([
        refusal("not_empty"),
        [200, null],
        refusal("parent_closed"),
        refusal("refused"),
      ]);
      const bin = await addLocation(api, ["bin", "B", "WH1"]);
      expect(
        refusalOf(
          await changeLocation(api, bin.id, {
            parent_path: "WH1/A",
            revision: 1,
          }),
        ),
      ).toEqual(refusal("parent_closed"));
    });

    it("a move makes an open page stale", async () => {
      const { api, rows } = await warehouseWith(BIN);
      await moveLocation(api, rows[0]!.id, "mark_full", 1);
      const answers = await answersOf([1, 2], (revision) =>
        changeLocation(api, rows[0]!.id, { name: "Late", revision }),
      );
      expect(answers).toEqual([refusal("stale"), [200, null]]);
    });

    it("rejects a stale Open again command without changing the location or audit log", async () => {
      const { api, full, held } = await quarantinedAfterFull();
      const before = await activityMessages();

      const answer = await api.post(`${PATH}/${full.id}/transition`, {
        event: "reopen",
        revision: full.revision,
      });
      expect(refusalOf(answer)).toEqual([409, t("stock.location.error.stale")]);
      expect(await listed(api)).toEqual([held]);
      expect(await activityMessages()).toEqual(before);
    });

    for (const command of ["delete", "transition", "change"] as const) {
      it(`answers not found when a parallel delete wins before ${command}`, async () => {
        const { api, rows } = await warehouseWith(BIN);
        const bin = rows[0]!;
        const retired = savedRow(
          await moveLocation(api, bin.id, "retire", bin.revision),
        );
        const before = await activityMessages();
        using _removed = removeBeforeWrite(retired.id);
        const answer = await {
          change: () =>
            changeLocation(api, retired.id, {
              name: "Late",
              revision: retired.revision,
            }),
          delete: () => removeLocation(api, retired.id, retired.name),
          transition: () =>
            moveLocation(api, retired.id, "reopen", retired.revision),
        }[command]();
        expect(refusalOf(answer)).toEqual([404, "Location not found"]);
        expect(await listed(api)).toEqual([]);
        expect(await activityMessages()).toEqual(before);
      });
    }
  });

  describe("on the page of a location", () => {
    it("shows the status and one button for each event that it takes", async () => {
      const { api, app, rows } = await warehouseWith(BIN);
      const { id } = rows[0]!;
      const cases = BUTTONS.map(
        ([event], revision) => [event, revision] as const,
      );
      const shown = await inTurn(cases, async ([event, revision]) => {
        const moved =
          event === "" ? null : await moveLocation(api, id, event, revision);
        return [event, ...(await statusShown(app, id)), moved?.status ?? 200];
      });
      expect(shown).toEqual(BUTTONS.map((row) => [...row, 200]));
    });

    it("a press of a button moves the location, and the list shows its status", async () => {
      const { api, app, rows } = await warehouseWith(BIN);
      const bin = rows[0]!;
      const full = savedRow(
        await moveLocation(api, bin.id, "mark_full", bin.revision),
      );
      const landed = await followed(
        app,
        await press(app, full.id, "quarantine"),
      );
      expect(landed.html).toContain(t("stock.location.success.moved"));
      expect(await listed(api)).toEqual([
        { ...full, revision: full.revision + 1, status: "quarantine" },
      ]);
      expect((await app.get(LIST)).html).toContain("<td>In quarantine</td>");
    });

    it("shows a reload message when the status form sends its old revision", async () => {
      const { api, app, full, held } = await quarantinedAfterFull();
      const sent = await press(app, full.id, "reopen", {
        revision: String(full.revision),
      });
      expect((await followed(app, sent)).html).toContain(
        t("stock.location.error.stale"),
      );
      expect(await listed(api)).toEqual([held]);
    });

    it("shows not found when another request deletes the location before a status change", async () => {
      const { api, app, rows } = await warehouseWith(BIN);
      const { id, revision } = rows[0]!;
      const path = `${LIST}/${id}`;
      const { html } = await app.get(path);
      const csrfToken = boxText(html, "csrfToken");
      expect((await moveLocation(api, id, "retire", revision)).status).toBe(
        200,
      );

      using _removed = removeBeforeWrite(id);
      const sent = await app.target(
        new Request(`http://localhost${path}/status`, {
          body: new URLSearchParams({
            csrfToken,
            event: "quarantine",
            revision: String(revision),
          }),
          headers: { cookie: app.cookieHeader(), host: "localhost" },
          method: "POST",
        }),
      );
      expect(sent.status).toBe(404);
      expect(await sent.text()).toContain(t("public.not_found.heading"));
      expect(await listed(api)).toEqual([]);
    });

    it("refuses a revision in exponent notation without changing the location", async () => {
      const { api, app, rows } = await warehouseWith(BIN);
      const sent = await press(app, rows[0]!.id, "mark_full", {
        revision: "1e0",
      });
      expect((await followed(app, sent)).html).toContain(
        t("stock.location.error.refused"),
      );
      expect(await listed(api)).toEqual(rows);
    });

    it("a press that the location refuses says why", async () => {
      const { api, app, rows } = await warehouseWith(SITE_AND_ZONE);
      const pressed = await inTurn(
        ["retire", "reopen", "close"],
        async (event) =>
          (await followed(app, await press(app, rows[0]!.id, event))).html,
      );
      const said = [
        "stock.location.error.not_empty",
        "stock.location.error.refused",
        "stock.location.error.refused",
      ].map((key, at) => pressed[at]!.includes(t(key)));
      expect(said).toEqual([true, true, true]);
      expect((await listed(api)).map((row) => row.status)).toEqual([
        "active",
        "active",
      ]);
    });
  });

  describe("the pages that explain the status", () => {
    it("the schema page draws the machine, and the guide says how to change a status", async () => {
      const { app } = await warehouseWith([]);
      const pages = `${(await app.get("/admin/schema")).html}${(await app.get("/admin/guide")).html}`;
      const said = [
        "schema.stock_locations.title",
        "schema.stock_locations.edge.retire",
        "guide.q.warehouse_location_status",
      ].filter((key) => pages.includes(t(key)));
      expect(said).toHaveLength(3);
    });
  });
});

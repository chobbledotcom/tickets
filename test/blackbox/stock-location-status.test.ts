/**
 * The status of a stock location: an operator moves a location between In
 * use, Full, In quarantine, Under maintenance, and Retired, on its page and
 * over the admin JSON API.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { t } from "#i18n";
import type { App } from "#test/blackbox/driver.ts";
import { activityLog, followed } from "#test/blackbox/settings.ts";
import {
  addLocation,
  answersOf,
  changeLocation,
  inTurn,
  LIST,
  listed,
  moveLocation,
  PATH,
  refusal,
  refusalOf,
  savedRow,
  type Wanted,
  warehouseWith,
} from "#test/blackbox/stock-locations.ts";
import { describeWithEnv } from "#test-utils/db.ts";

/* jscpd:ignore-start -- static data, not code */
const BIN: readonly Wanted[] = [["bin", "B1"]];
const SITE_AND_ZONE: readonly Wanted[] = [
  ["site", "WH1"],
  ["zone", "A", "WH1"],
];

/** One walk through each status: the event, and the status and the revision
 *  that the answer holds. */
const WALK: readonly (readonly [string, string, number])[] = [
  ["mark_full", "full", 2],
  ["reopen", "active", 3],
  ["quarantine", "quarantine", 4],
  ["start_maintenance", "maintenance", 5],
  ["retire", "retired", 6],
];

const NO_EVENT =
  "event must be one of: mark_full, reopen, quarantine, start_maintenance, retire";

/** An event that an In use location refuses, and the message. */
const REFUSED_EVENTS: readonly (readonly [unknown, string])[] = [
  ["reopen", "This location cannot change to that status now."],
  ["close", NO_EVENT],
  [undefined, NO_EVENT],
];

/** Each status with the buttons that its page shows. */
const BUTTONS: readonly (readonly [string, string, readonly string[]])[] = [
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
  const forms = html.split(`action="${LIST}/${id}/status"`).slice(1);
  return [
    status,
    forms.map(
      (form) =>
        form.match(/<button[^>]*>(?:<[^>]*>)*\s*([^<]+)/)?.[1]?.trim() ?? "",
    ),
  ];
};

/** The operator presses the button of one event on the page of a location. */
const press = (app: App, id: number, event: string) =>
  app.submit(`${LIST}/${id}`, { event }, `${LIST}/${id}/status`);

describeWithEnv("the status of a stock location", { db: true }, () => {
  describe("over the admin API", () => {
    it("each event answers the location at its new status, one revision later", async () => {
      const { api, app, rows } = await warehouseWith(BIN);
      const answers = await inTurn(WALK, async ([event]) => {
        const moved = savedRow(await moveLocation(api, rows[0]!.id, event));
        return [event, moved.status, moved.revision];
      });
      expect(answers).toEqual(WALK);
      expect(await listed(api)).toEqual([
        { ...rows[0], revision: 6, status: "retired" },
      ]);
      expect(await activityLog(app)).toContain(
        "Stock location 'B1' moved to retired",
      );
    });

    it("refuses an event that the status does not take, and a word that is no event", async () => {
      const { api, rows } = await warehouseWith(BIN);
      const answers = await answersOf(REFUSED_EVENTS, ([event]) =>
        api.post(`${PATH}/${rows[0]!.id}/transition`, { event }),
      );
      expect(answers).toEqual(
        REFUSED_EVENTS.map(([, message]) => [400, message]),
      );
      expect((await moveLocation(api, 9, "retire")).status).toBe(404);
      expect(await listed(api)).toEqual(rows);
    });

    it("a location retires only when it holds no location, and then takes none", async () => {
      const { api, rows } = await warehouseWith(SITE_AND_ZONE);
      const [site, zone] = rows;
      const answers = [
        refusalOf(await moveLocation(api, site!.id, "retire")),
        refusalOf(await moveLocation(api, zone!.id, "retire")),
        refusalOf(
          await api.post(PATH, {
            code: "B",
            kind: "bin",
            name: "B",
            parent_path: "WH1/A",
          }),
        ),
        refusalOf(await moveLocation(api, zone!.id, "reopen")),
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
      await moveLocation(api, rows[0]!.id, "mark_full");
      const answers = await answersOf([1, 2], (revision) =>
        changeLocation(api, rows[0]!.id, { name: "Late", revision }),
      );
      expect(answers).toEqual([refusal("stale"), [200, null]]);
    });
  });

  describe("on the page of a location", () => {
    it("shows the status and one button for each event that it takes", async () => {
      const { api, app, rows } = await warehouseWith(BIN);
      const { id } = rows[0]!;
      const shown = await inTurn(BUTTONS, async ([event]) => {
        const moved = event === "" ? null : await moveLocation(api, id, event);
        return [event, ...(await statusShown(app, id)), moved?.status ?? 200];
      });
      expect(shown).toEqual(BUTTONS.map((row) => [...row, 200]));
    });

    it("a press of a button moves the location, and the list shows its status", async () => {
      const { api, app, rows } = await warehouseWith(BIN);
      const landed = await followed(
        app,
        await press(app, rows[0]!.id, "quarantine"),
      );
      expect(landed.html).toContain(t("stock.location.success.moved"));
      expect((await listed(api)).map((row) => row.status)).toEqual([
        "quarantine",
      ]);
      expect((await app.get(LIST)).html).toContain("<td>In quarantine</td>");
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

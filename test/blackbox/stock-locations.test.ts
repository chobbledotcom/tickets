/**
 * Stock locations on the admin pages: the owner turns the warehouse on, adds
 * locations inside one another, changes them, and deletes them.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { t } from "#i18n";
import {
  type App,
  createApp,
  type Fields,
  inProcess,
  type Page,
} from "#test/blackbox/driver.ts";
import {
  activityLog,
  boxText,
  followed,
  loggedIn,
  sendLoggedOut,
  sendWithWrongToken,
} from "#test/blackbox/settings.ts";
import {
  changeLocation,
  inTurn,
  LIST,
  listed,
  listedPaths,
  moveLocation,
  type Wanted,
  warehouseOwner,
  warehouseWith,
} from "#test/blackbox/stock-locations.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestManagerSession } from "#test-utils/session.ts";
import { decodeEntities } from "#test-utils/test-browser/parsing.ts";

const ADD = { action: LIST, field: "code", page: `${LIST}/new` };

/* jscpd:ignore-start -- static data, not code */
const TREE: readonly Wanted[] = [
  ["site", "WH1"],
  ["zone", "A", "WH1"],
  ["bin", "B1", "WH1/A"],
  ["vehicle", "VAN"],
];

/** The limits that the owner types for the bin and for the vehicle. */
const BIN_LIMITS = {
  innerHeightMm: "300",
  innerLengthMm: "100",
  innerWidthMm: "200",
  maxWeightG: "5000",
  name: "Small parts",
  notes: "Top shelf",
};
const VAN_LIMITS = { maxVolumeCm3: "2500000" };

const LIST_ROWS = [
  ["VAN", "VAN", "Vehicle", "In use", "—", "2.5 m³"],
  ["WH1", "WH1", "Site", "In use", "—", "—"],
  ["— A", "A", "Zone", "In use", "—", "—"],
  ["— — B1", "Small parts", "Bin", "In use", "5 kg", "6 L"],
];

/** The boxes of the bin's page, and what each one holds. */
const BIN_BOXES = [
  ["code", "B1"],
  ["name", "Small parts"],
  ["parentPath", "WH1/A"],
  ["notes", "Top shelf"],
  ["maxWeightG", "5000"],
  ["innerLengthMm", "100"],
  ["maxVolumeCm3", ""],
];

/** An add that the form refuses: the fields, and the message. */
const REFUSED_ADDS: readonly (readonly [Fields, string])[] = [
  [
    { code: "wh1", kind: "site", parentPath: "" },
    "Another location already has this code in the same place. Choose a different code.",
  ],
  [
    { kind: "site" },
    "This kind cannot sit inside that location. Choose a smaller kind or a different location.",
  ],
  [
    { parentPath: "WH9" },
    "No location has that path. Check the path and try again.",
  ],
  [{ code: "A/B" }, "Enter a code without a slash."],
  [{ maxWeightG: "-1" }, "Weight limit (grams) must be 0 or greater"],
  [{ innerLengthMm: "1.5" }, "Inside length (mm) must be a whole number"],
  [{ code: "" }, "Code is required"],
];

/** A save of the site's page that is refused: the fields, and the message. */
const REFUSED_SAVES: readonly (readonly [Fields, string])[] = [
  [
    { parentPath: "WH1/A" },
    "A location cannot sit inside itself. Choose a different location.",
  ],
  [
    { name: "Late", revision: "0" },
    "This location changed after you opened it. Open it again, then make your changes.",
  ],
];
/* jscpd:ignore-end */

/** The text of each cell of the list, row by row. */
const listRows = async (app: App): Promise<string[][]> => {
  const { html } = await app.get(LIST);
  return [...html.matchAll(/<tr>(<td>.*?)<\/tr>/g)].map(([, row]) =>
    [...row!.matchAll(/<td>(.*?)<\/td>/g)].map(([, cell]) =>
      decodeEntities(cell!.replace(/<[^>]+>/g, "")),
    ),
  );
};

/** The error that a page shows, or null. */
const errorOn = ({ html }: Page): string | null => {
  const error = html.match(/<div [^>]*class="error"[^>]*>([^<]*)<\/div>/);
  return error === null ? null : decodeEntities(error[1]!);
};

/** The owner sends the add form with these fields. */
const add = (app: App, fields: Fields): Promise<Page> =>
  app.submit(ADD.page, fields, LIST);

/** The owner sends the Edit tab of one location with these fields. */
const save = (app: App, id: number, fields: Fields): Promise<Page> =>
  app.submit(`${LIST}/${id}`, fields, `${LIST}/${id}/edit`);

/** The owner sends the delete form of one location with this name. */
const remove = (app: App, id: number, confirmIdentifier: string) =>
  app.submit(`${LIST}/${id}/delete`, { confirmIdentifier });

/** The owner adds TREE through the add form, with the limits of the bin and
 *  of the vehicle. */
const typedTree = async () => {
  const shop = await warehouseWith([]);
  await inTurn(TREE, ([kind, code, parentPath = ""]) =>
    add(shop.app, {
      code,
      kind,
      name: code,
      parentPath,
      ...(kind === "bin" ? BIN_LIMITS : {}),
      ...(kind === "vehicle" ? VAN_LIMITS : {}),
    }),
  );
  return { ...shop, rows: await listed(shop.api) };
};

describeWithEnv("stock locations", { db: true }, () => {
  describe("the warehouse feature", () => {
    it("shows the Warehouse link only while the feature is on", async () => {
      const app = await loggedIn();
      const linked = async () =>
        (await app.get("/admin")).html.includes(`<a href="${LIST}"`);
      const before = await linked();
      await app.submit("/admin/features/warehouse", { enabled: "true" });
      expect([before, await linked()]).toEqual([false, true]);
    });

    it("the guide says what the warehouse is, and the empty list says what a location is", async () => {
      const app = await warehouseOwner();
      const pages = `${(await app.get("/admin/guide")).html}${(await app.get(LIST)).html}`;
      const said = [
        "guide.q.what_is_the_warehouse",
        "guide.q.warehouse_add_location",
        "stock.location.none",
        "stock.location.intro",
      ].filter((key) => pages.includes(t(key)));
      expect(said).toHaveLength(4);
    });
  });

  describe("the owner adds locations", () => {
    it("the list shows each location below the one it sits inside, with its limits", async () => {
      const { app } = await typedTree();
      expect(await listRows(app)).toEqual(LIST_ROWS);
      expect(await activityLog(app)).toContain(
        "Stock location 'Small parts' created",
      );
    });

    it("a save lands on the page of the new location, which shows what is saved", async () => {
      const { app, rows } = await typedTree();
      const bin = rows.find((row) => row.kind === "bin")!;
      const { html } = await app.get(`${LIST}/${bin.id}`);
      expect(BIN_BOXES.map(([box]) => [box, boxText(html, box!)])).toEqual(
        BIN_BOXES,
      );
      const sent = await add(app, { code: "B2", kind: "bin", name: "Two" });
      expect(sent.location).toMatch(
        new RegExp(`^${LIST}/${rows.length + 1}\\?flash=`),
      );
    });

    it("the add form and the edit form hold their boxes in two fieldsets", async () => {
      const { app, rows } = await typedTree();
      const pages = await inTurn(
        [`${LIST}/new`, `${LIST}/${rows[0]!.id}`],
        (page) => app.get(page),
      );
      const fieldsets = pages.map(({ html }) =>
        [
          ...html.matchAll(
            /<fieldset[^>]*><legend>([^<]+)<\/legend>(.*?)<\/fieldset>/gs,
          ),
        ].map(([, legend, body]) => [
          legend,
          [
            ...body!.matchAll(
              /<(?:input|select|textarea)[^>]* name="([^"]+)"/g,
            ),
          ].map(([, name]) => name),
        ]),
      );
      const expected = [
        ["Details", ["code", "name", "kind", "parentPath", "notes"]],
        [
          "Limits",
          [
            "maxWeightG",
            "innerLengthMm",
            "innerWidthMm",
            "innerHeightMm",
            "maxVolumeCm3",
          ],
        ],
      ];
      expect(fieldsets).toEqual([expected, expected]);
    });

    it("each refusal says why, and adds nothing", async () => {
      const { api, app } = await warehouseWith([["site", "WH1"]]);
      const said = await inTurn(REFUSED_ADDS, async ([fields]) =>
        errorOn(
          await followed(
            app,
            await add(app, {
              code: "A",
              kind: "zone",
              name: "Zone",
              parentPath: "WH1",
              ...fields,
            }),
          ),
        ),
      );
      expect(said).toEqual(REFUSED_ADDS.map(([, message]) => message));
      expect(await listedPaths(api)).toEqual([["WH1", 1]]);
    });

    it("a wrong token and a visitor who is not logged in both add nothing", async () => {
      const { api, app } = await warehouseWith([]);
      const guards = [
        (await sendWithWrongToken(app, ADD, "X")).status,
        (await sendLoggedOut(ADD, "X")).headers.get("location"),
        (await listed(api)).length,
      ];
      expect(guards).toEqual([403, "/admin", 0]);
    });
  });

  describe("the owner changes a location", () => {
    it("a save moves the location and the locations below it", async () => {
      const { api, app, rows } = await warehouseWith(TREE);
      const zone = rows[1]!;
      const landed = await followed(
        app,
        await save(app, zone.id, { code: "N", name: "North", parentPath: "" }),
      );
      expect(landed.html).toContain("Stock location updated");
      expect(await listedPaths(api)).toEqual([
        ["N", 2],
        ["N/B1", 1],
        ["VAN", 1],
        ["WH1", 1],
      ]);
      expect(await activityLog(app)).toContain(
        "Stock location 'North' updated",
      );
    });

    it("a refused save says why, keeps what the owner typed, and writes nothing", async () => {
      const { api, app, rows } = await warehouseWith(TREE);
      const site = rows[0]!;
      await changeLocation(api, site.id, { name: "First", revision: 1 });
      const refused = await inTurn(REFUSED_SAVES, async ([fields]) => {
        const page = await save(app, site.id, { name: "Late", ...fields });
        return [page.status, errorOn(page), boxText(page.html, "name")];
      });
      expect(refused).toEqual(
        REFUSED_SAVES.map(([, message]) => [400, message, "Late"]),
      );
      expect((await listed(api)).map((row) => row.name)).toContain("First");
    });
  });

  describe("the owner deletes a location", () => {
    it("a wrong name deletes nothing, and the right name deletes the location", async () => {
      const { api, app, rows } = await warehouseWith([["bin", "B1"]]);
      const { id, revision } = rows[0]!;
      await moveLocation(api, id, "retire", revision);
      const wrong = await followed(app, await remove(app, id, "B2"));
      const kept = (await listed(api)).length;
      const sent = await remove(app, id, "B1");
      expect([errorOn(wrong), kept, (await listed(api)).length]).toEqual([
        "Name does not match. Please type the exact name to confirm deletion.",
        1,
        0,
      ]);
      expect(sent.location).toMatch(new RegExp(`^${LIST}\\?flash=`));
      expect((await app.get(`${LIST}/${id}/delete`)).status).toBe(404);
    });

    it("offers Delete only after retirement and refuses a direct post before it", async () => {
      const { api, app, rows } = await warehouseWith([["bin", "B1"]]);
      const bin = rows[0]!;
      const page = `${LIST}/${bin.id}`;
      const deletePath = `${page}/delete`;
      const actions = `${page}/actions`;
      const before = await app.get(actions);
      expect(before.html).not.toContain(`href="${deletePath}"`);
      const confirmation = await app.get(deletePath);
      expect(confirmation.html).toContain(
        t("stock.location.error.not_retired"),
      );
      expect(confirmation.html).not.toContain(`action="${deletePath}"`);

      const { html } = await app.get(page);
      const sent = await app.target(
        new Request(`http://localhost${deletePath}`, {
          body: new URLSearchParams({
            confirmIdentifier: bin.name,
            csrfToken: boxText(html, "csrfToken"),
          }),
          headers: { cookie: app.cookieHeader(), host: "localhost" },
          method: "POST",
        }),
      );
      expect(sent.status).toBe(302);
      expect(await listed(api)).toEqual([bin]);

      await moveLocation(api, bin.id, "retire", bin.revision);
      expect((await app.get(actions)).html).toContain(`href="${deletePath}"`);
      expect((await app.get(deletePath)).html).toContain(
        `action="${deletePath}"`,
      );
    });
  });

  describe("a manager", () => {
    it("adds and changes a location, but cannot delete one", async () => {
      const { api, rows } = await warehouseWith([["bin", "B1"]]);
      const manager = createApp(inProcess, await createTestManagerSession());
      const { id } = rows[0]!;
      const page = `${LIST}/${id}`;
      await save(manager, id, { name: "Renamed" });
      await add(manager, { code: "B2", kind: "bin", name: "Two" });
      const names = (await listed(api)).map((row) => row.name);
      expect((await moveLocation(api, id, "retire", 2)).status).toBe(200);
      const deletePage = await manager.get(`${page}/delete`);
      expect([names, deletePage.status]).toEqual([["Renamed", "Two"], 403]);
      expect((await manager.get(`${page}/actions`)).html).not.toContain(
        `href="${page}/delete"`,
      );
    });
  });
});

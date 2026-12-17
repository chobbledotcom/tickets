/**
 * Black-box regression tests proving every warehouse HTML page and form refuses
 * requests with 404 while the warehouse feature is off, preserves auth, role,
 * and CSRF checks ahead of the feature gate, leaves existing records untouched,
 * and serves every page again once the feature turns back on.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { sql } from "#db/sql.ts";
import {
  type App,
  createApp,
  type Fields,
  inProcess,
} from "#test/blackbox/driver.ts";
import { openApi, uploadImage } from "#test/blackbox/seed.ts";
import { formToken, loggedIn } from "#test/blackbox/settings.ts";
import * as stockItems from "#test/blackbox/stock/items.ts";
import * as stockLocations from "#test/blackbox/stock/locations.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { runWrite } from "#test-utils/raw-db.ts";
import { createTestScannerSession } from "#test-utils/role-sessions.ts";
import {
  createTestEditorSession,
  createTestManagerSession,
} from "#test-utils/session.ts";
import { disableFeature, enableFeature } from "#test-utils/settings.ts";

type FormWrite = readonly [path: string, fields: Fields];

/** Assert every GET path returns `expectedStatus` for `app`. */
const expectGetStatuses = async (
  app: App,
  paths: readonly string[],
  expectedStatus: number,
): Promise<void> => {
  const actual = await stockLocations.inTurn(paths, async (path) => [
    path,
    (await app.get(path)).status,
  ]);
  expect(actual).toEqual(paths.map((path) => [path, expectedStatus]));
};

/** Assert every form POST returns `expectedStatus` for `app`. */
const expectPostStatuses = async (
  app: App,
  csrfToken: string,
  writes: readonly FormWrite[],
  expectedStatus: number,
): Promise<void> => {
  const actual = await stockLocations.inTurn(writes, async ([path, fields]) => [
    path,
    (await app.postRaw(path, { csrfToken, ...fields })).status,
  ]);
  expect(actual).toEqual(writes.map(([path]) => [path, expectedStatus]));
};

const RECORD_GET_TAILS = [
  "",
  "/edit",
  "/actions",
  "/label",
  "/images",
  "/attributes",
  "/delete",
  "/note",
] as const;

/** Every HTML GET path shared by one stock item or location record. */
const stockRecordGetPaths = (
  listPath: string,
  recordId: number,
  noteId: number,
): string[] => {
  const base = `${listPath}/${recordId}`;
  return [
    listPath,
    `${listPath}/new`,
    ...RECORD_GET_TAILS.map((tail) => `${base}${tail}`),
    `${base}/note/${noteId}/delete`,
  ];
};

/** Every HTML form POST shared by one stock item or location record. */
const stockRecordPostWrites = (
  base: string,
  event: string,
  record: { readonly name: string; readonly revision: number },
  shared: {
    readonly imageIds: readonly [number, number];
    readonly noteId: number;
    readonly optionId: number;
  },
): FormWrite[] => {
  const [image1, image2] = shared.imageIds;
  const rev = String(record.revision);
  return [
    [`${base}/delete`, { confirmIdentifier: record.name }],
    [`${base}/status`, { event, revision: rev }],
    [
      `${base}/attributes`,
      { optionIds: String(shared.optionId), revision: rev },
    ],
    [`${base}/note`, { note: "Should not save" }],
    [`${base}/note/${shared.noteId}/delete`, {}],
    [`${base}/images`, { imageIds: [] }],
    [`${base}/images/${image2}/move-before`, { anchor: String(image1) }],
    [`${base}/images/${image1}/move-after`, { anchor: String(image2) }],
  ];
};

/** Build a small multipart image upload form carrying `csrfToken`. */
const uploadForm = (csrfToken: string): FormData => {
  const form = new FormData();
  form.append("csrfToken", csrfToken);
  form.append("name", "Blocked photo");
  form.append(
    "image",
    new File([new Uint8Array([137, 80, 78, 71])], "blocked.png", {
      type: "image/png",
    }),
  );
  return form;
};

/** Read one list of numeric IDs from a JSON API collection endpoint. */
const apiIds = async (
  api: stockItems.StockRoom["api"],
  path: string,
  listKey: string,
  idKey = "id",
): Promise<number[]> => {
  const body = (await api.get(path)).body as Record<
    string,
    Record<string, number>[]
  >;
  return (body[listKey] as Record<string, number>[]).map(
    (row) => row[idKey] as number,
  );
};

/** Seed a warehouse room with one item, one accessory, links, images, notes,
 *  and an attribute option so every sub-route points at real rows. */
const seedFullWarehouse = async () => {
  const room = await stockItems.stockRoom();
  await enableFeature("attributes");

  const attrRes = await room.api.post("/api/admin/attributes", {
    name: "Voltage",
    scope: "all",
  });
  const attributeId = (attrRes.body as { attribute: { id: number } }).attribute
    .id;
  const optRes = await room.api.post(
    `/api/admin/attributes/${attributeId}/options`,
    { text: "240V" },
  );
  const optionId = (optRes.body as { attribute: { options: [{ id: number }] } })
    .attribute.options[0].id;

  const item = await stockItems.addItem(
    room.api,
    stockItems.itemBody(room, { name: "Main Speaker", sku: "SPK-01" }),
  );
  const accessory = await stockItems.addItem(
    room.api,
    stockItems.itemBody(room, {
      item_kind: "accessory",
      name: "Power Cable",
      sku: "CBL-01",
    }),
  );
  const itemApi = `${stockItems.PATH}/${item.id}`;
  const locApi = `${stockLocations.PATH}/${room.bin.id}`;
  const imageIds = [
    (await uploadImage(room.api, "Photo One")).id,
    (await uploadImage(room.api, "Photo Two")).id,
  ] as const;

  const setups = [
    await room.api.post(`${itemApi}/accessories`, {
      accessory_item_id: accessory.id,
      quantity_required: 1,
    }),
    await room.api.post(`${itemApi}/listings`, {
      listing_id: room.listing.id,
      quantity_required: 1,
    }),
    await room.api.put(`${itemApi}/images`, { image_ids: imageIds }),
    await room.api.put(`${locApi}/images`, { image_ids: imageIds }),
  ];
  expect(setups.map((res) => res.status)).toEqual([201, 201, 200, 200]);

  const itemNote = await room.api.post(`${itemApi}/notes`, {
    note: "Handle with care",
  });
  const locNote = await room.api.post(`${locApi}/notes`, { note: "Top shelf" });
  const itemNoteId = (itemNote.body as { note: { id: number } }).note.id;
  const locationNoteId = (locNote.body as { note: { id: number } }).note.id;

  return {
    accessory,
    attributeId,
    imageIds,
    item,
    itemApi,
    itemNoteId,
    locApi,
    locationNoteId,
    optionId,
    room,
  };
};

describeWithEnv(
  "blackbox > warehouse HTML feature gate",
  { db: true, storage: "local" },
  () => {
    it("refuses warehouse HTML pages and create forms with 404 and saves nothing", async () => {
      const app = await loggedIn();
      const csrfToken = await formToken(app);

      await expectGetStatuses(
        app,
        [
          stockItems.LIST,
          `${stockItems.LIST}?location_id=abc`,
          `${stockItems.LIST}/new`,
          stockLocations.LIST,
          `${stockLocations.LIST}/new`,
          "/admin/stock/labels",
          "/admin/stock/scanner",
          "/admin/settings/warehouse",
        ],
        404,
      );

      await expectPostStatuses(
        app,
        csrfToken,
        [
          [
            stockItems.LIST,
            {
              locationId: "1",
              name: "Blocked Tent",
              quantity: "1",
              sku: "BLK-01",
              trackingMode: "unit",
            },
          ],
          [
            stockLocations.LIST,
            { code: "BLK", kind: "bin", name: "Blocked Bin" },
          ],
        ],
        404,
      );

      // Turning warehouse on confirms neither refused form stored a row.
      await app.submit("/admin/features/warehouse", { enabled: "true" });
      const api = await openApi(app);
      expect(await stockItems.listedItems(api)).toEqual([]);
      expect(await stockLocations.listed(api)).toEqual([]);
      await expectGetStatuses(
        app,
        [
          stockItems.LIST,
          `${stockItems.LIST}/new`,
          stockLocations.LIST,
          `${stockLocations.LIST}/new`,
        ],
        200,
      );
    });

    it("runs login, role, and CSRF checks ahead of the 404 feature gate", async () => {
      const owner = await loggedIn();
      const anon = createApp(inProcess);
      const editor = createApp(
        inProcess,
        (await createTestEditorSession()).cookie,
      );
      const manager = createApp(inProcess, await createTestManagerSession());
      const scanner = createApp(
        inProcess,
        (await createTestScannerSession()).cookie,
      );

      // Unauthenticated visitors still redirect to the login page.
      await expectGetStatuses(
        anon,
        [stockItems.LIST, stockLocations.LIST],
        302,
      );

      // Unauthorized roles still receive 403 Forbidden.
      await expectGetStatuses(
        editor,
        [stockItems.LIST, stockLocations.LIST, "/admin/stock/scanner"],
        403,
      );
      await expectGetStatuses(
        scanner,
        [stockItems.LIST, stockLocations.LIST],
        403,
      );
      await expectGetStatuses(
        manager,
        [`${stockItems.LIST}/1/delete`, `${stockLocations.LIST}/1/delete`],
        403,
      );

      // Authorized door/staff roles meet 404 while warehouse is off.
      expect((await scanner.get("/admin/stock/scanner")).status).toBe(404);
      expect((await manager.get(stockItems.LIST)).status).toBe(404);

      // A wrong CSRF token is still refused with 403.
      expect(
        (await owner.postRaw(stockItems.LIST, { csrfToken: "wrong-token" }))
          .status,
      ).toBe(403);
    });

    it("refuses every item, location, note, image, link, and scan HTML route with 404 and mutates nothing", async () => {
      const seeded = await seedFullWarehouse();
      const { api, app, bin, listing } = seeded.room;
      const csrfToken = await formToken(app);

      // Turn warehouse off while attributes remain on.
      await runWrite(
        sql`UPDATE settings SET value = '{"attributes":true}' WHERE key = 'enabled_features'`,
      );

      const itemBase = `${stockItems.LIST}/${seeded.item.id}`;
      const locationBase = `${stockLocations.LIST}/${bin.id}`;
      const listingStock = `/admin/listing/${listing.id}/stock`;

      await expectGetStatuses(
        app,
        [
          ...stockRecordGetPaths(
            stockItems.LIST,
            seeded.item.id,
            seeded.itemNoteId,
          ),
          `${stockItems.LIST}?location_id=abc`,
          ...stockRecordGetPaths(
            stockLocations.LIST,
            bin.id,
            seeded.locationNoteId,
          ),
          "/admin/stock/labels",
          "/admin/stock/scanner",
          `/admin/stock/scan/i/${seeded.item.scan_token}`,
          `/admin/stock/scan/l/${bin.scan_token}`,
          listingStock,
        ],
        404,
      );

      await expectPostStatuses(
        app,
        csrfToken,
        [
          [
            `${itemBase}/edit`,
            {
              locationId: String(bin.id),
              name: "Mutated Speaker",
              quantity: "1",
              revision: String(seeded.item.revision),
              sku: seeded.item.sku,
              trackingMode: "unit",
            },
          ],
          ...stockRecordPostWrites(itemBase, "reserve", seeded.item, {
            imageIds: seeded.imageIds,
            noteId: seeded.itemNoteId,
            optionId: seeded.optionId,
          }),
          [
            `${itemBase}/accessories`,
            {
              accessoryItemId: String(seeded.accessory.id),
              quantityRequired: "1",
            },
          ],
          [`${itemBase}/accessories/${seeded.accessory.id}/detach`, {}],
          [
            `${itemBase}/listings`,
            { listingId: String(listing.id), quantityRequired: "1" },
          ],
          [`${itemBase}/listings/${listing.id}/detach`, {}],
          [
            `${locationBase}/edit`,
            {
              code: bin.code,
              kind: bin.kind,
              name: "Mutated Bin",
              revision: String(bin.revision),
            },
          ],
          ...stockRecordPostWrites(locationBase, "retire", bin, {
            imageIds: seeded.imageIds,
            noteId: seeded.locationNoteId,
            optionId: seeded.optionId,
          }),
          [
            listingStock,
            { quantityRequired: "1", stockItemId: String(seeded.item.id) },
          ],
        ],
        404,
      );

      // Multipart image uploads on stock records also answer 404 when off.
      for (const base of [itemBase, locationBase]) {
        const res = await app.postMultipart(
          `${base}/images/upload`,
          uploadForm(csrfToken),
        );
        expect(res.status).toBe(404);
      }

      // Re-enabling warehouse restores pages and confirms nothing mutated.
      await enableFeature("warehouse");
      await expectGetStatuses(app, [itemBase, locationBase], 200);
      expect({
        accessories: await apiIds(
          api,
          `${seeded.itemApi}/accessories`,
          "accessories",
          "accessory_item_id",
        ),
        item: ((await api.get(seeded.itemApi)).body as { item: unknown }).item,
        itemImages: await apiIds(api, `${seeded.itemApi}/images`, "images"),
        itemNotes: await apiIds(api, `${seeded.itemApi}/notes`, "notes"),
        listings: await apiIds(
          api,
          `${seeded.itemApi}/listings`,
          "listings",
          "listing_id",
        ),
        location: ((await api.get(seeded.locApi)).body as { location: unknown })
          .location,
        locationImages: await apiIds(api, `${seeded.locApi}/images`, "images"),
        locationNotes: await apiIds(api, `${seeded.locApi}/notes`, "notes"),
      }).toMatchObject({
        accessories: [seeded.accessory.id],
        item: {
          attribute_option_ids: [],
          name: "Main Speaker",
          status: "available",
        },
        itemImages: [...seeded.imageIds],
        itemNotes: [seeded.itemNoteId],
        listings: [listing.id],
        location: {
          attribute_option_ids: [],
          name: "B1",
          status: "active",
        },
        locationImages: [...seeded.imageIds],
        locationNotes: [seeded.locationNoteId],
      });

      // Composed gate: stock attributes require both warehouse and attributes.
      await app.submit(`/admin/attributes/${seeded.attributeId}/delete`, {
        confirmIdentifier: "Voltage",
      });
      await disableFeature("attributes");
      const attrPaths = [
        `${itemBase}/attributes`,
        `${locationBase}/attributes`,
      ];
      await expectGetStatuses(app, attrPaths, 404);
      await expectPostStatuses(
        app,
        csrfToken,
        attrPaths.map(
          (path) => [path, { optionIds: String(seeded.optionId) }] as const,
        ),
        404,
      );
    });
  },
);

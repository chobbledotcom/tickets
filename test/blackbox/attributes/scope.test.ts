/**
 * The scope of an attribute: what can use it. A listing can select only the
 * options of an attribute that listings can use.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { sql } from "#db/sql.ts";
import { t } from "#i18n";
import {
  ATTRIBUTES,
  boxOf,
  changeAttribute,
  openScopes,
  refusalOf,
  reselect,
  scopeOf,
  selectionOf,
} from "#test/blackbox/attributes/support.ts";
import { addedThrough } from "#test/blackbox/seed.ts";
import { activityMessages } from "#test-utils/activity-log.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { stubResultSet } from "#test-utils/db-helpers/result-set.ts";
import { aroundDbRead } from "#test-utils/db-helpers/row-check.ts";
import { writeBeforeTransaction } from "#test-utils/db-helpers/stub-transaction.ts";

const LIST = "/admin/attributes";
const NEW = `${LIST}/new`;

describeWithEnv("attribute scope", { db: true }, () => {
  describe("a new attribute", () => {
    it("shows the choice on the page, with listings chosen", async () => {
      const { app } = await openScopes();
      const { html } = await app.get(NEW);
      expect(html).toContain(t("attributes.scope_label"));
      expect(html).toContain(
        `<option value="listing" selected>${t("attributes.scope.listing")}</option>`,
      );
    });

    const choices: [string, Record<string, string>, string][] = [
      ["is used on listings when the owner makes no choice", {}, "listing"],
      ["keeps the choice that the owner makes", { scope: "stock" }, "stock"],
    ];
    for (const [name, fields, scope] of choices) {
      it(name, async () => {
        const { api, app } = await openScopes();
        const id = await addedThrough(app, LIST, () =>
          app.submit(NEW, { name: "Weight", ...fields }, LIST),
        );
        expect(await scopeOf(api, id)).toBe(scope);
      });
    }

    it("is used on listings when the API body names no scope, and refuses a scope that is not a choice", async () => {
      const { api, forListings } = await openScopes();
      expect([
        await scopeOf(api, forListings.id),
        await api.statusOf("POST", ATTRIBUTES, { name: "Weight", scope: "x" }),
      ]).toEqual(["listing", 400]);
    });
  });

  describe("a listing", () => {
    const openListingChoice = async () => {
      const { api, app, forAll, show } = await openScopes();
      expect(await boxOf(app, show, forAll)).toBe("empty");
      const submit = () =>
        app.submit(`/admin/listing/${show.id}/attributes`, {
          optionIds: String(forAll.optionId),
        });
      return { api, forAll, show, submit };
    };

    it("is offered attributes for listings and for everything, and no other", async () => {
      const shop = await openScopes();
      const { forAll, forListings, forLocations, forStock } = shop;
      const boxes = [];
      for (const attribute of [forListings, forAll, forStock, forLocations]) {
        // single-assignment-ignore: one page read after another
        boxes.push(await boxOf(shop.app, shop.show, attribute));
      }
      expect(boxes).toEqual(["ticked", "empty", "absent", "absent"]);
    });

    it("stores options over the API of attributes for listings and for everything", async () => {
      const { api, forAll, forListings, show } = await openScopes();
      const answer = await reselect(api, show, [forAll, forListings]);
      expect(answer.status).toBe(200);
      expect(await selectionOf(api, show)).toEqual([
        forListings.optionId,
        forAll.optionId,
      ]);
    });

    it("is refused an option over the API of an attribute that listings cannot use, and stores nothing", async () => {
      const { api, forListings, forStock, show } = await openScopes();
      expect(
        refusalOf(await reselect(api, show, [forListings, forStock])),
      ).toEqual([
        400,
        "attribute_option_ids must name options that a listing can select",
      ]);
      expect(await selectionOf(api, show)).toEqual([forListings.optionId]);
    });

    it("does not save an option if the replica has not seen its new scope", async () => {
      const { api, forAll, show, submit } = await openListingChoice();
      expect(
        (await changeAttribute(api, forAll, { scope: "stock" })).status,
      ).toBe(200);

      using _replica = aroundDbRead(
        (statement) =>
          statement.includes("FROM attribute_options") &&
          statement.includes("attribute.scope IN"),
        () => Promise.resolve(stubResultSet([{ id: forAll.optionId }])),
      );
      expect((await submit()).status).toBe(302);
      expect(await selectionOf(api, show)).toEqual([]);
    });

    it("does not save or log options if the listing disappears before the write", async () => {
      const { api, show, submit } = await openListingChoice();
      const messages = await activityMessages();

      using _delete = writeBeforeTransaction(
        sql`DELETE FROM listings WHERE id = ${show.id}`,
      );
      expect((await submit()).status).toBe(404);
      expect(await activityMessages()).toEqual(messages);
      expect((await api.get(`/api/admin/listings/${show.id}`)).status).toBe(
        404,
      );
    });
  });

  describe("a change of scope", () => {
    const changes: [string, string, number, string][] = [
      [
        "is refused while a listing uses the attribute",
        "stock",
        400,
        "listing",
      ],
      [
        "is refused for each scope that leaves listings out",
        "location",
        400,
        "listing",
      ],
      [
        "is saved when the new scope still offers it to listings",
        "all",
        200,
        "all",
      ],
    ];
    for (const [name, scope, status, stored] of changes) {
      it(name, async () => {
        const { api, forListings, show } = await openScopes();
        const answer = await changeAttribute(api, forListings, { scope });
        expect(refusalOf(answer)).toEqual([
          status,
          status === 400 ? t("attributes.scope_in_use") : null,
        ]);
        expect(await scopeOf(api, forListings.id)).toBe(stored);
        expect(await selectionOf(api, show)).toEqual([forListings.optionId]);
      });
    }

    it("is refused on the page while a listing uses the attribute, and saved once none does", async () => {
      const { api, app, forListings, show } = await openScopes();
      const page = `${LIST}/${forListings.id}`;
      const send = () => app.submit(page, { scope: "stock" }, `${page}/edit`);

      const refused = await send();
      expect(refused.status).toBe(400);
      expect(refused.html).toContain(t("attributes.scope_in_use"));
      expect(await scopeOf(api, forListings.id)).toBe("listing");

      await reselect(api, show, []);
      expect((await send()).status).toBe(302);
      expect(await scopeOf(api, forListings.id)).toBe("stock");
      expect(await boxOf(app, show, forListings)).toBe("absent");
    });

    it("keeps the scope when a rename names none, and when a change names a scope that is not a choice", async () => {
      const { api, forStock } = await openScopes();
      const answer = await changeAttribute(api, forStock, { name: "Volts" });
      expect(answer.status).toBe(200);
      expect(
        (await changeAttribute(api, forStock, { scope: "warehouse" })).status,
      ).toBe(400);
      expect(await scopeOf(api, forStock.id)).toBe("stock");
    });

    it("keeps the latest scope when a rename overlaps another scope change", async () => {
      const { api, forStock } = await openScopes();
      using _changeScope = writeBeforeTransaction(
        sql`UPDATE attributes SET scope = 'location' WHERE id = ${forStock.id}`,
      );

      const answer = await changeAttribute(api, forStock, { name: "Volts" });
      expect(answer.status).toBe(200);
      expect(answer.body).toMatchObject({
        attribute: { name: "Volts", scope: "location" },
      });
    });

    it("keeps the scope when the edit form submits only a name", async () => {
      const { api, app, forStock } = await openScopes();
      const page = `${LIST}/${forStock.id}`;
      const answer = await app.submit(
        page,
        { name: "Volts", scope: null },
        `${page}/edit`,
      );
      expect(answer.status).toBe(302);
      const stored = await api.get(`${ATTRIBUTES}/${forStock.id}`);
      expect(stored.body).toMatchObject({
        attribute: { name: "Volts", scope: "stock" },
      });
    });
  });
});

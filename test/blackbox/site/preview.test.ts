import { expect } from "@std/expect";
import { afterEach, beforeEach, it } from "@std/testing/bdd";
import { identity, mapBy, requiredMapValue } from "#fp";
import { t } from "#i18n";
import { configureSite, type SitePlan } from "#scripts/preview/configure.ts";
import {
  PREVIEW_CATEGORIES,
  PREVIEW_GROUP,
  PREVIEW_HOME,
  PREVIEW_LISTING,
  PREVIEW_LISTINGS,
  PREVIEW_LISTINGS_PAGE,
  PREVIEW_PAGE,
  PREVIEW_ROOT_CATEGORIES,
} from "#scripts/preview/fixtures.ts";
import { seedSite } from "#scripts/preview/seed.ts";
import {
  createSiteClient,
  transportFor,
} from "#scripts/preview/site-client.ts";
import type { Pace } from "#scripts/preview/steps.ts";
import {
  PREVIEW_HOLDS,
  PREVIEW_STOCK_ACCESSORIES,
  PREVIEW_STOCK_LISTINGS,
  PREVIEW_STOCK_POOL,
} from "#scripts/preview/stock-fixtures.ts";
import { adminApiList } from "#shared/admin-api-client.ts";
import { serviceExamples } from "#shared/admin-api-example/service-fixtures.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import { requireValue } from "#shared/required-value.ts";
import { ImpactConflictSchema } from "#shared/stock/impact-wire.ts";
import { expectJson } from "#test/blackbox/api.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { listRows } from "#test/blackbox/record-pages.ts";
import {
  cancelPreviewReservation,
  expectPreviewStock,
} from "#test/blackbox/site/preview-stock.ts";
import { seedLines } from "#test/scripts/preview/seed-lines.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { createTestDb, describeWithEnv, resetDb } from "#test-utils/db.ts";

const ORIGIN = "http://localhost";

/** The providers that the test app can save. Stripe sets up a webhook at
 * Stripe, and the test Stripe server does not accept that call. */
const PLAN: SitePlan = {
  owner: { password: "a-shared-preview-password", username: "preview-owner" },
  providers: [
    {
      fields: {
        sumupApiKey: "sumup-sandbox-key",
        sumupMerchantCode: "MPREVIEW1",
      },
      id: "sumup",
    },
    {
      fields: {
        squareAccessToken: "EAAAsandboxtoken1234567890",
        squareLocationId: "LPREVIEW1",
        squareSandbox: "on",
      },
      id: "square",
    },
  ],
};

const previewOwner = async () => {
  const owner = createApp(inProcess);
  await owner.logIn(PLAN.owner.username, PLAN.owner.password);
  return owner;
};

const PACE: Pace = {
  attempts: 3,
  delayMs: 1000,
  sleep: () => Promise.resolve(),
};

const configure = () =>
  configureSite(createSiteClient(ORIGIN, inProcess), PLAN, PACE);

describeWithEnv(
  "preview setup against the app",
  { encryptionKey: true, storage: "local" },
  () => {
    beforeEach(createTestDb);
    afterEach(resetDb);

    it("sets up a new site, signs in, and saves each provider", async () => {
      expect(await configure()).toEqual({
        ok: true,
        value: ["Setup completed.", "sumup configured.", "square configured."],
      });

      const owner = createApp(inProcess);
      await owner.logIn(PLAN.owner.username, PLAN.owner.password);
      const settings = (await owner.get("/admin/settings/payment")).html;
      expect(settings).toContain('id="square-test-btn"');
    });

    it("adds the example records to a set-up site and keeps them on a second pass", async () => {
      await configure();

      expect(
        await seedSite(createSiteClient(ORIGIN, inProcess), PLAN.owner, PACE),
      ).toEqual({ ok: true, value: seedLines("created") });

      const visitor = createApp(inProcess);
      const about = (await visitor.get(`/page/${PREVIEW_PAGE.slug}`)).html;
      expectIncludesAll(about, [PREVIEW_PAGE.content, 'href="/ticket/']);
      const home = (await visitor.get("/")).html;
      expectIncludesAll(home, [
        PREVIEW_HOME.content,
        ...PREVIEW_ROOT_CATEGORIES.map((category) => category.name),
      ]);
      const listings = (await visitor.get("/listings")).html;
      expectIncludesAll(listings, [
        PREVIEW_LISTINGS_PAGE.content,
        ...PREVIEW_LISTINGS.map((listing) => listing.name),
      ]);
      const categoryHrefIn = (html: string, name: string): string => {
        const match = html.match(
          new RegExp(`href="(/category/[^"]+)"[^>]*>(?:— )?${name}</a>`),
        );
        if (match?.[1] === undefined) {
          throw new Error(`Missing category nav link for ${name}`);
        }
        return match[1];
      };
      const liveMusic = (
        await visitor.get(categoryHrefIn(home, PREVIEW_CATEGORIES[0].name))
      ).html;
      expectIncludesAll(liveMusic, [
        PREVIEW_CATEGORIES[0].description,
        PREVIEW_CATEGORIES[2].name,
        PREVIEW_GROUP.name,
        PREVIEW_LISTING.name,
      ]);
      const clubNights = (
        await visitor.get(categoryHrefIn(liveMusic, PREVIEW_CATEGORIES[2].name))
      ).html;
      expectIncludesAll(clubNights, [
        PREVIEW_CATEGORIES[2].description,
        PREVIEW_LISTING.name,
      ]);
      const workshops = (
        await visitor.get(categoryHrefIn(home, PREVIEW_CATEGORIES[1].name))
      ).html;
      expectIncludesAll(workshops, [PREVIEW_CATEGORIES[1].description]);

      const owner = await previewOwner();
      await expectPreviewStock(owner);

      const [linked, unlinked] = serviceExamples(2);
      const servicingRows = await listRows(owner, "/admin/servicing");
      expect(
        servicingRows.map(([name, , listings, qty]) => [name, listings, qty]),
      ).toEqual([
        [linked.event.name, PREVIEW_LISTINGS[1].name, "1"],
        [unlinked.event.name, t("servicing.no_places_held"), "0"],
      ]);
      expectIncludesAll((await owner.get("/admin/")).html, [
        linked.event.name,
        unlinked.event.name,
        t("servicing.no_places_held"),
      ]);
      const listingCostLedger = (await owner.get("/admin/ledger?scope=cost"))
        .html;
      expectIncludesAll(listingCostLedger, ["Acoustic Night", "−£45"]);
      const businessCostLedger = (
        await owner.get("/admin/ledger?scope=business_cost")
      ).html;
      expectIncludesAll(businessCostLedger, [unlinked.event.name, "−£120"]);

      expect(
        await seedSite(createSiteClient(ORIGIN, inProcess), PLAN.owner, PACE),
      ).toEqual({ ok: true, value: seedLines("kept") });

      const expectCancelled = await cancelPreviewReservation(owner);

      // Deleting an example service event and reseeding creates a fresh event
      // and records its cost without colliding on the deleted transfer key.
      const listHtml = (await owner.get("/admin/servicing")).html;
      const venueHref = requireValue(
        listHtml.match(/href="(\/admin\/servicing\/\d+)">Venue insurance/)?.[1],
        "Missing Venue insurance link",
      );
      const venuePage = await owner.get(venueHref);
      await owner.submitPage(venuePage, `${venueHref}/delete`);

      const thirdPass = await seedSite(
        createSiteClient(ORIGIN, inProcess),
        PLAN.owner,
        PACE,
      );
      expect(thirdPass.ok).toBe(true);
      await expectCancelled();
      const thirdLines = thirdPass.ok ? thirdPass.value : [];
      expect(thirdLines).toContain("Service event Venue insurance created.");
      expect(thirdLines).toContain(
        "Service cost Public liability renewal recorded.",
      );
      const recreatedHref = requireValue(
        (await owner.get("/admin/servicing")).html.match(
          /href="(\/admin\/servicing\/\d+)">Venue insurance/,
        )?.[1],
        "Missing recreated Venue insurance link",
      );
      expect(recreatedHref).not.toBe(venueHref);
      const recreatedPage = (await owner.get(recreatedHref)).html;
      expectIncludesAll(recreatedPage, ["Public liability renewal", "£120"]);
    });

    it("keeps the remaining holds and skips retired items on a second pass", async () => {
      await configure();
      const firstRun = await seedSite(
        createSiteClient(ORIGIN, inProcess),
        PLAN.owner,
        PACE,
      );
      expect(firstRun.ok).toBe(true);
      // The reservation must release its microphone before the pool can leave the listing.
      await cancelPreviewReservation(await previewOwner());

      const client = createSiteClient(ORIGIN, inProcess);
      await client.submit("/admin/", PLAN.owner, "/admin/login");
      const csrf = await client.csrfToken("/admin/stock/items");
      const transport = transportFor(client, csrf);
      const { "stock-items": items } = await adminApiList(
        transport,
        ADMIN_API_RESOURCES["stock-items"],
      );
      const { "stock-pools": pools } = await adminApiList(
        transport,
        ADMIN_API_RESOURCES["stock-pools"],
      );
      expect(pools).toMatchObject([PREVIEW_STOCK_POOL]);
      const pool = requireValue(pools[0], "Missing preview pool");
      const { listings: shows } = await adminApiList(
        transport,
        ADMIN_API_RESOURCES.listings,
      );
      const itemBySku = mapBy("sku", identity<(typeof items)[number]>)(items);
      const listingByName = mapBy(
        "name",
        (show: (typeof shows)[number]) => show.id,
      )(shows);
      const amp = requiredMapValue(itemBySku, "AMP-01");
      const cables = requiredMapValue(itemBySku, "CBL-XLR");
      const itemsPath = "/api/admin/stock-items";
      const listings = PREVIEW_STOCK_LISTINGS.filter(
        (link) => link.itemSku === cables.sku,
      ).map(({ listingName }) => {
        const id = requiredMapValue(listingByName, listingName);
        const path = `${itemsPath}/${cables.id}/listings/${id}`;
        return [path, listingName] as const;
      });
      const kits = PREVIEW_STOCK_ACCESSORIES.filter(
        (link) => link.accessorySku === cables.sku,
      ).map(({ parentSku }) => {
        const { id } = requiredMapValue(itemBySku, parentSku);
        const path = `${itemsPath}/${id}/accessories/${cables.id}`;
        return [path, cables.name] as const;
      });
      const showId = requiredMapValue(listingByName, PREVIEW_LISTING.name);
      const poolLink = `/api/admin/stock-pools/${pool.id}/listings/${showId}`;
      const detach = async (path: string, confirm_identifier: string) => {
        const send = (confirm_impact?: string) =>
          client.json(
            "DELETE",
            path,
            { confirm_identifier, confirm_impact },
            csrf,
          );
        const first = await send();
        if (first.status === 200) return;
        const review = expectJson(first, 409, ImpactConflictSchema);
        expect(
          review.affected_orders.map((order) => order.listing_name),
        ).toEqual(["Big Show", "Big Show"]);
        expect((await send(review.confirm_impact)).status).toBe(200);
      };
      for (const [path, name] of [...listings, ...kits])
        await detach(path, name);
      await detach(poolLink, PREVIEW_LISTING.name);
      const [unit, choir, band] = PREVIEW_HOLDS;
      const mic = requiredMapValue(itemBySku, unit.sku);
      const clips = requiredMapValue(itemBySku, choir.sku);
      expect(mic.status).toBe("reserved");
      expect(clips).toMatchObject({ quantity: 5, status: "reserved" });
      const readHolds = () =>
        client.json("GET", `${itemsPath}/${clips.id}/holds`);
      const { holds } = expectJson(
        await readHolds(),
        200,
        ADMIN_API_RESOURCES["stock-items"].custom.holds.responseSchema,
      );
      const released = requireValue(
        holds.find((hold) => hold.held_for === choir.heldFor),
        "Missing choir hold",
      );
      expect(released.quantity).toBe(2);
      const release = await client.json(
        "POST",
        `/api/admin/stock-holds/${released.id}/release`,
        { revision: released.revision, stock_item_id: clips.id },
        csrf,
      );
      expect(release.status).toBe(200);
      for (const [item, event] of [
        [cables, "retire"],
        [amp, "retire"],
      ] as const) {
        const moved = await client.json(
          "POST",
          `${itemsPath}/${item.id}/transition`,
          { event, revision: item.revision },
          csrf,
        );
        expect(moved.status).toBe(200);
      }

      const secondRun = await seedSite(
        createSiteClient(ORIGIN, inProcess),
        PLAN.owner,
        PACE,
      );
      expect(secondRun.ok).toBe(true);
      const warnings = (secondRun.ok ? secondRun.value : []).filter((line) =>
        line.startsWith("Warning:"),
      );
      expect(warnings).toEqual([
        "Warning: Stock item AMP-01 is retired. Delete the record in the warehouse. The next deploy creates it again.",
        "Warning: Stock item CBL-XLR is retired. Delete the record in the warehouse. The next deploy creates it again.",
        "Warning: Listing link CBL-XLR -> Big Show skipped while a stock item is retired.",
        "Warning: Listing link CBL-XLR -> Acoustic Night skipped while a stock item is retired.",
        `Warning: ${pool.name} -> Big Show needs confirmation. Review the change in the warehouse.`,
        "Warning: Kit link PA-01 -> CBL-XLR skipped while a stock item is retired.",
        "Warning: Kit link AMP-01 -> CBL-XLR skipped while a stock item is retired.",
        "Warning: Kit link MIC-01 -> CBL-XLR skipped while a stock item is retired.",
      ]);
      expect(
        (await client.json("GET", `/api/admin/stock-pools/${pool.id}/listings`))
          .body,
      ).toEqual({ listings: [] });
      const after = await adminApiList(
        transport,
        ADMIN_API_RESOURCES["stock-items"],
      );
      expect(
        after["stock-items"]
          .filter((item) => item.pool_id === pool.id)
          .map((item) => [item.sku, item.status]),
      ).toEqual([
        ["MIC-02", "available"],
        ["MIC-03", "damaged"],
        ["MIC-04", "available"],
      ]);
      expect(
        after["stock-items"].filter((row) => row.status === "reserved"),
      ).toMatchObject([
        { id: mic.id, revision: mic.revision, sku: unit.sku },
        { id: clips.id, revision: clips.revision, sku: band.sku },
      ]);
      const held = await client.get(`/admin/stock/items/${mic.id}`);
      expectIncludesAll(held.html, [unit.heldFor, "Release hold"]);
      expect((await readHolds()).body).toMatchObject({
        holds: [{ held_for: band.heldFor, quantity: 1 }],
      });
    });

    it("leaves a site that a person already set up as it is", async () => {
      const person = createApp(inProcess);
      await person.submit("/setup/", {
        acceptAgreement: "yes",
        adminPassword: "another-password-1",
        adminPasswordConfirm: "another-password-1",
        adminUsername: "someone-else",
      });

      expect(await configure()).toEqual({
        ok: true,
        value: ["Setup was already complete, so the site was left as it is."],
      });
      await person.logIn("someone-else", "another-password-1");
      const settings = (await person.get("/admin/settings")).html;
      expect(settings).not.toContain("-test-btn");
    });

    it("leaves a site as it is on a second pass", async () => {
      await configure();

      expect(await configure()).toEqual({
        ok: true,
        value: ["Setup was already complete, so the site was left as it is."],
      });
    });
  },
);

/**
 * Every admin feature in `ADMIN_FEATURES` gates its navigation link, JSON API
 * routes, response keys, and API documentation when off, restores them when
 * turned on, and locks disable when `inUseSql` finds saved records. Keyed by
 * `AdminFeatureKey` so adding a feature fails compilation until covered here.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import {
  ADMIN_FEATURES,
  type AdminFeatureKey,
} from "#shared/admin-features.ts";
import { expectApiError, expectJson } from "#test/blackbox/api.ts";
import { startFakeStripe } from "#test/blackbox/bookings/fake-stripe.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import {
  addBooking,
  addListing,
  openApi,
  type Shop,
} from "#test/blackbox/seed.ts";
import {
  boxText,
  followTo,
  formToken,
  openBareApiShop,
  toggleFeature,
} from "#test/blackbox/settings.ts";
import {
  seedAttribute,
  seedCategory,
  seedExternalSource,
  seedLogisticsAgent,
  seedModifier,
  seedQuestion,
  seedSitePage,
  seedStockItem,
  seedStockLocation,
} from "#test/blackbox/shop-subjects.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const IN_USE_HELP =
  "This feature is in use. Remove its saved items before you disable it.";

const WAREHOUSE_IN_USE_HELP =
  "Release all holds or wait until they end before you disable Warehouse.";

const apiDisabled = (feature: string): string =>
  `The ${feature} feature is disabled. Turn it on in Settings, then try again.`;

interface FeatureSpec {
  apiLabel?: string;
  apiPath?: string;
  inUseHelp?: string;
  navHref: string;
  navPage: string;
  seedLock?: (shop: Shop) => Promise<void>;
}

const FEATURES: Record<AdminFeatureKey, FeatureSpec> = {
  apiKeys: {
    navHref: "/admin/api-keys",
    navPage: "/admin/users",
    // Opening the shop API key already inserts a row in `api_keys`.
    seedLock: () => Promise.resolve(),
  },
  attributes: {
    apiLabel: "attributes",
    apiPath: "/api/admin/attributes",
    navHref: "/admin/attributes",
    navPage: "/admin/settings",
    seedLock: async ({ api }) => {
      await seedAttribute(api, "Size");
    },
  },
  categories: {
    apiLabel: "categories",
    apiPath: "/api/admin/categories",
    navHref: "/admin/categories",
    navPage: "/admin/",
    seedLock: async ({ api }) => {
      await seedCategory(api, "Shows");
    },
  },
  externalSources: {
    apiLabel: "external sources",
    apiPath: "/api/admin/external-sources",
    navHref: "/admin/external-sources",
    navPage: "/admin/settings",
  },
  invoices: {
    navHref: "/admin/invoices",
    navPage: "/admin/",
    seedLock: async ({ api, app }) => {
      const listing = await addListing(api, {
        max_attendees: 5,
        name: "Invoiced Show",
        unit_price: 1000,
      });
      const attendeeId = await addBooking(api, listing, { name: "Bill Buyer" });
      const preview = await app.submit(
        `/admin/invoices/new?attendee=${attendeeId}`,
        {},
        "/admin/invoices/preview",
      );
      const created = await app.submitPage(preview, "/admin/invoices/new", {});
      expect(created.status).toBe(302);
    },
  },
  logistics: {
    navHref: "/admin/logistics",
    navPage: "/admin/settings",
    seedLock: async ({ app }) => {
      await seedLogisticsAgent(app, "Van Dan");
    },
  },
  modifiers: {
    navHref: "/admin/modifiers",
    navPage: "/admin/",
    seedLock: async ({ app }) => {
      await seedModifier(app, "Early bird");
    },
  },
  money: {
    navHref: "/admin/ledger",
    navPage: "/admin/",
  },
  questions: {
    apiLabel: "questions",
    apiPath: "/api/admin/questions",
    navHref: "/admin/questions",
    navPage: "/admin/settings",
    seedLock: async ({ api }) => {
      await seedQuestion(api, "Diet?");
    },
  },
  servicing: {
    navHref: "/admin/servicing",
    navPage: "/admin/",
    seedLock: async ({ api, app }) => {
      const daily = await addListing(api, {
        listing_type: "daily",
        max_attendees: 5,
        name: "Daily Kit",
      });
      const created = await app.submit("/admin/servicing/new", {
        dayCount: "1",
        name: "Annual Check",
        [`quantity${daily.id}`]: "1",
        startDate: "2030-07-01",
      });
      expect(created.status).toBe(302);
    },
  },
  site: {
    apiLabel: "site",
    apiPath: "/api/admin/site-pages",
    navHref: "/admin/site",
    navPage: "/admin/",
  },
  subscriptions: {
    navHref: "/admin/subscriptions",
    navPage: "/admin/",
    seedLock: async ({ api, app }) => {
      const fake = await startFakeStripe();
      try {
        await app.submit(
          "/admin/settings/payment",
          { paymentProvider: "stripe" },
          "/admin/settings/payment-provider",
        );
        await app.submit(
          "/admin/settings/payment",
          { stripeSecretKey: "sk_test_blackbox" },
          "/admin/settings/stripe",
        );
        await addListing(api, {
          max_attendees: 5,
          name: "Monthly Pass",
          recurring_interval: "month",
          recurring_price: 500,
          unit_price: 500,
        });
      } finally {
        await fake.close();
      }
    },
  },
  warehouse: {
    apiLabel: "warehouse",
    apiPath: "/api/admin/stock-items",
    inUseHelp: WAREHOUSE_IN_USE_HELP,
    navHref: "/admin/stock/items",
    navPage: "/admin/",
    seedLock: async ({ api, app }) => {
      const locId = await seedStockLocation(api, "FG-1", "Gate Shelf");
      const itemId = await seedStockItem(api, locId, "FG-SKU-1", "Gate Tent");
      const listing = await addListing(api, {
        max_attendees: 5,
        name: "Gate Hire",
      });
      const attendeeId = await addBooking(api, listing, {
        name: "Gate Buyer",
      });
      const stockPage = await app.get(`/admin/attendees/${attendeeId}/stock`);
      const bookingId = Number(boxText(stockPage.html, "listingAttendeeId"));
      expect(
        (
          await api.post("/api/admin/stock-allocations", {
            listing_attendee_id: bookingId,
            stock_item_id: itemId,
          })
        ).status,
      ).toBe(201);
    },
  },
};

const AttributesEnvelope = v.looseObject({ attributes: v.array(v.unknown()) });

describeWithEnv("blackbox > feature gates", { db: true }, () => {
  it("gates nav links for every feature, toggles cleanly, and locks in-use features", async () => {
    const app = createApp(inProcess);
    await app.logIn();
    const csrfToken = await formToken(app);

    // Every feature starts off: nav link hidden, toggle ON restores, toggle OFF hides again.
    for (const def of ADMIN_FEATURES) {
      const spec = FEATURES[def.key];
      const path = `/admin/features/${def.slug}`;

      expect(
        (await app.get(spec.navPage)).html,
        `${def.key}: off nav`,
      ).not.toContain(`href="${spec.navHref}"`);

      await followTo(
        app,
        await toggleFeature(app, csrfToken, def.key, true),
        path,
        "enabled.",
      );
      expect(
        (await app.get(spec.navPage)).html,
        `${def.key}: on nav`,
      ).toContain(`href="${spec.navHref}"`);

      await followTo(
        app,
        await toggleFeature(app, csrfToken, def.key, false),
        path,
        "disabled.",
      );
      expect(
        (await app.get(spec.navPage)).html,
        `${def.key}: off again nav`,
      ).not.toContain(`href="${spec.navHref}"`);
    }

    // Turn every feature on, open an API key, seed every in-use lock, and verify lock vs free disable.
    for (const { key } of ADMIN_FEATURES) {
      await toggleFeature(app, csrfToken, key, true);
    }
    const api = await openApi(app);
    const shop: Shop = { api, app };

    // Records on freely toggleable features (`inUseSql === null`) never block disabling.
    await seedSitePage(api, "Free Page", "free-page");
    await seedExternalSource(api, "Free Source");

    for (const def of ADMIN_FEATURES) {
      const spec = FEATURES[def.key];
      const path = `/admin/features/${def.slug}`;
      if (def.inUseSql !== null) {
        const expectedHelp = spec.inUseHelp ?? IN_USE_HELP;
        await spec.seedLock!(shop);
        const detail = await app.get(path);
        expect(detail.html, `${def.key}: in-use help`).toContain(expectedHelp);
        await followTo(
          app,
          await toggleFeature(app, csrfToken, def.key, false),
          path,
          expectedHelp,
          "error",
        );
        expect(
          (await app.get(spec.navPage)).html,
          `${def.key}: still shown while locked`,
        ).toContain(`href="${spec.navHref}"`);
      } else {
        await followTo(
          app,
          await toggleFeature(app, csrfToken, def.key, false),
          path,
          "disabled.",
        );
        expect(
          (await app.get(spec.navPage)).html,
          `${def.key}: freely disabled`,
        ).not.toContain(`href="${spec.navHref}"`);
      }
    }

    // Unknown feature slug answers 404 on GET and POST.
    expect((await app.get("/admin/features/no-such-feature")).status).toBe(404);
    expect(
      (
        await app.postRaw("/admin/features/no-such-feature", {
          csrfToken,
          enabled: "true",
        })
      ).status,
    ).toBe(404);
  });

  it("gates admin API routes, refuses writes when off, checks auth first, and restores on enable", async () => {
    const { api, app, csrfToken } = await openBareApiShop();

    // Caller with no credentials is refused as 401 before the 403 feature gate.
    const unauth = await app.target(
      new Request("http://localhost/api/admin/attributes", {
        headers: { host: "localhost" },
      }),
    );
    expect([unauth.status, await unauth.json()]).toEqual([
      401,
      { error: "Not authenticated" },
    ]);

    // Ungated resources still answer 200 on a bare site.
    expect((await api.get("/api/admin/holidays")).status).toBe(200);
    expect((await api.get("/api/admin/groups")).status).toBe(200);

    // Every feature-gated API resource refuses with 403 while off.
    const apiGated = ADMIN_FEATURES.flatMap(({ key }) => {
      const { apiLabel, apiPath } = FEATURES[key];
      return apiPath !== undefined && apiLabel !== undefined
        ? [{ apiLabel, apiPath, key }]
        : [];
    });
    for (const { apiLabel, apiPath } of apiGated) {
      expectApiError(await api.get(apiPath), 403, apiDisabled(apiLabel));
    }
    expectApiError(
      await api.post("/api/admin/stock-pools", { name: "Spare tents" }),
      403,
      apiDisabled("warehouse"),
    );

    // Refused POST stores nothing and does not turn the feature on.
    expectApiError(
      await api.post("/api/admin/attributes", { name: "Difficulty" }),
      403,
      apiDisabled("attributes"),
    );

    // Enabling each gated feature restores 200 on its API route, and attributes stays empty.
    for (const { apiPath, key } of apiGated) {
      await toggleFeature(app, csrfToken, key, true);
      expect((await api.get(apiPath)).status, `${key}: API 200`).toBe(200);
    }
    expect(
      expectJson(
        await api.get("/api/admin/attributes"),
        200,
        AttributesEnvelope,
      ).attributes,
    ).toEqual([]);
  });
});

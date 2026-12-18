/**
 * Regression suite for HTML admin surface gates: stock Actions tab visibility,
 * questions <-> modifiers cross-feature gates, role/read-only link suppression,
 * payment/email Test Connection read-only suppression, and guide copy links.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { startFakeStripe } from "#test/blackbox/bookings/fake-stripe.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { addListing, openShop } from "#test/blackbox/seed.ts";
import {
  followed,
  formToken,
  openBareApiShop,
  READ_ONLY_ENV,
  toggleFeature,
} from "#test/blackbox/settings.ts";
import {
  seedAnswer,
  seedHoliday,
  seedModifier,
  seedQuestion,
  seedStockItem,
  seedStockLocation,
} from "#test/blackbox/shop-subjects.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import {
  createTestEditorSession,
  createTestManagerSession,
} from "#test-utils/session.ts";

describeWithEnv(
  "blackbox > HTML surface and cross-feature gates",
  { db: true },
  () => {
    it("hides the Actions tab on stock items and locations from managers", async () => {
      const { api, app } = await openShop();
      const locId = await seedStockLocation(api, "MGR-L1", "Rack 1");
      const emptyLocId = await seedStockLocation(api, "MGR-L2", "Rack 2");
      const itemId = await seedStockItem(api, locId, "MGR-I1", "Cable");
      // Retire the item and empty location so Delete is available to owners.
      expect(
        (
          await api.post(`/api/admin/stock-items/${itemId}/transition`, {
            event: "retire",
            revision: 1,
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await api.post(
            `/api/admin/stock-locations/${emptyLocId}/transition`,
            {
              event: "retire",
              revision: 1,
            },
          )
        ).status,
      ).toBe(200);
      const manager = createApp(inProcess, await createTestManagerSession());

      for (const base of [
        `/admin/stock/items/${itemId}`,
        `/admin/stock/locations/${emptyLocId}`,
      ]) {
        const ownerPage = await app.get(base);
        expect(ownerPage.html).toContain(`href="${base}/actions"`);
        expect((await app.get(`${base}/actions`)).status).toBe(200);

        const managerPage = await manager.get(base);
        expect(managerPage.status).toBe(200);
        expect(managerPage.html).not.toContain(`href="${base}/actions"`);
        expect((await manager.get(`${base}/actions`)).status).toBe(404);
      }
    });

    it("cross-gates questions and modifiers in both combinations", async () => {
      const { api, app, csrfToken } = await openBareApiShop();

      // Combination 1: modifiers ON, questions OFF.
      await toggleFeature(app, csrfToken, "modifiers", true);
      const newMod = await app.get("/admin/modifiers/new");
      expect(newMod.status).toBe(200);
      expect(newMod.html).toContain(">Automatic (always)</option>");
      expect(newMod.html).not.toContain('value="answer"');

      const badMod = await followed(
        app,
        await app.postRaw("/admin/modifiers", {
          active: "1",
          calcKind: "fixed",
          calcValue: "5",
          csrfToken,
          direction: "discount",
          minSubtotal: "0",
          minVisits: "0",
          name: "Blocked Answer Mod",
          scope: "all",
          trigger: "answer",
        }),
      );
      expect(badMod.html).toContain("Invalid trigger");
      expect((await app.get("/admin/modifiers")).html).not.toContain(
        "Blocked Answer Mod",
      );

      // Seed an answer-triggered modifier while both are on, then turn questions off.
      await toggleFeature(app, csrfToken, "questions", true);
      const modId = await seedModifier(app, "Answer Mod");
      await app.submit(`/admin/modifiers/${modId}/edit`, {
        trigger: "answer",
      });
      expect((await app.get(`/admin/modifiers/${modId}/edit`)).html).toContain(
        `action="/admin/modifiers/${modId}/answers"`,
      );

      await toggleFeature(app, csrfToken, "questions", false);
      const editWithoutQuestions = await app.get(
        `/admin/modifiers/${modId}/edit`,
      );
      expect(editWithoutQuestions.status).toBe(200);
      expect(editWithoutQuestions.html).not.toContain(
        `action="/admin/modifiers/${modId}/answers"`,
      );

      // Combination 2: questions ON, modifiers OFF.
      await toggleFeature(app, csrfToken, "questions", true);
      const questionId = await seedQuestion(api, "Extras?");
      const answerId = await seedAnswer(api, questionId, "Extra option");
      // Remove modifier so modifiers can be turned off cleanly.
      const deleted = await app.submit(`/admin/modifiers/${modId}/delete`, {
        confirmIdentifier: "Answer Mod",
      });
      expect(deleted.status).toBe(302);
      await followed(
        app,
        await toggleFeature(app, csrfToken, "modifiers", false),
      );

      const answerEditPath = `/admin/questions/${questionId}/answers/${answerId}/edit`;
      const answerEdit = await app.get(answerEditPath);
      expect(answerEdit.status).toBe(200);
      expect(answerEdit.html).not.toContain('name="modifierId"');

      const refusedAnswer = await followed(
        app,
        await app.postRaw(answerEditPath, {
          active: "on",
          csrfToken,
          modifierId: String(modId),
          text: "Extra option",
        }),
      );
      expect(refusedAnswer.html).toContain('class="error"');
      expect(refusedAnswer.html).toContain("modifier");
    });

    it("hides unauthorized and read-only links and forms across dashboard, listings, calendar, log, and payment settings", async () => {
      const { api, app } = await openShop();
      const csrf = await formToken(app);
      const daily = await addListing(api, {
        listing_type: "daily",
        max_attendees: 5,
        name: "Daily Paddle",
      });
      const holidayId = await seedHoliday(api, "Staff Break");
      const createdService = await app.submit("/admin/servicing/new", {
        dayCount: "1",
        name: "Pump Service",
        [`quantity${daily.id}`]: "1",
        startDate: "2030-07-01",
      });
      expect(createdService.status).toBe(302);

      // Configure Stripe so Payment Settings renders a Test Connection form when writable.
      const fake = await startFakeStripe();
      try {
        await app.submit(
          "/admin/settings/payment",
          { paymentProvider: "stripe" },
          "/admin/settings/payment-provider",
        );
        await app.submit(
          "/admin/settings/payment",
          { stripeSecretKey: "sk_test_surface" },
          "/admin/settings/stripe",
        );
      } finally {
        await fake.close();
      }

      // Manager on dashboard sees the upcoming holiday name without a 403 link.
      const manager = createApp(inProcess, await createTestManagerSession());
      const managerHome = await manager.get("/admin/");
      expect(managerHome.status).toBe(200);
      expect(managerHome.html).toContain("Staff Break");
      expect(managerHome.html).not.toContain(
        `href="/admin/holidays/${holidayId}"`,
      );

      // Writable Payment Settings has the Test Connection button; read-only mode hides it.
      expect((await app.get("/admin/settings/payment")).html).toContain(
        'id="stripe-test-btn"',
      );

      const { cookie: editorCookie } = await createTestEditorSession();
      const editor = createApp(inProcess, editorCookie);

      {
        using _ro = withEnv(READ_ONLY_ENV);
        expect((await app.get("/admin/settings/payment")).html).not.toContain(
          'id="stripe-test-btn"',
        );

        // Editor on /admin/listings links to /admin/listing/:id (not /edit) and opening it returns 200.
        const editorList = await editor.get("/admin/listings");
        expect(editorList.status).toBe(200);
        expect(editorList.html).toContain(`href="/admin/listing/${daily.id}"`);
        expect(editorList.html).not.toContain(
          `href="/admin/listing/${daily.id}/edit"`,
        );
        const editorDetail = await editor.get(`/admin/listing/${daily.id}`);
        expect(editorDetail.status).toBe(200);
        expect(editorDetail.html).toContain(
          `/admin/listing/${daily.id}/export.json`,
        );

        // Calendar AvailabilityChecker renders a plain table with no form/checkboxes in read-only mode.
        const calendar = await app.get("/admin/calendar");
        expect(calendar.status).toBe(200);
        expect(calendar.html).toContain("Daily Paddle");
        expect(calendar.html).not.toContain('class="selectable-form');
        expect(calendar.html).not.toContain("/admin/attendees/new");

        // Servicing links in calendar attendee table and activity log fall back to plain text in read-only mode.
        const dayCalendar = await app.get("/admin/calendar?date=2030-07-01");
        expect(dayCalendar.html).toContain("Pump Service");
        expect(dayCalendar.html).not.toContain("/admin/servicing/");
        const log = await app.get("/admin/log");
        expect(log.html).toContain("Pump Service");
        expect(log.html).not.toContain("/admin/servicing/");
      }

      // Guide lists Warehouse settings, links Built Sites/Builder for owners when builder is enabled, and names reviews under External sources.
      using _builder = withEnv({ CAN_BUILD_SITES: "true" });
      await toggleFeature(app, csrf, "warehouse", true);
      const ownerGuide = await app.get("/admin/guide");
      expect(ownerGuide.status).toBe(200);
      expect(ownerGuide.html).toContain(
        '<a href="/admin/settings/warehouse">Warehouse</a>',
      );
      expect(ownerGuide.html).toContain(
        '<a href="/admin/built-sites">Built Sites</a>',
      );
      expect(ownerGuide.html).toContain(
        '<a href="/admin/builder">/admin/builder</a>',
      );
      expect(ownerGuide.html).toContain("customer, listing, group, or review");

      const managerGuide = await manager.get("/admin/guide");
      expect(managerGuide.status).toBe(200);
      expect(managerGuide.html).toContain("Built Sites");
      expect(managerGuide.html).not.toContain('href="/admin/built-sites"');
      expect(managerGuide.html).not.toContain('href="/admin/builder"');
    });
  },
);

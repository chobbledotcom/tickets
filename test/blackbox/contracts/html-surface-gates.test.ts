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
  { db: true, storage: "local" },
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
      expect(newMod.html).not.toContain('name="maxPerOrder"');
      expect(newMod.html).not.toContain("question answers apply");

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

      const badCap = await followed(
        app,
        await app.postRaw("/admin/modifiers", {
          active: "1",
          calcKind: "fixed",
          calcValue: "5",
          csrfToken,
          direction: "discount",
          maxPerOrder: "1",
          minSubtotal: "0",
          minVisits: "0",
          name: "Blocked Cap Mod",
          scope: "all",
          trigger: "automatic",
        }),
      );
      expect(badCap.html).toContain("This form sent a field it does not show.");

      // An answer-triggered modifier keeps questions locked on so an unrelated
      // edit can never silently rewrite trigger to automatic or drop maxPerOrder.
      await toggleFeature(app, csrfToken, "questions", true);
      const modId = await seedModifier(app, "Answer Mod");
      await app.submit(`/admin/modifiers/${modId}/edit`, {
        maxPerOrder: "2",
        trigger: "answer",
      });
      expect((await app.get(`/admin/modifiers/${modId}/edit`)).html).toContain(
        `action="/admin/modifiers/${modId}/answers"`,
      );

      await toggleFeature(app, csrfToken, "questions", false);
      expect((await app.get("/admin/questions")).status).toBe(200);
      const renamed = await app.submit(`/admin/modifiers/${modId}/edit`, {
        name: "Renamed Answer Mod",
      });
      expect(renamed.status).toBe(302);
      const afterRename = await app.get(`/admin/modifiers/${modId}/edit`);
      expect(afterRename.html).toContain('value="answer" selected');
      expect(afterRename.html).toContain('name="maxPerOrder"');
      expect(afterRename.html).toContain('value="2"');
      expect(afterRename.html).toContain(
        `action="/admin/modifiers/${modId}/answers"`,
      );

      // Combination 2: questions ON, modifiers OFF.
      await toggleFeature(app, csrfToken, "questions", true);
      const questionId = await seedQuestion(api, "Extras?");
      const answerId = await seedAnswer(api, questionId, "Extra option");
      // Remove modifier so modifiers can be turned off cleanly.
      const deleted = await app.submit(`/admin/modifiers/${modId}/delete`, {
        confirmIdentifier: "Renamed Answer Mod",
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

      // Configure email notifications so Email Settings renders Send Test Email when writable.
      await app.submit(
        "/admin/settings/emails",
        {
          emailApiKey: "re_test_surface",
          emailFromAddress: "tickets@example.com",
          emailProvider: "resend",
        },
        "/admin/settings/email",
      );

      // Manager on dashboard sees the upcoming holiday name without a 403 link.
      const manager = createApp(inProcess, await createTestManagerSession());
      const managerHome = await manager.get("/admin/");
      expect(managerHome.status).toBe(200);
      expect(managerHome.html).toContain("Staff Break");
      expect(managerHome.html).not.toContain(
        `href="/admin/holidays/${holidayId}"`,
      );

      // Writable Payment and Email Settings offer save/action POST forms and Test Connection.
      const writablePayment = await app.get("/admin/settings/payment");
      expect(writablePayment.html).toContain('id="stripe-test-btn"');
      expect(writablePayment.html).toContain('action="/admin/settings/stripe"');
      const writableEmails = await app.get("/admin/settings/emails");
      expect(writableEmails.html).toContain(
        'action="/admin/settings/email/test"',
      );

      const { cookie: editorCookie } = await createTestEditorSession();
      const editor = createApp(inProcess, editorCookie);

      {
        using _ro = withEnv(READ_ONLY_ENV);
        // Payment Settings retains readable settings in disabled fieldsets with zero blocked POST forms.
        const roPayment = await app.get("/admin/settings/payment");
        expect(roPayment.status).toBe(200);
        expect(roPayment.html).not.toContain('id="stripe-test-btn"');
        expect(roPayment.html).not.toContain('action="/admin/settings/stripe"');
        expect(roPayment.html).not.toContain(
          'action="/admin/settings/payment-provider"',
        );
        expect(roPayment.html).not.toContain("Update Stripe credentials");
        expect(roPayment.html).toContain(
          '<fieldset class="admin-form-section" disabled>',
        );
        expect(roPayment.html).toContain("Stripe");

        // Email Settings omits Send Test Email and keeps readable values disabled with no POST form.
        const roEmails = await app.get("/admin/settings/emails");
        expect(roEmails.status).toBe(200);
        expect(roEmails.html).not.toContain('action="/admin/settings/email"');
        expect(roEmails.html).not.toContain(
          'action="/admin/settings/email/test"',
        );
        expect(roEmails.html).toContain("tickets@example.com");
        expect(roEmails.html).toContain(
          '<fieldset class="admin-form-section" disabled>',
        );

        // Read-only-safe POST forms (backup creation) stay open in ordinary read-only mode.
        const roBackup = await app.get("/admin/backup");
        expect(roBackup.status).toBe(200);
        expect(roBackup.html).toContain('action="/admin/backup/create"');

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
        '<code><a href="/admin/builder">/admin/builder</a></code>',
      );
      expect(ownerGuide.html).toContain("customer, listing, group, or review");

      const managerGuide = await manager.get("/admin/guide");
      expect(managerGuide.status).toBe(200);
      expect(managerGuide.html).toContain("Built Sites");
      expect(managerGuide.html).not.toContain('href="/admin/built-sites"');
      expect(managerGuide.html).not.toContain('href="/admin/builder"');
    });

    it("keeps check-in controls open in read-only mode and hides them in update mode", async () => {
      const { api, app } = await openShop();
      const listing = await addListing(api, {
        max_attendees: 5,
        max_quantity: 2,
        name: "Door Show",
      });
      const booked = await api.post("/api/admin/attendees", {
        email: "door@example.com",
        lines: [{ listingId: listing.id, quantity: 2 }],
        name: "Door Guest",
      });
      expect(booked.status).toBe(201);
      const attendee = (
        booked.body as { attendee: { id: number; ticket_token: string } }
      ).attendee;

      {
        using _readOnly = withEnv(READ_ONLY_ENV);
        const overview = await app.get(`/admin/attendees/${attendee.id}`);
        expect(overview.status).toBe(200);
        expect(overview.html).toContain("attendee-checkins-template");
        const roster = await app.get(`/admin/listing/${listing.id}/attendees`);
        expect(roster.status).toBe(200);
        expect(roster.html).toContain(`/attendee/${attendee.id}/checkin`);
        const checkinPage = await app.get(`/checkin/${attendee.ticket_token}`);
        expect(checkinPage.status).toBe(200);
        expect(checkinPage.html).toContain("bulk-checkin");
      }

      {
        using _updating = withEnv({ UPDATE_IN_PROGRESS: "1" });
        const overview = await app.get(`/admin/attendees/${attendee.id}`);
        expect(overview.status).toBe(200);
        expect(overview.html).not.toContain("attendee-checkins-template");
        expect(overview.html).not.toContain("refresh-payment");
        const roster = await app.get(`/admin/listing/${listing.id}/attendees`);
        expect(roster.status).toBe(200);
        expect(roster.html).not.toContain(`/attendee/${attendee.id}/checkin`);
        const checkinPage = await app.get(`/checkin/${attendee.ticket_token}`);
        expect(checkinPage.status).toBe(200);
        expect(checkinPage.html).not.toContain("bulk-checkin");
        // Backup creation POST stays open in read-only mode but disappears in update mode.
        const updatingBackup = await app.get("/admin/backup");
        expect(updatingBackup.status).toBe(200);
        expect(updatingBackup.html).not.toContain(
          'action="/admin/backup/create"',
        );
      }
    });
  },
);

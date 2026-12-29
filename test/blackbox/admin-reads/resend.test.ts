import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { editLineIndexFor } from "#test/blackbox/bookings/edit-lines.ts";
import { addListing, createdId } from "#test/blackbox/seed.ts";
import { openBareApiShop } from "#test/blackbox/settings.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { refundBookedOrder } from "#test-utils/ledger.ts";
import { checkAdminPage } from "./shop.ts";

const WEBHOOK = "https://hooks.example.test/registration";
const WEBHOOK_CHOICE = 'name="resendSides" type="radio" value="webhooks"';
const EMAIL_ONLY = 'name="resendSides" type="hidden" value="email"';

describeWithEnv(
  "Re-send notification reads",
  { db: true, triggers: true },
  () => {
    it("offers the default webhook only while the second listing has places booked", async () => {
      const { api, app } = await openBareApiShop();
      const day = await addListing(api, {
        max_attendees: 10,
        name: "Day ticket",
      });
      const night = await addListing(api, {
        max_attendees: 10,
        name: "Night ticket",
        use_defaults: true,
      });
      const id = await createdId(api, "/api/admin/attendees", "attendee", {
        email: "sam@example.com",
        lines: [day, night].map(({ id }) => ({ listingId: id, quantity: 1 })),
        name: "Sam Guest",
      });
      const root = `/admin/attendees/${id}`;
      const path = `${root}/resend-notification`;
      const check = checkAdminPage(app);
      await check(path, 2, "Sam Guest", EMAIL_ONLY);
      const defaults = await app.submit("/admin/listing-defaults", {
        defaultWebhookUrl: WEBHOOK,
      });
      expect(defaults.status).toBe(302);
      await check(path, 2, "Sam Guest", WEBHOOK_CHOICE);

      const edit = await app.get(`${root}/edit`);
      const index = editLineIndexFor(edit.html, night.id);
      const saved = await app.submitPage(edit, root, {
        [`noqty${index}`]: "1",
        [`qty${index}`]: "0",
      });
      expect(saved.status).toBe(302);
      await check(path, 2, "Sam Guest", EMAIL_ONLY);
    });

    it("hides the webhook after a refund", async () => {
      const { api, app } = await openBareApiShop();
      const listing = await addListing(api, {
        max_attendees: 5,
        name: "Late show",
        unit_price: 500,
        webhook_url: WEBHOOK,
      });
      const id = await createdId(api, "/api/admin/attendees", "attendee", {
        lines: [{ listingId: listing.id, quantity: 1 }],
        name: "Chris Guest",
        notifications: false,
        payments: [{ amount: 500 }],
      });
      const path = `/admin/attendees/${id}/resend-notification`;
      const check = checkAdminPage(app);
      await check(path, 2, "Chris Guest", WEBHOOK_CHOICE);
      await refundBookedOrder(id, listing.id);
      const refunded = await check(path, 2, "Chris Guest", EMAIL_ONLY);
      expect(refunded).not.toContain(WEBHOOK_CHOICE);
    });
  },
);

/** Creating an attendee through the admin HTML form and through the admin JSON
 * API both save through the same create pipeline: overbooking, ledger legs,
 * owed-email flags, outgoing webhooks, activity logs, and write refusals. */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import { sql } from "#db/sql.ts";
import { requireValue } from "#shared/required-value.ts";
import type { Api } from "#test/blackbox/api.ts";
import type { App } from "#test/blackbox/driver.ts";
import { addListing, openApi } from "#test/blackbox/seed.ts";
import { loggedIn } from "#test/blackbox/settings.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withDbFault } from "#test-utils/db-fault.ts";
import { stubFetch } from "#test-utils/fetch-stub.ts";
import { withExpectedError } from "#test-utils/mocks.ts";
import { laggingReplica } from "#test-utils/raw-db.ts";
import { apiRequest } from "#test-utils/session.ts";

const HOOK_URL = "https://hooks.example.test/attendee-create";

const AttendeeResponse = v.object({
  attendee: v.looseObject({
    created: v.string(),
    email_pending: v.number(),
    id: v.number(),
    name: v.string(),
    remaining_balance: v.number(),
    ticket_token: v.string(),
  }),
});

const RosterResponse = v.object({
  attendees: v.array(
    v.looseObject({
      email_pending: v.number(),
      id: v.number(),
      name: v.string(),
      quantity: v.number(),
    }),
  ),
});

const ErrorResponse = v.looseObject({ error: v.string() });

const openAdmin = async (): Promise<{ api: Api; owner: App }> => {
  const owner = await loggedIn();
  return { api: await openApi(owner), owner };
};

const lineIndexFor = async (owner: App, listingId: number): Promise<string> => {
  const html = (await owner.get("/admin/attendees/new")).html;
  return requireValue(
    html.match(
      new RegExp(`name="lineListing(\\d+)"[^>]* value="${listingId}"`),
    ),
    `Listing ${listingId} not found on add-attendee form`,
  )[1] as string;
};

const webhookCallsTo = (
  calls: readonly { args: readonly unknown[] }[],
  url: string,
): number => calls.filter(({ args }) => String(args[0]) === url).length;

describeWithEnv(
  "admin attendee creation through HTML form and JSON API",
  { db: true, triggers: true },
  () => {
    it("creates via API with overbooking, receipts, options, notifications, and activity", async () => {
      using fetched = stubFetch(() => new Response("{}"));
      const { api, owner } = await openAdmin();
      const listing = await addListing(api, {
        fields: "email",
        max_attendees: 1,
        max_quantity: 2,
        name: "Hooked Fair",
        unit_price: 500,
        webhook_url: HOOK_URL,
      });

      const created = await api.post("/api/admin/attendees", {
        adjustments: [{ amount: 100, description: "Delivery" }],
        created: "2026-09-01T09:00:00Z",
        email: "ada@example.com",
        lines: [{ listingId: listing.id, quantity: 2 }],
        name: "Ada Lovelace",
        payments: [{ amount: 300 }],
        ticketToken: "create-token-1",
      });
      expect(created.status).toBe(201);
      const { attendee } = v.parse(AttendeeResponse, created.body);
      expect(attendee.remaining_balance).toBe(800);
      expect(attendee.email_pending).toBe(2);
      expect(attendee.created).toBe("2026-09-01T09:00:00.000Z");
      expect(attendee.ticket_token).toBe("create-token-1");
      expect(webhookCallsTo(fetched.calls, HOOK_URL)).toBe(1);

      const activity = (await owner.get(`/admin/attendees/${attendee.id}`))
        .html;
      expect(activity).toContain("Ada Lovelace");
      expect(activity).toContain("added via API");
    });

    it("creates silently when notifications is false", async () => {
      using fetched = stubFetch(() => new Response("{}"));
      const { api } = await openAdmin();
      const listing = await addListing(api, {
        fields: "email",
        max_attendees: 5,
        name: "Silent Fair",
        unit_price: 400,
        webhook_url: HOOK_URL,
      });

      const created = await api.post("/api/admin/attendees", {
        email: "silent@example.com",
        lines: [{ listingId: listing.id, quantity: 1 }],
        name: "Silent Buyer",
        notifications: false,
      });
      expect(created.status).toBe(201);
      const { attendee } = v.parse(AttendeeResponse, created.body);
      expect(attendee.email_pending).toBe(0);
      expect(webhookCallsTo(fetched.calls, HOOK_URL)).toBe(0);

      const unknownSource = await api.post("/api/admin/attendees", {
        external_id: "EXT-404",
        external_source_id: 999_999,
        lines: [{ listingId: listing.id, quantity: 1 }],
        name: "Unknown Source",
      });
      expect(unknownSource.status).toBe(400);
      expect(v.parse(ErrorResponse, unknownSource.body).error).toBe(
        "Unknown external source",
      );
    });

    it("refuses an empty add form, flags email on booked rows, and skips email on no-quantity rows", async () => {
      using fetched = stubFetch(() => new Response("{}"));
      const { api, owner } = await openAdmin();
      const listing = await addListing(api, {
        fields: "email",
        max_attendees: 5,
        name: "Form Fair",
        unit_price: 500,
        webhook_url: HOOK_URL,
      });
      const index = await lineIndexFor(owner, listing.id);

      const empty = await owner.submit("/admin/attendees/new", {
        name: "No Lines",
      });
      expect(empty.status).toBe(200);
      expect(empty.html).toContain("Add at least one listing");

      const noQty = await owner.submit("/admin/attendees/new", {
        email: "ghost@example.com",
        name: "Ghost Buyer",
        [`noqty${index}`]: "1",
      });
      expect(noQty.status).toBe(302);
      expect(webhookCallsTo(fetched.calls, HOOK_URL)).toBe(0);

      const booked = await owner.submit("/admin/attendees/new", {
        email: "real@example.com",
        name: "Real Buyer",
        [`qty${index}`]: "1",
      });
      expect(booked.status).toBe(302);
      expect(webhookCallsTo(fetched.calls, HOOK_URL)).toBe(1);

      const roster = v.parse(
        RosterResponse,
        (await api.get(`/api/admin/listings/${listing.id}/attendees`)).body,
      );
      const byName = new Map(
        roster.attendees.map((row) => [row.name, row.email_pending]),
      );
      expect(byName.get("Ghost Buyer")).toBe(0);
      expect(byName.get("Real Buyer")).toBe(2);
    });

    it("reports capacity refusal cleanly when the guarded insert aborts", async () => {
      const { api, owner } = await openAdmin();
      const listing = await addListing(api, {
        max_attendees: 5,
        name: "Guard Fair",
      });
      const index = await lineIndexFor(owner, listing.id);

      await withDbFault(
        sql`CREATE TRIGGER refuse_booking_insert BEFORE INSERT ON listing_attendees
            WHEN NEW.listing_id IS NOT NULL
            BEGIN SELECT RAISE(IGNORE); END`,
        "refuse_booking_insert",
        async () => {
          const apiRes = await api.post("/api/admin/attendees", {
            lines: [{ listingId: listing.id, quantity: 1 }],
            name: "Refused API",
          });
          expect(apiRes.status).toBe(400);
          expect(v.parse(ErrorResponse, apiRes.body).error).toBe(
            "The order could not be created",
          );

          const formRes = await owner.submit("/admin/attendees/new", {
            name: "Refused Form",
            [`qty${index}`]: "1",
          });
          expect(formRes.status).toBe(200);
          expect(formRes.html).toContain("Not enough spots available");
        },
      );
    });

    it("recovers the winning booking on a concurrent token race and rethrows other write failures", async () => {
      const { api } = await openAdmin();
      const listing = await addListing(api, {
        max_attendees: 10,
        name: "Race Fair",
      });
      const body = {
        lines: [{ listingId: listing.id, quantity: 1 }],
        name: "Racer",
        ticketToken: "race-blackbox-token",
      };
      using _lag = laggingReplica();
      const [first, second] = await Promise.all([
        api.post("/api/admin/attendees", body),
        api.post("/api/admin/attendees", body),
      ]);
      expect([first.status, second.status].toSorted()).toEqual([200, 201]);
      const firstId = v.parse(AttendeeResponse, first.body).attendee.id;
      const secondId = v.parse(AttendeeResponse, second.body).attendee.id;
      expect(secondId).toBe(firstId);
      expect(await api.post("/api/admin/attendees", body)).toMatchObject({
        body: { attendee: { id: firstId, name: "Racer" } },
        status: 200,
      });

      await withExpectedError(async () => {
        await withDbFault(
          sql`CREATE TRIGGER fail_attendee_insert BEFORE INSERT ON attendees
              BEGIN SELECT RAISE(ABORT, 'attendee insert exploded'); END`,
          "fail_attendee_insert",
          async () => {
            const failed = await apiRequest("/api/admin/attendees", {
              body: {
                lines: [{ listingId: listing.id, quantity: 1 }],
                name: "Exploded",
                ticketToken: "never-stored-token",
              },
              method: "POST",
            });
            expect(failed.status).toBe(503);
          },
        );
      });
    });
  },
);

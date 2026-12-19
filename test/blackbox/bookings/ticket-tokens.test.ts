/**
 * Coexistence of unmigrated legacy 10-character ticket tokens and newly issued
 * 128-bit (32-character) tokens across guest ticket pages, check-in pages,
 * offline door caches, and live/queued door scans.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import { fromBase64Url } from "#crypto/utils.ts";
import { requireValue } from "#shared/required-value.ts";
import { hmacHex } from "#shared/sha256.ts";
import { TicketCachePageSchema } from "#shared/ticket-cache.ts";
import { type Api, createSessionApi, expectJson } from "#test/blackbox/api.ts";
import { type App, createApp, inProcess } from "#test/blackbox/driver.ts";
import { addListing, openApi } from "#test/blackbox/seed.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const LEGACY_TOKEN = "A1B2C3D4E5";
const MODERN_TOKEN_PATTERN = /^[0-9A-F]{32}$/;

const CreatedAttendeeSchema = v.object({
  attendee: v.looseObject({
    id: v.number(),
    ticket_token: v.string(),
  }),
});

const ScanOutcomeSchema = v.looseObject({
  name: v.string(),
  status: v.string(),
});

const openBookingShop = async () => {
  const app = createApp(inProcess);
  await app.logIn();
  const api = await openApi(app);
  const listing = await addListing(api, {
    max_attendees: 10,
    name: "Token Coexistence Gig",
  });
  return { api, app, listing };
};

const bookAttendee = async (
  api: Api,
  listingId: number,
  name: string,
  email: string,
  ticketToken?: string,
): Promise<string> => {
  const answer = await api.post("/api/admin/attendees", {
    email,
    lines: [{ listingId, quantity: 1 }],
    name,
    ...(ticketToken === undefined ? {} : { ticketToken }),
  });
  return expectJson(answer, 201, CreatedAttendeeSchema).attendee.ticket_token;
};

const readScannerAttr = (
  html: string,
  pattern: RegExp,
  label: string,
): string =>
  requireValue(html.match(pattern)?.[1], `Scanner page carries no ${label}`);

const openListingDoor = async (app: App, listingId: number) => {
  const page = await app.get(`/admin/listing/${listingId}/scanner`);
  expect(page.status).toBe(200);
  const doorKey = fromBase64Url(
    readScannerAttr(
      page.html,
      /data-door-cache-key="([^"]+)"/,
      "door cache key",
    ),
  );
  const csrfToken = readScannerAttr(
    page.html,
    /<meta name="csrf-token" content="([^"]+)"/,
    "CSRF token",
  );
  const sessionApi = createSessionApi(
    app.target,
    app.cookieHeader(),
    csrfToken,
  );
  return { doorKey, sessionApi };
};

describeWithEnv(
  "legacy and 128-bit ticket token coexistence",
  { db: true },
  () => {
    it("issues 32-character hex tokens and serves legacy 10-character tokens on guest pages", async () => {
      const { api, app, listing } = await openBookingShop();
      const modernToken = await bookAttendee(
        api,
        listing.id,
        "Jack Fresh",
        "jack@example.com",
      );
      expect(modernToken).toMatch(MODERN_TOKEN_PATTERN);

      const legacyToken = await bookAttendee(
        api,
        listing.id,
        "Ivy Issued",
        "ivy@example.com",
        LEGACY_TOKEN,
      );
      expect(legacyToken).toBe(LEGACY_TOKEN);

      const combinedTickets = await app.get(`/t/${legacyToken}+${modernToken}`);
      expect(combinedTickets.status).toBe(200);
      expectIncludesAll(combinedTickets.html, [
        legacyToken,
        modernToken,
        `/t/${legacyToken}/svg`,
        `/t/${modernToken}/svg`,
      ]);

      for (const token of [legacyToken, modernToken]) {
        const svg = await app.get(`/t/${token}/svg`);
        expect(svg.status).toBe(200);
        expect(svg.headers.get("content-type")).toBe("image/svg+xml");
        expect(svg.html.startsWith("<svg")).toBe(true);
      }

      const combinedCheckin = await app.get(
        `/checkin/${legacyToken}+${modernToken}`,
      );
      expect(combinedCheckin.status).toBe(200);
      expectIncludesAll(combinedCheckin.html, ["Ivy Issued", "Jack Fresh"]);
    });

    it("serves and admits both legacy and 128-bit tokens at the same door", async () => {
      const { api, app, listing } = await openBookingShop();
      const legacyToken = await bookAttendee(
        api,
        listing.id,
        "Ivy Issued",
        "ivy@example.com",
        LEGACY_TOKEN,
      );
      const modernToken = await bookAttendee(
        api,
        listing.id,
        "Jack Fresh",
        "jack@example.com",
      );
      expect(modernToken).toMatch(MODERN_TOKEN_PATTERN);

      const { doorKey, sessionApi } = await openListingDoor(app, listing.id);
      const legacyHash = await hmacHex(doorKey, legacyToken);
      const modernHash = await hmacHex(doorKey, modernToken);

      const expectedEntries = [
        { details: [], hash: legacyHash, name: "Ivy Issued", quantity: 1 },
        { details: [], hash: modernHash, name: "Jack Fresh", quantity: 1 },
      ].toSorted((one, two) => one.hash.localeCompare(two.hash));

      const initialCache = expectJson(
        await sessionApi.get(`/admin/listing/${listing.id}/scan-cache`),
        200,
        TicketCachePageSchema,
      );
      expect(initialCache).toEqual({
        entries: expectedEntries,
        next: null,
        people: 2,
        total: 2,
      });

      const liveScan = expectJson(
        await sessionApi.post(`/admin/listing/${listing.id}/scan`, {
          token: legacyToken,
        }),
        200,
        ScanOutcomeSchema,
      );
      expect(liveScan).toMatchObject({
        name: "Ivy Issued",
        status: "checked_in",
      });

      const offlineScan = expectJson(
        await sessionApi.post(`/admin/listing/${listing.id}/scan`, {
          operation_id: "018f3c2e-1b7d-7f31-9d4a-2f5c8e6a9b20",
          token_hash: modernHash,
        }),
        200,
        ScanOutcomeSchema,
      );
      expect(offlineScan).toMatchObject({
        name: "Jack Fresh",
        status: "checked_in",
      });

      const afterCache = expectJson(
        await sessionApi.get(`/admin/listing/${listing.id}/scan-cache`),
        200,
        TicketCachePageSchema,
      );
      expect(afterCache).toEqual({
        entries: [],
        next: null,
        people: 2,
        total: 2,
      });
    });
  },
);

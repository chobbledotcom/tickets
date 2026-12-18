/**
 * Admin API response keys and `/admin/api-keys/docs` documentation words are
 * gated by enabled admin features and `CAN_BUILD_SITES`.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import { expectApiError, expectJson } from "#test/blackbox/api.ts";
import { openBareApiShop, toggleFeature } from "#test/blackbox/settings.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";

const AnyRecord = v.record(v.string(), v.unknown());
const ListingEnvelope = v.object({ listing: AnyRecord });
const ListingsEnvelope = v.looseObject({
  features: v.optional(v.record(v.string(), v.boolean())),
  listings: v.array(AnyRecord),
});
const AttendeeEnvelope = v.object({ attendee: AnyRecord });
const AttendeesEnvelope = v.looseObject({ attendees: v.array(AnyRecord) });

/** The keys a listing answer holds only while their feature is on. */
const FEATURE_KEYS = [
  "assign_built_site",
  "attribute_option_ids",
  "category_ids",
  "initial_site_months",
  "months_per_unit",
  "recurring_interval",
  "recurring_price",
  "uses_logistics",
];

const featureKeysOf = (listing: Record<string, unknown>): string[] =>
  FEATURE_KEYS.filter((key) => key in listing);

const FEATURE_WORDS = [
  "/api/admin/attributes",
  "/api/admin/categories",
  "/api/categories",
  "/api/admin/questions",
  "/api/admin/site-pages/:pageId",
  "/api/admin/site-pages/home",
  "/api/admin/external-sources",
  "attribute_option_ids",
  "category_ids",
  "assign_built_site",
  "initial_site_months",
  "months_per_unit",
  "recurring_interval",
  "recurring_price",
  "uses_logistics",
  "split_logistics_agents",
];

describeWithEnv(
  "blackbox > feature-gated API keys & docs",
  { db: true },
  () => {
    it("gates listing/attendee feature keys and API docs words by enabled features and CAN_BUILD_SITES", async () => {
      const { api, app, csrfToken } = await openBareApiShop();

      // With all other features off and CAN_BUILD_SITES unset:
      {
        using _env = withEnv({ CAN_BUILD_SITES: undefined });

        expectApiError(
          await api.post("/api/admin/listings", {
            attribute_option_ids: [],
            max_attendees: 5,
            name: "Walk",
          }),
          400,
          "attribute_option_ids needs attributes turned on",
        );
        expect(
          expectJson(
            await api.get("/api/admin/listings"),
            200,
            ListingsEnvelope,
          ).listings,
        ).toEqual([]);

        const created = expectJson(
          await api.post("/api/admin/listings", {
            max_attendees: 5,
            name: "Walk",
          }),
          201,
          ListingEnvelope,
        );
        const id = created.listing.id as number;
        const one = `/api/admin/listings/${id}`;

        expectApiError(
          await api.put(one, { attribute_option_ids: [] }),
          400,
          "attribute_option_ids needs attributes turned on",
        );

        const listed = expectJson(
          await api.get("/api/admin/listings"),
          200,
          ListingsEnvelope,
        );
        const read = expectJson(await api.get(one), 200, ListingEnvelope);
        const updated = expectJson(
          await api.put(one, { name: "Hill walk" }),
          200,
          ListingEnvelope,
        );
        const off = expectJson(
          await api.post(`${one}/deactivate`, {}),
          200,
          ListingEnvelope,
        );
        expect(
          [
            created.listing,
            listed.listings[0]!,
            read.listing,
            updated.listing,
            off.listing,
          ].map(featureKeysOf),
        ).toEqual([[], [], [], [], []]);
        expect(read.listing.group_ids).toEqual([]);
        expect(off.listing.active).toBe(false);
        await api.post(`${one}/reactivate`, {});

        const bookedOff = expectJson(
          await api.post("/api/admin/attendees", {
            email: "jane@example.com",
            lines: [{ listingId: id, quantity: 1 }],
            name: "Jane",
          }),
          201,
          AttendeeEnvelope,
        );
        const attendeesOff = expectJson(
          await api.get(`${one}/attendees`),
          200,
          AttendeesEnvelope,
        );
        expect("split_logistics_agents" in bookedOff.attendee).toBe(false);
        expect("split_logistics_agents" in attendeesOff.attendees[0]!).toBe(
          false,
        );

        const docsOff = (await app.get("/admin/api-keys/docs")).html;
        expect(FEATURE_WORDS.filter((word) => docsOff.includes(word))).toEqual(
          [],
        );
        expect(docsOff).toContain("/api/admin/site-pages/terms");
        expect(docsOff).toContain("POST /api/admin/listings");
        expect(docsOff).toContain("<code>closes_at</code>");

        await toggleFeature(app, csrfToken, "logistics", true);
        const listedLog = expectJson(
          await api.get("/api/admin/listings"),
          200,
          ListingsEnvelope,
        );
        expect(listedLog.features).toEqual({
          attributes: false,
          builder: false,
          categories: false,
          logistics: true,
          subscriptions: false,
        });
        const readLog = expectJson(await api.get(one), 200, ListingEnvelope);
        expect(featureKeysOf(readLog.listing)).toEqual(["uses_logistics"]);

        const bookedOn = expectJson(
          await api.post("/api/admin/attendees", {
            email: "sam@example.com",
            lines: [{ listingId: id, quantity: 1 }],
            name: "Sam",
          }),
          201,
          AttendeeEnvelope,
        );
        const attendeesOn = expectJson(
          await api.get(`${one}/attendees`),
          200,
          AttendeesEnvelope,
        );
        expect("split_logistics_agents" in bookedOn.attendee).toBe(true);
        expect(
          attendeesOn.attendees.map((row) => "split_logistics_agents" in row),
        ).toEqual([true, true]);
      }

      // Turning on all features + CAN_BUILD_SITES exposes every listing feature key, accepts attribute_option_ids, and documents every word.
      {
        using _env = withEnv({ CAN_BUILD_SITES: "true" });
        for (const key of [
          "attributes",
          "categories",
          "externalSources",
          "questions",
          "site",
          "subscriptions",
        ] as const) {
          await toggleFeature(app, csrfToken, key, true);
        }

        const createdWithAttrs = expectJson(
          await api.post("/api/admin/listings", {
            attribute_option_ids: [],
            max_attendees: 5,
            name: "Tagged Walk",
          }),
          201,
          ListingEnvelope,
        );
        expect(createdWithAttrs.listing.attribute_option_ids).toEqual([]);
        expect(featureKeysOf(createdWithAttrs.listing)).toEqual(FEATURE_KEYS);

        const all = expectJson(
          await api.get("/api/admin/listings"),
          200,
          ListingsEnvelope,
        );
        expect(all.features).toEqual({
          attributes: true,
          builder: true,
          categories: true,
          logistics: true,
          subscriptions: true,
        });
        expect(all.listings.map(featureKeysOf)).toEqual([
          FEATURE_KEYS,
          FEATURE_KEYS,
        ]);

        const docsOn = (await app.get("/admin/api-keys/docs")).html;
        expect(FEATURE_WORDS.filter((word) => docsOn.includes(word))).toEqual(
          FEATURE_WORDS,
        );
      }
    });
  },
);

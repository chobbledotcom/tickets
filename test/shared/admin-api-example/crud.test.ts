/**
 * The five admin CRUD endpoints are documented from one example record per
 * resource. These check the requests and answers around it agree with each
 * other and with what the endpoints really do.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import { compact, partition } from "#fp";
import type { EndpointDoc } from "#shared/admin-api-example/endpoint-doc.ts";
import { StockItemRowSchema } from "#shared/admin-api-stock.ts";
import { VALID_DAY_NAMES } from "#shared/day-names.ts";
import { CategoryRowSchema } from "#shared/records/category-body.ts";
import { LISTING_FIELDS } from "#shared/records/listing-fields.ts";
import { fieldOfKey } from "#shared/rest/field-specs.ts";
import { isIsoDate } from "#shared/validation/date-string.ts";
import {
  AdminGroupSchema,
  AdminListingSchema,
} from "#test-utils/api-schemas.ts";
import { isOwnerRole } from "#types";
import {
  ADMIN_API_ENDPOINTS,
  documented,
  freshTotals,
  isBlank,
  jsonLeaves,
} from "./helpers.ts";

/** A stored datetime says which timezone it is in. Storage appends "Z" to one
 * that does not, which is a guess we should never document. */
const TZ_SUFFIX = /(?:Z|[+-]\d{2}:\d{2})$/i;

/** A stored datetime is what the system reads back, so a documented one must
 * already be in that form: real, and unchanged by being stored. */
const asStored = (date: string): string => new Date(date).toISOString();

const adminDoc = (method: string, path: string): EndpointDoc =>
  documented(ADMIN_API_ENDPOINTS, method, path);

describe("documented admin CRUD endpoints", () => {
  it("documents a required location on create and a new revision after a stock edit", () => {
    const added = adminDoc("POST", "/api/admin/stock-items");
    expect(
      added.fields?.find(({ key }) => key === "location_id")?.required,
    ).toBe(true);
    expect(added.fields?.find(({ key }) => key === "quantity")?.value).toEqual({
      form: "whole_number_range",
      max: 1_000_000,
      min: 0,
    });
    const previous = {
      ...JSON.parse(added.response).item,
      quantity: 1_000_001,
    };
    expect(v.parse(StockItemRowSchema, previous)).toEqual(previous);
    const changed = adminDoc("PUT", "/api/admin/stock-items/:itemId");
    expect(
      changed.fields?.find(({ key }) => key === "revision")?.required,
    ).toBe(true);
    expect(JSON.parse(changed.request!).revision).toBe(1);
    expect(JSON.parse(changed.response).item.revision).toBe(2);
  });

  it("a created listing is answered with in full, and nothing more", () => {
    // The strict shape refuses a key the record does not have, so a total that
    // is removed or renamed cannot linger in the documented answer.
    const created = JSON.parse(
      adminDoc("POST", "/api/admin/listings").response,
    ).listing;

    expect(() => v.parse(AdminListingSchema, created)).not.toThrow();
  });

  it("the admin listing list also shows the groups a listing is in", () => {
    const parsed = JSON.parse(adminDoc("GET", "/api/admin/listings").response);
    expect(() => v.parse(AdminListingSchema, parsed.listings[0])).not.toThrow();
  });

  it("the listing create example shows pay-more pricing", () => {
    const request = JSON.parse(
      adminDoc("POST", "/api/admin/listings").request!,
    );

    expect(request.can_pay_more).toBe(true);
  });

  it("the documented listing bodies teach with real values", () => {
    // These bodies are what a caller copies. An example that hides the
    // listing, charges nothing, books nobody, or lets names transfer teaches
    // nothing, so each teaching value is pinned exactly.
    const create = JSON.parse(adminDoc("POST", "/api/admin/listings").request!);
    const update = JSON.parse(
      adminDoc("PUT", "/api/admin/listings/:listingId").request!,
    );

    expect(create).toMatchObject({
      hidden: false,
      max_attendees: 20,
      max_price: 3000,
      non_transferable: true,
      unit_price: 1500,
    });
    expect(update.max_attendees).toBe(30);
  });

  it("the documented group record keeps the values the guide teaches", () => {
    const group = JSON.parse(
      documented(ADMIN_API_ENDPOINTS, "GET", "/api/admin/groups/:groupId")
        .response,
    ).group;
    const create = JSON.parse(
      documented(ADMIN_API_ENDPOINTS, "POST", "/api/admin/groups").request!,
    );

    // The group stays a plain, named, 50-cap series that shows its listings;
    // the create body asks for that same cap.
    expect(group).toMatchObject({
      description: "Workshops running through the summer.",
      hide_package_listings: false,
      max_attendees: 50,
      show_hidden_listings: true,
      terms_and_conditions: "",
    });
    expect(create.max_attendees).toBe(50);
  });

  it("the documented attendee example is one the endpoint could send", () => {
    const attendee = JSON.parse(
      documented(
        ADMIN_API_ENDPOINTS,
        "GET",
        "/api/admin/listings/:listingId/attendees",
      ).response,
    ).attendees[0];

    // The row the docs teach from stays a real person's booking: the contact
    // details as the roster decrypts them, two seats on one line with one
    // admitted, money as minor units, and no booking dates on a standard
    // listing.
    expect(attendee).toMatchObject({
      address: "12 Main Street, Springfield",
      email: "jane@example.com",
      name: "Jane Doe",
      phone: "+1 555 0123",
      special_instructions: "Vegetarian",
    });
    expect(attendee).toMatchObject({
      checked_in: 1,
      created: "2026-06-01T09:00:00.000Z",
      date: null,
      end_date: null,
      kind: "attendee",
      listing_id: 4,
      quantity: 2,
    });
    expect(attendee).toMatchObject({
      payment_id: "pi_3Qx1aB2c",
      price_paid: "5000",
      refunded: false,
      remaining_balance: 0,
    });
    expect(attendee).toMatchObject({
      attachment_downloads: 0,
      id: 7,
      lat: "",
      lng: "",
      package_group_id: 0,
      split_logistics_agents: false,
      status_id: 3,
      ticket_token: "tok_9f3c7a1b",
    });
  });

  /** The example a resource's endpoints show, paired with the delete body a
   *  caller would have to send for it. A question's display name is its
   *  text, so the field the confirmation names follows the resource. */
  const documentedResources = (): {
    del: { confirm_identifier: string };
    example: { id: number };
    name: string;
    create: Record<string, unknown>;
    createResponse: Record<string, unknown>;
    update: Record<string, unknown>;
    updateResponse: Record<string, unknown>;
  }[] =>
    (
      [
        ["attributes", "attribute"],
        ["categories", "category"],
        ["listings", "listing"],
        ["groups", "group"],
        ["holidays", "holiday"],
        ["questions", "question"],
      ] as const
    ).map(([plural, singular]) => {
      const displayField = plural === "questions" ? "text" : "name";
      const forPath = (method: string, suffix: string) =>
        documented(
          ADMIN_API_ENDPOINTS,
          method,
          `/api/admin/${plural}${suffix}`,
        );
      const example = JSON.parse(forPath("GET", `/:${singular}Id`).response)[
        singular
      ];
      return {
        create: JSON.parse(forPath("POST", "").request!),
        createResponse: JSON.parse(forPath("POST", "").response)[singular],
        del: JSON.parse(forPath("DELETE", `/:${singular}Id`).request!),
        example,
        name: example[displayField],
        update: JSON.parse(forPath("PUT", `/:${singular}Id`).request!),
        updateResponse: JSON.parse(forPath("PUT", `/:${singular}Id`).response)[
          singular
        ],
      };
    });

  it("a create answers with the record as it was just stored", () => {
    for (const { create, createResponse, example } of documentedResources()) {
      // Everything the caller asked for comes back as they asked for it...
      for (const [field, value] of Object.entries(create)) {
        expect(createResponse[field]).toEqual(value);
      }
      // ...and nothing has been booked against it yet.
      for (const [field, value] of Object.entries(freshTotals(example))) {
        expect(createResponse[field]).toBe(value);
      }
    }
  });

  it("a documented date is one the system could store", () => {
    // A friendly date is refused outright, and a date with no timezone is
    // guessed at rather than refused. Every documented date must therefore say
    // its timezone and read back exactly as written — in an answer as much as
    // in a request, since an answer shows what the system stored.
    const dates = ADMIN_API_ENDPOINTS.flatMap((endpoint) =>
      compact([endpoint.request, endpoint.response]).flatMap((body) =>
        jsonLeaves(JSON.parse(body), endpoint.path),
      ),
    )
      // A null date is "no date set" (an attendee row of a date-less booking),
      // not a malformed datetime, so the timezone rule has nothing to check.
      // A review date is a calendar day, not an instant, so the datetime
      // rule has nothing to check there.
      .filter(
        ({ field, value, where }) =>
          field === "date" &&
          value !== null &&
          !where.startsWith("/api/admin/reviews") &&
          !where.startsWith("/api/admin/warehouse/forecast"),
      )
      .map(({ value }) => String(value));

    expect(dates.length).toBeGreaterThan(0);
    for (const date of dates) {
      expect(TZ_SUFFIX.test(date)).toBe(true);
      // A day past the end of its month is rewritten rather than refused, and
      // a friendly date does not survive at all, so both fail this.
      expect(asStored(date)).toBe(date);
    }
  });

  it("the image upload answers the stored record, not the request", () => {
    // The body carries the file's bytes as base64 text, so merging the body
    // into the answer would document a field no answer ever holds.
    const endpoint = documented(
      ADMIN_API_ENDPOINTS,
      "POST",
      "/api/admin/images",
    );
    const request = JSON.parse(endpoint.request!);
    const created = JSON.parse(endpoint.response).image;

    expect(created).not.toHaveProperty("file");
    expect(created).not.toHaveProperty("content_type");
    expect(created.items).toEqual([]);
    expect(created.name).toBe(request.name);
    expect(created.alt_text).toBe(request.alt_text);
    expect(created.url).toMatch(/^\/image\/[\w-]+\.webp$/);
    expect(created.thumb_url).not.toBe(created.url);
  });

  it("a created listing keeps the settings it is given by default", () => {
    // The create body says nothing about these, so the answer must show what
    // the stored defaults give it — not what the example record happens to
    // hold. Both are read from the column definitions themselves.
    const created = JSON.parse(
      documented(ADMIN_API_ENDPOINTS, "POST", "/api/admin/listings").response,
    ).listing;

    expect(created.bookable_days).toEqual([...VALID_DAY_NAMES]);
    // The stored column's own default, which is what a create that says
    // nothing about this field gets.
    expect(created.maximum_days_after).toBe(
      fieldOfKey(LISTING_FIELDS, "maximumDaysAfter").default,
    );
  });

  it("an update answers with the record as it now reads", () => {
    for (const { example, update, updateResponse } of documentedResources()) {
      // Every field the update asked to change comes back changed, and the
      // rest of the record is unchanged.
      expect(updateResponse).toEqual({ ...example, ...update });
    }
  });

  it("each admin resource is returned under its own name", () => {
    const singleResponses = ADMIN_API_ENDPOINTS.filter(
      (e: EndpointDoc) => e.method === "GET" && e.path.includes(":"),
    ).map((e: EndpointDoc) => Object.keys(JSON.parse(e.response)));

    expect(singleResponses.map((keys) => keys.join(","))).toEqual(
      "attribute category listing attendees group holiday status event question bookings page source links item notes images accessories,kit_summary,parents listings holds location notes images pool listings allocation affected_holds,affected_orders,affected_ranges,after_supply,allocation_id,before_supply,lost_quantity,past_orders,preview_token,revision,sku,stock_item_id,undated_orders image review".split(
        " ",
      ),
    );
  });

  it("a resource that serves some routes documents only those", () => {
    const redirects = ADMIN_API_ENDPOINTS.filter((e: EndpointDoc) =>
      e.path.startsWith("/api/admin/redirects"),
    ).map((e: EndpointDoc) => `${e.method} ${e.path}`);
    expect(redirects).toEqual([
      "GET /api/admin/redirects",
      "POST /api/admin/redirects",
      "DELETE /api/admin/redirects/:redirectId",
    ]);
  });

  it("a delete answers with a plain ok", () => {
    const deletes = ADMIN_API_ENDPOINTS.filter(
      (e: EndpointDoc) => e.method === "DELETE",
    );

    const isFixed = (endpoint: EndpointDoc) =>
      /^\/api\/admin\/site-pages\/(home|listings|contact|terms)$/.test(
        endpoint.path,
      );
    const [fixedDeletes, okDeletes] = partition(isFixed)(deletes);
    for (const endpoint of okDeletes) {
      expect(JSON.parse(endpoint.response)).toEqual({ status: "ok" });
    }
    expect(fixedDeletes.length).toBe(4);
    for (const endpoint of fixedDeletes) {
      expect(JSON.parse(endpoint.response).error).toBe(
        "fixed pages cannot be deleted",
      );
    }
  });

  it("the listing list says which admin level is reading it", () => {
    const listEndpoint = documented(
      ADMIN_API_ENDPOINTS,
      "GET",
      "/api/admin/listings",
    );

    // The example is the owner's view, which sees every listing.
    expect(isOwnerRole(JSON.parse(listEndpoint.response).admin_level)).toBe(
      true,
    );
  });

  it("a delete example confirms the exact name of the thing it deletes", () => {
    // The real endpoints refuse a delete whose confirm_identifier is not the
    // stored name, so a documented pair that disagreed would be rejected.
    for (const { del, name } of documentedResources()) {
      expect(del.confirm_identifier).toBe(name);
    }
  });

  it("the question answer delete example confirms an answer the example question carries", () => {
    // The real route refuses a delete whose confirm_identifier is not that
    // answer's text, so the documented pair must agree with the example
    // question's answer list.
    const answers = JSON.parse(
      documented(ADMIN_API_ENDPOINTS, "GET", "/api/admin/questions/:questionId")
        .response,
    ).question.answers as { text: string }[];
    const del = JSON.parse(
      documented(
        ADMIN_API_ENDPOINTS,
        "DELETE",
        "/api/admin/questions/:questionId/answers/:answerId",
      ).request!,
    ) as { confirm_identifier: string };

    expect(
      answers.some((answer) => answer.text === del.confirm_identifier),
    ).toBe(true);
  });

  it("the documented example bodies say what they mean", () => {
    const listingCreate = JSON.parse(
      documented(ADMIN_API_ENDPOINTS, "POST", "/api/admin/listings").request!,
    );
    // Each value is a deliberate choice the page teaches: a paid workshop
    // (15.00 min, 30.00 cap, 20 places, non-transferable) that is listed
    // publicly, not hidden.
    expect(listingCreate).toMatchObject({
      hidden: false,
      max_attendees: 20,
      max_price: 3000,
      non_transferable: true,
      unit_price: 1500,
    });

    const listingUpdate = JSON.parse(
      documented(ADMIN_API_ENDPOINTS, "PUT", "/api/admin/listings/:listingId")
        .request!,
    );
    expect(listingUpdate.max_attendees).toBe(30);

    const group = JSON.parse(
      documented(ADMIN_API_ENDPOINTS, "GET", "/api/admin/groups/:groupId")
        .response,
    ).group;
    // The group documents a plain capped group: no hidden members, no
    // terms — both empty on purpose so the page shows a real group.
    expect(group).toMatchObject({
      description: "Workshops running through the summer.",
      hide_package_listings: false,
      max_attendees: 50,
      terms_and_conditions: "",
    });

    const groupCreate = JSON.parse(
      documented(ADMIN_API_ENDPOINTS, "POST", "/api/admin/groups").request!,
    );
    expect(groupCreate.max_attendees).toBe(50);
  });

  it("every documented example is a real, named, stored record", () => {
    for (const { example, name } of documentedResources()) {
      expect(isBlank(name)).toBe(false);
      // An id addresses a stored row and goes straight into a URL, so a
      // fractional one could never name the documented record.
      expect(Number.isSafeInteger(example.id)).toBe(true);
      expect(example.id).toBeGreaterThan(0);
    }
  });

  it("an update example only names fields it changes", () => {
    // A field set to the value the record already has teaches nothing, so
    // every field in an update example must differ from the example record.
    for (const { example, update } of documentedResources()) {
      // The two bodies are parsed separately, so compare by value rather than
      // by identity: two equal arrays are not the same object.
      const unchanged = Object.entries(update)
        .filter(
          ([key, value]) =>
            JSON.stringify(value) ===
            JSON.stringify((example as Record<string, unknown>)[key]),
        )
        .map(([key]) => key);

      expect(unchanged).toEqual([]);
      expect(Object.keys(update).length).toBeGreaterThan(0);
    }
  });

  it("the documented holiday runs from its start to its end", () => {
    const holiday = JSON.parse(
      documented(ADMIN_API_ENDPOINTS, "GET", "/api/admin/holidays/:holidayId")
        .response,
    ).holiday;

    expect(isIsoDate(holiday.start_date)).toBe(true);
    expect(isIsoDate(holiday.end_date)).toBe(true);
    // A holiday that ended before it began could never be saved.
    expect(new Date(holiday.end_date).getTime()).toBeGreaterThanOrEqual(
      new Date(holiday.start_date).getTime(),
    );
  });

  it("the documented group and category examples match their strict schemas", () => {
    const group = JSON.parse(
      adminDoc("GET", "/api/admin/groups/:groupId").response,
    ).group;
    expect(() => v.parse(AdminGroupSchema, group)).not.toThrow();

    const category = JSON.parse(
      adminDoc("GET", "/api/admin/categories/:categoryId").response,
    ).category;
    expect(() => v.parse(CategoryRowSchema, category)).not.toThrow();
  });
});

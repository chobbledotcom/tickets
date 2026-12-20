import { assert } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  MANUAL_ATTENDEE_CHARGE,
  MANUAL_ATTENDEE_PAYMENT,
  MANUAL_ATTENDEE_WRITEOFF,
  MANUAL_LISTING_COST,
  MANUAL_LISTING_INCOME,
  MANUAL_MODIFIER_INCOME,
  MANUAL_MODIFIER_REDUCTION,
} from "#accounting/manual-entries.ts";
import { allTransfers } from "#accounting/queries.ts";
import { account } from "#shared/ledger/account.ts";
import {
  postAttendeePayment,
  seededAttendee,
  seededSale,
} from "#test/integration/server/ledger/helpers.ts";
import {
  expectFormError,
  expectRedirectWithFlash,
} from "#test-utils/assertions/redirect.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import { expectIncludesAll, expectSeeOther } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { insertModifier } from "#test-utils/modifiers.ts";
import { adminFormPost, adminGet } from "#test-utils/session.ts";
import { withSetting } from "#test-utils/settings.ts";

describeWithEnv("server (admin ledger add entry)", { db: true }, () => {
  it("account statements link to the add-entry page with the current statement as return URL", async () => {
    const { attendeeId } = await seededAttendee();
    const response = await adminGet(`/admin/ledger/attendee/${attendeeId}`);
    expect(response.status).toBe(200);
    const html = await response.text();
    expectIncludesAll(html, [
      "Add money change",
      `/admin/ledger/attendee/${attendeeId}/add?return_url=%2Fadmin%2Fledger%2Fattendee%2F${attendeeId}`,
    ]);
  });

  it("renders attendee add choices in plain language", async () => {
    const { attendeeId } = await seededAttendee();
    const response = await adminGet(
      `/admin/ledger/attendee/${attendeeId}/add?return_url=%2Fadmin%2Fattendees%2F${attendeeId}`,
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    expectIncludesAll(html, [
      "Add money change",
      "Payment received another way",
      "Extra amount this customer needs to pay",
      "Waive or reduce what this customer owes",
      `/admin/attendees/${attendeeId}`,
    ]);
  });

  it("renders listing add choices for outside income and listing costs", async () => {
    const listing = await createTestListing({
      maxAttendees: 10,
      name: "Village Hall",
      thankYouUrl: "https://example.com",
    });
    const response = await adminGet(`/admin/ledger/revenue/${listing.id}/add`);
    expect(response.status).toBe(200);
    const html = await response.text();
    expectIncludesAll(html, [
      "Village Hall",
      "Income received another way",
      "Listing cost paid another way",
    ]);
    assert(!html.includes("Extra amount this customer needs to pay"));
  });

  it("renders modifier add choices for modifier-specific changes", async () => {
    const modifier = await insertModifier({
      calcValue: 500,
      name: "Helmet hire",
    });
    const response = await adminGet(
      `/admin/ledger/modifier/${modifier.id}/add`,
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    expectIncludesAll(html, [
      "Helmet hire",
      "Extra option income",
      "Reduce option income",
    ]);
    assert(!html.includes("Listing cost paid another way"));
  });

  it("posts an attendee payment received outside checkout", async () => {
    const { attendeeId } = await seededAttendee();
    await postAttendeePayment(attendeeId);
    const [entry] = await allTransfers();
    expect(entry?.amount).toBe(1234);
    expect(entry?.kind).toBe(MANUAL_ATTENDEE_PAYMENT);
    expect(entry?.occurredAt).toBe("2026-06-22T09:30:00.000Z");
    expect(entry?.source).toEqual(account("external", "world"));
    expect(entry?.destination).toEqual(account("attendee", attendeeId));
  });

  it("uses the statement when a supplied return link leaves the site", async () => {
    const { attendeeId } = await seededAttendee();
    const statement = `/admin/ledger/attendee/${attendeeId}`;
    const path = `${statement}/add`;
    const returnUrl = "https://example.org//elsewhere.example";
    const page = await adminGet(`${path}?return_url=${returnUrl}`);
    const html = await page.text();
    expectIncludesAll(html, [
      `href="${statement}"`,
      `name="returnUrl" type="hidden" value="${statement}"`,
    ]);
    expect(html).not.toContain('href="//elsewhere.example"');
    const { response } = await adminFormPost(path, {
      amount: "3.21",
      entryType: MANUAL_ATTENDEE_PAYMENT,
      occurredAt: "2026-06-22T09:30",
      returnUrl,
    });
    expectRedirectWithFlash(statement, "Money change added.")(response);
    expect((await allTransfers()).map((entry) => entry.amount)).toEqual([321]);
  });

  it("posts a listing cost against the listing revenue account", async () => {
    const listing = await createTestListing({
      maxAttendees: 10,
      name: "Repairs",
      thankYouUrl: "https://example.com",
    });
    const { response } = await adminFormPost(
      `/admin/ledger/revenue/${listing.id}/add`,
      {
        amount: "45.00",
        entryType: MANUAL_LISTING_COST,
        occurredAt: "2026-06-22T11:00",
        returnUrl: `/admin/listing/${listing.id}`,
      },
    );
    expectRedirectWithFlash(`/admin/listing/${listing.id}`)(response);
    const [entry] = await allTransfers();
    expect(entry?.amount).toBe(4500);
    expect(entry?.kind).toBe(MANUAL_LISTING_COST);
    expect(entry?.source).toEqual(account("revenue", listing.id));
    expect(entry?.destination).toEqual(account("external", "world"));
  });

  it("posts every account-local manual entry shape", async () => {
    const { attendeeId } = await seededAttendee();
    const listing = await createTestListing({
      maxAttendees: 10,
      name: "Door sales",
      thankYouUrl: "https://example.com",
    });
    const modifier = await insertModifier({
      calcValue: 500,
      name: "Damage cover",
    });
    const cases = [
      {
        expectedDestination: account("writeoff", "default"),
        expectedSource: account("attendee", attendeeId),
        path: `/admin/ledger/attendee/${attendeeId}/add`,
        type: MANUAL_ATTENDEE_CHARGE,
      },
      {
        expectedDestination: account("attendee", attendeeId),
        expectedSource: account("writeoff", "default"),
        path: `/admin/ledger/attendee/${attendeeId}/add`,
        type: MANUAL_ATTENDEE_WRITEOFF,
      },
      {
        expectedDestination: account("revenue", listing.id),
        expectedSource: account("external", "world"),
        path: `/admin/ledger/revenue/${listing.id}/add`,
        type: MANUAL_LISTING_INCOME,
      },
      {
        expectedDestination: account("writeoff", "default"),
        expectedSource: account("modifier", modifier.id),
        path: `/admin/ledger/modifier/${modifier.id}/add`,
        type: MANUAL_MODIFIER_REDUCTION,
      },
    ];

    for (const entry of cases) {
      const { response } = await adminFormPost(entry.path, {
        amount: "3.21",
        entryType: entry.type,
        occurredAt: "2026-06-22T12:00",
        returnUrl: "/admin/ledger",
      });
      expectSeeOther(response, "/admin/ledger");
    }

    const rowsByKind = Object.fromEntries(
      (await allTransfers()).map((transfer) => [transfer.kind, transfer]),
    );
    for (const entry of cases) {
      expect(rowsByKind[entry.type]?.amount).toBe(321);
      expect(rowsByKind[entry.type]?.source).toEqual(entry.expectedSource);
      expect(rowsByKind[entry.type]?.destination).toEqual(
        entry.expectedDestination,
      );
    }
  });

  it("posts modifier income without moving money between item types", async () => {
    const modifier = await insertModifier({
      calcValue: 500,
      name: "Insurance",
    });
    const { response } = await adminFormPost(
      `/admin/ledger/modifier/${modifier.id}/add`,
      {
        amount: "8.00",
        entryType: MANUAL_MODIFIER_INCOME,
        occurredAt: "2026-06-22T11:30",
        returnUrl: `/admin/modifiers/${modifier.id}/edit`,
      },
    );
    expectRedirectWithFlash(`/admin/modifiers/${modifier.id}/edit`)(response);
    const [entry] = await allTransfers();
    expect(entry?.amount).toBe(800);
    expect(entry?.kind).toBe(MANUAL_MODIFIER_INCOME);
    expect(entry?.source).toEqual(account("writeoff", "default"));
    expect(entry?.destination).toEqual(account("modifier", modifier.id));
  });

  it("rejects a manual entry type that does not belong to the account", async () => {
    const { attendeeId } = await seededAttendee();
    const { response } = await adminFormPost(
      `/admin/ledger/attendee/${attendeeId}/add`,
      {
        amount: "12.34",
        entryType: MANUAL_LISTING_COST,
        occurredAt: "2026-06-22T09:30",
        returnUrl: `/admin/attendees/${attendeeId}`,
      },
    );
    const html = await expectFormError(response, "Choose what happened.");
    expectIncludesAll(html, [
      `action="/admin/ledger/attendee/${attendeeId}/add"`,
      `value="/admin/attendees/${attendeeId}"`,
      'value="12.34"',
      'value="2026-06-22T09:30"',
    ]);
    expect(await allTransfers()).toEqual([]);
  });

  it("validates add-entry amounts with the configured currency precision", async () => {
    const { attendeeId } = await seededAttendee();
    const path = `/admin/ledger/attendee/${attendeeId}/add`;
    const valid = {
      amount: "1234",
      entryType: MANUAL_ATTENDEE_PAYMENT,
      occurredAt: "2026-06-22T09:30",
      returnUrl: "/admin/ledger",
    };

    await withSetting({ currency: "JPY" }, async () => {
      const decimal = await adminFormPost(path, {
        ...valid,
        amount: "12.34",
      });
      const html = await expectFormError(
        decimal.response,
        "Enter a valid amount.",
      );
      expectIncludesAll(html, [`action="${path}"`, 'value="12.34"']);
      expect(await allTransfers()).toEqual([]);

      const whole = await adminFormPost(path, valid);
      await expectFlashRedirect(
        "/admin/ledger",
        "Money change added.",
      )(whole.response);
    });

    const [entry] = await allTransfers();
    expect(entry?.amount).toBe(1234);
    expect(entry?.kind).toBe(MANUAL_ATTENDEE_PAYMENT);
  });

  it("404s add-entry routes for non-addable or missing accounts", async () => {
    const getCases = [
      "/admin/ledger/nonsense/1/add",
      "/admin/ledger/external/world/add",
      "/admin/ledger/attendee/999999/add",
    ];
    for (const path of getCases) {
      const response = await adminGet(path);
      expect(response.status).toBe(404);
    }

    const { response } = await adminFormPost("/admin/ledger/nonsense/1/add", {
      amount: "1.00",
      entryType: MANUAL_ATTENDEE_PAYMENT,
      occurredAt: "2026-06-22T09:30",
      returnUrl: "/admin/ledger",
    });
    expect(response.status).toBe(404);
  });

  it("404s the add-entry route for a cost account (no owner-enterable types)", async () => {
    // A cost account has a statement page but the manual-entry spec table
    // offers it nothing, so the add form must 404 rather than render empty.
    const { listingId } = await seededSale("Workshop", 4000);
    const response = await adminGet(`/admin/ledger/cost/${listingId}/add`);
    expect(response.status).toBe(404);
  });
});

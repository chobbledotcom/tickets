import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { attendeeStatuses } from "#db/attendee-statuses.ts";
import { getAttendeeOrNull } from "#db/attendees/queries.ts";
import { settings } from "#db/settings.ts";
import { sql } from "#db/sql.ts";
import { buildTaxSavePlan } from "#shared/tax/save.ts";
import { readTaxAssessments } from "#shared/tax/store.ts";
import { createQuestion } from "#test/shared/db/questions/helpers.ts";
import { expectRedirectWithFlash } from "#test-utils/assertions/redirect.ts";
import { expectListingActivityLogContains } from "#test-utils/assertions/requests.ts";
import { assertJson, expectHtmlResponse } from "#test-utils/assertions.ts";
import { getTestPrivateKey } from "#test-utils/crypto.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withDbFault } from "#test-utils/db-fault.ts";
import { createPaidTestAttendee } from "#test-utils/db-helpers/attendee-payments.ts";
import {
  attendeeLineFields,
  buildAttendeeEditForm,
  createBooking,
  getAttendeesRaw,
  readPendingNotificationFlags,
  stubRefusedAtomicCreate,
} from "#test-utils/db-helpers/attendees.ts";
import { listingWithAttendee } from "#test-utils/db-helpers/listing-attendee.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { createLogisticsAgent } from "#test-utils/db-helpers/logistics-agents.ts";
import { MONTHLY, subscribe } from "#test-utils/db-helpers/subscriptions.ts";
import { logisticsTabHtml } from "#test-utils/logistics-tab.ts";
import { withMocks } from "#test-utils/mocks.ts";
import { rawDbClient } from "#test-utils/raw-db.ts";
import { adminFormPost } from "#test-utils/session.ts";
import { featureSetting, withSetting } from "#test-utils/settings.ts";

describeWithEnv("server (attendee form) — tax save", { db: true }, () => {
  /** A booked attendee whose stored policy differs from the current Tax
   * settings, with the save's edit form. `withPreview` carries the current
   * preview token; without it the form is stale. */
  const taxSaveForm = async (email: string, withPreview: boolean) => {
    const { attendee } = await listingWithAttendee(5, "Before", email);
    await settings.update.tax({ mode: "add_to_total", rateBasisPoints: 2000 });
    const extra = withPreview
      ? { taxPreview: (await buildTaxSavePlan(attendee.id)).preview.token }
      : {};
    const form = await buildAttendeeEditForm(attendee.id, {
      extra,
      name: "After",
    });
    return { attendee, form };
  };

  /** Assert the save refused the stale preview and re-rendered the form. */
  const expectTaxConflict = async (response: Response): Promise<void> => {
    expect(response.status).toBe(409);
    assertStringIncludes(
      await response.text(),
      "The tax or money record changed",
    );
  };

  it("saves an edited attendee, redirects to the edit tab, and logs activity", async () => {
    const { attendee, listing } = await listingWithAttendee(
      5,
      "Before",
      "b@e.com",
    );
    const form = await buildAttendeeEditForm(attendee.id, { name: "After" });
    const { response } = await adminFormPost(
      `/admin/attendees/${attendee.id}`,
      form,
    );
    expectRedirectWithFlash(
      `/admin/attendees/${attendee.id}/edit?form=attendee-form#attendee-form`,
      "Updated After",
    )(response);
    const stored = await getAttendeeOrNull(
      attendee.id,
      await getTestPrivateKey(),
    );
    expect(stored!.name).toBe("After");
    await expectListingActivityLogContains(
      listing.id,
      "Customer 'After' updated",
    );
  });

  it("demands a fresh tax preview when the tax setting changed", async () => {
    const { attendee, form } = await taxSaveForm("stale@e.com", false);
    const { response } = await adminFormPost(
      `/admin/attendees/${attendee.id}`,
      form,
    );
    await expectTaxConflict(response);
  });

  it("keeps the save when the assessment changed under the save", async () => {
    const { attendee, form } = await taxSaveForm("conflict@e.com", true);
    await withDbFault(
      // The guard abort surfaces as a NOT NULL constraint failure naming the
      // assessment's group column — the one shape the save path recovers.
      sql`CREATE TRIGGER tax_assessment_fault BEFORE INSERT ON booking_tax_assessments WHEN NEW.revision > 0 BEGIN SELECT RAISE(ABORT, 'NOT NULL constraint failed: booking_tax_assessments.booking_group'); END`,
      "tax_assessment_fault",
      async () => {
        const { response } = await adminFormPost(
          `/admin/attendees/${attendee.id}`,
          form,
        );
        await expectTaxConflict(response);
      },
    );
    expect(
      (await readTaxAssessments([attendee.id])).map(
        (row) => row.state.revision,
      ),
    ).toEqual([0]);
  });

  it("saves through the changed-tax preview and raises the revision", async () => {
    const { attendee, form } = await taxSaveForm("taxed@e.com", true);
    const { response } = await adminFormPost(
      `/admin/attendees/${attendee.id}`,
      form,
    );
    expect(response.status).toBe(303);
    expect(
      (await readTaxAssessments([attendee.id])).map(
        (row) => row.state.revision,
      ),
    ).toEqual([0, 1]);
  });

  it("reports a save that keeps no line", async () => {
    const { attendee } = await listingWithAttendee(
      5,
      "Before",
      "nolines@e.com",
    );
    const statuses = await attendeeStatuses.getAll();
    const form = await buildAttendeeEditForm(attendee.id, {
      extra: { statusId: String(statuses[0]!.id) },
      lines: [],
      name: "After",
    });
    const { response } = await adminFormPost(
      `/admin/attendees/${attendee.id}`,
      form,
    );
    await expectHtmlResponse(
      response,
      422,
      "Add at least one listing before saving",
    );
  });

  it("rethrows a save failure that is not a tax assessment conflict", async () => {
    const { attendee, form } = await taxSaveForm("boom@e.com", true);
    await withDbFault(
      sql`CREATE TRIGGER tax_assessment_fault BEFORE INSERT ON booking_tax_assessments WHEN NEW.revision > 0 BEGIN SELECT RAISE(ABORT, 'tax assessment unavailable'); END`,
      "tax_assessment_fault",
      async () => {
        await expect(
          adminFormPost(`/admin/attendees/${attendee.id}`, form),
        ).rejects.toThrow("tax assessment unavailable");
      },
    );
  });

  it("creates an attendee with return_url, logistics, notifications, activity, and failure handling", async () => {
    await withSetting(featureSetting("logistics"), async () => {
      const agentId = await createLogisticsAgent("Courier A");
      const listing = await createTestListing({
        fields: "email",
        maxAttendees: 10,
        name: "Manual Fair",
        unitPrice: 500,
        usesLogistics: true,
      });

      const { response: emptyRes } = await adminFormPost(
        "/admin/attendees/new",
        { name: "Nobody" },
      );
      await expectHtmlResponse(
        emptyRes,
        422,
        "Add at least one listing before saving",
      );

      await withMocks(stubRefusedAtomicCreate, async () => {
        const { response: refusedRes } = await adminFormPost(
          "/admin/attendees/new",
          {
            name: "Refused",
            ...attendeeLineFields([{ eventId: listing.id, quantity: 1 }]),
          },
        );
        await expectHtmlResponse(refusedRes, 409, "Not enough spots available");
      });

      const { response } = await adminFormPost("/admin/attendees/new", {
        email: "new@e.com",
        logisticsStart: String(agentId),
        name: "Created Buyer",
        returnUrl: "/admin/attendees",
        ...attendeeLineFields([{ eventId: listing.id, quantity: 1 }]),
      });
      const rows = await getAttendeesRaw(listing.id);
      const newId = rows[0]!.id;
      expectRedirectWithFlash(
        `/admin/attendees/${newId}/edit?return_url=%2Fadmin%2Fattendees&form=attendee-form#attendee-form`,
        "Added Created Buyer",
      )(response);
      expect((await readPendingNotificationFlags(newId)).email).toBe(2);
      await expectListingActivityLogContains(
        listing.id,
        "Customer 'Created Buyer' added manually",
      );
      assertStringIncludes(
        await logisticsTabHtml(newId),
        `selected value="${agentId}">Courier A`,
      );
    });
  });

  it("blocks no-quantity on assigned built sites and paid lines, and maps edit refusals", async () => {
    const { attendee: sited, listing: siteListing } = await listingWithAttendee(
      10,
      "Sited",
      "sited@e.com",
    );
    await rawDbClient().execute(
      sql`INSERT INTO built_sites (site_data, assignable, assigned_attendee_id, assigned_listing_id, created) VALUES ('{}', 0, ${sited.id}, ${siteListing.id}, '2026-01-01T00:00:00Z')`,
    );
    const sitedForm = await buildAttendeeEditForm(sited.id, {
      lines: [{ eventId: siteListing.id, noQuantity: true, quantity: 1 }],
      name: "Sited",
    });
    const { response: sitedRes } = await adminFormPost(
      `/admin/attendees/${sited.id}`,
      sitedForm,
    );
    await expectHtmlResponse(sitedRes, 409, "Unassign the built site");

    const paidListing = await createTestListing({
      maxAttendees: 10,
      unitPrice: 1500,
    });
    const paidAttendee = await createPaidTestAttendee(
      paidListing.id,
      "Paid",
      "paid@e.com",
      "pay_paid",
      1500,
    );
    const paidForm = await buildAttendeeEditForm(paidAttendee.id, {
      lines: [
        { eventId: paidListing.id, key: "", noQuantity: true, quantity: 1 },
      ],
      name: "Paid",
    });
    const { response: paidRes } = await adminFormPost(
      `/admin/attendees/${paidAttendee.id}`,
      paidForm,
    );
    await expectHtmlResponse(paidRes, 409, "Refund this order's payment");

    const spareListing = await createTestListing({
      maxAttendees: 10,
      name: "Spare Fair",
    });
    const sub = await subscribe("Subbed", MONTHLY);
    const subForm = await buildAttendeeEditForm(sub.attendeeId, {
      lines: [{ eventId: spareListing.id, quantity: 1 }],
      name: "Subbed",
    });
    const { response: subRes } = await adminFormPost(
      `/admin/attendees/${sub.attendeeId}`,
      subForm,
    );
    await expectHtmlResponse(subRes, 409, "Cancel the subscription first");

    const lineQuestion = await createQuestion("Note", {
      answerLevel: "listing",
      assignAll: true,
      displayType: "free_text",
    });
    const answered = await assertJson(
      createBooking(spareListing.id, {
        answers: [
          {
            freeText: "Held",
            line: { listing_id: spareListing.id },
            questionId: lineQuestion.id,
          },
        ],
        name: "Held Buyer",
      }),
      201,
    );
    const heldId = answered.attendee.id as number;
    const heldForm = await buildAttendeeEditForm(heldId, {
      lines: [{ eventId: siteListing.id, quantity: 1 }],
      name: "Held Buyer",
    });
    const { response: heldRes } = await adminFormPost(
      `/admin/attendees/${heldId}`,
      heldForm,
    );
    await expectHtmlResponse(
      heldRes,
      409,
      "A listing that you removed has answers.",
    );

    // Turning the only booked line into a no-quantity row clears the saved balance message to zero.
    const freeListing = await createTestListing({
      maxAttendees: 10,
      name: "NoQty Tax Fair",
      unitPrice: 0,
    });
    const freeBooked = await assertJson(
      createBooking(freeListing.id, {
        adjustments: [{ amount: 1000, description: "Delivery", taxable: true }],
        name: "Zeroed",
      }),
      201,
    );
    const freeId = freeBooked.attendee.id as number;
    await settings.update.tax({ mode: "add_to_total", rateBasisPoints: 2000 });
    const previewToken = (await buildTaxSavePlan(freeId)).preview.token;
    const zeroForm = await buildAttendeeEditForm(freeId, {
      extra: { taxPreview: previewToken },
      lines: [{ eventId: freeListing.id, noQuantity: true, quantity: 1 }],
      name: "Zeroed",
    });
    const { response: zeroRes } = await adminFormPost(
      `/admin/attendees/${freeId}`,
      zeroForm,
    );
    expectRedirectWithFlash(
      `/admin/attendees/${freeId}/edit?form=attendee-form#attendee-form`,
      expect.stringContaining("changed from £10 to £0. We did not"),
    )(zeroRes);
  });
});

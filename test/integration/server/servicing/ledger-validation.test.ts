import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { allTransfers } from "#accounting/queries.ts";
import { expectFormError } from "#test-utils/assertions/redirect.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import {
  createServicingHold,
  createTestServicingEvent,
  editServiceCost,
  expectRejects,
  listingCostOf,
  recordServiceCost,
} from "#test-utils/servicing.ts";
import {
  expectCostFormError,
  recordBoilerCost,
  SERVICE_DATE,
} from "#test-utils/servicing-ledger.ts";
import { adminFormPost } from "#test-utils/session.ts";
import { pageRoot } from "#test-utils/test-browser/page.ts";

describeWithEnv("servicing §22 - cost validation", { db: true }, () => {
  it("refuses a cost without an amount and a correction on the event form", async () => {
    const { id } = await createServicingHold();
    for (const servicingFormKind of ["cost", "correction"]) {
      const { response } = await adminFormPost(`/admin/servicing/${id}`, {
        memo: "Air filters",
        servicingFormKind,
        targetListingId: "business_cost",
      });
      const body = await expectFormError(
        response,
        "Enter a valid positive cost amount.",
      );
      if (servicingFormKind === "cost") expect(body).toContain("Air filters");
      else expect(body).not.toContain("Air filters");
    }
  });

  it("invalid create cost amounts write no service_cost transfer (form error, not 500)", async () => {
    const { id, listing } = await createServicingHold();
    const before = (await allTransfers()).length;
    for (const amount of ["", "-5", "abc", "0"]) {
      const { response } = await adminFormPost(`/admin/servicing/${id}`, {
        amount,
        memo: "Bad",
        targetListingId: String(listing.id),
      });
      await expectCostFormError(response, id, before);
    }
    expect(await listingCostOf(listing.id)).toBe(0);
  });

  it("an invalid create targetListingId writes no service_cost transfer", async () => {
    const { id, listing } = await createServicingHold();
    const before = (await allTransfers()).length;
    for (const target of ["", "abc", "0", "-3"]) {
      const { response } = await adminFormPost(`/admin/servicing/${id}`, {
        amount: "90.00",
        memo: "Bad",
        targetListingId: target,
      });
      await expectCostFormError(response, id, before);
    }
    const other = await createTestListing({ maxAttendees: 10, name: "Other" });
    const { response } = await adminFormPost(`/admin/servicing/${id}`, {
      amount: "90.00",
      memo: "Bad",
      targetListingId: String(other.id),
    });
    await expectCostFormError(response, id, before);
    expect(await listingCostOf(listing.id)).toBe(0);
  });

  it("invalid edit cost amounts write no service_cost transfer (form error, not 500)", async () => {
    const { id, listing } = await createServicingHold();
    const costId = await recordBoilerCost(id, listing.id);
    const before = (await allTransfers()).length;
    for (const amount of ["", "-5", "abc", "0"]) {
      const { response } = await adminFormPost(
        `/admin/servicing/${id}/cost/${costId}`,
        { amount, costRevision: String(costId) },
      );
      await expectCostFormError(response, id, before, costId);
    }
    expect(await listingCostOf(listing.id)).toBe(9000);
  });

  it("keeps a refused amount on its own row, not on a new cost", async () => {
    const { id, listing } = await createServicingHold();
    const costId = await recordBoilerCost(id, listing.id);
    const action = `/admin/servicing/${id}/cost/${costId}`;
    const { response } = await adminFormPost(action, {
      amount: "-3.50",
      costRevision: String(costId),
      memo: "Not a new cost",
    });
    const html = await expectFormError(response, "Enter a valid positive cost");
    const page = pageRoot(html);
    const amount = (form: string) =>
      page.querySelector(`${form} input[name="amount"]`)?.getAttribute("value");
    expect(amount(`form[action="${action}"]`)).toBe("-3.50");
    expect(amount("#servicing-cost-form")).toBeNull();
    expect(html).not.toContain("Not a new cost");
    expect(await listingCostOf(listing.id)).toBe(9000);
  });

  it("a cost line targets a listing the event actually holds (allocation rule)", async () => {
    const { id } = await createServicingHold({ name: "Held" });
    const other = await createTestListing({ maxAttendees: 10, name: "Other" });
    await expectRejects(
      recordServiceCost({
        amount: 9000,
        listingId: other.id,
        memo: "x",
        occurredAt: SERVICE_DATE,
        servicingId: id,
      }),
    );
  });

  it("editing a service cost cannot move it through another service event", async () => {
    const { id, listing } = await createServicingHold({ name: "Held" });
    const otherListing = await createTestListing({
      maxAttendees: 10,
      name: "Other Listing",
    });
    const other = await createTestServicingEvent({
      bookings: [{ listingId: otherListing.id, quantity: 1 }],
      name: "Other",
    });
    const costId = await recordBoilerCost(id, listing.id);
    expect(
      await editServiceCost(
        costId,
        { amount: 6000, revision: costId },
        other.id,
      ),
    ).toEqual({ kind: "not_found" });
  });

  it("recording a cost rejects non-positive and non-integer amounts", async () => {
    const { id, listing } = await createServicingHold();
    for (const amount of [0, -1, 1.5]) {
      await expectRejects(
        recordServiceCost({
          amount,
          listingId: listing.id,
          memo: "Bad cost",
          occurredAt: SERVICE_DATE,
          servicingId: id,
        }),
        /positive integer/,
      );
    }
  });

  it("editing a missing service cost reports not found", async () => {
    const { id } = await createServicingHold();
    expect(
      await editServiceCost(999_999, { amount: 1000, revision: 1 }, id),
    ).toEqual({ kind: "not_found" });
  });

  it("editServiceCost rejects non-positive and non-integer target amounts (defence-in-depth)", async () => {
    const { id, listing } = await createServicingHold();
    const costId = await recordBoilerCost(id, listing.id);
    for (const amount of [0, -1, 1.5]) {
      await expectRejects(
        editServiceCost(costId, { amount, revision: costId }, id),
        /positive integer/,
      );
    }
  });
});

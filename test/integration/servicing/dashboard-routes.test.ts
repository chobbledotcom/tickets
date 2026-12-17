import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { beforeAll, it } from "@std/testing/bdd";
import { servicingStateRevision } from "#db/attendees/servicing-rules.ts";
import { setupAdminPageTest } from "#test-utils/admin-page-test.ts";
import {
  expectFormErrorPage,
  expectIncludesAll,
} from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  bookableStartDates,
  createDailyTestListing,
  createTestListing,
  dailySwitchForm,
  deactivateTestListing,
} from "#test-utils/db-helpers/listings.ts";
import {
  createAnnualInspectionEvent,
  createDailyListingPair,
  createServicingHold,
  createTestServicingEvent,
  getServicingEvent,
  renderAdminPage,
  updateServicingEvent,
} from "#test-utils/servicing.ts";
import { adminFormPost } from "#test-utils/session.ts";
import { useFeatures } from "#test-utils/settings.ts";

describeWithEnv("admin servicing routes", { db: true }, () => {
  beforeAll(setupAdminPageTest);
  useFeatures("servicing");

  it("the servicing list route renders service-event row details", async () => {
    const listing = await createDailyTestListing({
      maxAttendees: 5,
      name: "Route Room",
    });
    const event = await createTestServicingEvent({
      bookings: [{ date: "2099-07-01", listingId: listing.id, quantity: 2 }],
      name: "Route Service",
    });
    await createTestServicingEvent({
      bookings: [],
      name: "Undated Route Service",
    });

    const html = await renderAdminPage("/admin/servicing");

    expectIncludesAll(html, [
      'class="servicing-event"',
      `/admin/servicing/${event.id}`,
      "Route Service",
      "Route Room",
      "<td>2</td>",
      "Undated Route Service",
      "No places held",
    ]);
  });

  it("the servicing update route updates name and booking quantity", async () => {
    const { event, id, listing } = await createServicingHold({
      name: "Before Route Update",
      quantity: 3,
    });

    // The page's quantity input is named `quantity<listing id>`; a field with
    // any other name is dropped by the form parser, so the POST below must
    // use the real name or the route rejects it.
    const { response } = await adminFormPost(`/admin/servicing/${id}`, {
      name: "After Route Update",
      [`quantity${listing.id}`]: "1",
      servicingRevision: servicingStateRevision(event),
    });

    assertStringIncludes(
      response.headers.get("location") ?? "",
      `/admin/servicing/${id}`,
    );
    // Read the row the route itself wrote — the next helper call would
    // overwrite it, and a rejected POST must not pass this assertion.
    const saved = await getServicingEvent(id);
    expect(saved).toMatchObject({
      bookings: [{ listingId: listing.id, quantity: 1 }],
      name: "After Route Update",
    });
    // A booking without an explicit quantity keeps the default of one.
    const updated = await updateServicingEvent(id, {
      bookings: [{ listingId: listing.id }],
      name: "Default Quantity Update",
    });
    expect(updated.bookings[0]!.quantity).toBe(1);
  });

  it("uses only live daily holds for the shared range after a switch to standard", async () => {
    const hall = await createDailyTestListing({ name: "Hall" });
    const studio = await createDailyTestListing({ name: "Studio" });
    const { id } = await createTestServicingEvent({
      bookings: [
        { date: "2099-07-01", durationDays: 5, listingId: hall.id },
        { date: "2099-07-05", durationDays: 2, listingId: studio.id },
      ],
      name: "Repairs",
    });
    const switched = await adminFormPost(
      `/admin/listing/${hall.id}/edit`,
      dailySwitchForm(hall, { listingType: "standard" }),
    );
    expect(switched.response.status).toBe(302);
    const path = `/admin/servicing/${id}`;
    const html = await renderAdminPage(path);
    expectIncludesAll(html, [
      'name="startDate" type="date" value="2099-07-05"',
      'name="dayCount" type="number" value="2"',
    ]);
    expect(html).not.toContain("different start dates or lengths");
    const { response } = await adminFormPost(path, {
      dayCount: "3",
      name: "Repairs",
      [`quantity${hall.id}`]: "1",
      [`quantity${studio.id}`]: "1",
      servicingRevision: servicingStateRevision((await getServicingEvent(id))!),
      startDate: "2099-07-05",
    });
    expect(response.status).toBe(302);
    expect((await getServicingEvent(id))?.bookings).toEqual([
      { date: null, listingId: hall.id, quantity: 1 },
      {
        date: "2099-07-05",
        durationDays: 3,
        listingId: studio.id,
        quantity: 1,
      },
    ]);
  });

  it("keeps the day assigned by a listing switch until the shared range changes", async () => {
    const hall = await createTestListing({ maxAttendees: 8, name: "Hall" });
    const studio = await createDailyTestListing({ name: "Studio" });
    const store = await createTestListing({ name: "Store" });
    const yard = await createDailyTestListing({ name: "Yard" });
    const [day] = await bookableStartDates(hall.id);
    const date = "2020-01-01";
    const { id } = await createTestServicingEvent({
      bookings: [
        { date, durationDays: 2, listingId: studio.id, quantity: 1 },
        { listingId: hall.id, quantity: 2 },
        { listingId: store.id, quantity: 1 },
      ],
      name: "Repairs",
    });
    const switched = await adminFormPost(
      `/admin/listing/${hall.id}/edit`,
      dailySwitchForm(hall, { assignUndatedTo: day! }),
    );
    expect(switched.response.status).toBe(302);
    const path = `/admin/servicing/${id}`;
    expectIncludesAll(await renderAdminPage(path), [
      "different start dates or lengths",
      'data-hold-range="1–2 January 2020"',
      `data-mixed-start="${date}"`,
      'data-mixed-days="2"',
    ]);
    const save = async (startDate: string, dayCount?: string) => {
      const event = await getServicingEvent(id);
      const { response } = await adminFormPost(path, {
        ...(dayCount === undefined ? {} : { dayCount }),
        name: "Roof repairs",
        [`quantity${hall.id}`]: "3",
        [`quantity${studio.id}`]: "1",
        [`quantity${store.id}`]: "1",
        [`quantity${yard.id}`]: "1",
        servicingRevision: servicingStateRevision(event!),
        startDate,
      });
      expect(response.status).toBe(302);
      return (await getServicingEvent(id))?.bookings;
    };
    const standard = { date: null, listingId: store.id, quantity: 1 };
    const mixed = [
      standard,
      { date, durationDays: 2, listingId: studio.id, quantity: 1 },
      { date, durationDays: 2, listingId: yard.id, quantity: 1 },
      { date: day!, durationDays: 1, listingId: hall.id, quantity: 3 },
    ];
    expect(await save(date)).toEqual(mixed);
    expect(await save(date, "2")).toEqual(mixed);
    expect(await save(date, "3")).toEqual([
      standard,
      { date, durationDays: 3, listingId: hall.id, quantity: 3 },
      { date, durationDays: 3, listingId: studio.id, quantity: 1 },
      { date, durationDays: 3, listingId: yard.id, quantity: 1 },
    ]);
    // Re-seed mixed dates, then verify explicit blank dayCount collapses onto 1 day.
    await updateServicingEvent(id, {
      bookings: mixed,
      name: "Roof repairs",
    });
    expect(await save(date, "")).toEqual([
      standard,
      { date, durationDays: 1, listingId: hall.id, quantity: 3 },
      { date, durationDays: 1, listingId: studio.id, quantity: 1 },
      { date, durationDays: 1, listingId: yard.id, quantity: 1 },
    ]);
    await updateServicingEvent(id, {
      bookings: mixed,
      name: "Roof repairs",
    });
    const moved = "2099-06-01";
    expect(await save(moved, "2")).toEqual([
      standard,
      { date: moved, durationDays: 2, listingId: hall.id, quantity: 3 },
      { date: moved, durationDays: 2, listingId: studio.id, quantity: 1 },
      { date: moved, durationDays: 2, listingId: yard.id, quantity: 1 },
    ]);
  });

  it("refuses a stale edit with 409 after a concurrent daily-to-standard switch", async () => {
    const [hall, studio] = await createDailyListingPair("Hall", "Studio");
    const before = await createAnnualInspectionEvent(hall, studio);
    const staleRevision = servicingStateRevision(before);
    const switched = await adminFormPost(
      `/admin/listing/${hall.id}/edit`,
      dailySwitchForm(hall, { listingType: "standard" }),
    );
    expect(switched.response.status).toBe(302);
    const { response } = await adminFormPost(`/admin/servicing/${before.id}`, {
      dayCount: "1",
      name: "Renamed repairs",
      [`quantity${hall.id}`]: "2",
      [`quantity${studio.id}`]: "1",
      servicingRevision: staleRevision,
      startDate: "2026-07-01",
    });
    await expectFormErrorPage(
      response,
      "This service event changed while you were editing it.",
      409,
    );
    // Studio's hold must stay on 2026-07-02, not overwritten to 2026-07-01.
    expect((await getServicingEvent(before.id))?.bookings).toContainEqual({
      date: "2026-07-02",
      durationDays: 1,
      listingId: studio.id,
      quantity: 1,
    });
  });

  it("reports 409 on a stale inactive hold release and names a newly deactivated listing", async () => {
    const active = await createTestListing({ maxAttendees: 5, name: "Stage" });
    const inactive = await createTestListing({
      maxAttendees: 5,
      name: "Old Barn",
    });
    const before = await createTestServicingEvent({
      bookings: [
        { listingId: active.id, quantity: 1 },
        { listingId: inactive.id, quantity: 2 },
      ],
      name: "Check",
    });
    await deactivateTestListing(inactive.id);
    const staleRevision = servicingStateRevision(before);
    await updateServicingEvent(before.id, {
      bookings: [{ listingId: active.id, quantity: 1 }],
      name: "Check",
    });
    const stalePost = await adminFormPost(`/admin/servicing/${before.id}`, {
      name: "Renamed check",
      [`quantity${active.id}`]: "1",
      [`quantity${inactive.id}`]: "2",
      servicingRevision: staleRevision,
    });
    await expectFormErrorPage(
      stalePost.response,
      "This service event changed while you were editing it.",
      409,
    );
    const deactivatedCreate = await adminFormPost("/admin/servicing/new", {
      name: "New job",
      [`quantity${inactive.id}`]: "1",
    });
    await expectFormErrorPage(
      deactivatedCreate.response,
      "Not enough spots available for: Old Barn",
      422,
    );
  });

  it("the servicing update route records costs when amount is present", async () => {
    const { id, listing } = await createServicingHold({
      name: "Route Cost",
    });

    const { response } = await adminFormPost(`/admin/servicing/${id}`, {
      amount: "12.34",
      memo: "Route cost",
      targetListingId: String(listing.id),
    });

    assertStringIncludes(
      response.headers.get("location") ?? "",
      `/admin/servicing/${id}`,
    );
  });

  it("servicing create rejects retained zero-quantity and over-capacity holds", async () => {
    const listing = await createDailyTestListing({
      maxAttendees: 1,
      name: "Validation Room",
    });

    // A zero-quantity form submission creates an unlinked service event and
    // redirects to its edit page.
    const { response: noQtyResponse } = await adminFormPost(
      "/admin/servicing/new",
      {
        name: "No Quantity Service",
        [`quantity${listing.id}`]: "0",
      },
    );
    expect(noQtyResponse.status).toBe(302);
    expect(noQtyResponse.headers.get("location") ?? "").toMatch(
      /^\/admin\/servicing\/\d+/,
    );
    noQtyResponse.body?.cancel();

    await expect(
      createTestServicingEvent({
        bookings: [{ date: "2099-07-01", listingId: listing.id, quantity: 0 }],
        name: "Zero Quantity Service",
      }),
    ).rejects.toThrow("capacity slot");

    const unlinked = await createTestServicingEvent({
      bookings: [],
      date: "2099-07-03",
      name: "Unlinked Service",
    });
    expect(unlinked.bookings).toEqual([]);
    expect(unlinked.date).toBe("2099-07-03");

    const defaultQuantity = await createTestServicingEvent({
      bookings: [{ date: "2099-07-02", listingId: listing.id }],
      name: "Default Quantity Service",
    });
    expect(defaultQuantity.bookings[0]!.quantity).toBe(1);

    await expect(
      createTestServicingEvent({
        bookings: [{ date: "2099-07-01", listingId: listing.id, quantity: 2 }],
        name: "Over Capacity Service",
      }),
    ).rejects.toThrow();
  });
});

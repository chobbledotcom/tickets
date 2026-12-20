/**
 * Saving an edit: what an editor may not change, what a longer stay does to
 * the bookings already taken, and what the operator is told afterwards.
 */

import { assertArrayIncludes, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { execute } from "#db/client.ts";
import {
  getListingWithCount,
  getStoredListingWithCount,
} from "#db/listings/records.ts";
import { tables } from "#db/select/tables.ts";
import { settings } from "#db/settings.ts";
import { update } from "#db/write.ts";
import { t } from "#i18n";
import { activityMessages } from "#test-utils/activity-log.ts";
import { parseFlashCookie } from "#test-utils/assertions/redirect.ts";
import {
  expectFlashRedirect,
  expectListingActivityLogLacks,
} from "#test-utils/assertions/requests.ts";
import { expectIncludesAll, expectSeeOther } from "#test-utils/assertions.ts";
import { describeWithEnv, rawListingRange } from "#test-utils/db.ts";
import { withBookingRangeWriteFault } from "#test-utils/db-fault.ts";
import { bookAttendee } from "#test-utils/db-helpers/attendee-payments.ts";
import { getAttendeesRaw } from "#test-utils/db-helpers/attendees.ts";
import {
  createTestGroup,
  listingGroupIdsOf,
} from "#test-utils/db-helpers/groups.ts";
import { buildUpdateListingForm } from "#test-utils/db-helpers/listing-forms.ts";
import {
  bookableStartDates,
  createDailyTestListing,
  createTestListing,
  dailySwitchForm,
} from "#test-utils/db-helpers/listings.ts";
import type { TestFormValues } from "#test-utils/form-values.ts";
import { groupRescuedChildAddOn } from "#test-utils/listing-parents/helpers.ts";
import {
  adminFormPost,
  adminMultipartPost,
  createTestEditorSession,
  postMultipartAs,
} from "#test-utils/session.ts";
import {
  selectedEntries,
  theWayToPost,
} from "#test-utils/test-browser/pressing.ts";

/** The message the operator sees after the save, without its flash wrapper. */
const flashOf = (response: Response): string | undefined =>
  parseFlashCookie(response).success;

const editAs = (
  cookie: string,
  id: number,
  values: TestFormValues,
): Promise<Response> =>
  postMultipartAs(`/admin/listing/${id}/edit`, cookie, values);

describeWithEnv("what an editor may not change", { db: true }, () => {
  it("is refused when the form sends a webhook URL, and the stored one stays", async () => {
    const listing = await createTestListing({
      name: "Locked Webhook",
      webhookUrl: "https://owner.example.com/hook",
    });
    const { cookie } = await createTestEditorSession();

    const response = await editAs(
      cookie,
      listing.id,
      buildUpdateListingForm(
        { webhookUrl: "https://attacker.example.com/steal" },
        listing,
      ),
    );

    expect([
      response.status,
      (await getStoredListingWithCount(listing.id))!.webhookUrl,
    ]).toEqual([422, "https://owner.example.com/hook"]);
  });

  it("is refused when the form sends the defaults flag, and the stored one stays", async () => {
    await settings.update.listingDefaults({ hidden: true });
    const listing = await createTestListing({
      name: "Locked Defaults",
      useDefaults: true,
    });
    const { cookie } = await createTestEditorSession();

    const response = await editAs(
      cookie,
      listing.id,
      buildUpdateListingForm({ useDefaults: false }, listing),
    );

    expect([
      response.status,
      (await getStoredListingWithCount(listing.id))!.useDefaults,
    ]).toEqual([422, true]);
  });

  it("cannot correct the ticket count a staff member can", async () => {
    const listing = await createTestListing({ name: "Aggregates" });
    const { cookie } = await createTestEditorSession();

    await editAs(cookie, listing.id, {
      ...buildUpdateListingForm({}, listing, "editor"),
      bookedQuantity: "7",
      ticketsCount: "7",
    });

    expect((await getListingWithCount(listing.id))!.ticketsCount).toBe(0);

    await adminMultipartPost(`/admin/listing/${listing.id}/edit`, {
      ...buildUpdateListingForm({}, listing),
      bookedQuantity: "7",
      ticketsCount: "7",
    });

    expect((await getListingWithCount(listing.id))!.ticketsCount).toBe(7);
  });
});

describeWithEnv("what a saved edit says afterwards", { db: true }, () => {
  it("saves the listing's own button text", async () => {
    const listing = await createTestListing({ name: "Button Text" });

    await adminMultipartPost(
      `/admin/listing/${listing.id}/edit`,
      buildUpdateListingForm({ bookNowText: "Get tickets" }, listing),
    );

    expect((await getListingWithCount(listing.id))!.bookNowText).toBe(
      "Get tickets",
    );
  });

  it("records the change in the activity log", async () => {
    const listing = await createTestListing({ name: "Before Log" });

    await adminMultipartPost(
      `/admin/listing/${listing.id}/edit`,
      buildUpdateListingForm({ name: "After Log" }, listing),
    );

    assertArrayIncludes(await activityMessages(), [
      "Listing 'After Log' updated",
    ]);
  });

  it("says only that the listing was updated when nothing else changed", async () => {
    const listing = await createTestListing({ name: "Quiet Save" });

    const { response } = await adminMultipartPost(
      `/admin/listing/${listing.id}/edit`,
      buildUpdateListingForm({ name: "Quiet Saved" }, listing),
    );

    expectSeeOther(response);
    expect(flashOf(response)).toBe("Listing updated");
  });

  it("re-opens the Edit tab with the message when the save is refused", async () => {
    const listing = await createTestListing({ name: "Refused" });

    const { response } = await adminMultipartPost(
      `/admin/listing/${listing.id}/edit`,
      { ...buildUpdateListingForm({}, listing), name: "" },
    );

    expect(response.status).toBe(422);
    const html = await response.text();
    expectIncludesAll(html, [
      `<a aria-current="page" class="active" href="/admin/listing/${listing.id}/edit">Edit</a>`,
      "Listing name is required",
    ]);
  });

  it("refuses inside the write an edit that orphans a child-scoped add-on", async () => {
    const { group, rescuer } = await groupRescuedChildAddOn();

    // The form path runs the reachability guard inside the row write's
    // transaction (checkTx), so clearing the rescuing page's last group is
    // refused and the membership rows survive.
    const { response } = await adminMultipartPost(
      `/admin/listing/${rescuer.id}/edit`,
      {
        ...buildUpdateListingForm({}, rescuer),
        groupIds: "",
      },
    );

    expect(response.status).toBe(409);
    assertStringIncludes(
      await response.text(),
      t("modifiers.err_child_only_addon", { name: "Group extra" }),
    );
    expect(await listingGroupIdsOf(rescuer.id)).toEqual([group.id]);
  });
});

describeWithEnv("changing how long a daily stay runs", { db: true }, () => {
  const dailyListing = (overrides: Record<string, unknown> = {}) =>
    createDailyTestListing({
      durationDays: 2,
      maxAttendees: 100,
      maximumDaysAfter: 100,
      name: "Retreat",
      ...overrides,
    });

  it("keeps the draft prices, dates and cleared boxes after a day price fails", async () => {
    const listing = await dailyListing({
      customisableDays: true,
      dayPrices: { 1: 1000, 2: 1800 },
      hidden: true,
    });
    const path = `/admin/listing/${listing.id}/edit`;
    const { response } = await adminMultipartPost(path, {
      ...buildUpdateListingForm(
        {
          bookableDays: ["Monday", "Tuesday"],
          durationDays: 3,
          hidden: false,
          name: "Long retreat",
        },
        listing,
      ),
      bookedQuantity: "4",
      closesAtDate: "2030-02-10",
      closesAtTime: "14:35",
      dayPrice1: "",
      dayPrice2: "19.005",
      dayPrice3: "25",
      ticketsCount: "2",
    });

    expect(response.status).toBe(422);
    const edit = theWayToPost(await response.text(), path);
    const fields = new URLSearchParams(selectedEntries(edit));
    expect(fields.getAll("bookableDays")).toEqual(["Monday", "Tuesday"]);
    expect(fields.has("hidden")).toBe(false);
    expect(Object.fromEntries(fields)).toMatchObject({
      bookedQuantity: "4",
      closesAtDate: "2030-02-10",
      closesAtTime: "14:35",
      customisableDays: "1",
      dayPrice1: "",
      dayPrice2: "19.005",
      dayPrice3: "25",
      durationDays: "3",
      name: "Long retreat",
      ticketsCount: "2",
    });
    expect(
      edit.form
        .querySelector("[data-duration-original]")
        ?.getAttribute("data-duration-original"),
    ).toBe("2");
    expect((await getListingWithCount(listing.id))?.dayPrices).toEqual({
      1: 1000,
      2: 1800,
    });
  });

  it("recomputes the bookings already taken and logs it", async () => {
    const listing = await dailyListing();
    const booked = await bookAttendee(listing, { date: "2026-09-01" });
    if (!booked.success) throw new Error("Expected the booking to succeed");

    const { response } = await adminMultipartPost(
      `/admin/listing/${listing.id}/edit`,
      buildUpdateListingForm({ durationDays: 4 }, listing),
    );

    expect(flashOf(response)).toBe("Listing updated");
    expect((await getListingWithCount(listing.id))?.durationDays).toBe(4);
    expect((await rawListingRange(listing.id))?.end_at).toBe(
      "2026-09-05T00:00:00.000Z",
    );
    const messages = await activityMessages();
    assertArrayIncludes(messages, [
      "Listing 'Retreat' duration changed to 4 day(s)",
    ]);
    expect(messages.filter((one) => one.includes("overflow"))).toEqual([]);
  });

  it("keeps the original length and dates if the range update fails", async () => {
    const listing = await dailyListing();
    await bookAttendee(listing, { date: "2026-09-10", durationDays: 2 });
    const before = await rawListingRange(listing.id);

    await expect(
      withBookingRangeWriteFault(() =>
        adminMultipartPost(
          `/admin/listing/${listing.id}/edit`,
          buildUpdateListingForm({ durationDays: 4 }, listing),
        ),
      ),
    ).rejects.toThrow("booking range write refused");

    expect((await getListingWithCount(listing.id))?.durationDays).toBe(2);
    expect(await rawListingRange(listing.id)).toEqual(before);
    await expectListingActivityLogLacks(listing.id, "duration changed");
  });

  it("leaves the bookings alone when the length did not move", async () => {
    const listing = await dailyListing({ name: "Same Length" });
    await bookAttendee(listing, { date: "2026-09-10", durationDays: 2 });
    const before = await rawListingRange(listing.id);

    const { response } = await adminMultipartPost(
      `/admin/listing/${listing.id}/edit`,
      buildUpdateListingForm({ maxAttendees: 90 }, listing),
    );

    await expectFlashRedirect(
      `/admin/listing/${listing.id}`,
      "Listing updated",
    )(response);
    expect((await rawListingRange(listing.id))?.end_at).toBe(before?.end_at);
    await expectListingActivityLogLacks(listing.id, "duration changed");
  });

  it("leaves a visitor-chosen stay alone, because the number is only a maximum", async () => {
    const listing = await dailyListing({
      customisableDays: true,
      dayPrices: { 1: 1000, 2: 1800 },
      name: "Chosen Length",
    });
    await bookAttendee(listing, { date: "2026-09-10", durationDays: 2 });
    const before = await rawListingRange(listing.id);

    const { response } = await adminMultipartPost(
      `/admin/listing/${listing.id}/edit`,
      buildUpdateListingForm({ durationDays: 5 }, listing),
    );

    await expectFlashRedirect(
      `/admin/listing/${listing.id}`,
      "Listing updated",
    )(response);
    expect((await getListingWithCount(listing.id))?.durationDays).toBe(5);
    expect((await rawListingRange(listing.id))?.end_at).toBe(before?.end_at);
    await expectListingActivityLogLacks(listing.id, "duration changed");
  });

  it("warns about the shared day a longer stay pushes over its group's limit", async () => {
    // Two stays share a capped group. The first runs one day; stretching it to
    // three makes it overlap the second on the day after, and the pair no
    // longer fits under the cap.
    // The cap goes on after the bookings, because a capped group would refuse
    // the second one at the door and there would be nothing to overflow.
    const group = await createTestGroup({ maxAttendees: 0, name: "Shared" });
    const stretched = await dailyListing({
      durationDays: 1,
      groupId: group.id,
      name: "Stretched",
    });
    const neighbour = await dailyListing({
      durationDays: 1,
      groupId: group.id,
      name: "Neighbour",
    });
    await bookAttendee(stretched, { date: "2026-09-01", quantity: 6 });
    await bookAttendee(neighbour, { date: "2026-09-02", quantity: 6 });
    await execute(
      update(tables.groups, { maxAttendees: 10 }).where({ id: group.id }),
    );

    const { response } = await adminMultipartPost(
      `/admin/listing/${stretched.id}/edit`,
      {
        ...buildUpdateListingForm({ durationDays: 3 }, stretched),
        groupIds: String(group.id),
      },
    );

    expect(flashOf(response)).toBe(
      "Listing updated Warning: group capacity exceeded on 2026-09-02",
    );
    assertArrayIncludes(await activityMessages(), [
      "Listing 'Stretched' duration changed to 3 day(s)",
      "Duration change caused group capacity overflow on 2026-09-02",
    ]);
  });

  it("says nothing extra for a listing that is not daily", async () => {
    const listing = await createTestListing({ name: "Standard" });

    const { response } = await adminMultipartPost(
      `/admin/listing/${listing.id}/edit`,
      buildUpdateListingForm({ durationDays: 3 }, listing),
    );

    await expectFlashRedirect(
      `/admin/listing/${listing.id}`,
      "Listing updated",
    )(response);
  });

  it("an ordinary save of a listing with undated bookings is not refused", async () => {
    const listing = await createTestListing({ maxAttendees: 2, name: "Hall" });
    await bookAttendee(listing, { quantity: 1 });
    await bookAttendee(listing, {
      email: "y@example.com",
      name: "Y",
      quantity: 1,
    });

    const { response } = await adminFormPost(
      `/admin/listing/${listing.id}/edit`,
      dailySwitchForm(listing, { listingType: "standard" }),
    );

    await expectFlashRedirect(
      `/admin/listing/${listing.id}`,
      "Listing updated",
    )(response);
    expect((await getListingWithCount(listing.id))?.listingType).toBe(
      "standard",
    );
  });

  it("a switch that leaves an overflowing group behind still moves the bookings", async () => {
    // The switch save carries no ticked group, so membership removal must
    // commit before the dated move judges group capacity.
    const group = await createTestGroup({
      maxAttendees: 0,
      name: "Already full",
    });
    const listing = await createTestListing({
      groupId: group.id,
      maxAttendees: 2,
      name: "Hall",
    });
    await bookAttendee(listing, { quantity: 1 });
    await bookAttendee(listing, {
      email: "y@example.com",
      name: "Y",
      quantity: 1,
    });
    await execute(
      update(tables.groups, { maxAttendees: 1 }).where({ id: group.id }),
    );

    const [day] = await bookableStartDates(listing.id);
    const { response } = await adminFormPost(
      `/admin/listing/${listing.id}/edit`,
      dailySwitchForm(listing, { assignUndatedTo: day! }),
    );
    await expectFlashRedirect(
      `/admin/listing/${listing.id}`,
      t("listings_table.listing_updated", {
        warning: t("listings_table.switch_daily_undated_given_suffix", {
          count: 2,
          date: day!,
        }),
      }),
    )(response);
    expect((await getListingWithCount(listing.id))?.listingType).toBe("daily");
    const rows = await getAttendeesRaw(listing.id);
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row.date).toBe(day);
    expect(await listingGroupIdsOf(listing.id)).toEqual([]);
  });

  it("a switch form that fails validation stops with the edit error", async () => {
    const listing = await createTestListing({ maxAttendees: 2, name: "Hall" });
    await bookAttendee(listing, { quantity: 1 });

    const { response } = await adminFormPost(
      `/admin/listing/${listing.id}/edit`,
      dailySwitchForm(listing, { name: "" }),
    );

    expect(response.status).toBe(422);
    assertStringIncludes(await response.text(), "Listing name is required");
  });
});

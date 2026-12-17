import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { nextFixedDailyDuration } from "#booking/span-rules.ts";
import { adminApiWrite } from "#shared/admin-api-client.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import {
  addDailyRig,
  editLineIndexFor,
  SAT,
  SUN,
} from "#test/blackbox/bookings/edit-lines.ts";
import { boxText, openBareApiShop } from "#test/blackbox/settings.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withBookingRangeWriteFault } from "#test-utils/db-fault.ts";

const bookedStay = async () => {
  const { api, app } = await openBareApiShop();
  const listing = await addDailyRig(api, "Cottage");
  const { attendee } = await adminApiWrite(
    api.transport,
    ADMIN_API_RESOURCES.attendees,
    "create",
    undefined,
    {
      email: "jo@example.com",
      lines: [
        { date: SAT, durationDays: 1, listingId: listing.id, quantity: 1 },
      ],
      name: "Jo",
    },
  );
  const path = `/api/admin/listings/${listing.id}`;
  const checkDates = async (end: string) => {
    const { html } = await app.get(`/admin/attendees/${attendee.id}/edit`);
    const index = editLineIndexFor(html, listing.id);
    expect(boxText(html, "startDate")).toBe(SAT);
    expect(boxText(html, `lineExpectedEnd${index}`).slice(0, 10)).toBe(end);
  };
  return { api, checkDates, path };
};

describeWithEnv("daily listing duration", { db: true }, () => {
  it("keeps the chosen stay until a fixed length replaces the maximum", async () => {
    const { api, checkDates, path } = await bookedStay();
    await checkDates(SUN);
    expect((await api.put(path, { duration_days: 4 })).status).toBe(200);
    await checkDates(SUN);
    expect((await api.put(path, { customisable_days: false })).status).toBe(
      200,
    );
    await checkDates("2026-12-23");
    expect((await api.put(path, { duration_days: 2 })).status).toBe(200);
    await checkDates("2026-12-21");
  });

  it("rolls back the listing if the new booking range cannot be saved", async () => {
    const { api, checkDates, path } = await bookedStay();
    const before = await api.get(path);
    expect(before.status).toBe(200);
    const change = { customisable_days: false, duration_days: 5 };
    await expect(
      withBookingRangeWriteFault(() => api.put(path, change)),
    ).rejects.toThrow("booking range write refused");
    expect(await api.get(path)).toEqual(before);
    await checkDates(SUN);
  });

  it("uses the stored length and type when a partial edit changes only who chooses the dates", () => {
    const chosen = {
      customisableDays: true,
      durationDays: 4,
      listingType: "daily",
    } as const;
    expect(nextFixedDailyDuration(chosen, { customisableDays: false })).toBe(4);
    expect(nextFixedDailyDuration(chosen, { durationDays: 5 })).toBeNull();
    expect(
      nextFixedDailyDuration(chosen, {
        customisableDays: false,
        listingType: "standard",
      }),
    ).toBeNull();
  });
});

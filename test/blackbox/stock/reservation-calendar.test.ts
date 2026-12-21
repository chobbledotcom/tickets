import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { addDailyRig } from "#test/blackbox/bookings/edit-lines.ts";
import { addBooking, createdId } from "#test/blackbox/seed.ts";
import { formToken, loggedIn } from "#test/blackbox/settings.ts";
import {
  addItem,
  itemBody,
  link,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import {
  cancelReservation,
  checkLink,
  reserve,
  reserveForm,
  results,
} from "#test/blackbox/stock/reservations.ts";
import { describeWithEnv } from "#test-utils/db.ts";

describeWithEnv("reservation calendar", { db: true }, () => {
  it("keeps the last day, frees the adjacent day and checks every day of an undated request", async () => {
    using clock = new FakeTime("2027-02-01T12:00:00Z");
    const room = await stockRoom();
    const { api, app, listing } = room;
    const item = await addItem(api, itemBody(room));
    const daily = await addDailyRig(api, "Camp");
    await link(api, daily.id, item, 1);
    await link(api, listing.id, item, 1);
    const stay = (name: string, date: string, durationDays: number) =>
      createdId(api, "/api/admin/attendees", "attendee", {
        lines: [{ date, durationDays, listingId: daily.id, quantity: 1 }],
        name,
      });
    const offer = async (attendee: number) => {
      const { path } = await checkLink(app, attendee);
      const panel = await results(app, path);
      return panel.querySelectorAll('[name="reserveKey"]').length;
    };
    const open = await addBooking(api, listing, { name: "No date" });
    const first = await stay("First", "2027-02-03", 2);
    const earlier = await stay("Earlier", "2027-02-02", 2);
    const last = await stay("Last", "2027-02-04", 1);
    const next = await stay("Next", "2027-02-05", 1);
    await reserve(app, first, item.sku);
    expect(await offer(earlier)).toBe(0);
    expect(await offer(last)).toBe(0);
    expect(await offer(open)).toBe(0);
    await reserve(app, next, item.sku);
    await cancelReservation(app, first, item.sku);
    expect(await offer(last)).toBe(1);
    expect(await offer(open)).toBe(0);
    await cancelReservation(app, next, item.sku);
    const expired = await reserveForm(app, last, item.sku);
    await reserve(app, open, item.sku);
    expect(await offer(next)).toBe(0);
    await cancelReservation(app, open, item.sku);
    const reviewed = await reserveForm(app, last, item.sku);
    expect((await app.postRaw(expired.path, expired.fields)).status).toBe(409);
    clock.tick(4 * 86_400_000);
    const owner = await loggedIn();
    const old = await owner.postRaw(reviewed.path, {
      ...reviewed.fields,
      csrfToken: await formToken(owner),
    });
    expect(old.status).toBe(409);
    await reserve(owner, next, item.sku);
  });
});

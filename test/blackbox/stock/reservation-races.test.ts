import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { addListing } from "#test/blackbox/seed.ts";
import { disableBeforeWrite, placeHold } from "#test/blackbox/stock/holds.ts";
import { link } from "#test/blackbox/stock/items.ts";
import {
  cancelForm,
  cancelReservation,
  reserve,
  reserveForm,
  stockBooking,
  unitBooking,
} from "#test/blackbox/stock/reservations.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const attempt = async () => {
  const room = await unitBooking();
  const { app, id, unit } = room;
  const { path, fields } = await reserveForm(app, id, unit.sku);
  return { ...room, submit: () => app.postRaw(path, fields) };
};

describeWithEnv("last check before a reservation", { db: true }, () => {
  it("refuses a reservation after Warehouse goes off under the lock", async () => {
    const { submit } = await attempt();
    using _off = disableBeforeWrite();
    const reply = await submit();
    expect([reply.status, reply.html]).toEqual([
      409,
      "Warehouse is off. Turn it on in Settings.",
    ]);
  });

  it("does not commit after a hold wins the lock", async () => {
    const { api, app, id, unit, submit } = await attempt();
    await placeHold(api, unit);
    expect((await submit()).status).toBe(409);
    expect((await stockBooking(app, id)).section.textContent).not.toContain(
      "Cancel reservation",
    );
  });

  it("rechecks Warehouse when another manager cancels the last reservation and switches it off", async () => {
    const { app, id, unit } = await unitBooking();
    await reserve(app, id, unit.sku);
    const { path, fields } = await cancelForm(app, id, unit.sku);
    await cancelReservation(app, id, unit.sku);
    using _off = disableBeforeWrite();
    const stale = await app.postRaw(path, fields);
    expect(stale.status).toBe(409);
  });

  it("refuses a removed booking even when the new line needs the same item", async () => {
    const { api, app, id, unit, submit, listing } = await attempt();
    const other = await addListing(api, {
      max_attendees: 4,
      name: "Replacement",
    });
    await link(api, other.id, unit, 1);
    const path = `/api/admin/attendees/${id}`;
    const edited = await api.put(path, {
      lines: [{ listingId: other.id, quantity: 1 }],
    });
    expect(edited.status).toBe(200);
    expect((await submit()).status).toBe(409);
    const fresh = await reserveForm(app, id, unit.sku, "Replacement");
    expect((await app.postRaw(fresh.path, fresh.fields)).status).toBe(302);
    const replacement = await api.put(path, {
      lines: [{ listingId: listing.id, quantity: 1 }],
    });
    expect(replacement.status).toBe(409);
  });
});

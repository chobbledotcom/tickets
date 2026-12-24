import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  addPartyPack,
  attendeeIds,
  book,
  fieldFor,
  openDiscos,
  withPupilName,
} from "#test/blackbox/bookings/discos.ts";
import { addBooking, addGroup, createdId } from "#test/blackbox/seed.ts";
import {
  checkLink,
  reserve,
  unitBooking,
} from "#test/blackbox/stock/reservations.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { laggingReplica } from "#test-utils/raw-db.ts";
import { adminReadShop, checkAdminPage } from "./shop.ts";

describeWithEnv("attendee browser reads", { db: true, triggers: true }, () => {
  it("shares one note with the log, permitted actions and the stock still needed", async () => {
    const { app, id, unit } = await unitBooking();
    const root = `/admin/attendees/${id}`;
    const note = "Collect the tent at reception";
    expect(
      (await app.submit(`/admin/attendee/${id}/note`, { note })).status,
    ).toBe(302);
    const check = checkAdminPage(app);
    const actions = `${root}/actions`;
    const remove = `${root}/delete`;
    await check(actions, 3, note, remove);
    await check(
      remove,
      2,
      "Delete Customer",
      "Ali Khan",
      'name="releaseBookings"',
    );
    const { path, base } = await checkLink(app, id);
    await check(base, 4, note, unit.sku, "Browse all stock");
    await check(`${path}&all=1`, 3, note, unit.sku);
    await check(`${path}&sku=${unit.sku}`, 3, note, unit.sku);
    await reserve(app, id, unit.sku);
    await check(path, 3, note, "All stock reserved.");
    expect(await check(actions, 3, note)).not.toContain(remove);
    const blocked = await app.get(remove);
    expect(blocked.status).toBe(400);
    expect(blocked.html).not.toContain('name="confirmIdentifier"');
    await check(`${root}/activity`, 3, note, "Ali Khan");
  });

  it("offers package paths and limits each answer to its booked listing on Edit", async () => {
    const discos = await openDiscos();
    const shop = await withPupilName(discos, discos.discoA);
    const { api, discoA, discoB, owner, question } = shop;
    const field = fieldFor(question, discoA);
    await book(shop, [1, 1], { [field]: "Rory West" });
    const [id] = await attendeeIds(api, discoA);
    await addPartyPack(shop, [discoA, discoB]);
    const check = checkAdminPage(owner);
    await check("/admin/attendees/new", 3, "Party Pack", "Disco A", "Disco B");
    const html = await check(
      `/admin/attendees/${id}/edit`,
      4,
      "Party Pack",
      "Rory West",
      `${field}_at`,
    );
    expect(html).not.toContain(fieldFor(question, discoB));
  });

  it("shares the customer note with the overview and reads past orders only for a repeat buyer", async () => {
    const { api, app, check, day, night } = await adminReadShop();
    const email = "pat@example.com";
    const previous = await addBooking(api, day, { email, name: "Pat Day" });
    const root = `/admin/attendees/${previous}`;
    const saved = await app.submit(`/admin/attendee/${previous}/note`, {
      note: "Meet by the lift",
    });
    expect(saved.status).toBe(302);
    await check(root, 3, "Pat Day", "Meet by the lift", "Day ticket");
    const next = await addBooking(api, night, { email, name: "Pat Night" });
    const html = await check(
      `/admin/attendees/${next}`,
      4,
      "Pat Night",
      "Night ticket",
      "Day ticket",
      root,
    );
    expect(html).not.toContain("Meet by the lift");
  });

  it("shows a renamed listing while the replica still has the old name", async () => {
    const { api, app, day } = await adminReadShop();
    using _lag = laggingReplica();
    const path = "/admin/attendees";
    expect((await app.get(path)).html).toContain("Day ticket");
    const saved = await api.put(`/api/admin/listings/${day.id}`, {
      name: "Morning ticket",
    });
    expect(saved.status).toBe(200);
    const page = await app.get(path);
    expect(page.html).toContain("Morning ticket");
    expect(page.html).not.toContain("Day ticket");
  });

  it("previews a merge in four database rounds", async () => {
    const { api, app, day, night } = await adminReadShop();
    const add = (name: string, ticketToken: string, listingIds: number[]) =>
      createdId(api, "/api/admin/attendees", "attendee", {
        lines: listingIds.map((listingId) => ({ listingId, quantity: 1 })),
        name,
        ticketToken,
      });
    const target = await add("Pat Target", "merge-target", [day.id, night.id]);
    await add("Lee Source", "merge-source", [day.id]);
    const html = await checkAdminPage(app)(
      `/admin/attendees/${target}/actions?token=merge-source`,
      4,
      "Merge Preview",
      "Pat Target",
      "Lee Source",
      "Duplicate",
    );
    expect(html).not.toContain("Order token not found");
  });

  it("keeps all page rows in one batch per stage and limits the group result", async () => {
    const { api, check, group, night } = await adminReadShop();
    await check("/admin/attendees", 4, "Amy Visitor", "Day ticket");
    await addBooking(api, night, {
      email: "buyer2@example.com",
      name: "Evening Buyer",
    });
    await check(
      "/admin/attendees",
      4,
      "Amy Visitor",
      "Evening Buyer",
      "Night ticket",
    );
    await check(
      "/admin/attendees?group=9999",
      4,
      "Amy Visitor",
      "Evening Buyer",
    );
    const groupPage = await check(
      `/admin/attendees?group=${group}`,
      4,
      "Amy Visitor",
    );
    expect(groupPage).not.toContain("Evening Buyer");
    const csv = await check(
      `/admin/attendees/csv?group=${group}`,
      4,
      "Amy Visitor",
      "Day ticket",
    );
    expect(csv).not.toContain("Evening Buyer");
    await check(
      `/admin/attendees?group=${group}&listing=${night.id}`,
      2,
      "No customers yet",
    );
    const empty = await addGroup(api, "No members");
    const customers = await check(
      `/admin/attendees?group=${empty}`,
      2,
      "No customers yet",
    );
    expect(customers).not.toContain("Amy Visitor");
  });
});

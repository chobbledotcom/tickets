import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { addListing, createdId, openShop } from "#test/blackbox/seed.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { laggingReplica } from "#test-utils/raw-db.ts";
import { checkAdminPage } from "./shop.ts";

describeWithEnv("Customer merge reads", { db: true, triggers: true }, () => {
  it("keeps the two sales for each conflict separate as the order grows", async () => {
    const { api, app } = await openShop();
    const ticket = (name: string, price: number) =>
      addListing(api, {
        max_attendees: 20,
        max_quantity: 4,
        name,
        unit_price: price,
      });
    const day = await ticket("Day", 1250);
    const evening = await ticket("Evening", 400);
    const extra = await ticket("Extra", 700);
    const order = (name: string, ids: number[], quantity: number) =>
      createdId(api, "/api/admin/attendees", "attendee", {
        lines: ids.map((listingId) => ({ listingId, quantity })),
        name,
        ticketToken: `order-${name}`,
      });
    const target = await order("Pat", [day.id, evening.id], 1);
    await order("Lee", [day.id], 2);
    await order("Jo", [day.id, evening.id, extra.id], 3);
    const root = `/admin/attendees/${target}`;
    const path = `${root}/actions?token=order-`;
    const check = checkAdminPage(app);
    const single = await check(
      `${path}Lee`,
      5,
      "Merge Preview",
      "Source payment: £25. Current payment: £12.50.",
    );
    expect(single).not.toContain(`name="money${evening.id}:null:0:0"`);
    const several = await check(
      `${path}Jo`,
      5,
      "Source payment: £37.50. Current payment: £12.50.",
      "Source payment: £12. Current payment: £4.",
      `name="money${evening.id}:null:0:0"`,
      "Will be moved",
    );
    expect(several).not.toContain(`name="money${extra.id}:null:0:0"`);
  });

  it("finds a new order after a token miss without exposing a self merge", async () => {
    const { api, app } = await openShop();
    const listing = await addListing(api, { max_attendees: 10, name: "Day" });
    const book = (name: string) =>
      createdId(api, "/api/admin/attendees", "attendee", {
        lines: [{ listingId: listing.id, quantity: 1 }],
        name,
        ticketToken: `token-${name}`,
      });
    const root = `/admin/attendees/${await book("Pat")}`;
    const check = checkAdminPage(app);
    const path = `${root}/actions?token=token-`;
    using _lag = laggingReplica();
    for (const [name, message] of [
      ["Jo", "Order token not found"],
      ["Pat", "Cannot merge a customer with themselves"],
    ] as const) {
      const refused = await check(path + name, 3, message);
      expect(refused).not.toContain(`action="${root}/merge"`);
    }
    await book("Jo");
    const page = await check(`${path}Jo`, 5, "Merge Preview", "Use source: Jo");
    expect(page).toContain(`action="${root}/merge"`);
  });
});

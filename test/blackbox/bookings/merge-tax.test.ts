import { assertExists } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import { expectJson } from "#test/blackbox/api.ts";
import {
  checkOut,
  deliverPayment,
  useCardShop,
} from "#test/blackbox/bookings/card-shop.ts";
import { addBooking, addListing } from "#test/blackbox/seed.ts";
import { boxText, followed } from "#test/blackbox/settings.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { findAllLinks } from "#test-utils/test-browser/parsing.ts";

const Roster = v.object({
  attendees: v.tuple([
    v.object({ name: v.string(), ticket_token: v.string() }),
  ]),
});

describeWithEnv("Money after a customer merge", { db: true }, () => {
  const { open } = useCardShop();

  const customers = async () => {
    const shop = await open();
    const { api, listing, owner } = shop;
    const free = await addListing(api, { max_attendees: 5, name: "Talk" });
    const target = await addBooking(api, free, { name: "Lee" });
    const path = `/admin/attendees/${target}`;
    const money = `/admin/ledger/attendee/${target}`;
    await owner.submit(
      "/admin/settings/payment",
      { taxMode: "add_to_total", taxRate: "20" },
      "/admin/settings/tax",
    );
    const merge = async () => {
      const roster = await api.get(
        `/api/admin/listings/${listing.id}/attendees`,
      );
      const [source] = expectJson(roster, 200, Roster).attendees;
      const token = encodeURIComponent(source.ticket_token);
      const sent = await owner.submit(
        `${path}/actions?token=${token}`,
        {},
        `${path}/merge`,
      );
      expect((await followed(owner, sent)).html).toContain(
        `Merged ${source.name} into Lee`,
      );
    };
    return { merge, money, path, shop };
  };

  it("keeps the first and latest tax assessments for a charge on the incoming order", async () => {
    const { merge, money, shop } = await customers();
    const { api, listing, owner } = shop;
    await addBooking(api, listing, {
      adjustments: [{ amount: 500, description: "Delivery", taxable: true }],
      name: "Jo",
    });
    const ledger = await owner.get("/admin/ledger?view=dual");
    const link = findAllLinks(ledger).find(({ href }) =>
      href.startsWith("/admin/ledger/entries/"),
    );
    assertExists(link);
    const edit = link.href.split("?")[0];
    assertExists(edit);
    const change = async (amount: string) => {
      const sent = await owner.submit(edit, { amount });
      expect((await followed(owner, sent)).html).toContain(
        "Money change updated.",
      );
    };
    await change("6.00");
    await merge();
    const moved = await owner.get(edit);
    expect(boxText(moved.html, "amount")).toBe("6.00");
    expect(boxText(moved.html, "taxRevision")).toBe("1");
    await change("8.00");
    expect((await owner.get(money)).html).toContain(
      "Amount still owed: £21.60",
    );
    expect(boxText((await owner.get(edit)).html, "taxRevision")).toBe("2");
  });

  it("refunds the transferred card order and closes its tax assessment", async () => {
    const { merge, money, path, shop } = await customers();
    const { fake, owner } = shop;
    const checkout = await checkOut(shop);
    expect(checkout.amountTotal).toBe(2400);
    expect((await deliverPayment(shop, checkout)).status).toBe(200);
    await merge();
    const choices = async () => (await owner.get(`${money}/add`)).html;
    expect(await choices()).toContain("Tax at 20.00%, as on the order made");
    const refund = await owner.submit(`${path}/refund`, {
      confirmIdentifier: "Lee",
    });
    expect(refund.location).toContain(`${path}/actions`);
    expect(fake.refunds).toEqual([
      { amount: 2400, paymentIntent: checkout.paymentIntent },
    ]);
    expect(await choices()).not.toContain("Tax on this amount");
    const statement = await owner.get(money);
    expect(statement.html).toContain("Tax refunded");
    expect(statement.html).toContain("Amount still owed: £0");
  });
});

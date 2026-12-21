import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  addBooking,
  addGroup,
  addListing,
  openShop,
} from "#test/blackbox/seed.ts";
import { seedModifier } from "#test/blackbox/shop-subjects.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { checkAdminPage } from "./shop.ts";

const workshopOrder = async () => {
  const { api, app } = await openShop();
  const group = await addGroup(api, "Craft week");
  const listing = await addListing(api, {
    group_ids: [group],
    max_attendees: 8,
    name: "Clay workshop",
    unit_price: 2500,
  });
  const buyer = await addBooking(api, listing, {
    name: "Bill Potter",
    payments: [{ amount: 900 }],
  });
  return { api, app, buyer, check: checkAdminPage(app), group, listing };
};

describeWithEnv("Ledger reads", { db: true, triggers: true }, () => {
  it("names all visible accounts but counts only the selected group's sales", async () => {
    const { api, app, buyer, check, group, listing } = await workshopOrder();
    const modifier = await seedModifier(app, "Glaze charge");
    await app.submit(`/admin/ledger/modifier/${modifier}/add`, {
      amount: "3.50",
      entryType: "manual_modifier_income",
      occurredAt: "2026-06-22T12:00",
      returnUrl: "/admin/ledger",
    });
    const customer = `<a href="/admin/attendees/${buyer}">Bill Potter</a>`;
    await check(
      "/admin/ledger?view=dual",
      4,
      customer,
      `<a href="/admin/listing/${listing.id}">Clay workshop</a>`,
      `<a href="/admin/modifiers/${modifier}">Glaze charge</a>`,
      "Customer balances due",
    );
    const selected = await check(
      `/admin/ledger?group=${group}&view=dual`,
      4,
      customer,
      "<h2>Craft week</h2>",
      "+£25",
    );
    expect(selected).not.toContain("Glaze charge");
    const empty = await addGroup(api, "Other week");
    const page = await check(
      `/admin/ledger?group=${empty}`,
      3,
      "<h2>Other week</h2>",
      "No money changes yet.",
    );
    expect(page).not.toContain("Bill Potter");
  });

  it("keeps the part-paid statement but hides the invoice link once billed", async () => {
    const { app, buyer, check } = await workshopOrder();
    const path = `/admin/attendees/${buyer}/ledger`;
    const invoice = `/admin/invoices/new?attendee=${buyer}`;
    await app.submit(`/admin/attendee/${buyer}/note`, {
      note: "Send a paper copy",
    });
    const statement = () =>
      check(
        path,
        4,
        "Clay workshop",
        "Send a paper copy",
        "Full order price:</strong> £25",
        "Paid so far:</strong> £9",
        "Balance outstanding:</strong> £16",
        "<th>Other side</th>",
      );
    const issueInvoice = async () => {
      const preview = await app.submit(invoice, {}, "/admin/invoices/preview");
      const created = await app.submitPage(preview, "/admin/invoices/new", {});
      expect(created.status).toBe(302);
    };
    expect(await statement()).toContain(invoice);
    await issueInvoice();
    expect(await statement()).not.toContain(invoice);

    const detail = "/admin/invoices/1";
    await check(
      detail,
      2,
      "Bill Potter (buyer@example.com)",
      "£16",
      "Cancel invoice",
    );
    expect((await app.submit(detail, {}, `${detail}/cancel`)).status).toBe(302);
    await issueInvoice();

    const list = await check(
      "/admin/invoices",
      2,
      "Cancelled",
      'href="/admin/invoices/2"',
      `href="${detail}"`,
    );
    expect(list.match(/Bill Potter/g)).toHaveLength(2);
    expect(list).not.toContain("buyer@example.com");
    expect(list).not.toContain("/invoice/");
    const cancelled = await check(
      detail,
      2,
      "Cancelled",
      "Bill Potter (buyer@example.com)",
    );
    expect(cancelled).not.toContain("Cancel invoice");
  });
});

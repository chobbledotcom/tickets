import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { expectApiDeleteOk } from "#test/blackbox/api.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import {
  addBooking,
  addGroup,
  addListing,
  openShop,
} from "#test/blackbox/seed.ts";
import { followTo, idFromRedirect } from "#test/blackbox/settings.ts";
import { seedModifier } from "#test/blackbox/shop-subjects.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { postModifierLeg } from "#test-utils/ledger.ts";
import { measureWarmRequest } from "#test-utils/record-queries.ts";
import {
  createTestEditorSession,
  createTestManagerSession,
} from "#test-utils/session.ts";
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

const workshopWithTools = async () => {
  const order = await workshopOrder();
  const modifierId = await seedModifier(order.app, "Clay tools");
  await postModifierLeg({ attendeeId: order.buyer, delta: 200, modifierId });
  return { ...order, modifier: `/admin/modifiers/${modifierId}` };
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
      3,
      customer,
      `<a href="/admin/listing/${listing.id}">Clay workshop</a>`,
      `<a href="/admin/modifiers/${modifier}">Glaze charge</a>`,
      "Customer balances due",
    );
    const costs = await check(
      "/admin/ledger?scope=business_cost",
      2,
      "No money changes yet.",
      "Clay workshop",
      "Craft week",
    );
    expect(costs).not.toContain("Bill Potter");
    const selected = await check(
      `/admin/ledger?group=${group}&view=dual`,
      3,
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

  it("shows managers the amounts but only offers corrections to owners", async () => {
    const { app, listing, modifier } = await workshopWithTools();
    const manager = createApp(inProcess, await createTestManagerSession());
    const item = `/admin/listing/${listing.id}`;
    const breakdown = `href="${item}#income-ledger"`;
    const edit = await manager.get(`${item}/edit`);
    expectIncludesAll(edit.html, [
      "Current income</strong> £25",
      "Running totals",
      breakdown,
    ]);
    expect(edit.html).not.toContain(`${item}/income`);
    expect((await manager.get(item)).html).toContain('id="income-ledger"');
    const rule = await manager.get(`${modifier}/edit`);
    expect(rule.html).toContain("Current revenue</strong> £2");
    expect(rule.html).not.toContain(`${modifier}/revenue`);

    const { cookie } = await createTestEditorSession();
    const editor = createApp(inProcess, cookie);
    const content = await editor.get(`${item}/edit`);
    expect(content.html).toContain("Clay workshop");
    expect(content.html).not.toContain("Current income");
    expect(content.html).not.toContain(breakdown);

    const owner = await app.get(`${item}/edit`);
    expectIncludesAll(owner.html, [`action="${item}/income"`, breakdown]);
    const pricing = await app.get(`${modifier}/edit`);
    expect(pricing.html).toContain(`action="${modifier}/revenue"`);
  });

  it("links both sides of a modifier charge and adds it to the balance", async () => {
    const { buyer, check, modifier } = await workshopWithTools();
    const customer = `/admin/attendees/${buyer}`;
    await check(`${modifier}/edit`, 4, `<a href="${customer}">Bill Potter</a>`);
    const statement = await check(
      `${customer}/ledger`,
      3,
      `<a href="${modifier}">Clay tools</a>`,
      "Clay workshop",
    );
    expect(statement).toContain("Balance outstanding:</strong> £18");
    await check(
      `/admin/ledger/attendee/${buyer}`,
      2,
      `<a href="${modifier}">Clay tools</a>`,
      "Clay workshop",
    );
  });

  it("keeps the original sale after a move and drops its link after deletion", async () => {
    const { api, buyer, check, listing } = await workshopOrder();
    const other = await addListing(api, { max_attendees: 8, name: "Drawing" });
    const moved = await api.put(`/api/admin/attendees/${buyer}`, {
      lines: [{ listingId: other.id, quantity: 1 }],
    });
    expect(moved.status).toBe(200);
    const path = `/admin/attendees/${buyer}/ledger`;
    const href = `href="/admin/listing/${listing.id}"`;
    await check(path, 3, `<a ${href}>Clay workshop</a>`, "Bill Potter");
    await expectApiDeleteOk(
      api,
      `/api/admin/listings/${listing.id}`,
      "Clay workshop",
    );
    const deleted = await check(path, 3, `Listing #${listing.id}`);
    expect(deleted).not.toContain(href);
  });

  it("previews the part-paid order in two reads and rechecks it on create", async () => {
    const { app, buyer } = await workshopOrder();
    const path = "/admin/invoices/new";
    const form = await app.get(`${path}?attendee=${buyer}`);
    const preview = () => app.submitPage(form, "/admin/invoices/preview");
    const { calls, result } = await measureWarmRequest(preview, preview);
    expect(result.status).toBe(200);
    expectIncludesAll(result.html, [
      "<h1>Invoice 1</h1>",
      "Bill Potter",
      "buyer@example.com",
      "Clay workshop",
      "Total: £25",
      "Paid: £9",
      "Amount due: £16",
    ]);
    expect(calls).toBeLessThanOrEqual(2);

    const created = await app.submitPage(result, path);
    expect(idFromRedirect(created, "/admin/invoices")).toBe(1);
    await followTo(
      app,
      await app.submitPage(result, path),
      path,
      "This customer has a new invoice. Cancel that invoice before you create another one.",
      "error",
    );
  });

  it("keeps the part-paid statement but hides the invoice link once billed", async () => {
    const { app, buyer, check, listing } = await workshopOrder();
    const path = `/admin/attendees/${buyer}/ledger`;
    const invoice = `/admin/invoices/new?attendee=${buyer}`;
    await app.submit(`/admin/attendee/${buyer}/note`, {
      note: "Send a paper copy",
    });
    const statement = () =>
      check(
        path,
        3,
        `<a href="/admin/listing/${listing.id}">Clay workshop</a>`,
        `<a href="/admin/attendees/${buyer}">Bill Potter</a>`,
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

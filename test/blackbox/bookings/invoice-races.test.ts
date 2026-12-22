import { assertExists } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import type { App, Page } from "#test/blackbox/driver.ts";
import {
  addBooking,
  addListing,
  openShop,
  type SeededListing,
  type Shop,
} from "#test/blackbox/seed.ts";
import { followTo, idFromRedirect } from "#test/blackbox/settings.ts";
import { previewedBody } from "#test/features/admin/invoice-helpers.ts";
import { postAttendeePayment } from "#test/integration/server/ledger/helpers.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { installRecordingFetch } from "#test-utils/mocks.ts";
import { rawDbClient } from "#test-utils/raw-db.ts";
import { wrapDbClient } from "#test-utils/record-queries.ts";
import {
  findAllLinks,
  pageRegion,
  pageText,
} from "#test-utils/test-browser/parsing.ts";
import { checkOutBalance, deliverPayment, useCardShop } from "./card-shop.ts";
import { attendeeIds } from "./discos.ts";

const INVOICES = "/admin/invoices";
const NEW = `${INVOICES}/new`;
const RESEND = "https://api.resend.com/emails";
const WINNER = "# Kept for {{ customer.name }}";
const BUYER = { email: "buyer@example.com", name: "Lee Grant" };
const OTHER = { email: "jane@example.com", name: "Jane Green" };

const preview = (app: App, buyer: number, number?: number) =>
  app.submit(
    `${NEW}?attendee=${buyer}`,
    number === undefined ? {} : { number: String(number) },
    `${INVOICES}/preview`,
  );

/** Let the other request commit after the last draft read, before the insert. */
const submitLast = async (
  app: App,
  draft: Page,
  first: () => Promise<void>,
) => {
  const db = rawDbClient();
  const restore = wrapDbClient({
    batch: () => {},
    execute: async (statement) => {
      if (/^\s*INSERT INTO "?invoices"?\s*\(/i.test(statement.sql)) {
        // The other request can itself create an invoice.
        restore();
        await first();
      }
      return db.execute(statement);
    },
  });
  try {
    return await app.submitPage(draft, NEW, { body: "# Discard this invoice" });
  } finally {
    restore();
  }
};

interface Order extends Shop {
  buyer: number;
  listing: SeededListing;
}

const order = async (): Promise<Order> => {
  const { app, api } = await openShop();
  const listing = await addListing(api, {
    max_attendees: 10,
    name: "Printing workshop",
    unit_price: 1000,
  });
  const buyer = await addBooking(api, listing, BUYER);
  return { api, app, buyer, listing };
};

const loseRace = async (
  { api, app, buyer, listing }: Order,
  first: () => Promise<void>,
  winner?: { number: number; email: string; name: string; customer: number },
) => {
  const next =
    winner && winner.customer !== buyer
      ? buyer
      : await addBooking(api, listing, { name: "Lynn White" });
  await app.submit(
    "/admin/settings/emails",
    {
      emailApiKey: "test_email_key",
      emailFromAddress: "tickets@example.com",
      emailProvider: "resend",
    },
    "/admin/settings/email",
  );
  const draft = await preview(app, buyer, 1);
  expect(draft.html).toContain(
    "This invoice will be emailed to buyer@example.com when you create it.",
  );
  const mail = installRecordingFetch((url) =>
    url === RESEND ? new Response() : null,
  );
  try {
    const refused = await submitLast(app, draft, first);
    await followTo(
      app,
      refused,
      NEW,
      "This invoice is out of date. Check the order and preview the invoice again.",
      "error",
    );
  } finally {
    mail.restore();
  }
  const messages = mail.calls.filter(({ url }) => url === RESEND);
  const list = await app.get(INVOICES);
  const template = previewedBody((await preview(app, next)).html);
  if (!winner) {
    expect(list.html).toContain("No invoices yet.");
    expect(messages).toEqual([]);
    expect(template).toBe(previewedBody(draft.html));
    return;
  }
  const path = `${INVOICES}/${winner.number}`;
  const links = findAllLinks(list).filter(({ href }) =>
    /^\/admin\/invoices\/\d+$/.test(href),
  );
  expect(links.map(({ href }) => href)).toEqual([path]);
  expectIncludesAll((await app.get(path)).html, [
    `${winner.name} (${winner.email})`,
    `<h1>Kept for ${winner.name}</h1>`,
    "Cancel invoice",
  ]);
  expect(messages).toHaveLength(1);
  expect(messages[0]?.body).toMatchObject({
    subject: `Invoice ${winner.number}`,
    to: [winner.email],
  });
  expect(template).toBe(WINNER);
};

const expectBalance = async ({ app, buyer }: Order, amount: number) => {
  const ledger = await app.get(`/admin/attendees/${buyer}/ledger`);
  expect(ledger.html).toContain(
    `Balance outstanding:</strong> £${amount}</li>`,
  );
};

describeWithEnv("Invoice creation races", { db: true, triggers: true }, () => {
  const { open } = useCardShop();
  const balanceCheckout = async () => {
    const shop = await open();
    const checkout = await checkOutBalance(shop);
    const { api, owner: app, listing } = shop;
    const [buyer] = await attendeeIds(api, listing);
    assertExists(buyer, "The balance checkout has no customer");
    const purchase = { api, app, buyer, listing };
    const settle = async () => {
      expect((await deliverPayment(shop, checkout)).status).toBe(200);
      expect(shop.fake.refunds).toEqual([]);
    };
    return { purchase, settle };
  };

  it("refuses the invoice when the balance payment settles first", async () => {
    const { purchase, settle } = await balanceCheckout();
    await loseRace(purchase, settle);
    await expectBalance(purchase, 0);
  });

  it("marks the new invoice paid when the balance payment settles second", async () => {
    const { purchase, settle } = await balanceCheckout();
    const { app, buyer } = purchase;
    const created = await app.submitPage(await preview(app, buyer), NEW);
    const path = `${INVOICES}/${idFromRedirect(created, INVOICES)}`;
    expect((await app.get(path)).html).toContain("Cancel invoice");
    await settle();
    const paid = await app.get(path);
    const details = pageRegion(
      paid,
      "table.listing-details-table",
      "invoice summary",
    );
    expect(pageText(details)).toMatch(/\bPaid\b/);
    expect(paid.html).not.toContain("Cancel invoice");
    await expectBalance(purchase, 0);
  });

  it("refuses the previous amount when a partial payment leaves money due", async () => {
    const purchase = await order();
    await loseRace(purchase, () => postAttendeePayment(purchase.buyer, "3.00"));
    await expectBalance(purchase, 7);
  });

  it("refuses the invoice when the owner deletes the customer", async () => {
    const purchase = await order();
    const { app, buyer } = purchase;
    const path = `/admin/attendees/${buyer}`;
    await loseRace(purchase, async () => {
      const deleted = await app.submit(`${path}/delete`, {
        confirmIdentifier: BUYER.name,
      });
      expect(deleted.status).toBe(302);
    });
    expect((await app.get(path)).status).toBe(404);
  });

  it("refuses the old email address even when the amount stays the same", async () => {
    const purchase = await order();
    const { api, buyer, app } = purchase;
    const email = "new@example.com";
    await loseRace(purchase, async () => {
      const saved = await api.put(`/api/admin/attendees/${buyer}`, { email });
      expect(saved).toMatchObject({
        body: { attendee: { email, remaining_balance: 1000 } },
        status: 200,
      });
    });
    expectIncludesAll((await preview(app, buyer)).html, [
      `This invoice will be emailed to ${email} when you create it.`,
      "Amount due: £10",
    ]);
  });

  for (const sameCustomer of [true, false]) {
    const conflict = sameCustomer
      ? "the same customer under another number"
      : "another customer under the same number";
    it(`keeps only the first invoice for ${conflict}`, async () => {
      const purchase = await order();
      const { api, app, buyer, listing } = purchase;
      const winner = sameCustomer
        ? { ...BUYER, customer: buyer, number: 2 }
        : {
            ...OTHER,
            customer: await addBooking(api, listing, OTHER),
            number: 1,
          };
      await loseRace(
        purchase,
        async () => {
          const ready = await preview(app, winner.customer, winner.number);
          const sent = await app.submitPage(ready, NEW, { body: WINNER });
          expect(idFromRedirect(sent, INVOICES)).toBe(winner.number);
        },
        winner,
      );
    });
  }
});

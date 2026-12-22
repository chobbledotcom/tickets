import { assertExists } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  type App,
  createApp,
  type Fields,
  type Page,
} from "#test/blackbox/driver.ts";
import {
  addBooking,
  addListing,
  createdId,
  openShop,
} from "#test/blackbox/seed.ts";
import { activityLog, boxText, followed } from "#test/blackbox/settings.ts";
import { expectRedirectWithFlash } from "#test-utils/assertions/redirect.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { laggingReplica, rawDbClient } from "#test-utils/raw-db.ts";
import { wrapDbClient } from "#test-utils/record-queries.ts";
import { findAllLinks, pageRegion } from "#test-utils/test-browser/parsing.ts";
import { checkAdminPage } from "./shop.ts";

const RETURN = "/admin/ledger?view=dual";
const BACK = `?return_url=${encodeURIComponent(RETURN)}`;
const STALE =
  "This money change is out of date. Check the latest amount and date, then try again.";
const ORIGINAL = { amount: "7.52", occurredAt: "2026-06-22T09:30" };
const CHARGE = { ...ORIGINAL, entryType: "manual_attendee_charge" };
const CONFIRM = { confirmIdentifier: "£7.52" };
const EDIT = { amount: "13.79" };
const CHANGES = [
  ["amount", { amount: "9.25" }],
  ["time", { occurredAt: "2026-06-22T09:31" }],
] as const;

interface Entry {
  app: App;
  href: string;
  id: string;
  path: string;
}

const expectSave = (sent: Page, verb: string) =>
  expectRedirectWithFlash(
    RETURN,
    `Money change ${verb}.`,
  )(new Response(null, sent));

const customer = async (taxMode = "none") => {
  const { app, api } = await openShop();
  if (taxMode !== "none") {
    await app.submit(
      "/admin/settings/payment",
      { taxMode, taxRate: "20" },
      "/admin/settings/tax",
    );
  }
  const listing = await addListing(api, {
    max_attendees: 10,
    name: "Pottery class",
    unit_price: 1200,
  });
  const buyer = await createdId(api, "/api/admin/attendees", "attendee", {
    lines: [{ listingId: listing.id, quantity: 1 }],
    name: "Ava Stone",
    ticketToken: "ava-ticket",
  });
  return { add: `/admin/ledger/attendee/${buyer}/add`, api, app, buyer };
};

const addCharge = async (
  { app, add }: { app: App; add: string },
  fields: Fields = {},
  previous?: string,
): Promise<Entry> => {
  const sent = await app.submit(add + BACK, { ...CHARGE, ...fields }, add);
  expectSave(sent, "added");
  const link = findAllLinks(await app.get(RETURN)).find(
    ({ href }) =>
      href.startsWith("/admin/ledger/entries/") && href !== previous,
  );
  assertExists(link, "The extra amount needs an edit link.");
  const id = link.href.match(/^\/admin\/ledger\/entries\/(\d+)\/edit\?/)?.[1];
  assertExists(id);
  const path = `/admin/ledger/entries/${id}`;
  expect(link.href).toBe(`${path}/edit${BACK}`);
  return { app, href: link.href, id, path };
};

const orderFrom = (html: string) => {
  const option = pageRegion(
    html,
    'select[name="taxOrder"] option:not([value=""])',
    "tax order",
  );
  const taxOrder = option.getAttribute("value");
  assertExists(taxOrder);
  return taxOrder;
};

const taxedEntry = async (mode = "add_to_total", amount = ORIGINAL.amount) => {
  const order = await customer(mode);
  const taxOrder = orderFrom((await order.app.get(order.add)).html);
  const entry = await addCharge(order, { amount, taxOrder });
  const balances = async (owed: string, vat: string) => {
    const customerPage = await entry.app.get(
      `/admin/ledger/attendee/${order.buyer}`,
    );
    expect(customerPage.html).toContain(`Amount still owed: £${owed}`);
    const tax = await entry.app.get("/admin/ledger/tax/vat");
    expect(tax.html).toContain(`Balance: £${vat}`);
  };
  return { balances, entry };
};

const expectActivity = async ({ app, id }: Entry, ...changes: string[]) => {
  const log = await activityLog(app);
  expect(log).toContain("Manual ledger entry added");
  expect(log.match(/Ledger entry #\d+ (?:updated|deleted)/g) ?? []).toEqual(
    changes.map((verb) => `Ledger entry #${id} ${verb}`),
  );
};

const expectEntry = (latest: Page, kept: typeof ORIGINAL) => {
  expect(latest.status).toBe(200);
  expect(boxText(latest.html, "returnUrl")).toBe(RETURN);
  expect(boxText(latest.html, "amount")).toBe(kept.amount);
  expect(boxText(latest.html, "occurredAt")).toBe(kept.occurredAt);
};

const expectRefusal = async (
  { app, href }: Entry,
  sent: Page,
  kept: typeof ORIGINAL,
) => {
  expectRedirectWithFlash(href, STALE, false)(new Response(null, sent));
  const latest = await followed(app, sent);
  expect(latest.html).toContain(STALE);
  expectEntry(latest, kept);
};

/** Let another owner tab commit after the POST reads the entry, before it writes. */
const submitLast = async (
  first: () => Promise<void>,
  last: () => Promise<Page>,
) => {
  const db = rawDbClient();
  const restore = wrapDbClient({
    batch: () => {},
    execute: () => null,
    takeBatch: async (statements, mode) => {
      const writesEntry = statements.some(({ sql }) =>
        /^\s*(?:(?:UPDATE|DELETE FROM)\s+"?transfers"?\s|INSERT INTO "?booking_tax_assessments"?\b)/i.test(
          sql,
        ),
      );
      if (writesEntry) {
        restore();
        await first();
      }
      return db.batch(statements, mode);
    },
  });
  try {
    return await last();
  } finally {
    restore();
  }
};

const twoTabs = async (entry: Entry) => {
  const { app, href, path } = entry;
  const other = createApp(app.target, app.cookieHeader());
  const old = await app.get(href);
  const current = await other.get(href);
  const saveFirst = async (change: Fields | null) => {
    const action = change === null ? "delete" : "edit";
    const sent = await other.submitPage(
      current,
      `${path}/${action}`,
      change ?? CONFIRM,
    );
    expectSave(sent, change === null ? "deleted" : "updated");
  };
  return { old, saveFirst };
};

describeWithEnv("Customer money changes", { db: true, triggers: true }, () => {
  it("offers the order's tax in two reads and opens its charge in three", async () => {
    const order = await customer("add_to_total");
    const { app, add, buyer } = order;
    const check = checkAdminPage(app);
    const back = `name="returnUrl" type="hidden" value="${RETURN}"`;
    const form = await check(
      add + BACK,
      2,
      "Add money change",
      "Ava Stone",
      "Extra amount this customer needs to pay",
      "Tax at 20.00%, as on the order made",
      back,
    );
    const entry = await addCharge(order, { taxOrder: orderFrom(form) });
    const { href } = entry;
    await check(
      href,
      3,
      "Edit money change",
      `<a href="/admin/attendees/${buyer}">Ava Stone</a>`,
      "This charge carries tax.",
      'name="taxRevision" type="hidden" value="1"',
      'value="7.52"',
      `value="${ORIGINAL.occurredAt}"`,
      back,
    );
    const edit = `${entry.path}/edit`;
    const fields = { ...EDIT, entryRevision: null };
    await expectRefusal(entry, await app.submit(href, fields, edit), ORIGINAL);
    expectSave(await app.submit(href, EDIT, edit), "updated");
    const latest = await app.get(href);
    expectEntry(latest, { ...ORIGINAL, ...EDIT });
    expect(boxText(latest.html, "taxRevision")).toBe("2");
  });

  it("refuses a second tax change after the POST read", async () => {
    const { entry, balances } = await taxedEntry();
    const { app, path } = entry;
    const { old, saveFirst } = await twoTabs(entry);
    const sent = await submitLast(
      () => saveFirst(EDIT),
      () => app.submitPage(old, `${path}/edit`, { amount: "8.00" }),
    );
    await expectRefusal(entry, sent, { ...ORIGINAL, ...EDIT });
    await balances("30.95", "5.16");
    await expectActivity(entry, "updated");
  });

  it("opens an ordinary extra amount in three reads and refuses missing, invalid and other entries' revisions", async () => {
    const order = await customer();
    const entry = await addCharge(order);
    const { app, href, path } = entry;
    const html = await checkAdminPage(app)(
      href,
      3,
      "Extra amount now owed by",
      "Ava Stone",
      'name="entryRevision" type="hidden"',
      'value="7.52"',
    );
    expect(html).not.toContain('name="taxRevision"');
    const other = await addCharge(order, {}, href);
    const foreign = boxText((await app.get(other.href)).html, "entryRevision");
    const page = await app.get(href);
    for (const entryRevision of [null, "broken", foreign]) {
      const edit = await app.submitPage(page, `${path}/edit`, {
        ...EDIT,
        entryRevision,
      });
      await expectRefusal(entry, edit, ORIGINAL);
      const deleted = await app.submitPage(page, `${path}/delete`, {
        ...CONFIRM,
        entryRevision,
      });
      await expectRefusal(entry, deleted, ORIGINAL);
    }
    await expectActivity(entry);
  });

  for (const [field, change] of [
    ...CHANGES,
    ["millisecond", { occurredAt: "2026-06-22T09:30:00.001" }],
  ] as const) {
    it(`refuses an old edit and delete after only the ${field} changes`, async () => {
      const entry = await addCharge(await customer());
      using _lag = laggingReplica();
      const { old, saveFirst } = await twoTabs(entry);
      const { app, path } = entry;
      await saveFirst(change);
      const kept =
        field === "millisecond" ? ORIGINAL : { ...ORIGINAL, ...change };
      const edit = await app.submitPage(old, `${path}/edit`, EDIT);
      await expectRefusal(entry, edit, kept);
      const deleted = await app.submitPage(old, `${path}/delete`, CONFIRM);
      await expectRefusal(entry, deleted, kept);
      await expectActivity(entry, "updated");
    });
  }

  for (const entryType of [
    "manual_attendee_charge",
    "manual_attendee_payment",
  ]) {
    it(`refuses an old ${entryType} form after a customer merge moves the account`, async () => {
      const order = await customer();
      const { api, app } = order;
      const entry = await addCharge(order, { entryType });
      const old = await app.get(entry.href);
      const other = await addListing(api, { max_attendees: 5, name: "Talk" });
      const target = await addBooking(api, other, { name: "Lee" });
      const root = `/admin/attendees/${target}`;
      const merged = await app.submit(
        `${root}/actions?token=ava-ticket`,
        {},
        `${root}/merge`,
      );
      expect((await followed(app, merged)).html).toContain(
        "Merged Ava Stone into Lee",
      );
      const edit = await app.submitPage(old, `${entry.path}/edit`, EDIT);
      await expectRefusal(entry, edit, ORIGINAL);
      const remove = await app.submitPage(old, `${entry.path}/delete`, CONFIRM);
      await expectRefusal(entry, remove, ORIGINAL);
      await expectActivity(entry);
    });
  }

  it("requires both revisions and confirms the full price before it clears a tax-inclusive charge", async () => {
    const { entry, balances } = await taxedEntry(
      "calculate_from_total",
      "12.00",
    );
    const { app, href, path } = entry;
    const page = await app.get(href);
    const remove = (fields: Fields) =>
      app.submitPage(page, `${path}/delete`, {
        confirmIdentifier: "£12",
        ...fields,
      });
    const refused = async (fields: Fields, message: string) => {
      const sent = await remove(fields);
      expectRedirectWithFlash(href, message, false)(new Response(null, sent));
    };
    await refused({ entryRevision: null }, STALE);
    await refused(
      { taxRevision: null },
      "This order's tax changed after you opened this page. Check the amount, then try again.",
    );
    await refused(
      { confirmIdentifier: "£10" },
      "Amount does not match. Type the exact amount to confirm deletion.",
    );
    await balances("24", "4");
    expectSave(await remove({}), "deleted");
    await balances("12", "2");
    const latest = await app.get(href);
    expectEntry(latest, { ...ORIGINAL, amount: "0.00" });
    expect(boxText(latest.html, "taxRevision")).toBe("2");
    await refused(
      {},
      "This order's tax changed after you opened this page. Check the amount, then try again.",
    );
    await expectActivity(entry, "deleted");
  });

  for (const [action, fields] of [
    ["edit", EDIT],
    ["delete", CONFIRM],
  ] as const) {
    for (const timing of ["before", "during"]) {
      it(`refuses a taxed ${action} after a date correction ${timing} the request`, async () => {
        const { entry, balances } = await taxedEntry();
        const { old, saveFirst } = await twoTabs(entry);
        const { app, path, href } = entry;
        const kept = { ...ORIGINAL, occurredAt: "2026-06-23T10:15" };
        const correctDate = () => saveFirst(kept);
        const submit = () => app.submitPage(old, `${path}/${action}`, fields);
        if (timing === "before") await correctDate();
        const lost =
          timing === "before"
            ? await submit()
            : await submitLast(correctDate, submit);
        await expectRefusal(entry, lost, kept);
        expect(boxText((await app.get(href)).html, "taxRevision")).toBe("1");
        await balances("23.42", "3.90");
        await expectActivity(entry, "updated");
      });
    }

    for (const [field, change] of [...CHANGES, ["deletion", null]] as const) {
      it(`refuses the ${action} if the ${field} wins after the POST read`, async () => {
        const entry = await addCharge(await customer());
        const { old, saveFirst } = await twoTabs(entry);
        const { app, path } = entry;
        const submit = () => app.submitPage(old, `${path}/${action}`, fields);
        const lost = await submitLast(() => saveFirst(change), submit);
        expectRedirectWithFlash(RETURN, STALE, false)(new Response(null, lost));
        const latest = await app.get(entry.href);
        if (change === null) {
          expect(latest.status).toBe(404);
          expect((await submit()).status).toBe(404);
          await expectActivity(entry, "deleted");
        } else {
          expectEntry(latest, { ...ORIGINAL, ...change });
          await expectActivity(entry, "updated");
        }
      });
    }
  }
});

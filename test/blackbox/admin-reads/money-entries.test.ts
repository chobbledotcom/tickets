import { assertExists } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  type App,
  createApp,
  type Fields,
  type Page,
} from "#test/blackbox/driver.ts";
import { addBooking, addListing, openShop } from "#test/blackbox/seed.ts";
import { activityLog, boxText, followed } from "#test/blackbox/settings.ts";
import { expectRedirectWithFlash } from "#test-utils/assertions/redirect.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { rawDbClient } from "#test-utils/raw-db.ts";
import { wrapDbClient } from "#test-utils/record-queries.ts";
import { findAllLinks, pageRegion } from "#test-utils/test-browser/parsing.ts";
import { checkAdminPage } from "./shop.ts";

const RETURN = "/admin/ledger?view=dual";
const BACK = `?return_url=${encodeURIComponent(RETURN)}`;
const STALE =
  "This money change is out of date. Check the latest entry and try again.";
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

const customer = async (withTax = false) => {
  const { app, api } = await openShop();
  if (withTax) {
    await app.submit(
      "/admin/settings/payment",
      { taxMode: "add_to_total", taxRate: "20" },
      "/admin/settings/tax",
    );
  }
  const listing = await addListing(api, {
    max_attendees: 10,
    name: "Pottery class",
    unit_price: 1200,
  });
  const buyer = await addBooking(api, listing, { name: "Ava Stone" });
  return { add: `/admin/ledger/attendee/${buyer}/add`, app, buyer };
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
        /^\s*(?:UPDATE|DELETE FROM)\s+"?transfers"?\s/i.test(sql),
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

const twoTabs = async () => {
  const entry = await addCharge(await customer());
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
  return { entry, old, saveFirst };
};

describeWithEnv("Customer money changes", { db: true, triggers: true }, () => {
  it("offers the order's tax in two reads and opens its charge in three", async () => {
    const order = await customer(true);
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
    const option = pageRegion(
      form,
      'select[name="taxOrder"] option:not([value=""])',
      "tax order",
    );
    const taxOrder = option.getAttribute("value");
    assertExists(taxOrder);
    const { href } = await addCharge(order, { taxOrder });
    const html = await check(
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
    expect(html).not.toContain('name="entryRevision"');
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
      const { entry, old, saveFirst } = await twoTabs();
      const { app, path } = entry;
      await saveFirst(change);
      const kept =
        field === "millisecond" ? ORIGINAL : { ...ORIGINAL, ...change };
      const edit = await app.submitPage(old, `${path}/edit`, EDIT);
      await expectRefusal(entry, edit, kept);
      const deleted = await app.submitPage(old, `${path}/delete`, {
        confirmIdentifier: `£${kept.amount}`,
      });
      await expectRefusal(entry, deleted, kept);
      await expectActivity(entry, "updated");
    });
  }

  for (const [action, fields] of [
    ["edit", EDIT],
    ["delete", CONFIRM],
  ] as const) {
    for (const [field, change] of [...CHANGES, ["deletion", null]] as const) {
      it(`refuses the ${action} if the ${field} wins after the POST read`, async () => {
        const { entry, old, saveFirst } = await twoTabs();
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

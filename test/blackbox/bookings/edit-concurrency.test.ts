import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { t } from "#i18n";
import { VALID_DAY_NAMES } from "#shared/day-names.ts";
import { requireValue } from "#shared/required-value.ts";
import type { App, Page } from "#test/blackbox/driver.ts";
import { selectedValue } from "#test/blackbox/record-pages.ts";
import { addBooking, addListing } from "#test/blackbox/seed.ts";
import { boxText, openBareApiShop } from "#test/blackbox/settings.ts";
import { SAT, SUN } from "#test/blackbox/stock/allocations/helpers.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withConcurrentAttendeeLineDrift } from "#test-utils/db-fault.ts";

const editLineIndexFor = (html: string, listingId: number): string => {
  const match = html.match(
    new RegExp(
      `name="lineListing(\\d+)"[^>]*value="${listingId}"|value="${listingId}"[^>]*name="lineListing(\\d+)"`,
    ),
  );
  return requireValue(
    match?.[1] ?? match?.[2],
    `Expected lineListing input for listing ${listingId}`,
  );
};

const qtyOf = (html: string, listingId: number): string =>
  boxText(html, `qty${editLineIndexFor(html, listingId)}`);

const submitEdits = (
  app: App,
  page: Page,
  orderPath: string,
  edits: readonly (readonly [number, string])[],
  extra: Record<string, string> = {},
) =>
  app.submitPage(page, orderPath, {
    ...Object.fromEntries(
      edits.map(([listingId, qty]) => [
        `qty${editLineIndexFor(page.html, listingId)}`,
        qty,
      ]),
    ),
    ...extra,
  });

describeWithEnv("blackbox > attendee edit concurrency", { db: true }, () => {
  it("keeps the original review through a name error, for both a no-op and a deliberate change", async () => {
    const { api, app } = await openBareApiShop();
    const listing = await addListing(api, {
      max_attendees: 10,
      max_quantity: 5,
      name: "Art Class",
    });
    const id = await addBooking(api, listing, { name: "Bob", quantity: 1 });
    const path = `/admin/attendees/${id}`;
    const edit = () => app.get(`${path}/edit`);
    const old = await edit();
    expect(
      (await submitEdits(app, await edit(), path, [[listing.id, "2"]])).status,
    ).toBe(302);

    const refused = await app.submitPage(old, path, { name: "   " });
    expect(refused.html).toContain(t("error.name_required"));
    expect(qtyOf(refused.html, listing.id)).toBe("1");
    expect(
      (await app.submitPage(refused, path, { name: "Robert" })).status,
    ).toBe(302);
    const saved = await edit();
    expect(boxText(saved.html, "name")).toBe("Robert");
    expect(qtyOf(saved.html, listing.id)).toBe("2");

    const proposal = await submitEdits(app, old, path, [[listing.id, "3"]], {
      name: " ",
    });
    expect(proposal.html).toContain(t("error.name_required"));
    const conflict = await app.submitPage(proposal, path, { name: "Bobby" });
    expect(conflict.status).toBe(409);
    expect(conflict.html).toContain(
      t("attendee_form.line_changed_quantity", { current: 2, reviewed: 1 }),
    );
    expect(qtyOf(conflict.html, listing.id)).toBe("3");
    expect(qtyOf((await edit()).html, listing.id)).toBe("2");
  });

  it("protects concurrent quantity edits, no-ops, and removals with Warehouse off", async () => {
    const { api, app } = await openBareApiShop();
    const listingA = await addListing(api, {
      max_attendees: 20,
      max_quantity: 10,
      name: "Marquee A",
    });
    const listingB = await addListing(api, {
      max_attendees: 20,
      max_quantity: 10,
      name: "Bench B",
    });
    const attendeeId = await addBooking(api, listingA, {
      name: "Two Staff Customer",
      quantity: 1,
    });
    const orderPath = `/admin/attendees/${attendeeId}`;
    const editUrl = `${orderPath}/edit`;

    const initialEdit = await app.get(editUrl);
    expect(
      (await submitEdits(app, initialEdit, orderPath, [[listingB.id, "1"]]))
        .status,
    ).toBe(302);

    // Both staff open Edit (A=1, B=1). Staff 1 changes A 1 -> 2.
    const staffOne = await app.get(editUrl);
    const staffTwo = await app.get(editUrl);
    expect(
      (await submitEdits(app, staffOne, orderPath, [[listingA.id, "2"]]))
        .status,
    ).toBe(302);

    // Staff 2 edits A 1 -> 3: refused (409), shows current 2, retains proposed 3.
    const conflict = await submitEdits(app, staffTwo, orderPath, [
      [listingA.id, "3"],
    ]);
    expect(conflict.status).toBe(409);
    expect(conflict.html).toContain(t("error.booking_changed"));
    expect(conflict.html).toContain("2");
    expect(qtyOf(conflict.html, listingA.id)).toBe("3");
    expect(qtyOf((await app.get(editUrl)).html, listingA.id)).toBe("2");

    // Staff 2 confirms after review and saves 3.
    expect((await app.submitPage(conflict, orderPath, {})).status).toBe(302);
    expect(qtyOf((await app.get(editUrl)).html, listingA.id)).toBe("3");

    // Unrelated no-op: Staff 1 edits B (1 -> 4); Staff 2 edits ONLY A (3 -> 5).
    const tab1 = await app.get(editUrl);
    const tab2 = await app.get(editUrl);
    expect(
      (await submitEdits(app, tab1, orderPath, [[listingB.id, "4"]])).status,
    ).toBe(302);
    expect(
      (await submitEdits(app, tab2, orderPath, [[listingA.id, "5"]])).status,
    ).toBe(302);
    const afterNoOp = await app.get(editUrl);
    expect(qtyOf(afterNoOp.html, listingA.id)).toBe("5");
    expect(qtyOf(afterNoOp.html, listingB.id)).toBe("4");

    // Stale removal: Staff 1 edits B (4 -> 6); Staff 2 sets B=0 -> refused (409).
    const rem1 = await app.get(editUrl);
    const rem2 = await app.get(editUrl);
    expect(
      (await submitEdits(app, rem1, orderPath, [[listingB.id, "6"]])).status,
    ).toBe(302);
    const staleRemove = await submitEdits(app, rem2, orderPath, [
      [listingB.id, "0"],
    ]);
    expect(staleRemove.status).toBe(409);
    expect(qtyOf((await app.get(editUrl)).html, listingB.id)).toBe("6");

    // Mid-transaction drift after preflight: write guard aborts and returns 409.
    const racedView = await app.get(editUrl);
    const raced = await withConcurrentAttendeeLineDrift(attendeeId, () =>
      submitEdits(app, racedView, orderPath, [[listingA.id, "7"]]),
    );
    expect(raced.status).toBe(409);
    expect(raced.html).toContain(t("error.booking_changed"));
    expect(qtyOf((await app.get(editUrl)).html, listingA.id)).toBe("5");
  });

  it("reconciles concurrent daily date shifts, additions, and removals", async () => {
    const dailyFields = {
      bookable_days: VALID_DAY_NAMES,
      customisable_days: true,
      day_prices: { 1: 0, 2: 0, 3: 0 },
      duration_days: 3,
      listing_type: "daily",
      max_attendees: 20,
      max_quantity: 10,
      maximum_days_after: 365,
      minimum_days_before: 0,
    };
    const { api, app } = await openBareApiShop();
    const makeDaily = (name: string) =>
      addListing(api, { ...dailyFields, name });
    const d1 = await makeDaily("Daily Rig 1");
    const d2 = await makeDaily("Daily Rig 2");
    const s1 = await addListing(api, {
      max_attendees: 20,
      max_quantity: 10,
      name: "Std Lamp 1",
    });
    const s2 = await addListing(api, {
      max_attendees: 20,
      max_quantity: 10,
      name: "Std Lamp 2",
    });
    const attendeeId = await addBooking(api, s1, {
      name: "Concurrent Daily",
      quantity: 1,
    });
    const orderPath = `/admin/attendees/${attendeeId}`;
    const editUrl = `${orderPath}/edit`;

    // Add D1 on Saturday, cleanly remove S1 (non-drifted remove), then re-add S1.
    const p0 = await app.get(editUrl);
    expect(
      (
        await submitEdits(app, p0, orderPath, [[d1.id, "1"]], {
          startDate: SAT,
        })
      ).status,
    ).toBe(302);
    const original = await app.get(editUrl);
    for (const qty of ["0", "1"]) {
      const page = await app.get(editUrl);
      expect(
        (await submitEdits(app, page, orderPath, [[s1.id, qty]])).status,
      ).toBe(302);
    }
    const pending = await submitEdits(
      app,
      original,
      orderPath,
      [[s1.id, "3"]],
      { name: "   " },
    );
    expect(pending.html).toContain(t("error.name_required"));
    const retried = await app.submitPage(pending, orderPath, { name: "Retry" });
    expect(retried.status).toBe(409);
    expect(retried.html).toContain(
      t("attendee_form.line_replaced", { current: 1 }),
    );
    for (const quantity of ["0", "3"]) {
      const conflict = await submitEdits(app, original, orderPath, [
        [s1.id, quantity],
      ]);
      expect(conflict.status).toBe(409);
      expect(conflict.html).toContain(
        t("attendee_form.line_replaced", { current: 1 }),
      );
      expect(qtyOf(conflict.html, s1.id)).toBe(quantity);
      expect(qtyOf((await app.get(editUrl)).html, s1.id)).toBe("1");
    }
    const incomplete = await app.submitPage(original, orderPath, {
      [`lineExpectedId${editLineIndexFor(original.html, s1.id)}`]: null,
    });
    expect(incomplete.status).toBe(409);
    const missingSlot = await app.submitPage(original, orderPath, {
      [`lineKey${editLineIndexFor(original.html, s1.id)}`]: null,
    });
    expect(missingSlot.status).toBe(409);
    expect(
      (
        await app.submitPage(original, orderPath, {
          name: "Same line untouched",
        })
      ).status,
    ).toBe(302);

    // Concurrent unseen addition: Staff 1 adds D2 while Staff 2 edits S1 -> both survive.
    const add1 = await app.get(editUrl);
    const add2 = await app.get(editUrl);
    expect(
      (await submitEdits(app, add1, orderPath, [[d2.id, "1"]])).status,
    ).toBe(302);
    expect(
      (await submitEdits(app, add2, orderPath, [[s1.id, "2"]])).status,
    ).toBe(302);
    const afterAdd = await app.get(editUrl);
    expect(qtyOf(afterAdd.html, d2.id)).toBe("1");
    expect(qtyOf(afterAdd.html, s1.id)).toBe("2");

    // Both add blank S2 concurrently -> second gets 409 with undated live conflict.
    const blank1 = await app.get(editUrl);
    const blank2 = await app.get(editUrl);
    expect(
      (await submitEdits(app, blank1, orderPath, [[s2.id, "1"]])).status,
    ).toBe(302);
    const blankConflict = await submitEdits(app, blank2, orderPath, [
      [s2.id, "2"],
    ]);
    expect(blankConflict.status).toBe(409);
    expect(qtyOf(blankConflict.html, s2.id)).toBe("2");

    // Concurrent removal: Staff 1 removes S2 while Staff 2 edits S2=3.
    const rm1 = await app.get(editUrl);
    const rm2 = await app.get(editUrl);
    expect(
      (await submitEdits(app, rm1, orderPath, [[s2.id, "0"]])).status,
    ).toBe(302);
    const rmConflict = await submitEdits(app, rm2, orderPath, [[s2.id, "3"]]);
    expect(rmConflict.status).toBe(409);
    expect(rmConflict.html).toContain(
      t("attendee_form.line_removed_elsewhere"),
    );
    expect(
      (await app.submitPage(rm2, orderPath, { name: "After removal" })).status,
    ).toBe(302);
    expect(qtyOf((await app.get(editUrl)).html, s2.id)).toBe("0");

    // Both tabs change the same standard line. Only the first extends the hire.
    const dur1 = await app.get(editUrl);
    const dur2 = await app.get(editUrl);
    expect(
      (
        await submitEdits(app, dur1, orderPath, [[s1.id, "3"]], {
          dayCount: "2",
        })
      ).status,
    ).toBe(302);
    const durConflict = await submitEdits(app, dur2, orderPath, [
      [d1.id, "3"],
      [s1.id, "4"],
      [s2.id, "1"],
    ]);
    expect(durConflict.status).toBe(409);
    expect(qtyOf(durConflict.html, d1.id)).toBe("3");
    expect(qtyOf(durConflict.html, s1.id)).toBe("4");
    expect(qtyOf(durConflict.html, s2.id)).toBe("1");
    const unrelated = await submitEdits(app, dur2, orderPath, [[s1.id, "5"]]);
    expect(unrelated.status).toBe(409);
    expect(selectedValue(unrelated, "dayCount")).toBe("2");
    expect((await app.submitPage(unrelated, orderPath, {})).status).toBe(302);
    const resolved = await app.get(editUrl);
    expect(qtyOf(resolved.html, s1.id)).toBe("5");
    expect(selectedValue(resolved, "dayCount")).toBe("2");

    const dateConflict = await app.submitPage(dur2, orderPath, {
      dayCount: "3",
    });
    expect(dateConflict.status).toBe(409);
    expect(selectedValue(dateConflict, "dayCount")).toBe("3");
    expect(qtyOf(dateConflict.html, s1.id)).toBe("5");
    expect(selectedValue(await app.get(editUrl), "dayCount")).toBe("2");

    // Concurrent startDate shift (SAT -> SUN changes keys): datesShifted refreshes range.
    const mv1 = await app.get(editUrl);
    const mv2 = await app.get(editUrl);
    expect(
      (await app.submitPage(mv1, orderPath, { startDate: SUN })).status,
    ).toBe(302);
    const mvConflict = await submitEdits(app, mv2, orderPath, [[d1.id, "5"]]);
    expect(mvConflict.status).toBe(409);
    expect(boxText(mvConflict.html, "startDate")).toBe(SUN);
    expect(qtyOf(mvConflict.html, d1.id)).toBe("5");

    // A direct POST omitting reviewed hidden fields falls back to live rows and drops omitted lines.
    const directView = await app.get(editUrl);
    const s1Idx = editLineIndexFor(directView.html, s1.id);
    const directRes = await app.postRaw(orderPath, {
      csrfToken: boxText(directView.html, "csrfToken"),
      dayCount: "2",
      [`lineKey${s1Idx}`]: boxText(directView.html, `lineKey${s1Idx}`),
      [`lineListing${s1Idx}`]: String(s1.id),
      name: "Concurrent Daily",
      [`qty${s1Idx}`]: "2",
      startDate: SUN,
    });
    expect(directRes.status).toBe(302);
    const afterDirect = await app.get(editUrl);
    expect(qtyOf(afterDirect.html, s1.id)).toBe("2");
    expect(qtyOf(afterDirect.html, d1.id)).toBe("0");
  });
});

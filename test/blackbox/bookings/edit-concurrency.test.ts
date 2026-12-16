import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { t } from "#i18n";
import { VALID_DAY_NAMES } from "#shared/day-names.ts";
import { requireValue } from "#shared/required-value.ts";
import type { App, Page } from "#test/blackbox/driver.ts";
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
    const { api, app } = await openBareApiShop();
    const makeDaily = (name: string) =>
      addListing(api, {
        bookable_days: VALID_DAY_NAMES,
        listing_type: "daily",
        max_attendees: 20,
        max_quantity: 10,
        maximum_days_after: 365,
        minimum_days_before: 0,
        name,
      });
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
    for (const qty of ["0", "1"]) {
      const page = await app.get(editUrl);
      expect(
        (await submitEdits(app, page, orderPath, [[s1.id, qty]])).status,
      ).toBe(302);
    }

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

    // Concurrent duration extension (same start_at, changed end_at) + clean S1/S2 edits.
    const dur1 = await app.get(editUrl);
    const dur2 = await app.get(editUrl);
    expect(
      (await app.submitPage(dur1, orderPath, { dayCount: "2" })).status,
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

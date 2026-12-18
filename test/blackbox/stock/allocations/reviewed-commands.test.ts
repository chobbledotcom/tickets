import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { t } from "#i18n";
import { requireValue } from "#shared/required-value.ts";
import { addListing, type SeededListing } from "#test/blackbox/seed.ts";
import { boxText, boxTicked, followTo } from "#test/blackbox/settings.ts";
import {
  hire,
  pressStock,
  SAT,
  SUN,
} from "#test/blackbox/stock/allocations/helpers.ts";
import { expectStockReplay } from "#test/blackbox/stock/allocations/replay.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const selectedOptionValue = (html: string, selectName: string): string => {
  const select = html.match(
    new RegExp(
      `<select\\b[^>]*name="${selectName}"[^>]*>([\\s\\S]*?)</select>`,
    ),
  );
  if (select === null) return "";
  const selected = select[1]?.match(
    /<option\b[^>]*\bselected\b[^>]*value="([^"]*)"|<option\b[^>]*value="([^"]*)"[^>]*\bselected\b/,
  );
  return selected?.[1] ?? selected?.[2] ?? "";
};

describeWithEnv(
  "blackbox > reviewed commands and concurrency",
  { db: true },
  () => {
    it("refuses a stale allocation form after dates or listing date shift and preserves safe choices", async () => {
      const room = await hire("Weekend Tent");
      const { app } = room;
      const cables = await room.bulk("CBL-REV", 6);
      const speaker = await room.unit("SPK-REV");
      const mic = await room.unit("MIC-REV");
      const alice = await room.book("Alice Reviewed", SAT);
      const bob = await room.book("Bob Sunday", SUN);
      const early = await room.book("Early Saturday", SAT);
      // Reserve speaker on Sunday for Bob so it is free on Saturday but NOT on Sunday.
      await room.reserve(bob, speaker);
      // Check out 2 cables on Saturday so Sunday picker sees onHand (4) < freeQuantity (6).
      await room.checkOut(early, cables, 2);

      const stockPath = `${alice.path}/stock`;
      const staffTwoView = await app.get(stockPath);
      expect(staffTwoView.status).toBe(200);
      // Form carries explicit reviewed intent and a key distinct from CSRF.
      const idempotencyKey = boxText(staffTwoView.html, "idempotencyKey");
      const csrfToken = boxText(staffTwoView.html, "csrfToken");
      expect(idempotencyKey.length).toBeGreaterThan(10);
      expect(idempotencyKey).not.toBe(csrfToken);
      expect(boxText(staffTwoView.html, "kind")).toBe("assign");
      expect(boxText(staffTwoView.html, "expectedStartDay")).toBe(SAT);
      expect(boxText(staffTwoView.html, "expectedEndDay")).toBe(SUN);

      // Staff 1 moves Alice from Saturday to Sunday on the Edit tab.
      const editPage = await app.get(`${alice.path}/edit`);
      const moved = await app.submitPage(editPage, alice.path, {
        startDate: SUN,
      });
      expect(moved.status).toBe(302);

      // Staff 2 submits their old Saturday form for 2 cables: refused with 409,
      // does NOT reserve Sunday, shows old vs current dates, and preserves safe SKU/qty/kit.
      const reserve = t("stock.allocation.reserve_action");
      const driftedCables = await pressStock(app, staffTwoView, reserve, {
        includeKit: "1",
        quantity: "2",
        stockItemId: String(cables.id),
      });
      expect(driftedCables.status).toBe(409);
      expectIncludesAll(driftedCables.html, [
        "Saturday 19 December 2026",
        "Sunday 20 December 2026",
      ]);
      expect(await room.list(`?attendee_id=${alice.attendeeId}`)).toEqual([]);
      expect(selectedOptionValue(driftedCables.html, "stockItemId")).toBe(
        String(cables.id),
      );
      expect(boxText(driftedCables.html, "quantity")).toBe("2");
      expect(boxTicked(driftedCables.html, "includeKit")).toBe(true);
      // Refreshed form carries a fresh key and updated reviewed dates for Sunday.
      expect(boxText(driftedCables.html, "idempotencyKey")).not.toBe(
        idempotencyKey,
      );
      expect(boxText(driftedCables.html, "expectedStartDay")).toBe(SUN);

      // Submitting an unsafe SKU (speaker is taken by Bob on Sunday) clears the SKU choice.
      // Submitting a safe unit SKU keeps qty at 1, and filterSku / filterAfter round-trip.
      const driftedUnsafe = await pressStock(app, staffTwoView, reserve, {
        filterAfter: "0",
        filterSku: cables.sku,
        quantity: "0",
        stockItemId: String(speaker.id),
      });
      expect(driftedUnsafe.status).toBe(400);
      expect(selectedOptionValue(driftedUnsafe.html, "stockItemId")).toBe("");
      expect(boxText(driftedUnsafe.html, "quantity")).toBe("1");
      expect(await room.list(`?attendee_id=${alice.attendeeId}`)).toEqual([]);

      const driftedUnit = await pressStock(app, staffTwoView, reserve, {
        filterAfter: String(cables.id),
        filterSku: "",
        quantity: "3",
        stockItemId: String(mic.id),
      });
      expect(driftedUnit.status).toBe(409);
      expect(selectedOptionValue(driftedUnit.html, "stockItemId")).toBe(
        String(mic.id),
      );
      expect(boxText(driftedUnit.html, "quantity")).toBe("1");

      // An attendee with no bookings sees the empty Stock tab and a clean error on stale POST.
      const leadPage = await app.get("/admin/attendees/new");
      const createdLead = await app.submitPage(
        leadPage,
        "/admin/attendees/new",
        { name: "Lead No Bookings", noqty0: "1", startDate: SAT },
      );
      expect(createdLead.status).toBe(302);
      const leadLocation = requireValue(
        createdLead.headers.get("location"),
        "Expected redirect to lead page",
      );
      const leadStockPath = `${leadLocation.replace(/\/edit.*$/, "")}/stock`;
      const leadStock = await app.get(leadStockPath);
      expect(leadStock.status).toBe(200);
      expect(leadStock.html).toContain(t("stock.allocation.no_bookings"));
      const leadStalePost = await app.postRaw(`${leadStockPath}/allocate`, {
        attendeeId: "0",
        csrfToken: boxText(staffTwoView.html, "csrfToken"),
        expectedDated: "0",
        expectedOrderQuantity: "1",
        idempotencyKey: "lead-stale-1",
        kind: "assign",
        listingAttendeeId: "999999",
        quantity: "1",
        status: "reserved",
        stockItemId: String(cables.id),
      });
      expect(leadStalePost.status).toBe(400);
      expect(leadStalePost.html).toContain(t("stock.allocation.no_bookings"));

      // Standard dated listing: changing listings.date also invalidates an old form.
      const datedStandard: SeededListing = await addListing(room.api, {
        date: `${SAT}T10:00:00.000Z`,
        max_attendees: 10,
        name: "Dated Standard Gig",
      });
      const carol = await room.book("Carol Gig", datedStandard);
      const carolTab = await app.get(`${carol.path}/stock`);
      expect(boxText(carolTab.html, "expectedStartDay")).toBe(SAT);
      expect(
        (
          await room.api.put(`/api/admin/listings/${datedStandard.id}`, {
            date: `${SUN}T10:00:00.000Z`,
            name: "Dated Standard Gig",
          })
        ).status,
      ).toBe(200);
      const staleStandard = await pressStock(app, carolTab, reserve, {
        quantity: "2",
        stockItemId: String(cables.id),
      });
      expect(staleStandard.status).toBe(409);
      expect(await room.list(`?attendee_id=${carol.attendeeId}`)).toEqual([]);
    });

    it("replays a duplicate reviewed form once, rejects mismatched or cross-attendee reuse, and bounds expiry", async () => {
      using clock = new FakeTime("2026-12-16T10:00:00.000Z");
      const room = await hire("Cable Hire");
      const { app } = room;
      const cables = await room.bulk("CBL-DUP", 10);
      const spare = await room.bulk("CBL-ALT", 10);
      const alice = await room.book("Alice Replay", SAT);
      const bob = await room.book("Bob Other", SAT);
      const reserve = t("stock.allocation.reserve_action");

      const tab = await app.get(`${alice.path}/stock`);
      const submit = () =>
        pressStock(app, tab, reserve, {
          quantity: "2",
          stockItemId: String(cables.id),
        });
      await followTo(
        app,
        await submit(),
        `${alice.path}/stock`,
        t("stock.allocation.success.reserved"),
      );
      await expectStockReplay(
        room,
        submit,
        "This reservation was made earlier. Current status: Reserved.",
      );
      const aliceAllocs = await room.list(`?attendee_id=${alice.attendeeId}`);
      expect(aliceAllocs).toHaveLength(1);
      expect(aliceAllocs[0]?.quantity).toBe(2);
      const original = requireValue(
        aliceAllocs[0],
        "Expected the first reservation",
      );

      // Same key with a different quantity or item is refused as an idempotency conflict.
      const mismatch = await pressStock(app, tab, reserve, {
        quantity: "3",
        stockItemId: String(cables.id),
      });
      expect(mismatch.status).toBe(409);
      expect(mismatch.html).toContain(
        t("stock.allocation.error.idempotency_conflict"),
      );

      // Cross-attendee replay (Alice's line + key posted to Bob's URL) is refused.
      const crossAttendee = await app.postRaw(`${bob.path}/stock/allocate`, {
        attendeeId: String(alice.attendeeId),
        csrfToken: boxText(tab.html, "csrfToken"),
        expectedDated: "1",
        expectedEndDay: SUN,
        expectedOrderQuantity: "1",
        expectedStartDay: SAT,
        idempotencyKey: boxText(tab.html, "idempotencyKey"),
        kind: "assign",
        listingAttendeeId: String(alice.listingAttendeeId),
        quantity: "2",
        status: "reserved",
        stockItemId: String(cables.id),
      });
      expect(crossAttendee.status).toBe(400);
      expect(crossAttendee.html).toContain(
        t("stock.allocation.error.booking_missing"),
      );

      // A fresh render creates a deliberate repeat assignment (2 + 2 = 4).
      const freshTab = await app.get(`${alice.path}/stock`);
      const repeat = await pressStock(app, freshTab, reserve, {
        quantity: "2",
        stockItemId: String(cables.id),
      });
      expect(repeat.status).toBe(302);
      expect(await room.list(`?attendee_id=${alice.attendeeId}`)).toHaveLength(
        2,
      );
      await room.move(original, "cancel");
      await expectStockReplay(
        room,
        submit,
        "This reservation was made earlier. Current status: Cancelled.",
      );

      // After form validity expires (>1h), submitting an old form is refused.
      const expiringTab = await app.get(`${alice.path}/stock`);
      clock.tick(2 * 3600 * 1000);
      const expired = await pressStock(app, expiringTab, reserve, {
        quantity: "1",
        stockItemId: String(spare.id),
      });
      expect(expired.status).toBe(403);
      expect(await room.list(`?stock_item_id=${spare.id}`)).toEqual([]);
    });

    it("reports a returned item separately from its checked-out accessory on retry", async () => {
      using _time = new FakeTime("2026-12-19T10:00:00Z");
      const room = await hire("Camera hire");
      const camera = await room.unit("CAMERA");
      const lens = await room.unit("LENS", { item_kind: "accessory" });
      await room.requireAccessory(camera, lens);
      const order = await room.book("Rowan", SAT);
      const path = `${order.path}/stock`;
      const tab = await room.app.get(path);
      const checkOut = () =>
        pressStock(room.app, tab, t("stock.allocation.checkout_now_action"), {
          includeKit: "1",
          stockItemId: String(camera.id),
        });
      await followTo(
        room.app,
        await checkOut(),
        path,
        t("stock.allocation.success.checked_out"),
      );
      const [loan] = await room.list(`?stock_item_id=${camera.id}`);
      await room.move(requireValue(loan, "Expected the camera loan"), "return");
      await expectStockReplay(
        room,
        checkOut,
        "This item was checked out earlier. Current status: Returned. Accessory assignments: Checked out (1).",
      );
    });
  },
);

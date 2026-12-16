import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import { t } from "#i18n";
import { formatDateRangeLabel } from "#shared/date-labels.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  addDailyRig,
  qtyOf,
  submitEdits,
} from "#test/blackbox/bookings/edit-lines.ts";
import { selectedValue } from "#test/blackbox/record-pages.ts";
import { addBooking, addListing } from "#test/blackbox/seed.ts";
import { boxText, openBareApiShop } from "#test/blackbox/settings.ts";
import { SAT, SUN } from "#test/blackbox/stock/allocations/helpers.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const MON = "2026-12-21";
const TUE = "2026-12-22";

const CreatedAttendee = v.object({ attendee: v.object({ id: v.number() }) });
const CreatedGroup = v.object({ group: v.object({ id: v.number() }) });

const indexOfKeyFragment = (html: string, fragment: string): string =>
  requireValue(
    new RegExp(
      `name="lineKey(\\d+)"[^>]*value="[^"]*${fragment.replaceAll("|", "\\|")}"`,
    ).exec(html)?.[1],
    `Expected lineKey containing ${fragment}`,
  );

describeWithEnv(
  "blackbox > attendee edit concurrency paths and shared dates",
  { db: true },
  () => {
    it("refuses blank daily additions on obsolete shared dates while allowing standard edits and mixed orders", async () => {
      const { api, app } = await openBareApiShop();
      const d1 = await addDailyRig(api, "Stage 1");
      const d2 = await addDailyRig(api, "Stage 2");
      const d3 = await addDailyRig(api, "Stage 3");
      const s1 = await addListing(api, {
        max_attendees: 20,
        max_quantity: 10,
        name: "Cable 1",
      });
      const s2 = await addListing(api, {
        max_attendees: 20,
        max_quantity: 10,
        name: "Cable 2",
      });
      const attendeeId = await addBooking(api, s1, {
        name: "Daily Drift",
        quantity: 1,
      });
      const path = `/admin/attendees/${attendeeId}`;
      const editUrl = `${path}/edit`;

      // Seed D1 on SAT.
      expect(
        (
          await submitEdits(app, await app.get(editUrl), path, [[d1.id, "1"]], {
            startDate: SAT,
          })
        ).status,
      ).toBe(302);

      // Tab 1 moves D1 to SUN; Tab 2 adds blank D2 from SAT -> 409 refreshes to SUN.
      const tab1 = await app.get(editUrl);
      const tab2 = await app.get(editUrl);
      expect(
        (await app.submitPage(tab1, path, { startDate: SUN })).status,
      ).toBe(302);
      const drifted = await submitEdits(app, tab2, path, [[d2.id, "2"]]);
      expect(drifted.status).toBe(409);
      expect(boxText(drifted.html, "startDate")).toBe(SUN);
      expect(qtyOf(drifted.html, d2.id)).toBe("2");

      // Unrelated standard edit and blank standard addition still succeed despite D1's move.
      expect(
        (
          await submitEdits(app, tab2, path, [
            [s1.id, "2"],
            [s2.id, "1"],
          ])
        ).status,
      ).toBe(302);
      const afterStd = await app.get(editUrl);
      expect(qtyOf(afterStd.html, s1.id)).toBe("2");
      expect(qtyOf(afterStd.html, s2.id)).toBe("1");

      // Confirming the refreshed D2 conflict puts D2 on SUN alongside D1.
      expect((await app.submitPage(drifted, path, {})).status).toBe(302);
      const bothSun = await app.get(editUrl);
      expect(qtyOf(bothSun.html, d2.id)).toBe("2");
      expect(boxText(bothSun.html, "startDate")).toBe(SUN);

      // Tab 1 extends stay length (1 -> 2 days); Tab 2 adds blank D3 -> 409 refreshes dayCount.
      const len1 = await app.get(editUrl);
      const len2 = await app.get(editUrl);
      expect((await app.submitPage(len1, path, { dayCount: "2" })).status).toBe(
        302,
      );
      const lenConflict = await submitEdits(app, len2, path, [[d3.id, "1"]]);
      expect(lenConflict.status).toBe(409);
      expect(selectedValue(lenConflict, "dayCount")).toBe("2");
      expect(qtyOf(lenConflict.html, d3.id)).toBe("1");

      // Tab 1 adds D3 on SUN (2 days); Tab 2 adds blank D3 -> 409 with dated added-elsewhere copy.
      const addA = await app.get(editUrl);
      const addB = await app.get(editUrl);
      expect((await submitEdits(app, addA, path, [[d3.id, "1"]])).status).toBe(
        302,
      );
      const addConflict = await submitEdits(app, addB, path, [[d3.id, "3"]]);
      expect(addConflict.status).toBe(409);
      expect(addConflict.html).toContain(
        t("attendee_form.line_added_elsewhere_dated", {
          current: 1,
          dates: formatDateRangeLabel(
            `${SUN}T00:00:00Z`,
            `${TUE}T00:00:00.000Z`,
          ),
        }),
      );
    });

    it("keeps legitimate mixed-date additions working while guarding explicit date unification after a move", async () => {
      const { api, app } = await openBareApiShop();
      const d1 = await addDailyRig(api, "Mix 1");
      const d2 = await addDailyRig(api, "Mix 2");
      const d3 = await addDailyRig(api, "Mix 3");
      const created = v.parse(
        CreatedAttendee,
        (
          await api.post("/api/admin/attendees", {
            email: "mix@example.test",
            lines: [
              { date: SUN, durationDays: 1, listingId: d1.id, quantity: 1 },
              { date: SAT, durationDays: 1, listingId: d2.id, quantity: 1 },
            ],
            name: "Mixed Order",
          })
        ).body,
      );
      const path = `/admin/attendees/${created.attendee.id}`;
      const editUrl = `${path}/edit`;

      // Legitimate mixed-date order can add blank D3 without conflict.
      const before = await app.get(editUrl);
      expect(
        (await submitEdits(app, before, path, [[d3.id, "1"]])).status,
      ).toBe(302);
      expect(qtyOf((await app.get(editUrl)).html, d3.id)).toBe("1");

      // Tab 1 moves everything to MON; Tab 2 explicitly sets startDate=SUN (matching D1's old date) -> 409!
      const unifyTab = await app.get(editUrl);
      expect(
        (await app.submitPage(await app.get(editUrl), path, { startDate: MON }))
          .status,
      ).toBe(302);
      const unifyConflict = await app.submitPage(unifyTab, path, {
        startDate: SUN,
      });
      expect(unifyConflict.status).toBe(409);
      expect(boxText((await app.get(editUrl)).html, "startDate")).toBe(MON);
    });

    it("preserves folded-child identity across date moves and never converts a deleted child or package into a standalone line", async () => {
      const { api, app } = await openBareApiShop();
      const parent = await addDailyRig(api, "Main Tent");
      const child = await addDailyRig(api, "Side Wall");
      await api.put(`/api/admin/listings/${parent.id}`, {
        child_listing_ids: [child.id],
      });
      const created = v.parse(
        CreatedAttendee,
        (
          await api.post("/api/admin/attendees", {
            email: "fold@example.test",
            lines: [
              { date: SAT, durationDays: 1, listingId: parent.id, quantity: 1 },
              { date: SAT, durationDays: 1, listingId: child.id, quantity: 1 },
            ],
            name: "Folded Buyer",
          })
        ).body,
      );
      const path = `/admin/attendees/${created.attendee.id}`;
      const editUrl = `${path}/edit`;

      // Folded child moves SAT -> SUN in Tab 1; Tab 2 edits child qty 1 -> 3 -> matched by row ID on moved row!
      const moveTab1 = await app.get(editUrl);
      const moveTab2 = await app.get(editUrl);
      expect(
        (await app.submitPage(moveTab1, path, { startDate: SUN })).status,
      ).toBe(302);
      const childIdx = indexOfKeyFragment(
        moveTab2.html,
        `${child.id}|${SAT}T00:00:00Z|${parent.id}|0`,
      );
      const movedConflict = await app.submitPage(moveTab2, path, {
        [`qty${childIdx}`]: "3",
      });
      expect(movedConflict.status).toBe(409);
      const movedChildIdx = indexOfKeyFragment(
        movedConflict.html,
        `${child.id}|${SUN}T00:00:00Z|${parent.id}|0`,
      );
      expect(boxText(movedConflict.html, `qty${movedChildIdx}`)).toBe("3");
      expect(movedConflict.html).toContain(
        t("attendee_form.line_changed_dates", {
          current: 1,
          dates: formatDateRangeLabel(
            `${SUN}T00:00:00Z`,
            `${MON}T00:00:00.000Z`,
          ),
        }),
      );

      // Folded child deleted in Tab 1; Tab 2 edits child qty 1 -> 4 -> standalone blank stays 0!
      const delTab1 = await app.get(editUrl);
      const delTab2 = await app.get(editUrl);
      const delIdx = indexOfKeyFragment(
        delTab1.html,
        `${child.id}|${SUN}T00:00:00Z|${parent.id}|0`,
      );
      expect(
        (await app.submitPage(delTab1, path, { [`qty${delIdx}`]: "0" })).status,
      ).toBe(302);
      const delConflict = await app.submitPage(delTab2, path, {
        [`qty${delIdx}`]: "4",
      });
      expect(delConflict.status).toBe(409);
      expect(qtyOf(delConflict.html, child.id)).toBe("0");

      // Package row whose package and booking are deleted never falls back onto the standalone blank.
      const pkgListing = await addListing(api, {
        max_attendees: 10,
        max_quantity: 5,
        name: "Bundle Light",
      });
      const { group } = v.parse(
        CreatedGroup,
        (
          await api.post("/api/admin/groups", {
            is_package: true,
            max_attendees: 10,
            name: "Bundle Pack",
          })
        ).body,
      );
      await api.put(`/api/admin/listings/${pkgListing.id}`, {
        group_ids: [group.id],
      });
      await api.put(`/api/admin/groups/${group.id}`, {
        package_members: [{ listing_id: pkgListing.id, price: 0, quantity: 1 }],
      });
      const addPkgPage = await app.get(editUrl);
      const pkgBlankIdx = requireValue(
        new RegExp(
          `name="lineListing(\\d+)"[^>]*value="${pkgListing.id}"[^>]*><input name="lineKey\\1"[^>]*value=""[^>]*><input name="linePackage\\1"[^>]*value="${group.id}"`,
        ).exec(addPkgPage.html)?.[1],
        "Expected package blank line",
      );
      expect(
        (
          await app.submitPage(addPkgPage, path, {
            [`qty${pkgBlankIdx}`]: "1",
          })
        ).status,
      ).toBe(302);

      const pkgTab1 = await app.get(editUrl);
      const pkgTab2 = await app.get(editUrl);
      const pkgRowIdx = indexOfKeyFragment(
        pkgTab1.html,
        `${pkgListing.id}||0|${group.id}`,
      );
      expect(
        (await app.submitPage(pkgTab1, path, { [`qty${pkgRowIdx}`]: "0" }))
          .status,
      ).toBe(302);
      await api.del(`/api/admin/groups/${group.id}`, {
        confirm_identifier: "Bundle Pack",
      });
      const pkgConflict = await app.submitPage(pkgTab2, path, {
        [`qty${pkgRowIdx}`]: "5",
      });
      expect(pkgConflict.status).toBe(409);
      expect(qtyOf(pkgConflict.html, pkgListing.id)).toBe("0");
    });
  },
);

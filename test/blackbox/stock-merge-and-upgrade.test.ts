/** Black-box tests for attendee delete/merge stock cleanup and pre-cap link upgrades. */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { sql } from "#db/sql.ts";
import { t } from "#i18n";
import { addListing } from "#test/blackbox/seed.ts";
import { boxText, followed, redirectOf } from "#test/blackbox/settings.ts";
import { LIST, PATH } from "#test/blackbox/stock/items.ts";
import {
  addPool,
  hire,
  linkItemListing,
  linkPoolListing,
  POOLS_LIST,
  POOLS_PATH,
  SAT,
} from "#test/blackbox/stock-allocations.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { runSqlStatements } from "#test-utils/db-helpers/stub-transaction.ts";

describeWithEnv(
  "blackbox > stock merge and upgrade safety",
  { db: true },
  () => {
    it("blocks attendee deletion with active stock and cleans up terminal stock on delete", async () => {
      const room = await hire("Delete Hire");
      const { app } = room;
      const unit = await room.unit("DEL-01");
      const alice = await room.book("Alice Delete", SAT);
      const hold = await room.reserve(alice, unit);

      // Refused while active allocation exists (both GET and direct POST).
      const blockedGet = await app.get(`${alice.path}/delete`);
      expect(blockedGet.status).toBe(400);
      expect(blockedGet.html).toContain("stock");
      const blockedPost = await app.postRaw(`${alice.path}/delete`, {
        confirmIdentifier: "Alice Delete",
        csrfToken: boxText(
          (await app.get(`${alice.path}/stock`)).html,
          "csrfToken",
        ),
      });
      expect((await followed(app, blockedPost)).html).toContain("stock");
      expect(await room.list()).toHaveLength(1);

      // Once terminal, deletion succeeds and removes terminal stock_allocations cleanly.
      await room.move(hold, "cancel");
      const deleted = await app.submit(`${alice.path}/delete`, {
        confirmIdentifier: "Alice Delete",
      });
      expect(deleted.status).toBe(302);
      expect(await room.list()).toEqual([]);
      expect((await app.get("/admin/schema")).html).toContain(
        t("schema.check.none"),
      );
    });

    it("guards post-preview active merge races and handles terminal stock on move, replace, and skip", async () => {
      const room = await hire("Merge Hire");
      const { api, app } = room;
      const listingMove = await addListing(api, {
        max_attendees: 5,
        name: "Listing Move",
      });
      const listingReplace = await addListing(api, {
        max_attendees: 5,
        name: "Listing Replace",
      });
      const listingSkip = await addListing(api, {
        max_attendees: 5,
        name: "Listing Skip",
      });
      const uRace = await room.unit("MRG-RACE");
      const uMove = await room.unit("MRG-MOVE");
      const uRepSrc = await room.unit("MRG-RS");
      const uRepTgt = await room.unit("MRG-RT");
      const uSkipSrc = await room.unit("MRG-SS");
      const uSkipTgt = await room.unit("MRG-ST");

      // 1. Post-preview active stock race: preview is clean, stock is allocated before POST.
      const raceTarget = await room.book("Race Target", listingMove);
      const raceSource = await room.book("Race Source", listingReplace);
      const cleanPreview = await app.get(
        `${raceTarget.path}/actions?token=${encodeURIComponent(raceSource.ticketToken)}`,
      );
      expect(cleanPreview.status).toBe(200);
      expect(cleanPreview.html).toContain(`${raceTarget.path}/merge`);
      const raceHold = await room.reserve(raceSource, uRace);
      const racedPost = await app.submitPage(
        cleanPreview,
        `${raceTarget.path}/merge`,
        {},
      );
      expect((await followed(app, racedPost)).html).toContain("stock");
      expect((await app.get(raceSource.path)).status).toBe(200);
      await room.move(raceHold, "cancel");

      // 2. Move path: source's terminal allocation follows moved booking to target.
      const moveTarget = await room.book("Move Target", listingSkip);
      const moveSource = await room.book("Move Source", listingMove);
      const movedTerm = await room.move(
        await room.checkOut(moveSource, uMove),
        "return",
      );
      const moveMerged = await app.submit(
        `${moveTarget.path}/actions?token=${encodeURIComponent(moveSource.ticketToken)}`,
        {},
        `${moveTarget.path}/merge`,
      );
      expect(redirectOf(moveMerged)).toContain(moveTarget.path);
      const afterMove = await room.list(`?stock_item_id=${uMove.id}`);
      expect(afterMove.map((row) => row.id)).toEqual([movedTerm.allocation.id]);
      expect(
        await room.list(`?attendee_id=${moveTarget.attendeeId}`),
      ).toHaveLength(1);

      // 3. Replace target (take_source): target's terminal allocation is deleted, source's kept.
      const repTarget = await room.book("Replace Target", listingReplace);
      const repSource = await room.book("Replace Source", listingReplace);
      const repTgtTerm = await room.move(
        await room.reserve(repTarget, uRepTgt),
        "cancel",
      );
      const repSrcTerm = await room.move(
        await room.checkOut(repSource, uRepSrc),
        "return",
      );
      const repMerged = await app.submit(
        `${repTarget.path}/actions?token=${encodeURIComponent(repSource.ticketToken)}`,
        { [`booking${listingReplace.id}:null:0:0`]: "take_source" },
        `${repTarget.path}/merge`,
      );
      expect(redirectOf(repMerged)).toContain(repTarget.path);
      expect(await room.list(`?stock_item_id=${uRepTgt.id}`)).toEqual([]);
      const afterRep = await room.list(`?stock_item_id=${uRepSrc.id}`);
      expect(afterRep.map((r) => r.id)).toEqual([repSrcTerm.allocation.id]);
      expect(repTgtTerm.allocation.status).toBe("cancelled");

      // 4. Skip source (keep_target): source's terminal allocation is deleted, target's kept.
      const skipTarget = await room.book("Skip Target", listingSkip);
      const skipSource = await room.book("Skip Source", listingSkip);
      const skipTgtTerm = await room.move(
        await room.checkOut(skipTarget, uSkipTgt),
        "return",
      );
      await room.move(await room.reserve(skipSource, uSkipSrc), "cancel");
      const skipMerged = await app.submit(
        `${skipTarget.path}/actions?token=${encodeURIComponent(skipSource.ticketToken)}`,
        { [`booking${listingSkip.id}:null:0:0`]: "keep_target" },
        `${skipTarget.path}/merge`,
      );
      expect(redirectOf(skipMerged)).toContain(skipTarget.path);
      expect(await room.list(`?stock_item_id=${uSkipSrc.id}`)).toEqual([]);
      const afterSkip = await room.list(`?stock_item_id=${uSkipTgt.id}`);
      expect(afterSkip.map((r) => r.id)).toEqual([skipTgtTerm.allocation.id]);

      // Zero dangling stock allocations across the entire database after all merges.
      expect((await app.get("/admin/schema")).html).toContain(
        t("schema.check.none"),
      );
    });

    it("refuses an unsafe nested kit and leaves its links available for repair", async () => {
      const room = await hire("Old kit");
      const parent = await room.unit("OLD-KIT");
      const customer = await room.book("Repair", room.listing);
      const a = await room.bulk("OLD-A", 5);
      const b = await room.bulk("OLD-B", 5);
      const c = await room.bulk("OLD-C", 5);
      const d = await room.bulk("OLD-D", 5);
      await room.requireAccessory(parent, a);
      await room.requireAccessory(a, b);
      await room.requireAccessory(b, c);
      await room.requireAccessory(c, d);
      await runSqlStatements([
        sql`UPDATE stock_item_accessories SET quantity_required = 9999`,
      ]);
      const result = await room.request(customer, parent, {
        include_kit: true,
      });
      expect(result.status).toBe(409);
      expect(result.body).toMatchObject({
        code: "kit_quantity_overflow",
        item_id: parent.id,
      });
      expect(await room.list()).toEqual([]);
      const overview = await room.app.get(`${LIST}/${parent.id}`);
      expect(overview.status).toBe(200);
      expect(overview.html).toContain("OLD-A");
      expect(overview.html).toContain("Check the quantities");
    });

    it("reads legacy pre-cap link quantities over 10,000 while rejecting new writes above the cap", async () => {
      const room = await hire("Upgrade Hire");
      const { api, app, daily } = room;
      const pool = await addPool(api, "Legacy Pool");
      const parent = await room.bulk("LEG-PAR", 5);
      const acc = await room.bulk("LEG-ACC", 5);
      await room.requireAccessory(parent, acc, 1);
      await linkItemListing(api, parent.id, daily.id, 1);
      await linkPoolListing(api, pool.id, daily.id, 1);

      await runSqlStatements([
        sql`UPDATE stock_item_accessories SET quantity_required = 10001
          WHERE parent_item_id = ${parent.id} AND accessory_item_id = ${acc.id}`,
        sql`UPDATE stock_item_listings SET quantity_required = 10001
          WHERE stock_item_id = ${parent.id} AND listing_id = ${daily.id}`,
        sql`UPDATE stock_pool_listings SET quantity_required = 10001
          WHERE pool_id = ${pool.id} AND listing_id = ${daily.id}`,
      ]);

      // All read APIs and HTML pages succeed with 200 (no Valibot 500 on legacy rows).
      const accList = await api.get(`${PATH}/${parent.id}/accessories`);
      expect(accList.status).toBe(200);
      expect(JSON.stringify(accList.body)).toContain("10001");
      const itemLinks = await api.get(`${PATH}/${parent.id}/listings`);
      expect(itemLinks.status).toBe(200);
      expect(JSON.stringify(itemLinks.body)).toContain("10001");
      const poolLinks = await api.get(`${POOLS_PATH}/${pool.id}/listings`);
      expect(poolLinks.status).toBe(200);
      expect(JSON.stringify(poolLinks.body)).toContain("10001");
      for (const pagePath of [
        `${LIST}/${parent.id}`,
        `${POOLS_LIST}/${pool.id}`,
        `/admin/listing/${daily.id}/stock`,
      ]) {
        const page = await app.get(pagePath);
        expect(page.status).toBe(200);
        expect(page.html).toContain("10001");
      }

      // New writes above STOCK_QUANTITY_MAX (10,000) are still rejected with 400.
      expect(
        (
          await api.put(`${PATH}/${parent.id}/accessories/${acc.id}`, {
            quantity_required: 10_001,
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await api.put(`${PATH}/${parent.id}/listings/${daily.id}`, {
            quantity_required: 10_001,
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await api.put(`${POOLS_PATH}/${pool.id}/listings/${daily.id}`, {
            quantity_required: 10_001,
          })
        ).status,
      ).toBe(400);
    });
  },
);

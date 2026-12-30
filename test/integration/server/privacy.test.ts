/** Privacy-page technical contracts beside `@story:records.keeping-only-what-is-needed`:
 *  static copy, payment-work queue paging without PII, saving auto-purge off
 *  without triggering a background prune on a year-old orphan, and crafted POST
 *  validation refusals. */

import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { getDb } from "#db/client.ts";
import { deleteListing } from "#db/listings/delete.ts";
import { tables } from "#db/select/tables.ts";
import { settings } from "#db/settings.ts";
import { sql } from "#db/sql.ts";
import { insertInto } from "#db/write.ts";
import { nowMs } from "#shared/now.ts";
import { checkAdminPage } from "#test/blackbox/admin-reads/shop.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { cachedAdminPage } from "#test-utils/assertions/html.ts";
import { parseFlashCookie } from "#test-utils/assertions/redirect.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  attendeeExists,
  createTestAttendeeDirect,
  insertOrphanAttendee,
} from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import {
  CLAIM_MIRROR,
  freshClaimSlot,
  putRowState,
} from "#test-utils/payment-claim.ts";
import { recordQueries } from "#test-utils/record-queries.ts";
import {
  adminFormPost,
  adminGet,
  getTestSession,
} from "#test-utils/session.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const oldIso = (): string => new Date(nowMs() - 365 * DAY_MS).toISOString();

/** Insert an orphan attendee with `createdIso`. */
const insertOrphan = async (createdIso: string): Promise<number> => {
  const daysAgo = Math.round(
    (nowMs() - new Date(createdIso).getTime()) / DAY_MS,
  );
  return insertOrphanAttendee(daysAgo, "priv-orphan");
};

/** Put one orphan in the owner-visible payment-recovery queue. */
const insertPaymentWorkOrphan = async (): Promise<number> => {
  const attendeeId = await insertOrphan(oldIso());
  await getDb().execute(
    insertInto(tables.processed_payments, {
      attendeeId,
      paymentSessionId: `privacy-page-${attendeeId}`,
      processedAt: oldIso(),
      protectedState: CLAIM_MIRROR,
    }),
  );
  return attendeeId;
};

describeWithEnv("server (admin privacy)", { db: true }, () => {
  describe("GET /admin/privacy", () => {
    // Assertions about the page's default state share one render.
    const expectPrivacyPageSays = cachedAdminPage("/admin/privacy");

    it("says it is a ticketing system, not a CRM", async () => {
      await expectPrivacyPageSays("not a CRM");
    });

    it("links to webhook setup so a CRM can be connected", async () => {
      await expectPrivacyPageSays(
        "add a webhook to a listing",
        'href="/admin/guide#webhooks"',
      );
    });

    it("recognises by a one-way code that excludes the email and phone", async () => {
      await expectPrivacyPageSays("one-way code");
      await expectPrivacyPageSays("not the email or phone itself");
    });

    it("says contact details stay in the encrypted booking, not just the code", async () => {
      await expectPrivacyPageSays("stay with the order, kept encrypted");
    });

    it("does not show an empty payment-work queue", async () => {
      assert(
        !(await expectPrivacyPageSays()).includes("Outstanding payment work"),
      );
    });

    it("keeps payment work reachable after its last listing is deleted", async () => {
      const listing = await createTestListing();
      const { attendee } = await createTestAttendeeDirect(
        listing.id,
        "Refund recovery",
        "refund-recovery@example.com",
      );
      const paymentSessionId = `privacy-recovery-${attendee.id}`;
      await getDb().execute(
        insertInto(tables.processed_payments, {
          attendeeId: attendee.id,
          paymentSessionId,
          processedAt: oldIso(),
        }),
      );
      await putRowState(
        paymentSessionId,
        await freshClaimSlot(attendee.id),
        CLAIM_MIRROR,
      );

      await deleteListing(listing.id);

      const { cookie } = await getTestSession();
      const check = checkAdminPage(createApp(inProcess, cookie));
      const html = await check(
        "/admin/privacy",
        2,
        "The normal cleanup queue is empty right now.",
        "Outstanding payment work",
        `href="/admin/attendees/${attendee.id}"`,
        `Open customer ${attendee.id}`,
      );
      expect(html).not.toContain("There are no orphaned records right now.");
      expect(html).not.toContain("refund-recovery@example.com");
      expect((await adminGet(`/admin/attendees/${attendee.id}`)).status).toBe(
        200,
      );
    });

    it("pages the payment-work queue without loading attendee PII", async () => {
      await getDb().execute(
        sql`UPDATE processed_payments SET protected_state = ''`,
      );
      const attendeeIds = await Promise.all(
        Array.from({ length: 41 }, () => insertPaymentWorkOrphan()),
      );
      const queries: string[] = [];
      const restore = recordQueries(queries);
      let first: Response;
      try {
        first = await adminGet("/admin/privacy");
      } finally {
        restore();
      }
      const firstHtml = await first.text();
      for (const attendeeId of attendeeIds.slice(0, 20)) {
        assertStringIncludes(
          firstHtml,
          `href="/admin/attendees/${attendeeId}"`,
        );
      }
      assert(!firstHtml.includes(`href="/admin/attendees/${attendeeIds[20]}"`));
      expectIncludesAll(firstHtml, [
        `href="/admin/privacy?work_after=${attendeeIds[19]}"`,
        'rel="next"',
      ]);
      assert(!firstHtml.includes('rel="prev"'));

      const queueQueries = queries.filter((sql) =>
        sql.includes("SELECT DISTINCT payment.attendee_id AS id"),
      );
      expect(queueQueries).toHaveLength(1);
      assertStringIncludes(queueQueries[0] ?? "", "LIMIT ?");
      assert(!(queueQueries[0] ?? "").includes("pii_blob"));

      const second = await adminGet(
        `/admin/privacy?work_after=${attendeeIds[19]}`,
      );
      const secondHtml = await second.text();
      for (const attendeeId of attendeeIds.slice(20, 40)) {
        assertStringIncludes(
          secondHtml,
          `href="/admin/attendees/${attendeeId}"`,
        );
      }
      assert(
        !secondHtml.includes(`href="/admin/attendees/${attendeeIds[19]}"`),
      );
      expectIncludesAll(secondHtml, [
        `href="/admin/privacy?work_before=${attendeeIds[20]}"`,
        `href="/admin/privacy?work_after=${attendeeIds[39]}"`,
        'rel="prev"',
        'rel="next"',
      ]);

      const last = await adminGet(
        `/admin/privacy?work_after=${attendeeIds[39]}`,
      );
      const lastHtml = await last.text();
      expectIncludesAll(lastHtml, [
        `href="/admin/attendees/${attendeeIds[40]}"`,
        `href="/admin/privacy?work_before=${attendeeIds[40]}"`,
      ]);
      assert(!lastHtml.includes('rel="next"'));

      const previous = await adminGet(
        `/admin/privacy?work_before=${attendeeIds[40]}`,
      );
      const previousHtml = await previous.text();
      expectIncludesAll(previousHtml, [
        `href="/admin/attendees/${attendeeIds[20]}"`,
        `href="/admin/privacy?work_before=${attendeeIds[20]}"`,
        'rel="prev"',
        'rel="next"',
      ]);

      const firstAgain = await adminGet(
        `/admin/privacy?work_before=${attendeeIds[20]}`,
      );
      const firstAgainHtml = await firstAgain.text();
      expectIncludesAll(firstAgainHtml, [
        `href="/admin/attendees/${attendeeIds[0]}"`,
        'rel="next"',
      ]);
      assert(!firstAgainHtml.includes('rel="prev"'));
    });

    it("defaults malformed payment-work cursors to the first page", async () => {
      const attendeeId = await insertPaymentWorkOrphan();
      const response = await adminGet(
        "/admin/privacy?work_after=not-an-id&work_before=also-not-an-id",
      );
      assertStringIncludes(
        await response.text(),
        `href="/admin/attendees/${attendeeId}"`,
      );
    });

    it("keeps a way back from empty out-of-range cursor pages", async () => {
      const attendeeId = await insertPaymentWorkOrphan();
      const highCursor = attendeeId + 1_000;
      const afterEnd = await adminGet(
        `/admin/privacy?work_after=${highCursor}`,
      );
      const afterEndHtml = await afterEnd.text();
      expectIncludesAll(afterEndHtml, [
        "There are no records on this page.",
        `href="/admin/privacy?work_before=${highCursor + 1}"`,
        'rel="prev"',
      ]);
      assert(!afterEndHtml.includes("undefined"));
      assertStringIncludes(
        await (
          await adminGet(`/admin/privacy?work_before=${highCursor + 1}`)
        ).text(),
        `href="/admin/attendees/${attendeeId}"`,
      );

      const beforeStart = await adminGet(
        `/admin/privacy?work_before=${attendeeId}`,
      );
      const beforeStartHtml = await beforeStart.text();
      expectIncludesAll(beforeStartHtml, [
        "There are no records on this page.",
        `href="/admin/privacy?work_after=${attendeeId - 1}"`,
        'rel="next"',
      ]);
      assert(!beforeStartHtml.includes("undefined"));
      assertStringIncludes(
        await (
          await adminGet(`/admin/privacy?work_after=${attendeeId - 1}`)
        ).text(),
        `href="/admin/attendees/${attendeeId}"`,
      );
    });
  });

  describe("POST /admin/privacy/orphans", () => {
    // A year-old orphan is the point: auto-purge is on by default and the
    // orphan prune is due on a fresh database, so a save that let the scheduler
    // run would reap this record under the previous 182-day retention. The
    // story beside this ("The organiser keeps only the personal details the
    // site still needs") cannot set that up — every booking it makes is made
    // just now — so the sharp version of the claim lives here.
    it("saving with auto-purge switched off does not purge with the old settings", async () => {
      const id = await insertOrphan(oldIso());

      const { response } = await adminFormPost("/admin/privacy/orphans", {
        action: "save",
        retention: "1825",
      });

      await expectFlashRedirect(
        "/admin/privacy",
        "Saved your orphaned-record settings.",
      )(response);
      expect(settings.orphanPurgeRetention).toBe("1825");
      expect(settings.autoPurgeOrphans).toBe(false);
      expect(await attendeeExists(id)).toBe(true);
    });

    it("Delete now removes eligible records but keeps payment work", async () => {
      const eligible = await insertOrphan(oldIso());
      const protectedId = await insertPaymentWorkOrphan();
      const { response } = await adminFormPost("/admin/privacy/orphans", {
        action: "purge",
        autoPurge: "1",
        retention: "0",
      });

      await expectFlashRedirect(
        "/admin/privacy",
        "Deleted 1 orphaned record.",
      )(response);
      expect(settings.orphanPurgeRetention).toBe("0");
      expect(settings.autoPurgeOrphans).toBe(true);
      expect(await attendeeExists(eligible)).toBe(false);
      expect(await attendeeExists(protectedId)).toBe(true);
    });

    it("saves a present checkbox without an explicit action", async () => {
      await adminFormPost("/admin/privacy/orphans", {
        autoPurge: "",
        retention: "1825",
      });
      expect(settings.orphanPurgeRetention).toBe("1825");
      expect(settings.autoPurgeOrphans).toBe(true);
    });

    for (const retention of ["abc", ""]) {
      it(`refuses Delete now for retention "${retention}"`, async () => {
        await adminFormPost("/admin/privacy/orphans", {
          action: "save",
          retention: "365",
        });
        const id = await insertOrphan(oldIso());
        const { response } = await adminFormPost("/admin/privacy/orphans", {
          action: "purge",
          autoPurge: "1",
          retention,
        });

        await expectFlashRedirect(
          "/admin/privacy",
          "Please choose how old records must be before they are deleted.",
          false,
        )(response);
        expect(settings.orphanPurgeRetention).toBe("365");
        expect(settings.autoPurgeOrphans).toBe(false);
        expect(await attendeeExists(id)).toBe(true);
      });
    }
  });

  describe("POST /admin/privacy/erase", () => {
    it("rejects an unknown contact type without keeping the identifier", async () => {
      const { response } = await adminFormPost("/admin/privacy/erase", {
        contactType: "fax",
        identifier: "123456",
      });

      await expectFlashRedirect(
        "/admin/privacy?form=privacy-erase#privacy-erase",
        "Please choose whether you are entering an email or a phone number.",
        false,
      )(response);
      expect(parseFlashCookie(response)).toMatchObject({
        formToken: undefined,
      });
    });

    it("refuses an identifier longer than 250 characters", async () => {
      const { response } = await adminFormPost("/admin/privacy/erase", {
        contactType: "email",
        identifier: "x".repeat(251),
      });

      await expectFlashRedirect(
        "/admin/privacy?form=privacy-erase#privacy-erase",
        "Email or phone number must be 250 characters or fewer",
        false,
      )(response);
    });
  });
});

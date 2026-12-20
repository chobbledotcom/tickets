import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { base64ToBase64Url } from "#crypto/utils.ts";
import { getContactRecord, hashEmail } from "#db/contact-preferences.ts";
import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import {
  expectFormError,
  expectRefusalHeaders,
} from "#test-utils/assertions/redirect.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import { expectHtml, expectStatus } from "#test-utils/assertions.ts";
import { getTestPrivateKey } from "#test-utils/crypto.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import { adminFormPost, adminGet } from "#test-utils/session.ts";

/** Sits beside the story `@story:attendees.the-record-kept-about-someone`:
 * these own the a11y markup, read-only guard, full-field overwrite, and
 * negative-counter coercion that a real form cannot submit. */
describeWithEnv("server (/admin/history/:hmac)", { db: true }, () => {
  describe("GET", () => {
    it("uses one Private notes caption to name the editor", async () => {
      const param = base64ToBase64Url(await hashEmail("mdbox@example.com"));
      const html = await expectHtml(await adminGet(`/admin/history/${param}`), {
        contains: ['<legend id="private-notes-heading">Private notes</legend>'],
        notContains: ["Private notes (markdown)"],
      });
      expect(html.match(/>Private notes</g)).toHaveLength(1);
      expect(html).toMatch(
        /<textarea[^>]*aria-labelledby="private-notes-heading"[^>]*name="adminNotes"/,
      );
      expect(html).toMatch(
        /<textarea[^>]*\bdata-markdown-preview\b[^>]*\bname="adminNotes"/,
      );
      expect(html).toMatch(
        new RegExp(
          `<textarea[^>]*\\bmaxlength="${MAX_TEXTAREA_LENGTH}"[^>]*\\bname="adminNotes"`,
        ),
      );
    });

    it("keeps the editor unavailable when the site is read-only", async () => {
      const param = base64ToBase64Url(await hashEmail("readonly@example.com"));
      using _env = withEnv({ READ_ONLY_FROM: "2020-01-01T00:00:00.000Z" });
      expectStatus(404)(await adminGet(`/admin/history/${param}`));
    });
  });

  describe("POST", () => {
    it("overwrites the counts and note, redirecting back to the editor", async () => {
      const pk = await getTestPrivateKey();
      const hash = await hashEmail("saveme@example.com");
      const param = base64ToBase64Url(hash);
      const { response } = await adminFormPost(`/admin/history/${param}`, {
        adminBookingCount: "3",
        adminNotes: "Updated **note**",
        lastSubject: "Subject",
        messages: "7",
        publicBookingCount: "11",
        visits: "13",
      });
      // The redirect's flash carries the saved message as a success, and the
      // editor the operator lands on renders exactly one success banner.
      await expectFlashRedirect(
        `/admin/history/${param}`,
        "Contact record saved",
      )(response);

      const record = await getContactRecord(hash, pk);
      expect(record.publicBookingCount).toBe(11);
      expect(record.adminBookingCount).toBe(3);
      expect(record.contactCount).toBe(7);
      expect(record.sentCount).toBe(0);
      expect(record.visits).toBe(13);
      expect(record.adminNotes).toBe("Updated **note**");
      expect(record.lastSubject).toBe("Subject");
    });

    it("rejects a missing CSRF token before it checks or shows the note", async () => {
      const hash = await hashEmail("forbidden@example.com");
      const { response } = await adminFormPost(
        `/admin/history/${base64ToBase64Url(hash)}`,
        {
          adminNotes: `Private draft ${"x".repeat(MAX_TEXTAREA_LENGTH)}`,
          csrfToken: "",
        },
      );
      expectRefusalHeaders(response, 403);
      const html = await response.text();
      expect(html).not.toContain("Private draft");
      expect(html).not.toContain("Notes must be");
    });

    it("keeps a long private note in the editor without a partial save", async () => {
      const hash = await hashEmail("draft@example.com");
      const path = `/admin/history/${base64ToBase64Url(hash)}`;
      const pk = await getTestPrivateKey();
      const before = await getContactRecord(hash, pk);
      const adminNotes = "x".repeat(MAX_TEXTAREA_LENGTH + 1);
      const { response } = await adminFormPost(path, {
        adminNotes,
        visits: "17",
      });
      const html = await expectFormError(
        response,
        `Notes must be ${MAX_TEXTAREA_LENGTH} characters or fewer`,
      );
      expect(html).toContain(adminNotes);
      expect(html).toContain('value="17"');
      expect(await getContactRecord(hash, pk)).toEqual(before);
    });

    it("coerces blank/negative counters to zero", async () => {
      const pk = await getTestPrivateKey();
      const hash = await hashEmail("coerce@example.com");
      await adminFormPost(`/admin/history/${base64ToBase64Url(hash)}`, {
        adminBookingCount: "-5",
        publicBookingCount: "",
        visits: "4",
      });
      const record = await getContactRecord(hash, pk);
      expect(record.publicBookingCount).toBe(0);
      expect(record.adminBookingCount).toBe(0);
      expect(record.visits).toBe(4);
    });
  });
});

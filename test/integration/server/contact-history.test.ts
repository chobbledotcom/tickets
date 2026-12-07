import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { base64ToBase64Url } from "#crypto/utils.ts";
import {
  getContactRecord,
  hashEmail,
  saveContactRecord,
} from "#db/contact-preferences.ts";
import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { makeImage } from "#test-utils/admin-images.ts";
import {
  expectFlashRedirect,
  expectHtml,
  expectIncludesAll,
} from "#test-utils/assertions.ts";
import { getTestPrivateKey } from "#test-utils/crypto.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { adminFormPost, adminGet } from "#test-utils/session.ts";

const seededRecord = (overrides: Record<string, unknown> = {}) => ({
  adminBookingCount: 0,
  adminNotes: "",
  contactCount: 0,
  sentCount: 0,
  lastContact: "",
  lastSubject: "",
  publicBookingCount: 0,
  visits: 0,
  ...overrides,
});

/** Sits beside the story `@story:attendees.the-record-kept-about-someone`: these
 * own the branch cover, and the values a real form would block. */
describeWithEnv("server (/admin/history/:hmac)", { db: true }, () => {
  describe("GET", () => {
    it("renders the editor with the contact's counts, last-contacted and markdown note", async () => {
      const hash = await hashEmail("editme@example.com");
      await saveContactRecord(
        hash,
        seededRecord({
          adminBookingCount: 2,
          adminNotes: "**VIP** note",
          contactCount: 4,
          lastContact: "2026-06-01T10:00:00.000Z",
          lastSubject: "Hello",
          publicBookingCount: 5,
          visits: 9,
        }),
      );

      const param = base64ToBase64Url(hash);
      const html = await expectHtml(await adminGet(`/admin/history/${param}`), {
        contains: ["Contact record", "<strong>VIP</strong> note", param],
        notContains: ["Never"],
        status: 200,
      });
      expect(html).toMatch(/name="publicBookingCount"[^>]*value="5"/);
      expect(html).toMatch(/name="adminBookingCount"[^>]*value="2"/);
      expect(html).toMatch(/name="visits"[^>]*value="9"/);
    });

    it("resolves the saved note's img#N reference in the preview", async () => {
      const image = await makeImage("EditPoster");
      const hash = await hashEmail("editposter@example.com");
      await saveContactRecord(
        hash,
        seededRecord({
          adminNotes: `Hello. ![EditPoster](img#${image.id})`,
        }),
      );

      // The textarea legitimately shows the note's raw img#N source. The
      // preview beneath it renders the image.
      await expectHtml(
        await adminGet(`/admin/history/${base64ToBase64Url(hash)}`),
        {
          contains: [`<img src="/image/${image.filename}" alt="EditPoster">`],
          status: 200,
        },
      );
    });

    it("renders the private note in the shared markdown editor box, label without '(markdown)'", async () => {
      const param = base64ToBase64Url(await hashEmail("mdbox@example.com"));
      const html = await expectHtml(await adminGet(`/admin/history/${param}`), {
        contains: ["Private notes"],
        notContains: ["Private notes (markdown)"],
      });
      expect(html).toMatch(
        /<textarea[^>]*\bdata-markdown-preview\b[^>]*\bname="adminNotes"/,
      );
      expect(html).toMatch(
        new RegExp(
          `<textarea[^>]*\\bmaxlength="${MAX_TEXTAREA_LENGTH}"[^>]*\\bname="adminNotes"`,
        ),
      );
    });

    it("renders an empty record with a 'Never' placeholder and no note preview", async () => {
      // An unseen hash has no row at all, so every field is zero/empty.
      const param = base64ToBase64Url(await hashEmail("unseen@example.com"));
      const html = await expectHtml(await adminGet(`/admin/history/${param}`), {
        contains: ["Contact record", "Never"],
        notContains: ["Note preview"],
        status: 200,
      });
      expect(html).toMatch(/name="visits"[^>]*value="0"/);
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

    it("re-renders a rejected over-long note with its images resolved", async () => {
      const image = await makeImage("Note Poster");
      const hash = await hashEmail("noteposter@example.com");
      const { response } = await adminFormPost(
        `/admin/history/${base64ToBase64Url(hash)}`,
        {
          adminNotes: `![Note Poster](img#${image.id}) ${"x".repeat(MAX_TEXTAREA_LENGTH)}`,
          publicBookingCount: "4",
        },
      );
      // Re-rendered in place with an error, not redirected.
      expect(response.status).toBe(200);
      const html = await response.text();
      expectIncludesAll(html, [
        "characters or fewer",
        // The note preview renders the saved-but-rejected note, and its image
        // reference resolves through the image-url table like the GET path's.
        'class="contact-notes"',
        // renderMarkdown percent-encodes the image URL, so the filename's space
        // renders as %20.
        `<img src="/image/${encodeURI(image.filename)}" alt="Note Poster">`,
      ]);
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

    it("rejects an over-long note and persists nothing", async () => {
      const pk = await getTestPrivateKey();
      const hash = await hashEmail("toolong@example.com");
      const { response } = await adminFormPost(
        `/admin/history/${base64ToBase64Url(hash)}`,
        {
          adminNotes: "x".repeat(MAX_TEXTAREA_LENGTH + 1),
          publicBookingCount: "4",
        },
      );
      // Re-rendered in place with an error, not redirected.
      expect(response.status).toBe(200);
      assertStringIncludes(await response.text(), "characters or fewer");
      // The rejected submission wrote nothing.
      expect((await getContactRecord(hash, pk)).publicBookingCount).toBe(0);
    });
  });
});

import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { settings } from "#db/settings.ts";
import { getEffectiveDomain } from "#shared/config.ts";
import {
  seedDraft,
  seedListingWithAttendees,
  seedMarketingDraftWithUnsubscriber,
  seedSingleAttendeeListing,
  useResend,
} from "#test/integration/server/bulk-email/helpers.ts";
import { makeImage } from "#test-utils/admin-images.ts";
import { expectFlash } from "#test-utils/assertions/redirect.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import { expectIncludesAll, expectRedirect } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { adminFormPost, adminGet } from "#test-utils/session.ts";

/** Read the rendered preview page's HTML. */
const getPreviewHtml = async (): Promise<string> =>
  (await adminGet("/admin/emails/preview")).text();

/** Post a draft to the compose form, then read the resulting preview HTML. */
const postPreviewHtml = async (
  fields: Record<string, string>,
): Promise<string> => {
  await adminFormPost("/admin/emails/preview", fields);
  return getPreviewHtml();
};

/** Seed a draft targeting a listing id that doesn't exist (as if the
 * listing were deleted after the draft was saved), then read the preview. */
const staleListingDraftHtml = async (): Promise<string> => {
  await seedDraft({
    body: "Body",
    marketing: false,
    subject: "Subject",
    target: { kind: "listing", listingId: 987654 },
  });
  return getPreviewHtml();
};

describeWithEnv("server bulk email > preview", { db: true }, () => {
  describe("POST /admin/emails/preview", () => {
    it("saves the draft and redirects to the preview", async () => {
      const { response } = await adminFormPost("/admin/emails/preview", {
        audience: "active",
        body: "Hello everyone",
        subject: "News",
      });
      await expectFlashRedirect(
        "/admin/emails/preview",
        "Review your email below before sending.",
      )(response);
      expect(settings.bulkEmailDraft).not.toBe("");
    });

    it("defaults the audience when none is posted", async () => {
      const { response } = await adminFormPost("/admin/emails/preview", {
        body: "Hello",
        subject: "News",
      });
      expectRedirect(response, "/admin/emails/preview");
    });

    it("rejects an empty subject", async () => {
      const { response } = await adminFormPost("/admin/emails/preview", {
        audience: "active",
        body: "Body",
        subject: "",
      });
      expectRedirect(response, "/admin/emails?audience=active");
      expectFlash(response, "Subject is required", false);
      // The error is aimed at the compose form, so the page can show it
      // beside the field rather than only at the top.
      assertStringIncludes(
        response.headers.get("location") ?? "",
        "form=bulk-email",
      );
    });

    it("rejects a posted listing that no longer exists", async () => {
      const { response } = await adminFormPost("/admin/emails/preview", {
        body: "Body",
        listingId: "9999",
        subject: "Subject",
      });
      await expectFlashRedirect(
        "/admin/emails",
        "That listing no longer exists.",
        false,
      )(response);
    });

    it("rejects a posted non-positive listing id", async () => {
      const { response } = await adminFormPost("/admin/emails/preview", {
        body: "Body",
        listingId: "0",
        subject: "Subject",
      });
      await expectFlashRedirect(
        "/admin/emails",
        "That listing no longer exists.",
        false,
      )(response);
    });
  });

  describe("GET /admin/emails/preview", () => {
    it("redirects to compose when there is no draft", async () => {
      const response = await adminGet("/admin/emails/preview");
      expectRedirect(response, "/admin/emails");
    });

    it("renders the draft with a working send button when sendable", async () => {
      useResend();
      const listing = await seedListingWithAttendees();
      const html = await postPreviewHtml({
        body: "Hello **world**",
        listingId: String(listing.id),
        subject: "Big news",
      });
      expectIncludesAll(html, [
        "Big news",
        "<strong>world</strong>",
        "via Resend",
        'action="/admin/emails/send"',
        "Transactional / service email",
        'class="recipient-emails"',
        "alice@example.com, bob@example.com",
      ]);
    });

    it("BCCs several recipients from the owner's business email", async () => {
      useResend();
      settings.setForTest({ business_email: "owner@example.com" });
      const listing = await seedListingWithAttendees();
      const html = await postPreviewHtml({
        body: "Hello",
        listingId: String(listing.id),
        subject: "Big news",
      });
      expectIncludesAll(html, [
        "everyone in BCC",
        "Open a BCC draft to 2 recipients",
        "mailto:owner%40example.com?bcc=",
      ]);
    });

    it("addresses a lone recipient directly instead of using BCC", async () => {
      useResend();
      // A business email is set but must be ignored for a single recipient.
      settings.setForTest({ business_email: "owner@example.com" });
      const listing = await seedSingleAttendeeListing();
      const html = await postPreviewHtml({
        body: "Hello",
        listingId: String(listing.id),
        subject: "Big news",
      });
      expectIncludesAll(html, [
        "Open a draft to 1 recipient",
        "addressed straight to your one recipient",
        "mailto:alice%40example.com?",
      ]);
      assert(!html.includes("Open a BCC draft"));
      assert(!html.includes("everyone in BCC"));
    });

    it("resolves the picture reference in the mailto draft", async () => {
      useResend();
      const image = await makeImage("Poster [blue]");
      const listing = await seedSingleAttendeeListing();
      const html = await postPreviewHtml({
        body: `![Poster \\[blue\\]](img#${image.id})`,
        listingId: String(listing.id),
        subject: "Big news",
      });
      // The mailto draft reaches the owner's email app as text, so it names
      // the picture at its address on the site instead of its reference.
      assertStringIncludes(
        html,
        encodeURIComponent(
          `![Poster \\[blue\\]](https://${getEffectiveDomain()}/image/${image.filename})`,
        ),
      );
    });

    it("shows the picture in the message preview", async () => {
      useResend();
      const image = await makeImage("Poster");
      const listing = await seedSingleAttendeeListing();
      const html = await postPreviewHtml({
        body: `![Poster](img#${image.id})`,
        listingId: String(listing.id),
        subject: "Big news",
      });
      // The page resolves the reference to the picture's address on the site.
      assertStringIncludes(html, `src="/image/${image.filename}"`);
    });

    it("keeps a reference inside code as code in the mailto draft", async () => {
      useResend();
      const image = await makeImage("Poster");
      const listing = await seedSingleAttendeeListing();
      const html = await postPreviewHtml({
        body: `Write \`![Poster](img#${image.id})\` by hand: ![Poster](img#${image.id})`,
        listingId: String(listing.id),
        subject: "Big news",
      });
      // The code span is text the owner wrote as code, so the draft keeps it
      // written. The real reference still names the picture's address.
      expectIncludesAll(html, [
        encodeURIComponent(`Write \`![Poster](img#${image.id})\` by hand:`),
        encodeURIComponent(
          `![Poster](https://${getEffectiveDomain()}/image/${image.filename})`,
        ),
      ]);
    });

    it("omits the address list when there are no recipients", async () => {
      useResend();
      const html = await staleListingDraftHtml();
      assert(!html.includes('class="recipient-emails"'));
    });

    it("disables sending and explains marketing when not sendable", async () => {
      const listing = await seedListingWithAttendees();
      const html = await postPreviewHtml({
        body: "Promo time",
        listingId: String(listing.id),
        marketing: "1",
        subject: "Sale",
      });
      expectIncludesAll(html, [
        "Sending is disabled",
        "Marketing email",
        "unsubscribe footer is appended",
      ]);
    });

    it("shows the audience description for an audience send", async () => {
      useResend();
      await seedSingleAttendeeListing();
      const html = await postPreviewHtml({
        audience: "active",
        body: "Newsletter",
        subject: "Monthly news",
      });
      expectIncludesAll(html, [
        "Active listing attendees",
        "Everyone booked onto a listing that is currently active.",
        "1 recipient",
      ]);
      assert(!html.includes("1 recipients"));
    });

    /**
     * The skipped-count the preview only renders when somebody is being left
     * out. The story `attendees.writing-to-the-people-who-booked` tells the
     * same thing in the owner's terms; this owns the direct cover of the
     * branch, which a Cucumber journey may never be the only one of.
     */
    it("notes how many unsubscribed recipients are skipped", async () => {
      useResend();
      await seedMarketingDraftWithUnsubscriber();
      const html = await getPreviewHtml();
      expectIncludesAll(html, [
        "1 unsubscribed will be skipped",
        // The other attendee is still sendable, so the send is not empty.
        "1 recipient",
      ]);
    });

    it("skips nobody when the same audience gets a plain send", async () => {
      useResend();
      const listing = await seedMarketingDraftWithUnsubscriber();
      // Same audience, same unsubscriber, but not marketing. The
      // unsubscribed list does not apply, so nobody is left out.
      await seedDraft({
        body: "Body",
        marketing: false,
        subject: "Subject",
        target: { kind: "listing", listingId: listing.id },
      });

      const html = await getPreviewHtml();

      assert(!html.includes("will be skipped"));
      assertStringIncludes(html, "2 recipients");
    });

    it("labels a target whose listing has since been deleted", async () => {
      useResend();
      const html = await staleListingDraftHtml();
      assertStringIncludes(html, "Listing customers");
    });
  });
});

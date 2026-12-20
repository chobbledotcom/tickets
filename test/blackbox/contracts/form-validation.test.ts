/** Form refusals show the error on the page that owns the form. */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { SITE_PAGE_FORMS } from "#templates/fields/site.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import {
  boxText,
  formToken,
  idFromRedirect,
  loggedIn,
  refusedPage,
} from "#test/blackbox/settings.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { pageRegion, pageText } from "#test-utils/test-browser/parsing.ts";

describeWithEnv("declarative form route contracts", { db: true }, () => {
  it("routes invalid authed form POSTs to their declared error targets", async () => {
    const app = await loggedIn();
    const csrfToken = await formToken(app);

    const groupCreated = await app.postRaw("/admin/groups", {
      csrfToken,
      maxAttendees: "0",
      name: "Contract Group",
    });
    const groupId = idFromRedirect(groupCreated, "/admin/groups");

    const cases: readonly {
      action: string;
      body: Record<string, string>;
      expectedPath: string;
      flash: string;
      formId?: string;
    }[] = [
      {
        action: "/admin/settings",
        body: { currentPassword: "", newPassword: "", newPasswordConfirm: "" },
        expectedPath: "/admin/settings/account",
        flash: "required",
        formId: "settings-password",
      },
      {
        action: "/admin/users",
        body: { adminLevel: "superadmin", username: "newuser" },
        expectedPath: "/admin/users/new",
        flash: "Invalid role",
      },
      {
        action: "/admin/privacy/orphans",
        body: { action: "save", retention: "abc" },
        expectedPath: "/admin/privacy",
        flash: "how old records must be",
      },
      {
        action: "/admin/privacy/erase",
        body: { contactType: "fax", identifier: "123456" },
        expectedPath: "/admin/privacy",
        flash: "email or a phone number",
      },
      {
        action: "/admin/sms",
        body: { attendee: "1", listing: "1x", message: "Hi" },
        expectedPath: "/admin/sms",
        flash: "Invalid SMS target",
      },
      {
        action: "/admin/settings/email",
        body: { emailProvider: "invalid-provider" },
        expectedPath: "/admin/settings/emails",
        flash: "Invalid email provider",
        formId: "settings-email",
      },
      {
        action: "/admin/settings/sms-gateway",
        body: { smsGatewayPassphrase: "short", smsGatewayUsername: "user" },
        expectedPath: "/admin/settings/advanced",
        flash: "at least 12 characters",
        formId: "settings-sms-gateway",
      },
      {
        action: `/admin/groups/${groupId}/duplicate`,
        body: { newName: "" },
        expectedPath: `/admin/groups/${groupId}/duplicate`,
        flash: "New group name is required",
      },
      {
        action: "/admin/site",
        body: { websiteTitle: "x".repeat(251) },
        expectedPath: "/admin/site",
        flash: "250 characters or fewer",
      },
    ];

    for (const entry of cases) {
      const sent = await app.postRaw(entry.action, {
        csrfToken,
        ...entry.body,
      });
      const page = refusedPage(sent);
      const target = await app.get(entry.expectedPath);
      expect(pageText(pageRegion(page, "title", entry.action))).toBe(
        pageText(pageRegion(target, "title", entry.expectedPath)),
      );
      const selector = entry.formId ? `#${entry.formId} .error` : "div.error";
      expect(pageText(pageRegion(page, selector, entry.action))).toContain(
        entry.flash,
      );
    }
  });

  it("keeps only verified drafts and never echoes a refused recipient link", async () => {
    const owner = await loggedIn();
    const adminCsrf = await formToken(owner);
    await owner.postRaw("/admin/features/site", {
      csrfToken: adminCsrf,
      enabled: "true",
    });
    await owner.postRaw("/admin/settings/business-email", {
      businessEmail: "owner@example.com",
      csrfToken: adminCsrf,
    });
    await owner.postRaw(SITE_PAGE_FORMS.contact.toggle.action, {
      [SITE_PAGE_FORMS.contact.toggle.field]: "true",
      csrfToken: adminCsrf,
    });

    const visitor = createApp(inProcess);
    const contactInvalid = await visitor.submit(
      "/contact",
      { email: "bad", message: "Hello" },
      "/contact",
    );
    const draft = refusedPage(contactInvalid);
    expect(pageText(pageRegion(draft, "div.error", "contact error"))).toContain(
      "valid email address",
    );
    expect(boxText(draft.html, "email")).toBe("bad");
    expect(boxText(draft.html, "message")).toBe("Hello");

    const contactBadCsrf = await visitor.postRaw("/contact", {
      csrfToken: "bad-token",
      email: "a@b.test",
      message: "Hello",
    });
    const refused = refusedPage(contactBadCsrf, 403);
    expect(refused.html).toContain("Invalid or expired form");
    expect(boxText(refused.html, "email")).toBe("");
    expect(boxText(refused.html, "message")).toBe("");
    const retry = await visitor.submitPage(refused, "/contact", {
      email: "bad",
      message: "Retry",
    });
    expect(refusedPage(retry).html).toContain("valid email address");

    const unsubToken = await formToken(visitor, "/unsubscribe?email=hash1");
    const unsubMissing = await visitor.postRaw("/unsubscribe", {
      action: "unsubscribe",
      csrfToken: unsubToken,
    });
    const invalid = refusedPage(unsubMissing);
    expect(pageText(pageRegion(invalid, "div.error", "link error"))).toBe(
      "That link is invalid.",
    );

    const unsubBadCsrf = await createApp(inProcess).postRaw("/unsubscribe", {
      action: "unsubscribe",
      csrfToken: "bad-token",
      email: "hash1",
    });
    expect(refusedPage(unsubBadCsrf, 403).html).toContain(
      "Invalid or expired form. Please try again.",
    );
    expect(unsubBadCsrf.html).not.toContain("hash1");
    // Reopening the recipient link proves the invalid CSRF left them subscribed.
    const stillSubscribed = await visitor.get("/unsubscribe?email=hash1");
    expect(stillSubscribed.html).toContain('value="unsubscribe"');
    expect(stillSubscribed.html).not.toContain('value="resubscribe"');
  });
});

describeWithEnv(
  "declarative form route contracts (support enabled)",
  { db: true, env: { ADMIN_EMAIL_ADDRESS: "host@support.test" } },
  () => {
    it("shows support errors in place and rejects bad CSRF", async () => {
      const app = await loggedIn();
      const csrfToken = await formToken(app);
      await app.postRaw("/admin/settings/business-email", {
        businessEmail: "owner@example.com",
        csrfToken,
      });
      const sent = await app.postRaw("/admin/support", {
        csrfToken,
        message: "   ",
      });
      const support = refusedPage(sent);
      expect(support.html).toContain('action="/admin/support"');
      expect(pageText(pageRegion(support, "div.error", "message"))).toBe(
        "Please enter a message.",
      );
      const badCsrf = await app.postRaw("/admin/support", {
        csrfToken: "bad-token",
        message: "Help",
      });
      expect(refusedPage(badCsrf, 403).html).toContain("Invalid CSRF token");

      await app.submit("/admin/features/questions", { enabled: "true" });
      const missingParent = await app.postRaw(
        "/admin/questions/99999/answers",
        {
          csrfToken,
          text: "",
        },
      );
      refusedPage(missingParent, 404);
    });
  },
);

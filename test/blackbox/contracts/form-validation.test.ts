/** Form refusals that redirect with a flash or show the error directly. */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { SITE_PAGE_FORMS } from "#templates/fields/site.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import {
  followTo,
  formToken,
  idFromRedirect,
  loggedIn,
  redirectOf,
} from "#test/blackbox/settings.ts";
import { parseFlashCookie } from "#test-utils/assertions/redirect.ts";
import { describeWithEnv } from "#test-utils/db.ts";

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
        action: "/admin/privacy/erase",
        body: { contactType: "email", identifier: "x".repeat(251) },
        expectedPath: "/admin/privacy",
        flash: "250 characters or fewer",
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
      const url = new URL(redirectOf(sent), "http://localhost");
      expect(url.searchParams.get("form"), entry.action).toBe(
        entry.formId ?? null,
      );
      expect(url.hash, entry.action).toBe(
        entry.formId ? `#${entry.formId}` : "",
      );
      await followTo(app, sent, entry.expectedPath, entry.flash, "error");
    }
  });

  it("routes invalid public form POSTs and CSRF refusals via createFormRoute", async () => {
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
    await followTo(
      visitor,
      contactInvalid,
      "/contact",
      "valid email address",
      "error",
    );

    const contactBadCsrf = await visitor.postRaw("/contact", {
      csrfToken: "bad-token",
      email: "a@b.test",
      message: "Hello",
    });
    expect(contactBadCsrf.status).toBe(302);
    await followTo(visitor, contactBadCsrf, "/contact", "Invalid", "error");

    const unsubToken = await formToken(visitor, "/unsubscribe?email=hash1");
    const unsubMissing = await visitor.postRaw("/unsubscribe", {
      action: "unsubscribe",
      csrfToken: unsubToken,
    });
    expect(parseFlashCookie(unsubMissing)).toEqual({
      error: "That link is invalid.",
      formToken: undefined,
      info: undefined,
      result: undefined,
      success: undefined,
    });
    await followTo(
      visitor,
      unsubMissing,
      "/unsubscribe",
      "That link is invalid.",
      "error",
    );

    const unsubBadCsrf = await createApp(inProcess).postRaw("/unsubscribe", {
      action: "unsubscribe",
      csrfToken: "bad-token",
      email: "hash1",
    });
    expect(unsubBadCsrf.status).toBe(403);
    expect(unsubBadCsrf.html).toContain(
      "Invalid or expired form. Please try again.",
    );
    expect(unsubBadCsrf.html).not.toContain("hash1");
    expect(unsubBadCsrf.headers.getSetCookie().join("")).not.toContain(
      "flash_",
    );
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
    it("routes invalid /admin/support POSTs to /admin/support and rejects bad CSRF", async () => {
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
      await followTo(
        app,
        sent,
        "/admin/support",
        "Please enter a message.",
        "error",
      );
      const badCsrf = await app.postRaw("/admin/support", {
        csrfToken: "bad-token",
        message: "Help",
      });
      expect(badCsrf.status).toBe(403);
      expect(badCsrf.html).toContain("Invalid CSRF token");

      await app.submit("/admin/features/questions", { enabled: "true" });
      const missingParent = await app.postRaw(
        "/admin/questions/99999/answers",
        {
          csrfToken,
          text: "",
        },
      );
      expect(missingParent.status).toBe(404);
    });
  },
);

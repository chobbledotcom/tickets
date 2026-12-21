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
import {
  TEST_ADMIN_PASSWORD,
  TEST_ADMIN_USERNAME,
} from "#test-utils/internal.ts";
import { jsonRequest, mockRequest } from "#test-utils/request.ts";
import { pageRegion, pageText } from "#test-utils/test-browser/parsing.ts";

describeWithEnv("declarative form route contracts", { db: true }, () => {
  it("accepts a signed login form sent as multipart data", async () => {
    const visitor = createApp(inProcess);
    const body = new FormData();
    body.append("csrfToken", await formToken(visitor, "/admin"));
    body.append("username", TEST_ADMIN_USERNAME);
    body.append("password", TEST_ADMIN_PASSWORD);
    const login = await visitor.postMultipart("/admin/login", body);
    expect(login.status).toBe(303);
    expect((await visitor.get("/admin/settings")).status).toBe(200);
  });

  it("rejects malformed multipart logins and uploads before the CSRF check", async () => {
    const owner = await loggedIn();
    for (const [path, cookie] of [
      ["/admin/login", ""],
      ["/admin/images", owner.cookieHeader()],
    ] as const) {
      const request = mockRequest(path, {
        body: "no boundary",
        headers: {
          "content-type": "multipart/form-data",
          ...(cookie ? { cookie } : {}),
        },
        method: "POST",
      });
      const answer = await inProcess(request);
      expect(answer.status).toBe(400);
      expect(answer.headers.get("x-content-type-options")).toBe("nosniff");
      expect(await answer.text()).toBe("Invalid form data");
    }
  });

  it("rejects JSON check-ins before it looks up the ticket or asks for a login", async () => {
    const request = jsonRequest("/checkin/unknown-ticket", {
      body: { checkIn: true },
      method: "POST",
    });
    const answer = await inProcess(request);
    expect(answer.status).toBe(415);
    expect(answer.headers.get("x-frame-options")).toBe("DENY");
    expect(await answer.text()).toBe("Invalid Content-Type");
  });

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

  it("keeps the first group save and refuses a stale draft until the operator opens the latest version", async () => {
    const owner = await loggedIn();
    const created = await owner.postRaw("/admin/groups", {
      csrfToken: await formToken(owner),
      maxAttendees: "0",
      name: "Original group",
    });
    const edit = `/admin/groups/${idFromRedirect(created, "/admin/groups")}/edit`;
    const initial = await owner.get(edit);
    const first = await owner.submitPage(initial, edit, { name: "First save" });
    expect(first.status).toBe(303);
    const invalid = refusedPage(
      await owner.submitPage(initial, edit, { name: "" }),
    );
    const stale = refusedPage(
      await owner.submitPage(invalid, edit, { name: "Other draft" }),
      409,
    );
    expect(stale.html).toContain("Someone else changed this item.");
    expect(stale.html).toContain(`href="${edit}"`);
    expect(boxText(stale.html, "name")).toBe("Other draft");
    expect((await owner.submitPage(stale, edit)).status).toBe(409);
    const fresh = await owner.get(edit);
    expect(boxText(fresh.html, "name")).toBe("First save");
    expect(
      (await owner.submitPage(fresh, edit, { name: "Reviewed" })).status,
    ).toBe(303);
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

    const trailingSlash = await visitor.postRaw("/contact/", {
      csrfToken: await formToken(visitor, "/contact"),
      email: "not-an-address",
      message: "Keep my draft",
    });
    expect(boxText(refusedPage(trailingSlash).html, "message")).toBe(
      "Keep my draft",
    );

    const contactBadCsrf = await visitor.postRaw("/contact/", {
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

    const hash = btoa("x".repeat(32));
    const link = `/unsubscribe?email=${encodeURIComponent(hash)}`;
    const unsubToken = await formToken(visitor, link);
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
      email: hash,
    });
    expect(refusedPage(unsubBadCsrf, 403).html).toContain(
      "Invalid or expired form. Please try again.",
    );
    expect(unsubBadCsrf.html).not.toContain(hash);
    // Reopening the recipient link proves the invalid CSRF left them subscribed.
    const stillSubscribed = await visitor.get(link);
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

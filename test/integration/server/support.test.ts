/**
 * Tests for the admin Support page routes
 * GET /admin/support — page render (404 when the feature is off)
 * POST /admin/support — message delivery to the host
 *
 * Sits beside the story `@story:pages.asking-the-host-for-help`: the story
 * owns the owner's journey through the rendered page and form, so these own
 * the requests only a crafted POST can make — a missing CSRF token, an
 * injected submitter email the form never offered, a message past the
 * textarea's browser-enforced limit, the disabled-form POST 404 guards, and
 * the Guide sub-nav link when the host listens.
 */

import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { spy, stub } from "@std/testing/mock";
import { settings } from "#db/settings.ts";
import { handleRequest } from "#routes";
import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { expectFlash } from "#test-utils/assertions/redirect.ts";
import { expectRedirect } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import { installRecordingFetch } from "#test-utils/mocks.ts";
import { mockFormRequest } from "#test-utils/request.ts";
import { adminFormPost, adminGet, testCookie } from "#test-utils/session.ts";
import { connectResendProvider } from "#test-utils/settings.ts";

const ADMIN_ENV = { ADMIN_EMAIL_ADDRESS: "host@support.test" };

/** Stub fetch so the Resend email endpoint answers; records request bodies. */
const installSupportFetch = (status = 200) =>
  installRecordingFetch((url) =>
    url.includes("api.resend.com") ? new Response(null, { status }) : null,
  );

/** Configure the email provider so support messages can be delivered. */
const configureEmail = async (): Promise<void> => {
  await settings.update.businessEmail("owner@example.com");
  await connectResendProvider();
};

describeWithEnv(
  "server (admin support, enabled)",
  { db: true, env: ADMIN_ENV },
  () => {
    describe("GET /admin/support", () => {
      it("shows the Support link in the Guide sub-nav", async () => {
        // The story proves the link is gone when the host is silent; this
        // owns the other side of that branch — the link when they listen.
        const response = await adminGet("/admin/guide");
        const html = await response.text();
        assertStringIncludes(html, 'href="/admin/support"');
      });
    });

    describe("POST /admin/support", () => {
      it("ignores any submitted email and sends from the business email", async () => {
        await configureEmail();
        const mock = installSupportFetch();
        try {
          await adminFormPost("/admin/support", {
            email: "attacker@evil.test",
            message: "Please help me",
          });
          expect(mock.emailCall()?.body?.reply_to).toBe("owner@example.com");
        } finally {
          mock.restore();
        }
      });

      it("flashes failure copy when the email provider refuses the message", async () => {
        await configureEmail();
        const mock = installSupportFetch(422);
        try {
          const { response } = await adminFormPost("/admin/support", {
            message: "Please help me",
          });
          expectRedirect(response, "/admin/support");
          expectFlash(
            response,
            expect.stringContaining("Please try again later."),
            false,
          );
        } finally {
          mock.restore();
        }
      });

      it("warns against resending when the email provider returns 500", async () => {
        await configureEmail();
        const mock = installSupportFetch(500);
        try {
          const { response } = await adminFormPost("/admin/support", {
            message: "Please help me",
          });
          expectRedirect(response, "/admin/support");
          expectFlash(
            response,
            expect.stringContaining("Do not send it again."),
            false,
          );
        } finally {
          mock.restore();
        }
      });

      it("still reports success if recording the submission timestamp fails", async () => {
        await configureEmail();
        const mock = installSupportFetch(200);
        using _recordStub = stub(
          settings.update,
          "supportFormLastSubmitted",
          () => Promise.reject(new Error("db busy")),
        );
        using _errorSpy = spy(console, "error");
        try {
          const { response } = await adminFormPost("/admin/support", {
            message: "Please help me",
          });
          expectRedirect(response, "/admin/support");
          expectFlash(
            response,
            expect.stringContaining("Your message has been sent"),
            true,
          );
        } finally {
          mock.restore();
        }
      });

      it("rejects a message that exceeds the maximum length", async () => {
        // The browser's own maxlength rule blocks this send; only a crafted
        // POST can reach the server-side length check.
        await settings.update.businessEmail("owner@example.com");
        const { response } = await adminFormPost("/admin/support", {
          message: "x".repeat(MAX_TEXTAREA_LENGTH + 1),
        });
        expectRedirect(response, "/admin/support");
        expectFlash(
          response,
          expect.stringContaining("characters or fewer"),
          false,
        );
      });

      it("404s when the form is not active (no business email)", async () => {
        // The page renders no form in this state, so no browser could send
        // this POST; only a crafted request reaches the guard.
        const { response } = await adminFormPost("/admin/support", {
          message: "Help",
        });
        expect(response.status).toBe(404);
      });

      it("requires a CSRF token", async () => {
        const cookie = await testCookie();
        const response = await handleRequest(
          mockFormRequest("/admin/support", { message: "Help" }, cookie),
        );
        expect(response.status).toBe(403);
        assertStringIncludes(await response.text(), "Invalid CSRF token");
      });
    });
  },
);

describeWithEnv("server (admin support, disabled)", { db: true }, () => {
  it("POST 404s when ADMIN_EMAIL_ADDRESS is unset", async () => {
    // No page exists to render a form, so no browser could send this POST.
    using _env = withEnv({ ADMIN_EMAIL_ADDRESS: undefined });
    const { response } = await adminFormPost("/admin/support", {
      message: "Help",
    });
    expect(response.status).toBe(404);
  });
});

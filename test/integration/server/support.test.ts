/**
 * Tests for the admin Support page routes
 * GET /admin/support — page render (404 when the feature is off)
 * POST /admin/support — message delivery to the host
 *
 * Sits beside the story `@story:pages.asking-the-host-for-help` and the
 * declarative form contracts: these own an injected submitter email the form
 * never offered, the disabled-form POST 404 guards, and the Guide sub-nav link
 * when the host listens.
 */

import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { settings } from "#db/settings.ts";
import { sql } from "#db/sql.ts";
import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import {
  expectFormError,
  expectRedirectWithFlash,
} from "#test-utils/assertions/redirect.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withDbFault } from "#test-utils/db-fault.ts";
import { withEnv } from "#test-utils/env.ts";
import { installRecordingFetch, withMocks } from "#test-utils/mocks.ts";
import { adminFormPost, adminGet } from "#test-utils/session.ts";
import { connectResendProvider } from "#test-utils/settings.ts";

const ADMIN_ENV = { ADMIN_EMAIL_ADDRESS: "host@support.test" };

/** Stub fetch so the Resend email endpoint answers; records request bodies. */
const installSupportFetch = () =>
  installRecordingFetch((url) =>
    url.includes("api.resend.com") ? new Response(null, { status: 200 }) : null,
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

      it("keeps a successful send when the reminder timestamp fails", async () => {
        await configureEmail();
        await withMocks(installSupportFetch, async (mock) => {
          const { response } = await withDbFault(
            sql`CREATE TRIGGER refuse_reminder BEFORE INSERT ON settings
              WHEN NEW.key = 'support_form_last_submitted'
              BEGIN SELECT RAISE(ABORT, 'timestamp unavailable'); END`,
            "refuse_reminder",
            () => adminFormPost("/admin/support", { message: "Help" }),
          );
          expectRedirectWithFlash(
            "/admin/support",
            "Your message has been sent",
          )(response);
          expect(
            mock.calls.filter(({ url }) => url.includes("api.resend.com")),
          ).toHaveLength(1);
        });
      });

      it("refuses an oversized message before delivery to the host", async () => {
        await configureEmail();
        const mock = installSupportFetch();
        try {
          const { response } = await adminFormPost("/admin/support", {
            message: "x".repeat(MAX_TEXTAREA_LENGTH + 1),
          });
          await expectFormError(response, "characters or fewer");
          expect(mock.calls).toEqual([]);
        } finally {
          mock.restore();
        }
      });

      it("reports that support cannot send without a provider", async () => {
        await settings.update.businessEmail("owner@example.com");
        const { response } = await adminFormPost("/admin/support", {
          message: "Help",
        });
        await expectFormError(response, "your message could not be sent", 503);
      });

      it("404s when the form is not active (no business email)", async () => {
        // The page renders no form in this state, so no browser could send
        // this POST; only a crafted request reaches the guard.
        const { response } = await adminFormPost("/admin/support", {
          message: "Help",
        });
        expect(response.status).toBe(404);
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

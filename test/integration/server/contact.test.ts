import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { setAdminFeatureEnabled } from "#db/admin-features.ts";
import { settings } from "#db/settings.ts";
import { handleRequest } from "#routes";
import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import {
  expectFlash,
  followRedirectWithFlash,
} from "#test-utils/assertions/redirect.ts";
import {
  expectIncludesAll,
  expectRedirect,
  getHeader,
} from "#test-utils/assertions.ts";
import { extractCsrfToken } from "#test-utils/csrf.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { installRecordingFetch } from "#test-utils/mocks.ts";
import { mockFormRequest, mockRequest } from "#test-utils/request.ts";
import {
  activateContactForm,
  CONTACT_OWNER_EMAIL,
  enablePublicSite,
} from "#test-utils/settings.ts";

const BOTPOISON_ENV = {
  BOTPOISON_PUBLIC_KEY: "pk_test_public",
  BOTPOISON_SECRET_KEY: "sk_test_secret",
};

/** Install a fetch stub that answers the Botpoison verify and Resend endpoints.
 * Records request bodies so tests can assert what was sent. */
const installContactFetch = (opts: { botpoisonOk: boolean }) =>
  installRecordingFetch((url) => {
    if (url.includes("api.botpoison.com")) {
      return new Response(JSON.stringify({ ok: opts.botpoisonOk }));
    }
    if (url.includes("api.resend.com")) {
      return new Response(null, { status: 200 });
    }
    return null;
  });

/** Fetch /contact and pull the CSRF token out of the rendered form. */
const contactCsrf = async (): Promise<string> => {
  const response = await handleRequest(mockRequest("/contact"));
  const token = extractCsrfToken(await response.text());
  if (!token) throw new Error("No CSRF token on /contact");
  return token;
};

/** Run `body` with the contact Botpoison/email fetch mocked, restoring after. */
const withContactFetch = async (
  opts: Parameters<typeof installContactFetch>[0],
  body: (mock: ReturnType<typeof installContactFetch>) => Promise<void>,
): Promise<void> => {
  const mock = installContactFetch(opts);
  try {
    await body(mock);
  } finally {
    mock.restore();
  }
};

/** POST the contact form with a fresh CSRF token plus the given fields. */
const postContactForm = async (
  fields: Record<string, string>,
): Promise<Response> => {
  const csrfToken = await contactCsrf();
  return handleRequest(mockFormRequest("/contact", { csrfToken, ...fields }));
};

/** Activate the form, GET /contact, assert it renders, and return the HTML. */
const renderActiveContactForm = async (): Promise<string> => {
  await activateContactForm();
  const response = await handleRequest(mockRequest("/contact"));
  const html = await response.text();
  expect(response.status).toBe(200);
  assertStringIncludes(html, 'action="/contact"');
  return html;
};

/** Set contact page text, GET /contact, and assert the Botpoison widget markup
 * is absent. The "form omitted" tests (toggle off, or no business email) both
 * render the page with contact text but without an active form, so the
 * `data-botpoison-public-key` attribute must not be emitted. */
const expectContactFormOmitted = async (): Promise<void> => {
  await settings.update.contactPageText("Just some text");
  const response = await handleRequest(mockRequest("/contact"));
  const html = await response.text();
  assert(!html.includes("data-botpoison-public-key"));
};

/** Submit the contact form with an invalid email and assert the server rejects
 * it (redirect + flash) without making any external call. `fields` carries any
 * extra form fields — Botpoison-configured tests pass `_botpoison: "solved"`
 * to prove email validation short-circuits ahead of Botpoison verify. */
const expectInvalidEmailRejected = async (
  mock: ReturnType<typeof installContactFetch>,
  fields: Record<string, string> = {},
): Promise<void> => {
  const response = await postContactForm({
    ...fields,
    email: "not-an-email",
    message: "Hello!",
  });
  expectRedirect(response, "/contact");
  expectFlash(response, "Please enter a valid email address.", false);
  expect(mock.calls.length).toBe(0);
};

describeWithEnv(
  "server (public contact form, Botpoison configured)",
  { db: true, env: BOTPOISON_ENV },
  () => {
    describe("GET /contact", () => {
      it("renders the form with the public key and widget script when active", async () => {
        const html = await renderActiveContactForm();
        expectIncludesAll(html, [
          'data-botpoison-public-key="pk_test_public"',
          "/contact.js",
          'name="email"',
          'name="message"',
        ]);
      });

      it("shows the Contact link in the public nav even without text", async () => {
        await activateContactForm();
        const response = await handleRequest(mockRequest("/"));
        const html = await response.text();
        assertStringIncludes(html, 'href="/contact"');
      });

      it("renders both contact text and the form together", async () => {
        await activateContactForm();
        await settings.update.contactPageText("Reach us anytime");
        const response = await handleRequest(mockRequest("/contact"));
        const html = await response.text();
        expectIncludesAll(html, [
          "Reach us anytime",
          "data-botpoison-public-key",
        ]);
      });

      it("puts the website title in the page title without a site-name heading", async () => {
        await activateContactForm();
        await settings.update.websiteTitle("Acme Tickets");
        const response = await handleRequest(mockRequest("/contact"));
        const html = await response.text();
        assertStringIncludes(html, "<title>Contact - Acme Tickets</title>");
        expect(html).not.toContain("<h1>Acme Tickets</h1>");
      });

      it("omits the form when the toggle is off", async () => {
        await enablePublicSite();
        await settings.update.businessEmail(CONTACT_OWNER_EMAIL);
        await expectContactFormOmitted();
      });

      it("omits the form when no business email is set", async () => {
        await enablePublicSite();
        await settings.update.contactFormEnabled(true);
        await expectContactFormOmitted();
      });
    });

    describe("Content-Security-Policy", () => {
      it("allows the Botpoison API in connect-src when configured", async () => {
        const response = await handleRequest(mockRequest("/"));
        const csp = getHeader(response, "content-security-policy");
        assertStringIncludes(
          csp,
          "connect-src 'self' https://api.botpoison.com",
        );
      });
    });

    // Botpoison solved/rejected flows and crafted POST guards that the JS-less
    // Cucumber journey does not submit.
    describe("POST /contact", () => {
      it("restores only the email after a refused submission", async () => {
        await activateContactForm();
        const response = await postContactForm({
          email: "not-an-email",
          message: "Private question",
        });
        const page = await followRedirectWithFlash(response, handleRequest);
        const html = await page.text();
        assertStringIncludes(html, 'value="not-an-email"');
        expect(html).not.toContain("Private question");
      });

      it("delivers a submission whose puzzle was solved and verified", async () => {
        await activateContactForm();
        await withContactFetch({ botpoisonOk: true }, async (mock) => {
          const response = await postContactForm({
            _botpoison: "solved",
            email: "visitor@external.test",
            message: "Hello!",
          });
          expectRedirect(response, "/contact");
          expectFlash(response, "Message sent");
          expect(mock.emailCall()?.body?.to).toEqual([CONTACT_OWNER_EMAIL]);
          expect(mock.emailCall()?.body?.reply_to).toBe(
            "visitor@external.test",
          );
        });
      });

      it("does not send and flashes an error when verification fails", async () => {
        await activateContactForm();
        await withContactFetch({ botpoisonOk: false }, async (mock) => {
          const response = await postContactForm({
            _botpoison: "bad",
            email: "visitor@example.com",
            message: "Hello!",
          });
          expectRedirect(response, "/contact");
          expectFlash(
            response,
            expect.stringContaining("Could not verify your submission."),
            false,
          );
          expect(mock.emailCall()).toBe(undefined);
        });
      });

      it("rejects an invalid email without verifying", async () => {
        await activateContactForm();
        await withContactFetch({ botpoisonOk: true }, async (mock) => {
          await expectInvalidEmailRejected(mock, { _botpoison: "solved" });
        });
      });

      it("rejects an empty message", async () => {
        await activateContactForm();
        await withContactFetch({ botpoisonOk: true }, async () => {
          const response = await postContactForm({
            _botpoison: "solved",
            email: "visitor@example.com",
            message: "   ",
          });
          expectRedirect(response, "/contact");
          expectFlash(response, "Please enter a message.", false);
        });
      });

      it("rejects a message that exceeds the maximum length", async () => {
        await activateContactForm();
        await withContactFetch({ botpoisonOk: true }, async (mock) => {
          const response = await postContactForm({
            _botpoison: "solved",
            email: "visitor@example.com",
            message: "x".repeat(MAX_TEXTAREA_LENGTH + 1),
          });
          expectRedirect(response, "/contact");
          expectFlash(
            response,
            expect.stringContaining("characters or fewer"),
            false,
          );
          expect(mock.calls.length).toBe(0);
        });
      });

      it("redirects to login when the public site is disabled", async () => {
        await activateContactForm();
        await setAdminFeatureEnabled("site", false);
        const response = await handleRequest(
          mockFormRequest("/contact", {
            email: "visitor@example.com",
            message: "Hello!",
          }),
        );
        expectRedirect(response, "/admin/login");
      });

      it("redirects with an error on an invalid CSRF token", async () => {
        await activateContactForm();
        const response = await handleRequest(
          mockFormRequest("/contact", {
            _botpoison: "solved",
            csrfToken: "invalid",
            email: "visitor@example.com",
            message: "Hello!",
          }),
        );
        expectRedirect(response, "/contact");
        expectFlash(response, expect.stringContaining("Invalid"), false);
      });

      it("404s when the form is not active", async () => {
        await enablePublicSite();
        const response = await handleRequest(
          mockFormRequest("/contact", {
            email: "visitor@example.com",
            message: "Hello!",
          }),
        );
        expect(response.status).toBe(404);
      });
    });

    describe("contact route dispatch", () => {
      it("404s sub-paths under /contact", async () => {
        await activateContactForm();
        const response = await handleRequest(mockRequest("/contact/extra"));
        expect(response.status).toBe(404);
      });

      it("404s unsupported methods on /contact", async () => {
        await activateContactForm();
        const response = await handleRequest(
          mockRequest("/contact", { method: "PUT" }),
        );
        expect(response.status).toBe(404);
      });
    });
  },
);

describeWithEnv(
  "server (public contact form, Botpoison not configured)",
  { db: true },
  () => {
    it("renders the form without the Botpoison widget", async () => {
      const html = await renderActiveContactForm();
      expectIncludesAll(html, ['name="email"', 'name="message"']);
      assert(!html.includes("data-botpoison-public-key"));
      assert(!html.includes("/contact.js"));
    });

    it("still validates the email field", async () => {
      await activateContactForm();
      await withContactFetch({ botpoisonOk: false }, async (mock) => {
        await expectInvalidEmailRejected(mock);
      });
    });

    it("404s when the form is not enabled", async () => {
      await enablePublicSite();
      await settings.update.businessEmail(CONTACT_OWNER_EMAIL);
      const response = await handleRequest(
        mockFormRequest("/contact", {
          email: "visitor@example.com",
          message: "Hello!",
        }),
      );
      expect(response.status).toBe(404);
    });

    it("omits the Botpoison connect-src from the CSP", async () => {
      await enablePublicSite();
      const response = await handleRequest(mockRequest("/"));
      const csp = getHeader(response, "content-security-policy");
      assert(!csp.includes("api.botpoison.com"));
    });
  },
);

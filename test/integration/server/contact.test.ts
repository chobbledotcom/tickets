import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { setAdminFeatureEnabled } from "#db/admin-features.ts";
import { settings } from "#db/settings.ts";
import { handleRequest } from "#routes";
import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { boxText } from "#test/blackbox/settings.ts";
import {
  expectFlash,
  expectFormError,
} from "#test-utils/assertions/redirect.ts";
import {
  expectIncludesAll,
  expectRedirect,
  expectSeeOther,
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
const installContactFetch = (opts: {
  botpoisonOk: boolean;
  botpoisonStatus?: number;
}) =>
  installRecordingFetch((url) => {
    if (url.includes("api.botpoison.com")) {
      return new Response(JSON.stringify({ ok: opts.botpoisonOk }), {
        status: opts.botpoisonStatus ?? 200,
      });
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

    // Botpoison solved/rejected flows, short-circuit ordering, and disabled-form
    // guards that the JS-less Cucumber journey does not submit.
    describe("POST /contact", () => {
      it("delivers a submission whose puzzle was solved and verified", async () => {
        await activateContactForm();
        await withContactFetch({ botpoisonOk: true }, async (mock) => {
          const response = await postContactForm({
            _botpoison: "solved",
            email: "visitor@external.test",
            message: "Hello!",
          });
          expectSeeOther(response, "/contact");
          expectFlash(response, "Message sent");
          expect(mock.emailCall()?.body?.to).toEqual([CONTACT_OWNER_EMAIL]);
          expect(mock.emailCall()?.body?.reply_to).toBe(
            "visitor@external.test",
          );
        });
      });

      for (const [reason, botpoisonStatus, status] of [
        ["a rejected puzzle", 200, 422],
        ["a verifier outage", 503, 502],
      ] as const) {
        it(`keeps the draft but does not send after ${reason}`, async () => {
          await activateContactForm();
          const options = { botpoisonOk: false, botpoisonStatus };
          await withContactFetch(options, async (mock) => {
            const response = await postContactForm({
              _botpoison: "bad",
              email: "visitor@example.com",
              message: "Hello!",
            });
            const html = await expectFormError(
              response,
              "Could not verify your submission.",
              status,
            );
            expect(boxText(html, "email")).toBe("visitor@example.com");
            expect(boxText(html, "message")).toBe("Hello!");
            expect(mock.emailCall()).toBe(undefined);
          });
        });
      }

      for (const [email, message, error] of [
        [
          "not-an-email",
          `  <draft> & ${"漢字".repeat(4000)}  `,
          "valid email address",
        ],
        [
          "visitor@example.com",
          "x".repeat(MAX_TEXTAREA_LENGTH + 1),
          "characters or fewer",
        ],
      ] as const) {
        it(`skips Botpoison and delivery on refusal: ${error}`, async () => {
          await activateContactForm();
          await withContactFetch({ botpoisonOk: true }, async (mock) => {
            const response = await postContactForm({
              _botpoison: "solved",
              email,
              message,
            });
            const html = await expectFormError(response, error);
            expect(boxText(html, "email")).toBe(email);
            expect(boxText(html, "message")).toBe(message);
            expect(html).not.toContain("<draft>");
            expect(mock.calls).toEqual([]);
          });
        });
      }

      it("rejects a forged form before verification or delivery", async () => {
        await activateContactForm();
        await withContactFetch({ botpoisonOk: true }, async (mock) => {
          const response = await postContactForm({
            _botpoison: "forged-solution",
            csrfToken: "wrong-token",
            email: "forged@example.com",
            message: "Forged question",
          });
          const html = await expectFormError(
            response,
            "Invalid or expired",
            403,
          );
          for (const field of [
            "forged@",
            "Forged question",
            "forged-solution",
          ]) {
            expect(html).not.toContain(field);
          }
          expect(mock.calls).toEqual([]);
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

      it("lists the allowed methods on /contact", async () => {
        await activateContactForm();
        const response = await handleRequest(
          mockRequest("/contact", { method: "PUT" }),
        );
        expect(response.status).toBe(405);
        expect(response.headers.get("allow")).toBe("GET, POST");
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

    it("keeps the draft when no email provider is available", async () => {
      await enablePublicSite();
      await settings.update.businessEmail(CONTACT_OWNER_EMAIL);
      await settings.update.contactFormEnabled(true);
      const response = await postContactForm({
        email: "visitor@example.com",
        message: "A question",
      });
      const html = await expectFormError(response, "could not be sent", 503);
      expect(boxText(html, "message")).toBe("A question");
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

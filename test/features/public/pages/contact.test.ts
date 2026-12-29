import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { handlePublicContactSubmit } from "#features/public/pages.ts";
import { signCsrfToken } from "#shared/csrf.ts";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import { makeImage } from "#test-utils/admin-images.ts";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import {
  expectRedirectWithFlash,
  FLASH_TEST_ID,
  flashCookieHeader,
} from "#test-utils/assertions/redirect.ts";
import { inputNamed } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { installRecordingFetch, withMocks } from "#test-utils/mocks.ts";
import { mockFormRequest } from "#test-utils/request.ts";
import { activateContactForm, enablePublicSite } from "#test-utils/settings.ts";

const BOTPOISON_ENV = {
  BOTPOISON_PUBLIC_KEY: "pk_test_public",
  BOTPOISON_SECRET_KEY: "sk_test_secret",
};

const submitContact = async (
  fields: Record<string, string>,
  csrfToken?: string,
): Promise<Response> =>
  handlePublicContactSubmit(
    mockFormRequest("/contact", {
      ...fields,
      csrfToken: csrfToken ?? (await signCsrfToken()),
    }),
  );

const withContactProvider = (
  verify: boolean,
  emailStatus: number,
  body: () => Promise<void>,
): Promise<void> =>
  withMocks(
    () =>
      installRecordingFetch((url) => {
        if (url.includes("api.botpoison.com")) {
          return new Response(JSON.stringify({ ok: verify }));
        }
        if (url.includes("api.resend.com")) {
          return new Response(null, { status: emailStatus });
        }
        return null;
      }),
    body,
  );

describeWithEnv(
  "public contact submission",
  { db: true, env: BOTPOISON_ENV },
  () => {
    for (const extra of [0, 1]) {
      it(`contact email ${extra === 0 ? "at" : "above"} the single-line limit`, async () => {
        await activateContactForm();
        await withContactProvider(true, 200, async () => {
          const response = await submitContact({
            _botpoison: "solved",
            email: `${"a".repeat(64)}@${"b".repeat(60)}.${"c".repeat(60)}.${"d".repeat(59 + extra)}.com`,
            message: "Hello!",
          });
          expectRedirectWithFlash(
            "/contact",
            extra === 0
              ? "Message sent"
              : expect.stringContaining(
                  `${MAX_INPUT_LENGTH} characters or fewer`,
                ),
            extra === 0,
          )(response);
        });
      });
    }

    it("rejects an invalid email at the contact page", async () => {
      await activateContactForm();
      const response = await submitContact({
        email: "invalid",
        message: "Hello!",
      });

      expectRedirectWithFlash(
        "/contact",
        "Please enter a valid email address.",
        false,
      )(response);
    });

    it("rejects an empty message at the contact page", async () => {
      await activateContactForm();
      const response = await submitContact({
        email: "visitor@example.com",
        message: "",
      });

      expectRedirectWithFlash(
        "/contact",
        "Please enter a message.",
        false,
      )(response);
    });

    it("returns a failed puzzle to the contact page", async () => {
      await activateContactForm();
      await withContactProvider(false, 200, async () => {
        const response = await submitContact({
          _botpoison: "bad",
          email: "visitor@example.com",
          message: "Hello!",
        });

        expectRedirectWithFlash(
          "/contact",
          "Could not verify your submission. Please try again.",
          false,
        )(response);
      });
    });

    it("returns a delivery failure to the contact page", async () => {
      await activateContactForm();
      await withContactProvider(true, 422, async () => {
        const response = await submitContact({
          _botpoison: "solved",
          email: "visitor@example.com",
          message: "Hello!",
        });

        expectRedirectWithFlash(
          "/contact",
          expect.stringContaining("Please try again later."),
          false,
        )(response);
      });
    });

    it("warns against sending again if the email provider might have accepted it", async () => {
      await activateContactForm();
      await withContactProvider(true, 500, async () => {
        const response = await submitContact({
          _botpoison: "solved",
          email: "visitor@example.com",
          message: "Hello!",
        });

        expectRedirectWithFlash(
          "/contact",
          expect.stringContaining("Do not send it again."),
          false,
        )(response);
      });
    });

    it("returns a successful submission to the contact page", async () => {
      await activateContactForm();
      await withContactProvider(true, 200, async () => {
        const response = await submitContact({
          _botpoison: "solved",
          email: "visitor@example.com",
          message: "Hello!",
        });

        expectRedirectWithFlash("/contact", "Message sent", true)(response);
      });
    });

    it("returns an invalid token to the contact page", async () => {
      await activateContactForm();
      const response = await submitContact(
        { email: "visitor@example.com", message: "Hello!" },
        "invalid",
      );

      expectRedirectWithFlash(
        "/contact",
        expect.stringContaining("Invalid"),
        false,
      )(response);
    });

    it("returns not found when the contact page is empty", async () => {
      await enablePublicSite();
      const response = await awaitTestRequest("/contact");
      expect(response.status).toBe(404);
    });

    it("shows contact text without the form", async () => {
      const { settings } = await import("#db/settings.ts");
      await enablePublicSite();
      await settings.update.contactPageText("Write to the team.");
      const response = await awaitTestRequest("/contact");
      const html = await response.text();

      expect(response.status).toBe(200);
      assertStringIncludes(html, "Write to the team.");
      assert(!html.includes('action="/contact"'));
    });

    it("renders the contact text's img#N reference as the image's uid URL", async () => {
      const { settings } = await import("#db/settings.ts");
      await enablePublicSite();
      const image = await makeImage("ContactPoster");
      await settings.update.contactPageText(
        `Reach us.![ContactPoster](img#${image.id})`,
      );
      const response = await awaitTestRequest("/contact");
      const html = await response.text();

      expect(response.status).toBe(200);
      assertStringIncludes(
        html,
        `<img src="/image/${image.filename}" alt="ContactPoster">`,
      );
      assert(!html.includes("img#"));
    });

    it("shows the active form without contact text", async () => {
      await activateContactForm();
      const response = await awaitTestRequest("/contact");
      expect(response.status).toBe(200);
      const html = await response.text();
      assertStringIncludes(html, 'action="/contact"');
      assertStringIncludes(
        inputNamed(html, "email"),
        `maxlength="${MAX_INPUT_LENGTH}"`,
      );
    });

    it("shows success and error messages after redirects", async () => {
      await activateContactForm();
      const success = await awaitTestRequest(
        `/contact?flash=${FLASH_TEST_ID}`,
        { cookie: flashCookieHeader("Sent") },
      );
      assertStringIncludes(await success.text(), "Sent");

      const error = await awaitTestRequest(`/contact?flash=${FLASH_TEST_ID}`, {
        cookie: flashCookieHeader("Try again", false),
      });
      assertStringIncludes(await error.text(), "Try again");
    });
  },
);

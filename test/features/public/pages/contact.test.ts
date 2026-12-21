import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { signCsrfToken } from "#shared/csrf.ts";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import { makeImage } from "#test-utils/admin-images.ts";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import {
  expectFormError,
  expectRedirectWithFlash,
  FLASH_TEST_ID,
  flashCookieHeader,
} from "#test-utils/assertions/redirect.ts";
import { inputNamed } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { installRecordingFetch, withMocks } from "#test-utils/mocks.ts";
import { activateContactForm, enablePublicSite } from "#test-utils/settings.ts";

const BOTPOISON_ENV = {
  BOTPOISON_PUBLIC_KEY: "pk_test_public",
  BOTPOISON_SECRET_KEY: "sk_test_secret",
};

const submitContact = async (
  fields: Record<string, string>,
): Promise<Response> =>
  awaitTestRequest("/contact", {
    data: { ...fields, csrfToken: await signCsrfToken() },
  });

const submitSolvedContact = () =>
  submitContact({
    _botpoison: "solved",
    email: "visitor@example.com",
    message: "Hello!",
  });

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
    it("returns a failed puzzle to the contact page", async () => {
      await activateContactForm();
      await withContactProvider(false, 200, async () => {
        const response = await submitContact({
          _botpoison: "bad",
          email: "visitor@example.com",
          message: "Hello!",
        });

        await expectFormError(
          response,
          "Could not verify your submission. Please try again.",
        );
      });
    });

    it("keeps a refused message for correction", async () => {
      await activateContactForm();
      await withContactProvider(true, 422, async () => {
        const response = await submitSolvedContact();

        const html = await expectFormError(
          response,
          "Please try again later.",
          502,
        );
        expect(html).toContain('value="visitor@example.com"');
        expect(html).toContain("Hello!</textarea>");
      });
    });

    it("warns against sending again if the email company might have accepted it", async () => {
      await activateContactForm();
      await withContactProvider(true, 500, async () => {
        const response = await submitSolvedContact();
        const html = await expectFormError(
          response,
          "Do not send it again.",
          502,
        );
        expect(html).not.toContain("Please try again later.");
        expect(html).not.toContain("Message sent");
      });
    });

    it("returns a successful submission to the contact page", async () => {
      await activateContactForm();
      await withContactProvider(true, 200, async () => {
        const response = await submitSolvedContact();

        expectRedirectWithFlash("/contact", "Message sent")(response);
      });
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

    it("shows the success message after a redirect", async () => {
      await activateContactForm();
      const success = await awaitTestRequest(
        `/contact?flash=${FLASH_TEST_ID}`,
        { cookie: flashCookieHeader("Sent") },
      );
      assertStringIncludes(await success.text(), "Sent");
    });
  },
);

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { hashEmail, isHashUnsubscribed } from "#db/contact-preferences.ts";
import { settings } from "#db/settings.ts";
import { resetI18nForTest } from "#i18n";
import { handleRequest } from "#routes";
import { signCsrfToken } from "#shared/csrf.ts";
import {
  expectFormError,
  followRedirectWithFlash,
} from "#test-utils/assertions/redirect.ts";
import { expectHtmlResponse } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import { mockFormRequest, mockRequest } from "#test-utils/request.ts";

const getUnsubscribe = (query = ""): Promise<Response> =>
  handleRequest(mockRequest(`/unsubscribe${query}`));

const postUnsubscribe = async (
  data: Record<string, string>,
): Promise<Response> =>
  handleRequest(
    mockFormRequest("/unsubscribe", {
      csrfToken: await signCsrfToken(),
      ...data,
    }),
  );

// Sits beside `@story:attendees.asking-to-be-left-alone` and the declarative
// form contracts; these own the website-title render and I18N_REPLACEMENTS
// rebrand copy.
describeWithEnv("routes (unsubscribe)", { db: true }, () => {
  it("offers no controls and records no opt-out for a truncated email link", async () => {
    const hash = await hashEmail("truncated@example.com");
    const email = hash.slice(0, -1);
    const page = await getUnsubscribe(`?email=${encodeURIComponent(email)}`);
    const html = await expectHtmlResponse(
      page,
      200,
      "This link is invalid or incomplete.",
    );
    expect(html).not.toContain('action="/unsubscribe"');
    expect(html).not.toContain(email);
    const response = await postUnsubscribe({ action: "unsubscribe", email });
    await expectFormError(response, "That link is invalid.", 422);
    expect(await isHashUnsubscribed(email)).toBe(false);
    expect(await isHashUnsubscribed(hash)).toBe(false);
  });

  describe("GET /unsubscribe", () => {
    it("includes the website title when one is set", async () => {
      settings.setForTest({ website_title: "Acme Tickets" });
      const response = await getUnsubscribe();
      await expectHtmlResponse(
        response,
        200,
        "Email preferences - Acme Tickets",
      );
    });
  });

  describe("POST /unsubscribe", () => {
    it("an operator rebrand changes the route flash copy", async () => {
      const hash = await hashEmail("rebrand@example.com");
      using _env = withEnv({ I18N_REPLACEMENTS: "marketing|newsletter" });
      resetI18nForTest();
      try {
        const response = await postUnsubscribe({
          action: "unsubscribe",
          email: hash,
        });
        expect(response.status).toBe(303);
        const followed = await followRedirectWithFlash(response, handleRequest);
        await expectHtmlResponse(
          followed,
          200,
          "You've unsubscribed from our newsletter emails.",
        );
      } finally {
        resetI18nForTest();
      }
    });
  });
});

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { hashEmail, isHashUnsubscribed } from "#db/contact-preferences.ts";
import { settings } from "#db/settings.ts";
import { resetI18nForTest, t } from "#i18n";
import { handleRequest } from "#routes";
import { signCsrfToken } from "#shared/csrf.ts";
import {
  expectRedirectWithFlash,
  followRedirectWithFlash,
  parseFlashCookie,
} from "#test-utils/assertions/redirect.ts";
import { expectHtmlResponse, expectRedirect } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import type { TestFormValues } from "#test-utils/form-values.ts";
import { mockFormRequest, mockRequest } from "#test-utils/request.ts";

const getUnsubscribe = (query = ""): Promise<Response> =>
  handleRequest(mockRequest(`/unsubscribe${query}`));

const postUnsubscribe = async (
  data: TestFormValues,
  csrf?: string,
): Promise<Response> => {
  const token = csrf ?? (await signCsrfToken());
  return handleRequest(
    mockFormRequest("/unsubscribe", { csrfToken: token, ...data }),
  );
};

// A refusal must not attach a saved copy of the email link to the flash.
const expectUnsubscribeRefusal =
  (location: string, error: string) => (response: Response) => {
    expectRedirectWithFlash(location, error, false)(response);
    expect(parseFlashCookie(response)).toEqual({ error });
  };

// Sits beside `@story:attendees.asking-to-be-left-alone`, which owns the
// customer's GET renders and POST actions; these own the website-title render,
// I18N_REPLACEMENTS rebrand, and crafted POST guards.
describeWithEnv("routes (unsubscribe)", { db: true }, () => {
  it("offers no actions and records no opt-out for a broken link", async () => {
    const hash = await hashEmail("truncated@example.com");
    const expectInvalidLink = expectUnsubscribeRefusal(
      "/unsubscribe",
      t("unsubscribe.invalid_link_flash"),
    );
    for (const email of [
      "",
      hash.slice(0, -1),
      ` ${hash}`,
      `-${hash.slice(1)}`,
      `${hash.slice(0, -2)}B=`,
    ]) {
      const page = await getUnsubscribe(`?email=${encodeURIComponent(email)}`);
      const html = await expectHtmlResponse(
        page,
        200,
        t("unsubscribe.invalid_link"),
      );
      expect(html).not.toContain('action="/unsubscribe"');
      const refusal = await postUnsubscribe({
        action: "unsubscribe",
        email,
        returnUrl: "/",
      });
      expectInvalidLink(refusal);
      expect(await isHashUnsubscribed(email)).toBe(false);
    }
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
    it("explains a POST with no hash instead of acting", async () => {
      // Unreachable through the rendered page (its forms always carry the
      // hash), so this stays a direct contract with no story scenario.
      const response = await postUnsubscribe({ action: "unsubscribe" });
      expectRedirect(response, "/unsubscribe");
      const followed = await followRedirectWithFlash(response, handleRequest);
      await expectHtmlResponse(
        followed,
        200,
        t("unsubscribe.invalid_link_flash"),
      );
    });

    it("refuses an unknown, empty or repeated action without changing preferences", async () => {
      const email = await hashEmail("reader@example.com");
      const expectRefused = expectUnsubscribeRefusal(
        `/unsubscribe?email=${encodeURIComponent(email)}`,
        t("unsubscribe.invalid_action_flash"),
      );
      for (const action of [
        "other",
        "",
        " forget ",
        ["unsubscribe", "forget"],
      ]) {
        const refusal = await postUnsubscribe({
          action,
          email,
          returnUrl: "/",
        });
        expectRefused(refusal);
        expect(await isHashUnsubscribed(email)).toBe(false);
      }
    });

    it("shows the rebranded opt-out confirmation for a legacy form", async () => {
      const hash = await hashEmail("rebrand@example.com");
      using _env = withEnv({ I18N_REPLACEMENTS: "marketing|newsletter" });
      resetI18nForTest();
      try {
        const response = await postUnsubscribe({ email: hash });
        expect(await isHashUnsubscribed(hash)).toBe(true);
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

    it("rejects an invalid CSRF token", async () => {
      const hash = await hashEmail("nope@example.com");
      const response = await postUnsubscribe(
        { action: "unsubscribe", email: hash },
        "bad-token",
      );
      const html = await expectHtmlResponse(
        response,
        403,
        t("error.csrf_invalid"),
      );
      expect(html).not.toContain(hash);
      expect(response.headers.getSetCookie().join("")).not.toContain("flash_");
      expect(await isHashUnsubscribed(hash)).toBe(false);
    });
  });
});

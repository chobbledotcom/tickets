import { assert } from "@std/assert";
import { expect } from "@std/expect";
import { afterEach, beforeEach, describe, it } from "@std/testing/bdd";
import { insertImageRecord } from "#db/images.ts";
import { updateListing } from "#db/listings/records.ts";
import { resetI18nForTest } from "#i18n";
import { handleRequest } from "#routes";
import { setDemoModeForTest } from "#shared/demo/mode.ts";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import { runWithStorageConfig } from "#shared/storage.ts";
import { nonEmptyString } from "#shared/validation/string.ts";
import {
  RESET_DATABASE_PHRASE,
  RESET_PHRASE_MISMATCH_ERROR,
} from "#templates/admin/settings/database-reset.tsx";
import { assertPublicHtml } from "#test-utils/assertions/html.ts";
import {
  expectDatabaseResetRedirect,
  expectFlash,
  expectRedirectWithFlash,
  followRedirectWithFlash,
} from "#test-utils/assertions/redirect.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import {
  expectHtmlResponse,
  expectIncludesAll,
  inputNamed,
} from "#test-utils/assertions.ts";
import { extractCsrfToken } from "#test-utils/csrf.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { withEnv } from "#test-utils/env.ts";
import { TEST_STORAGE_ZONE } from "#test-utils/internal.ts";
import { installUrlHandler, withFetchMock } from "#test-utils/mocks.ts";
import { mockFormRequest, mockRequest } from "#test-utils/request.ts";
import { adminGet, testCookie, testCsrfToken } from "#test-utils/session.ts";
import { invalidateTestDbCache } from "#test-utils/test-state.ts";

describeWithEnv("server (demo reset)", { db: true }, () => {
  beforeEach(() => {
    setDemoModeForTest(false);
  });

  afterEach(() => {
    setDemoModeForTest(false);
  });

  describe("GET /demo/reset", () => {
    it("returns 404 when demo mode is off", async () => {
      const response = await handleRequest(mockRequest("/demo/reset"));
      expect(response.status).toBe(404);
    });

    it("returns 404 when demo mode is off even for authenticated admin", async () => {
      const response = await adminGet("/demo/reset");
      expect(response.status).toBe(404);
    });

    it("shows reset page when demo mode is on", async () => {
      setDemoModeForTest(true);
      await assertPublicHtml(
        "/demo/reset",
        "Reset Database",
        "confirmPhrase",
        RESET_DATABASE_PHRASE,
        "Confirmation phrase",
        'autocomplete="off"',
      );
    });
  });

  /** Get CSRF token from demo reset page and post form with given fields */
  async function submitDemoResetForm(
    fields: Record<string, string>,
  ): Promise<Response> {
    const getResponse = await handleRequest(mockRequest("/demo/reset"));
    const html = await getResponse.text();
    const csrfToken = extractCsrfToken(html)!;
    return handleRequest(
      mockFormRequest("/demo/reset", { ...fields, csrfToken }),
    );
  }

  describe("POST /demo/reset", () => {
    it("returns 404 when demo mode is off", async () => {
      const response = await handleRequest(
        mockFormRequest("/demo/reset", {
          confirmPhrase: RESET_DATABASE_PHRASE,
        }),
      );
      expect(response.status).toBe(404);
    });

    it("returns 404 when demo mode is off even for authenticated admin", async () => {
      const response = await handleRequest(
        mockFormRequest(
          "/demo/reset",
          {
            confirmPhrase: RESET_DATABASE_PHRASE,
            csrfToken: await testCsrfToken(),
          },
          await testCookie(),
        ),
      );
      expect(response.status).toBe(404);
    });

    it("rejects missing CSRF token in demo mode", async () => {
      setDemoModeForTest(true);
      const response = await handleRequest(
        mockFormRequest("/demo/reset", {
          confirmPhrase: RESET_DATABASE_PHRASE,
        }),
      );
      expect(response.status).toBe(302);
      expectFlash(
        response,
        expect.stringContaining("Invalid or expired form"),
        false,
      );
    });

    it("rejects invalid CSRF token in demo mode", async () => {
      setDemoModeForTest(true);
      const response = await handleRequest(
        mockFormRequest("/demo/reset", {
          confirmPhrase: RESET_DATABASE_PHRASE,
          csrfToken: "invalid-token",
        }),
      );
      expect(response.status).toBe(302);
      expectFlash(
        response,
        expect.stringContaining("Invalid or expired form"),
        false,
      );
    });

    it("rejects a missing, blank or incorrect confirmation phrase", async () => {
      setDemoModeForTest(true);
      for (const confirmPhrase of [
        undefined,
        "",
        "wrong phrase",
        RESET_DATABASE_PHRASE.toLowerCase(),
        RESET_DATABASE_PHRASE.slice(0, -1),
      ]) {
        const response = await submitDemoResetForm(
          confirmPhrase === undefined ? {} : { confirmPhrase },
        );
        await expectFlashRedirect(
          "/demo/reset",
          RESET_PHRASE_MISMATCH_ERROR,
          false,
          "",
        )(response);
      }
    });

    it("uses the site label for a long phrase and leaves the box empty", async () => {
      setDemoModeForTest(true);
      using _env = withEnv({ I18N_REPLACEMENTS: "phrase|code" });
      resetI18nForTest();
      try {
        const response = await submitDemoResetForm({
          confirmPhrase: "x".repeat(MAX_INPUT_LENGTH + 1),
        });
        const page = await followRedirectWithFlash(response, handleRequest);
        const html = await expectHtmlResponse(
          page,
          200,
          `Confirmation code must be ${MAX_INPUT_LENGTH} characters or fewer`,
          '<label for="confirm_phrase">Confirmation code</label>',
        );
        expect(inputNamed(html, "confirmPhrase")).not.toContain("value=");
      } finally {
        resetI18nForTest();
      }
    });

    it("resets database and redirects to setup in demo mode", async () => {
      setDemoModeForTest(true);
      const response = await submitDemoResetForm({
        confirmPhrase: RESET_DATABASE_PHRASE,
      });

      expectDatabaseResetRedirect(response);
      invalidateTestDbCache();
    });

    it("deletes storage files for all listings during reset", async () => {
      setDemoModeForTest(true);

      const listing = await createTestListing({ maxAttendees: 10 });
      await updateListing(listing.id, {
        attachmentName: "doc.pdf",
        attachmentUrl: "reset-attachment.pdf",
      });
      await insertImageRecord({
        filename: nonEmptyString("reset-image.jpg"),
        filenameThumb: nonEmptyString("reset-image-thumb.jpg"),
        name: "Reset image",
      });

      await runWithStorageConfig(TEST_STORAGE_ZONE, () =>
        withFetchMock(async (originalFetch) => {
          const deletedUrls: string[] = [];
          installUrlHandler(originalFetch, (url) => {
            if (url.includes("storage.bunnycdn.com")) {
              deletedUrls.push(url);
              return Promise.resolve(
                new Response(JSON.stringify({ HttpCode: 200 }), {
                  status: 200,
                }),
              );
            }
            return null;
          });

          const response = await submitDemoResetForm({
            confirmPhrase: RESET_DATABASE_PHRASE,
          });

          expectRedirectWithFlash("/setup/", "Database reset")(response);
          expect(deletedUrls.some((u) => u.includes("reset-image.jpg"))).toBe(
            true,
          );
          expect(
            deletedUrls.some((u) => u.includes("reset-image-thumb.jpg")),
          ).toBe(true);
          expect(
            deletedUrls.some((u) => u.includes("reset-attachment.pdf")),
          ).toBe(true);
        }),
      );

      invalidateTestDbCache();
    });
  });

  describe("login page demo reset link", () => {
    it("does not show reset link when demo mode is off", async () => {
      const response = await handleRequest(mockRequest("/admin/login"));
      const html = await response.text();
      assert(!html.includes("/demo/reset"));
    });

    it("shows reset link when demo mode is on", async () => {
      setDemoModeForTest(true);
      const response = await handleRequest(mockRequest("/admin/login"));
      const html = await response.text();
      expectIncludesAll(html, ['href="/demo/reset"', "Reset database"]);
    });
  });

  describe("shared form component", () => {
    it("admin settings page uses shared reset form", async () => {
      const response = await adminGet("/admin/settings/advanced");
      const html = await expectHtmlResponse(response, 200, "Reset Database");
      expectIncludesAll(html, [RESET_DATABASE_PHRASE, "confirmPhrase"]);
    });

    it("demo reset page uses shared reset form", async () => {
      setDemoModeForTest(true);
      await assertPublicHtml(
        "/demo/reset",
        "Reset Database",
        RESET_DATABASE_PHRASE,
        "confirmPhrase",
      );
    });
  });
});

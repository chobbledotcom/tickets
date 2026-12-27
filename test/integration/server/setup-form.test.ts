import { expect } from "@std/expect";
import { beforeEach, describe, it } from "@std/testing/bdd";
import { handleRequest } from "#routes";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { getAllActivityLog } from "#test-utils/activity-log.ts";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import { assertPublicHtml } from "#test-utils/assertions/html.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import { expectFormErrorPage, expectRedirect } from "#test-utils/assertions.ts";
import {
  extractCsrfToken,
  extractInputValue,
  hasCheckedInput,
  hasSelectedOption,
} from "#test-utils/csrf.ts";
import { createTestDb, describeWithEnv, resetDb } from "#test-utils/db.ts";
import { TEST_ADMIN_USERNAME } from "#test-utils/internal.ts";
import {
  mockFormRequest,
  mockRequest,
  mockSetupFormRequest,
} from "#test-utils/request.ts";
import { reloginAsAdmin } from "#test-utils/session.ts";

describeWithEnv("server (setup form)", { db: true }, () => {
  const submitSetupForm = async (
    fields: Record<string, string>,
  ): Promise<Response> => {
    const getResponse = await handleRequest(mockRequest("/setup/"));
    const csrfToken = extractCsrfToken(await getResponse.text());
    expect(csrfToken).not.toBeNull();
    return handleRequest(mockSetupFormRequest(fields, csrfToken as string));
  };

  const submitSetupFormWithDefaults = (
    overrides: Record<string, string> = {},
  ): Promise<Response> =>
    submitSetupForm({
      adminPassword: "mypassword123",
      adminPasswordConfirm: "mypassword123",
      adminUsername: TEST_ADMIN_USERNAME,
      country: "GB",
      ...overrides,
    });

  const expectSetupViaBrowser = async (setupUrl: string): Promise<void> => {
    const getResponse = await handleRequest(
      new Request(setupUrl, { headers: { host: "localhost" }, method: "GET" }),
    );
    expect(getResponse.status).toBe(200);
    const csrfToken = extractCsrfToken(await getResponse.text());
    expect(csrfToken).not.toBeNull();
    const postResponse = await handleRequest(
      mockSetupFormRequest(
        {
          adminPassword: "mypassword123",
          adminPasswordConfirm: "mypassword123",
          adminUsername: TEST_ADMIN_USERNAME,
          country: "GB",
        },
        csrfToken as string,
      ),
    );
    expectRedirect(postResponse, /^\/setup\/complete$/);
  };

  describe("when setup not complete", () => {
    beforeEach(async () => {
      resetDb();
      await createTestDb();
    });

    it("GET /setup/ shows setup page", async () => {
      await assertPublicHtml(
        "/setup/",
        "Initial setup",
        "Admin password",
        "Your country",
        "Data controller agreement",
      );
    });

    it("GET /setup (without trailing slash) shows setup page", async () => {
      await assertPublicHtml("/setup", "Initial setup");
    });

    it("POST /setup/ with valid data completes setup", async () => {
      const response = await submitSetupFormWithDefaults({ country: "US" });
      expectRedirect(response, /^\/setup\/complete$/);
    });

    const csrfCases: readonly (readonly [string, string | undefined])[] = [
      ["POST /setup/ without CSRF token rejects request", undefined],
      [
        "POST /setup/ with invalid CSRF token rejects request",
        "wrong-token-in-form",
      ],
    ];
    for (const [label, csrfToken] of csrfCases) {
      it(label, async () => {
        const response = await handleRequest(
          mockFormRequest("/setup/", {
            adminPassword: "mypassword123",
            adminPasswordConfirm: "mypassword123",
            adminUsername: TEST_ADMIN_USERNAME,
            country: "US",
            ...(csrfToken ? { csrfToken } : {}),
          }),
        );
        await expectFlashRedirect(
          "/setup/",
          expect.stringContaining("Invalid or expired form"),
          false,
        )(response);
      });
    }

    type ValidationCase = readonly [string, Record<string, string>, string];
    const validationCases: readonly ValidationCase[] = [
      [
        "POST /setup/ with empty password shows validation error",
        { adminPassword: "", adminPasswordConfirm: "" },
        "Admin password",
      ],
      [
        "POST /setup/ rejects a short password even if both entries match",
        { adminPassword: "1234567", adminPasswordConfirm: "1234567" },
        "Password must be at least 8 characters",
      ],
      [
        "POST /setup/ checks the minimum before a mismatch",
        { adminPassword: "1234567" },
        "Password must be at least 8 characters",
      ],
      [
        "POST /setup/ checks consent before the minimum and a mismatch",
        { acceptAgreement: "", adminPassword: "1234567" },
        "must accept the Data controller agreement",
      ],
      [
        "POST /setup/ checks a missing confirmation before consent",
        { acceptAgreement: "", adminPasswordConfirm: "" },
        "Confirm admin password * is required",
      ],
      [
        "POST /setup/ checks a mismatch before the country",
        { adminPasswordConfirm: "x", country: "XX" },
        "Passwords do not match",
      ],
      [
        "POST /setup/ with invalid country shows error",
        { country: "XX" },
        "valid country",
      ],
      [
        "POST /setup/ without accepting agreement shows error",
        { acceptAgreement: "" },
        "must accept the Data controller agreement",
      ],
    ];
    for (const [label, overrides, message] of validationCases) {
      it(label, async () => {
        const response = await submitSetupFormWithDefaults(overrides);
        await expectFormErrorPage(response, message);
      });
    }

    it("keeps the username and country but not passwords or consent on retry", async () => {
      const app = createApp(inProcess);
      const page = await app.submit("/setup/", {
        acceptAgreement: "yes",
        adminPassword: "first-secret",
        adminPasswordConfirm: "second-secret",
        adminUsername: "firstowner",
        country: "us",
      });
      expect(page.status).toBe(400);
      expect(page.html).toContain("Passwords do not match");
      expect(extractInputValue(page.html, "adminUsername")).toBe("firstowner");
      expect(hasSelectedOption(page.html, "US")).toBe(true);
      expect(hasCheckedInput(page.html, "acceptAgreement", "yes")).toBe(false);
      expect(page.html).not.toContain("first-secret");
      expect(page.html).not.toContain("second-secret");

      const retry = await app.submitPage(page, "/setup/", {
        acceptAgreement: "yes",
        adminPassword: "new-password",
        adminPasswordConfirm: "new-password",
      });
      expect(retry.location).toBe("/setup/complete");
    });

    it("POST /setup/ normalizes lowercase country to uppercase", async () => {
      const response = await submitSetupFormWithDefaults({ country: "us" });
      expectRedirect(response, /^\/setup\/complete$/);
    });

    it("PUT /setup/ redirects to /setup/ (unsupported method)", async () => {
      const response = await awaitTestRequest("/setup/", { method: "PUT" });
      expectRedirect(response, /^\/setup$/);
    });

    const browserPaths: readonly (readonly [string, "/setup/" | "/setup"])[] = [
      ["setup form works with full browser flow simulation", "/setup/"],
      [
        "setup form works when accessed via /setup (no trailing slash)",
        "/setup",
      ],
    ];
    for (const [title, path] of browserPaths) {
      it(title, async () => {
        await expectSetupViaBrowser(`http://localhost${path}`);
      });
    }

    it("GET /setup/complete redirects to setup when not yet complete", async () => {
      const response = await handleRequest(mockRequest("/setup/complete"));
      expectRedirect(response, /^\/setup\/$/);
    });

    it("logs activity when setup is completed", async () => {
      await submitSetupFormWithDefaults({ country: "US" });
      await reloginAsAdmin("mypassword123");
      const logs = await getAllActivityLog();
      expect(
        logs.some((l) => l.message.includes("Initial setup completed")),
      ).toBe(true);
    });

    it("POST /setup/ with empty country defaults to GB", async () => {
      const response = await submitSetupFormWithDefaults({ country: "" });
      expectRedirect(response, /^\/setup\/complete$/);
    });
  });

  describe("when setup already complete", () => {
    it("GET /setup/ redirects to home", async () => {
      const response = await handleRequest(mockRequest("/setup/"));
      expectRedirect(response, /^\/$/);
    });

    it("POST /setup/ redirects to home", async () => {
      const response = await handleRequest(
        mockFormRequest("/setup/", {
          adminPassword: "newpassword123",
          adminPasswordConfirm: "newpassword123",
          country: "FR",
        }),
      );
      expectRedirect(response, /^\/$/);
    });

    it("GET /setup/complete shows success page when setup is done", async () => {
      await assertPublicHtml(
        "/setup/complete",
        "Setup complete",
        'href="/admin/login"',
        "Log in",
      );
    });
  });
});

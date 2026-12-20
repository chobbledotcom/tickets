import { expect } from "@std/expect";
import { beforeEach, describe, it } from "@std/testing/bdd";
import { handleRequest } from "#routes";
import { getAllActivityLog } from "#test-utils/activity-log.ts";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import { assertPublicHtml } from "#test-utils/assertions/html.ts";
import { expectFormError } from "#test-utils/assertions/redirect.ts";
import { expectRedirect, expectSeeOther } from "#test-utils/assertions.ts";
import {
  extractCsrfToken,
  extractInputValue,
  hasSelectedOption,
} from "#test-utils/csrf.ts";
import { createTestDb, describeWithEnv, resetDb } from "#test-utils/db.ts";
import { TEST_ADMIN_USERNAME } from "#test-utils/internal.ts";
import { mockPublicFormRequest } from "#test-utils/mocks.ts";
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
    expectSeeOther(postResponse, /^\/setup\/complete$/);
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
      expectSeeOther(response, /^\/setup\/complete$/);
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
            adminUsername: "forged-name",
            country: "US",
            ...(csrfToken ? { csrfToken } : {}),
          }),
        );
        const html = await expectFormError(response, "Invalid or expired", 403);
        expect(html).not.toContain("forged-name");
        expect(html).not.toContain("mypassword123");
        expect(hasSelectedOption(html, "GB")).toBe(true);
        expect(hasSelectedOption(html, "US")).toBe(false);
        const retry = await handleRequest(
          mockSetupFormRequest({}, extractCsrfToken(html)!),
        );
        await expectFormError(retry, "Admin username");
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
        await expectFormError(response, expect.stringContaining(message));
      });
    }

    it("restores the username and country but never either password", async () => {
      const response = await submitSetupFormWithDefaults({
        adminPasswordConfirm: "not-the-password",
        adminUsername: "Draft-Owner",
        country: "fr",
      });
      const html = await expectFormError(response, "do not match");
      expect(extractInputValue(html, "adminUsername")).toBe("Draft-Owner");
      expect(hasSelectedOption(html, "FR")).toBe(true);
      expect(hasSelectedOption(html, "GB")).toBe(false);
      expect(html).not.toContain("mypassword123");
      expect(html).not.toContain("not-the-password");
      const retry = await handleRequest(
        mockSetupFormRequest(
          {
            adminPassword: "newpassword123",
            adminPasswordConfirm: "newpassword123",
            adminUsername: "Draft-Owner",
            country: "FR",
          },
          extractCsrfToken(html)!,
        ),
      );
      expectSeeOther(retry, "/setup/complete");
    });

    it("POST /setup/ normalizes lowercase country to uppercase", async () => {
      const response = await submitSetupFormWithDefaults({ country: "us" });
      expectSeeOther(response, /^\/setup\/complete$/);
    });

    it("PUT /setup/ lists the supported methods", async () => {
      const response = await awaitTestRequest("/setup/", { method: "PUT" });
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("GET, POST");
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

    it("returns an unknown setup page to the setup form before activation", async () => {
      const response = await handleRequest(mockRequest("/setup/account"));
      expectRedirect(response, /^\/setup$/);
    });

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
      expectSeeOther(response, /^\/setup\/complete$/);
    });
  });

  describe("when setup already complete", () => {
    it("GET /setup/ redirects to home", async () => {
      const response = await handleRequest(mockRequest("/setup/"));
      expectRedirect(response, /^\/$/);
    });

    it("checks CSRF before it reports that setup is complete", async () => {
      const refused = await handleRequest(mockFormRequest("/setup/"));
      await expectFormError(refused, "Invalid or expired", 403);
      const response = await handleRequest(
        await mockPublicFormRequest("/setup/", {
          adminPassword: "newpassword123",
          adminPasswordConfirm: "newpassword123",
          country: "FR",
        }),
      );
      const html = await expectFormError(response, "already set up", 409);
      expect(html).toContain('href="/admin/login"');
      expect(html).not.toContain('name="adminPassword"');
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

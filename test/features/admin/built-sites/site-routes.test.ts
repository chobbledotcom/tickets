import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { findBuiltSiteById } from "#db/built-sites.ts";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import {
  expectFormError,
  FLASH_TEST_ID,
  flashCookieHeader,
} from "#test-utils/assertions/redirect.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import {
  expectHtmlResponse,
  expectIncludesAll,
  expectStatus,
} from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createTestBuiltSite,
  deleteTestBuiltSite,
  updateTestBuiltSite,
} from "#test-utils/db-helpers/built-sites.ts";
import { withEnv } from "#test-utils/env.ts";
import {
  adminFormPost,
  adminGet,
  createTestManagerSession,
  testCookie,
} from "#test-utils/session.ts";
import { builtSitesTestEnv } from "./env.ts";

describeWithEnv("server (admin built sites)", builtSitesTestEnv, () => {
  describe("GET /admin/built-sites/:id/:tab", () => {
    it("shows edit form with pre-filled values", async () => {
      const site = await createTestBuiltSite({
        hostingId: "54321",
        name: "Edit Me",
        siteUrl: "https://editme.b-cdn.net",
      });
      const response = await adminGet(`/admin/built-sites/${site.id}`);
      await expectHtmlResponse(
        response,
        200,
        "Edit Me",
        "https://editme.b-cdn.net",
        "54321",
      );
    });

    it("renders tab links but only loads the active edit panel", async () => {
      const site = await createTestBuiltSite({
        hostingId: "8000",
        name: "Sections",
      });
      const response = await adminGet(`/admin/built-sites/${site.id}`);
      const html = await expectHtmlResponse(response, 200, "Sections");
      expectIncludesAll(html, [
        `/admin/built-sites/${site.id}/secrets`,
        `/admin/built-sites/${site.id}/actions`,
      ]);
      assert(!html.includes("Secrets status is unavailable"));
      assert(!html.includes(`/admin/built-sites/${site.id}/delete`));
      expect(html).not.toContain(`/admin/built-sites/${site.id}/update`);
      expect(html).not.toContain('href="/admin/update"');
    });

    it("does not expose a software upgrade even to the owner", async () => {
      const site = await createTestBuiltSite({ hostingId: "8000" });
      const tab = `/admin/built-sites/${site.id}/update`;
      for (const path of [tab, "/admin/update"]) {
        expectStatus(404)(await adminGet(path));
      }
      const tabPost = await adminFormPost(tab);
      expectStatus(405)(tabPost.response);
      expect(tabPost.response.headers.get("allow")).toBe("GET");
      for (const path of ["/admin/update", "/admin/update/check"]) {
        const { response } = await adminFormPost(path);
        expectStatus(404)(response);
      }
    });

    it("loads renewal controls only on the renewal tab", async () => {
      const site = await createTestBuiltSite({ name: "Renewal Tab" });
      const response = await adminGet(`/admin/built-sites/${site.id}/renewal`);
      const html = await expectHtmlResponse(response, 200, "Current deadline");
      assertStringIncludes(html, `/admin/built-sites/${site.id}/bump-deadline`);
      assert(!html.includes('name="site_url"'));
    });

    it("loads delete only on the actions tab", async () => {
      const site = await createTestBuiltSite({ name: "Actions Tab" });
      const response = await adminGet(`/admin/built-sites/${site.id}/actions`);
      const html = await expectHtmlResponse(response, 200, "Delete this site");
      assertStringIncludes(html, `/admin/built-sites/${site.id}/delete`);
      assert(!html.includes('name="site_url"'));
    });

    it("returns 404 for non-existent built site", async () => {
      const response = await adminGet("/admin/built-sites/999");
      expectStatus(404)(response);
    });

    it("returns 404 for an unknown tab", async () => {
      const site = await createTestBuiltSite({ name: "Known Tabs" });
      const response = await adminGet(`/admin/built-sites/${site.id}/unknown`);
      expectStatus(404)(response);
    });

    it("forbids managers from every built-site tab", async () => {
      const site = await createTestBuiltSite({ name: "Owner only" });
      const cookie = await createTestManagerSession();
      const response = await awaitTestRequest(
        `/admin/built-sites/${site.id}/renewal`,
        { cookie },
      );
      expectStatus(403)(response);
    });

    it("loads recoverable secrets failures only on the secrets tab", async () => {
      const site = await createTestBuiltSite({ name: "Secrets status" });
      const response = await adminGet(`/admin/built-sites/${site.id}/secrets`);
      const html = await expectHtmlResponse(response, 200, "no hosting ID");
      assert(!html.includes('name="site_url"'));
    });

    it("shows flashed success and error messages", async () => {
      const site = await createTestBuiltSite({ name: "Flash Site" });
      const cookie = await testCookie();

      const successResponse = await awaitTestRequest(
        `/admin/built-sites/${site.id}/edit?flash=${FLASH_TEST_ID}`,
        { cookie: `${cookie}; ${flashCookieHeader("Deadline bumped")}` },
      );
      await expectHtmlResponse(successResponse, 200, "Deadline bumped");

      const errorResponse = await awaitTestRequest(
        `/admin/built-sites/${site.id}/edit?flash=${FLASH_TEST_ID}`,
        {
          cookie: `${cookie}; ${flashCookieHeader(
            "Choose a deadline date",
            false,
          )}`,
        },
      );
      await expectHtmlResponse(errorResponse, 200, "Choose a deadline date");
    });
  });

  describe("POST /admin/built-sites/:id/edit", () => {
    it("updates built site", async () => {
      const site = await createTestBuiltSite({ name: "Original" });
      const updated = await updateTestBuiltSite(site.id, {
        name: "Updated",
      });
      expect(updated.name).toBe("Updated");
    });

    it("updates bunny script id", async () => {
      const site = await createTestBuiltSite({
        hostingId: "111",
        name: "ScriptIdSite",
      });
      const updated = await updateTestBuiltSite(site.id, {
        hostingId: "999",
      });
      expect(updated.hostingId).toBe("999");
    });

    it("returns 404 for non-existent built site", async () => {
      const { response } = await adminFormPost("/admin/built-sites/999/edit", {
        name: "Test",
        site_url: "https://test.b-cdn.net",
      });
      expectStatus(404)(response);
    });

    it("rejects invalid form data on edit", async () => {
      const site = await createTestBuiltSite();
      const { response } = await adminFormPost(
        `/admin/built-sites/${site.id}/edit`,
        {
          name: "",
          site_url: "https://test.b-cdn.net",
        },
      );
      const html = await expectHtmlResponse(
        response,
        422,
        "Site name is required",
        "https://test.b-cdn.net",
      );
      expectIncludesAll(html, [
        'aria-current="page"',
        `href="/admin/built-sites/${site.id}/edit"`,
      ]);
      assert(!html.includes("Secrets status is unavailable"));
    });

    it("shows read-only status without edit or action controls", async () => {
      const site = await createTestBuiltSite({ name: "Read-only site" });
      using _readOnly = withEnv({
        READ_ONLY_FROM: "2020-01-01T00:00:00.000Z",
      });
      const response = await adminGet(`/admin/built-sites/${site.id}`);
      const html = await expectHtmlResponse(response, 200, "Current deadline");
      assert(!html.includes(`/admin/built-sites/${site.id}/edit`));
      assert(!html.includes(`/admin/built-sites/${site.id}/actions`));
      assert(!html.includes(`/admin/built-sites/${site.id}/bump-deadline`));
      assertStringIncludes(html, `/admin/built-sites/${site.id}/secrets`);
    });
  });

  describe("GET /admin/built-sites/:id/delete", () => {
    it("shows delete confirmation page", async () => {
      const site = await createTestBuiltSite({ name: "Delete Me" });
      const response = await adminGet(`/admin/built-sites/${site.id}/delete`);
      await expectHtmlResponse(
        response,
        200,
        "Delete Built Site",
        "Delete Me",
        "confirmIdentifier",
      );
    });

    it("returns 404 for non-existent built site", async () => {
      const response = await adminGet("/admin/built-sites/999/delete");
      expectStatus(404)(response);
    });
  });

  describe("POST /admin/built-sites/:id/delete", () => {
    it("deletes built site with correct name confirmation", async () => {
      const site = await createTestBuiltSite({ name: "To Delete" });
      await deleteTestBuiltSite(site.id);

      expect(await findBuiltSiteById(site.id)).toBeNull();
    });

    it("rejects deletion with wrong name", async () => {
      const site = await createTestBuiltSite({ name: "Keep Me" });
      const { response } = await adminFormPost(
        `/admin/built-sites/${site.id}/delete`,
        {
          confirmIdentifier: "Wrong Name",
        },
      );
      await expectFormError(response, "Built site name does not match");

      expect(await findBuiltSiteById(site.id)).toMatchObject({
        id: site.id,
        name: "Keep Me",
      });
    });

    it("name confirmation is case-insensitive", async () => {
      const site = await createTestBuiltSite({ name: "Case Test" });
      const { response } = await adminFormPost(
        `/admin/built-sites/${site.id}/delete`,
        {
          confirmIdentifier: "case test",
        },
      );
      await expectFlashRedirect(
        "/admin/built-sites",
        "Built site deleted",
      )(response);
    });

    it("returns 404 for non-existent built site", async () => {
      const { response } = await adminFormPost(
        "/admin/built-sites/999/delete",
        {
          confirmIdentifier: "Test",
        },
      );
      expectStatus(404)(response);
    });
  });
});

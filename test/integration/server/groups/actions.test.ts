import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { afterEach, beforeEach, describe, it } from "@std/testing/bdd";
import { handleRequest } from "#routes";
import { setDemoModeForTest } from "#shared/demo/mode.ts";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import { assertAdminHtml } from "#test-utils/assertions/html.ts";
import { expectFlash } from "#test-utils/assertions/redirect.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import { expectStatus } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createTestGroup,
  updateTestGroup,
} from "#test-utils/db-helpers/groups.ts";
import { mockFormRequest } from "#test-utils/request.ts";
import {
  createTestManagerSession,
  testCookie,
  testCsrfToken,
} from "#test-utils/session.ts";

describeWithEnv(
  "server (admin groups) — actions & validation",
  { db: true },
  () => {
    beforeEach(() => {
      setDemoModeForTest(false);
    });

    afterEach(() => {
      setDemoModeForTest(false);
    });

    describe("redirect after create/edit", () => {
      it("create redirects to group detail page", async () => {
        const cookie = await testCookie();
        const csrfToken = await testCsrfToken();
        const response = await handleRequest(
          mockFormRequest(
            "/admin/groups",
            {
              csrfToken,
              maxAttendees: "0",
              name: "Redirect Test",
              termsAndConditions: "",
            },
            cookie,
          ),
        );
        expect(response.status).toBe(302);
        const location = response.headers.get("location") ?? "";
        expect(location).toMatch(/\/admin\/groups\/\d+(\?|$)/);
        expectFlash(response, "Group created");
      });

      it("edit redirects to group detail page", async () => {
        const group = await createTestGroup({
          name: "Edit Redir",
          slug: "edit-redir",
        });
        const cookie = await testCookie();
        const csrfToken = await testCsrfToken();
        const response = await handleRequest(
          mockFormRequest(
            `/admin/groups/${group.id}/edit`,
            {
              csrfToken,
              maxAttendees: "0",
              name: "Edited Redir",
              slug: "edited-redir",
              termsAndConditions: "",
            },
            cookie,
          ),
        );
        expect(response.status).toBe(302);
        await expectFlashRedirect(
          `/admin/groups/${group.id}`,
          "Group updated",
        )(response);
      });
    });

    describe("group max_attendees", () => {
      it("creates group with max_attendees", async () => {
        const group = await createTestGroup({
          maxAttendees: 50,
          name: "Capped",
          slug: "capped",
        });
        expect(group.maxAttendees).toBe(50);
      });

      it("creates group without max_attendees defaults to 0", async () => {
        const group = await createTestGroup({
          name: "Uncapped",
          slug: "uncapped",
        });
        expect(group.maxAttendees).toBe(0);
      });

      it("edit form shows max_attendees field", async () => {
        const group = await createTestGroup({
          maxAttendees: 25,
          name: "Edit Max",
          slug: "edit-max",
        });

        await assertAdminHtml(
          `/admin/groups/${group.id}/edit`,
          "maxAttendees",
          "25",
        );
      });

      it("updates max_attendees via edit", async () => {
        const group = await createTestGroup({
          maxAttendees: 10,
          name: "Update Max",
          slug: "update-max",
        });

        const updated = await updateTestGroup(group.id, { maxAttendees: 30 });
        expect(updated.maxAttendees).toBe(30);
      });

      it("detail page shows Group Customers with cap when set", async () => {
        const group = await createTestGroup({
          maxAttendees: 100,
          name: "Detail Max",
          slug: "detail-max",
        });

        await assertAdminHtml(
          `/admin/groups/${group.id}`,
          "Group Customers",
          "0 / 100",
        );
      });

      it("detail page shows Group Customers with no-cap note when uncapped", async () => {
        const group = await createTestGroup({
          name: "Detail No Max",
          slug: "detail-no-max",
        });

        await assertAdminHtml(
          `/admin/groups/${group.id}`,
          "Group Customers",
          "(no group cap)",
        );
      });
    });

    describe("nav link", () => {
      it("groups link visible to owners", async () => {
        await assertAdminHtml("/admin/groups", "/admin/groups", "Groups");
      });

      it("groups link visible to managers", async () => {
        const response = await awaitTestRequest("/admin/", {
          cookie: await createTestManagerSession("mgr-groups-nav"),
        });
        expectStatus(200)(response);
        const html = await response.text();
        assertStringIncludes(html, "/admin/groups");
      });
    });
  },
);

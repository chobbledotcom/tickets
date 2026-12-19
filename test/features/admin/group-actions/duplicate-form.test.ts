import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { groups } from "#db/groups.ts";
import { handleRequest } from "#routes";
import { sitePlanMemberError } from "#shared/package-membership.ts";
import {
  expectErrorFlash,
  expectFlash,
  followRedirectWithFlash,
} from "#test-utils/assertions/redirect.ts";
import {
  expectIncludesAll,
  expectRedirect,
  inputNamed,
} from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createGroupWithListings,
  createTestGroup,
} from "#test-utils/db-helpers/groups.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { withEnv } from "#test-utils/env.ts";
import type { TestFormValues } from "#test-utils/form-values.ts";
import {
  adminFormPost,
  adminGet,
  getGroupActionForm,
  testCookie,
} from "#test-utils/session.ts";

const getDuplicateForm = getGroupActionForm("duplicate");

describeWithEnv("Group actions — duplicate", { db: true }, () => {
  describe("GET /admin/groups/:id/duplicate", () => {
    it("shows an empty-state message when the group has no listings", async () => {
      const group = await createTestGroup({ name: "Empty" });

      const html = await getDuplicateForm(group.id);

      assertStringIncludes(html, "This group has no listings");
    });

    it("renders the duplicate form with listing preview data", async () => {
      // Sits beside the Cucumber story `catalogue.copy-a-group-of-listings`,
      // which opens the form and submits it. The story exercises the GET route
      // indirectly, but `fillInAndSend` reads fields by name — so a regression
      // that stopped rendering the preview section (while the form fields still
      // sent) would pass the story. This GET test pins the route's duty to load
      // the group's members and pass them to the template.
      const { group } = await createGroupWithListings("Original", [
        "Spring Workshop",
      ]);

      const html = await getDuplicateForm(group.id);

      expectIncludesAll(html, ["Spring Workshop", "Original (copy)"]);
      expectIncludesAll(inputNamed(html, "newName"), [
        "autofocus",
        'maxlength="250"',
        "required",
      ]);
      expect(inputNamed(html, "nameFind")).toContain(
        'placeholder="Type text that each name shares"',
      );
      for (const name of ["nameFind", "nameReplace"]) {
        expectIncludesAll(inputNamed(html, name), [
          `data-duplicate-field="${name}"`,
          'type="text"',
          'maxlength="250"',
        ]);
      }
      for (const name of ["dateFind", "dateReplace"]) {
        expectIncludesAll(inputNamed(html, name), [
          `data-duplicate-field="${name}"`,
          'type="date"',
          'max="9999-12-31"',
        ]);
      }
    });
  });

  describe("POST /admin/groups/:id/duplicate", () => {
    it("refuses a duplicate whose generated names pass the catalog length cap", async () => {
      // Regression: the batch insert bypasses the create-path validators, so
      // the duplicate flow re-checks the catalog-name rules itself. Without
      // the length leg, an over-long new group name or find/replace result
      // was stored, and its Square line later failed at the name cap.
      const group = await createTestGroup({ name: "Lengthy Source" });
      await createTestListing({
        groupId: group.id,
        name: "Lengthy Member",
      });

      for (const { label, nameReplace, newName } of [
        {
          label: "New group name",
          nameReplace: "Long",
          newName: "N".repeat(251),
        },
        { label: "Name", nameReplace: "L".repeat(245), newName: "Short Copy" },
      ]) {
        const { response } = await adminFormPost(
          `/admin/groups/${group.id}/duplicate`,
          { nameFind: "Lengthy", nameReplace, newName },
        );
        expectFlash(
          response,
          `${label} must be 250 characters or fewer`,
          false,
        );
        expect((await groups.getAll()).map((g) => g.name)).not.toContain(
          newName,
        );
      }
    });

    it("refuses to duplicate a group that contains a built-site plan", async () => {
      using _env = withEnv({ CAN_BUILD_SITES: "true" });
      const group = await createTestGroup({ name: "Plan Source" });
      const plan = await createTestListing({
        assignBuiltSite: true,
        initialSiteMonths: 1,
        name: "Duplicated Plan",
      });
      const { setListingGroups } = await import("#db/groups.ts");
      await setListingGroups(plan.id, [group.id]);

      const { response } = await adminFormPost(
        `/admin/groups/${group.id}/duplicate`,
        {
          nameFind: "Duplicated",
          nameReplace: "Cloned",
          newName: "Plan Copy",
        },
      );

      // The whole duplication is rejected: the clone would be a built-site
      // plan inside a group, which no save path may write.
      expectErrorFlash(response, sitePlanMemberError("Cloned Plan"));
      expect((await groups.getAll()).map((g) => g.name)).not.toContain(
        "Plan Copy",
      );
    });

    /** Post a duplicate whose new name equals the source group's own name, so
     * the name check fails, then follow the error redirect and return the
     * restored form page's HTML. */
    const postFailingDuplicateAndGetForm = async (
      groupId: number,
      values: TestFormValues,
    ): Promise<string> => {
      const { response } = await adminFormPost(
        `/admin/groups/${groupId}/duplicate`,
        values,
      );
      expectErrorFlash(response, "already exists");
      return await (
        await followRedirectWithFlash(
          response,
          handleRequest,
          await testCookie(),
        )
      ).text();
    };

    const FAILED_DUPLICATE_VALUES: TestFormValues = {
      dateFind: "2026-03-02",
      dateReplace: "2026-03-09",
      nameFind: "First",
      nameReplace: "Second",
      newName: "Summer Tour",
    };

    it("keeps the submitted values when the duplicate fails", async () => {
      const group = await createTestGroup({ name: "Summer Tour" });
      await createTestListing({ groupId: group.id, name: "First Night" });

      const html = await postFailingDuplicateAndGetForm(
        group.id,
        FAILED_DUPLICATE_VALUES,
      );

      // Every field must still show what the owner submitted, so a failed
      // duplicate costs no retyping.
      expectIncludesAll(html, [
        'value="Summer Tour"',
        'value="First"',
        'value="Second"',
        'value="2026-03-02"',
        'value="2026-03-09"',
      ]);
    });

    it("rebuilds the preview from the restored replacements", async () => {
      const group = await createTestGroup({ name: "Summer Tour" });
      await createTestListing({
        date: "2026-03-02T18:00",
        groupId: group.id,
        name: "First Night",
      });

      const html = await postFailingDuplicateAndGetForm(
        group.id,
        FAILED_DUPLICATE_VALUES,
      );

      // The preview table must already carry the restored replacements:
      // the new-name and new-date cells show the computed result, not the
      // source listing's own values.
      expect(html).toMatch(/data-preview-new-name[^>]*>Second Night<\/td>/);
      expect(html).toMatch(/data-preview-new-date[^>]*>2026-03-09 18:00<\/td>/);
      expect(html).toMatch(/data-preview-original-name[^>]*>First Night<\/td>/);
      expect(html).toMatch(
        /data-preview-original-date[^>]*>2026-03-02 18:00<\/td>/,
      );
    });

    it("keeps the original date in the preview after a date refusal", async () => {
      const group = await createTestGroup({ name: "Date Guard Source" });
      await createTestListing({
        date: "2026-03-02T18:00",
        groupId: group.id,
        name: "Dated Night",
      });

      for (const dates of [
        { dateFind: "not-a-date", dateReplace: "2026-03-09" },
        { dateFind: "2026-02-30", dateReplace: "2026-03-09" },
        { dateFind: "2026-03-09", dateReplace: "2026-03" },
        { dateFind: "10000-01-01", dateReplace: "2026-03-09" },
        { dateFind: "2026-03-09", dateReplace: "10000-01-01" },
      ]) {
        const { response } = await adminFormPost(
          `/admin/groups/${group.id}/duplicate`,
          {
            ...dates,
            nameFind: "Night",
            nameReplace: "Day",
            newName: "Date Guard Copy",
          },
        );
        expectErrorFlash(response, "valid date");
        const redirected = await followRedirectWithFlash(
          response,
          handleRequest,
          await testCookie(),
        );
        expect(redirected.status).toBe(200);
        const html = await redirected.text();
        expect(html).toContain("Dated Day");
        expect(html).toMatch(
          /data-preview-new-date[^>]*>2026-03-02 18:00<\/td>/,
        );
      }
      expect((await groups.getAll()).map((g) => g.name)).not.toContain(
        "Date Guard Copy",
      );
    });

    it("keeps spaces in both replacement fields in the saved copy", async () => {
      const group = await createTestGroup({ name: "Space Source" });
      await createTestListing({ groupId: group.id, name: "Summer - Fair" });

      const { response } = await adminFormPost(
        `/admin/groups/${group.id}/duplicate`,
        {
          nameFind: " - ",
          nameReplace: ": ",
          newName: "Space Copy",
        },
      );
      const location = expectRedirect(response, /^\/admin\/groups\/\d+(\?|$)/);
      const copy = new URL(location, "http://localhost").pathname;
      const saved = await adminGet(`${copy}/duplicate`);
      expect(saved.status).toBe(200);
      expectIncludesAll(await saved.text(), [
        "Space Copy (copy)",
        "<td data-preview-original-name>Summer: Fair</td>",
      ]);
    });
  });
});

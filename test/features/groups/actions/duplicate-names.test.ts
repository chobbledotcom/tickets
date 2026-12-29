import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { groups } from "#db/groups.ts";
import { getAllListings } from "#db/listings/records.ts";
import { expectErrorFlash } from "#test-utils/assertions/redirect.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createGroupWithListings,
  createTestGroup,
} from "#test-utils/db-helpers/groups.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { adminFormPost } from "#test-utils/session.ts";

/** Check both counts. A group count alone misses a stray listing. */
const expectDuplicateRejected = async (
  groupId: number,
  body: Record<string, string>,
  refusal: string,
): Promise<void> => {
  const groupsBefore = (await groups.getAll()).length;
  const listingsBefore = (await getAllListings()).length;
  const { response } = await adminFormPost(
    `/admin/groups/${groupId}/duplicate`,
    body,
  );
  expect(response.status).toBe(302);
  assertStringIncludes(
    response.headers.get("location") ?? "",
    `/admin/groups/${groupId}/duplicate`,
  );
  expectErrorFlash(response, refusal);
  expect((await groups.getAll()).length).toBe(groupsBefore);
  expect((await getAllListings()).length).toBe(listingsBefore);
};

const duplicateForm = (
  overrides: Record<string, string>,
): Record<string, string> => ({
  dateFind: "",
  dateReplace: "",
  nameFind: "",
  nameReplace: "",
  newName: "Copy",
  ...overrides,
});

describeWithEnv(
  "Group actions — duplicate name and date checks",
  { db: true },
  () => {
    it("refuses the whole copy for an out-of-range date or closing time", async () => {
      const group = await createTestGroup({ name: "Shows" });
      await createTestListing({
        closesAt: "2026-01-01T09:00",
        date: "2026-01-02T10:00",
        groupId: group.id,
        name: "First show",
      });
      // The first two cases isolate the start and the closing time.
      for (const [dateFind, dateReplace] of [
        ["2026-01-01", "9999-12-31"],
        ["2026-01-02", "0001-01-01"],
        ["2020-01-01", "9999-01-01"],
        ["9999-01-01", "2020-01-01"],
      ] as const) {
        await expectDuplicateRejected(
          group.id,
          duplicateForm({
            dateFind,
            dateReplace,
            nameFind: "First",
            nameReplace: "Next",
          }),
          "Choose dates that keep all listing dates and closing times between the years 0001 and 9999.",
        );
      }
    });

    it("refuses the whole copy if a listing name becomes empty or only spaces", async () => {
      const { group } = await createGroupWithListings("Shows", [
        "An Encore Encore Show",
        "Encore Encore",
      ]);
      for (const nameFind of ["Encore Encore", "Encore"]) {
        await expectDuplicateRejected(
          group.id,
          duplicateForm({ nameFind }),
          'The copy of "Encore Encore" would have a blank name. Change "Find in listing names" or "Replace with".',
        );
      }
    });

    it("rejects a new group name already used by another entity", async () => {
      // Sits beside the Cucumber story `catalogue.copy-a-group-of-listings`
      // (case `catalogue.copy-refuses-a-clashing-name`), which proves the
      // clone-name-clash refusal through the rendered form. This direct test
      // covers a different branch of the same name invariant: the new group
      // name itself clashing with an existing listing. That branch is not
      // reachable as a separate observable from the rendered form, so it stays
      // here rather than being folded into the story.
      const group = await createTestGroup({ name: "Dup Src" });
      await createTestListing({ groupId: group.id, name: "A Member" });
      await createTestListing({ name: "Taken Name" });
      await expectDuplicateRejected(
        group.id,
        duplicateForm({
          nameFind: "A Member",
          nameReplace: "A Clone",
          newName: "Taken Name",
        }),
        'named "Taken Name" already exists',
      );
    });

    it("rejects when a clone name would equal the new group name", async () => {
      // Sits beside the Cucumber story `catalogue.copy-a-group-of-listings`.
      // The story proves the cross-entity name clash through the rendered form;
      // this direct test covers the within-batch clash (the new group name and
      // a clone name colliding inside the same batch, which no create-path
      // validator would see — caught up front by the `firstDuplicateNameError`
      // Set check), a branch the story's case does not exercise.
      const group = await createTestGroup({ name: "Collapse" });
      await createTestListing({ groupId: group.id, name: "Sole Member" });
      // The clone is renamed to exactly the new group name.
      await expectDuplicateRejected(
        group.id,
        duplicateForm({
          nameFind: "Sole Member",
          nameReplace: "Shared Name",
          newName: "Shared Name",
        }),
        'would be named "Shared Name"',
      );
    });

    it("rejects an empty new group name with an error flash", async () => {
      // Sits beside the Cucumber story `catalogue.copy-a-group-of-listings`.
      // The story refuses a name clash through the real rendered form, but the
      // `newName` field is `required` on that form, so the form-controls net
      // (and a real browser's own validation) blocks an empty value before it
      // is sent. This server-side guard catches a form-bypassing POST that
      // submits an empty `newName` directly — a branch the rendered form
      // cannot reach, so it stays as a direct technical contract.
      const group = await createTestGroup({ name: "Needs Name" });
      await createTestListing({ groupId: group.id, name: "E" });

      const groupCountBefore = (await groups.getAll()).length;

      const { response } = await adminFormPost(
        `/admin/groups/${group.id}/duplicate`,
        duplicateForm({ newName: "" }),
      );

      expect(response.status).toBe(302);
      // Redirect back to the form, not on to a new group page
      assertStringIncludes(
        response.headers.get("location") ?? "",
        `/admin/groups/${group.id}/duplicate`,
      );
      // The refusal names the missing field.
      expectErrorFlash(response, "New group name is required");
      expect((await groups.getAll()).length).toBe(groupCountBefore);
    });

    it("refuses malformed dates and over-long replacement fields", async () => {
      const { group } = await createGroupWithListings("Validation", [
        "Spring Workshop",
      ]);
      await expectDuplicateRejected(
        group.id,
        duplicateForm({ dateFind: "2026-02-30" }),
        "Please enter a valid date",
      );
      await expectDuplicateRejected(
        group.id,
        duplicateForm({ dateReplace: "not-a-date" }),
        "Please enter a valid date",
      );
      await expectDuplicateRejected(
        group.id,
        duplicateForm({ nameFind: "x".repeat(251) }),
        "Find in listing names must be 250 characters or fewer",
      );
    });

    it("keeps leading and trailing spaces in name replacements", async () => {
      const { group } = await createGroupWithListings("Spaced", [
        "Show One Here",
      ]);
      const { response } = await adminFormPost(
        `/admin/groups/${group.id}/duplicate`,
        duplicateForm({
          nameFind: " One ",
          nameReplace: " Two ",
          newName: "Spaced Copy",
        }),
      );
      expect(response.status).toBe(302);
      const copied = (await getAllListings()).find(
        (listing) => listing.name === "Show Two Here",
      );
      expect(copied?.name).toBe("Show Two Here");
    });
  },
);

import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { groups } from "#db/groups.ts";
import { getAllListings } from "#db/listings/records.ts";
import { expectErrorFlash } from "#test-utils/assertions/redirect.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestGroup } from "#test-utils/db-helpers/groups.ts";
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
  "Group actions — duplicate name invariant",
  { db: true },
  () => {
    it("names the source of a blank name and refuses the whole copy", async () => {
      const group = await createTestGroup({ name: "Empty Clone Source" });
      await createTestListing({ groupId: group.id, name: "A Summer Show" });
      await createTestListing({ groupId: group.id, name: "Summer" });

      for (const nameReplace of ["", "   "]) {
        await expectDuplicateRejected(
          group.id,
          duplicateForm({ nameFind: "Summer", nameReplace }),
          'The copy of "Summer" would have a blank name. Change "Find in listing names" or "Replace with".',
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
  },
);

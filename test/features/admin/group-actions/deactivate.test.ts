import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { getListingWithCount } from "#db/listings/records.ts";
import { expectFormError } from "#test-utils/assertions/redirect.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createGroupWithListings } from "#test-utils/db-helpers/groups.ts";
import { optInAddOnForListings } from "#test-utils/modifiers.ts";
import { makeParent } from "#test-utils/parents.ts";
import { adminFormPost, adminGet } from "#test-utils/session.ts";
import { testStatus } from "#test-utils/status-tests.ts";

/** Confirm the action with the group name. */
const postDeactivate = async (group: {
  id: number;
  name: string;
}): Promise<Response> => {
  const { response } = await adminFormPost(
    `/admin/groups/${group.id}/deactivate`,
    { confirmIdentifier: group.name },
  );
  return response;
};

describeWithEnv("Group actions — deactivate", { db: true }, () => {
  describe("GET /admin/groups/:id/deactivate", () => {
    // Not-found boundary — `@story:catalogue.taking-a-group-off-sale` owns the
    // confirmation form rendering and happy/mismatch journeys on real groups.
    testStatus(404, {
      "returns 404 when the group does not exist": () =>
        adminGet("/admin/groups/999999/deactivate"),
    });
  });

  describe("POST /admin/groups/:id/deactivate", () => {
    it("rejects deactivating a group that holds the only rescuing page of a child add-on, leaving every listing active", async () => {
      // Pins the orphan-prevention guard: a child-scoped opt-in add-on is
      // reachable only via a rescuing page in the group, so a bulk deactivate
      // would orphan it. The guard must block the whole batch before any UPDATE.
      const { group, listings } = await createGroupWithListings(
        "Rescue Group",
        ["Rescuing page", "Sibling"],
      );
      const { child } = await makeParent({
        children: [{ name: "Add-on" }],
        parent: { name: "Base unit" },
      });
      await optInAddOnForListings("Child-scoped extra", [
        child.id,
        listings[0]!.id,
      ]);

      const response = await postDeactivate(group);

      await expectFormError(response, "Child-scoped extra", 409);
      // No listing was deactivated — the batch was blocked entirely.
      for (const listing of listings) {
        expect((await getListingWithCount(listing.id))?.active).toBe(true);
      }
    });
  });
});

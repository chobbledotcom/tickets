import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { sql } from "#db/sql.ts";
import { createApi } from "#test/blackbox/api.ts";
import { inProcess } from "#test/blackbox/driver.ts";
import { addGroup, addListing } from "#test/blackbox/seed.ts";
import {
  expectFlash,
  expectFormError,
} from "#test-utils/assertions/redirect.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withDbFault } from "#test-utils/db-fault.ts";
import { listingEditPageHtml } from "#test-utils/parents.ts";
import { adminFormPost, createTestApiKeyToken } from "#test-utils/session.ts";

const cases = [
  {
    change: sql`DELETE FROM group_listings WHERE group_id = NEW.group_id AND listing_id = NEW.listing_id;
                DELETE FROM listings WHERE id = NEW.listing_id;`,
    copies: [],
    parents: ["Spring show"],
    title: "warns and keeps the source gate if the parent copy was deleted",
  },
  {
    change: sql`INSERT INTO listing_parents (parent_listing_id, child_listing_id)
                SELECT membership.listing_id, NEW.listing_id
                FROM group_listings AS membership
                WHERE membership.group_id = NEW.group_id AND membership.listing_id != NEW.listing_id;`,
    copies: ["Summer show", "Summer trip"],
    parents: ["Spring show", "Spring trip"],
    title:
      "allows the second copy to gate children when the first copy releases it",
  },
];

describeWithEnv("Group copy and concurrent listing edits", { db: true }, () => {
  for (const { title, change, parents, copies } of cases) {
    it(title, async () => {
      const api = createApi(inProcess, await createTestApiKeyToken());
      const group = await addGroup(api, "Programme");
      const child = await addListing(api, { max_attendees: 10, name: "Seat" });
      for (const name of parents) {
        await addListing(api, {
          child_listing_ids: [child.id],
          group_ids: [group],
          max_attendees: 10,
          name,
        });
      }
      // The edit lands after the copies exist but before their gate transaction.
      const { response } = await withDbFault(
        sql`CREATE TRIGGER edit_parent_copy AFTER INSERT ON group_listings
            BEGIN ${change} END`,
        "edit_parent_copy",
        () =>
          adminFormPost(`/admin/groups/${group}/duplicate`, {
            nameFind: "Spring",
            nameReplace: "Summer",
            newName: "Summer programme",
          }),
      );
      if (copies.length === 0) {
        await expectFormError(
          response,
          "This listing was deleted. Please go back and try again.",
          409,
        );
      } else {
        expectFlash(
          response,
          "Duplicated 'Programme' to 'Summer programme' (x2 listings)",
        );
      }
      const html = await listingEditPageHtml(child.id);
      const offered = html.match(
        /This listing is itself offered under: ([^<]+?)\./,
      );
      expect(offered?.[1]?.split(", ").toSorted()).toEqual(
        [...parents, ...copies].toSorted(),
      );
    });
  }
});

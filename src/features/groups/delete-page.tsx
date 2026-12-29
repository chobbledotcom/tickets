// effects: pure
import { recordDeletePage, recordName } from "#templates/admin/delete-page.tsx";
import type { Group } from "#types";

/** Admin group delete confirmation page. */
export const adminGroupDeletePage = recordDeletePage("groupDelete", {
  args: (group: Group) => ({ slug: group.slug }),
  name: recordName,
});

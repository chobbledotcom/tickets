/** The group page's two membership forms: the post that adds listings to one
 * group, and the typed-name confirmation that takes them back out of it. */

import { logActivity } from "#db/activity-log.ts";
import {
  assignListingsToGroup,
  removeListingsFromGroup,
} from "#db/groups/membership/package-writes.ts";
import { getGroupById, packageMembersError } from "#db/groups.ts";
import { getListingsWithCountsByIds } from "#db/listings/records.ts";
import { compact, mapNotNullish, unique } from "#fp";
import { t } from "#i18n";
import { createVerifiedFormRoute } from "#routes/admin/confirmation.ts";
import { contentRecordPage } from "#routes/admin/content-record.ts";
import { groupFormPost } from "#routes/admin/group-form-post.ts";
import { CONTENT_FORM } from "#routes/auth.ts";
import {
  errorRedirect,
  htmlResponse,
  redirect,
  redirectResponse,
} from "#routes/response.ts";
import { entityReturnPath } from "#shared/admin-pages.ts";
import { adminPattern } from "#shared/admin-surface.ts";
import { xCount } from "#shared/count-text.ts";
import { groupRecord } from "#shared/records/groups.ts";
import { confirmLabelOf } from "#shared/rest/record-pages.ts";
import { commaParts } from "#shared/split.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";
import { adminGroupRemoveListingsPage } from "#templates/admin/groups/remove-listings.tsx";
import type { Group, ListingWithCount } from "#types";

/** The verified-form base for group actions the operator confirms by typing
 * the group's name: the identifier check, its label, and the group load. */
export const groupConfirmBase = (
  mismatchRedirect: (group: Group) => string,
) => ({
  identifier: (group: Group) => group.name,
  identifierLabel: confirmLabelOf(groupRecord.nameLabel),
  loadContext: ({ id }: { id: number }) => getGroupById(id),
  mismatchRedirect,
});

/** Validate package-only rules that rely on the group settings loaded for the form. */
const packageListingError = async (
  group: Group,
  listings: ListingWithCount[],
): Promise<string | null> => {
  if (group.isPackage) {
    const packageError = await packageMembersError(
      listings,
      group.hidePackageListings,
    );
    if (packageError) return packageError;
  }
  return null;
};

/** The chosen listing ids: checkbox values, or one comma-joined hidden field.
 *  A value that is not a plain whole number is dropped. */
const listingIdsFrom = (values: readonly string[]): number[] =>
  unique(mapNotNullish(parsePositiveInt)(values.flatMap(commaParts)));

/** The members the selection names, or an empty list when it names none. */
const selectedMembers = async (
  values: readonly string[],
): Promise<ListingWithCount[]> =>
  compact(await getListingsWithCountsByIds(listingIdsFrom(values)));

/** Where a refused membership write sends the operator next: the group's own
 * page, or the groups list when the group itself went missing. */
const refusedWriteTarget = (groupPath: string, error: string): string =>
  error === t("error.selected_group_deleted")
    ? adminPattern("groups")
    : groupPath;

const groupPathOf = (groupId: number): string =>
  entityReturnPath(adminPattern("groups"), groupId);

/** Handle POST /admin/groups/:id/add-listings - assign ungrouped listings to group */
export const handleAddListingsToGroup = groupFormPost(
  "/admin/groups/:id/add-listings",
  async (group, form) => {
    const groupPath = groupPathOf(group.id);
    const listingIds = listingIdsFrom(form.getAll("listingIds"));
    if (listingIds.length === 0) {
      return redirect(groupPath, t("success.listings_added_to_group"), true);
    }
    const listings = await selectedMembers(form.getAll("listingIds"));
    const packageError = await packageListingError(group, listings);
    if (packageError) return redirect(groupPath, packageError, false);
    // The write re-checks the selection's own rows, so a listing deleted since
    // the page rendered refuses the whole batch.
    const writeError = await assignListingsToGroup(listingIds, group.id);
    if (writeError) {
      const target = refusedWriteTarget(groupPath, writeError);
      return redirect(target, writeError, false);
    }
    await logActivity(
      `${xCount(listings.length)} listings added to group '${group.name}'`,
    );
    return redirect(groupPath, t("success.listings_added_to_group"), true);
  },
);

/** Handle GET /admin/groups/:id/remove-listings — the confirmation page. The
 * Overview form submits its selection here by query string. */
export const handleRemoveListingsGet = (
  request: Request,
  { id }: { id: number },
): Promise<Response> =>
  contentRecordPage(request, id, getGroupById, async (group, session) => {
    const listings = await selectedMembers(
      new URL(request.url).searchParams.getAll("listingIds"),
    );
    if (listings.length === 0) return redirectResponse(groupPathOf(group.id));
    return htmlResponse(
      adminGroupRemoveListingsPage({ group, listings }, session),
    );
  });

/** Handle POST /admin/groups/:id/remove-listings — the confirmed removal. */
export const handleRemoveListingsPost = createVerifiedFormRoute<
  { id: number },
  Group
>({
  actionLabel: "removal",
  auth: CONTENT_FORM,
  ...groupConfirmBase(
    // The mismatch lands the operator back on the group's page: the
    // confirmation page's state lives in the query string, which an error
    // redirect drops.
    ({ id }) => groupPathOf(id),
  ),
  onConfirm: async ({ context: group, form }) => {
    const listingIds = listingIdsFrom(form.getAll("listingIds"));
    const writeError = await removeListingsFromGroup(listingIds, group.id);
    if (writeError) {
      const target = refusedWriteTarget(groupPathOf(group.id), writeError);
      return errorRedirect(target, writeError);
    }
    await logActivity(
      `${xCount(listingIds.length)} listings removed from group '${group.name}'`,
    );
    return redirect(
      groupPathOf(group.id),
      t("success.listings_removed_from_group"),
      true,
    );
  },
});

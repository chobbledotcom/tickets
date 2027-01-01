/** The group page's two membership forms: the post that adds listings to one
 * group, and the typed-name confirmation that takes them back out of it. */

import { logActivity } from "#db/activity-log.ts";
import {
  assignListingsToGroup,
  removeListingsFromGroup,
  setGroupListings,
} from "#db/groups/membership/package-writes.ts";
import { getGroupById, packageMembersError } from "#db/groups.ts";
import { getListingsWithCountsByIds } from "#db/listings/records.ts";
import { createVerifiedFormRoute } from "#features/admin/confirmation.ts";
import { createIdEntityHandler } from "#features/http/entity.ts";
import {
  errorRedirect,
  htmlResponse,
  redirect,
  redirectResponse,
} from "#features/http/response.ts";
import { guardedDestinationRoutes } from "#features/http/route-gates.ts";
import { compact, mapNotNullish, unique } from "#fp";
import { t } from "#i18n";
import { entityReturnPath } from "#shared/admin/pages.ts";
import { adminPattern } from "#shared/admin-surface/index.ts";
import { xCount } from "#shared/count-text.ts";
import type { FormParams } from "#shared/forms/data.ts";
import { commaParts } from "#shared/split.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";
import type { Group, ListingWithCount } from "#types";
import { groupFormPost } from "./form-post.ts";
import { adminGroupRemoveListingsPage } from "./remove-listings-page.tsx";

/** The verified-form base for group actions the operator confirms by typing
 * the group's name: the identifier check, its label, and the group load. */
export const groupConfirmBase = (
  mismatchRedirect: (group: Group) => string,
) => ({
  identifier: (group: Group) => group.name,
  identifierLabel: t("groups.name_label"),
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

/** The group path and ticked ids one membership form carries. */
const membershipRequest = (
  group: Group,
  form: { getAll: (name: string) => string[] },
) => ({
  groupPath: groupPathOf(group.id),
  listingIds: listingIdsFrom(form.getAll("listingIds")),
});

/** Runs one membership write, reports its refusal, and sends the operator
 *  back to the group with the flash the write earned. */
const saveMembership = async (
  groupPath: string,
  write: () => Promise<string | null>,
  message: string,
  success: string,
): Promise<Response> => {
  const writeError = await write();
  if (writeError) {
    const target = refusedWriteTarget(groupPath, writeError);
    return redirect(target, writeError, false);
  }
  await logActivity(message);
  return redirect(groupPath, success, true);
};

/** The activity line one membership save writes. */
const membershipMessage =
  (verb: "added" | "saved") =>
  (group: Group, listingIds: number[]): string =>
    `${xCount(listingIds.length)} listings ${verb} to group '${group.name}'`;

type MembershipRoute = {
  message: (group: Group, listingIds: number[]) => string;
  pattern: string;
  prepare?: (args: {
    form: FormParams;
    group: Group;
    groupPath: string;
    listingIds: number[];
  }) => Promise<Response | null>;
  success: string;
  write: (group: Group, listingIds: number[]) => Promise<string | null>;
};

/** One membership form's route: read its ticked ids, let it refuse early, then
 *  save the set and report the result. */
const membershipRoute = ({
  message,
  pattern,
  prepare,
  success,
  write,
}: MembershipRoute) =>
  groupFormPost(pattern, async (group, form) => {
    const { groupPath, listingIds } = membershipRequest(group, form);
    const refusal =
      prepare === undefined
        ? null
        : await prepare({ form, group, groupPath, listingIds });
    if (refusal !== null) return refusal;
    return saveMembership(
      groupPath,
      () => write(group, listingIds),
      message(group, listingIds),
      success,
    );
  });

/** Handle POST /admin/groups/:id/add-listings - assign ungrouped listings to group */
export const handleAddListingsToGroup = membershipRoute({
  message: membershipMessage("added"),
  pattern: "/admin/groups/:id/add-listings",
  prepare: async ({ form, group, groupPath, listingIds }) => {
    if (listingIds.length === 0) {
      return redirect(groupPath, t("success.listings_added_to_group"), true);
    }
    const listings = await selectedMembers(form.getAll("listingIds"));
    const packageError = await packageListingError(group, listings);
    return packageError === null
      ? null
      : redirect(groupPath, packageError, false);
  },
  success: t("success.listings_added_to_group"),
  write: (group, listingIds) => assignListingsToGroup(listingIds, group.id),
});

/** Handle POST /admin/groups/:id/set-listings — replace the group's members
 * with the ticked listings in one save. */
export const handleSetGroupListings = membershipRoute({
  message: membershipMessage("saved"),
  pattern: "/admin/groups/:id/set-listings",
  success: t("success.listings_saved_to_group"),
  write: (group, listingIds) => setGroupListings(listingIds, group.id),
});

const renderRemoveListingsPage = async (
  group: Group,
  request: Request,
): Promise<Response> => {
  const listings = await selectedMembers(
    new URL(request.url).searchParams.getAll("listingIds"),
  );
  if (listings.length === 0) return redirectResponse(groupPathOf(group.id));
  return htmlResponse(adminGroupRemoveListingsPage({ group, listings }));
};

const confirmRemoveListings = async ({
  context: group,
  form,
}: {
  context: Group;
  form: FormParams;
}): Promise<Response> => {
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
};

/** The group membership removal confirmation page and confirmed POST route. */
export const groupRemoveListingsRoutes = guardedDestinationRoutes({
  groupRemoveListings: {
    get: ({ pageGuard }) =>
      createIdEntityHandler(getGroupById)(pageGuard)(
        (group, _session, request) => renderRemoveListingsPage(group, request),
      ),
    post: ({ formPolicy }) =>
      createVerifiedFormRoute<{ id: number }, Group>({
        actionLabel: "removal",
        auth: formPolicy,
        ...groupConfirmBase(
          // The mismatch lands the operator back on the group's page: the
          // confirmation page's state lives in the query string, which an error
          // redirect drops.
          ({ id }) => groupPathOf(id),
        ),
        onConfirm: confirmRemoveListings,
      }),
  },
});

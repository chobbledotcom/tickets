/**
 * The group record: its table, its one write rule, its package-member write,
 * and its admin surface.
 */

import type { InValue } from "@libsql/client";
import { categoryGroupLinks, getAdminCategories } from "#db/categories.ts";
import { executeBatch } from "#db/client.ts";
import {
  type PackageFlags,
  readPackageFlagsTxOrNull,
  writePackageMembersTx,
} from "#db/groups/membership/package-writes.ts";
import { hasPackageBookings } from "#db/groups/package-display.ts";
import {
  getGroupById,
  getListingsByGroupId,
  groups,
  isGroupSlugTaken,
  packageMembersError,
  resetGroupListings,
} from "#db/groups.ts";
import { clearItemReferencesStatements } from "#db/item-references.ts";
import { isNameTakenAnywhere } from "#db/name-registry.ts";
import { noteDeleteStatement } from "#db/notes/queries.ts";
import { tables } from "#db/select/tables.ts";
import { sql } from "#db/sql.ts";
import { deleteFrom } from "#db/write.ts";
import { t } from "#i18n";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import { GROUP_FIELDS, type GroupInput } from "#shared/records/group-fields.ts";
import { defineNamedRowRecord } from "#shared/rest/named-record.ts";
import type { RecordShapeOf } from "#shared/rest/record.ts";
import { ruleFromValidator } from "#shared/rest/record-command.ts";
import type { Group } from "#types";

/** Shared shape of the group validators: an error message, or null when valid.
 * `id` is the group being edited (absent on create). */
export type GroupValidator = (
  input: GroupInput,
  id?: number,
) => Promise<string | null>;

const validateGroupSlug: GroupValidator = async (input, id) => {
  const taken = await isGroupSlugTaken(input.slug, id);
  return taken ? t("error.slug_in_use_group") : null;
};

/** Reject marking a group as a package when a current member cannot be packaged
 * (see {@link packageMembersError}) — including hiding a package whose member
 * gates children. A falsy `isPackage` is always fine. Returns a member-naming
 * error message, or null when valid. */
const validatePackageCompatibility = async (
  groupId: number,
  isPackage: boolean | undefined,
  hideListings: boolean | undefined,
): Promise<string | null> => {
  if (!isPackage) return null;
  return packageMembersError(await getListingsByGroupId(groupId), hideListings);
};

/** Error when the group is a HIDDEN package with sold tickets. Booking rows
 * keep its `package_group_id`, and a stale id resolves to NO package display.
 * Existing /t tickets and confirmation emails fall back to per-member
 * cards/rows and reveal the member names the hide flag concealed. Un-packaging
 * or deleting such a group is rejected until the operator clears the hide flag
 * first (an explicit reveal). A VISIBLE package still un-groups freely. */
export const soldHiddenPackageError = async (
  id: number,
): Promise<string | null> => {
  const group = await getGroupById(id);
  if (!group?.isPackage || !group.hidePackageListings) {
    return null;
  }
  const sold = await hasPackageBookings(id);
  return sold ? t("error.sold_hidden_package") : null;
};

/** Combined validation: slug uniqueness plus the package invariant. On create
 * (`id` undefined) the group has no members yet, so only the slug is checked.
 * Deleting or un-packaging a package with sold tickets is allowed for a
 * VISIBLE package: the group's items are un-grouped. The booking rows'
 * stored `package_group_id` stops resolving, and existing tickets fall back to
 * per-member cards. A HIDDEN sold package must not take that fall-back path
 * ({@link soldHiddenPackageError}). */
export const validateGroupWithPackage: GroupValidator = async (input, id) => {
  const nameTaken = await isNameTakenAnywhere(
    input.name,
    id === undefined ? undefined : { id: Number(id), kind: "group" },
  );
  if (nameTaken) return t("error.name_in_use");
  const slugError = await validateGroupSlug(input, id);
  if (slugError) return slugError;
  if (input.categoryIds !== undefined && input.categoryIds.length > 0) {
    const existingIds = new Set(
      (await getAdminCategories()).map((category) => category.id),
    );
    if (input.categoryIds.some((categoryId) => !existingIds.has(categoryId))) {
      return "category_ids must name existing categories";
    }
  }
  if (id === undefined) return null;
  if (!input.isPackage) {
    const hiddenError = await soldHiddenPackageError(Number(id));
    if (hiddenError) return hiddenError;
  }
  return validatePackageCompatibility(
    id,
    input.isPackage,
    input.hidePackageListings,
  );
};

export const deleteGroup = async (id: InValue) => {
  const groupId = Number(id);
  await resetGroupListings(groupId);
  await executeBatch([
    ...clearItemReferencesStatements("group", groupId),
    deleteFrom(tables.category_groups).where({ groupId }),
    noteDeleteStatement("group", sql`${groupId}`),
    deleteFrom(tables.groups).where({ id: groupId }),
  ]);
};

/** The one group rule: the name, the slug, and the package invariants. */
const groupRule = ruleFromValidator<GroupInput, Group>(
  validateGroupWithPackage,
);

export const groupRecord = defineNamedRowRecord<
  RecordShapeOf<Group, GroupInput, Group, PackageFlags | null>
>()({
  afterWrite: async (tx, id, input, flags) => {
    await writePackageMembersTx(
      tx,
      id,
      flags,
      input,
      input.isPackage === false ? [] : input.packageMembers,
    );
    if (input.categoryIds !== undefined) {
      await categoryGroupLinks.setItemCategoriesTx(tx, id, input.categoryIds);
    }
  },
  api: ADMIN_API_RESOURCES.groups,
  deleteRefusal: soldHiddenPackageError,
  fields: GROUP_FIELDS,
  getAll: () => groups.getAll(),
  load: getGroupById,
  nameLabel: "groups.name_label",
  onDelete: (id) => deleteGroup(id),
  readState: readPackageFlagsTxOrNull,
  rule: groupRule,
  saveLanding: "group",
  surface: "groups",
  table: tables.groups,
});

/**
 * Admin group management routes. The group record owns the write rule and the
 * package-member write. Each route declares its own audience in
 * `admin-surface/areas.ts`. An editor reaches the list, the record page, and
 * the create/edit routes. Only staff can delete.
 */

import { hmacHash } from "#crypto/hashing.ts";
import { getAdminCategories } from "#db/categories.ts";
import { generateUniqueGroupSlug, getGroupById } from "#db/groups.ts";
import { settingsRead } from "#db/settings/read.ts";
import { t } from "#i18n";
import {
  handleAddListingsToGroup,
  handleSetGroupListings,
  removeListingsGet,
  removeListingsPost,
} from "#routes/admin/group-listing-forms.ts";
import { defineAdminRoutes, recordRoutes } from "#routes/admin/route-tables.ts";
import { guardedDestinationRoutes } from "#routes/route-gates.ts";
import {
  applyDemoOverrides,
  GROUP_DEMO_FIELDS,
} from "#shared/demo/overrides.ts";
import type { FormParams } from "#shared/form-data.ts";
import { pickListError } from "#shared/forms/constraints.ts";
import type { FormValues } from "#shared/forms/definition.ts";
import { GROUP_FIELDS, type GroupInput } from "#shared/records/group-fields.ts";
import { groupRecord, soldHiddenPackageError } from "#shared/records/groups.ts";
import { formInput } from "#shared/rest/field-reads.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import { normalizeSlug } from "#shared/slug.ts";
import { parseIdList } from "#shared/validation/params.ts";
import { adminGroupDeletePage } from "#templates/admin/groups/delete.tsx";
import {
  adminGroupNewPage,
  groupPages,
} from "#templates/admin/groups/pages.tsx";
import { groupForms } from "#templates/fields/group.ts";
import { groupNoteFeature } from "./catalog-notes.ts";
import { withEntityLoader } from "./entity-handlers.ts";
import { groupPage } from "./group-page.ts";
import { imagePanelRoutes } from "./item-images.ts";
import {
  parsePackageMembers,
  validatePackageMemberForm,
} from "./package-member-rules.ts";
import { bindNoteRoutes } from "./record-notes.ts";

const sharedGroupFields = formInput(GROUP_FIELDS);

const categoryIdsFromForm = (
  form: FormParams,
): { categoryIds?: readonly number[] } =>
  settingsRead.features.categories
    ? { categoryIds: form.getNumberArray("categoryIds") }
    : {};

const validateGroupForm = (form: FormParams): string | null => {
  const packageError = validatePackageMemberForm(form);
  if (packageError !== null) return packageError;
  const parsed = parseIdList(
    form,
    "categoryIds",
    pickListError("terms.categories"),
  );
  if (!parsed.ok) return parsed.error;
  return !settingsRead.features.categories &&
    form.getAll("categoryIds").length > 0
    ? t("fields.validation.unshown_field")
    : null;
};

const extractGroupCreateInput = async (
  values: FormValues<typeof groupForms.create>,
  form: FormParams,
): Promise<GroupInput> => {
  const { slug, slugIndex } = await generateUniqueGroupSlug();
  return {
    ...sharedGroupFields(values),
    ...categoryIdsFromForm(form),
    slug,
    slugIndex,
  };
};

/** The edit input carries the submitted slug and the package members read from
 * the raw form. The record's package write runs on it. */
const extractGroupEditInput = async (
  values: FormValues<typeof groupForms.edit>,
  form: FormParams,
): Promise<GroupInput> => {
  const slug = normalizeSlug(values.slug);
  const fields = sharedGroupFields(values);
  return {
    ...fields,
    ...categoryIdsFromForm(form),
    packageMembers: fields.isPackage ? parsePackageMembers(form) : [],
    slug,
    slugIndex: await hmacHash(slug),
  };
};

const pages = recordPages(groupRecord, {
  deleteGuard: (group) => soldHiddenPackageError(group.id),
  editForm: groupForms.edit(),
  form: groupForms.create(),
  preprocessForm: (form) => applyDemoOverrides(form, GROUP_DEMO_FIELDS),
  renderDelete: adminGroupDeletePage,
  renderList: groupPages.listPage,
  renderNew: async (session, error) =>
    adminGroupNewPage(
      session,
      error,
      settingsRead.features.categories ? await getAdminCategories() : undefined,
    ),
  toEditInput: extractGroupEditInput,
  toInput: extractGroupCreateInput,
  validateForm: validateGroupForm,
});

export const withGroup = withEntityLoader((id: number) => getGroupById(id));

export const adminHandlers = defineAdminRoutes({
  ...recordRoutes(groupRecord, pages, groupPage),
  ...bindNoteRoutes("/admin/groups", "id", groupNoteFeature.routes),
  ...guardedDestinationRoutes({
    groupRemoveListings: {
      get: ({ pageGuard }) => removeListingsGet(pageGuard),
      post: ({ formPolicy }) => removeListingsPost(formPolicy),
    },
  }),
  "POST /admin/groups/:id/add-listings": handleAddListingsToGroup,
  "POST /admin/groups/:id/set-listings": handleSetGroupListings,
  ...imagePanelRoutes({
    itemType: "group",
    load: (id) => getGroupById(id),
    nameOf: (group) => group.name,
  }),
});

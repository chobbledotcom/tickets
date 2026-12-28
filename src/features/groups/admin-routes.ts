/**
 * Admin group management routes. The group record owns the write rule and the
 * package-member write. Each route declares its own audience in
 * `admin-surface/areas.ts`. An editor reaches the list, the record page, and
 * the create/edit routes. Only staff can delete.
 */

import { hmacHash } from "#crypto/hashing.ts";
import { generateUniqueGroupSlug, getGroupById } from "#db/groups.ts";
import { settingsRead } from "#db/settings/read.ts";
import { groupNoteFeature } from "#features/admin/catalog-notes.ts";
import { withEntityLoader } from "#features/admin/entity-handlers.ts";
import {
  parsePackageMembers,
  validatePackageMemberForm,
} from "#features/admin/package-member-rules.ts";
import { bindNoteRoutes } from "#features/admin/record-notes.ts";
import {
  defineAdminRoutes,
  recordRoutes,
} from "#features/admin/route-tables.ts";
import { getAdminCategories } from "#features/categories/db.ts";
import { imagePanelRoutes } from "#features/images/item-routes.ts";
import { t } from "#i18n";
import {
  applyDemoOverrides,
  GROUP_DEMO_FIELDS,
} from "#shared/demo/overrides.ts";
import type { FormParams } from "#shared/form-data.ts";
import type { FormValues } from "#shared/forms/definition.ts";
import { formInput } from "#shared/rest/field-reads.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import { normalizeSlug } from "#shared/slug.ts";
import { parseIdList, pickListError } from "#shared/validation/params.ts";
import { adminGroupDeletePage } from "./delete-page.tsx";
import { GROUP_FIELDS, type GroupInput } from "./fields.ts";
import { groupForms } from "./form-fields.ts";
import {
  handleAddListingsToGroup,
  handleRemoveListingsGet,
  handleRemoveListingsPost,
  handleSetGroupListings,
} from "./listing-forms.ts";
import { groupPage } from "./page.ts";
import { adminGroupNewPage, groupPages } from "./page-templates.tsx";
import { groupRecord, soldHiddenPackageErrorPart } from "./record.ts";

const sharedGroupFields = formInput(GROUP_FIELDS);

type GroupExtraForm = {
  readonly categoryIds?: readonly number[];
  readonly packageMembers: ReturnType<typeof parsePackageMembers>;
};

const parseGroupExtraForm = (form: FormParams) => {
  const packageError = validatePackageMemberForm(form);
  if (packageError !== null) {
    return { error: packageError, ok: false as const };
  }
  const parsed = parseIdList(
    form,
    "categoryIds",
    pickListError("terms.categories"),
  );
  if (!parsed.ok) return parsed;
  if (
    !settingsRead.features.categories &&
    form.getAll("categoryIds").length > 0
  ) {
    return { error: t("fields.validation.unshown_field"), ok: false as const };
  }
  return {
    ok: true as const,
    value: {
      ...(settingsRead.features.categories
        ? { categoryIds: parsed.value }
        : {}),
      packageMembers: parsePackageMembers(form),
    } satisfies GroupExtraForm,
  };
};

const optionalCategoryIds = (extra: GroupExtraForm) =>
  extra.categoryIds !== undefined ? { categoryIds: extra.categoryIds } : {};

const extractGroupCreateInput = async (
  values: FormValues<typeof groupForms.create>,
  _form: FormParams,
  extra: GroupExtraForm,
): Promise<GroupInput> => {
  const { slug, slugIndex } = await generateUniqueGroupSlug();
  return {
    ...sharedGroupFields(values),
    ...optionalCategoryIds(extra),
    slug,
    slugIndex,
  };
};

/** The edit input carries the submitted slug and the package members read from
 * the raw form. The record's package write runs on it. */
const extractGroupEditInput = async (
  values: FormValues<typeof groupForms.edit>,
  _form: FormParams,
  extra: GroupExtraForm,
): Promise<GroupInput> => {
  const slug = normalizeSlug(values.slug);
  const fields = sharedGroupFields(values);
  return {
    ...fields,
    ...optionalCategoryIds(extra),
    packageMembers: fields.isPackage ? extra.packageMembers : [],
    slug,
    slugIndex: await hmacHash(slug),
  };
};

const pages = recordPages(groupRecord, {
  deleteGuardPart: soldHiddenPackageErrorPart,
  editForm: groupForms.edit(),
  form: groupForms.create(),
  parseExtraForm: parseGroupExtraForm,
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
});

export const withGroup = withEntityLoader((id: number) => getGroupById(id));

export const adminHandlers = defineAdminRoutes({
  ...recordRoutes(groupRecord, pages, groupPage),
  ...bindNoteRoutes("/admin/groups", "id", groupNoteFeature.routes),
  "GET /admin/groups/:id/remove-listings": handleRemoveListingsGet,
  "POST /admin/groups/:id/add-listings": handleAddListingsToGroup,
  "POST /admin/groups/:id/set-listings": handleSetGroupListings,
  ...imagePanelRoutes({
    itemType: "group",
    load: (id) => getGroupById(id),
    nameOf: (group) => group.name,
  }),
  "POST /admin/groups/:id/remove-listings": handleRemoveListingsPost,
});

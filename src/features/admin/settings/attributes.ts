import { getAttributeUse } from "#db/attribute-use.ts";
import { kindsOfferedBy } from "#db/attributes/target.ts";
import {
  type AttributeOption,
  type AttributeWithOptions,
  attributeOptionsOrder,
  attributesOrder,
  deleteAttributeOption,
  getAttributeIdsOrdered,
  getAttributeWithOptions,
  listingAttributeOptions,
  splitOptionIds,
} from "#db/attributes.ts";
import { primaryFieldsByIdOrNull } from "#db/record-table.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { createListingChoicePost } from "#routes/admin/listing-choice-post.ts";
import {
  orderedTextChildRoutes,
  orderedTextChildWrites,
} from "#routes/admin/ordered-child-routes.ts";
import { defineAdminRoutes } from "#routes/admin/route-tables.ts";
import { entityPageById, orNotFound } from "#routes/entity.ts";
import { htmlResponse } from "#routes/response.ts";
import { adminPath } from "#shared/admin-surface.ts";
import { getFlash, setConflictPage } from "#shared/flash-context.ts";
import { flatField, flatText } from "#shared/flat-text.ts";
import type { SubmittedValueProps } from "#shared/form-data.ts";
import { idRows, orderedListRoutes } from "#shared/ordered-list-routes.ts";
import { ORDERED_LISTS } from "#shared/ordered-lists.ts";
import { ATTRIBUTE_FIELDS } from "#shared/records/attribute-fields.ts";
import { attributeRecord } from "#shared/records/attributes.ts";
import { formFieldsInput } from "#shared/rest/field-reads.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import { reviewEdit } from "#shared/rest/review-edit.ts";
import {
  defineRecordPages,
  formFields,
} from "#templates/admin/resource-pages.tsx";
import {
  adminAttributeDeletePage,
  adminAttributeOptionDeletePage,
  adminAttributeOptionEditPage,
  adminAttributePage,
  adminAttributesPage,
} from "#templates/admin/settings/attributes.tsx";
import {
  attributeOptionForm,
  getAttributeForm,
} from "#templates/fields/attribute.ts";
import type { AdminSession } from "#types";
import {
  attributeUsageGroups,
  optionUsageCounts,
} from "./attribute-page-data.ts";

const pages = recordPages(attributeRecord, {
  form: getAttributeForm(),
  identifier: flatField("name"),
  renderDelete: adminAttributeDeletePage,
  renderEditError: (id, session, form, error, status = 422) =>
    orNotFound(getAttributeWithOptions(id), async (attribute) => {
      if (status === 409) setConflictPage(adminPath("attribute", { id }));
      return htmlResponse(
        await renderAttributePage(attribute, session, {
          error,
          values: form.toRenderValues(),
        }),
        status,
      );
    }),
  renderList: (rows, session) =>
    adminAttributesPage(rows, session, getFlash().error),
  renderNew: defineRecordPages(attributeRecord, {
    renderFields: formFields(getAttributeForm),
  }).newPage,
  toInput: (values, form) =>
    formFieldsInput(
      ATTRIBUTE_FIELDS,
      values,
      new Set([...form.keys()].filter((key) => form.getString(key) !== "")),
    ),
});

/** The usage both detail pages show: which records selected each of the
 * attribute's options across the active record kinds the scope offers. */
const loadAttributeUse = async (attribute: AttributeWithOptions) => {
  const kinds = kindsOfferedBy(attribute.scope).filter(
    (kind) => kind === "listing" || settingsRead.features.warehouse,
  );
  const uses = await getAttributeUse(attribute.id, kinds);
  return {
    counts: optionUsageCounts(uses),
    groupsFor: (options: AttributeOption[]) =>
      attributeUsageGroups(options, uses),
  };
};

/** The attribute page. A refused edit passes its message and what was typed. */
const renderAttributePage = async (
  attribute: AttributeWithOptions,
  session: AdminSession,
  submitted: SubmittedValueProps = {},
): Promise<string> => {
  const { counts, groupsFor } = await loadAttributeUse(attribute);
  reviewEdit(
    `/admin/attributes/${attribute.id}/edit`,
    tables.attributes,
    attribute,
  );
  return adminAttributePage(
    attribute,
    session,
    submitted.error ?? getFlash().error,
    { counts, usageGroups: groupsFor(attribute.options) },
    submitted.values,
  );
};

const handleAttributeGet = entityPageById(
  "/admin/attributes/:id",
  getAttributeWithOptions,
  async (attribute, session) =>
    htmlResponse(await renderAttributePage(attribute, session)),
);

/** Add, rename, and delete one attribute option with activity logs. Shared by
 *  the HTML routes and the JSON API routes. */
const attributeOptionWrites = orderedTextChildWrites({
  deleteRow: deleteAttributeOption,
  loadForAdd: primaryFieldsByIdOrNull(tables.attributes, "id", "name"),
  noun: "Attribute option",
  order: attributeOptionsOrder,
  parentRef: (attribute: Pick<AttributeWithOptions, "id" | "name">) =>
    flatText(attribute.name),
  scopeColumn: "attributeId",
  table: tables.attribute_options,
});

export const optionCrud = orderedTextChildRoutes({
  childrenOf: (attribute) => attribute.options,
  form: attributeOptionForm,
  list: ORDERED_LISTS.attributeOption,
  loadParent: getAttributeWithOptions,
  messagePrefix: "attributes.option",
  renderDelete: adminAttributeOptionDeletePage,
  renderEdit: async (attribute, option, session, error) => {
    const { groupsFor } = await loadAttributeUse(attribute);
    return adminAttributeOptionEditPage(
      attribute,
      option,
      session,
      error,
      groupsFor([option]),
    );
  },
  writes: attributeOptionWrites,
});

const attributeOrder = orderedListRoutes(ORDERED_LISTS.attribute, {
  order: attributesOrder,
  rows: async () => idRows(await getAttributeIdsOrdered()),
});

const handleListingAttributesPost = createListingChoicePost({
  feature: "attributes",
  fieldName: "optionIds",
  label: "Attributes",
  noun: "option",
  pattern: "/admin/listing/:id/attributes",
  saveIds: listingAttributeOptions.setIdsTx,
  selectIds: async (tx, ids) =>
    (await splitOptionIds(tx, "listing", ids)).selectable,
  tab: "attributes",
});

export const adminHandlers = defineAdminRoutes({
  ...pages,
  "GET /admin/attributes/:id": handleAttributeGet,
  ...attributeOrder,
  ...optionCrud.routes,
  "POST /admin/listing/:id/attributes": handleListingAttributesPost,
});

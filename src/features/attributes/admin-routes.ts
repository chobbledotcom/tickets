import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { loadAttributeOptionParent } from "#features/admin/child-parent-loaders.ts";
import { createListingChoicePost } from "#features/admin/listing-choice-post.ts";
import {
  orderedTextChildRoutes,
  orderedTextChildWrites,
} from "#features/admin/ordered-child-routes.ts";
import { defineAdminRoutes } from "#features/admin/route-tables.ts";
import { entityPageById, orNotFound } from "#features/http/entity.ts";
import { htmlResponse } from "#features/http/response.ts";
import { getFlash } from "#shared/flash/context.ts";
import { flatField, flatText } from "#shared/flat-text.ts";
import type { SubmittedValueProps } from "#shared/form-data.ts";
import { ORDERED_LISTS } from "#shared/ordered-lists/lists.ts";
import { idRows, orderedListRoutes } from "#shared/ordered-lists/routes.ts";
import { formFieldsInput } from "#shared/rest/field-reads.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import {
  defineRecordPages,
  formFields,
} from "#templates/admin/resource-pages.tsx";
import type { AdminSession } from "#types";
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
} from "./db.ts";
import { ATTRIBUTE_FIELDS } from "./fields.ts";
import { attributeOptionForm, getAttributeForm } from "./form.ts";
import { attributeUsageGroups, optionUsageCounts } from "./page-data.ts";
import { attributeRecord } from "./record.ts";
import { kindsOfferedBy } from "./target.ts";
import {
  adminAttributeDeletePage,
  adminAttributeOptionDeletePage,
  adminAttributeOptionEditPage,
  adminAttributePage,
  adminAttributesPage,
} from "./templates.tsx";
import { getAttributeUse } from "./use.ts";

const pages = recordPages(attributeRecord, {
  form: getAttributeForm(),
  identifier: flatField("name"),
  renderDelete: adminAttributeDeletePage,
  renderEditError: (id, session, form, error) =>
    orNotFound(getAttributeWithOptions(id), async (attribute) =>
      htmlResponse(
        await renderAttributePage(attribute, session, {
          error,
          values: form.toRenderValues(),
        }),
        400,
      ),
    ),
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
export const attributeOptionWrites = orderedTextChildWrites<
  "attribute_options",
  Pick<AttributeWithOptions, "id" | "name">,
  AttributeOption
>({
  deleteRow: deleteAttributeOption,
  noun: "Attribute option",
  order: attributeOptionsOrder,
  parentRef: (attribute) => flatText(attribute.name),
  scopeColumn: "attributeId",
  table: tables.attribute_options,
});

const optionCrud = orderedTextChildRoutes({
  childrenOf: (attribute) => attribute.options,
  form: attributeOptionForm,
  list: ORDERED_LISTS.attributeOption,
  loadForAdd: loadAttributeOptionParent,
  messagePrefix: "attributes.option",
  order: attributeOptionsOrder,
  parent: attributeRecord,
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

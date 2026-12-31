// effects: pure
/**
 * Form-page templates for the group-wide actions: Duplicate Group, Deactivate
 * Group, and Reactivate Group. The duplicate-group form embeds the source
 * listings and timezone as JSON. The client bundle uses `#shared/bulk-replace.ts`
 * to recompute the preview as the user types.
 */

import { mapValues } from "@std/collections/map-values";
import { settingsRead } from "#db/settings/read.ts";
import { partition } from "#fp";
import { t } from "#i18n";
import type { AdminDestinationId } from "#shared/admin-surface/ids.ts";
import { adminPath } from "#shared/admin-surface/index.ts";
import {
  buildDuplicatePreview,
  type DuplicatePreviewRow,
  formatIsoForPreview,
  type PreviewableListing,
  REPLACEMENT_FIELDS,
} from "#shared/bulk-replace.ts";
import { effectiveMaxLength } from "#shared/forms/field.ts";
import { savedFormValueOrNull } from "#shared/forms/saved-data.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import { ConfirmPage } from "#templates/admin/confirm-page.tsx";
import { AdminFieldset } from "#templates/components/admin-fieldset.tsx";
import { AdminSaveForm } from "#templates/components/admin-form.tsx";
import { DeactivationEffects } from "#templates/components/deactivation-effects.tsx";
import { JsonScript } from "#templates/components/json-script.tsx";
import { MessageParagraph } from "#templates/components/message-para.tsx";
import { ProseIntro } from "#templates/components/prose-intro.tsx";
import { renderTable } from "#templates/components/table.tsx";
import { TextField } from "#templates/components/text-field.tsx";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";
import type { AdminSession, Group, ListingWithCount } from "#types";
import { getDuplicateGroupForm } from "./form-fields.ts";

/** A group action page: rendered from the group, its listings, the signed-in
 * admin, and an optional error from a failed submit. */
type GroupActionPage = (
  group: Group,
  listings: ListingWithCount[],
  session: AdminSession,
  error?: string,
) => string;

/** An i18n line that states a count then ends with the group's name in bold,
 *  like "This affects 12 listings in <b>Summer Camp</b>." */
const CountThenGroup = ({
  messageKey,
  count,
  group,
}: {
  messageKey: string;
  count: number;
  group: Group;
}): JSX.Element => (
  <>
    {t(messageKey, { count })} <strong>{group.name}</strong>.
  </>
);

const ImpactParagraph = ({
  count,
  group,
  messageKey,
  lead,
  trail,
}: {
  count: number;
  group: Group;
  messageKey: string;
  lead?: JSX.Element | undefined;
  trail?: string | undefined;
}): JSX.Element => (
  <p>
    {lead}
    <CountThenGroup count={count} group={group} messageKey={messageKey} />
    {trail}
  </p>
);

/** One duplicate-preview column. The client-side preview recomputation reads
 *  each cell through its data attribute, which spells the column key with
 *  hyphens instead of underscores. */
const previewTableColumn = <TRow,>(
  key: string,
  headerKey: string,
  cell: TableColumn<TRow, string>["cell"],
): TableColumn<TRow, string> =>
  translatedTableColumn(headerKey, cell, {
    cellAttrs: () => ({ [`data-preview-${key.replaceAll("_", "-")}`]: true }),
  });

const previewColumns: readonly TableColumn<DuplicatePreviewRow, string>[] = [
  previewTableColumn(
    "original_name",
    "group_actions.preview_col_original_name",
    (row) => row.originalName,
  ),
  previewTableColumn(
    "new_name",
    "group_actions.preview_col_new_name",
    (row) => row.newName,
  ),
  previewTableColumn(
    "original_date",
    "group_actions.preview_col_original_date",
    (row, timezone) => formatIsoForPreview(row.originalDate, timezone),
  ),
  previewTableColumn(
    "new_date",
    "group_actions.preview_col_new_date",
    (row, timezone) => formatIsoForPreview(row.newDate, timezone),
  ),
];

const duplicatePreviewTable = defineTable(previewColumns);

/**
 * Admin duplicate-group page: form with live preview.
 * The form submits to POST /admin/groups/:id/duplicate.
 */
export const adminDuplicateGroupPage: GroupActionPage = (
  group,
  listings,
  session,
  error,
) => {
  const tz = settingsRead.timezone;
  const { fields } = getDuplicateGroupForm();
  const [groupName] = fields;
  type Control = (typeof fields)[number];
  const [names, dates] = partition((field: Control) => field.type === "text")(
    fields,
  );
  // A failed duplicate restores the submitted replacements into the form.
  // The preview must open on those same values, not on empty ones.
  const restored = {
    ...mapValues(
      REPLACEMENT_FIELDS,
      (_field, name) => savedFormValueOrNull(name) ?? "",
    ),
    [groupName.name]:
      savedFormValueOrNull(groupName.name) ?? `${group.name} (copy)`,
  };
  const control = (field: Control) => (
    <TextField
      {...field}
      max={field.type === "date" ? "9999-12-31" : undefined}
      maxlength={effectiveMaxLength(field)}
      value={restored[field.name]}
    />
  );
  const listingsData = listings.map(
    ({ date, id, name }): PreviewableListing => ({ date, id, name }),
  );
  const initialRows = buildDuplicatePreview(listingsData, restored);

  return renderAdminPageSpec({
    body: (
      <>
        <ProseIntro
          heading={t("group_actions.duplicate_form_title")}
          headingTag="h1"
          intro={t("group_actions.duplicate_form_description", {
            groupName: group.name,
          })}
        />

        <AdminSaveForm
          action={adminPath("groupDuplicate", { id: group.id })}
          data-duplicate-preview
          data-timezone={tz}
          id="duplicate-group-form"
          layout="sections"
          submitIcon="plus"
          submitLabel={t("group_actions.submit_duplicate")}
        >
          <AdminFieldset legend={t("common.name")}>
            {names.map(control)}
          </AdminFieldset>
          <AdminFieldset legend={t("common.date")}>
            <p>
              <small>{t("group_actions.form_date_shift_help")}</small>
            </p>
            {dates.map(control)}
          </AdminFieldset>

          <h2>{t("group_actions.preview_heading")}</h2>
          {listings.length === 0 ? (
            <p>
              <em>{t("group_actions.preview_empty")}</em>
            </p>
          ) : (
            renderTable(duplicatePreviewTable, initialRows, {
              bodyAttrs: { "data-duplicate-preview-rows": "" },
              context: tz,
              rowAttrs: (row) => ({ "data-listing-id": String(row.id) }),
            })
          )}

          <JsonScript id="duplicate-preview-listings" value={listingsData} />
        </AdminSaveForm>
      </>
    ),
    flash: { error },
    route: "groups",
    session,
    title: t("group_actions.title_duplicate", { name: group.name }),
  });
};

/** Config object passed to {@link groupConfirmPage} (and built by
 *  {@link activateConfirmPage}). The caller supplies everything except the
 *  `action` URL — the page factory injects that from its destination id. */
type GroupActionConfirmConfig = {
  action: string;
  buttonText: string;
  children: (count: number, group: Group) => JSX.Element;
  danger?: boolean;
  countPredicate: (listing: ListingWithCount) => boolean;
  route: AdminDestinationId;
  titleKey: string;
};

// Calls ConfirmPage directly: the page is built from a group AND its listings,
// not the single (entity, session, error?) shape entityDeletePage builds.
const groupConfirmPage = (
  group: Group,
  listings: ListingWithCount[],
  session: AdminSession,
  error: string | undefined,
  config: GroupActionConfirmConfig,
): string => {
  const count = listings.filter(config.countPredicate).length;
  return ConfirmPage({
    action: config.action,
    buttonText: config.buttonText,
    children: config.children(count, group),
    danger: config.danger,
    error,
    label: t("group_actions.confirm_form_label"),
    name: group.name,
    route: config.route,
    session,
    title: t(config.titleKey, { name: group.name }),
  });
};

type ActivateConfig = Omit<
  GroupActionConfirmConfig,
  "action" | "children" | "route"
> & {
  route: "groupDeactivate" | "groupReactivate";
  impactKey: string;
  impactLead?: JSX.Element;
  impactTrail?: string;
  body: JSX.Element;
  confirmPromptKey: string;
};

const activateConfirmPage =
  (getConfig: () => ActivateConfig): GroupActionPage =>
  (group, listings, session, error) => {
    const {
      impactKey,
      impactLead,
      impactTrail,
      body,
      confirmPromptKey,
      ...confirmConfig
    } = getConfig();
    return groupConfirmPage(group, listings, session, error, {
      ...confirmConfig,
      action: adminPath(confirmConfig.route, { id: group.id }),
      children: (count, g) => (
        <>
          <ImpactParagraph
            count={count}
            group={g}
            lead={impactLead}
            messageKey={impactKey}
            trail={impactTrail}
          />
          {body}
          <MessageParagraph
            messageKey={confirmPromptKey}
            values={{ groupName: g.name }}
          />
        </>
      ),
    });
  };

export const adminDeactivateGroupPage = activateConfirmPage(() => ({
  body: (
    <DeactivationEffects
      effect404={t("group_actions.deactivate_consequence_404")}
      effectPayments={t("group_actions.deactivate_consequence_payments")}
      effectRegistrations={t(
        "group_actions.deactivate_consequence_registrations",
      )}
      existingAttendeesNote={t("group_actions.deactivate_existing_attendees")}
    />
  ),
  buttonText: t("group_actions.deactivate_confirm_button"),
  confirmPromptKey: "group_actions.deactivate_confirm_prompt",
  countPredicate: (e) => e.active,
  impactKey: "group_actions.deactivate_impact",
  impactLead: (
    <>
      <strong>{t("group_actions.deactivate_warning")}</strong>{" "}
    </>
  ),
  impactTrail: ` ${t("group_actions.deactivate_consequences_intro")}`,
  route: "groupDeactivate",
  titleKey: "group_actions.title_deactivate",
}));

export const adminReactivateGroupPage = activateConfirmPage(() => ({
  body: <p>{t("group_actions.reactivate_benefits")}</p>,
  buttonText: t("group_actions.reactivate_confirm_button"),
  confirmPromptKey: "group_actions.reactivate_confirm_prompt",
  countPredicate: (e) => !e.active,
  danger: false,
  impactKey: "group_actions.reactivate_impact",
  route: "groupReactivate",
  titleKey: "group_actions.title_reactivate",
}));

// effects: pure

import type { AttributeTargetKind } from "#db/attributes/target.ts";
import type { AttributeOption, AttributeWithOptions } from "#db/attributes.ts";
import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import type {
  AttributeUsageGroup,
  AttributeUseRow,
} from "#routes/admin/settings/attribute-page-data.ts";
import { adminPath, adminPattern } from "#shared/admin-surface.ts";
import { flatField, flatText } from "#shared/flat-text.ts";
import type { SubmittedValueProps } from "#shared/form-data.ts";
import { ORDERED_LISTS } from "#shared/ordered-lists.ts";
import { REVISION_FIELD } from "#shared/stock/revision.ts";
import { STOCK_TARGETS } from "#shared/stock/targets.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import { childEditPage } from "#templates/admin/child-edit-page.tsx";
import {
  recordDeletePage,
  rowDeletePage,
} from "#templates/admin/delete-page.tsx";
import {
  type ListingPanelProps,
  listingChoicePanel,
} from "#templates/admin/listing-panel-frame.tsx";
import {
  WritableDangerLink,
  WritableOnly,
} from "#templates/admin/writable-only.tsx";
import { BackButton } from "#templates/components/actions.tsx";
import { AdminSaveForm } from "#templates/components/admin-form.tsx";
import {
  FormSections,
  IdCheckboxLabel,
} from "#templates/components/aggregate-sections.tsx";
import { linkCell } from "#templates/components/link-cell.tsx";
import {
  itemsOrEmptyNote,
  orderedChildSection,
  parentCountColumns,
  reorderableListPage,
} from "#templates/components/reorder-list.tsx";
import { renderTable } from "#templates/components/table.tsx";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";
import {
  attributeOptionForm,
  getAttributeForm,
} from "#templates/fields/attribute.ts";
import type { AdminSession } from "#types";

/** An attribute's name on one line: the name its pages show. */
const attributeName: (attribute: AttributeWithOptions) => string =
  flatField("name");

/* jscpd:ignore-start -- static attribute usage display table */
const ATTRIBUTE_USAGE_META: Readonly<
  Record<
    AttributeTargetKind,
    {
      readonly columnKey: string;
      readonly countColumnKey: string;
      readonly destination: "listing" | "stockItem" | "stockLocation";
      readonly headingKey: string;
      readonly noneKey: string;
      readonly optionCountKey: string;
      readonly optionHeadingKey: string;
      readonly optionNoneKey: string;
    }
  >
> = {
  listing: {
    columnKey: "terms.listing",
    countColumnKey: "attributes.listings_column",
    destination: "listing",
    headingKey: "attributes.listings.heading",
    noneKey: "attributes.listings.none",
    optionCountKey: "attributes.edit_option.listings_count",
    optionHeadingKey: "attributes.edit_option.listings_heading",
    optionNoneKey: "attributes.edit_option.listings_none",
  },
  stock_item: {
    columnKey: "attributes.stock_item_column",
    countColumnKey: "attributes.stock_items_column",
    destination: STOCK_TARGETS.stock_item.singular,
    headingKey: "attributes.stock_items.heading",
    noneKey: "attributes.stock_items.none",
    optionCountKey: "attributes.edit_option.stock_items_count",
    optionHeadingKey: "attributes.edit_option.stock_items_heading",
    optionNoneKey: "attributes.edit_option.stock_items_none",
  },
  stock_location: {
    columnKey: "attributes.stock_location_column",
    countColumnKey: "attributes.stock_locations_column",
    destination: STOCK_TARGETS.stock_location.singular,
    headingKey: "attributes.stock_locations.heading",
    noneKey: "attributes.stock_locations.none",
    optionCountKey: "attributes.edit_option.stock_locations_count",
    optionHeadingKey: "attributes.edit_option.stock_locations_heading",
    optionNoneKey: "attributes.edit_option.stock_locations_none",
  },
};
/* jscpd:ignore-end */

const countColumnKey = ([
  only,
  second,
]: readonly AttributeUsageGroup[]): string =>
  only !== undefined && second === undefined
    ? ATTRIBUTE_USAGE_META[only.kind].countColumnKey
    : "attributes.records_column";

const attributeOptionColumn: TableColumn<AttributeUseRow> =
  translatedTableColumn("attributes.options_column", (row) =>
    row.optionTexts.join(", "),
  );

const usageTable = (kind: AttributeTargetKind, showOptions: boolean) => {
  const { columnKey, destination } = ATTRIBUTE_USAGE_META[kind];
  const recordColumn: TableColumn<AttributeUseRow> = translatedTableColumn(
    columnKey,
    linkCell(
      (row: AttributeUseRow) => adminPath(destination, { id: row.id }),
      (row) => row.name,
      (row) => (row.active ? undefined : "muted"),
    ),
  );
  return defineTable(
    showOptions ? [recordColumn, attributeOptionColumn] : [recordColumn],
  );
};

export const adminAttributesPage = (
  attributes: AttributeWithOptions[],
  session: AdminSession,
  error?: string,
): string =>
  /* jscpd:ignore-start -- declarative shared-factory page specs matching questions.tsx */
  reorderableListPage({
    columns: parentCountColumns({
      childCount: (attribute) => attribute.options.length,
      childHeader: t("attributes.options_column"),
      detailHref: (attribute) => adminPath("attribute", { id: attribute.id }),
      label: attributeName,
      labelHeader: t("attributes.attribute_column"),
    }),
    emptyText: t("attributes.none"),
    error,
    items: attributes,
    reorder: ORDERED_LISTS.attribute.column(),
    route: "attributes",
    session,
    title: t("attributes.title"),
  });
/* jscpd:ignore-end */

/** Render one usage table (listings, stock items, or stock locations). */
const AttributeUsageTable = ({
  emptyText,
  kind,
  rows,
  showOptions,
}: {
  emptyText: string;
  kind: AttributeTargetKind;
  rows: AttributeUseRow[];
  showOptions: boolean;
}): JSX.Element =>
  itemsOrEmptyNote(rows, <em>{emptyText}</em>, (items) =>
    renderTable(usageTable(kind, showOptions), items),
  );

/** Render every usage section for an attribute detail or option edit page. */
const AttributeUsageSections = ({
  showOptions,
  usageGroups,
}: {
  showOptions: boolean;
  usageGroups: AttributeUsageGroup[];
}): JSX.Element => (
  <>
    {usageGroups.map(({ kind, rows }) => {
      const meta = ATTRIBUTE_USAGE_META[kind];
      return (
        <>
          {showOptions ? (
            <h2>{t(meta.headingKey)}</h2>
          ) : (
            <div class="prose">
              <h2>{t(meta.optionHeadingKey)}</h2>
              <p>
                <small>{t(meta.optionCountKey, { count: rows.length })}</small>
              </p>
            </div>
          )}
          <AttributeUsageTable
            emptyText={t(showOptions ? meta.noneKey : meta.optionNoneKey)}
            kind={kind}
            rows={rows}
            showOptions={showOptions}
          />
        </>
      );
    })}
  </>
);

/** The data the attribute detail page shows beyond the attribute itself: how
 * many records use each option, and which records use the attribute. */
export type AttributePageData = {
  counts: Map<number, number>;
  usageGroups: AttributeUsageGroup[];
};

export const adminAttributePage = (
  attribute: AttributeWithOptions,
  session: AdminSession,
  error: string | undefined,
  data: AttributePageData,
  values?: SubmittedValueProps["values"],
): string =>
  renderAdminPageSpec({
    body: (
      <>
        <h1>{flatText(attribute.name)}</h1>

        <WritableOnly>
          <AdminSaveForm
            action={`/admin/attributes/${attribute.id}/edit`}
            legend={t("attributes.attribute_column")}
            submitLabel={t("attributes.update")}
          >
            <Raw
              html={getAttributeForm().render(
                values ?? { name: attribute.name, scope: attribute.scope },
              )}
            />
          </AdminSaveForm>
        </WritableOnly>

        {/* jscpd:ignore-start -- declarative ordered-child section spec */}
        {orderedChildSection({
          addAction: `/admin/attributes/${attribute.id}/options`,
          addFormHtml: attributeOptionForm.render(),
          addFormId: "new-attribute-option",
          addLabel: t("attributes.add_option"),
          countHeader: t(countColumnKey(data.usageGroups)),
          counts: data.counts,
          emptyText: t("attributes.no_options"),
          heading: t("attributes.options_heading"),
          items: attribute.options,
          labelHeader: t("attributes.option_column"),
          reorder: ORDERED_LISTS.attributeOption.column(attribute.id),
        })}
        {/* jscpd:ignore-end */}

        <AttributeUsageSections
          showOptions={true}
          usageGroups={data.usageGroups}
        />

        <WritableDangerLink
          href={adminPath("attributeDelete", { id: attribute.id })}
        >
          {t("attributes.delete.link")}
        </WritableDangerLink>
      </>
    ),
    flash: { error },
    route: "attribute",
    session,
    title: t("attributes.detail_title", {
      name: flatText(attribute.name),
    }),
  });

/* jscpd:ignore-start -- declarative shared-factory specs matching questions.tsx */
const renderOptionEditPage = childEditPage({
  context: (attribute: AttributeWithOptions) =>
    t("attributes.edit_option.attribute_context", {
      name: attributeName(attribute),
    }),
  deleteLabel: "attributes.option.delete.link",
  form: attributeOptionForm,
  list: ORDERED_LISTS.attributeOption,
  prefix: "attributes.edit_option",
  route: "attributeOptionEdit",
});
/* jscpd:ignore-end */

/** Option edit page: the editable option text, the records that have this
 * option set, and the delete action. Ordering still lives on the attribute
 * page. */
export const adminAttributeOptionEditPage = (
  attribute: AttributeWithOptions,
  option: AttributeOption,
  session: AdminSession,
  error: string | undefined,
  usageGroups: AttributeUsageGroup[],
): string =>
  renderOptionEditPage(attribute, option, session, error, {
    after: (
      <AttributeUsageSections showOptions={false} usageGroups={usageGroups} />
    ),
  });

/* jscpd:ignore-start -- declarative shared-factory specs matching questions.tsx */
export const adminAttributeDeletePage = recordDeletePage("attributeDelete", {
  name: attributeName,
});

export const adminAttributeOptionDeletePage = rowDeletePage(
  "attributeOptionDelete",
  attributeName,
);

type RecordAttributesPanelProps = {
  action: string;
  attributes: AttributeWithOptions[];
  canManageAttributes: boolean;
  recordName: string;
  revision?: number;
  selectedOptionIds: Set<number>;
};

export const RecordAttributesPanel = ({
  action,
  attributes,
  canManageAttributes,
  recordName,
  revision,
  selectedOptionIds,
}: RecordAttributesPanelProps): JSX.Element =>
  listingChoicePanel(
    t("attributes.listing.heading", { listing: recordName }),
    canManageAttributes ? (
      <p>
        <BackButton href={adminPattern("attributes")}>
          {t("attributes.listing.manage")}
        </BackButton>
      </p>
    ) : null,
    attributes,
    () => (
      /* jscpd:ignore-end */
      <p>
        {t("attributes.listing.none")}
        {canManageAttributes && (
          <>
            {" "}
            <a href={adminPattern("attributes")}>
              {t("attributes.listing.create_first")}
            </a>
            .
          </>
        )}
      </p>
    ),
    (availableAttributes) => (
      <AdminSaveForm
        action={action}
        layout="sections"
        submitLabel={t("common.save")}
      >
        {revision === undefined ? null : (
          <input name={REVISION_FIELD} type="hidden" value={String(revision)} />
        )}
        <FormSections
          sections={availableAttributes.map((attribute) => ({
            children:
              attribute.options.length === 0 ? (
                <p>
                  <em>{t("attributes.listing.no_options")}</em>
                </p>
              ) : (
                attribute.options.map((option) => (
                  <IdCheckboxLabel
                    checkedIds={selectedOptionIds}
                    id={option.id}
                    label={` ${option.text}`}
                    name="optionIds"
                  />
                ))
              ),
            // The row-based checkbox layout the logistics tab's user selector
            // uses. An attribute's options flow as a wrapping row under its
            // legend, instead of stacking one per line.
            className: "checkboxes admin-form-section",
            legend: attribute.name,
          }))}
        />
      </AdminSaveForm>
    ),
  );

type ListingAttributesPanelProps = ListingPanelProps & {
  attributes: AttributeWithOptions[];
  selectedOptionIds: Set<number>;
};

export const ListingAttributesPanel = ({
  attributes,
  listing,
  selectedOptionIds,
}: ListingAttributesPanelProps): JSX.Element => (
  <RecordAttributesPanel
    action={`/admin/listing/${listing.id}/attributes`}
    attributes={attributes}
    canManageAttributes={true}
    recordName={listing.name}
    selectedOptionIds={selectedOptionIds}
  />
);

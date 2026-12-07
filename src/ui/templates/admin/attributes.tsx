// effects: pure
import type { AttributeOption, AttributeWithOptions } from "#db/attributes.ts";
import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import type { AttributeListingRow } from "#routes/admin/attribute-page-data.ts";
import { adminPath, adminPattern } from "#shared/admin-surface.ts";
import { flatText } from "#shared/flat-text.ts";
import type { SubmittedValueProps } from "#shared/form-data.ts";
import { ORDERED_LISTS } from "#shared/ordered-lists.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import { childEditPage } from "#templates/admin/child-edit-page.tsx";
import {
  recordDeletePage,
  rowDeletePage,
} from "#templates/admin/delete-page.tsx";
import { BackButton, SubmitButton } from "#templates/components/actions.tsx";
import {
  FormSections,
  IdCheckboxLabel,
} from "#templates/components/aggregate-sections.tsx";
import { linkCell } from "#templates/components/link-cell.tsx";
import {
  itemsOrEmptyNote,
  reorderableListPage,
  reorderCountTable,
} from "#templates/components/reorder-list.tsx";
import { SaveForm } from "#templates/components/save-form.tsx";
import { renderTable } from "#templates/components/table.tsx";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";
import {
  attributeOptionForm,
  getAttributeForm,
} from "#templates/fields/attribute.ts";
import type { AdminSession } from "#types";
import {
  type ListingPanelProps,
  listingChoicePanel,
} from "./listing-panel-frame.tsx";
import { WritableDangerLink, WritableOnly } from "./writable-only.tsx";

/** An attribute's name on one line: the name its pages show. */
const attributeName = (attribute: AttributeWithOptions): string =>
  flatText(attribute.name);

/** A listing an attribute belongs to. A listing nobody can book is dimmed. */
const attributeListingLink = linkCell(
  (listing: AttributeListingRow) => adminPath("listing", { id: listing.id }),
  (listing) => listing.name,
  (listing) => (listing.active ? undefined : "muted"),
);

const attributeListingColumn: TableColumn<AttributeListingRow> =
  translatedTableColumn("terms.listing", attributeListingLink);

const attributeOptionColumn: TableColumn<AttributeListingRow> =
  translatedTableColumn("attributes.options_column", (listing) =>
    listing.optionTexts.join(", "),
  );

const attributeListingsOnlyTable = defineTable([attributeListingColumn]);
const attributeListingsWithOptionsTable = defineTable([
  attributeListingColumn,
  attributeOptionColumn,
]);

/** Where one of an attribute's options is edited or deleted. */
const optionPath = (
  route: "attributeOptionDelete" | "attributeOptionEdit",
  attributeId: number,
  optionId: number,
): string => adminPath(route, { id: attributeId, optionId });

export const adminAttributesPage = (
  attributes: AttributeWithOptions[],
  session: AdminSession,
  error?: string,
): string =>
  reorderableListPage({
    addFormHtml: getAttributeForm().render(),
    addLabel: t("attributes.add_submit"),
    columns: [
      {
        cell: linkCell(
          (attribute: AttributeWithOptions) =>
            adminPath("attribute", { id: attribute.id }),
          attributeName,
        ),
        header: t("attributes.attribute_column"),
      },
      {
        cell: (attribute) => attribute.options.length,
        class: "quantity",
        header: t("attributes.options_column"),
      },
    ],
    emptyText: t("attributes.none"),
    error,
    items: attributes,
    newFormId: "new-attribute",
    reorder: ORDERED_LISTS.attribute.column(),
    route: "attributes",
    session,
    title: t("attributes.title"),
  });

/** The listings that use an attribute (or one of its options), each linking to
 * the listing's admin page. Deactivated listings render muted, like the item
 * pickers. The options column (which of the attribute's options each listing
 * selected) only makes sense at attribute level, so it is opt-in. */
const AttributeListingsTable = ({
  listings,
  emptyText,
  showOptions,
}: {
  listings: AttributeListingRow[];
  emptyText: string;
  showOptions: boolean;
}): JSX.Element =>
  itemsOrEmptyNote(listings, <em>{emptyText}</em>, (rows) =>
    renderTable(
      showOptions
        ? attributeListingsWithOptionsTable
        : attributeListingsOnlyTable,
      rows,
    ),
  );

/** The data the attribute detail page shows beyond the attribute itself: how
 * many listings use each option, and which listings use the attribute. */
export type AttributePageData = {
  listingCounts: Map<number, number>;
  listings: AttributeListingRow[];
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
          <SaveForm
            action={`/admin/attributes/${attribute.id}/edit`}
            submitLabel={t("attributes.update")}
          >
            <Raw
              html={getAttributeForm().render(
                values ?? { name: attribute.name, scope: attribute.scope },
              )}
            />
          </SaveForm>
        </WritableOnly>

        <h2>{t("attributes.options_heading")}</h2>
        <WritableOnly>
          <SaveForm
            action={`/admin/attributes/${attribute.id}/options`}
            id="new-attribute-option"
            submitIcon="plus"
            submitLabel={t("attributes.add_option")}
          >
            <Raw html={attributeOptionForm.render()} />
          </SaveForm>
        </WritableOnly>

        {reorderCountTable({
          count: (option) => data.listingCounts.get(option.id) ?? 0,
          countHeader: t("attributes.listings_column"),
          editHref: (option) =>
            optionPath("attributeOptionEdit", attribute.id, option.id),
          emptyText: t("attributes.no_options"),
          items: attribute.options,
          label: (option) => option.text,
          labelHeader: t("attributes.option_column"),
          reorder: ORDERED_LISTS.attributeOption.column(attribute.id),
        })}

        <h2>{t("attributes.listings.heading")}</h2>
        <AttributeListingsTable
          emptyText={t("attributes.listings.none")}
          listings={data.listings}
          showOptions={true}
        />

        <WritableDangerLink
          href={adminPath("attributeDelete", { id: attribute.id })}
        >
          {t("attributes.delete.link")}
        </WritableDangerLink>
      </>
    ),
    flash: { error },
    route: "attributes",
    session,
    title: t("attributes.detail_title", {
      name: flatText(attribute.name),
    }),
  });

/** Option edit page: a back link to the attribute, the editable option text,
 * the listings that have this option set, and the delete action. Ordering
 * still lives on the attribute page. */
export const adminAttributeOptionEditPage = (
  attribute: AttributeWithOptions,
  option: AttributeOption,
  session: AdminSession,
  error: string | undefined,
  listings: AttributeListingRow[],
): string =>
  childEditPage({
    backHref: adminPath("attribute", { id: attribute.id }),
    backLabel: t("attributes.edit_option.back_to_attribute"),
    context: t("attributes.edit_option.attribute_context", {
      name: flatText(attribute.name),
    }),
    formAction: optionPath("attributeOptionEdit", attribute.id, option.id),
    heading: t("attributes.edit_option.heading"),
    route: "attributes",
    title: t("attributes.edit_option.title"),
  })(
    session,
    error,
    <>
      <Raw html={attributeOptionForm.render({ text: option.text })} />
      <SubmitButton icon="save">
        {t("attributes.edit_option.save")}
      </SubmitButton>
    </>,
    <>
      <div class="prose">
        <h2>{t("attributes.edit_option.listings_heading")}</h2>
        <p>
          <small>
            {t("attributes.edit_option.listings_count", {
              count: listings.length,
            })}
          </small>
        </p>
      </div>
      <AttributeListingsTable
        emptyText={t("attributes.edit_option.listings_none")}
        listings={listings}
        showOptions={false}
      />

      <p>
        <a
          class="danger"
          href={optionPath("attributeOptionDelete", attribute.id, option.id)}
        >
          {t("attributes.option.delete.link")}
        </a>
      </p>
    </>,
  );

export const adminAttributeDeletePage = recordDeletePage("attributeDelete", {
  name: attributeName,
});

export const adminAttributeOptionDeletePage = rowDeletePage(
  "attributeOptionDelete",
  attributeName,
);

type ListingAttributesPanelProps = ListingPanelProps & {
  attributes: AttributeWithOptions[];
  selectedOptionIds: Set<number>;
};

export const ListingAttributesPanel = (
  props: ListingAttributesPanelProps,
): JSX.Element => {
  const { attributes, listing, selectedOptionIds } = props;
  return listingChoicePanel(
    t("attributes.listing.heading", { listing: listing.name }),
    <p>
      <BackButton href={adminPattern("attributes")}>
        {t("attributes.listing.manage")}
      </BackButton>
    </p>,
    attributes,
    () => (
      <p>
        {t("attributes.listing.none")}{" "}
        <a href={adminPattern("attributes")}>
          {t("attributes.listing.create_first")}
        </a>
        .
      </p>
    ),
    (availableAttributes) => (
      <SaveForm
        action={`/admin/listing/${listing.id}/attributes`}
        submitLabel={t("common.save")}
      >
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
            className: "checkboxes listing-section",
            legend: attribute.name,
          }))}
        />
      </SaveForm>
    ),
  );
};

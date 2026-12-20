// effects: pure
import { t } from "#i18n";
import { toMajorUnits } from "#shared/currency.ts";
import type { Field } from "#shared/forms/field.ts";
import {
  getSavedFormData,
  savedFormValueOrNull,
} from "#shared/forms/saved-data.ts";
import { entityToFieldValues } from "#shared/forms/values.ts";
import { requireValue } from "#shared/required-value.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { ListingCategorySelect } from "#templates/admin/listings/category-select.tsx";
import { groupedRecordFields } from "#templates/admin/resource-pages.tsx";
import { AdminFieldset } from "#templates/components/admin-fieldset.tsx";
import { AdminSaveForm } from "#templates/components/admin-form.tsx";
import { renderTable } from "#templates/components/table.tsx";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";
import { groupForms } from "#templates/fields/group.ts";
import {
  availableDayCounts,
  type Category,
  dayPriceFor,
  type Group,
  type ListingWithCount,
} from "#types";

const groupToFieldValues = (
  fields: readonly Field[],
  group?: Group,
): Record<string, string | number | null> =>
  entityToFieldValues(
    group,
    fields,
    {
      maxAttendees: (value) => value.maxAttendees || null,
    },
    // A new group's form starts with its hidden-listings box ticked, matching
    // the column default. The public group page offers hidden members until
    // the operator unticks it.
    group === undefined ? { showHiddenListings: "1" } : undefined,
  );

const groupSections = (group?: Group): JSX.Element => {
  const { fields } =
    group === undefined ? groupForms.create() : groupForms.edit();
  return groupedRecordFields(
    fields,
    (field) =>
      field.type === "checkbox-group"
        ? "listings_table.options_visibility"
        : "terms.group",
    getSavedFormData() ? undefined : groupToFieldValues(fields, group),
  );
};

const groupCategories = (
  categories?: readonly Category[],
  selectedIds: readonly number[] = getSavedFormData()?.getNumberArray(
    "categoryIds",
  ) ?? [],
): JSX.Element | null =>
  categories === undefined ? null : (
    <ListingCategorySelect
      categories={categories}
      hintKey="groups.category_hint"
      selectedIds={selectedIds}
    />
  );

/** The fields of the group create page. */
export const groupCreateFields = (
  categories?: readonly Category[],
): JSX.Element => (
  <>
    {groupSections()}
    {groupCategories(categories)}
  </>
);

/** A package member's saved price and quantity values, keyed by listing id. */
export type PackageMemberValues = ReadonlyMap<
  number,
  {
    price: number | null;
    quantity: number;
    dayPrices?: ReadonlyMap<number, number>;
  }
>;

const packagePriceInput = (
  name: string,
  price: number,
  override: number | null = null,
): JSX.Element => (
  <input
    inputmode="decimal"
    name={name}
    placeholder={toMajorUnits(price)}
    type="text"
    value={
      savedFormValueOrNull(name) ??
      (override === null ? "" : toMajorUnits(override))
    }
  />
);

const MemberDayPriceInputs = ({
  listing,
  dayPrices,
}: {
  listing: ListingWithCount;
  dayPrices: ReadonlyMap<number, number> | undefined;
}): JSX.Element => (
  <div class="package-day-prices">
    {availableDayCounts(listing).map((days) => (
      <label>
        {t("fields.group.package_day_price", { count: days })}
        {packagePriceInput(
          `packageDayPrice${listing.id}Days${days}`,
          requireValue(
            dayPriceFor(listing, days),
            `Missing day price for ${days} days`,
          ),
          dayPrices?.get(days),
        )}
      </label>
    ))}
  </div>
);

/** A package group's member listings plus their saved price/quantity values —
 *  the pair the members table and the edit panel both work from. */
type PackageMembersProps = {
  listings: ListingWithCount[];
  members: PackageMemberValues;
};

const packageMembersTable = defineTable<ListingWithCount, PackageMemberValues>([
  translatedTableColumn("common.name", (listing) => listing.name),
  {
    cell: (listing, members) => {
      const member = members.get(listing.id);
      return (
        <>
          {packagePriceInput(
            `packagePrice${listing.id}`,
            listing.unitPrice,
            member?.price,
          )}
          {listing.customisableDays && (
            <MemberDayPriceInputs
              dayPrices={member?.dayPrices}
              listing={listing}
            />
          )}
        </>
      );
    },
    header: () => t("fields.group.package_price"),
  },
  {
    cell: (listing, members) => {
      const name = `packageQty${listing.id}`;
      return (
        <input
          inputmode="numeric"
          min="1"
          name={name}
          type="number"
          value={
            savedFormValueOrNull(name) ??
            String(members.get(listing.id)?.quantity ?? 1)
          }
        />
      );
    },
    header: () => t("fields.group.package_quantity"),
  },
]);

const PackageMembersTable = ({
  listings,
  members,
}: PackageMembersProps): JSX.Element => (
  <AdminFieldset
    className="admin-form-section package-prices"
    legend={t("groups.package_prices.heading")}
  >
    <p>{t("groups.package_prices.hint")}</p>
    {listings.length === 0 ? (
      <p>{t("groups.package_prices.no_listings")}</p>
    ) : (
      renderTable(packageMembersTable, listings, { context: members })
    )}
  </AdminFieldset>
);

/** The Edit tab's group fields and per-listing package values. */
export const GroupEditPanel = ({
  categories,
  group,
  listings,
  members,
  selectedCategoryIds,
}: PackageMembersProps & {
  categories?: readonly Category[] | undefined;
  group: Group;
  selectedCategoryIds?: readonly number[] | undefined;
}): JSX.Element => (
  <AdminSaveForm
    action={`/admin/groups/${group.id}/edit`}
    layout="sections"
    submitLabel={t("common.save_changes")}
  >
    {groupSections(group)}
    {groupCategories(categories, selectedCategoryIds)}
    <PackageMembersTable listings={listings} members={members} />
  </AdminSaveForm>
);

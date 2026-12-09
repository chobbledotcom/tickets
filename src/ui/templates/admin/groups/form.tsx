// effects: pure
import { t } from "#i18n";
import { toMajorUnits } from "#shared/currency.ts";
import type { Field } from "#shared/forms/field.ts";
import { entityToFieldValues } from "#shared/forms/values.ts";
import { requireValue } from "#shared/required-value.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { ListingCategorySelect } from "#templates/admin/listings/category-select.tsx";
import { groupedRecordFields } from "#templates/admin/resource-pages.tsx";
import { AdminFieldset } from "#templates/components/admin-fieldset.tsx";
import { AdminSaveForm } from "#templates/components/admin-form.tsx";
import { renderTable } from "#templates/components/table.tsx";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";
import { getGroupCreateForm, getGroupForm } from "#templates/fields/group.ts";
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
    group === undefined ? getGroupCreateForm() : getGroupForm();
  return groupedRecordFields(
    fields,
    (field) =>
      field.type === "checkbox-group"
        ? "listings_table.options_visibility"
        : "terms.group",
    groupToFieldValues(fields, group),
  );
};

const GroupCategorySection = ({
  categories,
  selectedCategoryIds = [],
}: {
  categories?: readonly Category[] | undefined;
  selectedCategoryIds?: readonly number[] | undefined;
}): JSX.Element | null =>
  categories === undefined ? null : (
    <ListingCategorySelect
      categories={categories}
      hintKey="groups.category_hint"
      selectedIds={selectedCategoryIds}
    />
  );

/** The fields of the group create page. */
export const groupCreateFields = (
  categories?: readonly Category[],
): JSX.Element => (
  <>
    {groupSections()}
    <GroupCategorySection categories={categories} />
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

const MemberDayPriceInputs = ({
  listing,
  dayPrices,
}: {
  listing: ListingWithCount;
  dayPrices: ReadonlyMap<number, number> | undefined;
}): JSX.Element => (
  <div class="package-day-prices">
    {availableDayCounts(listing).map((days) => {
      const override = dayPrices?.get(days);
      return (
        <label>
          {t("fields.group.package_day_price", { count: days })}
          <input
            inputmode="decimal"
            name={`packageDayPrice${listing.id}Days${days}`}
            // Every count from availableDayCounts has a configured day price.
            placeholder={toMajorUnits(
              requireValue(
                dayPriceFor(listing, days),
                `Missing day price for ${days} days`,
              ),
            )}
            type="text"
            value={override === undefined ? "" : toMajorUnits(override)}
          />
        </label>
      );
    })}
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
      // null/absent means no override. 0 means free.
      const override = member?.price ?? null;
      return (
        <>
          <input
            inputmode="decimal"
            name={`packagePrice${listing.id}`}
            placeholder={toMajorUnits(listing.unitPrice)}
            type="text"
            value={override === null ? "" : toMajorUnits(override)}
          />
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
    cell: (listing, members) => (
      <input
        inputmode="numeric"
        min="1"
        name={`packageQty${listing.id}`}
        type="number"
        value={String(members.get(listing.id)?.quantity ?? 1)}
      />
    ),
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
    <GroupCategorySection
      categories={categories}
      selectedCategoryIds={selectedCategoryIds}
    />
    <PackageMembersTable listings={listings} members={members} />
  </AdminSaveForm>
);

/** The read-only preview of the example data. Each link shows from both
 *  sides: a listing names its groups, and a group names its listings. */

import { t } from "#i18n";
import type {
  PreviewGroup,
  PreviewListing,
  SeedPreview,
} from "#shared/seeds/preview.ts";
import { SubmitButton } from "#templates/components/actions.tsx";
import { renderTable } from "#templates/components/table.tsx";

/** The names of the linked rows, or a word for none. */
const joined = (names: readonly string[]): string =>
  names.length === 0 ? t("common.none") : names.join(", ");

type ColumnList<Key extends string> = readonly (readonly [
  key: Key,
  headerKey: string,
])[];

/* jscpd:ignore-start -- static column data, not code */
const LISTING_COLUMNS = [
  ["name", "admin.seeds.field.name"],
  ["type", "admin.seeds.field.listing_type"],
  ["places", "admin.seeds.field.places"],
  ["customers", "admin.seeds.field.customers"],
  ["groups", "admin.seeds.field.groups"],
] as const;

const GROUP_COLUMNS = [
  ["name", "admin.seeds.field.name"],
  ["package", "admin.seeds.field.package"],
  ["members", "admin.seeds.field.members"],
] as const;
/* jscpd:ignore-end */

/** The text of each column of one listing row. */
const listingText = (listing: PreviewListing) => ({
  customers: String(listing.customers),
  groups: joined(listing.groups),
  name: listing.name,
  places: String(listing.maxAttendees),
  type: t(`fields.listing.type.${listing.type}`),
});

/** The text of each column of one group row. */
const groupText = (group: PreviewGroup) => ({
  members: joined(group.members),
  name: group.name,
  package: t(group.isPackage ? "common.yes" : "common.no"),
});

/** One preview table. Each row holds the text of every column. */
const previewTable = <Key extends string>(
  columns: ColumnList<Key>,
  rows: readonly Record<Key, string>[],
  emptyKey: string,
): JSX.Element =>
  renderTable(
    {
      columns: columns.map(([key, headerKey]) => ({
        cell: (row: Record<Key, string>) => row[key],
        header: () => t(headerKey),
        key,
      })),
    },
    rows,
    { empty: t(emptyKey) },
  );

export const SeedsPreview = ({
  preview,
  revision,
}: {
  preview: SeedPreview;
  revision: string;
}): JSX.Element => (
  <section>
    <h2>{t("admin.seeds.preview.heading")}</h2>
    <p>{t("admin.seeds.preview.intro")}</p>
    <h3>{t("admin.seeds.preview.listings_heading")}</h3>
    {previewTable(
      LISTING_COLUMNS,
      preview.listings.map(listingText),
      "admin.seeds.preview.empty_listings",
    )}
    <h3>{t("admin.seeds.preview.groups_heading")}</h3>
    {previewTable(
      GROUP_COLUMNS,
      preview.groups.map(groupText),
      "admin.seeds.preview.empty_groups",
    )}
    <p>
      {t("admin.seeds.preview.totals", {
        customers: preview.totals.customers,
        groups: preview.totals.groups,
        listings: preview.totals.listings,
      })}
    </p>
    <p>{t("admin.seeds.preview.free_note")}</p>
    <input name="previewed" type="hidden" value={revision} />
    <p class="form-actions">
      <SubmitButton icon="plus" name="command" value="create">
        {t("admin.seeds.create")}
      </SubmitButton>
    </p>
  </section>
);

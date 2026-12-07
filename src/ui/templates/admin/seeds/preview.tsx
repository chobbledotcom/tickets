/** The read-only preview of the example data. Each link shows from both
 *  sides. A listing names its groups, and a group names its listings. A
 *  review names the rows that it is about. */

import { t } from "#i18n";
import type { DraftKind } from "#shared/seeds/draft.ts";
import type {
  PreviewGroup,
  PreviewItem,
  PreviewListing,
  PreviewReview,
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

const REVIEW_COLUMNS = [
  ["name", "reviews.field.name"],
  ["rating", "reviews.field.rating"],
  ["about", "admin.seeds.field.about"],
] as const;

const ABOUT_KEYS: Record<PreviewItem["kind"], string> = {
  groups: "admin.seeds.preview.about_group",
  listings: "admin.seeds.preview.about_listing",
};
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

/** The text of each column of one review row. */
const reviewText = (review: PreviewReview) => ({
  about: joined(
    review.about.map(({ kind, name }) => t(ABOUT_KEYS[kind], { name })),
  ),
  name: review.name,
  rating: review.rating === null ? t("common.none") : String(review.rating),
});

/** Draws the rows of one kind under their heading. `text` gives the text of
 *  every column of a row. */
const tableOf =
  <Row, Key extends string>(
    kind: DraftKind,
    columns: ColumnList<Key>,
    text: (row: Row) => Record<Key, string>,
  ) =>
  (rows: readonly Row[]): JSX.Element => (
    <>
      <h3>{t(`admin.seeds.preview.${kind}_heading`)}</h3>
      {renderTable(
        {
          columns: columns.map(([key, headerKey]) => ({
            cell: (row: Record<Key, string>) => row[key],
            header: () => t(headerKey),
            key,
          })),
        },
        rows.map(text),
        { empty: t(`admin.seeds.preview.empty_${kind}`) },
      )}
    </>
  );

const listingTable = tableOf("listings", LISTING_COLUMNS, listingText);

const groupTable = tableOf("groups", GROUP_COLUMNS, groupText);

const reviewTable = tableOf("reviews", REVIEW_COLUMNS, reviewText);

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
    {listingTable(preview.listings)}
    {groupTable(preview.groups)}
    {reviewTable(preview.reviews)}
    <p>
      {t("admin.seeds.preview.totals", {
        customers: preview.totals.customers,
        groups: preview.totals.groups,
        listings: preview.totals.listings,
        reviews: preview.totals.reviews,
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

/** The read-only preview of the example data. */

import { t } from "#i18n";
import type { PreviewListing, SeedPreview } from "#shared/seeds/preview.ts";
import { SubmitButton } from "#templates/components/actions.tsx";
import { renderTable } from "#templates/components/table.tsx";

const LISTING_TABLE = {
  columns: [
    {
      cell: (listing: PreviewListing) => listing.name,
      header: () => t("admin.seeds.field.name"),
      key: "name",
    },
    {
      cell: (listing: PreviewListing) =>
        t(`fields.listing.type.${listing.type}`),
      header: () => t("admin.seeds.field.listing_type"),
      key: "type",
    },
    {
      cell: (listing: PreviewListing) => String(listing.maxAttendees),
      header: () => t("admin.seeds.field.places"),
      key: "places",
    },
    {
      cell: (listing: PreviewListing) => String(listing.customers),
      header: () => t("admin.seeds.field.customers"),
      key: "customers",
    },
  ],
};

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
    {renderTable(LISTING_TABLE, preview.listings, {
      empty: t("admin.seeds.preview.empty_listings"),
    })}
    <p>
      {t("admin.seeds.preview.totals", {
        customers: preview.totals.customers,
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

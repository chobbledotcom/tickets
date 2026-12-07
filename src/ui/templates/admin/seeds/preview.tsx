/** The read-only preview of the example data. */

import { t } from "#i18n";
import type { SeedPreview } from "#shared/seeds/preview.ts";
import { SubmitButton } from "#templates/components/actions.tsx";
import { renderTable } from "#templates/components/table.tsx";

/** One preview table. With no row, it shows the empty note. */
const PreviewTable = ({
  empty,
  headers,
  rows,
}: {
  empty: string;
  headers: readonly string[];
  rows: readonly (readonly string[])[];
}): JSX.Element =>
  renderTable(
    {
      columns: headers.map((header, index) => ({
        cell: (row: readonly string[]) => row[index] ?? "",
        header: () => t(header),
        key: String(index),
      })),
    },
    rows,
    { empty },
  );

export const SeedsPreview = ({
  preview,
  revision,
}: {
  preview: SeedPreview;
  revision: string;
}): JSX.Element => {
  const listingRows = preview.listings.map((listing) => [
    listing.name,
    String(listing.maxAttendees),
    String(listing.customers),
  ]);
  return (
    <section>
      <h2>{t("admin.seeds.preview.heading")}</h2>
      <p>{t("admin.seeds.preview.intro")}</p>
      <h3>{t("admin.seeds.preview.listings_heading")}</h3>
      <PreviewTable
        empty={t("admin.seeds.preview.empty_listings")}
        headers={[
          "admin.seeds.field.name",
          "admin.seeds.field.places",
          "admin.seeds.field.customers",
        ]}
        rows={listingRows}
      />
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
};

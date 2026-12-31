import { logActivity } from "#db/activity-log.ts";
import { type TxScope, withTransaction } from "#db/client.ts";
import { existsOn, records } from "#db/record-table.ts";
import { settingsRead } from "#db/settings/read.ts";
import type { IdRouteHandler } from "#features/http/entity.ts";
import { notFoundResponse, redirect } from "#features/http/response.ts";
import { formGuardAt } from "#features/http/route-gates.ts";
import { t } from "#i18n";
import type { AdminFeatureKey } from "#shared/admin/features.ts";
import { countLabel } from "#shared/format-units.ts";
import { listingWithCountHandler } from "./listing-entity.ts";

type ListingChoicePostConfig = {
  feature: AdminFeatureKey;
  fieldName: string;
  label: string;
  noun: string;
  /** The route this post serves, whose declaration names the audience. */
  pattern: string;
  selectIds?: (tx: TxScope, ids: number[]) => Promise<number[]>;
  saveIds: (tx: TxScope, listingId: number, ids: number[]) => Promise<void>;
  tab: string;
};

export const createListingChoicePost = ({
  feature,
  fieldName,
  label,
  noun,
  pattern,
  selectIds,
  saveIds,
  tab,
}: ListingChoicePostConfig): IdRouteHandler =>
  listingWithCountHandler(formGuardAt(pattern))(
    async (listing, _session, form, _request, { id }) => {
      if (!settingsRead.features[feature]) return notFoundResponse();
      const submitted = form.getNumberArray(fieldName);
      const saved = await withTransaction(async (tx) => {
        if (!(await existsOn(tx, records.listings.byId(id)))) return false;
        const ids = selectIds ? await selectIds(tx, submitted) : submitted;
        await saveIds(tx, id, ids);
        const count = countLabel(ids.length, noun);
        await logActivity(
          `${label} updated for '${listing.name}' (${count})`,
          listing,
          undefined,
          tx,
        );
        return true;
      });
      if (!saved) return notFoundResponse();
      return redirect(
        `/admin/listing/${id}/${tab}`,
        t("listings_table.choices_updated", { label }),
        true,
      );
    },
  );

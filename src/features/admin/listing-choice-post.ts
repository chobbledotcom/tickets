import { logActivity } from "#db/activity-log.ts";
import { type TxScope, withTransaction } from "#db/client.ts";
import { existsOn, records } from "#db/record-table.ts";
import { t } from "#i18n";
import type { IdRouteHandler } from "#routes/entity.ts";
import { notFoundResponse, redirect } from "#routes/response.ts";
import { formGuardAt } from "#routes/route-gates.ts";
import { countLabel } from "#shared/format-units.ts";
import { listingWithCountHandler } from "./listing-entity.ts";

type ListingChoicePostConfig = {
  fieldName: string;
  label: string;
  noun: string;
  /** The route this post serves, whose declaration names its audience and
   *  required feature. */
  pattern: string;
  selectIds?: (tx: TxScope, ids: number[]) => Promise<number[]>;
  saveIds: (tx: TxScope, listingId: number, ids: number[]) => Promise<void>;
  tab: string;
};

export const createListingChoicePost = ({
  fieldName,
  label,
  noun,
  pattern,
  selectIds,
  saveIds,
  tab,
}: ListingChoicePostConfig): IdRouteHandler =>
  listingWithCountHandler(formGuardAt(pattern))(
    async (listing, _session, form) => {
      const submitted = form.getNumberArray(fieldName);
      const saved = await withTransaction(async (tx) => {
        if (!(await existsOn(tx, records.listings.byId(listing.id)))) {
          return false;
        }
        const ids = selectIds ? await selectIds(tx, submitted) : submitted;
        await saveIds(tx, listing.id, ids);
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
        `/admin/listing/${listing.id}/${tab}`,
        t("listings_table.choices_updated", { label }),
        true,
      );
    },
  );

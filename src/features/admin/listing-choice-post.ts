import { logActivity } from "#db/activity-log.ts";
import { type TxScope, withTransaction } from "#db/client.ts";
import { getListingWithCount } from "#db/listings/records.ts";
import { existsOn, recordsOf } from "#db/record-table.ts";
import {
  type TableHandle,
  type TableWithId,
  tables,
} from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { t } from "#i18n";
import {
  createIdEntityHandler,
  type EntityLoader,
  type IdRouteHandler,
} from "#routes/entity.ts";
import { notFoundResponse, redirect } from "#routes/response.ts";
import { formGuardAt } from "#routes/route-gates.ts";
import type { AdminFeatureKey } from "#shared/admin-features.ts";
import { countLabel } from "#shared/format-units.ts";
import type { ListingWithCount } from "#types";

type RecordChoicePostConfig<Row extends { readonly name: string }> = {
  readonly feature: AdminFeatureKey;
  readonly fieldName: string;
  readonly label: string;
  readonly load: EntityLoader<Row>;
  readonly logTarget?: (row: Row) => ListingWithCount | undefined;
  readonly noun: string;
  readonly pattern: string;
  readonly redirectTo: (id: number) => string;
  readonly saveIds: (tx: TxScope, id: number, ids: number[]) => Promise<void>;
  readonly selectIds?:
    | ((tx: TxScope, ids: number[]) => Promise<number[]>)
    | undefined;
  readonly successMessage: () => string;
  readonly table: TableHandle<TableWithId>;
};

/** Build a feature-gated POST handler that validates and saves selected choice
 *  ids for one record inside a transaction, then redirects with a flash. */
export const createRecordChoicePost = <Row extends { readonly name: string }>({
  feature,
  fieldName,
  label,
  load,
  logTarget,
  noun,
  pattern,
  redirectTo,
  saveIds,
  selectIds,
  successMessage,
  table,
}: RecordChoicePostConfig<Row>): IdRouteHandler =>
  createIdEntityHandler(load)(formGuardAt(pattern))(
    async (row, _session, form, _request, { id }) => {
      if (!settingsRead.features[feature]) return notFoundResponse();
      const submitted = form.getNumberArray(fieldName);
      const saved = await withTransaction(async (tx) => {
        if (!(await existsOn(tx, recordsOf(table).byId(id)))) return false;
        const ids = selectIds ? await selectIds(tx, submitted) : submitted;
        await saveIds(tx, id, ids);
        const count = countLabel(ids.length, noun);
        await logActivity(
          `${label} updated for '${row.name}' (${count})`,
          logTarget?.(row),
          undefined,
          tx,
        );
        return true;
      });
      if (!saved) return notFoundResponse();
      return redirect(redirectTo(id), successMessage(), true);
    },
  );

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
  createRecordChoicePost({
    feature,
    fieldName,
    label,
    load: getListingWithCount,
    logTarget: (row) => row,
    noun,
    pattern,
    redirectTo: (id) => `/admin/listing/${id}/${tab}`,
    saveIds,
    selectIds,
    successMessage: () => t("listings_table.choices_updated", { label }),
    table: tables.listings,
  });

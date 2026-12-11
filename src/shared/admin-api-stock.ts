// effects: pure
/** The stock wire shapes: one location row and one item row, and the two
 *  write bodies of each. Each resource also has a route that moves
 *  a row to another status. The resource table and the stock routes read
 *  them from here. */

import * as v from "valibot";
import {
  apiBodyPair,
  fieldViews,
  idRow,
} from "#shared/rest/api-body-fields.ts";
import { apiFieldsOf } from "#shared/rest/field-values.ts";
import {
  AttachAccessoryBodySchema,
  StockItemAccessoryRowSchema,
  UpdateAccessoryBodySchema,
} from "#shared/stock/accessories.ts";
import {
  AttachItemListingBodySchema,
  StockItemListingRowSchema,
  UpdateItemListingBodySchema,
} from "#shared/stock/item-listings.ts";
import {
  StockItemStatusSchema,
  StockLocationStatusSchema,
} from "#shared/stock/machines.ts";
import { REVISION_FIELD, RevisionSchema } from "#shared/stock/revision.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";

/** An update names the revision that its caller read. */
const UPDATE_READS_REVISION = {
  updateOnly: { [REVISION_FIELD]: RevisionSchema },
};

/** The wire row, write bodies, feature, and status route of one stock
 *  resource. `param` names the id of the row in the status route. */
const stockResource = <
  Views extends Parameters<typeof apiBodyPair>[0],
  Status extends v.GenericSchema,
  const Param extends string,
  Extra extends v.ObjectEntries = Record<never, never>,
>(spec: {
  extraRow?: Extra;
  fields: Views;
  param: Param;
  status: Status;
}) => {
  const bodies = apiBodyPair(spec.fields, UPDATE_READS_REVISION);
  const extra = (spec.extraRow ?? {}) as Extra;
  return {
    api: {
      createBodySchema: bodies.create,
      custom: {
        transition: {
          method: "POST",
          subpath: `:${spec.param}/transition`,
        },
      },
      feature: STOCK_SYSTEM.feature,
      updateBodySchema: bodies.update,
    } as const,
    row: idRow({
      ...fieldViews(spec.fields, "create"),
      ...extra,
      revision: v.number(),
      status: spec.status,
    }),
  };
};

const locationResource = stockResource({
  extraRow: { path: v.string() },
  fields: apiFieldsOf(STOCK_SYSTEM.fields.location),
  param: "locationId",
  status: StockLocationStatusSchema,
});

/** One location as the admin API answers with it. `path` is the code of each
 *  location from the top of the tree down to this one. An update sends the
 *  `revision` that it read. */
export const StockLocationRowSchema = locationResource.row;
export const stockLocationApi = locationResource.api;

const itemResource = stockResource({
  fields: apiFieldsOf(STOCK_SYSTEM.fields.item),
  param: "itemId",
  status: StockItemStatusSchema,
});

const itemWriteBody = <Entries extends v.ObjectEntries>(
  schema: v.ObjectSchema<Entries, undefined>,
) =>
  v.object({
    ...schema.entries,
    listing_id: v.optional(
      v.never(
        "Do not send listing_id on a stock item. Use /api/admin/stock-items/:itemId/listings instead.",
      ),
    ),
  });

/** One stock item as the admin API answers with it. An update sends the
 *  `revision` that it read. */
export const StockItemRowSchema = itemResource.row;
export const stockItemApi = {
  ...itemResource.api,
  children: {
    accessories: {
      createBodySchema: AttachAccessoryBodySchema,
      idParam: "accessoryId",
      path: "accessories",
      responseSchema: v.looseObject({ accessory: StockItemAccessoryRowSchema }),
      updateBodySchema: UpdateAccessoryBodySchema,
    },
    listings: {
      createBodySchema: AttachItemListingBodySchema,
      idParam: "listingId",
      path: "listings",
      responseSchema: v.looseObject({ listing: StockItemListingRowSchema }),
      updateBodySchema: UpdateItemListingBodySchema,
    },
  },
  createBodySchema: itemWriteBody(itemResource.api.createBodySchema),
  custom: {
    ...itemResource.api.custom,
    accessories: {
      method: "GET",
      responseSchema: v.object({
        accessories: v.array(StockItemAccessoryRowSchema),
        parents: v.array(StockItemAccessoryRowSchema),
      }),
      subpath: ":itemId/accessories",
    },
    listings: {
      method: "GET",
      responseSchema: v.object({
        listings: v.array(StockItemListingRowSchema),
      }),
      subpath: ":itemId/listings",
    },
  },
  updateBodySchema: itemWriteBody(itemResource.api.updateBodySchema),
} as const;

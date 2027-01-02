import { tables } from "#db/select/tables.ts";
import { createStockHold, releaseStockHold } from "#db/stock/holds.ts";
import { stockRowExistsPrimary } from "#db/stock/revision-writes.ts";
import { jsonResponse } from "#features/http/response.ts";
import { camelCaseKeys } from "#shared/column-names.ts";
import { parseApiBody } from "#shared/rest/api-body-fields.ts";
import { answerParsed, apiBodyRoute } from "#shared/rest/crud-parsers.ts";
import { recordJsonPolicy } from "#shared/rest/record-api.ts";
import {
  customResourceRoutes,
  gatedByFeature,
} from "#shared/rest/resource-feature.ts";
import type { StockHoldFailure } from "#shared/stock/holds.ts";
import { serializeWire } from "#shared/stock/wire.ts";
import { stockRowBodyRoute } from "./api-links.ts";
import { stockHoldApi } from "./api-schema.ts";
import { stockHoldFailureDetails, stockHoldRefusals } from "./items-record.ts";

const policy = recordJsonPolicy("stockItems");
const wireCreate = serializeWire(stockHoldApi.createResponseSchema);
const wireRelease = serializeWire(stockHoldApi.custom.release.responseSchema);
const wireFailure = serializeWire(stockHoldApi.createConflictSchema);

const refused = (failure: StockHoldFailure): Response => {
  const details = stockHoldFailureDetails(failure);
  return jsonResponse(
    wireFailure(details),
    stockHoldRefusals.status(details.code),
  );
};

const create = apiBodyRoute(policy)((body) =>
  answerParsed(
    parseApiBody(stockHoldApi.createBodySchema, body),
    async (parsed) => {
      const result = await createStockHold(camelCaseKeys(parsed));
      if (!result.ok) return refused(result.error);
      return jsonResponse(
        wireCreate(result.value),
        result.value.replayed ? 200 : 201,
      );
    },
  ),
);

const release = stockRowBodyRoute(
  {
    exists: stockRowExistsPrimary(tables.stock_holds),
    idParam: "holdId",
    label: stockHoldApi.label,
    policy,
    schema: stockHoldApi.custom.release.bodySchema,
  },
  async (holdId, body) => {
    const result = await releaseStockHold({ holdId, ...camelCaseKeys(body) });
    return result.ok
      ? jsonResponse(wireRelease({ hold: result.value }))
      : refused(result.error);
  },
);

export const stockHoldApiRoutes = {
  ...gatedByFeature(stockHoldApi, {
    [`POST /api/admin/${stockHoldApi.path}`]: create,
  }),
  ...customResourceRoutes(stockHoldApi, { release }),
};

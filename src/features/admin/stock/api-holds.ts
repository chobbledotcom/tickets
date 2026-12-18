import { tables } from "#db/select/tables.ts";
import {
  createStockHold,
  releaseStockHold,
  type StockHoldError,
} from "#db/stock/holds.ts";
import { stockRowExistsPrimary } from "#db/stock/revision-writes.ts";
import { withAuth } from "#routes/auth.ts";
import { jsonResponse } from "#routes/response.ts";
import type { RouteHandlerFn } from "#routes/router.ts";
import {
  stockHoldApi,
  wireStockHoldConflict,
  wireStockHoldCreate,
  wireStockHoldRelease,
} from "#shared/admin-api-stock-holds.ts";
import { camelCaseKeys } from "#shared/column-names.ts";
import {
  answerParsed,
  apiRowBodyRoute,
  parseApiBody,
} from "#shared/rest/crud-parsers.ts";
import { recordJsonPolicy } from "#shared/rest/record-api.ts";
import { gatedByFeature } from "#shared/rest/resource-feature.ts";
import { CreateHoldCommandSchema } from "#shared/stock/hold-wire.ts";
import { holdFailureMessage, holdFailureStatus } from "./hold-errors.ts";

const policy = recordJsonPolicy("stockItems");

const refused = (failure: StockHoldError): Response =>
  jsonResponse(
    wireStockHoldConflict({ ...failure, error: holdFailureMessage(failure) }),
    holdFailureStatus[failure.code],
  );

const create: RouteHandlerFn = (request) =>
  withAuth(request, policy, (_session, body) =>
    answerParsed(
      parseApiBody(CreateHoldCommandSchema, body),
      async (command) => {
        const result = await createStockHold(command);
        if (!result.ok) return refused(result.error);
        return jsonResponse(
          wireStockHoldCreate(result.value),
          result.value.replayed ? 200 : 201,
        );
      },
    ),
  );

const release = apiRowBodyRoute(
  {
    exists: stockRowExistsPrimary(tables.stock_holds),
    label: stockHoldApi.label,
    policy,
    schema: stockHoldApi.custom.release.bodySchema,
  },
  async (holdId, body) => {
    const result = await releaseStockHold({ holdId, ...camelCaseKeys(body) });
    return result.ok
      ? jsonResponse(wireStockHoldRelease({ hold: result.value }))
      : refused(result.error);
  },
);

export const stockHoldApiRoutes = gatedByFeature(stockHoldApi, {
  "POST /api/admin/stock-holds": create,
  "POST /api/admin/stock-holds/:holdId/release": release,
});

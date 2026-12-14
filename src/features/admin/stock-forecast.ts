/** Future-day stock forecast page handler (`GET /admin/stock/forecast`). */

import { settingsRead } from "#db/settings/read.ts";
import { loadStockForecastData } from "#db/stock/forecast.ts";
import { t } from "#i18n";
import {
  defineAdminRoutes,
  destinationRoutes,
} from "#routes/admin/route-tables.ts";
import { warehouseFeatureGate } from "#routes/admin/stock-link-actions.ts";
import { htmlResponse } from "#routes/response.ts";
import { pageGuardAt } from "#routes/route-gates.ts";
import {
  paramSpec,
  readParam,
  SingleTextParamSchema,
} from "#shared/param-faults.ts";
import { errorResult } from "#shared/result.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import type { StockForecast } from "#shared/stock/forecast.ts";
import { parseForecastRange } from "#shared/stock/forecast-wire.ts";
import { todayInTz } from "#shared/timezone.ts";
import {
  type DateString,
  parseDateStringOrThrow,
} from "#shared/validation/date-string.ts";
import {
  type StockForecastPageView,
  stockForecastPage,
} from "#templates/admin/stock/forecast.tsx";

const singleDateParam = paramSpec(SingleTextParamSchema, "");

const RANGE_ERROR_KEYS = {
  invalid_date: "stock.forecast.error.invalid_date",
  range_inverted: "stock.forecast.error.range_inverted",
  range_too_long: "stock.forecast.error.range_too_long",
} as const;

type ForecastRequestSuccess = {
  readonly forecast: StockForecast;
  readonly from: DateString;
  readonly to: DateString;
  readonly today: DateString;
};

/** Parse the range, load forecast data, and map ok or error to a Response. */
export const respondStockForecast = async (
  request: Request,
  handlers: {
    readonly onError: (
      failed: StockForecastPageView & { error: string },
    ) => Response;
    readonly onOk: (loaded: ForecastRequestSuccess) => Response;
  },
): Promise<Response> => {
  const params = new URL(request.url).searchParams;
  const today = parseDateStringOrThrow(
    todayInTz(settingsRead.timezone),
    "the configured timezone's clock",
  );
  const fromRaw = params.get("from");
  const toRaw = params.get("to");
  const fromParam = readParam(params, "from", singleDateParam);
  const toParam = readParam(params, "to", singleDateParam);
  const range =
    fromParam.ok && toParam.ok
      ? parseForecastRange(fromParam.value, toParam.value, today)
      : errorResult("invalid_date" as const);
  if (!range.ok) {
    return handlers.onError({
      error: t(RANGE_ERROR_KEYS[range.error]),
      forecast: null,
      from: fromRaw ?? "",
      to: toRaw ?? "",
      today,
    });
  }
  const requestRange = { ...range.value, today };
  const forecast = await loadStockForecastData({
    ...requestRange,
    privateKey: await requireRequestPrivateKey(),
  });
  return handlers.onOk({ ...requestRange, forecast });
};

const handleStockForecastGet = (request: Request): Promise<Response> =>
  pageGuardAt("stockForecast")(request, (session) =>
    warehouseFeatureGate(() =>
      respondStockForecast(request, {
        onError: (loaded) =>
          htmlResponse(stockForecastPage(loaded, session), 400),
        onOk: (loaded) => htmlResponse(stockForecastPage(loaded, session)),
      }),
    ),
  );

export const adminHandlers = defineAdminRoutes(
  destinationRoutes({
    stockForecast: { get: handleStockForecastGet },
  }),
);

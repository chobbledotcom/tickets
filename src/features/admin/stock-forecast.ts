/** Future-day stock forecast page handler (`GET /admin/stock/forecast`). */

import { settingsRead } from "#db/settings/read.ts";
import { loadStockForecastData } from "#db/stock/forecast.ts";
import { t } from "#i18n";
import {
  defineAdminRoutes,
  destinationRoutes,
} from "#routes/admin/route-tables.ts";
import { htmlResponse } from "#routes/response.ts";
import { authResponsePageAt } from "#routes/route-gates.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import type { StockForecast } from "#shared/stock/forecast.ts";
import { parseForecastRangeParams } from "#shared/stock/forecast-wire.ts";
import { KitQuantityOverflow } from "#shared/stock/kit-rollup.ts";
import { todayDateInTz } from "#shared/timezone.ts";
import type { DateString } from "#shared/validation/date-string.ts";
import {
  type StockForecastPageView,
  stockForecastPage,
} from "#templates/admin/stock/forecast.tsx";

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

/** Parse the range and load the forecast. */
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
  const today = todayDateInTz(settingsRead.timezone);
  const range = parseForecastRangeParams(params, today);
  if (!range.ok) {
    return handlers.onError({
      error: t(RANGE_ERROR_KEYS[range.error]),
      forecast: null,
      from: params.get("from") ?? "",
      to: params.get("to") ?? "",
      today,
    });
  }
  const requestRange = { ...range.value, today };
  const forecast = await loadStockForecastData({
    ...requestRange,
    privateKey: await requireRequestPrivateKey(),
  });
  if (forecast instanceof KitQuantityOverflow) {
    return handlers.onError({
      ...requestRange,
      error: t("stock.allocation.error.kit_quantity_overflow", {
        id: forecast.itemId,
      }),
      forecast: null,
    });
  }
  return handlers.onOk({ ...requestRange, forecast });
};

const handleStockForecastGet = authResponsePageAt("stockForecast")(
  (session, request) =>
    respondStockForecast(request, {
      onError: (loaded) =>
        htmlResponse(stockForecastPage(loaded, session), 400),
      onOk: (loaded) => htmlResponse(stockForecastPage(loaded, session)),
    }),
);

export const adminHandlers = defineAdminRoutes(
  destinationRoutes({
    stockForecast: { get: handleStockForecastGet },
  }),
);

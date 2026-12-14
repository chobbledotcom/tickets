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
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import type { StockForecast } from "#shared/stock/forecast.ts";
import { parseForecastRange } from "#shared/stock/forecast-wire.ts";
import { todayInTz } from "#shared/timezone.ts";
import {
  type DateString,
  parseDateStringOrThrow,
} from "#shared/validation/date-string.ts";
import { stockForecastPage } from "#templates/admin/stock/forecast.tsx";

const RANGE_ERROR_KEYS = {
  invalid_date: "stock.forecast.error.invalid_date",
  range_inverted: "stock.forecast.error.range_inverted",
  range_too_long: "stock.forecast.error.range_too_long",
} as const;

type ForecastRequestError = {
  readonly error: string;
  readonly fromRaw: string;
  readonly toRaw: string;
  readonly today: DateString;
};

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
    readonly onError: (failed: ForecastRequestError) => Response;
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
  const range = parseForecastRange(fromRaw, toRaw, today);
  if (!range.ok) {
    return handlers.onError({
      error: t(RANGE_ERROR_KEYS[range.error]),
      fromRaw: fromRaw ?? "",
      today,
      toRaw: toRaw ?? "",
    });
  }
  const forecast = await loadStockForecastData({
    from: range.value.from,
    privateKey: await requireRequestPrivateKey(),
    to: range.value.to,
    today,
  });
  return handlers.onOk({
    forecast,
    from: range.value.from,
    to: range.value.to,
    today,
  });
};

const handleStockForecastGet = (request: Request): Promise<Response> =>
  pageGuardAt("stockForecast")(request, (session) =>
    warehouseFeatureGate(() =>
      respondStockForecast(request, {
        onError: (loaded) =>
          htmlResponse(
            stockForecastPage(
              {
                error: loaded.error,
                forecast: null,
                from: loaded.fromRaw,
                to: loaded.toRaw,
                today: loaded.today,
              },
              session,
            ),
            400,
          ),
        onOk: (loaded) =>
          htmlResponse(
            stockForecastPage(
              {
                forecast: loaded.forecast,
                from: loaded.from,
                to: loaded.to,
                today: loaded.today,
              },
              session,
            ),
          ),
      }),
    ),
  );

export const adminHandlers = defineAdminRoutes(
  destinationRoutes({
    stockForecast: { get: handleStockForecastGet },
  }),
);

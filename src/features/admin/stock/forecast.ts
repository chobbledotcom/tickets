/** Future-day stock forecast page and plan approval handler
 *  (`GET /admin/stock/forecast`, `POST /admin/stock/forecast/approve`). */

import * as v from "valibot";
import { settingsRead } from "#db/settings/read.ts";
import { approveStockPlan } from "#db/stock/forecast/plan-approve.ts";
import {
  type ForecastPlanMeta,
  loadStockForecastData,
} from "#db/stock/forecast/reads.ts";
import { t } from "#i18n";
import { formReturnPath } from "#routes/admin/login-return.ts";
import {
  defineAdminRoutes,
  destinationRoutes,
} from "#routes/admin/route-tables.ts";
import { errorRedirect, htmlResponse } from "#routes/response.ts";
import { authResponsePageAt, gatedPostAt } from "#routes/route-gates.ts";
import { adminPath } from "#shared/admin-surface.ts";
import { parseJsonOrNull } from "#shared/read-json.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import type { StockForecast } from "#shared/stock/forecast/compute.ts";
import { parseForecastRangeParams } from "#shared/stock/forecast/wire.ts";
import { KitQuantityOverflow } from "#shared/stock/kit-rollup.ts";
import {
  ApproveStockPlanBodySchema,
  approveStockPlanCommandFromWire,
  type PlanChangeDiff,
  planApprovalErrorKey,
} from "#shared/stock/plan/result.ts";
import { todayDateInTz } from "#shared/timezone.ts";
import type { DateString } from "#shared/validation/date-string.ts";
import {
  type StockForecastPageView,
  stockForecastPage,
} from "#templates/admin/stock/forecast.tsx";
import type { AdminSession } from "#types";
import { stockCommandRedirect } from "./outcome.ts";

const RANGE_ERROR_KEYS = {
  invalid_date: "stock.forecast.error.invalid_date",
  range_inverted: "stock.forecast.error.range_inverted",
  range_too_long: "stock.forecast.error.range_too_long",
} as const;

type ForecastRequestSuccess = {
  readonly forecast: StockForecast;
  readonly from: DateString;
  readonly meta: ForecastPlanMeta;
  readonly to: DateString;
  readonly today: DateString;
};

/** Parse the range and load the forecast. */
export const respondStockForecast = async (
  params: URLSearchParams,
  handlers: {
    readonly onError: (
      failed: Extract<StockForecastPageView, { readonly forecast: null }> & {
        error: string;
      },
    ) => Response;
    readonly onOk: (loaded: ForecastRequestSuccess) => Response;
  },
): Promise<Response> => {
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
  const loaded = await loadStockForecastData({
    ...requestRange,
    privateKey: requireRequestPrivateKey,
  });
  if (loaded instanceof KitQuantityOverflow) {
    return handlers.onError({
      ...requestRange,
      error: t("stock.allocation.error.kit_quantity_overflow", {
        id: loaded.itemId,
      }),
      forecast: null,
    });
  }
  const { forecast, meta } = loaded;
  return handlers.onOk({ ...requestRange, forecast, meta });
};

const freshApproveKeys = (
  forecast: StockForecast,
): ReadonlyMap<string, string> =>
  new Map(
    forecast.planGroups
      .filter((group) => group.result.kind === "suggested")
      .map((group) => [group.groupId, crypto.randomUUID()] as const),
  );

const renderForecastHtml = (
  params: URLSearchParams,
  session: AdminSession,
  extra?: {
    readonly error?: string | undefined;
    readonly planDiffs?: readonly PlanChangeDiff[] | undefined;
    readonly status?: number | undefined;
    readonly success?: string | undefined;
  },
): Promise<Response> =>
  respondStockForecast(params, {
    onError: (loaded) => htmlResponse(stockForecastPage(loaded, session), 400),
    onOk: ({ forecast, from, meta, to, today }) =>
      htmlResponse(
        stockForecastPage(
          {
            error: extra?.error,
            forecast,
            from,
            plan: { approveKeys: freshApproveKeys(forecast), meta },
            planDiffs: extra?.planDiffs,
            success: extra?.success,
            to,
            today,
          },
          session,
        ),
        extra?.status ?? 200,
      ),
  });

const handleStockForecastGet = authResponsePageAt("stockForecast")(
  (session, request, flash) =>
    renderForecastHtml(new URL(request.url).searchParams, session, {
      error: flash.error,
      success: flash.success,
    }),
);

const handleStockForecastApprove = gatedPostAt("stockForecastApprove")(
  async (session, form) => {
    const returnTo = formReturnPath(
      form,
      "returnTo",
      adminPath("stockForecast", {}),
    );
    const parsed = v.safeParse(
      ApproveStockPlanBodySchema,
      parseJsonOrNull(form.getString("planPayload")),
    );
    if (!parsed.success) {
      return errorRedirect(returnTo, t("stock.plan.error.invalid"));
    }
    const saved = await approveStockPlan(
      approveStockPlanCommandFromWire(parsed.output),
    );
    if (saved.ok) {
      return stockCommandRedirect(returnTo, {
        kind: "approve",
        result: saved.value,
      });
    }
    if (saved.error.code === "plan_changed") {
      const params = new URLSearchParams(
        (["from", "to"] as const).flatMap((key) => {
          const val = form.getString(key);
          return val === "" ? [] : [[key, val]];
        }),
      );
      return renderForecastHtml(params, session, {
        planDiffs: saved.error.diffs,
        status: 409,
      });
    }
    return errorRedirect(returnTo, t(planApprovalErrorKey(saved.error.code)));
  },
);

export const adminHandlers = defineAdminRoutes(
  destinationRoutes({
    stockForecast: { get: handleStockForecastGet },
    stockForecastApprove: { post: handleStockForecastApprove },
  }),
);

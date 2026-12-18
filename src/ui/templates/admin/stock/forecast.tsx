// effects: pure
/** Future-day stock forecast page (`/admin/stock/forecast`). */

import type { ForecastPlanMeta } from "#db/stock/forecast/reads.ts";
import { t } from "#i18n";
import { adminPath } from "#shared/admin-surface.ts";
import { formatDateLabel } from "#shared/date-labels.ts";
import { addDays } from "#shared/dates.ts";
import type {
  ForecastAlert,
  ForecastDay,
  ForecastResourceRow,
  StockForecast,
} from "#shared/stock/forecast/compute.ts";
import { upcomingWeekendRange } from "#shared/stock/forecast/wire.ts";
import { stockItemLabel } from "#shared/stock/format.ts";
import type { PlanChangeDiff } from "#shared/stock/plan/result.ts";
import { defineTable } from "#shared/tables/definition.ts";
import type { DateString } from "#shared/validation/date-string.ts";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import {
  ForecastPlanGroupsSection,
  PlanDriftAlert,
} from "#templates/admin/stock/forecast-plans.tsx";
import { attendeeStockHref } from "#templates/admin/stock/shared.tsx";
import { Panel, StatStrip } from "#templates/components/dashboard.tsx";
import { ErrorAlert } from "#templates/components/error.tsx";
import { renderTable } from "#templates/components/table.tsx";
import {
  propertyColumns,
  translatedTableColumn,
} from "#templates/components/translated-table-column.ts";
import type { AdminSession } from "#types";

type ForecastPlanData = {
  readonly approveKeys: ReadonlyMap<string, string>;
  readonly meta: ForecastPlanMeta;
};

export type StockForecastPageView = {
  readonly error?: string | undefined;
  readonly from: string;
  readonly planDiffs?: readonly PlanChangeDiff[] | undefined;
  readonly success?: string | undefined;
  readonly to: string;
  readonly today: DateString;
} & (
  | { readonly forecast: null }
  | { readonly forecast: StockForecast; readonly plan: ForecastPlanData }
);

const forecastHref = (from: DateString, to: DateString): string =>
  `${adminPath("stockForecast", {})}?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;

const resourceHref = (row: ForecastResourceRow): string =>
  row.kind === "pool"
    ? adminPath("stockPool", { id: row.id })
    : adminPath("stockItem", { id: row.id });

/* jscpd:ignore-start -- static data, not code */
const FORECAST_COUNT_COLUMNS = [
  ["stock.forecast.col_needed", "needed"],
  ["stock.forecast.col_allocated", "allocated"],
  ["stock.forecast.col_unassigned", "unassigned"],
  ["stock.forecast.col_usable", "usableSupply"],
  ["stock.forecast.col_out_of_service", "outOfService"],
] as const;
/* jscpd:ignore-end */

const forecastResourceTable = defineTable<ForecastResourceRow>([
  translatedTableColumn("stock.forecast.col_resource", (row) => (
    <a href={resourceHref(row)}>
      {row.sku ? stockItemLabel({ name: row.name, sku: row.sku }) : row.name}
    </a>
  )),
  ...propertyColumns(FORECAST_COUNT_COLUMNS),
  translatedTableColumn("stock.item.status", (row) => {
    if (row.shortage > 0) {
      return (
        <strong class="danger-text">
          {t("stock.forecast.short_by", { count: row.shortage })}
        </strong>
      );
    }
    return row.manualCheck
      ? t("stock.forecast.manual_check")
      : t("stock.forecast.enough");
  }),
]);

const ALERT_MESSAGE_KEYS: Record<ForecastAlert["kind"], string> = {
  out_of_service_assigned: "stock.forecast.alert.out_of_service",
  overdue_return: "stock.forecast.alert.overdue_return",
  refunded_with_stock: "stock.forecast.alert.refunded_with_stock",
};

const alertText = (alert: ForecastAlert): string =>
  t(ALERT_MESSAGE_KEYS[alert.kind], {
    customer: alert.attendeeName,
    ...(alert.sku === null ? {} : { sku: alert.sku }),
  });

const AttendeeLinkList = <Item extends { readonly attendeeId: number }>({
  className,
  items,
  textOf,
}: {
  readonly className?: string;
  readonly items: readonly Item[];
  readonly textOf: (item: Item) => string;
}): JSX.Element | null =>
  items.length === 0 ? null : (
    <ul class={className}>
      {items.map((item) => (
        <li>
          <a href={attendeeStockHref(item.attendeeId)}>{textOf(item)}</a>
        </li>
      ))}
    </ul>
  );

const ForecastAlertsList = ({
  alerts,
}: {
  alerts: readonly ForecastAlert[];
}): JSX.Element | null => (
  <AttendeeLinkList
    className="forecast-alerts"
    items={alerts}
    textOf={alertText}
  />
);

const ForecastDayPanel = ({ day }: { day: ForecastDay }): JSX.Element => (
  <Panel title={formatDateLabel(day.date)}>
    <ForecastAlertsList alerts={day.alerts} />
    {day.resources.length > 0
      ? renderTable(forecastResourceTable, day.resources)
      : null}
    {day.unassignedBookings.length > 0 ? (
      <div>
        <h4>{t("stock.forecast.unassigned_heading")}</h4>
        <AttendeeLinkList
          items={day.unassignedBookings}
          textOf={(booking) =>
            t("stock.forecast.unassigned_item", {
              customer: booking.attendeeName,
              listing: booking.listingName,
            })
          }
        />
      </div>
    ) : null}
  </Panel>
);

/* jscpd:ignore-start -- static data, not code */
const FORECAST_STATS: readonly (readonly [
  string,
  "alertCount" | "bookingsNeedingStock" | "outOfServiceItems" | "shortageDays",
])[] = [
  ["stock.forecast.stat_shortage_days", "shortageDays"],
  ["stock.forecast.stat_bookings_needing", "bookingsNeedingStock"],
  ["stock.forecast.stat_out_of_service", "outOfServiceItems"],
  ["stock.forecast.stat_alerts", "alertCount"],
];
/* jscpd:ignore-end */

const ForecastFilterBar = ({
  from,
  to,
  today,
}: {
  from: string;
  to: string;
  today: DateString;
}): JSX.Element => {
  const weekend = upcomingWeekendRange(today);
  const presets: readonly (readonly [DateString, DateString, string])[] = [
    [weekend.from, weekend.to, "stock.forecast.preset_weekend"],
    [today, addDays(today, 6), "stock.forecast.preset_7_days"],
    [today, addDays(today, 29), "stock.forecast.preset_30_days"],
  ];
  const dateFields = [
    ["from", "stock.forecast.from", from],
    ["to", "stock.forecast.to", to],
  ] as const;
  return (
    <form action={adminPath("stockForecast", {})} method="get">
      <fieldset>
        <legend>{t("stock.filter.apply")}</legend>
        {dateFields.map(([name, labelKey, value]) => (
          <label for={`forecast-${name}`}>
            {t(labelKey)}
            <input
              id={`forecast-${name}`}
              name={name}
              type="date"
              value={value}
            />
          </label>
        ))}
        <button type="submit">{t("stock.filter.apply")}</button>
        <nav aria-label={t("stock.forecast.presets")} class="actions">
          {presets.map(([start, end, labelKey]) => (
            <a href={forecastHref(start, end)}>{t(labelKey)}</a>
          ))}
        </nav>
      </fieldset>
    </form>
  );
};

const ForecastBanner = ({
  error,
  planDiffs,
}: Pick<StockForecastPageView, "error" | "planDiffs">): JSX.Element | null => {
  if (planDiffs && planDiffs.length > 0) {
    return <PlanDriftAlert diffs={planDiffs} />;
  }
  return error ? <ErrorAlert>{error}</ErrorAlert> : null;
};

const ForecastDetails = ({
  forecast,
  from,
  plan,
  returnTo,
  to,
}: {
  readonly forecast: StockForecast;
  readonly from: string;
  readonly plan: ForecastPlanData;
  readonly returnTo: string;
  readonly to: string;
}): JSX.Element => {
  const activeDays = forecast.days.filter(
    (day) => day.resources.length > 0 || day.alerts.length > 0,
  );
  return (
    <>
      <StatStrip
        items={FORECAST_STATS.map(([labelKey, key]) => ({
          label: t(labelKey),
          value: forecast[key],
        }))}
      />
      {forecast.undatedActiveAllocations > 0 ? (
        <p class="small">
          {t("stock.forecast.undated_note", {
            count: forecast.undatedActiveAllocations,
          })}
        </p>
      ) : null}
      <ForecastAlertsList alerts={forecast.undatedAlerts} />
      <ForecastPlanGroupsSection
        approveKeys={plan.approveKeys}
        from={from}
        groups={forecast.planGroups}
        meta={plan.meta}
        returnTo={returnTo}
        to={to}
      />
      {activeDays.length === 0 ? (
        <p>{t("stock.forecast.none")}</p>
      ) : (
        activeDays.map((day) => <ForecastDayPanel day={day} />)
      )}
    </>
  );
};

export const stockForecastPage = (
  view: StockForecastPageView,
  session: AdminSession,
): string => {
  const returnTo =
    view.from !== "" && view.to !== ""
      ? `${adminPath("stockForecast", {})}?from=${encodeURIComponent(view.from)}&to=${encodeURIComponent(view.to)}`
      : adminPath("stockForecast", {});

  return renderAdminPageSpec({
    body: (
      <>
        <p>{t("stock.forecast.intro")}</p>
        <ForecastFilterBar from={view.from} to={view.to} today={view.today} />
        <ForecastBanner error={view.error} planDiffs={view.planDiffs} />
        {view.forecast !== null ? (
          <ForecastDetails
            forecast={view.forecast}
            from={view.from}
            plan={view.plan}
            returnTo={returnTo}
            to={view.to}
          />
        ) : null}
      </>
    ),
    guide: true,
    route: "stockForecast",
    session,
    ...(view.success ? { success: view.success } : {}),
    title: t("stock.forecast.title"),
  });
};

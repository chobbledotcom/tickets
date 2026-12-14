// effects: pure
/** Future-day stock forecast page (`/admin/stock/forecast`). */

import { t } from "#i18n";
import { adminPath } from "#shared/admin-surface.ts";
import { formatDateLabel } from "#shared/date-labels.ts";
import { addDays } from "#shared/dates.ts";
import type {
  ForecastAlert,
  ForecastDay,
  ForecastResourceRow,
  StockForecast,
} from "#shared/stock/forecast.ts";
import { upcomingWeekendRange } from "#shared/stock/forecast-wire.ts";
import { defineTable } from "#shared/tables/definition.ts";
import type { DateString } from "#shared/validation/date-string.ts";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import { Panel, StatStrip } from "#templates/components/dashboard.tsx";
import { ErrorAlert } from "#templates/components/error.tsx";
import { renderTable } from "#templates/components/table.tsx";
import {
  propertyColumns,
  translatedTableColumn,
} from "#templates/components/translated-table-column.ts";
import type { AdminSession } from "#types";

export type StockForecastPageView = {
  readonly error?: string | undefined;
  readonly forecast: StockForecast | null;
  readonly from: string;
  readonly to: string;
  readonly today: DateString;
};

const forecastHref = (from: DateString, to: DateString): string =>
  `${adminPath("stockForecast", {})}?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;

const resourceHref = (row: ForecastResourceRow): string =>
  row.kind === "pool"
    ? adminPath("stockPool", { id: row.id })
    : adminPath("stockItem", { id: row.id });

/* jscpd:ignore-start -- static data, not code */
const FORECAST_COUNT_COLUMNS: readonly (readonly [
  string,
  "allocated" | "needed" | "outOfService" | "unassigned" | "usableSupply",
])[] = [
  ["stock.forecast.col_needed", "needed"],
  ["stock.forecast.col_allocated", "allocated"],
  ["stock.forecast.col_unassigned", "unassigned"],
  ["stock.forecast.col_usable", "usableSupply"],
  ["stock.forecast.col_out_of_service", "outOfService"],
];
/* jscpd:ignore-end */

const forecastResourceTable = defineTable<ForecastResourceRow>([
  translatedTableColumn("stock.forecast.col_resource", (row) => (
    <a href={resourceHref(row)}>
      {row.sku ? `${row.sku} — ${row.name}` : row.name}
    </a>
  )),
  ...propertyColumns<
    ForecastResourceRow,
    "allocated" | "needed" | "outOfService" | "unassigned" | "usableSupply"
  >(FORECAST_COUNT_COLUMNS),
  translatedTableColumn("stock.item.status", (row) =>
    row.shortage > 0 ? (
      <strong class="danger-text">
        {t("stock.forecast.short_by", { count: row.shortage })}
      </strong>
    ) : (
      t("stock.forecast.ready")
    ),
  ),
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

const ForecastDayPanel = ({ day }: { day: ForecastDay }): JSX.Element => (
  <Panel title={formatDateLabel(day.date)}>
    {day.alerts.length > 0 ? (
      <ul class="forecast-alerts">
        {day.alerts.map((alert) => (
          <li>
            <a
              href={adminPath("attendeeStock", {
                attendeeId: alert.attendeeId,
              })}
            >
              {alertText(alert)}
            </a>
          </li>
        ))}
      </ul>
    ) : null}
    {day.resources.length > 0
      ? renderTable(forecastResourceTable, day.resources)
      : null}
    {day.unassignedBookings.length > 0 ? (
      <div>
        <h4>{t("stock.forecast.unassigned_heading")}</h4>
        <ul>
          {day.unassignedBookings.map((booking) => (
            <li>
              <a
                href={adminPath("attendeeStock", {
                  attendeeId: booking.attendeeId,
                })}
              >
                {t("stock.forecast.unassigned_item", {
                  count: booking.unassignedCount,
                  customer: booking.attendeeName,
                  listing: booking.listingName,
                })}
              </a>
            </li>
          ))}
        </ul>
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
  return (
    <form
      action={adminPath("stockForecast", {})}
      class="filter-bar"
      method="get"
    >
      <fieldset>
        <legend>{t("stock.filter.apply")}</legend>
        <label for="forecast-from">
          {t("stock.forecast.from")}
          <input id="forecast-from" name="from" type="date" value={from} />
        </label>
        <label for="forecast-to">
          {t("stock.forecast.to")}
          <input id="forecast-to" name="to" type="date" value={to} />
        </label>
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

export const stockForecastPage = (
  view: StockForecastPageView,
  session: AdminSession,
): string => {
  const activeDays =
    view.forecast?.days.filter(
      (day) =>
        day.resources.length > 0 ||
        day.alerts.length > 0 ||
        day.unassignedBookings.length > 0,
    ) ?? [];

  return renderAdminPageSpec({
    body: (
      <>
        <p>{t("stock.forecast.intro")}</p>
        <ForecastFilterBar from={view.from} to={view.to} today={view.today} />
        {view.error ? <ErrorAlert>{view.error}</ErrorAlert> : null}
        {view.forecast !== null ? (
          <>
            <StatStrip
              items={FORECAST_STATS.map(([labelKey, key]) => ({
                label: t(labelKey),
                value: (view.forecast as StockForecast)[key],
              }))}
            />
            {view.forecast.undatedActiveAllocations > 0 ? (
              <p class="small">
                {t("stock.forecast.undated_note", {
                  count: view.forecast.undatedActiveAllocations,
                })}
              </p>
            ) : null}
            {activeDays.length === 0 ? (
              <p>{t("stock.forecast.none")}</p>
            ) : (
              activeDays.map((day) => <ForecastDayPanel day={day} />)
            )}
          </>
        ) : null}
      </>
    ),
    guide: true,
    route: "stockForecast",
    session,
    title: t("stock.forecast.title"),
  });
};

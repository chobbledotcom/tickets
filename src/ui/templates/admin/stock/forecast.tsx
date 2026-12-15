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
import { stockItemLabel } from "#shared/stock/format.ts";
import { defineTable } from "#shared/tables/definition.ts";
import type { DateString } from "#shared/validation/date-string.ts";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import { attendeeStockHref } from "#templates/admin/stock/shared.tsx";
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
              count: booking.unassignedCount,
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
    <form
      action={adminPath("stockForecast", {})}
      class="filter-bar"
      method="get"
    >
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

export const stockForecastPage = (
  view: StockForecastPageView,
  session: AdminSession,
): string => {
  const { forecast } = view;
  const activeDays =
    forecast?.days.filter(
      (day) => day.resources.length > 0 || day.alerts.length > 0,
    ) ?? [];

  return renderAdminPageSpec({
    body: (
      <>
        <p>{t("stock.forecast.intro")}</p>
        <ForecastFilterBar from={view.from} to={view.to} today={view.today} />
        {view.error ? <ErrorAlert>{view.error}</ErrorAlert> : null}
        {forecast !== null ? (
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

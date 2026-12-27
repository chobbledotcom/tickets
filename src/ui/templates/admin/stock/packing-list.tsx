// effects: pure
import type { BookingStock } from "#db/stock/booking-stock.ts";
import { byId, sumOf, uniqueBy } from "#fp";
import { t } from "#i18n";
import type { Child } from "#jsx/jsx-runtime.ts";
import { adminPath } from "#shared/admin-surface.ts";
import { isReadOnly } from "#shared/read-only-mode.ts";
import type { NeededItem, NeededPool } from "#shared/stock/kit-counts.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { defineTable } from "#shared/tables/definition.ts";
import {
  bulkHandoverActions,
  reservationActions,
} from "#templates/admin/stock/booking-actions.tsx";
import type { AvailabilityResults } from "#templates/admin/stock/booking-choices.tsx";
import { stockCountColumn } from "#templates/admin/stock/shared.tsx";
import { ErrorNote } from "#templates/components/error.tsx";
import { renderStackedTable } from "#templates/components/table.tsx";
import {
  quantityColumn,
  translatedTableColumn,
} from "#templates/components/translated-table-column.ts";
import { catalogLabel } from "#templates/fields/picklist-options.ts";

type Choice = AvailabilityResults["items"][number];
type Claim = BookingStock["reservations"][number];
const gap = (item: NeededItem | NeededPool) => item.quantity - item.assigned;
const stockStatus = catalogLabel("stock.item_status");
const outCount = (claim: Claim) =>
  claim.status === "checked_out" ? claim.quantity : 0;
const reservedCount = (claim: Claim) => claim.quantity - outCount(claim);

/** Show a named requirement once, even if its stock can also fill a pool. */
const packingRows = (
  { needs, reservations }: BookingStock,
  choices: readonly Choice[],
) => {
  const items = needs.kind === "items" ? needs.items : [];
  const pools = needs.kind === "items" ? needs.pools : [];
  const direct = byId(items);
  const offered = byId(choices);
  const claims = Map.groupBy(reservations, (row) => row.stockItemId);
  const claimed = reservations.map(({ stockItemId, name, sku }) => ({
    id: stockItemId,
    name,
    sku,
  }));
  const stock = uniqueBy(
    (item: Pick<NeededItem, "id" | "sku" | "name">) => item.id,
  )([...items, ...choices, ...claimed]);
  const poolIds = byId(pools);
  const rows = stock.map(({ id, name, sku }) => {
    const need = direct.get(id);
    const choice = offered.get(id);
    const assigned = claims.get(id) ?? [];
    const poolId = choice?.poolId ?? assigned[0]?.poolId;
    const pool = poolId ? poolIds.get(poolId) : undefined;
    return {
      assigned,
      choice,
      extra: sumOf((row: Claim) => row.extra)(assigned),
      id,
      location: choice?.locationPath ?? assigned[0]?.locationPath,
      missing: need ? gap(need) : (choice?.gap ?? 0),
      name,
      needed: need?.quantity ?? 0,
      out: sumOf(outCount)(assigned),
      pool,
      reserved: sumOf(reservedCount)(assigned),
      sku,
    };
  });
  const groups = Map.groupBy(rows, (row) => (row.needed ? "direct" : row.pool));
  return {
    groups,
    missing: sumOf(gap)(items) + sumOf(gap)(pools),
    pools,
    rows,
  };
};

type Line = ReturnType<typeof packingRows>["rows"][number];
const labels = (pool: NeededPool) => (
  <>
    <a href={adminPath("stockPool", { id: pool.id })}>{pool.name}</a>{" "}
    {t("stock.booking.quantity")}: <strong>{pool.quantity}</strong> ·{" "}
    {t("stock.booking.assigned")}: <strong>{pool.assigned}</strong> ·{" "}
    {t("stock.booking.gap")}: <strong>{gap(pool)}</strong>
  </>
);

const itemColumns: TableColumn<Line>[] = [
  translatedTableColumn("stock.listing_stock.item", (row) => (
    <>
      <a href={adminPath("stockItem", { id: row.id })}>{row.name}</a>
      <small class="packing-sku">{row.sku}</small>
      {row.extra > 0 && (
        <small class="packing-extra">
          {t("stock.booking.extra")}: <span>{row.extra}</span>
        </small>
      )}
    </>
  )),
  translatedTableColumn("stock.item.location", ({ location, choice }) => (
    <>
      <span class="packing-location">{location}</span>
      {choice?.reserveKey === null && (
        <small class="packing-status">
          {choice.free
            ? t("stock.booking.dates_busy")
            : stockStatus(choice.status)}
        </small>
      )}
    </>
  )),
  stockCountColumn(
    "stock.booking.needed_short",
    "needed",
    "stock.booking.quantity",
  ),
  stockCountColumn("stock.item_status.reserved", "reserved"),
  stockCountColumn(
    "stock.booking.out_short",
    "out",
    "stock.item_status.checked_out",
  ),
];

const gapColumn = quantityColumn<Line>(
  "stock.booking.gap",
  ({ missing, needed, pool }) => (
    <>
      <span class="packing-gap">{missing}</span>
      {needed > 0 && pool && gap(pool) > 0 && (
        <small class="stock-pool">
          {t("stock.booking.pool_gap", { count: gap(pool), pool: pool.name })}
        </small>
      )}
    </>
  ),
);
const freeColumn = quantityColumn<Line>(
  "stock.hold.free",
  ({ choice }) => choice && <span class="packing-free">{choice.free}</span>,
);

const progress = (
  booking: BookingStock,
  missing: number,
  path: string,
  view: string,
) => {
  const { handover, needs, overdue, reservations } = booking;
  const overdueNote = overdue && (
    <p class="danger-text">{t("stock.handover.overdue")}</p>
  );
  if (needs.kind === "broken") {
    return (
      <>
        {overdueNote}
        <ErrorNote>{t("stock.booking.broken")}</ErrorNote>
      </>
    );
  }
  const reserved = sumOf(reservedCount)(reservations);
  const out = sumOf(outCount)(reservations);
  const summary = () => {
    if (missing) return `${t("stock.booking.gap")}: ${missing}`;
    if (!needs.items.length && !needs.pools.length && !reservations.length)
      return t("stock.booking.none");
    if (!out) {
      return handover.blockers.length
        ? t("stock.handover.blocked")
        : t("stock.booking.complete");
    }
    return t(reserved ? "stock.booking.partial" : "stock.booking.out");
  };
  return (
    <div class="packing-progress">
      {overdueNote}
      <strong>{summary()}</strong>
      {reservations.length > 0 && (
        <span>
          {t("stock.item_status.reserved")}: {reserved} ·{" "}
          {t("stock.item_status.checked_out")}: {out}
        </span>
      )}
      {bulkHandoverActions(path, view, booking)}
    </div>
  );
};

export const packingList = (
  booking: BookingStock,
  path: string,
  view: string,
  choices: readonly Choice[],
  reserve: (choice: Choice) => Child,
  notice: { id: number; content: Child } | undefined,
) => {
  const { rows, groups, pools, missing } = packingRows(booking, choices);
  const changed = notice && rows.find((row) => row.id === notice.id);
  const target =
    notice &&
    (changed ??
      rows.find((row) => row.choice?.reserveKey || row.assigned.length));
  const controls = (row: Line) => (
    <>
      {target === row && !changed && notice?.content}
      <div class="packing-actions">
        {row.choice && reserve(row.choice)}
        {row.assigned.map((claim) => (
          <div class="packing-claim">
            {row.assigned.length > 1 && claim.status !== "checked_out" && (
              <span>× {claim.quantity}</span>
            )}
            {reservationActions(path, view, booking, claim)}
          </div>
        ))}
      </div>
      {changed === row && notice?.content}
    </>
  );
  const table = (lines: Line[]) => {
    const writable =
      !isReadOnly() &&
      lines.some(
        (row) =>
          row.choice?.reserveKey || row.assigned.length || row === target,
      );
    const columns = [
      ...itemColumns,
      ...(missing ? [gapColumn] : []),
      ...(choices.length ? [freeColumn] : []),
      ...(writable ? [translatedTableColumn("common.actions", controls)] : []),
    ];
    return (
      <div class="packing-list">
        {renderStackedTable(defineTable<Line>(columns), lines)}
      </div>
    );
  };
  const main = groups.get("direct");
  const extras = groups.get(undefined);
  return (
    <>
      {progress(booking, missing, path, view)}
      {!target && notice?.content}
      {main && table(main)}
      {pools.map((pool) => {
        const lines = groups.get(pool);
        if (!lines) return <div class="packing-pool">{labels(pool)}</div>;
        return (
          <details
            class="pool"
            open={
              lines.length === 1 ||
              lines.some((row) => row === target || row.assigned.length)
            }
          >
            <summary class="packing-pool">{labels(pool)}</summary>
            {table(lines)}
          </details>
        );
      })}
      {extras && table(extras)}
      {rows.some((row) => row.extra) && (
        <p class="small">{t("stock.booking.extra_hint")}</p>
      )}
    </>
  );
};

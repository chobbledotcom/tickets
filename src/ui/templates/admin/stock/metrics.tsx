/**
 * Stock summary banners, location capacity meters, and kit readiness panels.
 */

import { compact } from "#fp";

import { t } from "#i18n";
import { adminPath } from "#shared/admin-surface.ts";
import type {
  CapacityDimension,
  LocationCapacity,
  MeasuredTotal,
  PhysicalTotals,
  SpatialTotal,
  StockCollectionSummary,
} from "#shared/stock/calculators.ts";
import {
  EMPTY_STOCK_FILTERS,
  type StockMeasuredFilter,
  stockFilterHref,
} from "#shared/stock/filters.ts";
import {
  formatAreaCm2,
  formatVolumeCm3,
  formatWeightG,
} from "#shared/stock/format.ts";
import type { KitBlocker, KitRollup } from "#shared/stock/kit-rollup.ts";
import { STOCK_ITEM_ON_HAND_STATUSES } from "#shared/stock/machines.ts";
import { catalogLabel } from "#templates/fields/picklist-options.ts";

type AmountFormat = (amount: number) => string;

/** The measured amount in words. Unmeasured items make the amount a lower
 *  bound, and no measured item makes it unknown: neither reads as zero. */
const measuredAmount = (
  measured: Pick<MeasuredTotal, "measuredItems" | "unmeasuredItems">,
  amount: string,
): string => {
  if (measured.unmeasuredItems === 0) return amount;
  return measured.measuredItems === 0
    ? t("stock.metrics.not_known")
    : t("stock.metrics.at_least", { amount });
};

const packedInsideText = (
  packedInside: number,
  format: AmountFormat,
): string | null =>
  packedInside === 0
    ? null
    : t("stock.metrics.packed_inside", { amount: format(packedInside) });

const isEmptyMeasure = (
  measured: Pick<MeasuredTotal, "measuredItems" | "unmeasuredItems">,
): boolean => measured.measuredItems + measured.unmeasuredItems === 0;

/** Format a measured total, naming unmeasured items instead of hiding them. */
const formatMeasuredText = (
  measured: MeasuredTotal & Partial<Pick<SpatialTotal, "packedInside">>,
  format: AmountFormat,
): string =>
  compact([
    isEmptyMeasure(measured)
      ? "—"
      : measuredAmount(measured, format(measured.total)),
    measured.unmeasuredItems === 0
      ? null
      : t("stock.metrics.unmeasured", { count: measured.unmeasuredItems }),
    packedInsideText(measured.packedInside ?? 0, format),
  ]).join(" · ");

/** URL to the on-hand stock of one location and the locations inside it. The
 *  list that it opens holds as many rows as the location counts on hand. */
export const locationStockHref = (
  locationId: number,
  measured: StockMeasuredFilter | null = null,
): string =>
  stockFilterHref(adminPath("stockItems", {}), {
    ...EMPTY_STOCK_FILTERS,
    locationId,
    measured,
    statuses: STOCK_ITEM_ON_HAND_STATUSES,
  });

/** The load of one dimension against its limit, in words. */
const loadText = (
  dimension: CapacityDimension,
  format: AmountFormat,
): string => {
  const load = measuredAmount(dimension, format(dimension.used));
  if (dimension.max === null) {
    return isEmptyMeasure(dimension)
      ? "—"
      : t("stock.metrics.no_limit", { load });
  }
  const limit = format(dimension.max);
  if (dimension.measuredItems === 0 && dimension.unmeasuredItems > 0) {
    return t("stock.metrics.unknown_of_limit", { limit });
  }
  const ofLimit = t("stock.metrics.of_limit", { limit, load });
  return dimension.percent === null
    ? ofLimit
    : `${ofLimit} (${dimension.percent}%)`;
};

/** What one capacity meter measures: its label and its part of the capacity.
 *  `packedInside` is the space that it leaves out as packed. `missing` and
 *  `missingKey` name the items without that measurement. */
type MeterKind = {
  readonly dimension: (capacity: LocationCapacity) => CapacityDimension;
  readonly format: AmountFormat;
  readonly labelKey: string;
  readonly missing: StockMeasuredFilter;
  readonly missingKey: string;
  readonly packedInside: (capacity: LocationCapacity) => number;
};

/** The meters of a location, in the order that the page shows them. */
export const CAPACITY_METERS: readonly MeterKind[] = [
  {
    dimension: (capacity) => capacity.weightG,
    format: formatWeightG,
    labelKey: "stock.metrics.weight",
    missing: "missing_weight",
    missingKey: "stock.metrics.missing_weight",
    packedInside: () => 0,
  },
  {
    dimension: (capacity) => capacity.volumeCm3,
    format: formatVolumeCm3,
    labelKey: "stock.metrics.volume",
    missing: "missing_dims",
    missingKey: "stock.metrics.missing_size",
    packedInside: (capacity) => capacity.volumeCm3.packedInside,
  },
];

/** One capacity meter cell (weight or volume) for a location list or panel.
 *  The count of unmeasured items links to those items. */
export const CapacityMeter = ({
  capacity,
  kind,
  locationId,
}: {
  capacity: LocationCapacity;
  kind: MeterKind;
  locationId: number;
}): JSX.Element => {
  const dimension = kind.dimension(capacity);
  const packed = packedInsideText(kind.packedInside(capacity), kind.format);
  return (
    <span>
      {loadText(dimension, kind.format)}
      {dimension.overloaded ? (
        <>
          {" "}
          <strong>{t("stock.metrics.over_limit")}</strong>
        </>
      ) : null}
      {dimension.unmeasuredItems > 0 ? (
        <>
          {" · "}
          <a href={locationStockHref(locationId, kind.missing)}>
            {t(kind.missingKey, { count: dimension.unmeasuredItems })}
          </a>
        </>
      ) : null}
      {packed === null ? null : ` · ${packed}`}
    </span>
  );
};

const ItemCountSummary = ({
  itemCount,
  labelKey,
  totalQuantity,
}: {
  itemCount: number;
  labelKey: string;
  totalQuantity: number;
}): JSX.Element => (
  <>
    <strong>{t(labelKey)}:</strong> {itemCount} (
    {t("stock.metrics.total_quantity", { count: totalQuantity })})
  </>
);

const MeasuredTotalsInline = ({
  totals,
}: {
  totals: PhysicalTotals;
}): JSX.Element => {
  const parts: readonly (readonly [string, MeasuredTotal, AmountFormat])[] = [
    ["stock.metrics.weight", totals.weightG, formatWeightG],
    ["stock.metrics.volume", totals.volumeCm3, formatVolumeCm3],
    ["stock.metrics.footprint", totals.footprintCm2, formatAreaCm2],
  ];
  return (
    <>
      {parts.map(([labelKey, total, format], index) => (
        <>
          {index > 0 ? " · " : null}
          <strong>{t(labelKey)}:</strong> {formatMeasuredText(total, format)}
        </>
      ))}
    </>
  );
};

/** Summary totals for a set of stock items (filtered list or listing tab). */
export const StockSummaryBanner = ({
  summary,
}: {
  summary: StockCollectionSummary;
}): JSX.Element => (
  <section class="stock-summary">
    <p>
      <ItemCountSummary
        itemCount={summary.itemCount}
        labelKey="stock.metrics.items"
        totalQuantity={summary.totalQuantity}
      />{" "}
      · <MeasuredTotalsInline totals={summary} />
    </p>
  </section>
);

/** Subtree capacity panel rendered on a location's Edit tab. */
export const LocationCapacityPanel = ({
  capacity,
  locationId,
}: {
  capacity: LocationCapacity;
  locationId: number;
}): JSX.Element => (
  <section class="stock-summary">
    <h2>{t("stock.location.capacity_heading")}</h2>
    <p>
      <ItemCountSummary
        itemCount={capacity.itemCount}
        labelKey="stock.metrics.on_hand"
        totalQuantity={capacity.totalQuantity}
      />{" "}
      ·{" "}
      <a href={locationStockHref(locationId)}>
        {t("stock.location.view_stock")}
      </a>
    </p>
    {CAPACITY_METERS.map((kind) => (
      <p>
        <strong>{t(kind.labelKey)}:</strong>{" "}
        <CapacityMeter
          capacity={capacity}
          kind={kind}
          locationId={locationId}
        />
      </p>
    ))}
    <p>
      <strong>{t("stock.metrics.footprint")}:</strong>{" "}
      {formatMeasuredText(capacity.footprintCm2, formatAreaCm2)}
    </p>
  </section>
);

const kitReadinessLabel = catalogLabel("stock.kit.state");

const blockerDescription = (blocker: KitBlocker): string =>
  blocker.reason === "status"
    ? t(`stock.item_status.${blocker.status}`)
    : t("stock.kit.short_quantity", {
        available: blocker.availableQuantity,
        required: blocker.requiredQuantity,
      });

/** The counts that a reader needs to judge readiness by a different rule:
 *  the reserved accessories and the optional ones, each only when present. */
const kitCountNotes = (readiness: KitRollup["readiness"]): string[] =>
  compact([
    readiness.reservedCount === 0
      ? null
      : t("stock.kit.reserved_count", { count: readiness.reservedCount }),
    readiness.optionalCount === 0
      ? null
      : t("stock.kit.optional_count", { count: readiness.optionalCount }),
  ]);

/** Kit rollup and readiness summary rendered on a stock item's Edit tab. */
export const KitSummaryPanel = ({
  kitRollup,
}: {
  kitRollup: KitRollup;
}): JSX.Element | null => {
  const { readiness } = kitRollup;
  if (readiness.kind === "no_accessories") return null;
  const headline = [
    `${kitReadinessLabel(readiness.kind)} (${readiness.ready}/${readiness.total} ${t("stock.kit.required_ready")})`,
    ...kitCountNotes(readiness),
  ].join(" · ");
  return (
    <section class="stock-summary">
      <p>
        <strong>{t("stock.kit.readiness")}:</strong> {headline}
      </p>
      <p>
        <MeasuredTotalsInline totals={kitRollup} />
      </p>
      {readiness.kind === "incomplete" ? (
        <ul>
          {readiness.blocking.map((blocker) => (
            <li>
              <a href={adminPath("stockItem", { id: blocker.itemId })}>
                {blocker.sku} — {blocker.name}
              </a>
              : {blockerDescription(blocker)}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
};

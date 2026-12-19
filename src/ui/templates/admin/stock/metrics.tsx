// effects: pure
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
  stockItemLabel,
} from "#shared/stock/format.ts";
import type { KitBlocker, KitRollup } from "#shared/stock/kit-rollup.ts";
import { itemStatusWord } from "#templates/admin/stock/shared.tsx";
import { ActionButton } from "#templates/components/actions.tsx";
import {
  linkedValue,
  Panel,
  type StatItem,
  StatStrip,
} from "#templates/components/dashboard.tsx";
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
    quantity: "on_hand",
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

type LocationCapacityProps = {
  capacity: LocationCapacity;
  locationId: number;
};

/** One capacity meter cell (weight or volume) for a location list or panel.
 *  The count of unmeasured items links to those items. */
export const CapacityMeter = ({
  capacity,
  kind,
  locationId,
}: LocationCapacityProps & { kind: MeterKind }): JSX.Element => {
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

const itemCountStat = (
  {
    itemCount,
    totalQuantity,
  }: Pick<StockCollectionSummary, "itemCount" | "totalQuantity">,
  labelKey: string,
  href?: string,
): StatItem => ({
  detail: t("stock.metrics.total_quantity", { count: totalQuantity }),
  label: t(labelKey),
  value: linkedValue({ href, value: itemCount }),
});

const footprintStat = (footprint: MeasuredTotal): StatItem => ({
  label: t("stock.metrics.footprint"),
  value: formatMeasuredText(footprint, formatAreaCm2),
});

const measuredStats = (totals: PhysicalTotals): StatItem[] => {
  const parts: readonly (readonly [string, MeasuredTotal, AmountFormat])[] = [
    ["stock.metrics.weight", totals.weightG, formatWeightG],
    ["stock.metrics.volume", totals.volumeCm3, formatVolumeCm3],
  ];
  return [
    ...parts.map(([labelKey, total, format]) => ({
      label: t(labelKey),
      value: formatMeasuredText(total, format),
    })),
    footprintStat(totals.footprintCm2),
  ];
};

/** Summary totals for a set of stock items (filtered list or listing tab). */
export const StockSummaryBanner = ({
  summary,
}: {
  summary: StockCollectionSummary;
}): JSX.Element => (
  <StatStrip
    items={[
      itemCountStat(summary, "stock.metrics.items"),
      ...measuredStats(summary),
    ]}
  />
);

/** Capacity of this location and its children. */
export const LocationCapacityPanel = (
  props: LocationCapacityProps,
): JSX.Element => {
  const href = locationStockHref(props.locationId);
  const overloaded =
    props.capacity.weightG.overloaded || props.capacity.volumeCm3.overloaded;
  return (
    <Panel
      action={{
        href,
        label: t("stock.location.view_stock"),
      }}
      title={t("stock.location.capacity_heading")}
    >
      {overloaded && (
        <p class="notice" role="alert">
          {t("stock.location.overloaded_notice")}{" "}
          <ActionButton href={href}>
            {t("stock.location.move_stock")}
          </ActionButton>
        </p>
      )}
      <StatStrip
        items={[
          itemCountStat(props.capacity, "stock.metrics.on_hand", href),
          ...CAPACITY_METERS.map((kind) => ({
            label: t(kind.labelKey),
            value: <CapacityMeter {...props} kind={kind} />,
          })),
          footprintStat(props.capacity.footprintCm2),
        ]}
      />
    </Panel>
  );
};

const kitReadinessLabel = catalogLabel("stock.kit.state");

const blockerDescription = (blocker: KitBlocker): string =>
  blocker.reason === "status"
    ? itemStatusWord(blocker.status)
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

/** Required accessories determine kit readiness. */
export const KitSummaryPanel = ({
  kitRollup,
}: {
  kitRollup: KitRollup;
}): JSX.Element | null => {
  const { readiness } = kitRollup;
  if (readiness.kind === "no_accessories") return null;
  if (readiness.kind === "quantity_overflow") {
    return <p role="alert">{t("stock.kit.overflow")}</p>;
  }
  const detail = [
    `(${readiness.ready}/${readiness.total} ${t("stock.kit.required_ready")})`,
    ...kitCountNotes(readiness),
  ].join(" · ");
  return (
    <>
      <StatStrip
        items={[
          {
            detail,
            label: t("stock.kit.readiness"),
            value: (
              <span
                class={readiness.kind === "incomplete" ? "danger-text" : ""}
              >
                {kitReadinessLabel(readiness.kind)}
              </span>
            ),
          },
          ...measuredStats(kitRollup),
        ]}
      />
      {readiness.kind === "incomplete" ? (
        <ul>
          {readiness.blocking.map((blocker) => (
            <li>
              <a href={adminPath("stockItem", { id: blocker.itemId })}>
                {stockItemLabel(blocker)}
              </a>
              : {blockerDescription(blocker)}
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
};

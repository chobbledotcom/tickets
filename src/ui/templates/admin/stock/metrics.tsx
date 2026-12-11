/**
 * Stock summary banners, location capacity meters, kit readiness panels, and
 * the declarative stock item filter bar.
 */

import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import { adminPath } from "#shared/admin-surface.ts";
import type { AttributeFilterGroup } from "#shared/attribute-filter.ts";
import { requireValue } from "#shared/required-value.ts";
import type {
  CapacityDimension,
  LocationCapacity,
  MeasuredTotal,
  PhysicalTotals,
  StockCollectionSummary,
} from "#shared/stock/calculators.ts";
import {
  EMPTY_STOCK_FILTERS,
  hasActiveStockFilters,
  type StockFilterListingOption,
  type StockFilterLocationOption,
  type StockItemFilterState,
  StockMeasuredFilterSchema,
  stockFilterHref,
} from "#shared/stock/filters.ts";
import {
  formatAreaCm2,
  formatVolumeCm3,
  formatWeightG,
} from "#shared/stock/format.ts";
import {
  type KitBlocker,
  KitReadinessKindSchema,
  type KitRollup,
} from "#shared/stock/kit-rollup.ts";
import { StockItemStatusSchema } from "#shared/stock/machines.ts";
import {
  StockItemKindSchema,
  TrackingModeSchema,
} from "#shared/stock/primitives.ts";
import { renderAttributeFilterBars } from "#templates/admin/listing-attribute-filters.ts";
import { catalogLabel } from "#templates/fields/picklist-options.ts";

/** Format a measured total, naming unmeasured items instead of hiding them. */
export const formatMeasuredText = (
  measured: MeasuredTotal,
  format: (amount: number) => string,
): string => {
  const base = measured.measuredItems === 0 ? "—" : format(measured.total);
  return measured.unmeasuredItems === 0
    ? base
    : `${base} (${t("stock.metrics.unmeasured", { count: measured.unmeasuredItems })})`;
};

/** One capacity meter cell (weight or volume) for a location list or panel. */
export const CapacityMeter = ({
  dimension,
  format,
}: {
  dimension: CapacityDimension;
  format: (amount: number) => string;
}): JSX.Element => {
  const used = format(dimension.used);
  const limit =
    dimension.max === null
      ? dimension.used === 0 && dimension.unmeasuredItems === 0
        ? "—"
        : used
      : dimension.percent === null
        ? `${used} / ${format(dimension.max)}`
        : `${used} / ${format(dimension.max)} (${dimension.percent}%)`;
  return (
    <span>
      {limit}
      {dimension.overloaded ? (
        <>
          {" "}
          <strong>{t("stock.metrics.over_limit")}</strong>
        </>
      ) : null}
      {dimension.unmeasuredItems > 0
        ? ` (${t("stock.metrics.unmeasured", { count: dimension.unmeasuredItems })})`
        : null}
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
  const parts: readonly (readonly [
    string,
    MeasuredTotal,
    (value: number) => string,
  ])[] = [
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

/** URL to the stock items list filtered to one location and its sublocations. */
export const locationStockHref = (locationId: number): string =>
  stockFilterHref(adminPath("stockItems", {}), {
    ...EMPTY_STOCK_FILTERS,
    locationId,
  });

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
    <p>
      <strong>{t("stock.location.max_weight")}:</strong>{" "}
      <CapacityMeter dimension={capacity.weightG} format={formatWeightG} /> ·{" "}
      <strong>{t("stock.location.max_volume")}:</strong>{" "}
      <CapacityMeter dimension={capacity.volumeCm3} format={formatVolumeCm3} />{" "}
      · <strong>{t("stock.metrics.footprint")}:</strong>{" "}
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

/** Kit rollup and readiness summary rendered on a stock item's Edit tab. */
export const KitSummaryPanel = ({
  kitRollup,
}: {
  kitRollup: KitRollup;
}): JSX.Element | null => {
  const { readiness } = kitRollup;
  if (readiness.kind === "no_accessories") return null;
  return (
    <section class="stock-summary">
      <p>
        <strong>{t("stock.kit.readiness")}:</strong>{" "}
        {kitReadinessLabel(readiness.kind)} ({readiness.ready}/{readiness.total}{" "}
        {t("stock.kit.required_ready")}) ·{" "}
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

type FilterOption = { readonly label: string; readonly value: string };

const FilterSelect = ({
  allLabel,
  label,
  name,
  options,
  selected,
}: {
  allLabel: string;
  label: string;
  name: string;
  options: readonly FilterOption[];
  selected: string;
}): JSX.Element => (
  <label>
    {label}
    <select name={name}>
      <option value="">{allLabel}</option>
      {options.map((option) => (
        <option selected={option.value === selected} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  </label>
);

const keyedOptions = (
  values: readonly string[],
  prefix: string,
): FilterOption[] =>
  values.map((value) => ({ label: t(`${prefix}.${value}`), value }));

const WeightRangeInputs = ({
  maxWeightG,
  minWeightG,
}: Pick<StockItemFilterState, "maxWeightG" | "minWeightG">): JSX.Element => {
  const fields: readonly (readonly [string, string, number | null])[] = [
    ["stock.filter.min_weight_g", "min_weight_g", minWeightG],
    ["stock.filter.max_weight_g", "max_weight_g", maxWeightG],
  ];
  return (
    <>
      {fields.map(([labelKey, name, value]) => (
        <label>
          {t(labelKey)}
          <input
            min="0"
            name={name}
            type="number"
            value={value === null ? "" : String(value)}
          />
        </label>
      ))}
    </>
  );
};

type FilterSelectSpec = {
  readonly allLabel: string;
  readonly label: string;
  readonly name: string;
  readonly options: readonly FilterOption[];
  readonly selected: string;
};

const makeSelect = (
  allLabel: string,
  labelKey: string,
  name: string,
  options: readonly FilterOption[],
  selected: number | string | null,
): FilterSelectSpec => ({
  allLabel,
  label: t(labelKey),
  name,
  options,
  selected: selected === null ? "" : String(selected),
});

const idOptionsFrom = <Item,>(
  items: readonly Item[],
  optionOf: (item: Item) => readonly [number, string],
): FilterOption[] =>
  items.map((item) => {
    const [id, label] = optionOf(item);
    return { label, value: String(id) };
  });

/* jscpd:ignore-start -- static filter descriptor table, not code */
const KEYED_FILTER_FIELDS: readonly {
  readonly key: "itemKind" | "kitState" | "measured" | "trackingMode";
  readonly labelKey: string;
  readonly name: string;
  readonly options: readonly string[];
  readonly prefix: string;
}[] = [
  {
    key: "itemKind",
    labelKey: "stock.item.kind",
    name: "item_kind",
    options: StockItemKindSchema.options,
    prefix: "stock.item_kind",
  },
  {
    key: "trackingMode",
    labelKey: "stock.item.tracking_mode",
    name: "tracking_mode",
    options: TrackingModeSchema.options,
    prefix: "stock.tracking_mode",
  },
  {
    key: "kitState",
    labelKey: "stock.kit.readiness",
    name: "kit_state",
    options: KitReadinessKindSchema.options,
    prefix: "stock.kit.state",
  },
  {
    key: "measured",
    labelKey: "stock.filter.measured",
    name: "measured",
    options: StockMeasuredFilterSchema.options,
    prefix: "stock.filter.measured_option",
  },
];
/* jscpd:ignore-end */

/** Declarative filter form and attribute filter bars for `/admin/stock/items`. */
export const StockFilterBar = ({
  attributeFilters,
  errors,
  filters,
  listings,
  locations,
}: {
  attributeFilters: AttributeFilterGroup[];
  errors: readonly string[];
  filters: StockItemFilterState;
  listings: readonly StockFilterListingOption[];
  locations: readonly StockFilterLocationOption[];
}): JSX.Element => {
  const basePath = adminPath("stockItems", {});
  const allLabel = t("stock.filter.all");
  const attributeHref = (attributeId: number, optionId: number | null) => {
    const next =
      optionId === null
        ? new Map([...filters.attributes].filter(([id]) => id !== attributeId))
        : new Map([...filters.attributes, [attributeId, optionId]]);
    return stockFilterHref(basePath, { ...filters, attributes: next });
  };
  const selectedStatus =
    filters.statuses.length === 1
      ? requireValue(filters.statuses[0], "selected status")
      : null;
  const selectControls: readonly FilterSelectSpec[] = [
    makeSelect(
      allLabel,
      "stock.item.location",
      "location_id",
      idOptionsFrom(locations, (loc) => [loc.id, loc.path] as const),
      filters.locationId,
    ),
    makeSelect(
      t("stock.filter.include_sublocations"),
      "stock.filter.sublocations",
      "include_sublocations",
      [{ label: t("stock.filter.exact_location"), value: "0" }],
      filters.includeSublocations ? null : "0",
    ),
    makeSelect(
      allLabel,
      "stock.item.listing",
      "listing_id",
      idOptionsFrom(listings, (listing) => [listing.id, listing.name] as const),
      filters.listingId,
    ),
    makeSelect(
      allLabel,
      "stock.item.status",
      "status",
      keyedOptions(StockItemStatusSchema.options, "stock.item_status"),
      selectedStatus,
    ),
    ...KEYED_FILTER_FIELDS.map((field) =>
      makeSelect(
        allLabel,
        field.labelKey,
        field.name,
        keyedOptions(field.options, field.prefix),
        filters[field.key],
      ),
    ),
  ];
  return (
    <section class="stock-filters">
      {errors.length > 0 ? (
        <div class="error" role="alert">
          {errors[0]}
        </div>
      ) : null}
      <form action={basePath} method="get">
        <fieldset>
          <legend>{t("stock.filter.apply")}</legend>
          {[...filters.attributes].map(([attributeId, optionId]) => (
            <input
              name={`attribute_${attributeId}`}
              type="hidden"
              value={String(optionId)}
            />
          ))}
          <label>
            {t("stock.filter.search")}
            <input
              name="q"
              placeholder={t("stock.filter.search_placeholder")}
              type="search"
              value={filters.q}
            />
          </label>
          {selectControls.map((spec) => (
            <FilterSelect
              allLabel={spec.allLabel}
              label={spec.label}
              name={spec.name}
              options={spec.options}
              selected={spec.selected}
            />
          ))}
          <WeightRangeInputs
            maxWeightG={filters.maxWeightG}
            minWeightG={filters.minWeightG}
          />
          <button type="submit">{t("stock.filter.apply")}</button>
          {hasActiveStockFilters(filters) ? (
            <>
              {" "}
              <a href={basePath}>{t("stock.filter.clear")}</a>
            </>
          ) : null}
        </fieldset>
      </form>
      {attributeFilters.length > 0 ? (
        <Raw
          html={renderAttributeFilterBars(
            attributeFilters,
            filters.attributes,
            attributeHref,
          )}
        />
      ) : null}
    </section>
  );
};

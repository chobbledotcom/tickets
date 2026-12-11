/**
 * The filter form of the stock items list: its controls, the words that say
 * what the list shows, and the message beside each refused filter.
 */

import type {
  LinkOptionChoice,
  LocationPathRow,
} from "#db/stock/link-writes.ts";
import { compact } from "#fp";
import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import { adminPath } from "#shared/admin-surface.ts";
import {
  type AttributeFilterGroup,
  attributeFilterParam,
  selectedAttributeWords,
} from "#shared/attribute-filter.ts";
import type { FieldOption } from "#shared/forms/field.ts";
import type { StockFilterError } from "#shared/stock/filter-parse.ts";
import {
  hasActiveStockFilters,
  type StockItemFilterState,
  StockMeasuredFilterSchema,
  stockFilterHref,
} from "#shared/stock/filters.ts";
import { formatWeightG } from "#shared/stock/format.ts";
import { KitReadinessKindSchema } from "#shared/stock/kit-rollup.ts";
import { StockItemStatusSchema } from "#shared/stock/machines.ts";
import {
  MAX_WEIGHT_G,
  StockItemKindSchema,
  TrackingModeSchema,
} from "#shared/stock/primitives.ts";
import { renderAttributeFilterBars } from "#templates/admin/listing-attribute-filters.ts";
import { ErrorAlert, ErrorNote } from "#templates/components/error.tsx";

/** What the filter form shows: the parsed filters, the faults in them, the
 *  query as the person sent it, and the choices of each control. */
export type StockFilterBarView = {
  readonly attributeCatalog: readonly AttributeFilterGroup[];
  readonly attributeFilters: AttributeFilterGroup[];
  readonly errors: readonly StockFilterError[];
  readonly filters: StockItemFilterState;
  readonly listings: readonly LinkOptionChoice[];
  readonly locations: readonly LocationPathRow[];
  readonly params: URLSearchParams;
};

/* jscpd:ignore-start -- static filter descriptor tables, not code */
/** The label of the control that each query parameter belongs to. */
const PARAM_LABEL_KEYS: Readonly<Record<string, string>> = {
  include_sublocations: "stock.filter.sublocations",
  item_kind: "stock.item.kind",
  kit_state: "stock.kit.readiness",
  listing_id: "stock.item.listing",
  location_id: "stock.item.location",
  max_weight_g: "stock.filter.max_weight_g",
  measured: "stock.filter.measured",
  min_weight_g: "stock.filter.min_weight_g",
  q: "stock.filter.search",
  status: "stock.item.status",
  tracking_mode: "stock.item.tracking_mode",
};

const KEYED_FILTER_FIELDS: readonly {
  readonly key: "itemKind" | "kitState" | "measured" | "trackingMode";
  readonly name: string;
  readonly options: readonly string[];
  readonly prefix: string;
}[] = [
  {
    key: "itemKind",
    name: "item_kind",
    options: StockItemKindSchema.options,
    prefix: "stock.item_kind",
  },
  {
    key: "trackingMode",
    name: "tracking_mode",
    options: TrackingModeSchema.options,
    prefix: "stock.tracking_mode",
  },
  {
    key: "kitState",
    name: "kit_state",
    options: KitReadinessKindSchema.options,
    prefix: "stock.kit.state",
  },
  {
    key: "measured",
    name: "measured",
    options: StockMeasuredFilterSchema.options,
    prefix: "stock.filter.measured_option",
  },
];
/* jscpd:ignore-end */

const WEIGHT_PARAMS = ["min_weight_g", "max_weight_g"];

/** The label of the control of one parameter. An attribute parameter has no
 *  control in the form, so it takes one shared label. */
const paramLabel = (param: string): string =>
  t(PARAM_LABEL_KEYS[param] ?? "stock.filter.attribute");

/** The sentence a person reads for one refused filter, in the words of the
 *  form and not of the query string. */
const errorText = (error: StockFilterError): string =>
  t(`stock.filter.error.${error.code}`, {
    field: paramLabel(error.param),
    max: MAX_WEIGHT_G,
  });

const FieldError = ({
  text,
}: {
  text: string | undefined;
}): JSX.Element | null =>
  text === undefined ? null : <ErrorNote>{text}</ErrorNote>;

type FilterSelectSpec = {
  readonly allLabel: string;
  readonly name: string;
  readonly options: readonly FieldOption[];
  readonly selected: string;
};

const FilterSelect = ({
  error,
  spec,
}: {
  error: string | undefined;
  spec: FilterSelectSpec;
}): JSX.Element => (
  <div class="stock-filter-field">
    <label>
      {paramLabel(spec.name)}
      <select name={spec.name}>
        <option value="">{spec.allLabel}</option>
        {spec.options.map((option) => (
          <option
            selected={option.value === spec.selected}
            value={option.value}
          >
            {option.label}
          </option>
        ))}
      </select>
    </label>
    <FieldError text={error} />
  </div>
);

const keyedOptions = (
  values: readonly string[],
  prefix: string,
): FieldOption[] =>
  values.map((value) => ({ label: t(`${prefix}.${value}`), value }));

const idOptions = <Row extends { readonly id: number }>(
  rows: readonly Row[],
  labelOf: (row: Row) => string,
): FieldOption[] =>
  rows.map((row) => ({ label: labelOf(row), value: String(row.id) }));

const selectSpecs = (view: StockFilterBarView): FilterSelectSpec[] => {
  const { filters, listings, locations } = view;
  const allLabel = t("stock.filter.all");
  const selectedOf = (value: number | string | null): string =>
    value === null ? "" : String(value);
  return [
    {
      allLabel,
      name: "location_id",
      options: idOptions(locations, (location) => location.path),
      selected: selectedOf(filters.locationId),
    },
    {
      allLabel: t("stock.filter.include_sublocations"),
      name: "include_sublocations",
      options: [{ label: t("stock.filter.exact_location"), value: "0" }],
      selected: filters.includeSublocations ? "" : "0",
    },
    {
      allLabel,
      name: "listing_id",
      options: idOptions(listings, (listing) => listing.name),
      selected: selectedOf(filters.listingId),
    },
    ...KEYED_FILTER_FIELDS.map((field) => ({
      allLabel,
      name: field.name,
      options: keyedOptions(field.options, field.prefix),
      selected: selectedOf(filters[field.key]),
    })),
  ];
};

/** One checkbox for each status, so a list of several statuses stays whole
 *  when the form is sent again. */
const StatusChoices = ({
  error,
  statuses,
}: {
  error: string | undefined;
  statuses: StockItemFilterState["statuses"];
}): JSX.Element => (
  <fieldset>
    <legend>{paramLabel("status")}</legend>
    <div class="checkboxes">
      {StockItemStatusSchema.options.map((status) => (
        <label class="checkbox">
          <input
            checked={statuses.includes(status)}
            name="status"
            type="checkbox"
            value={status}
          />
          {t(`stock.item_status.${status}`)}
        </label>
      ))}
    </div>
    <FieldError text={error} />
  </fieldset>
);

/** The weight boxes keep the text that the person typed, so a refused value
 *  stays in view beside its message. */
const WeightInputs = ({
  errorOf,
  params,
}: {
  errorOf: (param: string) => string | undefined;
  params: URLSearchParams;
}): JSX.Element => (
  <>
    {WEIGHT_PARAMS.map((name) => (
      <div class="stock-filter-field">
        <label>
          {paramLabel(name)}
          <input
            min="0"
            name={name}
            type="number"
            value={(params.get(name) ?? "").trim()}
          />
        </label>
        <FieldError text={errorOf(name)} />
      </div>
    ))}
  </>
);

const weightWords = (filters: StockItemFilterState): string | null => {
  const { maxWeightG, minWeightG } = filters;
  if (minWeightG !== null && maxWeightG !== null) {
    return t("stock.filter.weight_between", {
      max: formatWeightG(maxWeightG),
      min: formatWeightG(minWeightG),
    });
  }
  if (minWeightG !== null) {
    return t("stock.filter.weight_from", { min: formatWeightG(minWeightG) });
  }
  return maxWeightG === null
    ? null
    : t("stock.filter.weight_to", { max: formatWeightG(maxWeightG) });
};

/** The words for the row that a filter names by its id. A row that no longer
 *  exists says so: the filter is still on. */
const chosenRowWords = <Row extends { readonly id: number }>(
  rows: readonly Row[],
  id: number | null,
  goneKey: string,
  wordsOf: (row: Row) => string,
): string | null => {
  if (id === null) return null;
  const row = rows.find((entry) => entry.id === id);
  return row === undefined ? t(goneKey) : wordsOf(row);
};

const locationWords = ({
  filters,
  locations,
}: StockFilterBarView): string | null =>
  chosenRowWords(
    locations,
    filters.locationId,
    "stock.filter.unknown_location",
    ({ path }) =>
      filters.includeSublocations
        ? t("stock.filter.location_and_inside", { path })
        : path,
  );

const listingWords = ({
  filters,
  listings,
}: StockFilterBarView): string | null =>
  chosenRowWords(
    listings,
    filters.listingId,
    "stock.filter.unknown_listing",
    (listing) => listing.name,
  );

/** The active filters in words, in the order of the form. The totals below
 *  the form cover exactly the stock that these words name. */
const showingWords = (view: StockFilterBarView): string[] => {
  const { attributeCatalog, filters } = view;
  const statuses = filters.statuses.map((status) =>
    t(`stock.item_status.${status}`),
  );
  return compact([
    filters.q === "" ? null : t("stock.filter.search_for", { q: filters.q }),
    locationWords(view),
    listingWords(view),
    statuses.length === 0 ? null : statuses.join(", "),
    ...KEYED_FILTER_FIELDS.map((field) => {
      const value = filters[field.key];
      return value === null ? null : t(`${field.prefix}.${value}`);
    }),
    weightWords(filters),
    ...selectedAttributeWords(
      filters.attributes,
      attributeCatalog,
      t("stock.filter.attribute"),
    ),
  ]);
};

/** Declarative filter form and attribute filter bars for `/admin/stock/items`. */
export const StockFilterBar = ({
  view,
}: {
  view: StockFilterBarView;
}): JSX.Element => {
  const { attributeFilters, errors, filters, params } = view;
  const basePath = adminPath("stockItems", {});
  const attributeHref = (attributeId: number, optionId: number | null) => {
    const next =
      optionId === null
        ? new Map([...filters.attributes].filter(([id]) => id !== attributeId))
        : new Map([...filters.attributes, [attributeId, optionId]]);
    return stockFilterHref(basePath, { ...filters, attributes: next });
  };
  const errorByParam = new Map(
    errors.map((error) => [error.param, errorText(error)]),
  );
  const errorOf = (param: string): string | undefined =>
    errorByParam.get(param);
  const looseErrors = errors.filter(
    (error) => PARAM_LABEL_KEYS[error.param] === undefined,
  );
  const words = showingWords(view);
  return (
    <section class="stock-filters">
      {looseErrors.map((error) => (
        <ErrorAlert>{errorText(error)}</ErrorAlert>
      ))}
      <form action={basePath} method="get">
        <fieldset>
          <legend>{t("stock.filter.apply")}</legend>
          {[...filters.attributes].map(([attributeId, optionId]) => (
            <input
              name={attributeFilterParam(attributeId)}
              type="hidden"
              value={String(optionId)}
            />
          ))}
          <div class="stock-filter-fields">
            <div class="stock-filter-field">
              <label>
                {paramLabel("q")}
                <input
                  name="q"
                  placeholder={t("stock.filter.search_placeholder")}
                  type="search"
                  value={filters.q}
                />
              </label>
              <FieldError text={errorOf("q")} />
            </div>
            {selectSpecs(view).map((spec) => (
              <FilterSelect error={errorOf(spec.name)} spec={spec} />
            ))}
            <WeightInputs errorOf={errorOf} params={params} />
          </div>
          <StatusChoices
            error={errorOf("status")}
            statuses={filters.statuses}
          />
          <div class="table-action-btns">
            <button type="submit">{t("stock.filter.apply")}</button>
            {hasActiveStockFilters(filters) || errors.length > 0 ? (
              <a href={basePath}>{t("stock.filter.clear")}</a>
            ) : null}
          </div>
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
      {errors.length === 0 ? (
        <p>
          <strong>{t("stock.filter.showing")}:</strong>{" "}
          {words.length === 0
            ? t("stock.filter.showing_all")
            : words.join(" · ")}
        </p>
      ) : null}
    </section>
  );
};

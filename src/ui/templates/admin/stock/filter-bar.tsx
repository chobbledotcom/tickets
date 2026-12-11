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
import { type Child, Raw } from "#jsx/jsx-runtime.ts";
import { adminPath } from "#shared/admin-surface.ts";
import {
  type AttributeFilterGroup,
  attributeFilterParam,
  selectedAttributeWords,
  toggleAttributeFilter,
} from "#shared/attribute-filter.ts";
import type { StockFilterError } from "#shared/stock/filter-parse.ts";
import {
  hasActiveStockFilters,
  STOCK_PICKLIST_FILTERS,
  type StockItemFilterState,
  stockFilterHref,
} from "#shared/stock/filters.ts";
import { formatWeightG } from "#shared/stock/format.ts";
import { StockItemStatusSchema } from "#shared/stock/machines.ts";
import { MAX_WEIGHT_G } from "#shared/stock/primitives.ts";
import { renderAttributeFilterBars } from "#templates/admin/listing-attribute-filters.ts";
import { ErrorAlert, ErrorNote } from "#templates/components/error.tsx";
import {
  idOptions,
  SelectField,
  type SelectOption,
} from "#templates/components/select-field.tsx";
import {
  blankThenPicklistOptions,
  catalogLabel,
} from "#templates/fields/picklist-options.ts";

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

/* jscpd:ignore-start -- static filter descriptor table, not code */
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
/* jscpd:ignore-end */

const WEIGHT_PARAMS = ["min_weight_g", "max_weight_g"];
const statusLabel = catalogLabel("stock.item_status");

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

const FilterField = ({
  children,
  error,
  name,
}: {
  children?: Child;
  error: string | undefined;
  name: string;
}): JSX.Element => (
  <div class="stock-filter-field">
    <label>
      {paramLabel(name)}
      {children}
    </label>
    <FieldError text={error} />
  </div>
);

type FilterSelectSpec = {
  readonly name: string;
  readonly options: readonly SelectOption[];
  readonly selected: string;
};

const selectSpecs = ({
  filters,
  listings,
  locations,
}: StockFilterBarView): FilterSelectSpec[] => {
  const allLabel = t("stock.filter.all");
  const allOption: SelectOption = { label: allLabel, value: "" };
  const selectedOf = (value: number | string | null): string =>
    value === null ? "" : String(value);
  return [
    {
      name: "location_id",
      options: [allOption, ...idOptions(locations, (loc) => loc.path)],
      selected: selectedOf(filters.locationId),
    },
    {
      name: "include_sublocations",
      options: [
        { label: t("stock.filter.include_sublocations"), value: "" },
        { label: t("stock.filter.exact_location"), value: "0" },
      ],
      selected: filters.includeSublocations ? "" : "0",
    },
    {
      name: "listing_id",
      options: [allOption, ...idOptions(listings, (listing) => listing.name)],
      selected: selectedOf(filters.listingId),
    },
    ...STOCK_PICKLIST_FILTERS.map((field) => ({
      name: field.param,
      options: blankThenPicklistOptions(allLabel, field.schema, field.prefix),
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
          {statusLabel(status)}
        </label>
      ))}
    </div>
    <FieldError text={error} />
  </fieldset>
);

const weightWords = ({
  maxWeightG,
  minWeightG,
}: StockItemFilterState): string | null => {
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

/** The active filters in words, in the order of the form. The totals below
 *  the form cover exactly the stock that these words name. */
const showingWords = ({
  attributeCatalog,
  filters,
  listings,
  locations,
}: StockFilterBarView): string[] =>
  compact([
    filters.q === "" ? null : t("stock.filter.search_for", { q: filters.q }),
    chosenRowWords(
      locations,
      filters.locationId,
      "stock.filter.unknown_location",
      ({ path }) =>
        filters.includeSublocations
          ? t("stock.filter.location_and_inside", { path })
          : path,
    ),
    chosenRowWords(
      listings,
      filters.listingId,
      "stock.filter.unknown_listing",
      (listing) => listing.name,
    ),
    filters.statuses.length === 0
      ? null
      : filters.statuses.map(statusLabel).join(", "),
    ...STOCK_PICKLIST_FILTERS.map((field) => {
      const value = filters[field.key];
      return value === null ? null : catalogLabel(field.prefix)(value);
    }),
    weightWords(filters),
    ...selectedAttributeWords(
      filters.attributes,
      attributeCatalog,
      t("stock.filter.attribute"),
    ),
  ]);

/** Declarative filter form and attribute filter bars for `/admin/stock/items`. */
export const StockFilterBar = ({
  view,
}: {
  view: StockFilterBarView;
}): JSX.Element => {
  const { attributeFilters, errors, filters, params } = view;
  const basePath = adminPath("stockItems", {});
  const attributeHref = (attributeId: number, optionId: number | null) =>
    stockFilterHref(basePath, {
      ...filters,
      attributes: toggleAttributeFilter(
        filters.attributes,
        attributeId,
        optionId,
      ),
    });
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
            <FilterField error={errorOf("q")} name="q">
              <input
                name="q"
                placeholder={t("stock.filter.search_placeholder")}
                type="search"
                value={filters.q}
              />
            </FilterField>
            {selectSpecs(view).map((spec) => (
              <FilterField error={errorOf(spec.name)} name={spec.name}>
                <SelectField
                  name={spec.name}
                  options={spec.options}
                  value={spec.selected}
                />
              </FilterField>
            ))}
            {WEIGHT_PARAMS.map((name) => (
              <FilterField error={errorOf(name)} name={name}>
                <input
                  min="0"
                  name={name}
                  type="number"
                  value={(params.get(name) ?? "").trim()}
                />
              </FilterField>
            ))}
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

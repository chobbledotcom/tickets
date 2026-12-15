// effects: pure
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
import { hiddenInputs } from "#shared/forms/hidden-inputs.tsx";
import { pageFaultText, paramLabel } from "#shared/param-faults.ts";
import {
  STOCK_FILTER_WORDS,
  type StockFilterError,
} from "#shared/stock/filter-parse.ts";
import {
  hasActiveStockFilters,
  STOCK_PICKLIST_FILTERS,
  type StockItemFilterState,
  stockFilterHref,
} from "#shared/stock/filters.ts";
import { formatWeightG } from "#shared/stock/format.ts";
import { StockItemStatusSchema } from "#shared/stock/machines.ts";
import { renderAttributeFilterBars } from "#templates/admin/listing-attribute-filters.ts";
import { itemStatusWord } from "#templates/admin/stock/shared.tsx";
import { ErrorAlert, ErrorNote } from "#templates/components/error.tsx";
import {
  blankThenIdOptions,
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

const WEIGHT_PARAMS = ["min_weight_g", "max_weight_g"];
const filterLabel = paramLabel(STOCK_FILTER_WORDS);
const errorText = pageFaultText(STOCK_FILTER_WORDS);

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
      {filterLabel(name)}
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
  const selectedOf = (value: number | string | null): string =>
    value === null ? "" : String(value);
  return [
    {
      name: "location_id",
      options: blankThenIdOptions(allLabel, locations, (loc) => loc.path),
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
      options: blankThenIdOptions(
        allLabel,
        listings,
        (listing) => listing.name,
      ),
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
    <legend>{filterLabel("status")}</legend>
    <div class="checkboxes">
      {StockItemStatusSchema.options.map((status) => (
        <label class="checkbox">
          <input
            checked={statuses.includes(status)}
            name="status"
            type="checkbox"
            value={status}
          />
          {itemStatusWord(status)}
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
      : filters.statuses.map(itemStatusWord).join(", "),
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
    (error) => STOCK_FILTER_WORDS.labelKeys[error.param] === undefined,
  );
  const words = showingWords(view);
  const secondaryActive =
    !filters.includeSublocations ||
    hasActiveStockFilters({ ...filters, q: "" });
  const open = secondaryActive || errors.some((error) => error.param !== "q");
  return (
    <section class="stock-filters">
      {looseErrors.map((error) => (
        <ErrorAlert>{errorText(error)}</ErrorAlert>
      ))}
      <form action={basePath} method="get">
        <fieldset>
          <legend>{t("stock.filter.apply")}</legend>
          {hiddenInputs(
            [...filters.attributes].map(([attributeId, optionId]) => [
              attributeFilterParam(attributeId),
              String(optionId),
            ]),
          )}
          <FilterField error={errorOf("q")} name="q">
            <input
              name="q"
              placeholder={t("stock.filter.search_placeholder")}
              type="search"
              value={filters.q}
            />
          </FilterField>
          <details open={open}>
            <summary>{t("stock.filter.more")}</summary>
            <div class="stock-filter-fields">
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
            {attributeFilters.length > 0 ? (
              <Raw
                html={renderAttributeFilterBars(
                  attributeFilters,
                  filters.attributes,
                  attributeHref,
                )}
              />
            ) : null}
          </details>
          <div class="table-action-btns">
            <button type="submit">{t("stock.filter.apply")}</button>
            {secondaryActive || filters.q !== "" || errors.length > 0 ? (
              <a href={basePath}>{t("stock.filter.clear")}</a>
            ) : null}
          </div>
        </fieldset>
      </form>
      {errors.length === 0 || words.length > 0 ? (
        <p>
          <strong>
            {t(
              errors.length === 0
                ? "stock.filter.showing"
                : "stock.filter.selected",
            )}
            :
          </strong>{" "}
          {words.length === 0
            ? t("stock.filter.showing_all")
            : words.join(" · ")}
        </p>
      ) : null}
    </section>
  );
};

import * as v from "valibot";
import {
  type ListingMoneyTotals,
  listingMoneyTotals,
} from "#accounting/listing-money-totals.ts";
import {
  businessCostTotal,
  ledgerTotals,
  transferActivityBounds,
  visibleTransfers,
} from "#accounting/queries.ts";
import type { LedgerRange } from "#accounting/range.ts";
import { groupListings } from "#db/groups/table.ts";
import { settingsRead } from "#db/settings/read.ts";
import { t } from "#i18n";
import { loadLedgerNames } from "#routes/admin/ledger/names.ts";
import { pickerDatesFromBounds } from "#routes/admin/ledger/picker-dates.ts";
import { pageGuardFor } from "#routes/auth.ts";
import { htmlResponse } from "#routes/response.ts";
import type { TypedRouteHandler } from "#routes/router.ts";
import { adminDestinationAt } from "#shared/admin-surface.ts";
import { formatSignedCurrency } from "#shared/currency.ts";
import { addDays } from "#shared/dates.ts";
import {
  groupScopeOptions,
  type LedgerScope,
  resolveLedgerScope,
  transferScopeForLedgerScope,
} from "#shared/ledger-scope.ts";
import { sortByName } from "#shared/name-order.ts";
import { loadListingsAndGroupNames } from "#shared/sort-listings.ts";
import { dayStartEpochMs, todayDateInTz } from "#shared/timezone.ts";
import { isIsoMonth } from "#shared/validation/date.ts";
import {
  type DateString,
  isIsoDate,
  parseDateStringOrThrow,
} from "#shared/validation/date-string.ts";
import type { DetailRow } from "#templates/admin/detail-rows.tsx";
import {
  type LedgerFilterState,
  type LedgerViewMode,
  LedgerViewModeSchema,
} from "#templates/admin/ledger/filter.tsx";
import { adminLedgerPage } from "#templates/admin/ledger.tsx";
import type { DatePickerDate } from "#templates/date-picker.tsx";
import type { NamedRecord } from "#types";

const LEDGER_DISPLAY_LIMIT = 500;

const validatedParam =
  (valid: (value: string) => boolean) =>
  (params: URLSearchParams, key: string): string | null => {
    const value = params.get(key);
    return value && valid(value) ? value : null;
  };

const dateParam = validatedParam(isIsoDate);
const monthParam = validatedParam(isIsoMonth);

const viewParam = (params: URLSearchParams): LedgerViewMode => {
  const parsed = v.safeParse(LedgerViewModeSchema, params.get("view"));
  return parsed.success ? parsed.output : "human";
};

const filterRange = (
  from: string | null,
  to: string | null,
  tz: string,
): LedgerRange => {
  // The query-param boundary already validated both, so the parse only
  // stops loudly if a validated value stopped being a real calendar day.
  const brandedFrom = from
    ? parseDateStringOrThrow(from, "the ledger's from filter")
    : null;
  const brandedTo = to
    ? parseDateStringOrThrow(to, "the ledger's to filter")
    : null;
  return {
    endMs: brandedTo ? dayStartEpochMs(addDays(brandedTo, 1), tz) : null,
    startMs: brandedFrom ? dayStartEpochMs(brandedFrom, tz) : null,
  };
};

const buildPickerDates = async (
  tz: string,
  today: DateString,
): Promise<DatePickerDate[]> =>
  pickerDatesFromBounds(await transferActivityBounds(), today, tz);

const sortScopeOptions = (options: NamedRecord[]): NamedRecord[] =>
  sortByName(options);

const moneyRow = (key: string, amount: number, signed = false): DetailRow => ({
  key: t(key),
  value: formatSignedCurrency(amount, signed),
});

const listingMoneyRows = (money: ListingMoneyTotals): DetailRow[] => [
  moneyRow("admin.ledger.stats.gross_sales", money.grossSales, true),
  moneyRow(
    "admin.ledger.stats.recognised_income",
    money.recognisedIncome,
    true,
  ),
  moneyRow("admin.ledger.stats.servicing_costs", -money.servicingCosts, true),
  moneyRow("admin.ledger.stats.refunded", -money.refunds, true),
  moneyRow("admin.ledger.stats.external_costs", -money.externalCosts, true),
  moneyRow(
    "admin.ledger.stats.net_after_costs",
    money.netBalance - money.servicingCosts,
  ),
];

const buildStats = async (
  range: LedgerRange,
  scope: LedgerScope,
  groupListingIds: number[],
): Promise<{ rows: DetailRow[]; heading: string | null }> => {
  switch (scope.kind) {
    case "all": {
      const totals = await ledgerTotals(range);
      return {
        heading: null,
        rows: [
          moneyRow("admin.ledger.stats.income", totals.income, true),
          moneyRow(
            "admin.ledger.stats.servicing_costs",
            -totals.servicingCosts,
            true,
          ),
          moneyRow(
            "admin.ledger.stats.net_after_service_costs",
            totals.income - totals.servicingCosts,
          ),
          moneyRow("admin.ledger.stats.due", totals.due),
          moneyRow("admin.ledger.stats.refunded", -totals.refunded, true),
          moneyRow("admin.ledger.stats.fees", totals.fees, true),
        ],
      };
    }
    case "business_cost":
      return {
        heading: t("admin.ledger.filter.other_business_costs"),
        rows: [
          moneyRow(
            "admin.ledger.stats.servicing_costs",
            -(await businessCostTotal(range)),
            true,
          ),
        ],
      };
    case "listing":
    case "group":
      return {
        heading: scope.name,
        rows: listingMoneyRows(
          await listingMoneyTotals(
            range,
            scope.kind === "listing" ? [scope.id] : groupListingIds,
          ),
        ),
      };
  }
};

export const handleLedgerGet: TypedRouteHandler<"GET /admin/ledger"> = (
  request,
) =>
  pageGuardFor(adminDestinationAt("/admin/ledger"))(
    request,
    async (session) => {
      const url = new URL(request.url);
      const params = url.searchParams;
      const from = dateParam(params, "from");
      const to = dateParam(params, "to");
      const tz = settingsRead.timezone;
      const today = todayDateInTz(tz);
      const range = filterRange(from, to, tz);

      const [listings, groupNames] = await loadListingsAndGroupNames();
      const listingOptions = sortScopeOptions(
        listings.map((listing) => ({ id: listing.id, name: listing.name })),
      );
      const groupOptions = groupScopeOptions(groupNames);
      const scope = resolveLedgerScope(params, listingOptions, groupOptions);
      const groupListingIds =
        scope.kind === "group" ? await groupListings.getIds(scope.id) : [];
      const fetched = await visibleTransfers(
        range,
        transferScopeForLedgerScope(scope, groupListingIds),
        LEDGER_DISPLAY_LIMIT + 1,
      );
      const truncated = fetched.length > LEDGER_DISPLAY_LIMIT;
      const transfers = truncated
        ? fetched.slice(0, LEDGER_DISPLAY_LIMIT)
        : fetched;
      const [names, stats, dates] = await Promise.all([
        loadLedgerNames(transfers),
        buildStats(range, scope, groupListingIds),
        buildPickerDates(tz, today),
      ]);
      const filters: LedgerFilterState = {
        from,
        fromMonth: monthParam(params, "fromCal"),
        scope,
        to,
        toMonth: monthParam(params, "toCal"),
        view: viewParam(params),
      };

      return htmlResponse(
        adminLedgerPage(
          {
            dates,
            filters,
            groups: groupOptions,
            listings: listingOptions,
            names,
            returnUrl: url.pathname + url.search,
            stats: stats.rows,
            statsHeading: stats.heading,
            today,
            transfers,
            truncated,
          },
          session,
        ),
      );
    },
  );

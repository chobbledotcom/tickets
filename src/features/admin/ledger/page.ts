import * as v from "valibot";
import {
  ATTENDEE,
  BUSINESS_COST,
  COST,
  MODIFIER,
  REVENUE,
} from "#accounting/accounts.ts";
import {
  type ListingMoneyTotals,
  listingMoneyTotalsPart,
} from "#accounting/listing-money-totals.ts";
import {
  businessCostTotalsPart,
  ledgerTotalsPart,
  transferActivityBoundsPart,
  visibleTransferAccountIds,
  visibleTransfersPart,
} from "#accounting/queries.ts";
import type { LedgerRange } from "#accounting/range.ts";
import {
  combinePageParts,
  knownPart,
  type PagePart,
  projectPart,
  readPage,
  readPart,
} from "#db/fill-together.ts";
import { groupListings } from "#db/groups/table.ts";
import {
  listingAndGroupParts,
  listingOptionsPart,
} from "#db/listings/catalog.ts";
import { settingsRead } from "#db/settings/read.ts";
import { withGroupMembersById } from "#features/admin/group-filter.ts";
import { ledgerNamesForQueriesPart } from "#features/admin/ledger/names.ts";
import { pickerDatesFromBounds } from "#features/admin/ledger/picker-dates.ts";
import { pageGuardFor } from "#features/auth.ts";
import { htmlResponse } from "#features/response.ts";
import type { TypedRouteHandler } from "#features/router.ts";
import { t } from "#i18n";
import { adminDestinationAt } from "#shared/admin-surface.ts";
import { formatSignedCurrency } from "#shared/currency.ts";
import { addDays } from "#shared/dates.ts";
import {
  groupScopeOptions,
  type LedgerScope,
  readLedgerFilter,
  resolveLedgerScope,
  transferScopeForLedgerScope,
} from "#shared/ledger-scope.ts";
import { sortByName } from "#shared/name-order.ts";
import { dayStartEpochMs, todayDateInTz } from "#shared/timezone.ts";
import { IsoMonthSchema } from "#shared/validation/date.ts";
import {
  IsoDateSchema,
  parseDateStringOrThrow,
} from "#shared/validation/date-string.ts";
import { paramOr, readSearchParams } from "#shared/validation/params.ts";
import type { DetailRow } from "#templates/admin/detail-rows.tsx";
import {
  type LedgerFilterState,
  LedgerViewModeSchema,
} from "#templates/admin/ledger/filter.tsx";
import { adminLedgerPage } from "#templates/admin/ledger.tsx";

const LEDGER_DISPLAY_LIMIT = 500;

const LedgerQuerySchema = v.object({
  from: paramOr(IsoDateSchema, null),
  fromCal: paramOr(IsoMonthSchema, null),
  to: paramOr(IsoDateSchema, null),
  toCal: paramOr(IsoMonthSchema, null),
  view: paramOr(LedgerViewModeSchema, "human"),
});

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

const statsWith = <Totals>(
  part: PagePart<Totals>,
  heading: string | null,
  rows: (totals: Totals) => DetailRow[],
) =>
  projectPart(part, (totals) => ({
    heading,
    rows: rows(totals),
  }));

const statsPart = (
  range: LedgerRange,
  scope: LedgerScope,
  groupListingIds: number[],
) => {
  switch (scope.kind) {
    case "all":
      return statsWith(ledgerTotalsPart(range), null, (totals) => [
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
      ]);
    case "business_cost":
      return statsWith(
        businessCostTotalsPart(range),
        t("admin.ledger.filter.other_business_costs"),
        (totals) => [
          moneyRow(
            "admin.ledger.stats.servicing_costs",
            -totals.servicingCosts,
            true,
          ),
        ],
      );
    case "listing":
    case "group":
      return statsWith(
        listingMoneyTotalsPart(
          range,
          scope.kind === "listing" ? [scope.id] : groupListingIds,
        ),
        scope.name,
        listingMoneyRows,
      );
  }
};

/** Only a listing or group id needs a check against the choices before the totals. */
const ledgerScopeAndChoices = async (params: URLSearchParams) => {
  const choices = combinePageParts(
    listingAndGroupParts(listingOptionsPart()),
    ({ listings, groups }) => ({
      groups: groupScopeOptions(groups),
      listings: sortByName(listings),
    }),
  );
  const filter = readLedgerFilter(params);
  if (filter.listingId === null && filter.groupId === null) {
    return { choices, scope: filter.fallback };
  }
  const options = await withGroupMembersById(filter.groupId, (links) =>
    readPart(choices, links),
  );
  return {
    choices: knownPart(options),
    scope: resolveLedgerScope(filter, options),
  };
};

export const handleLedgerGet: TypedRouteHandler<"GET /admin/ledger"> = (
  request,
) =>
  pageGuardFor(adminDestinationAt("/admin/ledger"))(
    request,
    async (session) => {
      const url = new URL(request.url);
      const params = url.searchParams;
      const { from, fromCal, to, toCal, view } = readSearchParams(
        params,
        LedgerQuerySchema,
      );
      const tz = settingsRead.timezone;
      const today = todayDateInTz(tz);
      const range = filterRange(from, to, tz);

      const { choices, scope } = await ledgerScopeAndChoices(params);
      const groupListingIds =
        scope.kind === "group" ? await groupListings.getIds(scope.id) : [];
      const transferScope = transferScopeForLedgerScope(scope, groupListingIds);
      const limit = LEDGER_DISPLAY_LIMIT + 1;
      const { bounds, fetched, names, options, stats } = await readPage({
        bounds: transferActivityBoundsPart(),
        fetched: visibleTransfersPart(range, transferScope, limit),
        names: ledgerNamesForQueriesPart({
          attendees: visibleTransferAccountIds(range, transferScope, limit, [
            ATTENDEE,
            BUSINESS_COST,
          ]),
          listings: visibleTransferAccountIds(range, transferScope, limit, [
            REVENUE,
            COST,
          ]),
          modifiers: visibleTransferAccountIds(range, transferScope, limit, [
            MODIFIER,
          ]),
        }),
        options: choices,
        stats: statsPart(range, scope, groupListingIds),
      });
      const truncated = fetched.length > LEDGER_DISPLAY_LIMIT;
      const transfers = truncated
        ? fetched.slice(0, LEDGER_DISPLAY_LIMIT)
        : fetched;
      const dates = pickerDatesFromBounds(bounds, today, tz);
      const filters: LedgerFilterState = {
        from,
        fromMonth: fromCal,
        scope,
        to,
        toMonth: toCal,
        view,
      };

      return htmlResponse(
        adminLedgerPage(
          {
            dates,
            filters,
            groups: options.groups,
            listings: options.listings,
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

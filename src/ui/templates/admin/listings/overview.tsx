import type { ListingMoneyTotals } from "#accounting/listing-money-totals.ts";
import type { ListingOverviewStats } from "#db/listing-overview-stats.ts";
import type { SystemNote } from "#db/notes/types.ts";
import { compact } from "#fp";
import { t } from "#i18n";
import { formatCurrency, formatSignedCurrency } from "#shared/currency.ts";
import { isReadOnly } from "#shared/read-only-mode.ts";
import { RecordActivityPanel } from "#templates/admin/activity-log.tsx";
import {
  AggregateMismatchRow,
  ownerMismatch,
} from "#templates/admin/aggregate-owners.tsx";
import {
  AttendeeNotesSummary,
  NotesSection,
} from "#templates/admin/attendee-notes.tsx";
import {
  buildCheckedInRows,
  calculateTotalRevenue,
  getCheckedInStats,
} from "#templates/admin/detail-rows.tsx";
import { GroupCapacityMeter } from "#templates/components/capacity.tsx";
import {
  KeyValueList,
  Panel,
  RecordSheet,
  type StatItem,
  StatStrip,
} from "#templates/components/dashboard.tsx";
import { DetailTable } from "#templates/components/detail-table.tsx";
import { ErrorNote } from "#templates/components/error.tsx";
import { type Attendee, isPaidListing, type ListingWithCount } from "#types";
import { attendeeStatsForListing } from "./attendees.tsx";
import {
  AttendeeCountDisplay,
  GroupAcrossAllListings,
  type ListingCapacityRowsProps,
  listingCapacityRowsFor,
} from "./capacity-rows.tsx";
import {
  ListingQuestionsPanel,
  ListingSharePanel,
  listingDetailItems,
  listingPriceStat,
} from "./details.tsx";
import { attendeeCountLabelSuffix } from "./helpers.ts";
import { ListingIncomeLedgerSection } from "./ledger-section.tsx";
import type { ListingOverviewPanelOptions, OverviewStats } from "./types.ts";

export type { ListingOverviewPanelOptions, OverviewStats } from "./types.ts";

export const ListingDeactivatedBanner = ({
  active,
}: {
  active: boolean;
}): JSX.Element | null =>
  active ? null : (
    <ErrorNote>{t("listings_table.listing_deactivated_warning")}</ErrorNote>
  );

/** The listing page's banner: the deactivated alert, then the listing's
 * notes. The alert leads because it speaks about the record as a whole. The
 * notes follow it on every tab, so no note hides behind one. */
export const ListingBanner = ({
  active,
  deleteHref,
  isOwner,
  notes,
}: {
  active: boolean;
  deleteHref: (note: SystemNote) => string;
  isOwner: boolean;
  notes: SystemNote[];
}): JSX.Element => (
  <>
    {ListingDeactivatedBanner({ active })}
    {NotesSection({ deleteHref, isOwner, notes })}
  </>
);

export const overviewStatsFromAttendees = (
  listing: ListingWithCount,
  attendees: Attendee[],
  paymentReferenceAttendeeIds?: ReadonlySet<number>,
): OverviewStats => {
  const hasPaidListing = isPaidListing(listing);
  const { adjustedCount, completeQuantitySum, completeAttendees } =
    attendeeStatsForListing(
      listing,
      attendees,
      hasPaidListing,
      paymentReferenceAttendeeIds ?? new Set(),
    );
  return {
    adjustedCount,
    checkedInStats: getCheckedInStats(completeAttendees),
    completeQuantitySum,
    completeRevenue: hasPaidListing
      ? calculateTotalRevenue(completeAttendees)
      : 0,
  };
};

export const overviewStatsFromDbStats = (
  stats: ListingOverviewStats,
  attendeeCount: number,
  grossSales: number,
  hasPaidListing: boolean,
): OverviewStats => ({
  adjustedCount: attendeeCount - stats.incompleteQuantity,
  checkedInStats: {
    hasMultiQuantity: stats.ticketsTotal !== stats.rowsTotal,
    rowsCheckedIn: stats.rowsCheckedIn,
    rowsTotal: stats.rowsTotal,
    ticketsCheckedIn: stats.ticketsCheckedIn,
    ticketsTotal: stats.ticketsTotal,
  },
  completeQuantitySum: stats.completeQuantitySum,
  completeRevenue: hasPaidListing ? grossSales - stats.incompleteSales : 0,
});

/** Capacity and optional group-capacity metrics for the listing rail. */
const listingCapacityStats = (
  capacity: ListingCapacityRowsProps,
): StatItem[] => {
  const listingItem: StatItem = {
    detail:
      capacity.isDaily && !capacity.dateFilter
        ? t("listings_table.capacity_per_date", {
            capacity: capacity.listing.maxAttendees,
          })
        : undefined,
    label: `${t("listings_table.listing_attendees")}${capacity.dailySuffix}`,
    value: <AttendeeCountDisplay {...capacity} />,
  };
  if (!capacity.groupContext) return [listingItem];
  const { attendeeCount, group } = capacity.groupContext;
  return [
    listingItem,
    {
      detail: <GroupAcrossAllListings group={group} />,
      label: `${t("listings_table.group_attendees")}${capacity.dailySuffix}`,
      value: (
        <GroupCapacityMeter count={attendeeCount} max={group.maxAttendees} />
      ),
    },
  ];
};

/** Revenue stat for paid listings, pairing net balance when ledger totals exist. */
const listingRevenueStat = (
  listing: ListingWithCount,
  stats: OverviewStats,
  moneyTotals: ListingMoneyTotals | undefined,
  ledgerHref: string | undefined,
): StatItem | null => {
  if (!isPaidListing(listing)) return null;
  const netLabel = moneyTotals
    ? `${t("listings_table.income_ledger_net_balance")}: ${formatSignedCurrency(
        moneyTotals.netBalance - listing.cost,
        false,
      )}`
    : undefined;
  return {
    detail:
      netLabel && ledgerHref ? <a href={ledgerHref}>{netLabel}</a> : netLabel,
    label: t("detail_rows.total_revenue"),
    value: formatCurrency(stats.completeRevenue),
  };
};

/** Pinned rail identity and gated staff actions for a listing. Each action
 * enforces the same visibility gate as its matching tab. */
const listingRailTop = (listing: ListingWithCount): JSX.Element => (
  <>
    <div class="record-sheet-identity">
      <h2>{listing.name}</h2>
    </div>
    <div class="record-sheet-actions">
      {!listing.purchaseOnly && (
        <a class="btn" href={`/admin/listing/${listing.id}/scanner`}>
          {t("listings_table.open_scanner")}
        </a>
      )}
      <a class="btn" href={`/admin/listing/${listing.id}/attendees`}>
        {t("listings_table.view_customers")}
      </a>
      {!isReadOnly() && (
        <a class="btn" href={`/admin/listing/${listing.id}/edit`}>
          {t("entity.tab.edit")}
        </a>
      )}
    </div>
  </>
);

/** Listing Overview record sheet: pinned rail with identity, actions, metrics,
 * and configuration. The reading column puts urgent notes and income first,
 * and sharing and activity last. */
export const ListingOverviewPanel = (
  opts: ListingOverviewPanelOptions,
): JSX.Element => {
  const {
    activity,
    listing,
    allowedDomain,
    stats,
    noteNames,
    aggregateRecalculation,
    questionData,
    groupContext,
    moneyTotals,
    ledgerHref,
    publicPage,
    systemNotes = [],
    isOwner,
  } = opts;
  const isDaily = listing.listingType === "daily";
  const dailySuffix = attendeeCountLabelSuffix(isDaily, null);
  const capacity = listingCapacityRowsFor(
    listing,
    isDaily,
    null,
    dailySuffix,
    stats.adjustedCount,
    stats.completeQuantitySum,
    groupContext,
  );
  const checkedInStats: StatItem[] = buildCheckedInRows(
    stats.checkedInStats,
    dailySuffix,
  ).map((row) => ({ label: row.key, value: row.value }));
  const mismatchRow = aggregateRecalculation
    ? AggregateMismatchRow(
        ownerMismatch("listing", listing, aggregateRecalculation),
      )
    : null;
  return (
    <RecordSheet
      className="listing-record"
      document={
        <>
          <AttendeeNotesSummary
            isOwner={isOwner}
            names={noteNames}
            notes={systemNotes}
          />
          {mismatchRow && (
            <Panel flush title={t("aggregates.running_total_check")}>
              <DetailTable>{mismatchRow}</DetailTable>
            </Panel>
          )}
          {moneyTotals && (
            <ListingIncomeLedgerSection
              breakdown={moneyTotals}
              ledgerHref={ledgerHref}
              listing={listing}
            />
          )}
          <ListingQuestionsPanel questionData={questionData} />
          <ListingSharePanel
            allowedDomain={allowedDomain}
            listing={listing}
            publicPage={publicPage}
          />
          {activity !== undefined && (
            <RecordActivityPanel
              allHref={`/admin/listing/${listing.id}/activity`}
              entries={activity}
              title={t("attendee_detail.recent_activity")}
            />
          )}
        </>
      }
      rail={
        <>
          {listingRailTop(listing)}
          <StatStrip
            items={compact([
              ...listingCapacityStats(capacity),
              ...checkedInStats,
              listingRevenueStat(listing, stats, moneyTotals, ledgerHref),
              listingPriceStat(listing),
            ])}
          />
          <Panel title={t("listings_table.details_heading")}>
            <KeyValueList items={listingDetailItems(listing)} />
          </Panel>
        </>
      }
    />
  );
};

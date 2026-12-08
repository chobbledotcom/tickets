// effects: pure
import type { ListingMoneyTotals } from "#accounting/listing-money-totals.ts";
import type { GroupListingCandidate } from "#db/groups/candidates.ts";
import type { ListingAggregateRecalculation } from "#db/listings/aggregates.ts";
import { sumOf } from "#fp";
import { t } from "#i18n";
import { isReadOnly } from "#shared/read-only-mode.ts";
import {
  AggregateMismatchRow,
  aggregateDrift,
} from "#templates/admin/aggregate-owners.tsx";
import {
  buildStatDetailRows,
  getCheckedInStats,
  sumQuantity,
} from "#templates/admin/detail-rows.tsx";
import { HiddenDetailRow } from "#templates/admin/hidden-row.tsx";
import { MoneySummaryBlock } from "#templates/admin/listings/ledger-section.tsx";
import {
  availablePublicUrl,
  PublicUrlRows,
  type PublicUrlRowsProps,
} from "#templates/admin/public-url-rows.tsx";
import type { AttendeeQuestionData } from "#templates/attendee-table/types.ts";
import { AdminSaveForm } from "#templates/components/admin-form.tsx";
import { GroupCapacityMeter } from "#templates/components/capacity.tsx";
import { DetailTable } from "#templates/components/detail-table.tsx";
import { itemLinkGridLabels } from "#templates/components/item-link-checkboxes.tsx";
import { LabelledRow } from "#templates/components/labelled-row.tsx";
import {
  type LinkedItemOption,
  LinkedItemsGrid,
  toLinkedItemOptions,
} from "#templates/components/linked-items.tsx";
import { PageRegions } from "#templates/components/page-structure.tsx";
import {
  type Attendee,
  type Group,
  hasTicketQuantity,
  type ListingWithCount,
} from "#types";

const totalAttendeeCount = sumOf(
  (listing: ListingWithCount) => listing.attendeeCount,
);
const totalTicketCount = sumOf(
  (listing: ListingWithCount) => listing.ticketsCount,
);

/** The listing totals summed over the group, against its attendee rows. */
const groupAggregateSnapshot = (
  listings: ListingWithCount[],
  attendees: Attendee[],
): ListingAggregateRecalculation => ({
  bookedQuantity: {
    current: totalAttendeeCount(listings),
    recalculated: sumQuantity(attendees),
  },
  // tickets_count excludes no-quantity sentinel rows, so the check must too.
  ticketsCount: {
    current: totalTicketCount(listings),
    recalculated: attendees.filter(hasTicketQuantity).length,
  },
});

const GroupAggregateMismatchRow = ({
  attendees,
  listings,
}: {
  attendees: Attendee[];
  listings: ListingWithCount[];
}): JSX.Element | null =>
  AggregateMismatchRow({
    actionHref: "#listings",
    copyPrefix: "groups",
    items: aggregateDrift(
      "listing",
      groupAggregateSnapshot(listings, attendees),
    ),
  });

const GroupAttendeesRow = ({
  group,
  attendeeCount,
}: {
  group: Group;
  attendeeCount: number;
}): JSX.Element => (
  <LabelledRow label={t("groups.group_attendees")}>
    {group.maxAttendees <= 0 ? (
      <>
        {attendeeCount} <small>({t("groups.detail.no_group_cap")})</small>
      </>
    ) : (
      <>
        <GroupCapacityMeter count={attendeeCount} max={group.maxAttendees} />{" "}
        <small>{t("groups.detail.attendees_scope")}</small>
      </>
    )}
  </LabelledRow>
);

/** The one checkbox list that sets the group's member listings. */
const ListingPickCheckboxes = ({
  options,
}: {
  options: LinkedItemOption[];
}): JSX.Element => (
  <LinkedItemsGrid
    groups={[{ label: t("terms.listings"), options }]}
    labels={itemLinkGridLabels(
      "groups.linked_items.heading",
      "groups.linked_items.count",
    )}
    name="listingIds"
  />
);

/** The Public URL rows for this group: its live rows, or the note that says
 * why its public route does not work. */
const publicUrlRowsProps = (
  group: Group,
  shareable: boolean,
  allowedDomain: string,
): PublicUrlRowsProps =>
  shareable
    ? availablePublicUrl(group.id, group.slug, allowedDomain)
    : { kind: "unavailable", message: t("groups.detail.share_unavailable") };

/** The Overview tab's details, money summary, listings, and membership form. */
export const GroupOverviewPanel = ({
  group,
  listings,
  ungroupedListings,
  attendees,
  allowedDomain,
  hasPaidListing,
  ledgerHref,
  money,
  shareable,
  questionData,
}: {
  group: Group;
  listings: ListingWithCount[];
  ungroupedListings: GroupListingCandidate[];
  attendees: Attendee[];
  allowedDomain: string;
  hasPaidListing: boolean;
  ledgerHref?: string | undefined;
  money: ListingMoneyTotals;
  shareable: boolean;
  questionData?: AttendeeQuestionData;
}): JSX.Element => {
  const totalCount = totalAttendeeCount(listings);
  const net = money.netBalance - money.servicingCosts;
  const showMoney = hasPaidListing || money.transferCount > 0;
  const allListings = [...listings, ...ungroupedListings];
  const memberIds = listings.map(({ id }) => id);
  const sharedRows = buildStatDetailRows({
    checkedInStats: getCheckedInStats(attendees),
    labelSuffix: "",
    // The ledger includes deleted bookings and package override revenue.
    revenue: money.recognisedIncome,
    ...(questionData !== undefined ? { questionData } : {}),
  });

  return (
    <PageRegions>
      <article>
        <DetailTable rows={sharedRows}>
          <tr>
            <th colspan="2">{group.name}</th>
          </tr>
          <PublicUrlRows
            {...publicUrlRowsProps(group, shareable, allowedDomain)}
          />
          {group.hidden && <HiddenDetailRow />}
          <GroupAttendeesRow attendeeCount={totalCount} group={group} />
          <GroupAggregateMismatchRow
            attendees={attendees}
            listings={listings}
          />
        </DetailTable>
      </article>

      {showMoney && (
        <MoneySummaryBlock
          ledgerHref={ledgerHref}
          ledgerLabel={t("groups.money.view_ledger")}
          note={t("groups.money.note")}
          /* jscpd:ignore-start -- static money breakdown row table, not code */
          rows={[
            {
              amount: money.recognisedIncome,
              label: t("groups.money.income"),
            },
            {
              amount: -money.servicingCosts,
              label: t("groups.money.costs"),
            },
            {
              amount: -money.refunds,
              label: t("groups.money.refunds"),
            },
            {
              amount: -money.externalCosts,
              label: t("groups.money.external_costs"),
            },
            {
              amount: net,
              label: t("groups.money.net"),
              signed: false,
              subtotal: true,
            },
          ]}
          /* jscpd:ignore-end */
          title={t("groups.money.heading")}
        />
      )}

      {!isReadOnly() && allListings.length > 0 && (
        <AdminSaveForm
          action={`/admin/groups/${group.id}/set-listings`}
          layout="sections"
          submitLabel={t("common.save")}
        >
          <ListingPickCheckboxes
            options={toLinkedItemOptions(allListings, memberIds)}
          />
          <p class="muted">{t("groups.detail.listings_save_note")}</p>
        </AdminSaveForm>
      )}
    </PageRegions>
  );
};

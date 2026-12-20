import { fieldById, map, pipe } from "#fp";
import { t } from "#i18n";
import { adminDestinationAllowed } from "#shared/admin-surface.ts";
import {
  attendeeListHref,
  attendeeListOrder,
} from "#shared/attendee-list-controls.ts";
import {
  type AttendeeTableRow,
  attendeeLineRow,
  withPairBookings,
} from "#shared/attendee-table-rows.ts";
import { AttendeeNotesSummary } from "#templates/admin/attendee-notes.tsx";
import { AttendeeWarningsSummary } from "#templates/admin/attendee-warnings.tsx";
import {
  buildStatDetailRows,
  calculateTotalRevenue,
  getCheckedInStats,
} from "#templates/admin/detail-rows.tsx";
import { type Attendee, isPaidListing } from "#types";
import {
  AddAttendeeSection,
  AttendeesSection,
  attendeeStatsForListing,
  emailDayHrefFor,
  FailedPaymentsSection,
  filterAttendees,
} from "./attendees.tsx";
import {
  DailyCapacityDetailTable,
  listingCapacityRowsFor,
} from "./capacity-rows.tsx";
import { attendeeCountLabelSuffix } from "./helpers.ts";
import type { ListingPanelOptions } from "./types.ts";

const listingRosterView = (opts: ListingPanelOptions) => {
  const {
    listing,
    attendees,
    list,
    questionData,
    paymentReferenceAttendeeIds = new Set(),
  } = opts;
  const { checkin, date: dateFilter, sort } = list.state;
  const isDaily = listing.listingType === "daily";
  const hasPaidListing = isPaidListing(listing);
  const {
    incompleteAttendees,
    completeAttendees,
    adjustedCount,
    completeQuantitySum,
  } = attendeeStatsForListing(
    listing,
    attendees,
    hasPaidListing,
    paymentReferenceAttendeeIds,
  );
  const filteredAttendees = filterAttendees(completeAttendees, checkin);
  // The page and the CSV export share one row order: the chosen registration
  // order, or the table's own date-and-name order.
  const orderedAttendees = attendeeListOrder(sort)(filteredAttendees);
  const dailySuffix = attendeeCountLabelSuffix(isDaily, dateFilter);
  const sharedRows = buildStatDetailRows({
    checkedInStats: getCheckedInStats(completeAttendees),
    labelSuffix: dailySuffix,
    questionData,
    revenue: hasPaidListing
      ? calculateTotalRevenue(completeAttendees)
      : undefined,
  });
  const returnUrl = attendeeListHref(list.setup, list.state);
  const tableRows: AttendeeTableRow[] = withPairBookings(opts.pairBookings)(
    pipe(map((a: Attendee): AttendeeTableRow => attendeeLineRow(a, listing)))(
      orderedAttendees,
    ),
  );
  return {
    adjustedCount,
    completeQuantitySum,
    dailySuffix,
    dateFilter,
    incompleteAttendees,
    isDaily,
    returnUrl,
    sharedRows,
    tableRows,
  };
};

export const ListingRosterPanel = (opts: ListingPanelOptions): JSX.Element => {
  const v = listingRosterView(opts);
  const {
    listing,
    allowedDomain,
    attendees = [],
    list,
    phonePrefix,
    questionData,
    childNames = [],
    groupContext,
    systemNotes = [],
  } = opts;
  const names = fieldById("name")(attendees);
  return (
    <>
      {DailyCapacityDetailTable({
        capacity: listingCapacityRowsFor(
          listing,
          v.isDaily,
          v.dateFilter,
          v.dailySuffix,
          v.adjustedCount,
          v.completeQuantitySum,
          groupContext,
        ),
        sharedRows: v.sharedRows,
      })}
      <AttendeeWarningsSummary
        names={names}
        summary={(count) => t("attendee_warnings.summary", { count })}
        warnings={opts.warnings}
      />
      <AttendeeNotesSummary
        names={names}
        notes={systemNotes}
        surface={opts.surface}
      />
      <AttendeesSection
        allowedDomain={allowedDomain}
        emailDayHref={emailDayHrefFor(
          listing.id,
          v.dateFilter,
          adminDestinationAllowed("emails", opts.surface),
          attendees,
        )}
        list={list}
        phonePrefix={phonePrefix}
        questionData={questionData}
        returnUrl={v.returnUrl}
        surface={opts.surface}
        tableRows={v.tableRows}
      />
      {v.incompleteAttendees.length > 0 && (
        <FailedPaymentsSection
          attendees={v.incompleteAttendees}
          canDelete={adminDestinationAllowed(
            "listingAttendeeDeleteIncomplete",
            opts.surface,
          )}
          listingId={listing.id}
        />
      )}
      {adminDestinationAllowed("listingAttendeeAdd", opts.surface) && (
        <AddAttendeeSection childNames={childNames} listing={listing} />
      )}
    </>
  );
};

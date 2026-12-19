// effects: pure
import type { ListingMoneyTotals } from "#accounting/listing-money-totals.ts";
import type { PairBookings } from "#booking/ticket-moves.ts";
import type { ActivityLogEntry } from "#db/activity-log.ts";
import type { ListingAggregateRecalculation } from "#db/listings/aggregates.ts";
import type { SystemNote } from "#db/notes/types.ts";
import type { WarningsByAttendee } from "#routes/admin/attendee-warnings.ts";
import type { AssignPageContext } from "#routes/admin/listings-switch.ts";
import type { ListingPublicPageState } from "#routes/public/page-listings.ts";
import type { AdminSurfaceContext } from "#shared/admin-surface/definitions.ts";
import type {
  AttendeeListSetup,
  AttendeeListState,
} from "#shared/attendee-list-controls.ts";
import type { CheckedInStats } from "#templates/admin/detail-rows.tsx";
import type { AttendeeQuestionData } from "#templates/attendee-table/types.ts";
import type {
  AdminSession,
  Attendee,
  Category,
  Group,
  ListingWithCount,
} from "#types";

export type GroupContext = {
  group: Pick<Group, "id" | "name" | "maxAttendees">;
  attendeeCount: number;
};

type ListingPanelSharedOptions = {
  questionData?: AttendeeQuestionData | undefined;
  groupContext?: GroupContext | undefined;
  systemNotes?: SystemNote[] | undefined;
  surface: AdminSurfaceContext;
};

/** The roster's filter/sort description: its controls and current choices. */
export type RosterListView = {
  setup: AttendeeListSetup<null>;
  state: AttendeeListState<null>;
};

export type ListingPanelOptions = ListingPanelSharedOptions & {
  listing: ListingWithCount;
  attendees: Attendee[];
  allowedDomain: string;
  list: RosterListView;
  phonePrefix?: string | undefined;
  childNames?: string[] | undefined;
  paymentReferenceAttendeeIds?: ReadonlySet<number> | undefined;
  pairBookings: PairBookings;
  warnings: WarningsByAttendee;
};

export type OverviewStats = {
  adjustedCount: number;
  completeQuantitySum: number;
  checkedInStats: CheckedInStats;
  completeRevenue: number;
};

export type ListingOverviewPanelOptions = ListingPanelSharedOptions & {
  activity?: ActivityLogEntry[] | undefined;
  aggregateRecalculation?: ListingAggregateRecalculation | undefined;
  ledgerHref?: string | undefined;
  listing: ListingWithCount;
  allowedDomain: string;
  moneyTotals?: ListingMoneyTotals | undefined;
  stats: OverviewStats;
  noteNames: Map<number, string>;
  /** The one share-eligibility state: why the listing's public page does not
   * serve, or that it does. */
  publicPage: ListingPublicPageState;
};

/** A selectable child candidate on the edit page's "required children" list.
 * It holds the listing plus why it cannot be a child of the one being edited
 * (null when it can). Ineligible candidates are pre-disabled (unless already
 * ticked), so the operator cannot build an edge the save only rejects
 * (usability #4). */
export type ChildCandidate = {
  listing: ListingWithCount;
  ineligibleReason: string | null;
};

/** The data the edit page's "required children" section renders. `candidates`
 * excludes the listing itself (no self-edges) and carries each one's
 * eligibility. The `childIds` set holds its required children. The
 * `offeredUnder` list holds the listings it is a child of. */
export type ListingParentsSection = {
  candidates: ChildCandidate[];
  childIds: ReadonlySet<number>;
  offeredUnder: ListingWithCount[];
};

export type ListingEditPanelOptions = {
  listing: ListingWithCount;
  groups: Group[];
  categories?: readonly Category[] | undefined;
  session: AdminSession;
  surface?: AdminSurfaceContext | undefined;
  error?: string | undefined;
  aggregateRecalculation?: ListingAggregateRecalculation | undefined;
  parents?: ListingParentsSection | undefined;
  selectedCategoryIds?: readonly number[] | undefined;
  selectedGroupIds?: number[] | undefined;
  /** Set when undated bookings block a switch to booked-by-the-day. The card
   * names them and offers the move's date, and the form carries the organiser's
   * submitted values. */
  assignUndatedDay?: AssignPageContext | undefined;
};

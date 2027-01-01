import * as v from "valibot";
import { uniqueListingIds } from "#booking/listing-ids.ts";
import type { BookingPeriod } from "#booking/timing.ts";
import type { AttendeeCoreBundle } from "#db/attendees/page-read.ts";
import { attendeeNames } from "#db/attendees/queries.ts";
import { sealedContactsOf } from "#db/attendees/reads.ts";
import {
  customerBookings,
  liveTicketLine,
} from "#db/attendees/ticket-lines.ts";
import {
  combinePageParts,
  knownPart,
  type PagePart,
  projectPart,
} from "#db/fill-together.ts";
import { primaryBatchPart, readBatchPrimary } from "#db/read.ts";
import { from } from "#db/select/query.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { groupToMap, mapNotNullish, requiredMapValue, unique } from "#fp";
import { isReadOnly } from "#shared/read-only-mode.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  availabilityPage,
  type BookingAvailability,
  type StockCheck,
  type StockGaps,
  stockCheck,
  stockGaps,
  stockWindowOrNull,
} from "#shared/stock/booking-availability.ts";
import {
  checkoutBlockers,
  type HandoverClaim,
  type HandoverReservation,
  type HandoverView,
  handoverFor,
  type LineHandover,
  MAX_BLOCKER_LINKS,
} from "#shared/stock/handover.ts";
import { inTreeOrder } from "#shared/stock/hierarchy.ts";
import {
  type BookingNeeds,
  bookingCoverageFor,
} from "#shared/stock/kit-counts.ts";
import { ActiveAllocationStatusSchema } from "#shared/stock/machines.ts";
import { todayDateInTz } from "#shared/timezone/index.ts";
import type { DateString } from "#shared/validation/date-string.ts";
import { availabilityReads } from "./booking-availability.ts";
import {
  type BookingLogisticsSummary,
  bookingLogisticsPart,
} from "./booking-logistics.ts";
import { liveHoldRows } from "./hold-reads.ts";
import { bookingCoverageReads } from "./kit-reads.ts";
import type { LocationPathRow } from "./link-writes.ts";
import { reviewedChoices } from "./reservation-command.ts";
import { bookingReservations, competingClaimsFor } from "./reservations.ts";

type Order = Pick<
  AttendeeCoreBundle,
  "attendee" | "existing" | "bookedListings"
>;

const MAX_BLOCKER_NAMES = 25;

export type {
  BookingLogisticsLeg,
  BookingLogisticsSummary,
} from "./booking-logistics.ts";

/** The attendee page already has the booking dates and the refund decision. */
const stockLines = ({ attendee, existing, bookedListings }: Order) => {
  const timezone = settingsRead.timezone;
  const windowFor = stockWindowOrNull(todayDateInTz(timezone), timezone);
  return mapNotNullish(({ booking }: Order["existing"][number]) => {
    if (booking.quantity <= 0 || booking.refunded) return null;
    const listingId = booking.listing_id;
    const { date, name } = requiredMapValue(bookedListings, listingId);
    const period = { date, endAt: booking.end_at, startAt: booking.start_at };
    return {
      ...period,
      attendeeId: attendee.id,
      bookingId: booking.id,
      listingId,
      listingName: name,
      quantity: booking.quantity,
      window: windowFor(period),
    };
  })(existing);
};

export type StockReservationView = {
  id: number;
  stockItemId: number;
  revision: number;
  itemRevision: number;
  locationId: number;
  poolId: number | null;
  locationPath: string;
  trackingMode: DecodedRowOf<"stock_items">["trackingMode"];
  status: DecodedRowOf<"stock_allocations">["status"];
  rawItemStatus: DecodedRowOf<"stock_items">["status"];
  canCheckOut: boolean;
  lastDay: DateString | null;
  name: string;
  sku: string;
  quantity: number;
  extra: number;
};

export type EvaluatedStockLine = {
  readonly bookingId: number;
  readonly handover: LineHandover;
  readonly needs: BookingNeeds;
  readonly overdue: boolean;
  readonly reservations: readonly StockReservationView[];
  readonly returnBins: readonly LocationPathRow[];
};

export type BookingStock = BookingPeriod &
  EvaluatedStockLine & {
    readonly checkDay: DateString | null;
    readonly listingName: string;
    readonly logistics: BookingLogisticsSummary | null;
    readonly quantity: number;
  };

const hasUnassigned = (needs: BookingNeeds): boolean =>
  needs.kind === "items" &&
  (needs.items.some((item) => item.quantity > item.assigned) ||
    needs.pools.some((pool) => pool.quantity > pool.assigned));

const emptyHandover: HandoverView = {
  blockers: [],
  reservations: [],
  status: null,
  unassigned: false,
};

const externalBlockerIds = (
  handover: HandoverView,
  currentAttendeeId: number,
): number[] =>
  unique(
    handover.blockers.flatMap((blocker) =>
      "attendeeIds" in blocker
        ? blocker.attendeeIds
            .filter((id) => id !== currentAttendeeId)
            .slice(0, MAX_BLOCKER_LINKS)
        : [],
    ),
  ).slice(0, MAX_BLOCKER_NAMES);

const loadBlockerNames = (contacts: Parameters<typeof attendeeNames>[0]) =>
  attendeeNames(contacts);

const readNamesOnly = async (externalIds: readonly number[]) => {
  if (!externalIds.length) return new Map<number, string>();
  const [contacts] = await readBatchPrimary([sealedContactsOf(externalIds)]);
  return loadBlockerNames(contacts);
};

const readNamesAndChoices = async (
  externalIds: readonly number[],
  check: StockCheck,
  gaps: StockGaps,
  needRows: boolean,
) => {
  const contactRead = externalIds.length ? sealedContactsOf(externalIds) : null;
  const availReads =
    needRows && (gaps.items.size > 0 || gaps.pools.size > 0)
      ? await availabilityReads(check, gaps)
      : null;
  if (contactRead && availReads) {
    const [contacts, p, l] = await readBatchPrimary([
      contactRead,
      ...availReads,
    ]);
    return {
      blockerNames: await loadBlockerNames(contacts),
      needed: [p, l] as const,
    };
  }
  if (contactRead) {
    return { blockerNames: await readNamesOnly(externalIds), needed: null };
  }
  if (availReads) {
    const [p, l] = await readBatchPrimary(availReads);
    return { blockerNames: new Map<number, string>(), needed: [p, l] as const };
  }
  return { blockerNames: new Map<number, string>(), needed: null };
};

const stockClaimQueries = (
  listingIds: number[],
  bookingIds: number[],
  today: DateString,
) => {
  const out = from(tables.stock_allocations)
    .where({ listingAttendeeId: bookingIds, status: "checked_out" })
    .exists();
  const reservedItemIds = from(tables.stock_allocations)
    .as("reservedItem")
    .where({ listingAttendeeId: bookingIds, status: "reserved" })
    .values((row) => row.stockItemId);
  return [
    ...bookingCoverageReads(listingIds, bookingIds),
    bookingReservations(bookingIds),
    competingClaimsFor(reservedItemIds),
    liveHoldRows(today, reservedItemIds).pick(
      "firstDay",
      "lastDay",
      "quantity",
      "stockItemId",
    ),
    from(tables.stock_locations)
      .where({ kind: "bin", status: "active" })
      .where(() => !isReadOnly() && out)
      .pick("id", "path"),
  ] as const;
};

type ClaimRowsTuple = readonly [
  Parameters<typeof bookingCoverageFor>[0],
  Parameters<typeof bookingCoverageFor>[1],
  Parameters<typeof bookingCoverageFor>[2],
  Parameters<typeof bookingCoverageFor>[3],
  (Omit<StockReservationView, "canCheckOut" | "extra"> & {
    bookingId: number;
    itemQuantity: number;
    itemStatus: DecodedRowOf<"stock_items">["status"];
  })[],
  (Omit<HandoverClaim, "status"> & { stockItemId: number; status: string })[],
  {
    firstDay: DateString;
    lastDay: DateString;
    quantity: number;
    stockItemId: number;
  }[],
  LocationPathRow[],
];

const evaluateStockLines = <
  Line extends { bookingId: number; listingId: number; quantity: number },
>(
  lines: readonly Line[],
  today: DateString,
  [items, direct, parts, pools, claims, competing, holds, bins]: ClaimRowsTuple,
): (Line & EvaluatedStockLine)[] => {
  const returnBins = bins.length ? inTreeOrder(bins) : bins;
  const reservationsByBooking = Map.groupBy(claims, (row) => row.bookingId);
  const claimsByItem = groupToMap(
    (row: (typeof competing)[number]) => row.stockItemId,
    (row): HandoverClaim => ({
      ...row,
      status: v.parse(ActiveAllocationStatusSchema, row.status),
    }),
  )(competing);
  const holdsByItem = Map.groupBy(holds, (row) => row.stockItemId);
  const coverageFor = bookingCoverageFor(items, direct, parts, pools);
  return lines.map((line) => {
    const rows = reservationsByBooking.get(line.bookingId) ?? [];
    const { needs, extras } = coverageFor(line.listingId, line.quantity, rows);
    const candidates: HandoverReservation[] = rows.flatMap((row) =>
      row.status === "reserved"
        ? [
            {
              active: requiredMapValue(claimsByItem, row.stockItemId),
              holds: holdsByItem.get(row.stockItemId) ?? [],
              id: row.id,
              item: {
                quantity: row.itemQuantity,
                status: row.rawItemStatus,
                trackingMode: row.trackingMode,
              },
              lastDay: row.lastDay,
              quantity: row.quantity,
              sku: row.sku,
              stockItemId: row.stockItemId,
              today,
            },
          ]
        : [],
    );
    const blockers = checkoutBlockers(candidates);
    const blockedIds = new Set(
      blockers.length
        ? candidates.flatMap((row) =>
            candidates.length === 1 || checkoutBlockers([row]).length > 0
              ? [row.id]
              : [],
          )
        : [],
    );
    const checkedOut = rows.some((row) => row.status === "checked_out");
    const overdue = rows.some(
      (row) =>
        row.status === "checked_out" &&
        row.lastDay !== null &&
        row.lastDay < today,
    );
    const handover: LineHandover = {
      blockers,
      broken: needs.kind === "broken",
      checkedOut,
      reservations: candidates,
      unassigned: hasUnassigned(needs),
    };
    return {
      ...line,
      handover,
      needs,
      overdue,
      reservations: rows.map((row) => ({
        ...row,
        canCheckOut: row.status === "reserved" && !blockedIds.has(row.id),
        extra: extras.get(row.id) ?? 0,
      })),
      returnBins,
    };
  });
};

/** Only the needed page has to wait for the counts from the first batch. */
export const bookingStockPart = async (
  order: Order,
  query: URLSearchParams,
): Promise<
  PagePart<{
    blockerNames: ReadonlyMap<number, string>;
    bookings: BookingStock[];
    availability: BookingAvailability;
    handover: HandoverView;
  }>
> => {
  const today = todayDateInTz(settingsRead.timezone);
  const lines = stockLines(order);
  const check = stockCheck(query, lines);
  if (check.kind !== "check" && !lines.length) {
    return knownPart({
      availability: check,
      blockerNames: new Map(),
      bookings: [],
      handover: emptyHandover,
    });
  }
  const listingIds = uniqueListingIds(lines);
  const bookingIds = lines.map((line) => line.bookingId);
  const logisticsOn = settingsRead.features.logistics;
  const extra =
    check.kind === "check" && check.selection.mode !== "needed"
      ? await availabilityReads(check, null)
      : ([] as const);
  const stock = primaryBatchPart([
    ...stockClaimQueries(listingIds, bookingIds, today),
    ...extra,
  ]);
  return combinePageParts(
    {
      logistics: bookingLogisticsPart(bookingIds, logisticsOn),
      stock,
    },
    async ({
      logistics: logisticsMap,
      stock: [i, d, p, pl, cl, co, h, b, ...choices],
    }) => {
      const claimRows = [i, d, p, pl, cl, co, h, b] as const;
      const bookings: BookingStock[] = evaluateStockLines(
        lines,
        today,
        claimRows,
      ).map(({ listingId: _, window, ...booking }) => ({
        ...booking,
        checkDay: window?.day ?? null,
        logistics: logisticsMap.get(booking.bookingId) ?? null,
      }));
      const handover = handoverFor(bookings.map((booking) => booking.handover));
      const externalIds = externalBlockerIds(handover, order.attendee.id);
      if (check.kind !== "check") {
        const blockerNames = await readNamesOnly(externalIds);
        return { availability: check, blockerNames, bookings, handover };
      }
      const selected = requireValue(
        bookings.find((booking) => booking.bookingId === check.bookingId),
        "Missing stock booking",
      );
      const gaps = stockGaps(selected.needs);
      const needRows = choices.length === 0;
      const { blockerNames, needed } = await readNamesAndChoices(
        externalIds,
        check,
        gaps,
        needRows,
      );
      const [page, links, pageHolds] = needed
        ? [needed[0], needed[1], undefined]
        : needRows
          ? [[], [], undefined]
          : choices;
      return {
        availability: availabilityPage(
          check.selection,
          reviewedChoices(check, page, links),
          pageHolds ?? [],
          gaps,
        ),
        blockerNames,
        bookings,
        handover,
      };
    },
  );
};

/** Read handover readiness and allocations for live customer bookings on a run sheet. */
export const deliveryStockPart = (
  bookingIds: readonly number[],
  listingIds: readonly number[],
  today: DateString,
): PagePart<ReadonlyMap<number, EvaluatedStockLine>> => {
  const batch = primaryBatchPart([
    customerBookings()
      .where(liveTicketLine)
      .where({ id: [...bookingIds] })
      .pick("id", "listingId", "quantity"),
    ...stockClaimQueries([...listingIds], [...bookingIds], today),
  ]);
  return projectPart(
    batch,
    ([
      orderRows,
      items,
      direct,
      parts,
      pools,
      claims,
      competing,
      holds,
      bins,
    ]) =>
      new Map(
        evaluateStockLines(
          orderRows.map(({ id, listingId, quantity }) => ({
            bookingId: id,
            listingId,
            quantity,
          })),
          today,
          [items, direct, parts, pools, claims, competing, holds, bins],
        ).map((stock) => [stock.bookingId, stock]),
      ),
  );
};

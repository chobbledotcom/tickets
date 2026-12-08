/** The booking rows that started a Stripe subscription. */

import * as v from "valibot";
import {
  queryAllPrimary,
  queryOnePrimary,
  resultRows,
  type TxScope,
} from "#db/client.ts";
import { abortUnless } from "#db/guarded-writes.ts";
import { readRows } from "#db/read.ts";
import { desc, greaterThan, literal, notEqual } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { type RowOf, tables } from "#db/select/tables.ts";
import { type SqlStatement, sql } from "#db/sql.ts";
import { update } from "#db/write.ts";
import { t } from "#i18n";
import {
  CANCELLABLE_STATUSES,
  LIVE_STATUSES,
} from "#payment/subscription-machine-spec.ts";
import {
  RecurringIntervalSchema,
  SUBSCRIPTION_NODE_OF,
  type SubscriptionStatus,
  SubscriptionStatusSchema,
} from "#shared/subscriptions/plan.ts";

/** The words that a blank column cannot hold on a subscribed row: the booking
 * path writes the plan, the id and the status together. */
const LIVE_WORDS = {
  subscriptionId: v.pipe(v.string(), v.minLength(1)),
  subscriptionStatus: SubscriptionStatusSchema,
};
const LiveWordsSchema = v.object(LIVE_WORDS);
const SubscribedWordsSchema = v.object({
  ...LIVE_WORDS,
  recurringInterval: RecurringIntervalSchema,
});

/** The columns that each read of a subscribed row needs. */
const LIVE_COLUMNS = [
  "id",
  "attendeeId",
  "listingId",
  "recurringPrice",
  "recurringTax",
  "subscriptionId",
  "subscriptionStatus",
] as const;
const SUBSCRIBED_COLUMNS = [
  ...LIVE_COLUMNS,
  "quantity",
  "recurringInterval",
] as const;

type Booking = RowOf<"listing_attendees">;

/** A row of a read, with the words that its schema proved. */
type Proved<Column extends keyof Booking, Words> = Omit<
  Pick<Booking, Column>,
  keyof Words
> &
  Words;

/** A live row, as a Stripe read sees it: the plan it read, and where it
 * lives. */
export type LiveRow = Proved<
  (typeof LIVE_COLUMNS)[number],
  v.InferOutput<typeof LiveWordsSchema>
>;

export type SubscribedRow = Proved<
  (typeof SUBSCRIBED_COLUMNS)[number],
  v.InferOutput<typeof SubscribedWordsSchema>
>;

/** Each row with its plan words checked. A blank word on a subscribed row is
 * an error. */
const provedBy =
  <Words extends Record<string, unknown>>(
    schema: v.GenericSchema<unknown, Words>,
  ) =>
  <Row extends Record<string, unknown>>(
    row: Row,
  ): Omit<Row, keyof Words> & Words => ({
    ...row,
    ...v.parse(schema, row),
  });

const bookings = () => from(tables.listing_attendees);

/** The booking rows that started a subscription. */
const subscribedBookings = () =>
  bookings().where((booking) => notEqual(booking.subscriptionId, literal("")));

/** Every subscribed booking row, newest first. */
export const getSubscribedRows = async (): Promise<SubscribedRow[]> =>
  (
    await readRows(
      subscribedBookings()
        .orderBy((booking) => [desc(booking.id)])
        .pick(...SUBSCRIBED_COLUMNS),
    )
  ).map(provedBy(SubscribedWordsSchema));

/** The subscribed booking row `id`, or null when no such row started a
 * subscription. A cancel form can name a row that is gone. The read uses the
 * primary, so the guarded status write sees the status that it compares. */
export const getSubscribedRowOrNull = async (
  id: number,
): Promise<SubscribedRow | null> => {
  const row = await queryOnePrimary(
    subscribedBookings()
      .where({ id })
      .pick(...SUBSCRIBED_COLUMNS),
  );
  return row === null ? null : provedBy(SubscribedWordsSchema)(row);
};

/** The next rows the scheduled check asks Stripe about, in id order after
 * the row `afterId`. */
export const getCheckedRows = async (
  afterId: number,
  limit: number,
): Promise<LiveRow[]> =>
  (
    await readRows(
      bookings()
        .where({ subscriptionStatus: LIVE_STATUSES })
        .where((booking) => greaterThan(booking.id, afterId))
        .sortedBy("id")
        .limit(limit)
        .pick(...LIVE_COLUMNS),
    )
  ).map(provedBy(LiveWordsSchema));

/** The live row of one Stripe subscription, or null when this site holds no
 * live row for it. A delivery can name a subscription of another site on a
 * shared Stripe account, or one whose row already ended. Neither owes work. */
export const getLiveRowBySubscriptionIdOrNull = async (
  subscriptionId: string,
): Promise<LiveRow | null> => {
  const [row] = await readRows(
    bookings()
      .where({
        subscriptionId: subscriptionId,
        subscriptionStatus: LIVE_STATUSES,
      })
      .limit(1)
      .pick(...LIVE_COLUMNS),
  );
  return row === undefined ? null : provedBy(LiveWordsSchema)(row);
};

/** A merge can replace this booking while Stripe answers. Refuse stale money
 * in the same batch as its ledger legs. */
export const renewalBookingGuard = (row: LiveRow): SqlStatement =>
  abortUnless(
    sql`listing_attendees (listing_id)`,
    sql`NULL`,
  )(
    bookings()
      .where({
        attendeeId: row.attendeeId,
        id: row.id,
        listingId: row.listingId,
        subscriptionId: row.subscriptionId,
      })
      .exists(),
  );

/** The stored words that a write of `status` can replace. An ended status is
 * final, so it replaces any live one. A live status needs the row to hold the
 * status that was read, so a cancel that landed first stays. */
const replaceableBy = (
  row: LiveRow,
  status: SubscriptionStatus,
): readonly SubscriptionStatus[] =>
  SUBSCRIPTION_NODE_OF[status] === "ended"
    ? LIVE_STATUSES
    : [row.subscriptionStatus];

/** Write the status Stripe reported over the status that `row` held. */
export const statusWrite = (
  row: LiveRow,
  status: SubscriptionStatus,
): SqlStatement =>
  update(tables.listing_attendees, { subscriptionStatus: status }).where({
    id: row.id,
    subscriptionStatus: replaceableBy(row, status),
  });

/** The booking rows whose subscription still charges. Such a row cannot be
 * deleted. */
const liveBookings = () =>
  bookings().where({ subscriptionStatus: CANCELLABLE_STATUSES });

/** The read for a live subscription among the bookings of these attendees. */
export const liveBookingOfAttendees = (
  attendeeIds: readonly number[],
): SqlStatement => liveBookings().where({ attendeeId: attendeeIds }).probe();

/** Why one listing cannot be deleted, or null. The read joins the caller's
 * transaction when it runs inside one. */
export type ListingCheck = (
  listingId: number,
  tx?: TxScope,
) => Promise<string | null>;

/** A listing check that refuses with `message` while `read` finds a row of
 * the listing. */
export const refusalWhileRows =
  (
    read: (listingId: number) => SqlStatement,
    message: () => string,
  ): ListingCheck =>
  async (listingId, tx) => {
    const probe = read(listingId);
    const rows =
      tx === undefined
        ? await queryAllPrimary(probe)
        : resultRows(await tx.execute(probe));
    return rows.length > 0 ? message() : null;
  };

/** The refusal while a booking of the listing has a subscription that still
 * charges. */
export const liveListingRefusal: ListingCheck = refusalWhileRows(
  (listingId) => liveBookings().where({ listingId }).probe(),
  () => t("error.subscription_live"),
);

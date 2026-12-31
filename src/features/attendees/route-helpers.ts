import type { TicketPair } from "#booking/ticket-moves.ts";
import { decryptAttendeeFields } from "#db/attendees/pii.ts";
import { firstBookingPart, rawAttendeePart } from "#db/attendees/queries.ts";
import { getPairBookings } from "#db/attendees/ticket-lines.ts";
import {
  combinePageParts,
  type PagePart,
  projectPart,
  readPart,
  readWhenPresent,
} from "#db/fill-together.ts";
import { listingWithAttendeeRawPart } from "#db/listings/attendees.ts";
import { requireListingsWithCountsByIds } from "#db/listings/records.ts";
import { runWithPrimaryReads } from "#db/primary-reads.ts";
import { verifyOrRedirect } from "#features/admin/confirmation.ts";
import { withEntityLoader } from "#features/admin/entity-handlers.ts";
import type { AuthSession } from "#features/auth/index.ts";
import { applyFlash } from "#features/http/csrf.ts";
import {
  createEntityHandler,
  entityFormById,
  type IdFormHandler,
} from "#features/http/entity.ts";
import { htmlResponse } from "#features/http/response.ts";
import {
  formGuardAt,
  formPolicyAt,
  pageGuardAt,
} from "#features/http/route-gates.ts";
import { getSearchParam } from "#features/http/url.ts";
import { byId, requiredMapValue, unique } from "#fp";
import { t } from "#i18n";
import type { PaymentRecoveryAction } from "#payment/admit-move.ts";
import { createAuthedHandler } from "#shared/app-forms.ts";
import {
  PENDING_NOTIFICATION,
  type PendingNotificationFlag,
} from "#shared/attendees/notification-flags.ts";
import type { FormParams } from "#shared/form-data.ts";
import { pairKey } from "#shared/keys.ts";
import { parseListingFields } from "#shared/listings/fields.ts";
import type { ParamsRoute, ResponseHandler } from "#shared/response-steps.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import type {
  AdminSession,
  Attendee,
  ListingFields,
  ListingWithCount,
} from "#types";
import { type AttendeeFormLine, isNoQuantityLine } from "./form-model.ts";

/**
 * True when any no-quantity line satisfies a check, judged from the live DB (not
 * the form's submitted key). Used by applyEdit to block marking a line
 * no-quantity while it still holds an assigned built site or a recorded payment.
 * With a built site, the assignment plus public /renew/ path survives behind a
 * hidden line. With a payment, a stale form key otherwise hides the booking from
 * the per-line model guard and lets the atomic edit drop the paid row.
 * One query over all the IDs.
 */
export const anyNoQuantityLineMatches = (
  attendeeId: number,
  lines: AttendeeFormLine[],
  check: (attendeeId: number, listingIds: number[]) => Promise<boolean>,
): Promise<boolean> => {
  const listingIds = lines.filter(isNoQuantityLine).map((l) => l.listingId);
  return listingIds.length > 0
    ? check(attendeeId, listingIds)
    : Promise.resolve(false);
};

export type AttendeeWithListing = {
  attendee: Attendee;
  listing: ListingWithCount;
};

/** The owed-email flag a hand-added attendee starts with. It is up (orange)
 * when a booked line's listing collects an email, because the add never
 * sends the email itself — a Re-send notification clears it. Webhooks are
 * never owed for a hand-added attendee. */
export const emailPendingForAdminLines = (
  lines: readonly { fields: ListingFields | undefined; isBooked: boolean }[],
): PendingNotificationFlag =>
  lines.some(
    (line) =>
      line.isBooked &&
      line.fields !== undefined &&
      parseListingFields(line.fields).includes("email"),
  )
    ? PENDING_NOTIFICATION.admin
    : PENDING_NOTIFICATION.none;

/** Decrypt each raw row and resolve its listing, as notification entries. */
export const attendeeListingEntries = async (
  rows: Attendee[],
  pk: CryptoKey,
): Promise<AttendeeWithListing[]> => {
  const [attendees, listings] = await Promise.all([
    Promise.all(rows.map((row) => decryptAttendeeFields(row, pk))),
    requireListingsWithCountsByIds(unique(rows.map((row) => row.listing_id))),
  ]);
  const listingsById = byId(listings);
  return attendees.map((attendee) => ({
    attendee,
    listing: requiredMapValue(listingsById, attendee.listing_id),
  }));
};

/** Loads one person's booking on one listing, or null when they hold none. */
type ListingAttendeeLoader = (
  listingId: number,
  attendeeId: number,
) => Promise<AttendeeWithListing | null>;

/** Load one attendee's booking line for a listing as a batchable page part. */
export const attendeeForListingPart = (
  listingId: number,
  attendeeId: number,
): PagePart<AttendeeWithListing | null> =>
  projectPart(
    listingWithAttendeeRawPart(listingId, attendeeId),
    async (raw) => {
      if (raw === null) return null;
      const [firstRow] = raw.attendeeRows;
      if (firstRow === undefined) return null;
      // The row exists, so its decrypt always answers — the null-tolerant helper
      // is for the batch reads that can hold no row.
      const attendee = await decryptAttendeeFields(
        firstRow,
        await requireRequestPrivateKey(),
      );
      return { attendee, listing: raw.listing };
    },
  );

/** Load the attendee's booking line for one listing. An attendee with no
 * booking on the listing reads as null — the route then answers 404. */
export const loadAttendeeForListing: ListingAttendeeLoader = (
  listingId,
  attendeeId,
) => readPart(attendeeForListingPart(listingId, attendeeId));

/** Load the person's whole booking on one listing. Several lines can share
 * the pair: two parents, two dates. A check-in moves the whole booking, so
 * the page and the POST read the counts the write moves. */
export const loadAttendeeBooking: ListingAttendeeLoader = async (
  listingId,
  attendeeId,
) => {
  const loaded = await loadAttendeeForListing(listingId, attendeeId);
  if (loaded === null) return null;
  const bookings = await getPairBookings([{ attendeeId, listingId }]);
  const booking = requiredMapValue(bookings, pairKey(attendeeId, listingId));
  return { ...loaded, attendee: { ...loaded.attendee, ...booking } };
};

export const withAttendee = withEntityLoader(loadAttendeeForListing);

export const withAttendeeBooking = withEntityLoader(loadAttendeeBooking);

/** One attendee-scoped action needs no booking to remain reachable. */
type AttendeeActionData = { attendee: Attendee };

export type AttendeeWithBooking = AttendeeActionData & {
  activeBooking: boolean;
  listingId: number;
};

type ActionPart<Data> = (id: number) => PagePart<Data | null>;

export const customerPart: ActionPart<AttendeeActionData> = (id) =>
  projectPart(rawAttendeePart(id), async (row) => {
    if (!row) return null;
    const attendee = await decryptAttendeeFields(
      row,
      await requireRequestPrivateKey(),
    );
    return { attendee };
  });

/** A partial edit must keep the latest values for fields it omits. */
export const loadCurrentCustomerOrNull = (id: number) =>
  runWithPrimaryReads(() => readPart(customerPart(id)));

const bookedCustomerPart: ActionPart<AttendeeWithBooking> = (id) =>
  combinePageParts(
    { booking: firstBookingPart(id), customer: customerPart(id) },
    ({ customer, booking }) =>
      customer && booking
        ? {
            activeBooking: booking.active,
            attendee: customer.attendee,
            listingId: booking.listingId,
          }
        : null,
  );

export type ListingRouteParams = { id: number };

/** The canonical URL of an attendee-scoped action (confirm page + POST). */
export const attendeeActionUrl = <Action extends string>(
  attendeeId: number,
  action: Action,
): string => `/admin/attendees/${attendeeId}/${action}`;

/** The action URL with the caller's return_url threaded on. Bouncing back to
 *  the confirm page then keeps its "return here when done" link and hidden
 *  field for a corrected retry. Empty return_url yields the plain action URL. */
export const attendeeActionUrlWithReturn = (
  attendeeId: number,
  action: string,
  returnUrl: string,
): string =>
  `${attendeeActionUrl(attendeeId, action)}${
    returnUrl ? `?return_url=${encodeURIComponent(returnUrl)}` : ""
  }`;

type AttendeeActionRenderer<Data> = (
  data: Data,
  session: AdminSession,
  returnUrl?: string,
  error?: string,
) => string | Promise<string>;

type AttendeeActionPage<Data> = {
  /** A refusal renders its explanation but never leaves an enabled form. */
  readonly reason: string | null;
  readonly render: AttendeeActionRenderer<Data>;
};

type AttendeeActionPagePreparation<Data, Extra> = (
  data: Data,
  extra: Extra,
) => AttendeeActionPage<Data> | Promise<AttendeeActionPage<Data>>;

type AttendeeActionRoute = ParamsRoute<AttendeeIdRouteParams>;

type ConfirmationPage<Data> = <Extra>(
  pattern: string,
  details: (id: number) => PagePart<Extra>,
  prepare: AttendeeActionPagePreparation<Data, Extra>,
) => AttendeeActionRoute;

type AttendeeActionDefinition<
  Data extends AttendeeActionData,
  Action extends string,
> = {
  /** A rendered action has a reachable target exactly when its scope exists. */
  isAvailable: (hasBooking: boolean) => boolean;
  load: (attendeeId: number) => Promise<Data | null>;
  /** The action's declared route gives both gates, so the audience is written
   * once, in the admin surface. */
  page: ConfirmationPage<Data>;
  verified: (
    pattern: string,
    actionLabel: string | undefined,
    handler: ResponseHandler<[data: Data, form: FormParams]>,
  ) => AttendeeActionRoute;
  url: (attendeeId: number) => string;
  readonly action: Action;
};

/** GET adds the page details to the same customer scope that POST checks again. */
const confirmationPage =
  <Data>(customer: ActionPart<Data>): ConfirmationPage<Data> =>
  (pattern, details, prepare) => {
    const load = async ({ attendeeId }: AttendeeIdRouteParams) => {
      const loaded = await readWhenPresent(customer(attendeeId), {
        extra: details(attendeeId),
      });
      return loaded === null
        ? null
        : { data: loaded.primary, extra: loaded.extra };
    };
    return createEntityHandler(load)(pageGuardAt(pattern))(
      async ({ data, extra }, session, request) => {
        const returnUrl = getSearchParam(request, "return_url");
        const page = await prepare(data, extra);
        const error = page.reason ?? applyFlash(request).error;
        return htmlResponse(
          await page.render(data, session, returnUrl, error),
          page.reason === null ? 200 : 400,
        );
      },
    );
  };

/** Keep link visibility, the confirmation and the write on the same scope. */
const scopedAction =
  <Data extends AttendeeActionData>(
    scope: "attendee" | "booking",
    customer: ActionPart<Data>,
  ) =>
  <Action extends string>(
    action: Action,
  ): AttendeeActionDefinition<Data, Action> => {
    const load = (id: number) => readPart(customer(id));
    const actionHandler = createEntityHandler<AttendeeIdRouteParams, Data>(
      ({ attendeeId }) => load(attendeeId),
    );
    return {
      action,
      isAvailable: (hasBooking) => scope === "attendee" || hasBooking,
      load,
      page: confirmationPage(customer),
      url: (attendeeId) => attendeeActionUrl(attendeeId, action),
      verified: (pattern, actionLabel, handler) =>
        actionHandler(formGuardAt(pattern))((data, _session, form) => {
          const error = verifyOrRedirect(
            form,
            data.attendee.name,
            attendeeActionUrlWithReturn(
              data.attendee.id,
              action,
              form.getString("returnUrl"),
            ),
            t("attendees.name_label"),
            actionLabel,
          );
          if (error) return error;
          return handler(data, form);
        }),
    };
  };

const attendeeAction = scopedAction("attendee", customerPart);
const bookingAction = scopedAction("booking", bookedCustomerPart);

/** Keep each action's map key and real route segment identical. */
const defineAttendeeActions = <
  const Actions extends Record<string, { readonly action: string }>,
>(
  actions: Actions & {
    [Action in keyof Actions]: {
      readonly action: Extract<Action, string>;
    };
  },
): Actions => actions;

/** The complete action schema. Adding an action means choosing its scope
 * once. Its route loader and page visibility then share that decision. */
export const attendeeActions = defineAttendeeActions({
  delete: attendeeAction("delete"),
  "delete-hidden-answers": attendeeAction("delete-hidden-answers"),
  "payment-review": attendeeAction("payment-review"),
  "refresh-payment": attendeeAction("refresh-payment"),
  refund: bookingAction("refund"),
  "resend-notification": bookingAction("resend-notification"),
  "send-text": bookingAction("send-text"),
});

export const paymentRecoveryAction = (
  action: PaymentRecoveryAction,
): (typeof attendeeActions)[PaymentRecoveryAction] => attendeeActions[action];

type AttendeeIdRouteParams = { attendeeId: number };

/** A POST route scoped to one attendee, with no listing load. Shared by the
 * note and logistics POSTs. The gate comes from the route the handler
 * serves. */
export const attendeeFormPost =
  (pattern: string, handle: IdFormHandler) =>
  (request: Request, params: AttendeeIdRouteParams): Promise<Response> =>
    entityFormById(pattern, handle)(request, { id: params.attendeeId });

type AttendeeFormAction = ResponseHandler<
  [
    data: AttendeeWithListing,
    session: AuthSession,
    form: FormParams,
    listingId: number,
    attendeeId: number,
  ]
>;

/** Create an attendee form handler with typed IDs. The `load` argument picks
 * the context: the line loader for row-scoped actions. The booking loader
 * serves the check-in actions that move the whole (person, listing) booking.
 * The gate comes from the route the handler serves. */
const attendeeFormActionLoading =
  (
    load: (
      listingId: number,
      attendeeId: number,
    ) => Promise<AttendeeWithListing | null>,
  ) =>
  (
    pattern: string,
    handler: AttendeeFormAction,
  ): ((request: Request, params: TicketPair) => Promise<Response>) =>
    createAuthedHandler<TicketPair, AttendeeWithListing>({
      auth: formPolicyAt(pattern),
      handle: ({ context, form, params, session }) =>
        handler(context, session, form, params.listingId, params.attendeeId),
      loadContext: ({ listingId, attendeeId }) => load(listingId, attendeeId),
    });

export const attendeeFormAction = attendeeFormActionLoading(
  loadAttendeeForListing,
);

/** Create a check-in form handler: its context is the person's whole booking
 * on the listing, ticket counts summed across every row the pair holds. */
export const attendeeBookingFormAction =
  attendeeFormActionLoading(loadAttendeeBooking);

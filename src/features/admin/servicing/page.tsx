import { BUSINESS_COST } from "#accounting/accounts.ts";
import { quantityFieldName } from "#booking/tree.ts";
import type { ServicingCostRecord } from "#db/attendees/service-cost-legs.ts";
import type {
  ServicingBookingSummary,
  ServicingEvent,
  ServicingEventSummary,
} from "#db/attendees/servicing.ts";
import { settingsRead } from "#db/settings/read.ts";
import {
  fieldById,
  filter,
  identity,
  map,
  mapById,
  requiredMapValue,
} from "#fp";
import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import type { AuthSession } from "#routes/auth.ts";
import { navActiveOf } from "#shared/admin-surface/faces.ts";
import { formatCurrency, toMajorUnits } from "#shared/currency.ts";
import { type Field, requireChoiceOptions } from "#shared/forms/field.ts";
import { renderFields } from "#shared/forms/rendering.tsx";
import {
  businessCostLedgerHref,
  listingLedgerHref,
} from "#shared/ledger-links.ts";
import { requireValue } from "#shared/required-value.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { utcToLocalInput } from "#shared/timezone.ts";
import {
  AdminPage,
  renderAdminPageSpec,
} from "#templates/admin/admin-page-spec.tsx";
import {
  ServicingEventEditLink,
  servicingEventDateLabel,
} from "#templates/admin/servicing-events.tsx";
import { SubmitButton } from "#templates/components/actions.tsx";
import { AdminFieldset } from "#templates/components/admin-fieldset.tsx";
import {
  AdminPostForm,
  AdminSaveForm,
} from "#templates/components/admin-form.tsx";
import { PriceInput } from "#templates/components/price-input.tsx";
import { renderTable } from "#templates/components/table.tsx";
import {
  dateLabelColumn,
  translatedTableColumn,
} from "#templates/components/translated-table-column.ts";
import { isOwnerRole, type ListingWithCount } from "#types";
import { buildServicingFieldSchema } from "./form-model.ts";

const SERVICING_FORM_ID = "servicing-form";

/** The costs already recorded against this hold. Named so a screenshot can be
 * pointed at the costs alone, without the form that records them. */
const SERVICING_COSTS_ID = "servicing-costs";

export type ServicingPrefill = {
  quantities: Map<number, number>;
  startDate: string;
};

const emptyServicingPrefill = (): ServicingPrefill => ({
  quantities: new Map(),
  startDate: "",
});

export const activeServicingListings = (
  listings: ListingWithCount[],
): ListingWithCount[] =>
  filter((listing: ListingWithCount) => listing.active)(listings);

const heldListingIds = (event: ServicingEvent): Set<number> =>
  new Set(event.bookings.map((booking) => booking.listingId));

/** Keep inactive listings while an event still holds them, and report holds
 * whose listing row is deleted. */
export const listingsForServicingEdit = (
  allListings: ListingWithCount[],
  event: ServicingEvent,
): { deletedHolds: number[]; listings: ListingWithCount[] } => {
  const listingById = mapById(identity<ListingWithCount>)(allListings);
  const heldIds = heldListingIds(event);
  const inactiveHolds = filter(
    (listing: ListingWithCount) => !listing.active && heldIds.has(listing.id),
  )(allListings);
  return {
    deletedHolds: filter((id: number) => !listingById.has(id))([...heldIds]),
    listings: [...activeServicingListings(allListings), ...inactiveHolds],
  };
};

const firstBookingDate = (
  event: ServicingEvent | null,
  prefill: ServicingPrefill,
): string =>
  event?.bookings.find((booking) => booking.date)?.date ??
  event?.date ??
  prefill.startDate;

const firstBookingDuration = (event: ServicingEvent | null): number =>
  event?.bookings.find((booking) => booking.durationDays)?.durationDays ?? 1;

const listingFormQuantities = (
  listings: ListingWithCount[],
  event: ServicingEvent | null,
  quantities: Map<number, number>,
): Map<number, number> =>
  new Map([
    ...map((listing: ListingWithCount) => [listing.id, 0] as const)(listings),
    ...quantities,
    ...map(
      (booking: ServicingEvent["bookings"][number]) =>
        [
          booking.listingId,
          requireValue(booking.quantity, "Servicing booking has a quantity"),
        ] as const,
    )(event?.bookings ?? []),
  ]);

const servicingListingsTable = defineTable<
  ListingWithCount,
  ReadonlyMap<number, number>
>([
  translatedTableColumn("servicing.column.listing", (listing) => (
    <>
      {listing.name}
      {listing.active ? "" : <em> {t("servicing.inactive")}</em>}
    </>
  )),
  translatedTableColumn("servicing.column.quantity", (listing, quantities) => (
    <input
      min="0"
      name={quantityFieldName(listing.id)}
      type="number"
      value={String(requiredMapValue(quantities, listing.id))}
    />
  )),
]);

const heldListingsForCost = (
  listings: ListingWithCount[],
  event: ServicingEvent,
): ListingWithCount[] => {
  const heldIds = heldListingIds(event);
  return filter((listing: ListingWithCount) => heldIds.has(listing.id))(
    listings,
  );
};

const costFields = (
  listings: ListingWithCount[],
  event: ServicingEvent,
): Field[] => {
  const heldOptions = map((listing: ListingWithCount) => ({
    label: listing.name,
    value: String(listing.id),
  }))(heldListingsForCost(listings, event));
  return [
    {
      label: t("servicing.field.note"),
      name: "memo",
      type: "text",
    },
    {
      label: t("servicing.field.listing"),
      name: "targetListingId",
      options: requireChoiceOptions(t("servicing.field.listing"), [
        ...heldOptions,
        { label: t("servicing.other_business_cost"), value: BUSINESS_COST },
      ]),
      type: "select",
    },
  ];
};

type ServicingCostTableContext = {
  eventId: number;
  listingNames: ReadonlyMap<number, string>;
  session: AuthSession;
};

const costListingDisplay = (
  cost: ServicingCostRecord,
  context: ServicingCostTableContext,
): { ledgerHref: string | null; name: string } => {
  if (cost.listingId === null) {
    return {
      ledgerHref: isOwnerRole(context.session.adminLevel)
        ? businessCostLedgerHref(context.eventId)
        : null,
      name: t("servicing.other_business_cost"),
    };
  }
  const listingName = context.listingNames.get(cost.listingId);
  return {
    ledgerHref:
      isOwnerRole(context.session.adminLevel) && listingName !== undefined
        ? listingLedgerHref(cost.listingId)
        : null,
    name: listingName ?? t("servicing.deleted_listing"),
  };
};

const servicingCostsTable = defineTable<
  ServicingCostRecord,
  ServicingCostTableContext
>([
  translatedTableColumn("servicing.column.listing", (cost, context) => {
    const listing = costListingDisplay(cost, context);
    return listing.ledgerHref === null ? (
      listing.name
    ) : (
      <a href={listing.ledgerHref}>{listing.name}</a>
    );
  }),
  dateLabelColumn("servicing.column.date", (cost) =>
    utcToLocalInput(cost.date, settingsRead.timezone),
  ),
  translatedTableColumn(
    "servicing.column.amount",
    (cost) => formatCurrency(cost.amount),
    { class: "amount" },
  ),
  translatedTableColumn("servicing.column.note", (cost) => cost.memo),
  translatedTableColumn("servicing.column.actions", (cost, context) => {
    const { ledgerHref } = costListingDisplay(cost, context);
    return (
      <>
        <AdminPostForm
          action={`/admin/servicing/${context.eventId}/cost/${cost.id}`}
          layout="inline"
        >
          <input
            name="costRevision"
            type="hidden"
            value={String(cost.revision)}
          />
          <PriceInput name="amount" value={toMajorUnits(cost.amount)} />
          <SubmitButton icon="save">{t("servicing.action.edit")}</SubmitButton>
        </AdminPostForm>
        {ledgerHref !== null && (
          <a href={ledgerHref}>{t("servicing.action.view_money_history")}</a>
        )}
      </>
    );
  }),
]);

const servicingEventsTable = defineTable<
  ServicingEventSummary,
  ReadonlyMap<number, string>
>([
  translatedTableColumn("servicing.column.name", (event) => (
    <ServicingEventEditLink event={event} />
  )),
  translatedTableColumn("servicing.column.date", (event) =>
    servicingEventDateLabel(event.date),
  ),
  translatedTableColumn("servicing.column.listings", (event, listingNames) =>
    event.bookings.length === 0
      ? t("servicing.other_business_cost")
      : map(
          (booking: ServicingBookingSummary) =>
            listingNames.get(booking.listingId) ??
            t("servicing.deleted_listing"),
        )(event.bookings).join(", "),
  ),
  translatedTableColumn(
    "servicing.column.quantity",
    (event) => event.totalQuantity,
  ),
]);

export const renderServicingPage = ({
  costListingNames = new Map(),
  costs = [],
  deletedHolds = [],
  event,
  listings,
  prefill = emptyServicingPrefill(),
  session,
}: {
  costListingNames?: Map<number, string>;
  costs?: ServicingCostRecord[];
  deletedHolds?: number[];
  event: ServicingEvent | null;
  listings: ListingWithCount[];
  prefill?: ServicingPrefill;
  session: AuthSession;
}): string => {
  const title = event?.name ?? t("servicing.new_title");
  const action = event
    ? `/admin/servicing/${event.id}`
    : "/admin/servicing/new";
  return String(
    <AdminPage
      active={navActiveOf(event ? "servicingEdit" : "servicingNew")}
      session={session}
      title={title}
    >
      <h1>{title}</h1>
      {deletedHolds.length > 0 && (
        <p class="warning">
          {t("servicing.deleted_holds_warning", { count: deletedHolds.length })}
        </p>
      )}
      <AdminPostForm action={action} id={SERVICING_FORM_ID} layout="sections">
        <AdminFieldset legend={t("servicing.details_heading")}>
          <Raw
            html={renderFields(buildServicingFieldSchema(), {
              dayCount: firstBookingDuration(event),
              name: event?.name ?? "",
              startDate: firstBookingDate(event, prefill),
            })}
          />
        </AdminFieldset>
        <AdminFieldset legend={t("servicing.column.listings")}>
          <p>{t("servicing.listings_hint")}</p>
          {renderTable(servicingListingsTable, listings, {
            context: listingFormQuantities(listings, event, prefill.quantities),
            empty: t("servicing.no_listings"),
          })}
        </AdminFieldset>
        <SubmitButton icon={event ? "save" : "plus"}>
          {t(
            event
              ? "servicing.action.save_event"
              : "servicing.action.create_event",
          )}
        </SubmitButton>
      </AdminPostForm>
      {event && (
        <>
          <AdminSaveForm
            action={`/admin/servicing/${event.id}/duplicate`}
            layout="inline"
            submitIcon="rotate-ccw"
            submitLabel={t("servicing.action.duplicate")}
          />
          <AdminSaveForm
            action={`/admin/servicing/${event.id}/delete`}
            layout="inline"
            submitClass="danger"
            submitIcon="trash-2"
            submitLabel={t("servicing.action.delete_event")}
          />
          <AdminPostForm
            action={`/admin/servicing/${event.id}`}
            legend={t("servicing.money_out")}
          >
            <p>{t("servicing.money_out_intro")}</p>
            <input
              name="costIdempotencyKey"
              type="hidden"
              value={crypto.randomUUID()}
            />
            <label>
              {t("servicing.field.amount")}
              <PriceInput name="amount" />
            </label>
            <Raw html={renderFields(costFields(listings, event))} />
            <SubmitButton icon="plus">
              {t("servicing.action.record_cost")}
            </SubmitButton>
          </AdminPostForm>
          {costs.length > 0 && (
            <section id={SERVICING_COSTS_ID}>
              <h2>{t("servicing.recorded_costs")}</h2>
              {renderTable(servicingCostsTable, costs, {
                context: {
                  eventId: event.id,
                  listingNames: costListingNames,
                  session,
                },
              })}
            </section>
          )}
        </>
      )}
    </AdminPage>,
  );
};

export const renderServicingList = (
  session: AuthSession,
  events: ServicingEventSummary[],
  listings: ListingWithCount[],
): string =>
  renderAdminPageSpec({
    body: renderTable(servicingEventsTable, events, {
      context: fieldById("name")(listings),
      empty: t("servicing.empty"),
      rowAttrs: () => ({
        class: "servicing-event",
        "data-servicing": "true",
      }),
    }),
    guide: true,
    route: "servicing",
    session,
    title: t("servicing.title"),
  });

import { BUSINESS_COST } from "#accounting/accounts.ts";
import { quantityFieldName } from "#booking/tree.ts";
import type { ServicingCostRecord } from "#db/attendees/service-cost-legs.ts";
import type {
  ServicingBookingSummary,
  ServicingEvent,
  ServicingEventSummary,
} from "#db/attendees/servicing.ts";
import { servicingStateRevision } from "#db/attendees/servicing-rules.ts";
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
import { type Child, Raw } from "#jsx/jsx-runtime.ts";
import type { AuthSession } from "#routes/auth.ts";
import { navActiveOf } from "#shared/admin-surface/faces.ts";
import { formatCurrency, toMajorUnits } from "#shared/currency.ts";
import { renderFields } from "#shared/forms/rendering.tsx";
import { getSavedFormData } from "#shared/forms/saved-data.ts";
import {
  businessCostLedgerHref,
  listingLedgerHref,
} from "#shared/ledger-links.ts";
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
import {
  costAmountAriaLabel,
  costFields,
  emptyServicingPrefill,
  eventFormFieldValues,
  eventFormQuantities,
  formatCurrentHoldsSummary,
  heldListingsForCost,
  SERVICING_COST_FORM_ID,
  SERVICING_COSTS_ID,
  SERVICING_FORM_ID,
  SERVICING_FORM_KIND_FIELD,
  SERVICING_REVISION_FIELD,
  type ServicingPrefill,
  savedCostDraft,
  savedEventDraft,
  servicingCostRowId,
} from "./draft.ts";
import { buildServicingFieldSchema } from "./form-model.ts";

export const activeServicingListings = (
  listings: ListingWithCount[],
): ListingWithCount[] =>
  filter((listing: ListingWithCount) => listing.active)(listings);

/** Keep inactive listings while an event still holds them, and report holds
 * whose listing row is deleted. */
export const listingsForServicingEdit = (
  allListings: ListingWithCount[],
  event: ServicingEvent,
): { deletedHolds: number[]; listings: ListingWithCount[] } => {
  const listingById = mapById(identity<ListingWithCount>)(allListings);
  const heldIds = new Set(event.bookings.map((booking) => booking.listingId));
  const inactiveHolds = filter(
    (listing: ListingWithCount) => !listing.active && heldIds.has(listing.id),
  )(allListings);
  return {
    deletedHolds: filter((id: number) => !listingById.has(id))([...heldIds]),
    listings: [...activeServicingListings(allListings), ...inactiveHolds],
  };
};

const servicingListingsTable = defineTable<
  ListingWithCount,
  ReadonlyMap<number, string>
>([
  translatedTableColumn("servicing.column.listing", (listing) => (
    <>
      {listing.name}
      {listing.listingType === "daily" && (
        <>
          {" "}
          <span class="muted">{t("servicing.daily_requires_date")}</span>
        </>
      )}
      {listing.active ? "" : <em> {t("servicing.inactive")}</em>}
    </>
  )),
  translatedTableColumn("servicing.column.quantity", (listing, quantities) => (
    <input
      aria-label={t("servicing.field.quantity_for", { listing: listing.name })}
      min="0"
      name={quantityFieldName(listing.id)}
      type="number"
      value={requiredMapValue(quantities, listing.id)}
    />
  )),
]);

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

const CostRowForm = ({
  action,
  children,
  revision,
}: {
  action: string;
  children?: Child;
  revision: number;
}) => (
  <AdminPostForm action={action} layout="inline">
    <input name="costRevision" type="hidden" value={String(revision)} />
    {children}
  </AdminPostForm>
);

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
    const { ledgerHref, name } = costListingDisplay(cost, context);
    const costPath = `/admin/servicing/${context.eventId}/cost/${cost.id}`;
    return (
      <>
        {cost.amount === 0 ? (
          <span class="muted">{t("servicing.cost_reversed_badge")}</span>
        ) : (
          <>
            <CostRowForm action={costPath} revision={cost.revision}>
              <PriceInput
                ariaLabel={costAmountAriaLabel(name, cost.memo)}
                name="amount"
                value={toMajorUnits(cost.amount)}
              />
              <SubmitButton icon="save">
                {t("servicing.action.save_amount")}
              </SubmitButton>
            </CostRowForm>
            <CostRowForm
              action={`${costPath}/reverse`}
              revision={cost.revision}
            >
              <SubmitButton class="danger" icon="rotate-ccw">
                {t("servicing.action.reverse_cost")}
              </SubmitButton>
            </CostRowForm>
          </>
        )}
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
      ? t("servicing.no_places_held")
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

const ServicingEditExtras = ({
  costDraft,
  costListingNames,
  costs,
  event,
  heldForCost,
  session,
}: {
  costDraft: ReturnType<typeof savedCostDraft>;
  costListingNames: Map<number, string>;
  costs: ServicingCostRecord[];
  event: ServicingEvent;
  heldForCost: ListingWithCount[];
  session: AuthSession;
}) => (
  <>
    <AdminSaveForm
      action={`/admin/servicing/${event.id}/duplicate`}
      layout="inline"
      submitIcon="rotate-ccw"
      submitLabel={t("servicing.action.duplicate")}
    />
    <AdminPostForm
      action={`/admin/servicing/${event.id}`}
      id={SERVICING_COST_FORM_ID}
      legend={t("servicing.money_out")}
    >
      <p>{t("servicing.money_out_intro")}</p>
      <input name={SERVICING_FORM_KIND_FIELD} type="hidden" value="cost" />
      <input
        name="costIdempotencyKey"
        type="hidden"
        value={crypto.randomUUID()}
      />
      {heldForCost.length === 0 && (
        <>
          <input name="targetListingId" type="hidden" value={BUSINESS_COST} />
          <p>
            <strong>{t("servicing.field.charge_to")}:</strong>{" "}
            {t("servicing.other_business_cost")}
          </p>
        </>
      )}
      <label>
        {t("servicing.field.amount")}
        <PriceInput
          name="amount"
          {...(costDraft?.amount ? { value: costDraft.amount } : {})}
        />
      </label>
      <Raw
        html={renderFields(costFields(heldForCost), {
          memo: costDraft?.memo ?? "",
          targetListingId: costDraft?.targetListingId ?? "",
        })}
      />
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
          rowAttrs: (cost) => ({ id: servicingCostRowId(cost.id) }),
        })}
      </section>
    )}
    <section>
      <p class="muted">{t("servicing.delete_hint")}</p>
      <AdminSaveForm
        action={`/admin/servicing/${event.id}/delete`}
        layout="inline"
        submitClass="danger"
        submitIcon="trash-2"
        submitLabel={t("servicing.action.delete_event")}
      />
    </section>
  </>
);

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
  const savedForm = getSavedFormData();
  const eventDraft = savedEventDraft(savedForm);
  const listingNames = fieldById("name")(listings);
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
      {event && eventDraft !== null && (
        <p class="warning">
          {t("servicing.saved_state_notice", {
            holds: formatCurrentHoldsSummary(event, listingNames),
          })}
        </p>
      )}
      <AdminPostForm action={action} id={SERVICING_FORM_ID} layout="sections">
        <input name={SERVICING_FORM_KIND_FIELD} type="hidden" value="event" />
        {event && (
          <input
            name={SERVICING_REVISION_FIELD}
            type="hidden"
            value={servicingStateRevision(event)}
          />
        )}
        <AdminFieldset legend={t("servicing.details_heading")}>
          <Raw
            html={renderFields(
              buildServicingFieldSchema(),
              eventFormFieldValues(event, prefill, eventDraft),
            )}
          />
        </AdminFieldset>
        <AdminFieldset legend={t("servicing.column.listings")}>
          <p>{t("servicing.listings_hint")}</p>
          {renderTable(servicingListingsTable, listings, {
            context: eventFormQuantities(
              listings,
              event,
              prefill.quantities,
              eventDraft,
            ),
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
        <ServicingEditExtras
          costDraft={savedCostDraft(savedForm)}
          costListingNames={costListingNames}
          costs={costs}
          event={event}
          heldForCost={heldListingsForCost(listings, event)}
          session={session}
        />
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

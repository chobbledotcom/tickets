import { BUSINESS_COST } from "#accounting/accounts.ts";
import { quantityFieldName } from "#booking/tree.ts";
import type { ServicingCostRecord } from "#db/attendees/service-cost-legs.ts";
import type {
  ServicingBookingSummary,
  ServicingEvent,
  ServicingEventSummary,
} from "#db/attendees/servicing.ts";
import { servicingStateRevision } from "#db/attendees/servicing-rules.ts";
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
import { hiddenInputs } from "#shared/forms/hidden-inputs.tsx";
import { renderFields } from "#shared/forms/rendering.tsx";
import { getSavedFormData } from "#shared/forms/saved-data.ts";
import {
  HOLD_LISTING_ATTR,
  HOLD_LISTING_TYPE_DAILY,
  HOLD_TYPE_ATTR,
} from "#shared/servicing-hold-preview.ts";
import { defineTable } from "#shared/tables/definition.ts";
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
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";
import type { ListingWithCount } from "#types";
import { ServicingCosts } from "./cost-table.tsx";
import {
  costFields,
  emptyServicingPrefill,
  eventFormFieldValues,
  eventFormQuantities,
  formatCurrentHoldsSummary,
  heldListingsForCost,
  restoreServicingDraft,
  SERVICING_COST_FORM_ID,
  SERVICING_FIELDS,
  SERVICING_FORM_ID,
  SERVICING_FORM_KIND_FIELD,
  SERVICING_FORM_KINDS,
  SERVICING_REVISION_FIELD,
  type ServicingCostDraft,
  type ServicingEventDraft,
  type ServicingPrefill,
} from "./draft.ts";
import { buildServicingFieldSchema } from "./form-model.ts";
import { HoldPreview } from "./hold-preview.tsx";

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
      {listing.listingType === HOLD_LISTING_TYPE_DAILY && (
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
      {...{
        [HOLD_LISTING_ATTR]: listing.name,
        [HOLD_TYPE_ATTR]: listing.listingType,
      }}
      min="0"
      name={quantityFieldName(listing.id)}
      type="number"
      value={requiredMapValue(quantities, listing.id)}
    />
  )),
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
  costDraft: ServicingCostDraft | null;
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
      {hiddenInputs([
        [SERVICING_FORM_KIND_FIELD, SERVICING_FORM_KINDS.cost],
        [SERVICING_FIELDS.costIdempotencyKey, crypto.randomUUID()],
      ])}
      {heldForCost.length === 0 && (
        <>
          {hiddenInputs([[SERVICING_FIELDS.targetListingId, BUSINESS_COST]])}
          <p>
            <strong>{t("servicing.field.charge_to")}:</strong>{" "}
            {t("servicing.other_business_cost")}
          </p>
        </>
      )}
      <label>
        {t("servicing.field.amount")}
        <PriceInput
          name={SERVICING_FIELDS.amount}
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
    <ServicingCosts
      costs={costs}
      eventId={event.id}
      listingNames={costListingNames}
      session={session}
    />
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

const RevisionChoice = ({
  conflict,
  revision,
}: {
  conflict: boolean;
  revision: string;
}) =>
  conflict ? (
    <label>
      <input
        name={SERVICING_REVISION_FIELD}
        required
        type="checkbox"
        value={revision}
      />
      {t("servicing.action.replace_saved")}
    </label>
  ) : (
    <input name={SERVICING_REVISION_FIELD} type="hidden" value={revision} />
  );

const DraftDates = ({ draft }: { draft: ServicingEventDraft }) => (
  <>
    <p class="warning" role="alert">
      {t("servicing.review_dates")}
    </p>
    {draft.startDate !== null && (
      <AdminFieldset legend={t("servicing.draft_dates")}>
        <label>
          {t("servicing.field.start_date")}
          <input
            readonly
            type="text"
            value={draft.startDate || t("servicing.no_date")}
          />
        </label>
        {draft.dayCount !== null && (
          <label>
            {t("servicing.field.days")}
            <input readonly type="text" value={draft.dayCount} />
          </label>
        )}
      </AdminFieldset>
    )}
  </>
);

const reviewDraft = (draft: ServicingEventDraft | null, conflict: boolean) =>
  draft && conflict
    ? {
        dates: <DraftDates draft={draft} />,
        details: { ...draft, dayCount: null, startDate: null },
      }
    : { dates: null, details: draft };

export const renderServicingPage = ({
  costListingNames = new Map(),
  costs = [],
  deletedHolds = [],
  event,
  guardConflict = false,
  listings,
  prefill = emptyServicingPrefill(),
  session,
}: {
  costListingNames?: Map<number, string>;
  costs?: ServicingCostRecord[];
  deletedHolds?: number[];
  event: ServicingEvent | null;
  guardConflict?: boolean;
  listings: ListingWithCount[];
  prefill?: ServicingPrefill;
  session: AuthSession;
}): string => {
  const title = event?.name ?? t("servicing.new_title");
  const action = event
    ? `/admin/servicing/${event.id}`
    : "/admin/servicing/new";
  const revision = event ? servicingStateRevision(event) : null;
  const {
    conflict,
    cost,
    event: eventDraft,
  } = restoreServicingDraft(getSavedFormData(), revision);
  const { dates, details } = reviewDraft(eventDraft, guardConflict);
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
            date: servicingEventDateLabel(event.date) || t("servicing.no_date"),
            holds: formatCurrentHoldsSummary(
              event,
              fieldById("name")(listings),
            ),
          })}{" "}
          <a href={action}>{t("servicing.action.reload_saved")}</a>
        </p>
      )}
      {dates}
      <AdminPostForm action={action} id={SERVICING_FORM_ID} layout="sections">
        {hiddenInputs([
          [SERVICING_FORM_KIND_FIELD, SERVICING_FORM_KINDS.event],
        ])}
        <AdminFieldset legend={t("servicing.details_heading")}>
          <Raw
            html={renderFields(
              buildServicingFieldSchema(),
              eventFormFieldValues(event, prefill, details),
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
        <HoldPreview />
        {revision && (
          <RevisionChoice
            conflict={guardConflict || conflict}
            revision={revision}
          />
        )}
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
          costDraft={cost}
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

import { BUSINESS_COST } from "#accounting/accounts.ts";
import { quantityFieldName } from "#booking/tree.ts";
import type { ServicingCostRecord } from "#db/attendees/service-cost-legs.ts";
import type {
  ServicingBookingSummary,
  ServicingEvent,
  ServicingEventSummary,
} from "#db/attendees/servicing.ts";
import { servicingStateRevision } from "#db/attendees/servicing-rules.ts";
import { fieldById, map, requiredMapValue } from "#fp";
import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import type { AuthSession } from "#routes/auth.ts";
import { navActiveOf } from "#shared/admin-surface/faces.ts";
import { bookedRangeLabel } from "#shared/booking-date-labels.ts";
import { countsPerDate } from "#shared/capacity-rules.ts";
import { getFlashFormId } from "#shared/flash-context.ts";
import { hiddenInputs } from "#shared/forms/hidden-inputs.tsx";
import { renderFields } from "#shared/forms/rendering.tsx";
import {
  clearSavedFormData,
  getSavedFormData,
} from "#shared/forms/saved-data.ts";
import {
  HOLD_DAILY_ATTR,
  HOLD_LISTING_ATTR,
  HOLD_RANGE_ATTR,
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
  draftKeepsDates,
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
  serviceTimings,
} from "./draft.ts";
import { servicingDetailsForm } from "./form-model.ts";
import { HoldPreview } from "./hold-preview.tsx";

const savedHoldRange = (
  listingId: number,
  timing: ReturnType<typeof serviceTimings>,
): string | null => {
  const saved = timing.hasMixedTimings ? timing.daily.get(listingId) : null;
  return saved ? bookedRangeLabel(saved.startDate, null, saved.dayCount) : null;
};

const servicingListingsTable = defineTable<
  ListingWithCount,
  {
    quantities: ReadonlyMap<number, string>;
    timing: ReturnType<typeof serviceTimings>;
  }
>([
  translatedTableColumn("servicing.column.listing", (listing) => (
    <>
      {listing.name}
      {countsPerDate(listing.listingType) && (
        <>
          {" "}
          <span class="muted">{t("servicing.daily_requires_date")}</span>
        </>
      )}
      {listing.active ? "" : <em> {t("servicing.inactive")}</em>}
    </>
  )),
  translatedTableColumn(
    "servicing.column.quantity",
    (listing, { quantities, timing }) => (
      <input
        aria-label={t("servicing.field.quantity_for", {
          listing: listing.name,
        })}
        {...{
          [HOLD_LISTING_ATTR]: listing.name,
          [HOLD_DAILY_ATTR]: countsPerDate(listing.listingType),
          [HOLD_RANGE_ATTR]: savedHoldRange(listing.id, timing),
        }}
        min="0"
        name={quantityFieldName(listing.id)}
        type="number"
        value={requiredMapValue(quantities, listing.id)}
      />
    ),
  ),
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
      : map((booking: ServicingBookingSummary) =>
          requiredMapValue(listingNames, booking.listingId),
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

const servicePageMode = (event: ServicingEvent | null) =>
  event
    ? ({
        action: `/admin/servicing/${event.id}`,
        icon: "save",
        label: t("servicing.action.save_event"),
        revision: servicingStateRevision(event),
        route: "servicingEdit",
        title: event.name,
      } as const)
    : ({
        action: "/admin/servicing/new",
        icon: "plus",
        label: t("servicing.action.create_event"),
        revision: null,
        route: "servicingNew",
        title: t("servicing.new_title"),
      } as const);

export const renderServicingPage = ({
  costListingNames = new Map(),
  costs = [],
  event,
  guardConflict = false,
  listings,
  prefill = emptyServicingPrefill(),
  session,
}: {
  costListingNames?: Map<number, string>;
  costs?: ServicingCostRecord[];
  event: ServicingEvent | null;
  guardConflict?: boolean;
  listings: ListingWithCount[];
  prefill?: ServicingPrefill;
  session: AuthSession;
}): string => {
  const { action, icon, label, revision, route, title } =
    servicePageMode(event);
  const timing = serviceTimings(event);
  const form = getFlashFormId() ? null : getSavedFormData();
  const {
    conflict,
    cost,
    event: eventDraft,
  } = restoreServicingDraft(form, revision);
  // The other forms must not reuse fields from this draft.
  if (form) clearSavedFormData();
  const { dates, details } = reviewDraft(eventDraft, guardConflict);
  const fieldValues = eventFormFieldValues(event, prefill, details, timing);
  const quantities = eventFormQuantities(
    listings,
    event,
    prefill.quantities,
    eventDraft,
  );
  return String(
    <AdminPage active={navActiveOf(route)} session={session} title={title}>
      <h1>{title}</h1>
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
          <Raw html={servicingDetailsForm().render(fieldValues)} />
        </AdminFieldset>
        {timing.hasMixedTimings && (
          <p class="warning">
            {t(
              draftKeepsDates(timing, fieldValues)
                ? "servicing.mixed_timings_warning"
                : "servicing.mixed_timings_replacing",
            )}
          </p>
        )}
        <AdminFieldset legend={t("servicing.column.listings")}>
          <p>{t("servicing.listings_hint")}</p>
          {renderTable(servicingListingsTable, listings, {
            context: { quantities, timing },
            empty: t("servicing.no_listings"),
          })}
        </AdminFieldset>
        <HoldPreview
          draft={{
            daysValid: true,
            daysValue: String(fieldValues.dayCount),
            fields: listings.map((listing) => ({
              daily: countsPerDate(listing.listingType),
              name: listing.name,
              rawQuantity: requiredMapValue(quantities, listing.id),
              savedRange: savedHoldRange(listing.id, timing),
            })),
            mixed: timing.hasMixedTimings ? timing : null,
            startDate: fieldValues.startDate,
          }}
          timing={timing}
        />
        {revision && (
          <RevisionChoice
            conflict={conflict || (guardConflict && eventDraft !== null)}
            revision={revision}
          />
        )}
        <SubmitButton icon={icon}>{label}</SubmitButton>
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

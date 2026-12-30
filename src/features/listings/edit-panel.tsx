// effects: pure
import { map } from "#fp";
import { t } from "#i18n";
import {
  currentAdminSurface,
  ensureAdminSurface,
} from "#shared/admin-surface/context.ts";
import { Flash } from "#shared/forms/flash.tsx";
import { inferTemplate } from "#shared/listings/templates.ts";
import { RunningTotalsSection } from "#templates/admin/aggregate-owners.tsx";
import { MoneyAdjustSection } from "#templates/admin/money-adjust-section.tsx";
import { SubmitButton } from "#templates/components/actions.tsx";
import {
  AdminPostForm,
  AdminSaveForm,
} from "#templates/components/admin-form.tsx";
import {
  CheckboxForm,
  CheckboxLabel,
  StackDetails,
} from "#templates/components/aggregate-sections.tsx";
import { isStaffRole, type ListingWithCount } from "#types";
import { AssignUndatedDayCard } from "./assign-day-card.tsx";
import {
  advancedSectionHasValues,
  DurationWarning,
  listingFormState,
} from "./form-sections.tsx";
import { listingFormClassAttr, listingToFieldValues } from "./form-values.tsx";
import type { ChildCandidate, ListingEditPanelOptions } from "./types.ts";

const ChildCandidateLabel = ({
  candidate,
  checked,
}: {
  candidate: ChildCandidate;
  checked: boolean;
}) => {
  const disabled = candidate.ineligibleReason !== null;
  return (
    <CheckboxLabel
      checked={checked || undefined}
      disabled={disabled}
      label={` ${candidate.listing.name}`}
      name="childListingIds"
      value={String(candidate.listing.id)}
    >
      {candidate.ineligibleReason !== null && (
        <span class="muted small">
          {"\u2014"} {candidate.ineligibleReason}
        </span>
      )}
    </CheckboxLabel>
  );
};

const ListingChildrenSection = ({
  listingId,
  candidates,
  childIds,
  offeredUnder,
}: {
  listingId: number;
  candidates: ChildCandidate[];
  childIds: ReadonlySet<number>;
  offeredUnder: ListingWithCount[];
}) => (
  <StackDetails
    className="listing-advanced listing-children"
    open
    summary={t("listings_table.advanced_settings")}
  >
    <h2>{t("listings_table.children_legend")}</h2>
    <p>{t("listings_table.children_help")}</p>
    {offeredUnder.length > 0 && (
      <p>
        {t("listings_table.children_offered_under", {
          names: offeredUnder.map((parent) => parent.name).join(", "),
        })}
      </p>
    )}
    {candidates.length === 0 ? (
      <p>
        <em>{t("listings_table.children_none")}</em>
      </p>
    ) : (
      <CheckboxForm
        action={`/admin/listing/${listingId}/children`}
        legend={t("listings_table.children_legend")}
        submitLabel={t("listings_table.children_save")}
      >
        {map((candidate: ChildCandidate) => (
          <ChildCandidateLabel
            candidate={candidate}
            checked={childIds.has(candidate.listing.id)}
          />
        ))(candidates)}
      </CheckboxForm>
    )}
  </StackDetails>
);

const renderListingEditPanel = ({
  listing,
  groups,
  categories = [],
  session,
  error,
  aggregateRecalculation,
  parents,
  selectedCategoryIds = [],
  selectedGroupIds = [],
  assignUndatedDay,
}: ListingEditPanelOptions): JSX.Element => {
  const offeredUnder = parents?.offeredUnder ?? [];
  const childOfNames =
    offeredUnder.length > 0
      ? offeredUnder.map((parent) => parent.name).join(", ")
      : null;
  const { builder: builderEnabled, storage: storageEnabled } =
    currentAdminSurface();
  const durationWarning = String(<DurationWarning listing={listing} />);
  const template = inferTemplate(listing);
  const showFinancials = isStaffRole(session.adminLevel);
  const form = listingFormState(
    session,
    groups,
    selectedGroupIds,
    template,
    { includeSlug: true },
    categories,
    selectedCategoryIds,
  );
  return (
    <>
      <Flash error={error} />
      {childOfNames !== null && (
        <p class="notice listing-child-banner">
          {t("listings_table.child_banner", { names: childOfNames })}
        </p>
      )}
      <AdminPostForm
        action={`/admin/listing/${listing.id}/edit`}
        {...listingFormClassAttr(template, form.defaults)}
        enctype="multipart/form-data"
        id="listing-edit-form"
        layout="sections"
      >
        {assignUndatedDay && (
          <AssignUndatedDayCard card={assignUndatedDay.card} />
        )}
        {form.formSections({
          advancedOpen:
            advancedSectionHasValues(listing, builderEnabled) || !!error,
          childOfNote:
            childOfNames !== null
              ? t("listings_table.child_field_inherited")
              : "",
          customiseOpen: !!error,
          dayPricesListing: listing,
          durationWarning,
          useDefaultsChecked: listing.useDefaults,
          // On the switch page the form carries the organiser's submitted
          // values, so the confirm save still submits the switch it started
          // from. The stored row answers the type radio "Standard".
          values: assignUndatedDay
            ? {
                ...listingToFieldValues(listing),
                ...assignUndatedDay.submittedValues,
              }
            : listingToFieldValues(listing),
        })}
        {showFinancials && (
          <RunningTotalsSection
            owner="listing"
            record={listing}
            snapshot={aggregateRecalculation}
            values={{
              bookedQuantity: listing.attendeeCount,
              ticketsCount: listing.ticketsCount,
            }}
          />
        )}
        <SubmitButton icon="save" id="listing-edit-submit">
          {t("common.save_changes")}
        </SubmitButton>
      </AdminPostForm>
      {showFinancials && (
        <MoneyAdjustSection
          currentValue={listing.income}
          destination="listingIncome"
          id={listing.id}
        />
      )}
      {storageEnabled && listing.attachmentName && (
        <div class="attachment-info">
          <p>
            {t("listings_table.current_attachment", {
              name: listing.attachmentName,
            })}
          </p>
          <AdminSaveForm
            action={`/admin/listing/${listing.id}/attachment/delete`}
            layout="inline"
            submitClass="secondary"
            submitIcon="trash-2"
            submitLabel={t("listings_table.remove_attachment")}
          />
        </div>
      )}
      {parents && (
        <ListingChildrenSection
          candidates={parents.candidates}
          childIds={parents.childIds}
          listingId={listing.id}
          offeredUnder={parents.offeredUnder}
        />
      )}
    </>
  );
};

export const ListingEditPanel = (
  options: ListingEditPanelOptions,
): JSX.Element =>
  ensureAdminSurface(options.session.adminLevel, () =>
    renderListingEditPanel(options),
  );

export type { ListingEditPanelOptions } from "./types.ts";

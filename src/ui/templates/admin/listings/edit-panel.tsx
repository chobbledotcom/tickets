// effects: pure
import { map } from "#fp";
import { t } from "#i18n";
import { isBuilderEnabled } from "#shared/config.ts";
import { Flash } from "#shared/forms/flash.tsx";
import { inferTemplate } from "#shared/listing-templates.ts";
import { isStorageEnabled } from "#shared/storage/config.ts";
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
import type { ListingWithCount } from "#types";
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

const parentNamesOrNull = (parents: ListingEditPanelOptions["parents"]) => {
  const offeredUnder = parents?.offeredUnder ?? [];
  return offeredUnder.length > 0
    ? offeredUnder.map((parent) => parent.name).join(", ")
    : null;
};

export const ListingEditPanel = ({
  listing,
  groups,
  categories = [],
  session,
  error,
  aggregateRecalculation,
  parents,
  selectedCategoryIds = [],
  selectedGroupIds = [],
  submitted,
  assignUndatedDay,
}: ListingEditPanelOptions): JSX.Element => {
  const childOfNames = parentNamesOrNull(parents);
  const storageEnabled = isStorageEnabled();
  const builderEnabled = isBuilderEnabled();
  const durationWarning = String(<DurationWarning listing={listing} />);
  const template = inferTemplate(listing);
  const showFinancials = session.adminLevel !== "editor";
  const values = listingToFieldValues(listing, submitted);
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
        {assignUndatedDay && <AssignUndatedDayCard card={assignUndatedDay} />}
        {form.formSections({
          advancedOpen:
            advancedSectionHasValues(listing, builderEnabled) || !!error,
          childOfNote:
            childOfNames !== null
              ? t("listings_table.child_field_inherited")
              : "",
          customiseOpen: !!error || !!assignUndatedDay,
          durationWarning,
          useDefaultsChecked: submitted
            ? submitted.getFlag("useDefaults")
            : listing.useDefaults,
          values,
        })}
        {showFinancials && (
          <RunningTotalsSection
            owner="listing"
            record={listing}
            snapshot={aggregateRecalculation}
            values={{
              bookedQuantity: values.bookedQuantity ?? listing.attendeeCount,
              ticketsCount: values.ticketsCount ?? listing.ticketsCount,
            }}
          />
        )}
        <SubmitButton icon="save" id="listing-edit-submit">
          {t("common.save_changes")}
        </SubmitButton>
      </AdminPostForm>
      {showFinancials && (
        <MoneyAdjustSection
          action={`/admin/listing/${listing.id}/income`}
          currentLabel={t("listings_table.adjust_income_current")}
          currentValue={listing.income}
          inputId="income"
          inputLabel={t("listings_table.adjust_income_new_label")}
          inputMin="0"
          link={{
            href: `/admin/listing/${listing.id}#income-ledger`,
            label: t("listings_table.income_ledger_link"),
          }}
          submitLabel={t("listings_table.adjust_income_submit")}
          title={t("listings_table.adjust_income")}
          warning={t("listings_table.adjust_income_warning")}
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

export type { ListingEditPanelOptions } from "./types.ts";

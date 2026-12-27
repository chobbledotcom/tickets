/**
 * The editable attendee form (create and edit).
 *
 * An attendee has ONE shared date range — a start date plus a length — applied
 * to every daily listing they book. The listing editor is a fixed table with
 * one quantity box per bookable listing. A quantity of 1 or more books it, and
 * 0 leaves it out. There are no add-line or remove-line buttons, and the form
 * works without JavaScript.
 */

import {
  ATTENDEE_FORM_ID,
  resolveStatusId,
  STATUS_FIELD,
} from "#features/admin/attendee-form-model.ts";
import { compact, range } from "#fp";
import { t } from "#i18n";
import { formatDateLabel } from "#shared/date-labels.ts";
import { addDays } from "#shared/dates.ts";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import {
  DAY_COUNT_FIELD,
  START_DATE_BOX,
  START_DATE_FIELD,
} from "#shared/order-select.ts";
import { requireValue } from "#shared/required-value.ts";
import { parseDateString } from "#shared/validation/date-string.ts";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import { EditLineAnswers } from "#templates/admin/attendee-form/line-answers.tsx";
import { ListingEditor } from "#templates/admin/attendee-form/listing-editor.tsx";
import { LogisticsSection } from "#templates/admin/attendee-form/logistics.tsx";
import { TaxSaveFields } from "#templates/admin/attendee-form/tax.tsx";
import type {
  AttendeeFormProps,
  AttendeeFormTemplateData,
} from "#templates/admin/attendee-form/types.ts";
import { EditQuestions } from "#templates/admin/attendees.tsx";
import { GuideVideoLink, SaveActions } from "#templates/components/actions.tsx";
import { AddressFieldWithLookup } from "#templates/components/address-field.tsx";
import { AdminPostForm } from "#templates/components/admin-form.tsx";
import {
  CheckboxLabel,
  type FormSection,
  FormSections,
} from "#templates/components/aggregate-sections.tsx";
import { ErrorAlert } from "#templates/components/error.tsx";
import {
  idOptions,
  SelectField,
  type SelectOption,
} from "#templates/components/select-field.tsx";
import { textareaBody } from "#templates/components/textarea.tsx";
import { PHONE_INPUT_PATTERN } from "#templates/fields/ticket.ts";
import {
  CONTACT_TEXTAREA_LIMIT,
  PHONE_FIELD_LENGTH,
} from "#templates/fields/validators.ts";
import { type AdminSession, MAX_DURATION_DAYS } from "#types";

/** Option list for the day-count select: 1…horizon, each labelled with the
 * resulting end date when a start date is known. A malformed submitted date
 * falls back to the plain day-count labels: validation reports the bad
 * date, and the re-render must not throw while showing it. */
const dayCountOptions = (startDate: string): SelectOption[] =>
  range(1, MAX_DURATION_DAYS + 1).map((n) => {
    const day = parseDateString(startDate);
    const label = day
      ? t("attendee_form.day_count_option_with_end", {
          count: n,
          end: formatDateLabel(addDays(day, n - 1)),
        })
      : t("attendee_form.day_count_option", { count: n });
    return { label, value: String(n) };
  });

/** Shared start date + length for every daily listing. The length is a select
 * of day counts (the end date is derived, never edited directly). The
 * "availability inaccurate" notice shows until a date is saved. A small
 * progressive-enhancement script (client/admin/attendee-dates.ts) re-shows it
 * when the dates are changed. It reveals the length select once a start date is
 * set.
 *
 * The dates only apply to daily listings, so the whole section is hidden when
 * none exist. The start date is never HTML-`required`. It is optional unless
 * a daily listing is booked, which the server enforces. */
const SharedDateFields = ({ data }: AttendeeFormProps): JSX.Element => {
  // Shown when there is no saved or known date yet (a bare create form). The
  // PE script re-shows it whenever dates are dirtied so the operator re-saves.
  const noticeHidden = !(data.mode === "create" && !data.parsed.startDate);
  return (
    <>
      {/* jscpd:ignore-start -- date-error alert and label header coincidence */}
      <p class="small">{t("attendee_form.dates_hint")}</p>
      {data.dateError && <ErrorAlert>{data.dateError}</ErrorAlert>}
      <label for={START_DATE_FIELD}>
        {/* jscpd:ignore-end */}
        {t("attendee_form.start_date")}
        <input
          id={START_DATE_FIELD}
          name={START_DATE_BOX}
          type="date"
          value={data.parsed.startDate}
        />
      </label>
      <output class="warning" data-availability-notice hidden={noticeHidden}>
        {t("attendee_form.availability_notice")}
      </output>
      <label data-day-count-label for={DAY_COUNT_FIELD}>
        {t("attendee_form.length")}
        <SelectField
          id={DAY_COUNT_FIELD}
          name={DAY_COUNT_FIELD}
          options={dayCountOptions(data.parsed.startDate)}
          value={String(data.parsed.dayCount ?? 1)}
        />
      </label>
    </>
  );
};

/**
 * The status dropdown and a status/balance mismatch notice (precomputed by the
 * route). The outstanding balance is not editable here because it projects
 * from the money ledger. Owners adjust it through the ledger (an auditable
 * write-off correction) instead of a free-text field.
 */
const StatusField = ({ data }: AttendeeFormProps): JSX.Element => {
  const { statusId } = data.parsed;
  const selectedId = resolveStatusId(statusId, data.statuses);
  return (
    <>
      {data.balanceNotice && (
        <output class={data.balanceNotice.tone}>
          {data.balanceNotice.message}
        </output>
      )}
      {data.statuses.length <= 1 ? (
        <input name={STATUS_FIELD} type="hidden" value={selectedId} />
      ) : (
        <label for={STATUS_FIELD}>
          {t("common.status")}
          <SelectField
            id={STATUS_FIELD}
            name={STATUS_FIELD}
            options={idOptions(data.statuses, (s) => s.name)}
            value={String(selectedId)}
          />
        </label>
      )}
    </>
  );
};

/**
 * True when the last submit left any error on the form — an attendee, date,
 * form-wide, save, or per-line error. When it did, each error renders as a
 * focusable {@link ErrorAlert}, so the browser focuses and scrolls to the
 * first one. The name field then drops autofocus so a failed submit lands on
 * the problem, not the page top.
 */
const formHasError = (data: AttendeeFormTemplateData): boolean =>
  Boolean(
    data.saveError || data.formError || data.attendeeError || data.dateError,
  ) || data.parsed.lines.some((line) => line.fault !== null);

/** The attendee's own contact fields — name, status, and the optional email,
 * phone, address, and special instructions. The form's first section. */
const ContactDetailFields = ({ data }: AttendeeFormProps): JSX.Element => (
  <>
    <label for="name">
      {t("common.name")}
      <input
        autocomplete="off"
        autofocus={!formHasError(data)}
        id="name"
        maxlength={MAX_INPUT_LENGTH}
        name="name"
        required
        type="text"
        value={data.parsed.name}
      />
    </label>

    <StatusField data={data} />

    <label for="email">
      {t("common.email")}
      <input
        autocomplete="off"
        id="email"
        maxlength={MAX_INPUT_LENGTH}
        name="email"
        type="email"
        value={data.parsed.email || ""}
      />
    </label>

    <label for="phone">
      {t("common.phone")}
      <input
        autocomplete="off"
        id="phone"
        maxlength={PHONE_FIELD_LENGTH}
        name="phone"
        pattern={PHONE_INPUT_PATTERN}
        title={t("attendee_form.phone_title")}
        type="text"
        value={data.parsed.phone || ""}
      />
    </label>

    <AddressFieldWithLookup address={data.parsed.address || ""} />

    {/* jscpd:ignore-start -- textarea field markup coincidence with address-field */}
    <label for="special_instructions">
      {t("common.special_instructions")}
      <textarea
        autocomplete="off"
        id="special_instructions"
        maxlength={CONTACT_TEXTAREA_LIMIT}
        name="specialInstructions"
        rows={3}
      >
        {textareaBody(data.parsed.special_instructions || "")}
      </textarea>
    </label>
    {/* jscpd:ignore-end */}
  </>
);

/** The form's sections in order: contact details, then the custom questions
 * and shared dates when they apply, then the listing registrations. Each is a legend-led
 * {@link FormSection}, so a header can never regress to a bare heading. */
const editFormSections = (data: AttendeeFormTemplateData): FormSection[] =>
  compact([
    {
      children: <ContactDetailFields data={data} />,
      legend: t("attendee_form.details_heading"),
    },
    data.taxPreview
      ? {
          children: <TaxSaveFields preview={data.taxPreview} />,
          legend: t("attendee_form.tax_heading"),
        }
      : undefined,
    data.questions.length > 0
      ? {
          children: (
            <EditQuestions
              atBooking={data.atBooking}
              questions={data.questions}
              selectedAnswerIds={data.selectedAnswerIds}
              selectedTextAnswers={data.selectedTextAnswers}
            />
          ),
          legend: t("attendee_form.custom_questions"),
        }
      : undefined,
    data.lineAnswerFields.length > 0
      ? {
          children: <EditLineAnswers data={data} />,
          legend: t("attendee_detail.line_answers"),
        }
      : undefined,
    data.hasDailyListings
      ? {
          children: <SharedDateFields data={data} />,
          legend: t("attendee_form.dates_heading"),
        }
      : undefined,
    {
      children: (
        <>
          {data.hasMixedTimings && (
            <output class="warning">
              {t(
                data.mixedTimingsReplacing
                  ? "attendee_form.mixed_timings_replacing"
                  : "attendee_form.mixed_timings_warning",
              )}
            </output>
          )}
          <ListingEditor data={data} />
          {data.holdsLineAnswers && (
            <div class="checkboxes">
              <CheckboxLabel
                checked={false}
                label={` ${t("attendee_form.delete_removed_answers")}`}
                name="delete_removed_answers"
                value="1"
              />
            </div>
          )}
        </>
      ),
      legend: t("attendee_form.registrations_heading"),
    },
  ]);

const AttendeeEditForm = ({ data }: AttendeeFormProps): JSX.Element => {
  const isEdit = data.mode === "edit";
  const formAction =
    data.mode === "create"
      ? "/admin/attendees/new"
      : `/admin/attendees/${requireValue(data.attendee, "Edit attendee form requires an attendee").id}`;
  return (
    <AdminPostForm action={formAction} id={ATTENDEE_FORM_ID} layout="sections">
      {data.returnUrl && (
        <input name="returnUrl" type="hidden" value={data.returnUrl} />
      )}

      {/* Create renders its own title inside the form because the standalone
          page has no heading above it. Edit gets its heading from the entity
          page shell. */}
      {!isEdit && (
        <div class="guide-video-heading">
          <h1>{t("attendee_form.title_create")}</h1>
          {data.guideVideoUrl !== undefined && (
            <GuideVideoLink
              href={data.guideVideoUrl}
              label={t("listings_table.watch_guide_video")}
              title={t("attendee_form.guide_title")}
            />
          )}
        </div>
      )}

      <FormSections sections={editFormSections(data)} />

      <LogisticsSection logistics={data.logistics} />

      <SaveActions>
        {isEdit ? t("attendee_form.save") : t("attendee_form.create")}
      </SaveActions>
    </AdminPostForm>
  );
};

/**
 * The full form block: save/form errors, the warnings summary, the
 * attendee-level error, then the form itself. Rendered as the whole create
 * page and as the entity page's Edit tab.
 */
export const AttendeeFormPanel = ({ data }: AttendeeFormProps): JSX.Element => (
  <>
    {data.saveError && <ErrorAlert>{data.saveError}</ErrorAlert>}
    {data.formError && <ErrorAlert>{data.formError}</ErrorAlert>}
    {data.topWarnings.length > 0 && (
      <output class="warning" role="alert">
        <strong>{t("attendee_form.double_check")}</strong>
        <ul>
          {data.topWarnings.map((w) => (
            <li>{w}</li>
          ))}
        </ul>
      </output>
    )}
    {data.attendeeError && <ErrorAlert>{data.attendeeError}</ErrorAlert>}
    <AttendeeEditForm data={data} />
  </>
);

/** Render the standalone create page (/admin/attendees/new). Edit renders
 * through the attendee entity page instead. */
export const attendeeFormPage = (
  data: AttendeeFormTemplateData,
  session: AdminSession,
): string =>
  renderAdminPageSpec({
    body: <AttendeeFormPanel data={data} />,
    // The title lives inside the form (see AttendeeEditForm), so the page shell
    // carries no prose heading of its own — just the <title> for the tab.
    route: "attendeeNew",
    session,
    title: t("attendee_form.title_create"),
  });

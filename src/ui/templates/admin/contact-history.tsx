/**
 * The contact-record editor's form panel, rendered inside the entity-page
 * frame at /admin/history/:hmac. Surfaces the raw per-source booking counts,
 * message stats and the owner-encrypted private note. The operator can
 * inspect and repair a contact's aggregated history directly. The hidden DB
 * row is made malleable.
 */

import type { ContactRecord } from "#db/contact-preferences.ts";
import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import { formatDatetimeShort } from "#shared/dates.ts";
import { renderField } from "#shared/forms/rendering.tsx";
import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { ContactNotes } from "#templates/admin/attendee-page.tsx";
import { SubmitButton } from "#templates/components/actions.tsx";
import { AdminFieldset } from "#templates/components/admin-fieldset.tsx";
import { AdminPostForm } from "#templates/components/admin-form.tsx";
import { ErrorAlert } from "#templates/components/error.tsx";
import { formattingHint } from "#templates/components/formatting-hint.ts";
import { TextField } from "#templates/components/text-field.tsx";

/** A labelled non-negative integer field for one of the plaintext counters. */
const CountField = ({
  label,
  name,
  value,
}: {
  label: string;
  name: string;
  value: number;
}): JSX.Element => (
  <TextField
    label={label}
    min="0"
    name={name}
    step="1"
    type="number"
    value={String(value)}
  />
);

/* jscpd:ignore-start -- static field data, not code */
/** Each counter: its form name, its label, and the record field it shows. */
const COUNT_FIELDS = [
  ["visits", "contact_history.visits_label", "visits"],
  [
    "publicBookingCount",
    "contact_history.public_bookings_label",
    "publicBookingCount",
  ],
  [
    "adminBookingCount",
    "contact_history.admin_bookings_label",
    "adminBookingCount",
  ],
  ["sentMessages", "contact_history.sent_messages_label", "sentCount"],
  ["messages", "contact_history.messages_label", "contactCount"],
] as const satisfies readonly (readonly [
  string,
  string,
  keyof ContactRecord,
])[];
/* jscpd:ignore-end */

/** The prose beside the heading: what the editor is for, and which contact. */
export const ContactHistoryProse = ({
  hmac,
}: {
  hmac: string;
}): JSX.Element => (
  <>
    <p>{t("contact_history.description")}</p>
    <p class="muted small">
      {t("contact_history.hash_label")}: <code>{hmac}</code>
    </p>
  </>
);

/** The editor form for one contact record. `formError` carries an inline
 * validation error from a rejected save (re-rendered in place). */
export const ContactHistoryForm = ({
  hmac,
  record,
  formError,
}: {
  /** The contact's HMAC blind index (contact_hash), also the route param. */
  hmac: string;
  record: ContactRecord;
  /** Inline validation error from a rejected save (re-rendered in place). */
  formError?: string | null;
}): JSX.Element => (
  <AdminPostForm
    action={`/admin/history/${hmac}`}
    id="contact-history-form"
    layout="sections"
  >
    {formError && <ErrorAlert>{formError}</ErrorAlert>}

    <AdminFieldset legend={t("attendee_form.contact_history")}>
      {COUNT_FIELDS.map(([name, labelKey, column]) => (
        <CountField label={t(labelKey)} name={name} value={record[column]} />
      ))}
      <label>
        {t("contact_history.last_subject_label")}
        <input name="lastSubject" type="text" value={record.lastSubject} />
      </label>
      <p class="muted small">
        {t("contact_history.last_contacted_label")}:{" "}
        {record.lastContact
          ? formatDatetimeShort(record.lastContact)
          : t("contact_history.never")}
      </p>
    </AdminFieldset>
    <AdminFieldset legend={t("contact_history.notes_label")}>
      <Raw
        html={renderField(
          {
            hintHtml: formattingHint(),
            label: t("contact_history.notes_label"),
            markdown: true,
            maxlength: MAX_TEXTAREA_LENGTH,
            name: "adminNotes",
            type: "textarea",
          },
          record.adminNotes,
        )}
      />
      {record.adminNotes && (
        <section>
          <h2>{t("contact_history.note_preview_label")}</h2>
          <ContactNotes notes={record.adminNotes} />
        </section>
      )}
    </AdminFieldset>

    <p>
      <SubmitButton icon="save">{t("contact_history.save")}</SubmitButton>
    </p>
  </AdminPostForm>
);

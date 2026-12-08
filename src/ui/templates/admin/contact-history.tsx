/** The contact record editor at /admin/history/:hmac. */

import type { ContactRecord } from "#db/contact-preferences.ts";
import { t } from "#i18n";
import { formatRecordDate } from "#shared/date-labels.ts";
import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import { ContactNotes } from "#templates/admin/attendee-page.tsx";
import { SubmitButton } from "#templates/components/actions.tsx";
import { AdminFieldset } from "#templates/components/admin-fieldset.tsx";
import { AdminPostForm } from "#templates/components/admin-form.tsx";
import { ErrorAlert } from "#templates/components/error.tsx";
import { SmallFormattingHint } from "#templates/components/formatting-hint.ts";
import { ProseHeading } from "#templates/components/prose-heading.tsx";
import { TextField } from "#templates/components/text-field.tsx";
import { textareaBody } from "#templates/components/textarea.tsx";
import type { AdminSession } from "#types";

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

export type ContactHistoryFormProps = {
  hmac: string;
  record: ContactRecord;
  formError?: string;
};

/** The editor form for one contact record. `formError` carries an inline
 * validation error from a rejected save (re-rendered in place). */
const ContactHistoryForm = ({
  hmac,
  record,
  formError,
}: ContactHistoryFormProps): JSX.Element => (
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
          ? formatRecordDate(record.lastContact)
          : t("contact_history.never")}
      </p>
    </AdminFieldset>
    <AdminFieldset
      legend={t("contact_history.notes_label")}
      legendId="private-notes-heading"
    >
      <textarea
        aria-labelledby="private-notes-heading"
        data-markdown-preview
        maxlength={MAX_TEXTAREA_LENGTH}
        name="adminNotes"
      >
        {textareaBody(record.adminNotes)}
      </textarea>
      <SmallFormattingHint />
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

export const contactHistoryPage = (
  session: AdminSession,
  data: ContactHistoryFormProps,
): string => {
  const title = t("contact_history.title");
  return renderAdminPageSpec({
    body: (
      <>
        <ProseHeading heading={title}>
          <p>{t("contact_history.description")}</p>
          <p class="muted small">
            {t("contact_history.hash_label")}: <code>{data.hmac}</code>
          </p>
        </ProseHeading>
        <ContactHistoryForm {...data} />
      </>
    ),
    route: "contactHistory",
    session,
    title,
  });
};

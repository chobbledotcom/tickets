// effects: pure
/**
 * Templates for per-attendee operator notes (the `system_notes` feature).
 *
 *  - {@link AttendeeNotesSection} — the boxes shown on the attendee edit page,
 *    each with a "×" that opens the are-you-sure delete page, plus an add link.
 *  - {@link AttendeeNotesSummary} — the red expandable shown above an attendee
 *    list when any listed attendee has notes.
 *  - {@link adminNoteNewPage} — the operator add-note form.
 *  - {@link adminNoteDeletePage} — the are-you-sure delete page (NOT the
 *    copy/paste confirmation), returning to wherever the operator came from.
 */

import { groupNotesByTargetId } from "#db/notes/target.ts";
import type { SystemNote } from "#db/notes/types.ts";
import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import type { AdminDestinationId } from "#shared/admin-surface/ids.ts";
import { formatRecordDate } from "#shared/date-labels.ts";
import { formatDatetimeShort } from "#shared/dates.ts";
import { hiddenInputs } from "#shared/forms/hidden-inputs.tsx";
import { renderField } from "#shared/forms/rendering.tsx";
import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { renderMarkdown, withoutLinksTo } from "#shared/markdown.ts";
import { isReadOnly } from "#shared/read-only-mode.ts";
import { withReturnUrl } from "#shared/return-url-field.tsx";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import { ConfirmPage } from "#templates/admin/confirm-page.tsx";
import { WritableOnly } from "#templates/admin/writable-only.tsx";
import { ActionButton, SubmitButton } from "#templates/components/actions.tsx";
import { AdminPostForm } from "#templates/components/admin-form.tsx";
import { formattingHint } from "#templates/components/formatting-hint.ts";
import { PageHeading, Prose } from "#templates/components/prose-heading.tsx";
import { type AdminSession, isOwnerRole } from "#types";

/** Fields shared by the note page templates: the operator's session, where to
 *  send them back to, and any error to show. */
type NotePageProps = {
  session: AdminSession;
  returnUrl: string;
  error?: string | undefined;
};

/** The attendee edit page — where the note controls return after an action. */
/* jscpd:ignore-start -- one-line template string coincidence */
const attendeeUrl = (attendeeId: number): string =>
  `/admin/attendees/${attendeeId}`;
/* jscpd:ignore-end */

/** The are-you-sure delete page for one note, returning to `returnUrl`. */
const noteDeleteAction = (note: SystemNote): string =>
  `/admin/attendee/${note.entityId}/note/${note.id}/delete`;

const deleteNoteUrl = (note: SystemNote, returnUrl: string): string =>
  withReturnUrl(noteDeleteAction(note), returnUrl);

/** One note plus whether the viewer is an owner. Only an owner can open the
 * ledger pages a note may link to. */
type NoteViewProps = {
  isOwner: boolean;
  note: SystemNote;
};

/** A collection of notes plus whether the viewer is an owner. Shared by the
 * note section, the summary, and the attendee banner so the `{ notes, isOwner }`
 * pair has one declared shape. */
export type NotesViewProps = {
  notes: SystemNote[];
  isOwner: boolean;
};

/** True when a link target is an owner-only page — the standalone ledger routes
 * (`/admin/ledger…`) and the attendee page's ledger tab
 * (`/admin/attendees/:id/ledger`). A non-owner's note renders the words without
 * the link, since a rendered link is a promise that it works. */
const isOwnerOnlyLink = (href: string): boolean =>
  href.startsWith("/admin/ledger") ||
  (href.startsWith("/admin/attendees/") && href.includes("/ledger"));

/** Render a note's body as (safe) markdown — links and emphasis, HTML escaped.
 * The ledger pages are owner-only, so for any other admin a stored ledger link
 * (the refund notes carry one) is demoted to its plain text — a rendered link
 * is a promise that it works. The render resolves the note's img#N references
 * through the request's page-image slot. */
const NoteBody = ({ isOwner, note }: NoteViewProps): JSX.Element => (
  <Raw
    html={renderMarkdown(
      isOwner ? note.note : withoutLinksTo(note.note, isOwnerOnlyLink),
    )}
  />
);

/**
 * The trailing action row shared by the add and delete note pages: a "Cancel"
 * button back to `returnUrl`, optionally led by a `submit` control (the add
 * page's Save button; the delete page has none — its submit lives elsewhere).
 */
const NoteActions = ({
  returnUrl,
  submit,
}: {
  returnUrl: string;
  submit?: JSX.Element;
}): JSX.Element => (
  <p class="actions">
    {submit}
    <ActionButton href={returnUrl} variant="secondary">
      {t("notes.cancel")}
    </ActionButton>
  </p>
);

/**
 * One note as a box: a red alert for a `system` note (so a refunded-but-stored
 * booking can't be missed), a neutral box for an `owner` note. The "×" opens the
 * delete confirmation, returning to the record page.
 */
const NoteBox = ({
  createdLabel,
  deleteHref,
  isOwner,
  note,
}: NoteViewProps & {
  createdLabel: string;
  deleteHref: (note: SystemNote) => string;
}): JSX.Element => {
  const isSystem = note.type === "system";
  return (
    <div
      class={isSystem ? "system-note system-note-alert" : "system-note"}
      role={isSystem ? "alert" : undefined}
    >
      <WritableOnly>
        <a
          aria-label={t("notes.delete")}
          class="system-note-dismiss"
          href={deleteHref(note)}
          title={t("notes.delete")}
        >
          ×
        </a>
      </WritableOnly>
      {isSystem && (
        <span class="system-note-tag">{t("notes.system_label")}</span>
      )}
      <NoteBody isOwner={isOwner} note={note} />
      <p class="muted small">{createdLabel}</p>
    </div>
  );
};

/**
 * The notes block on a record's page: every note (oldest first). Renders
 * nothing when the record has no notes, so the page carries no empty
 * `.attendee-notes` section. The "Add a note" link lives beside the page
 * heading (see {@link AddNoteLink}), not here.
 */
export const NotesSection = ({
  deleteHref,
  formatDate = formatDatetimeShort,
  notes,
  isOwner,
}: NotesViewProps & {
  /** Mint one note's are-you-sure delete URL, returning to the record page. */
  deleteHref: (note: SystemNote) => string;
  formatDate?: (value: string) => string;
}): JSX.Element | null =>
  notes.length === 0 ? null : (
    <section class="attendee-notes">
      {notes.map((note) => (
        <NoteBox
          createdLabel={formatDate(note.created)}
          deleteHref={deleteHref}
          isOwner={isOwner}
          note={note}
        />
      ))}
    </section>
  );

/** The notes block on the attendee page: {@link NotesSection} with the
 * attendee's own delete URLs. */
export const AttendeeNotesSection = ({
  notes,
  isOwner,
}: NotesViewProps): JSX.Element | null =>
  NotesSection({
    deleteHref: (note) => deleteNoteUrl(note, attendeeUrl(note.entityId)),
    formatDate: formatRecordDate,
    isOwner,
    notes,
  });

/**
 * The "Add a note" link shown next to a record's page heading. Returns to
 * the record page after adding.
 */
export const AddNoteLink = ({ href }: { href: string }): JSX.Element => (
  <p>
    <a href={href}>{t("notes.add_link")}</a>
  </p>
);

/** The prose-extra slot for a record page: the "Add a note" link beside the
 * heading, hidden in read-only mode. `href` carries the note page URL with its
 * return-url query. */
export const addNoteLinkProse = (href: string): Promise<JSX.Element | null> =>
  Promise.resolve(isReadOnly() ? null : AddNoteLink({ href }));

/** The words at the top of an attendee list summary, for a count of
 * attendees. */
export type SummaryWords = (count: number) => string;

/**
 * A red expandable shown above an attendee list when any listed attendee has
 * an alert: each attendee (linked) and their alerts, in order. Read-only —
 * each alert is handled from its attendee page. Renders nothing when no
 * attendee has one.
 */
export const AttendeeAlertsSummary = <Alert,>({
  alerts,
  names,
  render,
  summary,
}: {
  alerts: ReadonlyMap<number, readonly Alert[]>;
  names: Map<number, string>;
  render: (alert: Alert) => JSX.Element;
  summary: SummaryWords;
}): JSX.Element | null =>
  alerts.size === 0 ? null : (
    <details class="system-note-alert attendee-notes-summary">
      <summary>{summary(alerts.size)}</summary>
      {[...alerts].map(([attendeeId, attendeeAlerts]) => (
        <div class="attendee-notes-summary-group">
          <strong>
            <a href={attendeeUrl(attendeeId)}>
              {names.get(attendeeId) ?? `#${attendeeId}`}
            </a>
          </strong>
          {attendeeAlerts.map(render)}
        </div>
      ))}
    </details>
  );

/** The notes summary above an attendee list: {@link AttendeeAlertsSummary}
 * over each listed attendee's notes. A page that lists only some of the
 * matches passes words that say so. */
export const AttendeeNotesSummary = ({
  notes,
  names,
  isOwner,
  summary = (count) => t("notes.summary", { count }),
}: NotesViewProps & {
  names: Map<number, string>;
  summary?: SummaryWords;
}): JSX.Element | null =>
  AttendeeAlertsSummary({
    alerts: groupNotesByTargetId(notes),
    names,
    render: (note: SystemNote) => (
      <div class="system-note">
        <NoteBody isOwner={isOwner} note={note} />
      </div>
    ),
    summary,
  });

/** The operator add-note page. `noteAction` is the record kind's POST target
 * (for example `/admin/questions/7/note`), and `route` the add-note route of the
 * record kind, whose section the note pages mark. */
export const adminNoteNewPage = ({
  recordName,
  session,
  returnUrl,
  error,
  noteAction,
  route,
}: {
  recordName: string;
  noteAction: string;
  route: AdminDestinationId;
} & NotePageProps): string =>
  renderAdminPageSpec({
    body: (
      <>
        <Prose>
          <PageHeading heading={t("notes.add_heading", { name: recordName })} />
        </Prose>
        <AdminPostForm action={noteAction} legend={t("notes.add_title")}>
          {hiddenInputs([["returnUrl", returnUrl]])}
          <Raw
            html={renderField({
              hint: t("notes.note_hint"),
              hintHtml: formattingHint(),
              label: t("notes.note_label"),
              markdown: true,
              maxlength: MAX_TEXTAREA_LENGTH,
              name: "note",
              required: true,
              type: "textarea",
            })}
          />
          <NoteActions
            returnUrl={returnUrl}
            submit={<SubmitButton icon="save">{t("notes.save")}</SubmitButton>}
          />
        </AdminPostForm>
      </>
    ),
    flash: { error },
    route,
    session,
    title: t("notes.add_title"),
  });

/**
 * The are-you-sure delete page. Shows the note being deleted then a plain
 * confirm button (no copy/paste name confirmation), bouncing back to
 * `returnUrl` on confirm or cancel. Calls ConfirmPage directly: its props-bag
 * signature with a returnUrl doesn't fit the (entity, session, error?) shape
 * entityDeletePage builds.
 */
export const adminNoteDeletePage = ({
  note,
  session,
  returnUrl,
  error,
  noteAction,
  route,
}: {
  note: SystemNote;
  noteAction: (note: SystemNote) => string;
  route: AdminDestinationId;
} & NotePageProps): string =>
  ConfirmPage({
    action: noteAction(note),
    buttonText: t("notes.delete_submit"),
    children: (
      <>
        <h1>{t("notes.delete_title")}</h1>
        <p>{t("notes.delete_confirm")}</p>
        <NoteActions returnUrl={returnUrl} />
      </>
    ),
    confirmName: false,
    error,
    label: "",
    name: "",
    prefix: (
      <div
        class={
          note.type === "system"
            ? "system-note system-note-alert"
            : "system-note"
        }
      >
        <NoteBody isOwner={isOwnerRole(session.adminLevel)} note={note} />
      </div>
    ),
    returnUrl,
    route,
    session,
    title: t("notes.delete_title"),
  });

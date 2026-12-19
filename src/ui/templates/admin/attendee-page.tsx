/**
 * Attendee entity page content: the Overview summary rows,
 * the contact-history panel, the merge form, and the always-visible banner
 * (status heading + notes). The page shape itself — tabs, strip, sections —
 * is the shared entity-pages renderer. This file only supplies the
 * attendee-specific content it composes.
 */

import type { AttendeeStatus } from "#db/attendee-statuses.ts";
import type { ContactRecord } from "#db/contact-preferences.ts";
import type { InvoiceSummary } from "#db/invoices.ts";
import { compact } from "#fp";
import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import type { AttendeePageWarnings } from "#routes/admin/attendee-warnings.ts";
import type { AdminSurfaceContext } from "#shared/admin-surface/definitions.ts";
import { adminDestinationAllowed, adminPath } from "#shared/admin-surface.ts";
import { targetQuery } from "#shared/bulk-email-targets/registry.ts";
import { formatRecordDate } from "#shared/date-labels.ts";
import { INVOICE_STATUS_LABEL_KEYS } from "#shared/invoices/status.ts";
import type { LineItem } from "#shared/line-item.ts";
import { renderMarkdown } from "#shared/markdown.ts";
import {
  AttendeeNotesSection,
  type NotesViewProps,
} from "#templates/admin/attendee-notes.tsx";
import { pendingNotificationBadges } from "#templates/admin/attendee-notification-badges.tsx";
import { AttendeeWarningsBox } from "#templates/admin/attendee-warnings.tsx";
import type { SummaryRow } from "#templates/admin/entity-pages.tsx";
import { MaybeButtonLink } from "#templates/components/actions.tsx";
import { KeyValueList, Panel } from "#templates/components/dashboard.tsx";
import { MapsLinks } from "#templates/components/maps-links.tsx";
import { PageBlock } from "#templates/components/page-structure.tsx";
import { PhoneLinks } from "#templates/components/phone-links.tsx";
import { SurfaceLink } from "#templates/components/surface-link.tsx";
import type { Attendee } from "#types";

/** One channel's contact record plus the URL-safe HMAC param that keys its
 * /admin/history editor link. Null when the attendee has no value for that
 * channel. */
export type ContactChannelData = { hashParam: string; record: ContactRecord };

/** @unread-fields dynamic-read: ContactHistory reads each record by its channel key. */
export type ContactRecordsByChannel = {
  email: ContactChannelData | null;
  phone: ContactChannelData | null;
};

/** One row of the Previous bookings table: another booking made by the same
 * contact (email or phone), resolved from the contact's encrypted token list. */
export type PreviousBooking = {
  attendeeId: number;
  created: string;
  statusName: string | null;
  items: (LineItem & { checkedIn: number; listingId: number })[];
  totalValue: number;
};

/** Preserve the author's line breaks for multi-line free text. */
const Multiline = ({ text }: { text: string }): JSX.Element => (
  <span style="white-space:pre-wrap">{text}</span>
);

/** The owner's private note for a contact, rendered from markdown. Shared by
 * the attendee page's outreach panel and the contact-history editor's preview.
 * The render resolves the note's img#N references through the request's
 * page-image slot. */
export const ContactNotes = ({ notes }: { notes: string }): JSX.Element => (
  <div class="contact-notes">
    <Raw html={renderMarkdown(notes)} />
  </div>
);

/** The attendee's newest invoice as one row: its number links to the invoice,
 *  and the row names the status and the date it was made. A booking holds at
 *  most one open invoice, so the table needs no list. */
const invoiceSummaryRow = (
  invoices: readonly InvoiceSummary[],
  surface: AdminSurfaceContext,
): SummaryRow | null => {
  const [invoice] = invoices;
  if (invoice === undefined) return null;
  return {
    ...(adminDestinationAllowed("invoice", surface)
      ? { href: adminPath("invoice", { id: invoice.id }) }
      : {}),
    labelKey: "entity.invoice",
    value: `${invoice.id} — ${t(INVOICE_STATUS_LABEL_KEYS[invoice.status])} — ${formatRecordDate(invoice.created, true)}`,
  };
};

/**
 * The Overview summary rows — the single-attendee key/value table. Optional
 * contact fields are omitted when blank so the table shows only what is on
 * file. The ticket row links only when the ticket page is live. A
 * no-quantity-only attendee's /t page 404s, so it gets an indicator instead of
 * a dead link.
 */
export const attendeeSummaryRows = ({
  attendee,
  allowedDomain,
  phonePrefix,
  hasRealLine,
  invoices,
  surface,
}: {
  attendee: Attendee;
  allowedDomain: string;
  phonePrefix: string;
  hasRealLine: boolean;
  /** The attendee's invoices, newest first. */
  invoices: readonly InvoiceSummary[];
  surface: AdminSurfaceContext;
}): { customerRows: SummaryRow[]; orderRows: SummaryRow[] } => ({
  customerRows: compact([
    {
      labelKey: "common.name",
      value: (
        <span>
          {attendee.name}
          {pendingNotificationBadges(attendee)}
        </span>
      ),
    },
    attendee.email
      ? {
          href: `mailto:${attendee.email}`,
          labelKey: "common.email",
          value: attendee.email,
        }
      : null,
    attendee.phone
      ? {
          labelKey: "common.phone",
          value: (
            <PhoneLinks phone={attendee.phone} phonePrefix={phonePrefix} />
          ),
        }
      : null,
    attendee.address
      ? {
          labelKey: "common.address",
          value: (
            <>
              <Multiline text={attendee.address} />
              <MapsLinks query={attendee.address} />
            </>
          ),
        }
      : null,
    attendee.special_instructions
      ? {
          labelKey: "common.special_instructions",
          value: <Multiline text={attendee.special_instructions} />,
        }
      : null,
  ]),
  orderRows: compact([
    hasRealLine
      ? {
          href: `https://${allowedDomain}/t/${attendee.ticket_token}`,
          labelKey: "terms.ticket",
          value: `#${attendee.id} · ${attendee.ticket_token}`,
        }
      : {
          labelKey: "terms.ticket",
          value: (
            <span class="muted small">
              {t("admin.attendee_table.no_quantity")}
            </span>
          ),
        },
    {
      labelKey: "common.registered",
      value: formatRecordDate(attendee.created),
    },
    invoiceSummaryRow(invoices, surface),
  ]),
});

const CONTACT_CHANNELS = {
  email: {
    absent: "attendee_form.no_email_on_file",
    from: "attendee_form.emails_from_customer",
    to: "attendee_form.emails_to_customer",
  },
  phone: {
    absent: "attendee_form.no_phone_on_file",
    from: "attendee_form.phone_messages_received",
    to: "attendee_form.phone_messages",
  },
} as const;

const ContactRecordSection = ({
  channel,
  kind,
  label,
  surface,
}: {
  channel: ContactChannelData;
  kind: keyof ContactRecordsByChannel;
  label: string;
  surface: AdminSurfaceContext;
}): JSX.Element => {
  const { hashParam, record } = channel;
  const labels = CONTACT_CHANNELS[kind];
  const noEmails =
    kind === "email" && record.sentCount === 0 && record.contactCount === 0;
  return (
    <section class="panel-subsection">
      <div class="panel-subsection-header">
        <h4>{label}</h4>
        <SurfaceLink
          class="small"
          fallback="hide"
          params={{ hmac: hashParam }}
          route="contactHistory"
          surface={surface}
        >
          {t("attendee_form.edit_contact_record")}
        </SurfaceLink>
      </div>
      <div class="contact-summary-stats">
        <KeyValueList
          items={[
            { label: t("contact_history.visits_label"), value: record.visits },
            {
              label: t("contact_history.public_bookings_label"),
              value: record.publicBookingCount,
            },
            {
              label: t("contact_history.admin_bookings_label"),
              value: record.adminBookingCount,
            },
            noEmails
              ? null
              : { label: t(labels.from), value: record.sentCount },
            noEmails
              ? null
              : { label: t(labels.to), value: record.contactCount },
          ]}
        />
      </div>
      {noEmails && (
        <p class="muted small">
          {t("attendee_form.no_previous_email_contact")}
        </p>
      )}
      <KeyValueList
        items={[
          record.lastContact
            ? {
                label: t("attendee_form.last_contacted"),
                value: formatRecordDate(record.lastContact),
              }
            : null,
          record.lastSubject
            ? {
                label: t("attendee_form.last_subject"),
                value: record.lastSubject,
              }
            : null,
        ]}
      />
      {record.adminNotes && (
        <div class="contact-notes-block">
          <span class="contact-notes-label">
            {t("contact_history.notes_label")}
          </span>
          <ContactNotes notes={record.adminNotes} />
        </div>
      )}
    </section>
  );
};

/** The owner action that opens the bulk-email composer for this attendee. */
type SendEmailActionProps = {
  attendee: Attendee;
  surface: AdminSurfaceContext;
};

export const SendEmailAction = ({
  attendee,
  surface,
}: SendEmailActionProps): JSX.Element | null => {
  if (!adminDestinationAllowed("emails", surface)) return null;
  const hasEmail = Boolean(attendee.email);
  return (
    <>
      <MaybeButtonLink
        class="btn"
        disabled={!hasEmail}
        href={`/admin/emails${targetQuery({
          kind: "attendee",
          token: attendee.ticket_token,
        })}`}
        {...(hasEmail
          ? {}
          : { title: t("attendee_form.no_email_disabled_title") })}
      >
        {t("attendee_form.send_email_to_attendee")}
      </MaybeButtonLink>
      {!hasEmail && (
        <p class="muted small">{t("attendee_form.no_email_disabled_title")}</p>
      )}
    </>
  );
};

/** Render contact history: summary counts and per-channel outreach detail. */
type ContactHistoryProps = {
  attendee: Attendee;
  contactRecords: ContactRecordsByChannel;
  surface: AdminSurfaceContext;
};

export const ContactHistory = ({
  attendee,
  contactRecords,
  surface,
}: ContactHistoryProps): JSX.Element => (
  <Panel className="contact-history" title={t("attendee_form.contact_history")}>
    {(["email", "phone"] as const).map((kind) => {
      const channel = contactRecords[kind];
      return channel ? (
        <ContactRecordSection
          channel={channel}
          kind={kind}
          label={t("attendee_form.stats_for", { value: attendee[kind] })}
          surface={surface}
        />
      ) : (
        <p class="muted small">{t(CONTACT_CHANNELS[kind].absent)}</p>
      );
    })}
  </Panel>
);

/**
 * The always-visible banner above the tab strip: the attendee's status (only
 * when more than one status exists), warnings, and notes. Alerts must not hide
 * behind a tab, and add/delete note links work from any tab.
 */
export const attendeeBanner = ({
  attendee,
  statuses,
  notes,
  surface,
  returnUrl,
  warnings,
}: {
  attendee: Attendee;
  /** The tab that an action from the banner returns to. */
  returnUrl: string;
  statuses: AttendeeStatus[];
  warnings: AttendeePageWarnings;
} & NotesViewProps): JSX.Element | null => {
  const showStatus = statuses.length > 1;
  if (!showStatus && notes.length === 0 && warnings.warnings.length === 0) {
    return null;
  }
  const status = statuses.find((s) => s.id === attendee.status_id);
  return (
    <PageBlock className="attendee-banner">
      {showStatus && (
        <div class="prose attendee-status">
          <h2>
            {t("attendee_form.status_heading", {
              value: status ? status.name : t("attendee_form.status_none"),
            })}
          </h2>
        </div>
      )}
      <AttendeeWarningsBox
        attendeeId={attendee.id}
        returnUrl={returnUrl}
        {...warnings}
      />
      <AttendeeNotesSection notes={notes} surface={surface} />
    </PageBlock>
  );
};

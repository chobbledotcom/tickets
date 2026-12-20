// effects: pure
/**
 * Admin SMS page — queue summary plus, when an attendee is targeted, a compose
 * form and the conversation history.
 */

import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import type { AttendeeWithListing } from "#routes/admin/attendees-route-helpers.ts";
import { getSmsMessageForm, getSmsTargetForm } from "#shared/forms/sms.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import { AdminSaveForm } from "#templates/components/admin-form.tsx";
import { ProsePanel } from "#templates/components/prose-panel.tsx";
import { renderTable } from "#templates/components/table.tsx";
import {
  datetimeColumn,
  translatedTableColumn,
} from "#templates/components/translated-table-column.ts";
import type { AdminSession } from "#types";

/** A text-message activity-log entry, shown as conversation history. */
export type SmsHistoryItem = {
  created: string;
  message: string;
};

type SmsConversation = {
  configured: boolean;
  queueCount: number;
  flash: { success?: string | undefined; error?: string | undefined };
  target?: AttendeeWithListing;
  history: SmsHistoryItem[];
};

/** A write failure must not require another database read to show the result. */
type SmsSendError = {
  error: string;
  target: AttendeeWithListing;
  draft?: { message: string };
};

const historyColumns: readonly TableColumn<SmsHistoryItem>[] = [
  datetimeColumn("sms.contact.col_when", (item) => item.created),
  translatedTableColumn("sms.contact.col_message", (item) => item.message),
];

const smsHistoryTable = defineTable(historyColumns);

const historyTable = (history: SmsHistoryItem[]): string =>
  history.length === 0
    ? `<p>${t("sms.contact.no_messages")}</p>`
    : String(renderTable(smsHistoryTable, history));

const contactPanel = (
  { attendee, listing }: AttendeeWithListing,
  page: SmsConversation | SmsSendError,
): string => {
  const conversation = "queueCount" in page;
  const canCompose = conversation ? page.configured : page.draft !== undefined;
  return String(
    <>
      <div class="prose">
        <h2>{t("sms.contact.heading", { name: attendee.name })}</h2>
        <p>
          <strong>{t("sms.contact.phone_label")}</strong>{" "}
          {attendee.phone || t("sms.contact.no_phone")}
        </p>
      </div>

      {conversation && !page.configured && (
        <Raw html={t("sms.contact.not_configured")} />
      )}

      {attendee.phone && canCompose && (
        <AdminSaveForm
          action="/admin/sms"
          legend={t("sms.contact.compose_heading")}
          submitIcon="check"
          submitLabel={t("sms.contact.send")}
        >
          <Raw
            html={getSmsTargetForm().render({
              attendee: attendee.id,
              listing: listing.id,
            })}
          />
          <Raw
            html={getSmsMessageForm().render(
              conversation ? undefined : page.draft,
            )}
          />
        </AdminSaveForm>
      )}

      {conversation && (
        <>
          <h3>{t("sms.contact.history_heading")}</h3>
          <Raw html={historyTable(page.history)} />
        </>
      )}
    </>,
  );
};

export const smsPage = (
  session: AdminSession,
  opts: SmsConversation | SmsSendError,
): string =>
  renderAdminPageSpec({
    body: (
      <>
        {"queueCount" in opts && (
          <ProsePanel>
            <p>{t("sms.queue.awaiting", { count: opts.queueCount })}</p>
          </ProsePanel>
        )}
        {opts.target && <Raw html={contactPanel(opts.target, opts)} />}
      </>
    ),
    flash: "error" in opts ? { error: opts.error } : opts.flash,
    guide: true,
    route: "sms",
    session,
    title: opts.target
      ? t("sms.contact.title", { name: opts.target.attendee.name })
      : t("sms.page.title"),
  });

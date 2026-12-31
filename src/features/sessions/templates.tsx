// effects: pure
/**
 * Admin sessions page template
 */

import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import { formatDatetimeShort } from "#shared/dates/index.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import { AdminSaveForm } from "#templates/components/admin-form.tsx";
import { renderTable } from "#templates/components/table.tsx";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";
import type { AdminSession, Session } from "#types";

const sessionColumns: readonly TableColumn<Session, string>[] = [
  translatedTableColumn(
    "sessions.col.token",
    (session) => `${session.token.slice(0, 8)}...`,
  ),
  translatedTableColumn("sessions.col.expires", (session) =>
    formatDatetimeShort(new Date(session.expires).toISOString()),
  ),
  translatedTableColumn("common.status", (session, currentToken) =>
    session.token === currentToken ? <mark>{t("sessions.current")}</mark> : "",
  ),
];

const sessionsTable = defineTable(sessionColumns);

/**
 * Admin sessions page
 */
export const adminSessionsPage = (
  sessions: Session[],
  currentToken: string,
  adminSession: AdminSession,
  success?: string,
): string => {
  const otherSessionCount = sessions.filter(
    (s) => s.token !== currentToken,
  ).length;

  return renderAdminPageSpec({
    body: (
      <>
        {renderTable(sessionsTable, sessions, {
          context: currentToken,
          empty: <Raw html={t("sessions.no_sessions")} />,
        })}

        {otherSessionCount > 0 && (
          <>
            <br />

            <AdminSaveForm
              action="/admin/sessions"
              class="one-button"
              layout="inline"
              submitClass="danger"
              submitIcon="log-out"
              submitLabel={t("sessions.logout_others", {
                count: otherSessionCount,
              })}
            />
          </>
        )}
      </>
    ),
    flash: { success },
    guide: true,
    route: "sessions",
    session: adminSession,
    title: t("sessions.title"),
  });
};

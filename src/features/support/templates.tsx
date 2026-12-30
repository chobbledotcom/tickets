// effects: pure
/**
 * Admin Support page template — message the platform host.
 *
 * Shows the host-configured SUPPORT_PAGE_TEXT (markdown), a repeat-submit nag
 * within the configured window, and a message form when a business email is
 * set. Rendered only when the Support feature is enabled (ADMIN_EMAIL_ADDRESS).
 */

import { t } from "#i18n";
import { escapeHtml } from "#jsx/escape-html.ts";
import { Raw } from "#jsx/jsx-runtime.ts";
import { MessageFields } from "#shared/forms/message-fields.tsx";
import { renderMarkdown } from "#shared/markdown/index.ts";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import { AdminPostForm } from "#templates/components/admin-form.tsx";
import { RawParagraph } from "#templates/components/prose-heading.tsx";
import { ProsePanel } from "#templates/components/prose-panel.tsx";
import type { AdminSession } from "#types";

/** Message form delivering to the platform host (no Botpoison). Just a message
 * box: support always comes from the site's own business email, so there is no
 * address for the operator to enter. When the operator submitted recently, a
 * notice sits between the box and the button to discourage repeat sends. */
const SupportForm = ({
  nagLabel,
}: {
  nagLabel: string | null;
}): JSX.Element => (
  <AdminPostForm action="/admin/support" legend={t("support.contact_support")}>
    <MessageFields>
      {nagLabel && (
        <p>
          <Raw
            html={t("support.last_submitted", {
              nagLabel: escapeHtml(nagLabel),
            })}
          />
        </p>
      )}
    </MessageFields>
  </AdminPostForm>
);

export const adminSupportPage = (opts: {
  session: AdminSession;
  supportText: string | null;
  formActive: boolean;
  nagLabel: string | null;
  success?: string | undefined;
  error?: string | undefined;
}): string =>
  renderAdminPageSpec({
    body: (
      <>
        <ProsePanel>
          {opts.supportText ? (
            <Raw html={renderMarkdown(opts.supportText)} />
          ) : (
            <RawParagraph html={t("support.missing_text")} />
          )}
        </ProsePanel>
        {opts.formActive && <SupportForm nagLabel={opts.nagLabel} />}
      </>
    ),
    flash: { error: opts.error, success: opts.success },
    guide: true,
    route: "support",
    session: opts.session,
    title: t("support.page_title"),
  });

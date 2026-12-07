// effects: pure
/**
 * Admin guide — Email sections.
 */

import { t } from "#i18n";
import { escapeHtml } from "#jsx/escape-html.ts";
import { Raw } from "#jsx/jsx-runtime.ts";
import { sectionHeading } from "#templates/admin/guide/anchors.ts";
import {
  custom,
  type GuideHostConfig,
  type GuideSection,
} from "#templates/admin/guide/components.tsx";
import {
  ANSWERS_LOOP_EXAMPLE,
  LOOP_EXAMPLE,
  TEMPLATE_VARIABLES,
} from "#templates/components/email-template-reference.tsx";

export const emailSections = (hostConfig?: GuideHostConfig): GuideSection[] => [
  {
    entries: [
      "what_are_email_notifications",
      "supported_email_providers",
      custom(
        "setup_email",
        <>
          {hostConfig?.hostEmailProvider && (
            <Raw
              html={t("guide.email.setup_host", {
                fromAddress: escapeHtml(hostConfig.hostEmailFromAddress ?? ""),
                provider: escapeHtml(hostConfig.hostEmailProvider),
              })}
            />
          )}
          <Raw html={t("guide.email.setup_steps")} />
        </>,
      ),
      "test_email_working",
      "email_not_configured",
      "confirmation_email_content",
      "admin_notification_email_content",
    ],
    ...sectionHeading("email"),
  },
  {
    entries: [
      "customise_emails",
      custom(
        "template_variables",
        <>
          <ul>
            {TEMPLATE_VARIABLES.map(([code, key]) => (
              <li>
                <code>{code}</code> &mdash;{" "}
                {t(`settings.advanced.email_variables.${key}`)}
              </li>
            ))}
          </ul>
          {/* jscpd:ignore-start -- static admin guide section data, not code */}
          <p>{t("settings.advanced.email_variables.example_intro")}</p>
          <pre>
            <code>{LOOP_EXAMPLE}</code>
          </pre>
          <p>{t("settings.advanced.email_variables.answers_example_intro")}</p>
          <pre>
            <code>{ANSWERS_LOOP_EXAMPLE}</code>
          </pre>
          <p>{t("settings.advanced.email_variables.not_available")}</p>
        </>,
      ),
      "template_filters",
      "template_error",
    ],
    ...sectionHeading("email-templates"),
  },
  {
    entries: [
      "how_do_i_email_a_group_of",
      "who_can_i_send_to",
      "why_do_i_need_my_own_email",
      "what_s_the_difference_between_a_marketing",
      "how_does_unsubscribing_work",
      "what_is_the_bcc_email_app_option",
      "can_i_see_how_often_i_ve",
    ],
    ...sectionHeading("bulk-email"),
  },
];
/* jscpd:ignore-end */

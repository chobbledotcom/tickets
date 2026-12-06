// effects: pure
/**
 * Admin guide — Accounts sections.
 */

import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import { durationWords } from "#shared/format-units.ts";
import {
  LOGIN_LOCKOUT_MS,
  MAX_LOGIN_ATTEMPTS,
  SESSION_MAX_AGE_S,
} from "#shared/limits.ts";
import { WEBHOOK_EXAMPLE_JSON } from "#shared/webhook-example.ts";
import { sectionHeading } from "#templates/admin/guide/anchors.ts";
import {
  custom,
  faqSection,
  faqWith,
  type GuideSection,
  PricedJsonExample,
} from "#templates/admin/guide/components.tsx";

/** Lockout and session lengths shown in the security answers. */
const lockoutLength = durationWords(LOGIN_LOCKOUT_MS / 1000);
const sessionMaxAge = durationWords(SESSION_MAX_AGE_S);

export const accountsSections = (): GuideSection[] => [
  faqSection("user-classes", [
    "owner_vs_manager",
    "editor_role",
    "agent_role",
    "scanner_role",
    "invite_admin",
    "invite_link_expiry",
  ]),
  {
    entries: [
      faqWith("what_happens_if_i_enter_the_wrong", {
        lockoutLength,
        maxAttempts: MAX_LOGIN_ATTEMPTS,
      }),
      faqWith("why_am_i_locked_out_even_though", { lockoutLength }),
      "is_there_a_way_to_recover_a",
      faqWith("how_are_admin_sessions_secured", { sessionMaxAge }),
    ],
    ...sectionHeading("login-security"),
  },
  faqSection("data-privacy", [
    "attendee_data_protection",
    "encryption_overview",
    "privacy_first_by_default",
    "checkout_details_kept",
    "lost_password",
    "export_attendee_data",
    "reset_database",
  ]),
  {
    entries: [
      "what_are_webhooks",
      "setup_webhook",
      custom(
        "webhook_json_format",
        <>
          <p>{t("guide.webhook.json_intro")}</p>
          <PricedJsonExample json={WEBHOOK_EXAMPLE_JSON}>
            <Raw html={t("guide.webhook.json_note")} />
          </PricedJsonExample>
        </>,
      ),
    ],
    ...sectionHeading("webhooks"),
  },
  {
    entries: [
      faqWith("what_are_sessions", { sessionMaxAge }),
      "what_happens_when_i_change_my_password",
      "how_do_i_log_out_other_users",
      faqWith("failed_login_attempts", {
        lockoutLength,
        maxAttempts: MAX_LOGIN_ATTEMPTS,
      }),
    ],
    ...sectionHeading("login"),
  },
  faqSection("calendar", ["what_is_calendar"]),
  faqSection("activity-log", ["what_is_activity_log"]),
];

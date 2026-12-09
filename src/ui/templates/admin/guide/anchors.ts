// effects: pure
/**
 * The guide sections that carry an anchor, and the `guide.sections.*` key of
 * each heading. A section and the pages that link to it read the anchor here.
 * A link to a section that does not exist does not compile.
 */

/* jscpd:ignore-start -- static data, not code */
const GUIDE_SECTION_TITLES = {
  "activity-log": "activity_log",
  "admin-api": "admin_api",
  api: "public_api",
  "apple-wallet": "apple_wallet",
  "attendee-statuses": "attendee_statuses",
  attendees: "attendees",
  backups: "backups",
  "built-sites": "built_sites",
  "bulk-email": "bulk_email",
  calendar: "calendar",
  categories: "categories",
  checkin: "check_in_and_qr_scanner",
  "column-order": "column_order",
  "custom-domain": "custom_domain",
  dashboard: "dashboard",
  "data-privacy": "data_and_privacy",
  email: "email_notifications",
  "email-templates": "email_templates",
  "external-sources": "external_sources",
  "google-wallet": "google_wallet",
  holidays: "daily_listings_and_holidays",
  "host-subdomain": "host_subdomain",
  images: "images",
  "import-export": "import_export",
  invoices: "invoices",
  ledger: "ledger",
  listings: "listings",
  login: "login_sessions",
  "login-security": "login_security",
  logistics: "logistics",
  modifiers: "modifiers",
  packages: "packages",
  "payment-setup": "payment_setup",
  "public-site": "public_site",
  questions: "booking_questions",
  "read-only-mode": "read_only_mode",
  refunds: "refunds",
  servicing: "servicing",
  settings: "settings_overview",
  sms: "sms_gateway",
  "software-updates": "software_updates",
  subscriptions: "subscriptions",
  support: "getting_help",
  tax: "tax",
  "text-formatting": "text_formatting",
  "time-slots": "time_slots",
  "user-classes": "users_and_permissions",
  warehouse: "warehouse",
  webhooks: "webhooks",
} as const;
/* jscpd:ignore-end */

/** The anchor of a guide section that a page can link to. */
export type GuideSectionId = keyof typeof GUIDE_SECTION_TITLES;

/** The anchor and heading key that a section with this anchor carries. */
export const sectionHeading = (
  id: GuideSectionId,
): { id: GuideSectionId; titleKey: string } => ({
  id,
  titleKey: GUIDE_SECTION_TITLES[id],
});

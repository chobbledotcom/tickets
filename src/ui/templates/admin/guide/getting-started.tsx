// effects: pure
/**
 * Admin guide — GettingStarted sections.
 */

import {
  faqSection,
  type GuideSection,
} from "#templates/admin/guide/components.tsx";

export const gettingStartedSections = (): GuideSection[] => [
  {
    entries: ["create_listing", "setup_payments"],
    titleKey: "getting_started",
  },
  faqSection("example-data", ["what_is_example_data"]),
  faqSection("dashboard", [
    "what_is_dashboard",
    "group_cards_dashboard",
    "change_list_order",
  ]),
  {
    entries: ["test_after_changing_settings", "report_bug"],
    titleKey: "testing_your_system",
  },
  faqSection("support", ["contact_support", "support_page_availability"]),
];

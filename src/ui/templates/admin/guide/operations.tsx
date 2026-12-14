// effects: pure
/**
 * Admin guide — Operations sections.
 */

import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import { formatBytes } from "#shared/format-units.ts";
import { MAX_IMAGE_SIZE } from "#shared/limits.ts";
import { sectionHeading } from "#templates/admin/guide/anchors.ts";
import {
  custom,
  faqSection,
  faqWith,
  type GuideSection,
} from "#templates/admin/guide/components.tsx";
import { listingTable } from "#templates/admin/listing-table.tsx";
import { attendeeTable } from "#templates/attendee-table/columns.tsx";
import { renderColumnReference } from "#templates/components/table.tsx";

/** The "Default order: `<code>`" line a table-columns FAQ answer opens with. */
const defaultOrderParagraph = (template: string): JSX.Element => (
  <p>
    {t("guide.table_columns.default_order")} <code>{template}</code>
  </p>
);

/* jscpd:ignore-start -- a list of strings, not code */
/** The attendees section's FAQ entry ids, in the order it shows them. */
const ATTENDEE_ENTRY_IDS = [
  "what_is_attendees_list",
  "export_attendees_csv",
  "where_are_attendee_actions",
  "what_are_attendee_warnings",
] as const;
/* jscpd:ignore-end */

export const operationsSections = (): GuideSection[] => [
  {
    entries: [
      "what_is_servicing",
      "create_service_event",
      "record_servicing_costs",
      "servicing_and_profit",
    ],
    ...sectionHeading("servicing"),
  },
  {
    entries: [
      "what_is_logistics",
      "logistics_agents",
      "enable_logistics_on_listing",
      "charge_delivery_by_area",
      "delivery_address_lookup",
      "delivery_run_sheet",
    ],
    ...sectionHeading("logistics"),
  },
  {
    entries: [
      "what_is_image_library",
      faqWith("add_image_to_library", {
        maxSize: formatBytes(MAX_IMAGE_SIZE),
      }),
      "link_image_to_listing",
      "delete_library_image",
    ],
    ...sectionHeading("images"),
  },
  {
    entries: [
      "what_are_attendee_statuses",
      "status_flags",
      "reservation_amount",
      "assign_change_status",
    ],
    ...sectionHeading("attendee-statuses"),
  },
  faqSection("attendees", ATTENDEE_ENTRY_IDS),
  {
    entries: [
      "what_is_the_backup_feature",
      "how_do_i_create_a_backup",
      "how_do_i_restore_from_a_backup",
      "are_old_backups_deleted_automatically",
      "what_is_the_encryption_key_shown_on",
      "do_backups_require_any_special_configuration",
    ],
    ...sectionHeading("backups"),
  },
  {
    entries: ["why_does_my_site_say_it_s"],
    ...sectionHeading("read-only-mode"),
  },
  {
    entries: [
      "how_do_i_check_for_updates",
      "what_does_the_version_number_mean",
      "how_do_i_install_an_update",
      "where_can_i_read_the_release_notes",
    ],
    ...sectionHeading("software-updates"),
  },
  {
    entries: [
      "customise_system",
      "customise_for_me",
      "custom_css",
      "hosting_and_images",
    ],
    titleKey: "customising_your_site",
  },
  {
    entries: [
      "customise_table_columns",
      custom(
        "listing_table_columns",
        <>
          {defaultOrderParagraph(listingTable.layout.defaultTemplate)}
          {renderColumnReference(listingTable)}
        </>,
      ),
      custom(
        "attendee_table_columns",
        <>
          {defaultOrderParagraph(attendeeTable.layout.defaultTemplate)}
          <Raw html={t("guide.table_columns.attendee_hidden")} />
          {renderColumnReference(attendeeTable)}
        </>,
      ),
      "column_format_filters",
    ],
    ...sectionHeading("column-order"),
  },
  faqSection("warehouse", [
    "what_is_the_warehouse",
    "warehouse_add_location",
    "warehouse_location_status",
    "warehouse_add_stock",
    "warehouse_pools",
    "warehouse_item_listings",
    "warehouse_item_status",
    "warehouse_move_stock",
    "warehouse_kit_accessories",
    "warehouse_forecast",
    "warehouse_allocations",
    "warehouse_deliveries_stock",
    "warehouse_attributes_notes_images",
    "warehouse_capacity_and_filters",
    "warehouse_qr_labels",
    "warehouse_scanner",
  ]),
];

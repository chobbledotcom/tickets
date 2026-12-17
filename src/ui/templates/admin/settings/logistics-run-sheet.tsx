// effects: pure
/**
 * The run sheet's Liquid template boxes on the Logistics settings page.
 *
 * Shown only while logistics is on, because the run sheet itself is the only
 * place these templates are rendered.
 */

import { t } from "#i18n";
import {
  runSheetTemplateSettingsFields,
  settingsFieldAttributes,
} from "#shared/settings/fields.ts";
import {
  DEFAULT_RUN_SHEET_BODY,
  DEFAULT_RUN_SHEET_HEADING,
} from "#templates/admin/deliveries/run-sheet-defaults.ts";
import { LiquidTemplateField } from "#templates/components/liquid-template-field.tsx";
import { SettingsSection } from "#templates/components/settings-section.tsx";
import { TemplateVariableTable } from "#templates/components/template-variable-table.tsx";

/** Every variable a run-sheet template can read, in the order the reference
 * table lists them. */
/* jscpd:ignore-start -- static template variable reference table, not code */
const RUN_SHEET_VARIABLES = [
  ["date", "settings.run_sheet.var.date"],
  ["date_label", "settings.run_sheet.var.date_label"],
  ["relative", "settings.run_sheet.var.relative"],
  ["labels.today", "settings.run_sheet.var.labels_today"],
  ["labels.tomorrow", "settings.run_sheet.var.labels_tomorrow"],
  ["labels.name", "settings.run_sheet.var.labels_name"],
  ["labels.listing", "settings.run_sheet.var.labels_listing"],
  ["labels.address", "settings.run_sheet.var.labels_address"],
  ["labels.phone", "settings.run_sheet.var.labels_phone"],
  ["labels.token", "settings.run_sheet.var.labels_token"],
  ["day.bookings", "settings.run_sheet.var.day_bookings"],
  ["booking.name", "settings.run_sheet.var.booking_name"],
  ["booking.listing", "settings.run_sheet.var.booking_listing"],
  ["booking.address", "settings.run_sheet.var.booking_address"],
  ["booking.maps_links", "settings.run_sheet.var.booking_maps_links"],
  ["booking.phone", "settings.run_sheet.var.booking_phone"],
  ["booking.phone_links", "settings.run_sheet.var.booking_phone_links"],
  ["booking.token", "settings.run_sheet.var.booking_token"],
  ["booking.legs", "settings.run_sheet.var.booking_legs"],
  ["leg.label", "settings.run_sheet.var.leg_label"],
  ["leg.time", "settings.run_sheet.var.leg_time"],
  ["leg.agent", "settings.run_sheet.var.leg_agent"],
  ["leg.done", "settings.run_sheet.var.leg_done"],
  ["leg.mark_form", "settings.run_sheet.var.leg_mark_form"],
  ["labels.stock", "settings.run_sheet.var.labels_stock"],
  ["booking.stock_summary", "settings.run_sheet.var.stock_summary"],
  ["booking.stock_skus", "settings.run_sheet.var.booking_stock_skus"],
  ["booking.stock", "settings.run_sheet.var.booking_stock"],
  ["booking.stock_bulk_form", "settings.run_sheet.var.booking_stock_bulk_form"],
  ["item.sku", "settings.run_sheet.var.stock_sku"],
  ["item.name", "settings.run_sheet.var.stock_name"],
  ["item.location", "settings.run_sheet.var.stock_location"],
  ["item.quantity", "settings.run_sheet.var.stock_quantity"],
  ["item.status", "settings.run_sheet.var.stock_status"],
  ["item.status_label", "settings.run_sheet.var.stock_status_label"],
  ["item.action_form", "settings.run_sheet.var.stock_action_form"],
  [
    "labels.nothing_scheduled",
    "settings.run_sheet.var.labels_nothing_scheduled",
  ],
] as const;
/* jscpd:ignore-end */

export type LogisticsRunSheetState = {
  readonly logisticsRunSheetBody: string;
  readonly logisticsRunSheetHeading: string;
};

export const LogisticsRunSheetTemplateForm = (
  s: LogisticsRunSheetState,
): JSX.Element => (
  /* jscpd:ignore-start -- SettingsSection header matches email-tpl-confirmation */
  <SettingsSection
    description={<p>{t("settings.run_sheet.hint")}</p>}
    endpoint="logisticsRunSheet"
    submitLabel={t("settings.run_sheet.save")}
    title={t("settings.run_sheet.title")}
  >
    <details>
      <summary>{t("settings.run_sheet.available")}</summary>
      <TemplateVariableTable
        variables={RUN_SHEET_VARIABLES.map(([name, key]) => [
          `{{ ${name} }}`,
          key,
        ])}
      />
    </details>
    {/* jscpd:ignore-end */}
    {(
      [
        [
          "heading",
          "settings-logistics-run-sheet-heading",
          t("settings.run_sheet.heading"),
          3,
          DEFAULT_RUN_SHEET_HEADING,
          s.logisticsRunSheetHeading,
        ],
        [
          "body",
          "settings-logistics-run-sheet-body",
          t("settings.run_sheet.body"),
          12,
          DEFAULT_RUN_SHEET_BODY,
          s.logisticsRunSheetBody,
        ],
      ] as const
    ).map(([name, id, label, rows, defaultValue, value]) => (
      <LiquidTemplateField
        attributes={settingsFieldAttributes(
          runSheetTemplateSettingsFields(),
          name,
        )}
        defaultValue={defaultValue}
        id={id}
        label={label}
        rows={rows}
        value={value}
      />
    ))}
  </SettingsSection>
);

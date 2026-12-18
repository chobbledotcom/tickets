// effects: pure
/**
 * Delivery agent run sheet.
 *
 * A delivery-agent user only sees today and tomorrow. Staff (owner or manager)
 * also get the shared calendar date picker to open any date and its next day.
 * It lists drop-offs and collections for the user's assigned logistics agents,
 * with addresses, map links, phone numbers, and logistics times. Each leg can
 * be toggled done. Heading and body come from the owner's Liquid templates in
 * `deliveries/run-sheet.tsx`.
 */

import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import { Flash } from "#shared/forms/flash.tsx";
import {
  flashProps,
  renderAdminPageSpec,
} from "#templates/admin/admin-page-spec.tsx";
import type { RunSheetDay } from "#templates/admin/deliveries/run-sheet.tsx";
import { ReturnLocations } from "#templates/admin/stock/shared.tsx";
import { DatePicker, type DatePickerDate } from "#templates/date-picker.tsx";
import type { AdminSession } from "#types";

/** The date-picker context shown to staff so they can open any delivery date.
 * `selected` is the currently opened date (null = today's default view). */
export type DeliveriesDateNav = {
  availableDates: DatePickerDate[];
  today: string;
  selected: string | null;
  viewMonth: string | null;
};

/** The calendar date picker, wired to reopen the run sheet on a chosen date.
 * Uses the same component as the calendar page, so paging months and jumping
 * dates behave identically. */
const DeliveriesDatePicker = ({
  nav,
}: {
  nav: DeliveriesDateNav;
}): JSX.Element => (
  <DatePicker
    anchorId="calendar"
    ariaLabel={t("deliveries.select_date")}
    clearHref="/admin/deliveries"
    dates={nav.availableDates}
    dayHref={(value) => `/admin/deliveries?date=${value}`}
    monthHref={(month) =>
      `/admin/deliveries?${
        nav.selected ? `date=${nav.selected}&` : ""
      }cal=${month}#calendar`
    }
    selected={nav.selected}
    today={nav.today}
    viewMonth={nav.viewMonth}
  />
);

export interface DeliveriesPageOpts {
  /** Where the run-sheet template lives, or null when this viewer cannot edit
   * it. Owners see it. Agents are pinned to their round. */
  editTemplateHref?: string | null;
  error?: string | undefined;
  /** True when the user has no logistics agents assigned to them. */
  noAgents: boolean;
  showReturnLocations?: boolean;
  success?: string | undefined;
}

/**
 * Render the agent run sheet, grouped by day. Staff get the calendar date
 * picker (`dateNav`) to open any date. Agents pass `null` and stay pinned to
 * today and tomorrow.
 */
export const agentDeliveriesPage = (
  days: RunSheetDay[],
  opts: DeliveriesPageOpts,
  session: AdminSession,
  dateNav: DeliveriesDateNav | null,
): string =>
  renderAdminPageSpec({
    body: (
      <>
        <Flash {...flashProps(opts.error, opts.success)} />
        {opts.showReturnLocations && <ReturnLocations />}
        {dateNav && <DeliveriesDatePicker nav={dateNav} />}
        {opts.editTemplateHref && (
          <p class="muted">
            <small>
              <a href={opts.editTemplateHref}>
                {t("deliveries.edit_template")}
              </a>
            </small>
          </p>
        )}
        {opts.noAgents ? (
          <p>
            <em>{t("deliveries.no_agents")}</em>
          </p>
        ) : days.every((day) => day.empty) ? (
          <p>
            <em>{t("deliveries.none_scheduled")}</em>
          </p>
        ) : (
          days.map((day) => (
            <section class="delivery-day">
              <div class="prose">
                <h2>{day.heading}</h2>
                <Raw html={day.bodyHtml} />
              </div>
            </section>
          ))
        )}
      </>
    ),
    guide: true,
    route: "deliveries",
    session,
    staff: {},
    title: t("deliveries.title"),
  });

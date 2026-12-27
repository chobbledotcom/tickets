// effects: pure
/**
 * The card a switch to booked-by-the-day serves while bookings without a day
 * remain. It names them and offers one date to move them all to. Saving the
 * surrounding edit form moves them and completes the switch. Leaving the page
 * changes nothing.
 */

import type { AssignCard } from "#features/admin/listings-switch.ts";
import { t } from "#i18n";
import { formatDateLabel } from "#shared/date-labels.ts";

/** The date box the save reads the move's day from. The card renders it and
 * the plan's POST reads it — one name, owned here at the markup. */
export const ASSIGN_UNDATED_FIELD = "assignUndatedTo";

export const AssignUndatedDayCard = ({
  card,
}: {
  card: AssignCard;
}): JSX.Element => (
  <div class="notice listing-assign-day" role="alert">
    <div class="prose">
      <h2>
        {t("listings_table.switch_daily_undated_heading", {
          count: card.count,
        })}
      </h2>
      <p>{t("listings_table.switch_daily_undated_body")}</p>
      {card.noDates ? (
        <p>{t("listings_table.switch_daily_undated_no_dates")}</p>
      ) : card.noneFits ? (
        <p>
          {t("listings_table.switch_daily_undated_none_fits", {
            count: card.count,
          })}
        </p>
      ) : null}
    </div>
    {!(card.noDates || card.noneFits) && (
      <>
        <label for={ASSIGN_UNDATED_FIELD}>
          {t("listings_table.switch_daily_undated_pick")}
        </label>
        <select id={ASSIGN_UNDATED_FIELD} name={ASSIGN_UNDATED_FIELD}>
          <option selected={card.chosen === ""} value="">
            {t("listings_table.switch_daily_undated_pick_placeholder")}
          </option>
          {card.dates.map((date) => (
            <option selected={date === card.chosen} value={date}>
              {formatDateLabel(date)}
            </option>
          ))}
        </select>
      </>
    )}
  </div>
);

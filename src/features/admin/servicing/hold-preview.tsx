// effects: pure
import { t } from "#i18n";
import { MAX_DURATION_DAYS } from "#types";

export const HoldPreview = () => (
  <output
    aria-atomic="true"
    data-daily={t("servicing.preview.daily")}
    data-days={t("servicing.field.days")}
    data-effect={t("servicing.preview.effect")}
    data-empty={t("servicing.preview.empty")}
    data-hold-preview
    data-invalid-date={t("servicing.error.invalid_date")}
    data-invalid-days={t("servicing.preview.invalid_days", {
      max: MAX_DURATION_DAYS,
    })}
    data-invalid-quantity={t("servicing.error.invalid_quantity")}
    data-missing-date={t("servicing.error.daily_start_date")}
    data-standard={t("servicing.preview.standard")}
  />
);

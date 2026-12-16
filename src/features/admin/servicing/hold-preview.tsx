// effects: pure
import { t } from "#i18n";
import { holdPreviewDataset } from "#shared/servicing-hold-preview.ts";
import { MAX_DURATION_DAYS } from "#types";

export const HoldPreview = () => (
  <output
    aria-atomic="true"
    {...holdPreviewDataset({
      daily: t("servicing.preview.daily"),
      days: t("servicing.field.days"),
      effect: t("servicing.preview.effect"),
      empty: t("servicing.preview.empty"),
      "invalid-date": t("servicing.error.invalid_date"),
      "invalid-days": t("servicing.preview.invalid_days", {
        max: MAX_DURATION_DAYS,
      }),
      "invalid-quantity": t("servicing.error.invalid_quantity"),
      "missing-date": t("servicing.error.daily_start_date"),
      standard: t("servicing.preview.standard"),
    })}
  />
);

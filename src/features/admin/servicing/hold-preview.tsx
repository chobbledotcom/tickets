// effects: pure
import { t } from "#i18n";
import type { SharedDates } from "#shared/booking-timing.ts";
import {
  formatHoldPreview,
  type HoldPreviewCopy,
  type HoldPreviewDraft,
  holdPreviewDataset,
  MIXED_DAYS_ATTR,
  MIXED_START_ATTR,
  SERVICE_DATE_ERRORS,
} from "#shared/servicing-hold-preview.ts";
import { invalidServiceDays } from "./draft.ts";

const holdPreviewCopy = (): HoldPreviewCopy => ({
  daily: t("servicing.preview.daily"),
  days: t("servicing.field.days"),
  effect: t("servicing.preview.effect"),
  empty: t("servicing.preview.empty"),
  "invalid-date": t(SERVICE_DATE_ERRORS["invalid-date"]),
  "invalid-days": invalidServiceDays(),
  "invalid-quantity": t("servicing.error.invalid_quantity"),
  "missing-date": t(SERVICE_DATE_ERRORS["missing-date"]),
  standard: t("servicing.preview.standard"),
  start: t("servicing.field.start_date"),
});

export const HoldPreview = ({
  draft,
  timing,
}: {
  draft: HoldPreviewDraft;
  timing: SharedDates;
}) => {
  const copy = holdPreviewCopy();
  return (
    <output
      aria-atomic="true"
      {...(timing.hasMixedTimings && {
        [MIXED_START_ATTR]: timing.startDate,
        [MIXED_DAYS_ATTR]: timing.dayCount,
      })}
      {...holdPreviewDataset(copy)}
    >
      {formatHoldPreview(draft, copy)}
    </output>
  );
};

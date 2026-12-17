// effects: pure
import { t } from "#i18n";
import { formatDateRangeLabel } from "#shared/date-labels.ts";
import type { BookingWindow } from "#shared/stock/allocations/rules.ts";

export const reviewedDatesLabel = (window: BookingWindow): string =>
  window === null
    ? t("stock.allocation.undated")
    : formatDateRangeLabel(window.startDay, window.endDay);

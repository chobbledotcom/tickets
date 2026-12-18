// effects: pure
/**
 * Inert `<template>` for the markdown editor's booking picker modal.
 * The admin shell renders it once on each admin page. The editor clones it
 * into the shared admin modal and fills the list from `/admin/bookings/options`.
 */

import { t } from "#i18n";
import {
  BOOKING_OPTION_KINDS,
  BOOKING_PICKER_ID,
  BOOKING_PICKER_NOTES,
  BOOKING_PICKER_TITLE_COPY,
  type BookingPickerNote,
} from "#shared/booking-embed.ts";
import { PickerNotes, PickerTemplate } from "#templates/admin/image-picker.tsx";

const bookingPickerNotes = (): Record<BookingPickerNote, string> => ({
  empty: t("modal.booking.empty"),
  loadFailed: t("modal.booking.load_failed"),
  loading: t("modal.booking.loading"),
});

export const BookingPickerTemplate = (): JSX.Element => (
  <PickerTemplate
    heading={t("modal.booking.heading")}
    id={BOOKING_PICKER_ID}
    titleCopy={BOOKING_PICKER_TITLE_COPY}
  >
    {BOOKING_OPTION_KINDS.map((kind) => (
      <span data-kind={kind}>{t(`modal.booking.${kind}`)}</span>
    ))}
    <div class="md-booking-picker">
      <div class="md-booking-list"></div>
    </div>
    <PickerNotes
      className="md-booking-note"
      copy={bookingPickerNotes()}
      order={BOOKING_PICKER_NOTES}
    />
  </PickerTemplate>
);

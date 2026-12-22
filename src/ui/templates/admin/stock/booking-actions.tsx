// effects: pure
import type { BookingStock } from "#db/stock/booking-stock.ts";
import { t } from "#i18n";
import type { Child } from "#jsx/jsx-runtime.ts";
import { hiddenInputs } from "#shared/forms/hidden-inputs.tsx";
import type {
  HandoverCommand,
  ReservationCommand,
} from "#shared/stock/booking-availability.ts";
import { stockViewField } from "#templates/admin/attendee-transfer.tsx";
import { SubmitButton } from "#templates/components/actions.tsx";
import { AdminPostForm } from "#templates/components/admin-form.tsx";

type FixedFields =
  | Omit<HandoverCommand, "destination">
  | Extract<ReservationCommand, { action: "cancel" }>
  | Omit<
      Extract<ReservationCommand, { action: "reserve" }>,
      "quantity" | "includeKit" | "checkout"
    >;

export const reservationForm = (
  path: string,
  view: string,
  command: FixedFields,
  controls: Child,
) => (
  <AdminPostForm action={path} layout="inline">
    {stockViewField(view)}
    {hiddenInputs(
      Object.entries(command).map(([key, value]) => [key, String(value)]),
    )}
    {controls}
  </AdminPostForm>
);

const returnBin = (bins: BookingStock["returnBins"]) => {
  if (!bins.length) return null;
  return (
    <label>
      {t("stock.booking.return_bin")}
      <select name="destination" required>
        <option value="">{t("stock.booking.select_bin")}</option>
        {bins.map(({ id, path }) => (
          <option value={JSON.stringify([id, path])}>{path}</option>
        ))}
      </select>
    </label>
  );
};

export const reservationActions = (
  path: string,
  view: string,
  { bookingId, returnBins }: BookingStock,
  {
    id,
    revision,
    itemRevision,
    status,
    canCheckOut,
    trackingMode,
    locationId,
    locationPath,
  }: BookingStock["reservations"][number],
) => {
  const claim = { bookingId, reservationId: id, revision };
  const handover = (action: HandoverCommand["action"], controls: Child) =>
    reservationForm(path, view, { ...claim, action, itemRevision }, controls);
  if (status === "checked_out") {
    const destination =
      trackingMode === "bulk" ? (
        <>
          <input
            name="destination"
            type="hidden"
            value={JSON.stringify([locationId, locationPath])}
          />
          <span>{locationPath}</span>
        </>
      ) : (
        returnBin(returnBins)
      );
    if (!destination) return t("stock.booking.no_bins");
    return handover(
      "return",
      <>
        {destination}{" "}
        <SubmitButton icon="arrow-left">
          {t("stock.booking.return")}
        </SubmitButton>
      </>,
    );
  }
  const cancel = reservationForm(
    path,
    view,
    { ...claim, action: "cancel" },
    <SubmitButton class="secondary" icon="x">
      {t("stock.booking.cancel")}
    </SubmitButton>,
  );
  if (!canCheckOut) return cancel;
  return (
    <div class="stock-handover">
      {handover(
        "check_out",
        <SubmitButton icon="arrow-right">
          {t("stock.item.event.check_out")}
        </SubmitButton>,
      )}{" "}
      {cancel}
    </div>
  );
};

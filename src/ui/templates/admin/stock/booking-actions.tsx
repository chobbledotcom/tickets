// effects: pure
import type { BookingStock } from "#db/stock/booking-stock.ts";
import { t } from "#i18n";
import type { Child } from "#jsx/jsx-runtime.ts";
import { hiddenInputs } from "#shared/forms/hidden-inputs.tsx";
import type {
  HandoverCommand,
  LossCommand,
  ReservationCommand,
} from "#shared/stock/booking-availability.ts";
import { stockViewField } from "#templates/admin/attendee-transfer.tsx";
import { SubmitButton } from "#templates/components/actions.tsx";
import { AdminPostForm } from "#templates/components/admin-form.tsx";

type FixedFields =
  | Omit<HandoverCommand, "destination">
  | Extract<LossCommand, { action: "reviewLoss" }>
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
  { bookingId, checkDay, returnBins }: BookingStock,
  {
    id,
    revision,
    itemRevision,
    status,
    quantity,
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
    const bulk = trackingMode === "bulk";
    const destination = bulk
      ? hiddenInputs([
          ["destination", JSON.stringify([locationId, locationPath])],
        ])
      : returnBin(returnBins);
    const markLost = reservationForm(
      path,
      view,
      { ...claim, action: "reviewLoss" },
      <SubmitButton class="link-button" icon="trash-2">
        {t("stock.loss.action")}
      </SubmitButton>,
    );
    return (
      <>
        {destination
          ? handover(
              "return",
              <>
                {destination}
                <SubmitButton icon="arrow-left">
                  {bulk
                    ? t("stock.booking.return_batch", {
                        bin: locationPath,
                        count: String(quantity),
                      })
                    : t("stock.booking.return")}
                </SubmitButton>
              </>,
            )
          : t("stock.booking.no_bins")}{" "}
        {markLost}
      </>
    );
  }
  const cancel = reservationForm(
    path,
    view,
    { ...claim, action: "cancel" },
    <SubmitButton class="link-button" icon="x">
      {t("stock.booking.cancel")}
    </SubmitButton>,
  );
  return (
    <>
      {canCheckOut ? (
        handover(
          "check_out",
          <SubmitButton icon="arrow-right">
            {t("stock.item.event.check_out")}
          </SubmitButton>,
        )
      ) : (
        <small>
          {t(
            checkDay === null ? "stock.booking.ended" : "stock.booking.blocked",
          )}
        </small>
      )}{" "}
      {cancel}
    </>
  );
};

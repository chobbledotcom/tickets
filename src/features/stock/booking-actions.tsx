// effects: pure
import type { BookingStock } from "#db/stock/booking-stock.ts";
import { t } from "#i18n";
import type { Child } from "#jsx/jsx-runtime.ts";
import { hiddenInputs } from "#shared/forms/hidden-inputs.tsx";
import { isReadOnly } from "#shared/read-only-mode.ts";
import type {
  BulkHandoverCommand,
  HandoverCommand,
  LossCommand,
  ReservationCommand,
} from "#shared/stock/booking-availability.ts";
import { MAX_HANDOVER_TARGETS } from "#shared/stock/reservation-wire.ts";
import { StockViewForm } from "#templates/admin/attendee-transfer.tsx";
import { SubmitButton } from "#templates/components/actions.tsx";

type FixedFields =
  | (Omit<BulkHandoverCommand, "targets"> & { readonly targets: string })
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
  <StockViewForm path={path} view={view}>
    {hiddenInputs(
      Object.entries(command).map(([key, value]) => [key, String(value)]),
    )}
    {controls}
  </StockViewForm>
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

export const bulkHandoverActions = (
  path: string,
  view: string,
  booking: BookingStock,
) => {
  if (isReadOnly()) return null;
  const reserved = booking.reservations.filter(
    (row) => row.status === "reserved",
  );
  const out = booking.reservations.filter(
    (row) => row.status === "checked_out",
  );
  const canCheckOutAll =
    booking.handover.blockers.length === 0 &&
    reserved.length >= 2 &&
    reserved.length <= MAX_HANDOVER_TARGETS;
  const canReturnAll =
    out.length >= 2 &&
    out.length <= MAX_HANDOVER_TARGETS &&
    out.every((row) => row.trackingMode === "bulk");
  if (!canCheckOutAll && !canReturnAll) return null;
  const form = (
    event: BulkHandoverCommand["event"],
    targets: BulkHandoverCommand["targets"],
    icon: "arrow-right" | "arrow-left",
    label: string,
  ) =>
    reservationForm(
      path,
      view,
      {
        action: "bulk_handover",
        bookingId: booking.bookingId,
        event,
        targets: JSON.stringify(targets),
      },
      <SubmitButton class="btn outline" icon={icon}>
        {label}
      </SubmitButton>,
    );
  const targetBase = (row: BookingStock["reservations"][number]) => ({
    itemRevision: row.itemRevision,
    reservationId: row.id,
    revision: row.revision,
  });
  return (
    <div class="packing-bulk">
      {canCheckOutAll &&
        form(
          "check_out",
          reserved.map(targetBase),
          "arrow-right",
          t("stock.custody.checkout_all", { count: String(reserved.length) }),
        )}
      {canReturnAll &&
        form(
          "return",
          out.map((row) => ({
            ...targetBase(row),
            destination: [row.locationId, row.locationPath] as [number, string],
          })),
          "arrow-left",
          t("stock.custody.return_all", { count: String(out.length) }),
        )}
    </div>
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
      <SubmitButton class="link-button" icon="alert-triangle">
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

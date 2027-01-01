// effects: pure
import type { BookingStock } from "#db/stock/booking-stock.ts";
import type { LocationPathRow } from "#db/stock/link-writes.ts";
import { StockViewForm } from "#features/attendees/transfer.tsx";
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

type BulkRow = Pick<
  BookingStock["reservations"][number],
  | "id"
  | "itemRevision"
  | "locationId"
  | "locationPath"
  | "revision"
  | "trackingMode"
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

const ReturnBinSelect = ({
  bins,
}: {
  readonly bins: readonly LocationPathRow[];
}): JSX.Element => (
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

const targetBase = (row: BulkRow) => ({
  itemRevision: row.itemRevision,
  reservationId: row.id,
  revision: row.revision,
});

export const BulkHandoverButtons = ({
  canCheckOutAll,
  checkOutRows,
  className,
  renderForm,
  returnRows,
}: {
  readonly canCheckOutAll: boolean;
  readonly checkOutRows: readonly BulkRow[];
  readonly className: string;
  readonly renderForm: (
    event: BulkHandoverCommand["event"],
    targets: BulkHandoverCommand["targets"],
    button: JSX.Element,
  ) => JSX.Element;
  readonly returnRows: readonly BulkRow[];
}): JSX.Element | null => {
  if (isReadOnly()) return null;
  const allowCheckOut =
    canCheckOutAll &&
    checkOutRows.length >= 2 &&
    checkOutRows.length <= MAX_HANDOVER_TARGETS;
  const allowReturn =
    returnRows.length >= 2 &&
    returnRows.length <= MAX_HANDOVER_TARGETS &&
    returnRows.every((row) => row.trackingMode === "bulk");
  if (!allowCheckOut && !allowReturn) return null;
  return (
    <div class={className}>
      {allowCheckOut &&
        renderForm(
          "check_out",
          checkOutRows.map(targetBase),
          <SubmitButton class="btn outline" icon="arrow-right">
            {t("stock.custody.checkout_all", {
              count: String(checkOutRows.length),
            })}
          </SubmitButton>,
        )}
      {allowReturn &&
        renderForm(
          "return",
          returnRows.map((row) => ({
            ...targetBase(row),
            destination: [row.locationId, row.locationPath] as [number, string],
          })),
          <SubmitButton class="btn outline" icon="arrow-left">
            {t("stock.custody.return_all", {
              count: String(returnRows.length),
            })}
          </SubmitButton>,
        )}
    </div>
  );
};

export const bulkHandoverActions = (
  path: string,
  view: string,
  booking: BookingStock,
) => (
  <BulkHandoverButtons
    canCheckOutAll={booking.handover.blockers.length === 0}
    checkOutRows={booking.reservations.filter(
      (row) => row.status === "reserved",
    )}
    className="packing-bulk"
    renderForm={(event, targets, button) =>
      reservationForm(
        path,
        view,
        {
          action: "bulk_handover",
          bookingId: booking.bookingId,
          event,
          targets: JSON.stringify(targets),
        },
        button,
      )
    }
    returnRows={booking.reservations.filter(
      (row) => row.status === "checked_out",
    )}
  />
);

type ReturnRow = Pick<
  BookingStock["reservations"][number],
  "locationId" | "locationPath" | "quantity" | "trackingMode"
>;

export const checkOutButton = () => (
  <SubmitButton icon="arrow-right">
    {t("stock.item.event.check_out")}
  </SubmitButton>
);

export const returnControls = (
  returnBins: readonly LocationPathRow[],
  row: ReturnRow,
): JSX.Element | null => {
  const bulk = row.trackingMode === "bulk";
  const destination = bulk ? (
    hiddenInputs([
      ["destination", JSON.stringify([row.locationId, row.locationPath])],
    ])
  ) : returnBins.length ? (
    <ReturnBinSelect bins={returnBins} />
  ) : null;
  if (!destination) return null;
  const label = bulk
    ? t("stock.booking.return_batch", {
        bin: row.locationPath,
        count: String(row.quantity),
      })
    : t("stock.booking.return");
  return (
    <>
      {destination}
      <SubmitButton icon="arrow-left">{label}</SubmitButton>
    </>
  );
};

export const reservationActions = (
  path: string,
  view: string,
  { bookingId, checkDay, returnBins }: BookingStock,
  row: BookingStock["reservations"][number],
) => {
  const claim = { bookingId, reservationId: row.id, revision: row.revision };
  const handover = (action: HandoverCommand["action"], controls: Child) =>
    reservationForm(
      path,
      view,
      { ...claim, action, itemRevision: row.itemRevision },
      controls,
    );
  if (row.status === "checked_out") {
    const controls = returnControls(returnBins, row);
    return (
      <>
        {controls ? handover("return", controls) : t("stock.booking.no_bins")}{" "}
        {reservationForm(
          path,
          view,
          { ...claim, action: "reviewLoss" },
          <SubmitButton class="link-button" icon="alert-triangle">
            {t("stock.loss.action")}
          </SubmitButton>,
        )}
      </>
    );
  }
  const checkOut = row.canCheckOut ? (
    handover("check_out", checkOutButton())
  ) : (
    <small>
      {t(checkDay === null ? "stock.booking.ended" : "stock.booking.blocked")}
    </small>
  );
  return (
    <>
      {checkOut}{" "}
      {reservationForm(
        path,
        view,
        { ...claim, action: "cancel" },
        <SubmitButton class="link-button" icon="x">
          {t("stock.booking.cancel")}
        </SubmitButton>,
      )}
    </>
  );
};

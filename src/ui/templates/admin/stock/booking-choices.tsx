// effects: pure
import type { BookingStock } from "#db/stock/booking-stock.ts";
import { t } from "#i18n";
import type { BookingAvailability } from "#shared/stock/booking-availability.ts";
import type { BookingNeeds } from "#shared/stock/kit-counts.ts";
import { MAX_STOCK_SKU_LENGTH } from "#shared/stock/primitives.ts";
import { SubmitButton } from "#templates/components/actions.tsx";
import { AdminGetForm } from "#templates/components/admin-form.tsx";
import { ErrorNote } from "#templates/components/error.tsx";

export type AvailabilityResults = Extract<
  BookingAvailability,
  { kind: "results" }
>;

const search = (
  path: string,
  { bookingId, mode, sku }: AvailabilityResults,
) => (
  <details class="stock-search" open={mode === "sku"}>
    <summary>{t("stock.booking.find")}</summary>
    <AdminGetForm action={path} layout="inline">
      <input name="booking" type="hidden" value={bookingId} />
      <label>
        {t("stock.booking.full_sku")}
        <input
          maxlength={MAX_STOCK_SKU_LENGTH}
          name="sku"
          type="search"
          value={sku}
        />
      </label>
      <SubmitButton icon="search">{t("stock.filter.search")}</SubmitButton>
    </AdminGetForm>
  </details>
);

const scope = ({ mode, sku }: AvailabilityResults) => {
  switch (mode) {
    case "needed":
      return t("stock.booking.gap");
    case "all":
      return t("stock.filter.showing_all");
    case "sku":
      return t("stock.filter.search_for", { q: sku });
  }
};

const unfilled = ({
  assigned,
  quantity,
}: {
  assigned: number;
  quantity: number;
}) => assigned < quantity;

const empty = (needs: BookingNeeds, { mode, after }: AvailabilityResults) => {
  if (mode === "sku") return t("stock.booking.empty_sku");
  if (mode === "all") return t("stock.booking.empty_all");
  if (needs.kind === "broken") return null;
  if (!needs.items.length && !needs.pools.length)
    return t("stock.booking.none");
  if (!needs.items.some(unfilled) && !needs.pools.some(unfilled))
    return t("stock.booking.complete");
  return t(after ? "stock.booking.more" : "stock.booking.empty_needed");
};

const pools = (needs: BookingNeeds) =>
  needs.kind === "items" &&
  needs.pools.filter(unfilled).map((pool) => (
    <p class="small">
      {t("stock.booking.pool_gap", {
        count: pool.quantity - pool.assigned,
        pool: pool.name,
      })}
    </p>
  ));

const availabilityNote = ({ startAt, date }: BookingStock) => (
  <p class="small">
    {startAt || date
      ? t("stock.booking.available_for_booking")
      : `${t("stock.booking.available_today")} · ${t("stock.booking.all_dates")}`}
  </p>
);

export const bookingChoices = (
  path: string,
  booking: BookingStock,
  results: AvailabilityResults,
  rows: JSX.Element | null,
) => {
  const { after, bookingId, mode, next } = results;
  const neededPath = `${path}?booking=${bookingId}`;
  const allPath = `${neededPath}&all=1`;
  const firstPage = mode === "all" ? allPath : neededPath;
  return (
    <>
      <div class="stock-tools">
        <h5>{scope(results)}</h5>
        {mode !== "needed" && (
          <a href={neededPath}>{t("stock.booking.show_needed")}</a>
        )}
        {mode === "needed" && <a href={allPath}>{t("stock.booking.browse")}</a>}
        {mode === "sku" && (
          <a href={allPath}>{t("stock.booking.clear_search")}</a>
        )}
        {after > 0 && <a href={firstPage}>{t("stock.booking.first")}</a>}
        {search(path, results)}
      </div>
      {booking.needs.kind === "broken" && (
        <ErrorNote>{t("stock.booking.broken")}</ErrorNote>
      )}
      {mode === "needed" && pools(booking.needs)}
      {rows ? (
        <>
          {availabilityNote(booking)}
          {rows}
        </>
      ) : (
        empty(booking.needs, results)
      )}
      {next !== undefined && (
        <a href={`${firstPage}&after=${next}`}>{t("stock.labels.next")}</a>
      )}
    </>
  );
};

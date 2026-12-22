// effects: pure
import type { BookingStock } from "#db/stock/booking-stock.ts";
import { t } from "#i18n";
import type { BookingAvailability } from "#shared/stock/booking-availability.ts";
import { MAX_STOCK_SKU_LENGTH } from "#shared/stock/primitives.ts";
import { SubmitButton } from "#templates/components/actions.tsx";
import { AdminGetForm } from "#templates/components/admin-form.tsx";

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

const scope = ({ mode, sku }: AvailabilityResults) =>
  mode === "sku"
    ? t("stock.filter.search_for", { q: sku })
    : t("stock.filter.showing_all");

const unfilled = (row: { assigned: number; quantity: number }) =>
  row.assigned < row.quantity;

const stillNeeded = ({ needs }: BookingStock) =>
  needs.kind === "items" &&
  (needs.items.some(unfilled) || needs.pools.some(unfilled));

const empty = ({ mode, after }: AvailabilityResults) => {
  if (mode === "sku") return t("stock.booking.empty_sku");
  if (mode === "all") return t("stock.booking.empty_all");
  return t(after ? "stock.booking.more" : "stock.booking.empty_needed");
};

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
  rows: JSX.Element,
) => {
  const { after, bookingId, mode, next } = results;
  const neededPath = `${path}?booking=${bookingId}`;
  const allPath = `${neededPath}&all=1`;
  const needed = mode === "needed";
  const firstPage = needed ? neededPath : allPath;
  const tools = (
    <div class="stock-tools">
      {needed ? (
        <a href={allPath}>{t("stock.booking.browse")}</a>
      ) : (
        <>
          <h5>{scope(results)}</h5>
          <a href={neededPath}>{t("stock.booking.show_needed")}</a>
        </>
      )}
      {mode === "sku" && (
        <a href={allPath}>{t("stock.booking.clear_search")}</a>
      )}
      {after > 0 && <a href={firstPage}>{t("stock.booking.first")}</a>}
      {search(path, results)}
    </div>
  );
  const emptyPage = !results.items.length && (!needed || stillNeeded(booking));
  return (
    <>
      {!needed && tools}
      {results.items.length > 0 && availabilityNote(booking)}
      {rows}
      {emptyPage && <p>{empty(results)}</p>}
      {next !== undefined && (
        <a href={`${firstPage}&after=${next}`}>{t("stock.labels.next")}</a>
      )}
      {needed && tools}
    </>
  );
};

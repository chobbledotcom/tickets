import { settingsRead } from "#db/settings/read.ts";
import type { StockItem } from "#db/stock/items.ts";
import { t } from "#i18n";
import { adminPath } from "#shared/admin-surface.ts";
import { calendarDaysLabel } from "#shared/booking-date-labels.ts";
import { utcDay } from "#shared/booking-days.ts";
import { formatDateLabel } from "#shared/date-labels.ts";
import { hiddenInputs } from "#shared/forms/hidden-inputs.tsx";
import {
  savedFormValue,
  savedFormValueOrNull,
} from "#shared/forms/saved-data.ts";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import { isReadOnly } from "#shared/read-only-mode.ts";
import { LAST_HOLD_DAY } from "#shared/stock/hold-wire.ts";
import {
  freeStockQuantity,
  type HoldRequest,
  type HoldReview,
  heldUnits,
  type StockHold,
} from "#shared/stock/holds.ts";
import type { DateString } from "#shared/validation/date-string.ts";
import { stockLinkTable } from "#templates/admin/stock/link-section.tsx";
import {
  RevisionInput,
  StockQuantity,
  stockCountColumn,
} from "#templates/admin/stock/shared.tsx";
import { SubmitButton } from "#templates/components/actions.tsx";
import { AdminPostForm } from "#templates/components/admin-form.tsx";
import {
  KeyValueList,
  Panel,
  StatStrip,
} from "#templates/components/dashboard.tsx";
import { renderStackedTable } from "#templates/components/table.tsx";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";

type HoldFormProps = { item: StockItem; today: DateString };

const HoldForm = ({
  item,
  today,
  available,
}: HoldFormProps & { available: number }) => (
  <AdminPostForm
    action={adminPath("stockItemHold", { id: item.id })}
    layout="inline"
  >
    <p>{t("stock.hold.hint")}</p>
    <input name="intent" type="hidden" value="review" />
    <RevisionInput revision={item.revision} />
    <input name="idempotencyKey" type="hidden" value={crypto.randomUUID()} />
    <label>
      {t("stock.hold.held_for")}
      <input
        maxlength={MAX_INPUT_LENGTH}
        name="heldFor"
        required
        type="text"
        value={savedFormValue("heldFor")}
      />
    </label>
    <StockQuantity
      label={t("stock.item.quantity")}
      limit={available}
      trackingMode={item.trackingMode}
      value={savedFormValueOrNull("quantity")}
    />
    <label>
      {t("stock.hold.last_day")}
      <input
        max={LAST_HOLD_DAY}
        min={today}
        name="lastDay"
        required
        type="date"
        value={savedFormValueOrNull("lastDay") ?? today}
      />
    </label>
    <SubmitButton icon="arrow-right">{t("stock.hold.review")}</SubmitButton>
  </AdminPostForm>
);

const holdsTable = stockLinkTable<StockHold>(
  [
    translatedTableColumn("stock.hold.held_for", (hold) => hold.heldFor),
    stockCountColumn("stock.item.quantity", "quantity"),
    translatedTableColumn("common.date", (hold) =>
      calendarDaysLabel(utcDay(hold.firstDay), utcDay(hold.lastDay)),
    ),
  ],
  translatedTableColumn("common.actions", (hold) => (
    <AdminPostForm
      action={adminPath("stockItemHoldRelease", { id: hold.stockItemId })}
      layout="inline"
    >
      <RevisionInput revision={hold.revision} />
      <input name="holdId" type="hidden" value={hold.id} />
      <SubmitButton class="link-button" icon="x">
        {t("stock.hold.release")}
      </SubmitButton>
    </AdminPostForm>
  )),
);

const minimumDay = (day: DateString) => ({
  label: t("stock.hold.minimum_day"),
  value: formatDateLabel(day),
});

export const stockHoldReview = (
  claim: HoldRequest & { readonly idempotencyKey: string },
  { available, conflictDay, firstDay }: HoldReview,
) => (
  <Panel title={t("stock.hold.review")}>
    <KeyValueList
      items={[
        { label: t("stock.hold.held_for"), value: claim.heldFor },
        { label: t("stock.item.quantity"), value: claim.quantity },
        { label: t("stock.hold.first_day"), value: formatDateLabel(firstDay) },
        {
          label: t("stock.hold.last_day"),
          value: formatDateLabel(claim.lastDay),
        },
        { label: t("stock.hold.before"), value: available },
        { label: t("stock.hold.after"), value: available - claim.quantity },
        minimumDay(conflictDay),
      ]}
    />
    <AdminPostForm
      action={adminPath("stockItemHold", { id: claim.stockItemId })}
      layout="inline"
    >
      <RevisionInput revision={claim.revision} />
      {hiddenInputs([
        ["intent", "create"],
        ["idempotencyKey", claim.idempotencyKey],
        ["heldFor", claim.heldFor],
        ["quantity", String(claim.quantity)],
        ["lastDay", claim.lastDay],
      ])}
      <SubmitButton icon="plus">{t("stock.hold.create")}</SubmitButton>
      <a href={adminPath("stockItem", { id: claim.stockItemId })}>
        {t("common.cancel")}
      </a>
    </AdminPostForm>
  </Panel>
);

export const StockHoldsPanel = ({
  item,
  holds,
  occupiedToday,
  today,
}: HoldFormProps & {
  holds: readonly StockHold[];
  occupiedToday: number;
}) => {
  if (!settingsRead.features.warehouse) return null;
  const available = freeStockQuantity(item, occupiedToday);
  return (
    <Panel
      className="stock-holds"
      footer={
        available > 0 && !isReadOnly() ? (
          <HoldForm available={available} item={item} today={today} />
        ) : null
      }
      title={t("stock.hold.heading")}
    >
      <StatStrip
        items={[
          { label: t("stock.hold.held"), value: heldUnits(holds) },
          { label: t("stock.hold.free"), value: available },
          minimumDay(today),
        ]}
      />
      {holds.length > 0 && renderStackedTable(holdsTable(), holds)}
    </Panel>
  );
};

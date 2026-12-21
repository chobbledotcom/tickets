import { settingsRead } from "#db/settings/read.ts";
import type { StockItem } from "#db/stock/items.ts";
import { t } from "#i18n";
import { adminPath } from "#shared/admin-surface.ts";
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
  type HoldRequest,
  holdAvailability,
  type StockHold,
} from "#shared/stock/holds.ts";
import { UNIT_QUANTITY, UNIT_TRACKING_MODE } from "#shared/stock/primitives.ts";
import type { DateString } from "#shared/validation/date-string.ts";
import { RevisionInput } from "#templates/admin/stock/shared.tsx";
import { SubmitButton } from "#templates/components/actions.tsx";
import { AdminPostForm } from "#templates/components/admin-form.tsx";
import {
  KeyValueList,
  Panel,
  StatStrip,
} from "#templates/components/dashboard.tsx";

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
    {item.trackingMode === UNIT_TRACKING_MODE ? (
      <input name="quantity" type="hidden" value={UNIT_QUANTITY} />
    ) : (
      <label>
        {t("stock.item.quantity")}
        <input
          max={available}
          min={UNIT_QUANTITY}
          name="quantity"
          required
          type="number"
          value={savedFormValueOrNull("quantity") ?? UNIT_QUANTITY}
        />
      </label>
    )}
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

const holdFacts = (
  hold: Pick<HoldRequest, "heldFor" | "lastDay" | "quantity">,
  firstDay: DateString,
) => [
  { label: t("stock.hold.held_for"), value: hold.heldFor },
  { label: t("stock.item.quantity"), value: hold.quantity },
  { label: t("stock.hold.first_day"), value: formatDateLabel(firstDay) },
  { label: t("stock.hold.last_day"), value: formatDateLabel(hold.lastDay) },
];

const minimumDay = (day: DateString) => ({
  label: t("stock.hold.minimum_day"),
  value: formatDateLabel(day),
});

export const stockHoldReview = (
  claim: HoldRequest & { readonly idempotencyKey: string },
  { available, conflictDay }: { available: number; conflictDay: DateString },
) => (
  <Panel title={t("stock.hold.review")}>
    <KeyValueList
      items={[
        ...holdFacts(claim, conflictDay),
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

const HoldDetails = ({ hold }: { hold: StockHold }) => (
  <article aria-label={hold.heldFor}>
    <KeyValueList items={holdFacts(hold, hold.firstDay)} />
    {!isReadOnly() && (
      <AdminPostForm
        action={adminPath("stockItemHoldRelease", { id: hold.stockItemId })}
        layout="inline"
      >
        <RevisionInput revision={hold.revision} />
        <input name="holdId" type="hidden" value={hold.id} />
        <SubmitButton class="secondary" icon="x">
          {t("stock.hold.release")}
        </SubmitButton>
      </AdminPostForm>
    )}
  </article>
);

export const StockHoldsPanel = ({
  item,
  holds,
  reservedTodayFrom,
  today,
}: HoldFormProps & {
  holds: readonly StockHold[];
  reservedTodayFrom: DateString | null | undefined;
}) => {
  if (!settingsRead.features.warehouse) return null;
  const { available, conflictDay, held } = holdAvailability(
    item,
    holds,
    today,
    reservedTodayFrom,
  );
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
          { label: t("stock.hold.held"), value: held },
          { label: t("stock.hold.free"), value: available },
          minimumDay(conflictDay),
        ]}
      />
      {holds.map((hold) => (
        <HoldDetails hold={hold} />
      ))}
    </Panel>
  );
};

import { settingsRead } from "#db/settings/read.ts";
import type { StockItem } from "#db/stock/items.ts";
import { sumOf } from "#fp";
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
import type { HoldRequest, StockHold } from "#shared/stock/holds.ts";
import { UNIT_QUANTITY, UNIT_TRACKING_MODE } from "#shared/stock/primitives.ts";
import { REVISION_FIELD } from "#shared/stock/revision.ts";
import type { DateString } from "#shared/validation/date-string.ts";
import { RevisionInput } from "#templates/admin/stock/shared.tsx";
import { ActionButton, SubmitButton } from "#templates/components/actions.tsx";
import { AdminPostForm } from "#templates/components/admin-form.tsx";
import { KeyValueList, Panel } from "#templates/components/dashboard.tsx";

export const ReleaseHoldForm = ({
  itemId,
  holdId,
  revision,
  returnTo,
}: {
  itemId: number;
  holdId: number;
  revision: number;
  returnTo?: string;
}) => (
  <AdminPostForm
    action={adminPath("stockItemHoldRelease", { id: itemId })}
    layout="inline"
  >
    {hiddenInputs([
      ["holdId", String(holdId)],
      [REVISION_FIELD, String(revision)],
    ])}
    {returnTo && <input name="returnTo" type="hidden" value={returnTo} />}
    <SubmitButton class="btn outline" icon="x">
      {t("stock.hold.release")}
    </SubmitButton>
  </AdminPostForm>
);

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

const HoldDetails = ({ hold }: { hold: StockHold }) => {
  const transfer = adminPath("stockItemTransferHold", { id: hold.stockItemId });
  return (
    <article aria-label={hold.heldFor}>
      <KeyValueList items={holdFacts(hold, hold.firstDay)} />
      {!isReadOnly() && (
        <div class="actions">
          <ActionButton
            href={`${transfer}?holdId=${hold.id}`}
            icon="arrow-right"
          >
            {t("stock.allocation.transfer_hold_action")}
          </ActionButton>
          <ReleaseHoldForm
            holdId={hold.id}
            itemId={hold.stockItemId}
            revision={hold.revision}
          />
        </div>
      )}
    </article>
  );
};

export const StockHoldsPanel = ({
  freeQuantity,
  item,
  holds,
  today,
}: HoldFormProps & {
  freeQuantity: number;
  holds: readonly StockHold[];
}) => {
  if (!settingsRead.features.warehouse) return null;
  const held = sumOf((hold: StockHold) => hold.quantity)(holds);
  const available = freeQuantity;
  return (
    <Panel title={t("stock.hold.heading")}>
      <KeyValueList
        items={[
          { label: t("stock.hold.held"), value: held },
          { label: t("stock.hold.free"), value: available },
          minimumDay(today),
        ]}
      />
      {holds.map((hold) => (
        <HoldDetails hold={hold} />
      ))}
      {available > 0 && !isReadOnly() && (
        <HoldForm available={available} item={item} today={today} />
      )}
    </Panel>
  );
};

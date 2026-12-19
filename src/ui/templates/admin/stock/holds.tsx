import { settingsRead } from "#db/settings/read.ts";
import type { StockItem } from "#db/stock/items.ts";
import { t } from "#i18n";
import { adminPath } from "#shared/admin-surface.ts";
import { formatDateLabel } from "#shared/date-labels.ts";
import {
  savedFormValue,
  savedFormValueOrNull,
} from "#shared/forms/saved-data.ts";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import { isReadOnly } from "#shared/read-only-mode.ts";
import { LAST_HOLD_DAY } from "#shared/stock/hold-wire.ts";
import { canPlaceHold, type StockHold } from "#shared/stock/holds.ts";
import type { DateString } from "#shared/validation/date-string.ts";
import { RevisionInput } from "#templates/admin/stock/shared.tsx";
import { SubmitButton } from "#templates/components/actions.tsx";
import { AdminPostForm } from "#templates/components/admin-form.tsx";
import { KeyValueList, Panel } from "#templates/components/dashboard.tsx";

type HoldFormProps = { item: StockItem; today: DateString };

const HoldForm = ({ item, today }: HoldFormProps) => (
  <AdminPostForm
    action={adminPath("stockItemHold", { id: item.id })}
    layout="inline"
  >
    <p>{t("stock.hold.hint", { quantity: item.quantity })}</p>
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
    <SubmitButton icon="plus">{t("stock.hold.create")}</SubmitButton>
  </AdminPostForm>
);

const HoldDetails = ({ hold }: { hold: StockHold }) => (
  <>
    <KeyValueList
      items={[
        { label: t("stock.hold.held_for"), value: hold.heldFor },
        { label: t("stock.item.quantity"), value: hold.quantity },
        {
          label: t("stock.hold.first_day"),
          value: formatDateLabel(hold.firstDay),
        },
        {
          label: t("stock.hold.last_day"),
          value: formatDateLabel(hold.lastDay),
        },
      ]}
    />
    {!isReadOnly() && (
      <AdminPostForm
        action={adminPath("stockItemHoldRelease", { id: hold.stockItemId })}
        layout="inline"
      >
        <RevisionInput revision={hold.revision} />
        <input name="holdId" type="hidden" value={hold.id} />
        <SubmitButton icon="x">{t("stock.hold.release")}</SubmitButton>
      </AdminPostForm>
    )}
  </>
);

export const StockHoldsPanel = ({
  item,
  holds,
  today,
}: HoldFormProps & { holds: readonly StockHold[] }) => {
  if (!settingsRead.features.warehouse) return null;
  const [hold] = holds;
  if (!hold && (isReadOnly() || !canPlaceHold(item))) return null;
  return (
    <Panel title={t("stock.hold.heading")}>
      {hold ? (
        <HoldDetails hold={hold} />
      ) : (
        <HoldForm item={item} today={today} />
      )}
    </Panel>
  );
};

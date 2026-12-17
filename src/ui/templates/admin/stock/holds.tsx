// effects: pure
import type { StockItemOverview } from "#db/stock/item-reads.ts";
import type { StockItem } from "#db/stock/items.ts";
import { sumOf } from "#fp";
import { t } from "#i18n";
import { adminPath } from "#shared/admin-surface.ts";
import { formatDateLabel } from "#shared/date-labels.ts";
import { hiddenInputs } from "#shared/forms/hidden-inputs.tsx";
import { isReadOnly } from "#shared/read-only-mode.ts";
import { stockItemLabel } from "#shared/stock/format.ts";
import { LAST_HOLD_DAY } from "#shared/stock/hold-wire.ts";
import type { StockHold } from "#shared/stock/holds.ts";
import {
  MAX_STOCK_LINK_QUANTITY,
  UNIT_TRACKING_MODE,
} from "#shared/stock/primitives.ts";
import { REVISION_FIELD } from "#shared/stock/revision.ts";
import type { DateString } from "#shared/validation/date-string.ts";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import { ActionButton, SubmitButton } from "#templates/components/actions.tsx";
import { AdminPostForm } from "#templates/components/admin-form.tsx";
import { Panel } from "#templates/components/dashboard.tsx";
import type { AdminSession } from "#types";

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

const HoldDetails = ({
  hold,
  writable,
}: {
  hold: StockHold;
  writable: boolean;
}) => {
  const transfer = adminPath("stockItemTransferHold", { id: hold.stockItemId });
  return (
    <details>
      <summary>
        {t("stock.hold.summary", { id: hold.id, quantity: hold.quantity })}{" "}
        {t("stock.hold.ends", { day: formatDateLabel(hold.lastDay) })}
      </summary>
      <p>
        <strong>{t("stock.hold.held_for")}:</strong> {hold.heldFor}
      </p>
      {writable && (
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
    </details>
  );
};

type HoldFields = {
  heldFor: string;
  lastDay: string;
  quantity: string;
};

type HoldFormProps = {
  item: StockItem;
  today: DateString;
  limit: number;
  values?: HoldFields;
};

const HoldForm = ({ item, limit, today, values }: HoldFormProps) => (
  <AdminPostForm
    action={adminPath("stockItemHold", { id: item.id })}
    legend={t("stock.hold.create")}
  >
    {hiddenInputs([
      [REVISION_FIELD, String(item.revision)],
      ["intent", "review"],
    ])}
    <label for="hold-for">
      {t("stock.hold.held_for")}
      <input
        id="hold-for"
        name="heldFor"
        required
        type="text"
        value={values?.heldFor}
      />
    </label>
    {item.trackingMode === UNIT_TRACKING_MODE ? (
      <input name="quantity" type="hidden" value="1" />
    ) : (
      <label for="hold-quantity">
        {t("stock.item.quantity")}
        <input
          id="hold-quantity"
          max={String(Math.min(MAX_STOCK_LINK_QUANTITY, limit))}
          min="1"
          name="quantity"
          required
          type="number"
          value={values?.quantity ?? "1"}
        />
      </label>
    )}
    <label for="hold-last-day">
      {t("stock.hold.last_day")}
      <input
        id="hold-last-day"
        max={LAST_HOLD_DAY}
        min={today}
        name="lastDay"
        required
        type="date"
        value={values?.lastDay ?? today}
      />
    </label>
    <SubmitButton icon="arrow-right">{t("stock.hold.review")}</SubmitButton>
  </AdminPostForm>
);

const heldQuantity = sumOf((hold: StockHold) => hold.quantity);

export const StockHoldsPanel = ({
  item,
  overview,
}: {
  item: StockItem;
  overview: StockItemOverview;
}) => {
  const { freeQuantity, holds, today } = overview;
  const writable = !isReadOnly();
  const next = holds.reduce<StockHold | undefined>(
    (first, row) => (!first || row.lastDay < first.lastDay ? row : first),
    undefined,
  );
  return (
    <Panel title={t("stock.hold.heading")}>
      <p>
        {t("stock.hold.totals", {
          free: freeQuantity,
          held: heldQuantity(holds),
        })}{" "}
        {next && t("stock.hold.next", { day: formatDateLabel(next.lastDay) })}
      </p>
      {holds.map((hold) => (
        <HoldDetails hold={hold} writable={writable} />
      ))}
      {writable && freeQuantity > 0 && (
        <HoldForm item={item} limit={freeQuantity} today={today} />
      )}
    </Panel>
  );
};

type HoldReview = {
  item: StockItem;
  session: AdminSession;
  today: DateString;
} & (
  | { error: string; values: HoldFields }
  | {
      available: number;
      values: Pick<StockHold, "heldFor" | "lastDay" | "quantity"> & {
        idempotencyKey: string;
      };
    }
);

const ConfirmHold = ({
  item,
  available,
  values,
}: Extract<HoldReview, { available: number }>) => (
  <>
    <p>
      {t("stock.hold.confirm", {
        name: values.heldFor,
        quantity: values.quantity,
      })}
    </p>
    <p>{t("stock.hold.ends", { day: formatDateLabel(values.lastDay) })}</p>
    <p>{t("stock.hold.remaining", { count: available - values.quantity })}</p>
    <AdminPostForm
      action={adminPath("stockItemHold", { id: item.id })}
      layout="inline"
    >
      {hiddenInputs([
        ["intent", "create"],
        [REVISION_FIELD, String(item.revision)],
        ["heldFor", values.heldFor],
        ["quantity", String(values.quantity)],
        ["lastDay", values.lastDay],
        ["idempotencyKey", values.idempotencyKey],
      ])}
      <SubmitButton icon="check">{t("stock.hold.create")}</SubmitButton>
    </AdminPostForm>
  </>
);

export const stockHoldReviewPage = (view: HoldReview): string =>
  renderAdminPageSpec({
    body: (
      <Panel title={stockItemLabel(view.item)}>
        {"error" in view ? (
          <HoldForm
            item={view.item}
            limit={view.item.quantity}
            today={view.today}
            values={view.values}
          />
        ) : (
          <ConfirmHold {...view} />
        )}
        <a href={adminPath("stockItem", { id: view.item.id })}>
          {t("common.cancel")}
        </a>
      </Panel>
    ),
    flash: "error" in view ? { error: view.error } : {},
    route: "stockItemHold",
    session: view.session,
    title: t("stock.hold.review"),
  });

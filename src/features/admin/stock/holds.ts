import * as v from "valibot";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import {
  createStockHold,
  releaseStockHold,
  reviewStockHold,
} from "#db/stock/holds.ts";
import type { StockItem } from "#db/stock/items.ts";
import { stockRowExistsPrimary } from "#db/stock/revision-writes.ts";
import { t } from "#i18n";
import { formReturnPath } from "#routes/admin/login-return.ts";
import { destinationRoutes } from "#routes/admin/route-tables.ts";
import type { AuthSession } from "#routes/auth.ts";
import { createIdEntityHandler } from "#routes/entity.ts";
import { errorRedirect, infoRedirect, redirect } from "#routes/response.ts";
import { formGuardAt } from "#routes/route-gates.ts";
import { adminPath } from "#shared/admin-surface.ts";
import type { FormParams } from "#shared/form-data.ts";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import {
  stockHoldFailureDetails,
  stockHoldRefusals,
} from "#shared/records/stock-items.ts";
import {
  CreateStockHoldBodySchema,
  readHoldForm,
} from "#shared/stock/hold-wire.ts";
import {
  holdState,
  type StockHold,
  type StockHoldFailure,
} from "#shared/stock/holds.ts";
import { todayDateInTz } from "#shared/timezone.ts";
import { PositiveIntSchema } from "#shared/validation/number.ts";
import { stockHoldReview } from "#templates/admin/stock/holds.tsx";

type HoldPanel = (item: StockItem) => Promise<JSX.Element>;

/** Render the stock item page with one hold panel. */
type HoldPageRenderer = (
  session: AuthSession,
  stockItemId: number,
  panel: HoldPanel,
  status?: number,
) => Promise<Response>;

const holdFields = { csrfToken: v.string(), revision: PositiveIntSchema };
const createForm = v.strictObject({
  ...holdFields,
  heldFor: CreateStockHoldBodySchema.entries.held_for,
  idempotencyKey: CreateStockHoldBodySchema.entries.idempotency_key,
  intent: v.picklist(["review", "create"]),
  lastDay: CreateStockHoldBodySchema.entries.last_day,
  quantity: v.pipe(
    PositiveIntSchema,
    CreateStockHoldBodySchema.entries.quantity,
  ),
});

// Review and confirmation each read the item with its current holds.
const holdAction = createIdEntityHandler((id) =>
  Promise.resolve(settingsRead.features.warehouse ? id : null),
);

const itemExists = stockRowExistsPrimary(tables.stock_items);
const releaseAction = createIdEntityHandler(async (id) =>
  settingsRead.features.warehouse && (await itemExists(id)) ? id : null,
);

const readHoldCreate = (form: FormParams) => {
  const parsed = v.safeParse(
    createForm,
    form.size === Object.keys(Object.fromEntries(form)).length
      ? Object.fromEntries(form)
      : null,
  );
  if (parsed.success) return { value: parsed.output };
  return {
    message:
      parsed.issues[0].type === "max_length"
        ? t("fields.validation.max_length", {
            label: t("stock.hold.held_for"),
            max: MAX_INPUT_LENGTH,
          })
        : undefined,
  };
};

const createdHoldResponse = (
  stockItemId: number,
  { hold, replayed }: { readonly hold: StockHold; readonly replayed: boolean },
): Response => {
  const target = adminPath("stockItem", { id: stockItemId });
  if (!replayed)
    return redirect(target, t("stock.hold.created", { id: hold.id }), true);
  const state = holdState(hold, todayDateInTz(settingsRead.timezone));
  return infoRedirect(target, t(`stock.hold.replay.${state}`, { id: hold.id }));
};

const submitHold = async ({
  renderPage,
  overviewPanel,
  stockItemId,
  session,
  form,
}: {
  renderPage: HoldPageRenderer;
  overviewPanel: (error?: string) => HoldPanel;
  stockItemId: number;
  session: AuthSession;
  form: FormParams;
}): Promise<Response> => {
  const reject = (failure: StockHoldFailure, message?: string) => {
    const { code, error } = stockHoldFailureDetails(failure);
    return renderPage(
      session,
      stockItemId,
      overviewPanel(message ?? error),
      stockHoldRefusals.status(code),
    );
  };
  const read = readHoldCreate(form);
  if (!("value" in read)) return reject("hold_invalid", read.message);
  const claim = { ...read.value, stockItemId };
  if (read.value.intent === "review") {
    const review = await reviewStockHold(claim);
    if (!review.ok) return reject(review.error);
    return renderPage(session, stockItemId, () =>
      Promise.resolve(stockHoldReview(claim, review.value)),
    );
  }
  const result = await createStockHold(claim);
  if (!result.ok) return reject(result.error);
  return createdHoldResponse(stockItemId, result.value);
};

/** Hold placement and release routes for a stock item page. */
export const holdRoutes = (
  renderPage: HoldPageRenderer,
  overviewPanel: (error?: string) => HoldPanel,
) =>
  destinationRoutes({
    stockItemHold: {
      post: holdAction(formGuardAt("stockItemHold"))(
        (stockItemId, session, form) =>
          submitHold({
            form,
            overviewPanel,
            renderPage,
            session,
            stockItemId,
          }),
      ),
    },
    stockItemHoldRelease: {
      post: releaseAction(formGuardAt("stockItemHoldRelease"))(
        async (stockItemId, _session, form) => {
          const target = formReturnPath(
            form,
            "returnTo",
            adminPath("stockItem", { id: stockItemId }),
          );
          const parsed = readHoldForm("release", form);
          if (!parsed.success)
            return errorRedirect(target, stockHoldRefusals.message("stale"));
          const { holdId, revision } = parsed.output;
          const result = await releaseStockHold({
            holdId,
            revision,
            stockItemId,
          });
          return result.ok
            ? redirect(target, t("stock.hold.released", { id: holdId }), true)
            : errorRedirect(
                target,
                stockHoldFailureDetails(result.error).error,
              );
        },
      ),
    },
  });
